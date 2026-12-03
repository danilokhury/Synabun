// Run untrusted scans off the caller's thread. Cache failures and completed scans by their exact inputs.
import { createHash } from 'node:crypto';
import { serialize } from 'node:v8';
import { scanFailure, SCAN_ENGINE_VERSION, SCAN_POLICY } from './scan.js';
import { runOnWorker } from './worker-run.js';

const WORKER_URL = new URL('./scan-worker.js', import.meta.url);

// The slowest scan measured: 1.8 s for the largest real plugin part (8.7 MB of text), 1.5 s for a 2 MB file built
// to be slow, about 12 s for sixteen megabytes of such files. Sixty seconds is five times that on this computer.
export const SCAN_TASK_LIMITS = Object.freeze({ timeoutMs: 60_000, heapMb: 512, concurrent: 2, kept: 400 });

const kept = new Map();       // key → record (the last few hundred)
const running = new Map();    // key → promise of a scan under way off the thread
function keep(key, record) {
  if (kept.size >= SCAN_TASK_LIMITS.kept) kept.delete(kept.keys().next().value);
  kept.set(key, record);
  return record;
}
/** Forget every kept answer (tests). */
export function forgetScans() { kept.clear(); }

// What the scan reads of the head file's metadata, and nothing else of it: hooks and tool grants.
const metadataOf = (frontmatter) => (frontmatter && typeof frontmatter === 'object' ? { hooks: frontmatter.hooks, 'allowed-tools': frontmatter['allowed-tools'], tools: frontmatter.tools } : null);

/** The input as a worker can be given it, and the key its answer is kept under. Null when it cannot be told apart from another (then nothing is kept). */
function prepare(input) {
  const files = (input.files || []).map((f) => ({ path: String(f.path), bytes: f.bytes?.buffer instanceof SharedArrayBuffer ? Buffer.from(f.bytes) : f.bytes, executable: !!f.executable, ...(f.pluginPicture ? { pluginPicture: f.pluginPicture } : {}) }));
  const plain = { type: input.type, name: input.name, files, frontmatter: metadataOf(input.frontmatter), digest: input.digest, knownNames: [...(input.knownNames || [])], reservedNames: [...(input.reservedNames || [])], partOfPlugin: input.partOfPlugin === true };
  let key = null;
  try {
    const hash = createHash('sha256');
    hash.update(serialize([SCAN_ENGINE_VERSION, SCAN_POLICY, plain.type, plain.name, plain.digest, plain.knownNames, plain.reservedNames, plain.partOfPlugin, plain.frontmatter, files.length]));
    for (const f of files) {
      hash.update(serialize([f.path, f.executable, f.bytes.length, f.pluginPicture ?? null]));
      hash.update(f.bytes);
    }
    key = hash.digest('hex');
  } catch { key = null; }
  return { plain, key };
}
const failure = (input, error) => scanFailure({ type: input.type, name: input.name, digest: input.digest, error });

// ── Off the thread ──

let active = 0;
const waiting = [];
function slot() {
  if (active < SCAN_TASK_LIMITS.concurrent) { active++; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) next(); else active--;
}

/**
 * The scan of one artifact on a worker thread. Never rejects: a scan without an answer is an error record.
 * @param {object} input what lib/skills/scan.js scanArtifact takes
 * @param {{ timeoutMs?: number, heapMb?: number, spawnWorker?: (data: object) => Worker }} [o]
 * @returns {Promise<object>} the scan record (the caller's own copy)
 */
export function scanArtifactOffThread(input, { timeoutMs = SCAN_TASK_LIMITS.timeoutMs, heapMb = SCAN_TASK_LIMITS.heapMb, spawnWorker } = {}) {
  const { plain, key } = prepare(input);
  if (key && kept.has(key)) return Promise.resolve(structuredClone(kept.get(key)));
  if (key && running.has(key)) return running.get(key).then((record) => structuredClone(record));
  // Callers can reuse their buffers while this request waits for a worker slot.
  // Take ownership before yielding so the hash and the worker see identical input.
  let snapshot;
  try { snapshot = structuredClone(plain); }
  catch { return Promise.resolve(failure(input, 'scan_worker_failed')); }
  const work = slot().then(() => runOnWorker(WORKER_URL, { skillScan: 1, input: snapshot }, { timeoutMs, heapMb, ...(spawnWorker ? { spawnWorker } : {}) })).then(
    (m) => (m.ok && m.value?.digest === snapshot.digest && ['allowed', 'review', 'blocked'].includes(m.value?.gate) && Array.isArray(m.value?.findings) ? m.value : failure(snapshot, 'scan_worker_failed')),
    (err) => failure(snapshot, err?.kind === 'timeout' ? 'scan_timeout' : err?.kind === 'memory' ? 'scan_memory' : 'scan_worker_failed'),
  ).then((record) => remember(key, record)).finally(() => { release(); if (key) running.delete(key); });
  if (key) running.set(key, work);
  return work.then((record) => structuredClone(record));
}
const remember = (key, record) => (key ? keep(key, record) : record);
