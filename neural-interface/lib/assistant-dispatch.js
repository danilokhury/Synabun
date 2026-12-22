import { skillChoices } from './skills/broker.js';
import { retainExternalRefs } from './mcp-external-servers.js';
import { readStoredToolListRecord } from './tool-lists.js';
// ═══════════════════════════════════════════
// SynaBun — Assistant dispatcher (task-mode runs on NativeLoopRuntime)
// ═══════════════════════════════════════════
//
// A "dispatch" is one worker run launched by the central assistant: a single
// provider conversation (Claude / Codex / OpenCode / Antigravity) that executes one task,
// then stays warm for follow-up turns until the assistant completes it or the
// idle timeout fires. It rides on NativeLoopRuntime (ledger, claims, sidepanel
// attach) through the per-launch buildPrompt/wrapAdapter overrides, so the
// existing router shows it as an automation tab in the matching sidepanel.
//
// This module owns: validation + rails (concurrency, the session budget and
// its provider shares through the budget planner, quarantine),
// the task adapter wrapper (turn loop), result capture, the permission broker
// for 'ask' dispatches, waits, transcripts, the dispatch registry, the
// auto-remember hook, and the runs' usage meters (assistant-usage.js: exact
// tokens per task into the usage ledger, and the Codex / OpenCode dollars).
// It never touches server.js internals directly — every server dependency is
// injected.

import { isBrowserGroup } from '../../mcp-server/dist/services/tool-catalog.js';
import { browserToolsConflict, dispatchTools, launchTools, toolsView } from './assistant-tools.js';
import { storedToolList, toolListRecord } from './tool-lists.js';
import { randomBytes } from 'node:crypto';
import { chooseUsageAccount } from './account-usage.js';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import {
  RESULT_STATUSES, buildTaskPrompt, buildFollowUpPrompt, buildResultRetryPrompt, buildResumePrompt, parseResultContract,
} from './assistant-task-prompt.js';
import { MAX_RESUMES, clockTime, endOrphanProcess, endProcessTree, findClaudeTranscript, isInside, isMissingConversationError, readCostState, resumeRefusal } from './worker-resume.js';
import { mayEndSuspendedRun, stampStopProvenance, systemStopProvenance } from './worker-stop.js';
import { OPENCODE_RETRY_EVENT, formatOpenCodeRetryNote, normalizeCapability, normalizePermissionPolicy } from './native-loop-providers.js';
import { WORKER_GUARD_DEFAULT, describeConfinementEvent, workerRunGuardMode } from './worker-confinement.js';
import { draftConfinementSupport } from './skills/draft-confinement.js';
import { EVAL_CONFINEMENT, EVAL_ROLES, evalConfinementSupport } from './skills/eval-confinement.js';
import { initOf as evalInitOf, toolCallsOf as evalToolCallsOf } from './skills/eval-trace.js';
import { contextVariantOf, defaultIsHidden, defaultModelRow, findModel, hiddenListUnknown, hiddenListUnknownError, hiddenModelId, providerAllHidden, providerEmpty, rowMakes } from './assistant-catalog.js';
import { HOST_SANDBOX_ON_CODE, HOST_SANDBOX_ON_TEXT, TASK_CLASS_META, classPlaybook, collectedMedia, describeTarget, designFit, requiredOutput, requiresVision, runContract } from './assistant-router.js';
import { MAX_MEDIA_BYTES, MAX_RUN_MEDIA_BYTES, copyRunMedia, mediaType, mediaUrl, servableRunMedia } from './assistant-media.js';
import { loadPlaybook } from './assistant-playbooks.js';
import { loadStyleGuideForRun } from './style-guide/store.js';
import { claimCheckWaived, normalizeTestDensity, testingApplies } from './assistant-test-density.js';
import { normalizeAgentDensity } from './agents/density.js'; // agents-p4
import { normalizeEffort } from './effort-levels.js';
import { acpCommandOf, createTurnEvidence, recordProviderEvent, evidenceSnapshot, claimEvidenceLine } from './assistant-evidence.js';
import { runAwaitsAnswer } from '../public/shared/sidepanel-session-status.js';
import { BUDGET_MAX_USD, codexUsageCostUsd, floorCents } from './assistant-budget.js';
import { MIN_SPEND_USD, PROVIDER_LABELS, UNPRICED_PROVIDER_REASON, isFreePrice, isUnpricedProvider } from './assistant-budget-split.js';
import { createBudgetPlanner } from './assistant-budget-planner.js';
import { CLAUDE_ESTIMATE_SOURCE, CODEX_USAGE_KEYS, TOKEN_KEYS, addTokens, antigravityUsageTokens, codexUsageTokens, createClaudeMeter, createCodexMeter, createOpenCodeMeter, totalTokens, withTotal, zeroTokens } from './assistant-usage.js';
import { claudeTokensCostUsd } from './assistant-pricing.js';
import { RemotePolicyError, clampDispatchSpec, getSessionPolicy, readRegisteredProjects } from './remote-policy.js';
import { validateWorkerReply } from './worker-question.js';
import { limitFromText } from '../public/shared/assistant/asst-limit.js';
import { abandonedPrograms, describeAbandoned } from '../public/shared/shell-stop-view.js';
// agents-p1: a dispatch's agent_ref (lib/agents/resolve.js).
import { agentCorrections, agentIntake, agentPinOf, agentRefOf, routedAgent, carryAgentRun, getAgentResolver, stampAgentRun } from './agents/resolve.js';
// Agents P2 (durable agent messaging): run events, typed waits, the follow-up outbox and the transcript on disk.
import { createCoordinationService, sharedCoordinationService } from './coordination/service.js';
import { createRunWaits } from './assistant-run-wait.js';
import { createRunTailStore, pageText } from './assistant-run-tail.js';

// Antigravity (Google's `agy`, over ACP: lib/native-loop-providers.js createAntigravityNativeLoopAdapter) is a worker
// provider only: never a brain, no accounts, its usage reported in tokens and never priced.
export const NATIVE_PROVIDERS = new Set(['claude-code', 'codex', 'opencode', 'antigravity']);
// awaiting_route: an un-routed dispatch held until the user picks a model on
// the route card (ask modes). It is active but consumes no rails.
// suspended: a native worker the server suspended as it went down (its CLI
// ended); resuming: the next start continues it (resumeRun). Neither is an end.
export const ACTIVE_STATES = new Set(['queued', 'awaiting_route', 'starting', 'running', 'idle', 'awaiting_permission', 'suspended', 'resuming']);
export const TERMINAL_STATES = new Set(['completed', 'failed', 'stopped', 'interrupted']);
const WAITING_STATES = new Set(['queued', 'awaiting_route']);
// What a run can be suspended from at a shutdown: its worker is up, in a turn or between turns.
const SUSPENDABLE_STATES = new Set(['starting', 'running', 'idle', 'awaiting_permission']);

/**
 * The run status a view reports beside its state (the agent_status contract:
 * queued, starting, running, completed, failed, stopped, interrupted). A warm
 * worker between turns (idle, awaiting_permission) is still running, and so is
 * one the server suspended while it restarts; a run held for the user's model
 * choice is still queued; one being resumed after a restart is starting.
 */
export function runStatusFromState(state) {
  const value = String(state || '');
  if (TERMINAL_STATES.has(value)) return value;
  if (WAITING_STATES.has(value)) return 'queued';
  if (value === 'starting' || value === 'resuming') return 'starting';
  return ACTIVE_STATES.has(value) ? 'running' : null;
}

/**
 * The least work time a run gets: a max_minutes below it is raised to it, never refused. A run's
 * max_minutes counts work only (the work clock below), so a short cap would only cut a turn off.
 */
export const MIN_MAX_MINUTES = 20;

export const DEFAULT_LIMITS = Object.freeze({
  perProvider: Object.freeze({ 'claude-code': 3, codex: 4, opencode: 3, antigravity: 3 }),
  perCodexAccount: 2,
  perSession: 6,
  queuedPerSession: 20,
  heldPerSession: 10,
  maxFanOut: 6,
  // max_minutes: the work time a run gets (MIN_MAX_MINUTES at least), not the wall clock.
  defaultMaxMinutes: 45,
  maxMaxMinutes: 240,
  // The money is the session budget (assistant-budget.js, read live by the budget planner): a
  // dispatch's budget_usd is only an optional ceiling for that run, inside its provider's share.
  minRunBudgetUsd: MIN_SPEND_USD,
  maxRunBudgetUsd: BUDGET_MAX_USD,
  permissionTimeoutMs: 10 * 60_000,
  questionTimeoutMs: 30 * 60_000,
  idleTimeoutMs: 20 * 60_000,
  minIdleTimeoutMs: 30_000,
  maxIdleTimeoutMs: 6 * 60 * 60_000,
  maxTurns: 6,
  maxMaxTurns: 20,
  waitCapMs: 120_000,
  stalledAfterMs: 15 * 60_000,
  ringSize: 2000,
  ringChars: 200_000,
  retention: 500,
  idempotencyTtlMs: 24 * 60 * 60_000,
  // How often a running Codex turn's rollout is read for new usage (assistant-usage.js).
  usagePollMs: 2000,
  // How long an OpenCode turn's end waits for the serve's stored messages. Past it the turn is
  // settled as not reconciled (partial) and the run is free for its next turn.
  usageReconcileMs: 10_000,
  // What an image / video creation or design run may collect (assistant-media.js): per file, and every turn together.
  mediaFileBytes: MAX_MEDIA_BYTES,
  mediaRunBytes: MAX_RUN_MEDIA_BYTES,
});

/** Class defaults; the shared resolver owns automatic groups. */
export const CLASS_DEFAULTS = Object.freeze({
  shopping: Object.freeze({ capability: 'workspace', usesBrowser: TASK_CLASS_META.shopping.usesBrowser }),
  design: Object.freeze({ capability: 'workspace', usesBrowser: true, maxMinutes: 60 }),
});
export function browserSettingsConflict(spec) {
  try { return browserToolsConflict(spec); }
  catch (error) { throw new DispatchError(error.code, error.message, { status: error.status || 400, problems: error.problems }); }
}
/** `spec` with its class's defaults filled in where it leaves a field out. */
export function withClassDefaults(spec, taskClass) {
  if (!spec) return spec;
  const defaults = CLASS_DEFAULTS[taskClass];
  // "true" / "false" strings are the booleans they name, in every class (normalizeSpec would read
  // "false" as browser use, and browserSettingsConflict checks the booleans).
  const named = spec.usesBrowser === 'true' || spec.usesBrowser === 'false';
  if (!defaults && !named) return spec;
  const out = { ...spec };
  if (named) out.usesBrowser = out.usesBrowser === 'true';
  if (!defaults) return out;
  for (const [key, value] of Object.entries(defaults)) {
    if (!(out[key] === undefined || out[key] === null || out[key] === '')) continue;
    out[key] = value;
  }
  return out;
}

export class DispatchError extends Error {
  constructor(code, message, { status = 400, ...extra } = {}) {
    super(message);
    this.name = 'DispatchError';
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
  toJSON() {
    const { code, message, status, ...rest } = { code: this.code, message: this.message, status: this.status, ...this };
    const out = { code, message };
    for (const [key, value] of Object.entries(rest)) if (!['name', 'stack'].includes(key)) out[key] = value;
    return out;
  }
}

/**
 * Why a run of a class that needs a model that can see (design) cannot run on provider/model,
 * else null: MODEL_CANNOT_SEE or MODEL_UNAVAILABLE (409, with suggestions). The verdict is the
 * router's designFit(), so a claude-* id the catalog does not list is not known to see here
 * either. It fails closed: with no catalog value sight cannot be confirmed, so the run is refused
 * (reason catalog_unavailable; agent_route declines design without a catalog too). Image / video
 * creation's backstop still skips its check without a catalog.
 */
function designRefusal(catalogValue, provider, model, taskClass) {
  if (!requiresVision(taskClass)) return null;
  const label = TASK_CLASS_META[taskClass].label;
  if (!catalogValue) {
    return new DispatchError('MODEL_CANNOT_SEE', `Can't confirm that ${model ? `model "${model}"` : `the ${provider} default model`} can see images right now: the model catalog is unavailable. ${label} only runs on a model known to see; try again shortly.`, { status: 409, reason: 'catalog_unavailable' });
  }
  const fit = designFit(catalogValue, { kind: 'dispatch', provider, model: model || null });
  if (fit === 'ok') return null;
  const who = model ? `Model "${model}"` : `The ${provider} default model`;
  const suggestions = (catalogValue.models?.[provider] || []).filter((r) => r.vision === true && r.status !== 'unavailable').slice(0, 5).map((r) => r.id);
  if (fit === 'unavailable') return new DispatchError('MODEL_UNAVAILABLE', `${who} is marked unavailable in the catalog; ${label} needs an available model that can see.`, { status: 409, suggestions });
  return new DispatchError('MODEL_CANNOT_SEE', `${who} ${fit === 'blind' ? 'cannot see images' : 'is not known to see images'}; ${label} needs a model that can (agent_catalog marks them vision).`, { status: 409, suggestions });
}

function iso(now = Date.now()) { return new Date(now).toISOString(); }
function readJson(path, fallback = null) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } }
function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}
function clip(value, max = 160) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
function isDirectory(path) { try { return statSync(path).isDirectory(); } catch { return false; } }

// A broken local pipe alone says nothing about connectivity. Only the provider's
// diagnostic counts here, never the prompt, run notes or a model's guess.
const STARTUP_NETWORK_ERROR = /\b(?:ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ETIMEDOUT|network (?:error|failure|timeout|(?:is )?unreachable)|connection (?:refused|reset|timed out)|DNS (?:error|lookup failed)|error sending request for url)\b/i;
const STARTUP_HTTP_ERROR = /\b(?:HTTP(?:\/[\d.]+)?\s+(?:429|5\d\d)|too many requests|rate[- ]limited|rate[- _]limit[ _-](?:exceeded|reached|error)|hit (?:your |the )?(?:rate|usage) limit)\b/i;
// A setup error may quote a server name like "rate-limited" or follow a network warning.
const STARTUP_SETUP_ERROR = /\b(?:ENOENT|EACCES|invalid (?:transport|value|TOML|config(?:uration)?)|unknown variant|failed to parse|(?:error (?:loading|parsing|reading)|failed to (?:load|read)) (?:TOML|config(?:uration)?)|(?:TOML|config(?:uration)?)(?: (?:parse|syntax|validation))? error)\b/i;

export function providerStartupFailure({ completionReason, providerThreadId, turnCount, tokens, error }) {
  if (completionReason !== 'provider_error' || providerThreadId || turnCount || tokens?.total || tokens?.pending?.total) return null;
  // Leave room for the exit status and the full bounded stderr tail.
  const needs = String(error || 'The provider failed before its first turn. Check its installation and configuration.').slice(0, 8500);
  const transient = !STARTUP_SETUP_ERROR.test(needs) && (STARTUP_NETWORK_ERROR.test(needs) || STARTUP_HTTP_ERROR.test(needs));
  const cause = transient ? 'transient' : 'access';
  return { cause, confidence: 1, needs, source: 'runtime' };
}

/** Internal Skills workers own their runtime selection and confinement. */
function isSkillsRun(entry) { return ['skill-eval', 'skill-draft'].includes(entry?.confinement?.kind); }

function requireConfinementProvider(entry) {
  if (entry.confinement && entry.confinement.provider !== entry.provider) {
    throw new DispatchError('CONFINEMENT_PROVIDER_MISMATCH', `Confinement was built for ${entry.confinement.provider || 'an unknown provider'}, but the run uses ${entry.provider}. The run was refused.`, { status: 409 });
  }
}

/** A skill-evaluation run: its own prompt, result, memory and escalation rules. */
export function isEvalRun(entry) { return entry?.confinement?.kind === EVAL_CONFINEMENT; }

/**
 * Keep an evaluation run's tool calls (one entry per call id: a later update of the same call replaces its earlier
 * one, so a command's "done" with its exit code wins over its "started") and the catalog its init named. Bounded.
 */
export function recordEvalCalls(liveState, payload = {}) {
  const init = evalInitOf(payload);
  if (init && !liveState.evalInit) liveState.evalInit = init;
  const calls = evalToolCallsOf(payload);
  if (!calls.length) return;
  if (!liveState.evalCalls) { liveState.evalCalls = []; liveState.evalCallIndex = new Map(); }
  for (const call of calls) {
    const key = call.id ? `${call.tool}:${call.id}` : null;
    const at = key ? liveState.evalCallIndex.get(key) : undefined;
    if (at !== undefined) {
      const prev = liveState.evalCalls[at];
      // An update without the input (an OpenCode part's later state) keeps the input seen first.
      liveState.evalCalls[at] = { ...prev, ...call, input: call.input && Object.keys(call.input).length ? call.input : prev.input };
      continue;
    }
    if (liveState.evalCalls.length >= 300) return;
    if (key) liveState.evalCallIndex.set(key, liveState.evalCalls.length);
    liveState.evalCalls.push(call);
  }
}

/** One-line human summary of a provider stream event (used for transcript tails). */
export function summarizeProviderEvent(payload = {}) {
  const event = payload.event || {};
  const eventType = payload.eventType || event.type || '';
  if (eventType === 'synabun.user_prompt') return `user: ${clip(event.text, 200)}`;
  if (eventType === 'synabun.permission_request') return `permission requested: ${event.toolName || event.kind || 'tool'} ${clip(JSON.stringify(event.input || {}), 120)}`;
  if (eventType === 'synabun.permission_resolved') return `permission ${event.behavior || 'resolved'}: ${event.toolName || ''}`;
  if (eventType === 'synabun.error') return `error: ${clip(event.message, 200)}`;
  if (eventType === 'synabun.confinement') return describeConfinementEvent(event);
  if (payload.provider === 'claude-code') {
    if (event.type === 'assistant') {
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      const lines = [];
      for (const block of blocks) {
        if (block?.type === 'text' && block.text?.trim()) lines.push(`assistant: ${clip(block.text, 200)}`);
        else if (block?.type === 'tool_use') lines.push(`tool: ${block.name}(${clip(JSON.stringify(block.input || {}), 140)})`);
      }
      return lines.length ? lines.join('\n') : null;
    }
    if (event.type === 'user') {
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      const results = blocks.filter((block) => block?.type === 'tool_result');
      if (!results.length) return null;
      return results.map((block) => {
        const content = typeof block.content === 'string' ? block.content
          : Array.isArray(block.content) ? block.content.map((c) => c?.text || '').join(' ') : '';
        return `${block.is_error ? 'tool_error' : 'tool_result'}: ${clip(content, 160)}`;
      }).join('\n');
    }
    if (event.type === 'result') return `result(${event.subtype || 'unknown'}): ${clip(event.result, 200)}`;
    if (event.type === 'system' && event.subtype === 'init') return `system: session ${event.session_id || ''} model ${event.model || ''}`;
    return null;
  }
  if (payload.provider === 'codex') {
    if (event.type === 'item.completed' || event.type === 'item.started') {
      const item = event.item || {};
      const phase = event.type === 'item.started' ? 'started' : 'done';
      if (item.type === 'agent_message') return phase === 'done' ? `assistant: ${clip(item.text, 200)}` : null;
      if (item.type === 'command_execution') return `command ${phase}: ${clip(item.command, 140)}${item.exit_code !== undefined && phase === 'done' ? ` (exit ${item.exit_code})` : ''}`;
      if (item.type === 'file_change') return `file_change ${phase}: ${clip((item.changes || []).map((c) => c.path).join(', '), 160)}`;
      if (item.type === 'mcp_tool_call') return `tool ${phase}: ${item.server || ''}.${item.tool || ''}`;
      if (item.type === 'reasoning') return null;
      if (item.type === 'web_search') return `web_search: ${clip(item.query, 120)}`;
      return `${item.type || 'item'} ${phase}`;
    }
    if (event.type === 'turn.completed') return `turn completed${event.usage ? ` (in ${event.usage.input_tokens || 0} / out ${event.usage.output_tokens || 0} tokens)` : ''}`;
    if (event.type === 'turn.failed') return `error: ${clip(event.error?.message, 200)}`;
    if (event.type === 'error') return `error: ${clip(event.message, 200)}`;
    return null;
  }
  if (payload.provider === 'opencode') {
    if (/^message[.:]part[.:]updated$/i.test(eventType)) {
      const part = event.part || {};
      if (part.type === 'tool') return `tool: ${part.tool || part.name || 'tool'} ${part.state?.status || ''}`.trim();
      return null;
    }
    if (eventType === OPENCODE_RETRY_EVENT && event.retry?.pending) return formatOpenCodeRetryNote(event.retry);
    if (/^session[.:]idle$/i.test(eventType)) return 'turn completed';
    if (/^session[.:]error$/i.test(eventType)) return `error: ${clip(event.error?.message || event.error || 'session error', 200)}`;
    if (/permission\.asked/i.test(eventType)) return `permission asked: ${event.permission || event.type || ''}`;
    if (/question\.asked/i.test(eventType)) return `question asked: ${clip((event.questions || []).map((q) => q.question).join(' | '), 200)}`;
    return null;
  }
  if (payload.provider === 'antigravity') {
    // eventType is the ACP session/update kind; event the update as the agent sent it.
    if (eventType === 'agent_message_chunk') {
      const text = event.content?.type === 'text' ? event.content.text : '';
      return text && String(text).trim() ? `assistant: ${clip(text, 200)}` : null;
    }
    if (eventType === 'tool_call') return `${acpToolNoun(event)} started: ${acpToolDetail(event)}`;
    if (eventType === 'tool_call_update') {
      // Only the end of a call: its start was the tool_call line, its progress says nothing new.
      if (event.status !== 'completed' && event.status !== 'failed') return null;
      return `${acpToolNoun(event)} ${event.status === 'failed' ? 'failed' : 'done'}: ${acpToolDetail(event)}`;
    }
    if (eventType === 'plan') {
      const entries = Array.isArray(event.entries) ? event.entries : [];
      if (!entries.length) return null;
      const done = entries.filter((step) => step?.status === 'completed').length;
      const current = entries.find((step) => step?.status === 'in_progress');
      return `plan: ${done}/${entries.length} done${current?.content ? `, now ${clip(current.content, 120)}` : ''}`;
    }
    if (eventType === 'synabun.provider_exit') {
      const how = event.signal ? ` (${event.signal})` : event.code !== null && event.code !== undefined ? ` (code ${event.code})` : '';
      return `error: Antigravity exited${how}${event.error ? `: ${clip(event.error, 160)}` : ''}`;
    }
    return null;
  }
  return null;
}

/** What an ACP tool call is, for a transcript line: command, file_change or tool (Codex's words). */
function acpToolNoun(call = {}) {
  const kind = String(call.kind || '');
  // agy names an MCP call call_mcp_tool, kind `execute`: it is a tool, never a command.
  if (call.name === 'call_mcp_tool' || (call.rawInput && typeof call.rawInput === 'object' && call.rawInput.ServerName && call.rawInput.ToolName)) return 'tool';
  if (kind === 'execute') return 'command';
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'file_change';
  return 'tool';
}
/** The command, the paths or the title of an ACP tool call; its id when an update carries none of them. */
function acpToolDetail(call = {}) {
  const input = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  if (input.ServerName && input.ToolName) return clip(`${input.ServerName}_${input.ToolName}`, 140);
  const command = call.kind === 'execute' ? acpCommandOf(call) : '';
  if (command) return clip(command, 140);
  const paths = (Array.isArray(call.locations) ? call.locations : []).map((location) => location?.path).filter((path) => typeof path === 'string' && path);
  if (paths.length && call.kind !== 'execute' && call.kind !== 'fetch') return clip(paths.join(', '), 160);
  if (call.title) return clip(call.title, 140);
  return call.toolCallId ? `call ${String(call.toolCallId).slice(0, 12)}` : (call.kind || 'tool');
}

// The old five-cap keys a config file may still hold: never limits (the budget planner owns the money).
const LEGACY_BUDGET_LIMITS = new Set(['defaultBudgetUsd', 'maxBudgetUsd', 'sessionWarnUsd', 'sessionSoftBudgetUsd', 'sessionHardBudgetUsd', 'brainBudgetUsd', 'budgetVersion', 'budgetUpdatedAt']);
function mergeLimits(overrides = {}) {
  const limits = { ...DEFAULT_LIMITS, perProvider: { ...DEFAULT_LIMITS.perProvider } };
  for (const [key, value] of Object.entries(overrides || {})) {
    if (LEGACY_BUDGET_LIMITS.has(key)) continue;
    if (key === 'perProvider' && value && typeof value === 'object') Object.assign(limits.perProvider, value);
    else if (value !== undefined && value !== null) limits[key] = value;
  }
  return limits;
}

