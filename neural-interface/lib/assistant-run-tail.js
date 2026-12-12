// ═══════════════════════════════════════════
// SynaBun — Run transcripts on disk (agent_read after the run)
// ═══════════════════════════════════════════
//
// A dispatched run's transcript tail lived in its live state only: once the worker ended, or the server restarted,
// agent_read format "tail" had nothing, and format "text" had the first 20,000 characters of the last message with
// no way to read the rest. This keeps, per run, in <dataDir>/run-tails/:
//
//   <run>.tail.json   the last transcript lines (the dispatcher's ring, bounded by lines and characters), written
//                     at most once a second while the run works and once more when it ends
//   <run>.text.json   the whole text of the run's last turn (bounded), written when the turn ends
//
// Both are plain files beside the registry, written whole through a temporary file and a rename. They are read
// only when asked (agent_read), never at start. A crash can lose lines still waiting for disk.

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { basename, join } from 'node:path';

export const RUN_TAIL_LIMITS = Object.freeze({
  flushMs: 1000,
  // The last turn's text that is kept (a worker's report of several hundred thousand characters is still read whole, in pages).
  textChars: 1_000_000,
  // One answer of agent_read carries at most this much text; the rest is read with `offset`.
  pageChars: 20_000,
});

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
/** A run id as a file name: itself when it is a plain name, else its digest (a test's id may hold anything). */
export function runFileName(runId) {
  const id = String(runId || '');
  return SAFE_ID.test(id) && !id.includes('..') ? id : `x${createHash('sha256').update(id).digest('hex').slice(0, 40)}`;
}

/**
 * One page of a text.
 * Without `offset` the answer is the END of the text, at most `maxChars` (what agent_read always returned); `offset`
 * then says where that page starts, so the part before it can be asked for. With `offset` the page starts there and
 * `nextOffset` is where the following one starts (null at the end).
 * @returns {{ text: string, truncated: boolean, totalChars: number, offset: number, nextOffset: number|null }}
 */
export function pageText(value, { offset = null, maxChars = 4000 } = {}) {
  const text = String(value ?? '');
  const total = text.length;
  const cap = Math.max(1, Math.floor(Number(maxChars)) || 4000);
  if (offset === null || offset === undefined || offset === '') {
    const start = Math.max(0, total - cap);
    return { text: text.slice(start), truncated: start > 0, totalChars: total, offset: start, nextOffset: null };
  }
  const start = Math.max(0, Math.min(total, Math.floor(Number(offset)) || 0));
  const page = text.slice(start, start + cap);
  const end = start + page.length;
  return { text: page, truncated: end < total, totalChars: total, offset: start, nextOffset: end < total ? end : null };
}

/**
 * @param {object} options
 * @param {string} options.dir            <dataDir>/run-tails
 * @param {object} [options.limits]       overrides of RUN_TAIL_LIMITS
 * @param {typeof fs} [options.io] asynchronous filesystem (tests)
 * @param {(tag: string, detail: any) => void} [options.log]
 */
