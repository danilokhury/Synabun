import { claudeWorkerNames, nativeExternalPolicy, nativeOpenCodeDenials, openCodeChildToolAllowed } from './broker-policy.js';
import { MCP_SERVER_WRITE_TOOLS } from './mcp-agent-servers.js';
import { codexWorkerReply, isCodexQuestion, elicitationReply, openCodeAnswers, workerQuestions } from './worker-question.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openCodeWorkerNames, externalServerInventory, selectExternalServers, codexMcpEnabledOverride, referenceClaudeMap, waitForClaudeMcpScope, redactMcpValues, writePrivateMcpConfig, mcpSecretValues } from './mcp-external-servers.js';
import { resolveStoredTools, runtimeToolsValue, readDefaultTools } from './tool-lists.js';
import { waitForSynabunTools, synabunToolsTimeoutText } from './opencode-mcp-ready.js';
import { config as memoryConfig, detectProject as memoryProject } from '../../mcp-server/dist/config.js';
import { Codex } from '@openai/codex-sdk';
import { CodexWorkerAppServer, codexWorkerMcpServers } from './codex-worker-app-server.js';
import { query as claudeQuery } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_EFFORT_LEVELS, CLAUDE_EFFORT_OFF } from './claude-model-catalog.js';
import { CLAUDE_NOT_INSTALLED, resolveClaudeSdkExecutable } from './claude-executable.js';
import { BACKGROUND_HOLD_DEFAULTS, createBackgroundTasks, createTurnHold, resultDeclaresDone } from './claude-background-hold.js';
import { extractOpenCodeText } from './session-title-generator.js';
import { withServeEnv } from './opencode-protocol.js';
import { patchCodexLineSplitting } from './jsonl-lines.js';
import { dirname, join, resolve } from 'node:path';
import { codexReasoningEffort } from './effort-levels.js';
import { spawn as spawnProcess } from 'node:child_process';
import { codexStreamMedia, collectCodexMedia, openCodeMediaPart, ownCodexImages } from './assistant-media.js';
import { browserToolDenial } from './browser-tool-policy.js';
import { TERMINAL_TOKEN_ENV, scrubTokenText, createTokenStreamRedactor } from './terminal-tokens.js';
import { redactSecrets } from '../../lib/log-redact.js';
import { CODEX_BROWSER_POLICY_UNTRUSTED_NOTE, codexBrowserPolicyHook } from './assistant-route-gate-codex.js';
import { codexWindowsSandbox, codexWindowsSandboxConfig } from './agent-sandbox-elevation.js';
import { DRAFT_DISALLOWED_TOOLS, DRAFT_TOOLS, codexDraftOptions, draftOpenCodeDecision, draftPreToolUseHook, draftToolDecision, openCodeDraftConfig, resolveDraftConfinement } from './skills/draft-confinement.js';
import { EVAL_CONFINEMENT, codexEvalOptions, evalClaudeOptions, evalGitSafetyEnv, evalOpenCodeDecision, evalPreToolUseHook, evalToolDecision, openCodeEvalConfig, openCodeEvalEnv, placeOpenCodeEvalSkill, resolveEvalConfinement } from './skills/eval-confinement.js';
import { MCP_WRITE_VERB, WORKER_GUARD_DEFAULT, acpPermissionDecision, codexCommandEvent, codexSandboxFor, confinementEvent, confinementSandboxed, openCodeCodeModeDecision, openCodeCodeModeNote, openCodePermissionDecision, openCodePermissionsFor, resolveWorkerConfinement, workerToolDecision } from './worker-confinement.js';
import { createAcpConnection } from './antigravity/acp-connection.js';
import { acpTurnUsage } from './antigravity/usage.js';
import { assertSafeAntigravityProject, antigravityHomeReadPolicy, antigravityHomeSettings, policyHookCommand, prepareAntigravityHome, toAntigravityMcpEntry, userAntigravityMcpServers, userAntigravitySettings, userGeminiDir } from './antigravity/home.js';
import { acpCall, acpPolicyInput, acpReadOnlyKind, acpToolName, acpToolPaths, acpWebTool } from './antigravity/tool-call.js';
import { splitAntigravityModel } from './antigravity/catalog.js';
import { fileURLToPath } from 'node:url';

function nativeToolSelection(options, provider) { return resolveStoredTools(options, { source: options.runMode === 'task' ? 'dispatch' : 'launch', provider, defaultTools: options.runMode === 'task' ? undefined : readDefaultTools(memoryConfig.dataHome) }); }

function stringEnv(source) {
  const out = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (value !== undefined && value !== null) out[key] = String(value);
  }
  return out;
}

function cleanClaudeEnvironment(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (key === 'CLAUDECODE' || key === 'TERM_PROGRAM' || key === 'TERM_PROGRAM_VERSION') continue;
    if (key.startsWith('VSCODE_')) continue;
    env[key] = value;
  }
  env.ENABLE_TOOL_SEARCH = 'true';
  return env;
}

