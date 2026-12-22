// ── One bounded conversation with a Codex app-server ──
// `codex app-server` speaks JSON-RPC over its standard input and output, one message a line. Some things SynaBun
// wants from Codex are a question and an answer, not a session: the model list of an account, the plugin catalog
// (plugin/list, plugin/read), one plugin/install. This is the one way they are asked:
//
//   spawn → initialize → (the account's API key, when SynaBun holds one) → the caller's requests → the process ended
//
// Bounded on every side: a time limit for the whole conversation and one per request, a limit on the bytes read
// from the process (a longer answer is refused while it arrives, never kept), and the process is always ended:
// its input is closed (an app-server leaves at end of input, also behind a shell), then it is signalled, then
// killed when it has not left. Nothing is left running whatever happened, and the promise settles only once the
// process is gone (or the kill was sent and a short wait passed).
//
// A failure says which kind it is (`code`), so a caller can word it for a person:
//
//   codex_not_installed    the program could not be started (no such file; a shell that did not find it)
//   codex_not_signed_in    the account has no credential, or Codex said the request needs a sign-in
//   codex_method_unknown   this Codex does not know the method (an older version)
//   codex_timeout          no answer within the limit (`method` says to what)
//   codex_malformed        an answer that is not what the protocol says (also thrown by callers that check shapes)
//   codex_too_large        more bytes than the limit
//   codex_exited           the process ended before it answered
//   codex_rpc_error        Codex answered with an error of its own (`rpcCode`, `rpcMessage`)
//
// Nothing here knows where Codex is or which account it runs as: the caller hands in the command, its arguments
// and its environment (server.js builds them from the account's launch plan, as for every Codex it starts). The
// API key, when there is one, goes over the process's input only and is dropped right after.

import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createLineBuffer } from './line-buffer.js';

export const CODEX_ONESHOT_LIMITS = Object.freeze({
  timeoutMs: 45_000,          // the whole conversation
  requestTimeoutMs: 15_000,   // one request, unless it names its own
  maxBytes: 48 * 1024 * 1024, // everything the process writes to its output
  stderrChars: 800,           // the end of what it wrote to its error output, kept for a failure
  endGraceMs: 2_000,          // from the end signal to the kill
});

export const CODEX_ONESHOT_CODES = Object.freeze(['codex_not_installed', 'codex_not_signed_in', 'codex_method_unknown', 'codex_timeout', 'codex_malformed', 'codex_too_large', 'codex_exited', 'codex_rpc_error']);

