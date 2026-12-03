// ── Discover: the worker thread of a Codex catalog refresh ──
// Started by lib/skills/discover-codex-refresh.js (which says why). It holds the conversation with the app-server
// (lib/codex-app-server-oneshot.js, unchanged: its limits, its failures) over a process it does not own: "the
// child" here is a stand-in whose input and output are messages to and from the server's thread, where the real
// process is. Then the catalog is written (writeCodexCatalog) and a summary is posted.
//
// This file is read from disk each time a refresh starts; what it is given (`workerData`) and what it posts must
// stay readable by a server that started before a change to it.

import { EventEmitter } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import { codexAppServerSession } from '../codex-app-server-oneshot.js';
import { fetchCodexListing, writeCodexCatalog, CODEX_PLUGIN_LIMITS } from './discover-codex.js';

/** The process on the server's thread, as the conversation sees a child process. */
function relayedChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = Object.assign(new EventEmitter(), {
    write(data) { parentPort.postMessage({ t: 'in', data: String(data) }); return true; },
    end() { parentPort.postMessage({ t: 'end' }); },
  });
  child.kill = (signal) => { parentPort.postMessage({ t: 'kill', signal: signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM' }); return true; };
  parentPort.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'out') child.stdout.emit('data', Buffer.from(m.chunk.buffer, m.chunk.byteOffset, m.chunk.byteLength));
    else if (m.t === 'err') child.stderr.emit('data', String(m.text || ''));
    else if (m.t === 'stdin-error') child.stdin.emit('error', new Error('EPIPE'));
    else if (m.t === 'error') child.emit('error', Object.assign(new Error(String(m.message || 'spawn failed')), { code: m.code || undefined }));
    else if (m.t === 'exit') child.emit('exit', m.code ?? null);
    else if (m.t === 'close') child.emit('close');
  });
  // (an 'error' nobody listens for would end the thread: the conversation listens, this is for the time before)
  child.stdin.on('error', () => {});
  parentPort.postMessage({ t: 'spawn' });
  return child;
}

const plain = (err) => ({
  message: String(err?.message || err || 'failed').slice(0, 2000),
  ...(typeof err?.code === 'string' ? { code: err.code } : {}),
  ...(Number.isInteger(err?.status) ? { status: err.status } : {}),
  ...(typeof err?.method === 'string' ? { method: err.method } : {}),
  ...(Number.isInteger(err?.rpcCode) ? { rpcCode: err.rpcCode } : {}),
  ...(typeof err?.rpcMessage === 'string' ? { rpcMessage: err.rpcMessage } : {}),
  ...(typeof err?.stderr === 'string' ? { stderr: err.stderr } : {}),
});

if (parentPort && workerData?.codexCatalog) {
  const { session = {}, limits = {}, build } = workerData;
  const L = { ...CODEX_PLUGIN_LIMITS, ...limits };
  const started = Date.now();
  codexAppServerSession({
    command: 'codex app-server (on the server\'s thread)', args: [], shell: session.shell === true, spawnImpl: relayedChild,
    apiKey: session.apiKey || null, timeoutMs: session.timeoutMs, maxBytes: session.maxBytes,
    ...(session.requestTimeoutMs ? { requestTimeoutMs: session.requestTimeoutMs } : {}),
    ...(session.clientName ? { clientName: session.clientName } : {}), ...(session.clientTitle ? { clientTitle: session.clientTitle } : {}),
  }, (rpc) => fetchCodexListing(rpc, { limits: L }))
    .then((got) => {
      const summary = writeCodexCatalog(got, build);
      summary.ms = { ...summary.ms, total: Date.now() - started };
      parentPort.postMessage({ t: 'done', ok: true, value: summary });
    })
    .catch((err) => parentPort.postMessage({ t: 'done', ok: false, error: plain(err) }));
}
