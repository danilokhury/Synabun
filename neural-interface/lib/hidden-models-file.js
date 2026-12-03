// ═══════════════════════════════════════════
// SynaBun — hidden-models files: how they are replaced, and who changed them
// ═══════════════════════════════════════════
//
// What the two stores of switched-off models share (lib/assistant-hidden-models.js for Claude Code,
// Codex and Antigravity; lib/opencode-hidden-models.js for OpenCode):
//
//   hiddenModelsLockPath  where the OS-held mutex of a store's file is
//   fileStamp             which file is there, by stat alone, with "not there" told apart from "could not look"
//   replaceFileAtomic     the new document takes the old one's place in one rename, on Windows too
//   saveLastGood /        a copy of the last document SynaBun saved (<file>.bak), read only while the file
//   readLastGood          itself does not parse and this process holds no earlier reading of it
//   createHiddenModelsAudit
//                         the record of every change of a list: when, which store and provider, the ids
//                         added and removed, and who asked (DATA_HOME/data/hidden-models-changes.jsonl)
//
// A model is switched off or on only by the owner. The record is there so that a model found off without
// anybody remembering the click names what did it.

import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** What a rename over a file somebody else holds open answers on Windows (an antivirus, an indexer, a sync tool). */
export const RENAME_RETRY_CODES = Object.freeze(['EPERM', 'EBUSY', 'EACCES']);
/** The waits between two tries of that rename (ms): about 1.3 s in all, then the error stands. */
export const RENAME_RETRY_WAITS_MS = Object.freeze([10, 20, 40, 80, 160, 320, 640]);

/** The record's size at which it is rotated (one earlier file is kept beside it). */
export const AUDIT_MAX_BYTES = 512 * 1024;
/**
 * The most ids one entry of the record holds: as many as a list can (MAX_HIDDEN_MODELS of the stores), so the
 * record keeps every id of a change, an "Enable all" of a whole provider included. Only the log line is short
 * (AUDIT_LOG_IDS).
 */
export const AUDIT_MAX_IDS = 5000;
/** How many ids the log line of a change names; the record itself keeps them all. */
export const AUDIT_LOG_IDS = 8;

/**
 * The mutex that goes with a hidden-models file: <data home>/runtime/<name>.mutex
 * for <data home>/data/<name>.json, outside data/ so no backup or restore ever
 * opens it (see lib/rulesets/lock.js on why nothing may), and beside the file
 * for any other layout.
 */
export function hiddenModelsLockPath(file) {
  const dir = dirname(file);
  const name = `${basename(file).replace(/\.json$/i, '')}.mutex`;
  return basename(dir) === 'data' ? join(dirname(dir), 'runtime', name) : join(dir, name);
}

/** Where the copy of the last saved document is kept. */
export function lastGoodPath(file) { return `${file}.bak`; }

let _waitCell = null;
/** Stand still for `ms` (the stores are synchronous). */
export function sleepSync(ms) {
  const wait = Math.max(0, Math.floor(Number(ms) || 0));
  if (!wait) return;
  try {
    _waitCell ||= new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(_waitCell, 0, 0, wait);
  } catch {
    const until = Date.now() + wait;
    while (Date.now() < until) { /* no shared memory here: spin */ }
  }
}

/**
 * Which file is at `path`, by stat alone: { state: 'present', stamp } (an atomic save is a new inode even
 * inside one clock tick), { state: 'absent' } when there is none, { state: 'unknown', code } when the look
 * itself failed (a locked folder, a file being replaced on Windows): that says nothing about the file.
 */
export function fileStamp(path, io = { statSync }) {
  try {
    const info = io.statSync(path);
    return { state: 'present', stamp: `${info.mtimeMs}:${info.size}:${info.ino}` };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { state: 'absent', stamp: '' };
    return { state: 'unknown', stamp: null, code: error?.code || 'stat' };
  }
}

/** Push a file's bytes to the disk before it takes another's place (a rename of unwritten data can leave an empty file after a power cut). */
function flushFile(path) {
  let fd = null;
  try { fd = openSync(path, 'r+'); fsyncSync(fd); } catch { /* a file system without it: the rename still is atomic */ }
  finally { if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } } }
}

/**
 * `tmp` takes `path`'s place in one rename. On Windows a rename over a file another program holds open is
 * refused for a moment: it is tried again (RENAME_RETRY_WAITS_MS), and an error that stays is thrown with the
 * old file untouched. `io` = { renameSync } (the stores' seam for tests); `sleep` likewise.
 */
export function replaceFileAtomic(tmp, path, { io = { renameSync }, sleep = sleepSync, waits = RENAME_RETRY_WAITS_MS, flush = true } = {}) {
  if (flush) flushFile(tmp);
  for (let attempt = 0; ; attempt += 1) {
    try { io.renameSync(tmp, path); return { attempts: attempt + 1 }; }
    catch (error) {
      if (!RENAME_RETRY_CODES.includes(error?.code) || attempt >= waits.length) throw error;
      sleep(waits[attempt]);
    }
  }
}

/** Keep `text` (the document just saved) as the last good copy. Never throws: the copy is a help, not the store. */
export function saveLastGood(file, text) {
  const target = lastGoodPath(file);
  // Not ".tmp": the stores' own working files are, and nothing of theirs is to be mistaken for this one.
  const working = `${target}.${process.pid}.new`;
  try {
    writeFileSync(working, text, 'utf8');
    replaceFileAtomic(working, target, { flush: false, waits: [10, 40] });
    return true;
  } catch {
    try { rmSync(working, { force: true }); } catch { /* nothing left */ }
    return false;
  }
}

