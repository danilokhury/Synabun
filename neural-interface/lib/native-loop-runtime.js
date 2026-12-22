import { mayEndSuspendedRun, shutdownStopReason, stampStopProvenance } from './worker-stop.js';
import { isolatedServeFailure } from './opencode-launch-error.js';
import { bindWorkerServers, retainExternalRefs } from './mcp-external-servers.js';
import { storedToolList, toolListRecord, readStoredToolListRecord } from './tool-lists.js';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { redactTerminalSecrets, scrubTokenText } from './terminal-token-redaction.js';
import { timeBlockingWork } from './loop-stall.js';

export const NATIVE_LOOP_PROFILES = new Set(['claude-code', 'codex', 'opencode', 'antigravity']);

export function isNativeLoopProfile(profile) {
  return NATIVE_LOOP_PROFILES.has(String(profile || ''));
}

function iso(now = Date.now()) {
  return new Date(now).toISOString();
}

/**
 * What SynaBun keeps and shows of a run: its descriptor (the ledger, every broadcast, onFinish, getRun). Scrubbed of
 * run secrets (lib/terminal-token-redaction.js): its task, title, error and tool-list error may quote what an agent
 * printed or a provider threw, its token included (review 972afb74, finding 5).
 */
function cleanDescriptor(record) {
  return redactTerminalSecrets(rawDescriptor(record));
}

/** The text of a failure, scrubbed: what a record's `error` and a state file's `lastIterationError` keep. */
function errorText(error) {
  return scrubTokenText(error?.message || String(error));
}

function pendingRetryErrorText(retry) {
  if (!retry?.pending) return null;
  const count = Math.max(1, Math.floor(Number(retry.count) || 1));
  const attempt = Math.max(1, Math.floor(Number(retry.attempt) || count));
  const message = scrubTokenText(String(retry.message || 'Retrying'));
  return `OpenCode ended without a result while retrying (attempt ${attempt}, ${count} ${count === 1 ? 'retry' : 'retries'}): ${message}`;
}

function rawDescriptor(record) {
  return {
    runId: record.runId,
    terminalSessionId: record.runId,
    surface: 'sidepanel',
    runtimeType: 'native',
    provider: record.provider,
    providerSessionId: record.providerSessionId || null,
    providerThreadId: record.providerThreadId || null,
    ...(record.antigravityHome ? { antigravityHome: record.antigravityHome } : {}),
    source: record.source,
    focus: !!record.focus,
    status: record.status,
    title: record.title,
    task: record.task,
    cwd: record.cwd,
    model: record.model || null,
    contextMode: record.contextMode || null,
    modelContextWindow: record.modelContextWindow || null,
    effort: record.effort || null,
    tools: storedToolList(record),
    externalMcpVersion: 2,
    ...(record.toolListError ? { toolListError: record.toolListError } : {}),
    accountId: record.accountId || null,
    currentIteration: record.currentIteration || 0,
    totalIterations: record.totalIterations || 0,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt || null,
    stoppedReason: record.stoppedReason || null,
    ...(record.stopProvenance && { stopProvenance: record.stopProvenance }),
    browserSessionId: record.browserSessionId || null,
    browserTabId: record.browserTabId || null,
    scheduleId: record.scheduleId || null,
    claimedBy: record.claimedBy || null,
    claimedAt: record.claimedAt || null,
    error: record.error || null,
    ...(record.errorCode ? { errorCode: record.errorCode } : {}),
    ...(record.retry ? { retry: { ...record.retry } } : {}),
    // The commands its stop could not end (an OpenCode command in the background): they may still be running, and the
    // client keeps trying to end them (lib/opencode2-client.js abortSession force).
    ...(Array.isArray(record.abandonedCommands) && record.abandonedCommands.length ? { abandonedCommands: record.abandonedCommands } : {}),
    version: Number(record.version) || 0,
    // Task-mode (assistant dispatch) fields. Absent/null for classic loops so
    // existing consumers (router, sidepanels, schedules) are unaffected.
    runMode: record.runMode || 'loop',
    turnState: record.turnState || null,
    pending: record.status === 'running' ? (record.pendingRequests || []) : [],
    // What the last turn's result said (task mode: done, blocked or needs_input; the dispatcher's
    // lastResult.status): an idle warm worker whose turn ended asking waits on the user.
    outcome: record.outcome || null,
    assistantSessionId: record.assistantSessionId || null,
    // A dispatched worker a server restart cut off (status 'suspended') waits for its resume on the next start;
    // `resumes` counts how often it was resumed (assistant-dispatch.js resumeRun).
    suspendedAt: record.suspendedAt || null,
    suspendReason: record.suspendReason || null,
    resumes: Number(record.resumes) || 0,
    resumedAt: record.resumedAt || null,
  };
}

/** Run statuses that hold a run in the ledger as live: it runs, or waits for its resume after a restart. */
const LIVE_STATUSES = new Set(['starting', 'running', 'suspended']);

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return fallback; }
}

function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}

/**
 * Drives unattended native provider conversations while keeping the provider
 * transcript durable and attachable by a sidepanel at any point in the run.
 */
/**
 * Wrap an adapter's runTurn so what it resolves with passes through redactTerminalSecrets (lib/terminal-token-redaction.js):
 * the run's result text, a structured answer, anything an agent echoed of its environment. The adapter keeps every
 * other method as it is (it is the factory's own object).
 */
function scrubTurnResults(adapter) {
  if (!adapter || typeof adapter.runTurn !== 'function' || adapter.runTurn.__synabunScrubbed) return adapter;
  const runTurn = adapter.runTurn;
  const scrubbed = async function scrubbedRunTurn(...args) { return redactTerminalSecrets(await runTurn.apply(this, args)); };
  Object.defineProperty(scrubbed, '__synabunScrubbed', { value: true });
  try { adapter.runTurn = scrubbed; } catch { /* a frozen adapter keeps its own */ }
  return adapter;
}

