// ═══════════════════════════════════════════
// SynaBun — a CLI was updated while SynaBun runs (docs/cli-update-resilience.md)
// ═══════════════════════════════════════════
// The owner updates Codex or OpenCode whenever they like, with whatever installed it, and SynaBun keeps running. This
// module is what notices, checks and puts things right, for every CLI the same way:
//
//   1. notice   the file a CLI is started from is read (one stat) before each start, once a minute, and when the
//               folder it lives in changes. Nothing about a CLI is remembered from the server's start.
//   2. check    a changed file is checked once it holds still (an updater may still be writing it): the CLI's probe
//               (lib/cli-compat/probes.js) starts it the way SynaBun does, in a throwaway home. One probe at a time.
//   3. record   the result is kept per CLI and file (lib/cli-compat/store.js), so a restart of SynaBun asks nothing
//               again, and the last version that passed is known when one fails.
//   4. heal     a pass calls that CLI's `heal` (given by server.js): its own processes are replaced (idle ones now,
//               busy ones when their turn ends, never a running turn), its caches are read again, the open windows
//               are told. A failure changes nothing that works: the lists stay as they were (marked stale by their
//               own caches), and `gate(tool)` answers the refusal a new start of that CLI gets, with the version,
//               what the CLI said, and the command that goes back to the version that passed.
//
// A check that could not run (no temporary folder, a locked file) concludes nothing and holds nothing back; it is
// tried again. A check under way holds nothing back either: an update must never make a CLI unusable by itself.
//
// A new CLI (Claude Code) joins with an entry in `tools`: `{ label, locate, probe, heal }`.
import { identityKey, readIdentity, settledIdentity, watchBinary } from './identity.js';
import { rollbackPlan, rollbackSentence } from './rollback.js';

const DEFAULT_INTERVAL_MS = 60_000;
const SETTLE_GAP_MS = 500;
const RETRY_INCONCLUSIVE_MS = [15_000, 60_000, 5 * 60_000];
/** A failure by silence (a timeout) is asked again after this long: a busy computer is not a broken CLI. */
const RECHECK_TIMEOUT_FAILURE_MS = 10 * 60_000;

const isTimeoutFailure = (entry) => /gave no answer|did not answer|printed no password/i.test(String(entry?.error || ''));

/**
 * @param {object} o
 * @param {Record<string, { label: string, locate: () => any, probe: (found:any) => Promise<any>, heal?: (info:any) => any }>} o.tools
 *        locate() → { path, launchPath, spec, installSource, version? } of the file SynaBun would start now (path
 *        null: not installed, or a command line from Settings, which has no file to check)
 * @param {ReturnType<import('./store.js').createCompatStore>} o.store
 * @param {(event: object) => void} [o.onVerdict]  every finished check: { tool, result, changed, record, previous, status }
 * @param {boolean} [o.enabled]  false: nothing is watched, probed or held back (the kill switch, tests)
 */