/** The last good copy's text, or null when there is none that can be read. */
export function readLastGood(file) {
  try { return readFileSync(lastGoodPath(file), 'utf8'); } catch { return null; }
}

// ── who changed a list ───────────────────────────────────────────────────────

const text = (value, max = 80) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/**
 * What a request says about itself, for the record: the page's own word for what was clicked (`source`,
 * letters, digits and ":-_." only), the Origin it came from, and whether it carried an agent's header. Nothing
 * here is trusted for a decision: it only names the caller afterwards.
 */
export function describeHiddenModelsCaller(req, { via = null } = {}) {
  const headers = req?.headers || {};
  const said = text(req?.body?.source, 60);
  const source = said && /^[a-z0-9:_.-]+$/i.test(said) ? said.toLowerCase() : null;
  let origin = null;
  try { origin = headers.origin ? new URL(String(headers.origin)).host : null; } catch { origin = null; }
  const agent = ['x-synabun-role', 'x-synabun-terminal', 'x-synabun-brain-token', 'x-synabun-run'].some((name) => headers[name] !== undefined);
  return { via: text(via, 60), source, origin: text(origin, 120), host: text(String(headers.host || ''), 120), agent, ui: headers['x-synabun-ui'] !== undefined };
}

/**
 * The record of changes. `record(entry)` appends one line and never throws:
 *   { at, store: 'assistant' | 'opencode', provider, reason, added: [ids], removed: [ids], addedCount, removedCount,
 *     total, version, caller: { via, source, origin, host, agent, ui } | null, note? }
 * `note(entry)` appends a line that is not a change of a list (a file that could not be read, a row that went
 * off because of what an alias names). `recent(limit)` reads the newest lines back, newest first.
 * `file` null: nothing is written, the entries still reach `log`.
 */
export function createHiddenModelsAudit({ file = null, now = Date.now, log = () => {}, maxBytes = AUDIT_MAX_BYTES } = {}) {
  const ids = (list) => (Array.isArray(list) ? list.map(String) : []);
  function append(entry) {
    const line = `${JSON.stringify(entry)}\n`;
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      try {
        if (statSync(file).size + line.length > maxBytes) renameSync(file, `${file}.1`);
      } catch { /* no record yet, or it could not be rotated: it is appended to as it is */ }
      appendFileSync(file, line, 'utf8');
    } catch (error) { try { log('hidden-models:audit-unwritten', error?.message || String(error)); } catch { /* nothing to say it to */ } }
  }
  function summary(entry) {
    const part = (label, list, count) => (count ? `${label} ${count}: ${list.slice(0, AUDIT_LOG_IDS).join(', ')}${count > AUDIT_LOG_IDS ? ', …' : ''}` : '');
    const who = entry.caller ? [entry.caller.source, entry.caller.via, entry.caller.origin, entry.caller.agent ? 'agent header' : ''].filter(Boolean).join(' · ') : '';
    return [`${entry.store}/${entry.provider || '-'}`, entry.reason || 'change', part('off', entry.added || [], entry.addedCount || 0), part('on', entry.removed || [], entry.removedCount || 0), who, entry.note || '']
      .filter(Boolean).join(' | ');
  }
  function record({ store, provider = null, reason = null, added = [], removed = [], total = null, version = null, caller = null, note = null } = {}) {
    try {
      const off = ids(added);
      const on = ids(removed);
      const entry = {
        at: new Date(now()).toISOString(), store: text(store, 20) || 'assistant', provider: text(provider, 40), reason: text(reason, 60) || 'user',
        added: off.slice(0, AUDIT_MAX_IDS), removed: on.slice(0, AUDIT_MAX_IDS), addedCount: off.length, removedCount: on.length,
        total: Number.isFinite(Number(total)) ? Number(total) : null, version: Number.isFinite(Number(version)) ? Number(version) : null,
        caller: caller && typeof caller === 'object' ? caller : null,
        ...(text(note, 300) ? { note: text(note, 300) } : {}),
      };
      append(entry);
      try { log('hidden-models:changed', summary(entry)); } catch { /* the line is in the file */ }
      return entry;
    } catch { return null; }
  }
  function note({ store = 'assistant', provider = null, reason, detail = null, rows = [] } = {}) {
    try {
      const entry = { at: new Date(now()).toISOString(), store: text(store, 20), provider: text(provider, 40), reason: text(reason, 60) || 'note', note: text(detail, 600), rows: (Array.isArray(rows) ? rows : []).slice(0, AUDIT_MAX_IDS), kind: 'note' };
      append(entry);
      try { log(`hidden-models:${entry.reason}`, `${entry.store}/${entry.provider || '-'} | ${entry.note || ''}${entry.rows.length ? ` | ${entry.rows.slice(0, AUDIT_LOG_IDS).map((r) => (typeof r === 'string' ? r : `${r.id}${r.by ? ` (by ${r.by})` : ''}`)).join(', ')}${entry.rows.length > AUDIT_LOG_IDS ? ', …' : ''}` : ''}`); } catch { /* the line is in the file */ }
      return entry;
    } catch { return null; }
  }
  function recent(limit = 100) {
    if (!file) return [];
    const max = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 100)));
    const out = [];
    for (const path of [file, `${file}.1`]) {
      if (out.length >= max) break;
      let raw = '';
      try { raw = readFileSync(path, 'utf8'); } catch { continue; }
      const lines = raw.split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0 && out.length < max; i -= 1) {
        try { out.push(JSON.parse(lines[i])); } catch { /* a line cut short by a stop */ }
      }
    }
    return out;
  }
  return { record, note, recent, file };
}