const r4 = (value) => Number((Number(value) || 0).toFixed(4));
const usd = (value) => `$${(Number(value) || 0).toFixed(2)}`;
// How sure a run's cost is, weakest last: a run shows the weakest basis any of its turns had.
const COST_BASIS_RANK = { none: 0, tokens: 1, free: 2, reported: 3, estimated: 4, unpriced: 5 };
function weakerBasis(current, next) {
  if (!next) return current || 'none';
  return (COST_BASIS_RANK[next] ?? 0) > (COST_BASIS_RANK[current] ?? 0) ? next : (current || 'none');
}
function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  return ['input_tokens', 'output_tokens', 'reasoning_tokens'].reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);
}
/** The keys of a Codex thread's running usage total that are differenced (its total_tokens is input + output). */
const CODEX_TOTAL_KEYS = CODEX_USAGE_KEYS.filter((key) => key !== 'total_tokens');
/** OpenCode message tokens ({ input, output, reasoning, cache: { read, write } }) → usage keys. */
function openCodeUsage(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  return {
    input_tokens: Number(tokens.input) || 0, output_tokens: Number(tokens.output) || 0, reasoning_tokens: Number(tokens.reasoning) || 0,
    cache_read_input_tokens: Number(tokens.cache?.read) || 0, cache_write_input_tokens: Number(tokens.cache?.write) || 0,
  };
}
/** A message that is one JSON object (bare, or inside a single code fence), else null. */
function parseJsonObject(text) {
  const raw = String(text || '').trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  let value = null;
  try { value = JSON.parse(fence ? fence[1] : raw); } catch { return null; }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * @param {object} deps  see plan §1.4; everything is injected so the module is unit-testable.
 */
export function createAssistantDispatcher({
  getRuntime,
  skillBroker = null,
  resolveExternalTools = () => ({ names: [], disabled: [] }),
  dataDir,
  loopDir = null,
  broadcastSync = () => {},
  observeSkillEvent = () => {},
  completeSkillUsage = () => {},
  log = () => {},
  // How long the resumes of one start wait for the browser extension, which reconnects by itself after a restart.
  resumeBrowserWaitMs = 90_000,
  resumeBrowserPollMs = 1_000,
  PACKAGE_ROOT = process.cwd(),
  findCodexAccount = () => null,
  getCodexAccount = () => null,
  CODEX_DEFAULT_HOME = null,
  claudeAccounts = null,
  // The Claude account a Claude Code worker uses when its dispatch names none (the user's choice, read live).
  claudeWorkerAccount = () => null,
  // lib/codex-accounts.js (unusableReason) and the Codex account a worker gets when a dispatch names none.
  codexAccounts = null,
  accountUsage = null,
  codexWorkerAccount = () => null,
  // The Protect workers setting (lib/worker-guard-setting.js) as a run starts: 'enforce' | 'warn' | 'off'.
  workerGuard = () => WORKER_GUARD_DEFAULT,
  // SynaBun's own port: a guarded worker's shell may not call it (lib/worker-confinement.js).
  serverPort = null,
  // The ports SynaBun keeps for its OpenCode serves ({ from, to }): a guarded worker's shell calls none of them.
  localPortRange = null,
  toolListOptions = () => ({}),
  acquireLoopBrowserAndTab = null,
  // A run's own MoreLogin profile (agent_dispatch morelogin_profile). resolveBrowserProfile(ref) → { envId, name } for
  // an id or a name MoreLogin lists (it throws with status / code for an unknown, ambiguous or Firefox-type one);
  // pinBrowserProfile(runId, envId, name) makes it the run's pin before its tab is acquired (server.js
  // pinRunMoreLoginProfile: the pin a schedule's run is launched with). Without them a dispatch that names a
  // profile is refused, never started in the default browser.
  resolveBrowserProfile = null,
  pinBrowserProfile = null,
  releaseSharedBrowserTab = async () => {},
  reconcileKeepAwake = () => {},
  memory = null,
  detectProject = () => 'global',
  limits: limitOverrides = {},
  now = Date.now,
  // The timer that stops a turn when its run's work time reaches max_minutes (tests fire it by hand).
  workTimers = { set: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; }, clear: (timer) => clearTimeout(timer) },
  randomId = () => randomBytes(16).toString('hex'),
  strictResult = true,
  // Routing (assistant-router.js) and the model catalog (assistant-catalog.js);
  // both optional so the dispatcher still works (and tests) without them.
  router = null,
  catalog = null,
  // Computer use (lib/desktop/service.js): { isSupported(), isReady(), setupState(),
  // sessionAllows(sessionId), mintGrant(meta), revokeFor({runId}), releaseOwner({runId}) }.
  desktop = null,
  // Jev (assistant-jev.js): { workerOutcome(input, ask, ctx), annotate(logId, outcome) }.
  // Startup failures are classified from runtime evidence even without Jev.
  judge = null,
  // Clarification (assistant-clarify.js): { forDispatch(sessionId, { briefId, independent }) }.
  // A brain's dispatch waits while its questions are open and carries the user's brief.
  clarifier = null,
  // agents-p1: the agent resolver (lib/agents/resolve.js createAgentResolver, or what returns one). A dispatch's
  // agent_ref is resolved through it at intake. Default: the one server.js set for the process (none: such a
  // dispatch is refused, AGENTS_UNAVAILABLE; a dispatch without agent_ref never asks).
  agents = getAgentResolver,
  // Live limit overrides (assistant-config.json `limits`, re-read on every check), the brain's own
  // spend per assistant session (the runtime: its total, and by the provider it ran on) and list
  // prices for Codex usage (assistant-budget.js createModelPricing).
  readLimits = null,
  brainSpend = () => 0,
  brainSpendByProvider = null,
  pricing = null,
  // cli-compat (lib/cli-compat/monitor.js beforeSpawn): what a new run on `provider` is told when that provider's CLI
  // was updated to a version that failed SynaBun's check: null (go ahead), or { code, message, version, rollback }.
  cliGate = () => null,
  // The session budget (assistant-budget-planner.js createBudgetPlanner): the setting, each
  // session's provider shares, the checkpoints that divide what is left again. Without one the
  // dispatcher keeps a planner of its own on the default budget ($25, no Jev).
  budget: budgetPlanner = null,
  // Exact token accounting (assistant-usage.js): the ledger (createUsageLedger) and the task of
  // the brain turn in progress, (assistantSessionId) => taskId | null. Both optional: without
  // them the meters still run for cost and the run's own numbers, and nothing is written.
  usage: ledger = null,
  currentTask = null,
  // Remote sessions (lib/remote-policy.js): the session's policy, or null, and
  // the registered project paths a remote session's workers must run in.
  sessionPolicy = getSessionPolicy,
  registeredProjects = () => readRegisteredProjects(),
  // The project's Style Guide for a run's prompt (lib/style-guide/store.js): (cwd, taskClass) =>
  // { summary, designPath, tokenFiles, proposals } | null. Reads <dataDir>/style-guides.
  loadStyleGuide = (cwd, taskClass) => loadStyleGuideForRun(cwd, taskClass, { dataDir }),
  // The session's Test density (assistant-test-density.js): (assistantSessionId) => level | null.
  // Read when a prompt is composed; null or an unknown value is the default level.
  testDensity = () => null,
  // agents-p4: the session's Agent density (lib/agents/density.js): (assistantSessionId) => level | null. How many
  // workers one task may get; the team scheduler (lib/teams/scheduler.js) asks the dispatcher for it and enforces it.
  agentDensity = () => null,
  // After a restart, resolves once this server answers its workers (a resumed CLI connects to SynaBun's MCP as it
  // starts): runs are resumed only then. null: at once.
  serverReady = null,
  // The coordination service (lib/coordination/service.js): the durable log run events go to, the follow-up outbox
  // and typed waits. Given none, the dispatcher takes the one server.js shares (shareCoordinationService), else it
  // keeps its own in memory (a test: nothing survives the process).
  coordination: givenCoordination = null,
} = {}) {
  if (typeof getRuntime !== 'function') throw new Error('createAssistantDispatcher requires getRuntime()');
  if (!dataDir) throw new Error('createAssistantDispatcher requires dataDir');
  const limits = mergeLimits(limitOverrides);
  /**
   * Re-read the live limits (the Budget tab writes assistant-config.json): a
   * change applies to the next dispatch, follow-up, turn end and metered step
   * without a restart. `limits` stays the same object (dispatcher.limits).
   */
  function refreshLimits() {
    if (typeof readLimits !== 'function') return limits;
    let fresh = null;
    try { fresh = readLimits(); } catch { fresh = null; }
    if (!fresh || typeof fresh !== 'object') return limits;
    const next = mergeLimits({ ...limitOverrides, ...fresh });
    for (const key of Object.keys(next)) limits[key] = next[key];
    return limits;
  }
  const registryPath = resolve(dataDir, 'assistant-dispatches.json');
  // ── Agents P2: durable messaging ───────────────────────────────────────────
  const sharedCoordination = givenCoordination || sharedCoordinationService();
  const coordination = sharedCoordination || createCoordinationService({ log: (tag, detail) => log(null, tag, detail) });
  // A run's transcript tail and the whole text of its last turn, kept on disk: <dataDir>/run-tails/<runId>.*.json.
  const tails = createRunTailStore({ dir: resolve(dataDir, 'run-tails'), log: (tag, detail) => log(null, tag, detail) });
  // What image / video creation runs generated, and design runs' screenshots: <dataDir>/media/<runId>/<n>-<name>.
  const mediaRoot = resolve(dataDir, 'media');
  // Scratch retention also owns empty folders: an empty directory can still be a process's cwd.
  const scratchRoot = resolve(dataDir, 'scratch');
  /** A known task class, else null. */
  const knownClass = (value) => (Object.prototype.hasOwnProperty.call(TASK_CLASS_META, String(value || '')) ? String(value) : null);
  const entries = new Map();          // runId → entry (persisted shape)
  const pendingSingleClaims = new WeakMap(); // Only until this route's worker starts (including time in the queue).
  const live = new Map();             // runId → live state (in-memory only)
  const listeners = new Set();
  const queue = [];                   // runIds in FIFO order (state 'queued')
  const idempotency = new Map();      // `${sessionId}:${key}` → { runId, at }
  const sessionBudgetWarned = new Map();   // assistantSessionId → the warning threshold it fired at
  const sessionBudgetExceeded = new Map(); // assistantSessionId → the hard cap it was stopped at
  // Usage meters (assistant-usage.js), apart from the live state: a Claude result can arrive
  // after its turn was aborted or its run left the list.
  const meters = new Map();           // runId → { claude, codex, opencode }
  // The session budget: the injected planner, else one of the dispatcher's own on the default budget.
  const budget = budgetPlanner || createBudgetPlanner({ spendOf: (id) => providerSpend(id) });
  // `${sessionId}:${provider}` → a share check in flight (a re-split may take Jev's timeout).
  const shareChecks = new Map();
  let persistTimer = null;
  let stalledTimer = null;
  let unsubscribeRuntime = null;
  // A server restart: the runs this start resumes (resumeOnBoot), and the ones it ends whose end is said once the
  // Assistant listens (both filled by loadRegistry). Follow-ups sent to a run while it is away wait here for it.
  const bootResumes = [];
  const bootInterrupts = [];
  // ── Agents P2: follow-ups wait in the coordination store's outbox ──────────
  // Text sent to a run while it works, or while a restart has it away (suspended / resuming), used to sit in arrays
  // in memory. Now each is a row of the outbox: it survives a restart, keeps its place, is marked sent in the step
  // that hands it to the run's provider, and the queue refuses more than its bound.
  /** Queue a follow-up for a run → { id, position }. Throws FOLLOW_UP_QUEUE_FULL (409) at the bound. */
  async function queueFollowUp(entry, item) {
    try {
      return await coordination.followUps.enqueue({ runId: entry.runId, text: item.text, sessionId: entry.assistantSessionId || null, origin: item.origin, taskId: item.taskId, at: item.at });
    } catch (error) {
      if (error?.code === 'OUTBOX_FULL') {
        throw new DispatchError('FOLLOW_UP_QUEUE_FULL', `Run ${entry.runId} already has ${error.queued} follow-up${error.queued === 1 ? '' : 's'} waiting (at most ${error.limit}). Wait until it took some (agent_wait), or send one message that says it all.`, { status: 409, queued: error.queued, limit: error.limit });
      }
      throw new DispatchError('FOLLOW_UP_NOT_QUEUED', `The follow-up for run ${entry.runId} could not be queued: ${error?.message || error}`, { status: 500 });
    }
  }
  /** The run's oldest follow-up not handed to its provider yet ({ id, kind: 'follow-up', text, origin, taskId, at }), or null. */
  async function nextFollowUp(runId) {
    try { return await coordination.followUps.next(runId); } catch { return null; }
  }
  function followUpCount(runId) {
    try { return coordination.followUps.cachedCount(runId); } catch { return 0; }
  }
  /** The run will take no more follow-ups (it ended, was stopped, did not resume): they leave the queue → the items. */
  async function cancelFollowUps(runId) {
    try { return await coordination.followUps.cancel(runId); } catch { return []; }
  }
  /** After a restart: follow-ups queued for runs that are gone or ended reach nobody. Their run's notes say so. */
  async function settleOrphanFollowUps() {
    let runIds = [];
    try { runIds = await coordination.followUps.runs(); } catch { runIds = []; }
    for (const runId of runIds) {
      const entry = entries.get(runId);
      if (entry && !TERMINAL_STATES.has(entry.state)) continue;
      const dropped = await cancelFollowUps(runId);
      if (entry && dropped.length) entry.notes = [...(Array.isArray(entry.notes) ? entry.notes : []), `${dropped.length} queued follow-up${dropped.length === 1 ? '' : 's'} not delivered: the run ended first (the first: "${clip(dropped[0].text, 160)}")`];
    }
  }
  const resumeInProgress = new Set(); // runIds resumeRun works on (they hold their slot; the others waiting do not)
  let resumeBrowserDeadline = 0; // one deadline per start: every run waits for the same extension
  // The server is going down (suspendForShutdown ran): a resume under way stops where it is, for the next start.
  let closing = false;

  // ── persistence ────────────────────────────────────────────────────────────
  /** Why the original provider account of a run cannot be used now ('' when it can, or the provider has no accounts). */
  function providerAccountUnusable(accountId, provider = 'claude-code', entry = null) {
    // OpenCode and Antigravity sign in inside their own CLI: SynaBun keeps no account of theirs.
    if (provider !== 'codex' && provider !== 'claude-code') return '';
    if (provider === 'codex') {
      const home = codexAccounts?.homeFor?.(accountId);
      if (home && entry?.codexHome && resolve(home) !== resolve(entry.codexHome)) return 'its CODEX_HOME changed';
      return codexAccounts?.unusableReason?.(accountId) || '';
    }
    try { return typeof claudeAccounts?.unusableReason === 'function' ? String(claudeAccounts.unusableReason(accountId || 'default') || '') : ''; } catch (error) { return error?.message || 'it could not be read'; }
  }
  function loadRegistry() {
    const rows = readJson(registryPath, []);
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row?.runId) continue;
      let entry = { ...row };
      try {
        entry = readStoredToolListRecord(row, toolListOptions());
        entry.toolsRequested = row.toolsRequested !== undefined ? row.toolsRequested : storedToolList(row, toolListOptions());
        dispatchTools({ tools: entry.toolsRequested ?? undefined });
        if (row.rawSpec) entry.rawSpec = toolListRecord(row.rawSpec, toolListOptions());
        if (!entry.tools) entry.tools = launchTools(dispatchTools({ ...entry, tools: entry.toolsRequested ?? undefined }));
      } catch (error) {
        entry.tools = []; entry.toolsRequested = [];
        entry.toolListError = { code: error.code, message: error.message, original: row.tools ?? row.mcpProfile };
        delete entry.mcpProfile; delete entry.rawSpec;
        delete entry.heldAgent;
        entry.state = 'failed'; entry.completionReason = 'tools_invalid';
      }
      // A failure cause being judged when the server went down is never coming.
      delete entry.judging;
      // When the server was last seen with the run live: its last update, or the last beat() after it.
      const lastSeen = Math.max(Date.parse(entry.updatedAt || '') || 0, Math.min(now(), Date.parse(entry.aliveAt || '') || 0));
      delete entry.aliveAt;
      // A turn cut off by the restart worked until then (as far as anything shows).
      if (entry.workingSince) {
        entry.workMs = workUsedMs(entry, Math.max(Date.parse(entry.workingSince) || 0, lastSeen));
        entry.workingSince = null;
      }
      // A run the last shutdown could not suspend ended then (suspendForShutdown): it is said now, as a refusal here is.
      if (entry.refusedAtShutdown) {
        delete entry.refusedAtShutdown;
        if (entry.resumeRefused && TERMINAL_STATES.has(entry.state)) bootInterrupts.push(entry.runId);
      }
      if (ACTIVE_STATES.has(entry.state)) {
        // What the restart cut off: a run the last shutdown suspended, one a crash left working (no shutdown ran), or
        // one a restart caught while it resumed. A native worker that may continue is resumed (resumeOnBoot);
        // everything else ends as interrupted, as every cut-off run did before, with why in its notes.
        const candidate = entry.state === 'suspended' || entry.state === 'resuming' || SUSPENDABLE_STATES.has(entry.state);
        // A crash suspended nothing: such a run was left when the server was last seen with it.
        const crashed = candidate && entry.state !== 'suspended' && entry.state !== 'resuming';
        const leftAt = crashed ? iso(lastSeen || now()) : null;
        const why = candidate
          ? resumeRefusal(crashed ? { ...entry, suspendedAt: leftAt } : entry, { now: now(), workLeftMs: workLeftMs(entry), isDirectory, accountUnusable: providerAccountUnusable })
          : null;
        if (candidate && !why) {
          if (crashed) {
            entry.suspendedAt = leftAt;
            entry.suspendReason = 'server_restart';
            entry.crashed = true;
          }
          entry.state = 'resuming';
          entry.turnState = 'resuming';
          entry.pending = [];
          bootResumes.push(entry.runId);
        } else {
          entry.state = 'interrupted';
          entry.completionReason = entry.completionReason || 'server_restart';
          entry.finishedAt = entry.finishedAt || iso(now());
          entry.pending = [];
          entry.turnState = 'terminal';
          if (why) {
            entry.notes = [...(Array.isArray(entry.notes) ? entry.notes : []), `not resumed: ${why}`];
            entry.resumeRefused = why;
            bootInterrupts.push(entry.runId);
          }
          closeUsageState(entry);
        }
      }
      entries.set(entry.runId, entry);
    }
  }
  function persist({ force = false } = {}) {
    const write = () => {
      const rows = [...entries.values()]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const active = rows.filter((row) => ACTIVE_STATES.has(row.state));
      const terminal = rows.filter((row) => !ACTIVE_STATES.has(row.state));
      const retained = [...active, ...terminal.slice(0, Math.max(0, limits.retention - active.length))];
      const retainedIds = new Set(retained.map((row) => row.runId));
      for (const row of terminal) if (!retainedIds.has(row.runId)) { entries.delete(row.runId); live.delete(row.runId); meters.delete(row.runId); tails.remove(row.runId); }
      try { writeJsonAtomic(registryPath, retained); } catch (error) { log(null, 'assistant:registry-error', error?.message || String(error)); }
    };
    if (force) { if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; } write(); return; }
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = null; write(); }, 200);
    persistTimer.unref?.();
  }
  /**
   * Every minute, on each live run (a worker up or about to be): the server is alive with it now (aliveAt, saved, not an
   * update). After a crash loadRegistry measures from it, which can be long after the run's last update (a warm worker
   * idle for a follow-up, a long silent turn).
   */
  function beat() {
    const at = iso(now());
    let alive = 0;
    for (const entry of entries.values()) {
      if (!ACTIVE_STATES.has(entry.state) || WAITING_STATES.has(entry.state)) continue;
      entry.aliveAt = at;
      alive += 1;
    }
    if (alive) persist();
  }

  // ── views + events ─────────────────────────────────────────────────────────
  /** The task of a live run's turn in progress (or the last one it started); null for a run that ended or has not started one. */
  function turnTaskOf(entry) {
    return (ACTIVE_STATES.has(entry.state) ? live.get(entry.runId)?.usageTurn?.taskId : null) || null;
  }
  /**
   * What a usage packet needs about one run, straight from the registry entry. The gauge asks
   * several times a second, for every run of the task: no full view, no ledger read and no memory
   * lookup (get() does all three).
   */
  function peek(runId) {
    const entry = entries.get(String(runId || '')) || null;
    if (!entry) return null;
    const at = now();
    return {
      runId: entry.runId, title: entry.title || null, state: entry.state, turnState: entry.turnState || null,
      taskId: entry.taskId || null, turnTaskId: turnTaskOf(entry), provider: entry.provider || null, model: entry.model || null,
      maxMinutes: entry.maxMinutes ?? null, workMs: workUsedMs(entry, at), workLeftMs: workLeftMs(entry, at),
    };
  }
  function view(entry) {
    if (!entry) return null;
    const runtimeRun = safeRuntime()?.get?.(entry.runId) || null;
    const at = now();
    const startedAt = entry.startedAt || entry.createdAt;
    const end = entry.finishedAt ? new Date(entry.finishedAt).getTime() : at;
    const elapsedMs = startedAt ? Math.max(0, end - new Date(startedAt).getTime()) : 0;
    // The brief goes to the worker's prompt; views name it only. The meters' state stays inside, and so does what a
    // resume after a restart needs (resumeInfo: the CLI's pid, the turn in progress); `resumes` counts them.
    // agents-p4: a team slice's brief (the TEAM block's content) goes to the worker's prompt; views carry `team` only.
    const { heldAgent: _heldAgent, rawSpec: _rawSpec, brief: _brief, usageState: _usageState, resumeInfo: _resumeInfo, crashed: _crashed, refusedAtShutdown: _refusedAtShutdown, aliveAt: _aliveAt, teamBrief: _teamBrief, ...rest } = entry;
    return {
      ...rest,
      tools: toolsView({ ...entry, tools: runtimeRun?.tools ?? entry.tools }),
      resumes: Number(entry.resumes) || 0,
      briefId: entry.brief?.briefId || null,
      taskId: entry.taskId || null,
      // The task of the turn in progress (or the last one started): a follow-up may work for a
      // later task than the run's own. null once the run has ended.
      turnTaskId: turnTaskOf(entry),
      tokens: tokensView(entry),
      status: runStatusFromState(entry.state),
      completedAt: entry.finishedAt || null,
      removed: !!entry.removedAt,
      route: entry.route || null,
      escalation: entry.escalation || null,
      modelInfo: entry.modelInfo || null,
      usesComputer: !!entry.usesComputer,
      awaitingRoute: entry.state === 'awaiting_route',
      dispatchId: entry.runId,
      active: ACTIVE_STATES.has(entry.state),
      terminal: TERMINAL_STATES.has(entry.state),
      outcome: entry.lastResult?.status || null,
      // The wall clock since the run started (reports use it); max_minutes counts work time only.
      elapsedMs,
      // Work time used and left of max_minutes; workingSince is when the turn in progress started
      // working (null while the run is queued, idle between turns or waiting on a permission).
      workMs: workUsedMs(entry, at),
      workLeftMs: workLeftMs(entry, at),
      workingSince: entry.workingSince || null,
      turnCount: Array.isArray(entry.turns) ? entry.turns.length : 0,
      // The turn whose result this view carries: what a brain has read once it sees it.
      resultTurn: (Array.isArray(entry.turns) ? entry.turns.at(-1)?.n : null) ?? 0,
      // A steer (steerRun) waits for its turn: true from the steer to the start of the turn that carries it.
      steering: !!(live.get(entry.runId)?.steer || live.get(entry.runId)?.earlySteer),
      // How the last turn ended when it did not end with a result: 'steered' (a steer cut it), else null.
      turnEndReason: (Array.isArray(entry.turns) ? entry.turns.at(-1)?.endReason : null) || null,
      pending: Array.isArray(entry.pending) ? entry.pending : [],
      runtime: runtimeRun ? {
        status: runtimeRun.status, turnState: runtimeRun.turnState, stoppedReason: runtimeRun.stoppedReason,
        error: runtimeRun.error, claimedBy: runtimeRun.claimedBy, providerSessionId: runtimeRun.providerSessionId,
        providerThreadId: runtimeRun.providerThreadId,
        ...((runtimeRun.antigravityHome || entry.resumeInfo?.antigravityHome || entry.antigravityHome) ? { antigravityHome: runtimeRun.antigravityHome || entry.resumeInfo?.antigravityHome || entry.antigravityHome } : {}),
        ...((runtimeRun.retry || entry.runtime?.retry) ? { retry: { ...(runtimeRun.retry || entry.runtime.retry) } } : {}),
      } : (entry.runtime || null),
      providerSessionId: runtimeRun?.providerSessionId || entry.providerSessionId || null,
      providerThreadId: runtimeRun?.providerThreadId || entry.providerThreadId || null,
      ...((runtimeRun?.antigravityHome || entry.resumeInfo?.antigravityHome || entry.antigravityHome) ? { antigravityHome: runtimeRun?.antigravityHome || entry.resumeInfo?.antigravityHome || entry.antigravityHome } : {}),
    };
  }
  function safeRuntime() { try { return getRuntime(); } catch { return null; } }

  // ── work clock (max_minutes) ───────────────────────────────────────────────
  // A run's max_minutes counts the time it works: a turn, from its start to its end (result,
  // failure, stop, cap), the result-retry turn included. Time queued before the start, idle between
  // turns and blocked on a relayed permission or question (those waits have their own timeouts)
  // does not count. entry.workMs holds the closed stretches; entry.workingSince the start of the
  // open one. While a turn works, a timer on the work time left stops a turn that hangs.
  function workUsedMs(entry, at = now()) {
    const since = entry.workingSince ? Date.parse(entry.workingSince) : NaN;
    return (Number(entry.workMs) || 0) + (Number.isFinite(since) ? Math.max(0, at - since) : 0);
  }
  function workLeftMs(entry, at = now()) {
    const capMs = (Number(entry.maxMinutes) || limits.defaultMaxMinutes) * 60_000;
    return Math.max(0, capMs - workUsedMs(entry, at));
  }
  function startWork(entry, liveState) {
    if (!liveState || liveState.dead || entry.workingSince) return;
    entry.workingSince = iso(now());
    armWorkCap(entry, liveState);
  }
  function pauseWork(entry, liveState = live.get(entry.runId)) {
    if (liveState?.workTimer) { workTimers.clear(liveState.workTimer); liveState.workTimer = null; }
    if (!entry.workingSince) return;
    entry.workMs = workUsedMs(entry);
    entry.workingSince = null;
  }
  function armWorkCap(entry, liveState) {
    if (liveState.workTimer) workTimers.clear(liveState.workTimer);
    liveState.workTimer = workTimers.set(() => {
      liveState.workTimer = null;
      if (!entry.workingSince || liveState.dead || TERMINAL_STATES.has(entry.state)) return;
      if (workLeftMs(entry) > 0) { armWorkCap(entry, liveState); return; }
      pauseWork(entry, liveState);
      entry.notes.push(`stopped: its ${entry.maxMinutes} minutes of work time were used up`);
      stop(entry.runId, 'time_cap').catch(() => {});
    }, workLeftMs(entry));
  }

  function touch(entry) { entry.version = (Number(entry.version) || 0) + 1; entry.updatedAt = iso(now()); }
  async function emit(entry, reason, extra = {}, transition = null) {
    touch(entry);
    if (!transition) persist({ force: TERMINAL_STATES.has(entry.state) });
    const payload = { type: 'assistant:dispatch', reason, run: view(transition ? { ...entry, ...transition } : entry), ...extra };
    // Agents P2: the event goes into the durable log in the step that changed the run, under an id that names it
    // (recording it again stores nothing), before anyone is told. It never throws: the run goes on either way.
    await coordination.recordDispatch(payload);
    if (transition) {
      Object.assign(entry, transition);
      persist({ force: true });
    }
    if (['turn_completed', 'idle', 'failed', 'stopped', 'completed'].includes(reason)) { try { completeSkillUsage(entry); } catch {} }
    try { broadcastSync(payload); } catch {}
    const notified = [];
    for (const listener of listeners) { try { notified.push(Promise.resolve(listener(payload)).catch(() => {})); } catch {} }
    notifyWaiters(entry.runId, reason);
    // A turn can depend on its listeners (e.g. restoring claims). An ended worker can release its slot
    // as soon as its event is recorded and announced, even if a listener is waiting for shutdown.
    if (!TERMINAL_STATES.has(reason)) await Promise.all(notified);
  }

  // ── browser route (a run's browser moved while it works) ───────────────────
  /**
   * The worker's browser session or tab changed while the run lives: SynaBun recovered a lost one, or the worker
   * opened a new one with browser_session create (server.js noteAutomationBrowserRoute). The run record names the
   * route it uses now, so agent_status and the panel never show the dead one. Like markDelivered, persisted WITHOUT a
   * version bump or a waiter wake-up (a route change is not news a waiting brain must stop for); the panel gets the
   * view. Returns false for an unknown, ended or browser-less run.
   */
  function noteBrowserRoute(runId, { browserSessionId = null, browserTabId = null, reason = 'recovered' } = {}) {
    const entry = entries.get(runId);
    if (!entry || !entry.usesBrowser || !ACTIVE_STATES.has(entry.state) || !browserSessionId) return false;
    const sessionId = String(browserSessionId);
    const tabId = browserTabId ? String(browserTabId) : null;
    if (entry.browserSessionId === sessionId && (entry.browserTabId || null) === tabId) return true;
    const was = entry.browserSessionId ? `${entry.browserSessionId}${entry.browserTabId ? ` tab ${entry.browserTabId}` : ''}` : 'none';
    entry.browserSessionId = sessionId;
    entry.browserTabId = tabId;
    if (!Array.isArray(entry.notes)) entry.notes = [];
    entry.notes.push(`browser ${reason === 'created' ? 'replaced by the worker (browser_session create)' : 'recovered by SynaBun'}: session ${sessionId}${tabId ? ` tab ${tabId}` : ''} (was ${was})`);
    persist();
    const payload = { type: 'assistant:dispatch', reason: 'browser_route', run: view(entry) };
    try { broadcastSync(payload); } catch {}
    for (const listener of listeners) { try { listener(payload); } catch {} }
    return true;
  }

  // ── delivery (what the owning brain already read) ──────────────────────────
  /**
   * High-water mark of the run results a brain has read (agent_wait,
   * agent_read, agent_status). The runtime drops `result` / `needs_input`
   * mailbox items at or below it, so a result the brain waited for does not
   * come back as a second turn. Persisted WITHOUT a version bump or an event:
   * a bump would wake `until:'event'` waits. A read by another session is
   * refused; a terminal state read while its cause is still being judged is
   * not recorded (the 'failed' event with the cause is still to come).
   */
  function markDelivered(runId, { turn = 0, state = null, via = null, assistantSessionId = null } = {}) {
    const entry = entries.get(runId);
    if (!entry) return false;
    if (assistantSessionId && entry.assistantSessionId && String(assistantSessionId) !== String(entry.assistantSessionId)) return false;
    const prev = entry.delivered && typeof entry.delivered === 'object' ? entry.delivered : null;
    const n = Math.max(0, Math.floor(Number(turn) || 0));
    const nextTurn = Math.max(Number(prev?.turn) || 0, n);
    let nextState = prev?.state || null;
    if (state && !(TERMINAL_STATES.has(state) && entry.judging)) nextState = String(state);
    if (prev && nextTurn === (Number(prev.turn) || 0) && nextState === (prev.state || null)) return true;
    entry.delivered = { turn: nextTurn, state: nextState, via: via ? String(via) : (prev?.via || null), at: iso(now()) };
    persist();
    return true;
  }
  function deliveryState(runId) {
    const mark = entries.get(runId)?.delivered;
    return mark && typeof mark === 'object' ? { ...mark } : null;
  }
  /**
   * Agents P2: events a brain read through agent_wait until:"event" are settled in its session's mailbox by their
   * ids (never a second turn for them). The log keeps them: the same cursor returns them again. → how many.
   */
  async function markEventsDelivered(assistantSessionId, eventIds) {
    if (!assistantSessionId || !Array.isArray(eventIds) || !eventIds.length) return 0;
    try { return (await coordination.mailbox.ack(String(assistantSessionId), eventIds)).acked; } catch { return 0; }
  }

  // ── waiters (Agents P2: lib/assistant-run-wait.js) ─────────────────────────
  // until 'idle' / 'terminal' read the runs' state; until 'event' waits on typed events of the coordination log
  // after a cursor. A workflow's runs are looked up at every check, so one added later is waited for too.
  const runWaits = createRunWaits({
    entries, view, coordination, now,
    // A failed run whose cause is still being judged is not final yet: its 'failed' event follows.
    isTerminal: (entry) => TERMINAL_STATES.has(entry.state) && !entry.judging,
    waitCapMs: () => limits.waitCapMs,
    fail: (code, message, extra) => new DispatchError(code, message, extra),
  });
  function notifyWaiters() { runWaits.notify(); }

  // ── validation ─────────────────────────────────────────────────────────────
  function suggestModels(catalogValue, provider, model) {
    const rows = catalogValue?.models?.[provider] || [];
    const needle = String(model || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const score = (row) => { const id = String(row.id).toLowerCase().replace(/[^a-z0-9]/g, ''); let s = 0; for (const ch of new Set(needle)) if (id.includes(ch)) s += 1; return s; };
    return [...rows].sort((a, b) => score(b) - score(a)).slice(0, 5).map((row) => row.id);
  }

  /** `taskClass`: the run's class (its route's, else the spec's); image / video creation needs a model that makes the medium. */
  function normalizeSpec(spec = {}, { catalogValue = null, taskClass = null, builtin = false } = {}) {
    const provider = String(spec.provider || '').trim().toLowerCase();
    if (!NATIVE_PROVIDERS.has(provider)) throw new DispatchError('INVALID_PROVIDER', `provider must be one of ${[...NATIVE_PROVIDERS].join(', ')}`);
    const task = String(spec.task || '').trim();
    if (!task) throw new DispatchError('TASK_REQUIRED', 'task is required');
    if (task.length > 20_000) throw new DispatchError('TASK_TOO_LONG', 'task must be at most 20000 characters');
    const cwd = String(spec.cwd || spec.project || PACKAGE_ROOT).trim();
    if (!cwd || !isDirectory(cwd)) throw new DispatchError('CWD_INVALID', `cwd is not a directory: ${cwd}`);
    let permissionPolicy = normalizePermissionPolicy(spec.permissionPolicy);
    let capability = normalizeCapability(spec.capability || 'full');
    const notes = [];
    // "auto" (or nothing) = let routing pick / use the provider default.
    let model = spec.model && String(spec.model).trim() && String(spec.model).trim().toLowerCase() !== 'auto' ? String(spec.model).trim() : null;
    let modelInfo = null;
    let modelContextWindow = null;
    // A provider whose list of switched-off models cannot be read runs nothing (an unknown list is never "nothing
    // is off"): refused with the reason, retryable. Read now, and from the build in hand.
    let unknownReason = null;
    try { unknownReason = typeof catalog?.hiddenUnknownReason === 'function' ? catalog.hiddenUnknownReason(provider) : null; } catch { unknownReason = null; }
    unknownReason ||= catalogValue ? hiddenListUnknown(catalogValue, provider) : null;
    if (unknownReason) {
      const refusal = hiddenListUnknownError(provider, unknownReason);
      throw new DispatchError(refusal.code, refusal.message, { status: refusal.status, retryable: true });
    }
    // Models the user hid (Assistant → Models; Settings → OpenCode) never run.
    if (catalogValue && providerAllHidden(catalogValue, provider)) {
      throw new DispatchError('MODEL_DISABLED', `Every ${provider} model is disabled in the Assistant's Models list. Pick another provider from agent_catalog, or ask the user to enable one (⋯ → Models…).`, { status: 400 });
    }
    // The provider answered and has no model connected (OpenCode's empty `connected` list): nothing can run there.
    if (catalogValue && providerEmpty(catalogValue, provider)) {
      throw new DispatchError('PROVIDER_NOT_CONNECTED', `No ${provider} model is connected. Pick another provider from agent_catalog, or ask the user to connect one.`, { status: 400 });
    }
    if (!model && catalogValue && defaultIsHidden(catalogValue, provider)) {
      if (isSkillsRun(spec)) throw new DispatchError('MODEL_DISABLED', `The ${provider} default model is disabled; the Skills run cannot substitute another model.`, { status: 400 });
      // No model = the provider default, which the user hid: pin the first visible model.
      const pinned = defaultModelRow(catalogValue, provider);
      if (pinned) {
        model = pinned.id;
        notes.push(`the ${provider} default model is disabled; using ${pinned.id}`);
      }
    }
    if (model && catalogValue) {
      const hit = findModel(catalogValue, provider, model);
      const disabled = hit === null ? hiddenModelId(catalogValue, provider, model) : null;
      if (disabled) {
        throw new DispatchError('MODEL_DISABLED', `${provider} model "${disabled}" is disabled in the Assistant's Models list. Pick an enabled model from agent_catalog (provider "${provider}"), or ask the user to enable it there (⋯ → Models…).`, { status: 400, suggestions: suggestModels(catalogValue, provider, model) });
      }
      if (hit === null) {
        throw new DispatchError('MODEL_UNKNOWN', `Unknown ${provider} model "${model}". Pick one from agent_catalog (provider "${provider}"), or omit model for the provider default.`, { status: 400, suggestions: suggestModels(catalogValue, provider, model) });
      }
      const row = hit.row;
      modelInfo = { tier: row?.tier || null, vision: row ? row.vision ?? null : (hit.match === 'unlisted' ? true : null), price: row?.price || null, validated: hit.match === 'exact' || hit.match === 'resolved' ? 'catalog' : hit.match };
      // Codex "<id>[extended]": the worker runs <id> with model_context_window at this size.
      if (provider === 'codex' && contextVariantOf(row?.id) === 'extended') modelContextWindow = row.contextWindow || null;
    }
    // The model a run's usage is priced as: the provider default's row when none is named.
    let pricingModel = model;
    if (!model && catalogValue) {
      const row = defaultModelRow(catalogValue, provider);
      if (row) {
        pricingModel = row.id;
        if (!modelInfo) modelInfo = { tier: row.tier || null, vision: row.vision ?? null, price: row.price || null, validated: 'default' };
      }
    }
    // The effort is checked against the model the run gets (effort-levels.js);
    // an unsupported level becomes the nearest one it runs, recorded on the run.
    const checked = normalizeEffort({ provider, model, effort: spec.effort, catalog: catalogValue });
    const effortCorrection = checked.corrected || null;
    if (isSkillsRun(spec) && effortCorrection) throw new DispatchError('EFFORT_UNSUPPORTED', `The Skills run requested effort ${spec.effort}, which ${provider}/${model || 'default'} cannot run.`, { status: 400 });
    if (effortCorrection) notes.push(`effort "${effortCorrection.from}" is not supported by ${model || `the ${provider} default model`}; using ${effortCorrection.to ? `"${effortCorrection.to}"` : 'the model default'}`);
    // The run's own browser settings must agree on the provider it gets, whatever its class.
    const conflict = browserSettingsConflict(spec, provider);
    if (conflict) throw new DispatchError('BROWSER_SETTINGS_CONFLICT', conflict, { status: 400 });
    const selection = dispatchTools({ ...spec, taskClass, provider });
    if (selection.servers.length) {
      for (const [key, normalized] of [['permissionPolicy', permissionPolicy], ['capability', capability]]) {
        const value = spec[key];
        if (value != null && (typeof value !== 'string' || value.trim().toLowerCase() !== normalized)) {
          throw new DispatchError('INVALID_MCP_AUTHORITY', 'Invalid worker ' + key + ' for external MCP access.');
        }
      }
    }
    const usesBrowser = spec.usesBrowser === true || selection.groups.some(isBrowserGroup);
    const usesComputer = spec.usesComputer === true || spec.usesComputer === 'true';
    const tags = Array.isArray(spec.tags) ? spec.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 10) : [];
    // The worker's own MoreLogin profile (resolved in dispatch(): withBrowserProfile) is for its browser tab.
    const moreloginEnvId = spec.moreloginEnvId ? String(spec.moreloginEnvId) : null;
    if (moreloginEnvId && !usesBrowser) {
      throw new DispatchError('BROWSER_PROFILE_WITHOUT_BROWSER', 'morelogin_profile names the MoreLogin profile of the worker\'s browser tab: pass uses_browser: true with it, or leave it out.', { status: 400 });
    }
    if ((usesBrowser || usesComputer) && capability === 'full' && !tags.includes('user-authorized-full')) {
      throw new DispatchError('QUARANTINE_VIOLATION', `${usesComputer ? 'Computer-use' : 'Browser-reading'} runs must use capability "read-only" or "workspace" unless tagged "user-authorized-full" by explicit user request.`);
    }
    // cli-compat: this provider's CLI was updated to a version that failed SynaBun's check. Nothing new is started
    // on it, and the refusal says which version, what the CLI said and the command that goes back. (A check that is
    // still running, or that could not run, refuses nothing.)
    let cliRefusal = null;
    try { cliRefusal = cliGate(provider) || null; } catch { cliRefusal = null; }
    if (cliRefusal) {
      throw new DispatchError(cliRefusal.code || 'CLI_UPDATE_INCOMPATIBLE', cliRefusal.message || `${provider} cannot be started: its CLI failed SynaBun's check after an update.`, {
        status: 409, provider, cliVersion: cliRefusal.version || null, rollback: cliRefusal.rollback || null,
      });
    }
    // A skill-drafting run (lib/skills/creation.js): held to its folder by lib/skills/draft-confinement.js, each
    // provider the way it can (draftConfinementSupport); one that cannot is refused, never started unconfined.
    // It reads no page, drives no computer and is never asked anything.
    let confinement = null;
    if (spec.confinement !== undefined && spec.confinement !== null) {
      if (spec.confinement.provider) requireConfinementProvider({ provider, confinement: spec.confinement });
      if (spec.confinement?.kind === EVAL_CONFINEMENT) {
        // A skill-evaluation run (lib/skills/evals.js): held to its job folder by lib/skills/eval-confinement.js, the
        // same way on every provider that can hold it; its task is sent as it is (the case's own words), and it has
        // no Result contract, no Jev reading, no result retry and no escalation.
        const support = evalConfinementSupport(provider);
        if (!support.ok) throw new DispatchError('CONFINEMENT_UNSUPPORTED', `A skill-evaluation run cannot run on ${provider}: ${support.reason}`, { status: 400 });
        if (usesBrowser || usesComputer) throw new DispatchError('CONFINEMENT_UNSUPPORTED', 'A skill-evaluation run reads no page and drives no computer.', { status: 400 });
        const role = EVAL_ROLES.includes(spec.confinement.role) ? spec.confinement.role : null;
        if (!role) throw new DispatchError('CONFINEMENT_INVALID', 'Unknown evaluation role.', { status: 400 });
        const skill = typeof spec.confinement.skill === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(spec.confinement.skill) ? spec.confinement.skill : null;
        confinement = { kind: EVAL_CONFINEMENT, provider, role, shell: role === 'trial' && spec.confinement.shell === true, skill };
      } else {
        if (spec.confinement?.kind !== 'skill-draft') throw new DispatchError('CONFINEMENT_INVALID', 'Unknown confinement.', { status: 400 });
        const support = draftConfinementSupport(provider);
        if (!support.ok) throw new DispatchError('CONFINEMENT_UNSUPPORTED', `A skill-drafting run cannot run on ${provider}: ${support.reason}`, { status: 400 });
        if (usesBrowser || usesComputer) throw new DispatchError('CONFINEMENT_UNSUPPORTED', 'A skill-drafting run reads no page and drives no computer.', { status: 400 });
        confinement = { kind: 'skill-draft', provider };
      }
      capability = 'workspace';
      permissionPolicy = 'auto';
    }
    if (usesComputer) {
      if (!desktop || !desktop.isSupported?.()) throw new DispatchError('COMPUTER_UNAVAILABLE', 'Computer use requires macOS 14 or newer, or Windows 10 version 1809 or newer.', { status: 409 });
      if (!desktop.isReady?.()) throw new DispatchError('COMPUTER_UNAVAILABLE', `Computer use is not set up yet (${desktop.setupState?.() || 'setup required'}). Ask the user to finish the one-time setup in the assistant panel.`, { status: 409 });
      if (modelInfo && modelInfo.vision === false) throw new DispatchError('COMPUTER_NEEDS_VISION', `Model "${model}" cannot see images; computer use needs a vision-capable model.`, { status: 400, suggestions: (catalogValue?.models?.[provider] || []).filter((row) => row.vision).slice(0, 5).map((row) => row.id) });
    }
    // Image / video creation (the router already routed it to a maker; this is the backstop).
    const medium = requiredOutput(taskClass);
    if (builtin && taskClass === 'computer') {
      if (!usesComputer) throw new DispatchError('COMPUTER_UNAVAILABLE', 'The bundled desktop operator needs a desktop grant.', { status: 409 });
      if (designFit(catalogValue, { kind: 'dispatch', provider, model }) !== 'ok') {
        throw new DispatchError('COMPUTER_NEEDS_VISION', 'The desktop operator needs an available model confirmed to see images.', { status: 409 });
      }
    }
    if (builtin && medium && !catalogValue) {
      throw new DispatchError('MODEL_CANNOT_GENERATE', `The model catalog is unavailable to confirm ${medium} generation.`, { status: 409 });
    }
    if (medium && catalogValue) {
      const row = model ? findModel(catalogValue, provider, model)?.row || null : defaultModelRow(catalogValue, provider);
      if (!rowMakes(row, medium)) {
        const words = medium === 'video' ? 'videos' : 'images';
        throw new DispatchError('MODEL_CANNOT_GENERATE', `${model ? `Model "${model}"` : `The ${provider} default model`} cannot generate ${words}; ${TASK_CLASS_META[taskClass].label} needs a model that does (agent_catalog marks them ${medium}-out).`, { status: 400, suggestions: (catalogValue.models?.[provider] || []).filter((r) => rowMakes(r, medium)).slice(0, 5).map((r) => r.id) });
      }
    }
    // Design (the router already routed it to a model that can see; this is the backstop for every way a
    // target is chosen: routes, held picks, UI dispatches, escalations).
    const sightRefusal = designRefusal(catalogValue, provider, model, taskClass);
    if (sightRefusal) throw sightRefusal;
    const agent = provider === 'opencode' && spec.agent ? String(spec.agent).trim().slice(0, 60) || null : null;
    let codexAccount = null;
    let claudeAccount = null;
    const accountId = spec.accountId || spec.codexAccountId || spec.claudeAccountId || null;
    if (provider === 'codex') {
      // The account the dispatch names, else the user's Codex worker account, else Default. A signed-out
      // account (or one whose key cannot be read) is refused here, with why: the worker would only fail at
      // its first turn. Its credential is added when the worker starts (lib/codex-accounts.js launchFor()).
      let wanted = accountId;
      if (!wanted) { try { wanted = codexWorkerAccount?.() || null; } catch { wanted = null; } }
      wanted = wanted || 'default';
      codexAccount = wanted === 'default' ? (findCodexAccount('default') || getCodexAccount(null)) : findCodexAccount(wanted);
      if (!codexAccount || (wanted !== 'default' && codexAccount.id !== wanted)) throw new DispatchError('ACCOUNT_NOT_FOUND', `Codex account not found: ${wanted}. Pick one from agent_catalog's Codex accounts.`);
      const unusable = typeof codexAccounts?.unusableReason === 'function' ? codexAccounts.unusableReason(wanted) : '';
      if (unusable) throw new DispatchError('ACCOUNT_SIGNED_OUT', unusable);
    }
    if (provider === 'claude-code') {
      // The account the dispatch names, else the user's worker account, else Default. A signed-out
      // account (or one whose key cannot be read) is refused here, with why: the worker would only
      // fail at its first turn. Its credential is added when the worker starts (launchFor()).
      let wanted = accountId;
      if (!wanted) { try { wanted = claudeWorkerAccount?.() || null; } catch { wanted = null; } }
      wanted = wanted || 'default';
      claudeAccount = typeof claudeAccounts?.describe === 'function'
        ? claudeAccounts.describe(wanted)
        : (wanted === 'default' ? { id: 'default' } : claudeAccounts?.find?.(wanted) || null);
      if (!claudeAccount || claudeAccount.id !== wanted) throw new DispatchError('ACCOUNT_NOT_FOUND', `Claude account not found: ${wanted}. Pick one from agent_catalog's Claude accounts.`);
      const unusable = typeof claudeAccounts?.unusableReason === 'function' ? claudeAccounts.unusableReason(wanted) : '';
      if (unusable) throw new DispatchError('ACCOUNT_SIGNED_OUT', unusable);
      if (claudeAccount.id === 'default') claudeAccount = null;
    }
    const selectedAccount = {
      accountId: provider === 'codex' ? (codexAccount?.id || 'default') : provider === 'claude-code' ? (claudeAccount?.id || 'default') : null,
      codexHome: codexAccount ? (codexAccount.home || CODEX_DEFAULT_HOME) : null,
      claudeConfigDir: claudeAccount ? (claudeAccounts?.homeFor?.(claudeAccount.id) || null) : null,
    };
    const externalServers = resolveExternalTools({ ...spec, provider, cwd, ...selectedAccount }, selection.servers);
    const askedMinutes = Number(spec.maxMinutes) || limits.defaultMaxMinutes;
    const maxMinutes = Math.max(MIN_MAX_MINUTES, Math.min(askedMinutes, limits.maxMaxMinutes));
    // A configured default (assistant-config.json limits.defaultMaxMinutes) under the minimum is raised the same way, with its own note.
    if (askedMinutes < MIN_MAX_MINUTES) notes.push(`${Number(spec.maxMinutes) ? 'max_minutes' : 'the default max_minutes'} ${askedMinutes} raised to the ${MIN_MAX_MINUTES}-minute minimum`);
    // budget_usd: an optional ceiling for this one run, inside its provider's share of the session budget.
    // None: the run may use what its share has left.
    const askedBudget = Number(spec.budgetUsd);
    const budgetUsd = Number.isFinite(askedBudget) && askedBudget > 0
      ? Math.min(Math.max(askedBudget, Number(limits.minRunBudgetUsd) || MIN_SPEND_USD), Number(limits.maxRunBudgetUsd) || BUDGET_MAX_USD)
      : null;
    // A free model (the catalog says so) needs no share of the budget.
    const freeModel = provider === 'opencode' && isFreePrice(modelInfo?.price || null);
    const idleTimeoutMs = Math.min(Math.max(Number(spec.idleTimeoutMs) || limits.idleTimeoutMs, limits.minIdleTimeoutMs), limits.maxIdleTimeoutMs);
    const maxTurns = Math.min(Math.max(Number(spec.maxTurns) || limits.maxTurns, 1), limits.maxMaxTurns);
    const outputSchema = spec.outputSchema && typeof spec.outputSchema === 'object' ? spec.outputSchema : null;
    const title = clip(spec.title || task.split('\n')[0], 80);
    return {
      provider, task, context: String(spec.context || '').trim() || null, cwd,
      project: detectProject(cwd) || 'global',
      model, modelContextWindow, pricingModel,
      effort: checked.effort || null, effortCorrection,
      agent, modelInfo, notes,
      skills: skillChoices(spec.skills),
      toolsRequested: selection.requested, tools: launchTools(selection), externalMcpVersion: 2, externalServers, permissionPolicy, capability, usesBrowser, usesComputer, confinement,
      codexAccountId: codexAccount?.id || null,
      claudeAccountId: claudeAccount?.id || (provider === 'claude-code' ? 'default' : null),
      ...selectedAccount,
      maxMinutes, budgetUsd, freeModel, idleTimeoutMs, maxTurns, outputSchema, title, tags,
      focus: spec.focus === true,
      workflowId: spec.workflowId ? String(spec.workflowId) : null,
      parentRunId: spec.parentRunId ? String(spec.parentRunId) : null,
      idempotencyKey: spec.idempotencyKey || spec.idempotency_key ? String(spec.idempotencyKey || spec.idempotency_key).slice(0, 200) : null,
      queueIfBusy: spec.queueIfBusy !== false,
      requestedBrowserSessionId: spec.browserSessionId || null,
      moreloginEnvId, moreloginEnvName: moreloginEnvId && spec.moreloginEnvName ? String(spec.moreloginEnvName) : null,
    };
  }

  // ── rails ──────────────────────────────────────────────────────────────────
  // A suspended run holds no slot (its worker is gone with the server); one being resumed holds its own again.
  function activeEntries(filter = () => true) {
    return [...entries.values()].filter((entry) => ACTIVE_STATES.has(entry.state) && !WAITING_STATES.has(entry.state) && entry.state !== 'suspended' && filter(entry));
  }
  /**
   * The runs that hold a provider's slots, as a queued note says them: every Assistant session's runs
   * count (a warm worker waiting for a follow-up too; never a brain, which is no run), so a slot taken
   * in another session is named as such.
   */
  function slotHolders(holders, assistantSessionId) {
    const named = holders.map((e) => `${String(e.runId).slice(0, 8)}${(e.assistantSessionId || null) !== (assistantSessionId || null) ? ' (another session)' : ''}${e.state === 'idle' ? ' (idle, waiting for a follow-up)' : ''}`);
    return `held by ${named.join(', ')}`;
  }
  /**
   * `except`: a run being resumed, which counts the others but not itself, nor the runs still waiting for their resume
   * (resumeRun has not taken them up): runs that wait for a slot never hold each other back. A new dispatch counts them,
   * so it waits behind them.
   */
  function railBlock(spec, assistantSessionId, { except = null } = {}) {
    const others = (filter) => activeEntries((e) => e.runId !== except && (!except || e.state !== 'resuming' || resumeInProgress.has(e.runId)) && filter(e));
    // One desktop, one controller: computer-use runs never overlap.
    if (spec.usesComputer && others((e) => e.usesComputer).length >= 1) return 'another computer-use run is active (one at a time)';
    const perProvider = limits.perProvider[spec.provider] ?? 3;
    const providerRuns = others((e) => e.provider === spec.provider);
    if (providerRuns.length >= perProvider) return `provider ${spec.provider} at its concurrency limit (${perProvider}), ${slotHolders(providerRuns, assistantSessionId)}`;
    const accountRuns = spec.provider === 'codex' ? others((e) => e.provider === 'codex' && e.accountId === spec.accountId) : [];
    if (spec.provider === 'codex' && accountRuns.length >= limits.perCodexAccount) {
      return `Codex account ${spec.accountId} at its concurrency limit (${limits.perCodexAccount}), ${slotHolders(accountRuns, assistantSessionId)}`;
    }
    if (assistantSessionId && others((e) => e.assistantSessionId === assistantSessionId).length >= limits.perSession) {
      return `assistant session at its concurrency limit (${limits.perSession})`;
    }
    if (spec.workflowId && others((e) => e.workflowId === spec.workflowId).length >= limits.maxFanOut) {
      return `workflow ${spec.workflowId} at its fan-out limit (${limits.maxFanOut})`;
    }
    return null;
  }
  /** What the session's runs spent (removed runs included: the money was spent). */
  function sessionSpend(assistantSessionId) {
    if (!assistantSessionId) return 0;
    let total = 0;
    for (const entry of entries.values()) if (entry.assistantSessionId === assistantSessionId) total += Number(entry.costUsd) || 0;
    return total;
  }
  function sessionBrainSpend(assistantSessionId) {
    if (!assistantSessionId) return 0;
    try { return Math.max(0, Number(brainSpend(assistantSessionId)) || 0); } catch { return 0; }
  }
  /** The session's whole spend: the central brain plus every run. */
  function sessionTotal(assistantSessionId) { return sessionSpend(assistantSessionId) + sessionBrainSpend(assistantSessionId); }
  /** The brain's spend by the provider it ran on; an older runtime (one total) books it all on Claude Code. */
  function brainByProvider(assistantSessionId) {
    if (typeof brainSpendByProvider === 'function') {
      try {
        const rows = brainSpendByProvider(assistantSessionId);
        if (rows && typeof rows === 'object') return rows;
      } catch { /* fall through */ }
    }
    const total = sessionBrainSpend(assistantSessionId);
    return total > 0 ? { 'claude-code': total } : {};
  }
  /** What a Claude turn in progress has spent so far (its calls at list price), not booked yet. */
  function pendingRunUsd(entry) {
    const liveState = live.get(entry.runId);
    return liveState && liveState.turnOpen ? Math.max(0, Number(liveState.claudePendingUsd) || 0) : 0;
  }
  /**
   * The session's spend by provider, for the budget planner: { providers: { [p]: { brainUsd, runsUsd,
   * liveRuns, runningRuns } }, unpricedRuns, liveRuns: [{ provider, model, taskClass }] }. A run's
   * spend counts on its provider (removed runs included), with what a Claude turn in progress has
   * spent so far; the brain's on the provider it ran on.
   */
  function providerSpend(assistantSessionId) {
    const providers = {};
    for (const provider of NATIVE_PROVIDERS) providers[provider] = { brainUsd: 0, runsUsd: 0, liveRuns: 0, runningRuns: 0 };
    const liveRuns = [];
    let unpricedRuns = 0;
    if (!assistantSessionId) return { providers, unpricedRuns, liveRuns };
    for (const entry of entries.values()) {
      if (entry.assistantSessionId !== assistantSessionId) continue;
      const row = providers[entry.provider];
      if (Number(entry.unpricedTurns) > 0) unpricedRuns += 1;
      if (!row) continue;
      row.runsUsd += (Number(entry.costUsd) || 0) + pendingRunUsd(entry);
      if (ACTIVE_STATES.has(entry.state) && !WAITING_STATES.has(entry.state)) {
        row.liveRuns += 1;
        if (entry.state === 'running' || entry.state === 'starting' || entry.state === 'awaiting_permission') row.runningRuns += 1;
        liveRuns.push({ provider: entry.provider, model: entry.model || null, taskClass: entry.taskClass || null });
      }
    }
    for (const [provider, usd] of Object.entries(brainByProvider(assistantSessionId))) {
      if (providers[provider]) providers[provider].brainUsd += Math.max(0, Number(usd) || 0);
    }
    for (const row of Object.values(providers)) { row.runsUsd = r4(row.runsUsd); row.brainUsd = r4(row.brainUsd); }
    return { providers, unpricedRuns, liveRuns };
  }
  /** The session's money view (the Budget modal, the spend chip, agent_list / agent_usage): budget-planner's view. */
  function sessionBudget(assistantSessionId) {
    refreshLimits();
    try { return budget.view(assistantSessionId); } catch { return null; }
  }
  /** Whether the session runs under a budget now (No limit: false). */
  function limitedNow() { try { return budget.limited(); } catch { return true; } }
  /**
   * Why a run's spend could not be held to the budget (no price for its model), else null. Enforced
   * only with a budget and a price source (`pricing`): Claude reports cost, Codex needs a list price,
   * OpenCode a catalog price (a free model is fine), Antigravity never has one (tokens, not prices).
   */
  function unpricedReason(entry) {
    if (!pricing || entry.provider === 'claude-code' || !limitedNow()) return null;
    if (isUnpricedProvider(entry.provider)) return UNPRICED_PROVIDER_REASON;
    const model = entry.pricingModel || entry.model || null;
    if (entry.provider === 'codex') {
      let price = null;
      try { price = model ? pricing.codexPrice?.(model) || null : null; } catch { price = null; }
      return price ? null : `no list price is known for Codex model ${model || '(the default model)'}`;
    }
    return entry.modelInfo?.price ? null : `no price is known for OpenCode model ${model || '(the default model)'}`;
  }
  function refuseUnpriced(entry) {
    const why = unpricedReason(entry);
    if (!why) return;
    const next = isUnpricedProvider(entry.provider)
      ? `Dispatch it to another provider (agent_catalog shows prices), or ask the user to switch the session budget to No limit (Assistant → Budget) to run it on ${providerName(entry.provider)}.`
      : 'Pick a priced model or a free one (agent_catalog shows prices).';
    throw new DispatchError('BUDGET_UNPRICED', `Not dispatched: ${why}, so the session budget could not hold its spend. ${next}`, { status: 409, provider: entry.provider, model: entry.pricingModel || entry.model || null });
  }
  const providerName = (provider) => PROVIDER_LABELS[provider] || provider;
  /** The session budget's words for a provider whose share is used up ("codex share used up: $4.00 of $4.00 spent"). */
  function shareText(sessionId, provider) {
    const cov = budget.coverage(sessionId);
    const row = cov?.providers?.[provider];
    if (!row) return `the ${provider} share is used up`;
    return `the ${provider} share of the session budget is used up (${usd(row.spentUsd)} spent of its ${usd(row.shareUsd ?? row.spentUsd)} share; ${usd(cov.leftUsd)} of the ${usd(cov.amountUsd)} budget left in the session)`;
  }
  /** The providers whose share is used up, named for an error ("codex, opencode"). */
  function dryText(sessionId) {
    let dry = [];
    try { dry = budget.dry(sessionId) || []; } catch { dry = []; }
    return dry.length ? dry.join(', ') : 'none';
  }
  /**
   * Why this run may not spend more, else null:
   *   BUDGET_UNPRICED         its usage could not be priced (the budget cannot hold it)
   *   RUN_BUDGET_EXCEEDED     it reached its own ceiling (budget_usd)
   *   BUDGET_EXCEEDED         the session reached its budget
   *   BUDGET_SHARE_EXHAUSTED  its provider's share is used up (a re-split may still move money to it)
   * Under No limit: never anything.
   */
  function budgetBlock(entry) {
    if (!limitedNow()) return null;
    if (pricing && Number(entry.unpricedTurns) > 0) {
      return { code: 'BUDGET_UNPRICED', reason: 'budget_unpriced', message: `its usage could not be priced (${entry.unpricedReason || 'no price'}), so the session budget cannot hold it`, detail: { unpricedTurns: entry.unpricedTurns } };
    }
    const cap = Number(entry.budgetUsd) || 0;
    const cost = Number(entry.costUsd) || 0;
    if (cap > 0 && cost + pendingRunUsd(entry) >= cap) {
      return { code: 'RUN_BUDGET_EXCEEDED', reason: 'budget_cap', message: `run spent ${usd(cost + pendingRunUsd(entry))} of its ${usd(cap)} ceiling`, detail: { runSpent: r4(cost), runCap: cap } };
    }
    const sessionId = entry.assistantSessionId;
    if (!sessionId) return null;
    const cov = budget.coverage(sessionId);
    if (!cov) return null;
    if (cov.leftUsd < MIN_SPEND_USD) {
      return { code: 'BUDGET_EXCEEDED', reason: 'session_budget_cap', message: `assistant session spent ${usd(cov.spentUsd)} (brain + agents), its whole budget of ${usd(cov.amountUsd)}`, detail: { sessionSpent: r4(cov.spentUsd), sessionBudget: cov.amountUsd } };
    }
    if (!entry.freeModel && (cov.providers[entry.provider]?.workerLeftUsd ?? 0) < MIN_SPEND_USD) {
      return { code: 'BUDGET_SHARE_EXHAUSTED', reason: 'budget_share', provider: entry.provider, message: shareText(sessionId, entry.provider), detail: { provider: entry.provider, sessionLeft: r4(cov.leftUsd), dry: budget.dry(sessionId) } };
    }
    return null;
  }
  /**
   * Can the run's provider pay for its next step? When its share is used up the session's unspent
   * budget is divided again first (budget planner: Jev or the fallback). → true, or false when no
   * money could move to it.
   */
  async function coverShare(entry, { reason = 'share_used_up' } = {}) {
    const sessionId = entry.assistantSessionId;
    if (!sessionId || !limitedNow() || entry.freeModel) return true;
    try { return await budget.ensureCovered(sessionId, { provider: entry.provider, reason, task: { taskClass: entry.taskClass || null, summary: entry.title || null, provider: entry.provider, model: entry.model || null } }); }
    catch { return false; }
  }
  /**
   * The Claude CLI's own stop (--max-budget-usd) for a Claude worker under a budget: the run's ceiling,
   * never more than the session has left when it starts. A backstop: the dispatcher stops the run at its
   * provider's share between model calls. null under No limit (no CLI cap at all). `spentUsd`: what the run
   * spent already (a resume after a restart): its ceiling less that is what it may still spend.
   */
  function claudeBackstop(entry, { spentUsd = 0 } = {}) {
    if (!limitedNow()) return null;
    const cap = Number(entry.budgetUsd) || 0;
    const capLeft = cap > 0 ? Math.max(0, cap - Math.max(0, Number(spentUsd) || 0)) : Infinity;
    const left = entry.assistantSessionId ? (budget.coverage(entry.assistantSessionId)?.leftUsd ?? null) : null;
    const value = Math.min(capLeft, left === null ? Infinity : left);
    if (!Number.isFinite(value)) return cap > 0 ? cap : null;
    return Math.max(MIN_SPEND_USD, floorCents(value) / 100);
  }
  /**
   * The Claude CLI's stop for a run: claudeBackstop() under a budget; a skill-drafting run (confined) also stops at its
   * own ceiling whatever the session's mode, No limit included (its budget_usd, or what No limit set aside).
   */
  function claudeRunCap(entry, options = {}) {
    const backstop = claudeBackstop(entry, options);
    if (!entry.confinement) return backstop;
    const own = Number(entry.budgetUsd) || Number(entry.budgetIgnoredUsd) || 0;
    const caps = [backstop, own > 0 ? own : null].filter((v) => Number(v) > 0);
    return caps.length ? Math.min(...caps) : null;
  }
  /**
   * After money moved in a session: one warning at 80 % of the budget (per budget amount), and at
   * the budget every live, queued and held run of the session stops. Nothing under No limit.
   * Returns the session's budget view.
   */
  function checkSession(assistantSessionId, { source = null } = {}) {
    if (!assistantSessionId) return null;
    const money = sessionBudget(assistantSessionId);
    if (!money || money.unlimited) return money;
    const anchor = source || [...entries.values()].filter((e) => e.assistantSessionId === assistantSessionId)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] || null;
    if (money.warned && !money.exceeded && sessionBudgetWarned.get(assistantSessionId) !== money.amountUsd) {
      sessionBudgetWarned.set(assistantSessionId, money.amountUsd);
      if (anchor) {
        emit(anchor, 'budget_warning', {
          sessionSpent: money.totalUsd, warnAt: money.warnAtUsd, budgetUsd: money.amountUsd, leftUsd: money.leftUsd,
          text: `session budget warning: ${usd(money.totalUsd)} spent of the ${usd(money.amountUsd)} budget (brain ${usd(money.brainUsd)} + agents ${usd(money.dispatchUsd)}), ${usd(money.leftUsd)} left. Ask the user before spending more.`,
        });
      }
    }
    if (money.exceeded) {
      const victims = [...entries.values()].filter((e) => e.assistantSessionId === assistantSessionId && ACTIVE_STATES.has(e.state));
      for (const victim of victims) {
        victim.completionReason = victim.completionReason || 'session_budget_cap';
        if (!(victim.notes || []).some((note) => note.startsWith('stopped: session budget'))) victim.notes.push(`stopped: session budget ${usd(money.amountUsd)} reached (${usd(money.totalUsd)} spent)`);
        stop(victim.runId, 'session_budget_cap').catch(() => {});
      }
      if (anchor && sessionBudgetExceeded.get(assistantSessionId) !== money.amountUsd) {
        sessionBudgetExceeded.set(assistantSessionId, money.amountUsd);
        emit(anchor, 'budget_exceeded', {
          sessionSpent: money.totalUsd, budgetUsd: money.amountUsd, stopped: victims.map((e) => e.runId),
          text: `session budget reached: ${usd(money.totalUsd)} spent of ${usd(money.amountUsd)}; ${victims.length} run${victims.length === 1 ? '' : 's'} stopped, and dispatches, follow-ups and brain turns are refused until the user raises the budget or switches to No limit (Assistant → Budget).`,
        });
      }
    }
    return money;
  }
  /**
   * Stop the working runs of `provider` in the session: its share is used up and no money could move
   * to it (budget planner). Idle runs hold no money and are left alone (a follow-up re-splits first and
   * is refused when nothing moves); queued and held ones are checked when they start.
   */
  function stopProviderRuns(assistantSessionId, provider, text) {
    const working = new Set(['starting', 'running', 'awaiting_permission']);
    const victims = [...entries.values()].filter((e) => e.assistantSessionId === assistantSessionId && e.provider === provider && working.has(e.state) && !e.freeModel);
    for (const victim of victims) {
      victim.completionReason = victim.completionReason || 'budget_share';
      if (!(victim.notes || []).some((note) => note.startsWith('stopped: the'))) victim.notes.push(`stopped: ${text}; no unspent budget could be moved to it`);
      stop(victim.runId, 'budget_share').catch(() => {});
    }
    return victims.map((e) => e.runId);
  }

  // ── dispatch ───────────────────────────────────────────────────────────────
  /** Entry fields that come straight from a normalized spec. */
  function specFields(spec) {
    return {
      provider: spec.provider, model: spec.model, effort: spec.effort, effortCorrection: spec.effortCorrection || null, agent: spec.agent || null, accountId: spec.accountId,
      codexAccountId: spec.codexAccountId, codexHome: spec.codexHome, claudeAccountId: spec.claudeAccountId, claudeConfigDir: spec.claudeConfigDir,
      cwd: spec.cwd, project: spec.project, skills: spec.skills, toolsRequested: spec.toolsRequested, tools: spec.tools, externalMcpVersion: 2, externalServers: spec.externalServers,
      permissionPolicy: spec.permissionPolicy, capability: spec.capability, usesBrowser: spec.usesBrowser, usesComputer: !!spec.usesComputer,
      confinement: spec.confinement || null,
      title: spec.title, task: spec.task, context: spec.context, tags: spec.tags,
      maxMinutes: spec.maxMinutes, budgetUsd: spec.budgetUsd ?? null, freeModel: spec.freeModel === true, idleTimeoutMs: spec.idleTimeoutMs, maxTurns: spec.maxTurns,
      outputSchema: spec.outputSchema, focus: spec.focus, workflowId: spec.workflowId, parentRunId: spec.parentRunId,
      idempotencyKey: spec.idempotencyKey, requestedBrowserSessionId: spec.requestedBrowserSessionId,
      moreloginEnvId: spec.moreloginEnvId || null, moreloginEnvName: spec.moreloginEnvName || null,
      modelInfo: spec.modelInfo || null, modelContextWindow: spec.modelContextWindow || null, pricingModel: spec.pricingModel || spec.model || null,
    };
  }
  function baseEntry(runId, sessionId, origin) {
    return {
      runId, assistantSessionId: sessionId, origin,
      state: 'queued', turnState: null, turns: [], lastResult: null, costUsd: 0, usage: null, costBasis: 'none',
      pending: [], notes: [], createdAt: iso(now()), startedAt: null, finishedAt: null, completionReason: null,
      workMs: 0, workingSince: null,
      memoryId: null, memoryStored: false, browserSessionId: null, browserTabId: null, version: 0, updatedAt: iso(now()),
      runtime: null, providerSessionId: null, providerThreadId: null, degraded: null,
      route: null, escalation: null, escalationDepth: 0,
      taskId: null, // the task (one human prompt) this run was dispatched for: assistant-usage.js
    };
  }
  async function catalogSnapshot() {
    if (!catalog) return null;
    try { return await (catalog.full ? catalog.full() : catalog.get()); } catch { return catalog.peek?.() || null; }
  }

  /**
   * The user's brief for a brain's dispatch (assistant-clarify.js): null for a
   * clear request; CLARIFICATION_PENDING (409) while the questions it depends
   * on are open; BRIEF_UNKNOWN (400) for a brief_id this session does not have.
   */
  function briefFor(rawSpec, sessionId, origin) {
    if (!clarifier?.forDispatch || origin === 'ui' || !sessionId) return null;
    const independent = rawSpec.independent === true || rawSpec.independent === 'true';
    try {
      return clarifier.forDispatch(sessionId, { briefId: rawSpec.briefId ? String(rawSpec.briefId) : null, independent }) || null;
    } catch (error) {
      if (!error?.code) throw error;
      throw new DispatchError(error.code, error.message, { status: Number(error.status) || 409, ...(error.briefId ? { briefId: error.briefId } : {}) });
    }
  }

  /**
   * A remote session's dispatch, clamped to its level (every origin: the level
   * belongs to the session): REMOTE_READ_ONLY / REMOTE_CWD_NOT_ALLOWED (409),
   * or a copy without computer use and, below autonomous, within the rules of
   * clampDispatchSpec. What changed goes to `notes` (the run's notes).
   */
  function clampRemote(spec, sessionId, notes = []) {
    if (!sessionId || typeof sessionPolicy !== 'function') return spec;
    let policy = null;
    try { policy = sessionPolicy(String(sessionId)) || null; } catch { policy = { level: 'read-only', failClosed: true }; }
    if (!policy) return spec;
    let projects = [];
    try { projects = (typeof registeredProjects === 'function' ? registeredProjects() : registeredProjects) || []; } catch { projects = []; }
    try {
      return clampDispatchSpec(policy, spec, { registeredProjects: projects, defaultCwd: PACKAGE_ROOT, now: now(), notes });
    } catch (error) {
      if (error instanceof RemotePolicyError) throw new DispatchError(error.code, error.message, { status: error.status || 409 });
      throw error;
    }
  }

  /** BROWSER_SETTINGS_CONFLICT (400) for a spec whose browser settings cannot agree, whatever the provider. */
  function refuseBrowserConflict(spec) {
    const conflict = browserSettingsConflict(spec, null);
    if (conflict) throw new DispatchError('BROWSER_SETTINGS_CONFLICT', conflict, { status: 400 });
  }

  /**
   * `brief`: a brief carried over from an earlier run (escalation, retry); never from a request body.
   * `notes`: what the caller changed in the spec (a planning brain's read-only clamp), for the run's notes.
   */
  /**
   * `rawSpec` with the MoreLogin profile it names resolved: `moreloginProfile` / `morelogin_profile` (an id or a name)
   * or `moreloginEnvId` become `moreloginEnvId` + `moreloginEnvName` of a Chrome-type profile MoreLogin lists. A spec
   * that names none is returned as it is. An unknown, ambiguous or Firefox-type profile is refused (the resolver's own
   * message and code), as is any profile on a server that cannot pin one.
   */
  async function withBrowserProfile(rawSpec) {
    const named = rawSpec.moreloginProfile ?? rawSpec.morelogin_profile ?? null;
    const id = rawSpec.moreloginEnvId ?? rawSpec.morelogin_env_id ?? null;
    const has = (value) => value !== null && value !== undefined && String(value).trim() !== '';
    const { moreloginProfile: _a, morelogin_profile: _b, morelogin_env_id: _c, moreloginEnvId: _d, moreloginEnvName: _e, ...rest } = rawSpec;
    if (!has(named) && !has(id)) return rest;
    if (typeof resolveBrowserProfile !== 'function' || typeof pinBrowserProfile !== 'function') {
      throw new DispatchError('BROWSER_PROFILE_UNSUPPORTED', 'This server cannot give a worker a MoreLogin profile of its own; the run was not started in the default browser instead.', { status: 400 });
    }
    let found;
    try {
      found = await resolveBrowserProfile(has(id) ? { envId: String(id).trim(), ...(has(named) ? { name: String(named).trim() } : {}) } : { profile: String(named).trim() });
    } catch (error) {
      throw new DispatchError(error?.code || 'BROWSER_PROFILE_UNAVAILABLE', `${error?.message || error} The run was not started (never in another profile or browser).`, { status: error?.status || 400 });
    }
    return { ...rest, moreloginEnvId: found.envId, moreloginEnvName: found.name || null };
  }

  /** The run's own MoreLogin profile becomes its pin, before its browser tab is acquired (a start, a resume). */
  function pinEntryBrowserProfile(entry) {
    if (!entry?.usesBrowser || !entry.moreloginEnvId || typeof pinBrowserProfile !== 'function') return;
    pinBrowserProfile(entry.runId, entry.moreloginEnvId, entry.moreloginEnvName || null);
  }

  /**
   * A worker chose a MoreLogin profile for itself mid-run (the morelogin tool's "use", server.js
   * chooseSessionMoreLoginProfile): its record follows, so a resume after a restart pins the same one. `profile`:
   * { envId, name }, or null for the default browser. Returns false for an unknown or browser-less run.
   */
  function noteBrowserProfile(runId, profile) {
    const entry = entries.get(runId);
    if (!entry || !entry.usesBrowser) return false;
    const envId = profile?.envId ? String(profile.envId) : null;
    if ((entry.moreloginEnvId || null) === envId) return true;
    entry.moreloginEnvId = envId;
    entry.moreloginEnvName = envId && profile?.name ? String(profile.name) : null;
    if (!Array.isArray(entry.notes)) entry.notes = [];
    entry.notes.push(`browser profile chosen by the worker: ${envId ? `MoreLogin profile ${entry.moreloginEnvName ? `"${entry.moreloginEnvName}" (${envId})` : envId}` : 'the default browser'}`);
    persist();
    return true;
  }

  function applyRouteAgent(original, input, route, ctx, pinned = null) {
    if (!Array.isArray(original.skills) && Array.isArray(route.skills)) {
      original = { ...original, skills: route.skills };
      input = { ...input, skills: route.skills };
    }
    // Scope follows the actual worker folder, including team worktrees. Re-read approval
    // at dispatch: the route may have been proposed before the project or revision was known.
    const selected = routedAgent(agents, route.taskClass, input.cwd || input.project || PACKAGE_ROOT, route.agentRequest, pinned);
    if (!selected.resolved) return { input, note: selected.note };
    const { provider, model, effort, accountId, codexAccountId, claudeAccountId } = input;
    const spec = selected.resolver.prepare({
      ...original, provider, model, effort, accountId, codexAccountId, claudeAccountId,
      taskClass: route.taskClass,
    }, selected.resolved, { ...ctx, routed: true, classDefault: route.agentRequest ? null : route.taskClass });
    // An explicit profile was already resolved before routing. A profile inherited from
    // the role still needs the dispatcher's normal identity check.
    if (input.moreloginEnvId) {
      delete spec.moreloginProfile;
      delete spec.morelogin_profile;
      Object.assign(spec, { moreloginEnvId: input.moreloginEnvId, moreloginEnvName: input.moreloginEnvName });
    }
    return { input: spec, resolved: selected.resolved };
  }

  function appliedRoute(route, input, note) {
    const pin = agentPinOf(input);
    const { agentRef, agentRevision, agentRequest, agentCorrection, ...rest } = route;
    const requested = agentRefOf(input) || (pin && !pin.classDefault ? pin.requested : agentRequest);
    return { ...rest, ...(requested ? { agentRequest: requested } : {}),
      ...(pin ? { agentRef: pin.ref, agentRevision: pin.revision } : {}),
      corrections: [...(route.corrections || []).filter(c => c.reason !== 'class_agent_unavailable'), ...(note ? [note] : [])] };
  }

  // agents-p4: `team` (lib/teams/brief.js teamBrief) and `runId` are the team scheduler's own (lib/teams/scheduler.js):
  // the slice a run works and the id its claims were taken under. No request body reaches these options.
  async function dispatch(rawSpec = {}, options = {}) {
    const sessionId = options.assistantSessionId ? String(options.assistantSessionId) : null;
    const key = String(rawSpec.idempotencyKey || rawSpec.idempotency_key || '').slice(0, 200);
    if (!key || !sessionId) return dispatchOnce(rawSpec, options, sessionId);
    const scope = `${sessionId}:${key}`;
    const hit = idempotency.get(scope);
    if (hit && (hit.pending || now() - hit.at < limits.idempotencyTtlMs)) {
      // Always wait for the first call to settle (review round 3, I3): its run is registered before fitBudget and the
      // queue rails, which may still refuse it and delete the entry, and its browser and ids are not known until
      // start. Replaying it mid-flight returned a run that no longer existed, or a stale 'queued' / 'starting' view.
      // dispatchOnce never re-enters dispatch with the same key, so this cannot wait on itself.
      if (hit.pending) {
        try { await hit.pending; } catch (error) { if (!entries.has(hit.runId)) throw error; }
      }
      const prior = entries.get(hit.runId);
      if (prior) return { ok: true, replayed: true, queued: WAITING_STATES.has(prior.state), awaitingRoute: prior.state === 'awaiting_route', run: view(prior) };
    }
    // Reserve before async profile/catalog intake. Once registered, even a failed run is replayable.
    const reservation = { runId: null, at: now() };
    idempotency.set(scope, reservation);
    try {
      reservation.pending = dispatchOnce(rawSpec, options, sessionId, key, reservation);
      return await reservation.pending;
    } finally {
      delete reservation.pending;
      // Only this call's own reservation: never one a later call put under the same key.
      if (!entries.has(reservation.runId) && idempotency.get(scope) === reservation) idempotency.delete(scope);
    }
  }

  async function dispatchOnce(rawSpec, { origin = 'assistant', brief: carried = null, notes: callerNotes = null, agentOf = null, team = null, runId: givenRunId = null }, sessionId, idempotencyKey = null, reservation = null) {
    refreshLimits();
    refuseSessionOver(sessionId);
    // agents-p1: the agent the dispatch names (agent_ref) is applied before anything else reads the spec: what the
    // dispatch says itself wins, the definition fills the rest and never widens it (lib/agents/resolve.js). The very
    // same object comes back for a dispatch that names none.
    const original = rawSpec;
    const profile = original.moreloginProfile ?? original.morelogin_profile ?? original.moreloginEnvId ?? original.morelogin_env_id;
    const requestedBrowser = String(profile ?? '').trim() ? 'profile' : [true, 'true'].includes(original.usesBrowser) ? 'explicit' : null;
    // Escalations copy the effective flag. An older parent's record cannot distinguish its source.
    const browserSource = agentOf?.usesBrowser
      ? (agentOf.browserRequiredBy === undefined ? 'saved' : agentOf.browserRequiredBy)
      : requestedBrowser;
    const agentContext = { assistantSessionId: sessionId, origin, desktop, resolveExternalTools };
    rawSpec = agentIntake(agents, rawSpec, agentContext);
    // "true" (a string) is computer use too: normalizeSpec reads it so, and so must the gate.
    rawSpec = { ...rawSpec, usesComputer: rawSpec.usesComputer === true || rawSpec.usesComputer === 'true' };
    // The MoreLogin profile it names for the worker's browser tab, as MoreLogin lists it (refused here when it cannot
    // be used, before a route card or a queue slot).
    rawSpec = await withBrowserProfile(rawSpec);
    // A design dispatch's defaults fill what it leaves out, before any clamp; any dispatch's own browser
    // settings must agree before a route card is shown (normalizeSpec re-checks the final target, provider included).
    rawSpec = withClassDefaults(rawSpec, knownClass(rawSpec.taskClass));
    refuseBrowserConflict(rawSpec);
    // A remote session (WhatsApp): its level decides what a worker may be (lib/remote-policy.js).
    // Before the computer gate: a remote run drops computer use with a note on the run, rather than
    // being refused with "turn the Computer toggle on", which the phone cannot do.
    const remoteNotes = Array.isArray(callerNotes) ? callerNotes.map(String).filter(Boolean) : [];
    rawSpec = clampRemote(rawSpec, sessionId, remoteNotes);
    if (rawSpec.usesComputer && desktop && sessionId && typeof desktop.sessionAllows === 'function' && !desktop.sessionAllows(sessionId)) {
      throw new DispatchError('COMPUTER_SESSION_OFF', 'Computer use is switched off for this assistant session. Ask the user to turn the Computer toggle on.', { status: 409 });
    }
    // Clarification first: work that depends on open questions waits for the
    // user's answers (no route card, no hold), and carries them once answered.
    const brief = carried && typeof carried === 'object' ? carried : briefFor(rawSpec, sessionId, origin);
    const catalogValue = await catalogSnapshot();
    // Routing (ask modes may hold the run until the user picks a model).
    let routed = null;
    // Skills owns the runtime selection and its provider-specific workspace. Never bind Assistant routes.
    if (router && !isSkillsRun(rawSpec) && origin !== 'ui' && sessionId) {
      routed = await router.resolveDispatch({ sessionId, spec: rawSpec, origin, team });
    }
    // A remote session's approved route, claimed by resolveDispatch, is used up only by the run it
    // starts: a dispatch refused before its run exists gives the route back, so retrying the route_id
    // gets the route again (it runs, or is refused for the same reason), never a fresh route of another class.
    let runId = null;
    try {
      // An approved route may have moved it to another provider: clamp for that one
      // (a route approved for design brings design's defaults).
      let input, agentNote, heldAgent;
      for (let attempt = 0; ; attempt++) {
        input = routed?.spec || rawSpec;
        const route = routed?.route;
        if (knownClass(route?.taskClass) && !agentPinOf(rawSpec) && !agentRefOf(original) && !agentOf) {
          const selected = applyRouteAgent(original, input, route, agentContext);
          input = selected.input.moreloginProfile ? await withBrowserProfile(selected.input) : selected.input;
          agentNote = selected.note;
          if (routed.action === 'hold') heldAgent = { input: original, resolved: selected.resolved };
        }
        // An in-flight approval may finish during routing or a role's asynchronous profile lookup.
        // Rebind both the model and the role on the approved route before attaching a waiting run.
        if (routed?.action !== 'hold' || attempt >= 2 || !routeApprovedFor(routed.routeId, sessionId)) break;
        routed = { ...(await router.resolveDispatch({ sessionId, spec: { ...rawSpec, routeId: routed.routeId }, origin, team })), approvedMeanwhile: true };
      }
      const dispatchRoute = routed?.route;
      const routeClass = knownClass(dispatchRoute?.taskClass);
      if (routed?.spec || dispatchRoute) input = clampRemote(withClassDefaults(input, routeClass), sessionId, remoteNotes);
      if (agentNote) remoteNotes.push(agentNote.text);
      if (dispatchRoute) routed.route = appliedRoute(dispatchRoute, input, agentNote);
      // UI / callers without an Assistant session bypass the router, but may
      // still ask for Auto. A routed concrete account is never picked again here.
      if (!routed?.route && accountUsage && ['codex', 'claude-code'].includes(input.provider)) {
        await accountUsage.refresh(input.provider);
        const worker = input.provider === 'codex' ? codexWorkerAccount() : claudeWorkerAccount();
        const choice = input.accountId || input.codexAccountId || input.claudeAccountId || worker || 'default';
        const { row, reason } = chooseUsageAccount(accountUsage.list()[input.provider] || [], choice, worker || 'default');
        if (choice === 'auto' && !row) throw new DispatchError('ACCOUNT_NO_SUBSCRIPTION', 'Auto requires a signed-in subscription account.');
        if (row && reason) {
          input = { ...input, accountId: row.id, codexAccountId: null, claudeAccountId: null };
          const message = `${reason === 'accounts_all_limited' ? 'All subscription accounts limited; soonest reset' : reason === 'account_limited' ? `Account ${choice} out of usage` : 'Auto · most usage left'} → ${row.label || row.id}, ${row.usage?.remainingPercent == null ? 'usage unknown' : `${Math.round(row.usage.remainingPercent)}% left`}${row.usage?.resetsAt ? ` (resets ${row.usage.resetsAt})` : ''}.`;
          routed = { ...routed, route: { status: 'auto', target: { kind: 'dispatch', provider: input.provider, model: input.model || null, accountId: row.id, account: { id: row.id, label: row.label || row.id, mode: row.mode, usage: { remainingPercent: row.usage?.remainingPercent ?? null, limited: row.usage?.limited ?? null, resetsAt: row.usage?.resetsAt || null } } }, corrections: [{ reason, from: choice, to: row.id, message }] } };
        }
      }
      // A route approved for other work cannot carry image / video creation or design, nor the other way round:
      // the class decides the model's capability check, the worker's media block or rules and what is collected.
      const declaredClass = knownClass(rawSpec.taskClass);
      const pin = agentPinOf(input) || agentOf?.agentPin;
      const builtin = pin?.source === 'builtin' || !!pin?.classDefault;
      const classMismatch = builtin && dispatchRoute
        ? (declaredClass || knownClass(input.taskClass)) !== routeClass
        : declaredClass && routeClass && runContract(declaredClass) !== runContract(routeClass);
      if (classMismatch) {
        throw new DispatchError('ROUTE_CLASS_MISMATCH', `Route ${routed.route.routeId || ''} was approved for ${routeClass} work, but this dispatch says task_class "${declaredClass}". Call agent_route with task_class "${declaredClass}" and dispatch with its route_id.`, { status: 409, routeId: routed.route.routeId || null, routeClass, taskClass: declaredClass });
      }
      // The route's spec (a route_id alone can make it a design dispatch, with design's defaults):
      // its browser settings must agree too (the route already exists).
      if (routed?.spec) refuseBrowserConflict(input);
      // agents-p4: a team's slices start on a route that is approved already; none waits on a card of its own.
      if (team && routed?.action === 'hold') throw new DispatchError('TEAM_ROUTE_REQUIRED', 'A team slice starts on an approved route: route the team\'s task with agent_route first and start the team with that route_id.', { status: 409, routeId: routed.routeId || null });
      const taskClass = routeClass || knownClass(input.taskClass);
      const browserRequiredBy = browserSource || (CLASS_DEFAULTS[taskClass]?.usesBrowser ? taskClass : null);
      if (routed?.action === 'hold') {
        return holdForRoute(input, routed, { sessionId, origin, idempotencyKey, reservation, brief, remoteNotes, agentNote, heldAgent, browserRequiredBy });
      }
      // The run's class: its route's (the brain may omit task_class with a route_id), else the spec's.
      // Its capability backstop runs in normalizeSpec on the final target, however that was chosen.
      const spec = normalizeSpec(input, { catalogValue, taskClass, builtin });
      const queuedCount = [...entries.values()].filter((e) => e.state === 'queued' && e.assistantSessionId === sessionId).length;
      if (givenRunId && entries.has(String(givenRunId))) throw new DispatchError('RUN_EXISTS', `Run ${givenRunId} exists already.`, { status: 409 }); // agents-p4
      runId = givenRunId ? String(givenRunId) : randomId();
      const entry = { ...baseEntry(runId, sessionId, origin), ...specFields(spec), ...(spec.usesBrowser ? { browserRequiredBy } : {}), notes: [...(spec.notes || []), ...remoteNotes] };
      stampAgentRun(entry, input); // agents-p1: agentRef, agentRevision, agentPin (nothing for a dispatch without an agent)
      // agents-p4: a team slice's run names its team and slice from its first event on (the durable log files it under
      // the team), and keeps the slice's brief for its prompt. Its worker is confined by its worktree (worker-confinement.js).
      if (team && team.teamId && team.sliceId) {
        entry.teamId = String(team.teamId);
        entry.team = { teamId: String(team.teamId), sliceId: String(team.sliceId) };
        entry.teamBrief = team;
        entry.notes.push(`team ${team.teamId}, slice ${team.sliceId}: ${team.readOnly ? 'read-only worktree; cleaned when the worker ends, changes kept and reported' : 'confined to its worktree and its own files; SynaBun commits and joins its work'}`);
      }
      // A run dispatched again as another run (escalate, which names its parent in `agentOf`) is its parent's agent
      // from the moment its record exists: its first events in the durable log (queued, started) say so too.
      if (agentOf) carryAgentRun(agentOf, entry);
      // …and works on its parent's task, which may need the host (the run has no route of its own).
      if (agentOf?.hostAccess || agentOf?.route?.hostAccess) entry.hostAccess = true;
      if (taskClass) entry.taskClass = taskClass;
      if (brief) { entry.brief = brief; entry.notes.push(`carries the user's brief ${brief.briefId || ''}`.trim()); }
      if (routed?.route) entry.route = routed.route;
      if (routed?.claimed && !team) pendingSingleClaims.set(entry, routed.claim);
      entries.set(runId, entry);
      // Before the budget check awaits (it may re-split): a retry with the same key replays this run.
      if (reservation) Object.assign(reservation, { runId, at: now() });
      let budgetCorrections = [];
      try { budgetCorrections = await fitBudget(entry, { routed: !!routed?.route }); } catch (error) { entries.delete(runId); throw error; }
      entry.taskId = routed?.route?.taskId || taskAtDispatch(sessionId);
      const launched = await launchOrQueue(entry, spec, { queuedCount, strict: true });
      const corrections = [...budgetCorrections, ...(agentNote ? [agentNote] : []), ...agentCorrections(input)]; // agents-p1: what the agent's definition was held to
      const withCorrections = corrections.length ? { ...launched, corrections } : launched;
      // The route's own "decided" event (it had no run attached) still tells the brain to dispatch.
      return routed?.approvedMeanwhile
        ? { ...withCorrections, next: 'The user picked this route while the dispatch was on its way, so this run started on it. Do not dispatch it again when the route_decided event for this route arrives.' }
        : withCorrections;
    } catch (error) {
      // A refusal before registration has no entry whose start could release the claim.
      if (routed?.claimed && !(runId && entries.has(runId))) router.releaseRoute?.(routed.route?.routeId, routed.claim);
      throw error;
    }
  }

  /** BUDGET_EXCEEDED (409) when the session has spent its whole budget (No limit: never). */
  function refuseSessionOver(sessionId) {
    if (!sessionId || !limitedNow()) return;
    const cov = budget.coverage(sessionId);
    if (cov && cov.leftUsd < MIN_SPEND_USD) {
      throw new DispatchError('BUDGET_EXCEEDED', `Assistant session spent ${usd(cov.spentUsd)} (brain + agents), its whole budget of ${usd(cov.amountUsd)}. Ask the user to raise the budget or switch to No limit (Assistant → Budget) before dispatching more.`, { status: 409, sessionSpent: r4(cov.spentUsd), sessionBudget: cov.amountUsd, reason: 'session_budget' });
    }
  }
  /**
   * A new run under the session budget. No limit: its budget_usd is dropped, with a note and a
   * correction. With a budget: an unpriced model is refused (BUDGET_UNPRICED), the session's split is
   * made when it has none (its first dispatch), and the run's provider must have share left, a re-split
   * first, unless its model is free; else BUDGET_SHARE_EXHAUSTED (409), which names the dry providers
   * and tells the brain to route again. Nothing is reserved: every run draws on its provider's share
   * as it spends. `routed`: the router already noted the task. → the corrections for the answer.
   */
  async function fitBudget(entry, { routed = false } = {}) {
    const corrections = [];
    if (!limitedNow()) {
      if (entry.budgetUsd) {
        const text = `budget_usd ${usd(entry.budgetUsd)} ignored: this session has no budget (No limit)`;
        entry.notes.push(text);
        corrections.push({ field: 'budget_usd', from: entry.budgetUsd, to: null, reason: 'no_limit', text });
        entry.budgetIgnoredUsd = entry.budgetUsd;
        entry.budgetUsd = null;
      }
      return corrections;
    }
    refuseUnpriced(entry);
    const sessionId = entry.assistantSessionId;
    if (!sessionId) return corrections;
    const task = { taskClass: entry.taskClass || null, summary: entry.title || null, provider: entry.provider, model: entry.model || null };
    await budget.ensureSplit(sessionId, { task: routed ? null : task });
    refuseSessionOver(sessionId);
    if (entry.freeModel) return corrections;
    if (!(await budget.ensureCovered(sessionId, { provider: entry.provider, task: routed ? null : task }))) {
      throw new DispatchError('BUDGET_SHARE_EXHAUSTED', `Not dispatched: ${shareText(sessionId, entry.provider)}, and no unspent budget could be moved to it. Route the task again with agent_route (it moves the task to a provider with money left; providers out of share now: ${dryText(sessionId)}), pick a free model, or ask the user to raise the budget (Assistant → Budget).`, { status: 409, provider: entry.provider, dry: budget.dry(sessionId), reason: 'budget_share' });
    }
    return corrections;
  }

  /** The router decided this route as approved, for this session (after a hold was returned on its card). */
  function routeApprovedFor(routeId, sessionId) {
    let decided = null;
    try { decided = router?.status?.(routeId) || null; } catch { decided = null; }
    return decided?.status === 'approved' && String(decided.sessionId || '') === String(sessionId || '');
  }

  async function launchOrQueue(entry, spec, { queuedCount = 0, strict = false } = {}) {
    if (TERMINAL_STATES.has(entry.state)) return { ok: true, queued: false, run: view(entry) };
    const block = railBlock(spec, entry.assistantSessionId);
    if (block) {
      if (strict && !spec.queueIfBusy) {
        entries.delete(entry.runId);
        throw new DispatchError('MAX_CONCURRENT', block, { status: 409 });
      }
      if (strict && queuedCount >= limits.queuedPerSession) {
        entries.delete(entry.runId);
        throw new DispatchError('QUEUE_FULL', `assistant session already has ${queuedCount} queued dispatches`, { status: 409 });
      }
      entry.notes.push(`queued: ${block}`);
      entry.state = 'queued';
      queue.push(entry.runId);
      emit(entry, 'queued', { position: queue.length });
      return { ok: true, queued: true, position: queue.length, run: view(entry) };
    }
    await start(entry);
    return { ok: true, queued: false, run: view(entry) };
  }

  /** Accept a dispatch the router is holding for the user's model choice. */
  function holdForRoute(input, routed, { sessionId, origin, idempotencyKey, reservation, brief = null, remoteNotes = [], agentNote = null, heldAgent = null, browserRequiredBy }) {
    const task = String(input.task || '').trim();
    if (!task) throw new DispatchError('TASK_REQUIRED', 'task is required');
    if (task.length > 20_000) throw new DispatchError('TASK_TOO_LONG', 'task must be at most 20000 characters');
    const cwd = String(input.cwd || input.project || PACKAGE_ROOT).trim();
    if (!cwd || !isDirectory(cwd)) throw new DispatchError('CWD_INVALID', `cwd is not a directory: ${cwd}`);
    const held = [...entries.values()].filter((e) => e.state === 'awaiting_route' && e.assistantSessionId === sessionId).length;
    if (held >= limits.heldPerSession) throw new DispatchError('HELD_FULL', `assistant session already has ${held} dispatches waiting for a model choice`, { status: 409 });
    const runId = randomId();
    const entry = {
      ...baseEntry(runId, sessionId, origin),
      state: 'awaiting_route',
      provider: NATIVE_PROVIDERS.has(String(input.provider || '')) ? String(input.provider) : null,
      model: input.model ? String(input.model) : null, effort: input.effort ? String(input.effort) : null,
      cwd, project: detectProject(cwd) || 'global', title: clip(input.title || task.split('\n')[0], 80), task,
      context: String(input.context || '').trim() || null,
      tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 10) : [],
      workflowId: input.workflowId ? String(input.workflowId) : null, parentRunId: input.parentRunId ? String(input.parentRunId) : null,
      usesBrowser: !!input.usesBrowser, usesComputer: input.usesComputer === true, capability: normalizeCapability(input.capability || 'full'),
      idempotencyKey, browserRequiredBy, rawSpec: { ...input }, route: routed.route,
      ...(heldAgent ? { heldAgent } : {}),
      notes: ['awaiting the user\'s model choice on the route card', ...remoteNotes],
    };
    stampAgentRun(entry, input); // agents-p1
    const heldClass = knownClass(routed.route?.taskClass) || knownClass(input.taskClass);
    if (heldClass) entry.taskClass = heldClass;
    const selection = dispatchTools({ ...input, taskClass: heldClass });
    entry.externalServers = resolveExternalTools({ ...entry, ...input }, selection.servers);
    entry.externalMcpVersion = 2;
    entry.skills = skillChoices(input.skills);
    entry.toolsRequested = selection.requested;
    entry.tools = launchTools(selection);
    entry.usesBrowser = input.usesBrowser === true || selection.groups.some(isBrowserGroup);
    if (brief) entry.brief = brief;
    // A held run belongs to the task that asked for it, whenever the user picks its model.
    entry.taskId = routed?.route?.taskId || taskAtDispatch(sessionId);
    // The run waits on its route card, so the card must still be open: one that closed meanwhile
    // (the user wrote something else, a Stop) would leave a run nothing ever starts or declines.
    // Attached before the run exists: a refusal leaves no entry and no idempotency key behind.
    if (typeof router?.holdRuns === 'function' && router.holdRuns(routed.routeId, [runId]) === false) {
      const closed = router.routeClosedError?.(routed.routeId);
      throw new DispatchError('ROUTE_CANCELLED', closed?.message || 'This route is no longer valid: its card closed before the run could wait on it. Nothing was started; ask the user how to proceed.', { status: 409, routeId: routed.routeId });
    }
    entries.set(runId, entry);
    if (reservation) Object.assign(reservation, { runId, at: now() });
    emit(entry, 'route_pending', { routeId: routed.routeId });
    return {
      ok: true, queued: true, awaitingRoute: true, routeId: routed.routeId, run: view(entry),
      ...(agentNote ? { corrections: [agentNote] } : {}),
      next: 'This run is waiting for the user to pick its model on the route card. Do not dispatch it again. It starts automatically after the pick; the decision arrives as a [SynaBun Mailbox] route_decided event. If the user picks "here" instead, this run never starts and that event asks you to do the task yourself.',
    };
  }

  function workerForRoutePick(entry, target, agentRequest, skills) {
    const runtime = { provider: target.provider, model: target.model || null, effort: target.effort ?? null,
      accountId: target.accountId || null, codexAccountId: null, claudeAccountId: null };
    if (!entry.heldAgent) return { input: { skills, ...entry.rawSpec, ...runtime } };
    // Keep the role pinned while the card is open. The final provider can deliver a different
    // set of external servers, and the owner can select a proposal with a different agent.
    const original = entry.heldAgent.input;
    const sameRole = agentRequest === entry.route?.agentRequest;
    const route = { ...entry.route, agentRequest, skills };
    const input = { ...original, ...runtime };
    if (entry.rawSpec?.moreloginEnvId && (sameRole || original.moreloginProfile || original.morelogin_profile || original.moreloginEnvId || original.morelogin_env_id)) {
      input.moreloginEnvId = entry.rawSpec.moreloginEnvId;
      input.moreloginEnvName = entry.rawSpec.moreloginEnvName;
    }
    const selected = applyRouteAgent(original, input, route, { assistantSessionId: entry.assistantSessionId,
      origin: entry.origin, desktop, resolveExternalTools }, sameRole ? entry.heldAgent.resolved : null);
    return { input: withClassDefaults(selected.input, entry.taskClass), route, note: selected.note };
  }

  /**
   * Why the held run `runId` could not start on `target`, else null: the router's checkHeld, asked
   * before it approves a route card's pick, so a pick resolveRoute would refuse is not approved,
   * saved or reported started. The refusals resolveRoute raises for design runs (sight on the
   * catalog as it stands: MODEL_CANNOT_SEE, MODEL_UNAVAILABLE) and, for every run, browser
   * settings on that provider (BROWSER_SETTINGS_CONFLICT). Other refusals still come in resolveRoute.
   */
  function heldRouteRefusal(runId, target, { agentRequest, skills } = {}) {
    const entry = entries.get(String(runId || ''));
    if (!entry || entry.state !== 'awaiting_route' || !target?.provider) return null;
    const provider = String(target.provider).trim().toLowerCase();
    const model = target.model && String(target.model).trim() ? String(target.model).trim() : null;
    let catalogValue = null;
    try { catalogValue = catalog?.peek?.() || null; } catch { catalogValue = null; }
    const refusal = designRefusal(catalogValue, provider, model, entry.taskClass || null);
    if (refusal) return refusal;
    if (entry.heldAgent) {
      try {
        const pick = workerForRoutePick(entry, target, agentRequest, skills);
        const input = clampRemote(pick.input, entry.assistantSessionId);
        const pin = agentPinOf(input);
        normalizeSpec(input, { catalogValue, taskClass: entry.taskClass, builtin: pin?.source === 'builtin' || !!pin?.classDefault });
        return null;
      } catch (error) { return error; }
    }
    const conflict = browserSettingsConflict({ ...(entry.rawSpec || {}), provider, model }, provider);
    return conflict ? new DispatchError('BROWSER_SETTINGS_CONFLICT', conflict, { status: 400 }) : null;
  }

  /** The user picked a target for a held run: validate, then start or queue it. */
  async function resolveRoute(runId, { target, routeId = null, decidedBy = 'user', remembered = false, optionId = null, agentRequest, skills, hostAccess = false, claim = null } = {}) {
    const entry = entries.get(runId);
    if (!entry || entry.state !== 'awaiting_route' || !target?.provider) {
      if (claim) router?.releaseRoute?.(routeId, claim);
      return { ok: false, code: 'NOT_HELD' };
    }
    if (claim) pendingSingleClaims.set(entry, claim);
    const catalogValue = await catalogSnapshot();
    let spec;
    const remoteNotes = [];
    try {
      if (entry.state !== 'awaiting_route') return { ok: false, code: 'NOT_HELD' };
      const pick = workerForRoutePick(entry, target, agentRequest, skills);
      let input = pick.input.moreloginProfile || pick.input.morelogin_profile ? await withBrowserProfile(pick.input) : pick.input;
      if (entry.state !== 'awaiting_route') return { ok: false, code: 'NOT_HELD' };
      input = clampRemote(input, entry.assistantSessionId, remoteNotes);
      const pin = entry.heldAgent ? agentPinOf(input) : entry.agentPin;
      spec = normalizeSpec(input, { catalogValue, taskClass: entry.taskClass || null, builtin: pin?.source === 'builtin' || !!pin?.classDefault });
      if (pick.route) {
        if (entry.agentRef && !pin) Object.assign(entry, { agentRef: null, agentRevision: null, agentPin: null });
        stampAgentRun(entry, input);
        entry.route = appliedRoute(pick.route, input, pick.note);
        if (pick.note) remoteNotes.push(pick.note.text);
      }
    }
    catch (error) {
      if (entry.state !== 'awaiting_route') return { ok: false, code: 'NOT_HELD' };
      releaseStartupClaim(entry);
      entry.state = 'failed'; entry.completionReason = 'route_invalid'; entry.finishedAt = iso(now()); entry.turnState = 'terminal';
      entry.error = error?.message || String(error);
      entry.notes.push(`route target rejected: ${entry.error}`);
      delete entry.rawSpec;
      delete entry.heldAgent;
      emit(entry, 'failed');
      return { ok: false, error };
    }
    Object.assign(entry, specFields(spec));
    if (!entry.usesBrowser) delete entry.browserRequiredBy;
    entry.notes.push(...(spec.notes || []), ...remoteNotes.filter((note) => !entry.notes.includes(note)), `route decided by ${decidedBy}: ${spec.provider}/${spec.model || 'default'}`);
    entry.route = {
      ...(entry.route || {}), routeId: routeId || entry.route?.routeId || null, status: 'approved', decidedBy, remembered, optionId,
      target: describeTarget(target, { catalog: catalogValue }), decidedAt: iso(now()),
      ...(hostAccess ? { hostAccess: true } : {}),
    };
    delete entry.rawSpec;
    delete entry.heldAgent;
    entry.state = 'queued';
    emit(entry, 'route_decided', { routeId });
    try { return await launchOrQueue(entry, spec); }
    catch (error) { entry.notes.push(`start after route failed: ${error?.message || error}`); return { ok: false, error }; }
  }

  function declineRoute(runId, { reason = 'route_declined' } = {}) {
    const entry = entries.get(runId);
    if (!entry || entry.state !== 'awaiting_route') return false;
    entry.state = 'stopped'; entry.completionReason = reason; entry.finishedAt = iso(now()); entry.turnState = 'terminal'; entry.pending = [];
    // route_here: the user picked "here" on its card, so the assistant does the task itself and this worker never starts.
    const status = reason === 'route_expired' ? 'expired' : reason === 'route_here' ? 'here' : 'declined';
    entry.route = { ...(entry.route || {}), status, decidedBy: reason === 'route_expired' ? 'timeout' : 'user', decidedAt: iso(now()) };
    if (reason === 'route_here') entry.notes.push('the user chose to do this task here, in the conversation: this worker was not started');
    delete entry.rawSpec;
    delete entry.heldAgent;
    emit(entry, 'stopped');
    return true;
  }

  /** Re-dispatch a failed/blocked run one tier up, or on the same model after a transient failure (the user pressed Escalate / Retry). */
  async function escalate(runId, { target = null } = {}) {
    const entry = requireEntry(runId);
    if (isSkillsRun(entry)) throw new DispatchError('NO_ESCALATION', 'Skills runs cannot change runtime or model through escalation.', { status: 409 });
    const to = target?.provider ? target : entry.escalation?.to;
    if (!to?.provider) throw new DispatchError('NO_ESCALATION', `Run ${runId} has no escalation target`, { status: 409 });
    // A transient failure (timeout, rate limit, outage) is retried as it was, not escalated.
    const retry = entry.escalation?.kind === 'retry' && to.provider === entry.provider && String(to.model || '') === String(entry.model || '');
    const summary = entry.lastResult?.summary ? clip(entry.lastResult.summary, 1500) : null;
    const note = retry
      ? `RETRY: a previous attempt on ${entry.provider}/${entry.model || 'default'} ended ${entry.escalation?.reason || entry.state} on a temporary failure (a timeout, rate limit, outage or crash).${summary ? ` Its result: ${summary}` : ''} Try again, continuing from there.`
      : `ESCALATION: a previous attempt on ${entry.provider}/${entry.model || 'default'} ended ${entry.escalation?.reason || entry.state}.${summary ? ` Its result: ${summary}` : ''} Continue from there.`;
    const context = [entry.context, note].filter(Boolean).join('\n\n');
    const result = await dispatch({
      provider: to.provider, model: to.model || null, effort: to.effort || null, task: entry.task, cwd: entry.cwd, context,
      accountId: to.accountId || (to.provider === entry.provider ? entry.accountId : null),
      title: clip(`${entry.title} ${retry ? '↻' : '↑'}`, 80), tags: entry.tags, workflowId: entry.workflowId, parentRunId: runId,
      tools: entry.tools?.some(item => item.startsWith('mcp:')) ? retainExternalRefs(entry.toolsRequested ?? dispatchTools({}).items, entry.tools) : entry.toolsRequested ?? undefined, capability: entry.capability,
      permissionPolicy: entry.permissionPolicy,
      usesBrowser: entry.usesBrowser, usesComputer: entry.usesComputer, maxMinutes: entry.maxMinutes, budgetUsd: entry.budgetUsd,
      ...(entry.moreloginEnvId ? { moreloginEnvId: entry.moreloginEnvId, moreloginEnvName: entry.moreloginEnvName || null } : {}),
      outputSchema: entry.outputSchema, taskClass: entry.taskClass || null,
    }, { assistantSessionId: entry.assistantSessionId, origin: 'ui', brief: entry.brief || null, agentOf: entry });
    const child = entries.get(result?.run?.runId);
    if (child) { child.escalationDepth = (Number(entry.escalationDepth) || 0) + 1; child.escalatedFrom = runId; carryAgentRun(entry, child); /* agents-p1 */ }
    entry.notes.push(`${retry ? 'retried on' : 'escalated to'} ${to.provider}/${to.model || 'default'} as ${result?.run?.runId || '?'}`);
    if (entry.limit && typeof entry.limit === 'object') entry.limit = { ...entry.limit, retriedAt: iso(now()) };
    emit(entry, 'escalated', { childRunId: result?.run?.runId || null });
    return result;
  }
  function computeEscalation(entry, stateOverride = null) {
    if (isSkillsRun(entry) || !router?.escalationFor) return null;
    let found = null;
    try { found = router.escalationFor({ run: stateOverride ? { ...entry, state: stateOverride } : entry, depth: Number(entry.escalationDepth) || 0 }) || null; }
    catch { return null; }
    return found;
  }
  /** The Protect workers setting now, or the default when the host cannot say. */
  function safeWorkerGuard() {
    try { return workerGuard?.() ?? WORKER_GUARD_DEFAULT; } catch { return WORKER_GUARD_DEFAULT; }
  }
  /**
   * Why a run whose task needs the host (its route was made for a worker while the sandbox was off: hostAccess) does
   * not start now, else null: the sandbox is on again. A route says so when it is dispatched; this asks once more as
   * the run really starts, after a queue, a held card or an escalation.
   */
  function hostSandboxRefusal(entry) {
    if (!(entry.hostAccess || entry.route?.hostAccess) || safeWorkerGuard() === 'off') return null;
    return new DispatchError(HOST_SANDBOX_ON_CODE, HOST_SANDBOX_ON_TEXT, { status: 409, runId: entry.runId, routeId: entry.route?.routeId || null });
  }
  /** End a run that may not start (hostSandboxRefusal): nothing ran, its route is given back, the brain hears why. */
  function refuseStart(entry, error) {
    releaseStartupClaim(entry);
    entry.state = 'failed'; entry.turnState = 'terminal'; entry.completionReason = 'sandbox_on'; entry.finishedAt = iso(now());
    entry.error = error.message;
    entry.notes.push(`not started: ${error.message}`);
    emit(entry, 'failed');
    throw error;
  }
  /**
   * A run a provider's usage limit stopped (failed, or a turn that ended blocked or without a result):
   * entry.limit = { provider, accountId, resetsAt (ISO | null), source, detectedAt } for the panel's
   * waiting card and the brain's mailbox line, else null. The reset is the account's own usage window
   * when SynaBun reads one (account-usage.js), else the time the worker's message names (asst-limit.js).
   */
  function noteLimit(entry) {
    if (entry.failure?.source === 'runtime' && entry.failure.cause === 'access') {
      entry.limit = null;
      return null;
    }
    const prev = entry.limit && typeof entry.limit === 'object' ? entry.limit : null;
    const text = [entry.error, entry.lastResult?.summary, entry.lastResult?.question, lastParagraph(entry.lastText), ...(entry.notes || []).slice(-3)]
      .filter(Boolean).map((line) => String(line)).join('\n');
    const read = limitFromText(text, { now: now() });
    let usage = null;
    try { usage = accountUsage?.peek?.(entry.provider, entry.accountId || 'default', { stale: true }) || null; } catch { usage = null; }
    const limited = usage?.limited === true;
    if (!read && !limited) { entry.limit = null; return null; }
    const accountReset = Date.parse(usage?.resetsAt || '');
    const fromAccount = Number.isFinite(accountReset) && accountReset > now() && (limited || read?.resetsAt == null);
    const resetsAt = fromAccount ? accountReset : read?.resetsAt ?? null;
    entry.limit = {
      provider: entry.provider || null,
      accountId: entry.accountId || 'default',
      resetsAt: Number.isFinite(resetsAt) ? new Date(resetsAt).toISOString() : null,
      source: fromAccount ? 'account' : resetsAt != null ? 'message' : null,
      detectedAt: prev?.detectedAt || iso(now()),
    };
    return entry.limit;
  }

  // ── Jev (worker-outcome, rider worker-claim) ────────────────────────────────
  // judge() is bounded by the surface timeout; this guard only keeps a wrapper
  // bug from holding a turn or a 'failed' event forever.
  const JUDGE_GUARD_MS = 10_000;
  function bounded(promise) {
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => null),
      new Promise((resolveGuard) => { timer = setTimeout(() => resolveGuard(null), JUDGE_GUARD_MS); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
  }
  function lastParagraph(text) {
    const parts = String(text || '').split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }
  function tailOf(text, max = 300) {
    const s = String(text || '').trim();
    return s.length > max ? s.slice(s.length - max) : s;
  }
  function judgeContext(entry) {
    return { runId: entry.runId, assistantSessionId: entry.assistantSessionId || null, project: entry.project || null };
  }
  /**
   * What Jev answered for the asked questions, applied or not. The log keeps it
   * beside what was applied, so a cause judged below minConfidence (the 0.61
   * "transient" of the acceptance run) does not read as a missing judgment.
   */
  function judgedView(judged) {
    const v = judged?.verdict;
    if (!v || typeof v !== 'object') return null;
    const round = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x) * 100) / 100 : null);
    const out = {};
    if (judged.asked?.status && typeof v.status === 'string') { out.status = v.status; out.statusConfidence = round(v.statusConfidence); }
    if (judged.asked?.cause && typeof v.cause === 'string') { out.cause = v.cause; out.causeConfidence = round(v.causeConfidence); }
    return Object.keys(out).length ? out : null;
  }
  /**
   * One request about a finished turn, before any result-retry turn: the
   * status (only without a ## Result block, and never for output_schema runs),
   * the cause (no block, or blocked), and the claim (a possible "done" with
   * something to check it against).
   */
  async function judgeTurn(entry, { text, parsed, noBlock, evidence, followUp }) {
    if (!judge?.workerOutcome) return null;
    const ask = {
      status: noBlock && !entry.outputSchema,
      cause: noBlock || parsed.status === 'blocked',
      // At Test density None a "Not tested" result is what the brief asked for, not a claim to check.
      claim: (noBlock || parsed.status === 'done') && evidence.hasEvidence
        && !claimCheckWaived({ level: entry.testDensity || null, taskClass: entry.taskClass || null, text, evidence }),
    };
    if (!ask.status && !ask.cause && !ask.claim) return null;
    const judged = await bounded(judge.workerOutcome({
      task: followUp ? `${entry.task}\n\nFollow-up: ${followUp}` : entry.task,
      message: text,
      declared: parsed.found ? { status: parsed.status, summary: parsed.summary, question: parsed.question } : null,
      run: { provider: entry.provider, state: 'idle', completionReason: null, error: null },
      filesEdited: evidence.files, commands: evidence.commands, toolResults: evidence.results,
    }, ask, judgeContext(entry)));
    if (!judged || typeof judged !== 'object') return null;
    // Only answers to questions this turn asked count.
    return {
      ...judged,
      status: ask.status ? judged.status || null : null,
      cause: ask.cause ? judged.cause || null : null,
      claimFlagged: ask.claim ? !!judged.claimFlagged : false,
      claimProbability: ask.claim ? judged.claimProbability ?? null : null,
    };
  }
  /**
   * A failed run: what kept it from finishing (capability / access / needs the
   * user / transient) decides which escalation is offered, so 'failed' waits
   * for it — at most the surface timeout. Without Jev it is emitted at once.
   */
  function emitFailed(entry, evidenceAcc = null) {
    const done = () => { delete entry.judging; noteLimit(entry); entry.escalation = computeEscalation(entry); emit(entry, 'failed'); };
    if (!judge?.workerOutcome || budgetStopReason(entry.completionReason) || isEvalRun(entry)) { done(); return Promise.resolve(); }
    entry.judging = true;
    const evidence = evidenceSnapshot(evidenceAcc);
    const error = [entry.error, ...(entry.notes || []).slice(-3)].filter(Boolean).map((line) => String(line)).join('\n');
    const last = entry.lastResult && typeof entry.lastResult === 'object' ? entry.lastResult : null;
    return bounded(judge.workerOutcome({
      task: entry.task,
      message: entry.lastText || '',
      declared: last?.found ? { status: last.status, summary: last.summary, question: last.question } : null,
      run: { provider: entry.provider, state: 'failed', completionReason: entry.completionReason || null, error },
      filesEdited: evidence.files, commands: evidence.commands, toolResults: evidence.results,
    }, { status: false, cause: true, claim: false }, judgeContext(entry))).then((judged) => {
      const view = judgedView(judged);
      try {
        if (judged?.cause) {
          entry.failure = { cause: judged.cause, confidence: judged.causeConfidence, needs: clip(entry.error || error || lastParagraph(entry.lastText) || tailOf(entry.lastText), 200) || null, source: 'jev' };
        } else if (view?.cause) {
          // Judged, but below minConfidence: not applied (the escalation stays the old ladder), still visible.
          entry.failure = { cause: null, confidence: null, needs: null, source: 'jev', judgedCause: view.cause, judgedConfidence: view.causeConfidence };
        }
      } catch { /* the failure stays unjudged */ }
      delete entry.judging;
      noteLimit(entry);
      entry.escalation = computeEscalation(entry);
      if (judged?.logId) {
        try { judge.annotate?.(judged.logId, { run: entry.runId, turn: null, source: 'failure', retried: false, status: 'failed', cause: judged.cause || null, claim: null, escalation: entry.escalation?.kind || null, judged: view, applied: { cause: !!judged.cause } }); } catch {}
      }
      emit(entry, 'failed');
    }).catch(() => { if (entry.judging) done(); });
  }

  // The native runtime accepts launch before its provider boots. Its started event commits
  // the claim by removing it from this map. Only a terminal exit before that point gives it back.
  function releaseStartupClaim(entry) {
    if (!pendingSingleClaims.has(entry)) return;
    const claim = pendingSingleClaims.get(entry);
    pendingSingleClaims.delete(entry);
    router?.releaseRoute?.(entry.route.routeId, claim);
  }

  async function start(entry) {
    if (entry.state !== 'queued') return;
    entry.state = 'starting';
    entry.turnState = 'starting';
    try { return await startWorker(entry); }
    catch (error) {
      releaseStartupClaim(entry);
      if (!TERMINAL_STATES.has(entry.state)) {
        entry.state = 'failed'; entry.turnState = 'terminal'; entry.finishedAt = iso(now());
        entry.completionReason = 'startup_error'; entry.error = error?.message || String(error);
        emit(entry, 'failed');
      }
      if (!closing && queue.length) processQueue().catch(() => {});
      throw error;
    }
  }

  async function startWorker(entry) {
    // Every failure exit gives the single route back FIRST (review round 3, I1c-a): before the run reads as failed and
    // before anything is awaited, so a retry that sees the failure is never refused by the route this run still held.
    try { requireConfinementProvider(entry); } catch (error) {
      releaseStartupClaim(entry);
      entry.state = 'failed'; entry.error = error.message; entry.completionReason = 'confinement_provider_mismatch';
      entry.finishedAt = iso(now()); entry.turnState = 'terminal';
      emit(entry, 'failed');
      throw error;
    }
    const runtime = safeRuntime();
    if (!runtime) {
      releaseStartupClaim(entry);
      entry.state = 'failed'; entry.turnState = 'terminal'; entry.completionReason = 'runtime_unavailable'; entry.finishedAt = iso(now());
      entry.error = 'Native loop runtime is not available';
      emit(entry, 'failed');
      throw new DispatchError('RUNTIME_UNAVAILABLE', entry.error, { status: 503 });
    }
    const sandboxed = hostSandboxRefusal(entry);
    if (sandboxed) refuseStart(entry, sandboxed);
    // A queued or held run starts under the budget as it is now (its provider's share included).
    refreshLimits();
    try { await fitBudget(entry, { routed: true }); } catch (error) {
      if (entry.state !== 'starting') throw error;
      releaseStartupClaim(entry);
      entry.state = 'stopped';
      entry.completionReason = error?.code === 'BUDGET_UNPRICED' ? 'budget_unpriced' : error?.code === 'BUDGET_SHARE_EXHAUSTED' ? 'budget_share' : 'session_budget_cap';
      entry.finishedAt = iso(now()); entry.turnState = 'terminal'; entry.pending = [];
      entry.notes.push(`not started: ${error?.message || error}`);
      emit(entry, 'stopped');
      throw error;
    }
    if (entry.state !== 'starting') return;
    if (loopDir && !existsSync(loopDir)) mkdirSync(loopDir, { recursive: true });
    let browserSessionId = null;
    let browserTabId = null;
    pinEntryBrowserProfile(entry);
    // Older records have no source and keep their original browser requirement.
    if (entry.usesBrowser && entry.browserRequiredBy !== null && typeof acquireLoopBrowserAndTab === 'function') {
      let acq;
      try { acq = await acquireLoopBrowserAndTab({ requestedBrowserSessionId: entry.requestedBrowserSessionId, terminalSessionId: entry.runId, logTag: 'assistant:browser' }); }
      catch (error) { acq = { error: error?.message || String(error), code: error?.code }; }
      if (entry.state !== 'starting') {
        if (acq?.browserSessionId) await releaseSharedBrowserTab(acq.browserSessionId, entry.runId).catch(() => {});
        return;
      }
      if (acq?.error) {
        const source = { profile: `morelogin_profile "${entry.moreloginEnvName || entry.moreloginEnvId}" on this dispatch`, design: 'the design task class', shopping: 'the shopping task class', explicit: 'uses_browser:true on this dispatch' }[entry.browserRequiredBy] || 'the saved browser requirement for this worker';
        entry.error = `${acq.error} Browser required by ${source}.`;
        releaseStartupClaim(entry);
        entry.state = 'failed'; entry.turnState = 'terminal'; entry.completionReason = 'browser_unavailable'; entry.finishedAt = iso(now()); entry.notes.push(entry.error);
        emit(entry, 'failed');
        throw new DispatchError('PROVIDER_UNAVAILABLE', entry.error, { status: 500 });
      }
      browserSessionId = acq.browserSessionId || null;
      browserTabId = acq.browserTabId || null;
    }
    // The setting may have changed while the budget and the browser tab were waited for: this read is the one the run
    // starts under and keeps.
    const sandboxOn = hostSandboxRefusal(entry);
    if (sandboxOn) {
      if (browserSessionId) await releaseSharedBrowserTab(browserSessionId, entry.runId).catch(() => {});
      refuseStart(entry, sandboxOn);
    }
    const guardSetting = safeWorkerGuard();
    entry.browserSessionId = browserSessionId;
    entry.browserTabId = browserTabId;
    const liveState = newLiveState(entry);
    live.set(entry.runId, liveState);
    // The guard a read-only / workspace run starts under (never for full, never for a drafting run): the setting
    // now, and a scratch folder of its own. Recorded on the run so the panel and the brain can see it. With the
    // sandbox off, a restricted run and a skills run keep the sandbox they were given (workerRunGuardMode).
    entry.guardMode = workerRunGuardMode(guardSetting, entry);
    if (entry.guardMode === 'enforce' && guardSetting === 'off' && !entry.confinement) entry.notes.push('permission policy "restricted": this run keeps the worker sandbox, although it is off');
    if (entry.provider === 'opencode' && !entry.confinement) resumeInfoOf(entry).persistentOpenCode = true;
    if ((!entry.confinement || isEvalRun(entry)) && entry.guardMode !== 'off' && (entry.capability === 'read-only' || entry.capability === 'workspace')) {
      const scratch = resolve(scratchRoot, entry.runId);
      try { mkdirSync(scratch, { recursive: true }); entry.scratchDir = scratch; } catch (error) { entry.scratchDir = null; entry.notes.push(`scratch folder not made: ${error?.message || error}`); }
    } else entry.scratchDir = null;
    const desktopGrant = mintDesktopGrant(entry);
    const state = runState(entry, { browserSessionId, browserTabId, desktopGrant, startedAt: iso(now()) });
    state.permissionBroker = createBroker(entry.runId);
    // A class's rules (design), read now so an edited override applies without a restart;
    // they go to the prompt only, not into the loop state file.
    const playbook = playbookFor(entry);
    // The project's Style Guide, read now like the rules: its summary and file paths go to the
    // prompt only (never the loop state file). null without a saved guide, or for a class it keeps out.
    const styleGuide = styleGuideFor(entry);
    let skillHint = '';
    if (skillBroker && !entry.confinement) {
      try { skillHint = await skillBroker.hint(entry, entry.task, entry.skills); } catch { /* optional */ }
      if (liveState.dead || liveState.suspending || TERMINAL_STATES.has(entry.state)) return;
    }
    entry.startedAt = state.startedAt;
    try {
      const descriptor = await runtime.launch({
        runId: entry.runId,
        state,
        source: 'assistant',
        focus: entry.focus === true,
        title: entry.title,
        // A skill-evaluation run gets its task as written (a case's request, a grader's brief): the worker preamble and
        // the Result contract would change what is measured.
        buildPrompt: () => (isEvalRun(entry) ? entry.task : buildTaskPrompt({ ...state, ...(playbook ? { playbook } : {}), ...(styleGuide ? { styleGuide } : {}), testDensity: briefTestDensity(entry) }) + (skillHint ? '\n\n' + skillHint : '')),
        wrapAdapter: (adapter, ctx) => createTaskAdapter(adapter, ctx, liveState, state),
      });
      entry.runtime = { status: descriptor.status };
      emit(entry, 'started');
      reconcileKeepAwake();
      return descriptor;
    } catch (error) {
      releaseStartupClaim(entry);
      entry.state = 'failed'; entry.turnState = 'terminal'; entry.completionReason = 'launch_error'; entry.finishedAt = iso(now());
      entry.error = error?.message || String(error);
      entry.notes.push(error?.message || String(error));
      if (browserSessionId) await releaseSharedBrowserTab(browserSessionId, entry.runId).catch(() => {});
      releaseDesktop(entry);
      // The escalation and the 'failed' event follow the cause (fire-and-forget; at once without Jev).
      emitFailed(entry, liveState.evidence || null);
      throw error;
    }
  }
  /** What a run's worker keeps in memory while it lives (never saved): its turn loop, transcript tail, waits. */
  function newLiveState(entry) {
    return {
      entry, ctx: null, ring: [], ringChars: 0, waitResolve: null, idleTimer: null,
      pendingResolvers: new Map(), dead: false, lastEventAt: now(), stalledFlagged: false, turnCounter: 0, abortReason: null,
      evidence: null, // the current turn's commands / tool results / edited files (assistant-evidence.js)
      completed: false, // its turn loop ended on a completion (agent_complete, a closed finished tab, a removal)
    };
  }
  /**
   * Computer use: an unforgeable per-run grant unlocks the `computer` MCP group for this worker only. Passed as a
   * function so the loop runtime's JSON state file never contains it. null for a run without computer use.
   */
  function mintDesktopGrant(entry) {
    if (!entry.usesComputer || !desktop?.mintGrant) return null;
    try { return desktop.mintGrant({ kind: 'run', assistantSessionId: entry.assistantSessionId, runId: entry.runId, provider: entry.provider, model: entry.model, vision: entry.modelInfo?.vision ?? null }) || null; }
    catch (error) { entry.notes.push(`desktop grant failed: ${error?.message || error}`); return null; }
  }
  /**
   * The loop state a run starts (or resumes, with `extra`) with: what its provider factory and its prompt read. Its
   * functions (notes, the CLI's process, the desktop grant) stay in memory: the runtime writes the rest to the run's
   * state file.
   */
  function runState(entry, { browserSessionId = null, browserTabId = null, desktopGrant = null, startedAt = iso(now()), extra = {} } = {}) {
    const extraEnv = {};
    if (entry.claudeConfigDir) extraEnv.CLAUDE_CONFIG_DIR = entry.claudeConfigDir;
    return {
      active: true, task: entry.task, context: entry.context, totalIterations: 1, currentIteration: 0,
      maxMinutes: entry.maxMinutes, startedAt, lastIterationAt: null, retries: 0, pending: false,
      terminalSessionId: entry.runId, usesBrowser: entry.usesBrowser, usesComputer: !!entry.usesComputer, browserSessionId, browserTabId,
      // The run's own MoreLogin profile (server.js runMoreLoginPin reads it back from the state file).
      ...(entry.usesBrowser && entry.moreloginEnvId ? { moreloginEnvId: entry.moreloginEnvId, moreloginEnvName: entry.moreloginEnvName || null } : {}),
      profile: entry.provider, provider: entry.provider, agent: entry.agent || null,
      model: entry.model, modelContextWindow: entry.modelContextWindow || null, effort: entry.effort, tools: entry.tools,
      externalServers: entry.externalServers,
      codexAccountId: entry.codexAccountId, codexHome: entry.provider === 'codex' ? (entryCodexHome(entry)) : null,
      claudeAccountId: entry.claudeAccountId, claudeConfigDir: entry.claudeConfigDir,
      driverType: 'native', runtimeType: 'native', surface: 'sidepanel', runId: entry.runId, cwd: entry.cwd,
      runMode: 'task', assistantSessionId: entry.assistantSessionId, permissionPolicy: entry.permissionPolicy,
      // A Claude worker's CLI stop (--max-budget-usd): a backstop under a budget, none under No limit.
      capability: entry.capability, budgetUsd: entry.budgetUsd, maxBudgetUsd: entry.provider === 'claude-code' ? claudeRunCap(entry) : null,
      // A skill-drafting run's confinement (lib/skills/draft-confinement.js): its adapter enforces it, or refuses to start.
      confinement: entry.confinement || null,
      // The worker confinement (lib/worker-confinement.js): the Protect workers setting as the run starts, kept for
      // its life, and the run's own scratch folder (writable beside the working directory and the temp folder).
      persistentOpenCode: !!entry.resumeInfo?.persistentOpenCode,
      sandboxPlan: entry.resumeInfo?.sandboxPlan || null,
      providerTurnBase: Number(entry.resumeInfo?.providerTurn) || 0,
      adminSandbox: entry.resumeInfo?.adminSandbox === true,
      onCodexSandbox: (value) => { resumeInfoOf(entry).adminSandbox = value === true; persist({ force: true }); },
      onSandboxPlan: (plan) => { resumeInfoOf(entry).sandboxPlan = plan; persist({ force: true }); },
      // Antigravity counts tokens per session (ACP usage): what its session had counted, kept for a resume after a
      // restart, so the resumed run's first turn books only its own.
      sessionUsageBase: entry.provider === 'antigravity' ? entry.resumeInfo?.acpSessionUsage || null : null,
      onSessionUsage: (value) => { if (entry.provider === 'antigravity' && value && typeof value === 'object') resumeInfoOf(entry).acpSessionUsage = value; },
      guardMode: entry.guardMode, scratchDir: entry.scratchDir || null, serverPort: Number(serverPort) > 0 ? Number(serverPort) : null,
      localPortRange: localPortRange && Number(localPortRange.from) > 0 && Number(localPortRange.to) >= Number(localPortRange.from) ? { from: Number(localPortRange.from), to: Number(localPortRange.to) } : null,
      questionTimeoutMs: limits.questionTimeoutMs,
      idleTimeoutMs: entry.idleTimeoutMs, maxTurns: entry.maxTurns, outputSchema: entry.outputSchema, project: entry.project,
      title: entry.title, tags: entry.tags, workflowId: entry.workflowId, parentRunId: entry.parentRunId,
      // The user's brief after a clarification (assistant-task-prompt.js briefBlock).
      brief: entry.brief || null,
      // agents-p4: a team slice's TEAM block (assistant-task-prompt.js teamBlock); null for every other run.
      team: entry.teamBrief || entry.team || null,
      // Image / video creation: the prompt's media block and what the adapter collects ('image' | 'video');
      // design collects its screenshots and images the same way ('image').
      taskClass: entry.taskClass || null, collectMedia: collectedMedia(entry.taskClass),
      // extraEnv is a plain object, so it IS written to the loop state file;
      // keep secrets out of it. The desktop grant rides as a function instead.
      extraEnv,
      desktopGrantProvider: desktopGrant ? () => desktopGrant : null,
      // What the adapter reports while it starts (a Codex worker whose browser-policy hook is not trusted).
      onNote: (text) => { const note = String(text || '').trim(); if (note && !entry.notes.includes(note)) entry.notes.push(note); },
      // A Claude Code worker's CLI (lib/native-loop-providers.js onProcess): saved with the run at once, so the next
      // start can end it should it outlive this server (a crash ends no process) before the session is resumed.
      onProcess: (info) => {
        const pid = Number(info?.pid);
        if (!Number.isInteger(pid) || pid <= 0) return;
        resumeInfoOf(entry).pid = pid;
        entry.resumeInfo.pidStartedAt = info.startedAt || iso(now());
        // An Antigravity run's own home (lib/antigravity/home.js): where its conversation is, for a resume.
        if (typeof info.home === 'string' && info.home) { entry.resumeInfo.antigravityHome = info.home; entry.antigravityHome = info.home; }
        persist({ force: true });
      },
      ...extra,
    };
  }
  /** What a resume after a restart needs that is saved with the run (the CLI's pid, the turn in progress). */
  function resumeInfoOf(entry) {
    if (!entry.resumeInfo || typeof entry.resumeInfo !== 'object') entry.resumeInfo = {};
    return entry.resumeInfo;
  }
  /** The number of the run's last recorded turn (0 before its first): a resumed run's turns go on from it. */
  function lastTurnNumber(entry) {
    return (Array.isArray(entry.turns) ? entry.turns : []).reduce((max, turn) => Math.max(max, Number(turn?.n) || 0), 0);
  }
  /**
   * The turns a run away for a restart will have had when a follow-up reaches it (as turnCounter counts a turn in
   * progress): its recorded turns, the one the restart cut off (its resume continues it), or its first, not yet run.
   */
  function awayTurns(entry) {
    return Math.max(lastTurnNumber(entry), Number(entry.resumeInfo?.inFlight?.turn) || 0, 1);
  }
  /**
   * What the run's prompt says about its project's Style Guide (lib/style-guide/store.js): the
   * summary for the run's class, DESIGN.md and the token files. null when the project has no saved
   * guide, when the guide keeps this class out, or when reading it fails: a run never waits on it.
   */
  function styleGuideFor(entry) {
    try { return loadStyleGuide(entry.cwd, entry.taskClass || null) || null; } catch { return null; }
  }
  /** The session's Test density right now (the user's setting; the default when it cannot be read). */
  function testDensityFor(entry) {
    try { return normalizeTestDensity(testDensity(entry.assistantSessionId || null)); } catch { return normalizeTestDensity(null); }
  }
  /**
   * The level a run's brief carries, read when the prompt is composed and kept on the entry: the
   * claim check and a later follow-up go by what the worker was told. null for a class with no
   * TESTING block.
   */
  function briefTestDensity(entry) {
    entry.testDensity = testingApplies(entry.taskClass || null) ? testDensityFor(entry) : null;
    return entry.testDensity;
  }
  /** A follow-up turn names the level only when the user changed it since the run was last told. */
  function changedTestDensity(entry) {
    if (!testingApplies(entry.taskClass || null)) return null;
    const level = testDensityFor(entry);
    if (level === (entry.testDensity || null)) return null;
    entry.testDensity = level;
    return level;
  }
  /**
   * The rules a run of the entry's class follows (assistant-playbooks.js: the user's override
   * at <dataDir>/playbooks/<name>.md, else the shipped copy), or null. The run's notes say
   * when the override was used or why it was not.
   */
  function playbookFor(entry) {
    const name = classPlaybook(entry.taskClass);
    if (!name) return null;
    let playbook = null;
    try { playbook = loadPlaybook(name, { dataDir }); } catch { playbook = null; }
    if (!playbook) return { name, text: '', source: 'missing' };
    if (playbook.source === 'override') entry.notes.push(`${name} rules: your override ${playbook.path}`);
    if (playbook.note) entry.notes.push(`${name} rules: ${playbook.note}`);
    return playbook;
  }
  function releaseDesktop(entry) {
    if (!entry?.usesComputer || !desktop) return;
    try { desktop.revokeFor?.({ runId: entry.runId }); } catch {}
    try { desktop.releaseOwner?.({ runId: entry.runId }); } catch {}
  }
  function entryCodexHome(entry) {
    if (entry.codexHome) return entry.codexHome;
    const account = entry.codexAccountId ? findCodexAccount(entry.codexAccountId) : getCodexAccount(null);
    return account?.home || CODEX_DEFAULT_HOME || null;
  }

  // ── request broker (questions in every policy; tool approvals under 'ask') ──────────────────────────────────────
  function createBroker(runId) {
    return {
      request: (request = {}) => new Promise((resolvePermission) => {
        const entry = entries.get(runId);
        const liveState = live.get(runId);
        if (!entry || !liveState || liveState.dead || liveState.suspending || TERMINAL_STATES.has(entry.state) || request.signal?.aborted) { resolvePermission({ behavior: 'deny', message: 'Run is no longer tracked.' }); return; }
        const requestId = `perm-${randomBytes(6).toString('hex')}`;
        const kind = request.kind === 'ask' ? 'question' : 'permission';
        const timeoutMs = kind === 'question' ? limits.questionTimeoutMs : limits.permissionTimeoutMs;
        const pending = {
          requestId, kind, toolName: request.toolName || null, input: request.input ?? null,
          protocol: request.protocol || null,
          questions: Array.isArray(request.questions) ? request.questions : [], createdAt: iso(now()), expiresAt: iso(now() + timeoutMs),
        };
        entry.pending = [...(entry.pending || []), pending];
        entry.state = 'awaiting_permission';
        entry.turnState = 'awaiting_permission';
        // Install the resolver before publishing: a synchronous listener can answer at once.
        const timer = setTimeout(() => finishPending(runId, requestId, { behavior: 'deny', message: `No decision within ${Math.round(timeoutMs / 60000)} minutes.`, resolvedBy: 'timeout' }), timeoutMs);
        timer.unref?.();
        const abortSignal = request.signal;
        const onAbort = () => finishPending(runId, requestId, { behavior: 'deny', message: 'Run aborted.', resolvedBy: 'abort' });
        liveState.pendingResolvers.set(requestId, { resolve: resolvePermission, timer, cleanup: () => abortSignal?.removeEventListener?.('abort', onAbort) });
        abortSignal?.addEventListener?.('abort', onAbort, { once: true });
        // Waiting on the answer is not work: the request's own timeout bounds it.
        pauseWork(entry, liveState);
        liveState.ctx?.setPendingRequests?.(entry.pending);
        liveState.ctx?.setTurnState?.('awaiting_permission');
        liveState.ctx?.emit?.({ type: 'synabun.permission_request', requestId, kind, toolName: pending.toolName, input: pending.input, questions: pending.questions });
        try { broadcastSync({ type: 'assistant:permission-request', runId, assistantSessionId: entry.assistantSessionId, provider: entry.provider, request_id: requestId, request: pending }); } catch {}
        emit(entry, kind === 'question' ? 'needs_input' : 'permission_request', { request: pending });
      }),
    };
  }
  function finishPending(runId, requestId, response, { origin = 'system' } = {}) {
    const entry = entries.get(runId);
    const liveState = live.get(runId);
    if (!entry || !liveState) return false;
    const resolver = liveState.pendingResolvers.get(requestId);
    if (!resolver) return false;
    clearTimeout(resolver.timer);
    resolver.cleanup?.();
    liveState.pendingResolvers.delete(requestId);
    const request = (entry.pending || []).find((item) => item.requestId === requestId) || null;
    entry.pending = (entry.pending || []).filter((item) => item.requestId !== requestId);
    liveState.ctx?.setPendingRequests?.(entry.pending);
    if (entry.state === 'awaiting_permission' && entry.pending.length === 0 && !liveState.dead && !liveState.suspending && !liveState.abortReason) {
      entry.state = 'running';
      entry.turnState = 'running';
      startWork(entry, liveState);
      liveState.ctx?.setTurnState?.('running');
    }
    const reply = { behavior: response?.behavior === 'allow' ? 'allow' : 'deny', ...response };
    liveState.ctx?.emit?.({ type: 'synabun.permission_resolved', requestId, behavior: reply.behavior, toolName: request?.toolName || null, resolvedBy: reply.resolvedBy || origin });
    try { broadcastSync({ type: 'assistant:permission-resolved', runId, assistantSessionId: entry.assistantSessionId, requestId, behavior: reply.behavior, resolvedBy: reply.resolvedBy || origin }); } catch {}
    entry.notes.push(`${request?.kind || 'permission'} ${requestId} ${reply.behavior} by ${reply.resolvedBy || origin}`);
    resolver.resolve(reply);
    emit(entry, 'permission_resolved', { requestId, behavior: reply.behavior, resolvedBy: reply.resolvedBy || origin });
    return true;
  }
  function respondPermission(runId, requestId, response = {}, { origin = 'assistant' } = {}) {
    const entry = entries.get(runId);
    if (!entry) throw new DispatchError('RUN_NOT_FOUND', `Unknown run ${runId}`, { status: 404 });
    const liveState = live.get(runId);
    if (!liveState?.pendingResolvers.has(requestId)) {
      const known = (entry.notes || []).some((note) => note.includes(String(requestId)));
      throw new DispatchError(known ? 'PERMISSION_ALREADY_RESOLVED' : 'NO_PENDING_REQUEST', known ? `Request ${requestId} was already resolved` : `No pending request ${requestId} on run ${runId}`, { status: 409 });
    }
    const behavior = response.behavior === 'allow' || response.decision === 'allow' || response.decision === 'answer' ? 'allow' : 'deny';
    // Antigravity saves an "always" answer for every later session of the user's, outside the run: a worker's
    // answer is for this request only.
    if (behavior === 'allow' && !['user','ui'].includes(origin) &&
        entry.pending?.some(p => p.requestId === requestId && p.protocol?.broker === true)) {
      throw new DispatchError('UI_ONLY', 'The owner approves external calls.', { status:403 });
    }
    const always = entry.provider === 'antigravity' ? false : !!response.always;
    try { validateWorkerReply((entry.pending || []).find((p) => p.requestId === requestId), { ...response, behavior }); }
    catch (error) { throw new DispatchError('INVALID_QUESTION_ANSWER', error.message); }
    finishPending(runId, requestId, {
      behavior, updatedInput: response.updatedInput, message: response.message || response.note, always,
      answers: response.answers ?? response.updatedInput?.answers, result: response.result, content: response.content, action: response.action, error: response.error, resolvedBy: origin,
    }, { origin });
    return view(entry);
  }

  // ── task adapter (turn loop) ───────────────────────────────────────────────
  function createTaskAdapter(inner, ctx, liveState, state) {
    const entry = liveState.entry;
    liveState.ctx = ctx;
    liveState.inner = inner;
    startUsageMetering(entry, liveState);
    const waitForFollowUp = () => new Promise((resolveWait) => {
      const finish = (value) => { if (liveState.idleTimer) { clearTimeout(liveState.idleTimer); liveState.idleTimer = null; } liveState.waitResolve = null; resolveWait(value); };
      // The outbox first (Agents P2): what was queued while the turn worked, or while a restart had the run away.
      // Install the wake-up before reading. A commit arriving during that read
      // triggers another look, without two takes racing for the same oldest row.
      let reading = false, again = false;
      const look = async () => {
        if (reading) { again = true; return; }
        reading = true;
        do {
          again = false;
          const next = await nextFollowUp(entry.runId);
          if (liveState.waitResolve !== wake) return;
          if (next) { finish(next); return; }
        } while (again);
        reading = false;
      };
      const wake = value => value?.kind === 'follow-up' ? look() : finish(value);
      liveState.waitResolve = wake;
      if (liveState.abortReason) { finish({ kind: 'abort' }); return; }
      look();
      liveState.idleTimer = setTimeout(() => finish({ kind: 'timeout' }), entry.idleTimeoutMs);
      liveState.idleTimer.unref?.();
    });
    const runInnerTurn = async (prompt, meta, { origin = 'assistant', label = null, followUp = null, taskId = entry.taskId || null, outboxId = null } = {}) => {
      liveState.turnCounter += 1;
      const turnNumber = liveState.turnCounter;
      const startedAt = iso(now());
      // The task this turn works for: every usage row it settles carries it (a result-retry turn included).
      liveState.usageTurn = { n: turnNumber, taskId };
      // Saved with the run: a result that arrives after a restart belongs to the turn that was
      // started, whether or not it was ever recorded.
      usageStateOf(entry).turn = { n: turnNumber, taskId };
      // So is the turn in progress: a restart in it is resumed with the continuation prompt (resumeRun).
      resumeInfoOf(entry).inFlight = { turn: turnNumber, taskId, origin, startedAt };
      liveState.turnUsage = null;
      liveState.turnTokens = zeroTokens();
      liveState.turnOpen = true;
      startUsagePolling(entry, liveState);
      entry.state = 'running';
      entry.turnState = 'running';
      // The work clock runs from here to the turn's end (its result-retry turn included).
      startWork(entry, liveState);
      ctx.setTurnState('running');
      await emit(entry, 'turn_started', { turn: turnNumber });
      persist({ force: true });
      // What this turn runs (commands, tool results, edited files): the evidence behind a "done".
      liveState.evidence = createTurnEvidence();
      // Money booked while this turn runs (OpenCode steps, Codex rollout records).
      liveState.turnMeteredUsd = 0;
      // A queued follow-up is sent exactly here, as its prompt goes to the provider: a restart from now on continues
      // this turn (resumeInfo.inFlight) and never sends the text a second time.
      if (outboxId) { try { await coordination.followUps.markSent([outboxId]); } catch (error) { log(entry.runId, 'assistant:follow-up-error', error?.message || String(error)); } }
      // A steer may land here (steerRun): it clears for the turn it interrupts, never one of its own.
      if (liveState.steer && outboxId && liveState.steer.outboxId === outboxId) liveState.steer = null;
      // A steer that came while the run was still starting (no turn open yet) rides this turn's prompt: the task and
      // the change go together, in the first turn, and its outbox row is sent with it.
      if (liveState.earlySteer && outboxId && liveState.earlySteer.outboxId === outboxId) liveState.earlySteer = null;
      if (liveState.earlySteer && !liveState.steer) {
        const early = liveState.earlySteer;
        liveState.earlySteer = null;
        prompt = `${prompt}\n\n${buildFollowUpPrompt(early.text, state, { turn: turnNumber, maxTurns: entry.maxTurns, origin: 'steer', testDensity: changedTestDensity(entry) })}`;
        if (early.outboxId) { try { await coordination.followUps.markSent([early.outboxId]); } catch (error) { log(entry.runId, 'assistant:follow-up-error', error?.message || String(error)); } }
      }
      const turnInfo = { turnNumber, taskId, origin, label, startedAt, prompt };
      let raw;
      try { raw = await inner.runTurn(prompt, { ...meta, turn: turnNumber, outputSchema: entry.outputSchema || undefined }); }
      catch (error) {
        if (steeredAway(liveState)) return endSteeredTurn(entry, liveState, error, turnInfo);
        throw error;
      }
      // The provider finished the turn although a steer cut it (the interrupt came as it ended, or before the
      // provider had the prompt): the turn still ends as steered, and the steer's own turn follows.
      if (steeredAway(liveState)) return endSteeredTurn(entry, liveState, raw, turnInfo);
      if (entry.provider === 'codex') settleCodexTurn(entry, liveState, raw);
      else if (entry.provider === 'antigravity') settleAntigravityTurn(entry, liveState, raw);
      let text = typeof raw?.text === 'string' ? raw.text : '';
      const evalRun = isEvalRun(entry);
      let parsed = evalRun ? { found: false } : parseResultContract(text);
      parsed.source = parsed.found ? 'contract' : null;
      // A run with an output schema answers with bare JSON: that object is its result, no retry turn.
      if (!parsed.found) parsed = structuredResult(entry, raw, text) || parsed;
      // A skill-evaluation run's answer is what is measured: it is its result as it is (no contract to find).
      if (evalRun && !parsed.found) parsed = { found: true, parseFailed: false, status: 'done', summary: clip(text, 2000), changes: [], files: [], follow_ups: [], media: [], question: '', json: null, jsonError: null, raw: text, source: 'eval' };
      // The server is going down (suspendForShutdown) as the turn ended without its ## Result block: no retry turn can
      // run now. The turn stays in flight, so the resumed worker is asked to finish it; what it spent is booked.
      if (liveState.suspending && !parsed.found) {
        accumulateCost(entry, raw);
        throw Object.assign(new Error('suspended for a server restart'), { name: 'AbortError' });
      }
      const noBlock = !parsed.found && strictResult && !!text.trim() && !liveState.dead;
      const evidence = evidenceSnapshot(liveState.evidence);
      // One Jev request before any retry turn (null without Jev: today's behaviour). Never for an evaluation run.
      const judged = evalRun ? null : await judgeTurn(entry, { text, parsed, noBlock, evidence, followUp });
      let retried = false;
      let retryCost = 0;
      if (judged?.status) {
        // The status its message reports is enough: no result-retry turn.
        parsed.status = judged.status;
        parsed.source = 'jev';
        parsed.judged = { status: judged.status, confidence: judged.statusConfidence };
        if (judged.status === 'needs_input') parsed.question = clip(lastParagraph(text), 500);
        if (evidence.files.length) { parsed.files = [...evidence.files]; parsed.changes = evidence.files.map((path) => ({ path, note: '' })); }
      } else if (noBlock && !liveState.dead && !liveState.abortReason) {
        // Never after a stop (user, cap): the turn ends as aborted instead (handleTurnError).
        retried = true;
        try {
          const retry = await inner.runTurn(buildResultRetryPrompt(), { ...meta, turn: turnNumber, retry: true });
          const retryText = typeof retry?.text === 'string' ? retry.text : '';
          const retryParsed = parseResultContract(retryText);
          if (retryParsed.found) { parsed = { ...retryParsed, source: 'retry' }; text = `${text}\n\n${retryText}`; }
          retryCost = accumulateCost(entry, retry);
          if (entry.provider === 'codex') settleCodexTurn(entry, liveState, retry);
          else if (entry.provider === 'antigravity') settleAntigravityTurn(entry, liveState, retry);
        } catch (error) {
          // Stopped during the retry: the run ends here (handleTurnError books the retry), with no
          // turn_completed or follow-up after it. The first provider turn was paid for: book it first.
          // Suspended for a server restart during it: the turn stays in flight for the resume.
          if (liveState.abortReason || liveState.suspending) { accumulateCost(entry, raw); throw error; }
          // Steered during the result-retry turn: the turn ends as steered (its first provider turn is booked here).
          if (steeredAway(liveState)) { accumulateCost(entry, raw); return endSteeredTurn(entry, liveState, error, turnInfo); }
          retryCost = accumulateCost(entry, error);
          if (entry.provider === 'codex') settleCodexTurn(entry, liveState, error);
          else if (entry.provider === 'antigravity') settleAntigravityTurn(entry, liveState, error);
          entry.notes.push(`result retry failed: ${error?.message || error}`);
        }
      }
      if (judged) {
        // Why it stopped short (blocked, or still no usable status): decides the escalation offered.
        const usable = parsed.found || parsed.source === 'jev';
        if (judged.cause && (parsed.status === 'blocked' || !usable)) {
          parsed.cause = judged.cause;
          parsed.causeConfidence = judged.causeConfidence;
          parsed.needs = clip(parsed.question || (parsed.found ? parsed.summary : '') || lastParagraph(text) || tailOf(text, 300), 200) || null;
        }
        // "Done" while the turn's own output does not show it.
        if (parsed.status === 'done' && judged.claimFlagged) {
          parsed.unverifiedClaim = { probability: judged.claimProbability, evidence: claimEvidenceLine(evidence) };
        }
      }
      // Image / video creation: the files this turn generated, copied under data/media/<runId>/.
      const media = await collectTurnMedia(entry, raw, parsed);
      parsed.media = media.map(({ kind, path, url, mime, bytes }) => ({ kind, path, url, mime, bytes }));
      if (media.length) parsed.files = [...new Set([...(parsed.files || []), ...media.map((m) => m.path)])];
      // The turn's own usage. Codex was read from its rollout at each provider turn's end; OpenCode
      // is reconciled with what its serve stored (child sessions included) before it is settled.
      liveState.turnOpen = false;
      stopUsagePolling(liveState);
      let turnUsage = raw?.usage || null;
      // Codex and Antigravity: what their provider turns (the retry included) reported, in provider keys.
      if (entry.provider === 'codex' || entry.provider === 'antigravity') turnUsage = liveState.turnUsage || null;
      else if (entry.provider === 'opencode') turnUsage = (await settleOpenCodeTurn(entry, liveState)) || turnUsage;
      // A reported cost below an earlier turn's estimate can make this negative: a turn never reads below $0.
      const turnCost = Math.max(0, accumulateCost(entry, raw) + retryCost + (Number(liveState.turnMeteredUsd) || 0));
      // `usage` is what the provider reported (Claude: the first result's main loop only). `tokens`
      // is the whole turn: every row settled for it, the retry turn and sub-agents included.
      const turn = {
        n: turnNumber, taskId, origin, label, startedAt, endedAt: iso(now()), promptPreview: clip(prompt, 200), text: text.slice(0, 20_000),
        usage: turnUsage, tokens: withTotal(liveState.turnTokens), costUsd: Number(turnCost.toFixed(8)), result: parsed, structured: raw?.structured ?? null,
      };
      // Rows that settle from here on (a late rollout record) go to the record itself.
      liveState.turnTokens = null;
      entry.turns = [...(entry.turns || []), turn].slice(-50);
      if (entry.resumeInfo) delete entry.resumeInfo.inFlight;
      entry.lastResult = parsed;
      // The run's own descriptor (lib/native-loop-runtime.js) carries it too, for the surfaces that read that one
      // (the OpenCode panel's pill): a warm worker whose turn ended asking waits on the user, it does not rest.
      ctx.setOutcome?.(parsed.status || null);
      entry.lastText = text.slice(0, 20_000);
      // The whole text goes to disk (lib/assistant-run-tail.js): agent_read format "text" pages through it with `offset`.
      tails.saveText(entry.runId, { turn: turnNumber, text });
      // The turn has ended: its result is in. Idle time from here on is not work.
      pauseWork(entry, liveState);
      // Blocked or contract-less turns offer a one-tier escalation (the run
      // itself stays warm for follow-ups; the brain or the user decides). A
      // status Jev read from the message is a usable result.
      entry.escalation = parsed.status === 'blocked' || (!parsed.found && parsed.source !== 'jev') ? computeEscalation(entry, 'idle') : null;
      // A provider's usage limit that stopped it: when it resets (the panel's waiting card counts to it).
      if (parsed.status === 'blocked' || !parsed.found) noteLimit(entry); else entry.limit = null;
      if (judged?.logId) {
        try {
          judge.annotate?.(judged.logId, {
            run: entry.runId, turn: turnNumber, source: parsed.source, retried, status: parsed.status, cause: parsed.cause || null,
            claim: judged.claimProbability === null || judged.claimProbability === undefined ? null : !!parsed.unverifiedClaim,
            escalation: entry.escalation ? (entry.escalation.kind || 'escalate') : null,
            judged: judgedView(judged), applied: { status: parsed.source === 'jev', cause: !!parsed.cause },
          });
        } catch {}
      }
      // The worker remembers before its ## Result block: this turn's events carry that memory.
      syncMemory(entry);
      if (parsed.status === 'needs_input') emit(entry, 'needs_input', { turn: turnNumber, question: parsed.question });
      await emit(entry, 'turn_completed', { turn: turnNumber });
      announceUnpriced(entry);
      checkSession(entry.assistantSessionId, { source: entry });
      return parsed;
    };
    // A turn a steer interrupted (endSteeredTurn) is followed at once by the steer's own turn, in the same session;
    // a steer of that turn again cuts it too. Its outbox row is marked sent as its prompt goes (runInnerTurn).
    const runSteerable = async (prompt, meta, opts) => {
      let out = await runInnerTurn(prompt, meta, opts);
      while (out?.steered) {
        const steer = liveState.steer;
        if (!steer || liveState.abortReason || liveState.suspending || liveState.dead) return out;
        // The provider's own interrupt must be over before the next prompt goes (OpenCode's session abort).
        try { await steer.settled; } catch {}
        if (liveState.abortReason || liveState.suspending || liveState.dead) return out;
        liveState.steer = null;
        const steerPrompt = buildFollowUpPrompt(steer.text, state, { turn: liveState.turnCounter + 1, maxTurns: entry.maxTurns, origin: 'steer', testDensity: changedTestDensity(entry) });
        const followPrompt = out.notSent && out.prompt ? `${out.prompt}\n\n${steerPrompt}` : steerPrompt;
        try { out = await runInnerTurn(followPrompt, meta, { origin: 'steer', label: clip(steer.text, 80), followUp: steer.text, taskId: steer.taskId || entry.taskId || null, outboxId: steer.outboxId || null }); }
        catch (error) { throw undeliveredSteer(entry, liveState, error); }
      }
      return out;
    };
    return {
      identity: () => (typeof inner.identity === 'function' ? inner.identity() : {}),
      isAlive: () => !liveState.dead && (typeof inner.isAlive === 'function' ? inner.isAlive() : true),
      describe: () => ({ ...(typeof inner.describe === 'function' ? inner.describe() : {}), runMode: 'task' }),
      async runTurn(prompt, meta = {}) {
        // A run resumed after a server restart (resumeRun): one that was in a turn sends the continuation prompt (the
        // runtime's buildPrompt for it) as a turn of its own; one that waited for a follow-up waits again, with a fresh
        // idle timer; one that never got its first turn going sends its task as a new run would.
        const resume = liveState.resume || null;
        liveState.resume = null;
        if (resume?.mode !== 'idle') {
          try {
            await runSteerable(prompt, meta, resume?.mode === 'mid_turn'
              ? { origin: 'resume', label: 'resumed after a server restart', taskId: resume.taskId || entry.taskId || null }
              : { origin: 'dispatch' });
          } catch (error) {
            pauseWork(entry, liveState);
            // The CLI says nothing was saved under this session: the run starts its task again instead of failing.
            if (resume && entry.provider === 'claude-code' && !entry.resumeInfo?.noConversation && !liveState.abortReason && !liveState.suspending && isMissingConversationError(error)) {
              return restartWithoutConversation(entry, liveState);
            }
            return handleTurnError(error, liveState, entry, ctx);
          }
        }
        for (;;) {
          // Suspended for a server shutdown (suspendForShutdown): the next start resumes it; nothing ends here.
          if (liveState.suspending) return { providerSessionId: null };
          // Stopped while the turn ran (a stop that did not fail it): never idle, never take a queued follow-up.
          if (liveState.abortReason) { entry.completionReason = entry.completionReason || liveState.abortReason; return { providerSessionId: inner.identity?.()?.providerSessionId }; }
          // Out of money (its own ceiling, the session's budget, unpriced usage): stop instead of idling
          // warm. A provider share that is used up holds nothing from an idle run: it waits like any other.
          refreshLimits();
          const spentOut = budgetBlock(entry);
          if (spentOut && spentOut.code !== 'BUDGET_SHARE_EXHAUSTED') return budgetStop(entry, spentOut);
          entry.state = 'idle';
          entry.turnState = 'idle';
          ctx.setTurnState('idle');
          emit(entry, 'idle');
          const next = await waitForFollowUp();
          if (liveState.suspending) return { providerSessionId: null };
          if (next.kind === 'abort') { entry.completionReason = entry.completionReason || liveState.abortReason || 'aborted'; return { providerSessionId: inner.identity?.()?.providerSessionId }; }
          if (next.kind === 'complete') {
            entry.completionReason = next.reason || 'complete';
            if (next.stopProvenance) {
              entry.stopProvenance = next.stopProvenance;
              ctx.noteTabClose?.(next.stopProvenance);
            }
            liveState.completed = true;
            return { providerSessionId: inner.identity?.()?.providerSessionId };
          }
          if (next.kind === 'timeout') { entry.completionReason = 'idle_timeout'; return { providerSessionId: inner.identity?.()?.providerSessionId }; }
          if (liveState.turnCounter >= entry.maxTurns) {
            entry.completionReason = 'max_turns';
            entry.notes.push(`follow-up dropped: max turns (${entry.maxTurns}) reached`);
            return { providerSessionId: inner.identity?.()?.providerSessionId };
          }
          refreshLimits();
          let blocked = budgetBlock(entry);
          // Its provider's share is used up: the unspent budget is divided again first.
          if (blocked?.code === 'BUDGET_SHARE_EXHAUSTED' && await coverShare(entry)) blocked = budgetBlock(entry);
          if (blocked) {
            entry.notes.push(`follow-up dropped: ${blocked.message}${blocked.code === 'BUDGET_SHARE_EXHAUSTED' ? '; no unspent budget could be moved to it' : ''}`);
            return budgetStop(entry, blocked);
          }
          // No work time left: a turn started now would only be cut off. The run ends as the cap's timer ends it
          // (stopped, time_cap), so its brain hears it in its mailbox; the follow-up stays in the outbox until
          // finalize cancels it, and the stop event names it.
          if (workLeftMs(entry) <= 0) {
            entry.completionReason = 'time_cap';
            entry.notes.push(`follow-up dropped: its ${entry.maxMinutes} minutes of work time are used up`);
            stop(entry.runId, 'time_cap').catch(() => {});
            return { providerSessionId: inner.identity?.()?.providerSessionId };
          }
          try {
            const followPrompt = buildFollowUpPrompt(next.text, state, { turn: liveState.turnCounter + 1, maxTurns: entry.maxTurns, origin: next.origin, testDensity: changedTestDensity(entry) });
            await runSteerable(followPrompt, meta, { origin: next.origin, label: clip(next.text, 80), followUp: next.text, taskId: next.taskId || entry.taskId || null, outboxId: next.id || null });
          } catch (error) {
            pauseWork(entry, liveState);
            return handleTurnError(error, liveState, entry, ctx);
          }
        }
      },
      async abort(reason = 'aborted') {
        liveState.abortReason = reason;
        abortBroker(liveState);
        if (liveState.waitResolve) liveState.waitResolve({ kind: 'abort' });
        for (const requestId of [...liveState.pendingResolvers.keys()]) finishPending(entry.runId, requestId, { behavior: 'deny', message: 'Run aborted.', resolvedBy: 'abort' });
        try { return await inner.abort?.(reason); } catch { return true; }
      },
      async dispose(options) {
        liveState.dead = true;
        abortBroker(liveState);
        stopUsagePolling(liveState);
        if (liveState.waitResolve) liveState.waitResolve({ kind: 'abort' });
        try { return await inner.dispose?.(options); } catch { return undefined; }
      },
    };
  }
  /**
   * The files one turn generated: what the adapter found (Codex rollout /
   * generated_images/, OpenCode file parts) plus, for an image / video creation
   * or design run, the paths the worker listed under media: (files made during
   * the run only). Each is copied once into <dataDir>/media/<runId>/ and appended to
   * entry.media, whose index is its URL (GET /api/assistant/runs/:runId/media/:n).
   */
  async function collectTurnMedia(entry, raw, parsed) {
    const found = Array.isArray(raw?.media) ? raw.media.filter((item) => item && (item.path || item.data)) : [];
    const named = collectedMedia(entry.taskClass) && Array.isArray(parsed?.media) ? parsed.media.filter((p) => typeof p === 'string' && p.trim()) : [];
    if (!found.length && !named.length) return [];
    const known = new Set((entry.media || []).map((m) => m.original).filter(Boolean));
    const items = [];
    const add = (item, path) => {
      if (path) { if (known.has(path)) return; known.add(path); }
      items.push(path ? { ...item, path } : item);
    };
    for (const item of found) add(item, item.path ? resolve(String(item.path)) : null);
    for (const path of named) add({ source: 'contract' }, isAbsolute(path) ? resolve(path) : resolve(entry.cwd || PACKAGE_ROOT, path));
    const start = (entry.media || []).length;
    const startedMs = Date.parse(entry.startedAt || entry.createdAt || '') || 0;
    // Every turn of the run shares one byte budget.
    const used = (entry.media || []).reduce((sum, m) => sum + (Number(m.bytes) || 0), 0);
    let copied = [];
    try {
      copied = await copyRunMedia({
        root: mediaRoot, runId: entry.runId, items, start, sinceMs: startedMs ? startedMs - 5000 : 0,
        maxBytes: limits.mediaFileBytes, budgetBytes: Math.max(0, limits.mediaRunBytes - used),
      });
    } catch (error) { entry.notes.push(`media copy failed: ${error?.message || error}`); }
    const records = copied.map((m, i) => ({ ...m, url: mediaUrl(entry.runId, start + i) }));
    if (records.length) entry.media = [...(entry.media || []), ...records];
    const skipped = items.length - records.length;
    if (skipped > 0) entry.notes.push(`${skipped} generated file${skipped === 1 ? '' : 's'} not collected (missing, a symlink, not an image or video, too large, over the run's media budget, or older than the run)`);
    return records;
  }
  /**
   * The n-th recorded file of a run for the media route: { path (its real path), mime, kind, bytes }
   * or null. A symlink put in place of the file or of media/<runId>/ is never followed.
   */
  function mediaFile(runId, n) {
    const entry = entries.get(String(runId));
    const item = entry && Number.isInteger(n) && n >= 0 ? entry.media?.[n] : null;
    const real = item?.path ? servableRunMedia(mediaRoot, entry.runId, item.path) : null;
    if (!real) return null;
    return { path: real, mime: mediaType(item.path)?.mime || null, kind: item.kind || null, bytes: item.bytes ?? null };
  }

  /**
   * The result of a turn that answered with structured output and no ## Result block: Claude's
   * structured_output, or (a run with an output schema) a final message that is the JSON itself.
   * null when the turn carried no such object.
   */
  function structuredResult(entry, raw, text) {
    const given = raw?.structured;
    const json = given && typeof given === 'object' && !Array.isArray(given) ? given : (entry.outputSchema ? parseJsonObject(text) : null);
    if (!json) return null;
    const status = typeof json.status === 'string' ? json.status.trim().toLowerCase() : '';
    return {
      found: true, parseFailed: false, status: RESULT_STATUSES.includes(status) ? status : 'done',
      summary: typeof json.summary === 'string' ? json.summary : clip(text, 600), changes: [], files: [], follow_ups: [], media: [],
      question: typeof json.question === 'string' ? json.question : '', json, jsonError: null, raw: text, source: 'structured',
    };
  }

  // ── steer (a change of the work mid-run) ───────────────────────────────────
  /** The turn's provider call ended because a steer interrupted it (and nothing stronger: a stop, a shutdown). */
  function steeredAway(liveState) {
    return !!liveState.steer?.interrupting && !liveState.abortReason && !liveState.suspending && !liveState.dead;
  }
  /**
   * The end of a turn a steer cut: what it spent is booked, its record says `endReason: 'steered'` with no result
   * (never a failure, never a completion: lastResult, the escalation and the worker-end card stay as they were), its
   * work time stops, and the turn loop goes on with the steer's own turn (runSteerable).
   */
  function endSteeredTurn(entry, liveState, error, { turnNumber, taskId, origin, label, startedAt, prompt }) {
    liveState.turnOpen = false;
    stopUsagePolling(liveState);
    const booked = accumulateCost(entry, error);
    if (entry.provider === 'codex') settleCodexTurn(entry, liveState, error);
    else if (entry.provider === 'opencode') bookOpenCodeTurn(entry, liveState, { reconciled: false });
    else if (entry.provider === 'antigravity') settleAntigravityTurn(entry, liveState, error);
    const turn = {
      n: turnNumber, taskId, origin, label, startedAt, endedAt: iso(now()), promptPreview: clip(prompt, 200), text: '',
      usage: liveState.turnUsage || error?.usage || null, tokens: withTotal(liveState.turnTokens || zeroTokens()),
      costUsd: Number(Math.max(0, (Number(booked) || 0) + (Number(liveState.turnMeteredUsd) || 0)).toFixed(8)),
      result: null, endReason: 'steered',
    };
    liveState.turnTokens = null;
    entry.turns = [...(entry.turns || []), turn].slice(-50);
    if (entry.resumeInfo) delete entry.resumeInfo.inFlight;
    entry.steeredTurns = (Number(entry.steeredTurns) || 0) + 1;
    pauseWork(entry, liveState);
    if (liveState.steer) liveState.steer.interrupting = false;
    entry.notes.push(`turn ${turnNumber} interrupted by a steer`);
    emit(entry, 'turn_steered', { turn: turnNumber });
    announceUnpriced(entry);
    checkSession(entry.assistantSessionId, { source: entry });
    // The provider never had the cut turn's prompt (it was still starting): the steer's turn carries it again.
    return { steered: true, turn: turnNumber, notSent: error?.notSent === true, prompt };
  }
  /**
   * The turn that carries a steer after the turn it cut failed (the provider is gone, or ended that turn by itself):
   * the run fails and says so (completionReason `steer_undelivered`, its error names the steer), never ends
   * as completed with no outcome, which is how an unexplained AbortError reads (handleTurnError). A stop, a shutdown
   * and a budget's cap keep their own error. What the error carries (cost, usage) is kept for the booking.
   */
  function undeliveredSteer(entry, liveState, error) {
    if (liveState.abortReason || liveState.suspending || liveState.dead || error?.code === 'BUDGET_CAP' || budgetStopReason(entry.completionReason)) return error;
    entry.completionReason = 'steer_undelivered';
    const why = clip(error?.message || String(error), 300);
    return Object.assign(new Error(`The steer could not be delivered: the turn that carries it failed (${why}).`, { cause: error }),
      error && typeof error === 'object' ? { ...error } : {}, { name: 'Error', code: 'STEER_UNDELIVERED' });
  }
  /**
   * Steer a run: the user changed what it is doing. A turn in flight is interrupted at the provider (the session stays
   * warm, its context kept, tool calls already done stay done), a pending permission or question is denied, and the
   * steer follows at once as the next turn ("STEER from the user (mid-run): …"). An idle run takes it as a follow-up
   * with the same wording; a run away for a restart gets it after its resume. The steer goes through the outbox like
   * every follow-up, so a restart in between still delivers it. → { ok, target, interruptedTurn, run }.
   */
  function abortBroker(state) {
    for (const request of state?.brokerRequests || []) request.abort();
    state?.brokerRequests?.clear();
  }

  async function steerRun(runId, text, { from = 'assistant', assistantSessionId = null } = {}) {
    const entry = entries.get(String(runId || ''));
    if (!entry || (assistantSessionId && String(entry.assistantSessionId || '') !== String(assistantSessionId))) {
      throw new DispatchError('RUN_NOT_FOUND', `Unknown run ${runId}${entry ? ' in this assistant session' : ''}`, { status: 404 });
    }
    const message = String(text || '').trim();
    if (!message) throw new DispatchError('MESSAGE_REQUIRED', 'text is required');
    if (message.length > 20_000) throw new DispatchError('MESSAGE_TOO_LONG', 'text must be at most 20000 characters');
    if (TERMINAL_STATES.has(entry.state) || finalizations.has(entry.runId)) {
      throw new DispatchError('RUN_NOT_ACTIVE', `Run ${entry.runId} is ${TERMINAL_STATES.has(entry.state) ? entry.state : 'finishing'}: a run that ended cannot be steered; dispatch a new run with its result as context.`, { status: 409, resumable: false });
    }
    if (entry.state === 'queued') throw new DispatchError('RUN_NOT_STARTED', `Run ${entry.runId} is still queued`, { status: 409 });
    const origin = from === 'user' ? 'user' : 'assistant';
    const at = iso(now());
    const away = entry.state === 'suspended' || entry.state === 'resuming';
    const liveState = away ? null : live.get(entry.runId);
    if (!away && !liveState) throw new DispatchError('RUN_NOT_ACTIVE', `Run ${entry.runId} has no live worker`, { status: 409 });
    const item = { kind: 'follow-up', text: message, origin: 'steer', at, taskId: taskNow(entry.assistantSessionId) || entry.taskId || null };
    const queued = await queueFollowUp(entry, item);
    // Checked after the queueing: a turn that ended meanwhile leaves the steer to the turn loop, which takes it from
    // the outbox like any follow-up.
    const inFlight = !away && !!liveState.turnOpen && !liveState.waitResolve && !liveState.abortReason && !liveState.dead;
    if (inFlight) {
      let settle;
      const settled = new Promise((done) => { settle = done; });
      liveState.steer = { text: message, outboxId: queued.id || null, taskId: item.taskId, at, interrupting: true, settled };
      abortBroker(liveState);
      // A permission or a question the turn waits on is cancelled first (its tool call is refused).
      for (const requestId of [...liveState.pendingResolvers.keys()]) {
        finishPending(entry.runId, requestId, { behavior: 'deny', message: 'The user steered this run: this request was cancelled and the change follows.', resolvedBy: 'steer' }, { origin: 'steer' });
      }
      try { await liveState.inner?.abort?.('steered'); } catch (error) { log(entry.runId, 'assistant:steer-error', error?.message || String(error)); }
      settle();
    }
    else if (liveState?.waitResolve) liveState.waitResolve({ kind: 'follow-up' });
    else if (liveState && !liveState.abortReason && !liveState.dead) {
      // Still starting (no turn open, none awaited): the first turn takes it with the task (runInnerTurn).
      liveState.earlySteer = { text: message, outboxId: queued.id || null, taskId: item.taskId, at };
    }
    entry.notes.push(`steered by ${origin}${inFlight ? ' (turn interrupted)' : ''}`);
    await emit(entry, 'steered', { runId: entry.runId, text: clip(message, 500), at, interruptedTurn: inFlight, from: origin });
    if (origin === 'user') emit(entry, 'user_intervened', { text: clip(message, 200) });
    return { ok: true, target: { kind: 'run', runId: entry.runId }, interruptedTurn: inFlight, followUpId: queued.id || null, run: view(entry) };
  }
  function handleTurnError(error, liveState, entry, ctx) {
    // Suspended for a server shutdown (suspendForShutdown): the turn the shutdown cut off is resumed on the next start
    // (its in-flight mark stays), and what it spent was settled when it was suspended. Nothing ends here.
    if (liveState.suspending) {
      liveState.turnOpen = false;
      stopUsagePolling(liveState);
      return { providerSessionId: null };
    }
    if (entry.resumeInfo) delete entry.resumeInfo.inFlight;
    // A failed turn was still paid for (a budget-capped run used to read $0).
    liveState.turnOpen = false;
    stopUsagePolling(liveState);
    accumulateCost(entry, error);
    // Codex reports no usage for a failed or aborted turn: its rollout has it (the final poll).
    // Without a rollout nothing is known, so nothing is booked and nothing is flagged.
    if (entry.provider === 'codex') settleCodexTurn(entry, liveState, error);
    // OpenCode: what streamed before the failure, as it stands (its serve may be gone: no reconcile).
    else if (entry.provider === 'opencode') bookOpenCodeTurn(entry, liveState, { reconciled: false });
    // Antigravity: a stopped turn's answer still carried its tokens (the adapter puts them on the abort).
    else if (entry.provider === 'antigravity') settleAntigravityTurn(entry, liveState, error);
    announceUnpriced(entry);
    checkSession(entry.assistantSessionId, { source: entry });
    if (budgetStopReason(entry.completionReason)) return { providerSessionId: null };
    if (error?.code === 'BUDGET_CAP') {
      entry.completionReason = 'budget_cap';
      entry.notes.push('stopped: the Claude CLI reached the budget it started with (the run\'s ceiling, or what the session had left when it started)');
      const runtime = safeRuntime();
      runtime?.stop?.(entry.runId, 'budget_cap').catch(() => {});
      return { providerSessionId: null };
    }
    if (liveState.abortReason || /AbortError|aborted/i.test(String(error?.name || error?.message || ''))) {
      entry.completionReason = entry.completionReason || liveState.abortReason || 'aborted';
      return { providerSessionId: null };
    }
    // Fatal provider error: never let the runtime re-send the whole task.
    liveState.dead = true;
    entry.completionReason = entry.completionReason || 'provider_error';
    entry.notes.push(`provider error: ${error?.message || error}`);
    throw error;
  }
  function budgetStopReason(reason) { return reason === 'budget_cap' || reason === 'session_budget_cap' || reason === 'budget_unpriced' || reason === 'budget_share'; }
  /** Stop a run that is out of money; the runtime ends it as stopped with this reason. */
  function budgetStop(entry, block) {
    entry.completionReason = block.reason;
    entry.notes.push(`stopped: ${block.message}`);
    safeRuntime()?.stop?.(entry.runId, block.reason).catch(() => {});
    return { providerSessionId: null };
  }
  /**
   * Codex usage (raw provider keys) at the list price (assistant-pricing.js, else models.dev) of
   * the model that spent it: the one its rollout recorded, else the run's. null when that model
   * has no list price; another model's rate never stands in for it. `long`: the usage is of
   * responses whose prompt was over / under the long-context size (the meter knows it per
   * response); null when that is not known, and the run's context window decides.
   */
  function priceCodexUsage(entry, usage, rowModel = null, long = null) {
    const model = rowModel || entry.pricingModel || entry.model || null;
    let price = null;
    try { price = model ? pricing?.codexPrice?.(model) || null : null; } catch { price = null; }
    if (!price) return null;
    return codexUsageCostUsd(usage, price, { contextWindow: entry.modelContextWindow || null, long });
  }
  /** Usage no price covers: recorded and flagged, never booked as $0. */
  function markUnpriced(entry, reason) {
    entry.unpricedTurns = (Number(entry.unpricedTurns) || 0) + 1;
    entry.unpricedReason = String(reason || 'no price');
    entry.costBasis = weakerBasis(entry.costBasis, 'unpriced');
  }
  function announceUnpriced(entry) {
    if (!(Number(entry.unpricedTurns) > 0) || entry.unpricedAnnounced) return;
    entry.unpricedAnnounced = true;
    emit(entry, 'budget_unpriced', { text: `this run's usage could not be priced (${entry.unpricedReason}); its tokens are recorded but the session budget cannot meter it.` });
  }
  function codexThreadId(entry) {
    try { return entry.providerThreadId || live.get(entry.runId)?.inner?.identity?.()?.providerThreadId || null; } catch { return entry.providerThreadId || null; }
  }
  /** Add dollars to the run; returns the amount added. */
  function bookCost(entry, cost, basis) {
    const added = Number.isFinite(cost) && cost > 0 ? cost : 0;
    if (added) { entry.costUsd = Number(((Number(entry.costUsd) || 0) + added).toFixed(8)); entry.costBasis = weakerBasis(entry.costBasis, basis || 'reported'); }
    return added;
  }
  /** Add a usage object (provider keys) to the run's legacy running total, entry.usage. */
  function addLegacyUsage(entry, used) {
    if (!used || typeof used !== 'object') return;
    const prev = entry.usage || {};
    const next = {};
    for (const [key, value] of Object.entries(used)) if (Number.isFinite(Number(value))) next[key] = (Number(prev[key]) || 0) + Number(value);
    entry.usage = { ...prev, ...next };
    if (!entry.costBasis || entry.costBasis === 'none') entry.costBasis = 'tokens';
  }
  /**
   * Add one provider turn's charge to the run. `raw.costUsd` is that turn's own
   * charge (the Claude adapter turns the CLI's running total into it); a
   * rejected turn carries it on the error. Codex reports tokens only, and its
   * turn.completed.usage is the thread's running total: they are booked from
   * its rollout instead (settleCodexTurn). Returns the amount added.
   */
  function accumulateCost(entry, raw) {
    if (!raw) return 0;
    const cost = Number(raw.costUsd);
    const added = bookCost(entry, cost, raw.basis || 'reported');
    // Codex and Antigravity usage reaches entry.usage when it is settled (settleCodexTurn, settleAntigravityTurn).
    if (entry.provider !== 'codex' && entry.provider !== 'antigravity') addLegacyUsage(entry, raw.usage);
    return added;
  }

  // ── usage (exact tokens: assistant-usage.js) ───────────────────────────────
  // One meter per run. Each settled row goes to the ledger with the run's task and turn; the
  // legacy entry.usage / entry.costUsd keep the run's own numbers, with or without a ledger.
  const usageStateOf = (entry) => (entry.usageState && typeof entry.usageState === 'object' ? entry.usageState : (entry.usageState = {}));
  const metersOf = (entry) => { if (!meters.has(entry.runId)) meters.set(entry.runId, {}); return meters.get(entry.runId); };
  /** The task of the brain turn in progress (the runtime's), or null. */
  function taskNow(sessionId) {
    if (!sessionId || typeof currentTask !== 'function') return null;
    let task = null;
    try { task = currentTask(sessionId); } catch { task = null; }
    const id = task && typeof task === 'object' ? task.id : task;
    return id ? String(id) : null;
  }
  /** The task a new run belongs to: the brain's current one, else the ledger's (created when the session has none). */
  function taskAtDispatch(sessionId) {
    const id = taskNow(sessionId);
    if (id || !ledger || !sessionId) return id;
    try { return ledger.ensureTask(sessionId)?.id || null; } catch { return null; }
  }
  /**
   * The turn a row belongs to: the one running, else the last one started as saved with the run
   * (after a restart the live stamp is gone and that turn may never have been recorded), else
   * the last one recorded (a run saved before the stamp was).
   */
  function turnStamp(entry) {
    const running = live.get(entry.runId)?.usageTurn;
    if (running) return running;
    const started = entry.usageState?.turn;
    if (started && typeof started === 'object') return { n: started.n ?? null, taskId: started.taskId || entry.taskId || null };
    const last = Array.isArray(entry.turns) ? entry.turns.at(-1) : null;
    return { n: last?.n ?? null, taskId: last?.taskId || entry.taskId || null };
  }
  /** Count a settled row in its turn's tokens: the turn in progress, else that turn's record. */
  function countTurnTokens(entry, stamp, tokens) {
    const liveState = live.get(entry.runId);
    if (liveState?.turnTokens && liveState.usageTurn?.n === stamp.n) { liveState.turnTokens = addTokens(liveState.turnTokens, tokens); return; }
    const turn = stamp.n === null ? null : (entry.turns || []).find((item) => item.n === stamp.n);
    if (turn) turn.tokens = withTotal(addTokens(turn.tokens, tokens));
  }
  /** One settled row: into its turn's tokens, and to the ledger (skipped without one, or for a run outside an assistant session). */
  function settleUsage(entry, row) {
    const stamp = turnStamp(entry);
    countTurnTokens(entry, stamp, row.tokens);
    if (!ledger || !entry.assistantSessionId) return null;
    try {
      return ledger.settle({ sessionId: entry.assistantSessionId, taskId: stamp.taskId, scope: 'run', runId: entry.runId, turn: stamp.n, provider: entry.provider, ...row });
    } catch (error) { log(entry.runId, 'assistant:usage-error', error?.message || String(error)); return null; }
  }
  /** The run's provisional tokens (a turn still running). A finished run has none: what comes late is settled or dropped. */
  function setPendingUsage(entry, tokens, model = null) {
    if (!ledger || !entry.assistantSessionId) return;
    try {
      if (TERMINAL_STATES.has(entry.state) || totalTokens(tokens) === 0) ledger.clearPending(entry.assistantSessionId, entry.runId);
      else ledger.setPending(entry.assistantSessionId, entry.runId, { taskId: turnStamp(entry).taskId, scope: 'run', runId: entry.runId, provider: entry.provider, model: model || entry.model || null, tokens });
    } catch (error) { log(entry.runId, 'assistant:usage-error', error?.message || String(error)); }
  }
  /** The run's exact tokens from the ledger (settled + provisional); null without a ledger or a session. */
  function tokensView(entry) {
    if (!ledger || !entry.assistantSessionId) return null;
    let seen = null;
    try { seen = ledger.runView(entry.assistantSessionId, entry.runId); } catch { seen = null; }
    const zero = withTotal(zeroTokens());
    return { ...(seen?.tokens || zero), pending: seen?.pending || zero, subagents: { total: seen?.subagents?.total || 0 }, fidelity: seen?.fidelity || 'exact' };
  }
  /**
   * A run that will not take another turn: only what a late Claude result needs is kept (the
   * snapshot it is differenced against and the turn it belongs to), the rest is dropped.
   */
  function closeUsageState(entry) {
    const kept = entry.usageState?.claude || null;
    const turn = entry.provider === 'claude-code' ? entry.usageState?.turn || null : null;
    entry.usageState = { ...(kept ? { claude: kept } : {}), ...(turn ? { turn } : {}), closed: true };
  }
  function stopUsagePolling(liveState) {
    if (liveState?.usageTimer) { clearInterval(liveState.usageTimer); liveState.usageTimer = null; }
  }
  /** A run's worker is up: point its meter at the run (OpenCode's root session). */
  function startUsageMetering(entry, liveState) {
    if (entry.provider !== 'opencode') return;
    let root = null;
    try { root = liveState.inner?.identity?.()?.providerSessionId || null; } catch { root = null; }
    if (root) openCodeMeterOf(entry).setRoot(root);
  }
  /**
   * A Codex turn began: while it runs, new rollout records are booked as they land and the caps
   * are checked. The timer ends with the turn (an idle run writes nothing) and starts again with
   * the next one.
   */
  function startUsagePolling(entry, liveState) {
    if (entry.provider !== 'codex' || liveState.usageTimer) return;
    liveState.usageTimer = setInterval(() => {
      if (liveState.dead || !liveState.turnOpen || TERMINAL_STATES.has(entry.state)) { stopUsagePolling(liveState); return; }
      try { if (pollCodex(entry, liveState).rows) enforceMidTurn(entry, liveState); } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); }
    }, Math.max(20, Number(limits.usagePollMs) || 2000));
    liveState.usageTimer.unref?.();
  }

  /**
   * Claude rows into the ledger. The CLI reports what a counted call cost. An estimate row (a
   * call the stream showed and no result counts) has no reported cost: it is priced at list
   * price and added to the run's dollars.
   */
  function settleClaudeRows(entry, rows, settled = null) {
    for (const row of rows || []) {
      const estimate = row.source === CLAUDE_ESTIMATE_SOURCE;
      const costUsd = estimate ? claudeTokensCostUsd(row.model, row.tokens) : row.costUsd;
      if (estimate && costUsd === null) markUnpriced(entry, `no list price for ${row.model}`);
      else if (estimate) bookCost(entry, costUsd, 'estimated');
      settleUsage(entry, {
        model: row.model, part: row.part, tokens: row.tokens, costUsd, costBasis: estimate ? (costUsd === null ? 'unpriced' : 'estimated') : 'reported',
        fidelity: row.fidelity || settled?.fidelity, reason: row.reason ?? settled?.reason ?? null, source: row.source || settled?.source,
      });
    }
  }

  // Claude: every SDK message the adapter forwards.
  function claudeMeterOf(entry) {
    const held = metersOf(entry);
    if (!held.claude) {
      const saved = entry.usageState?.claude || null;
      held.claude = createClaudeMeter({ state: saved || undefined });
      // Earlier turns and no snapshot: the first result cannot be differenced, only its main loop is known.
      if (!saved && (entry.turns || []).length) held.claude.expectHistory();
    }
    return held.claude;
  }
  /**
   * A `result` settles the turn's per-model delta of result.modelUsage (main loop, sub-agents,
   * compaction, helper calls). It does not wait for the turn promise: a result that arrives after
   * an abort is still booked. Dollars stay with total_cost_usd (accumulateCost).
   */
  function meterClaude(entry, message) {
    if (!message || (message.type !== 'assistant' && message.type !== 'stream_event' && message.type !== 'result')) return;
    const meter = claudeMeterOf(entry);
    const { settled, pendingChanged } = meter.onEvent(message);
    if (settled) {
      settleClaudeRows(entry, settled.rows, settled);
      usageStateOf(entry).claude = meter.state();
      // At once: a kill inside the debounce would leave the saved snapshot behind the ledger, and
      // the next result would be counted against the older one.
      persist({ force: true });
    }
    if (!settled && !pendingChanged) return;
    // A result ends the estimate and settle() cleared the ledger's; what streams after it (a
    // background sub-agent) is provisional again until the next result, or dropped when none will come.
    if (TERMINAL_STATES.has(entry.state)) meter.clearPending();
    const pending = meter.pending();
    setPendingUsage(entry, pending.tokens, pending.byModel[0]?.model || null);
    // The calls of the turn in progress at list price: the budget sees them between model calls (the
    // turn's reported cost replaces them at its result).
    const liveState = live.get(entry.runId);
    if (liveState) {
      liveState.claudePendingUsd = pending.byModel.reduce((sum, row) => sum + (Number(claudeTokensCostUsd(row.model, row.tokens)) || 0), 0);
      if (pendingChanged && !settled && liveState.turnOpen) enforceMidTurn(entry, liveState);
    }
  }

  // Codex: the rollout files of the run's thread and its sub-agent threads.
  function codexMeterOf(entry) {
    const state = entry.usageState || {};
    if (state.closed) return null;
    const held = metersOf(entry);
    if (held.codex) return held.codex;
    // Without a thread no model call was made.
    const threadId = codexThreadId(entry);
    if (!threadId) return null;
    held.codex = createCodexMeter({
      codexHome: entryCodexHome(entry) || undefined, threadId, sinceMs: Date.parse(entry.startedAt || entry.createdAt) || 0,
      // A response whose prompt is over its model's long-context size is priced whole at the long rates.
      longPromptTokens: (model) => { try { return pricing?.codexPrice?.(model || entry.pricingModel || entry.model)?.long?.size || 0; } catch { return 0; } },
      state: state.codex || undefined, now,
    });
    return held.codex;
  }
  /**
   * Book Codex usage (raw provider keys) at the list price of `model` ('estimated'), or flag it
   * unpriced. `model` is the one the row's rollout recorded; none means the run's own.
   * `reportedCostUsd`: the turn result carried its own charge, already booked by accumulateCost.
   * `long`: see priceCodexUsage. Returns { added, unpriced }.
   */
  function bookCodexUsage(entry, liveState, used, { model = null, part = 'main', tokens, fidelity, reason, source, reportedCostUsd = null, long = null }) {
    let cost = reportedCostUsd;
    let added = 0;
    if (cost === null) {
      cost = priceCodexUsage(entry, used, model, long);
      if (cost !== null) added = bookCost(entry, cost, 'estimated');
    }
    addLegacyUsage(entry, used);
    if (liveState) {
      const prev = liveState.turnUsage || {};
      liveState.turnUsage = { ...prev, ...Object.fromEntries(Object.entries(used).map(([key, value]) => [key, (Number(prev[key]) || 0) + (Number(value) || 0)])) };
      liveState.turnMeteredUsd = (Number(liveState.turnMeteredUsd) || 0) + added;
    }
    settleUsage(entry, {
      model: model || entry.model || null, part, tokens, costUsd: cost,
      costBasis: cost === null ? 'unpriced' : reportedCostUsd === null ? 'estimated' : 'reported', fidelity, reason, source,
    });
    return { added, unpriced: cost === null && usageTokens(used) > 0 };
  }
  /**
   * What is left of a main-thread rollout row once the usage a turn's own report already booked
   * for that thread (state.codexAdvance, see settleCodexTurn) is taken off it, key by key: the row
   * itself when nothing was advanced, null when the advance covers it.
   */
  function afterCodexAdvance(state, used) {
    const advance = state.codexAdvance;
    if (!advance) return used;
    const rest = { ...used };
    for (const key of CODEX_TOTAL_KEYS) {
      const take = Math.min(Number(used[key]) || 0, Number(advance[key]) || 0);
      rest[key] = (Number(used[key]) || 0) - take;
      advance[key] = (Number(advance[key]) || 0) - take;
    }
    if (!CODEX_TOTAL_KEYS.some((key) => advance[key] > 0)) delete state.codexAdvance;
    rest.total_tokens = rest.input_tokens + rest.output_tokens;
    return usageTokens(rest) > 0 ? rest : null;
  }
  /**
   * Read what the rollouts recorded since the last poll: one row per thread and turn, per model
   * response, compaction calls and sub-agent threads included. `discover`: look for new rollout
   * files now (the meter itself looks every 15 s). Returns { rows, added }.
   */
  function pollCodex(entry, liveState = live.get(entry.runId) || null, { discover = false } = {}) {
    const meter = codexMeterOf(entry);
    if (!meter) return { rows: 0, added: 0 };
    let rows = [];
    try { rows = meter.poll({ discover }); } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); return { rows: 0, added: 0 }; }
    if (!rows.length) return { rows: 0, added: 0 };
    const state = usageStateOf(entry);
    let added = 0;
    let unpriced = null;
    for (const row of rows) {
      const main = row.part === 'main';
      const used = main ? afterCodexAdvance(state, row.usage) : row.usage;
      if (!used) continue;
      const booked = bookCodexUsage(entry, liveState, used, {
        model: row.model, part: row.part, tokens: used === row.usage ? row.tokens : codexUsageTokens(used).tokens,
        fidelity: row.fidelity, reason: row.reason, source: row.source, long: row.long ?? null,
      });
      // What the main thread has booked, in the keys its turns report their running total in.
      if (main) state.codexBooked = Object.fromEntries(CODEX_TOTAL_KEYS.map((key) => [key, (Number(state.codexBooked?.[key]) || 0) + (Number(used[key]) || 0)]));
      added += booked.added;
      if (booked.unpriced) unpriced = row.model || entry.pricingModel || entry.model || 'the Codex default model';
    }
    if (unpriced) markUnpriced(entry, `no list price for ${unpriced}`);
    state.codex = meter.state();
    persist();
    return { rows: rows.length, added };
  }
  /**
   * The end of one Codex provider turn, completed or failed: the final poll (new rollout files
   * are looked for at once, so a sub-agent thread born seconds before the end is in this turn),
   * then the check against the turn's own report. turn.completed.usage is the main thread's
   * running total. What it shows above everything booked for that thread (its rollout was not
   * found, or this turn's records are not in it) is booked now, flagged partial, and taken off
   * the records should they turn up later. Records above the report (they include the compaction
   * call) book nothing more. A failed turn reports none, so without a rollout it books nothing.
   */
  function settleCodexTurn(entry, liveState, raw) {
    const state = usageStateOf(entry);
    if (state.closed) return;
    pollCodex(entry, liveState, { discover: true });
    const total = raw?.usage && typeof raw.usage === 'object' ? raw.usage : null;
    if (total) {
      const delta = Object.fromEntries(CODEX_TOTAL_KEYS.map((key) => [key, Math.max(0, (Number(total[key]) || 0) - (Number(state.codexBooked?.[key]) || 0))]));
      // The report is the base from here on: records above it (compaction) must not hide what a
      // later turn's records miss.
      state.codexBooked = Object.fromEntries(CODEX_TOTAL_KEYS.map((key) => [key, Number(total[key]) || 0]));
      if (usageTokens(delta) > 0) {
        delta.total_tokens = delta.input_tokens + delta.output_tokens;
        state.codexAdvance = Object.fromEntries(CODEX_TOTAL_KEYS.map((key) => [key, (Number(state.codexAdvance?.[key]) || 0) + delta[key]]));
        const reported = Number(raw?.costUsd);
        const result = bookCodexUsage(entry, liveState, delta, {
          tokens: codexUsageTokens(delta).tokens, fidelity: 'partial', reason: 'codex-rollout-missing', source: 'codex-turn-usage',
          reportedCostUsd: Number.isFinite(reported) ? reported : null,
        });
        if (result.unpriced) markUnpriced(entry, `no list price for ${entry.pricingModel || entry.model || 'the Codex default model'}`);
      }
    }
    // At once, not debounced: a kill must not leave the saved meter state behind the ledger.
    persist({ force: true });
  }

  // Antigravity: each provider turn's answer carries that turn's own ACP usage (the adapter takes it off the
  // session's running totals; a failed or stopped turn has none, so the next answer carries it). Tokens only:
  // Antigravity is billed by its Google sign-in and reports no price, so every row is unpriced, never $0.
  /**
   * Book one Antigravity provider turn: its five token classes into the ledger (exact when the agent's own total
   * agrees with one reading of its classes, else partial: 'antigravity-total-mismatch'), its usage in provider keys
   * into the run's and the turn's legacy totals, and the run marked unpriced. Nothing without usage.
   */
  function settleAntigravityTurn(entry, liveState, raw) {
    if (entry.usageState?.closed) return;
    const usage = raw?.usage && typeof raw.usage === 'object' ? raw.usage : null;
    if (!usage) return;
    const { tokens, mismatch } = antigravityUsageTokens(usage);
    if (totalTokens(tokens) === 0) return;
    const used = { input_tokens: tokens.input, output_tokens: tokens.output, reasoning_tokens: tokens.reasoning, cache_read_input_tokens: tokens.cacheRead, cache_write_input_tokens: tokens.cacheWrite };
    addLegacyUsage(entry, used);
    if (liveState) {
      const prev = liveState.turnUsage || {};
      liveState.turnUsage = Object.fromEntries(Object.entries(used).map(([key, value]) => [key, (Number(prev[key]) || 0) + value]));
    }
    markUnpriced(entry, UNPRICED_PROVIDER_REASON);
    // No model named: the one the session runs (the adapter reads it off the session's config options).
    let model = entry.model || null;
    if (!model) { try { model = liveState?.inner?.describe?.()?.model || null; } catch { model = null; } }
    settleUsage(entry, {
      model, part: 'main', tokens, costUsd: null, costBasis: 'unpriced',
      fidelity: mismatch ? 'partial' : 'exact', reason: mismatch ? 'antigravity-total-mismatch' : null, source: 'antigravity-acp-usage',
    });
    // At once, not debounced: a kill must not leave the saved run behind the ledger.
    persist({ force: true });
  }

  // OpenCode: every session of the run's own serve (the root and the `task` tool's child sessions).
  function openCodeMeterOf(entry) {
    const held = metersOf(entry);
    // Message and mark snapshots survive with the session; replayed history must not be charged again.
    if (!held.opencode) held.opencode = createOpenCodeMeter({ state: entry.usageState?.opencode });
    return held.opencode;
  }
  /** The run's own session id, for a message that names none. */
  function openCodeRoot(entry, liveState) {
    try { return liveState?.inner?.identity?.()?.providerSessionId || entry.providerSessionId || null; } catch { return entry.providerSessionId || null; }
  }
  /**
   * OpenCode reports each assistant message's cost ($) and tokens while the
   * turn runs (message.updated), for the run's session and its child sessions.
   * Tokens go to the meter (live until the turn settles). Cost deltas are booked
   * as they arrive, so a turn that fails or is aborted is still paid for, and
   * the caps are checked at every step instead of only at the turn's end.
   */
  function meterOpenCode(entry, liveState, payload = {}) {
    if (entry.usageState?.closed) return;
    const type = String(payload.eventType || '');
    const ev = payload.event || {};
    const meter = openCodeMeterOf(entry);
    if (/^session[.:](created|updated)$/i.test(type)) { meter.onEvent(type, ev); return; }
    if (!/^message[.:]updated$/i.test(type)) return;
    const found = ev.info || ev.message?.info || ev.properties?.info || null;
    if (!found?.id || found.role !== 'assistant') return;
    const info = found.sessionID ? found : { ...found, sessionID: ev.sessionID || openCodeRoot(entry, liveState) || 'root' };
    if (meter.onEvent('message.updated', { info })) {
      const running = meter.live();
      setPendingUsage(entry, running.tokens, openCodeModel(entry, running));
    }
    bookOpenCodeMessage(entry, liveState, info);
  }
  /** The model an OpenCode row names: the run's, else the one that spent most ("provider/model"). */
  function openCodeModel(entry, sum) {
    const top = sum?.byModel?.[0] || null;
    return entry.model || (top ? [top.provider, top.model].filter(Boolean).join('/') : null);
  }
  /**
   * The price of the model an OpenCode message ran on, with its name: the message's own
   * providerID / modelID (a child session may run another model than the run) from the catalog,
   * the run's for a message that names none. price is null when it is not known; the run
   * model's rate never stands in for another model's.
   */
  function openCodePrice(entry, info) {
    const own = info.modelID ? [info.providerID, info.modelID].filter(Boolean).join('/') : null;
    const runModel = entry.pricingModel || entry.model || null;
    if (!own || (runModel && own.toLowerCase() === String(runModel).toLowerCase())) return { price: entry.modelInfo?.price || null, model: runModel };
    let row = null;
    try { const known = catalog?.peek?.() || null; row = known ? findModel(known, 'opencode', own)?.row || null : null; } catch { row = null; }
    return { price: row?.price || null, model: own };
  }
  /**
   * One assistant message's dollars and legacy usage, by what grew since it was last seen. A
   * finished message with tokens and no cost is a free model, or one OpenCode could not price:
   * it is estimated at its own model's price. The estimate is provisional. When the message
   * reports a cost later (the stored copy at the turn's end), only the difference is booked.
   */
  function bookOpenCodeMessage(entry, liveState, info) {
    // A finished run keeps no message book: what comes late is dropped, not booked from zero.
    if (entry.usageState?.closed) return;
    const book = liveState.meter || (liveState.meter = new Map(Object.entries(entry.usageState?.opencodeMessages || {})));
    const key = `${info.sessionID || ''}:${info.id}`;
    const prev = book.get(key) || { cost: 0, usage: null, completed: false, estimate: 0 };
    const reported = Number(info.cost);
    const cost = Number.isFinite(reported) && reported > prev.cost ? reported : prev.cost;
    const used = openCodeUsage(info.tokens) || prev.usage;
    const completed = prev.completed || !!info.time?.completed;
    const usageDelta = used ? Object.fromEntries(Object.entries(used).map(([name, value]) => [name, Math.max(0, value - (Number(prev.usage?.[name]) || 0))])) : null;
    let estimate = Number(prev.estimate) || 0;
    let delta = cost - prev.cost;
    // The reported cost replaces the estimate booked for this message (the difference can be negative).
    if (delta > 0 && estimate > 0) { delta -= estimate; estimate = 0; }
    // Dollars of this turn (the turn record) and of the run's OpenCode messages (the ledger row).
    const paid = (amount) => {
      liveState.turnMeteredUsd = (Number(liveState.turnMeteredUsd) || 0) + amount;
      liveState.openCodeUsd = (Number(liveState.openCodeUsd) || 0) + amount;
    };
    if (delta > 0 || usageTokens(usageDelta) > 0) accumulateCost(entry, { costUsd: delta > 0 ? delta : 0, usage: usageDelta, basis: 'reported' });
    if (delta < 0) entry.costUsd = Number(Math.max(0, (Number(entry.costUsd) || 0) + delta).toFixed(8));
    if (delta) paid(delta);
    if (completed && !prev.completed && !(cost > 0) && usageTokens(used) > 0) {
      const { price, model } = openCodePrice(entry, info);
      if (price?.basis === 'free') entry.costBasis = weakerBasis(entry.costBasis, 'free');
      else if (price && (Number(price.input) > 0 || Number(price.output) > 0)) {
        estimate = Number((((used.input_tokens * price.input) + ((used.output_tokens + used.reasoning_tokens) * price.output)
          + (used.cache_read_input_tokens * (price.cacheRead ?? price.input)) + (used.cache_write_input_tokens * price.input)) / 1e6).toFixed(8));
        accumulateCost(entry, { costUsd: estimate, basis: 'estimated' });
        paid(estimate);
      } else markUnpriced(entry, `OpenCode reported no cost for ${model || 'its default model'} and it has no list price`);
    }
    book.set(key, { cost, usage: used, completed, estimate });
    usageStateOf(entry).opencodeMessages = Object.fromEntries(book);
    usageStateOf(entry).opencode = openCodeMeterOf(entry).state();
    if (delta > 0 || completed) enforceMidTurn(entry, liveState);
  }
  /**
   * Settle what the meter counted since the last turn: the root session as 'main', the child
   * sessions as 'subagents'. Exact when the serve's stored messages were merged first. Returns the
   * turn's own usage (provider keys), or null when it used nothing.
   */
  function bookOpenCodeTurn(entry, liveState, { reconciled = false } = {}) {
    if (entry.usageState?.closed) return null;
    const meter = openCodeMeterOf(entry);
    const delta = meter.markTurn();
    usageStateOf(entry).opencode = meter.state();
    const fidelity = reconciled ? 'exact' : 'partial';
    const reason = reconciled ? null : 'opencode-not-reconciled';
    const source = reconciled ? 'opencode-messages' : 'opencode-events';
    const model = openCodeModel(entry, delta);
    // The dollars were booked per message as they streamed: the main row carries what was booked
    // since the last settle (reported steps and estimates, child sessions included).
    const usdNow = Number(liveState?.openCodeUsd) || 0;
    const paidUsd = Number((usdNow - (Number(liveState?.openCodeUsdSettled) || 0)).toFixed(8));
    // A net refund (a reported cost below an estimate an earlier row carried) cannot be a row:
    // the mark stays, so the next dollars are booked net of it.
    if (liveState && paidUsd >= 0) liveState.openCodeUsdSettled = usdNow;
    const shared = { model, costBasis: ['none', 'tokens'].includes(entry.costBasis) ? null : entry.costBasis, fidelity, reason, source };
    settleUsage(entry, { ...shared, part: 'main', tokens: delta.main, costUsd: paidUsd > 0 ? paidUsd : null });
    settleUsage(entry, { ...shared, part: 'subagents', tokens: delta.subagents, costUsd: null });
    setPendingUsage(entry, zeroTokens());
    // At once, not debounced: a kill must not leave the saved run behind the ledger.
    persist({ force: true });
    if (totalTokens(delta.tokens) === 0) return null;
    const t = delta.tokens;
    return { input_tokens: t.input, output_tokens: t.output, reasoning_tokens: t.reasoning, cache_read_input_tokens: t.cacheRead, cache_write_input_tokens: t.cacheWrite };
  }
  /** A finished OpenCode turn: merge what the serve stored (a message the stream missed, child sessions), then settle. */
  async function settleOpenCodeTurn(entry, liveState) {
    let fetchers = null;
    try { fetchers = liveState.inner?.usageFetchers?.() || null; } catch { fetchers = null; }
    let reconciled = false;
    if (fetchers && !entry.usageState?.closed) {
      let failed = false;
      const root = openCodeRoot(entry, liveState);
      // One failed read ends the reconcile: the rest fail at once instead of each waiting on a dead
      // serve. An answer that comes after that (or after the time limit below) is not used: the
      // turn was settled without it, and the next turn's reconcile reads the serve again.
      const guarded = (name, after = () => {}) => async (sessionId) => {
        if (failed) throw new Error('OpenCode usage was not reconciled');
        try {
          const rows = await fetchers[name](sessionId);
          if (failed) throw new Error('OpenCode usage was not reconciled');
          after(rows, sessionId);
          return rows;
        } catch (error) { failed = true; throw error; }
      };
      const meter = openCodeMeterOf(entry);
      // A serve that never answers must not hold the run's next turn.
      let timer = null;
      const expired = new Promise((resolveExpired) => {
        timer = setTimeout(() => {
          failed = true;
          log(entry.runId, 'assistant:meter-error', 'OpenCode usage reconcile timed out');
          resolveExpired();
        }, Math.max(1, Number(limits.usageReconcileMs) || 10_000));
        timer.unref?.();
      });
      try {
        await Promise.race([expired, meter.reconcile({
          children: guarded('children'),
          // A stored message the stream never delivered is paid for like any other.
          messages: guarded('messages', (rows, sessionId) => {
            for (const item of Array.isArray(rows) ? rows : []) {
              const info = item?.info || item;
              if (info?.id && info.role === 'assistant') bookOpenCodeMessage(entry, liveState, info.sessionID ? info : { ...info, sessionID: sessionId || root || 'root' });
            }
          }),
        })]);
        reconciled = !failed;
      } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); }
      clearTimeout(timer);
    }
    return bookOpenCodeTurn(entry, liveState, { reconciled });
  }
  /** The run ended: last rows in, nothing provisional left, and only what a late Claude result needs is kept. */
  function finishUsage(entry, liveState) {
    stopUsagePolling(liveState);
    if (liveState) liveState.turnOpen = false;
    if (entry.provider === 'codex') settleCodexTurn(entry, liveState, null);
    else if (entry.provider === 'opencode' && meters.get(entry.runId)?.opencode) bookOpenCodeTurn(entry, liveState, { reconciled: false });
    // Settled: the per-message book (one snapshot per message of the run) is not needed again.
    if (liveState?.meter) liveState.meter = null;
    // A Claude call the stream showed and no result counted (the run was stopped mid-turn, or a
    // background sub-agent reported after the last result) was still spent: no further turn will
    // settle it, so it is booked as an estimate. A result that arrives late takes it off its delta.
    const claude = meters.get(entry.runId)?.claude;
    if (claude) {
      const rows = typeof claude.settlePending === 'function' ? claude.settlePending({ reason: 'no-result' }) : (claude.clearPending(), []);
      if (rows.length) { settleClaudeRows(entry, rows); usageStateOf(entry).claude = claude.state(); }
    }
    if (ledger && entry.assistantSessionId) { try { ledger.clearPending(entry.assistantSessionId, entry.runId); } catch {} }
    closeUsageState(entry);
    const held = meters.get(entry.runId);
    if (held) { held.codex = null; held.opencode = null; }
  }
  /**
   * The budget checked between provider steps (Claude model calls, OpenCode steps, Codex rollout
   * records): the run stops as soon as it reaches its ceiling or the session its budget. Its
   * provider's share running dry divides the unspent budget again first (shareRanDry).
   */
  function enforceMidTurn(entry, liveState) {
    if (TERMINAL_STATES.has(entry.state) || liveState.budgetStopping) return;
    refreshLimits();
    const block = budgetBlock(entry);
    if (block?.code === 'BUDGET_SHARE_EXHAUSTED') shareRanDry(entry);
    else if (block) {
      liveState.budgetStopping = true;
      entry.completionReason = block.reason;
      entry.notes.push(`stopped mid-turn: ${block.message}`);
      safeRuntime()?.stop?.(entry.runId, block.reason).catch(() => {});
    }
    checkSession(entry.assistantSessionId, { source: entry });
  }
  /**
   * A provider's share ran dry while a run of it works: the session's unspent budget is divided again
   * (budget planner). Only when no money could move to it are that provider's runs of the session
   * stopped (completion reason budget_share). One check per session and provider at a time.
   */
  function shareRanDry(entry) {
    const sessionId = entry.assistantSessionId;
    if (!sessionId) return;
    const key = `${sessionId}:${entry.provider}`;
    if (shareChecks.has(key)) return;
    const check = coverShare(entry).then((covered) => {
      if (covered || TERMINAL_STATES.has(entry.state)) return;
      // Spent again meanwhile: the share as it is now decides.
      const still = budgetBlock(entry);
      if (still?.code !== 'BUDGET_SHARE_EXHAUSTED') return;
      stopProviderRuns(sessionId, entry.provider, still.message);
    }).catch(() => {}).finally(() => { if (shareChecks.get(key) === check) shareChecks.delete(key); });
    shareChecks.set(key, check);
  }

  // ── run ↔ memory ───────────────────────────────────────────────────────────
  /**
   * A memory whose source_ref is the run id covers the run: the worker's own
   * (its task prompt asks for it), the brain's, or the auto memory. Without
   * this lookup a run whose worker remembered read memoryStored:false for
   * good, and the brain got memory_due for work that was already stored.
   */
  function syncMemory(entry, { announce = false } = {}) {
    if (!entry || entry.memoryStored) return !!entry?.memoryStored;
    if (typeof memory?.memoryForRun !== 'function') return false;
    let memoryId = null;
    try { memoryId = memory.memoryForRun(entry.runId) || null; } catch { memoryId = null; }
    if (!memoryId) return false;
    entry.memoryId = String(memoryId);
    entry.memoryStored = true;
    if (announce) emit(entry, 'memory_stored', { memoryId: entry.memoryId });
    else persist();
    return true;
  }

  // ── server restart: suspend, then resume ───────────────────────────────────
  // Every restart ends the provider processes of its workers (they are its children). A native worker that may
  // continue (lib/worker-resume.js resumeRefusal) is suspended as the server goes down and resumed on the next start
  // as the same run: its runId, provider conversation and sidepanel tab. See docs/assistant.md.

  /**
   * The server is going down (`reason`: the shutdown's): every eligible native worker is suspended
   * (state 'suspended', no end, no end card), and its runId returned for the runtime to keep (native-loop-runtime.js
   * shutdown's `keep`: its CLI is ended, its record kept). Called first by the graceful shutdown (server.js), and by
   * shutdown() for an exit that skipped it. Idempotent.
   */
  function suspendForShutdown(reason = 'server_shutdown') {
    closing = true;
    const kept = [];
    for (const entry of entries.values()) {
      // Idempotent in its answer too: on a signal the Assistant's handler (shutdown()) gets here before the graceful
      // shutdown does, and a run left out of `keep` would be stopped by the runtime instead of suspended.
      if (entry.state === 'suspended' && live.get(entry.runId)?.suspending && !finalizations.has(entry.runId)) { kept.push(entry.runId); continue; }
      if (!SUSPENDABLE_STATES.has(entry.state) || finalizations.has(entry.runId)) continue;
      const liveState = live.get(entry.runId) || null;
      // Only a run whose worker is up, or whose resume is starting it (its session is known): one still starting for
      // the first time has no session to resume yet.
      if (!liveState || liveState.dead || (!liveState.inner && !liveState.resuming)) continue;
      // Skill evaluation and drafting runs end as before (the runtime stops them).
      if (entry.confinement) continue;
      const refused = resumeRefusal(entry, { atShutdown: true, workLeftMs: workLeftMs(entry) });
      if (refused) {
        if (entry.refusedAtShutdown) continue;
        // A Claude Code worker that may not continue (resumed too often, out of work time) ends interrupted with why
        // when the runtime stops it (finalize), and is said again once the server is back (loadRegistry): the brain's
        // mailbox goes down with this server.
        entry.resumeRefused = refused;
        entry.refusedAtShutdown = true;
        entry.completionReason = entry.completionReason || 'server_restart';
        entry.error = `Not resumed after the server restart: ${refused}`;
        entry.notes.push(`not resumed: ${refused}`);
        continue;
      }
      // A resume still starting keeps what it was resuming: the turn the earlier restart cut off (resumeInfo.inFlight)
      // or the wait for a follow-up.
      const midTurn = entry.state !== 'idle' && liveState.resume?.mode !== 'idle';
      pauseWork(entry, liveState);
      liveState.suspending = true;
      if (liveState.idleTimer) { clearTimeout(liveState.idleTimer); liveState.idleTimer = null; }
      entry.state = 'suspended';
      entry.turnState = 'suspended';
      entry.suspendedAt = iso(now());
      entry.suspendReason = String(reason || 'server_shutdown');
      delete entry.crashed;
      // An open permission request goes with the process: the resumed worker asks again.
      for (const requestId of [...liveState.pendingResolvers.keys()]) finishPending(entry.runId, requestId, { behavior: 'deny', message: 'Server restarting; ask again after resume.', resolvedBy: 'server_restart' });
      entry.pending = [];
      // What the cut-off turn spent so far is booked now (an estimate per call the stream showed: no result will
      // count them); the meter takes the resumed CLI's counters as its new baseline (rebaseClaudeUsage).
      try { suspendUsage(entry, liveState); } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); }
      entry.notes.push(`suspended: the server went down (${entry.suspendReason}) ${midTurn ? 'during a turn' : 'while it waited for a follow-up'}; it resumes when the server is back`);
      emit(entry, 'suspended', { text: 'suspended: SynaBun is restarting; this run resumes as soon as the server is back (no action needed)' });
      kept.push(entry.runId);
    }
    if (kept.length) persist({ force: true });
    return kept;
  }
  /**
   * A resumed Claude Code worker whose session id has no saved conversation (it was cut off before the CLI wrote one):
   * suspended again and resumed with no session, so it runs its original task from the beginning. Once per run.
   */
  async function restartWithoutConversation(entry, liveState) {
    liveState.suspending = true;
    liveState.turnOpen = false;
    stopUsagePolling(liveState);
    const info = resumeInfoOf(entry);
    delete info.inFlight;
    info.noConversation = true;
    // The attempt that found nothing never ran: it does not count against the run's resumes.
    entry.resumes = Math.max(0, (Number(entry.resumes) || 0) - 1);
    entry.state = 'resuming';
    entry.turnState = 'resuming';
    entry.notes.push('no conversation was saved before the restart: the run starts its original task again');
    persist({ force: true });
    const held = await safeRuntime()?.suspend?.(entry.runId, 'no_saved_conversation');
    if (held) {
      setTimeout(() => {
        if (entry.state !== 'resuming' || closing) return;
        resumeRun(entry).catch((error) => notResumed(entry, error?.message || String(error)));
      }, 0);
    }
    return { providerSessionId: null };
  }
  /** Book pending provider usage and save the meter baseline before the process ends. */
  function suspendUsage(entry, liveState) {
    if (entry.provider === 'codex') pollCodex(entry, liveState, { discover: true });
    if (entry.provider === 'opencode' && liveState) bookOpenCodeTurn(entry, liveState);
    stopUsagePolling(liveState);
    if (liveState) liveState.turnOpen = false;
    const claude = meters.get(entry.runId)?.claude;
    if (claude && typeof claude.settlePending === 'function') {
      const rows = claude.settlePending({ reason: 'no-result' });
      if (rows.length) settleClaudeRows(entry, rows);
      usageStateOf(entry).claude = claude.state();
    }
    if (ledger && entry.assistantSessionId) { try { ledger.clearPending(entry.assistantSessionId, entry.runId); } catch { /* nothing pending */ } }
  }
  /**
   * The process of a suspended run's CLI, if it still runs: told to stop (an exit handler cannot wait for it). Not
   * when the runtime is ending it already (its record is suspended): a second signal could cut its clean exit short.
   * Windows has no SIGTERM (a signal ends the CLI alone and leaves its tool's processes): the tree is ended with
   * taskkill, which returns once it is done.
   */
  function signalWorkerProcess(entry) {
    try { if (safeRuntime()?.get?.(entry.runId)?.status === 'suspended') return; } catch { /* no runtime: signal it */ }
    let pid = null;
    try { pid = live.get(entry.runId)?.inner?.processInfo?.()?.pid || null; } catch { pid = null; }
    if (!pid) return;
    if (process.platform === 'win32') { try { endProcessTree(pid); } catch { /* gone, or not allowed */ } return; }
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  }

  /**
   * The resumed CLI starts its counters where its transcript's last cost-state left them (lib/worker-resume.js
   * readCostState): the Claude meter takes that as its baseline and the adapter its cost counter, so the first turn
   * after the resume is charged for itself only. What the cut-off turn spent was booked when the run was suspended; a
   * crash booked nothing, so what the CLI counted after the run's last settled result is settled now, from its own
   * counts (one result made of the cost-state). Returns the cost base for the adapter (costBaseUsd).
   */
  function rebaseClaudeUsage(entry) {
    let costState = null;
    try {
      const transcript = findClaudeTranscript({ sessionId: entry.providerSessionId, configDir: entry.claudeConfigDir || null });
      costState = transcript ? readCostState(transcript, entry.providerSessionId) : null;
    } catch { costState = null; }
    const state = usageStateOf(entry);
    if (entry.crashed && costState?.modelUsage) {
      try {
        const meter = claudeMeterOf(entry);
        const before = meter.state().snapshot;
        if (!before || countersCover(costState.modelUsage, before)) {
          const { settled } = meter.onEvent({ type: 'result', subtype: 'success', uuid: `resume:${entry.runId}:${Number(entry.resumes) || 0}`, session_id: entry.providerSessionId, modelUsage: costState.modelUsage, usage: {} });
          if (settled) { settleClaudeRows(entry, settled.rows, settled); bookCost(entry, Number(settled.costUsd) || 0, 'reported'); }
        }
      } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); }
    }
    const held = metersOf(entry);
    const saved = held.claude ? held.claude.state() : (state.claude || {});
    state.claude = { ...saved, snapshot: costState?.modelUsage || null, unbaselined: null, history: false };
    held.claude = null;
    delete entry.crashed;
    persist({ force: true });
    return costState ? costState.totalCostUsd : 0;
  }
  /** Whether per-model counters `now` are at or above `before` for every model and counter (the same process went on). */
  function countersCover(nowUsage, before) {
    const keys = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'];
    return Object.entries(before || {}).every(([model, counters]) => {
      const current = nowUsage?.[model];
      return !!current && keys.every((key) => (Number(current[key]) || 0) >= (Number(counters?.[key]) || 0));
    });
  }

  /**
   * After a restart (loadRegistry filled bootResumes / bootInterrupts): the runs that will not resume are said
   * ('interrupted', with why) and their runtime records ended; the others are resumed one at a time, in the order they
   * were dispatched, ahead of every queued dispatch. Runs a lowered concurrency limit holds back wait at the head of
   * the queue (processQueue resumes them).
   */
  async function resumeOnBoot() {
    // The limits as the user set them (assistant-config.json), not the defaults.
    refreshLimits();
    const runtime = safeRuntime();
    const ids = bootResumes.splice(0)
      .map((runId) => entries.get(runId)).filter((entry) => entry?.state === 'resuming')
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      // A run that may wait for the browser extension goes after those that need nothing to come back.
      .sort((a, b) => Number(!!a.usesBrowser) - Number(!!b.usesBrowser))
      .map((entry) => entry.runId);
    // Held for this dispatcher from here on: the runtime's own hold no longer ends them.
    for (const runId of ids) { try { runtime?.keepSuspended?.(runId); } catch { /* ended meanwhile */ } }
    for (const runId of bootInterrupts.splice(0)) {
      const entry = entries.get(runId);
      if (!entry) continue;
      // Stopped on purpose while the last server went down (after this dispatcher stopped listening): that stop stands.
      const stoppedRecord = runtime?.get?.(runId);
      if (stoppedRecord?.status === 'stopped' && stoppedRecord.stopProvenance) {
        Object.assign(entry, { state: 'stopped', completionReason: stoppedRecord.stoppedReason, stopProvenance: stoppedRecord.stopProvenance });
        delete entry.resumeRefused;
        emit(entry, 'stopped');
        continue;
      }
      // A CLI a crash left behind goes with the run.
      await endOldProcess(entry);
      try { await runtime?.endSuspended?.(runId, 'server_restart', { error: entry.resumeRefused ? `not resumed: ${entry.resumeRefused}` : null }); } catch { /* not held */ }
      emit(entry, 'interrupted', { text: `not resumed after the server restart: ${entry.resumeRefused || 'it could not continue'}` });
    }
    // A resumed CLI connects to SynaBun's MCP as it starts: not before this server answers.
    if (ids.length && typeof serverReady === 'function') { try { await serverReady(); } catch { /* resume anyway */ } }
    const held = [];
    for (const runId of ids) {
      const entry = entries.get(runId);
      if (!entry || entry.state !== 'resuming') continue;
      const spec = { provider: entry.provider, accountId: entry.accountId, workflowId: entry.workflowId, usesComputer: !!entry.usesComputer };
      const block = railBlock(spec, entry.assistantSessionId, { except: runId });
      if (block) { entry.notes.push(`resume queued: ${block}`); held.push(runId); persist(); continue; }
      // What it threw (a folder that cannot be made, a full disk) ends it, with why: nothing else would.
      try { await resumeRun(entry); } catch (error) { log(runId, 'assistant:resume-error', error?.message || String(error)); await notResumed(entry, error?.message || String(error)); }
    }
    if (held.length) { queue.unshift(...held); processQueue().catch(() => {}); }
  }

  /**
   * Continue a run a server restart cut off (state 'resuming'): what start() does for a new run (the budget as it is
   * now, a browser tab, the desktop grant, the permission broker), then the runtime resumes the run's record with its
   * Claude session (resumeSessionId). A run that was in a turn gets the continuation prompt (buildResumePrompt) as its
   * next turn; one that waited for a follow-up waits again; one that never got its first turn going is sent its task.
   * A run that cannot be resumed ends as interrupted, with why. It holds its provider's slot from the call on (the
   * callers check the rails just before it, in the same tick).
   */
  async function resumeRun(entry) {
    if (entry.state !== 'resuming') return null;
    resumeInProgress.add(entry.runId);
    try { return await continueRun(entry); } finally { resumeInProgress.delete(entry.runId); }
  }
  async function continueRun(entry) {
    if (closing) return null;
    const runtime = safeRuntime();
    if (!runtime?.resume) return await notResumed(entry, 'the native loop runtime is not available');
    // Its record ended while the last server went down (a deliberate stop after this dispatcher stopped listening):
    // that end stands, with who asked for it.
    const endedRecord = runtime.get?.(entry.runId);
    if (endedRecord && TERMINAL_STATES.has(endedRecord.status)) { await finalize(entry, endedRecord); return null; }
    refreshLimits();
    const refusal = resumeRefusal(entry, { now: now(), workLeftMs: workLeftMs(entry), isDirectory, accountUnusable: providerAccountUnusable });
    if (refusal) return await notResumed(entry, refusal);
    try { await fitBudget(entry, { routed: true }); } catch (error) { return await notResumed(entry, `the budget does not allow it (${error?.message || error})`); }
    if (entry.state !== 'resuming' || closing) return null; // stopped meanwhile, or the server is going down again
    // Its own ceiling (budget_usd), with what its cut-off turn was booked at the suspension (fitBudget checks the
    // session and the share only): a run out of money is not resumed, as a turn that ends out of money does not idle.
    const spentOut = budgetBlock(entry);
    if (spentOut && spentOut.code !== 'BUDGET_SHARE_EXHAUSTED') {
      entry.completionReason = spentOut.reason;
      return await notResumed(entry, `the budget does not allow it (${spentOut.message})`);
    }
    if (!runtime.isSuspended?.(entry.runId)) return await notResumed(entry, 'its runtime record is gone');
    // A crash ended no process: the CLI the run had may still be there, finishing the cut-off tool call. It is ended
    // first; one that cannot be checked keeps the run from resuming (two processes on one session would both write its
    // transcript).
    const orphan = await endOldProcess(entry);
    if (orphan.state === 'unknown' || orphan.state === 'still_running') {
      return await notResumed(entry, `its old ${providerName(entry.provider)} process (pid ${orphan.pid}) ${orphan.state === 'unknown' ? 'may still be running and could not be checked' : 'did not stop'}`);
    }
    if (entry.state !== 'resuming' || closing) return null;
    const costBaseUsd = entry.provider === 'claude-code' ? rebaseClaudeUsage(entry) : 0;
    if (loopDir && !existsSync(loopDir)) mkdirSync(loopDir, { recursive: true });
    // Its browser session went with the server: a new one (the resume prompt names it).
    let browserSessionId = null;
    let browserTabId = null;
    pinEntryBrowserProfile(entry);
    if (entry.usesBrowser && entry.browserRequiredBy !== null && typeof acquireLoopBrowserAndTab === 'function') {
      const acq = await acquireResumeBrowser(entry);
      if (acq?.cancelled) return null;
      if (acq?.error) return await notResumed(entry, `no browser tab: ${acq.error}`);
      browserSessionId = acq.browserSessionId || null;
      browserTabId = acq.browserTabId || null;
    }
    if (entry.state !== 'resuming' || closing) {
      if (browserSessionId) await releaseSharedBrowserTab(browserSessionId, entry.runId).catch(() => {});
      return null;
    }
    entry.browserSessionId = browserSessionId;
    entry.browserTabId = browserTabId;
    if (entry.scratchDir) { try { mkdirSync(entry.scratchDir, { recursive: true }); } catch { /* the guard says so when it needs it */ } }
    const inFlight = entry.resumeInfo?.inFlight || null;
    const turned = lastTurnNumber(entry);
    // Nothing was saved under its session (restartWithoutConversation): its task runs from the beginning, in a new one.
    const noConversation = !!entry.resumeInfo?.noConversation;
    const mode = noConversation ? 'fresh' : inFlight ? 'mid_turn' : turned > 0 ? 'idle' : 'fresh';
    const liveState = newLiveState(entry);
    liveState.turnCounter = turned;
    liveState.resume = { mode, taskId: inFlight?.taskId || null };
    // Follow-ups sent while it was away wait in the outbox: its turn loop takes them like any queued follow-up.
    // The transcript tail kept on disk goes on where it was.
    for (const line of tails.readTail(entry.runId)) pushRingLine(liveState, line);
    live.set(entry.runId, liveState);
    const desktopGrant = mintDesktopGrant(entry);
    const state = runState(entry, {
      browserSessionId, browserTabId, desktopGrant,
      startedAt: entry.startedAt || iso(now()),
      extra: { resumeSessionId: noConversation ? null : entry.providerSessionId, resumeThreadId: entry.providerThreadId, costBaseUsd, resumingWorker: true, antigravityHome: entry.resumeInfo?.antigravityHome || null },
    });
    // The CLI's spend stop (--max-budget-usd) counts from the total the resumed CLI restores (costBaseUsd): what the run
    // may still spend (its ceiling less what it spent, never more than the session has left) goes on top of that. A
    // backstop only: the dispatcher holds the run to its ceiling and its share between calls.
    const allowanceUsd = claudeRunCap(entry, { spentUsd: entry.costUsd });
    if (Number(allowanceUsd) > 0) state.maxBudgetUsd = Number((Number(allowanceUsd) + Math.max(0, Number(costBaseUsd) || 0)).toFixed(2));
    state.permissionBroker = createBroker(entry.runId);
    const at = clockTime(entry.suspendedAt);
    const selfRestarts = isInside(entry.cwd, PACKAGE_ROOT);
    const playbook = mode === 'fresh' ? playbookFor(entry) : null;
    const styleGuide = mode === 'fresh' ? styleGuideFor(entry) : null;
    const prompt = () => (mode === 'mid_turn'
      ? buildResumePrompt(state, { at, selfRestarts })
      : buildTaskPrompt({ ...state, ...(playbook ? { playbook } : {}), ...(styleGuide ? { styleGuide } : {}), testDensity: briefTestDensity(entry) }));
    entry.resumes = (Number(entry.resumes) || 0) + 1;
    entry.resumedAt = iso(now());
    entry.state = 'starting';
    entry.turnState = 'starting';
    entry.notes.push(`resumed after the server restart${at ? ` at ${at}` : ''} (${entry.resumes} of ${MAX_RESUMES}): ${mode === 'mid_turn' ? 'it continues the turn the restart cut off' : mode === 'idle' ? 'it waits for a follow-up again' : 'its first turn starts again'}`);
    // A shutdown while its CLI starts suspends it again (suspendForShutdown): the next start resumes it.
    liveState.resuming = true;
    try {
      const descriptor = await runtime.resume({
        runId: entry.runId,
        state,
        buildPrompt: prompt,
        wrapAdapter: (adapter, ctx) => createTaskAdapter(adapter, ctx, liveState, state),
      });
      entry.runtime = { status: descriptor.status };
    } catch (error) {
      // Suspended again by a shutdown while its CLI started: the start was cancelled, nothing ended.
      if (entry.state === 'suspended') return null;
      // The runtime ended its record (resume_failed): its run-stopped event ended the run here too.
      const why = error?.message || String(error);
      if (browserSessionId) await releaseSharedBrowserTab(browserSessionId, entry.runId).catch(() => {});
      if (!TERMINAL_STATES.has(entry.state)) return await notResumed(entry, why);
      entry.notes.push(`not resumed: ${why}`);
      persist();
      return null;
    }
    if (entry.state === 'suspended') return null;
    delete entry.suspendedAt;
    delete entry.suspendReason;
    emit(entry, 'resumed', {
      resumes: entry.resumes,
      text: `resumed after the server restart${at ? ` at ${at}` : ''} (${entry.resumes} of ${MAX_RESUMES}): ${mode === 'mid_turn' ? 'it continues the turn the restart cut off; its result arrives as usual' : mode === 'idle' ? 'it waits for a follow-up again' : 'it starts its task again'}. Nothing to do.`,
    });
    reconcileKeepAwake();
    return view(entry);
  }
  /**
   * A browser tab for a resuming run. The extension reconnects by itself a moment after the server is back, so "not
   * connected" is waited out up to this start's deadline; any other answer is final. → the acquisition, { error }, or
   * { cancelled } when the run was stopped or the server began to go down during the wait.
   */
  async function acquireResumeBrowser(entry) {
    if (!resumeBrowserDeadline) resumeBrowserDeadline = now() + resumeBrowserWaitMs;
    for (;;) {
      const acq = await acquireLoopBrowserAndTab({ requestedBrowserSessionId: entry.requestedBrowserSessionId, terminalSessionId: entry.runId, logTag: 'assistant:browser' }).catch((error) => ({ error: error?.message || String(error) }));
      if (!/EXTENSION_NOT_CONNECTED/.test(String(acq?.error || ''))) return acq;
      if (entry.state !== 'resuming' || closing) return { cancelled: true };
      const left = resumeBrowserDeadline - now();
      if (left <= 0) return { ...acq, error: `the browser extension did not reconnect within ${Math.round(resumeBrowserWaitMs / 1000)} seconds of the restart. ${acq.error}` };
      await new Promise((done) => { const timer = setTimeout(done, Math.min(left, resumeBrowserPollMs)); timer.unref?.(); });
      if (entry.state !== 'resuming' || closing) return { cancelled: true };
    }
  }
  /**
   * The CLI a run had before a crash may still be there, finishing its cut-off tool call (a crash ends no process): it
   * is ended once its command line shows it is this run's (lib/worker-resume.js endOrphanProcess), before a resume and
   * when a run a restart cut off ends without one. → { state, pid } ('gone' without a saved pid).
   */
  async function endOldProcess(entry) {
    const pid = Number(entry?.resumeInfo?.pid) || null;
    if (!pid) return { state: 'gone', pid: null };
    let orphan = null;
    try { orphan = await endOrphanProcess({ pid, runId: entry.runId }); } catch { orphan = { state: 'unknown' }; }
    if (orphan.state === 'ended' || orphan.state === 'killed') entry.notes.push(`its old ${providerName(entry.provider)} process (pid ${pid}) still ran after the restart and was ${orphan.state}`);
    if (orphan.state !== 'unknown' && orphan.state !== 'still_running' && entry.resumeInfo) {
      delete entry.resumeInfo.pid;
      delete entry.resumeInfo.pidStartedAt;
    }
    return { ...orphan, pid };
  }
  /** A run that could not be resumed after a restart ends as interrupted, with why (its notes, its error, its event). */
  async function notResumed(entry, why) {
    if (TERMINAL_STATES.has(entry.state)) return null;
    const index = queue.indexOf(entry.runId);
    if (index !== -1) queue.splice(index, 1);
    // Follow-ups accepted for it while it was away (agent_send) reach nobody: its end says so, with the first of them.
    const waiting = await cancelFollowUps(entry.runId);
    const undelivered = waiting.length ? `; ${waiting.length} follow-up${waiting.length === 1 ? '' : 's'} sent while it was away ${waiting.length === 1 ? 'was' : 'were'} not delivered (${waiting.length === 1 ? '' : 'the first: '}"${clip(waiting[0].text, 160)}")` : '';
    // Nothing of it may go on: a CLI a crash left behind is ended too.
    endOldProcess(entry).then(() => persist()).catch(() => {});
    entry.notes.push(`not resumed: ${why}${undelivered}`);
    entry.resumeRefused = why;
    entry.completionReason = entry.completionReason || 'server_restart';
    const error = `Not resumed after the server restart: ${why}${undelivered}`;
    let ended = false;
    try { ended = !!safeRuntime()?.isSuspended?.(entry.runId); } catch { ended = false; }
    // The runtime's run-stopped event finalizes the run here (onRuntimeMessage); without a record it is done here.
    if (ended) safeRuntime().endSuspended(entry.runId, 'server_restart', { error }).catch(() => {});
    if (!TERMINAL_STATES.has(entry.state)) await finalize(entry, { status: 'interrupted', stoppedReason: 'server_restart', error });
    return null;
  }

  // ── follow-ups / lifecycle controls ────────────────────────────────────────
  function requireEntry(runId) {
    const entry = entries.get(runId);
    if (!entry) throw new DispatchError('RUN_NOT_FOUND', `Unknown run ${runId}`, { status: 404 });
    return entry;
  }
  function sendTurn(runId, text, { origin = 'assistant', queue: allowQueue = true } = {}) {
    const entry = requireEntry(runId);
    const message = String(text || '').trim();
    if (!message) throw new DispatchError('MESSAGE_REQUIRED', 'text is required');
    if (message.length > 20_000) throw new DispatchError('MESSAGE_TOO_LONG', 'text must be at most 20000 characters');
    if (TERMINAL_STATES.has(entry.state) || finalizations.has(runId)) throw new DispatchError('RUN_NOT_ACTIVE', `Run ${runId} is ${TERMINAL_STATES.has(entry.state) ? entry.state : 'finishing'}; dispatch a new run with the previous result as context.`, { status: 409, resumable: false });
    if (entry.state === 'queued') throw new DispatchError('RUN_NOT_STARTED', `Run ${runId} is still queued`, { status: 409 });
    // Away for a server restart (suspended, or being resumed): the follow-up waits for the run and goes to it after
    // its resume, like a follow-up queued behind a turn. Should the run not resume, it ends and says why.
    const away = entry.state === 'suspended' || entry.state === 'resuming';
    const liveState = away ? null : live.get(runId);
    if (!away && !liveState) throw new DispatchError('RUN_NOT_ACTIVE', `Run ${runId} has no live worker`, { status: 409 });
    if ((away ? awayTurns(entry) : liveState.turnCounter) >= entry.maxTurns) throw new DispatchError('MAX_TURNS', `Run ${runId} reached its max turns (${entry.maxTurns})`, { status: 409 });
    refreshLimits();
    const blocked = budgetBlock(entry);
    if (blocked) {
      const next = blocked.reason === 'budget_cap' ? 'Dispatch a new run with its result as context.'
        : blocked.reason === 'budget_share' ? 'No unspent budget could be moved to it. Route the follow-up as a new task with agent_route (it moves the task to a provider with money left), or ask the user to raise the budget (Assistant → Budget).'
          : blocked.reason === 'budget_unpriced' ? 'Dispatch a new run on a priced or free model with its result as context.'
            : 'Ask the user to raise the budget or switch to No limit (Assistant → Budget).';
      throw new DispatchError(blocked.code, `Run ${runId} cannot take a follow-up: ${blocked.message}. ${next}`, { status: 409, reason: blocked.reason, ...blocked.detail });
    }
    // No work time left: the turn loop would drop the follow-up, so refuse it here (a follow-up
    // queued while a turn still works is checked again when that turn ends).
    if (workLeftMs(entry) <= 0) {
      throw new DispatchError('TIME_CAP', `Run ${runId} cannot take a follow-up: its ${entry.maxMinutes} minutes of work time are used up. Dispatch a new run with its result as context.`, { status: 409, reason: 'time_cap', maxMinutes: entry.maxMinutes ?? null, workMs: workUsedMs(entry) });
    }
    // A follow-up works for the task in progress when it is sent, which may be a later one than the run's.
    const item = { kind: 'follow-up', text: message, origin, at: iso(now()), taskId: taskNow(entry.assistantSessionId) || entry.taskId || null };
    // Every follow-up goes through the outbox (Agents P2), also one an idle run takes at once: the queue is one, in
    // order, and what it holds outlives a restart.
    const idle = !away && !!liveState.waitResolve && !followUpCount(runId);
    if (!idle && !allowQueue) {
      throw new DispatchError('TURN_ACTIVE', away
        ? `Run ${runId} is ${entry.state === 'suspended' ? 'suspended while the server restarts' : 'being resumed after a server restart'}; retry when it is idle or pass queue:true`
        : `Run ${runId} is busy; retry when idle or pass queue:true`, { status: 409 });
    }
    return queueFollowUp(entry, item).then(queued => {
      if (origin === 'user') emit(entry, 'user_intervened', { text: clip(message, 200) });
      liveState?.waitResolve?.({ kind: 'follow-up' });
      if (idle) {
        return { ok: true, queued: false, turn: liveState.turnCounter + 1, followUpId: queued.id, run: view(entry) };
      }
      emit(entry, 'follow_up_queued', { queued: queued.position });
      return {
        ok: true, queued: true, position: queued.position, followUpId: queued.id, run: view(entry),
        ...(away ? { note: 'The run resumes after the server restart; this follow-up goes to it then.' } : {}),
      };
    });
  }
  /**
   * Before a follow-up: when the run's provider share is used up, the session's unspent budget is
   * divided again (Jev or the fallback), so sendTurn decides on the share as it is after that.
   * Never throws; resolves to whether the provider can pay now.
   */
  async function coverFollowUp(runId) {
    const entry = entries.get(String(runId || ''));
    if (!entry || TERMINAL_STATES.has(entry.state)) return true;
    const blocked = budgetBlock(entry);
    if (blocked?.code !== 'BUDGET_SHARE_EXHAUSTED') return !blocked;
    return coverShare(entry);
  }
  function complete(runId, { reason = 'complete', stopProvenance = null } = {}) {
    const entry = requireEntry(runId);
    const liveState = live.get(runId);
    if (TERMINAL_STATES.has(entry.state)) return { ok: true, run: view(entry) };
    if (liveState?.waitResolve) { liveState.waitResolve({ kind: 'complete', reason, stopProvenance }); return { ok: true, run: view(entry) }; }
    return stop(runId, reason, stopProvenance);
  }
  /**
   * The user closed the sidepanel tab of a worker that reported its task done
   * and waits warm for a follow-up (its X, or Back to Assistant): the run is
   * completed the way agent_complete completes it, with the reason
   * `tab_closed`. Its result stays as the worker reported it, and the brain is
   * handed no stop to react to. Any other run is refused (RUN_NOT_FINISHED):
   * the tab then stops it as its X always did. A run that already ended is
   * left as it is.
   */
  function completeClosedTab(runId, stopProvenance = null) {
    const entry = requireEntry(runId);
    if (TERMINAL_STATES.has(entry.state)) return { ok: true, completed: false, alreadyTerminal: true, run: view(entry) };
    if (!finishedIdle(entry, { outcomes: ['done'] }) || !live.get(runId)?.waitResolve) {
      const outcome = entry.lastResult?.status || null;
      throw new DispatchError('RUN_NOT_FINISHED', `Run ${runId} is ${entry.state}${outcome ? ` (last result: ${outcome})` : ''}: closing its tab completes only a worker that reported its task done and waits for a follow-up.`, { status: 409, state: entry.state, outcome });
    }
    return { ...complete(runId, { reason: 'tab_closed', stopProvenance: stopProvenance ? stampStopProvenance('tab_closed', stopProvenance, iso(now())) : null }), completed: true };
  }
  async function stop(runId, reason = 'unknown', stopProvenance = null) {
    const entry = requireEntry(runId);
    if (!TERMINAL_STATES.has(entry.state) && finalizations.has(runId)) await finalizations.get(runId);
    const provenance = stampStopProvenance(reason, stopProvenance, iso(now()));
    const beforeLaunch = entry.state === 'starting' && !entry.startedAt;
    if (WAITING_STATES.has(entry.state) || beforeLaunch) {
      releaseStartupClaim(entry);
      const held = entry.state === 'awaiting_route';
      const index = queue.indexOf(runId);
      if (index !== -1) queue.splice(index, 1);
      entry.stopProvenance = provenance;
      entry.state = 'stopped'; entry.completionReason = reason; entry.finishedAt = iso(now()); entry.turnState = 'terminal';
      delete entry.rawSpec;
      delete entry.heldAgent;
      if (held) { try { router?.cancelForRun?.(runId, 'run_stopped'); } catch {} }
      emit(entry, 'stopped');
      if (beforeLaunch && !closing && queue.length) processQueue().catch(() => {});
      return { ok: true, run: view(entry) };
    }
    if (TERMINAL_STATES.has(entry.state)) return { ok: true, run: view(entry), alreadyTerminal: true };
    // A run waiting for its resume after a restart leaves the queue and drops the follow-ups that waited for it; its
    // runtime record (suspended) ends as stopped.
    if (entry.state === 'resuming' || entry.state === 'suspended') {
      // Its old process, a page reacting to the restart or an unidentified caller never ends it (lib/worker-stop.js).
      if (!mayEndSuspendedRun(provenance)) {
        log(runId, 'assistant:stop-refused', 'a suspended run stays suspended: this caller may not end it', { reason, stopProvenance: provenance });
        throw new DispatchError('RUN_SUSPENDED', `Run ${runId} is ${entry.state === 'suspended' ? 'suspended for a server restart' : 'being resumed after a server restart'} and continues by itself; only a deliberate stop ends it.`, { status: 409, state: entry.state });
      }
      const index = queue.indexOf(runId);
      if (index !== -1) queue.splice(index, 1);
      await cancelFollowUps(runId);
      // A CLI a crash left behind (this start has not ended it yet) goes with the run.
      if (entry.state === 'resuming') await endOldProcess(entry);
    }
    const runtime = safeRuntime();
    // The runtime marks the run stopped before its adapter's abort answers, and a finalize started by that mark
    // waits for this stop to settle (finalizeRun): what the abort gave up on (abandonedCommands) is then on the run.
    let stopSettled = () => {};
    runtimeStops.set(runId, new Promise((resolveStop) => { stopSettled = resolveStop; }));
    abortBroker(live.get(runId));
    let stopped = false;
    try { stopped = runtime ? await runtime.stop(runId, reason, { stopProvenance: provenance }) : false; }
    finally { runtimeStops.delete(runId); stopSettled(); }
    if (!stopped) {
      // Another stop can win while it is disposing the adapter. Keep its action and caller.
      const winner = runtime?.get?.(runId);
      await finalize(entry, TERMINAL_STATES.has(winner?.status) ? winner : { status: 'stopped', stoppedReason: reason, stopProvenance: provenance });
    } else if (!TERMINAL_STATES.has(entry.state)) {
      // During a shutdown this dispatcher no longer hears the runtime: the stop is recorded here.
      await finalize(entry, runtime.get?.(runId) || { status: 'stopped', stoppedReason: reason, stopProvenance: provenance });
    }
    return { ok: true, run: view(entry) };
  }
  async function killAll({ assistantSessionId = null, workflowId = null, reason = 'kill_all', stopProvenance = null } = {}) {
    const targets = [...entries.values()].filter((entry) => ACTIVE_STATES.has(entry.state)
      && (!assistantSessionId || entry.assistantSessionId === assistantSessionId)
      && (!workflowId || entry.workflowId === workflowId));
    const stopped = [];
    for (const entry of targets) { try { await stop(entry.runId, reason, stopProvenance); stopped.push(entry.runId); } catch {} }
    return { ok: true, stopped };
  }

  // ── runtime feed → registry ────────────────────────────────────────────────
  // Native runtime notifications do not await subscribers. Keep terminal events
  // admitted through their outbox cancellation before closing the shared store.
  const finalizations = new Map();
  // runId → a promise settled when this dispatcher's runtime.stop of the run returned (stop).
  const runtimeStops = new Map();
  function finalize(entry, runtimeRun) {
    if (finalizations.has(entry.runId)) return finalizations.get(entry.runId);
    if (TERMINAL_STATES.has(entry.state)) return Promise.resolve();
    // Reserve the run before cleanup: settling a pending permission can synchronously notify us again.
    const work = Promise.resolve().then(() => finalizeRun(entry, runtimeRun));
    finalizations.set(entry.runId, work);
    const settled = () => finalizations.delete(entry.runId);
    work.then(settled, settled);
    return work;
  }
  async function drainFinalizations() {
    if (!finalizations.size) return;
    let timer;
    try {
      await Promise.race([
        Promise.all(finalizations.values()),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out draining terminal run events')), 8000); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  async function finalizeRun(entry, runtimeRun) {
    if (TERMINAL_STATES.has(entry.state)) return;
    // A stop of ours still under way (stop): its abort's answer is on the run once it settled (bounded by the
    // adapter's own wait for OpenCode).
    const stopping = runtimeStops.get(entry.runId);
    if (stopping) {
      await stopping;
      if (TERMINAL_STATES.has(entry.state)) return;
      const latest = safeRuntime()?.get?.(entry.runId);
      if (Array.isArray(latest?.abandonedCommands) && latest.abandonedCommands.length) runtimeRun = { ...(runtimeRun || {}), abandonedCommands: latest.abandonedCommands };
      if (latest?.retry) runtimeRun = { ...(runtimeRun || {}), retry: latest.retry };
      if (latest?.error && !runtimeRun?.error) runtimeRun = { ...(runtimeRun || {}), error: latest.error };
    }
    const liveState = live.get(entry.runId);
    // Follow-ups still queued for it (behind a turn, or for its resume after a restart) go with it: its notes say so.
    const cancelled = cancelFollowUps(entry.runId);
    // What its transcript showed last stays readable (agent_read format "tail") after the worker is gone.
    const saved = tails.flush(entry.runId, liveState?.ring);
    pauseWork(entry, liveState);
    let status = runtimeRun?.status || 'completed';
    // A completed worker whose loop file was swept meanwhile (a stale-file cleanup) reaches the
    // runtime's next check as "stopped": its turn loop had already ended on the completion.
    if (status === 'stopped' && liveState?.completed && /^state_(removed|inactive)$/.test(String(runtimeRun?.stoppedReason || ''))) status = 'completed';
    // A Claude Code worker the shutdown could not suspend (suspendForShutdown) ends interrupted, with why.
    if (status === 'stopped' && entry.refusedAtShutdown) status = 'interrupted';
    const terminal = { state: TERMINAL_STATES.has(status) ? status : 'completed', turnState: 'terminal', finishedAt: iso(now()) };
    // agent_wait reads this entry directly, and a registry flush can happen at any await.
    // Stage a successful completion until its log write returns. Failures can be visible while their cause is judged.
    const completion = terminal.state === 'completed' ? terminal : null;
    releaseStartupClaim(entry);
    if (!completion) Object.assign(entry, terminal);
    entry.completionReason = entry.completionReason || runtimeRun?.stoppedReason || (status === 'completed' ? 'complete' : status);
    if (runtimeRun?.stopProvenance) entry.stopProvenance = runtimeRun.stopProvenance;
    else if (!entry.stopProvenance) {
      // A limit that ended it from inside its turn loop (idle timeout, max turns) has no stop call to carry this.
      const system = systemStopProvenance(entry.completionReason);
      if (system) entry.stopProvenance = stampStopProvenance(entry.completionReason, system, terminal.finishedAt);
    }
    if (runtimeRun?.error) entry.error = runtimeRun.error;
    const finalRetry = runtimeRun?.retry || entry.runtime?.retry || null;
    if (finalRetry) entry.runtime = { ...(entry.runtime || {}), retry: { ...finalRetry } };
    const pendingRetryNote = !entry.lastResult && finalRetry?.pending ? formatOpenCodeRetryNote(finalRetry, { ended: true }) : null;
    if (pendingRetryNote) {
      if (!entry.error) entry.error = pendingRetryNote;
      if (!entry.notes.includes(pendingRetryNote)) entry.notes.push(pendingRetryNote);
    }
    // Final settlement can both clear pending tokens and book previously unseen usage.
    const beforeSettlement = entry.state === 'failed' && tokensView(entry);
    try { finishUsage(entry, liveState || null); } catch (error) { log(entry.runId, 'assistant:meter-error', error?.message || String(error)); }
    // A failed first turn may not have a saved result yet. Count a turn that
    // actually started as well as completed ones before applying the setup rule.
    const startupFailure = entry.state === 'failed' && providerStartupFailure({
      completionReason: entry.completionReason, providerThreadId: entry.providerThreadId || runtimeRun?.providerThreadId,
      turnCount: liveState?.turnCounter || entry.turns?.length,
      tokens: beforeSettlement?.total || beforeSettlement?.pending?.total ? beforeSettlement
        : tokensView(entry) || { total: (Number(entry.usage?.input_tokens) || 0) + (Number(entry.usage?.output_tokens) || 0) },
      error: entry.error,
    });
    if (startupFailure) entry.failure = startupFailure;
    if (liveState) {
      liveState.dead = true;
      if (liveState.idleTimer) clearTimeout(liveState.idleTimer);
      if (liveState.waitResolve) liveState.waitResolve({ kind: 'abort' });
      for (const requestId of [...liveState.pendingResolvers.keys()]) finishPending(entry.runId, requestId, { behavior: 'deny', message: 'Run ended.', resolvedBy: 'run_ended' });
    }
    entry.pending = [];
    releaseDesktop(entry);
    // A run that ended gives back what it did not spend: the session's split is made again (debounced).
    if (entry.assistantSessionId) { try { budget.onRunEnded(entry.assistantSessionId); } catch { /* the split stays as it is */ } }
    const [unsent] = await Promise.all([cancelled, saved]);
    const undelivered = unsent.length ? `${unsent.length} queued follow-up${unsent.length === 1 ? '' : 's'} not delivered: the run ended first (the first: "${clip(unsent[0].text, 160)}")` : null;
    if (undelivered) entry.notes.push(undelivered);
    // A command its stop could not end (OpenCode, lib/native-loop-runtime.js _abortAdapter) may still be running: the
    // result says so, by program name only (a command line can hold a token), and the brain hears it with the stop.
    const abandoned = Array.isArray(runtimeRun?.abandonedCommands) && runtimeRun.abandonedCommands.length ? abandonedPrograms(runtimeRun.abandonedCommands) : [];
    const abandonedNote = abandoned.length ? describeAbandoned(abandoned.map((command) => ({ command }))) : null;
    if (abandonedNote) { entry.abandonedCommands = abandoned; entry.notes.push(abandonedNote); }
    const endText = [abandonedNote, pendingRetryNote, undelivered].filter(Boolean).join('\n');
    if (entry.state === 'failed' && !startupFailure && !budgetStopReason(entry.completionReason) && judge?.workerOutcome && !isEvalRun(entry)) {
      // State, queue and desktop move on now; the 'failed' event waits for its cause.
      const failed = emitFailed(entry, liveState?.evidence || null);
      processQueue().catch(() => {});
      return failed;
    }
    if (entry.state === 'failed' || entry.lastResult?.status === 'blocked') { noteLimit(entry); entry.escalation = computeEscalation(entry, terminal.state); }
    // The end event says which follow-ups never reached the worker (a stop the brain hears of carries it to its mailbox).
    await emit(entry, terminal.state, endText ? { text: endText } : {}, completion);
    // A memory already stored for the run (by the worker or the brain) is the run's memory.
    // An evaluation run (lib/skills/evals.js) is a measurement, not work to remember: it stores no memory.
    if (memory?.rememberDispatch && !isEvalRun(entry) && !syncMemory(entry, { announce: true }) && (entry.state === 'completed' || (entry.state === 'stopped' && entry.lastResult))) {
      Promise.resolve(memory.rememberDispatch(view(entry))).then((memoryId) => {
        if (!memoryId) return;
        entry.memoryId = memoryId;
        entry.memoryStored = true;
        emit(entry, 'memory_stored', { memoryId });
      }).catch(() => {});
    }
    processQueue().catch(() => {});
  }
  /** One transcript line into a live run's ring (bounded by lines and characters). */
  function pushRingLine(liveState, line) {
    liveState.ring.push(line);
    liveState.ringChars += line.length;
    // The message line still growing is no longer the last one.
    liveState.messageLine = null;
    while (liveState.ring.length > limits.ringSize || liveState.ringChars > limits.ringChars) {
      const removed = liveState.ring.shift();
      liveState.ringChars -= removed?.length || 0;
    }
    // Kept on disk too (at most once a second), so the tail is still there after the run or a restart.
    tails.touch(liveState.entry.runId, () => liveState.ring);
  }
  /**
   * An Antigravity message chunk (ACP agent_message_chunk): the text joins the message's line when that line is
   * still the ring's last one (same messageId), else it starts a new "assistant:" line. Clipped as every line is.
   */
  function growMessageLine(liveState, update = {}) {
    const text = update?.content?.type === 'text' ? String(update.content.text || '') : '';
    if (!text) return;
    const id = update.messageId ?? null;
    const open = liveState.messageLine;
    if (open && open.id === id && liveState.ring.length && liveState.ring[liveState.ring.length - 1] === open.line) {
      open.text += text;
      const line = `${open.stamp} assistant: ${clip(open.text, 200)}`;
      if (line !== open.line) {
        liveState.ring[liveState.ring.length - 1] = line;
        liveState.ringChars += line.length - open.line.length;
        open.line = line;
        tails.touch(liveState.entry.runId, () => liveState.ring);
      }
      return;
    }
    if (!text.trim()) return;
    const stamp = iso(now()).slice(11, 19);
    const line = `${stamp} assistant: ${clip(text, 200)}`;
    pushRingLine(liveState, line);
    liveState.messageLine = { id, text, stamp, line };
  }
  /**
   * An ACP tool_call_update carries only what changed: the call it updates, as the run has seen it so far, so its
   * end is said with the call's kind, command and title. Other payloads pass as they are. Bounded per run.
   */
  function withAcpCall(liveState, payload) {
    if ((payload.eventType !== 'tool_call' && payload.eventType !== 'tool_call_update') || !payload.event?.toolCallId) return payload;
    const calls = liveState.acpCalls || (liveState.acpCalls = new Map());
    const id = String(payload.event.toolCallId);
    const call = { ...(calls.get(id) || {}) };
    for (const [key, value] of Object.entries(payload.event)) if (value !== undefined && value !== null) call[key] = value;
    calls.delete(id);
    calls.set(id, call);
    if (calls.size > 200) calls.delete(calls.keys().next().value);
    return { ...payload, event: call };
  }
  async function onRuntimeMessage(message) {
    const runId = message?.run?.runId;
    if (!runId || !entries.has(runId)) return;
    const entry = entries.get(runId);
    if (message.type === 'sidepanel:provider-event') {
      if (!isEvalRun(entry)) { try { observeSkillEvent(entry, message.event || {}); } catch {} }
      if (entry.provider === 'codex' && Number(message.event?.providerTurn) > 0) resumeInfoOf(entry).providerTurn = Number(message.event.providerTurn);
      const liveState = live.get(runId);
      // Not tied to the live turn: a result that arrives after an abort is still settled.
      if (entry.provider === 'claude-code') { try { meterClaude(entry, message.event?.event); } catch (error) { log(runId, 'assistant:meter-error', error?.message || String(error)); } }
      if (liveState) {
        liveState.lastEventAt = now();
        liveState.stalledFlagged = false;
        if (liveState.evidence) { try { recordProviderEvent(liveState.evidence, message.event); } catch {} }
        // A skill-evaluation run: its tool calls (one entry per call id) and the catalog it started with, for its
        // trigger reading (lib/skills/eval-trace.js; read with transcript format 'tools').
        if (isEvalRun(entry)) { try { recordEvalCalls(liveState, message.event || {}); } catch {} }
        if (entry.provider === 'opencode') {
          if (message.event?.eventType === OPENCODE_RETRY_EVENT && message.event?.event?.retry) {
            entry.runtime = { ...(entry.runtime || {}), retry: { ...message.event.event.retry } };
            persist();
          }
          try { meterOpenCode(entry, liveState, message.event || {}); } catch (error) { log(runId, 'assistant:meter-error', error?.message || String(error)); }
        }
        // Antigravity streams each message in small chunks: one transcript line per message, grown as it streams.
        if (entry.provider === 'antigravity' && message.event?.eventType === 'agent_message_chunk') { growMessageLine(liveState, message.event.event); return; }
        const summary = summarizeProviderEvent(entry.provider === 'antigravity' ? withAcpCall(liveState, message.event || {}) : message.event || {});
        // A guard decision (lib/worker-confinement.js) is also a note of the run: what was refused, warned about or
        // noted after it ran, with its reason, so the brain and the panel see it without the transcript. The first twenty.
        if ((message.event?.eventType || message.event?.event?.type) === 'synabun.confinement') {
          const count = (liveState.guardEvents = (liveState.guardEvents || 0) + 1);
          if (count <= 20) entry.notes.push(summary.startsWith('guard ') ? clip(summary, 300) : `guard ${message.event.event?.action || 'refused'}: ${clip(summary, 300)}`);
          else if (count === 21) entry.notes.push('guard: more decisions follow in the transcript');
        }
        if (summary) pushRingLine(liveState, `${iso(now()).slice(11, 19)} ${summary}`);
      }
      return;
    }
    const run = message.run;
    if (message.reason === 'mcp-tools' && Array.isArray(run.tools)) {
      entry.tools = storedToolList({ tools: retainExternalRefs(run.tools, entry.tools) }, toolListOptions());
      // Keep the original request for escalation, and the current selection for restart.
      persist({ force: true });
      emit(entry, 'tools_changed');
    }
    const runHome = run.antigravityHome || entry.resumeInfo?.antigravityHome || entry.antigravityHome || null;
    const retry = run.retry || entry.runtime?.retry || null;
    entry.runtime = { status: run.status, turnState: run.turnState, stoppedReason: run.stoppedReason, error: run.error, claimedBy: run.claimedBy, providerSessionId: run.providerSessionId, providerThreadId: run.providerThreadId, ...(runHome ? { antigravityHome: runHome } : {}), ...(retry ? { retry: { ...retry } } : {}) };
    // A new provider identity is saved at once: a crash before the run's next write (its first alive mark comes up to
    // a minute later) would otherwise leave no session to resume.
    const newIdentity = (run.providerSessionId && run.providerSessionId !== entry.providerSessionId)
      || (run.providerThreadId && run.providerThreadId !== entry.providerThreadId)
      || (run.antigravityHome && run.antigravityHome !== entry.antigravityHome);
    if (run.providerSessionId) {
      // The restart without a saved conversation has its new session: a later restart resumes that one.
      if (entry.resumeInfo?.noConversation && run.providerSessionId !== entry.providerSessionId) delete entry.resumeInfo.noConversation;
      entry.providerSessionId = run.providerSessionId;
    }
    if (run.providerThreadId) entry.providerThreadId = run.providerThreadId;
    if (run.antigravityHome) entry.antigravityHome = run.antigravityHome;
    if (newIdentity) persist({ force: true });
    if (message.type === 'sidepanel:run-updated' && message.reason === 'started') {
      pendingSingleClaims.delete(entry);
      if (entry.state === 'starting') {
        entry.state = 'running';
        entry.turnState = 'running';
        emit(entry, 'running');
      }
      return;
    }
    if (['sidepanel:run-completed', 'sidepanel:run-failed', 'sidepanel:run-stopped'].includes(message.type) || TERMINAL_STATES.has(run.status)) {
      await finalize(entry, run);
    }
  }
  function attachRuntime() {
    const runtime = safeRuntime();
    if (!runtime?.subscribe || unsubscribeRuntime) return;
    unsubscribeRuntime = runtime.subscribe(onRuntimeMessage);
  }

  // ── queue + stalled watchdog ───────────────────────────────────────────────
  async function processQueue() {
    refreshLimits();
    for (const runId of [...queue]) {
      const index = queue.indexOf(runId);
      if (index === -1) continue; // another drain or stop already took it
      const entry = entries.get(runId);
      // A run a restart cut off and a lowered limit held back (resumeOnBoot) waits at the head of the queue.
      const resuming = entry?.state === 'resuming';
      if (!entry || (entry.state !== 'queued' && !resuming)) { queue.splice(index, 1); continue; }
      const spec = { provider: entry.provider, accountId: entry.accountId, workflowId: entry.workflowId, usesComputer: !!entry.usesComputer };
      if (railBlock(spec, entry.assistantSessionId, resuming ? { except: runId } : {})) continue;
      queue.splice(index, 1);
      if (resuming) { try { await resumeRun(entry); } catch (error) { await notResumed(entry, error?.message || String(error)); } continue; }
      try { if (await start(entry)) emit(entry, 'queue_started'); } catch (error) { entry.notes.push(`queue start failed: ${error?.message || error}`); }
    }
  }
  function checkStalled() {
    for (const [runId, liveState] of live) {
      const entry = entries.get(runId);
      if (!entry || entry.state !== 'running' || liveState.stalledFlagged) continue;
      if (now() - liveState.lastEventAt > limits.stalledAfterMs) {
        liveState.stalledFlagged = true;
        entry.notes.push(`stalled: no provider events for ${Math.round((now() - liveState.lastEventAt) / 60000)} min`);
        emit(entry, 'stalled', { sinceMs: now() - liveState.lastEventAt });
      }
    }
  }

  // ── queries ────────────────────────────────────────────────────────────────
  function get(runId, { sync = true } = {}) {
    const entry = entries.get(runId) || null;
    // agent_status reads here: a remember made since the run's last event counts.
    if (sync && entry && !entry.memoryStored && (entry.lastResult || TERMINAL_STATES.has(entry.state))) syncMemory(entry);
    return view(entry);
  }
  function list({ activeOnly = false, assistantSessionId = null, workflowId = null, status = null, limit = 100, includeRemoved = false, afterRunId = null } = {}) {
    const rows = [...entries.values()]
      .filter((entry) => (includeRemoved || !entry.removedAt)
        && (!activeOnly || ACTIVE_STATES.has(entry.state))
        && (!assistantSessionId || entry.assistantSessionId === assistantSessionId)
        && (!workflowId || entry.workflowId === workflowId)
        && (!status || status === 'all' || (status === 'active' ? ACTIVE_STATES.has(entry.state) : status === 'terminal' ? TERMINAL_STATES.has(entry.state) : entry.state === status)))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const start = afterRunId ? rows.findIndex(row => row.runId === afterRunId) + 1 : 0;
    if (afterRunId && !start) throw Object.assign(new Error('The roster changed. Refresh the list.'), { status: 409, code: 'ROSTER_CHANGED' });
    return rows.slice(start, start + Math.max(1, Math.min(500, Number(limit) || 100))).map(view);
  }
  // Check live entries directly: a long queue must not hide an older worker behind the roster's page limit.
  function hasRunAwaitingOwner() {
    for (const entry of entries.values()) {
      if (entry.removedAt || !ACTIVE_STATES.has(entry.state) || entry.state === 'suspended') continue;
      if (entry.state === 'awaiting_route' || entry.route?.status === 'pending' || entry.state === 'awaiting_permission') return true;
      if (runAwaitsAnswer({ status: runStatusFromState(entry.state), turnState: entry.turnState, pending: entry.pending, lastResult: entry.lastResult })) return true;
    }
    return false;
  }
  // Unbounded inventory, including removed runs, for conservative team cleanup checks.
  function teamRuns(teamId, workflowId) {
    return [...entries.values()].filter(entry => entry.teamId === teamId || entry.team?.teamId === teamId || entry.workflowId === workflowId).map(entry => view(entry));
  }
  // Approved work can still be queued when its route is replaced. Held runs belong to the pending card.
  function activeRouteRuns(sessionId, routeId) {
    return [...entries.values()]
      .filter(entry => entry.assistantSessionId === sessionId && entry.route?.routeId === routeId
        && ACTIVE_STATES.has(entry.state) && entry.state !== 'awaiting_route')
      .map(({ runId, title, state }) => ({ runId, title, state }));
  }
  function totals({ assistantSessionId = null, workflowId = null } = {}) {
    const rows = [...entries.values()].filter((entry) => (!assistantSessionId || entry.assistantSessionId === assistantSessionId) && (!workflowId || entry.workflowId === workflowId));
    // tokens: the five classes plus total, from the runs' ledger views (a run without one counts its legacy input / output).
    const out = { active: 0, queued: 0, awaitingRoute: 0, completed: 0, failed: 0, stopped: 0, interrupted: 0, costUsd: 0, tokens: withTotal(zeroTokens()) };
    for (const entry of rows) {
      // A removed run leaves the counts but keeps its spend and its tokens: both were spent.
      if (!entry.removedAt) {
        if (entry.state === 'queued') out.queued += 1;
        else if (entry.state === 'awaiting_route') out.awaitingRoute += 1;
        else if (ACTIVE_STATES.has(entry.state)) out.active += 1;
        else if (out[entry.state] !== undefined) out[entry.state] += 1;
      }
      out.costUsd += Number(entry.costUsd) || 0;
      const used = tokensView(entry);
      if (used) { for (const key of [...TOKEN_KEYS, 'total', 'inputTotal', 'outputTotal']) out.tokens[key] += used[key]; continue; }
      const input = Number(entry.usage?.input_tokens) || 0;
      const output = Number(entry.usage?.output_tokens) || 0;
      out.tokens.input += input;
      out.tokens.output += output;
      out.tokens.inputTotal += input;
      out.tokens.outputTotal += output;
      out.tokens.total += input + output;
    }
    out.costUsd = Number(out.costUsd.toFixed(4));
    if (assistantSessionId) out.budget = sessionBudget(assistantSessionId);
    out.queue = queue.map((runId, index) => ({ runId, position: index + 1, title: entries.get(runId)?.title || null, provider: entries.get(runId)?.provider || null }));
    return out;
  }
  /**
   * agent_read. `offset` (Agents P2, additive) pages through the text of format "text" / "tail": without it the
   * answer is the END of the text, at most `maxChars`, and says where that page starts (`offset`) and how long the
   * whole is (`totalChars`); with it the page starts there and `nextOffset` is where the following one starts.
   */
  function transcript(runId, { format = 'result', tail = 40, maxChars = 4000, offset = null } = {}) {
    const entry = requireEntry(runId);
    const liveState = live.get(runId);
    const cap = Math.max(200, Math.min(20_000, Number(maxChars) || 4000));
    const base = { runId, state: entry.state, turnState: entry.turnState, outcome: entry.lastResult?.status || null, turns: (entry.turns || []).length };
    if (format === 'result') {
      const retry = safeRuntime()?.get?.(runId)?.retry || entry.runtime?.retry || null;
      return { ...base, result: entry.lastResult, ...(retry ? { retry: { ...retry } } : {}), turnsSummary: (entry.turns || []).map((turn) => ({ n: turn.n, origin: turn.origin, status: turn.result?.status || null, summary: clip(turn.result?.summary, 200), costUsd: turn.costUsd })) };
    }
    if (format === 'text') {
      // The whole text of the last turn is on disk; the registry keeps its first 20,000 characters only.
      const kept = tails.readText(runId);
      const lastTurn = (entry.turns || []).at(-1)?.n ?? null;
      const text = kept && (kept.turn === null || lastTurn === null || kept.turn === lastTurn) ? kept.text : String(entry.lastText || '');
      return { ...base, ...pageText(text, { offset, maxChars: cap }) };
    }
    if (format === 'files') return { ...base, files: entry.lastResult?.files || [] };
    // A skill-evaluation run's tool calls and its start catalog (kept while the run lives).
    if (format === 'tools') return { ...base, calls: liveState?.evalCalls ? [...liveState.evalCalls] : [], init: liveState?.evalInit || null, unavailable: !liveState ? 'tool calls are only kept for live runs' : null };
    if (format === 'events' || format === 'tail') {
      // A live run's ring, else what was kept of it on disk (the run ended, or the server restarted since).
      const all = liveState ? liveState.ring : tails.readTail(runId);
      const lines = all.slice(-Math.max(1, Math.min(500, Number(tail) || 40)));
      return {
        ...base, tail: lines, ...pageText(lines.join('\n'), { offset, maxChars: cap }),
        unavailable: !liveState && !all.length ? 'no transcript was kept for this run' : null,
      };
    }
    throw new DispatchError('INVALID_FORMAT', `Unknown transcript format ${format}`);
  }
  function pendingPermissions(runId) { return [...(requireEntry(runId).pending || [])]; }

  /**
   * agent_wait (lib/assistant-run-wait.js). Additive since Agents P2: `afterSeq` and `kinds` for until 'event',
   * `unseenFor` (the asking brain's session), and `events` / `cursor` in the answer.
   */
  function wait(options = {}) { return runWaits.wait(options); }

  // ── removal (the user clears finished runs from the agents tray) ──────────
  /**
   * A removed run leaves lists and trays but stays in the registry until
   * retention drops it: its spend still counts against the session caps, and a
   * brain holding its id can still read it. Only finished runs qualify — a
   * failed run whose cause is still being judged is not finished yet.
   */
  function removable(entry) { return TERMINAL_STATES.has(entry.state) && !entry.judging; }
  function finishedIdle(entry, { outcomes = ['done', 'blocked'] } = {}) {
    return entry.state === 'idle' && !entry.judging
      && outcomes.includes(entry.lastResult?.status)
      && !followUpCount(entry.runId);
  }
  async function finishIdleForRemoval(entry) {
    if (!finishedIdle(entry)) return;
    await complete(entry.runId);
    await wait({ runId: entry.runId, until: 'terminal', timeoutMs: 5_000 });
  }
  function announceRemoved(removedEntries) {
    const bySession = new Map();
    for (const entry of removedEntries) {
      const key = entry.assistantSessionId || null;
      bySession.set(key, [...(bySession.get(key) || []), entry.runId]);
    }
    for (const [assistantSessionId, runIds] of bySession) {
      const payload = { type: 'assistant:run-removed', assistantSessionId, runIds };
      try { broadcastSync(payload); } catch {}
      for (const listener of listeners) { try { listener(payload); } catch {} }
    }
  }
  function markRemoved(targets) {
    const at = iso(now());
    for (const entry of targets) { entry.removedAt = at; live.delete(entry.runId); meters.delete(entry.runId); }
    if (targets.length) { persist({ force: true }); announceRemoved(targets); }
    return targets.map((entry) => entry.runId);
  }
  async function remove(runId, { assistantSessionId = null } = {}) {
    const entry = requireEntry(runId);
    if (assistantSessionId && String(assistantSessionId) !== String(entry.assistantSessionId || '')) {
      throw new DispatchError('RUN_NOT_IN_SESSION', `Run ${runId} belongs to another assistant session`, { status: 403 });
    }
    if (entry.removedAt) return { ok: true, removed: [], alreadyRemoved: true };
    await finishIdleForRemoval(entry);
    if (!removable(entry)) {
      throw new DispatchError('RUN_ACTIVE', `Run ${runId} is ${entry.judging ? 'still finishing' : entry.state}; stop it before removing it.`, { status: 409, state: entry.state });
    }
    return { ok: true, removed: markRemoved([entry]) };
  }
  async function removeFinished({ assistantSessionId = null, workflowId = null, runIds = null } = {}) {
    const wanted = Array.isArray(runIds) ? new Set(runIds.map(String)) : null;
    const scoped = [...entries.values()].filter((entry) => !entry.removedAt
      && (!assistantSessionId || entry.assistantSessionId === String(assistantSessionId))
      && (!workflowId || entry.workflowId === String(workflowId))
      && (!wanted || wanted.has(entry.runId)));
    await Promise.all(scoped.filter((entry) => finishedIdle(entry)).map((entry) => finishIdleForRemoval(entry).catch(() => {})));
    const targets = scoped.filter(removable);
    return { ok: true, removed: markRemoved(targets), skipped: scoped.filter((entry) => !removable(entry)).map((entry) => entry.runId) };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('subscribe requires a function');
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  async function shutdown(reason = 'server_shutdown') {
    if (stalledTimer) clearInterval(stalledTimer);
    if (unsubscribeRuntime) { try { unsubscribeRuntime(); } catch {} unsubscribeRuntime = null; }
    // An exit the graceful shutdown did not run before (a crash, an exit handler): the runs that may continue are
    // suspended here as well, and their CLIs told to stop (an exit handler cannot wait for them; the next start ends
    // what is left). A run waiting for its resume stays as it is, for the next start.
    suspendForShutdown(reason);
    for (const entry of entries.values()) {
      if (finalizations.has(entry.runId)) continue;
      if (entry.state === 'suspended') { signalWorkerProcess(entry); continue; }
      if (entry.state === 'resuming') continue;
      if (ACTIVE_STATES.has(entry.state)) {
        pauseWork(entry);
        releaseStartupClaim(entry);
        entry.state = 'interrupted'; entry.completionReason = reason; entry.finishedAt = iso(now()); entry.turnState = 'terminal'; entry.pending = [];
        delete entry.rawSpec;
        delete entry.heldAgent;
        // What the run's meter can still read is booked now; nothing provisional outlives the process.
        try { finishUsage(entry, live.get(entry.runId) || null); } catch {}
        releaseDesktop(entry);
      }
    }
    persist({ force: true });
    // Agents P2: the transcript tails are written; a service this dispatcher made for itself goes with it (the one
    // server.js shares is closed there, after the runtime).
    try { await drainFinalizations(); } finally {
      await flushTranscripts();
      if (!sharedCoordination) await coordination.close();
    }
  }

  loadRegistry();
  settleOrphanFollowUps();
  attachRuntime();
  stalledTimer = setInterval(() => { attachRuntime(); checkStalled(); beat(); }, 60_000);
  stalledTimer.unref?.();
  // Transcript files of runs the registry dropped go, a while after the start (never on its path).
  let sweeping;
  const tailSweep = setTimeout(() => {
    sweeping = tails.sweep(entries.keys()).catch(error => log(null, 'assistant:run-tail-error', error.message));
  }, 30_000);
  tailSweep.unref?.();
  async function flushTranscripts() {
    clearTimeout(tailSweep);
    if (sweeping) await sweeping;
    await tails.close();
  }
  // After a restart: the cut-off runs are resumed, or said to have ended, once the Assistant listens (server.js makes
  // its runtime, which subscribes, right after this dispatcher, in the same tick).
  if (bootResumes.length || bootInterrupts.length) {
    setTimeout(() => { resumeOnBoot().catch((error) => log(null, 'assistant:resume-error', error?.message || String(error))); }, 0);
  }

  return {
    brokerContext(id) {
      const entry = entries.get(id), state = live.get(id);
      if (!entry || !state || state.dead || state.suspending || entry.confinement ||
          !['running','awaiting_permission'].includes(entry.state) || !['running','awaiting_permission'].includes(entry.turnState)) return null;
      if (!state.turnOpen || state.steer || runtimeStops.has(id) || state.abortReason) return null;
      state.brokerLaunch ??= Symbol();
      return { id, role: 'worker', generation: state.brokerLaunch, turn: state.usageTurn?.n,
        team: entry.teamBrief || entry.team || null,
        provider: entry.provider, cwd: entry.cwd, accountId: entry.accountId, agent: entry.agent,
        track(controller) {
          state.brokerRequests ??= new Set();
          state.brokerRequests.add(controller);
          return () => state.brokerRequests.delete(controller);
        },
        ask: (toolName,input,signal) => createBroker(id).request({toolName,input,signal,protocol:{broker:true}}),
        record: (tool,status) => pushRingLine(state, iso(now()).slice(11,19) + ' tool: ' + tool + ' ' + status),
        capability: entry.capability, permissionPolicy: entry.permissionPolicy, sessionId: entry.assistantSessionId,
        servers: entry.externalServers?.names || [] };
    },
    dispatch, sendTurn, steerRun, complete, completeClosedTab, stop, killAll, get, peek, teamRuns, activeRouteRuns, hasRunAwaitingOwner, list, totals, wait, transcript, pendingPermissions,
    respondPermission, subscribe, shutdown, limits, suspendForShutdown, drainFinalizations,
    flushTranscripts, flushTranscriptsOnExit: tails.flushOnExit,
    sessionBudget, checkSession, refreshLimits, providerSpend, coverFollowUp, budget,
    resolveRoute, declineRoute, heldRouteRefusal, escalate,
    markDelivered, deliveryState, markEventsDelivered, noteBrowserRoute, noteBrowserProfile,
    // A worker launched without a tab still has its own route. Keep a closed tab's id so an
    // extension revocation cannot be mistaken for the first use of this browser.
    optionalBrowserRoute(runId) {
      const entry = entries.get(runId);
      if (!entry?.usesBrowser || entry.browserRequiredBy !== null || !entry.startedAt || !ACTIVE_STATES.has(entry.state)) return null;
      return { sessionId: entry.browserSessionId, tabId: entry.browserTabId, requestedBrowserSessionId: entry.requestedBrowserSessionId };
    },
    remove, removeFinished,
    mediaFile,
    scratchReleased(runId, isTask, finishedMs) {
      if (!coordination.durable) return false;
      const entry = entries.get(runId);
      if (!entry) return !isTask;
      return isTask && removable(entry) && (entry.turnState == null || entry.turnState === 'terminal') && Date.parse(entry.finishedAt) <= finishedMs
        && !entry.team && !entry.teamId && !entry.pending?.length && !finalizations.has(runId)
        && coordination.followUps.cachedCount(runId) === 0;
    },
    accountInUse: (provider, accountId) => activeEntries((e) => e.provider === provider && e.accountId === accountId).length > 0,
    // agents-p4: the session's Agent density as the server reads it (the default when it is not set or cannot be read).
    agentDensity: (assistantSessionId) => { try { return normalizeAgentDensity(agentDensity(assistantSessionId || null)); } catch { return normalizeAgentDensity(null); } },
    // Agents P2: the coordination service this dispatcher records into (the Assistant runtime reads its mailbox from it),
    // and when this server answers its workers (the runtime delivers the mailboxes a restart left open only then).
    coordination,
    whenServerReady: () => Promise.resolve(typeof serverReady === 'function' ? serverReady() : null).catch(() => null),
    _internals: { entries, live, queue, processQueue, attachRuntime, registryPath, tails, runWaits },
  };
}