async function settleWithin(promise, timeoutMs = 1500) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((resolveWait) => { timer = setTimeout(resolveWait, timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createInputQueue() {
  const values = [];
  let wake = null;
  let closed = false;
  return {
    push(value) {
      if (closed) return false;
      values.push(value);
      if (wake) { const resolveWake = wake; wake = null; resolveWake(); }
      return true;
    },
    close() {
      closed = true;
      if (wake) { const resolveWake = wake; wake = null; resolveWake(); }
    },
    async *[Symbol.asyncIterator]() {
      while (!closed || values.length) {
        while (values.length) yield values.shift();
        if (closed) return;
        await new Promise((resolveWake) => { wake = resolveWake; });
      }
    },
  };
}

/**
 * Pushed into a Claude turn that waited for its background work when that work ended and the CLI did not come back
 * to it by itself (lib/claude-background-hold.js): the same turn continues.
 */
export const BACKGROUND_RESUME_PROMPT = 'SynaBun: the background work you were waiting for has ended. Continue the task from where you stopped. Do not end your turn to wait for something: start the wait and keep working, or call the tool that does the wait for you.';

function asAbortError(reason = 'aborted') {
  const error = new Error(reason);
  error.name = 'AbortError';
  return error;
}

function providerErrorMessage(error, fallback = 'Provider request failed') {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  return error?.data?.message || error?.message || error?.name || fallback;
}

function codexFailureMessage(error) {
  const raw = providerErrorMessage(error, 'Codex turn failed');
  try {
    const parsed = JSON.parse(raw);
    return parsed?.error?.message || parsed?.message || raw;
  } catch { return raw; }
}

/** Every level Codex accepts passes through unchanged (max stays max); off → undefined. */
export function normalizeCodexEffort(effort) {
  return codexReasoningEffort(effort);
}

export function normalizeOpenCodeModel(model) {
  if (!model) return undefined;
  if (typeof model === 'object') return model;
  const value = String(model).trim();
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return undefined;
  return { providerID: value.slice(0, slash), modelID: value.slice(slash + 1) };
}

// ── Task-mode (assistant dispatch) policy helpers ────────────────────────────
//
// permissionPolicy: 'auto' (unattended, today's behavior) | 'ask' (route
// permission prompts through a broker so the orchestrator/user can answer) |
// 'restricted' (unattended but sandboxed where the provider supports it).
// capability: 'read-only' | 'workspace' | 'full' — how much the worker may touch.

export const PERMISSION_POLICIES = new Set(['auto', 'ask', 'restricted']);
export const CAPABILITIES = new Set(['read-only', 'workspace', 'full']);
export const CLAUDE_READ_ONLY_DISALLOWED_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];
// The owner's live data home (its real memory DB). A worker's shell must never inherit these: a temp server or a
// test suite started from the worker would otherwise open the owner's real store (a reviewer's temp boot did,
// briefly). The worker's own SynaBun MCP child gets the DB through its own env block / DOTENV_PATH (server.js
// buildCodexMcpEnv, the OpenCode serve config), not from the shell; the Claude worker's MCP is in-process HTTP and
// needs nothing here. Stripped for every worker (guarded and full alike): a worker never opens the live DB directly.
export const LIVE_DATA_ENV = Object.freeze(['SQLITE_DB_PATH', 'MEMORY_DATA_DIR']);

export function normalizePermissionPolicy(policy) {
  const value = String(policy || 'auto').trim().toLowerCase();
  return PERMISSION_POLICIES.has(value) ? value : 'auto';
}

export function normalizeCapability(capability) {
  const value = String(capability || 'full').trim().toLowerCase();
  return CAPABILITIES.has(value) ? value : 'full';
}

/**
 * Codex's own sandbox for a run no enforced guard decides: read-only stays read-only and policy `restricted` stays
 * workspace-write in every mode; capability workspace is workspace-write, except with Protect workers off
 * (`guardMode: 'off'`, said by the run), where no provider sandboxes a worker.
 */
export function codexSandboxModeFor({ permissionPolicy, capability, guardMode = null } = {}) {
  const cap = normalizeCapability(capability);
  if (cap === 'read-only') return 'read-only';
  if (normalizePermissionPolicy(permissionPolicy) === 'restricted') return 'workspace-write';
  if (cap === 'workspace' && guardMode !== 'off') return 'workspace-write';
  return 'danger-full-access';
}

function policyUnsupportedError(provider, policy) {
  const error = new Error(`${provider} native adapter does not support permission policy "${policy}"`);
  error.code = 'PERMISSION_POLICY_UNSUPPORTED';
  return error;
}

/** A confined run (lib/skills/draft-confinement.js) that cannot be set up on its provider: it never starts unconfined. */
function confinementUnsupportedError(provider, reason, what = 'a drafting folder') {
  const error = new Error(`${provider} cannot run confined to ${what}${reason ? ` (${reason})` : ''}: the run did not start.`);
  error.code = 'CONFINEMENT_UNSUPPORTED';
  return error;
}

/** Claude's built-in writers, kept off the tool list of an enforced read-only run (the hook refuses them too; Bash is the hook's). */
export const CLAUDE_READ_ONLY_WRITE_TOOLS = Object.freeze(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * The worker confinement of a run (lib/worker-confinement.js), or null: capability full, the Protect workers
 * setting off (a read-only run and a team slice keep their rule then, without a sandbox: `sandbox: false`), or a
 * skill-drafting run (which has its own, stricter confinement). Throws when the working
 * directory cannot be resolved: the run must not start on a guess.
 */
function workerGuardFor({ capability, cwd, guardMode, scratchDir, confinement, serverPort = null, localPorts = null, localPortRange = null }) {
  if (confinement) return null;
  // Never rooted where the server runs: a run without a cwd is rooted at its scratch folder, or does not start.
  return resolveWorkerConfinement({ capability, cwd: cwd || null, mode: guardMode, scratchDir: scratchDir || null, serverPort, localPorts, localPortRange });
}
/** What describe() says about a run's guard. `sandbox: false`: the rule holds, no sandbox is around the run. */
function describeGuard(guard) {
  return { mode: guard.mode, capability: guard.capability, writable: [...guard.writable], ...(guard.sandbox === false ? { sandbox: false } : {}) };
}
/** The port of SynaBun's own server, from a run's MCP address (a guarded worker's shell may not call it). */
function serverPortOf(mcpUrl, fallback = null) {
  try { const port = Number(new URL(String(mcpUrl)).port); if (port > 0) return port; } catch { /* no address */ }
  return Number(fallback) > 0 ? Number(fallback) : null;
}

/**
 * What an OpenCode run's own config carries for its confinement (server.js setupOpencodeLoopConfig): null for an
 * unguarded run (today's rules), else { permissions (OpenCode 2's rules), mcp: 'off'?, directMcp: true? }. A
 * skill-drafting run has no shell, web, subagent or skill tool and no MCP server; a guarded worker has the rules its
 * adapter answers by policy, and under Enforce no Code Mode: `directMcp` sets `codemode: false` on every MCP server of
 * the run's config, which OpenCode 2.1.4 otherwise reaches only through Code Mode's `execute` (denied by the rules).
 */
export function openCodeRunConfigFor(state = {}) {
  if (state.confinement?.kind === EVAL_CONFINEMENT) return openCodeEvalConfig({ role: state.confinement.role, shell: state.confinement.shell === true });
  if (state.confinement) return openCodeDraftConfig();
  const guard = workerGuardFor({ capability: normalizeCapability(state.capability), cwd: state.cwd, guardMode: state.guardMode ?? WORKER_GUARD_DEFAULT, scratchDir: state.scratchDir, confinement: null, serverPort: state.serverPort || null });
  if (!guard) return null;
  return { permissions: openCodePermissionsFor(guard), ...(guard.enforced ? { directMcp: true } : {}) };
}

/**
 * Whether an OpenCode run is a protected worker: an Assistant task worker with capability read-only or workspace
 * under Protect workers = Enforce (never a drafting or evaluation run, which have confinements of their own; never
 * Warn, Off or full). Its serve reads no project configuration (openCodeRunEnvFor) and keeps its password out of every
 * environment (server.js ensureIsolatedServe `hidePassword`: lib/opencode-protocol.js serveSpecFor passwordFrom
 * 'stdout'). Throws like resolveWorkerConfinement when a guarded run has no folder.
 */
export function openCodeProtectedWorker(state = {}) {
  if (state.confinement) return false;
  const guard = workerGuardFor({ capability: normalizeCapability(state.capability), cwd: state.cwd, guardMode: state.guardMode ?? WORKER_GUARD_DEFAULT, scratchDir: state.scratchDir, confinement: null, serverPort: state.serverPort || null });
  return confinementSandboxed(guard);
}

/**
 * What a protected worker's serve environment holds (openCodeProtectedWorker): no project configuration at all, so
 * nothing the worker writes in its folder runs in the serve (no opencode.json with plugins or MCP servers, no
 * .opencode plugin, agent, command or tool, no project AGENTS.md: OPENCODE_DISABLE_PROJECT_CONFIG, and
 * OPENCODE_CONFIG_PROJECT_DISABLE too, which OpenCode 2 reads first), and no inherited OPENCODE_CONFIG_DIR (OpenCode
 * reads that folder in place of the run's own configuration, whose rules, `codemode: false` and SynaBun MCP pin would
 * then be gone). Every inherited GIT_* variable is removed too: repository, index and object paths could point git
 * outside the folder, and GIT_CONFIG_PARAMETERS or GIT_CONFIG_COUNT/KEY_n/VALUE_n could run an fsmonitor or pager.
 * `GIT_*: null` clears the prefix before deliberate settings are applied (lib/opencode-protocol.js withServeEnv).
 */
export const OPENCODE_PROTECTED_WORKER_ENV = Object.freeze({
  OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_CONFIG_DIR: null,
  'GIT_*': null,
});

/**
 * What an OpenCode run's serve environment carries for its confinement (server.js ensureIsolatedServe): an evaluation
 * run's (no project configuration, no file watcher, git's safety settings: lib/skills/eval-confinement.js
 * openCodeEvalEnv), a protected worker's (OPENCODE_PROTECTED_WORKER_ENV), else null. A value of null removes that
 * variable from the serve's environment. Throws when the evaluation folder cannot be resolved: the serve must not start
 * unconfined.
 */
export function openCodeRunEnvFor(state = {}) {
  if (state.confinement?.kind === EVAL_CONFINEMENT) return openCodeEvalEnv(resolveEvalConfinement(state.confinement, state.cwd));
  if (openCodeProtectedWorker(state)) return { ...OPENCODE_PROTECTED_WORKER_ENV };
  return null;
}

/**
 * An evaluation trial with the skill: its copy placed in the run's own OpenCode configuration folder (`configDir`,
 * server.js setupOpencodeLoopConfig's, removed with the run's serve), where OpenCode reads it as a global skill
 * (lib/skills/eval-confinement.js placeOpenCodeEvalSkill). → the folder, or null (not an evaluation, a baseline, a
 * grader). Throws when it cannot be placed: the run must not start without the skill it tests.
 */
export function openCodeEvalSkillFor(state = {}, configDir) {
  if (state.confinement?.kind !== EVAL_CONFINEMENT) return null;
  return placeOpenCodeEvalSkill(resolveEvalConfinement(state.confinement, state.cwd), configDir);
}

/** Final assistant text carried by a Codex SDK stream event, or null. */
export function codexAgentMessageText(event) {
  if (!event) return null;
  if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
    const text = event.item.text ?? event.item.content;
    return typeof text === 'string' ? text : null;
  }
  if (event.type === 'agent_message') {
    const text = event.text ?? event.message;
    return typeof text === 'string' ? text : null;
  }
  return null;
}

// ── Codex output schemas ─────────────────────────────────────────────────────
//
// Codex sends an output schema as a strict response_format: every object must
// set additionalProperties:false and list every property in `required`, or the
// turn fails in seconds with "Invalid schema for response_format".

const SCHEMA_UNIONS = ['anyOf', 'oneOf', 'allOf'];
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
const isSchema = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A schema that also accepts null: how a strict schema says a field may be left out. */
function nullableSchema(schema) {
  if (!isSchema(schema)) return schema;
  const types = Array.isArray(schema.type) ? schema.type : typeof schema.type === 'string' ? [schema.type] : null;
  if (types?.includes('null')) return schema;
  // A plain scalar widens its type. Anything else (an enum or const would still refuse null, an
  // object, an array, a union) gets null as a branch of its own.
  if (types && types.every((type) => SCALAR_TYPES.has(type)) && !('enum' in schema) && !('const' in schema)) return { ...schema, type: [...types, 'null'] };
  if (!types && Array.isArray(schema.anyOf)) {
    return schema.anyOf.some((branch) => branch?.type === 'null') ? schema : { ...schema, anyOf: [...schema.anyOf, { type: 'null' }] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}

/**
 * A copy of an output schema in the strict form Codex accepts: every object gets
 * additionalProperties:false and requires all its properties, and a property the
 * caller left optional also accepts null (see dropOptionalNulls). Recurses into
 * properties, items, anyOf / oneOf / allOf and $defs. The caller's schema is not touched.
 */
export function strictCodexSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictCodexSchema);
  if (!isSchema(schema)) return schema;
  const out = { ...schema };
  for (const key of SCHEMA_UNIONS) if (Array.isArray(out[key])) out[key] = out[key].map(strictCodexSchema);
  if (out.items && typeof out.items === 'object') out.items = strictCodexSchema(out.items);
  for (const key of ['$defs', 'definitions']) {
    if (isSchema(out[key])) out[key] = Object.fromEntries(Object.entries(out[key]).map(([name, value]) => [name, strictCodexSchema(value)]));
  }
  const isObject = out.type === 'object' || (Array.isArray(out.type) && out.type.includes('object')) || isSchema(out.properties);
  if (!isObject) return out;
  const wasRequired = new Set(Array.isArray(schema.required) ? schema.required : []);
  out.properties = Object.fromEntries(Object.entries(isSchema(schema.properties) ? schema.properties : {}).map(([name, value]) => {
    const strict = strictCodexSchema(value);
    return [name, wasRequired.has(name) ? strict : nullableSchema(strict)];
  }));
  out.required = Object.keys(out.properties);
  out.additionalProperties = false;
  return out;
}

/** The schema itself and every anyOf / oneOf / allOf branch under it: the shapes a value may have. */
function schemaBranches(schema) {
  if (!isSchema(schema)) return [];
  const out = [schema];
  for (const key of SCHEMA_UNIONS) for (const branch of Array.isArray(schema[key]) ? schema[key] : []) out.push(...schemaBranches(branch));
  return out;
}

/**
 * A structured answer read back against the caller's own schema: a null in a field that schema
 * left optional (strictCodexSchema made it required and nullable) means "left out", so the key
 * is dropped. A null in a field the caller required stays.
 */
export function dropOptionalNulls(value, schema) {
  if (Array.isArray(value)) {
    const items = schemaBranches(schema).map((branch) => branch.items).find(isSchema) || null;
    return value.map((item) => dropOptionalNulls(item, items));
  }
  if (!value || typeof value !== 'object') return value;
  const shapes = schemaBranches(schema).filter((branch) => isSchema(branch.properties));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    const owners = shapes.filter((shape) => Object.hasOwn(shape.properties, key));
    if (item === null && owners.length && owners.every((shape) => !(Array.isArray(shape.required) && shape.required.includes(key)))) continue;
    out[key] = dropOptionalNulls(item, owners[0]?.properties[key] || null);
  }
  return out;
}

/** The final message of a turn that had an output schema, as the object it is (optional nulls dropped), else null. */
function codexStructuredOutput(text, schema) {
  let value = null;
  try { value = JSON.parse(String(text || '').trim()); } catch { return null; }
  return value && typeof value === 'object' ? dropOptionalNulls(value, schema) : null;
}

// A credential can be split at any boundary, including inside a JSON escape.
// Hold only a suffix that may still complete a configured value or token.
function secretForms(values) {
  return [...new Set(values.filter(Boolean).flatMap(v => [v, JSON.stringify(v).slice(1,-1)]))];
}
function safeDelta(slot, externalValues, final = false) {
  const clean = redactMcpValues(slot.text, externalValues);
  let end = clean.length;
  if (!final) {
    for (const secret of externalValues) {
      for (let at = clean.indexOf(secret[0], Math.max(0, clean.length - secret.length + 1));
           at >= 0 && at < end; at = clean.indexOf(secret[0], at + 1)) {
        if (secret.startsWith(clean.slice(at))) { end = at; break; }
      }
    }
  }
  slot.text = clean.slice(end);
  const value = slot.tokens.push(clean.slice(0,end)) + (final ? slot.tokens.flush() : '');
  return value;
}

function deltaSink(secrets) {
  const streams = new Map();
  return {
    push(key, chunk, send) {
      const slot = streams.get(key) || {text:'',tokens:createTokenStreamRedactor()};
      slot.text += chunk;
      slot.send = send;
      streams.set(key, slot);
      const value = safeDelta(slot, secrets);
      if (value) send(value);
    },
    flush() {
      for (const slot of streams.values()) {
        const value = safeDelta(slot, secrets, true);
        if (value) slot.send(value);
      }
      streams.clear();
    },
  };
}

/** Create one durable Codex SDK thread and reuse it for every loop iteration. */
export async function createCodexNativeLoopAdapter(options = {}) {
  const {
    runId, cwd, model, effort, codexHome, codexPath, browserSessionId,
    browserTabId, onIdentity = () => {}, onEvent = () => {},
    CodexClass = Codex,
    extraEnv = {}, permissionPolicy: rawPolicy = 'auto', permissionBroker = null, capability: rawCapability = 'full',
    outputSchema = null, desktopGrantProvider = null, modelContextWindow = null, contextMode = null,
    // The run's terminal token (lib/terminal-tokens.js, NativeLoopRuntime): a function, never in the state file.
    terminalTokenProvider = null,
    // Image creation runs (assistant dispatch): 'image' → each turn returns the images it generated.
    collectMedia = null,
    // Assistant task runs: the browser policy's hook and the run's notes (a function: never in the state file), and
    // the registered code projects its test runners may also run in (lib/browser-policy-roots.js, read as the run starts).
    runMode = 'loop', onNote = null, browserPolicyTrust = null, policyRoots = [],
    // Inherited variables to remove before extraEnv applies (the Codex account's launch:
    // lib/codex-accounts.js launchFor() — inherited OpenAI/Codex credentials never reach the run).
    unsetEnv = [],
    // The Admin sandbox setting when the run started (lib/agent-sandbox-elevation.js): the Windows
    // sandbox every `codex exec` of the thread may use. The run keeps it while it lives.
    adminSandbox = false,
    // A skill-drafting run's confinement (lib/skills/draft-confinement.js codexDraftOptions): the sandbox around the
    // workspace, no network, no MCP server.
    confinement = null,
    // The Protect workers setting as the run starts (lib/worker-confinement.js), the run's own scratch folder and
    // SynaBun's own port (a guarded worker's shell may not call it).
    guardMode = WORKER_GUARD_DEFAULT, scratchDir = null, serverPort = null, localPortRange = null,
  } = options;
  const permissionPolicy = normalizePermissionPolicy(rawPolicy);
  const capability = normalizeCapability(rawCapability);
  // Resolved before anything starts: a confinement that cannot be set up stops the run (never an unconfined start).
  let drafted = null;
  let evaluated = null;
  if (confinement?.kind === EVAL_CONFINEMENT) {
    // A skill-evaluation run (lib/skills/eval-confinement.js): the sandbox around its job folder (read-only for a
    // grader, a judge or a proposer), no network, no web search, every MCP server disabled.
    let held;
    try { held = resolveEvalConfinement(confinement, cwd); } catch (error) { throw confinementUnsupportedError('Codex', error?.message || error, 'an evaluation folder'); }
    evaluated = { held, ...codexEvalOptions(held, { codexHome, projectDir: cwd }) };
  } else if (confinement) {
    let confined;
    try { confined = resolveDraftConfinement(confinement, cwd); } catch (error) { throw confinementUnsupportedError('Codex', error?.message || error); }
    drafted = codexDraftOptions(confined, { codexHome, projectDir: cwd });
  }
  // Either confinement's options (the thread's sandbox and the config's MCP switches): one shape.
  const boxed = drafted || evaluated;
  const guard = boxed ? null : workerGuardFor({ capability, cwd, guardMode, scratchDir, confinement: null, serverPort, localPortRange });
  // Discover, launch and open the thread in the same project. Without a project
  // a guarded worker uses its scratch folder, including during initialization.
  const workingDirectory = resolve(cwd || guard?.cwd || process.cwd());
  // "<id>[extended]" (the Assistant's extended-context row) runs <id> with the
  // larger window the dispatcher read from the catalog; never silently at 272k.
  const legacyExtended = /\[extended\]$/i.test(String(model || ''));
  const extended = contextMode === 'extended' || legacyExtended;
  const runModel = legacyExtended ? String(model).replace(/\[extended\]$/i, '') : model;
  if (extended && !(Number(modelContextWindow) > 0)) throw new Error(`Extended context is unavailable for ${runModel}.`);
  // Legacy exec loops have no approval channel. Task workers use an app-server.
  if (permissionPolicy === 'ask' && runMode !== 'task') throw policyUnsupportedError('Codex', permissionPolicy);
  // Assistant task runs: SynaBun's browser policy as a PreToolUse hook the
  // user's Codex trusts (the brain's route-gate mechanism), and no web search
  // of Codex's own. Without a trusted hook the policy is instructions only
  // (the task prompt), and the run's notes say so.
  const task = runMode === 'task';
  let browserPolicy = null;
  if (task) {
    try { browserPolicy = await codexBrowserPolicyHook({ codexBin: codexPath || null, ...(browserPolicyTrust ? { trust: browserPolicyTrust } : {}) }); } catch { browserPolicy = null; }
    if (!browserPolicy) { try { onNote?.(CODEX_BROWSER_POLICY_UNTRUSTED_NOTE); } catch {} }
  }
  const pins = stringEnv({
    SYNABUN_TERMINAL_SESSION: runId,
    SYNABUN_RUN_MODE: options.runMode === 'task' ? 'task' : undefined,
    SYNABUN_PROJECT: cwd ? memoryProject(workingDirectory) : 'global',
    SYNABUN_BROWSER_SESSION: browserSessionId,
    SYNABUN_BROWSER_TAB: browserTabId,
    SYNABUN_TOOLS: runtimeToolsValue((() => { const list = nativeToolSelection(options, 'codex'); return list.items.includes('all') ? list.items : [...list.groups, ...list.servers]; })()),
    SYNABUN_TOOL_CATALOG_MODE: 'deferred',
    // Computer-use workers: the grant unlocks the `computer` group in the MCP child.
    SYNABUN_DESKTOP_GRANT: typeof desktopGrantProvider === 'function' ? desktopGrantProvider() || undefined : undefined,
  });
  const inherited = { ...process.env };
  for (const key of ['SYNABUN_PROFILE', 'SYNABUN_RUNTIME_PROFILE_PATH', 'SYNABUN_TOOLS', 'SYNABUN_TOOLS_PATH']) delete inherited[key];
  for (const key of Array.isArray(unsetEnv) ? unsetEnv : []) delete inherited[key];
  // A worker never holds a brain's launch credential (the Assistant's own identity) or an owner's page secret.
  delete inherited.SYNABUN_BRAIN_TOKEN;
  // …nor another run's terminal token: only its own, below.
  delete inherited[TERMINAL_TOKEN_ENV];
  // The worker's shell must not inherit the owner's live-data paths (its MCP child gets them through its own
  // config: server.js buildCodexMcpEnv). A worker that boots a temp server or runs the suite stays off the live DB.
  for (const key of LIVE_DATA_ENV) delete inherited[key];
  // The hook reads the run's project and the other projects its test runners may run in (a JSON list) from its env.
  const policyEnv = browserPolicy ? { SYNABUN_BROWSER_POLICY_CWD: workingDirectory, SYNABUN_BROWSER_POLICY_ROOTS: JSON.stringify(Array.isArray(policyRoots) ? policyRoots : []) } : {};
  // The run's terminal token (lib/terminal-tokens.js): in the Codex process's environment only, which its SynaBun MCP
  // server takes by name (env_vars). The pins above travel as `-c` values on a command line every account of the
  // computer can read; the token never does. Codex's default shell policy keeps a *TOKEN* variable out of the shell
  // commands it runs. A drafting or evaluation run starts no MCP server, so it gets none.
  const terminalToken = !boxed && typeof terminalTokenProvider === 'function' ? (terminalTokenProvider() || null) : null;
  const env = withServeEnv(stringEnv({ ...inherited, ...pins, CODEX_HOME: codexHome, ...policyEnv, ...stringEnv(extraEnv), ...(terminalToken ? { [TERMINAL_TOKEN_ENV]: terminalToken } : {}) }), evaluated ? evalGitSafetyEnv(evaluated.held.root) : null);
  const config = { ...codexWindowsSandboxConfig(adminSandbox) };
  if (Object.keys(pins).length) config.mcp_servers = codexWorkerMcpServers({ pins, tokenEnv: terminalToken ? TERMINAL_TOKEN_ENV : null, task, questionTimeoutMs: options.questionTimeoutMs });
  let allowedServers = [];
  let externalValues = secretForms([...(options.externalValues || []), terminalToken]);
  if (!boxed) {
    const inventory = externalServerInventory({ provider: 'codex', cwd: workingDirectory, codexHome, env, home: env.HOME, dataHome: memoryConfig.dataHome, managed: options.runMode === 'task', ...options.externalMcpContext });
    if (task || options.brokerExternal) {
      config['features.apps'] = false;
      config['features.plugins'] = false;
    }
    const list = nativeToolSelection(options, 'codex');
    const scope = selectExternalServers(options.brokerExternal ? [] : list.servers, inventory);
    allowedServers = scope.names;
    const entries = Object.fromEntries(allowedServers.map(name => [name, inventory.nativeEntry(name)]));
    externalValues = secretForms([...externalValues, ...mcpSecretValues(entries, {env})]);
    if (task) for (const name of allowedServers) {
      if (capability === 'read-only') {
        codexMcpEnabledOverride(name); // a dotted name cannot be addressed safely
        const enabled = inventory.nativeEntry(name)?.enabled_tools;
        if (Array.isArray(enabled)) {
          const reads = enabled.filter(tool => typeof tool === 'string' && !MCP_WRITE_VERB.test(tool));
          if (reads.length) config['mcp_servers.' + name + '.enabled_tools'] = reads;
          else config[codexMcpEnabledOverride(name)] = false;
        }
      }
      const vetoes = MCP_SERVER_WRITE_TOOLS[name];
      if (!vetoes) continue;
      const disabled = inventory.disabledToolsFor(name);
      config['mcp_servers.' + name + '.disabled_tools'] = [...new Set([...disabled, ...vetoes])];
    }
    // Leaf overrides preserve native transports/env. Codex treats quotes in a
    // path literally; reject unaddressable names rather than launch a wider scope.
    for (const name of scope.disabled) {
      if (inventory.servers.find(row => row.name === name)?.reason === 'disabled-in-provider') continue;
      config[codexMcpEnabledOverride(name)] = false;
    }
  }
  // A drafting or evaluation run: every MCP server disabled (SynaBun's keeps its pins beside the switch; they never start).
  if (boxed) config.mcp_servers = { ...(config.mcp_servers || {}), ...Object.fromEntries(Object.entries(boxed.config.mcp_servers).map(([name, value]) => [name, { ...(config.mcp_servers?.[name] || {}), ...value }])) };
  if (extended) config.model_context_window = Math.floor(Number(modelContextWindow));
  if (browserPolicy) Object.assign(config, browserPolicy.config);
  // The SDK is always told which Codex to start: the user's own installation.
  // SynaBun carries none, and left to itself the SDK would look for one inside
  // its own packages and report that as a broken install.
  if (!codexPath && CodexClass === Codex) {
    const error = new Error('Codex CLI not found. Codex is installed separately from SynaBun: install it, then run this again.');
    error.code = 'CODEX_NOT_INSTALLED';
    throw error;
  }
  const WorkerCodex = task && !boxed && CodexClass === Codex ? CodexWorkerAppServer : CodexClass;
  const codex = new WorkerCodex({
    ...(task && !boxed ? { cwd: workingDirectory, brokerSkills: true, allowedServers, readOnlyExternal: capability === 'read-only' } : {}),
    permissionPolicy,
    onRequest: permissionBroker && !boxed ? async (packet, signal) => {
      const question = isCodexQuestion(packet);
      if (!question && permissionPolicy !== 'ask') return { error: { code: -32601, message: 'Unexpected worker approval request' } };
      const reply = await permissionBroker.request({ kind: question ? 'ask' : 'tool', toolName: packet.method, input: packet.params, questions: workerQuestions(packet.params), protocol: { provider: 'codex', method: packet.method, id: packet.id }, signal });
      return codexWorkerReply(packet, reply);
    } : null,
    onProcess: options.onProcess, signal: options.signal, apiKey: options.apiKey, configArgs: options.configArgs,
    ...(codexPath ? { codexPathOverride: codexPath } : {}),
    env,
    config,
  });
  // The SDK reads `codex exec --json` with readline, which also breaks lines at
  // U+2028 / U+2029: a command printing one ended the run with "Failed to parse item".
  patchCodexLineSplitting(codex);
  const parent = dirname(workingDirectory);
  // The sandbox: a drafting run's (the workspace, no network); an enforced guard's (lib/worker-confinement.js
  // codexSandboxFor: read-only, or workspace-write with the working directory and the scratch folder, never the
  // parent folder); else today's (the capability's mode, the parent folder writable too).
  const sandboxed = guard?.enforced ? codexSandboxFor(guard, { parentDir: parent && parent !== workingDirectory ? parent : null, scratchDir }) : null;
  // A guarded Codex worker (Protect workers = Enforce) runs with network OFF in Codex's own sandbox. Codex's
  // sandbox network is all-or-nothing (no per-host/loopback denial on this CLI), so SynaBun cannot wrap it in an
  // outer Seatbelt (nested sandbox-exec is refused): turning the network off is the only way its shell commands
  // (node -e, curl, a script) cannot reach SynaBun's own control port or any other local endpoint. The owner has
  // accepted that read-only / workspace Codex workers lose internet (HTTPS, npm, git fetch) for their shell. The
  // worker's SynaBun MCP child runs outside this command sandbox, so remember / recall / browser tools still work.
  // With Protect workers off there is no sandbox to keep them apart: the network stays on.
  const codexNetworkOff = !!(boxed || confinementSandboxed(guard));
  const ownSandboxMode = codexSandboxModeFor({ permissionPolicy, capability, guardMode });
  const threadOptions = {
    workingDirectory,
    model: runModel || undefined,
    modelReasoningEffort: normalizeCodexEffort(effort),
    approvalPolicy: 'never',
    sandboxMode: boxed ? boxed.thread.sandboxMode : sandboxed ? sandboxed.sandboxMode : ownSandboxMode,
    skipGitRepoCheck: true,
    networkAccessEnabled: !codexNetworkOff,
    ...(task || boxed ? { webSearchMode: 'disabled' } : {}),
    additionalDirectories: boxed ? undefined : sandboxed ? sandboxed.additionalDirectories : parent && parent !== workingDirectory ? [parent] : undefined,
  };
  const thread = options.resumeThreadId ? codex.resumeThread(options.resumeThreadId, threadOptions) : codex.startThread(threadOptions);
  try { await thread.ready?.(); } catch (error) { await codex.dispose?.(); throw error; }
  if (thread.id) onIdentity({ providerThreadId: thread.id, providerSessionId: thread.id });
  let alive = true;
  let activeAbort = null;
  let activeTurn = null;
  // A guarded run says at its start what holds it: Codex's sandbox never reports to SynaBun by itself, so this is
  // the one place the note is written before any command (the run's notes, then its events).
  if (guard?.sandbox === false) {
    try {
      onNote?.(guard.team && guard.capability !== 'read-only'
        ? `worker sandbox off: Codex runs in ${sandboxed.sandboxMode} with the network on. Slice "${guard.team.sliceId}" still changes only its own files of the project; on Codex nothing stops another write as it happens, and the slice is refused when it finishes if it made one.`
        : `worker sandbox off: this run still changes nothing (capability read-only), so Codex keeps its ${sandboxed.sandboxMode} mode; the network is on.`);
    } catch {}
  } else if (guard) {
    try { onNote?.(`worker confinement (${guard.mode}, capability ${guard.capability}): Codex sandbox ${sandboxed ? sandboxed.sandboxMode : ownSandboxMode}${guard.enforced ? `, writable: ${guard.writable.join(', ')}` : ' as before (warn: what Enforce would refuse is noted)'}`); } catch {}
    // Network-off is the one way a Codex worker's shell cannot reach SynaBun's control port (Codex runs its own
    // sandbox, which SynaBun cannot wrap, and its network is all-or-nothing). Say it plainly, once, at the start.
    if (guard.enforced) { try { onNote?.('This protected Codex worker has NO internet for its shell commands: Codex\'s sandbox network is all-or-nothing, so to keep its commands off SynaBun\'s control port (and every local port) the network is off. HTTPS, npm install and git fetch will fail in the shell; your SynaBun MCP tools (remember, recall, browser) still work. A run that needs internet in its shell must use capability "full".'); } catch {} }
    else { try { onNote?.('warn mode: Enforce would also turn this Codex worker\'s shell network off (no internet), so its commands could not reach SynaBun\'s control port.'); } catch {} }
  }
  if (drafted) { try { onNote?.('skill-draft confinement: Codex sandbox workspace-write around the drafting folder, no network, no web search, every MCP server disabled; the shell stays, inside the sandbox'); } catch {} }
  if (evaluated) { try { onNote?.(`skill-eval confinement (${evaluated.held.role}): Codex sandbox ${evaluated.thread.sandboxMode} around the evaluation folder, no network, no web search, every MCP server disabled; the shell stays, inside the sandbox`); } catch {} }
  /**
   * A command Codex already ran (item.completed command_execution), reported as what happened: it ran and the
   * heuristic objected, or Codex's sandbox refused an operation of it (lib/worker-confinement.js codexCommandEvent).
   */
  const noteCommand = (item, meta) => {
    if (!guard || item?.type !== 'command_execution') return;
    const event = codexCommandEvent(item, guard);
    if (event) onEvent({ provider: 'codex', runId, iteration: meta?.iteration, event });
  };
  // The sidepanel keys a turn's items by this sequence, including across a restart.
  // Scheduled SDK turns restart their item IDs; app-server workers keep their thread IDs.
  let providerTurn = Number(options.providerTurnBase) || 0;
  // Generated images already returned by an earlier turn, and when the thread began (its rollout's day).
  const mediaSeen = new Set();
  let threadStartedMs = 0;

  return {
    identity: () => ({ providerThreadId: thread.id, providerSessionId: thread.id }),
    isAlive: () => alive,
    describe: () => ({
      provider: 'codex', permissionPolicy, capability, sandboxMode: boxed ? boxed.thread.sandboxMode : sandboxed ? sandboxed.sandboxMode : ownSandboxMode,
      networkOff: codexNetworkOff,
      windowsSandbox: codexWindowsSandbox(adminSandbox),
      ...(task ? { browserPolicy: browserPolicy ? 'hook' : 'instructions' } : {}),
      ...(drafted ? { confinement: 'skill-draft', root: cwd } : {}),
      ...(evaluated ? { confinement: EVAL_CONFINEMENT, role: evaluated.held.role, root: cwd } : {}),
      ...(guard ? { guard: describeGuard(guard) } : {}),
    }),
    async runTurn(prompt, meta = {}) {
      if (!alive) throw new Error('Codex native loop is closed');
      if (activeTurn) throw new Error('Codex native loop already has an active turn');
      providerTurn += 1;
      const turn = providerTurn;
      onEvent({
        provider: 'codex',
        runId,
        iteration: meta.iteration,
        providerTurn: turn,
        event: { type: 'synabun.user_prompt', text: String(prompt || '') },
      });
      activeAbort = new AbortController();
      activeTurn = (async () => {
        const turnOptions = { signal: activeAbort.signal };
        const schema = meta.outputSchema || outputSchema;
        // Codex takes strict schemas only: it gets a strict copy, and the answer is read back
        // against the caller's own.
        if (schema && typeof schema === 'object') turnOptions.outputSchema = strictCodexSchema(schema);
        const turnStartedMs = Date.now();
        if (!threadStartedMs) threadStartedMs = turnStartedMs;
        const streamed = await thread.runStreamed(prompt, turnOptions);
        let failure = null;
        let completed = false;
        let text = '';
        let usage = null;
        const media = [];
        try {
          for await (const raw of streamed.events) {
            const event = redactMcpValues(raw, externalValues);
            // The app-server adapter emits accumulated snapshots, not deltas.
            if (event?.type === 'item.updated' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
              event.item.text = safeDelta({text:event.item.text,tokens:createTokenStreamRedactor()}, externalValues);
            }
            if (event?.type === 'thread.started' && event.thread_id) {
              onIdentity({ providerThreadId: event.thread_id, providerSessionId: event.thread_id });
            }
            const agentText = codexAgentMessageText(event);
            if (agentText !== null) text = agentText;
            const saved = codexStreamMedia(event);
            if (saved) media.push(saved);
            if (event?.type === 'item.completed') { try { noteCommand(event.item, meta); } catch { /* a note, never the turn */ } }
            if (event?.type === 'turn.failed') failure = codexFailureMessage(event.error);
            if (event?.type === 'turn.completed') { completed = true; if (event.usage) usage = event.usage; }
            if (event?.type === 'error') failure = codexFailureMessage(event);
            onEvent({ provider: 'codex', runId, iteration: meta.iteration, providerTurn: turn, event });
          }
        } catch (error) {
          if (failure) throw new Error(failure, { cause: error });
          throw error;
        }
        if (failure) throw new Error(failure);
        if (!completed) throw new Error('Codex stream ended before turn.completed');
        const identity = { providerThreadId: thread.id, providerSessionId: thread.id };
        onIdentity(identity);
        // Image creation runs only. The stream carries no image tool items today (the rollout, or
        // generated_images/, does); either way only this thread's own saved files count.
        let found = [];
        if (collectMedia && thread.id) {
          try {
            found = ownCodexImages({ codexHome, threadId: thread.id, items: media });
            if (!found.length) found = await collectCodexMedia({ codexHome, threadId: thread.id, sinceMs: turnStartedMs - 1000, threadStartedMs });
          } catch { found = []; }
        }
        const fresh = found.filter((item) => !mediaSeen.has(item.path));
        for (const item of fresh) mediaSeen.add(item.path);
        // With an output schema the final message is the JSON itself.
        const structured = turnOptions.outputSchema ? codexStructuredOutput(text, schema) : null;
        return { ...identity, text, usage, result: { text, usage }, ...(structured ? { structured } : {}), ...(fresh.length ? { media: fresh } : {}) };
      })();
      try { return await activeTurn; }
      finally { activeTurn = null; activeAbort = null; }
    },
    async abort(reason = 'aborted') {
      if (activeAbort) activeAbort.abort(asAbortError(reason));
      return true;
    },
    async dispose() {
      alive = false;
      if (activeAbort) activeAbort.abort(asAbortError('disposed'));
      await codex.dispose?.();
    },
  };
}

/** Create one streaming-input Claude Agent SDK query for the whole loop. */
export async function createClaudeNativeLoopAdapter(options = {}) {
  const {
    runId, cwd, model, effort, browserSessionId, browserTabId,
    mcpUrl, onIdentity = () => {}, onEvent = () => {}, queryFactory = claudeQuery,
    includePartialMessages = process.platform !== 'win32',
    // Which Claude Code runs the loop: the answer of resolveClaudeSdkExecutable()
    // (lib/claude-executable.js), as the host worked it out. A caller without
    // one names the pieces instead: the cli-config override and the installed CLI.
    claudeExecutable = null, sdkExecutable = null, claudeBin = null, logWarn = console.warn,
    // Task-mode options (assistant dispatch).
    extraEnv = {}, permissionPolicy: rawPolicy = 'auto', permissionBroker = null,
    capability: rawCapability = 'full', maxBudgetUsd = null, outputSchema = null, runMode = 'loop',
    desktopGrantProvider = null,
    // The run's terminal token (lib/terminal-tokens.js, NativeLoopRuntime): a function, never in the state file.
    terminalTokenProvider = null,
    // Inherited variables to remove before extraEnv applies (the Claude account's launch:
    // credentials the server was started with never reach a worker).
    unsetEnv = [],
    // The host's last word on the environment: on Windows the Git Bash it names (lib/git-bash/).
    childEnv = null,
    // A skill-drafting run (lib/skills/draft-confinement.js): file tools in its folder only, nothing else.
    confinement = null,
    // The Protect workers setting as the run starts (lib/worker-confinement.js), the run's own scratch folder and
    // SynaBun's own port (a guarded worker's shell may not call it; read from mcpUrl when not given).
    guardMode = WORKER_GUARD_DEFAULT, scratchDir = null, serverPort = null, localPortRange = null,
    // Assistant task runs: the registered code projects the browser policy lets test runners run in besides the
    // run's own (lib/browser-policy-roots.js, read as the run starts).
    policyRoots = [],
    // A run resumed after a server restart (assistant-dispatch.js resumeRun): the Claude session to continue, and the
    // cost counter the resumed CLI starts from (it restores its total from the transcript's last `cost-state` line,
    // lib/worker-resume.js readCostState), so the first turn after it is charged only for itself.
    resumeSessionId = null, costBaseUsd = 0,
    // Told the CLI's process once it is spawned ({ pid, startedAt, command }): a run that outlives this server is
    // found by it (the next start ends an orphan before it resumes the session).
    onProcess = null,
    // A turn that ends while a background shell or Monitor it started still runs waits for that work: the CLI
    // comes back by itself when it settles (lib/claude-background-hold.js). false turns it off; an object sets
    // its limits ({ idleMs, resumeGraceMs, followGraceMs }).
    backgroundHold = true,
  } = options;
  const permissionPolicy = normalizePermissionPolicy(rawPolicy);
  const capability = normalizeCapability(rawCapability);
  // Resolved before anything starts: a confinement that cannot be set up stops the run (never an unconfined start).
  let evaluated = null;
  if (confinement?.kind === EVAL_CONFINEMENT) {
    try { evaluated = resolveEvalConfinement(confinement, cwd); } catch (error) { throw confinementUnsupportedError('Claude Code', error?.message || error, 'an evaluation folder'); }
  }
  const confined = confinement && !evaluated ? resolveDraftConfinement(confinement, cwd) : null;
  // Either confinement (drafting, evaluation): no worker guard, nothing asked, never bypassPermissions.
  const held = confined || evaluated;
  const evalOptions = evaluated ? evalClaudeOptions(evaluated) : null;
  // The worker confinement of a read-only / workspace run: a PreToolUse hook on every call (subagents' included),
  // which Claude Code runs before any permission mode, so the run keeps bypassPermissions and nothing waits.
  const guard = workerGuardFor({ capability, cwd, guardMode, scratchDir, confinement: held, serverPort: serverPortOf(mcpUrl, serverPort), localPortRange });
  const askMode = !held && permissionPolicy === 'ask' && typeof permissionBroker?.request === 'function';
  const input = createInputQueue();
  const abortController = new AbortController();
  let alive = true;
  let sessionId = null;
  let activeTurn = null;
  // Results the CLI still owes for turns a steer cut (abort('steered')): each interrupted prompt ends with one result
  // of its own, which must not settle the turn sent after it.
  let staleResults = 0;
  // A turn still waiting to start (the MCP scope check) has no prompt at the CLI yet: an abort then ends it before
  // the prompt goes ({ reason } while it waits, read once runTurn may send).
  let startingTurn = null;
  // The session's live background tasks (shells, Monitors, agents): what a turn of this run waits for.
  const bgTasks = createBackgroundTasks();
  const holdLimits = backgroundHold && typeof backgroundHold === 'object' ? { ...BACKGROUND_HOLD_DEFAULTS, ...backgroundHold } : BACKGROUND_HOLD_DEFAULTS;
  const inherited = cleanClaudeEnvironment();
  for (const key of ['SYNABUN_PROFILE', 'SYNABUN_RUNTIME_PROFILE_PATH', 'SYNABUN_TOOLS', 'SYNABUN_TOOLS_PATH']) delete inherited[key];
  for (const key of Array.isArray(unsetEnv) ? unsetEnv : []) delete inherited[key];
  // A worker never holds a brain's launch credential (the Assistant's own identity) or an owner's page secret.
  delete inherited.SYNABUN_BRAIN_TOKEN;
  // …nor another run's terminal token: its own goes in its MCP header (below).
  delete inherited[TERMINAL_TOKEN_ENV];
  // The run's terminal token (lib/terminal-tokens.js): the X-Synabun-Terminal-Token header of its SynaBun MCP entry,
  // which referenceClaudeMap turns into a variable the CLI expands from its own environment (never its argv or a
  // file). A drafting or evaluation run has no MCP server, so it gets none.
  const terminalToken = !held && typeof terminalTokenProvider === 'function' ? (terminalTokenProvider() || null) : null;
  // The worker's shell must not inherit the owner's live-data paths: a Claude worker's MCP is in-process HTTP (it
  // reaches the DB through the Neural Interface, never from this env), so nothing here needs them.
  for (const key of LIVE_DATA_ENV) delete inherited[key];
  const ownEnv = stringEnv({
    ...inherited,
    SYNABUN_TERMINAL_SESSION: runId,
    SYNABUN_RUN_MODE: options.runMode === 'task' ? 'task' : undefined,
    SYNABUN_PROJECT: cwd ? memoryProject(cwd) : 'global',
    SYNABUN_BROWSER_SESSION: browserSessionId,
    SYNABUN_BROWSER_TAB: browserTabId,
    ...stringEnv(extraEnv),
  });
  // Apply after every inherited/child environment overlay: drop ALL GIT_* first, then SynaBun's own safety entries.
  const env = withServeEnv(typeof childEnv === 'function' ? stringEnv(childEnv(ownEnv)) : ownEnv, evalOptions?.env);
  const brokerRequest = async (request) => {
    try {
      const reply = await permissionBroker.request({
        runId, provider: 'claude-code', signal: abortController.signal, ...request,
      });
      return reply && typeof reply === 'object' ? reply : { behavior: 'deny' };
    } catch (error) {
      return { behavior: 'deny', message: providerErrorMessage(error, 'Permission request failed') };
    }
  };
  const headers = stringEnv({
    'X-Synabun-Terminal': runId,
    'X-Synabun-Project': cwd ? memoryProject(cwd) : 'global',
    'X-Synabun-Memory-Session': runId,
    'X-Synabun-Run-Mode': runMode === 'task' ? 'task' : undefined,
    'X-Synabun-Tools': runtimeToolsValue(resolveStoredTools(options, { source: options.runMode === 'task' ? 'dispatch' : 'launch', provider: 'claude-code' }).groups),
    'X-Synabun-Browser-Session': browserSessionId,
    'X-Synabun-Browser-Tab': browserTabId,
    // Computer-use workers: the grant unlocks the `computer` MCP group.
    'X-Synabun-Desktop-Grant': typeof desktopGrantProvider === 'function' ? desktopGrantProvider() || undefined : undefined,
    // Proves X-Synabun-Terminal to the browser routes (lib/terminal-tokens.js).
    'X-Synabun-Terminal-Token': terminalToken || undefined,
  });
  // Questions use the broker under every policy, independently of tool approvals.
  // ExitPlanMode stays denied: asking does not need a separate plan turn.
  const questionMode = !held && typeof permissionBroker?.request === 'function';
  const denyMatcher = questionMode ? 'ExitPlanMode' : 'AskUserQuestion|ExitPlanMode';
  const denyMessage = 'Dispatched workers do not use plan mode; questions use the live run sidepanel.';
  // A confined run asks canUseTool for every write (permission mode 'default') on top of its PreToolUse hook, and
  // loads no settings file: no user hooks (they would ask it for memories it has no tool to write), no allow rules.
  const bypass = !askMode && !held;
  // The guard's decision on a tool call: refused (enforce) or noted (warn), always written into the run's events.
  let externalPolicy = null;
  let claudeTarget;
  const guardHook = guard ? async (input) => {
    const decision = workerToolDecision(input?.tool_name, input?.tool_input || {}, guard);
    if (!decision) return {};
    onEvent({ provider: 'claude-code', runId, event: confinementEvent(decision, { tool: input?.tool_name, confinement: guard, provider: 'claude-code' }) });
    if (!guard.enforced) return {};
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.reason } };
  } : null;
  const queryOptions = {
    cwd: cwd || process.cwd(),
    permissionMode: bypass ? 'bypassPermissions' : 'default',
    ...(bypass ? { allowDangerouslySkipPermissions: true } : {}),
    includePartialMessages: !!includePartialMessages,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    // A drafting run and every evaluation run read no settings file at all (an evaluation's skill under test comes as
    // its one plugin, below); everything else the user's, the project's and the local ones.
    settingSources: evalOptions ? evalOptions.settingSources : confined ? [] : ['user', 'project', 'local'],
    hooks: {
      PreToolUse: [
      // A skill-drafting run: every call, before any permission mode (lib/skills/draft-confinement.js).
      ...(confined ? [{ hooks: [draftPreToolUseHook(confined)] }] : []),
      // A skill-evaluation run: every call, the same way (lib/skills/eval-confinement.js).
      ...(evaluated ? [{ hooks: [evalPreToolUseHook(evaluated)] }] : []),
      // A guarded worker (capability read-only / workspace): every call, subagents' included (lib/worker-confinement.js).
      ...(guardHook ? [{ hooks: [guardHook] }] : []),
      {
        matcher: denyMatcher,
        hooks: [async () => ({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: denyMessage,
          },
        })],
      },
      ...(questionMode ? [{ matcher: 'AskUserQuestion', hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'The user answers in this run’s sidepanel.' } })] }] : []),
      // Assistant task runs: SynaBun's browser policy (browser-tool-policy.js)
      // on every call, subagents' included, before the bypass and canUseTool.
      ...(runMode === 'task' ? [{
        hooks: [async (input) => {
          let reason = browserToolDenial(input?.tool_name, input?.tool_input || {}, { host: 'claude', cwd: cwd || process.cwd(), roots: policyRoots });
          if (!reason && input?.tool_name?.startsWith('mcp__')) {
            const target = claudeTarget?.(input.tool_name);
            if (!target || (target.server !== 'SynaBun' && capability === 'read-only' && MCP_WRITE_VERB.test(target.tool))
                || !externalPolicy?.(target.server, target.tool, input.tool_input || {}, askMode)) {
              reason = 'External tool not permitted for this worker.';
            } else if (askMode && target.server !== 'SynaBun') {
              return { hookSpecificOutput: {hookEventName:'PreToolUse',permissionDecision:'ask'} };
            }
          }
          return reason ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } : {};
        }],
      }] : [])],
    },
    env,
    abortController,
    canUseTool: async (toolName, toolInput) => {
      if (confined) {
        const reason = draftToolDecision(toolName, toolInput, confined);
        return reason ? { behavior: 'deny', message: reason } : { behavior: 'allow', updatedInput: toolInput };
      }
      if (evaluated) {
        const reason = evalToolDecision(toolName, toolInput, evaluated);
        return reason ? { behavior: 'deny', message: reason } : { behavior: 'allow', updatedInput: toolInput };
      }
      if (toolName === 'ExitPlanMode') return { behavior: 'deny', message: denyMessage };
      if (toolName === 'AskUserQuestion') {
        if (!questionMode) return { behavior: 'deny', message: denyMessage };
        const reply = await brokerRequest({ kind: 'ask', toolName, input: toolInput, questions: toolInput?.questions || [] });
        if (reply.behavior === 'allow') {
          const answers = reply.answers || reply.updatedInput?.answers || {};
          return { behavior: 'allow', updatedInput: { ...(toolInput || {}), answers } };
        }
        return { behavior: 'deny', message: reply.message || 'The question was not answered.' };
      }
      // Loading a deferred question schema is a read, never a permission decision.
      if (toolName === 'ToolSearch') return { behavior: 'allow', updatedInput: toolInput };
      // Computer use is fully autonomous: its guards live in the desktop service,
      // so the orchestrator is never asked to approve individual actions.
      if (askMode && /^mcp__SynaBun__computer(_apps|_ax|_status)?$/.test(String(toolName))) return { behavior: 'allow', updatedInput: toolInput };
      if (askMode) {
        const reply = await brokerRequest({ kind: 'tool', toolName, input: toolInput });
        if (reply.behavior === 'allow') {
          const allowed = { behavior: 'allow', updatedInput: reply.updatedInput || toolInput };
          if (reply.updatedPermissions) allowed.updatedPermissions = reply.updatedPermissions;
          return allowed;
        }
        return { behavior: 'deny', message: reply.message || 'Denied by the orchestrator.' };
      }
      return { behavior: 'allow', updatedInput: toolInput };
    },
  };
  if (confined) {
    // No MCP server at all (SynaBun's or the user's: strict), and only the file tools.
    queryOptions.mcpServers = {};
    queryOptions.strictMcpConfig = true;
    queryOptions.tools = [...DRAFT_TOOLS];
    queryOptions.disallowedTools = [...DRAFT_DISALLOWED_TOOLS];
  } else if (evalOptions) {
    // No MCP server at all, the role's tools only, and the skills it may use: the one under test (a baseline: none),
    // loaded as the run's one local plugin; no hook of any settings file, plugin or skill and no inline shell.
    queryOptions.mcpServers = {};
    queryOptions.strictMcpConfig = true;
    queryOptions.tools = [...evalOptions.tools];
    queryOptions.disallowedTools = [...evalOptions.disallowedTools];
    queryOptions.skills = [...evalOptions.skills];
    queryOptions.settings = { ...evalOptions.settings };
    if (evalOptions.plugins.length) queryOptions.plugins = evalOptions.plugins.map((plugin) => ({ ...plugin }));
  } else if (mcpUrl) queryOptions.mcpServers = { SynaBun: { type: 'http', url: mcpUrl, headers } };
  if (runMode === 'task' && !held) {
    queryOptions.skills = [];
    queryOptions.settings = { ...queryOptions.settings, disableBundledSkills: true, disableClaudeAiConnectors: true };
  }
  let externalScopeNames = [];
  let externalValues = [];
  let privateMcpServers = null;
  let privateMcpDir = null;
  if (!held) {
    const inventory = externalServerInventory({ provider: 'claude-code', cwd, env, home: env.HOME, dataHome: memoryConfig.dataHome, managed: options.runMode === 'task', ...options.externalMcpContext });
    const list = nativeToolSelection(options, 'claude-code');
    const scope = selectExternalServers(options.brokerExternal ? [] : list.servers, inventory);
    const definitions = Object.fromEntries(scope.names.map(name => [name, inventory.definitionFor(name)]));
    if (runMode === 'task') {
      claudeTarget = claudeWorkerNames(scope.names, inventory);
      externalPolicy = nativeExternalPolicy({ provider:'claude-code', cwd:queryOptions.cwd, home:env.HOME,
        env, ...options.externalMcpContext, definitions });
    }
    if (mcpUrl) definitions.SynaBun = { type: 'http', url: mcpUrl, headers };
    const referenced = referenceClaudeMap(definitions, env);
    queryOptions.mcpServers = referenced.mcpServers;
    queryOptions.strictMcpConfig = true;
    Object.assign(env, referenced.env);
    // OAuth and dynamic header helpers are not expanded by the CLI's generic ${VAR} pass.
    // Keep them intact in a private file; the SDK's JSON is replaced before the OS spawn boundary.
    privateMcpServers = structuredClone(referenced.mcpServers);
    for (const [name, definition] of Object.entries(definitions)) {
      if (definition.oauth) privateMcpServers[name].oauth = structuredClone(definition.oauth);
      if (definition.headersHelper) privateMcpServers[name].headersHelper = definition.headersHelper;
    }
    // The external servers' secrets (expanded through the CLI's env), and of SynaBun's own headers its one secret, the
    // run's terminal token: redacted from the run's events and the CLI's stderr.
    externalValues = secretForms([...mcpSecretValues(definitions, { env }), terminalToken]);
    externalScopeNames = Object.keys(definitions);
  }
  if (model) queryOptions.model = model;
  if (effort && CLAUDE_EFFORT_LEVELS.includes(effort)) queryOptions.effort = effort;
  // Off (the route card's, agent_dispatch effort "none"): no thinking at all, over the user's effortLevel setting.
  else if (effort === CLAUDE_EFFORT_OFF) queryOptions.thinking = { type: 'disabled' };
  // Read-only: with the rule enforced (Enforce, and Off: it is no sandbox) the shell stays, limited to read-only
  // commands by the hook, and only the built-in writers are off the list; under Warn today's list, Bash included.
  if (capability === 'read-only' && !held) queryOptions.disallowedTools = guard?.enforced ? [...CLAUDE_READ_ONLY_WRITE_TOOLS] : [...CLAUDE_READ_ONLY_DISALLOWED_TOOLS];
  // The Assistant orchestrates task workers. They never need Claude's Workflow runner.
  if (runMode === 'task' && !held) queryOptions.disallowedTools = [...(queryOptions.disallowedTools || []), 'Workflow'];
  if (Number(maxBudgetUsd) > 0) queryOptions.maxBudgetUsd = Number(maxBudgetUsd);
  if (outputSchema && typeof outputSchema === 'object') queryOptions.outputFormat = { type: 'json_schema', schema: outputSchema };
  // A run resumed after a server restart continues its own Claude session. A tool call the restart cut off is in its
  // transcript without a result: the CLI records it as interrupted (outcome unknown) and the next call goes through.
  if (resumeSessionId) queryOptions.resume = String(resumeSessionId);
  // The CLI's process is spawned here, not inside the SDK, so its pid is known: a server shutdown ends it at once
  // (endProcess), and the next start can tell an orphan from another program. Left to the SDK, a CLI whose server
  // went down only gets its stdin closed: it finishes the tool call in progress (a minute of `sleep` measured) and
  // keeps writing to its transcript, because the SDK's SIGTERM waits 2 s on a timer that dies with the server. The
  // SDK reads no stderr from a process it did not spawn: it is drained here, its tail kept for a failure's message.
  let child = null;
  let stderrTail = '';
  let terminating = false;
  queryOptions.spawnClaudeCodeProcess = (spawnOptions) => {
    if (!alive || abortController.signal.aborted) throw Object.assign(new Error('Claude MCP launch was stopped'), { code: 'MCP_SCOPE_UNENFORCED' });
    const args = [...spawnOptions.args];
    if (privateMcpServers) for (let index = 0; index < args.length - 1; index++) if (args[index] === '--mcp-config') {
      privateMcpDir ||= mkdtempSync(join(tmpdir(), 'synabun-claude-mcp-'));
      args[index + 1] = writePrivateMcpConfig(join(privateMcpDir, 'mcp.json'), privateMcpServers);
    }
    const proc = (options.spawnFactory || spawnProcess)(spawnOptions.command, args, {
      cwd: spawnOptions.cwd, env: spawnOptions.env, signal: spawnOptions.signal,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    child = proc;
    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on('data', (chunk) => { stderrTail = redactMcpValues(`${stderrTail}${chunk}`, externalValues).slice(-2048); });
    proc.stderr?.on('error', () => {});
    if (proc.pid) { try { onProcess?.({ pid: proc.pid, startedAt: new Date().toISOString(), command: String(spawnOptions.command || '') }); } catch { /* a note, never the run */ } }
    return proc;
  };
  const processEnded = () => !child || child.exitCode !== null || (child.signalCode !== null && child.signalCode !== undefined);
  /**
   * End the CLI now (a server shutdown): SIGTERM, which makes it stop the tool call in progress (its process tree
   * included), record that call's result and its cost state, and exit within a second; SIGKILL when it has not exited
   * by `graceMs` (a killed CLI leaves its tool's processes behind, so it is the fallback only). Windows has no SIGTERM
   * (a signal stops the CLI alone, and a dev server its tool started keeps its port): the tree is ended with taskkill.
   * The CLI writes no cost state then; the resume reads what the CLI restores either way (lib/worker-resume.js).
   */
  async function endProcess(graceMs = 1500) {
    const proc = child;
    if (!proc || processEnded()) return;
    const exited = new Promise((resolveExit) => { proc.once('exit', () => resolveExit()); });
    if (process.platform === 'win32') {
      try { spawnProcess('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on?.('error', () => {}); } catch { /* gone */ }
    } else {
      try { proc.kill('SIGTERM'); } catch { /* gone */ }
    }
    await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, Math.max(100, graceMs)))]);
    if (processEnded()) return;
    try { proc.kill('SIGKILL'); } catch { /* gone */ }
    await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, 500))]);
  }
  // The loop runs the user's own Claude Code: SynaBun carries none, and the SDK
  // is never left to look for one. The SDK uses pathToClaudeCodeExecutable
  // verbatim with no validation, so the path was vetted where it was resolved
  // (a bare command name would ENOENT under shell:false).
  //
  // Pre-flight only: an unattended loop has no one to prompt, and retries are
  // owned by native-loop-runtime.js. Without a Claude Code to start, the run
  // fails here, with the reason, instead of somewhere inside the first turn.
  const executable = claudeExecutable || resolveClaudeSdkExecutable({ launcher: claudeBin, sdkExecutable });
  if (executable.ignored) logWarn(`[native-loop] ignoring sdkExecutable override — ${executable.ignored}`);
  if (executable.path) {
    queryOptions.pathToClaudeCodeExecutable = executable.path;
  } else if (queryFactory === claudeQuery) {
    const error = new Error(executable.reason || CLAUDE_NOT_INSTALLED);
    error.code = 'CLAUDE_NOT_INSTALLED';
    throw error;
  }

  let q;
  try { q = queryFactory({ prompt: input, options: queryOptions }); }
  catch (error) { if (privateMcpDir) rmSync(privateMcpDir, { recursive: true, force: true }); throw error; }
  const deltaBuffer = new Map();
  const forwardEvent = (event) => onEvent({ provider: 'claude-code', runId, event: redactMcpValues(event, externalValues) });
  // Timer batches and status events are not content boundaries. Keep a
  // possible configured-secret prefix and token matcher per logical block.
  const flushDelta = (key, final = false) => {
    const slot = deltaBuffer.get(key);
    if (!slot) return;
    clearTimeout(slot.timer);
    slot.timer = null;
    if (final) deltaBuffer.delete(key);
    const value = safeDelta(slot, externalValues, final);
    if (!value) return;
    const inner = slot.event.event;
    const delta = { ...inner.delta, [slot.field]: value };
    forwardEvent({ ...slot.event, event: { ...inner, delta } });
  };
  const flushDeltas = (final = true) => {
    for (const key of [...deltaBuffer.keys()]) flushDelta(key, final);
  };
  const emitEvent = (event) => {
    const inner = event?.type === 'stream_event' ? event.event : null;
    const key = [event.parent_tool_use_id || '', inner?.index].join(':');
    const field = inner?.type === 'content_block_delta' && {
      text_delta:'text', thinking_delta:'thinking', input_json_delta:'partial_json',
    }[inner.delta?.type];
    if (!field) {
      if (inner?.type === 'content_block_stop') flushDelta(key, true);
      flushDeltas(event?.type === 'result' || inner?.type === 'message_stop');
      forwardEvent(event);
      return;
    }
    let slot = deltaBuffer.get(key);
    if (!slot || slot.field !== field) {
      if (slot) flushDelta(key, true);
      slot = { event, field, text: '', timer: null, tokens: createTokenStreamRedactor() };
      deltaBuffer.set(key, slot);
    }
    if (!slot.timer) {
      slot.timer = setTimeout(() => flushDelta(key), 40);
      slot.timer.unref?.();
    }
    slot.text += inner.delta[field] || '';
  };
  // total_cost_usd is this CLI process's running total, not the turn's charge:
  // a warm task run reported $7.87 after turn 1 and $7.99 after a $0.12 turn 2.
  // A turn resolves with its own charge (costUsd) beside the total. A resumed
  // session's CLI starts from the total its transcript recorded (costBaseUsd).
  let reportedCostUsd = Math.max(0, Number(costBaseUsd) || 0);
  const turnCost = (event) => {
    const total = Number(event?.total_cost_usd);
    if (!Number.isFinite(total) || total <= 0) return { costUsd: 0, totalCostUsd: reportedCostUsd };
    // A smaller total is a fresh counter (a restarted process): it counts in full.
    const costUsd = total >= reportedCostUsd ? total - reportedCostUsd : total;
    reportedCostUsd = total;
    return { costUsd: Number(costUsd.toFixed(8)), totalCostUsd: total };
  };
  // ── Background work a turn waits for (lib/claude-background-hold.js) ──
  const holdEvent = (state, meta) => forwardEvent({
    type: 'synabun.background_wait',
    state: state.state,
    ...(state.reason ? { reason: state.reason } : {}),
    iteration: meta?.iteration,
    tasks: (state.tasks || []).map((task) => ({ id: task.id, type: task.type, description: task.description })),
  });
  const turnHoldFor = (turn, meta) => createTurnHold({
    tasks: bgTasks,
    idleMs: holdLimits.idleMs,
    resumeGraceMs: holdLimits.resumeGraceMs,
    followGraceMs: holdLimits.followGraceMs,
    deadlineAt: Number(meta?.deadlineAt) || null,
    // A dispatched worker that wrote its ## Result block is done, whatever it left running.
    shouldHold: runMode === 'task' ? (value) => !resultDeclaresDone(value?.text) : () => true,
    onState: (state) => holdEvent(state, meta),
    // The work ended and the CLI did not come back by itself: one prompt to continue the same turn.
    nudge: () => {
      if (!alive || activeTurn !== turn) return false;
      forwardEvent({ type: 'synabun.user_prompt', text: BACKGROUND_RESUME_PROMPT, iteration: meta?.iteration, synthetic: 'background-resume' });
      return input.push({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: BACKGROUND_RESUME_PROMPT }] },
        parent_tool_use_id: null,
        session_id: sessionId || '',
      });
    },
    // The hold ended by itself (idle, deadline, the CLI never came back): the turn ends with its last result.
    onRelease: (reason, live) => {
      if (reason !== 'drained') bgTasks.excuse(live);
      if (activeTurn !== turn) return;
      activeTurn = null;
      turn.resolve({
        ...(turn.hold?.value() || { text: '', usage: null, costUsd: 0, totalCostUsd: reportedCostUsd, result: null, structured: null }),
        providerSessionId: sessionId,
        background: { released: reason, tasks: live.map((task) => ({ id: task.id, type: task.type, description: task.description })) },
      });
    },
  });
  /** The CLI ended (the run's end, or by itself): every task it still ran ended with it. */
  const endBackgroundTasks = (summary) => {
    const live = bgTasks.live();
    bgTasks.clear();
    if (!live.length) return;
    for (const task of live) {
      forwardEvent({ type: 'system', subtype: 'task_notification', task_id: task.id, status: 'stopped', summary, output_file: '', session_id: sessionId || '', synthetic: true });
    }
    forwardEvent({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId || '', synthetic: true });
  };
  let pumpError = null;
  const pump = (async () => {
    try {
      for await (const rawEvent of q) {
        const event = redactMcpValues(rawEvent, externalValues);
        if (!alive) break;
        const eventSessionId = event?.session_id || null;
        if (eventSessionId && eventSessionId !== sessionId) {
          sessionId = eventSessionId;
          onIdentity({ providerSessionId: sessionId });
        }
        emitEvent(event);
        bgTasks.apply(event, Date.now());
        if (event?.type === 'result' && staleResults > 0) { staleResults -= 1; continue; }
        if (event?.type === 'result' && activeTurn) {
          const turn = activeTurn;
          const cost = turnCost(event);
          if (event.subtype === 'success') {
            const value = {
              providerSessionId: sessionId,
              result: event,
              text: typeof event.result === 'string' ? event.result : '',
              usage: event.usage || null,
              costUsd: cost.costUsd,
              totalCostUsd: cost.totalCostUsd,
              structured: event.structured_output ?? null,
            };
            // A turn whose background work still runs is not over: the CLI comes back to it by itself.
            if (turn.hold && turn.hold.onResult(event, value) === 'hold') continue;
            activeTurn = null;
            turn.resolve(turn.hold ? { ...turn.hold.value(), providerSessionId: sessionId } : value);
          } else {
            activeTurn = null;
            const earlier = turn.hold?.value();
            turn.hold?.cancel();
            const error = new Error((event.errors && event.errors[0]) || event.error || event.result || 'Claude turn failed');
            error.subtype = event.subtype || null;
            if (event.subtype === 'error_max_budget_usd') error.code = 'BUDGET_CAP';
            else if (event.subtype === 'error_max_turns') error.code = 'MAX_TURNS';
            // A held turn's earlier results were charged too.
            error.costUsd = Number(((Number(earlier?.costUsd) || 0) + cost.costUsd).toFixed(8));
            error.totalCostUsd = cost.totalCostUsd;
            error.usage = event.usage || null;
            turn.reject(error);
          }
        } else if (activeTurn?.hold) {
          activeTurn.hold.onEvent(event);
        }
      }
    } catch (error) {
      // A process that exited is reported without what it said on stderr (the SDK keeps that only for a process it
      // spawned itself): its tail goes with the message.
      const message = String(error?.message || '');
      if (stderrTail.trim() && /Claude Code process (exited|terminated)/.test(message) && !/stderr:/.test(message)) {
        try { error.message = `${message}. stderr: ${stderrTail.trim().slice(-1000)}`; } catch { /* read-only message */ }
      }
      pumpError = error;
    } finally {
      flushDeltas();
      if (alive) {
        alive = false;
        input.close();
        if (activeTurn) {
          const turn = activeTurn; activeTurn = null;
          turn.hold?.cancel();
          turn.reject(pumpError || new Error('Claude session ended before the turn completed'));
        }
      }
      // The CLI is gone, and every background task with it: say so, or a panel shows them running forever.
      endBackgroundTasks('The Claude Code process of this run ended.');
    }
    if (pumpError) throw pumpError;
  })();
  pump.catch((error) => {
    // dispose() aborts the query when the run ends, however it ended, and the
    // SDK throws "Claude Code process aborted by user" for it: not a failure.
    // Neither is the exit of a CLI a server shutdown ended (dispose with terminate).
    if (abortController.signal.aborted || terminating) return;
    onEvent({
      provider: 'claude-code',
      runId,
      event: { type: 'synabun.error', message: error?.message || String(error) },
    });
  });

  // The MCP scope check (only the servers this run may use are connected) before a prompt goes to the CLI. A CLI that
  // exited at once fails it too, with the CLI's own reason when it gave one.
  const scopeCheck = async () => {
    if (held) return;
    try { await waitForClaudeMcpScope(q, externalScopeNames); }
    catch {
      input.close(); q.close?.(); await endProcess();
      // A CLI that ended by itself said why: a resumed session with nothing saved is that, not an MCP problem.
      const ended = await Promise.race([pump.then(() => null, (error) => error), new Promise((done) => { const timer = setTimeout(done, 1000, null); timer.unref?.(); })]);
      const noConversation = /No conversation found with session ID[^\n]*/i.exec(`${ended?.message || ''}\n${stderrTail}`);
      if (noConversation) throw new Error(`Claude Code returned an error result: ${noConversation[0].trim()}`);
      throw Object.assign(new Error('Claude MCP scope could not be enforced before the first turn'), { code: 'MCP_SCOPE_UNENFORCED' });
    }
  };
  // ready()'s check, which the first turn takes instead of checking again (every later turn checks as before).
  let readyCheck = null;

  return {
    identity: () => ({ providerSessionId: sessionId }),
    isAlive: () => alive,
    // Review round 3, I1c-b: the runtime awaits this inside its startup window before it reports the run started
    // (NativeLoopRuntime._bootstrap), as the Codex, OpenCode and Antigravity factories finish their own startup before
    // they return. Without it a Claude worker read as started before its CLI had proved it runs with its MCP scope,
    // and a boot failure came only with the first turn, after the dispatcher had committed its single route.
    ready() {
      if (!readyCheck) { readyCheck = scopeCheck(); readyCheck.catch(() => {}); }
      return readyCheck;
    },
    // The CLI's process while it runs ({ pid }), else null.
    processInfo: () => (child?.pid && !processEnded() ? { pid: child.pid } : null),
    describe: () => ({ provider: 'claude-code', permissionPolicy, capability, askMode, ...(held ? { confinement: held.kind, root: held.root, ...(evaluated ? { role: evaluated.role, skills: [...evalOptions.skills], plugins: evalOptions.plugins.map((plugin) => plugin.path) } : {}) } : {}), ...(guard ? { guard: describeGuard(guard) } : {}) }),
    async runTurn(prompt, meta = {}) {
      const starting = { reason: null };
      startingTurn = starting;
      const check = readyCheck || scopeCheck();
      readyCheck = null;
      try { await check; }
      catch (error) {
        if (startingTurn === starting) startingTurn = null;
        throw error;
      }
      if (startingTurn === starting) startingTurn = null;
      // Aborted while it waited to start: the prompt never went to the CLI (no result is owed for it).
      if (starting.reason) throw Object.assign(asAbortError(starting.reason), { notSent: true });
      if (!alive) return Promise.reject(new Error('Claude native loop is closed'));
      if (activeTurn) return Promise.reject(new Error('Claude native loop already has an active turn'));
      onEvent({
        provider: 'claude-code',
        runId,
        event: { type: 'synabun.user_prompt', text: String(prompt || ''), iteration: meta.iteration },
      });
      return new Promise((resolveTurn, rejectTurn) => {
        const turn = { resolve: resolveTurn, reject: rejectTurn, iteration: meta.iteration, hold: null };
        if (backgroundHold) turn.hold = turnHoldFor(turn, meta);
        activeTurn = turn;
        const ok = input.push({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: prompt }] },
          parent_tool_use_id: null,
          session_id: sessionId || '',
        });
        if (!ok) {
          activeTurn = null;
          turn.hold?.cancel();
          rejectTurn(new Error('Claude input stream is closed'));
        }
      });
    },
    async abort(reason = 'aborted') {
      if (startingTurn && !activeTurn) { startingTurn.reason = reason; return true; }
      if (activeTurn) {
        const turn = activeTurn; activeTurn = null;
        turn.hold?.cancel();
        turn.reject(asAbortError(reason));
        // A steer keeps the session for the next prompt: the cut prompt's own result is not that one's.
        if (reason === 'steered' && alive) staleResults += 1;
      }
      if (!alive) return true;
      try {
        await Promise.race([
          Promise.resolve(q.interrupt?.()),
          new Promise((resolveWait) => setTimeout(resolveWait, 1000)),
        ]);
      } catch {}
      return true;
    },
    // `terminate` (a server shutdown, lib/native-loop-runtime.js): the CLI is ended before the query is closed
    // (endProcess), so nothing of it outlives the server. The events it sends while it stops (the cut-off tool call's
    // result) still reach the run; its exit is not reported as a failure.
    async dispose(options = {}) {
      if (activeTurn) {
        const turn = activeTurn; activeTurn = null;
        turn.hold?.cancel();
        turn.reject(asAbortError('disposed'));
      }
      // Closing the query ends the CLI and every background task it runs; the CLI's own notices of that are never
      // read (the pump stops with the run): the run's viewers are told here.
      endBackgroundTasks('Stopped when the run ended.');
      if (options?.terminate === true) {
        terminating = true;
        await endProcess(Number(options.graceMs) > 0 ? Number(options.graceMs) : 1500);
      }
      alive = false;
      input.close();
      flushDeltas();
      try { abortController.abort(asAbortError('disposed')); } catch {}
      await Promise.race([pump, new Promise((resolveWait) => setTimeout(resolveWait, 1000))]).catch(() => {});
      if (privateMcpDir) { rmSync(privateMcpDir, { recursive: true, force: true }); privateMcpDir = null; }
    },
  };
}