export class NativeLoopRuntime {
  constructor({
    stateDir,
    ledgerPath,
    toolListOptions = () => ({}),
    providerFactories = {},
    buildPrompt,
    onEvent = () => {},
    onFinish = () => {},
    log = () => {},
    now = Date.now,
    sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
    iterationDelayMs = 1000,
    // Deprecated: the 20s identity wait used to block the launch HTTP response.
    // Identity is now delivered via the sidepanel:run-updated WebSocket event after
    // launch() returns. Kept for back-compat (test fixtures) but no longer used.
    identityWaitMs = 0,
    providerStartupTimeoutMs = 30_000,
    claimTtlMs = 90_000,
    ledgerFlushMs = 200,
    // Optional (state, result, {iteration,total}) => {met, probability} | null.
    // A truthy `met` ends the run early with stoppedReason 'goal_met'; the
    // iteration and time caps stay the fallback.
    judgeGoal = null,
    // How long a dispatched worker the restart cut off waits, from this start, for its dispatcher to resume it
    // (or end it) before it ends as interrupted by itself.
    resumeHoldMs = 60_000,
    // The server's terminal tokens (lib/terminal-tokens.js: issue / revoke): a run's token is issued at its launch and
    // its resume, handed to its provider as `terminalTokenProvider` (a function: never in the state file), and revoked
    // when the run finishes. null: runs get none (tests, a runtime without the browser routes).
    terminalTokens = null,
  } = {}) {
    if (!stateDir) throw new Error('NativeLoopRuntime requires stateDir');
    if (typeof buildPrompt !== 'function') throw new Error('NativeLoopRuntime requires buildPrompt');
    this.stateDir = stateDir;
    this.toolListOptions = toolListOptions;
    this.judgeGoal = typeof judgeGoal === 'function' ? judgeGoal : null;
    this.ledgerPath = ledgerPath || resolve(dirname(stateDir), 'native-loop-runs.json');
    this.providerFactories = { ...providerFactories };
    this.buildPrompt = buildPrompt;
    this.onEvent = onEvent;
    this.terminalTokens = terminalTokens && typeof terminalTokens.issue === 'function' ? terminalTokens : null;
    // Every end of a run goes through onFinish: its terminal token goes first, so nothing acts as the run once it ended.
    this.onFinish = async (descriptor) => {
      try { if (descriptor?.runId) this.terminalTokens?.revoke?.(descriptor.runId); } catch { /* the end goes on */ }
      return onFinish(descriptor);
    };
    // Every line is scrubbed before the logger gets it (a loop log under data/ is in every backup).
    this.log = (runId, tag, message, meta) => log(runId, tag, scrubTokenText(typeof message === 'string' ? message : String(message ?? '')), meta === undefined ? meta : redactTerminalSecrets(meta));
    this.now = now;
    this.sleep = sleep;
    this.iterationDelayMs = iterationDelayMs;
    this.identityWaitMs = identityWaitMs;
    this.providerStartupTimeoutMs = providerStartupTimeoutMs;
    this.claimTtlMs = claimTtlMs;
    this.ledgerFlushMs = Math.max(50, Number(ledgerFlushMs) || 200);
    this.resumeHoldMs = Math.max(1000, Number(resumeHoldMs) || 60_000);
    this._holdTimers = new Map();
    this.records = new Map();
    this._pendingPersist = false;
    this._persistTimer = null;
    this._alwaysPersist = false;
    this._listeners = new Set();
    this._loadLedger();
  }

  /**
   * `{ terminalTokenProvider }` for a run's provider (its terminal token, issued now when the run has none yet), or
   * nothing without a registry. A function, so the state file (JSON) never holds the token. `fresh` (a resume): a new
   * token whatever the run held, so a token of the process that ended proves nothing (review c0eab425, finding L5:
   * a resume without a restart used to hand the new process the old token).
   */
  _terminalTokenFor(runId, { fresh = false } = {}) {
    if (!this.terminalTokens) return {};
    let token = null;
    try {
      token = (fresh && typeof this.terminalTokens.rotate === 'function' ? this.terminalTokens.rotate(runId) : this.terminalTokens.issue(runId)) || null;
    } catch { token = null; }
    // Read when the provider starts a process (an OpenCode serve may restart): the live token, none once revoked.
    const live = typeof this.terminalTokens.tokenFor === 'function' ? () => this.terminalTokens.tokenFor(runId) || null : () => token;
    return token ? { terminalTokenProvider: live } : {};
  }

  registerProvider(profile, factory) {
    if (typeof factory !== 'function') throw new Error(`Provider factory for ${profile} must be a function`);
    this.providerFactories[profile] = factory;
  }