export class CodexAppServerError extends Error {
  /** @param {string} code one of CODEX_ONESHOT_CODES @param {string} message @param {object} [extra] */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'CodexAppServerError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/** A caller's own shape check failed: the answer is not what the protocol says. */
export const codexMalformed = (method, why) => new CodexAppServerError('codex_malformed', `Codex answered ${method} with something that is not its answer: ${why}.`, { method });

const cut = (value, max) => String(value ?? '').slice(0, max);

/**
 * What an error answer of the app-server means.
 * Seen on codex-cli 0.172.0: an unknown method is `-32600 Invalid request: unknown variant \`<method>\`, expected
 * one of …` (not -32601), and a request that needs ChatGPT is `-32600 …: chatgpt authentication required …`.
 * @param {string} method @param {{ code?: number, message?: string }} error
 */
export function codexRpcFailure(method, error) {
  const message = cut(error?.message, 2000);
  const rpcCode = Number.isInteger(error?.code) ? error.code : null;
  const extra = { method, rpcCode, rpcMessage: cut(message, 500) };
  const unknown = rpcCode === -32601 || /method not found|unknown method/i.test(message) || message.includes(`unknown variant \`${method}\``);
  if (unknown) return new CodexAppServerError('codex_method_unknown', `This Codex does not know ${method}.`, extra);
  if (/authentication required|not (?:logged|signed) in|logged out|signed out|login required|sign[- ]in required|unauthori[sz]ed/i.test(message)) {
    return new CodexAppServerError('codex_not_signed_in', 'Codex needs a signed-in account for this.', extra);
  }
  return new CodexAppServerError('codex_rpc_error', cut(message, 500) || `Codex refused ${method}.`, extra);
}

/** Whether what a shell said, or how it ended, means that it did not find the program. */
function shellDidNotFindIt(code, stderr) {
  return code === 127 || code === 9009 || /command not found|not recognized as an internal or external command/i.test(stderr);
}

/**
 * One bounded conversation.
 * @template T
 * @param {object} spec
 * @param {string} spec.command the program (or, with `shell`, the command line)
 * @param {string[]} [spec.args] its arguments, `app-server` last
 * @param {Record<string, string>} [spec.env] @param {string} [spec.cwd] @param {boolean} [spec.shell]
 * @param {string|null} [spec.apiKey] the account's API key when SynaBun holds it: sent over stdin, never kept
 * @param {string} [spec.clientName] @param {string} [spec.clientTitle]
 * @param {number} [spec.timeoutMs] @param {number} [spec.requestTimeoutMs] @param {number} [spec.maxBytes]
 * @param {boolean} [spec.requireAccount] refuse (codex_not_signed_in) when `account/read` names no account
 * @param {typeof spawn} [spec.spawnImpl]
 * @param {AbortSignal} [spec.signal] stops the conversation (codex_exited) and ends the process
 * @param {(rpc: { request(method: string, params?: object, o?: { timeoutMs?: number }): Promise<any>, account(): Promise<any>, info: any, bytes(): number, onNotification(fn: (message: { method: string, params?: any }) => void): void }) => Promise<T>} run
 *   (`bytes()`: how much the process has written so far; `onNotification`: what the app-server says by itself, for
 *   a conversation that runs a turn)
 * @returns {Promise<T>}
 */
export function codexAppServerSession(spec, run) {
  const {
    command, args = ['app-server'], env = process.env, cwd = undefined, shell = false,
    clientName = 'synabun-codex-oneshot', clientTitle = 'SynaBun', clientVersion = '0.0.1',
    timeoutMs = CODEX_ONESHOT_LIMITS.timeoutMs, requestTimeoutMs = CODEX_ONESHOT_LIMITS.requestTimeoutMs,
    maxBytes = CODEX_ONESHOT_LIMITS.maxBytes, endGraceMs = CODEX_ONESHOT_LIMITS.endGraceMs,
    requireAccount = false, spawnImpl = spawn, signal = null,
  } = spec || {};
  let apiKey = typeof spec?.apiKey === 'string' && spec.apiKey ? spec.apiKey : null;

  return new Promise((resolve, reject) => {
    if (typeof command !== 'string' || !command) { reject(new CodexAppServerError('codex_not_installed', 'Codex is not installed on this computer.')); return; }
    let child;
    try {
      child = spawnImpl(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell, windowsHide: true });
    } catch (err) {
      reject(new CodexAppServerError(err?.code === 'ENOENT' || err?.code === 'EACCES' ? 'codex_not_installed' : 'codex_exited', err?.code === 'ENOENT' ? 'Codex is not installed on this computer.' : `Codex could not be started: ${cut(err?.message, 200)}`));
      return;
    }

    const pending = new Map();   // id → { resolve, reject, timer, method }
    let nextId = 1;
    let stderr = '';
    let received = 0;
    let initialized = false;
    let failure = null;          // the first failure: every request after it is refused with it
    let outcome = null;          // { ok, value } | { ok: false, error }: what the conversation came to
    let exited = false;
    let settled = false;
    let killTimer = null;
    const listeners = [];
    const closed = new Promise((done) => { child.once('close', () => { exited = true; done(); }); child.once('error', () => { exited = true; done(); }); });

    const stderrTail = () => stderr.slice(-CODEX_ONESHOT_LIMITS.stderrChars);
    const withStderr = (err) => { try { if (err && typeof err === 'object' && err.stderr === undefined) err.stderr = stderrTail(); } catch { /* a frozen error */ } return err; };

    /** End the process: its input closed, a signal, then a kill when it has not left. */
    function end() {
      for (const entry of pending.values()) clearTimeout(entry.timer);
      try { child.stdin?.end?.(); } catch { /* already closed */ }
      if (exited) return;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      if (!killTimer) {
        killTimer = setTimeout(() => { if (!exited) { try { child.kill('SIGKILL'); } catch { /* gone */ } } }, endGraceMs);
        killTimer.unref?.();
      }
    }

    /** The conversation is over: end the process, then answer the caller once it is gone. */
    function finish(result) {
      if (outcome) return;
      outcome = result;
      clearTimeout(deadline);
      signal?.removeEventListener?.('abort', onAbort);
      apiKey = null;
      end();
      // Bounded: a process that survives the kill does not hold the answer for ever.
      const waited = new Promise((done) => { const t = setTimeout(done, endGraceMs + 1000); t.unref?.(); closed.then(() => { clearTimeout(t); done(); }); });
      waited.then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        if (result.ok) resolve(result.value); else reject(withStderr(result.error));
      });
    }

    /** Something failed: every request in flight and every later one gets it. */
    function fail(error) {
      if (!failure) failure = error;
      for (const [id, entry] of pending) { clearTimeout(entry.timer); pending.delete(id); entry.reject(failure); }
      finish({ ok: false, error: failure });
    }

    const deadline = setTimeout(() => {
      const waiting = [...pending.values()][0]?.method || null;
      fail(new CodexAppServerError('codex_timeout', `Codex did not answer within ${Math.round(timeoutMs / 1000)} s.`, { method: waiting }));
    }, timeoutMs);
    deadline.unref?.();
    const onAbort = () => fail(new CodexAppServerError('codex_exited', 'The conversation with Codex was stopped.'));
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    function write(message) {
      try { child.stdin.write(`${JSON.stringify(message)}\n`); return true; } catch { return false; }
    }