// ── OpenCode retry tracking ──────────────────────────────────────────────────
//
// When OpenCode schedules a retry (`session.retry.scheduled`, translated in
// lib/opencode2-translate.js to `session.status` `{ type: 'retry', attempt, message, next }`),
// the worker adapter records a sanitized snapshot so callers (agent_status / agent_read once
// projected onto `runtime.retry`, and in-process watchers such as lib/skills/evals.js) can
// see why a run is stalling and fail fast instead of waiting out the full timeout.
//
// Snapshot shape (`runtime.retry`):
//   {
//     attempt: number,       // >= 1 (OpenCode's reported attempt when > 0, else count)
//     message: string,       // live tokens scrubbed + secrets redacted, single-line, <= OPENCODE_RETRY_MESSAGE_MAX
//     nextAt: string | null, // ISO-8601 timestamp of the next scheduled try, or null
//     count: number,         // total retry events recorded for this run (>= 1)
//     firstAt: string,       // ISO-8601 timestamp of the first retry recorded
//     lastAt: string,        // ISO-8601 timestamp of the latest retry recorded
//     pending: boolean,      // true while retrying without a completed turn result; false once recovered
//   }
//
// How callers watch or read retries in-process (e.g. lib/skills/evals.js):
//   - Polling a dispatcher view: `openCodeRunRetry(dispatcher.get(runId))` reads
//     `view.runtime.retry` first, falling back to the bounded live store by `view.runId`.
//   - Direct by runId: `openCodeRunRetry(runId)`.
//   - Event-driven wakeup: `const stop = watchOpenCodeRetries(runId, (retry, meta) => { ... })`
//     (pass `{ replay: true }` to receive an already-recorded snapshot immediately; pass `'*'`
//     to watch every run).
//   - Via `NativeLoopRuntime.subscribe`: provider events with `provider === 'opencode'` and
//     `eventType === OPENCODE_RETRY_EVENT` (`'synabun.retry'`), carrying `event.retry`.
export const OPENCODE_RETRY_MESSAGE_MAX = 300;
export const OPENCODE_RETRY_EVENT = 'synabun.retry';
const MAX_TRACKED_RETRY_RUNS = 200;
const MAX_LIVE_RETRY_NOTES = 3;

