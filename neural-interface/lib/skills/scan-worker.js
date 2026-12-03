// ── The scan of a skill, on a worker thread ──
// One scan per worker. Only the parent receives its answer.
import { parentPort, workerData } from 'node:worker_threads';
import { scanArtifact, scanFailure } from './scan.js';

// Bytes cross to a worker as plain Uint8Arrays: the scan reads them as Buffers (over the same memory).
function scan(input) {
  const files = (input.files || []).map((f) => ({ ...f, bytes: Buffer.from(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength) }));
  return scanArtifact({ ...input, files });
}
const answer = (input) => {
  try { return { t: 'done', ok: true, value: scan(input) }; }
  catch { return { t: 'done', ok: true, value: scanFailure({ type: input?.type, name: input?.name, digest: input?.digest, error: 'scan_worker_failed' }) }; }
};

if (parentPort && workerData?.skillScan) parentPort.postMessage(answer(workerData.input));
