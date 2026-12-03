// ── Discover: one Antigravity plugin archive, read off the server's thread ──
// Reading a plugin archive means inflating every file of it, scanning every line and, before an install, writing
// several hundred files. For the largest real plugins (766 files, 13 MB) that is over a second of one thread; on the
// server's own thread every terminal, socket and request would wait for it. So it runs on a worker thread
// (lib/skills/discover-antigravity-worker.js), which is given the path of the archive SynaBun kept and answers what
// it found. `SYNABUN_DISCOVER_ANTIGRAVITY_WORKER=off` runs the same task in place (a switch for a problem, not a
// setting).
//
// The worker's file is read from disk at every task: a change to what it is given or answers must keep working
// with a server that started before the change.

import { readFileSync, statSync } from 'node:fs';
import { examineArchive, stageArchive, ANTIGRAVITY_LIMITS } from './discover-antigravity.js';
import { runOnWorker } from './worker-run.js';

const WORKER_URL = new URL('./discover-antigravity-worker.js', import.meta.url);
const HEAP_MB = 768;
const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

/**
 * The task itself, wherever it runs.
 * @param {object} task
 * @param {string} task.archivePath the archive SynaBun kept (it is checked against `sha256` again here)
 * @param {string} task.sha256 the pin @param {string} task.name the plugin's name in the marketplace
 * @param {boolean} [task.examine] answer what the plugin holds, would run, and the scan of its files
 * @param {string[]} [task.shippedNames] the skills SynaBun ships (a bundled skill must not pass for one)
 * @param {string|null} [task.stageDir] write the archive out as this new folder
 * @param {number} [task.logoBytes] also answer the bytes of the plugin's own logo, when it is no larger than this
 * @returns {{ examined?: object, staged?: { dir: string, files: number }, logo?: Uint8Array }}
 */
export function runArchiveTaskInPlace(task) {
  let size;
  try { size = statSync(task.archivePath).size; } catch { throw fail(404, 'archive_missing', 'The kept archive is gone.'); }
  if (size > ANTIGRAVITY_LIMITS.archiveBytes) throw fail(413, 'source_limit', 'The archive is larger than its limit.');
  const bytes = readFileSync(task.archivePath);
  const out = {};
  if (task.examine) {
    const { logo, ...examined } = examineArchive(bytes, { sha256: task.sha256, name: task.name, shippedNames: task.shippedNames || [], logoBytes: task.logoBytes || 0 });
    out.examined = examined;
    if (logo) out.logo = logo;
  }
  if (task.stageDir) out.staged = stageArchive(bytes, { sha256: task.sha256, name: task.name, dir: task.stageDir });
  return out;
}

/**
 * The same task on a worker thread (or in place when the switch says so). Whatever becomes of the worker (it
 * fails, runs out of memory, does not come back in time) the caller gets a failure that says its kind.
 * @param {object} task see runArchiveTaskInPlace
 * @param {{ timeoutMs?: number, spawnWorker?: (data: object) => Worker, env?: Record<string, string|undefined> }} [o]
 */
export function runArchiveTask(task, { timeoutMs = ANTIGRAVITY_LIMITS.examineTimeoutMs, spawnWorker, env = process.env } = {}) {
  if (env.SYNABUN_DISCOVER_ANTIGRAVITY_WORKER === 'off') {
    return new Promise((resolve, reject) => { try { resolve(runArchiveTaskInPlace(task)); } catch (err) { reject(err); } });
  }
  // The worker, its deadline and its memory limit are lib/skills/worker-run.js (skill scans use the same); what
  // each way of having no answer means for an archive is said here.
  return runOnWorker(WORKER_URL, { antigravityArchive: 1, task }, { timeoutMs, heapMb: HEAP_MB, ...(spawnWorker ? { spawnWorker } : {}) }).then((m) => {
    if (m.ok) return m.value;
    throw Object.assign(new Error(String(m.error?.message || 'The archive could not be read.').slice(0, 2000)), { ...m.error });
  }, (err) => {
    if (err?.kind === 'timeout') throw fail(504, 'source_unavailable', `The archive was not read within ${Math.round(timeoutMs / 1000)} s.`);
    if (err?.kind === 'memory') throw fail(413, 'source_limit', 'The archive is more than this computer can read at once.');
    if (err?.kind === 'exit') throw fail(502, 'source_unavailable', 'Reading the archive ended before it answered.');
    throw fail(502, 'source_unavailable', `The archive could not be read in the background: ${String(err?.message || err).slice(0, 200)}`);
  });
}
