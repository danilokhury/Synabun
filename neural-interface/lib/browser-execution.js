import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { engagementClassOf } from './browser-write-guard.js';

const requests = new AsyncLocalStorage();
export const browserV2Enabled = () => process.env.SYNABUN_BROWSER_V2 !== '0';

export async function measureBrowserPhase(name, work) {
  const state = requests.getStore();
  const start = performance.now();
  try { return await work(); }
  finally {
    if (state) {
      state.phases[name] = (state.phases[name] || 0) + performance.now() - start;
      state.counts[name] = (state.counts[name] || 0) + 1;
    }
  }
}

export function assertBrowserRequestActive(req) {
  const state = req?.browserRequest || requests.getStore();
  if (state?.protectionError) {
    throw Object.assign(new Error(`Browser network protection unavailable: ${state.protectionError}`), { code: 'BROWSER_NETWORK_GUARD_UNAVAILABLE' });
  }
  if (state && (state.signal.aborted || Date.now() >= state.deadline)) {
    const error = new Error(state.actionStarted
      ? 'Browser request expired after execution began; outcome is uncertain. Inspect the page before retrying.'
      : 'Browser request cancelled before execution.');
    error.code = 'BROWSER_REQUEST_CANCELLED';
    throw error;
  }
}

export function browserActionTimeout(req, fallback = 5000) {
  assertBrowserRequestActive(req);
  const state = req?.browserRequest || requests.getStore();
  return state ? Math.max(1, Math.min(fallback, state.deadline - Date.now())) : fallback;
}

export function markBrowserActionStarted(req) {
  assertBrowserRequestActive(req);
  const state = req?.browserRequest || requests.getStore();
  if (state) state.actionStarted = true;
}

/** Bound probes/queues without replaying their underlying operation. Every later
 * mutation still checks request liveness, since Promise.race cannot cancel CDP. */
