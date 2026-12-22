import { assistantMessageText, providerBinding, uiActionText } from './assistant-continuity.js';
import { createChatContinuity } from './assistant-chat-continuity.js';
import { OPENCODE_BRAIN_TOOLS } from './assistant-tools.js';
import { storedToolList, toolListRecord } from './tool-lists.js';
// ═══════════════════════════════════════════
// SynaBun — Assistant runtime (sessions, brains, unified WebSocket, mailbox)
// ═══════════════════════════════════════════
//
// Owns every assistant session: its record (persisted), its brain (Claude /
// Codex / OpenCode, created lazily), the attached UI sockets (zero or more; a
// bounded packet buffer bridges detached periods), the transcript log used for
// rehydration, per-turn auto-recall, dispatch mailbox delivery, and the memory
// obligation nudges. All server dependencies are injected.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createClaudeBrain } from './assistant-brains/claude.js';
import { createCodexBrain } from './assistant-brains/codex.js';
import { createOpenCodeBrain } from './assistant-brains/opencode.js';
import { createAntigravityBrain } from './assistant-brains/antigravity.js';
import { acpPolicyInput, acpReadOnlyKind, acpToolName, acpWebTool } from './antigravity/tool-call.js';
import { antigravityUsageTokens } from './assistant-usage.js';
import { UNPRICED_PROVIDER_REASON } from './assistant-budget-split.js';
import { assistantToolPrefix, buildAssistantPersona, formatMailbox, reconcileRouteItems, toolNames } from './assistant-persona.js';
import { machineWord, sayMachine } from './desktop/machine-word.js';
// Agents P2: the mailbox lives in the coordination store (durable, acknowledged, critical first).
import { createCoordinationService, sharedCoordinationService } from './coordination/service.js';
import { normalizeTestDensity, testDensityStamp } from './assistant-test-density.js';
import { agentDensityStamp, normalizeAgentDensity } from './agents/density.js'; // agents-p4
import { codexUsageCostUsd, floorCents } from './assistant-budget.js';
import { MIN_SPEND_USD } from './assistant-budget-split.js';
import { CLAUDE_ESTIMATE_SOURCE, createClaudeMeter, createCodexMeter, createOpenCodeMeter, totalTokens, withTotal, zeroTokens } from './assistant-usage.js';
import { claudeTokensCostUsd } from './assistant-pricing.js';
import { normalizeRouteMode } from './assistant-config.js';
import { TASK_CLASS_META } from './assistant-router.js';
import { chooseUsageAccount } from './account-usage.js';
import { defaultIsHidden, enabledStandIn, findModel, providerAllHidden } from './assistant-catalog.js';
import { EFFORT_OFF, normalizeEffort } from './effort-levels.js';
import { claudeRouteAvailability, createRouteGate, isReplyTool, mcpStatusRouteAvailability, ROUTE_GATE_LOOP_MESSAGE } from './assistant-route-gate.js';
import { claudeSpilledResultRead } from './assistant-spilled-output.js';
import { claudeReadOnlyPermission, planDenyMessage, planToolDecision, readOnlyDenyMessage, readOnlyToolDecision } from './assistant-plan-permissions.js';
import { codexRouteGateBootstrap } from './assistant-route-gate-codex.js';
import { proposedPlanText } from './assistant-envelope.js';
import { clampBrainModes, clampRouteMode, defaultRemotePolicyRegistry, effectiveLevel, isComputerTool, readRegisteredProjects, remoteBrainLimited, remoteComputerDenial, remoteComputerUse, remoteToolDenial, runExceedsPolicy } from './remote-policy.js';
import { browserToolDenial } from './browser-tool-policy.js';
import { browserPolicyRoots } from './browser-policy-roots.js';
import { confirmSet, followupAction, followupMessage, splitFollowups, stripFollowups } from '../public/shared/assistant/asst-followups.js';
import { splitUiBlocks, stripUiBlocks, validateUiSubmission, validUiError, UI_LIMITS } from '../public/shared/assistant/asst-ui-catalog.js';
import { scanUiFences } from '../public/shared/assistant/asst-ui-protocol.js';
import { readJsonStrict } from './rulesets/fs-safe.js';
import { redactTerminalSecrets } from './terminal-token-redaction.js';
import { readSafeShellOutputPage } from './opencode-shell-read.js';

export const BRAIN_PROVIDERS = new Set(['claude-code', 'codex', 'opencode', 'antigravity']);
// Every tab is called SynaBun; the session title (the history list) comes from
// the first prompt. Legacy "Assistant N" titles still count as unnamed.
export const DEFAULT_SESSION_TITLE = 'SynaBun';
export function isDefaultSessionTitle(title) { return !title || /^(?:SynaBun|Assistant(?: \d+)?)$/.test(String(title).trim()); }
// Which dispatcher events reach a session's mailbox, and with what priority, is decided where they are recorded:
// lib/coordination/service.js (RUN_EVENT_REASONS, MAILBOX_STOP_REASONS).
/** The `[SynaBun Budget]` line: a change of the session budget reaches the brain as one line before its next turn. */
export const BUDGET_HEADER = '[SynaBun Budget]';
/** The line above a steer of the brain's own turn (steerBrain): its previous turn was cut on purpose. */
export const STEER_BRAIN_LINE = '[SynaBun Steer] The user interrupted your current turn to change it:';
/**
 * What the brain is told when the budget changed after its prompt was built (setting: { unlimited,
 * amountUsd }; money: the session's budget view, for what is spent and left). The key changes only
 * with the setting, so spending never repeats the line.
 */
export function budgetStamp(setting, money = null) {
  if (!setting) return { key: null, text: '' };
  const usdText = (value) => `$${(Number(value) || 0).toFixed(2)}`;
  if (setting.unlimited === true) {
    return { key: 'unlimited', text: `${BUDGET_HEADER} The user switched this session to No limit: there is no budget now, no provider shares and no stops for spend. Do not pass budget_usd; tasks route by the saved routes as before. Spend is still metered (agent_usage).` };
  }
  const amount = Number(setting.amountUsd) || 0;
  const spent = money && Number.isFinite(Number(money.totalUsd)) ? Number(money.totalUsd) : null;
  const status = spent === null ? '' : ` ${usdText(spent)} spent, ${usdText(Math.max(0, amount - spent))} left.`;
  return {
    key: `limited:${amount.toFixed(2)}`,
    text: `${BUDGET_HEADER} The user set this session's budget to ${usdText(amount)} (your own turns plus every run, at list price; one warning at 80%).${status} SynaBun divides what is left across the providers: each provider's runs draw from its share and your turns from your provider's share (agent_usage shows the split). When a share is used up, agent_route moves a task to a provider with money left, so saved routes yield to the budget. budget_usd is optional: a ceiling for one run inside its share.`,
  };
}
const usd = (value) => `$${(Number(value) || 0).toFixed(2)}`;
const require = createRequire(import.meta.url);
const TRANSCRIPT_EVENT_TYPES = new Set(['assistant', 'user', 'result', 'system']);
// Below the autonomous level a remote session's brain asks before any tool the
// read-only classifier would refuse. These stay unasked: questions and plans (they reach
// the user anyway), in-session bookkeeping, subagent launches (their own calls
// are asked), memory writes, agent_dispatch (its route card is the approval), and
// whatsapp_send_file: delivering a file the user asked for is a reply, like the final text
// (any host's name for it: isReplyTool).
export const REMOTE_ASK_EXEMPT = new Set([
  'AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode', 'TodoWrite', 'TodoRead', 'ToolSearch', 'Task', 'Agent',
  'mcp__SynaBun__remember', 'mcp__SynaBun__reflect', 'mcp__SynaBun__category', 'mcp__SynaBun__agent_dispatch',
  'mcp__SynaBun__whatsapp_send_file',
]);
/**
 * The credential of one brain launch of a WhatsApp conversation (whatsapp_send_file): it reaches
 * that brain's SynaBun MCP server only (Claude: an MCP header; Codex and OpenCode: the MCP child's
 * environment), which sends it on POST /api/assistant/whatsapp/send-file and nowhere else. Random,
 * in memory only (never on the record, in a log, the persona or a transcript), gone with the brain.
 */
export const BRAIN_CREDENTIAL_RE = /^sbb_[A-Za-z0-9_-]{43}$/;
export function mintBrainCredential() { return `sbb_${randomBytes(32).toString('base64url')}`; }
/** The brains whose SynaBun MCP names the session id as its pin (the Claude CLI's header, agy's environment). */
const BRAIN_PIN_PROVIDERS = new Set(['claude-code', 'antigravity']);
// Route cards raised by the brain's own turn: they close with that brain. A held dispatch's card outlives it.
const BRAIN_CARD_ORIGINS = ['agent_route', 'vision_guard'];
// An OpenCode brain of a remote session reaches the web through these on its own
// (no SynaBun browser, no approval): the gate plugin refuses them.
const REMOTE_OPENCODE_WEB_TOOLS = new Set(['webfetch', 'websearch', 'codesearch']);
// Computer use from a remote session (see "computer use from a remote session"): what the
// brain is told when its computer tool does not run.
const COMPUTER_NO_TURN_NOTE = 'Computer use from WhatsApp runs only inside the task that asked for it; no such task is running.';
const COMPUTER_DECLINED_NOTE = 'The user did not allow computer use for this task. Do not retry it or work around it in this task: say what you could not do.';
const COMPUTER_CLOSED_NOTE = 'The request to control the Mac closed without an answer, so nothing was allowed. Do not retry it in this task.';
const COMPUTER_SUPERSEDED_NOTE = 'The user sent a newer message, so computer use for this task ended. Do not retry it or work around it: end your turn now; their message is next.';
// "Keep planning" without a note (asst-control.js buildClaude): no feedback to plan on.
const KEEP_PLANNING_DEFAULT = 'Keep planning — revise the plan.';

/**
 * The plan a Codex / OpenCode plan turn proposed, from its `result` event, or
 * '' when the turn asked or answered instead. Only an explicit proposal counts:
 * Codex's plan item or <proposed_plan> block, and the <proposed_plan> block
 * OpenCode's plan-mode instructions ask for (assistant-brains/opencode.js).
 * Nothing is guessed from the reply's shape: a numbered clarifying question
 * looks like a plan and a prose plan does not, and a false card invites
 * approving what is not a plan, while a missing one only leaves plan mode on.
 */
export function planTurnText(result = {}) {
  return String(result.plan || '').trim() || proposedPlanText(result.result);
}

/**
 * A provider's usage-limit report (the Claude Agent SDK's `rate_limit_info`) as the one notice a
 * session shows: `{ status: 'allowed_warning' | 'rejected', resetsAt: epoch ms | null, rateLimitType }`.
 * `null`: the limit is no longer near, or its reset time has passed. `undefined`: the report names
 * no status, so the notice stays as it is.
 */
export function limitNotice(info, nowMs = Date.now()) {
  const status = info?.status;
  if (status === 'allowed') return null;
  if (status !== 'allowed_warning' && status !== 'rejected') return undefined;
  const raw = Number(info.resetsAt);
  const resetsAt = raw > 0 ? (raw < 1e12 ? raw * 1000 : raw) : null; // the SDK reports seconds
  if (resetsAt !== null && resetsAt <= nowMs) return null;
  return { status, resetsAt, rateLimitType: info.rateLimitType || null };
}
const limitKey = (limit) => (limit ? `${limit.status}|${limit.resetsAt ?? ''}` : '');

function iso(now = Date.now()) { return new Date(now).toISOString(); }
function readJson(path, fallback) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } }
function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    renameSync(tmp, path);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* held too: the next write replaces it */ }
    throw error;
  }
}
// What Windows answers, now and then, to a rename over a file another process holds open for a
// moment (an antivirus or indexer scanning it, a backup, the desktop app's pre-update snapshot).
const HELD_FILE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
// A write of the sessions index refused that way is tried again after these waits.
const INDEX_RETRY_MS = [200, 500, 1000, 2000, 5000, 10_000];
function clip(value, max = 200) { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; }

/**
 * A brain effort checked against its model (effort-levels.js). "off" (or a
 * model with no levels) stays "off" for Claude and Codex, which reset to the
 * model's default on it; OpenCode has no such variant and Antigravity's thinking
 * level no "off" (its session keeps the model's own level), so they get null.
 */
export function checkBrainEffort(provider, model, effort, catalog) {
  if (!effort) return null;
  if (provider === 'antigravity' && /^(?:off|default|auto|none)$/i.test(String(effort))) return null;
  if (!catalog) return String(effort);
  const next = normalizeEffort({ provider, model, effort, catalog }).effort;
  return next || (provider === 'opencode' || provider === 'antigravity' ? null : 'off');
}

/** `catalog` (a catalog value) checks the effort against the brain's model (effort-levels.js). */
export function normalizeBrain(input = {}, defaults = {}, { catalog = null, customPresets = null } = {}) {
  // Plan mode is a flag beside the approval mode ('plan' as a mode is the legacy form).
  const legacyPlan = input?.permissionMode === 'plan';
  const provider = BRAIN_PROVIDERS.has(input?.provider) ? input.provider : (BRAIN_PROVIDERS.has(defaults.provider) ? defaults.provider : 'claude-code');
  const model = input?.model ? String(input.model) : (defaults.model || null);
  const effort = input?.effort ? String(input.effort) : (defaults.effort || null);
  return {
    provider,
    model,
    effort: checkBrainEffort(provider, model, effort, catalog),
    agent: input?.agent ? String(input.agent) : null,
    // OpenCode and Antigravity sign in inside their own CLI: SynaBun keeps no account of theirs.
    accountId: provider === 'antigravity' ? null : input?.accountId ? String(input.accountId) : (provider === 'opencode' ? null : 'default'),
    accountPolicy: ['claude-code', 'codex'].includes(provider) && (input?.accountId === 'auto' || input?.accountPolicy === 'auto') ? 'auto' : 'manual',
    cwd: input?.cwd ? String(input.cwd) : (input?.project ? String(input.project) : (defaults.cwd || null)),
    tools: provider === 'opencode' ? (storedToolList(input, { customPresets }) ?? storedToolList(defaults, { customPresets }) ?? [...OPENCODE_BRAIN_TOOLS]) : ['all'],
    permissionMode: input?.permissionMode && !legacyPlan ? String(input.permissionMode) : 'default',
    planMode: typeof input?.planMode === 'boolean' ? input.planMode : (legacyPlan || defaults?.planMode === true),
  };
}

/** A brain's `mode_changed` → the record fields it changes (Claude leaving 'plan' = the plan was approved). */
export function brainModeUpdate(brain, mode, planMode, { fromBrain = false } = {}) {
  const patch = {};
  if (mode === 'plan') patch.planMode = true;
  else if (mode) {
    patch.permissionMode = String(mode);
    if (fromBrain && brain?.provider === 'claude-code') patch.planMode = false;
  }
  if (typeof planMode === 'boolean') patch.planMode = planMode;
  return patch;
}

/** Claude SDK hook maps merged per event (either side may be null). */
export function mergeHooks(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const out = { ...a };
  for (const [event, matchers] of Object.entries(b)) out[event] = [...(out[event] || []), ...matchers];
  return out;
}