  /**
   * In-process fan-out of every run event and provider event. Unlike the
   * onEvent → broadcastSync path (which may drop high-volume provider events
   * for slow WebSocket clients), subscribers always receive every message.
   * Returns an unsubscribe function.
   */
  subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('NativeLoopRuntime.subscribe requires a function');
    this._listeners.add(listener);
    return () => { this._listeners.delete(listener); };
  }

  _notifyListeners(message) {
    for (const listener of this._listeners) {
      try { listener(message); } catch {}
    }
  }

  _emitProviderEvent(record, event) {
    // Every provider's events (Claude Code, Codex, OpenCode, Antigravity) pass here before anything keeps or shows
    // them: a run's terminal token or a brain credential an agent printed (its `env`, `ps -E`) never reaches the run's
    // records, its transcript or a panel (lib/terminal-token-redaction.js).
    // Scrubbed and handed on here, on the server's own thread: timed by name, so a stall of the event loop names it.
    timeBlockingWork('native-run:provider-event', () => {
      const message = { type: 'sidepanel:provider-event', run: cleanDescriptor(record), event: redactTerminalSecrets(event) };
      try { this.onEvent(message); } catch {}
      this._notifyListeners(message);
    });
  }

  /**
   * Task-mode helper: records the wrapper's turn phase ('starting' | 'running' |
   * 'idle' | 'awaiting_permission' | 'terminal') and broadcasts it so panels and
   * the assistant dock can render it. No-op for unknown runs.
   */
  setTurnState(runId, turnState) {
    const record = this.records.get(runId);
    if (!record) return null;
    const next = turnState ? String(turnState) : null;
    if (record.turnState === next) return cleanDescriptor(record);
    record.turnState = next;
    return this._emit('sidepanel:run-updated', record, { reason: 'turn-state' });
  }

  /** A live worker's requests, durable for a late attach or page reload. Resolvers stay in the dispatcher. */
  setPendingRequests(runId, requests) {
    const record = this.records.get(runId);
    if (!record) return null;
    record.pendingRequests = structuredClone(requests || []);
    return this._emit('sidepanel:run-updated', record, { reason: 'pending-requests' });
  }

  /**
   * Task-mode helper: records what the wrapper's last turn reported ('done' |
   * 'blocked' | 'needs_input', the dispatcher's lastResult.status) and
   * broadcasts it, so a panel can tell a warm worker that rests from one whose
   * turn ended asking the user. No-op for unknown runs.
   */
  setOutcome(runId, outcome) {
    const record = this.records.get(runId);
    if (!record) return null;
    const next = outcome ? String(outcome) : null;
    if ((record.outcome || null) === next) return cleanDescriptor(record);
    record.outcome = next;
    return this._emit('sidepanel:run-updated', record, { reason: 'outcome' });
  }

  _loadLedger() {
    const rows = readJson(this.ledgerPath, []);
    if (!Array.isArray(rows)) return;
    let options;
    for (const row of rows) {
      if (!row?.runId) continue;
      let stored;
      try { stored = readStoredToolListRecord(row, options ??= this.toolListOptions()); }
      catch (error) {
        // A historical run may name a custom preset the owner has since deleted. Refuse that
        // run, preserve the original selection for diagnosis, and keep the rest of the server up.
        stored = { ...row, tools: [], status: 'failed', stoppedReason: 'tools_invalid',
          error: error.message, toolListError: { code: error.code, message: error.message,
            original: row.tools ?? row.mcpProfile ?? null } };
        delete stored.mcpProfile;
      }
      const record = { ...stored, adapter: null, timer: null, execution: null };
      const cutOff = record.status === 'starting' || record.status === 'running' || record.status === 'suspended';
      if (cutOff && record.runMode === 'task' && isNativeLoopProfile(record.provider)) {
        // A dispatched Claude Code worker the restart cut off (suspended by the last shutdown, or left running by a
        // crash): held for its dispatcher, which resumes it (assistant-dispatch.js resumeRun) or ends it. Its state file
        // stays as it is. Nobody takes it within resumeHoldMs: it ends as interrupted, as every cut-off run did before.
        record.status = 'suspended';
        record.suspendedAt = record.suspendedAt || iso(this.now());
        record.suspendReason = record.suspendReason || 'server_restart';
        record.turnState = 'suspended';
        record.pendingRequests = [];
        record.stopping = false;
        this.records.set(record.runId, record);
        // No process holds a token of this server for it yet: its id is refused until its resume issues one (never
        // taken as said in the meantime).
        try { this.terminalTokens?.retire?.(record.runId); } catch { /* the hold goes on */ }
        this._hold(record);
        continue;
      }
      if (cutOff) {
        record.status = 'interrupted';
        record.stoppedReason = 'server_restart';
        record.completedAt = record.completedAt || iso(this.now());
        record.updatedAt = iso(this.now());
        record.stopProvenance = stampStopProvenance('server_restart', record.stopProvenance, record.completedAt);
        const state = this._readState(record.runId);
        if (state) {
          this._writeState(record.runId, {
            ...state,
            active: false,
            pending: false,
            completedAt: record.completedAt,
            stoppedReason: 'server_restart',
            stopProvenance: record.stopProvenance,
          });
        }
      }
      this.records.set(record.runId, record);
    }
    this._persistLedger({ force: true });
  }

  _writeLedgerNow() {
    const records = [...this.records.values()];
    const active = records.filter((record) => LIVE_STATUSES.has(record.status));
    const terminal = records
      .filter((record) => !LIVE_STATUSES.has(record.status))
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    const retained = [...active, ...terminal.slice(0, Math.max(0, 500 - active.length))];
    const retainedIds = new Set(retained.map((record) => record.runId));
    for (const record of terminal) {
      if (!retainedIds.has(record.runId)) {
        this.records.delete(record.runId);
        try { unlinkSync(this._statePath(record.runId)); } catch {}
      }
    }
    const rows = retained
      .map(record => toolListRecord(cleanDescriptor(record)))
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    try { writeJsonAtomic(this.ledgerPath, rows); }
    catch (error) { this.log(null, 'ledger:error', error.message); }
  }

  // Coalesce ledger writes. Each provider event would otherwise trigger a full
  // O(N) rewrite of the ledger file; with a 200-iteration loop streaming ~50
  // events/sec that's 10k fsyncs. The throttle collapses a burst to one write
  // per ledgerFlushMs (default 200ms) while always flushing synchronously on
  // status transitions and on shutdown so a crash never loses terminal state.
  _persistLedger({ force = false } = {}) {
    if (force) {
      if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
      this._pendingPersist = false;
      this._writeLedgerNow();
      return;
    }
    if (this._persistTimer) { this._pendingPersist = true; return; }
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._writeLedgerNow();
      if (this._pendingPersist) {
        this._pendingPersist = false;
        this._persistTimer = setTimeout(() => {
          this._persistTimer = null;
          this._writeLedgerNow();
        }, this.ledgerFlushMs);
      }
    }, this.ledgerFlushMs);
    this._persistTimer.unref?.();
  }

  // Back-compat shim — older callers (and tests) invoke _persistLedger() expecting
  // a synchronous write. The throttled path now defers most writes; force-flush
  // remains the explicit escape hatch.
  _persistLedgerSync() { this._writeLedgerNow(); }

  _statePath(runId) {
    return resolve(this.stateDir, `${runId}.json`);
  }

  _readState(runId) {
    const path = this._statePath(runId);
    const state = existsSync(path) ? readJson(path, null) : null;
    return state ? readStoredToolListRecord(state, this.toolListOptions()) : null;
  }

  _writeState(runId, state) {
    const { permissionBroker: _broker, ...stored } = state;
    // Scrubbed before it is written: a state file under data/ is in every backup (its task, its last error).
    writeJsonAtomic(this._statePath(runId), redactTerminalSecrets(toolListRecord(stored, this.toolListOptions())));
  }

  _writeTerminalState(record, patch) {
    try {
      const state = this._readState(record.runId);
      if (state) this._writeState(record.runId, { ...state, ...patch, ...(record.stopProvenance && { stopProvenance: record.stopProvenance }) });
    } catch (error) {
      this.log(record.runId, 'native:state-write-error', error?.message || String(error));
    }
  }

  _emit(type, record, extra = {}) {
    record.version = (Number(record.version) || 0) + 1;
    const leaseChange = type === 'sidepanel:run-claimed' || extra.reason === 'claim-released';
    if (!leaseChange) record.updatedAt = iso(this.now());
    // Force-flush on terminal transitions (a crash between throttled flushes
    // would otherwise leave the run listed as running after a restart), and on
    // a suspension (the next start resumes the run from this ledger).
    const terminal = ['completed', 'failed', 'stopped', 'interrupted', 'suspended'].includes(record.status);
    this._persistLedger({ force: terminal && !leaseChange });
    const descriptor = cleanDescriptor(record);
    const message = { type, run: descriptor, ...extra };
    try { this.onEvent(message); } catch {}
    this._notifyListeners(message);
    return descriptor;
  }

  _setIdentity(record, identity = {}) {
    const providerSessionId = identity.providerSessionId || identity.sessionId || null;
    const providerThreadId = identity.providerThreadId || identity.threadId || null;
    const antigravityHome = typeof identity.antigravityHome === "string" && identity.antigravityHome ? identity.antigravityHome : null;
    let changed = false;
    if (providerSessionId && providerSessionId !== record.providerSessionId) {
      record.providerSessionId = providerSessionId;
      changed = true;
    }
    if (providerThreadId && providerThreadId !== record.providerThreadId) {
      record.providerThreadId = providerThreadId;
      changed = true;
    }
    if (antigravityHome && antigravityHome !== record.antigravityHome) {
      record.antigravityHome = antigravityHome;
      changed = true;
    }
    if (changed) this._emit('sidepanel:run-updated', record, { reason: 'identity' });
    if ((record.providerSessionId || record.providerThreadId) && record._resolveIdentity) {
      record._resolveIdentity(cleanDescriptor(record));
      record._resolveIdentity = null;
    }
  }

  _setRetry(record, retry) {
    if (!record) return;
    if (!retry || typeof retry !== 'object') {
      if (record.retry) { record.retry = null; this._persistLedger(); }
      return;
    }
    const count = Math.max(1, Math.floor(Number(retry.count) || 1));
    const rawAttempt = Number(retry.attempt);
    record.retry = {
      attempt: Number.isFinite(rawAttempt) && rawAttempt > 0 ? Math.floor(rawAttempt) : count,
      message: scrubTokenText(String(retry.message || 'Retrying')),
      nextAt: typeof retry.nextAt === 'string' && retry.nextAt ? retry.nextAt : null,
      count,
      firstAt: typeof retry.firstAt === 'string' && retry.firstAt ? retry.firstAt : iso(this.now()),
      lastAt: typeof retry.lastAt === 'string' && retry.lastAt ? retry.lastAt : iso(this.now()),
      pending: retry.pending !== false,
    };
    record.updatedAt = iso(this.now());
    this._persistLedger();
  }

  async launch({
    runId, state, source = 'manual', focus = source === 'manual', title, scheduleId = null, claimedBy = null,
    // Task-mode overrides (assistant dispatch): a per-run prompt builder and an
    // adapter wrapper that can drive follow-up turns inside a single iteration.
    buildPrompt = null, wrapAdapter = null,
  } = {}) {
    if (!runId) throw new Error('Native loop runId is required');
    if (buildPrompt !== null && typeof buildPrompt !== 'function') throw new Error('Native loop buildPrompt override must be a function');
    if (wrapAdapter !== null && typeof wrapAdapter !== 'function') throw new Error('Native loop wrapAdapter override must be a function');
    if (!state?.profile || !isNativeLoopProfile(state.profile)) {
      throw new Error(`Unsupported native loop profile: ${state?.profile || 'unknown'}`);
    }
    if (this.isAlive(runId)) throw new Error(`Native loop ${runId} is already running`);
    const factory = this.providerFactories[state.profile];
    if (!factory) throw new Error(`Native provider unavailable: ${state.profile}`);

    mkdirSync(this.stateDir, { recursive: true });
    const startedAt = state.startedAt || iso(this.now());
    const nativeState = {
      ...toolListRecord(state, this.toolListOptions()),
      runId,
      terminalSessionId: runId,
      active: true,
      pending: false,
      driverType: 'native',
      runtimeType: 'native',
      surface: 'sidepanel',
      startedAt,
      ...this._terminalTokenFor(runId),
    };
    // A run that cannot even be written down never starts: nothing may act as it.
    try { this._writeState(runId, nativeState); } catch (error) { try { this.terminalTokens?.revoke?.(runId); } catch {} throw error; }
    const initialClaim = String(claimedBy || '').trim().slice(0, 128);

    const record = {
      runId,
      provider: state.profile,
      providerSessionId: null,
      providerThreadId: null,
      antigravityHome: typeof state.antigravityHome === "string" && state.antigravityHome ? state.antigravityHome : null,
      source,
      focus,
      status: 'starting',
      title: title || String(state.task || 'Automation').slice(0, 80),
      task: String(state.task || '').slice(0, 240),
      cwd: state.cwd || process.cwd(),
      model: state.model || null,
      contextMode: state.contextMode || null,
      modelContextWindow: state.modelContextWindow || null,
      effort: state.effort || null,
      tools: storedToolList(state, this.toolListOptions()),
      accountId: state.codexAccountId || null,
      currentIteration: Number(state.currentIteration) || 0,
      totalIterations: Number(state.totalIterations) || 1,
      startedAt,
      updatedAt: startedAt,
      completedAt: null,
      stoppedReason: null,
      browserSessionId: state.browserSessionId || null,
      browserTabId: state.browserTabId || null,
      scheduleId,
      claimedBy: initialClaim || null,
      claimedAt: initialClaim ? iso(this.now()) : null,
      error: null,
      retry: null,
      version: 0,
      adapter: null,
      timer: null,
      execution: null,
      stopping: false,
      startupAbortController: new AbortController(),
      runMode: state.runMode === 'task' ? 'task' : 'loop',
      turnState: null,
      assistantSessionId: state.assistantSessionId || null,
      buildPrompt,
      wrapAdapter,
    };
    record.identityPromise = new Promise((resolveIdentity) => { record._resolveIdentity = resolveIdentity; });
    record.startupCancelPromise = new Promise((resolveCancel) => { record._cancelStartup = resolveCancel; });
    this.records.set(runId, record);
    this._emit('sidepanel:run-created', record);
    // A task run's (assistant dispatch) maxMinutes is work time, which its dispatcher counts and
    // enforces (assistant-dispatch.js, the work clock): idle time between its turns does not count,
    // so it gets no wall-clock cap here. A loop's maxMinutes stays the wall clock.
    if (record.runMode !== 'task') {
      const maxMs = Math.max(1, Number(nativeState.maxMinutes) || 30) * 60_000;
      record.timer = setTimeout(() => { this.stop(runId, 'time_cap').catch(() => {}); }, maxMs);
      record.timer.unref?.();
    }

    this._bootstrap(record, factory, nativeState, { source, profile: state.profile });

    // For back-compat: callers that awaited launch() to know whether the run was
    // accepted can observe the descriptor. The failure (if any) is delivered via
    // sidepanel:run-failed and via record.bootstrap rejecting with the original
    // startup error. The descriptor itself resolves immediately with the
    // 'starting' state so the HTTP caller is never gated on provider boot.
    return cleanDescriptor(record);
  }

  /**
   * Start the provider of a run whose record is in place (launch, resume) and drive it. Sets record.bootstrap: it
   * resolves once the provider started and rejects with the startup error. A provider that cannot start ends the
   * run as failed, or (`failAs: 'interrupted'`, a resume) as interrupted with the reason resume_failed.
   */
  _bootstrap(record, factory, nativeState, { source = record.source, profile = record.provider, failAs = 'failed' } = {}) {
    const runId = record.runId;
    const state = { profile };
    const startupSignal = record.startupAbortController.signal;
    const factoryPromise = Promise.resolve().then(() => factory({
        ...nativeState,
        // Persist the requested list, but a provider can only launch the
        // names captured at dispatch, on first start and resume alike.
        ...(nativeState.runMode === 'task' && nativeState.tools?.includes('mcp:*')
          ? { tools: bindWorkerServers(nativeState.tools, nativeState.externalServers) } : {}),
        runId,
        source,
        title: record.title,
        signal: startupSignal,
        onIdentity: (identity) => this._setIdentity(record, identity),
        onRetry: (retry) => this._setRetry(record, retry),
        onEvent: (event) => this._emitProviderEvent(record, event),
      }));
    let startupTimer = null;
    let candidate = null;
    let candidateAccepted = false;
    let candidateCleaned = false;
    const cleanupCandidate = async (adapter, reason) => {
      if (!adapter || candidateCleaned) return;
      candidateCleaned = true;
      try { await adapter.abort?.(reason); } catch {}
      // Suspended for a server shutdown while it started (suspend): its process is ended now, as a started one's is.
      try { await adapter.dispose?.({ preserveSession: true, ...(record.status === 'suspended' ? { terminate: true } : {}) }); } catch {}
    };
    const finishBootstrap = async () => {
      clearTimeout(startupTimer);
      // Drain any pending ledger writes so the descriptor's status is durable
      // before we resolve — the HTTP caller is going to publish this descriptor.
      this._persistLedger({ force: true });
    };

    // The provider factory bootstrap is now decoupled from the launch() return.
    //
    // Why: the OpenCode factory awaits `ensureIsolatedServe` (12s cold) and the
    // Claude factory constructs an SDK query that can take seconds. The legacy
    // 20s identityWaitMs that used to follow the factory was the dominant
    // "the loop looks frozen" complaint on Mac.
    //
    // New contract:
    //   * launch() returns as soon as the run is registered (status: 'starting',
    //     no provider identity yet). The HTTP caller is unblocked immediately.
    //   * The bootstrap continues in the background; identity and state changes
    //     arrive via sidepanel:run-updated WebSocket events.
    //   * If the bootstrap fails, record.bootstrap is a rejected promise. The
    //     record's status moves to 'failed' and a sidepanel:run-failed event is
    //     emitted so the client can react.
    //   * record.identityPromise resolves the first time the provider reports an
    //     identity — same shape as before.
    const bootstrap = (async () => {
      let startupError = null;
      try {
        const startupTimeout = new Promise((_resolve, reject) => {
          startupTimer = setTimeout(() => {
            const error = new Error(`${state.profile} native provider startup timed out`);
            error.code = 'NATIVE_LOOP_PROVIDER_START_TIMEOUT';
            reject(error);
          }, Math.max(1, Number(this.providerStartupTimeoutMs) || 30_000));
          startupTimer.unref?.();
        });
        const startupCancelled = record.startupCancelPromise.then((reason) => {
          const error = new Error(`${state.profile} native loop was stopped during provider startup`);
          error.code = 'NATIVE_LOOP_START_CANCELLED';
          error.reason = reason;
          throw error;
        });
        candidate = await Promise.race([factoryPromise, startupTimeout, startupCancelled]);
        const adapter = candidate;
        if (!adapter || typeof adapter.runTurn !== 'function') {
          await cleanupCandidate(adapter, 'invalid_adapter');
          throw new Error(`${state.profile} native provider did not return a runnable adapter`);
        }
        // An adapter whose factory returns before its provider proved it runs (Claude Code: the CLI and its MCP scope)
        // finishes its startup here, inside the same startup window and cancellation, before the run reads as started.
        if (typeof adapter.ready === 'function') await Promise.race([adapter.ready(), startupTimeout, startupCancelled]);
        if (record.status !== 'starting' || record.stopping) {
          await cleanupCandidate(adapter, record.stoppedReason || 'startup_cancelled');
          const cancelled = new Error(`${state.profile} native loop was stopped during provider startup`);
          cancelled.code = 'NATIVE_LOOP_START_CANCELLED';
          throw cancelled;
        }
        candidateAccepted = true;
        // What a turn returns (its text, its structured answer) is kept as the run's result: scrubbed like its events.
        scrubTurnResults(adapter);
        record.adapter = record.wrapAdapter
          ? record.wrapAdapter(adapter, {
              runId,
              emit: (event) => this._emitProviderEvent(record, event),
              setTurnState: (turnState) => this.setTurnState(runId, turnState),
              setPendingRequests: (requests) => this.setPendingRequests(runId, requests),
              setOutcome: (outcome) => this.setOutcome(runId, outcome),
              noteTabClose: provenance => { if (!record.stopping) record.stopProvenance = provenance; },
              readState: () => this._readState(runId),
            })
          : adapter;
        if (!record.adapter || typeof record.adapter.runTurn !== 'function') {
          await cleanupCandidate(adapter, 'invalid_wrapped_adapter');
          throw new Error(`${state.profile} native provider wrapper did not return a runnable adapter`);
        }
        this._setIdentity(record, record.adapter.identity?.() || adapter.identity?.() || record.adapter);
        record.status = 'running';
        this._emit('sidepanel:run-updated', record, { reason: 'started' });
        record.execution = this._drive(record).catch((error) => this._fail(record, error));
      } catch (error) {
        startupError = error;
        if (!candidateAccepted) {
          if (candidate) await cleanupCandidate(candidate, error?.code || 'startup_failed');
          else factoryPromise.then((adapter) => cleanupCandidate(adapter, error?.code || 'startup_failed')).catch(() => {});
        }
        if (failAs === 'interrupted') {
          await this._fail(record, error, 'resume_failed', { status: 'interrupted' });
        } else {
          await this._fail(
            record,
            error,
            error?.code === 'NATIVE_LOOP_PROVIDER_START_TIMEOUT' ? 'provider_startup_timeout' : 'provider_error',
          );
        }
      } finally {
        await finishBootstrap();
        // Re-throw so record.bootstrap rejects with the original startup error.
        // The status / onEvent side effects have already been driven; this is
        // purely for callers that awaited record.bootstrap to know the outcome.
        if (startupError) throw startupError;
      }
    })();
    record.bootstrap = bootstrap;

    // Don't keep the Node event loop alive on a stuck bootstrap — the time_cap
    // timer holds the process until cleanup. Swallow the unhandled rejection
    // here because callers that care must await record.bootstrap explicitly.
    bootstrap.catch(() => {});
    return bootstrap;
  }

  /**
   * Continue a suspended run (a dispatched worker a server restart cut off; assistant-dispatch.js resumeRun) as the
   * same record: its runId, tab, claim, title and startedAt stay, its version keeps growing. The state file is written
   * again at iteration 0 of 1, so the drive runs the run's one task iteration again (the dispatcher's wrapper decides
   * what that turn sends), and the provider factory gets what `state` carries to continue the provider session
   * (resumeSessionId, costBaseUsd). Resolves with the descriptor once the provider started; a provider that cannot
   * start ends the run as interrupted (resume_failed) and the promise rejects with why.
   */
  async resume({ runId, state, buildPrompt = null, wrapAdapter = null } = {}) {
    const record = this.records.get(runId);
    if (!record) throw new Error(`Native loop ${runId} is not known`);
    if (record.status !== 'suspended') throw new Error(`Native loop ${runId} is ${record.status}, not suspended`);
    if (buildPrompt !== null && typeof buildPrompt !== 'function') throw new Error('Native loop buildPrompt override must be a function');
    if (wrapAdapter !== null && typeof wrapAdapter !== 'function') throw new Error('Native loop wrapAdapter override must be a function');
    if (!state?.profile || !isNativeLoopProfile(state.profile)) throw new Error(`Unsupported native loop profile: ${state?.profile || 'unknown'}`);
    const factory = this.providerFactories[state.profile];
    if (!factory) throw new Error(`Native provider unavailable: ${state.profile}`);
    this._clearHold(record);
    mkdirSync(this.stateDir, { recursive: true });
    const totalIterations = Number(state.totalIterations) || 1;
    const nativeState = {
      ...toolListRecord(state, this.toolListOptions()),
      runId,
      terminalSessionId: runId,
      active: true,
      pending: false,
      driverType: 'native',
      runtimeType: 'native',
      surface: 'sidepanel',
      startedAt: record.startedAt || state.startedAt || iso(this.now()),
      currentIteration: 0,
      totalIterations,
      // A resume is a new process: a new token (after a restart the registry starts empty anyway; without one, the
      // token the suspended process held is revoked first), handed to the resumed provider through the same function.
      ...this._terminalTokenFor(runId, { fresh: true }),
    };
    try { this._writeState(runId, nativeState); } catch (error) { try { this.terminalTokens?.revoke?.(runId); } catch {} throw error; }
    Object.assign(record, {
      status: 'starting',
      stoppedReason: null,
      completedAt: null,
      error: null,
      retry: null,
      adapter: null,
      timer: null,
      execution: null,
      stopping: false,
      startupAbortController: new AbortController(),
      turnState: 'starting',
      currentIteration: 0,
      totalIterations,
      browserSessionId: state.browserSessionId || null,
      browserTabId: state.browserTabId || null,
      suspendedAt: null,
      suspendReason: null,
      ...(typeof state.antigravityHome === "string" && state.antigravityHome ? { antigravityHome: state.antigravityHome } : {}),
      resumes: (Number(record.resumes) || 0) + 1,
      resumedAt: iso(this.now()),
      buildPrompt,
      wrapAdapter,
    });
    record.identityPromise = new Promise((resolveIdentity) => { record._resolveIdentity = resolveIdentity; });
    record.startupCancelPromise = new Promise((resolveCancel) => { record._cancelStartup = resolveCancel; });
    this._emit('sidepanel:run-updated', record, { reason: 'resuming' });
    await this._bootstrap(record, factory, nativeState, { profile: state.profile, failAs: 'interrupted' });
    return cleanDescriptor(record);
  }

  /** The hold of a run the restart cut off: it ends as interrupted when nobody resumes it in time. */
  _hold(record) {
    this._clearHold(record);
    const timer = setTimeout(() => {
      this._holdTimers.delete(record.runId);
      this.endSuspended(record.runId, record.suspendReason || 'server_restart').catch(() => {});
    }, this.resumeHoldMs);
    timer.unref?.();
    this._holdTimers.set(record.runId, timer);
  }

  _clearHold(record) {
    const timer = this._holdTimers.get(record?.runId);
    if (timer) { clearTimeout(timer); this._holdTimers.delete(record.runId); }
  }

  /** Whether a run waits for its resume after a restart (suspended). */
  isSuspended(runId) {
    return this.records.get(runId)?.status === 'suspended';
  }

  /**
   * The dispatcher takes a suspended run over (it resumes it or ends it itself): its hold no longer ends it.
   * Returns whether the run is suspended.
   */
  keepSuspended(runId) {
    const record = this.records.get(runId);
    if (!record || record.status !== 'suspended') return false;
    this._clearHold(record);
    return true;
  }

  /**
   * A suspended run that will not be resumed ends as interrupted (`reason`, by default why it was suspended), with an
   * event, so a tab that waited for its resume shows how it ended. `error`: why it was not resumed.
   */
  async endSuspended(runId, reason = null, { error = null } = {}) {
    const record = this.records.get(runId);
    if (!record || record.status !== 'suspended') return false;
    this._clearHold(record);
    record.status = 'interrupted';
    record.stoppedReason = reason || record.suspendReason || 'server_restart';
    record.completedAt = iso(this.now());
    record.stopProvenance = stampStopProvenance(record.stoppedReason, { actor: 'server', action: 'resume_refused' }, record.completedAt);
    if (error) record.error = scrubTokenText(String(error));
    this._writeTerminalState(record, { active: false, pending: false, completedAt: record.completedAt, stoppedReason: record.stoppedReason, ...(error ? { error: record.error } : {}) });
    this._releaseRuntimeRefs(record);
    this._emit('sidepanel:run-stopped', record);
    try { await this.onFinish(cleanDescriptor(record)); } catch {}
    return true;
  }

  /**
   * Suspend a running dispatched worker for a server shutdown (shutdown's `keep`): its CLI is ended (the adapter's
   * dispose with terminate), its state file stays active, and the record waits as suspended for the next start to
   * resume it. No run-stopped event and no end: a run-updated with the reason 'suspended'.
   */
  async suspend(runId, reason = 'server_shutdown') {
    const record = this.records.get(runId);
    if (!record || !['starting', 'running'].includes(record.status) || record.stopping) return false;
    record.stopping = true;
    clearTimeout(record.timer);
    record.status = 'suspended';
    record.suspendedAt = iso(this.now());
    record.suspendReason = reason;
    if (record._resolveIdentity) { record._resolveIdentity(null); record._resolveIdentity = null; }
    try { record.startupAbortController?.abort(reason); } catch {}
    if (record._cancelStartup) { record._cancelStartup(reason); record._cancelStartup = null; }
    try { await record.adapter?.dispose?.({ preserveSession: true, terminate: true }); } catch {}
    // A suspended run has no process: nothing may act as it until its resume gives the new process a new token.
    try { this.terminalTokens?.revoke?.(runId); } catch { /* the suspension goes on */ }
    record.stopping = false;
    // A person stopped it while its CLI was ending: that stop already ended the record.
    if (record.status !== 'suspended') return true;
    this._releaseRuntimeRefs(record, { turnState: 'suspended' });
    this._emit('sidepanel:run-updated', record, { reason: 'suspended' });
    return true;
  }

  async _drive(record) {
    let failures = 0;
    while (this.isAlive(record.runId)) {
      // Asked to end when its turn ends (finishAfterTurn): stopped here, before another iteration starts.
      if (record.finishAfterTurn) {
        await this.stop(record.runId, record.finishAfterTurn);
        return;
      }
      const state = this._readState(record.runId);
      if (!state || state.active === false) {
        await this.stop(record.runId, state ? 'state_inactive' : 'state_removed');
        return;
      }
      const elapsed = this.now() - new Date(state.startedAt || record.startedAt).getTime();
      if (record.runMode !== 'task' && elapsed >= Math.max(1, Number(state.maxMinutes) || 30) * 60_000) {
        await this.stop(record.runId, 'time_cap');
        return;
      }
      const current = Number(state.currentIteration) || 0;
      const total = Math.max(1, Number(state.totalIterations) || 1);
      if (current >= total) {
        await this._complete(record, 'iteration_cap');
        return;
      }

      const iteration = current + 1;
      const nextState = {
        ...state,
        currentIteration: iteration,
        runningIteration: iteration,
        lastIterationAt: iso(this.now()),
        pending: false,
      };
      this._writeState(record.runId, nextState);
      record.currentIteration = iteration;
      record.totalIterations = total;
      this._emit('sidepanel:run-updated', record, { reason: 'iteration-started' });

      try {
        const prompt = (record.buildPrompt || this.buildPrompt)(nextState, iteration);
        // A loop's time cap bounds its iteration too: a turn that waits for its background work (a pacing gap)
        // ends with its last result at this moment, and the next pass stops the run with time_cap.
        const deadlineAt = record.runMode !== 'task'
          ? new Date(state.startedAt || record.startedAt).getTime() + Math.max(1, Number(state.maxMinutes) || 30) * 60_000
          : null;
        const result = await record.adapter.runTurn(prompt, { iteration, total, ...(deadlineAt ? { deadlineAt } : {}) });
        failures = 0;
        this._setIdentity(record, result || record.adapter.identity?.() || {});
        const fresh = this._readState(record.runId);
        if (!fresh || fresh.active === false) {
          await this.stop(record.runId, fresh ? 'state_inactive' : 'state_removed');
          return;
        }
        fresh.lastIterationAt = iso(this.now());
        fresh.lastResultAt = fresh.lastIterationAt;
        delete fresh.runningIteration;
        delete fresh.lastIterationError;
        this._writeState(record.runId, fresh);
        this._emit('sidepanel:run-updated', record, { reason: 'iteration-completed' });
        // Not after the final iteration: the run ends anyway, so a judgment could save nothing.
        if (this.judgeGoal && !(total > 0 && iteration >= total)) {
          let verdict = null;
          try { verdict = await this.judgeGoal(fresh, result, { iteration, total, runId: record.runId }); } catch { verdict = null; }
          if (verdict?.met) {
            this.log(record.runId, 'native:goal-met', 'loop ended early: task judged complete', { iteration, total, probability: verdict.probability });
            await this._complete(record, 'goal_met');
            return;
          }
        }
      } catch (error) {
        if (!['starting', 'running'].includes(record.status)) return;
        if (record.adapter?.isAlive && !record.adapter.isAlive()) {
          await this._fail(record, error, 'provider_ended');
          return;
        }
        failures++;
        const failedState = this._readState(record.runId);
        if (failedState) {
          failedState.currentIteration = current;
          delete failedState.runningIteration;
          failedState.lastIterationError = errorText(error);
          failedState.lastIterationAt = iso(this.now());
          this._writeState(record.runId, failedState);
        }
        record.currentIteration = current;
        this._emit('sidepanel:run-updated', record, { reason: 'iteration-failed', failures });
        this.log(record.runId, 'native:iteration-error', errorText(error), { iteration, failures });
        if (failures >= 3) {
          await this._fail(record, error, 'provider_failures');
          return;
        }
      }
      if (this.iterationDelayMs > 0 && this.isAlive(record.runId)) await this.sleep(this.iterationDelayMs);
    }
    if (['starting', 'running'].includes(record.status)) {
      await this._fail(
        record,
        new Error(`${record.provider} native provider ended unexpectedly`),
        'provider_ended',
      );
    }
  }

  /**
   * The adapter's abort, for a run that is ending. An OpenCode adapter answers `{ abandoned: [{ id, command }] }` when
   * a command in the background could not be ended (its stop forces, lib/native-loop-providers.js): the run keeps
   * them (`abandonedCommands`, in its descriptor and its state file), so its result and its tab can say so.
   */
  async _abortAdapter(record, reason) {
    let answer;
    try { answer = await record.adapter?.abort?.(reason); } catch { return; }
    const abandoned = Array.isArray(answer?.abandoned) ? answer.abandoned.filter((shell) => shell && (shell.command || shell.id)) : [];
    if (!abandoned.length) return;
    record.abandonedCommands = abandoned.slice(0, 20).map((shell) => ({ id: String(shell.id || ''), command: String(shell.command || '').slice(0, 200) }));
    this.log(record.runId, 'native:stop-abandoned', 'its stop could not end a command in the background: it may still be running, and SynaBun keeps trying to end it', { count: abandoned.length });
    this._writeTerminalState(record, { abandonedCommands: record.abandonedCommands });
  }

  _releaseRuntimeRefs(record, { turnState = 'terminal' } = {}) {
    if (!record) return;
    record.adapter = null;
    record.timer = null;
    record.execution = null;
    record.identityPromise = null;
    record._resolveIdentity = null;
    record.startupCancelPromise = null;
    record._cancelStartup = null;
    record.startupAbortController = null;
    record.buildPrompt = null;
    record.wrapAdapter = null;
    record.pendingRequests = [];
    if (turnState === 'suspended') record.turnState = 'suspended';
    else if (record.turnState && record.turnState !== 'terminal') record.turnState = 'terminal';
  }

  async _complete(record, reason = 'completed') {
    if (!record || !['starting', 'running'].includes(record.status)) return;
    clearTimeout(record.timer);
    record.status = 'completed';
    record.completedAt = iso(this.now());
    record.stoppedReason = reason;
    this._writeTerminalState(record, { active: false, pending: false, completedAt: record.completedAt, stoppedReason: reason, ...(record.retry ? { retry: record.retry } : {}) });
    try { await record.adapter?.dispose?.({ preserveSession: true }); } catch {}
    this._releaseRuntimeRefs(record);
    this._emit('sidepanel:run-completed', record);
    try { await this.onFinish(cleanDescriptor(record)); } catch {}
  }

  /** `status`: 'failed', or 'interrupted' for a resume that could not start (reason resume_failed). */
  async _fail(record, error, reason = 'provider_error', { status = 'failed' } = {}) {
    if (!record || ['completed', 'failed', 'stopped', 'interrupted', 'suspended'].includes(record.status)) return;
    clearTimeout(record.timer);
    record.status = status === 'interrupted' ? 'interrupted' : 'failed';
    record.error = errorText(error);
    if (error?.code) record.errorCode = isolatedServeFailure(error).code;
    record.stoppedReason = reason;
    record.completedAt = iso(this.now());
    if (record.status === 'interrupted') record.stopProvenance = stampStopProvenance(reason, null, record.completedAt);
    if (record._resolveIdentity) { record._resolveIdentity(null); record._resolveIdentity = null; }
    try { record.startupAbortController?.abort(reason); } catch {}
    if (record._cancelStartup) { record._cancelStartup(reason); record._cancelStartup = null; }
    this._writeTerminalState(record, { active: false, pending: false, completedAt: record.completedAt, stoppedReason: reason, error: record.error, errorCode: record.errorCode, ...(record.retry ? { retry: record.retry } : {}) });
    await this._abortAdapter(record, reason);
    try { await record.adapter?.dispose?.({ preserveSession: true }); } catch {}
    this._releaseRuntimeRefs(record);
    this._emit(record.status === 'interrupted' ? 'sidepanel:run-stopped' : 'sidepanel:run-failed', record);
    try { await this.onFinish(cleanDescriptor(record)); } catch {}
  }

  /**
   * `terminate` (a server shutdown): the provider's process is ended at once (the Claude adapter's dispose), never
   * left to finish its tool call after the server is gone. A suspended run (waiting for its resume) ends as stopped
   * only for a caller that may end it (worker-stop.js mayEndSuspendedRun); for any other this returns false and it
   * stays suspended. A caller that names no reason is recorded as unknown, never as the user.
   */
  async stop(runId, reason = 'unknown', { terminate = false, stopProvenance = null } = {}) {
    const record = this.records.get(runId);
    if (!record || !LIVE_STATUSES.has(record.status)) return false;
    // `stopping` on a suspended record is its CLI still ending: a person's stop in that moment counts.
    if (record.stopping && record.status !== 'suspended') return false;
    const provenance = stampStopProvenance(reason, stopProvenance, iso(this.now()));
    if (record.status === 'suspended' && !mayEndSuspendedRun(provenance)) {
      this.log(runId, 'native:stop-refused', 'a suspended run stays suspended: this caller may not end it', { reason, stopProvenance: provenance });
      return false;
    }
    record.stopProvenance = provenance;
    if (record.status === 'suspended') {
      this._clearHold(record);
      record.status = 'stopped';
      record.stoppedReason = reason;
      record.completedAt = iso(this.now());
      if (!record.error && !record.outcome && record.retry?.pending) record.error = pendingRetryErrorText(record.retry);
      this._writeTerminalState(record, { active: false, pending: false, completedAt: record.completedAt, stoppedReason: reason, ...(record.error ? { error: record.error } : {}), ...(record.retry ? { retry: record.retry } : {}) });
      this._releaseRuntimeRefs(record);
      this._emit('sidepanel:run-stopped', record);
      try { await this.onFinish(cleanDescriptor(record)); } catch {}
      return true;
    }
    record.stopping = true;
    clearTimeout(record.timer);
    record.status = 'stopped';
    record.stoppedReason = reason;
    record.completedAt = iso(this.now());
    if (record._resolveIdentity) { record._resolveIdentity(null); record._resolveIdentity = null; }
    try { record.startupAbortController?.abort(reason); } catch {}
    if (record._cancelStartup) { record._cancelStartup(reason); record._cancelStartup = null; }
    this._writeTerminalState(record, { active: false, pending: false, completedAt: record.completedAt, stoppedReason: reason });
    await this._abortAdapter(record, reason);
    try { await record.adapter?.dispose?.({ preserveSession: true, ...(terminate ? { terminate: true } : {}) }); } catch {}
    if (!record.error && !record.outcome && record.retry?.pending) {
      record.error = pendingRetryErrorText(record.retry);
      this._writeTerminalState(record, { error: record.error, retry: record.retry });
    } else if (record.retry) {
      this._writeTerminalState(record, { retry: record.retry });
    }
    this._releaseRuntimeRefs(record);
    this._emit('sidepanel:run-stopped', record);
    try { await this.onFinish(cleanDescriptor(record)); } catch {}
    return true;
  }

  /**
   * A loop that cannot go on (server.js: its MoreLogin profile was closed outside SynaBun and SynaBun does not reopen it
   * for that loop): it ends with `reason` once its current turn ends, never by starting the next iteration. The turn
   * under way is not cut short (it reports the refusal it got). A task run (a dispatched run, runMode 'task') is left
   * alone: its brain decides what comes next. Returns whether the stop was set.
   */
  finishAfterTurn(runId, reason = 'stopped') {
    const record = this.records.get(runId);
    if (!record || record.runMode === 'task' || record.stopping || !['starting', 'running'].includes(record.status)) return false;
    if (record.finishAfterTurn) return true;
    record.finishAfterTurn = String(reason || 'stopped').slice(0, 64);
    this.log(runId, 'native:finish-after-turn', `loop ends when its current turn ends (${record.finishAfterTurn})`, { iteration: record.currentIteration || null });
    return true;
  }

  isAlive(runId) {
    const record = this.records.get(runId);
    if (!record || !['starting', 'running'].includes(record.status)) return false;
    if (record.adapter?.isAlive && !record.adapter.isAlive()) return false;
    return true;
  }

  claim(runId, windowId) {
    const record = this.records.get(runId);
    if (!record) return { ok: false, reason: 'not_found' };
    const claimant = String(windowId || '').trim().slice(0, 128);
    if (!claimant) return { ok: false, reason: 'window_id_required' };
    const claimAge = record.claimedAt ? this.now() - new Date(record.claimedAt).getTime() : Infinity;
    if (record.claimedBy && record.claimedBy !== claimant && claimAge <= this.claimTtlMs) {
      return { ok: false, reason: 'already_claimed', run: cleanDescriptor(record) };
    }
    const changedOwner = record.claimedBy !== claimant;
    record.claimedBy = claimant;
    record.claimedAt = iso(this.now());
    if (changedOwner) this._emit('sidepanel:run-claimed', record);
    else this._persistLedger();
    return { ok: true, run: cleanDescriptor(record) };
  }

  releaseClaim(runId, windowId) {
    const record = this.records.get(runId);
    const claimant = String(windowId || '').trim().slice(0, 128);
    if (!record || !claimant || record.claimedBy !== claimant) return false;
    record.claimedBy = null;
    record.claimedAt = null;
    this._emit('sidepanel:run-updated', record, { reason: 'claim-released' });
    return true;
  }

  releaseClaimsByWindow(windowId) {
    const claimant = String(windowId || '').trim().slice(0, 128);
    if (!claimant) return 0;
    let released = 0;
    for (const record of this.records.values()) {
      if (record.claimedBy !== claimant) continue;
      record.claimedBy = null;
      record.claimedAt = null;
      this._emit('sidepanel:run-updated', record, { reason: 'claim-released' });
      released++;
    }
    return released;
  }

  /**
   * The run's browser route moved (server.js noteAutomationBrowserRoute: a recovery, or the run's own
   * browser_session create): its record and its state file name the new session and tab, so GET
   * /api/browser/sessions (yourRoute), /api/loop/stop and the panel follow it. No-op for an unknown run, a run that
   * ended (its end already released its browser and wrote its final state: a late recovery must not rewrite either),
   * or the same route.
   */
  setBrowserRoute(runId, { browserSessionId = null, browserTabId = null } = {}) {
    const record = this.records.get(runId);
    if (!record || !browserSessionId || !LIVE_STATUSES.has(record.status)) return null;
    const sessionId = String(browserSessionId);
    const tabId = browserTabId ? String(browserTabId) : null;
    if (record.browserSessionId === sessionId && (record.browserTabId || null) === tabId) return cleanDescriptor(record);
    record.browserSessionId = sessionId;
    record.browserTabId = tabId;
    try {
      const state = this._readState(record.runId);
      if (state) this._writeState(record.runId, { ...state, browserSessionId: sessionId, browserTabId: tabId });
    } catch (error) {
      this.log(record.runId, 'native:state-write-error', error?.message || String(error));
    }
    return this._emit('sidepanel:run-updated', record, { reason: 'browser-route' });
  }

  setTools(runId, tools) {
    const record = this.records.get(runId);
    if (!record) return null;
    if (!Array.isArray(tools)) throw Object.assign(new Error('tools must be an array'), { code: 'TOOLS_INVALID', status: 400 });
    const normalized = storedToolList({ tools: retainExternalRefs(tools, record.tools) });
    if (JSON.stringify(record.tools) === JSON.stringify(normalized)) return cleanDescriptor(record);
    record.tools = normalized;
    delete record.mcpProfile;
    try {
      const state = this._readState(record.runId);
      if (state) this._writeState(record.runId, { ...state, tools: normalized });
    } catch (error) {
      this.log(record.runId, 'native:state-write-error', error?.message || String(error));
    }
    return this._emit('sidepanel:run-updated', record, { reason: 'mcp-tools' });
  }

  get(runId) {
    const record = this.records.get(runId);
    return record ? cleanDescriptor(record) : null;
  }

  list({ activeOnly = false } = {}) {
    return [...this.records.values()]
      .filter((record) => !activeOnly || LIVE_STATUSES.has(record.status))
      .map(cleanDescriptor)
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  }

  /**
   * The server is going down. `keep`: the runs its dispatcher suspends to resume on the next start
   * (assistant-dispatch.js suspendForShutdown); every other running run is stopped. Either way each provider process
   * is ended now (terminate), so nothing outlives the server. A run still waiting for its resume stays suspended.
   */
  async shutdown(reason = 'server_shutdown', { keep = [] } = {}) {
    const kept = new Set((Array.isArray(keep) ? keep : []).map(String));
    await Promise.allSettled([...this.records.values()]
      .filter((record) => ['starting', 'running'].includes(record.status))
      .map((record) => (kept.has(record.runId)
        ? this.suspend(record.runId, reason)
        : this.stop(record.runId, shutdownStopReason(reason), { terminate: true, stopProvenance: { actor: 'server', action: 'shutdown', cause: String(reason) } }))));
    for (const timer of this._holdTimers.values()) clearTimeout(timer);
    this._holdTimers.clear();
    this._persistLedger({ force: true });
  }
}