export async function runBrowserRequest(req, work, fallback = 10000) {
  assertBrowserRequestActive(req);
  const state = req?.browserRequest || requests.getStore();
  let timer, abort;
  try {
    return await Promise.race([
      Promise.resolve().then(() => { assertBrowserRequestActive(req); return work(); }),
      new Promise((_, reject) => {
        const fail = () => {
          if (state?.protectionError) {
            try { assertBrowserRequestActive(req); } catch (error) { reject(error); }
          } else reject(Object.assign(new Error('Browser operation deadline exceeded; inspect state before retrying.'), { code: 'BROWSER_OPERATION_TIMEOUT' }));
        };
        timer = setTimeout(fail, Math.max(1, Math.min(fallback, state ? state.deadline - Date.now() : fallback)));
        abort = fail;
        state?.signal.addEventListener('abort', abort, { once: true });
        if (state?.signal.aborted) abort();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) state?.signal.removeEventListener('abort', abort);
  }
}

export function cancellableBrowserDelay(ms, req) {
  assertBrowserRequestActive(req);
  const state = req?.browserRequest || requests.getStore();
  return new Promise((resolve, reject) => {
    const cleanup = () => state?.signal.removeEventListener('abort', abort);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      try { assertBrowserRequestActive(req); } catch (error) { reject(error); }
    };
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    state?.signal.addEventListener('abort', abort, { once: true });
    if (state?.signal.aborted) abort();
  });
}

/**
 * The longest a browser request is answered after (/api/browser/*, and the run recovery POST /api/loop/recover-browser):
 * a caller's X-Synabun-Deadline is honoured up to this. A browser start that is still running then is answered
 * BROWSER_STARTING and kept for its caller (lib/browser-start-handoff.js). The MCP's create / recovery timeout
 * (mcp-server/src/services/neural-interface.ts SESSION_CREATE_TIMEOUT) is longer, so it reads that answer, never a
 * timeout of its own.
 */
export const BROWSER_REQUEST_MAX_MS = 120_000;

/** A request's deadline: its X-Synabun-Deadline, at most BROWSER_REQUEST_MAX_MS from now. */
export function browserRequestDeadline(req, now = Date.now()) {
  const requested = Number(req?.get?.('X-Synabun-Deadline'));
  return Number.isFinite(requested) && requested > 0 ? Math.min(requested, now + BROWSER_REQUEST_MAX_MS) : now + BROWSER_REQUEST_MAX_MS;
}

/** Metadata only: never logs URLs, selectors, form values, scripts or response bodies. */
export function browserRequestMiddleware(req, res, next) {
  const controller = new AbortController();
  const start = performance.now();
  const supplied = req.get('X-Synabun-Request-Id');
  const requestId = /^[\w-]{1,80}$/.test(supplied || '') ? supplied : randomUUID();
  const deadline = browserRequestDeadline(req);
  const state = { requestId, deadline, signal: controller.signal, actionStarted: false, phases: {}, counts: {} };
  state.cancelForProtection = reason => { state.protectionError = String(reason); controller.abort(); };
  req.browserRequest = state;
  res.setHeader('X-Synabun-Request-Id', requestId);
  let responseBytes = 0;
  let estimatedTextTokens = 0;
  const send = res.send.bind(res);
  res.send = (body) => {
    if (typeof body === 'string' || Buffer.isBuffer(body)) responseBytes = Buffer.byteLength(body);
    return send(body);
  };
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.headersSent || res.destroyed) return res;
    if (body?.error) {
      body = { ...body, actionStarted: state.actionStarted, ...(state.actionStarted ? { outcome: 'uncertain' } : {}) };
      if (!state.actionStarted && body.error === 'Session not found') body.code = 'SESSION_NOT_FOUND';
      if (!state.actionStarted && /^Tab .* not found in session$/.test(body.error)) body.code = 'TAB_NOT_FOUND';
    }
    if (process.env.SYNABUN_BROWSER_METRICS === '1' && body && typeof body === 'object') {
      const { data: _data, image: _image, screenshot: _screenshot, ...textFields } = body;
      estimatedTextTokens = Math.ceil(JSON.stringify(textFields).length / 4);
    }
    const began = performance.now();
    const result = json(body);
    state.phases.serialization = performance.now() - began;
    return result;
  };
  const timer = setTimeout(() => {
    controller.abort();
    if (!res.headersSent && !res.destroyed) {
      res.status(408).json({ error: state.actionStarted
        ? 'Browser deadline exceeded after execution began; outcome uncertain. Inspect before retrying.'
        : 'Browser deadline exceeded before execution.', code: 'BROWSER_DEADLINE_EXCEEDED' });
    }
  }, Math.max(1, deadline - Date.now()));
  const abort = () => controller.abort();
  req.once('aborted', abort);
  let logged = false;
  const finish = () => {
    clearTimeout(timer);
    req.removeListener('aborted', abort);
    if (!res.writableFinished) controller.abort();
    if (!logged && process.env.SYNABUN_BROWSER_METRICS === '1') {
      logged = true;
      const operation = String(req.route?.path || req.path).split('/').pop();
      console.error('[browser-metric]', JSON.stringify({
        requestId, operation: /^[\w-]+$/.test(operation) ? operation : 'session',
        durationMs: performance.now() - start, phases: state.phases, counts: state.counts,
        responseBytes, estimatedTextTokens, status: res.statusCode,
        actionStarted: state.actionStarted, cancelled: controller.signal.aborted,
      }));
    }
  };
  res.once('finish', finish);
  res.once('close', finish);
  requests.run(state, () => {
    if (deadline <= Date.now()) {
      controller.abort();
      return res.status(408).json({ error: 'Browser deadline exceeded before execution.', code: 'BROWSER_DEADLINE_EXCEEDED' });
    }
    next();
  });
}

/**
 * Session-wide write queue: cancelled waiters never execute or consume a write slot.
 * `wrote(result, error)` (optional) says whether a run that went through took a write slot: false only when nothing was
 * written for certain (Browser Bridge's guarded click: the extension refused, or the command never left). Without it, a
 * run takes a slot when it marked its action started (markBrowserActionStarted), or when there is no request state.
 */
export function createEngagementScheduler({ now = Date.now, random = Math.random, delay = cancellableBrowserDelay } = {}) {
  const states = new Map();
  return {
    clear(key) { states.delete(key); },
    async run(key, req, execute, { wrote } = {}) {
      const state = states.get(key) || { tail: Promise.resolve(), lastWriteAt: null };
      states.set(key, state);
      const predecessor = state.tail;
      let release;
      state.tail = new Promise(resolve => { release = resolve; });
      try {
        await predecessor;
        assertBrowserRequestActive(req);
        const gap = 30_000 + Math.floor(random() * 60_001);
        const remaining = state.lastWriteAt === null ? 0 : Math.max(0, state.lastWriteAt + gap - now());
        if (remaining) await measureBrowserPhase('intentionalPacing', () => delay(remaining, req));
        assertBrowserRequestActive(req);
        // Time from completion conservatively includes preparation and uncertain
        // attempts. A wedged probe must not permanently hold the session queue.
        let result, error, threw = false;
        try { result = await runBrowserRequest(req, execute, 120_000); return result; }
        catch (thrown) { threw = true; error = thrown; throw thrown; }
        finally {
          const request = req?.browserRequest || requests.getStore();
          let counted;
          if (typeof wrote === 'function') {
            // A judge that fails counts the write: an uncertain write keeps its gap.
            try { counted = wrote(threw ? undefined : result, threw ? error : undefined) !== false; } catch { counted = true; }
          } else counted = !request || request.actionStarted;
          if (counted) state.lastWriteAt = now();
        }
      } finally { release(); }
    },
  };
}