export function createAssistantRuntime({
  toolListOptions = () => ({}),
  dispatcher = null,
  claudeAccounts = null,
  // lib/codex-accounts.js: a Codex brain whose account cannot run is refused before it starts.
  codexAccounts = null,
  accountUsage = null,
  ClaudeSession = null,
  sdkVersion = null,
  handleCodexSkinWebSocket = null,
  ensureIsolatedServe = null,
  stopIsolatedServe = null,
  setupOpencodeSidepanelConfig = null,
  // Antigravity brains (assistant-brains/antigravity.js): the CLI's launch spec, the environment its process gets,
  // the brain's home (lib/antigravity/home.js), SynaBun's own MCP entry there, and the policy registry and loopback
  // address its hook asks (lib/antigravity/policy.js).
  antigravity = null,
  broadcastSync = () => {},
  dataDir,
  memory = null,
  buildCatalog = null,
  detectProject = () => 'global',
  PACKAGE_ROOT = process.cwd(),
  config = {},
  log = () => {},
  now = Date.now,
  brainFactories = null,
  skillBroker = null, brainInventory = null, discoverAssistantServers = null,
  // Routing (assistant-router.js), the model catalog and the config store.
  router = null,
  catalog = null,
  configStore = null,
  // Computer use (lib/desktop/service.js).
  desktop = null,
  // Route gate: the loopback URL the OpenCode plugin and the Codex hook ask,
  // the Codex binary (for the hook's trust probe) and the bootstrap builder.
  gateUrl = null,
  codexBin = () => 'codex',
  codexGateBootstrap = codexRouteGateBootstrap,
  // Codex list prices (assistant-budget.js createModelPricing). When given, a
  // brain whose spend cannot be priced is refused under a budget (it fails closed).
  pricing = null,
  // The session budget (assistant-budget-planner.js): the setting, the provider shares, the
  // checkpoints. Defaults to the dispatcher's own planner.
  budget: budgetPlanner = null,
  usage = null,
  // The meters of assistant-usage.js, by provider (tests swap one in).
  meterFactories = null,
  codexHomeForAccount = null,
  // Clarification (assistant-clarify.js): human prompts, the brain's own
  // question cards and the clarify cards' answers reach it from here.
  clarifier = null,
  // Saved-route change proposals (assistant-route-proposals.js), or what returns them: their open cards are
  // replayed to a panel that attaches, and closed with the session. Built after the runtime, so usually a getter.
  routeChanges = null,
  // The user-context engine (assistant-user-context.js): what the Assistant knows about the
  // user, nudges from recent conversations, the learning loop and the per-turn trace.
  userContext = null,
  // lib/greeting/ engine (or null): the note about the greeting a conversation opened with, and when the person was last here.
  greeting = null,
  // Remote sessions (lib/remote-policy.js): the level registry shared with the
  // dispatcher and the WhatsApp bridge, and the registered project paths a
  // remote session's workers must run in.
  remotePolicy = defaultRemotePolicyRegistry,
  registeredProjects = () => readRegisteredProjects(),
  // (capability) → boolean, the verifier of lib/remote-policy.js createPhoneAuthority(): is this the
  // capability of the one WhatsApp bridge? Without a verifier nothing can grant computer use remotely.
  phoneAuthority = null,
  // The Admin sandbox setting (lib/agent-sandbox-setting.js): global, shown in every session view.
  adminSandbox = null,
  // () => the Protect workers mode ('enforce' | 'warn' | 'off'): what the brain is told about needs_host.
  workerSandbox = null,
  // The server's terminal tokens (lib/terminal-tokens.js): a Claude Code or Antigravity brain names its session id in
  // X-Synabun-Terminal, and that id is proven by the brain's launch credential (bind), never by a second secret;
  // revoked when the brain goes. (Codex and OpenCode brains name a pin server.js binds where it starts their process.)
  terminalTokens = null,
  // The coordination service (lib/coordination/service.js): the durable mailbox. Given none, the runtime takes the
  // dispatcher's, else the one server.js shares (shareCoordinationService), else one in memory (a test: nothing
  // survives the process).
  coordination: givenCoordination = null,
  // The chat summary (assistant-chat-continuity.js): who writes it (assistant-chat-summary-writer.js; null: nobody,
  // and a new provider session starts from the transcript excerpt), and what a test sets (`warmMs`, `engine`).
  summaryWriter = null, chatSummary = {},
} = {}) {
  if (!dataDir) throw new Error('createAssistantRuntime requires dataDir');
  const borrowedCoordination = givenCoordination || dispatcher?.coordination || sharedCoordinationService();
  const coordination = borrowedCoordination || createCoordinationService({ log });
  const ownsCoordination = !borrowedCoordination;
  const normalizeSessionBrain = (input, defaults, options) => normalizeBrain(input, defaults, { ...options, ...toolListOptions() });
  const settings = {
    idleDisposeMs: Math.max(60_000, Number(config.idleDisposeMinutes || 120) * 60_000),
    // A draft (a session the panel opened, before its first prompt) with no socket attached goes after this.
    draftIdleMs: Math.max(60_000, Number(config.draftIdleMinutes || 10) * 60_000),
    // A remote session on OpenCode waits this long for its gate plugin's hello before a turn (else refused).
    remoteGateHelloMs: Math.max(0, Number(config.remoteGateHelloMs ?? 5000)),
    // An OpenCode turn's end waits this long for the serve's stored messages (the usage meter's
    // reconcile); past it the turn is settled as not reconciled and the next turn may start.
    openCodeReconcileMs: Number(config.openCodeReconcileMs) > 0 ? Number(config.openCodeReconcileMs) : 10_000,
    bufferCap: 500,
    // Agents P2: there is no batch window any more. A critical event (a question, a permission, a failure, a stall)
    // starts its turn at once when the session is free. Other events wait this long first, so results that arrive
    // together go in one turn: 150 ms at most (`mailboxBatchMs`, the old 2 s window's name, is read as this).
    // How long a steer of the brain waits for the cut turn to end before it sends the change (steerBrain).
    steerSettleMs: Math.max(0, Number(config.steerSettleMs ?? 15_000) || 0),
    mailboxDebounceMs: Math.max(0, Math.min(150, Number(config.mailboxDebounceMs ?? config.mailboxBatchMs ?? 100) || 0)),
    // While the brain is busy the mailbox waits for its turn to end; this covers a brain that frees up without one.
    busyRecheckMs: Math.max(10, Number(config.busyRecheckMs ?? config.mailboxBatchMs ?? 1000) || 1000),
    // A mailbox turn that could not be started leaves its events open and is tried again after these waits; then
    // it holds until a turn of the session ends, a new event arrives or the budget changes.
    mailboxRetryDelaysMs: Array.isArray(config.mailboxRetryDelaysMs) ? config.mailboxRetryDelaysMs.map((ms) => Math.max(0, Number(ms) || 0)) : [1000, 5000, 30_000],
    // Events one mailbox message carries; more follow in the next one (none is dropped).
    mailboxItems: Math.max(1, Number(config.mailboxItems) || coordination.limits.mailboxItems),
    // After a restart: how long after the server answers the open mailboxes are delivered again.
    mailboxBootDelayMs: Math.max(0, Number(config.mailboxBootDelayMs ?? 1500) || 0),
    // false: the scheduler never starts a mailbox turn by itself (a test starts each one with deliverMailbox).
    mailboxAuto: config.mailboxAuto !== false,
    retention: 200,
    defaultBrain: config.defaultBrain || {},
    personaExtra: config.persona?.extra || '',
    // A brain's approval or question card waits this long, then it is declined
    // (0 = wait forever). A pending card holds the turn and the mailbox.
    approvalTimeoutMs: Math.max(0, Number(config.approvalTimeoutMinutes ?? 10) * 60_000) || 0,
    questionTimeoutMs: Math.max(0, Number(config.questionTimeoutMinutes ?? 30) * 60_000) || 0,
  };
  const indexPath = resolve(dataDir, 'assistant-sessions.json');
  const sessions = new Map(); // id → live
  const listeners = new Set();
  // Passive packet observers (the WhatsApp bridge): they see every packet a
  // session sends, never count as delivery, and never hold a session open.
  const packetObservers = new Set();
  let unsubscribeDispatcher = null;
  let unsubscribePolicy = null;
  let unsubscribeUsage = null;
  let unsubscribeMailbox = null;
  let mailboxBootTimer = null;
  const usageTimers = new Map();
  const usageSentAt = new Map();
  const meters = { 'claude-code': createClaudeMeter, codex: createCodexMeter, opencode: createOpenCodeMeter, ...(meterFactories || {}) };
  // Token metering is additive: a throw in a meter or the ledger is logged once
  // per kind and never reaches the turn logic (running, dollars, the turn's end).
  const usageErrors = new Set();
  function usageError(kind, error) {
    if (usageErrors.has(kind)) return;
    usageErrors.add(kind);
    log('assistant:usage-error', `${kind}: ${error?.message || String(error)}`);
  }
  function metered(kind, fn, fallback = null) {
    try { return fn(); } catch (error) { usageError(kind, error); return fallback; }
  }
  // shutdown(): no scheduler work starts any more.
  let shuttingDown = false;
  let coordinationClosed = false;
  let shutdownPromise = null;
  function isStoreClosed(error = null) {
    return coordinationClosed || !!coordination.closed || error?.code === 'CLOSED';
  }
  function markStoreClosed() {
    coordinationClosed = true;
    if (mailboxBootTimer) { clearTimeout(mailboxBootTimer); mailboxBootTimer = null; }
    for (const live of sessions.values()) {
      if (live.mailboxTimer) { clearTimeout(live.mailboxTimer); live.mailboxTimer = null; }
      if (live.mailboxRetryTimer) { clearTimeout(live.mailboxRetryTimer); live.mailboxRetryTimer = null; }
    }
  }

  // ── persistence ────────────────────────────────────────────────────────────
  function transcriptPath(id) { return resolve(dataDir, 'assistant', id, 'transcript.jsonl'); }
  function transcriptHasEntries(id) { try { return statSync(transcriptPath(id)).size > 0; } catch { return false; } }
  function transcriptHasPrompt(id) { try { return readFileSync(transcriptPath(id), 'utf8').includes('"synabun.user_prompt"'); } catch { return false; } }
  /**
   * A record from before `chatStartedAt`: its chat started when it ran a turn, adopted a provider
   * conversation or holds a human prompt (the time is its best guess). One that never did is listed
   * nowhere; with nothing in it at all (no transcript, no runs, not remote, no spend) it is dropped.
   */
  function settleLegacyRow(row) {
    if (row.chatStartedAt) return 'started';
    if (Number(row.turns) > 0 || row.providerSessionId || row.providerThreadId || transcriptHasPrompt(row.id)) {
      row.chatStartedAt = row.lastActiveAt || row.updatedAt || row.createdAt || iso(now());
      return 'started';
    }
    const holds = transcriptHasEntries(row.id) || (Array.isArray(row.dispatchRunIds) && row.dispatchRunIds.length > 0)
      || !!row.remote || !!row.channel || Number(row.costUsd) > 0;
    return holds ? 'unstarted' : 'empty';
  }
  // Whether the index file may be written: it was read, or there was none. A file that could not be
  // read (Windows: held by an antivirus or a backup) is never replaced by what this process holds;
  // reading it is tried again (INDEX_RETRY_MS), and sessions made meanwhile join what it held.
  let indexReady = false;
  let indexReadTries = 0;
  let indexBlockedLogged = false;
  function readIndexRows() {
    try {
      const rows = readJsonStrict(indexPath);
      if (Array.isArray(rows)) return rows;
      const error = new Error(`${indexPath} does not hold a list`);
      error.code = 'INVALID_JSON';
      throw error;
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      if (error?.code !== 'INVALID_JSON') throw error;
      // A corrupt file is moved aside, never deleted, and the index starts again from what is live.
      const aside = `${indexPath}.corrupt-${Date.now()}`;
      renameSync(indexPath, aside);
      log('assistant:index-corrupt', `${error.message}; moved to ${aside}`);
      return [];
    }
  }
  function loadIndex() {
    let rows;
    try { rows = readIndexRows(); } catch (error) {
      log('assistant:index-unreadable', `${error?.code || ''} ${error?.message || String(error)}`.trim());
      if (indexReadTries < INDEX_RETRY_MS.length) {
        setTimeout(loadIndex, INDEX_RETRY_MS[indexReadTries++]).unref?.();
      } else log('assistant:index-unreadable', `${indexPath} is left as it is; sessions of this run stay in memory only, until a restart reads it`);
      return;
    }
    indexReady = true;
    const late = sessions.size > 0; // sessions made while the file could not be read
    let dropped = 0;
    for (const row of rows) {
      if (!row?.id || sessions.has(row.id)) continue;
      try { row.brain = normalizeSessionBrain(row.brain); }
      catch (error) { row.brain = { ...row.brain, tools: [], toolListError: { code: error.code, message: error.message, original: row.brain?.tools ?? row.brain?.mcpProfile } }; delete row.brain.mcpProfile; }
      if (settleLegacyRow(row) === 'empty') { dropped += 1; continue; }
      sessions.set(row.id, makeLive({ ...row, status: row.status === 'ended' ? 'ended' : 'idle', windowIds: [] }));
      // A remote session nobody registered again since the restart reads as read-only.
      if (row.remote) {
        try { remotePolicy?.markRemote?.(row.id, { channel: row.remote.channel || row.channel || 'whatsapp' }); } catch {}
        try { remotePolicy?.setSessionBrain?.(row.id, row.brain?.provider || null); } catch {}
      }
    }
    // The index is written again without them (and with the started marks).
    if (dropped) log('assistant:index', `${dropped} session record(s) without a conversation dropped`);
    if (dropped || late) persist();
  }
  let persistTimer = null;
  let persistRetries = 0; // index writes Windows refused in a row (INDEX_RETRY_MS)
  function persist({ force = false } = {}) {
    const write = () => {
      if (!indexReady) {
        if (!indexBlockedLogged) { indexBlockedLogged = true; log('assistant:index', 'not written: the sessions index has not been read'); }
        return;
      }
      // A draft is never written: it exists on disk only once its first prompt was sent (startChat).
      const rows = [...sessions.values()].filter((live) => !live.draft).map((live) => publicRecord(live.record, { withLive: false, persisted: true }))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, settings.retention);
      try {
        writeJsonAtomic(indexPath, rows);
        persistRetries = 0;
      } catch (error) {
        log('assistant:index-error', error?.message || String(error));
        // The records changed (a rename already answered as saved, among them) and the file did not: on
        // Windows it is written again shortly, with whatever the records hold by then, instead of waiting
        // for the next change (a restart before it would bring the old records back).
        if (process.platform === 'win32' && HELD_FILE_CODES.has(error?.code) && persistRetries < INDEX_RETRY_MS.length && !persistTimer) {
          persistTimer = setTimeout(() => { persistTimer = null; write(); }, INDEX_RETRY_MS[persistRetries++]);
          persistTimer.unref?.();
        } else persistRetries = 0;
      }
    };
    if (force) { if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; } write(); return; }
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = null; write(); }, 300);
    persistTimer.unref?.();
  }
  function appendTranscript(id, entry, { required = false } = {}) {
    try {
      const path = transcriptPath(id);
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, JSON.stringify(entry) + '\n', 'utf8');
      return true;
    } catch (error) { if (required) throw error; return false; }
  }
  function readTranscript(id, limit = 400) {
    const path = transcriptPath(id);
    if (!existsSync(path)) return [];
    try {
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-Math.max(1, limit)).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  }

  // ── the chat across provider sessions (assistant-chat-continuity.js) ───────
  const continuity = createChatContinuity({
    ...chatSummary, folderOf: (id) => dirname(transcriptPath(id)), journalPath: transcriptPath, readTranscript, writer: summaryWriter, log, now,
    runsOf: (id) => dispatcher?.list?.({ assistantSessionId: id, limit: 500 }) || [],
    infoOf: (brain) => { try { return catalog?.brainInfo?.(brain) || null; } catch { return null; } },
    historyTool: (brain) => toolNames(assistantToolPrefix(brain.provider)).read,
    catalog: catalogValue,
    stateOf(id) {
      const live = sessions.get(id);
      const { permissionMode, planMode } = live.record.brain;
      // A prompt of the user closes the route cards of the task before it and is the answer to open questions
      // (runTurn): neither waits any more.
      const cards = openCards(live).filter((card) => live.prompting === null || !['route', 'question'].includes(card.kind));
      return { cards, permissionMode: permissionMode || 'default', planMode: planMode === true, routeMode: router ? routingView(live.record).effectiveMode : null, mailbox: Math.max(0, mailboxCount(live) - live.carriedEvents.size) };
    },
    // No update beside a turn, for a chat that is gone, or past the budget.
    describe(id) {
      const live = sessions.get(id);
      if (!live || live.draft || live.closing || shuttingDown || sessionBusy(live) || brainBudgetBlock(live)) return null;
      const { provider, model, accountId } = live.record.brain;
      return { provider, model: model || brainCapabilities(live.record)?.id || null, accountId: accountId || null, taskId: live.record.taskId || null };
    },
    book: bookSummary,
  });
  /** What a summary update cost: in the ledger beside the brain's own rows, and in its share of the budget. */
  function bookSummary(id, { provider, model, taskId, tokens, costUsd, fidelity }) {
    const live = sessions.get(id);
    if (!live) return;
    const cost = costUsd ?? summaryCost(provider, model, tokens);
    metered('chat-summary', () => usage?.settle({
      sessionId: id, taskId: taskId || ensureTaskId(id), scope: 'brain', runId: null, turn: live.record.turns, provider, model, part: 'aux', tokens,
      costUsd: cost, costBasis: cost === null ? 'unpriced' : costUsd === null ? 'estimated' : 'reported', fidelity, reason: 'chat-summary', source: 'chat-summary',
    }));
    addBrainCost(live, cost, provider);
    try { dispatcher?.checkSession?.(id); } catch {}
    scheduleUsage(id);
    sendCost(live);
  }
  function summaryCost(provider, model, tokens) {
    const { input, cacheRead, output, reasoning } = tokens;
    try {
      if (provider === 'claude-code') return claudeTokensCostUsd(model, tokens);
      const price = provider === 'codex' ? pricing?.codexPrice?.(model) : provider === 'opencode' ? catalog?.brainInfo?.({ provider, model })?.price : null;
      return price && Number.isFinite(Number(price.input)) ? codexUsageCostUsd({ input_tokens: input + cacheRead, cached_input_tokens: cacheRead, output_tokens: output + reasoning }, price, { long: false }) : null;
    } catch { return null; }
  }
  /** The provider session is given up: the chat goes on in a new one (ensureBrain), which gets what this one knew as text. */
  function endProviderSession(live, reason, from) {
    const { record } = live;
    continuity.reset(record, reason, from);
    record.providerBinding = null;
    record.providerHandoff = null;
    record.providerSessionId = null;
    record.providerThreadId = null;
    record.memoryGeneration = (record.memoryGeneration || 1) + 1;
    // A fresh provider session: its digest is made again; the chat's own text stays authoritative.
    try { userContext?.conversationReplaced(record); } catch {}
    if (record.usageState) {
      delete record.usageState[record.brain.provider === 'claude-code' ? 'claude' : record.brain.provider];
      delete record.usageState.codexThreadId;
    }
  }
  /**
   * Before a turn: a provider session whose cache is cold and whose history is long, or one on another model
   * provider than the turn's (OpenCode), is replaced by a new one. Never under work that still runs in it.
   */
  async function renewProviderSession(live, model) {
    if (live.running || live.brain?.isBusy?.() || live.brain?.hasPendingWork?.() || brainShells(live).some((shell) => shell.status === 'running')) return;
    const reason = await continuity.renewal(live.record, { model, carried: live.carriedEvents });
    if (!reason || live.running) return;
    const { provider, model: before } = live.record.brain;
    await disposeBrain(live, 'renewed');
    endProviderSession(live, reason, { provider, model: before || null });
    try { router?.brainChanged?.(live.record.id); } catch {}
    log('assistant:renewed', `${live.record.id}: a new ${provider} session (${reason})`);
  }

  // ── records ────────────────────────────────────────────────────────────────
  function makeLive(record) {
    return {
      record, brain: null, brainProvider: null, brainMeter: null, brainMeterProvider: null, turnTaskId: null, turnTasks: [], sockets: new Set(), buffer: [], running: false, pendingControls: new Map(), controlTimers: new Map(),
      // A draft: opened by a panel and not chatted in yet. Kept in memory only, listed nowhere, and
      // gone when it is closed or left without a socket (draftTimer); its first prompt stores it (startChat).
      draft: false, draftTimer: null,
      // Agents P2: what the brain has not been told yet is read from the coordination store (a look, nothing is
      // handed out); nothing of it is kept here. mailboxTimer: the debounce of non-critical events; mailboxRetry*:
      // a turn that could not be started is tried again.
      get mailbox() { return mailboxPeek(this.record.id); },
      mailboxTimer: null, mailboxAttempts: 0, mailboxRetryTimer: null, mailboxHeld: false,
      obligations: new Set(), rememberedThisTurn: false, disposeTimer: null, personaText: '',
      // The last human prompt and where it came from ('ui', 'whatsapp', 'api'): a route continuation
      // answers there (lastPromptOrigin; the transcript's after a restart).
      lastPrompt: '', lastPromptOrigin: null, mailboxTurn: false, nudgedRuns: new Set(),
      // The mailbox events the turn being set up tells itself (a new provider session's text leaves them out).
      carriedEvents: new Set(),
      // The provider's usage limit as last reported (limitNotice), or null: one state, never a list.
      limit: null,
      // Human prompts so far: one request cycle each (assistant-clarify.js briefs).
      promptCycle: 0,
      // Claude brains: the turns sent, keyed by their final text, for the in-process recall hook.
      turnMeta: new Map(),
      desktopGrant: null,
      // This brain launch's credential (mintBrainCredential): this launch only, never persisted.
      brainCredential: null,
      // Route gate (assistant-route-gate.js): one per session while routing is wired.
      // gatePluginAt: when the OpenCode serve loaded the gate plugin (until then, reactive).
      // gateNudge: { reason, gen } while a reactive refusal waits for its turn to end.
      gate: null, gateToken: null, gateNudge: null, gatePluginAt: null,
      // Turns between runQuery's entry and its end (the prompt prefix awaits recall,
      // the catalog and the brain before `running` is set): busy all along.
      // `prompting`: the generation of the human prompt among them (one at a time).
      turnPending: 0, prompting: null,
      // Remote sessions: the last human prompt carried untrusted content (capped at ask
      // until the next one); the desktop approved the plan of the running turn; the
      // level the live brain was built for (bypass allowed only when autonomous).
      turnUntrusted: false, planApprovedByDesktop: false, brainSkipAllowed: null,
      // A Codex / OpenCode brain built read-only for a remote session (lib/remote-policy.js).
      brainRemoteReadOnly: false,
      // Computer use from a remote session (remoteComputerUse decides). computerTurn: the running
      // turn's own state { approved, by, declined }, null between turns; computerAsk: its open
      // "control your Mac for this?" request { requestId, followers }; computerGrantLive: the held
      // desktop grant is active now; brainComputerMode: what the live brain was built for.
      computerTurn: null, computerAsk: null, computerGrantLive: false, brainComputerMode: null,
      // A route card that said the Mac will be controlled (assistant-router.js computerConsent):
      // computerRoutes: routeId → { turn, epoch } recorded when the card was sent; computerRouteGrant:
      // the owner's yes to such a card, waiting for the mailbox turn that executes that route
      // ({ routeId, origin, epoch, at }); computerEpoch: bumped whenever remoteComputerUse's answer
      // changes, so a card or a yes from before the change counts for nothing.
      computerRoutes: new Map(), computerRouteGrant: null, computerEpoch: 0,
      // Codex / OpenCode plan turns end with the plan: the runtime's own "Plan ready"
      // card ({ requestId, plan }, the work scheduler's hold), the running turn that
      // offers one, its plan, and the generation it started in.
      planCard: null, planTurn: false, planText: '', planTurnGen: 0,
      // Plan cards closed unanswered (request id → reason): an answer still on its way is refused.
      closedPlanCards: new Map(),
      // The work scheduler (see "work scheduler"): the cancellation generation, the
      // queued work (kind → entry), the entry that holds the session now, the
      // fallback retry, and the generation each route card was raised in.
      // Closing (endSessionWork): the close under way (a promise), and the generation it started.
      gen: 0, work: new Map(), workActive: null, workTimer: null, workPumpQueued: false, routeGens: new Map(),
      // The routes whose "do it here" continuation reached the brain (routerContinue never runs one twice).
      continuedRoutes: new Set(),
      // What the running (or last) turn was sent on: { model, effort } (runTurn), null for a new brain.
      turnRun: null,
      closing: null, closedGen: 0,
      // User context (assistant-user-context.js): what the live brain was built for (a layer
      // switched since restarts an idle brain), the human turns sent and not ended yet (oldest
      // first), and the last reply (context for what the next message teaches).
      brainUserContext: null, ucTurns: [], lastReply: '',
    };
  }
  // ── remote sessions (lib/remote-policy.js) ─────────────────────────────────
  /**
   * The session's remote policy, or null. `brainProvider` is the session's own
   * brain (`provider` for a brain about to be set): a Codex / OpenCode brain
   * makes it read-only (effectiveLevel).
   */
  function remotePolicyFor(liveOrRecord, provider = null) {
    const record = liveOrRecord?.record || liveOrRecord || null;
    const id = record?.id || null;
    if (!id || !remotePolicy?.getSessionPolicy) return null;
    let policy = null;
    try { policy = remotePolicy.getSessionPolicy(id) || null; }
    catch { return record?.remote ? { level: 'read-only', failClosed: true } : null; }
    if (!policy) return null;
    const brainProvider = provider || record?.brain?.provider || policy.brainProvider || null;
    return brainProvider === policy.brainProvider ? policy : { ...policy, brainProvider };
  }
  /** The level the session's current turn runs at: null for a desktop session. */
  function remoteLevel(live) {
    const policy = remotePolicyFor(live);
    return policy ? effectiveLevel(policy, { untrusted: live.turnUntrusted === true, now: now() }) : null;
  }
  function registeredProjectPaths() {
    try { const rows = typeof registeredProjects === 'function' ? registeredProjects() : registeredProjects; return Array.isArray(rows) ? rows : []; } catch { return []; }
  }
  /**
   * A mode write: `next` is what was asked for (kept on the remote record, so a
   * level raised later gives it back); the record gets what the level allows.
   */
  function clampModeWrite(live, next, { fromBrain = false } = {}) {
    if (!remotePolicyFor(live)) return next;
    const before = live.record.remote?.modes || null;
    // A brain's own report changes the plan flag only: its approval mode is the clamped one it was given.
    const wanted = fromBrain && before
      ? { permissionMode: before.permissionMode || 'default', planMode: next.planMode === true }
      : { permissionMode: next.permissionMode || 'default', planMode: next.planMode === true };
    live.record.remote = { ...(live.record.remote || { channel: live.record.channel || 'whatsapp' }), modes: wanted };
    return clampedBrain(live, next);
  }
  function clampedBrain(live, brain) {
    const policy = remotePolicyFor(live, brain?.provider || null);
    if (!policy) return brain;
    const wanted = live.record.remote?.modes || { permissionMode: brain.permissionMode, planMode: brain.planMode === true };
    const modes = clampBrainModes(policy, wanted, { untrusted: live.turnUntrusted === true, now: now(), planApproved: live.planApprovedByDesktop === true });
    return { ...brain, ...modes };
  }
  /** Re-applies the level to the record and the live brain; true when the modes changed. */
  async function reclampLive(live) {
    if (!remotePolicyFor(live)) return false;
    const before = live.record.brain;
    const next = clampedBrain(live, before);
    if (next.permissionMode === before.permissionMode && (next.planMode === true) === (before.planMode === true)) return false;
    if (isPlanningLive(live) && !next.planMode) live.gate?.startTurn({ carry: true });
    live.record.brain = next;
    touch(live);
    try { await live.brain?.setPermissionMode?.(next.permissionMode, { planMode: next.planMode === true }); } catch {}
    return true;
  }
  // ── computer use from a remote session ─────────────────────────────────────
  // remoteComputerUse (lib/remote-policy.js) is the one place that decides: off,
  // allowed (Autonomous, the owner's switch on) or allowed after one approval per
  // turn (Ask). Everything here asks it. A remote Claude brain is built with a
  // HELD desktop grant (its MCP headers are fixed at start); the grant is live
  // only while a turn runs and that turn may use the computer: unasked, or after
  // the owner's yes to the turn's one request. It is never persisted and ends
  // with the turn; a pause, a level change, the switch going off, a Stop, a stop
  // at the Mac, the brain going away and a shutdown all hold it again and stop
  // the action in progress (the desktop's lease is released).
  function desktopReady() { try { return !!desktop?.isReady?.(); } catch { return false; } }
  /**
   * Whether the running turn may use the computer unasked at Autonomous: only a
   * turn started by a trusted message from the owner's phone (computerTurn.unasked,
   * set from what started the turn, never from a session flag). Every other turn
   * of a remote session (a mailbox turn, a continuation, one the CLI started,
   * one typed on the desktop, one carrying a picture or third-party text) is
   * "untrusted" for computer use: it asks once. No turn running: the base answer.
   */
  function computerUntrusted(live) { return !!live?.computerTurn && live.computerTurn.unasked !== true; }
  /** remoteComputerUse for the session now (`untrusted`: overrides the running turn's own); null for a desktop session. */
  function computerDecision(liveOrRecord, { untrusted = null } = {}) {
    const policy = remotePolicyFor(liveOrRecord);
    if (!policy) return null;
    const live = liveOrRecord?.record ? liveOrRecord : sessions.get(liveOrRecord?.id) || null;
    return remoteComputerUse(policy, { untrusted: untrusted === null ? computerUntrusted(live) : untrusted === true, now: now(), desktop: { supported: computerSupported(), ready: desktopReady() } });
  }
  /**
   * A remote session's computer tools may run right now: a turn runs, the owner
   * did not say no in it, and it is allowed unasked or was approved.
   */
  function computerRuns(live) {
    const decision = computerDecision(live);
    if (!decision || !live.computerTurn || live.computerTurn.declined === true) return false;
    return decision.state === 'allowed' || (decision.state === 'ask' && live.computerTurn.approved === true);
  }
  /**
   * What one computer tool call of a remote session gets: { access: 'run' } |
   * { access: 'ask' } (the turn's one request) | { access: 'deny', reason, message }.
   */
  function computerAccess(live) {
    const decision = computerDecision(live);
    if (!decision) return null;
    if (decision.state === 'off') return { access: 'deny', reason: decision.reason, message: remoteComputerDenial(decision.reason) };
    if (!live.computerTurn) return { access: 'deny', reason: 'no_turn', message: COMPUTER_NO_TURN_NOTE };
    // A no (or an unanswered request) holds for the rest of the turn, whatever the level becomes.
    if (live.computerTurn.declined === true) return { access: 'deny', reason: 'declined', message: live.computerTurn.superseded === true ? COMPUTER_SUPERSEDED_NOTE : COMPUTER_DECLINED_NOTE };
    if (decision.state === 'allowed' || live.computerTurn.approved === true) return { access: 'run', reason: decision.reason };
    return { access: 'ask', reason: decision.reason };
  }
  /** The held grant goes live or dark. Going dark stops the session's action in progress and releases the desktop. */
  function setComputerGrant(live, runs) {
    const was = live.computerGrantLive === true;
    live.computerGrantLive = runs === true;
    if (live.desktopGrant && (was || runs)) {
      const channel = live.record.remote?.channel || live.record.channel || 'whatsapp';
      const approved = live.computerTurn?.approved === true;
      // The audit says where the session is driven from and how this use was allowed.
      const remote = runs ? { channel, approval: approved ? 'approved_turn' : 'unasked', approvedBy: approved ? live.computerTurn.by : null } : { channel };
      try { desktop?.setGrantActive?.(live.desktopGrant, runs === true, { remote }); } catch (error) { log('assistant:desktop-grant-error', error?.message || String(error)); }
    }
    if (was && !runs) {
      try { desktop?.onSessionToggle?.(live.record.id, false); } catch {}
      log('assistant:remote-policy', `${live.record.id}: computer use ended; the desktop grant is held again`);
    }
  }
  function syncComputerGrant(live) {
    if (remotePolicyFor(live)) setComputerGrant(live, computerRuns(live));
  }
  /**
   * The open "control your Mac for this?" request closes without a grant: every
   * computer tool call that waited on it is refused and the card closes.
   */
  function closeComputerAsk(live, reason, message = sayMachine(COMPUTER_CLOSED_NOTE)) {
    const ask = live.computerAsk;
    if (!ask) return false;
    live.computerAsk = null;
    const shown = live.pendingControls.delete(ask.requestId);
    clearControlTimer(live, ask.requestId);
    for (const rid of [ask.requestId, ...ask.followers]) { try { live.brain?.respondControl?.(rid, { behavior: 'deny', message }); } catch {} }
    if (shown) sendToSockets(live, { type: 'control_cancelled', request_id: ask.requestId, reason });
    if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
    return true;
  }
  /**
   * A turn begins: nothing of the last one carries over (no approval, no open
   * request). `unasked`: it was started by a trusted message from the owner's
   * phone (the only kind of turn Autonomous lets use the computer without asking).
   * `id` names the turn to the desktop service: a call admitted in one turn never runs in another.
   */
  function beginComputerTurn(live, { unasked = false } = {}) {
    if (!remotePolicyFor(live)) return;
    closeComputerAsk(live, 'turn_ended');
    live.computerTurnSeq = (Number(live.computerTurnSeq) || 0) + 1;
    live.computerTurn = { id: `${live.record.id}#${live.computerTurnSeq}`, approved: false, by: null, declined: false, unasked: unasked === true };
    syncComputerGrant(live);
  }
  /**
   * A newer message from the owner's phone arrived (the bridge calls this before
   * it buffers or queues it): an approval the running turn holds ends at once and
   * the action in progress stops; a yes still waiting for its mailbox turn is void.
   * The turn itself goes on without the computer. A turn that runs unasked
   * (Autonomous, started by the owner's own message) holds no approval: it is not
   * ended here (the owner stops it with /stop). → true when an approval ended.
   */
  function supersedeComputerApproval(id) {
    const live = sessions.get(String(id || ''));
    if (!live || !remotePolicyFor(live)) return false;
    dropRouteComputer(live);
    const turn = live.computerTurn;
    if (!turn || turn.approved !== true) return false;
    turn.approved = false;
    turn.by = null;
    turn.declined = true;
    turn.superseded = true;
    setComputerGrant(live, computerRuns(live));
    log('assistant:remote-policy', `${live.record.id}: a newer phone message ended this turn's computer approval`);
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'computer' });
    return true;
  }
  /** The turn ended, was stopped, or its brain went: its approval and the live grant end with it. */
  function endComputerTurn(live, reason = 'turn_ended') {
    if (!live.computerTurn && !live.computerAsk && !live.computerGrantLive) return;
    const approved = live.computerTurn?.approved === true;
    closeComputerAsk(live, reason);
    live.computerTurn = null;
    setComputerGrant(live, false);
    // The panel's Computer switch said "on for this task": it reads the session again.
    if (approved && sessions.get(live.record.id) === live) sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'computer' });
  }
  /**
   * A Claude brain's permission request for a computer tool in a remote session
   * (its hook answered 'ask'). It is never shown as a generic tool card: the
   * first one of a turn becomes the turn's ONE request of its own kind (the
   * phone and the desktop can answer it), the ones that arrive while it is open
   * wait on the same answer, and one that needs no asking is answered at once.
   * → true when the packet was dealt with here.
   */
  function computerControlRequest(live, packet) {
    const request = packet.request || {};
    const tool = String(request.tool_name || request.toolName || '');
    if (!isComputerTool(tool) || !remotePolicyFor(live)) return false;
    const rid = String(packet.request_id);
    const access = computerAccess(live);
    const respond = (response) => { try { live.brain?.respondControl?.(rid, response); } catch {} };
    if (access.access === 'run') { respond({ behavior: 'allow' }); return true; }
    if (access.access === 'deny') { respond({ behavior: 'deny', message: access.message }); return true; }
    if (live.computerAsk) { live.computerAsk.followers.push(rid); return true; }
    const card = {
      type: 'control_request', request_id: rid,
      request: { subtype: 'computer_use', kind: 'computer_use', tool_name: 'computer_use', channel: live.record.remote?.channel || live.record.channel || 'whatsapp', level: computerDecision(live)?.level || null, reason: access.reason },
    };
    live.computerAsk = { requestId: rid, followers: [] };
    live.pendingControls.set(rid, card);
    live.record.status = 'awaiting';
    armControlTimeout(live, card);
    touch(live);
    log('assistant:remote-policy', `${live.record.id}: asking to control the ${machineWord()} for this turn (${rid})`);
    sendToSockets(live, card);
    return true;
  }
  /** The running turn may use the computer from here on (the owner's yes): the grant goes live and every host hears it. */
  function approveComputerTurn(live, origin, how = 'request') {
    const turn = live.computerTurn;
    turn.approved = true;
    turn.by = origin;
    setComputerGrant(live, computerRuns(live));
    log('assistant:remote-policy', `${live.record.id}: computer use approved for this turn (${origin}, ${how})`);
    const status = { type: 'event', event: { type: 'system', subtype: 'status', text: `Computer use approved for this task (${origin === 'whatsapp' ? 'from WhatsApp' : 'on this computer'}). It ends with the task.` } };
    sendToSockets(live, status);
    appendTranscript(live.record.id, { at: iso(now()), packet: status });
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'computer' });
  }
  /** Nothing of a route card's computer consent outlives a new prompt, a Stop, a stop at the Mac or a changed decision. */
  function dropRouteComputer(live) {
    live.computerRoutes.clear();
    live.computerRouteGrant = null;
  }
  // The phone's authority is a capability, not a string. Only the WhatsApp bridge holds it (handed
  // over once, at wiring time, by the composition root), so no other caller in this process can
  // grant computer use, grant the Mac part of a route, or start a turn that counts as the owner's
  // own message from the phone, whatever `origin` it passes.
  function fromPhone(authority) {
    try { return typeof phoneAuthority === 'function' && typeof authority === 'symbol' && phoneAuthority(authority) === true; } catch { return false; }
  }
  /**
   * A route card that said the Mac will be controlled was approved on the option
   * it said it for (the router's computerApproved sink). The yes is the computer
   * approval of the turn that carries the route out, when: the card was bound
   * when it was sent, the answer came from the owner's phone or the desktop,
   * remoteComputerUse still says "ask" and has not changed since, and no newer
   * prompt, Stop or stop at the Mac came in between. `viaMailbox`: the turn that
   * raised the card is over, so the mailbox turn that executes the decided route
   * gets it (claimRouteComputer); otherwise the turn that raised it, if it is
   * still the one running. → true when the yes was taken.
   */
  function routerComputerApproved(id, { routeId, origin = null, viaMailbox = false, authority = null } = {}) {
    const live = sessions.get(String(id || ''));
    const key = String(routeId || '');
    const binding = live?.computerRoutes.get(key);
    if (!live || !binding) return false;
    live.computerRoutes.delete(key); // one answer per card
    // Granted only by the bridge's match on a message from the owner's phone, which it proves with
    // its capability (`origin` is audit text): an answer that arrived by socket or REST, or from any
    // other caller in this process, approves the route alone (the phone is then asked about the Mac).
    if (!fromPhone(authority)) return false;
    if (binding.epoch !== live.computerEpoch || computerDecision(live)?.state !== 'ask') {
      log('assistant:remote-policy', `${live.record.id}: route ${key} approved, but computer use changed since its card was sent: no computer approval`);
      return false;
    }
    if (viaMailbox === true) {
      live.computerRouteGrant = { routeId: key, origin, epoch: live.computerEpoch, at: now() };
      return true;
    }
    const turn = live.computerTurn;
    if (!turn || turn !== binding.turn || turn.declined === true) return false;
    approveComputerTurn(live, origin, `route ${key}`);
    // A computer call of this turn that was already waiting on its own request is answered by the same yes.
    const ask = live.computerAsk;
    if (ask) {
      live.computerAsk = null;
      if (live.pendingControls.delete(ask.requestId)) { clearControlTimer(live, ask.requestId); controlResolved(live, ask.requestId, origin); }
      for (const rid of [ask.requestId, ...ask.followers]) { try { live.brain?.respondControl?.(rid, { behavior: 'allow' }); } catch {} }
      if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
    }
    return true;
  }
  /**
   * A mailbox turn that executes decided routes begins: if one of them is the
   * route whose card carried the owner's computer approval, this turn has it.
   * Used once; void after a changed decision or the approval timeout.
   */
  function claimRouteComputer(live, routeIds = []) {
    const grant = live.computerRouteGrant;
    if (!grant || !routeIds.includes(grant.routeId)) return false;
    live.computerRouteGrant = null;
    const turn = live.computerTurn;
    if (!turn || turn.declined === true || grant.epoch !== live.computerEpoch || computerDecision(live)?.state !== 'ask') return false;
    if (settings.approvalTimeoutMs > 0 && now() - grant.at > settings.approvalTimeoutMs) return false;
    approveComputerTurn(live, grant.origin, `route ${grant.routeId}, mailbox turn`);
    return true;
  }
  /**
   * The turn's request was answered (the caller already took it out of the
   * pending cards, in the same synchronous step that found it). A yes from the
   * owner's phone or the desktop turns computer use on for this turn only, and
   * only while remoteComputerUse still says "ask" for it; anything else is a no
   * for the rest of the turn. → true when computer use runs now.
   */
  function settleComputerAsk(live, ask, approved, { origin = 'ui', message = null, authority = null } = {}) {
    if (live.computerAsk === ask) live.computerAsk = null;
    const decision = computerDecision(live);
    const turn = live.computerTurn;
    const trusted = fromPhone(authority);
    // Granted only by a yes the bridge matched on a message from the owner's phone (its capability says so; `origin` is audit text), while the turn lives and the decision is not "off".
    const granted = approved === true && trusted && !!turn && !!decision && decision.state !== 'off';
    if (granted && decision.state === 'ask') { turn.approved = true; turn.by = origin; }
    if (!granted && turn) { turn.declined = true; turn.approved = false; turn.by = null; }
    const runs = granted && computerRuns(live);
    if (runs && turn.approved === true) approveComputerTurn(live, origin);
    else setComputerGrant(live, runs);
    const denial = decision?.state === 'off' ? remoteComputerDenial(decision.reason) : (String(message || '').trim() || COMPUTER_DECLINED_NOTE);
    for (const rid of [ask.requestId, ...ask.followers]) { try { live.brain?.respondControl?.(rid, runs ? { behavior: 'allow' } : { behavior: 'deny', message: denial }); } catch {} }
    if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
    return runs;
  }
  /**
   * A level was registered, changed or cleared: computer use follows what
   * remoteComputerUse says now (a change of its answer ends the running turn's
   * approval and stops the action in progress), the brain's modes follow the
   * level, and the session's runs that go past the new level stop. A Claude brain
   * built for another level restarts when idle (bypass is only allowed to a brain
   * built at the autonomous level; its persona and its held grant follow the
   * computer-use mode it was built for).
   */
  function onRemotePolicyChanged(sessionId, previous = null) {
    const live = sessions.get(String(sessionId || ''));
    const policy = live ? remotePolicyFor(live) : null;
    if (!live || !policy) return;
    if (!live.record.remote) live.record.remote = { channel: policy.channel || 'whatsapp', since: iso(now()) };
    const after = computerDecision(live);
    const before = previous ? remoteComputerUse(previous, { untrusted: computerUntrusted(live), now: now(), desktop: { supported: computerSupported(), ready: desktopReady() } }) : null;
    if (!before || before.state !== after.state || before.reason !== after.reason) {
      // Did the running turn have the Mac (approved at Ask, or unasked at Autonomous)? Read before anything is closed.
      const hadControl = live.computerGrantLive === true || live.computerTurn?.approved === true;
      closeComputerAsk(live, 'policy');
      if (live.computerTurn) { live.computerTurn.approved = false; live.computerTurn.by = null; }
      // Computer use went off under a turn that had the Mac (the switch, a pause, an unlink, the bridge
      // gone): that turn is done with it. When the policy allows it again (a resume, a rebuilt bridge),
      // the turn neither gets it back nor asks again; the next message from the phone starts afresh.
      if (after?.state === 'off' && hadControl && live.computerTurn) { live.computerTurn.declined = true; live.computerTurn.unasked = false; }
      // A route card sent before the change no longer carries a computer approval, and a yes already given to one is void.
      live.computerEpoch += 1;
      dropRouteComputer(live);
    }
    syncComputerGrant(live);
    reclampLive(live).catch(() => {});
    stopRunsAboveLevel(live, policy);
    // Otherwise the next turn restarts it (runQuery).
    if (brainNeedsRestart(live) && !sessionBusy(live) && !live.brain?.hasPendingWork?.()) disposeBrain(live, 'policy').catch(() => {});
    touch(live);
    if (live.creating) return; // createSession announces it
    broadcast('assistant:session-updated', live);
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'remote' });
  }
  function stopRunsAboveLevel(live, policy) {
    if (!dispatcher?.list || !dispatcher?.stop) return;
    let runs = [];
    try { runs = dispatcher.list({ assistantSessionId: live.record.id, activeOnly: true }) || []; } catch { runs = []; }
    if (!runs.length) return;
    const projects = registeredProjectPaths();
    for (const run of runs) {
      if (!runExceedsPolicy(policy, run, { registeredProjects: projects, now: now() })) continue;
      log('assistant:remote-policy', `${live.record.id}: stopping ${run.runId} (above the ${effectiveLevel(policy, { now: now() })} level)`);
      Promise.resolve(dispatcher.stop(run.runId, 'remote_policy')).catch(() => {});
    }
  }
  /** Something runs: a turn, one on its way to the brain, the scheduler's work (a compact), the brain itself. */
  function sessionBusy(live) {
    return !!live && (live.running || (Number(live.turnPending) || 0) > 0 || !!activeWork(live) || !!live.brain?.isBusy?.());
  }
  // A local Codex app-server snapshots its MCP environment at launch. Switching off
  // revokes its token immediately, including if the owner switches back on before the next turn.
  function codexGrantChanged(live) {
    return computerEffective(live.record) ? !live.desktopGrant : live.brainComputerMode !== 'off';
  }

  function brainNeedsRestart(live) {
    if (!live?.brain) return false;
    if (live.brain.needsRestart?.()) return true;
    // Its persona was built with (or without) a user-context layer that was switched since.
    if (userContext && live.brainUserContext !== null) {
      let key = null;
      try { key = userContext.brainKey(live.record); } catch { key = null; }
      if (key !== null && key !== live.brainUserContext) return true;
    }
    const policy = remotePolicyFor(live);
    if (!policy && live.brainProvider === 'codex') return codexGrantChanged(live);
    // A Codex / OpenCode brain built before the session became remote is not read-only yet.
    if (live.brainProvider !== 'claude-code') return !!policy && live.brainRemoteReadOnly !== true;
    if (!policy) return false;
    if (live.brainSkipAllowed !== (effectiveLevel(policy, { now: now() }) === 'autonomous')) return true;
    // Its persona and its held desktop grant were built for another computer-use mode.
    return live.brainComputerMode !== (computerDecision(live, { untrusted: false })?.state || 'off');
  }
  function defaultRouteMode() {
    try { return configStore?.routing?.().defaultMode || 'ask-unsure'; } catch { return 'ask-unsure'; }
  }
  function routingView(record) {
    let askBelow = 0.75;
    try { askBelow = configStore?.routing?.().askBelow ?? askBelow; } catch {}
    const mode = normalizeRouteMode(record.routing?.mode) || null;
    // A remote session below the autonomous level asks on a route card for every task.
    const policy = remotePolicyFor(record);
    const effectiveMode = policy ? clampRouteMode(policy, mode || defaultRouteMode(), { now: now() }) : (mode || defaultRouteMode());
    return { mode, effectiveMode, defaultMode: defaultRouteMode(), askBelow };
  }
  /** The session's Test density: its own value, else the default level (assistant-test-density.js). */
  function testDensityOf(record) { return normalizeTestDensity(record?.testDensity); }
  /** agents-p4: the session's Agent density: its own value, else the default level, Solo (lib/agents/density.js). */
  function agentDensityOf(record) { return normalizeAgentDensity(record?.agentDensity); }
  function computerSupported() { try { return !!desktop?.isSupported?.(); } catch { return false; } }
  /** The platform computer use runs on ('darwin' | 'win32'), as the desktop service says; null when it does not say. */
  function computerPlatform() { try { return desktop?.platform?.() || null; } catch { return null; } }
  /**
   * Effective computer toggle: explicit per-session value, else the service default (ON after setup).
   * A remote session has no toggle of its own: on means remoteComputerUse does not say "off"
   * (whether a call runs right now is computerRuns: unasked, or after the turn's approval).
   */
  function computerEffective(record) {
    const remote = computerDecision(record);
    if (remote) return remote.state !== 'off';
    if (!computerSupported()) return false;
    if (record.computerUse === true || record.computerUse === false) return record.computerUse;
    try { return !!desktop.defaultSessionOn?.(); } catch { return false; }
  }
  function brainCapabilities(record) {
    try { return catalog?.brainInfo?.(record.brain) || null; } catch { return null; }
  }
  /** The hidden id (Assistant → Models) that `model` names for `provider`, else null. */
  /** An effort the model does not run becomes the nearest one it does; unknown models pass through. */
  function brainEffort(provider, model, effort) {
    try { return checkBrainEffort(provider, model, effort, catalog?.peek?.() || null); } catch { return effort || null; }
  }
  function hiddenBrainModel(provider, model) {
    if (!provider || !model) return null;
    try { return catalog?.hiddenId?.(provider, model) || null; } catch { return null; }
  }
  function modelDisabledError(model) {
    const error = new Error(`${model} is disabled in the Assistant's Models list. Pick an enabled model, or enable it in ⋯ → Models….`);
    error.code = 'MODEL_DISABLED';
    error.status = 400;
    return error;
  }
  function everyModelDisabledError(provider) {
    const error = new Error(`Every ${provider} model is disabled in the Assistant's Models list. Pick another provider, or enable one in ⋯ → Models….`);
    error.code = 'MODEL_DISABLED';
    error.status = 400;
    return error;
  }
  /** The catalog value; built on demand only when nothing is cached yet. */
  async function catalogValue() {
    const cached = catalog?.peek?.() || null;
    if (cached) return cached;
    try { return (await catalog?.full?.()) || null; } catch { return null; }
  }
  /**
   * The brain a new session (or a provider switch) runs on, never a model the
   * user disabled (Assistant → Models). A disabled model named by the caller is
   * refused, or with `fallback` (the UI's start path) replaced by the same
   * model at another context window, else the provider's enabled default, else
   * the default brain provider's. A null model is pinned when the provider's
   * own default is disabled (dispatch does the same). → { brain, fallback }:
   * fallback = { reason: 'model'|'provider', from, fromProvider, to, provider, label }
   * when the caller's model (or every model of its provider) was replaced.
   */
  async function enabledBrain(brain, { fallback = false, named = true } = {}) {
    const { provider, model } = brain;
    const disabled = model ? hiddenBrainModel(provider, model) : null;
    if (model && !disabled) return { brain, fallback: null };
    if (disabled && named && !fallback) throw modelDisabledError(model);
    const value = await catalogValue();
    if (!value) {
      if (disabled) throw modelDisabledError(model);
      return { brain, fallback: null };
    }
    if (!disabled && !defaultIsHidden(value, provider) && !providerAllHidden(value, provider)) return { brain, fallback: null };
    const note = (reason, row, to) => ({ reason, from: reason === 'model' ? model : provider, fromProvider: provider, to: row.id, provider: to, label: row.label || row.id });
    const same = enabledStandIn(value, provider, model);
    if (same) return { brain: normalizeSessionBrain({ ...brain, model: same.id }, {}, { catalog: value }), fallback: disabled ? note('model', same, provider) : null };
    // Every model of this provider is disabled (or an OpenCode model is, whose default is OpenCode's own).
    if (!fallback) throw disabled ? modelDisabledError(model) : everyModelDisabledError(provider);
    const other = [settings.defaultBrain.provider, 'claude-code'].find((p) => BRAIN_PROVIDERS.has(p) && p !== provider);
    const row = other ? enabledStandIn(value, other) : null;
    if (!row) throw disabled ? modelDisabledError(model) : everyModelDisabledError(provider);
    const next = normalizeSessionBrain({ provider: other, model: row.id, cwd: brain.cwd, tools: brain.tools, permissionMode: 'default' }, {}, { catalog: value });
    return { brain: next, fallback: note(disabled ? 'model' : 'provider', row, other) };
  }
  function publicRecord(record, { withLive = true, live = null, persisted = false } = {}) {
    const out = { ...record };
    // Run 4 removes the old brain picker projection; persisted records use only tools.
    if (!persisted) out.brain = toolListRecord(record.brain, toolListOptions());
    if (!persisted) delete out.usageState;
    // The user-context state (frozen digest, delivery ledgers) is the server's own.
    if (!persisted) delete out.userContext;
    if (!persisted) { delete out.providerBinding; delete out.providerHandoff; delete out.accountLimits; delete out.continuity; }
    if (withLive && live) {
      out.running = live.running;
      out.attached = live.sockets.size;
      out.brainActive = !!live.brain;
      out.pendingControls = live.pendingControls.size;
      out.obligations = [...live.obligations];
      out.routing = routingView(record);
      out.brainCapabilities = brainCapabilities(record);
      out.pendingRoutes = router?.pendingCards ? router.pendingCards(record.id).length : 0;
      const policy = remotePolicyFor(record);
      const computer = policy ? computerDecision(live) : null;
      out.computerUse = computerEffective(record);
      // A remote session's computer use is not a per-conversation choice: no explicit value, and why it is what it is.
      out.computerUseExplicit = policy ? null : (record.computerUse === true || record.computerUse === false ? record.computerUse : null);
      out.computerRemote = computer ? { state: computer.state, reason: computer.reason, level: computer.level, approved: live.computerTurn?.approved === true } : null;
      out.testDensity = testDensityOf(record);
      out.testDensityExplicit = normalizeTestDensity(record.testDensity, null);
      // agents-p4: how many workers one task may get (the control next to Test density); null = not set, the default.
      out.agentDensity = agentDensityOf(record);
      out.agentDensityExplicit = normalizeAgentDensity(record.agentDensity, null);
      // `rename`: this server keeps a rename on the record (userRenamed), so a panel writes it here.
      // `adminSandbox`: the global setting is served here (PUT /api/assistant/admin-sandbox).
      // `drafts`: a session is stored and listed from its first prompt on; `remove`: DELETE stops its work and purges it.
      // `agentDensity` (agents-p4): this server keeps the session's Agent density and enforces it on teams.
      out.features = { routing: !!router, computer: computerSupported(), testDensity: true, agentDensity: true, rename: true, adminSandbox: !!adminSandbox, drafts: true, remove: true };
      out.draft = live.draft === true;
      if (adminSandbox) { try { out.adminSandbox = adminSandbox.enabled() === true; } catch { out.adminSandbox = false; } }
      out.budget = sessionMoney(record.id);
      out.remoteLevel = policy ? effectiveLevel(policy, { untrusted: live.turnUntrusted === true, now: now() }) : null;
    }
    return out;
  }
  function view(live) { return publicRecord(live.record, { withLive: true, live }); }
  function touch(live) { live.record.updatedAt = iso(now()); persist(); }
  function requireLive(id) {
    const live = sessions.get(id);
    if (!live) { const error = new Error(`Unknown assistant session ${id}`); error.code = 'SESSION_NOT_FOUND'; error.status = 404; throw error; }
    return live;
  }
  function broadcast(type, live, extra = {}) {
    try { broadcastSync({ type, session: view(live), ...extra }); } catch {}
    for (const listener of listeners) { try { listener({ type, session: view(live), ...extra }); } catch {} }
  }

  // ── sockets + forwarding ───────────────────────────────────────────────────
  function sendToSockets(live, packet) {
    const raw = JSON.stringify(packet);
    let delivered = 0;
    for (const ws of [...live.sockets]) {
      if (ws.readyState !== 1) { live.sockets.delete(ws); continue; }
      try { ws.send(raw); delivered += 1; } catch { live.sockets.delete(ws); }
    }
    if (!delivered) {
      live.buffer.push(packet);
      if (live.buffer.length > settings.bufferCap) live.buffer.splice(0, live.buffer.length - settings.bufferCap);
    }
    // Observers never count as delivery: the buffer, the replay and idle disposal stay the UI's.
    if (packetObservers.size) {
      const sessionId = live.record.id;
      for (const observer of [...packetObservers]) { try { observer({ sessionId, packet }); } catch {} }
    }
    return delivered;
  }
  /**
   * The task a turn's tokens belong to: the turn's own while one runs, else the
   * latest human task (record.taskId, which only a human prompt moves).
   */
  function currentTask(sessionId) {
    const live = sessions.get(sessionId);
    return live?.turnTaskId || live?.record.taskId || metered('task', () => usage?.currentTask?.(sessionId)?.id) || null;
  }
  // Task identity also works when metering is absent or unavailable; continue the existing task sequence.
  function nextTaskId(live) {
    const prior = Number(/^task-(\d+)$/.exec(live.record.taskId || '')?.[1]) || 0;
    live.record.taskSequence = Math.max(live.record.taskSequence || 0, prior) + 1;
    return `task-${live.record.taskSequence}`;
  }
  /** The session's current task, made when it has none yet. Never throws. */
  function ensureTaskId(sessionId) {
    const live = sessions.get(sessionId);
    const taskId = metered('task', () => usage?.ensureTask?.(sessionId)?.id) || live?.record.taskId || (live ? nextTaskId(live) : null);
    if (live && !live.record.taskId) live.record.taskId = taskId;
    return taskId;
  }
  /**
   * What the gauge, the usage endpoint and agent_usage show. `session` is the headline: every
   * task of the session added up from the ledger file, so a follow-up prompt, a re-attach, a
   * reload and a restart all show the same, growing total. `task` is one task's detail.
   */
  function usageView(sessionId, taskId = 'current') {
    if (!usage) return null;
    const live = sessions.get(sessionId);
    // 'current' is the latest human task, also while a mailbox turn works for an older one.
    const view = usage.taskView(sessionId, taskId === 'current' ? live?.record.taskId || 'current' : taskId);
    // Work in progress anywhere in the session makes its total provisional, whatever task is shown.
    const markSessionLive = () => { if (view.session) { view.session.live = true; view.session.fidelity = 'live'; } };
    if (live?.running) markSessionLive();
    if (!view.task) return view;
    const empty = () => withTotal(zeroTokens());
    view.task.agents = view.task.agents.map((agent) => {
      if (agent.key === 'brain') return { ...agent, title: 'Brain', state: live?.running && currentTask(sessionId) === view.task.id ? 'running' : 'idle' };
      if (agent.key === 'judgments') return { ...agent, title: 'Judgments (Jev)', state: 'done' };
      // peek: the few fields this needs, without the full view and the memory lookup get() does (a dispatcher without it: get).
      let run = null;
      try { run = typeof dispatcher?.peek === 'function' ? dispatcher.peek(agent.runId) : dispatcher?.get?.(agent.runId); } catch {}
      // A run the dispatcher dropped has ended: its tokens stay, under a short name.
      if (!run) return { ...agent, title: `Run ${String(agent.runId || agent.key).slice(0, 8)}`, state: 'done' };
      const state = run.state || 'idle';
      // A run a server restart cut off: suspended (its turn waits for the server) reads as running, resuming as queued.
      const displayState = state === 'completed' ? 'done' : state === 'starting' || state === 'awaiting_route' || state === 'resuming' ? 'queued' : state === 'awaiting_permission' || state === 'suspended' ? 'running' : state === 'interrupted' ? 'stopped' : state;
      return { ...agent, title: run.title || agent.runId, state: ['queued', 'running', 'idle', 'done', 'failed', 'stopped'].includes(displayState) ? displayState : 'idle' };
    });
    if (live?.running && currentTask(sessionId) === view.task.id && !view.task.agents.some((agent) => agent.key === 'brain')) {
      view.task.agents.unshift({ key: 'brain', scope: 'brain', runId: null, provider: live.record.brain?.provider || null, model: live.record.brain?.model || null, tokens: empty(), pending: empty(), subagents: { total: 0 }, fidelity: 'live', partialReason: null, title: 'Brain', state: 'running' });
    }
    let activeRuns = [];
    try { activeRuns = dispatcher?.list?.({ assistantSessionId: sessionId, activeOnly: true }) || []; } catch {}
    for (const run of Array.isArray(activeRuns) ? activeRuns : []) {
      if (!run?.runId || view.task.agents.some((agent) => agent.key === run.runId)) continue;
      // A warm run on a follow-up works for the task of that turn, which may be later than its own.
      const runTaskId = run.turnTaskId || run.taskId || run.turns?.at(-1)?.taskId || currentTask(sessionId);
      if (runTaskId !== view.task.id) continue;
      const state = run.state === 'running' || run.state === 'awaiting_permission' ? 'running' : run.state === 'idle' ? 'idle' : 'queued';
      view.task.agents.push({ key: run.runId, scope: 'run', runId: run.runId, provider: run.provider || null, model: run.model || null, tokens: empty(), pending: empty(), subagents: { total: 0 }, fidelity: 'exact', partialReason: null, title: run.title || run.runId, state });
    }
    if (view.task.agents.some((agent) => agent.state === 'running')) { view.task.live = true; view.task.fidelity = 'live'; }
    if (view.task.live || (Array.isArray(activeRuns) && activeRuns.some((run) => run?.state === 'running' || run?.state === 'awaiting_permission'))) markSessionLive();
    return view;
  }
  /**
   * A usage packet is a view, not an event: it goes to the open sockets only.
   * Never buffered or replayed (attach sends a fresh view), never shown to the
   * packet observers, and not built at all while no socket is attached.
   */
  function sendUsage(live) {
    if (!usage || !live || !sessions.has(live.record.id)) return;
    metered('packet', () => {
      const open = [...live.sockets].filter((ws) => ws.readyState === 1);
      if (!open.length) return;
      const raw = JSON.stringify({ type: 'assistant:usage', ...usageView(live.record.id) });
      for (const ws of open) { try { ws.send(raw); } catch {} }
      usageSentAt.set(live.record.id, Date.now());
    });
  }
  /**
   * The provider's usage limit is a view too: one state per session, sent to the open sockets
   * when it changes and to a socket when it attaches. Never buffered, replayed, journaled or
   * shown to the packet observers, so a provider that repeats its limit on every response
   * (the Claude SDK's `rate_limit_event`) yields one packet, and the next one only on a change.
   */
  function sendLimit(live, sockets = live.sockets) {
    // A notice whose reset time has passed is gone, whoever asks.
    if (live.limit?.resetsAt && live.limit.resetsAt <= now()) live.limit = null;
    const raw = JSON.stringify({ type: 'assistant:limit', sessionId: live.record.id, limit: live.limit });
    for (const ws of sockets) { if (ws.readyState === 1) { try { ws.send(raw); } catch {} } }
  }
  /**
   * The shell commands of the brain's tool calls (an OpenCode brain: assistant-brains/opencode.js `shells`) are a
   * view as well: which command belongs to which call, whether it runs, how it ended. A change goes to the open
   * sockets, the whole list to a socket when it attaches and to all of them when the brain is gone (an empty one).
   * Never buffered, replayed, journaled or shown to the packet observers, and what a command printed is in none
   * of it: a panel reads that in pages (shellOutput), so nothing of it reaches the model, the transcript, a memory
   * or a meter.
   */
  function brainShells(live) {
    try { const list = live.brain?.shells?.(); return Array.isArray(list) ? list : []; } catch { return []; }
  }
  function sendShell(live, shell) {
    if (!shell?.id) return;
    const raw = JSON.stringify({ type: 'assistant:shell', sessionId: live.record.id, shell });
    for (const ws of live.sockets) { if (ws.readyState === 1) { try { ws.send(raw); } catch {} } }
  }
  function sendShells(live, sockets = live.sockets) {
    const raw = JSON.stringify({ type: 'assistant:shells', sessionId: live.record.id, shells: redactTerminalSecrets(brainShells(live)) });
    for (const ws of sockets) { if (ws.readyState === 1) { try { ws.send(raw); } catch {} } }
  }
  /** The session's shell commands as its brain knows them now; null for an unknown session. */
  function shellList(sessionId) {
    const live = sessions.get(String(sessionId || ''));
    return live ? redactTerminalSecrets(brainShells(live)) : null;
  }
  /**
   * A page of what one of the session's commands printed, for the owner's panel (GET
   * /api/assistant/sessions/:id/shells/:shellId/output). The session's own brain reads it, and only for a command
   * it ran: another conversation's command is not readable through this one. What comes back is scrubbed of
   * SynaBun's run secrets like everything a brain says. → { status, data } or { ok: false, status, error }.
   */
  async function shellOutput(sessionId, { shellId, cursor, tail, limit } = {}) {
    const live = sessions.get(String(sessionId || ''));
    if (!live) return { ok: false, status: 404, code: 'SESSION_NOT_FOUND', error: `Unknown assistant session ${sessionId}` };
    const brain = live.brain;
    if (typeof brain?.shellOutput !== 'function') return { ok: false, status: 404, code: 'SHELL_OUTPUT_GONE', error: 'The output of that command is no longer available.' };
    // Scrubbed on the whole window around the page (opencode-shell-read.js readSafeShellOutputPage): matched on the
    // complete read plus what lies on both sides first, cut after, so a secret at a page boundary, or one followed by
    // what looks like the start of another, never leaves in pieces. Every read the brain does is a raw page.
    const running = brainShells(live).some((shell) => shell.id === shellId && shell.status === 'running');
    const page = await readSafeShellOutputPage((q) => brain.shellOutput({ shellId, cursor: q.cursor, limit: q.limit }), { cursor, tail, limit, running });
    if (!page || page.ok === false || !(Number(page.status) < 400)) {
      return { ok: false, status: Number(page?.status) >= 400 ? Number(page.status) : 502, code: Number(page?.status) === 404 ? 'SHELL_OUTPUT_GONE' : 'SHELL_OUTPUT_FAILED', error: page?.error || 'The output could not be read.' };
    }
    return { status: 200, data: page.data };
  }
  /**
   * Where the session's background tasks are recorded (the Background tasks view, GET
   * /api/assistant/sessions/:id/background-tasks): its Claude brain's conversation id, account and folder, and the
   * live set its process reports now (null when no process runs). null for an unknown session or a brain that is
   * not Claude Code's (its shells are `shells` above).
   */
  function backgroundTaskSource(sessionId) {
    const live = sessions.get(String(sessionId || ''));
    const record = live?.record || null;
    if (!record) return null;
    const provider = live?.brainProvider || record.brain?.provider || null;
    if (provider && provider !== 'claude-code') return null;
    let identity = null;
    try { identity = live?.brain?.identity?.() || null; } catch { identity = null; }
    const providerSessionId = identity?.providerSessionId || record.providerSessionId || null;
    if (!providerSessionId) return { sessionId: String(sessionId), providerSessionId: null, accountId: record.brain?.accountId || 'default', cwd: record.brain?.cwd || null, live: null };
    let tasks = null;
    try { tasks = typeof live?.brain?.backgroundTasks === 'function' ? live.brain.backgroundTasks() : null; } catch { tasks = null; }
    return {
      sessionId: String(sessionId),
      providerSessionId,
      accountId: identity?.accountId || record.brain?.accountId || 'default',
      cwd: identity?.cwd || record.brain?.cwd || null,
      live: Array.isArray(tasks) ? tasks : null,
    };
  }
  /** The owner's Stop of one background task of the session's brain (the SDK's stopTask). → { ok } or { ok: false, status, code, error }. */
  async function stopBackgroundTask(sessionId, taskId) {
    const live = sessions.get(String(sessionId || ''));
    if (!live) return { ok: false, status: 404, code: 'SESSION_NOT_FOUND', error: `Unknown assistant session ${sessionId}` };
    if (typeof live.brain?.stopTask !== 'function') return { ok: false, status: 409, code: 'NO_PROCESS', error: 'Nothing of this conversation runs now: the task has already ended.' };
    try {
      const out = await live.brain.stopTask(String(taskId));
      return out && out.ok === false ? { status: 409, code: 'STOP_FAILED', ...out } : { ok: true };
    } catch (error) {
      return { ok: false, status: 409, code: 'STOP_FAILED', error: error?.message || String(error) };
    }
  }
  /** `next`: a limitNotice() value. True when the session's notice changed (and the sockets heard). */
  function setLimit(live, next, { remember = true } = {}) {
    if (next === undefined) return false;
    const key = providerBinding(live.record);
    live.record.accountLimits ||= {};
    if (remember) {
      const previous = live.record.accountLimits[key];
      if (next?.status === 'rejected') live.record.accountLimits[key] = { ...next };
      else delete live.record.accountLimits[key];
      if (JSON.stringify(previous) !== JSON.stringify(live.record.accountLimits[key])) touch(live);
    }
    if (limitKey(next) === limitKey(live.limit)) return false;
    live.limit = next ? { ...next, provider: live.brainProvider || live.record.brain?.provider || null, at: iso(now()) } : null;
    sendLimit(live);
    return true;
  }
  function scheduleUsage(sessionId) {
    if (!usage || !sessions.has(sessionId)) return;
    if (usageTimers.has(sessionId)) return;
    const wait = Math.max(0, 250 - (Date.now() - (usageSentAt.get(sessionId) || 0)));
    const timer = setTimeout(() => { usageTimers.delete(sessionId); sendUsage(sessions.get(sessionId)); }, wait);
    timer.unref?.();
    usageTimers.set(sessionId, timer);
  }
  /** The meter's state onto the session record. `force`: rows were just settled, so the record is written at once. */
  function saveMeter(live, { force = false } = {}) {
    if (!live.brainMeter || !live.brainMeterProvider) return;
    const state = metered('meter-state', () => live.brainMeter.state());
    if (!state) return;
    live.record.usageState ||= {};
    const key = live.brainMeterProvider === 'claude-code' ? 'claude' : live.brainMeterProvider;
    live.record.usageState[key] = state;
    // A kill between the ledger append and the debounced write would count those rows again.
    persist({ force });
  }
  function startMeter(live, provider) {
    if (!usage) return;
    live.brainMeter = null;
    live.turnTasks.length = 0;
    metered('meter-start', () => {
      const state = live.record.providerSessionId ? live.record.usageState?.[provider === 'claude-code' ? 'claude' : provider] : null;
      if (provider === 'claude-code') {
        const meter = meters['claude-code']({ state });
        if (!state && live.record.providerSessionId && live.record.turns) meter.expectHistory();
        live.brainMeter = meter;
      } else if (provider === 'opencode') {
        const meter = meters.opencode({ state });
        meter.setRoot(live.record.providerSessionId || null);
        live.brainMeter = meter;
      } // Codex needs the thread id first.
    });
    live.brainMeterProvider = provider;
    saveMeter(live);
  }
  /**
   * The brain resumed into another provider session. Claude's counters there
   * are not the ones this meter differenced: it starts over and treats the
   * first result as one with history (partial, never a huge false delta).
   * OpenCode keeps its per-session totals and takes the new session as its root.
   */
  function resetMeterIdentity(live, providerSessionId) {
    metered('resume', () => {
      if (live.brainMeterProvider === 'claude-code') { live.brainMeter?.reset(); live.brainMeter?.expectHistory(); }
      else if (live.brainMeterProvider === 'opencode') live.brainMeter?.setRoot(providerSessionId);
      // No brain yet: the saved Claude baseline must not be restored for the new session.
      if (!live.brainMeter && live.record.usageState) delete live.record.usageState.claude;
      usage?.clearPending?.(live.record.id, 'brain');
    });
    saveMeter(live);
  }
  /** The Codex brain's new rollout usage, settled. Never throws. */
  function pollCodex(live, { force = false } = {}) {
    if (!usage || live.brainProvider !== 'codex') return;
    metered('codex-poll', () => {
      const threadId = live.brain?.identity?.()?.providerThreadId || live.record.providerThreadId;
      if (!threadId) return;
      if (!live.brainMeter || live.brainMeterProvider !== 'codex' || live.codexMeterThreadId !== threadId) {
        const account = live.record.brain?.accountId || 'default';
        let home = null;
        try { home = codexHomeForAccount?.(account) || null; } catch {}
        if (!home) {
          const registry = readJson(resolve(dataDir, 'codex-accounts.json'), {});
          home = registry.accounts?.find((row) => row.id === account)?.home || null;
        }
        const state = live.record.usageState?.codexThreadId === threadId ? live.record.usageState?.codex : null;
        const sinceMs = !state && live.record.turns > 1 ? live.turnStartedMs || now() : Date.parse(live.record.createdAt) || 0;
        // A response whose prompt is over its model's long-context size is priced whole at the long rates.
        const longPromptTokens = (model) => { try { return pricing?.codexPrice?.(model || live.record.brain?.model)?.long?.size || 0; } catch { return 0; } };
        live.brainMeter = meters.codex({ codexHome: home || undefined, threadId, sinceMs, state, longPromptTokens });
        live.brainMeterProvider = 'codex';
        live.codexMeterThreadId = threadId;
        live.record.usageState ||= {};
        live.record.usageState.codexThreadId = threadId;
      }
      if (!force && Date.now() - (live.codexPolledAt || 0) < 2000) return;
      live.codexPolledAt = Date.now();
      const rows = live.brainMeter.poll();
      const taskId = rows.length ? currentTask(live.record.id) || ensureTaskId(live.record.id) : null;
      // The long-context tier follows the brain's configured id ("<id>[extended]"); a rollout names the plain model.
      const info = brainCapabilities(live.record) || {};
      const extended = /\[extended\]$/.test(String(live.record.brain?.model || info.id || ''));
      for (const row of rows) {
        const model = row.model || live.record.brain?.model || null;
        const price = (() => { try { return pricing?.codexPrice?.(model) || codexBrainPrice(live); } catch { return codexBrainPrice(live); } })();
        // row.usage is the provider's own keys (input includes cached): what the list price is per.
        // row.long: these responses' prompts were over the long-context size (priced whole at the long rates).
        const costUsd = price ? codexUsageCostUsd(row.usage, price, { contextWindow: extended ? info.contextWindow || null : null, long: row.long ?? null }) : null;
        usage.settle({ sessionId: live.record.id, taskId, scope: 'brain', runId: null, turn: live.record.turns, provider: 'codex', model, part: row.part, tokens: row.tokens, costUsd, costBasis: costUsd === null ? 'unpriced' : 'estimated', fidelity: row.fidelity, reason: row.reason, source: row.source });
      }
      saveMeter(live, { force: rows.length > 0 });
    });
  }
  function openCodeEvent(live, type, event) {
    if (!usage || live.brainMeterProvider !== 'opencode' || !live.brainMeter) return;
    metered('opencode-event', () => {
      if (!live.brainMeter.onEvent(type, event)) return;
      usage.setPending(live.record.id, 'brain', { taskId: currentTask(live.record.id), scope: 'brain', provider: 'opencode', model: live.record.brain?.model, tokens: live.brainMeter.live().tokens });
      saveMeter(live);
    });
  }
  /** An OpenCode turn's tokens, settled once its stored messages were read back. Never rejects. */
  async function finishOpenCode(live, meter, taskId, turn) {
    let reconciled = false;
    // A serve that never answers must not hold the next turn: past the limit the turn is settled as
    // not reconciled. What a late answer still adds to the meter is above the mark taken below, so
    // the next finish books it once.
    let timer = null;
    const expired = new Promise((done) => { timer = setTimeout(() => done(false), settings.openCodeReconcileMs); timer.unref?.(); });
    try { reconciled = await Promise.race([expired, Promise.resolve().then(() => live.brain?.reconcileUsage?.(meter)).then((ok) => ok === true)]); } catch {}
    clearTimeout(timer);
    metered('opencode-finish', () => {
      const delta = meter.markTurn();
      const parts = ['main', 'subagents'].filter((part) => totalTokens(delta[part]) > 0);
      if (!parts.length && delta.costUsd > 0) parts.push('main');
      // The turn's cost is one number: it rides on the first row, null on the other.
      parts.forEach((part, index) => {
        usage.settle({ sessionId: live.record.id, taskId, scope: 'brain', runId: null, turn, provider: 'opencode', model: live.record.brain?.model, part, tokens: delta[part], costUsd: index === 0 ? delta.costUsd : null, costBasis: 'reported', fidelity: reconciled ? 'exact' : 'partial', reason: reconciled ? null : 'opencode-not-reconciled', source: 'opencode-messages' });
      });
    });
    metered('opencode-finish', () => usage.clearPending(live.record.id, 'brain'));
    if (live.brainMeter === meter) saveMeter(live, { force: true });
    scheduleUsage(live.record.id);
  }
  /** One finish at a time: a second turn end waits for the first, and so does the next turn (runTurn). */
  function queueOpenCodeFinish(live, taskId, turn) {
    const meter = live.brainMeter;
    if (!usage || !meter || live.brainMeterProvider !== 'opencode') return;
    const chain = (live.openCodeFinalizing || Promise.resolve())
      .then(() => finishOpenCode(live, meter, taskId, turn))
      .catch((error) => usageError('opencode-finish', error))
      .then(() => { if (live.openCodeFinalizing === chain) live.openCodeFinalizing = null; });
    live.openCodeFinalizing = chain;
  }
  /**
   * One Claude row into the ledger. The CLI reports what a counted call cost. An estimate row (a
   * call cut off by an interrupt, which the CLI never counts) has no reported cost: it is priced
   * at list price and joins the brain's spend, so the caps see it too.
   */
  function settleClaudeRow(live, taskId, row, settled = null) {
    const id = live.record.id;
    const estimate = row.source === CLAUDE_ESTIMATE_SOURCE;
    const costUsd = estimate ? claudeTokensCostUsd(row.model, row.tokens) : row.costUsd;
    usage.settle({
      sessionId: id, taskId, scope: 'brain', runId: null, turn: live.record.turns, provider: 'claude-code', model: row.model, part: row.part, tokens: row.tokens,
      costUsd, costBasis: estimate ? (costUsd === null ? 'unpriced' : 'estimated') : 'reported',
      fidelity: row.fidelity || settled?.fidelity, reason: row.reason ?? settled?.reason ?? null, source: row.source || settled?.source,
    });
    if (estimate && costUsd > 0) {
      addBrainCost(live, costUsd, 'claude-code');
      try { dispatcher?.checkSession?.(id); } catch {}
      sendCost(live);
    }
  }
  /** The Claude brain's own SDK messages: a result settles the task at the front of the FIFO, the rest is pending. */
  function claudeUsageEvent(live, event) {
    const id = live.record.id;
    metered('claude-meter', () => {
      const { settled, pendingChanged } = live.brainMeter.onEvent(event);
      const taskId = live.turnTasks[0] || currentTask(id) || ensureTaskId(id);
      if (settled) for (const row of settled.rows) settleClaudeRow(live, taskId, row, settled);
      if (pendingChanged) usage.setPending(id, 'brain', { taskId, scope: 'brain', provider: 'claude-code', model: live.record.brain?.model, tokens: live.brainMeter.pending().tokens });
      if (settled) saveMeter(live, { force: true });
    });
    // That turn has its result: the next queued prompt's task is in flight now.
    if (event.type === 'result') live.turnTasks.shift();
  }
  /**
   * The Claude brain's turn ended without a result that counts what the stream showed (an
   * interrupt, a dead process, the brain going away): those calls were spent, so the live
   * estimate is booked instead of dropped. A result that still arrives takes them off its delta.
   */
  function settleClaudeEstimate(live, reason) {
    if (!usage || live.brainMeterProvider !== 'claude-code' || !live.brainMeter) return;
    const id = live.record.id;
    metered('claude-meter', () => {
      const rows = typeof live.brainMeter.settlePending === 'function' ? live.brainMeter.settlePending({ reason }) : (live.brainMeter.clearPending?.(), []);
      const taskId = rows.length ? live.turnTasks[0] || currentTask(id) || ensureTaskId(id) : null;
      for (const row of rows) settleClaudeRow(live, taskId, row);
      usage.clearPending?.(id, 'brain');
      if (rows.length) saveMeter(live, { force: true });
    });
  }
  function brainMessage(event) {
    return event?.type === 'assistant' && !event.error && !event.parent_tool_use_id && !event.message?.parent_tool_use_id &&
      (!event.message?.role || event.message.role === 'assistant');
  }
  function formsEnabled(live) { return config.uiForms !== false && !isPhoneSession(live); }

  function offerDigest(sessionId, messageId, value) {
    return createHash('sha256').update(JSON.stringify([sessionId, messageId, value])).digest('hex').slice(0, 24);
  }
  // One reader reconstructs the exact offers the hosts saw from server-stamped messages
  // and receipts. Unstamped historical/provider text can never acquire action authority.
  function restoreOffers(live) {
    if (live.uiForms) return;
    live.uiForms = new Map();
    live.uiTurnForms = new Map(); // provider message + envelope digest → issued instance ID
    live.followup = null;
    const retired = new Set();
    for (const { packet } of readTranscript(live.record.id, Infinity)) {
      const ev = packet?.event;
      if (ev?.type === 'synabun.ui_action') {
        live.lastUiAction = ev;
        retired.add(ev.surfaceId);
        live.uiForms.delete(ev.surfaceId);
      }
      if (['synabun.user_prompt', 'synabun.ui_action', 'synabun.continuation'].includes(ev?.type)) {
        live.followup = null;
        live.uiTurnForms.clear();
        for (const [id, surface] of live.uiForms) {
          if (surface.presentation === 'ask') { retired.add(id); live.uiForms.delete(id); }
        }
      }
      if (packet?.type === 'assistant:ui_settled') {
        retired.add(packet.surfaceId);
        live.uiForms.delete(packet.surfaceId);
        if (live.followup?.id === packet.surfaceId) live.followup = null;
      }
      if (!brainMessage(ev)) continue;
      if (typeof ev.followupId === 'string' && ev.followupId.startsWith(`fu-${live.record.turns}-`)) {
        const set = splitFollowups(assistantMessageText(ev.message)).block;
        if (set) live.followup = { id: ev.followupId, set };
      }
      if (!formsEnabled(live) || !Array.isArray(ev.uiSurfaces) || !ev.uiSurfaces.length) continue;
      const blocks = splitUiBlocks(assistantMessageText(ev.message)).blocks;
      const offers = new Map();
      for (const block of blocks) block.surfaces.forEach((surface, i) => {
        offers.set(surface.surfaceId, { surface, envelope: block.envelopes[i] });
      });
      for (const stamp of ev.uiSurfaces) {
        if (typeof stamp?.surfaceId !== 'string' || !/^ui-[0-9]+-[0-9a-f]{24}$/.test(stamp.surfaceId) ||
          (stamp.state !== undefined && stamp.state !== 'stale')) continue;
        const offer = offers.get(stamp.declaredId);
        if (!offer) continue;
        if (stamp.state === 'stale') retired.add(stamp.surfaceId);
        if (!retired.has(stamp.surfaceId)) live.uiForms.set(stamp.surfaceId, offer.surface);
        if (stamp.surfaceId.startsWith(`ui-${live.record.turns}-`)) {
          const key = offerDigest(live.record.id, ev.uuid || ev.message?.id || '', offer.envelope);
          live.uiTurnForms.set(key, stamp.surfaceId);
        }
      }
    }
  }
  function currentFollowup(live) { restoreOffers(live); return live.followup; }
  function settleStale(live, surfaceId) {
    const at = iso(now());
    const packet = { type: 'assistant:ui_settled', surfaceId, state: 'stale', at };
    appendTranscript(live.record.id, { at, packet }, { required: true });
    live.uiForms.delete(surfaceId);
    if (live.followup?.id === surfaceId) live.followup = null;
    sendToSockets(live, packet);
  }
  function expireAsks(live, { followups = true } = {}) {
    restoreOffers(live);
    if (followups && live.followup) settleStale(live, live.followup.id);
    for (const [id, surface] of live.uiForms) if (surface.presentation === 'ask') settleStale(live, id);
  }
  function noteUiError(live, error) {
    live.lastUiError = { ...error, turnSeq: live.record.turns };
    log('assistant:ui-validation', `${live.record.id} ${live.record.brain.provider}/${live.record.brain.model || 'default'} ${error.code} at ${error.path}`);
  }
  function stampOffers(live, incoming) {
    const event = { ...incoming };
    delete event.followupId;
    delete event.uiSurfaces;
    if (!brainMessage(event)) return event;
    const text = assistantMessageText(event.message);
    const set = splitFollowups(text).block;
    const blocks = formsEnabled(live) ? splitUiBlocks(text).blocks : [];
    if (!set && !blocks.length) return event;
    restoreOffers(live);
    const messageId = event.uuid || event.message?.id || '';
    const stamped = [];
    let lastAskAt = -1;
    for (const block of blocks) {
      if (block.error) { noteUiError(live, block.error); continue; }
      const entries = block.surfaces.map((surface, i) => ({ key: offerDigest(live.record.id, messageId, block.envelopes[i]), surface }));
      if (live.uiTurnForms.size + entries.filter(({ key }) => !live.uiTurnForms.has(key)).length > UI_LIMITS.perTurn) {
        noteUiError(live, { code: 'LIMIT_EXCEEDED', path: '/createSurface', message: 'At most three forms per turn.' });
        continue;
      }
      for (const { key, surface } of entries) {
        let id = live.uiTurnForms.get(key);
        if (!id) {
          // A CLI wakeup may repeat a provider message ID without advancing record.turns.
          // Every new issuance gets a fresh ID so an old click can never match it.
          id = `ui-${live.record.turns}-${randomBytes(12).toString('hex')}`;
          if (surface.presentation === 'ask') expireAsks(live);
          if (live.uiForms.size >= 12) {
            const oldestStatus = [...live.uiForms].find(([, form]) => form.presentation === 'status');
            settleStale(live, oldestStatus?.[0] || live.uiForms.keys().next().value);
          }
          live.uiForms.set(id, surface);
          live.uiTurnForms.set(key, id);
        }
        if (surface.presentation === 'ask') lastAskAt = block.start;
        stamped.push({ surfaceId: id, declaredId: surface.surfaceId });
      }
    }
    if (set) {
      let followupAt = Infinity;
      if (lastAskAt >= 0) {
        const fences = scanUiFences(text.replace(/\r\n?/g, '\n'));
        followupAt = (fences.findLast(f => f.lang === 'synabun-followups') || fences.at(-1)).start;
      }
      if (followupAt > lastAskAt) {
        expireAsks(live, { followups: false });
        event.followupId = `fu-${live.record.turns}-${offerDigest(live.record.id, messageId || randomUUID(), set)}`;
        live.followup = { id: event.followupId, set };
      }
    }
    if (stamped.length) event.uiSurfaces = stamped.map(stamp => live.uiForms.has(stamp.surfaceId) ? stamp : { ...stamp, state: 'stale' });
    return event;
  }
  function uiReattach(live) {
    restoreOffers(live);
    return { openUiSurfaceIds: [...live.uiForms.keys()], ...(live.lastUiAction && { lastUiAction: live.lastUiAction }) };
  }
  function onBrainPacket(live, packet) {
    if (!packet || typeof packet !== 'object') return;
    // Stop has two independent signals on Codex and OpenCode. Once the first ends the
    // interrupted turn, consume its trailing events here, before they reach the next prompt.
    const interrupted = live.brokerInterrupted;
    if (interrupted) {
      if (packet.type === 'aborted') interrupted.ack = true;
      if (packet.type === 'done') interrupted.done = true;
      if (interrupted.ack && interrupted.done) interrupted.resolve();
      if (!live.running) return;
    }
    // What a brain says reaches sockets, the transcript and observers only scrubbed of SynaBun's run secrets: its own
    // launch credential or a worker's terminal token an agent printed (lib/terminal-token-redaction.js).
    packet = redactTerminalSecrets(packet);
    const id = live.record.id;
    // A shell command of the brain's tool call changed (OpenCode): a view for the panels that are open, nothing else.
    if (packet.type === 'assistant:shell') { sendShell(live, packet.shell); return; }
    // The brain's list was replaced (another provider conversation): every open panel gets the list it has now.
    if (packet.type === 'assistant:shells') { sendShells(live); return; }
    if (packet.type === 'event') {
      let event = packet.event || {};
      if (event.type === 'assistant') {
        event = stampOffers(live, event);
        packet = { ...packet, event };
      }
      // The usage limit comes with every response: the session keeps its state and says so when
      // it changes (assistant:limit). The event itself goes to no socket, buffer or observer.
      if (event.type === 'rate_limit_event') { setLimit(live, limitNotice(event.rate_limit_info, now())); return; }
      if (usage && live.brainProvider === 'claude-code' && live.brainMeterProvider === 'claude-code' && live.brainMeter && ['assistant', 'stream_event', 'result'].includes(event.type) && !event.brain) claudeUsageEvent(live, event);
      if (event.type === 'assistant' && live.gate && gateIsReactive(live)) reactiveGate(live, event);
      if (event.type === 'system' && event.subtype === 'init') {
        if (event.session_id && live.brainProvider === 'claude-code') live.record.providerSessionId = event.session_id;
        if (live.brainProvider === 'claude-code') applyRouteAvailability(live, claudeRouteAvailability(event));
        touch(live);
      }
      if (event.type === 'system' && event.subtype === 'compact_boundary') continuity.compacted(live.record);
      // OpenCode (after start and before each turn) and Codex (MCP startup) report their servers.
      if (event.type === 'system' && event.subtype === 'mcp_status' && live.brainProvider !== 'claude-code') applyRouteAvailability(live, mcpStatusRouteAvailability(event.servers));
      if (event.type === 'result') {
        const cost = Number(event.total_cost_usd);
        if (Number.isFinite(cost) && cost > 0) {
          // Brains report a running total; a smaller value means the provider
          // session restarted (resume, brain switch), so it counts in full.
          const last = Number(live.record.lastReportedCost) || 0;
          const delta = cost >= last ? cost - last : cost;
          addBrainCost(live, delta, live.brainProvider || live.record.brain?.provider || null);
          live.record.lastReportedCost = cost;
          live.record.costBasis = event.cost_basis || 'reported';
          // The brain's spend counts toward the session budget: warn, or stop the session's runs.
          try { dispatcher?.checkSession?.(id); } catch {}
          sendCost(live);
        }
        // The Claude CLI's own cap stopped the brain: its process cannot run another turn.
        if (event.subtype === 'error_max_budget_usd' && live.brainProvider === 'claude-code') live.brainCapHit = true;
        if (live.planTurn) live.planText = planTurnText(event);
        // The reply the user's next message answers (context for the learning loop; a subagent's result is not it).
        // The follow-ups block is the panel's buttons, not words of the reply.
        if (typeof event.result === 'string' && event.result.trim() && !event.parent_tool_use_id) live.lastReply = clip(stripUiBlocks(stripFollowups(event.result)), 600);
        touch(live);
      }
      if (TRANSCRIPT_EVENT_TYPES.has(event.type) && !(event.type === 'system' && event.subtype !== 'init')) {
        const saved = appendTranscript(id, { at: iso(now()), packet });
        if (!saved && event.uiSurfaces?.length && event.type === 'assistant') {
          // Keep the prose visible if disk is full. An offer needs a journal entry
          // before any client may submit it or display its controls as actionable.
          for (const { surfaceId } of event.uiSurfaces) live.uiForms.delete(surfaceId);
          delete event.uiSurfaces;
          log('assistant:ui-journal', `${id}: the dispatch form could not be saved`);
        }
      }
    }
    // A remote session's computer tool asking for permission: the turn's one request, never a generic card.
    if (packet.type === 'control_request' && computerControlRequest(live, packet)) return;
    if (packet.type === 'control_cancelled' && live.computerAsk) {
      const rid = String(packet.request_id);
      const ask = live.computerAsk;
      // A call that waited on the open request went away: it was never a card of its own.
      if (ask.followers.includes(rid)) { ask.followers = ask.followers.filter((id) => id !== rid); return; }
      // The brain withdrew the request itself (its turn was interrupted): nothing was approved.
      if (ask.requestId === rid) {
        live.computerAsk = null;
        for (const id of ask.followers) { try { live.brain?.respondControl?.(id, { behavior: 'deny', message: sayMachine(COMPUTER_CLOSED_NOTE) }); } catch {} }
      }
    }
    if (packet.type === 'control_request') {
      live.pendingControls.set(String(packet.request_id), packet);
      live.record.status = 'awaiting';
      armControlTimeout(live, packet);
      // A question the brain asks with its own tool joins the request's brief.
      try { clarifier?.onNativeQuestion?.(id, { requestId: String(packet.request_id), request: packet.request || {}, cycle: live.promptCycle, prompt: live.lastPrompt }); } catch {}
    }
    if (packet.type === 'control_cancelled') {
      live.pendingControls.delete(String(packet.request_id));
      clearControlTimer(live, String(packet.request_id));
      try { clarifier?.onNativeSettled?.(id, String(packet.request_id), 'cancelled'); } catch {}
    }
    const modeEvent = packet.type === 'mode_changed' ? packet : (packet.type === 'event' && packet.event?.type === 'mode_changed' ? packet.event : null);
    if (modeEvent && (modeEvent.mode || typeof modeEvent.planMode === 'boolean')) {
      const wasPlanning = isPlanningLive(live);
      const before = live.record.brain;
      const reported = { ...live.record.brain, ...brainModeUpdate(live.record.brain, modeEvent.mode, modeEvent.planMode, { fromBrain: true }) };
      // A remote session's level holds here too: a brain that left what it allows is put back.
      live.record.brain = clampModeWrite(live, reported, { fromBrain: true });
      if (live.record.brain.permissionMode !== reported.permissionMode || (live.record.brain.planMode === true) !== (reported.planMode === true)) {
        Promise.resolve(live.brain?.setPermissionMode?.(live.record.brain.permissionMode, { planMode: live.record.brain.planMode === true })).catch(() => {});
      }
      // The plan left mid-turn without passing the approval (answerControl clears
      // it there): the plan turn skipped routing, so the work it continues into
      // is routed first, like any other.
      if (wasPlanning && !isPlanningLive(live)) live.gate?.startTurn({ carry: true });
      touch(live);
      // Every other open host follows (this socket already has the packet).
      if (before.permissionMode !== live.record.brain.permissionMode || (before.planMode === true) !== (live.record.brain.planMode === true)) broadcast('assistant:session-updated', live);
    }
    // The CLI began a turn on its own (a background agent finished, a wakeup fired).
    if (packet.type === 'turn_started' && !live.running) {
      continuity.engine.turnStarted(id);
      expireAsks(live);
      live.uiTurnForms.clear();
      // A turn the CLI started itself is a new turn for the route gate too.
      const priorGate = live.gate?.snapshot();
      live.gate?.startTurn({ open: priorGate?.state === 'open' && priorGate.taskId === live.record.taskId, taskId: live.record.taskId, cli: true });
      live.brokerLaunch = Symbol();
      live.running = true;
      beginComputerTurn(live);
      if (usage) {
        // Its tokens go to the latest human task; its own result takes it off the FIFO again.
        live.turnTaskId ||= live.record.taskId || ensureTaskId(id);
        if (live.brainProvider === 'claude-code' && live.turnTaskId && !live.turnTasks.length) live.turnTasks.push(live.turnTaskId);
        scheduleUsage(id);
      }
      live.record.status = 'running';
      live.record.lastActiveAt = iso(now());
      if (live.disposeTimer) { clearTimeout(live.disposeTimer); live.disposeTimer = null; }
      touch(live);
    }
    let plan = '';
    let planGen = 0;
    if (packet.type === 'done' || packet.type === 'aborted' || packet.type === 'error') {
      if (packet.type !== 'error' || !live.brain?.isBusy?.()) {
        // The turn's tokens (none of this throws): Codex is polled once, here.
        if (live.brainProvider === 'codex') pollCodex(live, { force: true });
        if (live.brainProvider === 'opencode') queueOpenCodeFinish(live, currentTask(id), live.record.turns);
        // Claude: a turn that ended normally has its result (a background sub-agent still streaming is
        // settled by the next one). An aborted or dead turn may never get one: its estimate is booked.
        if (live.brainProvider === 'claude-code') {
          if (packet.type === 'done') metered('claude-meter', () => { if (live.brainMeter?.clearPending?.()) usage?.clearPending?.(id, 'brain'); });
          else settleClaudeEstimate(live, 'interrupted');
        }
        live.running = false;
        endBrokerTurn(live);
        // A new turn counts its own failed Stops (stopTurn: "Stop anyway" from the second one on).
        live.stopFailures = 0;
        // A remote session's computer use ends with its turn (the approval and the live grant); a
        // prompt the CLI still holds starts its own turn, unapproved.
        endComputerTurn(live, packet.type === 'aborted' ? 'stopped' : 'turn_ended');
        if (live.brainProvider === 'claude-code' && live.brain?.isBusy?.()) beginComputerTurn(live);
        // A Claude prompt sent mid-turn is still queued in the CLI: its task is the turn in flight now.
        if (live.brainProvider !== 'claude-code' || !live.brain?.isBusy?.()) live.turnTasks.length = 0;
        live.turnTaskId = live.turnTasks[0] || null;
        live.record.status = 'idle';
        // A plan the desktop approved ran in this turn; the next one is read-only again.
        live.planApprovedByDesktop = false;
        // A Codex / OpenCode plan turn that ended with its plan: the card follows the `done`.
        if (packet.type === 'done' && !(Number(packet.code) > 0) && live.planTurn && isPlanningLive(live)) { plan = live.planText; planGen = live.planTurnGen; }
        live.planTurn = false;
        live.planText = '';
        // The brain's cards close with its turn. The runtime's plan card, open while
        // a compact, a Stop or an idle error ends one, stays answerable and timed.
        const keep = live.planCard?.requestId || null;
        settleNativeQuestions(live, 'turn_ended', keep);
        for (const rid of [...live.pendingControls.keys()]) if (rid !== keep) live.pendingControls.delete(rid);
        clearControlTimers(live, keep);
        if (keep) live.record.status = 'awaiting';
        touch(live);
        scheduleUsage(id);
        onTurnFinished(live);
      }
    }
    sendToSockets(live, packet);
    // After the packet: the turn's trace moves under the reply the panel has just closed.
    if ((packet.type === 'done' || packet.type === 'aborted' || packet.type === 'error') && !live.running) finishUserContextTurn(live, packet.type);
    if (plan) offerPlanCard(live, plan, planGen);
  }
  /** The oldest human turn still open ended: its trace moves under the reply and learning starts, off the reply path. */
  function finishUserContextTurn(live, outcome) {
    const handle = live.ucTurns.shift();
    if (!handle || !userContext) return;
    try { userContext.endTurn(live.record, handle, { outcome }); } catch (error) { log('assistant:user-context', error?.message || String(error)); }
  }
  /** One turn's user-context trace: to the panel and into the journal, a full snapshot each time (the panel upserts by traceId). */
  function emitAutomation(live, event) {
    if (!event || sessions.get(live.record.id) !== live) return;
    const packet = { type: 'event', event };
    sendToSockets(live, packet);
    appendTranscript(live.record.id, { at: iso(now()), packet });
  }
  /** The cards of a session left unanswered right now: the runtime's plan card, route cards, clarify cards. */
  function openCards(live) {
    const out = [];
    const title = (card) => clip(card?.request?.title || card?.request?.summary || card?.request?.route?.summary || card?.request?.questions?.[0]?.question || '', 80);
    if (live.planCard?.requestId) out.push({ id: String(live.planCard.requestId), kind: 'plan', title: clip(String(live.planCard.plan || '').split('\n')[0], 80) });
    try { for (const card of router?.pendingCards?.(live.record.id) || []) if (card?.request_id) out.push({ id: String(card.request_id), kind: 'route', title: title(card) }); } catch {}
    try { for (const card of clarifier?.pendingCards?.(live.record.id) || []) if (card?.request_id) out.push({ id: String(card.request_id), kind: 'question', title: title(card) }); } catch {}
    for (const card of routeChangeCards(live.record.id)) if (card?.request_id) out.push({ id: String(card.request_id), kind: 'route_change', title: clip(`Change the saved ${card.request?.taskClassLabel || card.request?.taskClass || ''} route`, 80) });
    return out;
  }
  /** Saved-route change proposals (assistant-route-proposals.js): the instance, when the server has one. */
  function routeChangeProposals() {
    try { return (typeof routeChanges === 'function' ? routeChanges() : routeChanges) || null; } catch { return null; }
  }
  /** The open route-change cards of a session, as the panel replays them (they live in the proposals, not the brain). */
  function routeChangeCards(id) {
    try { return routeChangeProposals()?.pendingCards?.(String(id)) || []; } catch { return []; }
  }
  /**
   * Codex and OpenCode end a plan turn with the plan instead of asking for
   * approval the way Claude's ExitPlanMode does: the runtime asks, with the same
   * "Plan ready" card (answerControl → answerPlanCard). It is the work
   * scheduler's hold (the mailbox and continuations wait, like behind a pending
   * Claude card), is declined after the question timeout, and a new prompt
   * replaces it. `gen`: the plan turn's generation. A newer prompt, a Stop or
   * the session closing since then means its plan is not the one to approve:
   * no card.
   */
  function offerPlanCard(live, plan, gen) {
    if (gen !== live.gen || live.record.status === 'ended') { log('assistant:plan', `${live.record.id}: no plan card (a newer prompt or a Stop came after the plan turn)`); return; }
    const requestId = `plan-${randomUUID()}`;
    const packet = { type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', kind: 'plan', tool_name: 'ExitPlanMode', input: { plan } } };
    holdWork(live, { requestId, plan });
    live.pendingControls.set(requestId, packet);
    live.record.status = 'awaiting';
    armControlTimeout(live, packet);
    touch(live);
    sendToSockets(live, packet);
  }
  /** A plan card closed unanswered: an answer still on its way is refused (answerControl). */
  function rememberClosedPlanCard(live, requestId, reason) {
    live.closedPlanCards.set(requestId, reason);
    while (live.closedPlanCards.size > 20) live.closedPlanCards.delete(live.closedPlanCards.keys().next().value);
  }
  /** The runtime's plan card closes unanswered (a new prompt, a Stop, the brain gone); plan mode stays on. */
  function closePlanCard(live, reason) {
    const card = live.planCard;
    if (!card || !releaseHold(live, card.requestId)) return;
    live.pendingControls.delete(card.requestId);
    clearControlTimer(live, card.requestId);
    rememberClosedPlanCard(live, card.requestId, reason);
    if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
    sendToSockets(live, { type: 'control_cancelled', request_id: card.requestId, reason });
  }
  /**
   * The user approved the plan: plan mode ends here, on the approval itself —
   * the record (persisted, so a reload and History show it off), every open host
   * (broadcast), the plan gate and policy, and the dispatch refusal — not when
   * the brain reports it later. "Auto-accept edits" on the card sets the approval
   * mode the work runs in. A remote session's level can keep plan mode on
   * (read-only). Leaving plan mid-turn resets the route gate: the approved work
   * is routed first, like any other.
   */
  function approvePlan(live, decision = null) {
    const wasPlanning = isPlanningLive(live);
    const mode = decision === 'acceptEdits' || decision === 'auto' ? (live.record.brain.provider === 'claude-code' ? 'acceptEdits' : 'auto') : null;
    if (!wasPlanning && !mode) return false;
    // A plain approval changes the plan flag only (a remote session keeps the approval mode it asked for).
    live.record.brain = clampModeWrite(live, { ...live.record.brain, ...(mode ? { permissionMode: mode } : {}), planMode: false }, { fromBrain: !mode });
    touch(live);
    if (isPlanningLive(live)) return false;
    if (wasPlanning) live.gate?.startTurn({ carry: true });
    log('assistant:plan', `${live.record.id}: plan approved; plan mode off (${live.record.brain.permissionMode})`);
    const status = { type: 'event', event: { type: 'system', subtype: 'status', text: 'Plan approved: plan mode is off.' } };
    sendToSockets(live, status);
    appendTranscript(live.record.id, { at: iso(now()), packet: status });
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'plan_approved' });
    broadcast('assistant:session-updated', live);
    return true;
  }
  /**
   * The runtime's own plan card answered (its hold released). Approved: plan
   * mode off, then the implementation turn is queued as the scheduler's 'plan'
   * work: the next turn. "Keep planning" with a note: the brain revises the plan
   * in a 'plan' turn too (plan mode stays on). Without one nothing runs.
   */
  function answerPlanCard(live, card, response = {}, { superseded = false } = {}) {
    releaseHold(live, card.requestId);
    if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
    if (response.behavior === 'allow') {
      approvePlan(live, response.planDecision || null);
      if (!isPlanningLive(live)) queueWork(live, { kind: 'plan', options: { text: `[SynaBun] The user approved your plan and plan mode is off. Carry it out now, from where the conversation left off.${router ? ' Route the work first, like any task.' : ''}`, permissionMode: live.record.brain.permissionMode } });
      return;
    }
    const note = String(response.message || '').trim();
    // `superseded`: the card closed because the user wrote something else (a remote channel); their message is the feedback.
    if (note && note !== KEEP_PLANNING_DEFAULT && superseded !== true) {
      queueWork(live, { kind: 'plan', revise: true, options: { text: `[SynaBun] The user did not approve the plan yet. Revise it with their feedback (plan mode stays on):\n\n${note}`, offerPlan: true } });
      return;
    }
    const status = { type: 'event', event: { type: 'system', subtype: 'status', text: 'Plan mode stays on: tell the assistant what to change.' } };
    sendToSockets(live, status);
    appendTranscript(live.record.id, { at: iso(now()), packet: status });
    // The panel went "working" when it answered: nothing runs.
    if (!sessionBusy(live)) sendToSockets(live, { type: 'reattach_result', ok: true, sessionId: live.record.id, running: false });
  }
  /**
   * Approval and question cards are bounded: unanswered after the timeout, the
   * brain gets a decline (Codex continues with "declined"; a Claude tool is
   * denied) and the card closes as cancelled. The 2026-09-27 Codex escalation
   * card held its turn — and every worker result behind it — for 34 minutes.
   */
  function controlTimeoutMs(request = {}) {
    const tool = String(request.tool_name || request.toolName || '');
    const question = request.kind === 'question' || request.kind === 'elicitation' || tool === 'AskUserQuestion' || tool === 'ExitPlanMode';
    return question ? settings.questionTimeoutMs : settings.approvalTimeoutMs;
  }
  function armControlTimeout(live, packet) {
    const id = String(packet.request_id);
    clearControlTimer(live, id);
    const ms = controlTimeoutMs(packet.request || {});
    if (!(ms > 0)) return;
    const timer = setTimeout(() => expireControl(live, id, packet, ms), ms);
    timer.unref?.();
    live.controlTimers.set(id, timer);
  }
  function clearControlTimer(live, id) {
    const timer = live.controlTimers.get(id);
    if (timer) { clearTimeout(timer); live.controlTimers.delete(id); }
  }
  /** `keep`: a request id whose timer stays (the open plan card). */
  function clearControlTimers(live, keep = null) {
    for (const [id, timer] of live.controlTimers) {
      if (id === keep) continue;
      clearTimeout(timer);
      live.controlTimers.delete(id);
    }
  }
  /** The brain's open question cards closed unanswered (turn over, brain gone): their brief rounds close too. */
  function settleNativeQuestions(live, reason, keep = null) {
    if (!clarifier?.onNativeSettled) return;
    for (const requestId of live.pendingControls.keys()) {
      if (requestId === keep) continue;
      try { clarifier.onNativeSettled(live.record.id, requestId, reason); } catch {}
    }
  }
  function expireControl(live, id, packet, ms) {
    live.controlTimers.delete(id);
    // Answered, cancelled, or a new request reusing the id (Codex restarts ids at 0).
    if (live.pendingControls.get(id) !== packet) return;
    live.pendingControls.delete(id);
    try { clarifier?.onNativeSettled?.(live.record.id, id, 'timeout'); } catch {}
    const minutes = Math.max(1, Math.round(ms / 60_000));
    const waited = `${minutes} minute${minutes === 1 ? '' : 's'}`;
    log('assistant:control-timeout', `${live.record.id}: ${id} (${packet.request?.tool_name || packet.request?.method || 'request'}) declined after ${waited}`);
    try {
      const ask = live.computerAsk?.requestId === id ? live.computerAsk : null;
      // The turn's "control your Mac?" request: unanswered is a no for the rest of the turn.
      if (ask) settleComputerAsk(live, ask, false, { origin: 'timeout', message: `No decision within ${waited}, so computer use was not allowed for this task. Do not retry it; tell the user what you could not do.` });
      // The runtime's own plan card has no brain request behind it: plan mode just stays on.
      else if (releaseHold(live, id)) rememberClosedPlanCard(live, id, 'timeout');
      else live.brain?.respondControl?.(id, { behavior: 'deny', message: `No decision within ${waited}, so SynaBun declined this request. Continue without it, or tell the user what still needs their approval.` });
    } catch (error) { log('assistant:control-timeout-error', error?.message || String(error)); }
    sendToSockets(live, { type: 'control_cancelled', request_id: id, reason: 'timeout' });
    const status = { type: 'event', event: { type: 'system', subtype: 'status', text: `No decision within ${waited}: the request was declined.` } };
    sendToSockets(live, status);
    appendTranscript(live.record.id, { at: iso(now()), packet: status });
    if (!live.pendingControls.size && live.record.status === 'awaiting') live.record.status = live.running ? 'running' : 'idle';
    touch(live);
  }
  function onTurnFinished(live) {
    continuity.turnEnded(live.record);
    const wasMailboxTurn = live.mailboxTurn;
    if (live.mailboxTurn) { live.mailboxTurn = false; }
    // The brain just worked: a mailbox held after a turn that could not be started is tried again.
    // A mailbox turn keeps its own backoff/hold if acknowledging it failed right before it ended.
    if (!wasMailboxTurn) releaseMailboxHold(live);
    // Non-Claude brains have no Stop hook: nudge once per run when obligations remain.
    if (live.brainProvider !== 'claude-code' && live.obligations.size && !live.rememberedThisTurn) {
      for (const runId of [...live.obligations]) {
        // Stored since the run's last event (the worker, or this brain's own remember, which a
        // Codex/OpenCode brain cannot report): no reminder. dispatcher.get re-reads the run's memory.
        let stored = false;
        try { stored = !!dispatcher?.get?.(runId)?.memoryStored; } catch { stored = false; }
        if (stored) { live.obligations.delete(runId); continue; }
        if (live.nudgedRuns.has(runId)) continue;
        live.nudgedRuns.add(runId);
        enqueueMailbox(live, { kind: 'memory_due', run: dispatcher?.get?.(runId) || { runId }, text: 'No memory was stored for this completed run. Call remember (category + project + related_files + source_ref = run id) before summarizing.' });
      }
    }
    live.rememberedThisTurn = false;
    // Reactive route gate (Codex without its hook, OpenCode without its plugin):
    // the interrupted turn is followed by one system turn that tells the brain to
    // route first (or, for a browser-policy refusal, why the call was stopped), in
    // the generation the refusal happened in.
    if (live.gateNudge) {
      const nudge = live.gateNudge;
      live.gateNudge = null;
      const marker = nudge.browser ? '[SynaBun Browser]' : '[SynaBun Router]';
      queueWork(live, { kind: 'nudge', gen: nudge.gen, options: { text: `${marker} Your last tool call was stopped before it finished. ${nudge.reason}`, gateCarry: true } });
    }
    // What comes next is the scheduler's (a plan card this turn offers holds it first).
    pumpSoon(live);
    scheduleDispose(live);
  }
  function scheduleDispose(live) {
    if (live.disposeTimer) clearTimeout(live.disposeTimer);
    if (live.sockets.size || live.running) return;
    live.disposeTimer = setTimeout(() => {
      live.disposeTimer = null;
      // Pending background work re-arms this timer through the `done` of the turn
      // the CLI starts when that work reports back.
      if (live.sockets.size || sessionBusy(live) || live.brain?.hasPendingWork?.()) return;
      // A model choice waits for the user with no time limit: disposing this brain would close its card.
      if ((router?.pendingCards?.(live.record.id) || []).some((card) => BRAIN_CARD_ORIGINS.includes(card?.request?.origin))) { scheduleDispose(live); return; }
      continuity.engine.release(live.record.id);
      disposeBrain(live, 'idle').catch(() => {});
    }, settings.idleDisposeMs);
    live.disposeTimer.unref?.();
  }

  // ── work scheduler ─────────────────────────────────────────────────────────
  // One queue per session for the work the runtime starts on its own. Each kind
  // has one slot (a newer entry replaces a queued one). Work runs one at a time,
  // only while the session is free, in this order: the turn an answered plan
  // card started ('plan': the approved work, or a revision), /compact, the route
  // gate's nudge, a "do it here" continuation, then the mailbox. The open plan
  // card is the one hold: the last three wait for its answer. A compact holds
  // everything until it settles.
  //
  // Cancellation is by generation. A user Stop, closing the session and every
  // human prompt start a new one (newGeneration). Each entry, and each route
  // card's continuation still on its way from the router, carries the
  // generation it was created in and is dropped once that is stale: when it
  // would start, after every await on its way to the brain (runTurn), and when a
  // late callback arrives (routerContinue). The mailbox belongs to no turn: it is
  // never stale, and a Stop lets it go on.
  const WORK_ORDER = ['plan', 'compact', 'nudge', 'continuation'];
  const HELD_BY_PLAN_CARD = new Set(['nudge', 'continuation']);

  function workCurrent(live, entry) {
    return !!entry && (entry.gen === null || entry.gen === live.gen) && sessions.get(live.record.id) === live && live.record.status !== 'ended';
  }
  /**
   * The entry that holds the session now. One a Stop or the session closing
   * made stale holds nothing: a turn on its way drops itself at its next check
   * (its runQuery still counts as busy until then), and a compact call that
   * never returns (a disposed OpenCode serve) cannot block the session for good.
   */
  function activeWork(live) {
    return live.workActive && workCurrent(live, live.workActive) ? live.workActive : null;
  }
  /** `entry`: { kind, gen?, options? } (`gen` defaults to the current generation). */
  function queueWork(live, entry) {
    live.work.set(entry.kind, { ...entry, gen: entry.gen === undefined ? live.gen : entry.gen });
    pumpSoon(live);
  }
  function dropWork(live, ...kinds) { for (const kind of kinds) live.work.delete(kind); }
  /**
   * A human prompt ('superseded'), a user Stop ('stopped') or the session
   * closing: the queued work goes, a turn still on its way to the brain is
   * dropped at its next check, a callback for the old generation is refused,
   * and the plan card closes (an answer still on its way gets PLAN_CARD_CLOSED).
   */
  function newGeneration(live, reason) {
    live.gen += 1;
    // An interrupt acknowledgement can precede the provider's final turn event. A stopped
    // broker call must lose its grant now, and its late completion cannot end a new prompt.
    if (reason === 'stopped' && live.brokerRequest && ['opencode','codex'].includes(live.brainProvider)) {
      live.brokerInterrupted = Promise.withResolvers();
    }
    endBrokerTurn(live);
    live.work.clear();
    closePlanCard(live, reason);
    // A newer prompt, a Stop or the session closing: a route card's computer consent does not outlive it.
    dropRouteComputer(live);
  }
  /**
   * The work a human prompt must not overtake: the plan's turn (the next turn
   * once the card is answered) and a /compact, queued or running. → the
   * refusal's message, else null.
   */
  function workReserved(live) {
    const find = (kind) => live.work.get(kind) || (activeWork(live)?.kind === kind ? live.workActive : null);
    const plan = find('plan');
    if (plan) return plan.revise ? 'The plan revision runs first; send this after it.' : 'The approved plan runs first; send this after it.';
    if (find('compact')) return 'The assistant is compacting its context; send this when it is done.';
    return null;
  }
  /** The open plan card holds the queue; each way it closes releases it, once (the release that wins pumps). */
  function holdWork(live, card) { live.planCard = card; }
  function releaseHold(live, requestId) {
    if (!live.planCard || live.planCard.requestId !== requestId) return false;
    live.planCard = null;
    pumpSoon(live);
    return true;
  }
  /** Pumps once the current synchronous work is done (a turn's `done` reaches the sockets, its plan card is offered). */
  function pumpSoon(live) {
    if (live.workPumpQueued) return;
    live.workPumpQueued = true;
    queueMicrotask(() => { live.workPumpQueued = false; pumpWork(live); });
  }
  /** The first entry allowed to start (stale ones are dropped on the way), or null. */
  function nextWork(live) {
    for (const kind of WORK_ORDER) {
      const entry = live.work.get(kind);
      if (!entry) continue;
      if (!workCurrent(live, entry)) { live.work.delete(kind); continue; }
      if (live.planCard && HELD_BY_PLAN_CARD.has(kind)) continue;
      return entry;
    }
    return null;
  }
  function pumpWork(live) {
    if (live.workTimer) { clearTimeout(live.workTimer); live.workTimer = null; }
    if (shuttingDown || live.closing || sessions.get(live.record.id) !== live || live.record.status === 'ended' || activeWork(live)) return;
    const entry = nextWork(live);
    // The mailbox waits for its debounce, the plan card, and the retry of a turn that could not be started.
    if (!entry && !(settings.mailboxAuto && !live.mailboxTimer && !live.planCard && !live.mailboxRetryTimer && !live.mailboxHeld && mailboxCount(live))) return;
    if (sessionBusy(live)) {
      // The running turn's end pumps again; this covers a brain that frees up without one.
      live.workTimer = setTimeout(() => { live.workTimer = null; pumpWork(live); }, settings.busyRecheckMs);
      live.workTimer.unref?.();
      return;
    }
    if (entry) startWork(live, entry);
    else if (mailboxAllowed(live)) startWork(live, { kind: 'mailbox', gen: null });
  }
  /** Runs `entry` as the session's work until it reached the brain (a turn) or settled (a compact). */
  async function startWork(live, entry) {
    live.work.delete(entry.kind);
    live.workActive = entry;
    let result = null;
    try {
      if (entry.kind === 'compact') await runCompact(live, entry);
      else if (entry.kind === 'mailbox') result = await runMailboxTurn(live);
      else result = await runQuery(live, { ...entry.options, system: true, work: entry });
    } catch (error) { log(`assistant:${entry.kind}-error`, error?.message || String(error)); }
    if (live.workActive === entry) live.workActive = null;
    // A human prompt reached the brain first: this goes after its turn.
    if (result?.code === 'ASSISTANT_BUSY' && entry.kind !== 'mailbox' && workCurrent(live, entry) && !live.work.has(entry.kind)) live.work.set(entry.kind, entry);
    // Dropped on its way (a Stop, the session closing): a panel still "working" on it hears that nothing runs.
    if (result?.code === 'TURN_CANCELLED' && !sessionBusy(live) && sessions.get(live.record.id) === live) sendToSockets(live, { type: 'reattach_result', ok: true, sessionId: live.record.id, running: false });
    pumpSoon(live);
    return result;
  }
  /**
   * /compact: session work, so nothing starts until it settles. OpenCode's call
   * returns when the compaction is over; Claude and Codex compact in a turn of
   * their own, and the brain reports busy until its `done`.
   */
  async function runCompact(live, entry) {
    const brain = live.brain;
    // No brain, nothing to compact: the panel that asked stops "compacting…".
    if (!brain?.compact) { entry.reply?.({ type: 'reattach_result', ok: true, sessionId: live.record.id, running: !!live.running || (Number(live.turnPending) || 0) > 0 }); return; }
    try { await brain.compact(); }
    catch (error) {
      const packet = { type: 'error', message: error?.message || String(error) };
      if (entry.reply) entry.reply(packet); else sendToSockets(live, packet);
    }
  }

  // ── brains ─────────────────────────────────────────────────────────────────
  function dispatchSpend(sessionId) {
    try { return dispatcher ? Number(dispatcher.totals({ assistantSessionId: sessionId }).costUsd) || 0 : 0; } catch { return 0; }
  }
  /** The brain's own spend in a session (the dispatcher adds it to the session total). */
  function brainSpend(sessionId) { return Number(sessions.get(sessionId)?.record.costUsd) || 0; }
  /**
   * Book the brain's spend: its session total and the provider it ran on (the budget counts the
   * brain's turns in that provider's share).
   */
  function addBrainCost(live, usdAmount, provider) {
    const added = Number(usdAmount);
    if (!Number.isFinite(added) || added <= 0) return;
    live.record.costUsd = Number(((Number(live.record.costUsd) || 0) + added).toFixed(4));
    const key = BRAIN_PROVIDERS.has(provider) ? provider : (live.record.brain?.provider || 'claude-code');
    const rows = live.record.costByProvider && typeof live.record.costByProvider === 'object' ? live.record.costByProvider : {};
    rows[key] = Number(((Number(rows[key]) || 0) + added).toFixed(8));
    live.record.costByProvider = rows;
  }
  /**
   * The brain's spend by the provider it ran on. A session recorded before this was kept books what
   * no provider holds on the brain's provider.
   */
  function brainSpendByProvider(sessionId) {
    const record = sessions.get(sessionId)?.record;
    if (!record) return {};
    const rows = record.costByProvider && typeof record.costByProvider === 'object' ? { ...record.costByProvider } : {};
    const known = Object.values(rows).reduce((sum, value) => sum + (Number(value) || 0), 0);
    const rest = (Number(record.costUsd) || 0) - known;
    if (rest > 0.00005) {
      const key = BRAIN_PROVIDERS.has(record.brain?.provider) ? record.brain.provider : 'claude-code';
      rows[key] = (Number(rows[key]) || 0) + rest;
    }
    return rows;
  }
  /** The session budget: the injected planner, else the dispatcher's. */
  function planner() { return budgetPlanner || dispatcher?.budget || null; }
  /** The budget setting now ({ unlimited, amountUsd, version }), or null when nothing keeps one. */
  function budgetSettingNow() {
    try { const value = planner()?.setting?.() || configStore?.budget?.() || null; return value ? { unlimited: value.unlimited === true, amountUsd: Number(value.amountUsd) || 0, version: Number(value.version) || 0 } : null; } catch { return null; }
  }
  /** The "[SynaBun Budget]" line when the setting changed since the brain last saw it (then marked seen), else ''. */
  function budgetLine(live) {
    try {
      const stamp = budgetStamp(budgetSettingNow(), sessionMoney(live.record.id));
      if (!stamp.key) return '';
      if (live.budgetStampKey === undefined) { live.budgetStampKey = stamp.key; return ''; }
      if (live.budgetStampKey === stamp.key) return '';
      live.budgetStampKey = stamp.key;
      return stamp.text;
    } catch { return ''; }
  }
  function sessionMoney(sessionId) {
    try { return dispatcher?.sessionBudget?.(sessionId) || planner()?.view?.(sessionId) || null; } catch { return null; }
  }
  /**
   * How the brain's spend is known: 'reported' (Claude; OpenCode with a list
   * price), 'estimated' (Codex tokens at list price), 'free', or null (no
   * price: the dollar caps could not hold it).
   */
  function brainCostBasis(live) {
    const brain = live.record.brain || {};
    if (brain.provider === 'claude-code') return 'reported';
    // Antigravity reports tokens, not prices: its spend has no dollar figure.
    if (brain.provider === 'antigravity') return null;
    const info = brainCapabilities(live.record) || {};
    if (brain.provider === 'codex') {
      if (!pricing?.codexPrice) return null;
      try { return pricing.codexPrice(brain.model || info.id || null) ? 'estimated' : null; } catch { return null; }
    }
    if (info.price?.basis === 'free') return 'free';
    return info.price ? 'reported' : null;
  }
  function codexBrainPrice(live) {
    const brain = live.record.brain || {};
    try { return pricing?.codexPrice?.(brain.model || brainCapabilities(live.record)?.id || null) || null; } catch { return null; }
  }
  function sendCost(live) {
    const budget = sessionMoney(live.record.id);
    const basis = brainCostBasis(live);
    sendToSockets(live, { type: 'assistant:cost', sessionUsd: live.record.costUsd, dispatchUsd: dispatchSpend(live.record.id), budget, brainMetered: basis !== null, brainCostBasis: basis });
  }
  /**
   * The session's budget as it is now, live: `assistant:budget` to the session's sockets and the sync
   * channel (every window), after a split or a change of the budget. `reason`: what made it.
   */
  function sendBudget(sessionId, budget = null, { reason = null } = {}) {
    const live = sessions.get(String(sessionId || ''));
    if (!live) return;
    const view = budget || sessionMoney(live.record.id);
    if (!view) return;
    const packet = { type: 'assistant:budget', sessionId: live.record.id, reason: reason || null, budget: view };
    // A view, not an event (like usage): the open sockets only, never buffered (attach sends a fresh one).
    const raw = JSON.stringify(packet);
    for (const ws of [...live.sockets]) { if (ws.readyState === 1) { try { ws.send(raw); } catch {} } }
    try { broadcastSync({ ...packet, assistantSessionId: live.record.id }); } catch {}
  }
  /**
   * Why the brain may not start a turn, checked before every turn (a turn already running finishes):
   * an unpriced brain model, the session's budget spent, or no money left in the brain's provider
   * share (runTurn divides the session's unspent budget again first). Nothing under No limit.
   */
  function brainBudgetBlock(live) {
    const money = sessionMoney(live.record.id);
    if (!money || money.unlimited) return null;
    // Fail closed: a brain whose spend has no price could spend past the budget.
    // Antigravity has no price at all (whatever the pricing tables): a dollar budget cannot hold its turns.
    if (live.record.brain?.provider === 'antigravity') {
      return { code: 'BRAIN_UNPRICED', message: `${UNPRICED_PROVIDER_REASON}, so the session budget cannot hold an Antigravity brain's spend. Switch the budget to No limit in ⋯ → Budget…, or pick another provider for the brain.` };
    }
    if (pricing && brainCostBasis(live) === null) {
      const model = live.record.brain?.model || brainCapabilities(live.record)?.id || 'its default model';
      return { code: 'BRAIN_UNPRICED', message: `No price is known for the ${live.record.brain?.provider || ''} brain model ${model}, so the session budget cannot hold its spend. Pick a priced or free model for the brain, or switch the budget to No limit.` };
    }
    if (money.exceeded) {
      return { code: 'SESSION_BUDGET_EXCEEDED', message: `This session spent ${usd(money.totalUsd)} of its ${usd(money.amountUsd)} budget (brain ${usd(money.brainUsd)} + agents ${usd(money.dispatchUsd)}). Raise the budget or switch to No limit in ⋯ → Budget… to continue.` };
    }
    const provider = live.record.brain?.provider || null;
    const covered = planner()?.covers?.(live.record.id, { provider, forBrain: true });
    if (covered === false) {
      return { code: 'BRAIN_SHARE_EXHAUSTED', share: true, message: `The ${provider} share of this session's budget is used up, so the brain cannot take another turn (${usd(money.leftUsd)} of the ${usd(money.amountUsd)} budget left in other providers' shares). Raise the budget or switch to No limit in ⋯ → Budget… to continue.` };
    }
    return null;
  }
  /**
   * The planner divided a session's budget again (budget planner `emit`): the panels hear it, and a
   * mailbox the brain's empty share held goes now.
   */
  function onBudgetSplit(sessionId, budget = null, { reason = null } = {}) {
    sendBudget(sessionId, budget, { reason });
    const live = sessions.get(String(sessionId || ''));
    if (live && mailboxCount(live) && !brainBudgetBlock(live)) { live.budgetHoldNotified = false; live.budgetShareTriedAt = 0; scheduleMailbox(live, 0); }
  }
  /**
   * Before a brain turn: when the brain's provider share is used up but the session has money left,
   * the session's unspent budget is divided again (its reserve comes back with the new split).
   */
  async function coverBrainTurn(live) {
    const budget = planner();
    if (!budget?.ensureCovered || !budget.limited?.()) return true;
    try { return await budget.ensureCovered(live.record.id, { provider: live.record.brain?.provider || null, forBrain: true, reason: 'brain_turn' }); }
    catch { return false; }
  }
  /**
   * The Claude brain CLI's own stop (--max-budget-usd): what its provider's share has left for it when
   * it starts, never more than the session has left. null under No limit (no CLI cap at all).
   */
  function brainCliCap(live) {
    const money = sessionMoney(live.record.id);
    if (!money || money.unlimited) return null;
    let left = Number(money.leftUsd) || 0;
    try {
      const cov = planner()?.coverage?.(live.record.id);
      if (cov && Number.isFinite(Number(cov.brainLeftUsd))) left = Math.min(left, Number(cov.brainLeftUsd));
    } catch { /* the session's own left */ }
    return Math.max(MIN_SPEND_USD, floorCents(left) / 100);
  }
  /**
   * The budget changed (Assistant → Budget): the planner divides each open session's budget again,
   * held mailbox items may go now, and every open panel refreshes its chip and split.
   */
  function onBudgetChanged() {
    try { planner()?.onBudgetChanged?.(); } catch {}
    for (const live of sessions.values()) {
      if (live.record.status === 'ended') continue;
      live.budgetShareTriedAt = 0;
      try { dispatcher?.checkSession?.(live.record.id); } catch {}
      sendCost(live);
      sendBudget(live.record.id, null, { reason: 'budget_changed' });
      if (mailboxCount(live) && !brainBudgetBlock(live)) { live.budgetHoldNotified = false; scheduleMailbox(live, 0); }
    }
  }
  async function personaFor(live) {
    const brain = live.record.brain;
    let catalogValue = {};
    try { catalogValue = typeof buildCatalog === 'function' ? (await buildCatalog({ compact: true })) || {} : {}; } catch {}
    let routingCfg = { preferences: {}, askBelow: 0.75 };
    try { routingCfg = configStore?.routing?.() || routingCfg; } catch {}
    let setupState = null;
    try { setupState = desktop?.setupState?.() || null; } catch {}
    // This prompt states the level: a "[SynaBun Tests]" line follows only a later change.
    live.testDensityStamp = testDensityStamp(testDensityOf(live.record));
    // agents-p4: …and the Agent density: a "[SynaBun Agents]" line follows only a later change.
    live.agentDensityStamp = agentDensityStamp(agentDensityOf(live.record));
    // …and the budget: a "[SynaBun Budget]" line follows only a later change of the setting.
    const budgetSetting = budgetSettingNow();
    const money = sessionMoney(live.record.id);
    live.budgetStampKey = budgetStamp(budgetSetting, money).key;
    return buildAssistantPersona({
      assistantSessionId: live.record.id,
      uiForms: formsEnabled(live),
      brain,
      project: live.record.project || 'global',
      toolPrefix: assistantToolPrefix(brain.provider),
      catalog: { accounts: catalogValue.accounts || {} },
      limits: dispatcher?.refreshLimits?.() || dispatcher?.limits || {},
      defaults: settings.defaultBrain,
      extra: settings.personaExtra,
      hasAskUserQuestion: brain.provider === 'claude-code',
      routing: router ? { mode: routingView(live.record).effectiveMode, askBelow: routingCfg.askBelow, preferences: routingCfg.preferences || {} } : null,
      hiddenTotal: Object.values(catalogValue.hiddenRows || {}).reduce((sum, rows) => sum + (Array.isArray(rows) ? rows.length : 0), 0),
      brainInfo: brainCapabilities(live.record),
      // A remote session: what remoteComputerUse says for it (a turn with untrusted content is asked either way).
      computer: { available: computerSupported(), enabled: computerEffective(live.record), setupState, platform: computerPlatform(), remote: computerDecision(live, { untrusted: false }) },
      taskClasses: TASK_CLASS_META,
      workerSandbox: (() => { try { return workerSandbox?.() || null; } catch { return null; } })(),
      testDensity: testDensityOf(live.record),
      // agents-p4: the cap on workers per task, and the teams section that goes with it.
      agentDensity: agentDensityOf(live.record),
      // The session budget as the brain starts: the setting and, with a budget, the split so far.
      budget: budgetSetting ? { ...budgetSetting, view: money } : null,
      clarify: !!clarifier,
      channel: live.record.channel || live.record.remote?.channel || null,
      // The configured level (a turn's untrusted cap aside): a change of Autonomous restarts the brain (needsRestart).
      remoteLevel: (() => { const policy = remotePolicyFor(live); return policy ? effectiveLevel(policy, { now: now() }) : null; })(),
    });
  }
  /**
   * The session's brain, starting it if needed → the brain, or null when this
   * start went stale (a close came after it began or is under way, or the
   * runtime shuts down): the caller drops its turn (runTurn). Checked when it
   * begins and after every await: a stale start assigns nothing, and a start
   * never replaces a brain another start of the session assigned meanwhile.
   * `model`: the one the turn it starts for names (the record gets it later).
   */
  async function ensureBrain(live, { model = null } = {}) {
    if (live.brain) return live.brain;
    const startGen = live.gen;
    const stale = () => shuttingDown || !!live.closing || live.closedGen > startGen;
    if (stale()) return null;
    // A remote session's brain starts at the modes its level allows.
    const remote = remotePolicyFor(live);
    if (remote) live.record.brain = clampedBrain(live, live.record.brain);
    const brain = live.record.brain;
    // A bare legacy/mismatched id has no proven account owner. Seed from our journal.
    const binding = providerBinding(live.record);
    if (live.record.providerBinding !== binding) {
      live.record.providerSessionId = null;
      live.record.providerThreadId = null;
      live.record.providerHandoff = null;
    }
    live.record.providerBinding = binding;
    // A new provider session: the summary, the latest messages and the live state now, or the excerpt of before.
    const startText = live.record.providerSessionId || live.record.providerThreadId ? null : await continuity.start(live.record, { model, carried: live.carriedEvents });
    const basePersona = await personaFor(live);
    if (stale()) return null;
    if (live.brain) return live.brain;
    if (startText !== null) live.record.providerHandoff = startText;
    const epoch = live.brainEpoch = (live.brainEpoch || 0) + 1;
    const current = () => live.brainEpoch === epoch;
    const sink = { send: (packet) => { if (current()) onBrainPacket(live, packet); } };
    // What SynaBun has learned about the user rides after the persona, in the same system-level
    // slot (Claude systemPromptAppend, Codex developerInstructions, OpenCode agent prompt), frozen
    // per provider conversation so the prompt cache holds.
    let userSuffix = { text: '', key: null, nudges: false };
    if (userContext) {
      try { userSuffix = userContext.personaSuffix(live.record) || userSuffix; }
      catch (error) { log('assistant:user-context', error?.message || String(error)); }
    }
    const persona = [basePersona, userSuffix.text, live.record.providerHandoff].filter(Boolean).join('\n\n');
    live.personaText = persona;
    // Computer use: one unforgeable grant per brain (the MCP `computer` group is
    // advertised only to callers presenting it). Revoked when the brain goes.
    // A remote session's Claude brain gets one only when remoteComputerUse does
    // not say "off" for it, and it is minted HELD: it resolves to nothing until
    // a turn may use the computer (syncComputerGrant). Other remote brains get none.
    // A local Codex launch sees the effective session toggle, including on resume.
    let computerMode = null;
    if (remote) computerMode = brain.provider === 'claude-code' ? computerDecision(live, { untrusted: false })?.state || 'off' : 'off';
    else if (brain.provider === 'codex') computerMode = computerEffective(live.record) ? 'allowed' : 'off';
    if (computerMode !== 'off' && !live.desktopGrant && computerSupported() && desktop?.mintGrant) {
      try {
        const info = brainCapabilities(live.record);
        live.desktopGrant = desktop.mintGrant({
          kind: 'brain', assistantSessionId: live.record.id, runId: null, provider: brain.provider, model: brain.model || null, vision: info?.vision ?? null,
          ...(remote ? { held: true, remote: { channel: live.record.remote?.channel || live.record.channel || 'whatsapp' } } : {}),
        });
        live.computerGrantLive = false;
      } catch (error) { log('assistant:desktop-grant-error', error?.message || String(error)); }
    }
    // One credential per brain launch (BRAIN_CREDENTIAL_RE), for that brain's SynaBun MCP server alone: how SynaBun
    // knows a call comes from this session's own brain, never from a process that only sent X-Synabun-Role or
    // X-Synabun-Terminal. Skill creation (lib/skills/creation-api.js) and the Skills Service's assistant author
    // (lib/skills/api-v2.js principalOf) take it; whatsapp_send_file takes it and then only the active WhatsApp
    // conversation's session (lib/whatsapp/service.js sendFile).
    live.brainCredential = mintBrainCredential();
    const inventory = brainInventory?.(brain);
    live.brokerServers = [...(inventory?.brokerServers || [])];
    live.brokerInterrupted = null;
    // (It becomes the proof of the brain's own pin right before the brain is made, below: nothing is bound for a
    // launch that fails while its options are still being put together.)
    const cliCap = brain.provider === 'claude-code' ? brainCliCap(live) : null;
    const deps = {
      ClaudeSession, sdkVersion, PACKAGE_ROOT, handleCodexSkinWebSocket, ensureIsolatedServe, stopIsolatedServe, setupOpencodeSidepanelConfig,
      inventory, discoverAssistantServers,
      claudeAccountEnv: (accountId) => (claudeAccounts?.envFor?.(accountId) || {}),
      // The Claude CLI caps this process at what the brain's provider share has left (none under No limit).
      maxBudgetUsd: cliCap ?? undefined,
      // A Codex brain reports tokens: priced at the list price of its model (estimated).
      priceCodexUsage: (usage) => {
        const price = codexBrainPrice(live);
        if (!price) return null;
        // An "[extended]" window is priced at the long-context rate (never under-counted).
        const info = brainCapabilities(live.record) || {};
        const extended = /\[extended\]$/.test(String(live.record.brain?.model || info.id || ''));
        return codexUsageCostUsd(usage, price, { contextWindow: extended ? info.contextWindow || null : null });
      },
      onCodexThread: (threadId) => { if (!current()) return; if (threadId) live.record.providerThreadId = threadId; if (live.turnTaskId) pollCodex(live, { force: true }); },
      onCodexUsage: () => { if (current() && live.turnTaskId) pollCodex(live); },
      onOpenCodeEvent: (type, event) => { if (current()) openCodeEvent(live, type, event); },
      // Also a resume into another session: what the meter counts as the main loop follows it.
      onOpenCodeRoot: (sessionId) => { if (!current()) return; live.record.providerSessionId = sessionId; metered('meter-state', () => live.brainMeter?.setRoot?.(sessionId)); saveMeter(live); },
      desktopGrant: live.desktopGrant || null,
      brainCredential: live.brainCredential || null,
      // A remote session's level (lib/remote-policy.js): the Claude brain allows
      // bypass only at autonomous. null for a desktop session.
      remoteLevel: remote ? effectiveLevel(remote, { now: now() }) : null,
      // Plan mode stays read-only at a remote session's read-only level (read at every call).
      planReadOnly: () => planReadOnly(live),
      // A Codex / OpenCode brain of a remote session is read-only for good: the
      // read-only sandbox (Codex), the plan agent (OpenCode), no auto-accept.
      remoteReadOnly: !!remote && remoteBrainLimited(brain.provider),
      // The engine keeps this conversation's thread record: pre-compact.mjs asks for no conversation memory.
      userContextThreads: brain.provider === 'claude-code' && userSuffix.nudges === true,
      // Antigravity (assistant-brains/antigravity.js): where it runs, and what its policy hook asks of this session.
      ...(brain.provider === 'antigravity' ? antigravityBrainDeps(live) : {}),
    };
    const gate = ensureGate(live);
    // A remote session's hook / plugin refuses a call it could not check (fail closed).
    if (gate && brain.provider === 'opencode' && gateUrl) deps.routeGate = { url: gateUrl, session: live.record.id, token: live.gateToken, ...(remote ? { remote: true } : {}) };
    if (gate && brain.provider === 'codex') {
      deps.routeGate = gateUrl
        ? () => codexGateBootstrap({ url: gateUrl, session: live.record.id, token: live.gateToken, codexBin: typeof codexBin === 'function' ? codexBin() : codexBin, ...(remote ? { remote: true } : {}) })
        : async () => null;
    }
    const factories = brainFactories || { 'claude-code': createClaudeBrain, codex: createCodexBrain, opencode: createOpenCodeBrain, antigravity: createAntigravityBrain };
    const factory = factories[brain.provider];
    if (!factory) throw new Error(`Unsupported brain provider ${brain.provider}`);
    const memoryHooks = brain.provider === 'claude-code' && memory?.claudeHooks ? memory.claudeHooks({
      session: live.record.id, project: live.record.project || 'global',
      getGeneration: () => live.record.memoryGeneration || 1,
      bumpGeneration: () => { live.record.memoryGeneration = (live.record.memoryGeneration || 1) + 1; try { userContext?.onCompaction(live.record); } catch {} touch(live); },
      markRemembered: () => { live.rememberedThisTurn = true; live.obligations.clear(); },
      hasPendingObligations: () => live.obligations.size > 0 && !live.rememberedThisTurn,
      onRecall: (recalled) => { if (recalled?.results?.length || recalled?.alreadyPresent) sendToSockets(live, { type: 'event', event: { type: 'synabun.memories', memories: recalled.results || [], alreadyPresent: !!recalled.alreadyPresent } }); },
      describeTurn: (text) => describeTurn(live, text),
      // User context: its categories stay out of Related Memories, and its per-turn block follows them.
      divert: () => userContext?.divertCategories() || null,
      turnContext: ({ recalled, meta }) => (userContext && meta?.uc ? userContext.turnBlock(live.record, meta.uc, recalled).text : ''),
    }) : null;
    // Claude: memory, the route gate, the browser policy (every session: plan mode and subagents too), a remote session's hook.
    const claude = brain.provider === 'claude-code';
    const hooks = mergeHooks(mergeHooks(mergeHooks(memoryHooks, claude && gate ? gateHooks(live) : null), claude ? browserHooks(live) : null), claude && (remote || live.record.remote) ? remoteHooks(live) : null);
    live.brainProvider = brain.provider;
    // What the CLI cap was sized from: a later change of the budget restarts a Claude brain (runTurn).
    live.brainCliCap = cliCap;
    live.brainBudgetVersion = budgetSettingNow()?.version ?? null;
    startMeter(live, brain.provider);
    // The brain's own pin (its session id, for the brains that name it) is proven by this launch's credential: its MCP
    // presents it with X-Synabun-Terminal, and a process that only names the session gets nothing (lib/terminal-tokens.js).
    const pinned = BRAIN_PIN_PROVIDERS.has(brain.provider);
    if (pinned) { try { terminalTokens?.bind?.(live.record.id, live.brainCredential); } catch { /* the brain starts; its pin stays as it was */ } }
    let created;
    try {
      created = factory({ session: live.record, sink, deps, persona, hooks });
    } catch (error) {
      // No brain was made, so disposeBrain has nothing to dispose and would leave the credential bound (and known to
      // the scrubbers) for as long as the server runs: it ends here.
      live.brainCredential = null;
      if (live.desktopGrant) {
        desktop.revokeFor({ token: live.desktopGrant });
        live.desktopGrant = null;
      }
      if (pinned) { try { terminalTokens?.revoke?.(live.record.id); } catch { /* the failure goes on */ } }
      throw error;
    }
    live.brain = created;
    live.brainSkipAllowed = remote ? deps.remoteLevel === 'autonomous' : null;
    live.brainComputerMode = computerMode;
    live.brainRemoteReadOnly = deps.remoteReadOnly === true;
    live.brainUserContext = userSuffix.key;
    live.record.status = 'idle';
    touch(live);
    try { await created.start?.(); } catch (error) {
      log('assistant:brain-start-error', error?.message || String(error));
      // A brain a close already took (disposed while it started) is not the session's any more.
      if (live.brain === created) {
        sendToSockets(live, { type: 'error', message: `Brain failed to start: ${error?.message || error}` });
        await disposeBrain(live, 'start_failed').catch(() => {});
      }
      throw error;
    }
    // Stale now: the close (or the shutdown) disposes it as the session's brain (disposeBrain), once.
    return stale() ? null : created;
  }
  async function disposeBrain(live, reason = 'closed') {
    const brain = live.brain;
    if (!brain) return;
    while (live.openCodeFinalizing) await live.openCodeFinalizing;
    try {
      const identity = brain.identity?.() || {};
      if (identity.providerSessionId) live.record.providerSessionId = identity.providerSessionId;
      if (identity.providerThreadId) live.record.providerThreadId = identity.providerThreadId;
    } catch {}
    live.brainEpoch = (live.brainEpoch || 0) + 1;
    endBrokerTurn(live);
    live.brokerInterrupted?.resolve();
    live.brokerInterrupted = null;
    live.brain = null;
    // Its credential dies with it: a file send presenting it is refused from here on, and so is its pin.
    live.brainCredential = null;
    if (BRAIN_PIN_PROVIDERS.has(live.brainProvider)) { try { terminalTokens?.revoke?.(live.record.id); } catch { /* the disposal goes on */ } }
    if (live.brainProvider === 'codex') pollCodex(live, { force: true });
    // No further turn will book them: a Claude brain's provisional tokens are booked as an estimate,
    // any other brain's go (Codex was just polled, OpenCode settled at its turn's end).
    if (live.brainMeterProvider === 'claude-code') settleClaudeEstimate(live, 'no-result');
    metered('dispose', () => { live.brainMeter?.clearPending?.(); usage?.clearPending?.(live.record.id, 'brain'); });
    saveMeter(live);
    live.brainMeter = null;
    live.brainMeterProvider = null;
    live.turnTasks.length = 0;
    live.turnTaskId = null;
    live.running = false;
    // The next brain starts on the session's own model and effort.
    live.turnRun = null;
    // A chat that goes on in another provider session keeps the cards that wait for the user: SynaBun's own plan card
    // here, the route cards below. (The brain's own approvals and questions end with it.)
    const goesOn = reason === 'switched' || reason === 'renewed';
    const kept = goesOn ? live.planCard?.requestId || null : null;
    if (!kept) closePlanCard(live, 'brain_disposed');
    live.planTurn = false;
    live.brainUserContext = null;
    // A human turn the brain took with it never ends on its own: its trace and its learning close here.
    for (const handle of live.ucTurns.splice(0)) { try { userContext?.endTurn(live.record, handle, { outcome: 'aborted' }); } catch {} }
    // A remote session's computer use ends with its brain: the turn's approval, its open request, the live grant.
    endComputerTurn(live, reason === 'closed' ? 'session_closed' : 'brain_disposed');
    settleNativeQuestions(live, 'brain_disposed', kept);
    for (const id of [...live.pendingControls.keys()]) if (id !== kept) live.pendingControls.delete(id);
    clearControlTimers(live, kept);
    try { await brain.dispose?.(); } catch (error) { log('assistant:brain-dispose-error', error?.message || String(error)); }
    // Its commands ended with its serve: the open panels stop following them (the next brain has none yet).
    if (!live.brain) sendShells(live);
    // The next brain reports its own routing reach, and its own OpenCode serve says hello again.
    live.gatePluginAt = null;
    live.gate?.setUnavailable(null);
    if (live.desktopGrant) {
      try { desktop?.revokeFor?.({ token: live.desktopGrant }); } catch {}
      try { desktop?.releaseOwner?.({ assistantSessionId: live.record.id }); } catch {}
      live.desktopGrant = null;
    }
    live.computerGrantLive = false;
    live.brainComputerMode = null;
    // A "do it here" continuation goes with its brain; the plan's turn does not (it starts the next brain).
    dropWork(live, 'continuation');
    // Closing the session ends every card, a held dispatch's too: cards have no deadline, so nothing else would release its run.
    try { router?.cancelForSession?.(live.record.id, reason === 'closed' ? 'session_closed' : 'brain_disposed', reason === 'closed' ? {} : { origins: goesOn ? [] : BRAIN_CARD_ORIGINS }); } catch {}
    // Clarify cards outlive a brain (the answers reach the next one as a mailbox turn), not the session.
    if (reason === 'closed') { try { clarifier?.cancelForSession?.(live.record.id, 'session_closed'); } catch {} }
    // A route-change card outlives a brain too (its answer is a mailbox turn for the next one), not the session.
    if (reason === 'closed') { try { routeChangeProposals()?.cancelForSession?.(live.record.id, 'session_closed'); } catch {} }
    live.record.status = reason === 'closed' ? 'ended' : live.planCard ? 'awaiting' : 'idle';
    touch(live);
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason });
    // Work that waited for the old brain (a busy one) can start the next.
    pumpSoon(live);
  }

  // ── turns ──────────────────────────────────────────────────────────────────
  /** A vision model on the brain's own provider for a turn carrying images the brain cannot see. */
  function visionGuard(live) {
    const info = brainCapabilities(live.record);
    if (!info || info.vision !== false) return null;
    const provider = live.record.brain.provider;
    let pref = null;
    try { pref = configStore?.routing?.().preferences?.vision || null; } catch {}
    if (pref?.provider === provider && pref.model && !hiddenBrainModel(provider, pref.model)) return { model: pref.model, effort: pref.effort || null, label: pref.label || pref.model };
    const value = catalog?.peek?.();
    const rows = (value?.models?.[provider] || []).filter((row) => row.vision === true && row.status !== 'unavailable');
    rows.sort((a, b) => (a.price?.output ?? Number.POSITIVE_INFINITY) - (b.price?.output ?? Number.POSITIVE_INFINITY));
    return rows[0] ? { model: rows[0].id, effort: null, label: rows[0].label || rows[0].id } : null;
  }
  function emitRouteEvent(live, phase, route) {
    const packet = { type: 'event', event: { type: 'synabun.route', phase, route } };
    sendToSockets(live, packet);
    if (phase !== 'card') appendTranscript(live.record.id, { at: iso(now()), packet });
  }

  /**
   * The turn a Claude brain's UserPromptSubmit hook is looking at: the exact
   * text runQuery sent, else — when exactly one turn is pending — the one whose
   * prompt the text contains. Used once; null for turns the CLI starts itself
   * (the hook then classifies the text on its own).
   */
  function describeTurn(live, text) {
    const key = String(text ?? '').trim();
    const pending = live.turnMeta;
    if (!key || !pending?.size) return null;
    if (pending.has(key)) { const meta = pending.get(key); pending.delete(key); return meta; }
    if (pending.size === 1) {
      const [onlyKey, meta] = pending.entries().next().value;
      if (meta?.prompt && key.includes(String(meta.prompt).trim())) { pending.delete(onlyKey); return meta; }
    }
    return null;
  }

  /**
   * A turn refused before it reached the brain → { ok:false, code, message }.
   * A prompt a socket sent (`request`: { id, reply }) is answered to that socket
   * alone, with its request id: other hosts never saw the prompt, and the panel
   * puts the text back in its composer. Otherwise every socket hears it, except
   * ASSISTANT_BUSY: its caller (submit, the scheduler) has the result and
   * retries, so no host hears an error for a message it did not send.
   */
  function refuse(live, code, message, { packet = { type: 'error', code, message }, request = null } = {}) {
    if (request?.reply) request.reply(request.id ? { ...packet, request_id: request.id } : packet);
    else if (code !== 'ASSISTANT_BUSY') sendToSockets(live, packet);
    return { ok: false, code, message };
  }
  const BUSY_MESSAGE = 'The assistant is still working; wait for the turn to finish or abort it.';
  /**
   * A turn dropped on its way to the brain (its generation went stale, or its
   * session closed). A prompt a socket sent is answered to that socket, with
   * its request id: the panel puts the text back.
   */
  function dropTurn(live, request = null) {
    log('assistant:work', `${live.record.id}: a turn was cancelled before it reached the brain`);
    const message = 'The turn was cancelled before it started.';
    if (request?.reply) request.reply({ type: 'error', code: 'TURN_CANCELLED', message: 'The session was closed before this message reached the assistant.', ...(request.id ? { request_id: request.id } : {}) });
    return { ok: false, code: 'TURN_CANCELLED', message };
  }
  /**
   * One turn → { ok:true } or { ok:false, code, message }. Busy from entry to
   * end (turnPending): the prompt prefix awaits before `running` is set, and
   * the scheduler must not start a turn meanwhile.
   */
  async function runQuery(live, options = {}) {
    if (!options.system) {
      // A human prompt is refused before it supersedes anything: while the session
      // closes, before the approved plan's turn or a compact, behind another prompt
      // still on its way to the brain (prompts reach it in the order they came),
      // and while a Codex / OpenCode brain is mid-turn.
      if (live.closing) return refuse(live, 'SESSION_ENDED', 'This assistant session is closing.', { request: options.request });
      const reserved = (options.uiAction && sessionBusy(live) ? BUSY_MESSAGE : null) || workReserved(live)
        || (live.prompting !== null ? 'Another message is still on its way to the assistant; send this after it.' : null)
        || (live.running && live.brainProvider !== 'claude-code' ? BUSY_MESSAGE : null);
      if (reserved) return refuse(live, 'ASSISTANT_BUSY', reserved, { request: options.request });
      // A new generation, before anything awaits (recall, the catalog, the brain):
      // the plan card it replaces closes now, so an approval still on its way
      // cannot approve the plan this prompt supersedes (answerControl refuses
      // it), and the old turn's queued work (a "do it here" continuation) goes.
      newGeneration(live, 'superseded');
      live.prompting = live.gen;
    }
    // The generation the turn entered in: a close after it drops the turn (runTurn),
    // and its count (endSessionWork zeroed it).
    const turnGen = live.gen;
    live.turnPending = (Number(live.turnPending) || 0) + 1;
    try { return await runTurn(live, { ...options, turnGen }); }
    finally {
      if (live.closedGen <= turnGen) live.turnPending = Math.max(0, (Number(live.turnPending) || 1) - 1);
      if (!options.system && live.prompting === turnGen) live.prompting = null;
      pumpSoon(live);
    }
  }
  // `authority`: the WhatsApp bridge's capability; it alone makes a prompt count as the owner's own
  // plain message from the phone (fromPhone). `origin` below is audit text and where an answer goes
  // (a continuation's, to the chat its prompt came from); it grants nothing.
  // `origin`: who wrote a human prompt ('ui', 'whatsapp', 'api'), or for a route continuation
  // (`work.kind` 'continuation') who wrote the prompt it carries on; `untrusted`: its
  // text carries content the owner did not write (a remote session caps it at ask).
  // `offerPlan`: a system turn that revises a plan still ends with a plan card.
  // `work`: the scheduler entry this system turn is; `request`: { id, reply } of a
  // prompt a socket sent (refuse); `turnGen`: the generation runQuery entered in.
  // `eventIds`: the mailbox events this turn's text holds; `automation`: the prompt came from the automation browser.
  async function runTurn(live, { text, images = [], cwd = null, model = null, effort = null, permissionMode = null, planMode = null, system = false, taskId = null, turnModel = null, turnEffort = null, gateOpen = false, gateCarry = false, gateDecided = null, origin = null, authority = null, untrusted = false, offerPlan = false, work = null, request = null, turnGen = live.gen, computerRoutes = null, typed = null, greetingId = null, uiAction = null, eventIds = null, automation = false } = {}) {
    const prompt = String(text || '').trim();
    if (!prompt && !(Array.isArray(images) && images.length)) return refuse(live, 'EMPTY_PROMPT', 'No prompt provided', { packet: { type: 'error', message: 'No prompt provided' }, request });
    // The scheduler's turn goes once a Stop, the session closing or a newer
    // prompt made its generation stale. Any turn goes once its session closed
    // after it entered (a prompt still being set up and the mailbox too: a Stop
    // lets those run) or ended.
    // Checked after every await, the last time right before the brain gets it.
    const cancelled = () => live.closedGen > turnGen || (work ? !workCurrent(live, work) : sessions.get(live.record.id) !== live || live.record.status === 'ended');
    // The brain never switches onto, or runs a turn on, a model the user hid.
    const refused = [model && model !== live.record.brain.model ? model : null, turnModel].find((m) => m && hiddenBrainModel(live.record.brain.provider, m));
    if (refused) {
      const message = turnModel === refused
        ? `This turn did not run: ${refused} is disabled in the Assistant's Models list. Pick an enabled model, or enable it in ⋯ → Models….`
        : modelDisabledError(refused).message;
      return refuse(live, 'MODEL_DISABLED', message, { request });
    }
    // A cold catalog must not read as "no price": build it before judging the brain's price.
    if (pricing && live.record.brain?.provider !== 'claude-code' && catalog?.full && !catalog.peek?.()) {
      try { await catalog.full(); } catch {}
      if (cancelled()) return dropTurn(live, request);
    }
    let budgetBlock = brainBudgetBlock(live);
    // The brain's provider share is used up but the session has money left: it is divided again first.
    if (budgetBlock?.share && await coverBrainTurn(live)) {
      if (cancelled()) return dropTurn(live, request);
      budgetBlock = brainBudgetBlock(live);
    }
    if (budgetBlock) return refuse(live, budgetBlock.code, budgetBlock.message, { request });
    if (live.switching) await live.switching;
    if (cancelled()) return dropTurn(live, request);
    // A refusal for the account names the soonest reset when every subscription is limited.
    const accountRefusal = (error) => ({ ...refuse(live, error.code || 'ACCOUNT_UNAVAILABLE', error.message, { request }), ...(error.resetsAt ? { resetsAt: error.resetsAt } : {}) });
    // A WhatsApp conversation on an account nothing put on Auto: it moves to Auto when the account
    // cannot run, or when the Default account starts a provider conversation (phoneAccountMoves).
    if (live.record.brain.accountPolicy !== 'auto' && isPhoneSession(live) && ['claude-code', 'codex'].includes(live.record.brain.provider)) {
      await accountUsage?.refresh(live.record.brain.provider);
      if (cancelled()) return dropTurn(live, request);
      const rows = conversationAccounts(live.record.brain, live);
      if (rows.length && phoneAccountMoves(live, rows)) {
        try { await updateSession(live.record.id, { brain: { accountId: 'auto' } }, { fromTurn: true }); }
        catch (error) {
          // No signed-in subscription at all (only API keys, or all signed out): the account stays as
          // it is, and runs (a key) or is refused below with why (signed out, removed).
          if (error?.code !== 'ACCOUNT_NO_SUBSCRIPTION') return accountRefusal(error);
        }
        if (cancelled()) return dropTurn(live, request);
      }
    }
    if (live.record.brain.accountPolicy === 'auto') {
      await accountUsage?.refresh(live.record.brain.provider);
      if (cancelled()) return dropTurn(live, request);
      const rows = conversationAccounts(live.record.brain, live);
      const active = rows.find(row => row.id === live.record.brain.accountId);
      if (!active || active.signedIn !== true || active.mode !== 'subscription' || active.usage?.limited) {
        try { await updateSession(live.record.id, { brain: { accountId: 'auto' } }, { fromTurn: true }); }
        catch (error) { return accountRefusal(error); }
        if (cancelled()) return dropTurn(live, request);
      }
    }
    // A Claude brain whose account cannot run (signed out, its key unreadable, removed) is refused with
    // why, before a process starts under it: the CLI would only answer "not logged in" mid-turn.
    if (!live.brain && ['claude-code', 'codex'].includes(live.record.brain?.provider)) {
      const unusable = live.record.brain.provider === 'codex' ? codexAccountUnusable(live.record.brain.accountId) : claudeAccountUnusable(live.record.brain.accountId);
      if (unusable) return refuse(live, 'ACCOUNT_SIGNED_OUT', `${unusable} Pick another account in the brain picker, or sign it in from its Account menu → Manage….`, { request });
    }
    // A remote session: a human prompt sets the trust of this turn and the ones it leads to.
    const remote = remotePolicyFor(live);
    if (!system) live.turnUntrusted = untrusted === true;
    // A Claude brain its CLI cap stopped restarts with the budget it has now, and so does one whose
    // budget setting changed since it started (a raise, a cut, No limit: no CLI cap at all).
    const budgetMoved = live.brainProvider === 'claude-code' && live.brainBudgetVersion !== undefined && live.brainBudgetVersion !== (budgetSettingNow()?.version ?? null);
    if ((live.brainCapHit || budgetMoved) && live.brain && !live.running) {
      live.brainCapHit = false;
      await disposeBrain(live, 'budget');
      if (cancelled()) return dropTurn(live, request);
    }
    // Wait for the interrupt acknowledgement and the original turn's completion in either
    // order. If the stream lost one of them, resume the saved conversation on a fresh connection.
    const interrupted = live.brokerInterrupted;
    if (interrupted && live.brain && !live.running) {
      let timer;
      try {
        await Promise.race([interrupted.promise, new Promise(resolve => {
          timer = setTimeout(resolve, Math.min(settings.steerSettleMs, 2000));
        })]);
      } finally { clearTimeout(timer); }
      if (cancelled()) return dropTurn(live, request);
      if (live.brokerInterrupted === interrupted) {
        if (interrupted.ack && interrupted.done) live.brokerInterrupted = null;
        else await disposeBrain(live, 'policy');
      }
      if (cancelled()) return dropTurn(live, request);
    }
    // A dead OpenCode serve or stale brain policy needs a fresh brain with the same conversation.
    if (live.brain && !live.running && brainNeedsRestart(live)) {
      await disposeBrain(live, 'policy');
      if (cancelled()) return dropTurn(live, request);
    }
    live.carriedEvents = new Set(eventIds || []);
    await renewProviderSession(live, turnModel || model);
    if (cancelled()) return dropTurn(live, request);
    const brain = await ensureBrain(live, { model: turnModel || model });
    if (!brain || cancelled()) return dropTurn(live, request);
    // The last OpenCode turn's tokens are still being read back: no new turn mid-reconcile.
    if (live.openCodeFinalizing) {
      while (live.openCodeFinalizing) await live.openCodeFinalizing;
      if (cancelled()) return dropTurn(live, request);
    }
    // A remote session on OpenCode runs only once its gate plugin is loaded: the
    // plugin is what refuses web fetch / search and the denylist before a call runs.
    if (remote && live.brainProvider === 'opencode') {
      const ready = await remoteGateReady(live);
      if (cancelled()) return dropTurn(live, request);
      if (!ready) {
        log('assistant:remote-policy', `${live.record.id}: the OpenCode gate plugin did not load; turn refused`);
        return refuse(live, 'REMOTE_GATE_MISSING', 'SynaBun could not load its safety plugin into OpenCode, so this WhatsApp conversation does not run on it. Switch the WhatsApp brain to Claude, or restart SynaBun and try again.', { request });
      }
    }
    if (live.running && (uiAction || live.brainProvider !== 'claude-code')) {
      return refuse(live, 'ASSISTANT_BUSY', BUSY_MESSAGE, { packet: { type: 'error', message: BUSY_MESSAGE, code: 'ASSISTANT_BUSY' }, request });
    }
    let finalText = prompt;
    // The chat goes on in a new provider session, from its summary: said once, before what the session is asked.
    const continued = continuity.announce(live.record);
    if (continued) {
      const packet = { type: 'event', event: continued };
      startChat(live);
      appendTranscript(live.record.id, { at: iso(now()), packet });
      sendToSockets(live, packet);
    }
    // The owner's own words: only these can become a rule of the chat summary.
    const author = !untrusted && !automation && (origin === 'ui' || fromPhone(authority)) ? 'owner' : 'other';
    let corrections = null;
    // A Codex / OpenCode turn's recall result, for the user-context block below.
    let turnRecalled = null;
    if (!system) {
      if (origin === 'ui' && !untrusted) { live.record.lastOwnerTurnAt = now(); persist(); }
      live.lastPrompt = prompt;
      live.lastPromptOrigin = origin ? String(origin) : null;
      // A prompt from elsewhere (WhatsApp, the API) is news to the panel: it goes live too.
      const promptPacket = { type: 'event', event: { type: 'synabun.user_prompt', text: prompt, images: images.length, ...(origin && origin !== 'ui' ? { origin: String(origin) } : {}) } };
      // The chat starts with its first human prompt: from here on the session is stored and listed.
      startChat(live);
      if (!uiAction) {
        const imageFiles = images.length ? continuity.store.saveImages(live.record.id, images) : [];
        appendTranscript(live.record.id, { at: iso(now()), packet: { ...promptPacket, event: { ...promptPacket.event, author, ...(typeof typed === 'string' && typed.trim() !== prompt ? { typed: typed.trim() } : {}), ...(imageFiles.length ? { imageFiles } : {}) } } });
      }
      if (origin && origin !== 'ui') sendToSockets(live, promptPacket);
      if (live.brainProvider !== 'claude-code' && memory?.recallForPrompt) {
        let recalled = null;
        try { recalled = await memory.recallForPrompt({ prompt, project: live.record.project, session: live.record.id, generation: live.record.memoryGeneration || 1, divert: userContext?.divertCategories() || null }); } catch {}
        turnRecalled = recalled;
        // Closed while it recalled: the session that reopened hears nothing of this prompt, and its record keeps what came since.
        if (cancelled()) return dropTurn(live, request);
        try {
          if (recalled?.results?.length || recalled?.alreadyPresent) sendToSockets(live, { type: 'event', event: { type: 'synabun.memories', memories: recalled.results || [], alreadyPresent: !!recalled.alreadyPresent } });
          if (recalled?.block) finalText = `${recalled.block}\n\n${prompt}`;
        } catch {}
      }
      if (skillBroker && !remote && !untrusted && !uiAction) {
        try {
          // As the gate starts this turn (ensureGate below): open after a route and in plan mode, else a route comes first.
          const routeFirst = !(gateOpen || (typeof planMode === 'boolean' ? planMode : live.record.brain.planMode === true));
          const hint = await skillBroker.hint({ ...live.record.brain, cwd: cwd || live.record.brain.cwd, routeFirst }, prompt);
          if (hint) finalText += '\n\n' + hint;
        } catch { /* no suggestion if the library cannot be read */ }
        if (cancelled()) return dropTurn(live, request);
      }
      if (model || effort || cwd || permissionMode || typeof planMode === 'boolean') {
        const next = { ...live.record.brain };
        if (model) next.model = model;
        if (effort) next.effort = effort;
        if (model || effort) next.effort = brainEffort(next.provider, next.model, next.effort);
        if (cwd) { next.cwd = cwd; live.record.project = detectProject(cwd) || 'global'; }
        if (permissionMode) Object.assign(next, brainModeUpdate(next, permissionMode));
        if (typeof planMode === 'boolean') next.planMode = planMode;
        live.record.brain = permissionMode || typeof planMode === 'boolean' ? clampModeWrite(live, next) : next;
        touch(live);
      }
      // Route mode / remembered routes changed since the brain last saw them.
      if (router?.stamp) {
        try {
          const stamp = router.stamp(live.record.id);
          if (stamp?.changed) {
            // After the recalled-memories block (it stays first), before the prompt.
            finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${stamp.text}\n\n${prompt}` : `${stamp.text}\n\n${finalText}`;
            stamp.commit();
          }
        } catch {}
      }
      // Test density changed since the brain last saw it (the same place, after the router's line).
      // Its prompt states the level it starts with (personaFor), so only a change is a line.
      try {
        const tests = testDensityStamp(testDensityOf(live.record));
        if (live.testDensityStamp === undefined) live.testDensityStamp = tests;
        else if (live.testDensityStamp !== tests) {
          finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${tests}\n\n${prompt}` : `${tests}\n\n${finalText}`;
          live.testDensityStamp = tests;
        }
      } catch {}
      // agents-p4: Agent density changed since the brain last saw it: one "[SynaBun Agents]" line, in the same place.
      try {
        const agents = agentDensityStamp(agentDensityOf(live.record));
        if (live.agentDensityStamp === undefined) live.agentDensityStamp = agents;
        else if (live.agentDensityStamp !== agents) {
          finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${agents}\n\n${prompt}` : `${agents}\n\n${finalText}`;
          live.agentDensityStamp = agents;
        }
      } catch {}
      // The budget changed since the brain last saw it: one "[SynaBun Budget]" line, in the same place.
      const budgetNote = budgetLine(live);
      if (budgetNote) finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${budgetNote}\n\n${prompt}` : `${budgetNote}\n\n${finalText}`;
      // The owner corrected the chat's summary since this provider session heard it.
      corrections = continuity.correctionsLine(live.record);
      if (corrections) finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${corrections.text}\n\n${prompt}` : `${corrections.text}\n\n${finalText}`;
      // A new request cycle. Open clarify questions make this message the
      // user's reply (assistant-clarify.js); otherwise the last brief retires.
      live.promptCycle += 1;
      let clarified = null;
      try { clarified = clarifier?.onUserPrompt?.(live.record.id, { text: prompt, cycle: live.promptCycle }) || null; } catch { clarified = null; }
      if (clarified?.note) {
        finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${clarified.note}\n\n${prompt}` : `${clarified.note}\n\n${finalText}`;
      }
      // A human prompt is a new task; the reply to a clarify question stays in the one that asked.
      taskId = clarified?.note
        ? (live.record.taskId || ensureTaskId(live.record.id))
        : metered('task', () => usage?.beginTask(live.record.id, { title: prompt.split('\n')[0].slice(0, 80), at: now(), afterSequence: live.record.taskSequence || 0 })?.id) || nextTaskId(live);
      router?.expireOtherTasks?.(live.record.id, taskId);
      // An image the brain's model cannot see: run this turn on a vision model
      // of the same provider (the conversation stays in the same session).
      if (Array.isArray(images) && images.length && !turnModel) {
        const guard = visionGuard(live);
        if (guard) {
          turnModel = guard.model;
          turnEffort = guard.effort;
          emitRouteEvent(live, 'auto', {
            routeId: `route-vision-${now()}`, runIds: [], taskClass: 'chat', taskClassLabel: 'Screenshots & images', summary: 'Image attached',
            confidence: null, reason: 'The current model cannot see images, so this turn runs on a model that can.',
            target: { kind: 'direct', provider: live.record.brain.provider, model: guard.model, effort: guard.effort, label: guard.label, vision: true },
            alternatives: [], decidedBy: 'rule', remembered: false, optionId: null, corrections: [],
          });
        }
      }
    }
    // A brain already on a model the user hid since keeps running, with a warning (once per model).
    const ownModel = live.record.brain.model || null;
    if (!turnModel && ownModel && live.hiddenModelWarned !== ownModel && hiddenBrainModel(live.record.brain.provider, ownModel)) {
      live.hiddenModelWarned = ownModel;
      sendToSockets(live, { type: 'event', event: { type: 'system', subtype: 'status', text: `This Assistant runs on ${ownModel}, which is disabled in the Models list. It keeps running; pick another model to switch.` } });
    }
    // The last check: from here on the turn is the brain's.
    if (cancelled()) return dropTurn(live, request);
    if (uiAction) {
      if (currentFollowup(live)?.id !== uiAction.surfaceId && !live.uiForms.has(uiAction.surfaceId)) return refuse(live, 'STALE_SURFACE', 'This form has expired.', { request });
      const at = iso(now());
      const event = { type: 'synabun.ui_action', ...uiAction, at, origin: 'ui' };
      appendTranscript(live.record.id, { at, packet: { type: 'event', event: author === 'owner' ? event : { ...event, author } } }, { required: true });
      live.lastUiAction = event;
      live.uiForms.delete(event.surfaceId);
      sendToSockets(live, { type: 'assistant:ui_settled', state: 'answered', surfaceId: event.surfaceId, action: event, at, origin: 'ui' });
      const contextLine = event.declaredId ? '' : `\n${JSON.stringify(event.context)}`;
      finalText = `[SynaBun UI Action] surface=${event.declaredId || event.surfaceId} action=${event.actionName}${contextLine}\n\n${finalText}`;
    }
    expireAsks(live, { followups: system });
    live.followup = null;
    live.uiTurnForms.clear();
    if (live.lastUiError) {
      const { code, path, message } = live.lastUiError;
      finalText = `[SynaBun UI Notice] Previous synabun-ui block failed validation (${code} at ${path}: ${message}).\n\n${finalText}`;
      live.lastUiError = null;
    }
    // A route continuation starts: before any of its output, every host and observer hears where the
    // prompt it carries on came from (the WhatsApp bridge answers the chat that started the task).
    // It stays a system turn: no user_prompt, no new request cycle, nothing granted (computer use asks).
    if (system && work?.kind === 'continuation') {
      const continued = { type: 'event', event: { type: 'synabun.continuation', origin: origin ? String(origin) : null } };
      appendTranscript(live.record.id, { at: iso(now()), packet: continued });
      sendToSockets(live, continued);
    }
    {
      taskId ||= live.record.taskId || ensureTaskId(live.record.id);
      // record.taskId is the latest human task: a system turn that carries its own names only its turn.
      if (!system || !live.record.taskId) live.record.taskId = taskId;
      // The Claude CLI queues a prompt sent mid-turn: the turn in flight keeps its task (the FIFO's front).
      if (live.brainProvider === 'claude-code' && taskId) { live.turnTasks.push(taskId); live.turnTaskId = live.turnTasks[0]; }
      else live.turnTaskId = taskId;
      scheduleUsage(live.record.id);
    }
    // A remote session runs every turn at what its level allows now (a pause, an
    // untrusted prompt): the modes go to the brain with the turn.
    if (remote) live.record.brain = clampedBrain(live, live.record.brain);
    // A Codex / OpenCode plan turn ends with the plan, not an approval request: the runtime asks.
    // (runQuery already closed the plan card this turn replaces.)
    live.planTurn = live.brainProvider !== 'claude-code' && live.record.brain.planMode === true && !remote && (!system || offerPlan === true);
    live.planTurnGen = live.gen;
    live.planText = '';
    // A remote session: this turn's computer use starts from nothing (no approval carries over).
    beginComputerTurn(live, { unasked: !system && fromPhone(authority) && untrusted !== true && !(Array.isArray(images) && images.length) });
    // …except the owner's yes to the route card this mailbox turn executes, when that card said the Mac will be controlled.
    if (system && Array.isArray(computerRoutes) && computerRoutes.length) claimRouteComputer(live, computerRoutes);
    continuity.engine.turnStarted(live.record.id);
    live.running = true;
    live.record.status = 'running';
    live.record.lastActiveAt = iso(now());
    live.turnStartedMs = now();
    live.record.turns = (Number(live.record.turns) || 0) + 1;
    // A name the user gave (updateSession) is never replaced, whatever it says.
    if (!live.record.userRenamed && isDefaultSessionTitle(live.record.title)) {
      if (!system) { live.record.title = clip(prompt.split('\n')[0], 60); broadcast('assistant:session-updated', live); }
    }
    touch(live);
    // Every turn names its model: the brain was built from an older snapshot of
    // the record, and routed/continuation turns override it for one turn only.
    const effectiveModel = turnModel || live.record.brain.model || null;
    const askedEffort = turnEffort || live.record.brain.effort || null;
    const effectiveEffort = brainEffort(live.record.brain.provider, effectiveModel, askedEffort);
    // Off (`none`) asked of a Claude model that cannot turn its thinking off runs at the lowest level
    // (effort-levels.js thinkingAlwaysOn): said once per model in this session, so nothing claims "thinking off".
    if (String(askedEffort || '').toLowerCase() === EFFORT_OFF && effectiveEffort && effectiveEffort !== EFFORT_OFF && effectiveEffort !== 'off' && live.record.brain.provider === 'claude-code') {
      const said = live.effortOffNoted || (live.effortOffNoted = new Set());
      const key = String(effectiveModel || 'default');
      if (!said.has(key)) {
        said.add(key);
        const packet = { type: 'event', event: { type: 'system', subtype: 'status', text: `Effort none runs as ${effectiveEffort} on ${effectiveModel || 'the default model'}: this model cannot turn its thinking off.` } };
        appendTranscript(live.record.id, { at: iso(now()), packet });
        sendToSockets(live, packet);
      }
    }
    // User context (assistant-user-context.js): a human turn's trace and learning start here.
    // A Codex / OpenCode turn gets its per-turn block now (its recall result is known); a Claude
    // turn gets it in the in-process UserPromptSubmit hook, which finds the handle in turnMeta.
    let ucTurn = null;
    // Greeting (lib/greeting/): a human turn is the person being here, and the greeting the panel
    // showed when this conversation opened is told to the brain once, as background (never for a
    // slash command). The user-context block carries it when that engine runs; else it goes in
    // front of the user's words by itself.
    let greeted = null;
    if (!system && greeting) {
      try { greeting.noteActivity({ project: live.record.project || null, cwd: live.record.brain.cwd || null, surface: 'assistant', words: typed || prompt }); } catch { /* the turn goes on */ }
      if (greetingId) {
        try {
          const shown = greeting.peek(greetingId);
          const note = greeting.consumeNote(greetingId, { skip: prompt.trimStart().startsWith('/') });
          if (note && shown) greeted = { id: shown.id, text: shown.text, note, ids: (shown.basis || []).map((row) => row.id).filter(Boolean), source: shown.source, model: shown.model, costUsd: shown.costUsd };
        } catch { greeted = null; }
      }
    }
    if (!system && userContext) {
      try {
        ucTurn = userContext.beginTurn(live.record, {
          prompt, typed, origin: origin || null, untrusted: untrusted === true, generation: live.record.memoryGeneration || 1,
          previousReply: live.lastReply || '', cwd: live.record.brain.cwd || null, taskId, greeting: greeted,
          emit: (event) => emitAutomation(live, event), persist: () => touch(live), openCards: () => openCards(live),
        });
        if (live.brainProvider !== 'claude-code') {
          const block = userContext.turnBlock(live.record, ucTurn, turnRecalled).text;
          // After the memories and the router / test lines, right before the user's words.
          if (block) finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${block}\n\n${prompt}` : `${block}\n\n${finalText}`;
        }
        live.ucTurns.push(ucTurn);
      } catch (error) { ucTurn = null; log('assistant:user-context', error?.message || String(error)); }
    }
    // No user-context engine to carry it: the note goes right before the user's words.
    if (greeted && !ucTurn) finalText = finalText.endsWith(prompt) ? `${finalText.slice(0, finalText.length - prompt.length)}${greeted.note}\n\n${prompt}` : `${greeted.note}\n\n${finalText}`;
    // The Claude brain recalls in its UserPromptSubmit hook, which sees only the
    // final text: record who wrote it (mailbox / router = system) and the user's
    // own words, so a router-stamped first turn recalls on the prompt itself.
    if (live.brainProvider === 'claude-code' && finalText.trim()) {
      live.turnMeta.delete(finalText.trim());
      live.turnMeta.set(finalText.trim(), { system: !!system, prompt: system ? null : prompt, ...(ucTurn ? { uc: ucTurn } : {}) });
      while (live.turnMeta.size > 8) live.turnMeta.delete(live.turnMeta.keys().next().value);
    }
    // Every turn starts unrouted; a continuation or a route_decided "here" turn starts open.
    // Plan mode never routes: the brain explores read-only (the plan policy) and
    // the approved plan is routed on the next turn.
    ensureGate(live)?.startTurn({ open: gateOpen || live.record.brain?.planMode === true, carry: gateCarry, taskId, decided: gateDecided });
    live.brokerLaunch = Symbol();
    // What this turn runs on, as the router compares a re-routed task with it (routerSession `turn`). The
    // brain process keeps it: a turn the CLI starts by itself afterwards (a task notification) runs on it too.
    const previousRun = live.turnRun;
    live.turnRun = { model: effectiveModel, effort: askedEffort };
    try {
      // A new provider session's text names the recent images of the chat as attached here (assistant-chat-continuity.js).
      const earlier = continuity.images(live.record);
      await brain.sendUserTurn({ text: finalText, images: earlier.length ? [...earlier, ...images] : images, cwd, model: effectiveModel, effort: effectiveEffort, permissionMode: permissionMode || remote ? live.record.brain.permissionMode : null, planMode: live.record.brain.planMode === true });
      continuity.imagesSent(live.record);
      corrections?.commit();
      if (system && work?.kind === 'continuation' && work.routeId) {
        const continued = live.continuedRoutes || (live.continuedRoutes = new Set());
        continued.add(String(work.routeId));
        while (continued.size > 100) continued.delete(continued.values().next().value);
        try { router?.continuationStarted?.(work.routeId); } catch (error) { log('assistant:route-continuation', error?.message || String(error)); }
      }
    } catch (error) {
      if (error?.code === 'OPENCODE_SERVE_EXITED') {
        const message = error.message;
        // The exit listener normally closed the turn. If the serve died before
        // the brain entered the turn, close it here with the same single packet.
        if (live.running) onBrainPacket(live, { type: 'error', message });
        return { ok: false, code: 'TURN_FAILED', message };
      }
      live.running = false;
      live.turnRun = previousRun;
      endComputerTurn(live, 'turn_failed');
      // The prompt never reached the brain: its task leaves the FIFO, a turn still in flight keeps its own.
      const queued = live.turnTasks.lastIndexOf(taskId);
      if (queued >= 0) live.turnTasks.splice(queued, 1);
      live.turnTaskId = live.turnTasks[0] || null;
      scheduleUsage(live.record.id);
      live.planTurn = false;
      live.record.status = 'idle';
      // The prompt never reached the brain: nothing is traced or learned from it.
      if (ucTurn) {
        const at = live.ucTurns.indexOf(ucTurn);
        if (at >= 0) live.ucTurns.splice(at, 1);
        try { userContext?.cancelTurn(live.record, ucTurn); } catch {}
      }
      const message = error?.message || String(error);
      sendToSockets(live, { type: 'error', message });
      sendToSockets(live, { type: 'done', code: 1 });
      return { ok: false, code: 'TURN_FAILED', message };
    }
    return { ok: true };
  }

  /** The OpenCode serve of a remote session loaded the gate plugin (its hello), waiting up to remoteGateHelloMs. */
  async function remoteGateReady(live) {
    if (!live.gate || !gateUrl) return false;
    // Wall-clock time: an injected clock may stand still.
    const deadline = Date.now() + settings.remoteGateHelloMs;
    while (live.gatePluginAt == null) {
      if (Date.now() >= deadline) return false;
      await new Promise((done) => { const timer = setTimeout(done, 25); timer.unref?.(); });
    }
    return true;
  }

  // ── mailbox (Agents P2: the coordination store) ────────────────────────────
  // What a session's brain has not been told yet is the open events addressed to it in the coordination store
  // (lib/coordination/service.js), not a list in memory: nothing is dropped for being many, a restart loses
  // nothing, and an event is acknowledged only once the turn that carries it was started.
  //   critical (a question, a permission, a failure, a stall, an interrupted run, the budget spent): its turn starts
  //   at once when the session is free;
  //   everything else waits `mailboxDebounceMs` (150 ms at most) so results that arrive together go in one turn;
  //   while the brain is busy everything waits in the store, low-priority progress folded, and goes when it is free.
  function mailboxCount(live) {
    if (shuttingDown || isStoreClosed()) return 0;
    try { return coordination.mailbox.cachedCount(live.record.id); } catch { return 0; }
  }
  /** A look at what a session has open (the `live.mailbox` view): nothing is handed out or acknowledged. */
  async function mailboxPeek(sessionId) {
    if (shuttingDown || isStoreClosed()) return [];
    try { return (await coordination.mailbox.pending(sessionId, { limit: 1000, peek: true })).items; }
    catch (error) { if (isStoreClosed(error)) markStoreClosed(); return []; }
  }
  /** Something the brain must hear that is not a run's own event (a memory reminder, a route's or a clarify card's outcome). */
  async function enqueueMailbox(live, item) {
    if (shuttingDown || isStoreClosed()) return false;
    try { await coordination.mailbox.post(live.record.id, item); return true; }
    catch (error) {
      if (isStoreClosed(error)) { markStoreClosed(); return false; }
      log('assistant:mailbox-error', `${live.record.id}: ${error?.message || error}`);
      return false;
    }
    // The store's wake-up (onMailboxEvent) schedules the delivery.
  }
  /** An event was addressed to this session (the store's wake-up, after its append committed). */
  function onMailboxEvent(live, event) {
    if (shuttingDown || live.closing || isStoreClosed()) return;
    // News is a reason to try a held mailbox again.
    releaseMailboxHold(live, { pump: false });
    scheduleMailbox(live, event?.priority === 'critical' ? 0 : settings.mailboxDebounceMs);
  }
  /**
   * `delay` 0: now, as soon as the session is free (a critical event, a budget that was raised). Otherwise events
   * that arrive together go in one turn: the scheduler delivers them once this short window closes.
   */
  function scheduleMailbox(live, delay = settings.mailboxDebounceMs) {
    if (shuttingDown || live.closing || isStoreClosed()) return;
    if (!(delay > 0)) {
      if (live.mailboxTimer) { clearTimeout(live.mailboxTimer); live.mailboxTimer = null; }
      releaseMailboxHold(live, { pump: false });
      pumpSoon(live);
      return;
    }
    if (live.mailboxTimer || !mailboxCount(live)) return;
    live.mailboxTimer = setTimeout(() => { live.mailboxTimer = null; pumpWork(live); }, delay);
    live.mailboxTimer.unref?.();
  }
  /** A mailbox turn that could not be started waits (mailboxRetryDelaysMs), then holds; this lets it go again. */
  function releaseMailboxHold(live, { pump = true } = {}) {
    const held = live.mailboxHeld || !!live.mailboxRetryTimer;
    if (live.mailboxRetryTimer) { clearTimeout(live.mailboxRetryTimer); live.mailboxRetryTimer = null; }
    live.mailboxHeld = false;
    live.mailboxAttempts = 0;
    if (held && pump) pumpSoon(live);
  }
  function holdMailbox(live, result) {
    if (shuttingDown || live.closing || isStoreClosed()) return;
    live.mailboxAttempts = (Number(live.mailboxAttempts) || 0) + 1;
    const delay = settings.mailboxRetryDelaysMs[live.mailboxAttempts - 1];
    log('assistant:mailbox', `${live.record.id}: ${result?.note || 'the mailbox turn did not start'} (${result?.code || 'no result'}); its events stay open${delay === undefined ? ' until the session works again' : `, next try in ${delay} ms`}`);
    if (delay === undefined) { live.mailboxHeld = true; return; }
    if (live.mailboxRetryTimer) clearTimeout(live.mailboxRetryTimer);
    live.mailboxRetryTimer = setTimeout(() => { live.mailboxRetryTimer = null; pumpWork(live); }, delay);
    live.mailboxRetryTimer.unref?.();
  }
  /**
   * A result / needs_input item for a turn the brain already read with
   * agent_wait, agent_read or agent_status (the dispatcher's delivery mark).
   * Every other kind (memory_due, permission, route_*, stalled, budget…) is
   * always delivered.
   */
  function alreadyRead(item) {
    if (!item || (item.kind !== 'result' && item.kind !== 'needs_input')) return false;
    const turn = Number(item.turn);
    if (!Number.isFinite(turn) || turn <= 0 || !item.run?.runId) return false;
    let mark = null;
    try { mark = dispatcher?.deliveryState?.(item.run.runId) || null; } catch { mark = null; }
    return !!mark && Number(mark.turn) >= turn;
  }
  /** Events the brain read by itself meanwhile are settled without a turn. → how many. */
  async function settleRead(live) {
    if (shuttingDown || live.closing || isStoreClosed()) return 0;
    try { return await coordination.mailbox.discard(live.record.id, (item) => alreadyRead(item)); }
    catch (error) { if (isStoreClosed(error)) markStoreClosed(); return 0; }
  }
  /**
   * Out of money: the events wait (a raise or No limit re-schedules them), said once. The brain's
   * provider share used up while the session has money left: the budget is divided again, then the
   * mailbox goes.
   */
  function mailboxAllowed(live) {
    const budgetBlock = brainBudgetBlock(live);
    if (!budgetBlock) return true;
    if (budgetBlock.share && !live.budgetCovering && !(live.budgetShareTriedAt && now() - live.budgetShareTriedAt < 10_000)) {
      live.budgetCovering = true;
      coverBrainTurn(live).then((covered) => {
        live.budgetCovering = false;
        live.budgetShareTriedAt = covered ? 0 : now();
        if (mailboxCount(live)) scheduleMailbox(live, 0);
      }).catch(() => { live.budgetCovering = false; live.budgetShareTriedAt = now(); });
      return false;
    }
    if (live.budgetCovering) return false;
    if (!live.budgetHoldNotified) {
      live.budgetHoldNotified = true;
      const waiting = mailboxCount(live);
      sendToSockets(live, { type: 'error', code: budgetBlock.code, message: `${budgetBlock.message} ${waiting} agent event${waiting === 1 ? '' : 's'} will reach the brain after that.` });
    }
    return false;
  }
  /** The mailbox now, if the scheduler would start it (no debounce: it is asked for). */
  async function deliverMailbox(live) {
    if (shuttingDown || live.closing || isStoreClosed()) return null;
    try { if (!await coordination.mailbox.count(live.record.id)) return null; }
    catch (error) {
      if (isStoreClosed(error)) markStoreClosed();
      else log('assistant:mailbox-error', `${live.record.id}: ${error?.message || error}`);
      return null;
    }
    if (shuttingDown || live.closing || isStoreClosed() || !mailboxCount(live) || sessions.get(live.record.id) !== live || live.record.status === 'ended') return Promise.resolve(null);
    if (sessionBusy(live) || live.planCard || nextWork(live) || !mailboxAllowed(live)) { pumpSoon(live); return Promise.resolve(null); }
    return startWork(live, { kind: 'mailbox', gen: null });
  }
  /** The mailbox's turn (the scheduler's 'mailbox' work). */
  async function runMailboxTurn(live) {
    if (shuttingDown || live.closing || isStoreClosed()) return null;
    // Read while it waited (inside the debounce, or while the brain was busy with the turn that waited for it):
    // not news any more.
    await settleRead(live);
    if (shuttingDown || live.closing || isStoreClosed()) return null;
    let batch = null;
    try { batch = await coordination.mailbox.pending(live.record.id, { limit: settings.mailboxItems }); }
    catch (error) {
      log('assistant:mailbox-error', `${live.record.id}: ${error?.message || error}`);
      if (isStoreClosed(error)) { markStoreClosed(); return null; }
      const result = { ok: false, code: error?.code || 'MAILBOX_READ_FAILED', message: error?.message || String(error) };
      if (!shuttingDown && !live.closing) holdMailbox(live, result);
      return result;
    }
    let unread = batch.items;
    let more = batch.more;
    if (!unread.length) { live.mailboxAttempts = 0; scheduleDispose(live); return null; }
    // A decided route whose card carried the owner's computer approval is carried out in a turn of
    // its own: nothing else in the mailbox rides on that approval. The rest waits for the next turn.
    const marked = live.computerRouteGrant?.routeId || null;
    const own = marked ? unread.filter((item) => item?.kind === 'route_decided' && String(item.route?.routeId || '') === marked) : [];
    if (own.length && own.length < unread.length) {
      more += unread.length - own.length;
      unread = own;
    }
    // A route decided with no run attached whose run exists by now is not asked to be dispatched again.
    let sessionRuns = [];
    try { sessionRuns = unread.some((item) => item?.kind === 'route_decided') ? (dispatcher?.list?.({ assistantSessionId: live.record.id, limit: 500 }) || []) : []; } catch { sessionRuns = []; }
    const items = reconcileRouteItems(unread, sessionRuns);
    // A budget change since the brain last saw it rides first (a raise is what released a held mailbox).
    const budgetNote = budgetLine(live);
    const body = formatMailbox(items, { more });
    const text = budgetNote ? `${budgetNote}\n\n${body}` : body;
    sendToSockets(live, { type: 'event', event: { type: 'synabun.mailbox', items } });
    appendTranscript(live.record.id, { at: iso(now()), packet: { type: 'event', event: { type: 'synabun.mailbox', items } } });
    live.mailboxTurn = true;
    // The user picked "here" on a card: that turn does the task, so it starts open.
    const decidedHere = items.some((item) => item.kind === 'route_decided' && item.route?.target?.kind === 'direct' && !(item.runIds || []).length);
    const firstRun = items.find((item) => item.run);
    const taskId = firstRun?.taskId || firstRun?.run?.turns?.find((turn) => turn.n === firstRun.turn)?.taskId || firstRun?.run?.taskId || live.record.taskId || null;
    // The decided "here" routes this turn carries out (one of them may hold the owner's computer approval).
    const computerRoutes = items.filter((item) => item.kind === 'route_decided' && item.route?.target?.kind === 'direct' && !(item.runIds || []).length).map((item) => String(item.route?.routeId || '')).filter(Boolean);
    // The routes the user decided for a worker: the turn stays unrouted, and its refusals name them (assistant-route-gate.js).
    const gateDecided = items.filter((item) => item.kind === 'route_decided' && item.route?.target?.kind === 'dispatch' && item.route?.routeId).map((item) => ({ routeId: String(item.route.routeId), target: item.route.target }));
    let result = null;
    try { result = await runQuery(live, { text, system: true, taskId, gateOpen: decidedHere, gateDecided, computerRoutes, eventIds: items.map((item) => item.eventId).filter(Boolean) }); }
    catch (error) {
      // A start that threw is a start that failed: its events stay open and the retry rules below apply (never a spin).
      log('assistant:mailbox-error', `${live.record.id}: ${error?.message || error}`);
      result = { ok: false, code: 'TURN_FAILED', message: error?.message || String(error) };
    }
    if (result?.ok) {
      // The turn that carries them was started: only now are they acknowledged. A turn that was refused, failed
      // or found the brain busy leaves every one of them open, also across a restart.
      try {
        await coordination.mailbox.ack(live.record.id, items.map((item) => item.eventId).filter(Boolean));
        live.mailboxAttempts = 0;
      } catch (error) {
        log('assistant:mailbox-error', `${live.record.id}: ${error?.message || error}`);
        if (isStoreClosed(error)) markStoreClosed();
        else if (!shuttingDown && !live.closing) holdMailbox(live, { ok: false, code: error?.code || 'MAILBOX_ACK_FAILED', note: 'the mailbox turn was not acknowledged', message: error?.message || String(error) });
      }
      return result;
    }
    live.mailboxTurn = false;
    // A human prompt reached the brain first (ASSISTANT_BUSY): the events go after its turn, whose end pumps. A
    // turn dropped because the session closed needs no retry. Anything else is tried again, then held.
    if (result?.code !== 'ASSISTANT_BUSY' && result?.code !== 'TURN_CANCELLED') holdMailbox(live, result);
    return result;
  }
  async function onDispatchEvent(payload) {
    const run = payload?.run;
    if (!run?.assistantSessionId) return;
    const live = sessions.get(run.assistantSessionId);
    // A session that is gone hears nothing: what was addressed to it is settled, so it does not wait in the store for good.
    if (!live) { await dropMailbox(run.assistantSessionId); return; }
    // The conversation's thread record: its runs, their outcomes and follow-ups.
    try { userContext?.onDispatch(live.record, payload); } catch {}
    if (!live.record.dispatchRunIds?.includes(run.runId)) { live.record.dispatchRunIds = [...(live.record.dispatchRunIds || []), run.runId].slice(-100); touch(live); }
    sendToSockets(live, { type: 'assistant:dispatch', reason: payload.reason, run });
    // A run's steer is part of the conversation: the journal keeps its notice, so a reload draws it where it was.
    if (payload.reason === 'steered' && String(payload.text || '').trim()) {
      appendTranscript(live.record.id, { at: iso(now()), packet: {
        type: 'steered', target: 'run', runId: run.runId, title: String(run.title || '').slice(0, 120),
        text: String(payload.text).slice(0, 500), at: payload.at || iso(now()), interruptedTurn: payload.interruptedTurn === true,
      } });
    }
    scheduleUsage(live.record.id);
    if (payload.reason === 'turn_completed' && (run.outcome === 'done' || run.outcome === 'blocked') && !run.memoryStored) live.obligations.add(run.runId);
    if (payload.reason === 'memory_stored' || run.memoryStored) live.obligations.delete(run.runId);
    if (payload.reason === 'completed' || payload.reason === 'failed' || payload.reason === 'stopped' || payload.reason === 'interrupted') {
      sendToSockets(live, { type: 'event', event: { type: 'synabun.dispatch_result', run, result: run.lastResult || null } });
    }
    // Agents P2: the event is in the coordination log. The dispatcher appended it in the step that changed the run;
    // recording it here again stores nothing (same id), and is what a dispatcher without the service relies on.
    // Which reasons reach the brain, and how urgently, is the service's rule. The store's wake-up schedules the turn.
    const recorded = await coordination.recordDispatch(payload);
    // Already read by the brain (agent_wait in the same turn that dispatched it): no second turn. Only this event is
    // looked at here; the whole mailbox is gone through once, when a turn is composed.
    if (recorded?.delivered && !shuttingDown && !isStoreClosed() && alreadyRead({ kind: payload.reason === 'turn_completed' ? 'result' : payload.reason, turn: payload.turn, run })) {
      try { await coordination.mailbox.ack(live.record.id, [recorded.id]); }
      catch (error) { if (isStoreClosed(error)) markStoreClosed(); }
    }
  }
  async function onRunRemoved(payload) {
    const live = payload?.assistantSessionId ? sessions.get(payload.assistantSessionId) : null;
    if (!live) return;
    const removed = new Set((payload.runIds || []).map(String));
    if (!removed.size) return;
    try { userContext?.onDispatch(live.record, { type: 'assistant:run-removed', runIds: [...removed] }); } catch {}
    for (const runId of removed) {
      live.obligations.delete(runId);
      live.nudgedRuns.delete(runId);
    }
    // A result can be waiting in the mailbox while the user clears its run.
    // Do not let that stale result (or its memory reminder) start another turn.
    if (!shuttingDown && !isStoreClosed()) {
      try { await coordination.mailbox.discard(live.record.id, (item) => removed.has(String(item?.run?.runId || item?.runId || ''))); }
      catch (error) { if (isStoreClosed(error)) markStoreClosed(); }
    }
    if (!mailboxCount(live) && live.mailboxTimer) {
      clearTimeout(live.mailboxTimer);
      live.mailboxTimer = null;
    }
  }
  /**
   * Everything open for a session that no longer exists is settled (nobody will ever read it). Never while the
   * sessions index could not be read: a session this start does not know yet may be there after the next one.
   */
  async function dropMailbox(sessionId) {
    if (!indexReady || shuttingDown || isStoreClosed()) return;
    try { if (await coordination.mailbox.count(sessionId)) await coordination.mailbox.discard(sessionId, null); }
    catch (error) { if (isStoreClosed(error)) markStoreClosed(); }
  }
  /**
   * After a restart: what a session's brain was not told before the server went down is still open in the store,
   * and is delivered now. A session that was removed gets nothing; one that is closed waits until it is opened again.
   */
  async function resumeMailboxes() {
    if (shuttingDown || isStoreClosed()) return;
    let open = [];
    try { open = await coordination.mailbox.sessions(); }
    catch (error) { if (isStoreClosed(error)) markStoreClosed(); return; }
    for (const { sessionId } of open) {
      if (shuttingDown || isStoreClosed()) return;
      const live = sessions.get(sessionId);
      if (!live) { await dropMailbox(sessionId); continue; }
      if (live.record.status === 'ended') continue;
      scheduleMailbox(live, 0);
    }
  }
  async function onPermissionBroadcast(message) {
    const live = message?.assistantSessionId ? sessions.get(message.assistantSessionId) : null;
    if (!live) return;
    if (message.type === 'assistant:permission-request') {
      sendToSockets(live, { type: 'event', event: { type: 'synabun.dispatch_control_request', runId: message.runId, request_id: message.request?.requestId, provider: dispatcher?.get?.(message.runId)?.provider || null, request: message.request } });
    } else if (message.type === 'assistant:permission-resolved') {
      if (!shuttingDown && !isStoreClosed()) {
        try { await coordination.mailbox.discard(live.record.id, (item) => item.run?.runId === message.runId && item.request?.requestId === message.requestId); }
        catch (error) { if (isStoreClosed(error)) markStoreClosed(); }
      }
      sendToSockets(live, { type: 'event', event: { type: 'synabun.dispatch_control_resolved', runId: message.runId, request_id: message.requestId, resolvedBy: message.resolvedBy, behavior: message.behavior } });
    }
  }

  // ── public API ─────────────────────────────────────────────────────────────
  /**
   * Every session list (REST, the socket's list_sessions, the catalog view) reads this: only sessions
   * whose chat started. A draft, or a record nobody ever prompted, is in none of them. `activeRuns`:
   * the workers it dispatched that still run (a removal stops them, and its question says so).
   */
  function listSessions() {
    const runs = new Map();
    try {
      for (const run of dispatcher?.list?.({ activeOnly: true, limit: 500 }) || []) {
        if (run?.assistantSessionId) runs.set(run.assistantSessionId, (runs.get(run.assistantSessionId) || 0) + 1);
      }
    } catch {}
    return [...sessions.values()].filter((live) => !live.draft && !!live.record.chatStartedAt)
      .map((live) => ({ ...view(live), activeRuns: runs.get(live.record.id) || 0 }))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }
  /**
   * The first human prompt (or a provider conversation adopted with `resume`) starts the chat: the
   * record is marked, and a draft becomes a stored session (written now, listed from now on).
   */
  function startChat(live) {
    if (live.record.chatStartedAt && !live.draft) return;
    live.record.chatStartedAt ||= iso(now());
    const wasDraft = live.draft;
    live.draft = false;
    if (live.draftTimer) { clearTimeout(live.draftTimer); live.draftTimer = null; }
    persist({ force: true });
    if (wasDraft) broadcast('assistant:session-created', live);
  }
  /** A draft with no socket attached is removed after settings.draftIdleMs (a page that went and never came back). */
  function armDraftExpiry(live) {
    if (live.draftTimer) { clearTimeout(live.draftTimer); live.draftTimer = null; }
    if (!live.draft || live.sockets.size || shuttingDown || sessions.get(live.record.id) !== live) return;
    live.draftTimer = setTimeout(() => {
      live.draftTimer = null;
      if (!live.draft || live.sockets.size || sessions.get(live.record.id) !== live || sessionBusy(live) || live.closing) return;
      destroySession(live.record.id).catch((error) => log('assistant:draft-expiry', error?.message || String(error)));
    }, settings.draftIdleMs);
    live.draftTimer.unref?.();
  }
  /**
   * Whether closing a session keeps its record (ended, reopenable) or removes it: a session that
   * never held a conversation (no prompt, no turn, no runs, nothing in its transcript, not remote,
   * no work under way) leaves nothing behind.
   */
  function holdsConversation(live) {
    const r = live.record;
    return !!r.chatStartedAt || Number(r.turns) > 0 || (Array.isArray(r.dispatchRunIds) && r.dispatchRunIds.length > 0)
      || !!r.providerSessionId || !!r.providerThreadId || !!r.remote || !!r.channel || Number(r.costUsd) > 0
      || sessionBusy(live) || !!workReserved(live) || transcriptHasEntries(r.id);
  }
  function getSession(id, { transcript = true, limit = 400 } = {}) {
    const live = sessions.get(id);
    if (!live) return null;
    return { ...view(live), transcript: transcript ? readTranscript(id, limit) : undefined, persona: live.personaText || undefined };
  }
  /**
   * `fallback`: the UI's start path — a disabled model starts on its enabled stand-in (reported back) instead of refusing.
   * `channel`: where the conversation happens ('whatsapp'); the persona adapts to it.
   * `internal.remote` ({ channel, level, strictWorkerApprovals, autonomousUntil, computerUse }): an in-process
   * caller (the WhatsApp bridge) starts a remote session (`autonomousUntil` limits Autonomous on a channel
   * other than WhatsApp only: on WhatsApp it has no time limit). REST callers pass only the body, so
   * they cannot. The record is flagged before it is persisted: after a restart without a new
   * registration the session reads as read-only.
   */
  function conversationAccounts(brain, live) {
    return (accountUsage?.list()?.[brain.provider] || []).map(row => {
      const key = providerBinding({ id: live?.record.id, brain: { ...brain, accountId: row.id } });
      const limit = live?.record.accountLimits?.[key];
      return limit && (!limit.resetsAt || limit.resetsAt > now())
        ? { ...row, usage: { ...row.usage, limited: true, resetsAt: limit.resetsAt ? iso(limit.resetsAt) : null } } : row;
    });
  }
  async function resolveAutoAccount(brain, live = null) {
    if (brain.accountId !== 'auto' || !['claude-code', 'codex'].includes(brain.provider)) return brain;
    await accountUsage?.refresh(brain.provider);
    const rows = conversationAccounts(brain, live);
    const key = brain.provider === 'codex' ? 'codexAccount' : 'claudeAccount';
    const { row, reason } = chooseUsageAccount(rows, 'auto', configStore?.workers?.()?.[key] || 'default');
    if (!row) throw Object.assign(new Error('Auto requires a signed-in subscription account.'), { code: 'ACCOUNT_NO_SUBSCRIPTION', status: 409 });
    if (reason === 'accounts_all_limited') {
      const reset = row.usage?.resetsAt;
      throw Object.assign(new Error(`All signed-in ${brain.provider === 'codex' ? 'Codex' : 'Claude'} subscriptions are limited. ${reset ? `Soonest reset: ${reset}.` : 'Reset time is unknown.'} This chat is preserved; retry after reset or choose another provider.`), { code: 'ACCOUNTS_ALL_LIMITED', status: 409, resetsAt: reset || null });
    }
    return { ...brain, accountId: row.id, accountPolicy: 'auto' };
  }
  /** A conversation held from WhatsApp (bridge-made: `channel`, `remote.channel`). */
  function isPhoneSession(live) { return (live.record.channel || live.record.remote?.channel || null) === 'whatsapp'; }
  /**
   * Whether a WhatsApp conversation's account (Claude Code, Codex; not on Auto) moves to Auto · most
   * usage left before this turn. Nobody on a phone can switch an account that ran out, so there the
   * account follows usage within what was chosen (docs/whatsapp.md → The account):
   * - an account that cannot run moves: removed, signed out, or limited (its usage reading, or a limit
   *   this conversation hit: conversationAccounts);
   * - the Default account moves while there is no provider conversation yet (a new conversation, or
   *   one just switched to this provider): the panel's untouched brain names Default too, so it is
   *   no deliberate choice, and Auto keeps it whenever it has the most usage left;
   * - an API-key account stays (a configuration, with no quota), and so does a named subscription
   *   with usage left, and Default once its provider conversation exists (continuity).
   */
  function phoneAccountMoves(live, rows) {
    const active = rows.find(row => row.id === (live.record.brain.accountId || 'default'));
    if (!active) return true;
    if (active.mode === 'apiKey' || active.mode === 'api') return false;
    if (active.signedIn === false || active.usage?.limited === true) return true;
    const fresh = !live.brain && !live.record.providerSessionId && !live.record.providerThreadId;
    return fresh && active.id === 'default' && active.mode === 'subscription' && active.signedIn === true;
  }
  /**
   * The account a new session starts on. Auto picks the subscription with the most usage left
   * now, also when the brain names an account an earlier pick chose (the panel's last-used
   * brain, which "Same as the Assistant" on WhatsApp copies): a new session has no provider
   * conversation to keep. When nothing can be picked now (no signed-in subscription, all
   * limited) the named account stays, and the first turn's account check says why it cannot run.
   */
  async function startingAccount(brain) {
    if (brain.accountPolicy !== 'auto' || brain.accountId === 'auto' || !['claude-code', 'codex'].includes(brain.provider)) return resolveAutoAccount(brain);
    try { return await resolveAutoAccount({ ...brain, accountId: 'auto' }); }
    catch (error) {
      if (error?.code !== 'ACCOUNT_NO_SUBSCRIPTION' && error?.code !== 'ACCOUNTS_ALL_LIMITED') throw error;
      return brain;
    }
  }
  async function createSession({ brain = {}, label = null, cwd = null, windowId = null, fallback = false, channel = null, draft = false } = {}, internal = {}) {
    if (brain?.mcpProfile !== undefined) throw Object.assign(new Error('Use tools: [group ids].'), { code: 'MCP_PROFILE_REMOVED', status: 400 });
    const id = `assistant-${randomUUID()}`;
    const requested = normalizeSessionBrain({ ...brain, cwd: brain?.cwd || cwd || settings.defaultBrain.cwd || PACKAGE_ROOT }, settings.defaultBrain, { catalog: catalog?.peek?.() || null });
    const enabled = await enabledBrain(requested, { fallback: fallback === true, named: !!brain?.model });
    const normalized = await startingAccount(enabled.brain);
    const record = {
      id, brain: normalized, title: label ? clip(label, 60) : DEFAULT_SESSION_TITLE, project: detectProject(normalized.cwd) || 'global',
      createdAt: iso(now()), updatedAt: iso(now()), lastActiveAt: null, status: 'idle', providerSessionId: null, providerThreadId: null,
      costUsd: 0, lastReportedCost: 0, dispatchRunIds: [], memoryGeneration: 1, windowId: windowId || null, turns: 0, taskId: null, usageState: {},
    };
    if (channel) record.channel = String(channel).trim().toLowerCase().slice(0, 40) || null;
    const live = makeLive(record);
    sessions.set(id, live);
    const remote = internal && typeof internal === 'object' && internal.remote && typeof internal.remote === 'object' ? internal.remote : null;
    if (remote) {
      const remoteChannel = String(remote.channel || record.channel || 'whatsapp');
      record.remote = { channel: remoteChannel, since: iso(now()), modes: { permissionMode: normalized.permissionMode || 'default', planMode: normalized.planMode === true } };
      record.computerUse = false;
      live.creating = true;
      // Every reader of the registry (dispatcher, bridge, API) sees the brain: Codex / OpenCode read as read-only.
      try { remotePolicy.setSessionBrain?.(id, normalized.provider); } catch {}
      try {
        remotePolicy.registerSessionPolicy(id, { level: remote.level, channel: remoteChannel, strictWorkerApprovals: remote.strictWorkerApprovals === true, autonomousUntil: remote.autonomousUntil ?? null, paused: remote.paused === true, computerUse: remote.computerUse === true });
      } catch (error) {
        // Never a remote session without a level: flagged, it reads as read-only.
        log('assistant:remote-policy', `${id}: registration failed (${error?.message || error}); read-only`);
        try { remotePolicy.markRemote?.(id, { channel: remoteChannel }); } catch {}
      }
      live.creating = false;
      record.brain = clampedBrain(live, record.brain);
    }
    // `draft` (a panel's new session, POST /sessions): stored and announced by its first prompt
    // (startChat); until then it lives here only, and is removed when it is closed or left (armDraftExpiry).
    // A remote session is never one: its bridge sends the prompt it was made for.
    if (draft === true && !remote && !record.channel) {
      live.draft = true;
      armDraftExpiry(live);
    } else {
      persist({ force: true });
      broadcast('assistant:session-created', live);
    }
    return enabled.fallback ? { ...view(live), fallback: enabled.fallback } : view(live);
  }
  function applyRouteMode(live, mode) {
    const normalized = mode === null || mode === undefined || mode === '' ? null : normalizeRouteMode(mode);
    if (mode && !normalized) { const error = new Error(`Unknown route mode ${mode}`); error.code = 'ROUTE_MODE_INVALID'; error.status = 400; throw error; }
    live.record.routing = { ...(live.record.routing || {}), mode: normalized };
  }
  /** null, '' or an unknown value clears the session's own level: it reads as the default. */
  function applyTestDensity(live, level) {
    live.record.testDensity = normalizeTestDensity(level, null);
  }
  /** agents-p4: null, '' or an unknown value clears the session's own level: it reads as the default (Solo). */
  function applyAgentDensity(live, level) {
    live.record.agentDensity = normalizeAgentDensity(level, null);
  }
  function applyComputerUse(live, enabled) {
    // A remote session's computer use is not a per-conversation choice: the owner's switch and
    // the level decide (remoteComputerUse). A PATCH, the socket and updateSession change nothing.
    if (remotePolicyFor(live)) return;
    const value = enabled === null || enabled === undefined ? null : !!enabled;
    live.record.computerUse = value;
    const enabledNow = computerEffective(live.record);
    try { desktop?.onSessionToggle?.(live.record.id, enabledNow); } catch {}
    if (!enabledNow && live.record.brain.provider === 'codex' && live.desktopGrant) {
      desktop.revokeFor({ token: live.desktopGrant });
      live.desktopGrant = null;
    }
  }
  async function withSessionUpdate(live, apply) {
    const previous = live.switching;
    const pending = (async () => {
      if (previous) await previous.catch(() => {});
      return apply();
    })();
    live.switching = pending;
    try { return await pending; } finally { if (live.switching === pending) live.switching = null; }
  }
  async function updateSession(id, patch = {}, internal = {}) {
    const live = sessions.get(id);
    return live ? withSessionUpdate(live, () => applySessionUpdate(id, patch, internal)) : null;
  }
  async function applySessionUpdate(id, patch = {}, { fromTurn = false } = {}) {
    const live = sessions.get(id);
    if (!live) return null;
    // A rename (tab, float header, sidepanel ✎) is the session's one name: every list reads it
    // here, and `userRenamed` tells a host to reopen the session under it. Calling it "SynaBun"
    // again gives the name up: the next prompt titles it, as for a session never renamed. The
    // mark stays, as `false`: a host holding the old name with a saved tab must not write it back
    // (no mark at all means a rename the record never heard of, which a host does write).
    const renamed = typeof patch.title === 'string' ? clip(patch.title, 60) : '';
    if (renamed && renamed !== DEFAULT_SESSION_TITLE) { live.record.title = renamed; live.record.userRenamed = true; }
    else if (renamed && live.record.userRenamed) { live.record.title = DEFAULT_SESSION_TITLE; live.record.userRenamed = false; }
    if (patch.routing && typeof patch.routing === 'object' && 'mode' in patch.routing) applyRouteMode(live, patch.routing.mode);
    if ('computerUse' in patch) applyComputerUse(live, patch.computerUse);
    if ('testDensity' in patch) applyTestDensity(live, patch.testDensity);
    if ('agentDensity' in patch) applyAgentDensity(live, patch.agentDensity); // agents-p4
    if (patch.brain && typeof patch.brain === 'object') {
      // A provider switch that names no model starts from the new provider's
      // default, never from the old provider's model id. The same for the account: an
      // id is one provider's (a Claude account id means nothing to Codex), so a switch
      // that names none runs on the new provider's Default account.
      const switching = BRAIN_PROVIDERS.has(patch.brain.provider) && patch.brain.provider !== live.record.brain.provider;
      const base = switching
        ? { ...live.record.brain, ...(!patch.brain.model ? { model: null } : {}), accountId: null, accountPolicy: 'manual' }
        : live.record.brain;
      // Public picker updates use arrays; stored records still convert on read.
      const input = { ...base, ...patch.brain, model: patch.brain.model || base.model };
      if (patch.brain.mcpProfile !== undefined) throw Object.assign(new Error('Use tools: [group ids].'), { code: 'MCP_PROFILE_REMOVED', status: 400 });
      let next = normalizeSessionBrain(input, base, { catalog: catalog?.peek?.() || null });
      // An effort the panel cleared (its Auto row: `effort: null`) is the model's default. normalizeBrain
      // would fall back to the one before it, and Off (`none`, no thinking) or a level would stay on.
      if (Object.hasOwn(patch.brain, 'effort') && (patch.brain.effort === null || patch.brain.effort === '')) next = { ...next, effort: null };
      if (switching || patch.brain.accountId) next.accountPolicy = patch.brain.accountId === 'auto' || (!switching && patch.brain.accountPolicy === 'auto') ? 'auto' : 'manual';
      next = await resolveAutoAccount(next, live);
      const modelChanged = next.model !== live.record.brain.model || next.provider !== live.record.brain.provider;
      if (modelChanged) next = (await enabledBrain(next)).brain;
      // A remote session keeps what was asked for and runs what its level allows.
      if ('permissionMode' in patch.brain || 'planMode' in patch.brain) next = clampModeWrite(live, next);
      else next = clampedBrain(live, next);
      const providerChanged = patch.restartBrain === true || next.provider !== live.record.brain.provider || next.accountId !== live.record.brain.accountId || next.cwd !== live.record.brain.cwd || JSON.stringify(next.tools) !== JSON.stringify(live.record.brain.tools);
      const accountChanged = next.provider !== live.record.brain.provider || next.accountId !== live.record.brain.accountId;
      if (accountChanged && (live.running || live.brain?.isBusy?.() || (!fromTurn && live.turnPending > 0))) {
        throw Object.assign(new Error('Finish or stop the current turn before switching accounts.'), { code: 'ASSISTANT_BUSY', status: 409 });
      }
      // Dispose under the OLD account: identity, meter and late callbacks belong to it.
      if (providerChanged) {
        await disposeBrain(live, 'switched');
        continuity.engine.stop(id);
        const { provider, model } = live.record.brain;
        endProviderSession(live, next.provider !== provider ? 'provider' : accountChanged ? 'account' : 'switch', { provider, model: model || null });
      }
      // A usage limit is the account's: another provider or account starts without the notice.
      if (next.provider !== live.record.brain.provider || next.accountId !== live.record.brain.accountId) setLimit(live, null, { remember: false });
      if (isPlanningLive(live) && !next.planMode) live.gate?.startTurn({ carry: true });
      live.record.brain = next;
      // The panel's brain names its working folder `project` and never sends `cwd`. A project picked
      // there (the toolbar's Working project, the empty state's picker) moves the folder the way a
      // prompt's cwd does (runTurn): a brain that is running keeps its conversation and gets the folder
      // with its next turn; one not started yet starts there, with it as its Default project.
      const folder = !patch.brain.cwd && typeof patch.brain.project === 'string' ? patch.brain.project.trim() : '';
      if (folder && folder !== next.cwd) live.record.brain = { ...next, cwd: folder };
      live.record.project = detectProject(live.record.brain.cwd) || live.record.project || 'global';
      if (providerChanged) {
        // Always a new provider session on a switch (including switching back). An old account's
        // session may predate turns or worker results now in this chat's journal (endProviderSession, above).
        if (live.record.usageState) delete live.record.usageState[next.provider === 'claude-code' ? 'claude' : next.provider];
        live.record.status = live.planCard ? 'awaiting' : 'idle';
        // Route cards the last brain asked for stay open, for this one.
        try { router?.brainChanged?.(live.record.id); } catch {}
        // A remote session's level follows its brain (a switch to Codex / OpenCode is read-only at once).
        try { remotePolicy?.setSessionBrain?.(live.record.id, next.provider); } catch {}
      } else if (live.brain) {
        if (next.permissionMode !== (patch.previousPermissionMode || null) || typeof patch.brain.planMode === 'boolean') { try { await live.brain.setPermissionMode?.(next.permissionMode, { planMode: next.planMode === true }); } catch {} }
      }
    }
    touch(live);
    broadcast('assistant:session-updated', live);
    sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'updated' });
    return view(live);
  }
  /**
   * Nothing pending outlives a session, and closing starts before anything
   * awaits (one close at a time). A new generation drops the queued work, every
   * turn still on its way to the brain (a prompt being set up and the mailbox
   * too: runTurn) with its busy count, and the plan card. Until the brain is gone
   * (`closing`, → the call that ends it) nothing starts and no prompt is taken,
   * and a socket that attaches waits (handleWebSocket): the session reopens clean.
   */
  async function endSessionWork(live) {
    while (live.closing) await live.closing;
    let done = null;
    live.closing = new Promise((resolve) => { done = resolve; });
    newGeneration(live, 'brain_disposed');
    live.closedGen = live.gen;
    live.turnPending = 0;
    live.prompting = null;
    live.workActive = null;
    if (live.workTimer) { clearTimeout(live.workTimer); live.workTimer = null; }
    live.gateNudge = null;
    return () => { live.closing = null; done(); };
  }
  async function closeSession(id) {
    const live = requireLive(id);
    // Never chatted in (a draft, a record nobody prompted): closing it leaves nothing behind.
    if (!holdsConversation(live)) {
      const gone = { ...view(live), status: 'destroyed', removed: true };
      await destroySession(id);
      return gone;
    }
    const closed = await endSessionWork(live);
    try {
      await disposeBrain(live, 'closed');
      continuity.engine.release(id);
      live.record.status = 'ended';
      touch(live);
      persist({ force: true });
      // The conversation's thread memory is written now (not awaited: an embedding and a write).
      try { userContext?.sessionClosed(id); } catch {}
      broadcast('assistant:session-ended', live);
    } finally { closed(); }
    return view(live);
  }
  async function destroySession(id) {
    const live = sessions.get(id);
    if (!live) return false;
    const closed = await endSessionWork(live);
    try {
      if (sessions.get(id) !== live) return false; // another removal got there first
      if (live.draftTimer) { clearTimeout(live.draftTimer); live.draftTimer = null; }
      if (live.disposeTimer) { clearTimeout(live.disposeTimer); live.disposeTimer = null; }
      continuity.engine.forget(id);
      await disposeBrain(live, 'closed');
      for (const ws of live.sockets) { try { ws.close(1000, 'session destroyed'); } catch {} }
      sessions.delete(id);
      if (live.mailboxTimer) { clearTimeout(live.mailboxTimer); live.mailboxTimer = null; }
      if (live.mailboxRetryTimer) { clearTimeout(live.mailboxRetryTimer); live.mailboxRetryTimer = null; }
      await dropMailbox(id);
      const usageTimer = usageTimers.get(id);
      if (usageTimer) clearTimeout(usageTimer);
      usageTimers.delete(id);
      usageSentAt.delete(id);
      metered('drop', () => usage?.dropSession?.(id));
      try { userContext?.sessionDestroyed(id); } catch {}
      try { remotePolicy?.forgetSession?.(id); } catch {}
      try { rmSync(resolve(dataDir, 'assistant', id), { recursive: true, force: true }); } catch {}
      persist({ force: true });
      broadcast('assistant:session-ended', live, { destroyed: true });
    } finally { closed(); }
    return true;
  }
  /**
   * The Sessions menu's Remove (DELETE /api/assistant/sessions/:id): the session goes for good, in
   * every host and list, and its work goes with it: the workers it dispatched that still run are
   * stopped (no orphaned run is left), then the running turn and the brain (destroySession). Only
   * the record, its transcript and its usage journal are removed: memories made from it (its
   * assistant-threads record included) stay, and so do the dispatcher's records of its runs.
   */
  async function removeSession(id) {
    const live = sessions.get(String(id || ''));
    if (!live) return { removed: false, stoppedRuns: [] };
    let stoppedRuns = [];
    try {
      const result = await dispatcher?.killAll?.({ assistantSessionId: live.record.id, reason: 'session_removed' });
      stoppedRuns = Array.isArray(result?.stopped) ? result.stopped : [];
    } catch (error) { log('assistant:remove', `${live.record.id}: stopping its runs failed (${error?.message || error})`); }
    const removed = await destroySession(live.record.id);
    return { removed, stoppedRuns };
  }
  /**
   * MCP terminal pin → assistant session id. Claude brains pin the session id
   * itself; the OpenCode brain pins `assistant-oc-<24>` (its isolated serve).
   */
  function resolveTerminal(pin) {
    if (!pin) return null;
    if (sessions.has(pin)) return pin;
    for (const [id, live] of sessions) {
      if (live.brain?.termId === pin) return id;
      if (/^assistant-oc-/.test(pin) && `assistant-oc-${String(id).replace(/^assistant-/, '').slice(0, 24)}` === pin) return id;
    }
    return null;
  }
  // Why the Claude account a brain names cannot run now ('' when it can, or when that is not known yet).
  function claudeAccountUnusable(accountId) {
    try { return claudeAccounts?.unusableReason?.(accountId || 'default') || ''; } catch { return ''; }
  }
  function codexAccountUnusable(accountId) {
    try { return codexAccounts?.unusableReason?.(accountId || 'default') || ''; } catch { return ''; }
  }
  function accountInUse(provider, accountId) {
    for (const live of sessions.values()) {
      if (live.brain && live.record.brain?.provider === provider && (live.record.brain?.accountId || 'default') === accountId) return true;
    }
    return false;
  }
  function ownsIsolatedServe(termId) {
    for (const live of sessions.values()) if (live.brain?.termId === termId) return true;
    return false;
  }
  function noteDispatch(sessionId, runId) {
    const live = sessions.get(sessionId);
    if (!live || live.record.dispatchRunIds?.includes(runId)) return;
    live.record.dispatchRunIds = [...(live.record.dispatchRunIds || []), runId].slice(-100);
    touch(live);
  }

  // ── programmatic surface (the WhatsApp bridge; the socket uses the same paths) ──
  /** Every packet any session sends, as { sessionId, packet }. Returns the unsubscribe. */
  function observe(listener) {
    if (typeof listener !== 'function') throw new Error('observe requires a function');
    packetObservers.add(listener);
    return () => packetObservers.delete(listener);
  }
  /** Something runs, or the approved plan's turn or a compact is waiting to (a prompt would be refused). */
  function isBusy(id) { const live = sessions.get(String(id || '')); return sessionBusy(live) || (!!live && !!workReserved(live)); }
  /**
   * The session whose live brain holds this credential (whatsapp_send_file's caller identity:
   * BRAIN_CREDENTIAL_RE), or null. Only a well-formed value is compared, in constant time and
   * against every live brain, so neither a match nor its position shows in the time taken.
   */
  function sessionForBrainCredential(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!BRAIN_CREDENTIAL_RE.test(text)) return null;
    const given = createHash('sha256').update(text).digest();
    let found = null;
    for (const [id, live] of sessions) {
      if (!live.brain || typeof live.brainCredential !== 'string') continue;
      const held = createHash('sha256').update(live.brainCredential).digest();
      if (timingSafeEqual(given, held) && found === null) found = id;
    }
    return found;
  }
  /** The session's remote policy (lib/remote-policy.js), or null. */
  function sessionPolicy(id) { const live = sessions.get(String(id || '')); return live ? remotePolicyFor(live) : null; }
  /** Where the session's conversation happens: 'whatsapp' (WhatsApp Link), or null for the panel. */
  function sessionChannel(id) { const live = sessions.get(String(id || '')); return live ? (live.record.channel || live.record.remote?.channel || null) : null; }
  /**
   * A human prompt from outside the panel → { ok:true } or { ok:false, code, message }.
   * `requireIdle` refuses while anything runs (ASSISTANT_BUSY) instead of queueing
   * behind it; `untrusted` marks text the owner did not write (capped at ask).
   */
  async function submit(id, { text = '', images = [], origin = 'api', requireIdle = true, untrusted = false, authority = null } = {}) {
    const live = sessions.get(String(id || ''));
    if (!live) return { ok: false, code: 'SESSION_NOT_FOUND', message: `Unknown assistant session ${id}` };
    if (live.record.status === 'ended' || live.closing) return { ok: false, code: 'SESSION_ENDED', message: 'This assistant session was closed.' };
    if (requireIdle && isBusy(live.record.id)) return { ok: false, code: 'ASSISTANT_BUSY', message: 'The assistant is still working; wait for the turn to finish or stop it.' };
    const pictures = (Array.isArray(images) ? images : []).filter((img) => img && img.base64).map((img) => ({ base64: String(img.base64), mediaType: String(img.mediaType || 'image/jpeg') }));
    try {
      return await runQuery(live, { text, images: pictures, origin: String(origin || 'api'), untrusted: untrusted === true, authority });
    } catch (error) {
      return { ok: false, code: error?.code || 'BRAIN_START_FAILED', message: error?.message || String(error) };
    }
  }
  /**
   * Stop the running turn (the panel's Stop, WhatsApp's /stop): everything
   * pending for the session goes too. A new generation drops the queued work
   * (the approved plan's turn, a revision, a continuation, the nudge, a queued
   * compact) and a turn still on its way to the brain (a slow brain start
   * included), and closes the plan card (late answers are refused), which
   * releases its hold: the mailbox goes on. The in-turn route cards close.
   */
  async function stopTurn(id, { origin = 'api', force: forced = false, forceAfterFailures = 0 } = {}) {
    const live = sessions.get(String(id || ''));
    if (!live) return { ok: false, code: 'SESSION_NOT_FOUND', message: `Unknown assistant session ${id}` };
    // `forceAfterFailures` (WhatsApp's /stop, which has no "Stop anyway" button): this Stop is a Stop anyway once
    // that many Stops of THIS turn failed (live.stopFailures is reset when a turn ends), never because of an earlier turn.
    const force = forced === true || (Number(forceAfterFailures) > 0 && (live.stopFailures || 0) >= Number(forceAfterFailures));
    // A Stop the brain may fail (an OpenCode command in the background to end) tears the turn down only once it
    // worked: a failed one leaves the turn, its queue and its cards as they were (the command still runs).
    const mayFail = !force && live.brain?.stopMayFail?.() === true;
    const tearDown = () => {
      newGeneration(live, 'stopped');
      // A remote session: computer use stops with the turn, before the brain is even asked to (its
      // approval, its open request, the live grant; an action in progress is aborted).
      endComputerTurn(live, 'stopped');
      try { router?.cancelForSession?.(live.record.id, 'aborted', { origins: BRAIN_CARD_ORIGINS }); } catch {}
    };
    if (!mayFail) tearDown();
    if (origin !== 'ui') log('assistant:stop', `${live.record.id}: turn stopped from ${origin}${force ? ' (stop anyway)' : ''}`);
    let stopped = null;
    try { stopped = await live.brain?.abort?.(force ? { force: true } : undefined); } catch (error) {
      const message = error?.message || String(error);
      if (error?.code !== 'SHELL_STOP_FAILED') return { ok: false, code: 'STOP_FAILED', message };
      // The turn goes on: every panel of the session hears which command still runs and why, and from the second
      // failure of this turn on it offers "Stop anyway" (abort with `force`).
      const failures = (live.stopFailures || 0) + 1;
      live.stopFailures = failures;
      const shells = Array.isArray(error.shells) ? error.shells.map((shell) => ({ id: String(shell?.id || ''), command: String(shell?.command || ''), reason: String(shell?.reason || '') })) : [];
      const packet = { type: 'stop_failed', code: 'SHELL_STOP_FAILED', message, shells, failures, canForce: failures >= 2 };
      sendToSockets(live, packet);
      return { ok: false, code: 'STOP_FAILED', message, shells, failures, canForce: failures >= 2 };
    }
    if (mayFail) tearDown();
    live.stopFailures = 0;
    const abandoned = Array.isArray(stopped?.abandoned) ? stopped.abandoned.map((shell) => ({ id: String(shell?.id || ''), command: String(shell?.command || '') })) : [];
    if (abandoned.length) sendToSockets(live, { type: 'stop_abandoned', shells: abandoned });
    return { ok: true, ...(abandoned.length ? { abandoned } : {}) };
  }
  /**
   * Steer the session's own brain (direct work done here): the user changed what its turn is doing. A turn in flight
   * is stopped the way Stop stops it (its queued work, its open cards and a computer-use action in progress go; tool
   * calls already done stay done), every panel hears a `steered` notice, and the steer is the next human prompt,
   * under STEER_BRAIN_LINE so the model knows its previous turn was cut. An idle brain gets the text as a plain
   * prompt. → { ok, target: { kind: 'brain' }, interruptedTurn } or { ok: false, code, message }.
   */
  async function steerBrain(id, { text = '', origin = 'ui', authority = null, automation = false } = {}) {
    const live = sessions.get(String(id || ''));
    if (!live) return { ok: false, code: 'SESSION_NOT_FOUND', message: `Unknown assistant session ${id}` };
    if (live.record.status === 'ended' || live.closing) return { ok: false, code: 'SESSION_ENDED', message: 'This assistant session was closed.' };
    const message = String(text || '').trim();
    if (!message) return { ok: false, code: 'MESSAGE_REQUIRED', message: 'text is required' };
    const interruptedTurn = isBusy(live.record.id);
    if (interruptedTurn) {
      const stopped = await stopTurn(live.record.id, { origin: `steer:${origin}` });
      if (!stopped.ok) return stopped;
      // The cut turn must end before the next prompt can go (a Codex / OpenCode brain refuses one mid-turn).
      const deadline = now() + settings.steerSettleMs;
      while (now() < deadline && (live.running || live.prompting !== null || (Number(live.turnPending) || 0) > 0)) {
        await new Promise((done) => { const timer = setTimeout(done, 25); timer.unref?.(); });
      }
    }
    const at = iso(now());
    const notice = { type: 'steered', target: 'brain', text: message.slice(0, 500), at, interruptedTurn };
    sendToSockets(live, notice);
    appendTranscript(live.record.id, { at, packet: notice });
    log('assistant:steer', `${live.record.id}: brain steered from ${origin}${interruptedTurn ? ' (turn interrupted)' : ''}`);
    const prompt = interruptedTurn ? `${STEER_BRAIN_LINE}\n${message}` : message;
    let sent;
    try { sent = await runQuery(live, { text: prompt, images: [], origin: String(origin || 'ui'), authority, automation }); }
    catch (error) { sent = { ok: false, code: error?.code || 'BRAIN_START_FAILED', message: error?.message || String(error) }; }
    if (sent && sent.ok === false) return { ...sent, interruptedTurn };
    return { ok: true, target: { kind: 'brain' }, interruptedTurn };
  }
  function endBrokerTurn(live) {
    live.brokerLaunch = null;
    live.brokerRequest?.abort();
    live.brokerRequest = null;
    live.brokerApproval?.finish(false);
  }

  function askBroker(live, name, input, signal) {
    return new Promise(resolve => {
      if (signal.aborted || live.brokerApproval || !live.running) return resolve({ behavior:'deny' });
      const rid = 'broker-' + randomUUID();
      const card = { type:'control_request', request_id:rid, request:{ subtype:'can_use_tool', tool_name:name, input } };
      const cancel = () => finish(false);
      function finish(approved) {
        if (live.brokerApproval?.rid !== rid) return;
        signal.removeEventListener('abort',cancel);
        live.brokerApproval = null;
        live.pendingControls.delete(rid);
        if (live.record.status === 'awaiting' && !live.pendingControls.size) live.record.status = live.running ? 'running' : 'idle';
        controlResolved(live,rid,approved ? 'ui' : 'cancelled');
        resolve({behavior:approved ? 'allow' : 'deny'});
      }
      live.brokerApproval = {rid,finish};
      live.pendingControls.set(rid,card);
      live.record.status = 'awaiting';
      signal.addEventListener('abort',cancel,{once:true});
      sendToSockets(live,card);
    });
  }

  function controlResolved(live, requestId, origin) {
    sendToSockets(live, { type: 'control_resolved', request_id: requestId, origin: String(origin || 'ui') });
  }
  /**
   * Answer an open card of this session: a route card (the router), a clarify
   * card (the clarifier) or the brain's own request, which must be pending — an
   * unknown id never reaches the brain, and a card of another session is unknown
   * here. → { ok, kind, code?, message? }; on success every socket hears
   * control_resolved with the origin.
   *
   * `superseded` (an option, with a denial): the card closes because the user
   * wrote something else instead of answering it (the WhatsApp bridge). Nothing
   * is approved, and it is not the user's own "no": a route is cancelled without
   * a "declined" event, a clarify round without "go with your assumptions". Only
   * an in-process caller can pass it: a `superseded` key inside a response (a
   * socket, the REST API, a brain) is dropped and never honoured.
   */
  async function answerControl(id, requestId, response = {}, { origin = 'ui', superseded: movedOn = false, authority = null } = {}) {
    const live = sessions.get(String(id || ''));
    if (!live) return { ok: false, code: 'SESSION_NOT_FOUND', message: `Unknown assistant session ${id}` };
    const rid = String(requestId ?? '');
    if (!rid) return { ok: false, code: 'REQUEST_ID_REQUIRED', message: 'request_id is required' };
    const { superseded: _dropped, ...inner } = response && typeof response === 'object' ? response : {};
    const superseded = movedOn === true && (inner.decline === true || inner.behavior === 'deny');
    const sid = live.record.id;
    // Route cards are answered by the router and never reach the brain.
    if (router?.owns?.(rid, sid) || router?.closedRoute?.(rid, sid)) {
      if (superseded && typeof router.cancel === 'function') {
        controlResolved(live, rid, origin);
        router.cancel(rid, 'superseded', { sessionId: sid });
        return { ok: true, kind: 'route', superseded: true };
      }
      let decided = null;
      try { decided = await router.answer(rid, inner, { origin, sessionId: sid, authority }); }
      catch (error) { return { ok: false, kind: 'route', code: error?.code || 'ROUTE_INVALID', message: error?.message || String(error) }; }
      // A "do it here" pick whose turn is gone (routerContinue refused it): the
      // router closed the card as expired on every host, and nothing was approved.
      if (decided?.status === 'expired') {
        return { ok: false, kind: 'route', code: 'ROUTE_EXPIRED', reason: decided.reason || 'expired', message: 'That route card expired: a newer message, a Stop or closing the session came after its turn, so nothing was approved.' };
      }
      controlResolved(live, rid, origin);
      return { ok: true, kind: 'route' };
    }
    // Clarify cards are answered by the clarifier; the brain hears it in its tool result or its mailbox.
    if (clarifier?.owns?.(rid, sid)) {
      if (superseded && typeof clarifier.cancel === 'function') {
        controlResolved(live, rid, origin);
        clarifier.cancel(rid, 'superseded', { sessionId: sid });
        return { ok: true, kind: 'clarify', superseded: true };
      }
      try { clarifier.answer(rid, inner, { origin, sessionId: sid }); }
      catch (error) { return { ok: false, kind: 'clarify', code: error?.code || 'CLARIFY_INVALID', message: error?.message || String(error) }; }
      controlResolved(live, rid, origin);
      return { ok: true, kind: 'clarify' };
    }
    // Computer use of a WhatsApp session is granted on the owner's phone only (the bridge's match,
    // proved by its capability): an "allow" from anyone else, whatever origin it names, is refused
    // here, before the request is touched. It stays open.
    if (live.computerAsk?.requestId === rid && !fromPhone(authority) && inner.behavior === 'allow') {
      return { ok: false, kind: 'computer', code: 'COMPUTER_PHONE_ONLY', message: sayMachine('Controlling the Mac from a WhatsApp conversation is approved on the owner\'s phone only. It can be denied here.') };
    }
    if (live.brokerApproval?.rid === rid) {
      if (origin !== 'ui' || !live.pendingControls.has(rid)) return { ok:false, code:'UI_ONLY' };
      live.brokerApproval.finish(inner.behavior === 'allow' && !movedOn);
      return { ok:true, kind:'permission' };
    }
    const pending = live.pendingControls.get(rid);
    if (!pending) {
      // A plan card a newer turn replaced (or that expired): its plan is not the one to approve.
      const closed = live.closedPlanCards.get(rid);
      if (closed) {
        const message = closed === 'superseded'
          ? 'That plan card expired: a newer message replaced it, so nothing was approved.'
          : closed === 'stopped' ? 'That plan card was closed by Stop, so nothing was approved.' : 'That plan card expired, so nothing was approved.';
        return { ok: false, kind: 'plan', code: 'PLAN_CARD_CLOSED', reason: closed, message };
      }
      return { ok: false, kind: 'brain', code: 'CONTROL_UNKNOWN', message: `No open request ${rid} in this session.` };
    }
    live.pendingControls.delete(rid);
    clearControlTimer(live, rid);
    // A remote turn's "control your Mac for this?" request: the runtime's own, claimed and settled
    // in this same synchronous step (the brain's waiting calls get the answer from here).
    const ask = live.computerAsk?.requestId === rid ? live.computerAsk : null;
    if (ask) {
      // Closed because the owner wrote something else (`movedOn`): never a grant, whatever the response says.
      const granted = settleComputerAsk(live, ask, inner.behavior === 'allow' && movedOn !== true, { origin, message: inner.message, authority });
      controlResolved(live, rid, origin);
      return { ok: true, kind: 'computer', granted };
    }
    // The runtime's own plan card (a Codex / OpenCode plan turn that ended) never reaches the brain.
    const card = live.planCard?.requestId === rid ? live.planCard : null;
    if (card) {
      answerPlanCard(live, card, inner, { superseded });
      controlResolved(live, rid, origin);
      return { ok: true, kind: 'plan' };
    }
    // An answer to the brain's own question card joins the request's brief.
    try { clarifier?.onNativeAnswer?.(live.record.id, { requestId: rid, response: inner }); } catch {}
    // A plan approved on the desktop may run even in a read-only remote session (this turn only).
    const tool = String(pending.request?.tool_name || pending.request?.toolName || '');
    if (origin === 'ui' && tool === 'ExitPlanMode' && inner.behavior === 'allow') live.planApprovedByDesktop = true;
    // Plan mode ends before the brain hears the approval (Claude continues in the same turn).
    if (tool === 'ExitPlanMode' && inner.behavior === 'allow') approvePlan(live, inner.planDecision || null);
    live.brain?.respondControl?.(rid, inner);
    controlResolved(live, rid, origin);
    return { ok: true, kind: 'brain' };
  }
  /** Answer a worker's permission request of this session; the run records `origin` as who resolved it. */
  function answerDispatchControl(id, runId, requestId, response = {}, { origin = 'ui' } = {}) {
    if (!dispatcher?.respondPermission) return { ok: false, code: 'DISPATCH_UNAVAILABLE', message: 'Dispatch is not available' };
    const live = sessions.get(String(id || ''));
    if (!live) return { ok: false, code: 'SESSION_NOT_FOUND', message: `Unknown assistant session ${id}` };
    let run = null;
    try { run = dispatcher.get?.(runId) || null; } catch { run = null; }
    if (run?.assistantSessionId && String(run.assistantSessionId) !== live.record.id) {
      return { ok: false, code: 'RUN_NOT_IN_SESSION', message: `Run ${runId} belongs to another assistant session` };
    }
    try {
      dispatcher.respondPermission(runId, requestId, response || {}, { origin: String(origin || 'ui') });
      return { ok: true };
    } catch (error) {
      return { ok: false, code: error?.code || 'PERMISSION_FAILED', message: error?.message || String(error) };
    }
  }
  /** The open cards of a session, as the panel replays them: the brain's own, then route and clarify cards. */
  // Only the WhatsApp bridge holds this capability. No socket or HTTP handler calls this method.
  async function answerPhoneRouteChange(id, requestId, decision, authority) {
    if (!fromPhone(authority) || sessionChannel(id) !== 'whatsapp') return { ok: false, code: 'PHONE_ONLY' };
    const proposals = routeChangeProposals();
    if (!proposals?.owns(requestId, id)) return { ok: false, code: 'ROUTE_CHANGE_NOT_OPEN' };
    return proposals.answer(requestId, { decision }, { decidedBy: 'user', origin: 'whatsapp' });
  }

  function pendingControls(id) {
    const live = sessions.get(String(id || ''));
    if (!live) return [];
    const out = [...live.pendingControls.values()];
    try { out.push(...(router?.pendingCards?.(live.record.id) || [])); } catch {}
    try { out.push(...(clarifier?.pendingCards?.(live.record.id) || [])); } catch {}
    out.push(...routeChangeCards(live.record.id));
    return out;
  }

  // ── WebSocket handling ─────────────────────────────────────────────────────
  function sessionIdFromUrl(url) {
    const pathname = typeof url === 'string' ? url : url?.pathname || '';
    const match = /\/ws\/assistant\/([^/?#]+)/.exec(pathname);
    return match ? decodeURIComponent(match[1]) : null;
  }
  async function handleWebSocket(ws, url, { automationBrowser = false } = {}) {
    const id = sessionIdFromUrl(url);
    const live = id ? sessions.get(id) : null;
    if (!live) {
      try { ws.send(JSON.stringify({ type: 'error', message: 'Unknown assistant session', code: 'SESSION_NOT_FOUND' })); ws.close(4404, 'unknown session'); } catch {}
      return;
    }
    const receive = (msg) => handleClientMessage(live, ws, msg, automationBrowser).catch((error) => {
      log('assistant:ws-error', error?.message || String(error));
      // A prompt that failed to start carries its request id back: the panel restores its text.
      const requestId = ['query', 'ui_action'].includes(msg?.type) && msg.request_id ? { request_id: String(msg.request_id) } : {};
      try { ws.send(JSON.stringify({ type: 'error', code: error?.code || undefined, message: error?.message || String(error), ...requestId })); } catch {}
    });
    // A close still disposing the brain: this socket attaches once it is over (the
    // session reopens clean, nothing of the old brain's turns left), and what it
    // sends meanwhile is handled after that, in order.
    let held = live.closing ? [] : null;
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (held) held.push(msg); else receive(msg);
    });
    ws.on('close', () => {
      live.sockets.delete(ws);
      scheduleDispose(live);
      armDraftExpiry(live);
    });
    if (held) {
      while (live.closing) await live.closing;
      if (sessions.get(id) !== live) {
        try { ws.send(JSON.stringify({ type: 'error', message: 'Unknown assistant session', code: 'SESSION_NOT_FOUND' })); ws.close(4404, 'unknown session'); } catch {}
        return;
      }
      if (ws.readyState !== 1) return; // gone while it waited
    }
    if (live.disposeTimer) { clearTimeout(live.disposeTimer); live.disposeTimer = null; }
    if (live.draftTimer) { clearTimeout(live.draftTimer); live.draftTimer = null; }
    live.sockets.add(ws);
    // A closed session opened again: what its workers reported meanwhile waited in the store and goes now.
    if (live.record.status === 'ended') { live.record.status = 'idle'; if (mailboxCount(live)) scheduleMailbox(live, 0); }
    const engine = live.brain ? { type: 'engine', engine: live.brainProvider === 'claude-code' ? 'sdk' : live.brainProvider, brain: live.brainProvider, sdkVersion } : { type: 'engine', engine: 'assistant', brain: live.record.brain.provider, sdkVersion };
    try { ws.send(JSON.stringify(engine)); } catch {}
    try { ws.send(JSON.stringify({ type: 'assistant:session', session: view(live), reason: 'attached', followupActions: true, uiForms: formsEnabled(live) })); } catch {}
    if (usage) try { ws.send(JSON.stringify({ type: 'assistant:usage', ...usageView(live.record.id) })); } catch {}
    // The session budget and its split as they are now.
    try { const budgetNow = sessionMoney(live.record.id); if (budgetNow) ws.send(JSON.stringify({ type: 'assistant:budget', sessionId: live.record.id, reason: 'attached', budget: budgetNow })); } catch {}
    // The limit notice as it is now (null clears one this panel still shows from before).
    sendLimit(live, [ws]);
    // The shell commands of the brain's tool calls as they are now (an empty list ends what this panel still follows).
    sendShells(live, [ws]);
    const replay = live.buffer.splice(0, live.buffer.length);
    try { ws.send(JSON.stringify({ type: 'reattach_result', ok: true, sessionId: live.record.id, running: live.running, ...uiReattach(live), replayed: replay.length })); } catch {}
    for (const packet of replay) { try { ws.send(JSON.stringify(packet)); } catch {} }
    for (const pending of live.pendingControls.values()) { try { ws.send(JSON.stringify(pending)); } catch {} }
    // Route and clarify cards live in the router / clarifier, not the brain: replay the open ones.
    for (const card of router?.pendingCards?.(live.record.id) || []) { try { ws.send(JSON.stringify(card)); } catch {} }
    for (const card of clarifier?.pendingCards?.(live.record.id) || []) { try { ws.send(JSON.stringify(card)); } catch {} }
    for (const card of routeChangeCards(live.record.id)) { try { ws.send(JSON.stringify(card)); } catch {} }
    const waiting = held || [];
    held = null;
    for (const msg of waiting) receive(msg);
  }
  async function handleClientMessage(live, ws, msg, automationBrowser) {
    const reply = (packet) => { try { ws.send(JSON.stringify(packet)); } catch {} };
    // Capture the upgrade verdict even for messages queued while the session reopens.
    if (automationBrowser && ['control_response', 'dispatch_control_response'].includes(msg.type)) {
      const id = String(msg.request_id || msg.response?.request_id || '');
      const card = live.pendingControls.get(id)?.request;
      const question = msg.type === 'dispatch_control_response'
        ? dispatcher?.pendingPermissions?.(msg.runId).some(p => p.requestId === id && p.kind === 'question' && !p.protocol?.broker)
        : live.brokerApproval?.rid !== id && (!card || card.kind === 'question' || card.tool_name === 'AskUserQuestion');
      if (!question) return reply({ type: 'error', code: 'WORKER_BROWSER', request_id: id,
        message: 'Answer tool requests in your own browser or the app.' });
    }
    switch (msg.type) {
      case 'ui_error': {
        restoreOffers(live);
        const surface = live.uiForms.get(msg.surfaceId);
        if (!surface) return;
        const times = (live.uiErrorTimes || []).filter(t => now() - t < 60_000);
        if (times.length >= 30) return;
        live.uiErrorTimes = [...times, now()];
        if (!validUiError(msg.error, surface.surfaceId)) return;
        // The socket's diagnostic text is untrusted. It never enters the brain's prompt.
        log('assistant:ui-client-error', `${live.record.id} ${msg.surfaceId}`);
        return;
      }
      case 'ui_action': {
        const request = { id: typeof msg.request_id === 'string' ? msg.request_id.slice(0, 128) : null, reply };
        const times = (live.uiActionTimes || []).filter(t => now() - t < 10_000);
        if (times.length >= 10) return refuse(live, 'RATE_LIMITED', 'Too many actions. Try again shortly.', { request });
        times.push(now());
        live.uiActionTimes = times;
        const offer = currentFollowup(live);
        const form = live.uiForms.get(msg.surfaceId);
        if (form && formsEnabled(live)) {
          if (!request.id || msg.request_id.length > 128) return refuse(live, 'VALIDATION_FAILED', 'Expected a request ID.', { request });
          const checked = validateUiSubmission(form, msg.action, msg.values);
          if (!checked.ok) return refuse(live, checked.error.code, checked.error.message, { request });
          const { name, sourceComponentId, context } = checked.action;
          const uiAction = { surfaceId: msg.surfaceId, declaredId: form.surfaceId, actionName: name, sourceComponentId, context, displayText: checked.displayText };
          await runQuery(live, { text: uiActionText(uiAction), origin: 'ui', request, uiAction, automation: automationBrowser });
          return;
        }
        if (!offer?.set || msg.surfaceId !== offer.id) return refuse(live, 'UNKNOWN_SURFACE', 'This response is no longer available.', { request });
        const raw = msg.action;
        const action = followupAction(offer.set, raw?.context?.indices, raw?.context?.text);
        if (!action || (raw.surfaceId != null && raw.surfaceId !== offer.id) || raw.name !== action.name || raw.sourceComponentId !== action.sourceComponentId) {
          return refuse(live, 'VALIDATION_FAILED', 'Invalid follow-up selection.', { request });
        }
        let set = offer.set;
        if (set.style === 'confirm' && set.items.length === 1) {
          const words = require(msg.locale === 'pt-BR' ? '../i18n/pt-BR.json' : '../i18n/en.json').assistant.followups;
          set = confirmSet(set, { label: words.hold, send: words.holdSend });
        }
        const text = action.context.text || followupMessage(set, action.context.indices);
        await runQuery(live, { text, origin: 'ui', request, automation: automationBrowser, uiAction: {
          surfaceId: offer.id, actionName: action.name, sourceComponentId: action.sourceComponentId, context: action.context, displayText: text,
        } });
        return;
      }
      case 'query': {
        // `request_id`: the panel's id for this prompt. A refusal reaches this socket
        // alone and carries it back, so this panel (only) puts the text back.
        const request = { id: msg.request_id ? String(msg.request_id) : null, reply };
        const result = await runQuery(live, { text: msg.prompt, images: msg.images || [], cwd: msg.cwd || null, model: msg.model || null, effort: msg.effort || null, permissionMode: msg.permissionMode || null, planMode: typeof msg.planMode === 'boolean' ? msg.planMode : null, origin: 'ui', automation: automationBrowser, request, typed: typeof msg.typed === 'string' ? msg.typed : null, greetingId: typeof msg.greetingId === 'string' ? msg.greetingId : null });
        // Refused before it ran: the panel, "working" since it sent, shows what runs now.
        if (result && !result.ok && result.code !== 'TURN_FAILED') reply({ type: 'reattach_result', ok: true, sessionId: live.record.id, running: isBusy(live.record.id) });
        return;
      }
      case 'control_response': {
        const requestId = String(msg.request_id || msg.response?.request_id || '');
        const inner = msg.response?.response || msg.response || {};
        if (!requestId) return;
        const answered = await answerControl(live.record.id, requestId, inner, { origin: 'ui' });
        // A rejected route or clarify answer keeps its card open with the message; an
        // unknown brain request is dropped, as the brain itself would. A route card
        // that expired meanwhile already reads Expired: this host hears why.
        if (!answered.ok && answered.code === 'ROUTE_EXPIRED') {
          try { ws.send(JSON.stringify({ type: 'event', event: { type: 'system', subtype: 'status', text: answered.message } })); } catch {}
        } else if (!answered.ok && (answered.kind === 'route' || answered.kind === 'clarify')) {
          try { ws.send(JSON.stringify({ type: 'error', code: answered.code, request_id: requestId, message: answered.message })); } catch {}
        }
        // An "allow" for computer use that only the phone may give: the card stays open and says so.
        if (!answered.ok && answered.code === 'COMPUTER_PHONE_ONLY') {
          try { ws.send(JSON.stringify({ type: 'event', event: { type: 'system', subtype: 'status', text: answered.message } })); } catch {}
        }
        // A refused answer to a closed plan card: that card shows it expired, and the
        // panel, which went "working" on the answer, shows what really runs.
        if (!answered.ok && answered.kind === 'plan') {
          for (const packet of [
            { type: 'control_cancelled', request_id: requestId, reason: answered.reason },
            { type: 'event', event: { type: 'system', subtype: 'status', text: answered.message } },
            { type: 'reattach_result', ok: true, sessionId: live.record.id, running: sessionBusy(live) },
          ]) { try { ws.send(JSON.stringify(packet)); } catch {} }
        }
        return;
      }
      case 'abort':
        // `force`: the panel's "Stop anyway", offered after a second Stop that could not end a command.
        await stopTurn(live.record.id, { origin: 'ui', force: msg.force === true });
        return;
      case 'set_route_mode':
        applyRouteMode(live, msg.mode);
        touch(live);
        broadcast('assistant:session-updated', live);
        sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'routing' });
        return;
      case 'set_test_density':
        applyTestDensity(live, msg.level);
        touch(live);
        broadcast('assistant:session-updated', live);
        sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'tests' });
        return;
      // agents-p4: the Agent density control (the owner's panel socket; an agent has no way to send this).
      case 'set_agent_density':
        applyAgentDensity(live, msg.level);
        touch(live);
        broadcast('assistant:session-updated', live);
        sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'agents' });
        return;
      case 'set_computer_use':
        applyComputerUse(live, msg.enabled);
        touch(live);
        broadcast('assistant:session-updated', live);
        sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'computer' });
        return;
      case 'desktop_stop':
        try { await desktop?.stop?.({ scope: 'all', reason: 'ui', assistantSessionId: live.record.id }); } catch (error) { log('assistant:desktop-stop-error', error?.message || String(error)); }
        return;
      case 'set_permission_mode':
        if (msg.mode || typeof msg.planMode === 'boolean') {
          const asked = { ...live.record.brain, ...(msg.mode ? brainModeUpdate(live.record.brain, msg.mode) : {}) };
          if (typeof msg.planMode === 'boolean') asked.planMode = msg.planMode;
          const next = clampModeWrite(live, asked);
          if (isPlanningLive(live) && !next.planMode) live.gate?.startTurn({ carry: true });
          live.record.brain = next;
          touch(live);
          await live.brain?.setPermissionMode?.(next.permissionMode, { planMode: next.planMode === true });
          // The panel shows what the level allows, not what it asked for.
          if (next !== asked) sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'remote' });
        }
        return;
      case 'compact':
        live.record.memoryGeneration = (live.record.memoryGeneration || 1) + 1;
        try { userContext?.onCompaction(live.record); } catch {}
        touch(live);
        // Session work: it starts once a running turn ends, and nothing else starts until it settles.
        queueWork(live, { kind: 'compact', reply });
        return;
      case 'clear':
        live.record.memoryGeneration = (live.record.memoryGeneration || 1) + 1;
        try { userContext?.onCompaction(live.record); } catch {}
        touch(live);
        return;
      case 'heartbeat':
        live.record.lastActiveAt = iso(now());
        if (msg.windowId) live.record.windowId = msg.windowId;
        return;
      case 'reattach':
        try { ws.send(JSON.stringify({ type: 'reattach_result', ok: true, sessionId: live.record.id, running: live.running, ...uiReattach(live) })); } catch {}
        // The panel draws route and clarify cards only from control_request packets (deduped by request_id).
        for (const card of router?.pendingCards?.(live.record.id) || []) { try { ws.send(JSON.stringify(card)); } catch {} }
        for (const card of clarifier?.pendingCards?.(live.record.id) || []) { try { ws.send(JSON.stringify(card)); } catch {} }
        for (const card of routeChangeCards(live.record.id)) { try { ws.send(JSON.stringify(card)); } catch {} }
        return;
      case 'switch_brain':
        await updateSession(live.record.id, { brain: { provider: msg.brain || msg.provider, model: msg.model, effort: msg.effort, accountId: msg.accountId, tools: msg.tools, cwd: msg.cwd, agent: msg.agent, permissionMode: msg.permissionMode, planMode: typeof msg.planMode === 'boolean' ? msg.planMode : undefined } });
        return;
      case 'list_sessions': {
        const rows = listSessions();
        try { ws.send(JSON.stringify({ type: 'assistant:sessions', sessions: rows })); } catch {}
        return;
      }
      case 'resume':
        if (msg.providerSessionId) {
          if (['claude-code', 'codex'].includes(live.record.brain.provider) && (live.record.providerBinding !== providerBinding(live.record) || ![live.record.providerSessionId, live.record.providerThreadId].includes(msg.providerSessionId))) {
            sendToSockets(live, { type: 'error', code: 'SESSION_ACCOUNT_MISMATCH', message: 'That provider session is not bound to this chat and account. Open its own conversation instead.' });
            return;
          }
          const moved = msg.providerSessionId !== live.record.providerSessionId;
          live.record.providerSessionId = msg.providerSessionId;
          // A provider conversation adopted (/resume <id>): the session holds a chat now.
          startChat(live);
          // Another provider session: the meter's baseline was the old one's.
          if (moved) resetMeterIdentity(live, msg.providerSessionId);
          // …and so was the frozen user-context digest.
          if (moved) { try { userContext?.conversationReplaced(live.record); } catch {} }
          // …and what it knows is not in this chat's journal.
          if (moved) continuity.adopted(live.record);
          touch(live);
          if (live.brain && live.brainProvider === 'codex' && !remotePolicyFor(live) && codexGrantChanged(live)) {
            if (sessionBusy(live)) { reply({ type: 'error', code: 'ASSISTANT_BUSY', message: BUSY_MESSAGE }); return; }
            // Keep the saved thread and its account binding while replacing the app-server.
            const brain = live.brain;
            const gen = live.gen;
            await withSessionUpdate(live, async () => {
              if (live.brain !== brain || live.closing) return;
              await disposeBrain(live, 'policy');
              if (!live.closing && live.closedGen <= gen) {
                const fresh = await ensureBrain(live);
                await fresh?.resume?.(msg.providerSessionId);
              }
            });
            return;
          }
          await live.brain?.resume?.(msg.providerSessionId);
        }
        return;
      case 'mcp_status':
        await live.brain?.mcpStatus?.();
        return;
      case 'dispatch_control_response': {
        if (!dispatcher) return;
        const answered = answerDispatchControl(live.record.id, msg.runId, msg.request_id, msg.response || {}, { origin: 'user' });
        if (!answered.ok) { try { ws.send(JSON.stringify({ type: 'error', message: answered.message })); } catch {} }
        return;
      }
      default:
        return;
    }
  }

  /** The dispatcher's reading of a session's Test density (wired in server.js); null for an unknown session. */
  function testDensityFor(id) {
    const live = sessions.get(id);
    return live ? testDensityOf(live.record) : null;
  }

  /** agents-p4: the dispatcher's and the team scheduler's reading of a session's Agent density (wired in server.js); null for an unknown session. */
  function agentDensityFor(id) {
    const live = sessions.get(id);
    return live ? agentDensityOf(live.record) : null;
  }

  // ── router sinks (wired lazily in server.js; see assistant-router.js) ──────
  /** What the budget planner needs of a session: its brain, project, and whether it is still open. */
  function budgetSession(id) {
    const live = sessions.get(String(id || ''));
    if (!live) return null;
    const brain = live.record.brain || {};
    return { provider: brain.provider || null, model: brain.model || null, accountId: brain.accountId || null, project: live.record.project || null, open: live.record.status !== 'ended' };
  }
  function routerSession(id) {
    const live = sessions.get(id);
    if (!live) return null;
    // A remote session below autonomous: one route card per task is the task's approval.
    const policy = remotePolicyFor(live);
    const routingMode = policy ? clampRouteMode(policy, live.record.routing?.mode || null, { untrusted: live.turnUntrusted === true, now: now() }) : (live.record.routing?.mode || null);
    // remote: a decided route authorizes one dispatch only (assistant-router.js).
    // computer: what remoteComputerUse says for the running turn ("ask": a computer route card done here also asks for the Mac).
    const computer = policy ? computerDecision(live) : null;
    // turn: what the brain's running turn is on (a re-routed task continues in place when it is the approved one).
    const turn = live.turnRun ? { model: live.turnRun.model ?? null, effort: live.turnRun.effort ?? null } : null;
    // closing: the session is closing or has ended (a continuation it refuses can never run: the router answers expired).
    const closing = !!live.closing || live.record.status === 'ended';
    // pendingWork: the brain's CLI runs background work it will report back on (a background Bash, an agent, a
    // wakeup). A thinking on/off switch restarts Claude Code and would end it, so an effort-only "here" pick that
    // needs one waits (the router's thinkingWaits; the bridge defers the switch as well).
    let pendingWork = false;
    try { pendingWork = live.brain?.hasPendingWork?.() === true; } catch { pendingWork = false; }
    return { brain: live.record.brain, routingMode, agentDensity: agentDensityFor(id), taskId: currentTask(id) || ensureTaskId(id), latestTaskId: live.record.taskId, running: live.running, remote: !!policy, computer: computer ? { state: computer.state, reason: computer.reason } : null, turn, closing, pendingWork };
  }
  /**
   * The panel's route chip counts pending routes from the session view, so a card
   * whose packet never reached the panel (a half-open socket) is still one click
   * away: the chip offers it and a `reattach` replays pending cards. Deferred a
   * tick so a decided/expired card is already closed in the router's count.
   */
  function publishPendingRoutes(live) {
    queueMicrotask(() => { if (sessions.get(live.record.id) === live) sendToSockets(live, { type: 'assistant:session', session: view(live), reason: 'routes' }); });
  }
  function routerSend(id, packet) {
    const live = sessions.get(id);
    const isCard = packet?.type === 'control_request' && (packet.request?.subtype === 'route' || packet.request?.kind === 'route');
    if (!live || !packet) { if (isCard) log('assistant:route-card', `${packet.request_id} → session ${id} not live`); return; }
    const delivered = sendToSockets(live, packet);
    if (isCard) {
      // The generation a "do it here" pick on this card continues in (routerContinue).
      const routeId = String(packet.request?.routeId || packet.request_id || '');
      if (routeId) { live.routeGens.set(routeId, live.gen); while (live.routeGens.size > 50) live.routeGens.delete(live.routeGens.keys().next().value); }
      // The card says the Mac will be controlled: bound here, once, to the turn that raised it and to
      // what remoteComputerUse says now. A card sent again, or one the decision no longer backs, binds nothing.
      if (routeId && packet.request?.computer?.optionId && !live.computerRoutes.has(routeId) && live.computerTurn && computerDecision(live)?.state === 'ask') {
        live.computerRoutes.set(routeId, { turn: live.computerTurn, epoch: live.computerEpoch });
        while (live.computerRoutes.size > 20) live.computerRoutes.delete(live.computerRoutes.keys().next().value);
      }
      // A trace for the next "the card never showed" report: how many sockets took it.
      log('assistant:route-card', `${packet.request_id} → ${delivered} socket(s)${delivered ? '' : ' (buffered for the next attach)'}`);
      publishPendingRoutes(live);
    }
  }
  function routerEvent(id, phase, route) {
    const live = sessions.get(id);
    if (!live) return;
    emitRouteEvent(live, phase, route);
    if (phase === 'continuation_delayed') {
      const packet = { type: 'event', event: { type: 'system', subtype: 'status', text: route.reason } };
      appendTranscript(id, { at: iso(now()), packet });
      sendToSockets(live, packet);
    }
    if (phase !== 'card' && phase !== 'pending' && phase !== 'auto') publishPendingRoutes(live);
  }
  function routerMailbox(id, item) { const live = sessions.get(id); if (live && item) return enqueueMailbox(live, item); }
  /** agent_route answered (or failed) for this session: the route gate follows it (`meta.taskClass`: a chat route holds). */
  function routerRouted(id, result, meta = {}) { const live = sessions.get(id); if (live) ensureGate(live)?.onRouteResult(result, meta); }
  function routerRouteFailed(id, error) {
    const live = sessions.get(id);
    if (!live) return;
    log('assistant:route-gate', `agent_route failed for ${id} (${error?.code || error?.message || error}); the gate stays open this turn`);
    ensureGate(live)?.onRouteError(error);
  }
  /**
   * A "do it here with <model>" pick: the scheduler's continuation, in the
   * generation of the turn the route came from (its card's, else the current
   * one). The router awaits the catalog before it calls this, so a pick that
   * arrives after a newer prompt, a Stop or the session closing is refused
   * (false): the router then approves nothing and the card expires.
   */
  function routerContinue(id, { target = null, route = null, retry = false, reroute = false } = {}) {
    const live = sessions.get(id);
    if (!live || !target) return false;
    // Idempotent by route: the router's watchdog delivers a continuation that has not started once more, and a
    // route asked again with its task_key delivers it again. One this session already ran is done (the router
    // hears it started, and nothing runs twice); one still queued (behind a running turn, a busy brain) or on its
    // way to the brain is left where it is. Only one that was dropped (a turn that failed to start, a newer
    // prompt) is queued again, below.
    const routeId = String(route?.routeId || '');
    if (routeId) {
      if (live.continuedRoutes?.has(routeId)) {
        try { router?.continuationStarted?.(routeId); } catch {}
        return true;
      }
      const queued = live.work.get('continuation');
      if (queued?.routeId === routeId && workCurrent(live, queued)) return true;
      const active = activeWork(live);
      if (active?.kind === 'continuation' && active.routeId === routeId) return true;
    }
    // A re-route (agent_route again for an approved task) is asked in the turn running now, whatever the
    // generation the route's card was raised in or it was first delivered in: it continues after this turn,
    // in this generation (and the watchdog's retries follow it there). A retry keeps its own generation.
    const gen = reroute ? live.gen : (live.routeGens.get(routeId) ?? live.gen);
    if (gen !== live.gen || live.record.status === 'ended' || live.closing) {
      log('assistant:work', `${id}: a late "do it here" pick (${route?.routeId || 'route'}) was dropped: a newer prompt or a Stop came after its turn`);
      return false;
    }
    const row = target.model ? findModel(catalog?.peek?.() || null, target.provider, target.model)?.row : null;
    const label = row?.label || target.model || 'the chosen model';
    const summary = route?.summary || '';
    // An effort-only pick is a continuation on the brain's own model with the picked effort, for this task only.
    const effortText = !target.effort ? '' : String(target.effort).toLowerCase() === EFFORT_OFF ? ' (thinking off)' : ` (effort ${target.effort})`;
    const text = `[SynaBun Router] The user chose to run ${summary ? `"${summary}"` : 'this task'} here on ${label}${effortText}. Continue that task now on this model, from where the conversation left off.`;
    // `origin`: where the prompt this task came from was written, so the continuation answers there.
    // A route with no card (approved at once) belongs to the generation it was first delivered in: a later delivery
    // after a newer prompt or a Stop is refused like a late pick. A re-route moves it to this generation.
    if (routeId && (reroute || !live.routeGens.has(routeId))) {
      live.routeGens.delete(routeId);
      live.routeGens.set(routeId, gen);
      while (live.routeGens.size > 50) live.routeGens.delete(live.routeGens.keys().next().value);
    }
    if (reroute) log('assistant:work', `${id}: ${routeId || 'a route'} was routed again in a later turn; its continuation is queued`);
    else if (retry) log('assistant:work', `${id}: the "do it here" continuation of ${routeId || 'a route'} had not started; queued again`);
    queueWork(live, { kind: 'continuation', gen, routeId: route?.routeId, options: { text, turnModel: target.model || null, turnEffort: target.effort || null, gateOpen: true, origin: lastPromptOrigin(live) } });
    return true;
  }
  function routerSinks() {
    return {
      sendCard: (sessionId, packet) => routerSend(sessionId, packet),
      cancelCard: (sessionId, requestId, reason) => routerSend(sessionId, { type: 'control_cancelled', request_id: requestId, reason }),
      routeEvent: (sessionId, phase, route) => routerEvent(sessionId, phase, route),
      mailbox: (sessionId, item) => routerMailbox(sessionId, item),
      continueDirect: (sessionId, payload) => routerContinue(sessionId, payload),
      routed: (sessionId, result, meta) => routerRouted(sessionId, result, meta),
      routeFailed: (sessionId, error) => routerRouteFailed(sessionId, error),
      computerApproved: (sessionId, payload) => routerComputerApproved(sessionId, payload),
    };
  }

  // ── clarifier sinks (wired lazily in server.js; see assistant-clarify.js) ──
  /** The user's own words of this request: the last human prompt (the transcript after a restart). */
  function lastUserPrompt(live) {
    if (live.lastPrompt) return live.lastPrompt;
    const entries = readTranscript(live.record.id, 200);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const event = entries[i]?.packet?.event;
      if (event?.type === 'synabun.ui_action') return uiActionText(event);
      if (event?.type === 'synabun.user_prompt' && event.text) return String(event.text);
    }
    return '';
  }
  /**
   * Where the last human prompt came from ('ui', 'whatsapp', 'api'): the transcript's after a restart
   * (a prompt journaled without an origin was typed in the panel). null when there is none.
   */
  function lastPromptOrigin(live) {
    if (live.lastPromptOrigin) return live.lastPromptOrigin;
    const entries = readTranscript(live.record.id, 200);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const event = entries[i]?.packet?.event;
      if (event?.type === 'synabun.ui_action' || event?.type === 'synabun.user_prompt') return event.origin ? String(event.origin) : 'ui';
    }
    return null;
  }
  function clarifySession(id) {
    const live = sessions.get(id);
    if (!live) return null;
    return { lastPrompt: lastUserPrompt(live), cycle: live.promptCycle || 0 };
  }
  function clarifyEvent(id, phase, brief) {
    const live = sessions.get(id);
    if (!live) return;
    const packet = { type: 'event', event: { type: 'synabun.clarify', phase, brief } };
    sendToSockets(live, packet);
    // The card itself replays from the clarifier while it is open; its outcome is history.
    if (phase !== 'card') appendTranscript(live.record.id, { at: iso(now()), packet });
  }
  /** agent_clarify is waiting for the user: the route gate holds the rest of the turn. */
  function clarifyGate(id, result) {
    const live = sessions.get(id);
    if (live) ensureGate(live)?.onClarify?.(result);
  }
  function clarifySinks() {
    return {
      sendCard: (sessionId, packet) => routerSend(sessionId, packet),
      cancelCard: (sessionId, requestId, reason) => routerSend(sessionId, { type: 'control_cancelled', request_id: requestId, reason }),
      event: (sessionId, phase, brief) => clarifyEvent(sessionId, phase, brief),
      mailbox: (sessionId, item) => routerMailbox(sessionId, item),
      gate: (sessionId, result) => clarifyGate(sessionId, result),
    };
  }

  // ── route gate (assistant-route-gate.js) ───────────────────────────────────
  function ensureGate(live) {
    if (!router) return null;
    if (!live.gate) {
      live.gate = createRouteGate({ sessionId: live.record.id, routeTool: () => assistantToolPrefix(live.record.brain?.provider) + 'agent_route' });
      live.gateToken = randomUUID();
    }
    return live.gate;
  }
  /** Stop a turn that keeps calling tools without routing (the loop guard). */
  function stopForGateLoop(live) {
    dropWork(live, 'continuation', 'nudge');
    live.gateNudge = null;
    const refused = live.gate?.snapshot?.().refusedCalls || 0;
    const text = `${ROUTE_GATE_LOOP_MESSAGE} ${refused === 1 ? '1 tool call was' : `${refused} tool calls were`} refused this turn; route the task (or rephrase it) and try again.`;
    log('assistant:route-gate', `${live.record.id}: loop guard stopped the turn`);
    sendToSockets(live, { type: 'error', code: 'ROUTE_GATE_LOOP', message: text });
    const status = { type: 'event', event: { type: 'system', subtype: 'status', text } };
    sendToSockets(live, status);
    appendTranscript(live.record.id, { at: iso(now()), packet: status });
    setTimeout(() => { Promise.resolve(live.brain?.abort?.()).catch(() => {}); }, 0).unref?.();
  }
  function decide(live, tool, { batch = null } = {}) {
    // Plan mode: the plan policy (planGate) decides, never the route gate.
    if (isPlanningLive(live)) return { allow: true, state: 'plan', refusals: 0 };
    const decision = live.gate.check(tool, { batch });
    if (decision.abort) stopForGateLoop(live);
    return decision;
  }
  function isPlanningLive(live) { return live?.record?.brain?.planMode === true; }
  function isPlanning(id) { return isPlanningLive(sessions.get(String(id || ''))); }
  /**
   * Plan mode stays read-only (the read-only classifier) for a remote session at
   * the read-only level, the level that holds it in plan mode (clampBrainModes);
   * everywhere else it refuses code changes only.
   */
  function planReadOnly(live) { return !!live && remoteLevel(live) === 'read-only'; }
  function isPlanReadOnly(id) { const live = sessions.get(String(id || '')); return isPlanningLive(live) && planReadOnly(live); }
  /**
   * Plan mode's policy for a tool call a host's pre-tool hook reports (every
   * session of the brain, subagents included): { allow:false, reason } or null.
   */
  function planGate(live, host, tool, input) {
    if (!isPlanningLive(live)) return null;
    const readOnly = planReadOnly(live);
    const decision = readOnly ? readOnlyToolDecision(tool, input || {}, { host }) : planToolDecision(tool, input || {}, { host });
    if (decision !== 'deny') return null;
    log('assistant:plan', `${live.record.id}: declined ${tool} (${readOnly ? 'read-only' : 'no code changes'})`);
    return { allow: false, plan: true, reason: readOnly ? readOnlyDenyMessage(tool) : planDenyMessage(tool, { host }) };
  }
  /**
   * Checks after the tool started: a Codex brain whose hook is not trusted, and
   * an OpenCode brain whose serve has not loaded the gate plugin (no hello yet).
   */
  function gateIsReactive(live) {
    return live.brain?.gateMode === 'reactive' || (live.brainProvider === 'opencode' && !live.gatePluginAt);
  }
  /**
   * A brain that cannot reach agent_route (its SynaBun MCP server is down, or
   * connected without the assistant role) is not gated: it could never route,
   * so every turn would end in the loop guard. null = cannot tell yet (no change).
   * Said once per change, in the transcript.
   */
  function applyRouteAvailability(live, verdict) {
    const gate = ensureGate(live);
    if (!gate || !verdict) return;
    const reason = verdict.available ? null : (verdict.reason || 'routing is unavailable');
    const before = gate.snapshot().unavailable || null;
    if (before === reason) return;
    gate.setUnavailable(reason);
    const text = reason
      ? `Route gate off for this brain: ${reason}. It can use every tool without routing until that is fixed.`
      : 'Route gate back on: this brain can route again.';
    log('assistant:route-gate', `${live.record.id}: ${text}`);
    const packet = { type: 'event', event: { type: 'system', subtype: 'status', text } };
    sendToSockets(live, packet);
    appendTranscript(live.record.id, { at: iso(now()), packet });
  }
  /**
   * The gate's answer for one tool call, for hosts outside this process (the
   * OpenCode plugin, the Codex hook). `token` is the per-session secret they
   * were given; `providerSessionId` names the OpenCode session making the call
   * (a subagent's own session is not gated: launching it was).
   */
  function gateCheck({ session, token, tool, input = {}, inputComplete = false, providerSessionId = null, agent = null, hello = false, host = null } = {}) {
    const live = session ? sessions.get(String(session)) : null;
    if (!live?.gate || !live.gateToken || String(token || '') !== live.gateToken) {
      const error = new Error('Unknown route gate'); error.code = 'ROUTE_GATE_UNKNOWN'; error.status = 404; throw error;
    }
    // The OpenCode plugin says hello when its serve loads it (any check it makes
    // proves the same): from then on the plugin gates before each tool runs,
    // not the reactive fallback.
    if (hello) { live.gatePluginAt = now(); return { ok: true, hello: true }; }
    if (host === 'opencode' && !live.gatePluginAt) live.gatePluginAt = now();
    const planned = planGate(live, host, tool, input);
    if (planned) return planned;
    // A remote session never runs these, subagents included (nor a call the host sent without its arguments).
    const remoteDenied = remoteGate(live, tool, input, { argsComplete: inputComplete === true, host });
    if (remoteDenied) return remoteDenied;
    // The browser policy: every session, plan mode and subagents included.
    const browserDenied = browserGate(live, tool, input, { host, argsComplete: inputComplete === true });
    if (browserDenied) return browserDenied;
    if (agent) return { allow: true, subagent: true };
    const own = live.brain?.identity?.()?.providerSessionId || live.record.providerSessionId || null;
    if (providerSessionId && own && String(providerSessionId) !== String(own)) return { allow: true, subagent: true };
    const decision = decide(live, tool);
    return decision.allow ? { allow: true } : { allow: false, reason: decision.reason, refusals: decision.refusals, stopped: !!decision.abort };
  }
  /**
   * An Antigravity brain's tool call (its policy hook, lib/antigravity/policy.js), checked in this process the way
   * gateCheck checks the OpenCode plugin's and the Codex hook's: plan mode, a remote session's read-only rules,
   * the browser policy (every session, plan mode and subagents included), then the route gate. → { decision:
   * 'deny', reason } or null (no objection: the brain's approval mode decides). `call`: lib/antigravity/tool-call.js
   * acpCall. Antigravity's own bookkeeping steps (task boundaries, notes to the user) are never routed.
   * `spilledOutput`: the brain found the call reads only tool outputs Antigravity spilled into its home
   * (lib/antigravity/home.js antigravitySpilledOutputRead): the route gate lets it through, every other check stays.
   * `mcpDescriptor`: the brain found the call reads only what Antigravity lists of an MCP server in its home (a
   * tool's schema, the server's instructions: antigravityMcpDescriptorRead). Antigravity's MCP tools are lazy-loaded,
   * so that read comes before every call, the memory and agent_* tools included, which need no route: the route gate
   * lets it through the same way. `batch`: the model answer the call belongs to, when the brain knows it (the route
   * gate counts one answer's refusals once toward its loop guard).
   */
  function antigravityGateCheck(live, call, { spilledOutput = false, mcpDescriptor = false, batch = null } = {}) {
    const name = acpToolName(call);
    const input = acpPolicyInput(call);
    const planned = planGate(live, 'antigravity', name, input);
    if (planned) return { decision: 'deny', reason: planned.reason };
    // A remote (WhatsApp) session's Antigravity brain is read-only for good, at every level.
    if (live.brainRemoteReadOnly && readOnlyToolDecision(name, input, { host: 'antigravity' }) === 'deny') {
      log('assistant:remote-policy', `${live.record.id}: refused ${name} (read-only)`);
      return { decision: 'deny', reason: `${readOnlyDenyMessage(name)} Tell the user to do this in SynaBun on their computer if they need it.` };
    }
    if (call.mcp) {
      const remoteDenied = remoteGate(live, name, input, { argsComplete: true, host: 'antigravity' });
      if (remoteDenied) return { decision: 'deny', reason: remoteDenied.reason };
    }
    // A web call that names no tool (only a title and kind `fetch`) is read as Antigravity's web search, as a run's
    // policy and Bypass read it (lib/native-loop-providers.js antigravityRunPolicy, lib/antigravity/bypass.js).
    const browserName = !call.mcp && acpWebTool(call) ? (call.name || 'search_web') : name;
    const browserDenied = browserGate(live, browserName, input, { host: 'antigravity' });
    if (browserDenied) return { decision: 'deny', reason: browserDenied.reason };
    if (!live.gate || call.kind === 'think') return null;
    // The flags cover a plain read only (the brain sets them for nothing else; checked here too).
    if ((spilledOutput === true || mcpDescriptor === true) && !call.mcp && (call.kind === 'read' || call.kind === 'search')) return null;
    const decision = decide(live, name, { batch });
    return decision.allow ? null : { decision: 'deny', reason: decision.reason };
  }
  /** What an Antigravity brain needs from this session (assistant-brains/antigravity.js deps). */
  function antigravityBrainDeps(live) {
    const ag = antigravity || {};
    const saved = live.record.usageState?.antigravity;
    return {
      antigravityLaunch: typeof ag.launch === 'function' ? ag.launch : () => null,
      childEnv: typeof ag.childEnv === 'function' ? ag.childEnv : undefined,
      antigravityHome: typeof ag.home === 'function' ? (sessionId) => ag.home(sessionId) : null,
      synabunMcpEntry: typeof ag.synabunMcpEntry === 'function' ? ag.synabunMcpEntry : null,
      policy: ag.policy || null,
      policyUrl: typeof ag.policyUrl === 'function' ? ag.policyUrl() : (ag.policyUrl || null),
      connect: ag.connect || undefined,
      userGemini: ag.userGemini || undefined,
      policyCheck: (call, meta) => antigravityGateCheck(live, call, meta),
      // ACP counts tokens per session: what the session the record names had counted (a resume books only what follows).
      sessionUsageBase: saved && saved.sessionId && saved.sessionId === live.record.providerSessionId ? saved.usage || null : null,
      onAntigravitySession: (sessionId) => { if (sessionId && live.record.providerSessionId !== sessionId) { live.record.providerSessionId = sessionId; touch(live); } },
      onAntigravitySessionUsage: (sessionId, total) => { live.record.usageState ||= {}; live.record.usageState.antigravity = { sessionId, usage: total }; },
      onAntigravityUsage: (info) => settleAntigravityBrain(live, info),
    };
  }
  /** One Antigravity brain turn's tokens into the ledger: unpriced (tokens, not prices), exact when its total agrees. */
  function settleAntigravityBrain(live, { usage: turnUsage = null, model = null } = {}) {
    if (!usage || !turnUsage) return;
    metered('antigravity-settle', () => {
      const { tokens, mismatch } = antigravityUsageTokens(turnUsage);
      if (totalTokens(tokens) === 0) return;
      const taskId = currentTask(live.record.id) || ensureTaskId(live.record.id);
      usage.settle({
        sessionId: live.record.id, taskId, scope: 'brain', runId: null, turn: live.record.turns, provider: 'antigravity',
        model: model || live.record.brain?.model || null, part: 'main', tokens, costUsd: null, costBasis: 'unpriced',
        fidelity: mismatch ? 'partial' : 'exact', reason: mismatch ? 'antigravity-total-mismatch' : null, source: 'antigravity-acp-usage',
      });
    });
    persist({ force: true });
  }
  /**
   * A remote session's hard refusal for one tool call (every level), else null.
   * `argsComplete: false`: the host did not pass the call's arguments. An
   * OpenCode brain's own web tools are refused (the read-only level's network rule).
   */
  function remoteGate(live, tool, input = {}, { argsComplete = true, host = null, computer = undefined } = {}) {
    if (!remotePolicyFor(live)) return null;
    let reason = null;
    if (host === 'opencode' && REMOTE_OPENCODE_WEB_TOOLS.has(String(tool || '').toLowerCase())) {
      reason = `${tool}: a WhatsApp conversation on OpenCode is read-only and does not reach the web on its own; use SynaBun's browser tools, or switch the WhatsApp brain to Claude.`;
    } else if (host === 'opencode' && String(tool || '').toLowerCase() === 'execute') {
      // Code Mode's `execute` runs arbitrary code (fetch included) that no argument check can read: never remote.
      reason = `${tool}: a WhatsApp conversation on OpenCode does not run Code Mode; call SynaBun's tools directly, or switch the WhatsApp brain to Claude.`;
    } else if (isComputerTool(tool)) {
      // `computer`: what computerAccess said for this call (the Claude hook passes it). Any other
      // caller (the Codex hook, the OpenCode plugin) asks here: those brains never get past "off".
      const access = computer === undefined ? computerAccess(live) : computer;
      if (!access || access.access === 'deny') reason = access?.message || remoteComputerDenial(access?.reason || null);
      // Allowed to run, or to ask: the rest of the checks (its arguments) still apply.
      else reason = remoteToolDenial(tool, input, { argsComplete, computerAllowed: true });
    } else {
      reason = remoteToolDenial(tool, input, { argsComplete });
    }
    if (!reason) return null;
    log('assistant:remote-policy', `${live.record.id}: refused ${tool} (${reason})`);
    return { allow: false, remote: true, reason: `${reason} Tell the user to do this in SynaBun on their computer if they need it.` };
  }
  // The registered code projects a brain's test runners may run in besides its session's project
  // (lib/browser-policy-roots.js): read again at most every 10 s, so a project registered while a
  // session lives counts from its next calls on.
  const BROWSER_ROOTS_TTL_MS = 10_000;
  let browserRoots = { at: -Infinity, roots: [] };
  function browserTestRoots() {
    const at = now();
    if (at - browserRoots.at < BROWSER_ROOTS_TTL_MS && at >= browserRoots.at) return browserRoots.roots;
    let roots = [];
    try { roots = browserPolicyRoots(registeredProjectPaths()); } catch { roots = []; }
    browserRoots = { at, roots };
    return roots;
  }
  /**
   * The browser policy (lib/browser-tool-policy.js) for one brain tool call:
   * { allow:false, browser:true, reason } or null. Every provider and session,
   * plan mode and subagents included; scripts resolve against the session's
   * project cwd, and test runners run there or in a registered code project
   * (browserTestRoots). `argsComplete: false` (the host sent only the command /
   * action of an oversized call): checked on what arrived.
   */
  function browserGate(live, tool, input = {}, { host = null, argsComplete = true } = {}) {
    const kind = host || (live.brainProvider === 'claude-code' ? 'claude' : live.brainProvider);
    const reason = browserToolDenial(tool, input && typeof input === 'object' ? input : {}, { host: kind, cwd: live.record.brain?.cwd || PACKAGE_ROOT, roots: browserTestRoots() });
    if (!reason) return null;
    log('assistant:browser-policy', `${live.record.id}: refused ${tool}${argsComplete ? '' : ' (partial arguments)'}`);
    return { allow: false, browser: true, reason };
  }
  /**
   * Claude brain: the browser policy as an in-process PreToolUse hook. Unlike
   * gateHooks it runs for subagents (agent_id) and in plan mode (decide()
   * steps aside while planning; this does not).
   */
  function browserHooks(live) {
    return {
      PreToolUse: [{
        hooks: [async (input) => {
          const toolInput = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
          const denied = browserGate(live, String(input?.tool_name || ''), toolInput, { host: 'claude' });
          return denied ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: denied.reason } } : {};
        }],
      }],
    };
  }
  /**
   * Claude brain of a remote session: an in-process PreToolUse hook that runs
   * for subagents too (never skipped on agent_id). Every level refuses what
   * remoteToolDenial names. Below autonomous, a tool the read-only classifier
   * would refuse is 'ask': the SDK then asks canUseTool even when a user allow
   * rule (or allowedTools) matches, so the card reaches the phone or the desktop.
   */
  function remoteHooks(live) {
    return {
      PreToolUse: [{
        hooks: [async (input) => {
          const tool = String(input?.tool_name || '');
          const argsComplete = !!input?.tool_input && typeof input.tool_input === 'object';
          const toolInput = argsComplete ? input.tool_input : {};
          if (!remotePolicyFor(live)) return {};
          const computer = isComputerTool(tool) ? computerAccess(live) : undefined;
          const denied = remoteGate(live, tool, toolInput, { argsComplete, computer });
          if (denied) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: denied.reason } };
          // A computer tool: it runs (Autonomous with the owner's switch on, or a turn the owner
          // approved), or the SDK asks canUseTool, which onBrainPacket turns into the turn's one
          // "control your Mac for this?" request (computerControlRequest).
          if (computer) {
            return computer.access === 'run'
              ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Computer use is on for this WhatsApp turn.' } }
              : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: sayMachine('The user is asked once per task before the Mac is controlled from WhatsApp.') } };
          }
          if (remoteLevel(live) === 'autonomous' || REMOTE_ASK_EXEMPT.has(tool) || isReplyTool(tool)) return {};
          if (claudeReadOnlyPermission(tool, toolInput) !== 'deny') return {};
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `This session is driven from ${live.record.remote?.channel === 'whatsapp' || !live.record.remote?.channel ? 'WhatsApp' : live.record.remote.channel}: the user approves ${tool} first.` } };
        }],
      }],
    };
  }
  /**
   * Claude brain: an in-process PreToolUse hook (subagent calls pass; launching
   * them was gated), and after an approved ExitPlanMode a note that the work it
   * continues into is routed first (answerControl reset the gate).
   */
  function gateHooks(live) {
    return {
      PreToolUse: [{
        hooks: [async (input) => {
          if (!live.gate || input?.agent_id) return {};
          // A Read of a tool result Claude Code saved for this session (a long recall or agent_list): never routed.
          if (claudeSpilledResultRead(input)) return {};
          const decision = decide(live, input?.tool_name);
          if (decision.allow) return {};
          return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.reason } };
        }],
      }],
      PostToolUse: [{
        matcher: 'ExitPlanMode',
        hooks: [async (input) => {
          if (!live.gate || input?.agent_id || isPlanningLive(live) || live.gate.isOpen()) return {};
          return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'SynaBun: the plan is approved and plan mode is off. Route the approved work first (agent_route), then carry it out here or dispatch it.' } };
        }],
      }],
    };
  }
  /**
   * Reactive fallback (a Codex brain whose app-server could not run the hook, an
   * OpenCode brain whose serve never loaded the plugin): a tool the gate or the
   * browser policy refuses has already started, so the turn is interrupted and
   * one system turn says why. A route refusal counts toward the loop guard.
   */
  function reactiveGate(live, event) {
    const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
    for (const block of blocks) {
      if (block?.type !== 'tool_use' || live.gateNudge) continue;
      const browser = browserGate(live, block.name, block.input || {});
      const decision = browser || decide(live, block.name);
      if (decision.allow || decision.abort) continue;
      live.gateNudge = { reason: decision.reason, gen: live.gen, browser: !!browser };
      log(browser ? 'assistant:browser-policy' : 'assistant:route-gate', `${live.record.id}: interrupting ${block.name} (reactive)`);
      Promise.resolve(live.brain?.abort?.()).catch(() => {});
      return;
    }
  }

  // ── desktop service hooks (lib/desktop/service.js) ─────────────────────────
  /** The desktop gate's question: may this session act right now. A remote session: only inside a turn that may (computerRuns). */
  function getComputerUse(id) {
    const live = sessions.get(id);
    if (!live) return false;
    return remotePolicyFor(live) ? computerRuns(live) : computerEffective(live.record);
  }
  /** The turn a remote session's computer use belongs to right now (null: none, or a desktop session): the desktop service binds every admitted call to it. */
  function getComputerTurn(id) {
    const live = sessions.get(id);
    return live && remotePolicyFor(live) ? (live.computerTurn?.id ?? null) : null;
  }
  /** The desktop stopped this session (Esc, the corner, a Stop button; `reason` says which): its turn is interrupted. */
  async function abortTurn(id, { reason = null } = {}) {
    const live = sessions.get(id);
    if (!live) return false;
    dropWork(live, 'continuation');
    if (remotePolicyFor(live)) {
      // Driven from a phone: its computer use ends here, and the phone hears it (the bridge says it in one line).
      endComputerTurn(live, 'desktop_stop');
      dropRouteComputer(live);
      const status = { type: 'event', event: { type: 'system', subtype: 'status', text: sayMachine('Computer control was stopped on this Mac.') } };
      sendToSockets(live, status);
      appendTranscript(live.record.id, { at: iso(now()), packet: status });
      sendToSockets(live, { type: 'assistant:computer', phase: 'stopped', by: 'mac', reason: reason ? String(reason).slice(0, 40) : null });
    }
    try { await live.brain?.abort?.(); } catch {}
    return true;
  }
  function notifySession(id, packet) { const live = sessions.get(id); if (live && packet) sendToSockets(live, packet); }
  /**
   * One status line in a session's conversation, kept in its transcript (a reload shows it again): something
   * SynaBun did on the Assistant's word that the owner must be able to see afterwards (a model it switched, a saved
   * route that was changed). → whether the session is live.
   */
  function statusLine(id, text, { modelSwitch = false } = {}) {
    const live = sessions.get(String(id || ''));
    const line = String(text || '').trim().slice(0, 600);
    if (!live || !line) return false;
    const packet = { type: 'event', event: { type: 'system', subtype: 'status', text: line, ...(modelSwitch ? { modelSwitch: true } : {}) } };
    appendTranscript(live.record.id, { at: iso(now()), packet });
    sendToSockets(live, packet);
    return true;
  }

  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    continuity.engine.shutdown();
    if (unsubscribeDispatcher) { try { unsubscribeDispatcher(); } catch {} unsubscribeDispatcher = null; }
    if (unsubscribePolicy) { try { unsubscribePolicy(); } catch {} unsubscribePolicy = null; }
    if (unsubscribeUsage) { try { unsubscribeUsage(); } catch {} unsubscribeUsage = null; }
    if (unsubscribeMailbox) { try { unsubscribeMailbox(); } catch {} unsubscribeMailbox = null; }
    if (mailboxBootTimer) { clearTimeout(mailboxBootTimer); mailboxBootTimer = null; }
    for (const timer of usageTimers.values()) clearTimeout(timer);
    usageTimers.clear();
    packetObservers.clear();
    for (const live of sessions.values()) {
      if (live.mailboxTimer) { clearTimeout(live.mailboxTimer); live.mailboxTimer = null; }
      if (live.mailboxRetryTimer) { clearTimeout(live.mailboxRetryTimer); live.mailboxRetryTimer = null; }
      if (live.disposeTimer) { clearTimeout(live.disposeTimer); live.disposeTimer = null; }
      if (live.draftTimer) { clearTimeout(live.draftTimer); live.draftTimer = null; }
      if (live.workTimer) { clearTimeout(live.workTimer); live.workTimer = null; }
    }
    shutdownPromise = (async () => {
      for (const live of sessions.values()) {
        await disposeBrain(live, 'shutdown').catch(() => {});
        // A session the user closed stays closed across the restart (loadIndex keeps 'ended'): what its workers
        // report meanwhile waits in the store until it is opened again, and starts no brain at the next start.
        if (live.record.status !== 'ended') live.record.status = 'idle';
      }
      persist({ force: true });
      try { userContext?.shutdown(); } catch {}
      // Rows whose append failed get one more try before the process goes.
      metered('flush', () => usage?.flush?.());
      // A coordination service this runtime made for itself goes with it (a shared one is closed by its owner).
      // What a brain was not told stays open in the store and is delivered by the next start.
      if (ownsCoordination) await coordination.close();
    })();
    return shutdownPromise;
  }

  loadIndex();
  if (usage?.subscribe) unsubscribeUsage = metered('subscribe', () => usage.subscribe((sessionId) => scheduleUsage(sessionId)));
  if (remotePolicy?.subscribe) {
    unsubscribePolicy = remotePolicy.subscribe(({ sessionId, previous }) => { try { onRemotePolicyChanged(sessionId, previous); } catch (error) { log('assistant:remote-policy', error?.message || String(error)); } });
  }
  if (dispatcher?.subscribe) {
    unsubscribeDispatcher = dispatcher.subscribe((payload) => {
      if (payload?.type === 'assistant:dispatch') return onDispatchEvent(payload);
      else if (payload?.type === 'assistant:run-removed') return onRunRemoved(payload);
    });
  }
  // Agents P2: the store wakes the mailbox of the session an event was addressed to (after its append committed).
  try {
    unsubscribeMailbox = coordination.mailbox.subscribe((sessionId, event) => {
      const live = sessions.get(sessionId);
      if (live) onMailboxEvent(live, event);
    });
  } catch (error) { log('assistant:mailbox-error', error?.message || String(error)); }
  // After a restart, once this server answers its workers: the mailboxes that were open are delivered again.
  if (coordination.durable) {
    Promise.resolve().then(() => dispatcher?.whenServerReady?.()).catch(() => {}).then(() => {
      if (shuttingDown) return;
      mailboxBootTimer = setTimeout(() => { mailboxBootTimer = null; resumeMailboxes(); }, settings.mailboxBootDelayMs);
      mailboxBootTimer.unref?.();
    });
  }
  const originalBroadcast = broadcastSync;
  // Permission broadcasts come from the dispatcher through broadcastSync; observe them here too.
  broadcastSync = (message) => { try { originalBroadcast(message); } catch {} if (message?.type === 'assistant:permission-request' || message?.type === 'assistant:permission-resolved') onPermissionBroadcast(message); };

  return {
    lastOwnerTurnAt: (sessionId) => sessions.get(sessionId)?.record.lastOwnerTurnAt ?? null,
    handleWebSocket, listSessions, getSession, createSession, updateSession, closeSession, destroySession, removeSession,
    resolveTerminal, accountInUse, ownsIsolatedServe, noteDispatch, subscribe, shutdown,
    // The sessions index written now, synchronously: the server's exit handler runs it on every way out,
    // since an exit through process.exit() never reaches shutdown()'s own write.
    flushIndex: () => persist({ force: true }),
    observeBroadcast: onPermissionBroadcast,
    testDensityFor, agentDensityFor, routerSession, routerSend, routerEvent, routerMailbox, routerContinue, routerSinks, routerRouted, routerRouteFailed, routerComputerApproved, gateCheck, isPlanning, isPlanReadOnly,
    clarifySession, clarifyEvent, clarifyGate, clarifySinks,
    getComputerUse, getComputerTurn, supersedeComputerApproval, abortTurn, notifySession, statusLine,
    brainSpend, brainSpendByProvider, budgetSession, onBudgetChanged, onBudgetSplit, sendBudget, currentTask, usageView,
    // The shell commands of a session's OpenCode brain and a page of what one printed (the panel's terminal blocks).
    shellList, shellOutput,
    // The Background tasks view of a Claude brain (assistant-api.js /sessions/:id/background-tasks).
    backgroundTaskSource, stopBackgroundTask,
    // Programmatic surface (the WhatsApp bridge) and remote sessions.
    observe, submit, stopTurn, steerBrain, answerControl, answerDispatchControl, answerPhoneRouteChange, pendingRouteChanges: routeChangeCards, pendingControls, isBusy, sessionPolicy, sessionChannel,
    // whatsapp_send_file's caller identity (POST /api/assistant/whatsapp/send-file).
    brokerParentAllowed(id) {
      const parent = sessions.get(id);
      return !!parent && !parent.closing && parent.record.status !== 'ended' &&
        !parent.record.remote && parent.record.channel !== 'whatsapp' && !remotePolicyFor(parent);
    },
    brokerContext(id) {
      const live = sessions.get(id);
      if (!live?.running || !live.brain || !live.brokerLaunch || remotePolicyFor(live) || live.record.remote || live.record.channel === 'whatsapp' || live.closing) return null;
      const gate = live.gate?.snapshot();
      return { ...live.record.brain, cwd: live.record.brain.cwd || PACKAGE_ROOT, id, generation: live.brokerLaunch, turn: gate?.turn, role: 'assistant',
        track(controller) {
          if (live.brokerRequest) return; // the external broker refuses concurrent calls
          live.brokerRequest = controller;
          return () => { if (live.brokerRequest === controller) live.brokerRequest = null; };
        },
        servers: live.brokerServers, ask: (name,input,signal) => askBroker(live,name,input,signal),
        record: (tool,status) => emitAutomation(live,{type:'synabun.broker',tool,status}),
        routed: gate?.state === 'open' && !gate.unavailable && !gate.aborted, plan: isPlanningLive(live) };
    },
    sessionForBrainCredential,
    // The chat summary: what the owner's page reads and corrects, and the chat's history for its own brain.
    chatSummary: (id) => (requireLive(id), continuity.read(id)),
    correctChatSummary: (id, text, revision) => (requireLive(id), continuity.store.saveCorrections(id, text, { revision, at: iso(now()) })),
    chatHistory: (id, options) => (requireLive(id), continuity.history(id, options)),
    brainProvider: id => sessions.get(id)?.record.brain.provider,
    // Agents P2: the coordination service the mailbox reads from.
    coordination,
    _internals: { sessions, ensureBrain, disposeBrain, runQuery, enqueueMailbox, deliverMailbox, resumeMailboxes, settings, ensureGate, onBrainPacket, onTurnFinished, remoteHooks, packetObservers, userContext, continuity },
  };
}