const openCodeRetryStore = new Map();     // runId → { retry, sessionId }
const openCodeRetryWatchers = new Map();  // runId | '*' → Set<Function>

function retryIso(value) {
  if (value === undefined || value === null || value === '') return null;
  let ms = NaN;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') {
    const asNum = Number(value);
    ms = Number.isFinite(asNum) ? asNum : Date.parse(value);
  }
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function retryNowIso(nowMs) {
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

/** Scrub live run tokens first, then generic secret shapes BEFORE clipping so a cut never leaves half a key. */
export function sanitizeOpenCodeRetryMessage(raw, max = OPENCODE_RETRY_MESSAGE_MAX) {
  const cap = Math.max(16, Math.floor(Number(max) || OPENCODE_RETRY_MESSAGE_MAX));
  const scrubbed = redactSecrets(scrubTokenText(String(raw ?? '')));
  const text = scrubbed.replace(/\s+/g, ' ').trim();
  if (!text) return 'Retrying';
  return text.length > cap ? `${text.slice(0, cap - 1)}…` : text;
}

/** Fold one `session.status` retry payload into the prior retry snapshot (or null when not a retry status). */
export function nextOpenCodeRetryState(prev, status, nowMs = Date.now()) {
  if (!status || typeof status !== 'object' || status.type !== 'retry') return null;
  const at = retryNowIso(nowMs);
  const count = (Number(prev?.count) || 0) + 1;
  const rawAttempt = Number(status.attempt);
  const attempt = Number.isFinite(rawAttempt) && rawAttempt > 0 ? Math.floor(rawAttempt) : count;
  return {
    attempt,
    message: sanitizeOpenCodeRetryMessage(status.message),
    nextAt: retryIso(status.next ?? status.at),
    count,
    firstAt: typeof prev?.firstAt === 'string' && prev.firstAt ? prev.firstAt : at,
    lastAt: at,
    pending: true,
  };
}

/**
 * Format a retry snapshot for `entry.notes` / `entry.error` (`{ ended: true }`) or transcript tail lines
 * (`{ ended: false }`, default). Always scrubs and clips the message.
 */
export function formatOpenCodeRetryNote(retry, { ended = false } = {}) {
  if (!retry || typeof retry !== 'object') return '';
  const count = Math.max(1, Math.floor(Number(retry.count) || 1));
  const attempt = Math.max(1, Math.floor(Number(retry.attempt) || count));
  const message = sanitizeOpenCodeRetryMessage(retry.message);
  if (ended) {
    return `OpenCode ended without a result while retrying (attempt ${attempt}, ${count} ${count === 1 ? 'retry' : 'retries'}): ${message}`;
  }
  const next = typeof retry.nextAt === 'string' && retry.nextAt ? `, next ${retry.nextAt}` : '';
  return `retrying (attempt ${attempt}${next}): ${message}`;
}

/** Stateful retry tracker for one OpenCode worker run. Pure (no I/O). */
export function createOpenCodeRetryTracker({ now = Date.now, onChange = null } = {}) {
  let state = null;
  let notedEndCount = 0;
  const clone = () => (state ? { ...state } : null);
  const notify = () => {
    if (typeof onChange !== 'function' || !state) return;
    try { onChange({ ...state }); } catch { /* observers never break a run */ }
  };
  return {
    /** Record a `session.status` retry event; returns the updated snapshot, or null for non-retry events. */
    observe(eventType, event) {
      if (!/^session[.:]status$/i.test(String(eventType || ''))) return null;
      const next = nextOpenCodeRetryState(state, event?.status, now());
      if (!next) return null;
      state = next;
      notify();
      return clone();
    },
    /** Clear `pending` (and `nextAt`) once a turn completes with a result or a new turn begins; preserves counts. */
    clearPending() {
      if (!state || !state.pending) return clone();
      state = { ...state, pending: false, nextAt: null };
      notify();
      return clone();
    },
    /** Return the end-without-result note ONCE for the current pending retry count, else null. */
    endWithoutResult() {
      if (!state?.pending || notedEndCount === state.count) return null;
      notedEndCount = state.count;
      return formatOpenCodeRetryNote(state, { ended: true });
    },
    snapshot: clone,
  };
}

function storeOpenCodeRetry(runId, retry, sessionId = null) {
  if (!runId || !retry) return;
  if (openCodeRetryStore.has(runId)) openCodeRetryStore.delete(runId);
  while (openCodeRetryStore.size >= MAX_TRACKED_RETRY_RUNS) {
    let victim = null;
    for (const [id, entry] of openCodeRetryStore) {
      if (!entry.retry?.pending) { victim = id; break; }
    }
    openCodeRetryStore.delete(victim ?? openCodeRetryStore.keys().next().value);
  }
  const saved = { ...retry };
  openCodeRetryStore.set(runId, { retry: saved, sessionId: sessionId || null });
  const meta = { runId, sessionId: sessionId || null };
  for (const key of [runId, '*']) {
    const group = openCodeRetryWatchers.get(key);
    if (!group) continue;
    for (const listener of [...group]) {
      try { listener({ ...saved }, meta); } catch { /* observers never break a run */ }
    }
  }
}

/**
 * Latest recorded OpenCode retry snapshot for a dispatcher run view (`view.runtime.retry`, falling back
 * to the bounded in-process store by `view.runId`) or a `runId` string. Returns a shallow copy, or null.
 */
export function openCodeRunRetry(runOrId) {
  if (!runOrId) return null;
  if (typeof runOrId === 'object') {
    const projected = runOrId.runtime?.retry;
    if (projected && typeof projected === 'object') return { ...projected };
    const id = typeof runOrId.runId === 'string' && runOrId.runId ? runOrId.runId : null;
    if (!id) return null;
    const held = openCodeRetryStore.get(id)?.retry;
    return held ? { ...held } : null;
  }
  const id = String(runOrId);
  if (!id) return null;
  const held = openCodeRetryStore.get(id)?.retry;
  return held ? { ...held } : null;
}

/**
 * Subscribe to OpenCode retry snapshots for `runId` (or `'*'` for every run).
 * Callback: `(retry, { runId, sessionId }) => void`. Pass `{ replay: true }` to receive an
 * already-recorded snapshot synchronously. Returns an unsubscribe function.
 */
export function watchOpenCodeRetries(runId, listener, { replay = false } = {}) {
  const key = String(runId || '');
  if (!key || typeof listener !== 'function') return () => {};
  let group = openCodeRetryWatchers.get(key);
  if (!group) { group = new Set(); openCodeRetryWatchers.set(key, group); }
  group.add(listener);
  if (replay) {
    if (key === '*') {
      for (const [id, entry] of openCodeRetryStore) {
        if (entry?.retry) { try { listener({ ...entry.retry }, { runId: id, sessionId: entry.sessionId }); } catch {} }
      }
    } else {
      const entry = openCodeRetryStore.get(key);
      if (entry?.retry) { try { listener({ ...entry.retry }, { runId: key, sessionId: entry.sessionId }); } catch {} }
    }
  }
  return () => {
    const current = openCodeRetryWatchers.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) openCodeRetryWatchers.delete(key);
  };
}

