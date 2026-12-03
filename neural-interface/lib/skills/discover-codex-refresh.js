// ── Discover: a refresh of the Codex plugin catalog, off the server's thread ──
// A signed-in Codex answers `plugin/list` with its whole remote catalog in one line: 39.4 MB on 2026-12-02. Reading
// that line as JSON, turning 14,000 plugins into items and writing them takes most of a second of one thread; on the
// server's own thread every terminal, socket and request would wait for it. So the conversation of a refresh runs
// on a worker thread (lib/skills/discover-codex-worker.js): the line is parsed there, the catalog is written there
// (lib/skills/discover-codex-store.js), and what comes back is a small summary.
//
// The process is not the worker's. The app-server is started here, with the spawn the caller hands in (server.js's
// own, which a disposable copy of the server guards), and ended here: its input closed, a signal, a kill when it
// has not left. The worker only speaks through it: what the process writes is passed on as it arrives, what the
// worker wants to say is written to the process. Whatever happens to the worker (it ends, it fails, it runs out of
// memory, it does not answer in time) the process is ended and the caller gets a failure that says its kind.
//
// The worker is loaded from disk at every refresh. A change to what it is given or to what it answers must keep
// working with a server that started before the change (lib/ is read at start; a worker's file whenever it runs).

import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { CodexAppServerError, CODEX_ONESHOT_CODES, CODEX_ONESHOT_LIMITS } from '../codex-app-server-oneshot.js';

const WORKER_URL = new URL('./discover-codex-worker.js', import.meta.url);
export const CODEX_REFRESH_LIMITS = Object.freeze({
  heapMb: 3072,        // the worker's own memory: a 192 MB line and what it parses to
  graceMs: 15_000,     // past the conversation's own time limit, before the worker is ended from outside
  endGraceMs: CODEX_ONESHOT_LIMITS.endGraceMs,
});

/** A failure the worker reported, as the error it was. */
function failureOf(e) {
  const code = typeof e?.code === 'string' ? e.code : null;
  const message = String(e?.message || 'The refresh of the Codex catalog failed.').slice(0, 2000);
  if (code && CODEX_ONESHOT_CODES.includes(code)) {
    return new CodexAppServerError(code, message, { ...(e.method ? { method: e.method } : {}), ...(Number.isInteger(e.rpcCode) ? { rpcCode: e.rpcCode } : {}), ...(e.rpcMessage ? { rpcMessage: String(e.rpcMessage).slice(0, 500) } : {}), ...(e.stderr ? { stderr: String(e.stderr).slice(0, 800) } : {}) });
  }
  return Object.assign(new Error(message), { ...(code ? { code } : {}), ...(Number.isInteger(e?.status) ? { status: e.status } : {}) });
}

/**
 * One refresh on a worker thread.
 * @param {object} o
 * @param {object} o.spec how the app-server is started: `{ command, args, env, cwd, shell, apiKey, spawnImpl }`
 * @param {object} o.session the conversation's limits and names: `{ timeoutMs, maxBytes, clientName, clientTitle }`
 * @param {object} o.limits CODEX_PLUGIN_LIMITS as the source uses them
 * @param {object} o.build what writeCodexCatalog is given (source, storeDir, artDir, roots, limit, previousLocalArt)
 * @param {(data: object) => Worker} [o.spawnWorker]
 * @returns {Promise<object>} writeCodexCatalog's summary
 */
