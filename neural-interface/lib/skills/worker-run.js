// ── One task on a worker thread, with a deadline and a memory limit ──
// What reads untrusted files (a plugin archive, the files of a skill being scanned) does not run on the server's
// own thread: every terminal, socket and request would wait for it, and a crafted input could hold them for as
// long as it liked. `runOnWorker` starts a worker for one task and answers with what it posted, or with why there
// is no answer. Whatever becomes of the worker (it fails, runs out of memory, does not come back in time) it is
// ended, and the caller is told which of those it was: it decides what that means for its own task.
//
// A worker file posts exactly one message of the form { t: 'done', … } when it is finished.

import { Worker } from 'node:worker_threads';

/** Why a task has no answer. `kind`: spawn | timeout | memory | error | exit. */
export class WorkerRunError extends Error {
  constructor(kind, message) { super(message); this.name = 'WorkerRunError'; this.kind = kind; }
}

/**
 * @param {URL|string} url the worker's file
 * @param {object} data its workerData
 * @param {{ timeoutMs: number, heapMb: number, spawnWorker?: (data: object) => Worker }} o `spawnWorker` replaces
 *   the worker (tests)
 * @returns {Promise<object>} the { t: 'done', … } message
 */
export function runOnWorker(url, data, { timeoutMs, heapMb, spawnWorker = (workerData) => new Worker(url, { workerData, resourceLimits: { maxOldGenerationSizeMb: heapMb } }) }) {
  return new Promise((resolve, reject) => {
    let worker;
    try { worker = spawnWorker(data); }
    catch (err) { reject(new WorkerRunError('spawn', String(err?.message || err).slice(0, 200))); return; }
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      Promise.resolve(worker.terminate()).catch(() => {}).then(() => fn(value));
    };
    const deadline = setTimeout(() => settle(reject, new WorkerRunError('timeout', `no answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    deadline.unref?.();
    worker.on('message', (m) => { if (m && typeof m === 'object' && m.t === 'done') settle(resolve, m); });
    worker.on('error', (err) => settle(reject, new WorkerRunError(err?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'error', String(err?.message || err).slice(0, 200))));
    worker.on('exit', () => settle(reject, new WorkerRunError('exit', 'the worker ended before it answered')));
  });
}