/** Use a loop-owned OpenCode serve while retaining one native session. */
export async function createOpenCodeNativeLoopAdapter(options = {}) {
  const {
    runId, cwd, title, model, client, release = async () => {},
    onIdentity = () => {}, onEvent: publish = () => {},
    permissionPolicy: rawPolicy = 'auto', permissionBroker = null,
    capability: rawCapability = 'full', outputSchema = null,
    // Task mode: an explicit OpenCode agent and the effort as a model variant.
    agent = null, effort = null, runMode = 'loop',
    // Image / video creation runs: 'image' | 'video' → each turn returns the files its model generated.
    collectMedia = null,
    // A skill-drafting run's confinement (lib/skills/draft-confinement.js openCodeDraftConfig): the serve's config has
    // no shell, web, subagent or skill tool and no MCP server; every edit is asked and answered inside the folder.
    confinement = null,
    // The Protect workers setting as the run starts (lib/worker-confinement.js), the run's own scratch folder,
    // SynaBun's own port, the run's own serve port and the band SynaBun keeps for its serves (a guarded worker's shell
    // may call none of them).
    guardMode = WORKER_GUARD_DEFAULT, scratchDir = null, serverPort = null, localPortRange = null, servePort = null,
    onNote = null, onRetry = null, now = Date.now,
  } = options;
  if (!client?.session?.create || (!client?.session?.promptAsync && !client?.session?.prompt)) {
    throw new Error('OpenCode native loop requires an isolated SDK client');
  }
  const permissionPolicy = normalizePermissionPolicy(rawPolicy);
  const capability = normalizeCapability(rawCapability);
  // Resolved before anything starts: a confinement that cannot be set up stops the run (never an unconfined start).
  let confined = null;
  let evaluated = null;
  if (confinement?.kind === EVAL_CONFINEMENT) {
    try { evaluated = resolveEvalConfinement(confinement, cwd); } catch (error) { throw confinementUnsupportedError('OpenCode', error?.message || error, 'an evaluation folder'); }
  } else if (confinement) {
    try { confined = resolveDraftConfinement(confinement, cwd); } catch (error) { throw confinementUnsupportedError('OpenCode', error?.message || error); }
  }
  const held = confined || evaluated;
  const guard = workerGuardFor({ capability, cwd, guardMode, scratchDir, confinement: held, serverPort, localPorts: servePort ? [servePort] : null, localPortRange });
  const askMode = !held && permissionPolicy === 'ask' && typeof permissionBroker?.request === 'function';
  // Code Mode (lib/worker-confinement.js OPENCODE_CODE_MODE_TOOL): off under Enforce, noted call by call under Warn.
  if (guard) { try { onNote?.(openCodeCodeModeNote(guard)); } catch {} }
  const codeModeCalls = new Set();
  const noteCodeModeCall = (part) => {
    if (!guard || part?.type !== 'tool') return;
    const decision = openCodeCodeModeDecision(part.tool, guard);
    const callID = part.callID || part.id || '';
    if (!decision || codeModeCalls.has(callID)) return;
    codeModeCalls.add(callID);
    onEvent({ provider: 'opencode', runId, eventType: 'synabun.confinement', event: confinementEvent(decision, { tool: part.tool, confinement: guard, provider: 'opencode' }) });
  };
  // An external_directory ask identifies its originating call, not whether it reads or writes. Resolve that exact
  // message/call pair from SSE or the message API; never infer a read from the requested path or arbitrary metadata.
  const permissionTools = new Map();
  const rememberPermissionTool = (part, sid) => {
    if (part?.type === 'tool' && part.messageID && part.callID && part.tool) permissionTools.set(`${sid}:${part.messageID}:${part.callID}`, part.tool);
  };
  const permissionToolName = async (event) => {
    const { messageID, callID } = event?.tool || {};
    if (!messageID || !callID) return null;
    const sid = event.sessionID || event.sessionId || sessionId;
    const key = `${sid}:${messageID}:${callID}`;
    if (!permissionTools.has(key) && typeof client.session?.message === 'function') {
      try {
        const row = await settleWithin(client.session.message({ sessionID: sid, messageID, directory: cwd || undefined }), 5000);
        for (const part of row?.data?.parts || []) if (part.messageID === messageID) rememberPermissionTool(part, sid);
      } catch { /* unknown calls fail closed */ }
    }
    return permissionTools.get(key) || null;
  };
  /**
   * A permission ask under the run's confinement: { reply: 'once' | 'reject', message }, the decision written into
   * the run's events. A refusal carries its reason as the reply's message: OpenCode hands it to the model as the
   * tool's error (a reject without a message is what OpenCode's own client follows with an interrupt).
   */
  const values = secretForms(options.externalValues || []);
  const deltas = deltaSink(values);
  const onEvent = packet => {
    const send = event => publish({...packet,event:publicEvent(event)});
    const {eventType, event} = packet;
    if (eventType === 'message.part.delta' && typeof event?.delta === 'string') {
      const key = JSON.stringify([event.sessionID,event.messageID,event.partID,event.field]);
      deltas.push(key,event.delta,delta => send({...event,delta}));
      return;
    }
    if (/^session[.:](idle|error)$/.test(eventType)) deltas.flush();
    send(event);
  };
  const externalNames = runMode === 'task' && !options.brokerExternal
    ? options.externalServers?.names || (options.tools || []).filter(id => id.startsWith('mcp:')).map(id => id.slice(4)) : [];
  const externalByWire = new Map([...openCodeWorkerNames(externalNames)].map(([name, wire]) => [wire, name]));
  // Translate only on the way out. Policy and the serve always see the original wire event.
  function publicEvent(value) {
    function translate(item) {
      if (typeof item === 'string') return item.replace(/(sbmcp-[a-f0-9]{16})(_)?/g, (match, wire, separator) => {
        const name = externalByWire.get(wire);
        if (!name || name === wire) return match;
        return separator ? 'mcp__' + name + '__' : name;
      });
      if (Array.isArray(item)) return item.map(translate);
      if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([k,v]) => [translate(k),translate(v)]));
      return item;
    }
    const clean = redactMcpValues(value,values);
    return externalByWire.size ? translate(clean) : clean;
  }
  const accessFor = agent => nativeExternalPolicy({
    provider:'opencode', cwd, agent, ...options.externalMcpContext,
    definitions:Object.fromEntries(externalNames.map(name => [name, {}])),
  });
  const access = externalNames.length && accessFor(agent);
  function externalDecision(event, checkAccess = access) {
    const action = String(event.permission || event.type || '');
    for (const [wire, name] of externalByWire) {
      if (!action.startsWith(wire + '_')) continue;
      const tool = action.slice(wire.length + 1);
      if (capability === 'read-only' && MCP_WRITE_VERB.test(tool)) return false;
      if (!checkAccess(name, tool, event.metadata?.input || event.metadata || {}, askMode)) return false;
      return 'mcp__' + name + '__' + tool;
    }
    // An old action for an aliased server must never fall through as a built-in.
    return externalNames.some(name => action.startsWith(name + '_')) ? false : null;
  }
  const policyReply = async (event) => {
    if (externalDecision(event) === false) return {reply:'reject', message:'External tool requires approval or is disabled.'};
    if (evaluated) {
      const reason = evalOpenCodeDecision(event, evaluated);
      if (!reason) return { reply: 'once' };
      onEvent({ provider: 'opencode', runId, eventType: 'synabun.confinement', event: { type: 'synabun.confinement', action: 'refused', capability: 'workspace', tool: event.permission || event.type || 'permission', rule: 'skill-eval', reason, provider: 'opencode' } });
      return { reply: 'reject', message: reason };
    }
    if (confined) {
      const reason = draftOpenCodeDecision(event, confined);
      if (!reason) return { reply: 'once' };
      onEvent({ provider: 'opencode', runId, eventType: 'synabun.confinement', event: { type: 'synabun.confinement', action: 'refused', capability: 'workspace', tool: event.permission || event.type || 'permission', rule: 'skill-draft', reason, provider: 'opencode' } });
      return { reply: 'reject', message: reason };
    }
    if (guard) {
      const toolName = String(event?.permission || event?.type || '').toLowerCase() === 'external_directory' ? await permissionToolName(event) : null;
      const decision = openCodePermissionDecision(event, guard, { toolName });
      if (!decision) return { reply: 'once' };
      onEvent({ provider: 'opencode', runId, eventType: 'synabun.confinement', event: confinementEvent(decision, { tool: event.permission || event.type || 'permission', confinement: guard, provider: 'opencode' }) });
      return guard.enforced ? { reply: 'reject', message: decision.reason } : { reply: 'once' };
    }
    // Unattended and unguarded: allowed, one call at a time. Never "always": OpenCode 2 saves an "always" answer for
    // the whole project (GET /api/permission/saved), where it would stop the user's own sessions there from asking.
    return { reply: 'once' };
  };
  let alive = true;
  let activeAbort = null;
  let activeTurn = null;
  // The serve's end of a turn a steer cut, still owed ({ until, error }): see the event handler.
  let steerEcho = null;
  const isAbortEcho = (event) => {
    const error = event?.error || event?.info?.error || event?.data?.error || {};
    return /abort/i.test(String(error?.name || '')) || /turn was stopped/i.test(String(error?.data?.message || error?.message || ''));
  };
  const eventSource = client.onEvent ? client : client.event;
  let sessionId = null;
  const retryKey = typeof runId === 'string' && runId ? runId : null;
  if (retryKey && !options.resumeSessionId) openCodeRetryStore.delete(retryKey);
  const liveRetryMessages = new Set();
  let sawAssistantOutputSinceRetry = false;
  let textBeforeRetry = '';
  const retries = createOpenCodeRetryTracker({
    now: typeof now === 'function' ? now : Date.now,
    onChange: (snapshot) => {
      if (retryKey) storeOpenCodeRetry(retryKey, snapshot, sessionId);
      if (typeof onRetry === 'function') {
        try { onRetry({ ...snapshot }); } catch { /* observers never break a run */ }
      }
    },
  });
  const clearPendingRetry = () => {
    const wasPending = retries.snapshot()?.pending === true;
    const cleared = retries.clearPending();
    if (wasPending && cleared) {
      onEvent({ provider: 'opencode', runId, eventType: OPENCODE_RETRY_EVENT, event: { type: OPENCODE_RETRY_EVENT, sessionID: sessionId, retry: cleared } });
    }
    return cleared;
  };
  const noteEndedWithoutResult = () => {
    const note = retries.endWithoutResult();
    if (note) { try { onNote?.(note); } catch {} }
    return note;
  };
  // Assistant text assembled from the SSE stream (message.updated gives roles,
  // message.part.updated gives text parts keyed by message id, message.part.delta
  // the text a part grows by between them).
  const messageRoles = new Map();
  const messageOrder = [];
  const textParts = new Map(); // messageID → Map(partID → text)
  const textPartMessages = new Map(); // partID of a text part → its messageID (where a delta goes)
  const rememberMessage = (info) => {
    if (!info?.id) return;
    if (!messageRoles.has(info.id)) messageOrder.push(info.id);
    if (info.role) messageRoles.set(info.id, info.role);
    else if (!messageRoles.has(info.id)) messageRoles.set(info.id, null);
  };
  // Generated images / videos (`file` parts), kept only for image / video creation runs.
  const mediaParts = new Map(); // partID → { messageID, media }
  const mediaReturned = new Set();
  const rememberPart = (part) => {
    if (!part?.messageID) return;
    if (part.type === 'file') {
      const media = collectMedia ? openCodeMediaPart(part) : null;
      if (media) mediaParts.set(part.id || `${part.messageID}:${mediaParts.size}`, { messageID: part.messageID, media });
      return;
    }
    if (part.type !== 'text' || typeof part.text !== 'string') return;
    if (!messageRoles.has(part.messageID)) rememberMessage({ id: part.messageID, role: null });
    let parts = textParts.get(part.messageID);
    if (!parts) { parts = new Map(); textParts.set(part.messageID, parts); }
    if (part.id) textPartMessages.set(part.id, part.messageID);
    parts.set(part.id || `${parts.size}`, part.text);
  };
  // A delta of an announced text part extends it (OpenCode 2 streams text only this way until the part ends).
  const rememberDelta = (event) => {
    if (!event?.partID || (event.field && event.field !== 'text') || typeof event.delta !== 'string' || !event.delta) return;
    const messageID = textPartMessages.get(event.partID);
    if (!messageID || (event.messageID && event.messageID !== messageID)) return;
    rememberPart({ id: event.partID, messageID, type: 'text', text: `${textParts.get(messageID)?.get(event.partID) || ''}${event.delta}` });
  };
  /** { media } with the generated files not returned yet (none: {}). */
  const turnMedia = (extraParts = []) => {
    for (const part of extraParts) rememberPart(part);
    const media = [];
    for (const [id, { messageID, media: item }] of mediaParts) {
      if (mediaReturned.has(id) || messageRoles.get(messageID) === 'user') continue;
      mediaReturned.add(id);
      media.push(item);
    }
    return media.length ? { media } : {};
  };
  const latestAssistantText = () => {
    for (let index = messageOrder.length - 1; index >= 0; index--) {
      const id = messageOrder[index];
      if (messageRoles.get(id) === 'user') continue;
      const parts = textParts.get(id);
      const text = parts ? [...parts.values()].join('\n').trim() : '';
      if (text) return text;
    }
    return '';
  };
  const fetchAssistantText = async () => {
    const local = latestAssistantText();
    if (local || typeof client.session?.messages !== 'function') return local;
    try {
      const response = await settleWithin(client.session.messages({ sessionID: sessionId, directory: cwd || undefined }), 5000);
      const rows = Array.isArray(response?.data) ? response.data : Array.isArray(response) ? response : [];
      for (let index = rows.length - 1; index >= 0; index--) {
        const row = rows[index];
        if (row?.info?.role && row.info.role !== 'assistant') continue;
        const text = extractOpenCodeText(row);
        if (text) return text;
      }
    } catch {}
    return '';
  };
  const pendingQuestions = new Set();
  const brokerRequest = async (request) => {
    try {
      const reply = await permissionBroker.request({ runId, provider: 'opencode', signal: activeAbort?.signal, ...request });
      return reply && typeof reply === 'object' ? reply : { behavior: 'deny' };
    } catch (error) {
      return { behavior: 'deny', message: providerErrorMessage(error, 'Permission request failed') };
    }
  };
  const settleActiveTurn = (error = null, payload = null) => {
    const turn = activeTurn;
    if (!turn || turn.mode !== 'async' || turn.settled) return;
    turn.settled = true;
    if (error) turn.reject(error);
    else turn.resolve({ providerSessionId: sessionId, ...(payload || {}) });
  };
  const finishTurnWithText = () => {
    const turn = activeTurn;
    if (pendingQuestions.size) return;
    if (!turn || turn.mode !== 'async' || turn.sent === false || turn.settled || turn.finishing) return;
    turn.finishing = true;
    fetchAssistantText()
      .then((text) => {
        if (turn.settled) return;
        const media = turnMedia();
        if (sawAssistantOutputSinceRetry || media.media?.length || (text && text !== textBeforeRetry)) clearPendingRetry();
        else noteEndedWithoutResult();
        const safe = redactMcpValues(text, values);
        settleActiveTurn(null, { text:safe, result: { text:safe }, ...media });
      })
      .catch(() => {
        if (turn.settled) return;
        const media = turnMedia();
        if (sawAssistantOutputSinceRetry || media.media?.length) clearPendingRetry();
        else noteEndedWithoutResult();
        settleActiveTurn(null, { text: '', result: { text: '' }, ...media });
      });
  };
  // OpenCode background agents can outlive the parent's turn. Check the serve's
  // session records, never a parent id supplied with the permission itself.
  const createdChildren = new Set();
  const childRequests = new Set();
  async function childAgents(sid) {
    const seen = new Set(), agents = new Set();
    for (let id = sid; id !== sessionId;) {
      if (!id || seen.has(id) || seen.size >= 32) return null;
      seen.add(id);
      let result;
      try { result = await settleWithin(client.session.get({ sessionID:id, directory:cwd })); }
      catch { return null; }
      const info = result?.data || result;
      if (!alive || result?.error || info?.id !== id) return null;
      agents.add(info.agent);
      id = info.parentID;
    }
    return agents;
  }
  async function childPermission(sid, event) {
    const requestID = event.id || event.requestID || event.permissionID;
    if (!requestID || !client.permission?.reply) return;
    // Claim before the first await. The serve can replay the same event.
    const key = JSON.stringify([sid, requestID]);
    if (childRequests.has(key)) return;
    childRequests.add(key);
    const agents = await childAgents(sid);
    // A creation event proves enough to refuse, never enough to grant. An
    // unrecognized session could be another run on this very same serve.
    if (!agents && !createdChildren.has(sid)) {
      childRequests.delete(key);
      return;
    }
    let answer = { reply:'reject', message:'This subagent cannot obtain tool approval. Request the tool from the parent session.' };
    if (alive && agents && permissionPolicy !== 'ask') {
      try {
        const external = externalDecision(event);
        const permitted = external !== false && [...agents].every(name => {
          if (typeof name !== 'string' || !name.trim()) return false;
          return external === null
            ? openCodeChildToolAllowed({ cwd, ...options.externalMcpContext, agent:name }, event)
            : externalDecision(event,accessFor(name)) === external;
        });
        if (permitted) answer = await policyReply(event);
      } catch { /* a missing or unreadable agent policy cannot authorize a call */ }
    }
    if (!alive) return;
    const sent = await client.permission.reply({ requestID, directory:cwd || undefined, ...answer });
    if (sent?.error) throw Error('OpenCode refused the subagent permission reply');
    onEvent({ provider:'opencode', runId, eventType:'permission.asked', event, childSession:true });
  }
  const unsubscribe = eventSource?.onEvent?.((envelope) => {
    const event = envelope?.event || {};
    const sid = event.sessionID || event.sessionId || event.part?.sessionID || event.info?.sessionID
      || event.info?.id || event.session?.id || null;
    const eventType = envelope?.eventType || '';
    if (!sessionId || (!sid && eventType === 'permission.asked')) return;
    if (sid && sid !== sessionId) {
      if (eventType === 'session.created' && event.info?.id === sid &&
          (event.info.parentID === sessionId || createdChildren.has(event.info.parentID))) createdChildren.add(sid);
      if (eventType === 'message.part.updated') rememberPermissionTool(event.part, sid);
      if (eventType === 'permission.asked') {
        childPermission(sid,event).catch(() => settleActiveTurn(new Error('OpenCode subagent permission reply failed.')));
        return;
      }
      // Forward usage separately. Child idle and error events never end the parent turn.
      if (/^(message[.:]updated|session[.:](created|updated))$/i.test(eventType)) {
        onEvent({ provider: 'opencode', runId, eventType, event, childSession: true });
      }
      return;
    }
    if (/^message[.:]updated$/i.test(eventType)) {
      const info = event.info || event.message?.info || null;
      rememberMessage(info);
      if (info?.role === 'assistant' && Number(info?.tokens?.output) > 0) sawAssistantOutputSinceRetry = true;
    }
    if (/^message[.:]part[.:]updated$/i.test(eventType)) {
      const part = event.part || null;
      rememberPart(part);
      rememberPermissionTool(part, sessionId);
      noteCodeModeCall(part);
      if (part?.messageID && messageRoles.get(part.messageID) !== 'user') {
        if ((part.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0)
          || (part.type === 'tool' && (part.state?.status === 'running' || part.state?.status === 'completed'))
          || part.type === 'file') {
          sawAssistantOutputSinceRetry = true;
        }
      }
    }
    if (/^message[.:]part[.:]delta$/i.test(eventType)) {
      rememberDelta(event);
      const deltaMid = event?.partID ? textPartMessages.get(event.partID) : null;
      if (deltaMid && messageRoles.get(deltaMid) !== 'user' && (!event.field || event.field === 'text') && typeof event.delta === 'string' && event.delta.trim().length > 0) {
        sawAssistantOutputSinceRetry = true;
      }
    }
    if (/question\.asked/i.test(eventType)) {
      const requestID = event.id || event.requestID;
      if (requestID && !held && permissionBroker?.request && client.question?.reply) {
        if (pendingQuestions.has(requestID)) return;
        pendingQuestions.add(requestID);
        brokerRequest({ kind: 'ask', toolName: 'question', input: event, questions: event.questions || [], protocol: { provider: 'opencode', id: requestID } })
          .then((reply) => {
            // The tool is now answered; an idle SSE arriving before the HTTP ack is valid.
            pendingQuestions.delete(requestID);
            if (reply.behavior === 'allow') {
              return client.question.reply({ requestID, answers: openCodeAnswers(event.questions || [], reply.answers), directory: cwd || undefined });
            }
            return client.question?.reject?.({ requestID, directory: cwd || undefined });
          })
          .catch(async (error) => {
            try { await client.question?.reject?.({ requestID, directory: cwd || undefined }); } catch {}
            settleActiveTurn(new Error(`OpenCode question reply failed: ${providerErrorMessage(error)}`));
          })
          .finally(() => pendingQuestions.delete(requestID));
      } else if (requestID && client.question?.reject) {
        client.question.reject({ requestID, directory: cwd || undefined }).catch(() => {});
      }
    }
    if (/permission\.asked/i.test(eventType)) {
      const requestID = event.id || event.requestID || event.permissionID;
      const target = askMode ? externalDecision(event) : null;
      if (requestID && askMode && client.permission?.reply && target !== false) {
        brokerRequest({ kind: 'tool', toolName: target || event.permission || event.type || 'permission', input: publicEvent(event) })
          .then((reply) => {
            const external = externalDecision(event);
            const decision = reply.behavior === 'allow' && external === target
              ? (reply.always && external === null ? 'always' : 'once') : 'reject';
            return client.permission.reply({ requestID, reply: decision, directory: cwd || undefined });
          })
          .catch(() => {});
      } else if (requestID && client.permission?.reply) {
        // Unattended: by the run's confinement (a drafting run, a guarded worker), else allowed once.
        policyReply(event).then((answer) => {
          if (!alive) return;
          return client.permission.reply({ requestID, reply: answer.reply, ...(answer.message ? { message: answer.message } : {}), directory: cwd || undefined });
        }).catch(() => {});
      }
    }
    // promptAsync acknowledges immediately, so the durable SSE stream is the
    // source of truth for turn completion. This avoids holding a five-minute
    // synchronous fetch open and misclassifying a long, healthy turn as
    // `native:iteration-error | fetch failed`.
    const ownsTurnEvent = !!sid && sid === sessionId;
    // A steer's abort (abort('steered')) ends the cut turn at the serve with "The turn was stopped (user)" and an
    // idle, which can arrive after the steer's own turn was sent: they are that cut turn's end, never this one's.
    if (ownsTurnEvent && steerEcho && Date.now() > steerEcho.until) steerEcho = null;
    if (ownsTurnEvent && steerEcho && /^session[.:]error$/i.test(eventType) && isAbortEcho(event)) {
      steerEcho.error = true;
      steerEcho.until = Math.min(steerEcho.until, Date.now() + 2000);
      onEvent({ provider: 'opencode', runId, eventType, event, steerEcho: true });
      return;
    }
    if (ownsTurnEvent && steerEcho?.error && /^session[.:]idle$/i.test(eventType)) {
      steerEcho = null;
      onEvent({ provider: 'opencode', runId, eventType, event, steerEcho: true });
      return;
    }
    if (ownsTurnEvent && /^session[.:]status$/i.test(eventType) && event.status?.type === 'retry') {
      sawAssistantOutputSinceRetry = false;
      textBeforeRetry = latestAssistantText();
      const snapshot = retries.observe(eventType, event);
      if (snapshot) {
        if (!liveRetryMessages.has(snapshot.message) && liveRetryMessages.size < MAX_LIVE_RETRY_NOTES) {
          liveRetryMessages.add(snapshot.message);
          try { onNote?.(`OpenCode retrying: ${snapshot.message}`); } catch {}
        }
        const safeEvent = { ...event, status: { ...event.status, message: snapshot.message } };
        onEvent({ provider: 'opencode', runId, eventType, event: safeEvent });
        onEvent({ provider: 'opencode', runId, eventType: OPENCODE_RETRY_EVENT, event: { type: OPENCODE_RETRY_EVENT, sessionID: sessionId, retry: snapshot } });
        return;
      }
    }
    if (ownsTurnEvent && /^session[.:]idle$/i.test(eventType)) finishTurnWithText();
    if (ownsTurnEvent && /^session[.:]error$/i.test(eventType)) {
      const rawDetail = providerErrorMessage(
        event.error || event.info?.error || event.data?.error || event,
        '',
      );
      const pending = retries.snapshot();
      const retryNote = pending?.pending ? noteEndedWithoutResult() : null;
      const detail = rawDetail || retryNote || (pending?.pending ? formatOpenCodeRetryNote(pending, { ended: true }) : 'OpenCode session failed');
      const err = new Error(String(detail));
      if (pending?.pending) err.retry = pending;
      settleActiveTurn(err);
    }
    onEvent({ provider: 'opencode', runId, eventType, event });
  }) || (() => {});
  // The rules of a confined run ride the session too (lib/opencode2-client.js session.create sends them as the
  // session's own `permissions`), on top of the serve's config.
  let sessionRules = confined ? openCodeDraftConfig().permissions : evaluated ? openCodeEvalConfig(evaluated).permissions : guard ? openCodePermissionsFor(guard) : null;
  if (runMode === 'task' && !held) sessionRules = [...(sessionRules || []), { action: 'question', resource: '*', effect: 'allow' }];
  try {
    // Session rules follow both project and agent permissions, including agents
    // first defined by the project. Restore the same boundary on resume.
    if (externalNames.length) {
      sessionRules = [...(sessionRules || []), ...nativeOpenCodeDenials({
        cwd, agent, ...options.externalMcpContext, servers: externalNames,
      })];
    }
    await client.waitUntilConnected?.(10_000);
    const created = options.resumeSessionId
      ? await client.session.get({ sessionID: options.resumeSessionId })
      : await client.session.create({ directory: cwd || undefined, title: title || 'SynaBun automation', ...(sessionRules ? { permission: sessionRules } : {}) });
    if (created?.error) throw new Error(`OpenCode session unavailable: ${providerErrorMessage(created.error)}`);
    sessionId = created?.data?.id || created?.data?.sessionID || created?.id || created?.sessionID;
    if (!sessionId) throw new Error('OpenCode did not return a session id');
    if (options.resumeSessionId && sessionId !== options.resumeSessionId) throw new Error('OpenCode returned a different session on resume');
    if (options.resumeSessionId && sessionRules) {
      if (!client.session.update) throw new Error('OpenCode cannot restore the worker permission rules');
      const updated = await client.session.update({ sessionID: sessionId, permission: sessionRules });
      if (!updated || updated.error) throw new Error('OpenCode could not restore the worker permission rules');
    }
    onIdentity({ providerSessionId: sessionId });
  } catch (error) {
    try { unsubscribe(); } catch {}
    await release().catch(() => {});
    throw error;
  }

  // What the serve stored, for the usage meter's reconcile at a turn's end (assistant-usage.js).
  // A call that fails, times out or is missing on an older serve throws: the caller then knows
  // the turn was not reconciled.
  // The clients SynaBun builds (lib/opencode-v2-client.js, either major) keep `session` as it was and carry
  // `children` under `extra.session`.
  const storedRows = async (method, id) => {
    const group = typeof client.session?.[method] === 'function' ? client.session
      : typeof client.extra?.session?.[method] === 'function' ? client.extra.session : null;
    if (!group) throw new Error(`OpenCode session.${method} is not available`);
    const response = await settleWithin(group[method]({ sessionID: id, directory: cwd || undefined }), 5000);
    if (!response || response.error) throw new Error(providerErrorMessage(response?.error, `OpenCode session.${method} did not answer`));
    const rows = Array.isArray(response.data) ? response.data : Array.isArray(response) ? response : null;
    if (!rows) throw new Error(`OpenCode session.${method} returned no list`);
    return rows;
  };

  return {
    identity: () => ({ providerSessionId: sessionId }),
    isAlive: () => alive,
    /** Latest sanitized OpenCode retry snapshot `{ attempt, message, nextAt, count, firstAt, lastAt, pending }`, or null. */
    retry: () => retries.snapshot(),
    describe: () => ({ provider: 'opencode', permissionPolicy, capability, askMode, ...(held ? { confinement: held.kind, root: held.root, ...(evaluated ? { role: evaluated.role } : {}) } : {}), ...(guard ? { guard: describeGuard(guard) } : {}) }),
    /** { children(sessionId) → sessions, messages(sessionId) → [{ info }] } on this run's own serve. */
    usageFetchers: () => ({
      children: (id) => storedRows('children', id),
      messages: (id) => storedRows('messages', id),
    }),
    async runTurn(prompt, meta = {}) {
      if (!alive) throw new Error('OpenCode native loop is closed');
      if (activeTurn) throw new Error('OpenCode native loop already has an active turn');
      const controller = new AbortController();
      activeAbort = controller;
      const checkReady = async () => {
        await client.waitUntilConnected?.(10_000);
        if (!alive || controller.signal.aborted) throw Object.assign(asAbortError('aborted'), { notSent: true });
        const ready = await waitForSynabunTools(client, {
          ...(options.mcpWait || {}), directory: cwd || undefined,
          expected: options.synabunExpected !== false && !held, signal: controller.signal,
          stopped: () => !alive,
          onTimeout: (ms) => {
            const text = synabunToolsTimeoutText(ms, 'worker');
            onNote?.(text);
            onEvent({ provider: 'opencode', runId, eventType: 'synabun.mcp.status', event: { sessionID: sessionId, text } });
          },
        });
        if (!ready || controller.signal.aborted || !alive) throw Object.assign(asAbortError('aborted'), { notSent: true });
      };
      const request = {
        sessionID: sessionId,
        parts: [{ type: 'text', text: prompt }],
        model: normalizeOpenCodeModel(model),
        // Capability is enforced by session rules, the adapter and sandbox, not OpenCode's planning workflow.
        agent: agent ? String(agent) : 'build',
        directory: cwd || undefined,
        signal: activeAbort.signal,
      };
      // Loops predate variants and may carry Claude-style effort names; only
      // assistant task runs (routed with catalog-validated efforts) send one.
      if (effort && runMode === 'task') request.variant = String(effort);
      const schema = meta.outputSchema || outputSchema;
      if (schema && typeof schema === 'object') request.format = { type: 'json_schema', schema };
      const validateResponse = (response) => {
        const assistantError = response?.data?.info?.error;
        if (response?.error || assistantError || (Number(response?.status) >= 400)) {
          const detail = providerErrorMessage(
            response?.error || assistantError || response?.data?.error,
            `OpenCode prompt failed (${response?.status || 'unknown status'})`,
          );
          throw new Error(String(detail));
        }
      };

      // Newer OpenCode serves expose promptAsync. Prefer it so an unattended
      // browser turn can run for as long as its loop budget without sitting
      // behind the SDK's synchronous fetch timeout. Retain the synchronous path
      // for older installed OpenCode versions.
      if (client.session.promptAsync) {
        let resolveTurn;
        let rejectTurn;
        const completion = new Promise((resolve, reject) => {
          resolveTurn = resolve;
          rejectTurn = reject;
        });
        // Abort may arrive while promptAsync's acknowledgement is still in
        // flight. Attach a handler immediately so that early rejection is not
        // reported as an unhandled promise before runTurn begins awaiting it.
        completion.catch(() => {});
        const turn = {
          mode: 'async', completion, sent: false,
          resolve: resolveTurn, reject: rejectTurn, settled: false,
        };
        activeTurn = turn;
        try {
          await checkReady();
          clearPendingRetry();
          sawAssistantOutputSinceRetry = false;
          textBeforeRetry = latestAssistantText();
          turn.sent = true;
          const response = await client.session.promptAsync(request);
          validateResponse(response);
          return await completion;
        } catch (error) {
          if (error?.message !== 'steered') {
            const pending = retries.snapshot();
            if (pending?.pending) {
              noteEndedWithoutResult();
              if (error && typeof error === 'object' && !error.retry) error.retry = pending;
            }
          }
          throw error;
        } finally {
          if (activeTurn === turn) activeTurn = null;
          activeAbort = null;
        }
      }

      const turn = { mode: 'sync' };
      activeTurn = turn;
      try {
        await checkReady();
        clearPendingRetry();
        sawAssistantOutputSinceRetry = false;
        textBeforeRetry = latestAssistantText();
        const response = await client.session.prompt(request);
        validateResponse(response);
        const text = redactMcpValues(extractOpenCodeText(response),values);
        const replyParts = Array.isArray(response?.data?.parts) && response?.data?.info?.role !== 'user' ? response.data.parts : [];
        const media = turnMedia(replyParts);
        if (sawAssistantOutputSinceRetry || media.media?.length || (text && text !== textBeforeRetry)) clearPendingRetry();
        else noteEndedWithoutResult();
        return { providerSessionId: sessionId, text, result: { text }, ...media };
      } catch (error) {
        if (error?.message !== 'steered') {
          const pending = retries.snapshot();
          if (pending?.pending) {
            noteEndedWithoutResult();
            if (error && typeof error === 'object' && !error.retry) error.retry = pending;
          }
        }
        throw error;
      } finally {
        if (activeTurn === turn) activeTurn = null;
        activeAbort = null;
      }
    },
    async abort(reason = 'aborted') {
      // Only a turn the serve already has ends there with an echo (a prompt not sent yet has nothing to stop).
      const sentTurn = !!activeTurn && (activeTurn.mode === 'sync' || activeTurn.sent);
      steerEcho = reason === 'steered' && sentTurn ? { until: Date.now() + 10_000, error: false } : null;
      const pending = reason === 'steered' ? null : retries.snapshot();
      if (pending?.pending) noteEndedWithoutResult();
      const abortErr = asAbortError(reason);
      if (pending?.pending) abortErr.retry = pending;
      if (activeAbort) activeAbort.abort(abortErr);
      settleActiveTurn(abortErr);
      try {
        // A worker's or a loop's stop ends its run whatever OpenCode answers, so a command in the background it
        // cannot end is given up on with `force` (Stop anyway, lib/opencode2-client.js): still removed in the
        // background, and its end wakes no model turn in a session nobody owns any more.
        // What it gave up on goes back to the runtime (lib/native-loop-runtime.js stop), which keeps it on the run:
        // its result, its tab and the brain then say that the command may still be running (review 29cd51fe).
        // A steer cuts the turn only: the session goes on, so a command in the background is left to it (no force).
        const answer = await settleWithin(client.session.abort({ sessionID: sessionId, directory: cwd || undefined, ...(reason === 'steered' ? {} : { force: true }) }));
        const abandoned = Array.isArray(answer?.data?.abandoned) ? answer.data.abandoned : [];
        if (abandoned.length) {
          return { stopped: true, abandoned: abandoned.map((shell) => ({ id: String(shell?.id || ''), command: String(shell?.command || '').slice(0, 200) })) };
        }
      } catch {}
      return true;
    },
    async dispose() {
      alive = false;
      const pending = retries.snapshot();
      if (pending?.pending) noteEndedWithoutResult();
      const disposeErr = asAbortError('disposed');
      if (pending?.pending) disposeErr.retry = pending;
      if (activeAbort) activeAbort.abort(disposeErr);
      settleActiveTurn(disposeErr);
      try { unsubscribe(); } catch {}
      await settleWithin(release());
    },
  };
}

