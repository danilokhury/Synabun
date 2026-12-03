// ── Discover: reading one Antigravity plugin archive, off the server's thread ──
// Started by lib/skills/discover-antigravity-task.js (which says why). It reads the archive SynaBun kept, checks it
// against its pin again, and does what was asked: examine it (inventory, what it would run, the scan) and / or
// write it out as a folder for agy to read. Nothing of the archive is run here or anywhere.
//
// This file is read from disk each time a task starts; what it is given (`workerData`) and what it posts must stay
// readable by a server that started before a change to it.

import { parentPort, workerData } from 'node:worker_threads';
import { runArchiveTaskInPlace } from './discover-antigravity-task.js';

const plain = (err) => ({
  message: String(err?.message || err || 'failed').slice(0, 2000),
  ...(typeof err?.code === 'string' ? { code: err.code } : {}),
  ...(Number.isInteger(err?.status) ? { status: err.status } : {}),
  ...(typeof err?.expected === 'string' ? { expected: err.expected } : {}),
  ...(typeof err?.actual === 'string' ? { actual: err.actual } : {}),
  ...(typeof err?.entry === 'string' ? { entry: err.entry } : {}),
  ...(typeof err?.manifestName === 'string' ? { manifestName: err.manifestName } : {}),
});

if (parentPort && workerData?.antigravityArchive) {
  try { parentPort.postMessage({ t: 'done', ok: true, value: runArchiveTaskInPlace(workerData.task) }); }
  catch (err) { parentPort.postMessage({ t: 'done', ok: false, error: plain(err) }); }
}