    function request(method, params = {}, { timeoutMs: own = requestTimeoutMs } = {}) {
      if (failure) return Promise.reject(failure);
      if (outcome) return Promise.reject(new CodexAppServerError('codex_exited', 'The conversation with Codex is over.', { method }));
      return new Promise((resolveRequest, rejectRequest) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          if (!pending.delete(id)) return;
          rejectRequest(new CodexAppServerError('codex_timeout', `Codex did not answer ${method} within ${Math.round(own / 1000)} s.`, { method }));
        }, own);
        timer.unref?.();
        pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer, method });
        if (!write({ jsonrpc: '2.0', id, method, params })) {
          clearTimeout(timer);
          pending.delete(id);
          rejectRequest(new CodexAppServerError('codex_exited', 'Codex closed its input.', { method }));
        }
      });
    }

    function onLine(raw) {
      const line = raw.trim();
      if (!line) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }   // not a message: Codex's own noise
      if (!msg || typeof msg !== 'object') return;
      if (msg.method !== undefined) {
        // A request of the app-server's (an approval, an elicitation): nobody is here to answer it.
        if (msg.id !== undefined && msg.id !== null) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'This client answers no requests.' } });
        else for (const listener of listeners) { try { listener(msg); } catch { /* the caller's own */ } }
        return;
      }
      if (msg.id === undefined || msg.id === null) return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.error && typeof msg.error === 'object') entry.reject(codexRpcFailure(entry.method, msg.error));
      else if (!Object.hasOwn(msg, 'result')) entry.reject(codexMalformed(entry.method, 'neither a result nor an error'));
      else entry.resolve(msg.result);
    }

    const lines = createLineBuffer({
      maxLineChars: maxBytes,
      onOverflow: () => fail(new CodexAppServerError('codex_too_large', 'Codex answered with more than this request reads.')),
    });
    const decoder = new StringDecoder('utf8');
    child.stdout.on('data', (chunk) => {
      if (outcome) return;
      received += chunk.length;
      if (received > maxBytes) { fail(new CodexAppServerError('codex_too_large', 'Codex answered with more than this request reads.')); return; }
      for (const line of lines.push(typeof chunk === 'string' ? chunk : decoder.write(chunk))) onLine(line);
    });
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4 * CODEX_ONESHOT_LIMITS.stderrChars); });
    child.stdout.on('error', () => {});
    child.stderr?.on('error', () => {});

    const notInstalled = () => new CodexAppServerError('codex_not_installed', 'Codex is not installed on this computer.');
    child.on('error', (err) => {
      fail(err?.code === 'ENOENT' || err?.code === 'EACCES' ? notInstalled() : new CodexAppServerError('codex_exited', `Codex could not be started: ${cut(err?.message, 200)}`));
    });
    // Codex not installed behind a shell: the shell is gone before the first request is written, and that write
    // fails on the stream (EPIPE). Unhandled, it would end the whole server. How the process ended says why.
    child.stdin.on('error', () => {
      const t = setTimeout(() => fail(new CodexAppServerError('codex_exited', 'Codex closed its input before it answered.')), 500);
      t.unref?.();
    });
    child.on('exit', (code) => {
      exited = true;
      if (outcome) return;
      if (!initialized && shell && shellDidNotFindIt(code, stderr)) { fail(notInstalled()); return; }
      fail(new CodexAppServerError('codex_exited', `Codex's app-server ended before it answered (code ${code ?? 'unknown'}).`, { exitCode: code ?? null }));
    });

    (async () => {
      const info = await request('initialize', {
        clientInfo: { name: clientName, title: clientTitle, version: clientVersion },
        capabilities: { experimentalApi: true },
      });
      initialized = true;
      write({ jsonrpc: '2.0', method: 'initialized' });
      if (apiKey) {
        try { await request('account/login/start', { type: 'apiKey', apiKey }); } finally { apiKey = null; }
      }
      let accountAnswer = null;
      const account = async () => {
        if (!accountAnswer) accountAnswer = request('account/read', { refreshToken: false });
        return accountAnswer;
      };
      if (requireAccount) {
        const who = await account();
        if (!who || typeof who !== 'object') throw codexMalformed('account/read', 'not an object');
        if (!who.account && who.requiresOpenaiAuth !== false) throw new CodexAppServerError('codex_not_signed_in', 'This Codex account is signed out.', { method: 'account/read' });
      }
      return run({ request, account, info, bytes: () => received, onNotification: (listener) => { listeners.push(listener); } });
    })().then((value) => finish({ ok: true, value }), (error) => {
      // A failure of the conversation itself wins over what the caller made of it.
      finish({ ok: false, error: failure || (error instanceof Error ? error : new Error(String(error || 'Codex request failed'))) });
    });
  });
}