export function createRunTailStore({ dir, limits: limitOverrides = {}, io = fs, log = () => {} } = {}) {
  if (!dir) throw new Error('createRunTailStore requires dir');
  const limits = { ...RUN_TAIL_LIMITS, ...limitOverrides };
  const dirty = new Map(); // runId → () => string[] (the run's ring now)
  let timer = null;
  const pending = new Map(); // path → one writer and the latest immutable snapshot (null means remove)
  const sweeping = new Set();
  const tailPath = id => join(dir, runFileName(id) + '.tail.json');
  const textPath = id => join(dir, runFileName(id) + '.text.json');
  const temporary = path => path + '.' + randomUUID() + '.tmp';

  function report(error) {
    try { log('assistant:run-tail-error', error?.message || String(error)); } catch { /* nothing to tell */ }
  }

  // A slow rename may already be in the OS when the next snapshot arrives.
  // Serialize by destination, including deletes. Skip superseded writes still
  // in staging, and never retain a queue of old rings or million-character turns.
  async function drain(path, slot) {
    while (pending.get(path) === slot) {
      const value = slot.latest;
      let failed = false;
      try {
        if (value === null) await io.rm(path, { force: true });
        else {
          await io.mkdir(dir, { recursive: true });
          if (pending.get(path) !== slot || slot.latest !== value) continue;
          slot.tmp = temporary(path);
          await io.writeFile(slot.tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
          if (pending.get(path) !== slot || slot.latest !== value) continue;
          await io.rename(slot.tmp, path);
          slot.tmp = null;
        }
        if (slot.latest === value && pending.get(path) === slot) pending.delete(path);
      } catch (error) {
        failed = true;
        if (pending.get(path) === slot) report(error);
      } finally {
        if (slot.tmp) {
          try { await io.rm(slot.tmp, { force: true }); } catch { /* next sweep */ }
          slot.tmp = null;
        }
      }
      // Check again after cleanup: another save may have arrived while rm was pending.
      if (failed && slot.latest === value) break;
    }
    slot.running = null;
  }

  function enqueue(path, value) {
    for (const touched of sweeping) touched.add(path);
    const slot = pending.get(path) || {};
    pending.set(path, slot);
    slot.latest = value;
    return slot.running ??= drain(path, slot);
  }

  function readWhole(path) {
    if (pending.has(path)) return pending.get(path).latest;
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
  }

  function touch(runId, lines) {
    if (!runId || typeof lines !== 'function') return;
    dirty.set(String(runId), lines);
    for (const touched of sweeping) touched.add(tailPath(runId));
    if (timer) return;
    timer = setTimeout(() => { timer = null; flushDirty(); }, limits.flushMs);
    timer.unref?.();
  }

  function snapshot(id, lines) {
    return { runId: id, updatedAt: new Date().toISOString(), lines: lines.slice() };
  }
  function take(id, lines) {
    const read = dirty.get(id);
    dirty.delete(id);
    if (!dirty.size && timer) { clearTimeout(timer); timer = null; }
    try { return Array.isArray(lines) ? lines : read?.(); }
    catch (error) { report(error); return null; }
  }
  function flushDirty() {
    if (timer) { clearTimeout(timer); timer = null; }
    for (const id of dirty.keys()) {
      const lines = take(id);
      if (Array.isArray(lines)) enqueue(tailPath(id), snapshot(id, lines));
    }
  }
  /** A final flush also waits for the turn text already handed to saveText. */
  function flush(runId, lines = null) {
    const id = String(runId || '');
    const value = take(id, lines);
    if (Array.isArray(value)) enqueue(tailPath(id), snapshot(id, value));
    return Promise.all([tailPath(id), textPath(id)].map(path => {
      const slot = pending.get(path);
      if (slot) return slot.running ?? enqueue(path, slot.latest);
    }));
  }
  async function flushAll() {
    // Retry each failed snapshot once per drain, including failures of work
    // already in flight. A persistent error must not spin or hide the latest data.
    const retried = new Set();
    do {
      flushDirty();
      const work = [];
      for (const [path, slot] of pending) {
        if (slot.running) work.push(slot.running);
        else if (!retried.has(path)) {
          retried.add(path);
          work.push(enqueue(path, slot.latest));
        }
      }
      if (!work.length) break;
      await Promise.all(work);
    } while (dirty.size || pending.size);
  }
  function readTail(runId) {
    // A resume can ask for the previous ring before its debounce or rename finishes.
    let lines;
    try { lines = dirty.get(String(runId))?.(); } catch (error) { report(error); }
    if (!Array.isArray(lines)) lines = readWhole(tailPath(runId))?.lines;
    return Array.isArray(lines) ? lines.filter(line => typeof line === 'string') : [];
  }
  function saveText(runId, { turn = null, text = '' } = {}) {
    const whole = String(text ?? '');
    return enqueue(textPath(runId), {
      runId: String(runId), turn: Number.isFinite(Number(turn)) ? Number(turn) : null, updatedAt: new Date().toISOString(),
      chars: whole.length, cut: whole.length > limits.textChars, text: whole.slice(0, limits.textChars),
    });
  }
  function readText(runId) {
    const row = readWhole(textPath(runId));
    return row && typeof row.text === 'string' ? { turn: row.turn ?? null, text: row.text, chars: Number(row.chars) || row.text.length, cut: row.cut === true } : null;
  }
  function remove(runId) {
    dirty.delete(String(runId || ''));
    return Promise.all([tailPath(runId), textPath(runId)].map(path => enqueue(path, null)));
  }

  /** Startup cleanup never unlinks a live staging file or a run created during the scan. */
  async function sweep(keep) {
    const names = new Set([...keep].map(runFileName));
    const touched = new Set();
    sweeping.add(touched);
    try {
      for (const id of dirty.keys()) if (!names.has(runFileName(id))) dirty.delete(id);
      const paths = new Set(pending.keys());
      try { for (const file of await io.readdir(dir)) paths.add(join(dir, file)); } catch { /* no files yet */ }
      let removed = 0;
      for (const path of paths) {
        const match = /^(.+)\.(tail|text)\.json$/.exec(basename(path));
        if (match && !touched.has(path) && !names.has(match[1])) {
          await enqueue(path, null);
          removed++;
        } else if (path.endsWith('.tmp') && ![...pending.values()].some(slot => slot.tmp === path)) {
          try { await io.rm(path); removed++; } catch { /* gone or in use */ }
        }
      }
      return removed;
    } finally { sweeping.delete(touched); }
  }

  // process.on('exit') cannot await. Only that last resort uses synchronous I/O.
  // Unlink the older staging name before publishing so an outstanding rename
  // either already won or has no source left with which to replace the final file.
  function flushOnExit() {
    if (timer) { clearTimeout(timer); timer = null; }
    const last = new Map([...pending].map(([path, slot]) => [path, slot.latest]));
    for (const id of dirty.keys()) {
      const lines = take(id);
      if (Array.isArray(lines)) last.set(tailPath(id), snapshot(id, lines));
    }
    for (const [path, value] of last) {
      const tmp = temporary(path);
      const staged = pending.get(path)?.tmp;
      if (staged) { try { rmSync(staged, { force: true }); } catch { /* in use */ } }
      try {
        if (value === null) rmSync(path, { force: true });
        else {
          mkdirSync(dir, { recursive: true });
          writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
          renameSync(tmp, path);
        }
        pending.delete(path);
      } catch (error) {
        report(error);
        try { rmSync(tmp, { force: true }); } catch { /* next sweep */ }
      }
    }
  }
  return { dir, limits, touch, flush, flushAll, readTail, saveText, readText, remove, sweep, close: flushAll, flushOnExit };
}
