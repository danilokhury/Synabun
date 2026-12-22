import { VIDEO_STUDIO_LIMITS as limits } from '../../../../mcp-server/dist/video-studio/contracts.js';
import { captureMedia } from './capture.js';
import { cleanupUploads, stageUploads } from './uploads.js';

// serverOrigin and callerHeaders come from server-side acquisition of the held tab.
// Reuse the existing browser routes so owner/approval/version checks run for every operation.
function sessionOperation({ serverOrigin, callerHeaders, signal }) {
  const url = new URL(serverOrigin);
  if (
    url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
    url.username || url.password || !callerHeaders
  ) throw Error('The local browser server and original caller are required.');
  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const [key, value] of new Headers(callerHeaders)) {
    if (['x-synabun-terminal', 'x-synabun-terminal-token', 'x-synabun-client', 'x-synabun-role'].includes(key)) {
      headers.set(key, value);
    }
  }
  if (!headers.has('x-synabun-terminal')) throw Error('A browser routing identity is required.');
  return async (action, body, sessionId, requestSignal = signal) => {
    const deadline = AbortSignal.timeout(90_000);
    const response = await fetch(
      new URL('/api/browser/sessions/' + encodeURIComponent(sessionId) + '/' + action, url.origin),
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline,
      },
    );
    const reply = await response.json();
    if (!response.ok) return { ...reply, ok: false };
    return reply;
  };
}

// operation is the service's authorized browser session operation. Keep the caller's owner,
// session and tab binding on every verb, including the evaluate calls carrying file chunks.
export function createBrowserDriver(options) {
  const { sessionId, tabId, backend, signal } = options;
  const operation = options.operation ?? sessionOperation(options);
  if (!sessionId || !tabId || typeof operation !== 'function') {
    throw Error('A held session, tab and browser operation are required.');
  }
  let staged = false;
  async function call(action, body = {}, requestSignal = signal) {
    requestSignal?.throwIfAborted();
    const reply = await operation(action, { ...body, tabId }, sessionId, requestSignal);
    if (
      reply?.ok === false || reply?.error || !reply || reply.truncated || reply.paced?.pending ||
      (reply.tabId && reply.tabId !== tabId)
    ) {
      throw Object.assign(new Error('Browser operation failed: ' + action), {
        code: reply?.code ?? 'OPERATION_FAILED',
        operation: action,
      });
    }
    return reply;
  }
  async function evaluate(script, requestSignal = signal) {
    const reply = await call('evaluate', {
      script,
      maxChars: limits.evaluateMaxChars,
      timeout: limits.evaluateTimeoutMs,
      world: 'MAIN',
    }, requestSignal);
    if (!Object.hasOwn(reply, 'result') || JSON.stringify(reply.result).length > limits.evaluateMaxChars) {
      throw Error('Invalid browser evaluation result.');
    }
    return reply.result;
  }
  return {
    kind: 'browser',
    trustedInput: ['morelogin', 'chromium', 'persistent', 'cdp'].includes(backend),
    navigate: async (url) => ({ url: (await call('navigate', { url, snapshot: 'none' })).url }),
    evaluate,
    async click({ selector }) {
      await call('click', { selector, snapshot: 'none' });
    },
    async type({ selector }, text) {
      await call('type', { selector, text, mode: 'insert' });
    },
    async upload({ selector }, files) {
      staged = true;
      for (const filePaths of await stageUploads(options, files)) await call('upload', { selector, filePaths });
    },
    async front() {
      try {
        return { visible: (await call('front')).visible === true };
      } catch (err) {
        if (err?.code !== 'TAB_NOT_VISIBLE') throw err;
        return { visible: (await call('front', { raise: true })).visible === true };
      }
    },
    locale: async () => String(await evaluate('(/*vs:locale*/document.documentElement.lang || "en")')),
    capture: (spec, toFile, click) =>
      captureMedia({ ...options, evaluate, release: (script) => evaluate(script, null) }, spec, toFile, click),
    cleanup() {
      if (staged) {
        cleanupUploads(options);
        staged = false;
      }
    },
  };
}