export function createCliCompatMonitor({
  tools = {},
  store,
  onVerdict = () => {},
  enabled = true,
  intervalMs = DEFAULT_INTERVAL_MS,
  platform = process.platform,
  now = () => Date.now(),
  read = readIdentity,
  settle = (file) => settledIdentity(file, { read, gapMs: SETTLE_GAP_MS }),
  watch = watchBinary,
  setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
  clearTimer = (timer) => clearTimeout(timer),
  setRepeat = (fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return timer; },
  clearRepeat = (timer) => clearInterval(timer),
  log = () => {},
} = {}) {
  const state = new Map(); // tool → { key, checking, watcher, watchedKey, retry, retryTimer, lookTimer }
  let queue = Promise.resolve(); // one probe at a time, whatever the CLI
  let ticker = null;
  let started = false;
  const of = (tool) => { if (!state.has(tool)) state.set(tool, { key: undefined, checking: null, watcher: null, watchedKey: null, retry: 0, retryTimer: null, lookTimer: null }); return state.get(tool); };

  function locate(tool) {
    try { return tools[tool]?.locate?.() || null; } catch { return null; }
  }
  const fileOf = (found) => found?.launchPath || found?.path || null;

  /** The check of the file that is installed now, or null (none yet, or it is of another file). */
  function currentRecord(tool, key = of(tool).key) {
    const record = store.get(tool).current;
    return record && key && record.key === key ? record : null;
  }

  function rollbackOf(tool, record) {
    const row = store.get(tool);
    return rollbackPlan({ tool, installSource: record?.installSource || row.lastGood?.installSource || 'unknown', version: row.lastGood?.version || null, realPath: record?.realPath || null, platform });
  }

  function statusOf(tool) {
    const entry = of(tool);
    const row = store.get(tool);
    const record = currentRecord(tool);
    const label = tools[tool]?.label || tool;
    const base = { tool, label, version: record?.version || null, lastGoodVersion: row.lastGood?.version || null, checkedAt: record?.checkedAt || null, path: record?.path || null, installSource: record?.installSource || null, warnings: record?.warnings || [] };
    if (!enabled) return { ...base, state: 'off' };
    if (entry.key === null) return { ...base, state: 'missing' };
    if (!record) return { ...base, state: entry.checking ? 'checking' : 'unknown' };
    if (record.result === 'pass') return { ...base, state: 'pass', checking: !!entry.checking };
    const rollback = rollbackOf(tool, record);
    return { ...base, state: 'fail', checking: !!entry.checking, error: record.error || 'the check failed', steps: record.steps || [], rollback, message: refusalMessage(label, record, rollback) };
  }

  function refusalMessage(label, record, rollback) {
    const version = record.version ? ` ${record.version}` : '';
    const back = rollbackSentence(rollback);
    return `${label}${version} does not work with this SynaBun: ${record.error || 'its check failed'}. SynaBun starts nothing new on it until it passes${back ? `. ${back}` : '.'}`;
  }

  /**
   * What a new start of `tool` is told: null (go ahead), or the refusal
   * `{ code: 'CLI_UPDATE_INCOMPATIBLE', tool, version, error, rollback, message }`. Only a finished, failed check of
   * the file that is installed now refuses.
   */
  function gate(tool) {
    if (!enabled || !tools[tool]) return null;
    const status = statusOf(tool);
    if (status.state !== 'fail') return null;
    return { code: 'CLI_UPDATE_INCOMPATIBLE', tool, label: status.label, version: status.version, error: status.error, rollback: status.rollback, message: status.message };
  }

  function rewatch(tool, found, identity) {
    const entry = of(tool);
    const watchedKey = `${fileOf(found) || ''}|${identity?.realpath || ''}`;
    if (entry.watchedKey === watchedKey) return;
    try { entry.watcher?.close(); } catch { /* closed */ }
    entry.watcher = null;
    entry.watchedKey = watchedKey;
    if (!fileOf(found)) return;
    try {
      entry.watcher = watch({ file: found.path || fileOf(found), realpath: identity?.realpath || null }, () => {
        // A burst of events (an updater writes many files): one look, a moment later.
        if (entry.lookTimer) return;
        entry.lookTimer = setTimer(() => { entry.lookTimer = null; look(tool, 'the folder changed'); }, 750);
      }, { log: (line) => log(`${tool}: ${line}`) });
    } catch { entry.watcher = null; }
  }

  /**
   * One cheap look at `tool`'s file. A file that is not the one last seen is checked in the background; the answer
   * is whether it changed. Never throws, never waits.
   */
  function look(tool, reason = 'look') {
    if (!enabled || !tools[tool]) return false;
    const entry = of(tool);
    const found = locate(tool);
    const file = fileOf(found);
    let identity = null;
    try { identity = file ? read(file) : null; } catch { identity = null; }
    const key = identityKey(identity);
    if (!file) {
      // Not installed (or a command line from Settings): nothing to check, nothing held back.
      if (entry.key !== null) { entry.key = null; rewatch(tool, null, null); }
      return false;
    }
    // Found, and unreadable right now (an update is replacing it, Windows has it locked): what was known stays.
    if (!key) { if (!entry.checking) schedule(tool, `${reason}: the file cannot be read right now`); return false; }
    rewatch(tool, found, identity);
    // The same file as last time, and checked, being checked, or waiting to be asked again after a check that could
    // not run (a look must not start a probe per start of the CLI while that wait lasts).
    if (entry.key === key && (currentRecord(tool, key) || entry.checking || entry.retryTimer)) {
      const record = currentRecord(tool, key);
      if (record?.result === 'fail' && isTimeoutFailure(record) && !entry.checking && now() - Date.parse(record.checkedAt || 0) > RECHECK_TIMEOUT_FAILURE_MS) schedule(tool, 'asking again after a check that timed out');
      return false;
    }
    const changed = entry.key !== undefined && entry.key !== key;
    entry.key = key;
    if (currentRecord(tool, key)) return changed; // checked before (an earlier run of SynaBun, a version put back)
    schedule(tool, changed ? `${reason}: the file changed` : `${reason}: not checked yet`);
    return changed;
  }

  function schedule(tool, reason) {
    const entry = of(tool);
    if (entry.checking) return entry.checking;
    const run = queue.then(() => check(tool, reason)).catch((error) => { log(`${tool}: the check stopped (${error?.message || error})`); return null; });
    queue = run.then(() => {}, () => {});
    entry.checking = run.finally(() => { if (entry.checking === tracked) entry.checking = null; });
    const tracked = entry.checking;
    return tracked;
  }

  function retryLater(tool, why) {
    const entry = of(tool);
    if (entry.retryTimer) return;
    const delay = RETRY_INCONCLUSIVE_MS[Math.min(entry.retry, RETRY_INCONCLUSIVE_MS.length - 1)];
    entry.retry += 1;
    log(`${tool}: ${why}; asked again in ${Math.round(delay / 1000)} s`);
    entry.retryTimer = setTimer(() => { entry.retryTimer = null; if (!of(tool).checking) schedule(tool, 'trying again'); }, delay);
  }

  async function check(tool, reason) {
    const entry = of(tool);
    const found = locate(tool);
    const file = fileOf(found);
    if (!file) { entry.key = null; return null; }
    // The file as it is once the updater is done with it.
    const settled = await settle(file);
    if (!settled.stable) { retryLater(tool, 'its file is still changing or cannot be read'); return null; }
    entry.key = settled.key;
    rewatch(tool, found, settled.identity);
    const previous = store.get(tool).current;
    log(`${tool}: checking ${settled.identity.realpath} (${reason})`);
    let outcome;
    try { outcome = await tools[tool].probe(locate(tool) || found); } catch (error) { outcome = { ok: false, inconclusive: true, error: String(error?.message || error), steps: [] }; }
    // Replaced again while it was checked: this answer is about a file that is gone.
    let after = null;
    try { after = identityKey(read(file)); } catch { after = null; }
    if (after !== settled.key) { retryLater(tool, 'its file changed again during the check'); return null; }
    if (!outcome || outcome.inconclusive) { retryLater(tool, `the check could not run (${outcome?.error || 'no answer'})`); return null; }
    entry.retry = 0;
    const record = {
      key: settled.key, path: found.path || file, realPath: settled.identity.realpath,
      version: outcome.version || found.version || null,
      result: outcome.ok ? 'pass' : 'fail',
      error: outcome.ok ? null : (outcome.error || 'the check failed'),
      steps: (outcome.steps || []).map((step) => ({ name: step.name, label: step.label, ok: step.ok, ms: step.ms, ...(step.detail ? { detail: step.detail } : {}) })),
      warnings: outcome.warnings || [],
      capabilities: outcome.capabilities || {},
      ...(outcome.api ? { api: outcome.api } : {}),
      installSource: found.installSource || 'unknown',
      checkedAt: new Date(now()).toISOString(),
    };
    store.record(tool, record);
    const changed = !previous || previous.key !== record.key || previous.result !== record.result;
    log(`${tool} ${record.version || ''}: ${record.result}${record.error ? ` (${record.error})` : ''}`);
    if (record.result === 'pass' && typeof tools[tool].heal === 'function') {
      try { await tools[tool].heal({ tool, record, previous, changed, reason }); } catch (error) { log(`${tool}: putting things right after the update failed (${error?.message || error})`); }
    }
    try { onVerdict({ tool, result: record.result, changed, record, previous, status: statusOf(tool) }); } catch { /* the listener's failure is its own */ }
    return record;
  }

  return {
    enabled,
    /** Read what earlier runs recorded, look at every CLI once, then keep looking (a minute apart, and on folder changes). */
    start({ initialDelayMs = 4000 } = {}) {
      if (!enabled || started) return;
      started = true;
      setTimer(() => { for (const tool of Object.keys(tools)) look(tool, 'start'); }, initialDelayMs);
      ticker = setRepeat(() => { for (const tool of Object.keys(tools)) look(tool, 'once a minute'); }, intervalMs);
    },
    stop() {
      if (ticker) clearRepeat(ticker);
      ticker = null;
      started = false;
      for (const entry of state.values()) {
        try { entry.watcher?.close(); } catch { /* closed */ }
        if (entry.retryTimer) clearTimer(entry.retryTimer);
        if (entry.lookTimer) clearTimer(entry.lookTimer);
        entry.watcher = null; entry.retryTimer = null; entry.lookTimer = null; entry.watchedKey = null;
      }
    },
    look,
    /** Before a start of `tool`: one stat (a changed file is checked in the background), then the refusal or null. */
    beforeSpawn(tool) { look(tool, 'before a start'); return gate(tool); },
    gate,
    /** Check `tool` now, whatever is on record (the owner's Re-check, the contract command). Resolves to its status. */
    async recheck(tool) {
      if (!enabled || !tools[tool]) return statusOf(tool);
      const entry = of(tool);
      if (entry.retryTimer) { clearTimer(entry.retryTimer); entry.retryTimer = null; }
      await (entry.checking || schedule(tool, 'asked for'));
      // A check that was already under way may have been of an earlier file: ask once more when nothing is on record.
      if (!currentRecord(tool) && !entry.checking && fileOf(locate(tool))) await schedule(tool, 'asked for');
      return statusOf(tool);
    },
    /** Whether this version takes an optional argument (`flag.exec.--ignore-rules`, `config.web_search`): true / false, or null when not known. */
    capability(tool, name) {
      const value = currentRecord(tool)?.capabilities?.[name];
      return typeof value === 'boolean' ? value : null;
    },
    status(tool = null) { return tool ? statusOf(tool) : Object.fromEntries(Object.keys(tools).map((key) => [key, statusOf(key)])); },
    /** Every check under way has finished (tests, shutdown). */
    async idle() { await queue; for (const entry of state.values()) if (entry.checking) await entry.checking; },
  };
}