export function runCodexCatalogWorker({ spec, session = {}, limits = {}, build, spawnWorker = (data) => new Worker(WORKER_URL, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: CODEX_REFRESH_LIMITS.heapMb } }) }) {
  return new Promise((resolve, reject) => {
    if (!spec || typeof spec.command !== 'string' || !spec.command) { reject(new CodexAppServerError('codex_not_installed', 'Codex is not installed on this computer.')); return; }
    const timeoutMs = Number.isFinite(session.timeoutMs) ? session.timeoutMs : CODEX_ONESHOT_LIMITS.timeoutMs;
    const maxBytes = Number.isFinite(session.maxBytes) ? session.maxBytes : CODEX_ONESHOT_LIMITS.maxBytes;
    let worker;
    try {
      worker = spawnWorker({
        codexCatalog: 1,
        session: { timeoutMs, maxBytes, ...(session.requestTimeoutMs ? { requestTimeoutMs: session.requestTimeoutMs } : {}), clientName: session.clientName, clientTitle: session.clientTitle, apiKey: typeof spec.apiKey === 'string' && spec.apiKey ? spec.apiKey : null, shell: spec.shell === true },
        limits, build,
      });
    } catch (err) { reject(Object.assign(new Error(`The catalog could not be read in the background: ${String(err?.message || err).slice(0, 200)}`), { code: 'source_unavailable', status: 502 })); return; }

    let child = null;
    let childGone = true;
    let settled = false;
    let relayed = 0;
    let killTimer = null;
    const post = (message) => { try { worker.postMessage(message); } catch { /* the worker is gone */ } };

    /** End the process: its input closed, a signal, then a kill when it has not left. */
    function endChild() {
      if (!child) return;
      try { child.stdin?.end?.(); } catch { /* closed */ }
      if (childGone) return;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      if (!killTimer) {
        killTimer = setTimeout(() => { if (!childGone) { try { child.kill('SIGKILL'); } catch { /* gone */ } } }, CODEX_REFRESH_LIMITS.endGraceMs);
        killTimer.unref?.();
      }
    }
    function settle(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      endChild();
      Promise.resolve(worker.terminate()).catch(() => {}).then(() => fn(value));
    }

    // The conversation has its own time limit, in the worker. This one is for a worker that does not come back.
    const deadline = setTimeout(() => settle(reject, new CodexAppServerError('codex_timeout', `Codex did not answer within ${Math.round(timeoutMs / 1000)} s.`, { method: 'plugin/list' })), timeoutMs + CODEX_REFRESH_LIMITS.graceMs);
    deadline.unref?.();

    function start() {
      if (child || settled) return;
      try {
        child = (spec.spawnImpl || spawn)(spec.command, Array.isArray(spec.args) ? spec.args : ['app-server'], { cwd: spec.cwd, env: spec.env || process.env, stdio: ['pipe', 'pipe', 'pipe'], shell: spec.shell === true, windowsHide: true });
      } catch (err) { post({ t: 'error', code: err?.code || null, message: String(err?.message || err).slice(0, 200) }); return; }
      childGone = false;
      child.stdout?.on('data', (chunk) => {
        if (settled) return;
        relayed += chunk.length;
        // (The worker counts too and refuses first; this is for one that stopped listening.)
        if (relayed > maxBytes + 1024 * 1024) { settle(reject, new CodexAppServerError('codex_too_large', 'Codex answered with more than this request reads.')); return; }
        post({ t: 'out', chunk: typeof chunk === 'string' ? Buffer.from(chunk) : chunk });
      });
      child.stderr?.on('data', (chunk) => post({ t: 'err', text: String(chunk).slice(0, 4000) }));
      child.stdout?.on('error', () => {});
      child.stderr?.on('error', () => {});
      child.stdin?.on('error', () => post({ t: 'stdin-error' }));
      child.on('error', (err) => { childGone = true; post({ t: 'error', code: err?.code || null, message: String(err?.message || err).slice(0, 200) }); });
      child.on('exit', (code) => { childGone = true; post({ t: 'exit', code: code ?? null }); });
      child.on('close', () => { childGone = true; clearTimeout(killTimer); post({ t: 'close' }); });
    }

    worker.on('message', (m) => {
      if (!m || typeof m !== 'object' || settled) return;
      if (m.t === 'spawn') start();
      else if (m.t === 'in') { try { child?.stdin?.write(String(m.data)); } catch { post({ t: 'stdin-error' }); } }
      else if (m.t === 'end') { try { child?.stdin?.end?.(); } catch { /* closed */ } }
      else if (m.t === 'kill') { if (child && !childGone) { try { child.kill(m.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM'); } catch { /* gone */ } } }
      else if (m.t === 'done') { if (m.ok) settle(resolve, m.value); else settle(reject, failureOf(m.error)); }
    });
    worker.on('error', (err) => {
      const memory = err?.code === 'ERR_WORKER_OUT_OF_MEMORY';
      settle(reject, memory
        ? new CodexAppServerError('codex_too_large', 'Codex answered with more than this computer can read at once.')
        : Object.assign(new Error(`The catalog could not be read in the background: ${String(err?.message || err).slice(0, 200)}`), { code: 'source_unavailable', status: 502 }));
    });
    worker.on('exit', () => settle(reject, new CodexAppServerError('codex_exited', 'The refresh of the Codex catalog ended before it answered.')));
  });
}