// ── Antigravity (Google's `agy` CLI, over ACP) ──────────────────────────────
//
// One `agy acp` process and one ACP session per run (lib/antigravity/acp-connection.js), every turn a session/prompt,
// in the run's own Antigravity home (`--gemini-dir`, lib/antigravity/home.js): its MCP servers are exactly SynaBun's
// and the external servers its tool list names, and its PreToolUse hook asks SynaBun about every call before it runs
// (lib/antigravity/policy.js → antigravityRunPolicy: the browser policy, the run's MCP scope, the worker's
// confinement). A refusal reaches the model with its reason ("tool call denied by pre-tool hook: …") and the turn goes
// on; an ACP permission refusal would end the turn without one. Approvals stay with ACP's session/request_permission:
// the Assistant's broker answers them under 'ask', else they are allowed once. Never "always": Antigravity would save
// it for later sessions. The model and thinking level are the session's own config options (set only to a value the
// session offers). The home keeps the conversation, so a run resumes after a restart (session/resume, no replay).
// SynaBun's MCP child gets the run's pins from the agent's environment, which agy's MCP children inherit.

/** The hook script every SynaBun home runs before a tool call. */
export const ANTIGRAVITY_POLICY_HOOK = fileURLToPath(new URL('./antigravity/policy-hook.mjs', import.meta.url));

