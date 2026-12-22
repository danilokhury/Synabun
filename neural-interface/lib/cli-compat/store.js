// ═══════════════════════════════════════════
// SynaBun — what each version of a CLI did in SynaBun's check (docs/cli-update-resilience.md)
// ═══════════════════════════════════════════
// One small file, DATA_HOME/data/cli-compat.json:
//
//   { version: 1, tools: { codex: { current, lastGood, history }, opencode: { … } } }
//
//   current    the check of the file that is installed now: { key, path, realPath, version, result: 'pass' | 'fail',
//              error, steps, warnings, capabilities, installSource, checkedAt }
//   lastGood   the newest check that passed (what a failed update is rolled back to)
//   history    the last few checks, newest last
//
// Read once and kept in memory; written whole, to a temporary file renamed into place (retried when Windows has the
// file busy). A file that cannot be read is an empty record, never an error: the next check writes a new one.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FILE_VERSION = 1;
const HISTORY = 12;
const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

function emptyTool() { return { current: null, lastGood: null, history: [] }; }

export function createCompatStore({ file = null, fs = { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync }, log = () => {} } = {}) {
  let state = null;

  function load() {
    if (state) return state;
    state = { version: FILE_VERSION, tools: {} };
    if (!file) return state;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed?.version === FILE_VERSION && parsed.tools && typeof parsed.tools === 'object') {
        for (const [tool, row] of Object.entries(parsed.tools)) {
          if (!row || typeof row !== 'object') continue;
          state.tools[tool] = {
            current: row.current && typeof row.current === 'object' ? row.current : null,
            lastGood: row.lastGood && typeof row.lastGood === 'object' ? row.lastGood : null,
            history: Array.isArray(row.history) ? row.history.slice(-HISTORY) : [],
          };
        }
      }
    } catch { /* no file yet, or one that cannot be read: an empty record */ }
    return state;
  }

  function save() {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(dirname(file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(tmp, file); break; } catch (error) {
          if (attempt >= 4 || !RETRY_CODES.has(error?.code)) throw error;
        }
      }
    } catch (error) {
      log(`cli-compat.json could not be saved (${error?.code || error?.message || error})`);
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ }
    }
  }

  return {
    file,
    /** The record of one CLI: { current, lastGood, history } (never null). */
    get(tool) { return load().tools[tool] || emptyTool(); },
    all() { return { ...load().tools }; },
    /** Keep a finished check. A pass becomes `lastGood`; a failure leaves `lastGood` as it was. */
    record(tool, entry) {
      const tools = load().tools;
      const row = tools[tool] || emptyTool();
      row.current = entry;
      if (entry.result === 'pass') row.lastGood = { key: entry.key, version: entry.version || null, realPath: entry.realPath || null, installSource: entry.installSource || null, checkedAt: entry.checkedAt };
      row.history = [...row.history, { key: entry.key, version: entry.version || null, result: entry.result, error: entry.error || null, checkedAt: entry.checkedAt }].slice(-HISTORY);
      tools[tool] = row;
      save();
      return row;
    },
  };
}