const ENGAGE_WRITE_RE = /tweetButton|data-testid=["']?(like|unlike|retweet|unretweet)\b|-follow\b|:has-text\(["'](Follow|Seguir|Segui|Folgen|Suivre)["']\)/i;

/**
 * The selector-string half of "is this an engagement write". The write queue
 * keys on the selector text, so `a:has-text("Follow")` queues even when the
 * resolved element says nothing; anything that must never queue checks both.
 */
export function isEngagementWriteSelector(selector) {
  return typeof selector === 'string' && ENGAGE_WRITE_RE.test(selector);
}

const X_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:x|twitter)\.com$/i;
/** Whether `url` is a page of X: x.com or twitter.com, any subdomain. */
export function isXPage(url) {
  try { return X_HOST_RE.test(new URL(String(url)).hostname); } catch { return false; }
}

/**
 * Browser Bridge: a click, or a press of Enter (with or without modifiers), on a page of X. Before Browser Bridge 1.10.0
 * the extension clicks with a bare el.click(), which passes none of xPublishGate, the engagement write queue or the
 * money guard: server.js refuses a loop's click and Enter on X outright there (extensionEvaluateGate.writeRefusal,
 * X_BRIDGE_WRITE_REFUSAL). From 1.10.0 a loop's click takes the guarded click instead (extensionEvaluateGate.click), and
 * only the Enter press stays refused (X_BRIDGE_ENTER_REFUSAL): a synthetic Enter in the composer would publish with no
 * click for the gate to check.
 */
export function isXBridgeWrite(op, key, url) {
  if (op !== 'click' && !(op === 'press' && typeof key === 'string' && /(?:^|\+)(?:Enter|NumpadEnter|Return)$/i.test(key.trim()))) return false;
  return isXPage(url);
}
export const X_BRIDGE_WRITE_REFUSAL = 'Blocked: on an automation tab in Browser Bridge (the owner\'s everyday browser), clicks and Enter presses on X are refused, '
  + 'because the paired extension is older than 1.10.0 and its clicks do not pass SynaBun\'s X publish gate or its write queue. Browser Bridge 1.10.0 checks them '
  + '(the owner updates it in SynaBun Settings → Browser); until then X write actions on automation tabs need SynaBun\'s own browser (MoreLogin). '
  + 'Nothing was clicked. Reads (browser_extract_tweets, browser_x_compose_state, browser_snapshot), browser_navigate and browser_type still work here.';
export const X_BRIDGE_ENTER_REFUSAL = 'Blocked: on an automation tab in Browser Bridge (the owner\'s everyday browser), Enter presses on X are refused: '
  + 'a synthetic Enter in the composer would publish without a click SynaBun\'s X publish gate and write queue can check. Publish with browser_click on the '
  + 'post button instead (browser_x_compose_state gives submitButton.selector); that click is checked. Nothing was pressed.';

/**
 * Cmd/Ctrl+Enter in an X composer publishes without clicking tweetButton, which
 * skips the publish gate and the write queue. Loops used it when the button was
 * covered by an overlay; the /press route refuses it on loop-owned tabs.
 */
export function isXShortcutPublish(key, url) {
  return typeof key === 'string'
    && /(?:^|\+)(?:Meta|Control|ControlOrMeta|Ctrl|Cmd|Command)\+(?:.*\+)?Enter$/i.test(key.trim())
    && isXPage(url);
}

const X_SCRIPT_TARGET_RE = /tweetButton|aria-multiline|confirmationSheetConfirm|["'[=](?:like|unlike|retweet|unretweet)["'\]]|-follow\b/i;
const X_SCRIPT_ACTION_RE = /\.click\s*\(|dispatchEvent\s*\(|requestSubmit\s*\(|\.submit\s*\(/;

/**
 * A browser_evaluate script that clicks a publish/like/repost/follow control on X
 * is the other gate bypass (the "JS .click() on an intercepted tweetButton" trick).
 * Reads that only query those elements stay allowed.
 */
export function isXScriptedWrite(script, url) {
  return typeof script === 'string'
    && X_SCRIPT_TARGET_RE.test(script)
    && X_SCRIPT_ACTION_RE.test(script)
    && isXPage(url);
}

/**
 * Read semantics from the resolved element, including ref-based targets: lib/browser-write-guard.js engagementClassOf,
 * the function Browser Bridge's guarded click runs too (browser-extension/write-guard-generated.js).
 */
export async function engagementTargetSelector(target) {
  return target.evaluate(engagementClassOf);
}