/** The ACP permission option for an answer: explicit kinds only, never allow-always. */
export function acpPermissionOption(options, wanted) {
  const list = Array.isArray(options) ? options.filter((option) => option && typeof option.optionId === 'string') : [];
  for (const kind of wanted) {
    if (kind === 'allow_always') continue;
    const found = list.find((option) => option.kind === kind);
    if (found) return found.optionId;
  }
  return null;
}

/** The last JSON object in a reply (an output schema's answer, which ACP has no channel for), or null. */
export function lastJsonObject(text) {
  const source = String(text || '');
  const fenced = [...source.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse();
  for (const candidate of [...fenced, source]) {
    const trimmed = candidate.trim();
    for (let start = trimmed.lastIndexOf('{'); start >= 0; start = trimmed.lastIndexOf('{', start - 1)) {
      const end = trimmed.lastIndexOf('}');
      if (end <= start) continue;
      try {
        const value = JSON.parse(trimmed.slice(start, end + 1));
        if (value && typeof value === 'object' && !Array.isArray(value)) return value;
      } catch { /* try an earlier brace */ }
    }
  }
  return null;
}

/**
 * One Antigravity run's policy for one tool call (acpCall's shape): what its hook answers, and what a permission
 * request is checked against again. { decision: 'deny', reason, event? } | { decision: 'ask' | 'allow', event? }.
 *   - MCP tool schemas in the run's home may be read; home configuration is refused;
 *   - the browser policy (lib/browser-tool-policy.js: Antigravity's own web search, URL reading and browser, a shell
 *     that starts a browser or browser code, another server's browser tools);
 *   - the run's MCP scope (`allowedServers`: SynaBun and the external servers its tool list names;
 *     enabled project MCP servers are refused before agy starts);
 *   - the worker's confinement (lib/worker-confinement.js acpPermissionDecision; warn mode reports and allows);
 *   - then the approval: 'ask' for anything but a read under the 'ask' policy, else 'allow'.
 */
export function antigravityRunPolicy(call, { homeDir = null, cwd = null, allowedServers = null, externalPolicy = null, guard = null, askMode = false, policyRoots = [] } = {}) {
  if (!call || (!call.name && !call.title && (!call.kind || call.kind === 'other'))) return { decision: 'deny', reason: 'SynaBun received no valid tool call, so it is refused.' };
  const approval = () => (askMode && (call.mcp || !acpReadOnlyKind(call.kind)) ? 'ask' : 'allow');
  const name = acpToolName(call);
  const input = acpPolicyInput(call);
  const browser = browserToolDenial(acpWebTool(call) && !name.startsWith('mcp__') ? (call.name || 'search_web') : name, input, { host: 'antigravity', cwd, roots: policyRoots });
  if (browser) return { decision: 'deny', reason: browser, event: { type: 'synabun.browser_policy', action: 'refused', tool: name, reason: browser } };
  if (call.mcp && allowedServers && !allowedServers.has(call.mcp.server)) {
    const reason = `SynaBun: the MCP server ${call.mcp.server} is not one of this run's servers (${[...allowedServers].join(', ') || 'none'}), so ${call.mcp.tool} is refused. Use the tools this run was given.`;
    return { decision: 'deny', reason, event: { type: 'synabun.mcp_scope', action: 'refused', server: call.mcp.server, tool: call.mcp.tool, reason } };
  }
  if (call.mcp && externalPolicy && !externalPolicy(call.mcp.server,call.mcp.tool,call.mcp.args,askMode)) {
    return {decision:'deny', reason:'External tool not permitted for this worker.'};
  }
  const homeRead = antigravityHomeReadPolicy(call, { homeDir, cwd });
  if (homeRead) return homeRead;
  if (guard) {
    const decision = acpPermissionDecision(call, guard);
    if (decision) {
      const event = confinementEvent(decision, { tool: call.title || name, confinement: guard, provider: 'antigravity' });
      if (guard.enforced) return { decision: 'deny', reason: decision.reason, event };
      return { decision: approval(), event };
    }
  }
  return { decision: approval() };
}

/** The MCP servers of a run's home: SynaBun's own entry, then the external servers its tool list names. */
function antigravityRunServers({ tools, managed, externalMcpContext, cwd, synabunMcpEntry, userGemini, onNote }) {
  const servers = {};
  let inventory = null;
  let names = [];
  try {
    inventory = externalServerInventory({ provider: 'antigravity', antigravityConfigPath: join(userGemini, 'config', 'mcp_config.json'), managed, dataHome: memoryConfig.dataHome, ...externalMcpContext });
    names = selectExternalServers(tools.items, inventory).names;
  } catch (error) {
    if (error?.code === 'TOOLS_INVALID') throw error;
    onNote?.(`Antigravity: the external MCP servers could not be read (${error?.message || error}); this run has SynaBun's tools only.`);
  }
  const definitions = Object.create(null);
  const own = synabunMcpEntry || userAntigravityMcpServers(userGemini).SynaBun || null;
  if (own) servers.SynaBun = toAntigravityMcpEntry(own);
  for (const name of names) {
    const definition = inventory?.definitionFor(name);
    if (definition && name !== 'SynaBun') {
      definitions[name] = definition;
      servers[name] = toAntigravityMcpEntry(definition);
    }
  }
  const policy = managed ? nativeExternalPolicy({ provider:'antigravity', cwd, gemini:userGemini, definitions }) : null;
  return { servers, policy };
}

export async function createAntigravityNativeLoopAdapter(options = {}) {
  const {
    runId, cwd, model = null, effort = null, launch = null,
    onIdentity = () => {}, onEvent = () => {}, onProcess = null, onNote = null,
    permissionPolicy: rawPolicy = 'auto', permissionBroker = null,
    capability: rawCapability = 'full', outputSchema = null, runMode = 'loop',
    browserSessionId = null, browserTabId = null, desktopGrantProvider = null,
    // The run's terminal token (lib/terminal-tokens.js, NativeLoopRuntime): a function, never in the state file.
    terminalTokenProvider = null,
    extraEnv = {}, unsetEnv = [], resumeSessionId = null,
    confinement = null,
    guardMode = WORKER_GUARD_DEFAULT, scratchDir = null, serverPort = null, localPortRange = null,
    connect = createAcpConnection,
    // The run's Antigravity home (lib/antigravity/home.js). null: agy runs in the user's own ~/.gemini, with every
    // server of theirs and no hook (an older server's wiring, a test of the bare protocol).
    homeDir = null, synabunMcpEntry = null, userGemini = userGeminiDir(),
    // The hook's way back (lib/antigravity/policy.js): the registry, the loopback address of POST /api/antigravity/policy.
    policy = null, policyUrl = null, policyHookScript = ANTIGRAVITY_POLICY_HOOK, policyRoots = [],
    // ACP counts tokens per session: what the session had counted when the run was suspended (a resume books only
    // what follows), and where each turn's count is kept for the next resume.
    sessionUsageBase = null, onSessionUsage = null,
  } = options;
  if (!launch?.command) {
    const error = new Error('The Antigravity CLI (agy) is not installed or could not be resolved.');
    error.code = 'CLI_MISSING';
    throw error;
  }
  // Skill drafting and evaluation runs hold their own confinement; Antigravity has no setup for one, and a confined
  // run never starts unconfined.
  if (confinement) throw confinementUnsupportedError('Antigravity', 'skill drafting and evaluation run on Claude Code, Codex and OpenCode', confinement?.kind === EVAL_CONFINEMENT ? 'an evaluation folder' : 'a drafting folder');
  assertSafeAntigravityProject(cwd);
  const permissionPolicy = normalizePermissionPolicy(rawPolicy);
  const capability = normalizeCapability(rawCapability);
  const guard = workerGuardFor({ capability, cwd, guardMode, scratchDir, confinement: null, serverPort, localPortRange });
  const askMode = permissionPolicy === 'ask' && typeof permissionBroker?.request === 'function';
  const tools = nativeToolSelection(options, 'antigravity');

  // The run's home: its servers, its hook, its settings, the user's rules and skills.
  let allowedServers = null;
  let values = secretForms(options.externalValues || []);
  let externalPolicy = null;
  let hookCommand = null;
  if (homeDir) {
    const {servers, policy: access} = antigravityRunServers({ cwd, managed: runMode === 'task', externalMcpContext:options.externalMcpContext, tools: options.brokerExternal ? {items:[]} : tools, synabunMcpEntry, userGemini, onNote });
    allowedServers = new Set(Object.keys(servers));
    values = secretForms([...values,...mcpSecretValues(servers,{env:extraEnv})]);
    externalPolicy = access;
    if (typeof policy?.register === 'function' && policyUrl) hookCommand = policyHookCommand({ script: policyHookScript });
    else onNote?.('Antigravity: SynaBun\'s tool-call hook is not available in this server, so the browser policy and the run\'s MCP scope are checked only when Antigravity asks for approval.');
    prepareAntigravityHome({ dir: homeDir, skills: options.runMode !== 'task', mcpServers: servers, hookCommand, settings: antigravityHomeSettings({ userSettings: userAntigravitySettings(userGemini) }), userGemini });
  }
  const policyOptions = { homeDir, cwd, allowedServers, externalPolicy, guard, askMode, policyRoots };

  const pins = stringEnv({
    SYNABUN_TERMINAL_SESSION: runId,
    SYNABUN_RUN_MODE: options.runMode === 'task' ? 'task' : undefined,
    SYNABUN_PROJECT: cwd ? memoryProject(cwd) : 'global',
    SYNABUN_BROWSER_SESSION: browserSessionId,
    SYNABUN_BROWSER_TAB: browserTabId,
    SYNABUN_TOOLS: runtimeToolsValue(tools.items.includes('all') ? tools.items : [...tools.groups, ...tools.servers]),
    SYNABUN_DESKTOP_GRANT: typeof desktopGrantProvider === 'function' ? desktopGrantProvider() || undefined : undefined,
    // The run's terminal token (lib/terminal-tokens.js): agy's environment only, which its SynaBun MCP child inherits
    // (the run's home lists the server, not this value).
    [TERMINAL_TOKEN_ENV]: typeof terminalTokenProvider === 'function' ? terminalTokenProvider() || undefined : undefined,
  });
  const inherited = { ...process.env };
  for (const key of ['SYNABUN_PROFILE', 'SYNABUN_RUNTIME_PROFILE_PATH', 'SYNABUN_TOOLS', 'SYNABUN_TOOLS_PATH', 'SYNABUN_TOOL_CATALOG_MODE', 'SYNABUN_ROLE', 'SYNABUN_AGY_POLICY_URL', 'SYNABUN_AGY_POLICY_TOKEN', TERMINAL_TOKEN_ENV]) delete inherited[key];
  for (const key of Array.isArray(unsetEnv) ? unsetEnv : []) delete inherited[key];
  delete inherited.SYNABUN_BRAIN_TOKEN;
  for (const key of LIVE_DATA_ENV) delete inherited[key];

  let alive = true;
  let sessionId = null;
  let providerTurn = Number(options.providerTurnBase) || 0;
  let activeTurn = null;            // { iteration, providerTurn, text, controller }
  let lastSessionUsage = sessionUsageBase && typeof sessionUsageBase === 'object' ? sessionUsageBase : null;
  const openPermissions = new Set(); // resolvers of permission answers still waiting
  const startedAt = Date.now();

  const deltas = deltaSink(values);
  const emit = (eventType, event, extra = {}) => {
    try { onEvent({ provider: 'antigravity', runId, eventType, event:redactMcpValues(event,values), ...extra }); } catch { /* observers never break a run */ }
  };
  const turnMeta = () => (activeTurn ? { iteration: activeTurn.iteration, providerTurn: activeTurn.providerTurn } : {});
  // The hook's question (and, without a hook, the permission request's): the answer, its event in the run's events.
  const checkCall = (call) => {
    const answer = antigravityRunPolicy(call, policyOptions);
    if (answer.event) emit(answer.event.type, answer.event, turnMeta());
    return answer;
  };
  const registration = hookCommand ? policy.register((call) => (alive ? checkCall(call) : { decision: 'deny', reason: 'This run has ended.' }), { label: `run ${runId}` }) : null;
  const env = stringEnv({
    ...inherited, ...pins, ...stringEnv(extraEnv),
    ...(registration ? { SYNABUN_AGY_POLICY_URL: policyUrl, SYNABUN_AGY_POLICY_TOKEN: registration.token } : {}),
  });

  const decidePermission = async (params, signal) => {
    const call = acpCall(params);
    const options = params?.options || [];
    const allowOnce = () => ({ outcome: { outcome: 'selected', optionId: acpPermissionOption(options, ['allow_once']) } });
    const rejectOnce = () => ({ outcome: { outcome: 'selected', optionId: acpPermissionOption(options, ['reject_once', 'reject_always']) } });
    const settle = (answer) => (answer.outcome.optionId ? answer : { outcome: { outcome: 'cancelled' } });
    if (!alive) return { outcome: { outcome: 'cancelled' } };
    // With the hook the call was checked before Antigravity asked: checked again here without reporting it twice
    // (a refusal here ends the turn, which only a call the hook never saw can earn).
    const verdict = registration ? antigravityRunPolicy(call, policyOptions) : checkCall(call);
    if (verdict.decision === 'deny') return settle(rejectOnce());
    if (askMode && (call.mcp || !acpReadOnlyKind(call.kind))) {
      try {
        // Allowed once whatever the answer said about "always": Antigravity would save an "always" for every later
        // session of the user's, outside this run (the dispatcher drops it for Antigravity too).
        const reply = await permissionBroker.request({ runId, provider: 'antigravity', signal, kind: 'tool', toolName: call.mcp ? `${call.mcp.server}_${call.mcp.tool}` : (call.title || call.name || call.kind || 'tool'), input: params?.toolCall || {} });
        if (reply?.behavior === 'allow') return settle(allowOnce());
        return settle(rejectOnce());
      } catch {
        return settle(rejectOnce());
      }
    }
    return settle(allowOnce());
  };

  const conn = connect({
    command: launch.command,
    args: launch.args || [],
    acpArgs: homeDir ? ['--gemini-dir', homeDir] : [],
    cwd: cwd || undefined,
    env,
    clientInfo: { name: 'synabun', title: 'SynaBun', version: '0' },
    onUpdate: (params) => {
      if (!params || params.sessionId !== sessionId || !params.update) return;
      const update = params.update;
      if (activeTurn && update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') activeTurn.text += update.content.text || '';
      if (update.sessionUpdate?.endsWith('_chunk') && update.content?.type === 'text') {
        deltas.push(update.sessionUpdate,update.content.text || '',text => emit(update.sessionUpdate,
          {...update,content:{...update.content,text}},turnMeta()));
      } else emit(update.sessionUpdate || 'session/update', update, turnMeta());
    },
    onElicitation: async (params, { signal } = {}) => {
      if (!alive || !activeTurn || params.sessionId !== sessionId || !permissionBroker?.request) return { action: 'cancel' };
      const reply = await permissionBroker.request({ runId, provider: 'antigravity', signal: AbortSignal.any([activeTurn?.controller?.signal, signal].filter(Boolean)), kind: 'ask', toolName: 'choice', input: params, questions: workerQuestions(params), protocol: { provider: 'antigravity', method: 'elicitation/create' } });
      return elicitationReply(params, reply);
    },
    onPermission: (params, { signal } = {}) => new Promise((resolve) => {
      const done = (answer) => { openPermissions.delete(done); resolve(answer); };
      openPermissions.add(done);
      decidePermission(params, signal).then(done, () => done({ outcome: { outcome: 'cancelled' } }));
    }),
    onExit: (info) => {
      alive = false;
      for (const done of [...openPermissions]) done({ outcome: { outcome: 'cancelled' } });
      if (info?.error || (info?.code && info.code !== 0)) emit('synabun.provider_exit', { type: 'synabun.provider_exit', code: info.code, signal: info.signal, error: info.error || null });
    },
  });
  try { onProcess?.({ pid: conn.pid, startedAt, home: homeDir || null }); } catch { /* informational */ }

  const fail = async (error) => {
    alive = false;
    registration?.dispose();
    try { await conn.close(); } catch { /* gone */ }
    throw error;
  };
  let session;
  try {
    const init = await conn.initialize({ clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } } });
    if (resumeSessionId) {
      // session/resume picks the conversation up without replaying it; an agent without it replays (session/load),
      // which onUpdate drops (sessionId is set only once the load answered).
      const caps = init?.agentCapabilities?.sessionCapabilities || {};
      const method = caps.resume ? 'session/resume' : 'session/load';
      session = await conn.request(method, { sessionId: String(resumeSessionId), cwd, mcpServers: [] });
      sessionId = String(session?.sessionId || resumeSessionId);
    } else {
      session = await conn.request('session/new', { cwd, mcpServers: [] });
      sessionId = session.sessionId;
    }
  } catch (error) {
    const message = Number(error?.code) === -32000
      ? 'Antigravity is not signed in: open the Antigravity panel (or run `agy` in a terminal) and sign in, then try again.'
      : providerErrorMessage(error, resumeSessionId ? 'Antigravity could not resume the run\'s session' : 'Antigravity could not start a session');
    return fail(Object.assign(new Error(message), { code: Number(error?.code) === -32000 ? 'AUTH_REQUIRED' : (error?.code || 'START_FAILED') }));
  }
  onIdentity({ providerSessionId: sessionId, ...(homeDir ? { antigravityHome: homeDir } : {}) });

  // The model and the thinking level, as the session's own config options name them. A model id with its level
  // (gemini-4-argon-high, as `agy models` and ACP's model list spell it) is that model at that level.
  let configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
  const offered = (category) => {
    const option = configOptions.find((o) => o?.category === category);
    const accepted = [];
    for (const entry of option?.options || []) for (const v of Array.isArray(entry?.options) ? entry.options : [entry]) if (v && v.value !== undefined) accepted.push(String(v.value));
    return { option, accepted };
  };
  const setOption = async (category, value, label) => {
    if (!value) return;
    const { option, accepted } = offered(category);
    if (!option) {
      if (category === 'model') {
        try { await conn.request('session/set_model', { sessionId, modelId: String(value) }); } catch (error) { onNote?.(`Antigravity kept its default model: ${providerErrorMessage(error, 'set_model failed')}`); }
      }
      return;
    }
    if (!accepted.includes(String(value))) {
      if (category === 'model') throw Object.assign(new Error(`Antigravity does not offer the model ${value} (it offers ${accepted.join(', ') || 'none'}).`), { code: 'MODEL_UNAVAILABLE' });
      onNote?.(`Antigravity has no ${label} "${value}" for this model; it keeps ${option.currentValue}.`);
      return;
    }
    if (String(option.currentValue) === String(value)) return;
    const answer = await conn.request('session/set_config_option', { sessionId, configId: option.id, value: String(value) });
    if (Array.isArray(answer?.configOptions)) configOptions = answer.configOptions;
  };
  const wanted = splitAntigravityModel(model, offered('model').accepted);
  const level = effort && !['off', 'default', 'auto', 'none'].includes(String(effort).toLowerCase()) ? String(effort) : wanted.effort;
  try {
    await setOption('model', wanted.model, 'model');
    await setOption('thought_level', level, 'thinking level');
  } catch (error) {
    return fail(error);
  }
  const optionValue = (category) => configOptions.find((o) => o?.category === category)?.currentValue ?? null;

  return {
    identity: () => ({ providerSessionId: sessionId, ...(homeDir ? { antigravityHome: homeDir } : {}) }),
    isAlive: () => alive && conn.running,
    processInfo: () => ({ pid: conn.pid, startedAt, home: homeDir || null }),
    describe: () => ({
      provider: 'antigravity', permissionPolicy, capability, askMode, model: optionValue('model'), effort: optionValue('thought_level'),
      ...(homeDir ? { home: homeDir, servers: [...(allowedServers || [])], hook: !!registration } : {}),
      ...(guard ? { guard: describeGuard(guard) } : {}),
    }),
    async runTurn(prompt, meta = {}) {
      if (!alive || !conn.running) throw new Error('Antigravity native loop is closed');
      if (activeTurn) throw new Error('Antigravity native loop already has an active turn');
      providerTurn += 1;
      const turn = { iteration: meta.iteration, providerTurn, text: '', cancelled: false, controller: new AbortController() };
      activeTurn = turn;
      emit('synabun.user_prompt', { type: 'synabun.user_prompt', text: String(prompt || '') }, { iteration: meta.iteration, providerTurn });
      const schema = meta.outputSchema || outputSchema;
      const body = schema && typeof schema === 'object'
        ? `${String(prompt || '')}\n\nEnd your reply with one JSON object (in a \`\`\`json block) that matches this JSON Schema:\n${JSON.stringify(schema)}`
        : String(prompt || '');
      try {
        const answer = await conn.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: body }] }, { timeoutMs: 0 });
        // The turn's own tokens, whatever its end (a stopped turn spent them too).
        const usage = acpTurnUsage(answer?.usage, lastSessionUsage);
        if (answer?.usage) {
          lastSessionUsage = answer.usage;
          try { onSessionUsage?.(answer.usage); } catch { /* bookkeeping */ }
        }
        if (answer?.stopReason === 'cancelled' || turn.cancelled) throw Object.assign(asAbortError('aborted'), { usage, sessionUsage: answer?.usage || null, providerSessionId: sessionId });
        deltas.flush();
        const text = redactMcpValues(turn.text,values);
        const result = { providerSessionId: sessionId, text, usage, sessionUsage: answer?.usage || null, stopReason: answer?.stopReason || 'end_turn', result: { text, usage } };
        if (answer?.stopReason === 'refusal') result.refused = true;
        if (schema && typeof schema === 'object') {
          const structured = lastJsonObject(text);
          if (structured) result.structured = structured;
        }
        return result;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        if (!alive || !conn.running) throw new Error(`Antigravity stopped during the turn${conn.stderrTail() ? `: ${conn.stderrTail().slice(-400)}` : ''}`);
        throw new Error(providerErrorMessage(error, 'Antigravity turn failed'));
      } finally {
        turn.controller.abort();
        if (activeTurn === turn) activeTurn = null;
      }
    },
    async abort() {
      if (activeTurn) { activeTurn.cancelled = true; activeTurn.controller.abort(); }
      for (const done of [...openPermissions]) done({ outcome: { outcome: 'cancelled' } });
      try { if (sessionId && conn.running) await settleWithin(conn.notify('session/cancel', { sessionId })); } catch {}
      return true;
    },
    // The process is the run's own: it always ends with the run. Its conversation stays in the run's home, where a
    // resume after a restart finds it (the dispatcher's prune removes the home once the run is gone).
    async dispose() {
      const wasAlive = alive;
      alive = false;
      activeTurn?.controller.abort();
      for (const done of [...openPermissions]) done({ outcome: { outcome: 'cancelled' } });
      if (wasAlive && activeTurn && sessionId && conn.running) { try { await settleWithin(conn.notify('session/cancel', { sessionId })); } catch {} }
      await settleWithin(conn.close(), 3000);
      registration?.dispose();
    },
  };
}
