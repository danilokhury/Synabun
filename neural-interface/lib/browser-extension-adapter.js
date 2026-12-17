import { connectionAdvice } from './browser-connection-state.js';
import { createHash, randomBytes } from 'node:crypto';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import express from 'express';
import { readConfinedFileWithMetadata } from './confined-fs.js';
import { errorDetail, EVALUATE_SCRIPT_MAX, EVALUATE_TIMEOUT_MAX, EVALUATE_WORLDS, fail, FRONT_SINCE, GUARDED_SINCE, guardOutcome, handle, HISTORY, LOAD_STATES, MAX_FILE, MONEY_GUARD_SINCE, NETWORK_IDLE_TIMEOUT_MAX, PAGED_READERS, RAISE_SINCE, READER_IDS, READER_SINCE, READS_SINCE, safeError, uploadType } from './browser-extension-protocol.js';
import { moneyAddress, moneyClickRefusal, moneyLinkRefusal, moneyNavigationRefusal, xPublishRefusal } from './browser-write-guard.js';
import sharp from 'sharp';
import { parseScreenshotOptions, screenshotPathRefusal, defaultScreenshotPath, writeScreenshotFile } from './browser-screenshot.js';
import { ownerOnlyCreateFields } from './browser-automation-routes.js';
import { budgetExtractionItems, EXTRACTION_TIMEOUT_MS } from './browser-extraction.js';
import { compareVersions } from './browser-extension-folder.js';

// The extension's fixed type table first (protocol.js UPLOAD_TYPES: the type the extension gives the File anyway),
// then the server's static-file MIME table for a name it does not know.
export function uploadMimeType(name) {
  const named = uploadType(name);
  if (named !== 'application/octet-stream') return named;
  const ext = extname(name).toLowerCase();
  return (ext && express.static.mime.lookup(ext)) || named;
}
const aliases = { 'screenshot-base64': 'screenshot' };
const supported = new Set(['navigate', 'back', 'forward', 'reload', 'snapshot', 'click', 'hover', 'fill', 'type', 'press', 'select', 'scroll', 'wait', 'content', 'markdown', 'extract', 'screenshot', 'upload', 'evaluate', 'x-compose-state']);
// The Playwright routes' reading contract (server.js /content and /markdown), which the extension's readers answer to
// as well: the default page size of each, and the note a cut page ends with (the same words, the same next offset).
export const TEXT_PAGE_DEFAULT = 50000;
export const MARKDOWN_PAGE_DEFAULT = 80000;
export function pageOf(whole, query = {}, defaultMax, separator) {
  const totalChars = whole.length;
  const offset = Math.max(0, parseInt(query.offset, 10) || 0);
  const maxChars = Math.max(1, parseInt(query.maxChars, 10) || defaultMax);
  let text = whole;
  if (offset > 0 || totalChars > offset + maxChars) {
    const slice = whole.slice(offset, offset + maxChars), more = totalChars > offset + maxChars;
    text = slice + (more ? `${separator}... (truncated — ${totalChars} chars total, pass offset=${offset + maxChars} to continue)` : '');
  }
  return { text, totalChars };
}
const SELECTOR_ONE = 'Content selector must match exactly one element.';
const argumentKeys = ['url', 'ref', 'selector', 'nthMatch', 'value', 'text', 'key', 'direction', 'distance', 'maxChars', 'offset', 'timeout', 'state'];
const unsupported = reason => Object.assign(new Error(reason), { code: 'UNSUPPORTED_IN_EXTENSION_MODE' });
// browser_session "front" in the owner's everyday browser: the extension's command `front` (FRONT_SINCE), which selects
// the tab inside its window and never focuses, raises or restores the window (browser-extension/engine.js).
export const FRONT_EXTENSION_METHOD = 'chrome.tabs.update';
// With `raise` (RAISE_SINCE, 1.8.0) the extension may also restore and focus the window: the method then names both calls.
export const FRONT_RAISE_METHOD = 'chrome.tabs.update + chrome.windows.update';
export function frontNeedsUpdate(running, required = FRONT_SINCE) {
  const what = required === FRONT_SINCE ? 'browser_session front' : 'browser_session front with raise';
  return `${what} needs SynaBun Browser Bridge ${required} or later in the owner's everyday browser, and the paired browser runs ${running ? `version ${running}` : 'an older version'}. Nothing was changed. The owner updates the extension in SynaBun Settings → Browser (or reloads it on the browser's extensions page once SynaBun has put the new version in its folder). Until then, in full control, browser_screenshot selects your tab (it may also focus the browser window).`;
}
// browser_x_compose_state in the owner's everyday browser: the extension's fixed reader 'x.compose_state' (READER_SINCE,
// 1.9.0), which is the script SynaBun's own browser evaluates (lib/x-compose-state.js).
export const X_COMPOSE_STATE_READER = 'x.compose_state';
export function composeStateNeedsUpdate(running, required = READER_SINCE[X_COMPOSE_STATE_READER]) {
  return `browser_x_compose_state needs SynaBun Browser Bridge ${required} or later in the owner's everyday browser, and the paired browser runs ${running ? `version ${running}` : 'an older version'}. Nothing was read. The owner updates the extension in SynaBun Settings → Browser (or reloads it on the browser's extensions page once SynaBun has put the new version in its folder).`;
}
// ── The automatic raise (Browser Bridge 1.8.0) ──
// A site whose page draws nothing useful while it is hidden: WhatsApp Web keeps its message list at one row in a
// background tab or a minimized / covered window (live tests 2026-12-04), and a Send can stall with the media editor
// open. Before an agent's action on its own tab on one of these hosts (exact hostname, https only), the adapter runs
// `front` with `raise` first: the tab is selected, and the window restored and focused only when the page still reads
// hidden. A deliberate, site-scoped exception to "automations never take focus" (docs/browser-v2.md): the list is
// code, not a setting; add a host only for a site that does not work hidden.
export const AUTO_RAISE_HOSTS = Object.freeze(['web.whatsapp.com']);
// The actions it precedes: the ones that read the page or act on it. Navigation, history, waits, hover, select, scroll
// and screenshots are left as they are (a screenshot brings its tab forward by itself).
export const AUTO_RAISE_OPS = Object.freeze(['click', 'fill', 'type', 'press', 'upload', 'evaluate', 'snapshot', 'content', 'markdown', 'extract']);
// A tab confirmed visible this recently is not probed again (the probe is one extension round trip, two page reads).
export const AUTO_RAISE_FRESH_MS = 3000;
export const OWNER_PAGE = 'owner-page';
export function autoRaiseHost(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && AUTO_RAISE_HOSTS.includes(u.hostname); } catch { return false; }
}
// A whole number of milliseconds from a request body, 1 to `most`; undefined when none (or nothing usable) was given.
const milliseconds = (value, most) => { const n = Number(value); return Number.isFinite(n) && n >= 1 ? Math.min(most, Math.floor(n)) : undefined; };
// A refusal always says what its code means, also when the extension answered the code alone.
const worded = result => (result && result.ok === false && result.code && typeof result.error !== 'string' ? { ...result, error: safeError(result).error } : result);
// evaluate refusals after which the page's script certainly did not run (a paced write then takes no slot).
const NOTHING_RAN = ['USER_SCRIPTS_DISABLED', 'USER_SCRIPTS_UNSUPPORTED', 'EXTENSION_RELOAD_REQUIRED', 'EXTENSION_NOT_CONNECTED', 'BLANK_PAGE', 'FRAME_NOT_FOUND',
  'RESTRICTED_PAGE', 'SYNABUN_PAGE_BLOCKED', 'SITE_NOT_APPROVED', 'NOT_OWNED', 'AUTH_FAILED', 'INVALID_MESSAGE'];
// ── The request's own deadline ──
// A command an agent's request sends never waits past what is left of that request's deadline (requestWait): the
// bridge caps its wait and the deadline the command carries (bridge.request `waitMs`). With nothing left it is never
// sent: the answer is the request layer's own 408 (lib/browser-execution.js BROWSER_DEADLINE_EXCEEDED).
export const BRIDGE_DEADLINE_ERROR = 'Browser deadline exceeded before execution: no time was left to send this to Browser Bridge. Nothing was sent.';
const deadlineExceeded = () => Object.assign(new Error('BROWSER_DEADLINE_EXCEEDED'), { code: 'BROWSER_DEADLINE_EXCEEDED', notSent: true, writeStarted: false,
  answer: { ok: false, code: 'BROWSER_DEADLINE_EXCEEDED', error: BRIDGE_DEADLINE_ERROR, actionStarted: false } });
// The HTTP status of an operation's answer. 409: the X publish gate's refusals, and a tab front selected but whose page
// stays hidden, as the Playwright routes answer them; 408: the request's deadline left no time to send the command.
const statusOf = result => (result.ok ? 200 : result.code === 'TAB_CLOSED' ? 410 : result.code === 'BROWSER_DEADLINE_EXCEEDED' ? 408
  : result.quoteGuard || result.code === 'TAB_NOT_VISIBLE' ? 409 : 400);
// ── The guarded click (Browser Bridge 1.10.0, protocol.js GUARDED_SINCE) ──
// Extension answers after which the element was certainly not clicked: refused before the page acted.
const NOT_CLICKED = ['STALE_REF', 'NO_MATCH', 'AMBIGUOUS_TARGET', 'UNSUPPORTED_IN_EXTENSION_MODE', 'EXTENSION_RELOAD_REQUIRED', 'INVALID_MESSAGE', 'NOT_OWNED'];
// The words of SynaBun's own click route (server.js) for a target that changed while its write waited its turn.
export const CLICK_TARGET_REPLACED = 'Click target was replaced or changed its item while waiting; inspect before retrying.';
export const CLICK_TARGET_CHANGED = 'Click target changed while waiting; inspect before retrying.';
export const CLICK_TARGET_PAID = 'Click target became a paid control while waiting.';
const GUARD_REASONS = ['form_uncertain', 'quote_misfire', 'empty_composer', 'unverifiable'];
// The publish gate's decision as the extension reported it, kept to its known shape: a reason of the list, a quote
// card type of plain letters, and the loop log's line made here (nothing of the page is logged as it came).
function gateDecision(decision) {
  const reason = GUARD_REASONS.includes(decision?.reason) ? decision.reason : 'unverifiable';
  const quoteCardType = typeof decision?.quoteCardType === 'string' && /^[a-z_-]{1,24}$/i.test(decision.quoteCardType) ? decision.quoteCardType : 'unknown';
  return reason === 'quote_misfire' ? { reason, quoteCardType, log: `blocked quote misfire (quoteCard.type=${quoteCardType})` }
    : { reason, log: reason === 'empty_composer' ? 'blocked empty-composer publish' : null };
}
// What an agent may see of its tab's address. Full control: the address. Restricted mode: an approved site's URL, or
// the blank start page; a page that history (or a redirect) took the tab to on an unapproved site stays the owner's:
// the session listing shows no URL for it.
const agentUrl = (url, status) => {
  if (url === 'about:blank') return url;
  if (status.fullControl) return typeof url === 'string' ? url : '';
  try { return status.sites.includes(new URL(url).origin) ? url : ''; } catch { return ''; }
};
// What a listing shows of a tab's address: its origin and path, never a query string or fragment (they carry sign-in
// and challenge tokens: `?jsc_token=…`, `?__cf_chl_rt_tk=…`). An agent's own navigate, snapshot and content results keep
// the full URL of its own page; only listings are cut.
export function listedUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  if (url === 'about:blank') return url;
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? `${u.origin}${u.pathname}` : ''; } catch { return ''; }
}
// A fixed sentence: never the landing page's URL, title or content.
const HISTORY_DESTINATION = 'The page this history step reached is not on an approved site (or an approval was revoked meanwhile). No page content was returned. The tab stays there and refuses commands until the owner shares that site in the extension popup (or switches to full control); release the session to stop using it.';

/** Owns routing only; extension sessions intentionally expose no Playwright/CDP surface. */
// `evaluateGate` holds page JavaScript to the rules the Playwright evaluate route holds a loop's tab to (server.js):
// `refusal({ session, req, tabId, script })` answers the X publish gate's refusal (or null), `run({ session, req, execute })`
// spaces a social write (`pace` in the body) and answers { result } or { paced } with it,
// `writeRefusal({ session, req, tabId, op, key?, urls, guarded })` answers the refusal of a click or a key press (or
// null): no loop Enter on X, and no loop click on X while the extension cannot guard clicks (`guarded` false: older
// than 1.10.0), and `click({ session, req, tabId, urls, selector, check, inspect, approve })` runs a guarded click
// (1.10.0) with those steps (clickStep) and answers the route's answer: one step ('check'), or for a loop's click on X
// 'inspect', its write queue and pacing, then 'approve' (server.js). Without one, nothing is gated (tests of the
// adapter alone).
// `htmlToMarkdown(html)` is the Playwright Markdown route's converter (server.js nhm.translate), so both backends turn a
// page into the same Markdown; `now` / `sleep` are the paged extraction's clock (tests pass their own).
// `ensureConnected({ waitMs })` (lib/browser-extension-launch.js createExtensionLauncher ensure): when the bridge is not
// connected, start the paired browser if it is closed and wait for the bridge; answers { ok } or { ok: false, error }.
// Without one (tests of the adapter alone) a disconnected bridge is refused at once, as before.
// `userActive()`: true while the owner is using the mouse or keyboard, by computer use's own signal (server.js
// _desktopControlProbe → control.userActiveUntil; it exists only while the desktop helper runs). The automatic raise
// then only selects the tab (no window is raised under the owner's hands). Without one, nobody counts as active.
export function createExtensionAdapter({ bridge, sessions, uploadRoot, caller, ownerPage, selected, dataHome, log = () => {}, evaluateGate = null, moneyGuardActive = () => true,
  htmlToMarkdown = null, ensureConnected = null, userActive = null, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const salt = randomBytes(32).toString('hex');
  const agent = owner => createHash('sha256').update(`${salt}:${owner}`).digest('hex');
  let sessionId = null, chain = Promise.resolve();
  const serialized = fn => { const next = chain.catch(() => {}).then(fn); chain = next; return next; };
  function session() {
    if (sessionId && sessions.has(sessionId)) return sessions.get(sessionId);
    sessionId = randomBytes(16).toString('hex');
    const s = { id: sessionId, _profileMode: 'extension', _profileSourceName: 'Everyday browser extension', _isPersistent: false,
      createdAt: Date.now(), clients: new Set(), tabs: new Map(), _tabOwners: new Map(), _loopOwned: new Set(), _interactiveOwned: new Set(), currentUrl: '', title: '', activeTabId: null };
    sessions.set(sessionId, s); return s;
  }
  const ownsTab = (s, owner, tab) => s?.tabs.get(tab)?.extensionOwner === agent(owner);
  function refreshOwner(s, owner) {
    const owned = [...s.tabs].filter(([, t]) => t.extensionOwner === agent(owner));
    if (!owned.length) { s._tabOwners.delete(owner); s._loopOwned.delete(owner); s._interactiveOwned.delete(owner); }
    else if (!ownsTab(s, owner, s._tabOwners.get(owner))) s._tabOwners.set(owner, owned.at(-1)[0]);
  }
  function sync(state) {
    for (const s of sessions.values()) {
      if (s._profileMode !== 'extension') continue;
      for (const [key, t] of s.tabs) {
        const live = state.tabs.find(v => v.handle === key);
        if (!live || live.owner !== t.extensionOwner) {
          s.tabs.delete(key);
          for (const owner of s._tabOwners.keys()) refreshOwner(s, owner);
        } else { t.url = agentUrl(live.url, state); t.title = t.url ? live.title || '' : ''; }
      }
      if (!s.tabs.has(s.activeTabId)) { s.activeTabId = s.tabs.keys().next().value || null; s.page = s.tabs.get(s.activeTabId)?.page || null; }
    }
  }
  // The bridge, connected: at once when it is, else after the paired browser was started (or found running) and its
  // bridge connected, within `waitMs` (undefined: the whole attempt). Otherwise EXTENSION_NOT_CONNECTED, with the
  // launcher's sentence (what it started or found, how long it waited) as its `reason` (describeError says it).
  async function ready(waitMs) {
    if (bridge.status().connected) return;
    if (typeof ensureConnected !== 'function') fail('EXTENSION_NOT_CONNECTED');
    let outcome = null;
    try { outcome = await ensureConnected(Number.isFinite(waitMs) ? { waitMs } : {}); } catch {}
    if (bridge.status().connected) return;
    throw Object.assign(new Error('EXTENSION_NOT_CONNECTED'), { code: 'EXTENSION_NOT_CONNECTED', ...(typeof outcome?.error === 'string' && outcome.error ? { reason: outcome.error } : {}) });
  }
  // What is left of a request's own deadline (the caller's X-Synabun-Deadline, lib/browser-execution.js), less a margin
  // for the answer to reach it; undefined without one (a loop, a dispatch: they wait for the whole attempt).
  const requestWait = req => { const deadline = req?.browserRequest?.deadline; return Number.isFinite(deadline) ? Math.max(0, deadline - now() - 1500) : undefined; };
  // A command for an agent's request: never waits past that request's deadline, and with nothing of it left is never
  // sent (deadlineExceeded: `answer` is the 408 the route gives, `notSent` tells a write queue nothing was written).
  async function send(op, tab, owner, args, req, upload) {
    const waitMs = requestWait(req);
    if (waitMs !== undefined && waitMs < 1) throw deadlineExceeded();
    if (waitMs !== undefined) return bridge.request(op, tab, agent(owner), args, upload, { waitMs });
    return upload === undefined ? bridge.request(op, tab, agent(owner), args) : bridge.request(op, tab, agent(owner), args, upload);
  }
  // `adopt`: the handle of one of the owner's open tabs to take over (browser_session list shows them in full
  // control; in restricted mode a shared tab). Without it: full control opens a new tab of the agent's own (it never
  // takes one of the owner's by itself); restricted mode takes the first shared tab, else opens one.
  // `waitMs`: how long this caller waits for a closed browser to be started (ready); undefined: the whole attempt.
  async function acquire(owner, ownerType = 'interactive', { adopt, waitMs } = {}) {
    await ready(waitMs);
    return serialized(async () => {
      if (!bridge.status().connected) fail('EXTENSION_NOT_CONNECTED');
      if (adopt !== undefined && adopt !== null) handle(adopt);
      const s = session(), opaque = agent(owner);
      if (adopt && ownsTab(s, owner, adopt)) return { browserSessionId: s.id, browserTabId: adopt, url: s.tabs.get(adopt)?.url || '', reused: true };
      let target = null;
      if (adopt) {
        // A refused take-over leaves every tab the agent already holds alone.
        target = bridge.status().tabs.find(t => t.handle === adopt);
        if (!target) fail('TAB_CLOSED');
        if (target.owner && target.owner !== opaque) fail('NOT_OWNED');
        bridge.authorize('claim', adopt, opaque, {});
      }
      // _tabOwners is only the default route. Every entry retains its exclusive owner until explicit release.
      const status = bridge.status();
      const shared = target || (status.fullControl ? null : status.tabs.find(t => t.owner === null && !t.created));
      const result = await bridge.request(shared ? 'claim' : 'create', shared?.handle || null, opaque);
      // What the browser said when it refused (protocol.js errorDetail) stays with the code, to the agent and the log.
      if (!result.ok) throw Object.assign(new Error(result.error), { code: result.code, detail: errorDetail(result) });
      const tab = result.tab;
      const now = bridge.status(), reading = now.tabs.find(t => t.handle === tab && t.owner === opaque);
      if (!reading) fail('TAB_NOT_APPROVED');
      // A shared tab may have left its approved site before an agent took it over: the agent sees no URL of it.
      const entry = { url: agentUrl(reading.url, now), title: agentUrl(reading.url, now) ? reading.title || '' : '', extensionOwner: opaque, created: reading.created };
      entry.page = { url: () => entry.url, title: async () => entry.title, isClosed: () => !s.tabs.has(tab) };
      s.tabs.set(tab, entry); s._tabOwners.set(owner, tab);
      (ownerType === 'loop' ? s._loopOwned : s._interactiveOwned).add(owner);
      if (!s.activeTabId) { s.activeTabId = tab; s.page = entry.page; }
      return { browserSessionId: s.id, browserTabId: tab, url: entry.url };
    });
  }
  // Full control: eligible tabs with optional ownership labels for the session listing. Never a browser page or SynaBun's own. Null when the mode is restricted or nothing is connected.
  function ownerTabs({ caller: requestingOwner, includeOwned = false } = {}) {
    const status = bridge.status();
    if (!status.connected || !status.fullControl) return null;
    return status.tabs.filter(t => (includeOwned || !t.owner) && bridge.openable(t.url)).map(t => ({ id: t.handle, url: listedUrl(t.url), title: t.title || '',
      ...(includeOwned ? { owner: !t.owner ? null : t.owner === agent(requestingOwner) ? 'you' : `agent-${t.owner.slice(0, 12)}` } : {}) }));
  }
  async function release(id, owner, onlyTab) {
    const s = sessions.get(id); if (!s || s._profileMode !== 'extension') return;
    if (onlyTab && !ownsTab(s, owner, onlyTab)) fail(s.tabs.has(onlyTab) ? 'NOT_OWNED' : 'TAB_CLOSED');
    const owned = [...s.tabs].filter(([tab, t]) => t.extensionOwner === agent(owner) && (!onlyTab || tab === onlyTab));
    for (const [tab] of owned) {
      // Keep ownership on a failed/disconnected release, so a reconnect accounts for every tab.
      const result = await bridge.request('release', tab, agent(owner));
      if (!result.ok && result.code !== 'TAB_CLOSED') throw Object.assign(new Error(result.error), { code: result.code });
      s.tabs.delete(tab);
    }
    refreshOwner(s, owner);
    sync(bridge.status());
  }
  async function destroy(id) {
    const s = sessions.get(id); if (!s) return;
    for (const owner of [...s._tabOwners.keys()]) await release(id, owner);
    sessions.delete(id); if (sessionId === id) sessionId = null;
  }
  function uploadFiles(paths) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 4 ||
        paths.some(path => typeof path !== 'string' || !isAbsolute(path))) fail('INVALID_MESSAGE');
    let remaining = MAX_FILE;
    return {
      names: paths.map(path => basename(path)),
      read(index) {
        try {
          const file = readConfinedFileWithMetadata(uploadRoot, resolve(paths[index]), { maxBytes: remaining });
          remaining -= file.bytes.length;
          return { ...file, type: uploadMimeType(paths[index]) };
        } catch (error) {
          if (error.status === 404) fail('UPLOAD_FILE_MISSING');
          if (error.status === 413) fail('UPLOAD_TOO_LARGE');
          fail('UPLOAD_FILE_REFUSED');
        }
      },
    };
  }
  // Page JavaScript (extension 1.4.0 and later): the script of the Playwright route's body, as one expression, through
  // chrome.userScripts.execute in the agent's own tab. The answer has that route's shape: { ok, result } with the
  // script's value, or { ok: false, error }. Before anything is sent: the bridge's own rules for the tab (and its
  // version gate), then the publish gate; a paced write then waits its gap and runs only if the agent still holds the tab.
  async function evaluate(s, owner, tab, body, req) {
    const script = body.script;
    if (typeof script !== 'string' || !script.trim()) return { ok: false, error: 'script required' };
    if (script.length > EVALUATE_SCRIPT_MAX) return { ok: false, error: `script exceeds ${EVALUATE_SCRIPT_MAX} characters` };
    const args = { expression: script };
    const timeout = milliseconds(body.timeout, EVALUATE_TIMEOUT_MAX), maxChars = milliseconds(body.maxChars, 1000000);
    if (timeout) args.timeout = timeout;
    if (maxChars) args.maxChars = maxChars;
    if (body.world !== undefined && body.world !== null) { if (!EVALUATE_WORLDS.includes(body.world)) return { ok: false, error: `Invalid world. Use: ${EVALUATE_WORLDS.join(', ')}` }; args.world = body.world; }
    if (body.frame !== undefined && body.frame !== null) { if (!Number.isSafeInteger(Number(body.frame)) || Number(body.frame) < 0) return { ok: false, error: 'Invalid frame id' }; args.frame = Number(body.frame); }
    bridge.authorize('evaluate', tab, agent(owner), args);
    const refusal = evaluateGate?.refusal?.({ session: s, req, tabId: tab, script }) || null;
    if (refusal) return { ok: false, ...refusal };
    let cut = null;
    const execute = async () => {
      // A paced write may have waited a minute: it runs only in the tab this request named, if the agent still holds it.
      if (sessions.get(s.id) !== s || !ownsTab(s, owner, tab)) throw Object.assign(new Error('TAB_CLOSED'), { code: 'TAB_CLOSED', writeStarted: false });
      // Within what the pace wait left of the request's deadline (send): never sent with none left, never waited on
      // past it. A command that never left ran nothing (notSent).
      let result;
      try { result = finish(s, tab, await send('evaluate', tab, owner, args, req)); }
      catch (error) { if (NOTHING_RAN.includes(error?.code) || error?.notSent === true) error.writeStarted = false; throw error; }
      if (result.ok) {
        // `value` is the JSON text of what the script returned. One that was cut is the beginning of that text (not
        // valid JSON): it is answered as that text, flagged.
        if (result.truncated) { cut = { truncated: true, valueLength: result.valueLength }; return result.value; }
        try { return JSON.parse(result.value); } catch { fail('OPERATION_FAILED'); }
      }
      let answer = worded(result);
      if (result.code === 'PAGE_ERROR') {
        // What the page's script threw, in the words of a Playwright failure. No stack: the script did not compile.
        const message = result.errorMessage || 'The script threw.';
        answer = { ok: false, code: 'PAGE_ERROR', error: `page.evaluate: ${message}${result.errorStack ? '' : ' browser_evaluate takes one JavaScript expression: wrap statements in a function, (() => { …; return value; })().'}`,
          ...(result.errorStack ? { errorStack: result.errorStack } : {}) };
      }
      throw Object.assign(new Error(result.code || 'OPERATION_FAILED'), { answer, ...(NOTHING_RAN.includes(result.code) ? { writeStarted: false } : {}) });
    };
    let outcome;
    try { outcome = evaluateGate?.run ? await evaluateGate.run({ session: s, req, execute }) : { result: await execute() }; }
    catch (error) { if (error?.answer) return error.answer; throw error; }
    if (outcome.paced?.pending) return { ok: true, paced: outcome.paced };
    return { ok: true, result: outcome.result === undefined ? null : outcome.result, ...(cut || {}), ...(outcome.paced ? { paced: outcome.paced } : {}) };
  }
  // The tab's page as the adapter knows it from both sides: what the agent was last shown and the extension's live
  // inventory (a page the tab moved to by itself).
  const pageUrls = (s, tab) => [s.tabs.get(tab)?.url, bridge.status().tabs.find(t => t.handle === tab)?.url].filter(url => typeof url === 'string' && url);
  // A click or a key press, held to the gate's rules before anything is sent (`writeRefusal`, answered as the publish
  // gate's 409). An extension older than 1.10.0 clicks with a bare el.click() and every extension presses with a
  // synthetic key event, and neither reaches the X publish gate, the write queue or the money guard of SynaBun's own
  // browser: server.js refuses a loop's Enter on X always, and its click on X while the extension cannot guard clicks
  // (`guarded`: it runs 1.10.0 or later, guardsClicks). Without a gate nothing is refused (tests of the adapter alone).
  function writeRefusal(s, req, tab, op, key, guarded = false) {
    if (typeof evaluateGate?.writeRefusal !== 'function') return null;
    const refusal = evaluateGate.writeRefusal({ session: s, req, tabId: tab, op, ...(op === 'press' ? { key } : {}), urls: pageUrls(s, tab), guarded });
    return refusal ? { ok: false, ...refusal } : null;
  }
  // ── The guarded click (Browser Bridge 1.10.0, protocol.js GUARDED_SINCE) ──
  // Every click of an extension that has it is guarded in the page, in the same synchronous step as the click:
  // by default a money control or a link to a money address is refused on any page, the owner's own included. A loop's click on X
  // takes two steps, which the server's gate runs (evaluateGate.click: its write queue, its pacing and the X publish
  // gate between them): 'inspect' (the target's engagement class, and a ref to that very element), then 'approve' (the
  // element clicked only while it is still that class, and while the publish gate lets the composer go). Every other
  // click is one step, 'check'. Without the gate's `click` (tests of the adapter alone) every click is one step.
  const guardsClicks = () => compareVersions(bridge.status().extensionVersion, GUARDED_SINCE) >= 0;
  // One guarded command. Answers { clicked, answer, ... }: `clicked` true (the element was clicked), false (certainly
  // not: inspected, refused by the guard, or refused before the page acted) or null (not known: an answer that came
  // after the click may have happened); `answer` is the route's answer when this step is the last. 'inspect' adds
  // `inspected`, `engagementClass` and `guardRef`; a refusal adds `refused` and, for the publish gate, `decision`.
  // A transport failure throws (the route answers it; `notSent` says the command never left).
  async function clickStep(s, owner, tab, req, args) {
    const approving = args.guard === 'approve';
    // A click that waited its turn runs only in the tab this request named, if the agent still holds it.
    if (sessions.get(s.id) !== s || !ownsTab(s, owner, tab)) return { clicked: false, answer: { ...safeError({ code: 'TAB_CLOSED' }), actionStarted: false } };
    // Re-read on approval after pacing. Never take this argument from the caller.
    if (!moneyGuardActive(s) && compareVersions(bridge.status().extensionVersion, MONEY_GUARD_SINCE) >= 0) args.moneyGuard = false;
    const result = finish(s, tab, await send('click', tab, owner, args, req));
    if (!result.ok) {
      const certain = args.guard === 'inspect' || NOT_CLICKED.includes(result.code);
      const answer = approving && result.code === 'STALE_REF' ? { ok: false, code: 'STALE_REF', error: CLICK_TARGET_REPLACED, staleTarget: true } : worded(result);
      return { clicked: certain ? false : null, answer: certain ? { ...answer, actionStarted: false } : answer };
    }
    const { guarded, value: _value, ...page } = result;
    // A link with `download`: the extension downloaded it in place of a click (an action all the same).
    if (guarded !== true) return { clicked: true, answer: result };
    const outcome = guardOutcome(result);
    if (!outcome) return { clicked: null, answer: { ...safeError({ code: 'OPERATION_FAILED' }) } };
    if (outcome.clicked) return { clicked: true, answer: page };
    if (outcome.inspected) {
      if (args.guard !== 'inspect' || typeof outcome.guardRef !== 'string' || !outcome.guardRef) return { clicked: false, answer: { ...safeError({ code: 'OPERATION_FAILED' }), actionStarted: false } };
      return { clicked: false, inspected: true, engagementClass: typeof outcome.engagementClass === 'string' ? outcome.engagementClass : '', guardRef: outcome.guardRef, answer: page };
    }
    const money = outcome.refused === 'money' || outcome.refused === 'money_url';
    const decision = outcome.refused === 'x_gate' ? gateDecision(outcome.decision) : null;
    const composeState = outcome.composeState && typeof outcome.composeState === 'object' ? outcome.composeState : null;
    const refusal = money && approving ? { error: CLICK_TARGET_PAID, moneyGuard: true }
      : outcome.refused === 'money' ? moneyClickRefusal(String(outcome.label ?? '').slice(0, 60))
      : outcome.refused === 'money_url' ? moneyLinkRefusal(String(outcome.url ?? ''))
      : outcome.refused === 'changed' ? { error: CLICK_TARGET_CHANGED, staleRef: true }
      : xPublishRefusal(decision, composeState);
    return { clicked: false, refused: outcome.refused, ...(decision ? { decision } : {}), answer: { ok: false, ...refusal, actionStarted: false } };
  }
  async function guardedClick(s, owner, tab, args, req) {
    // The extension's version and the agent's hold on the tab, before anything is sent or waited for.
    bridge.authorize('click', tab, agent(owner), { ...args, guard: 'check' });
    const target = {};
    for (const k of ['ref', 'selector', 'nthMatch']) if (args[k] !== undefined) target[k] = args[k];
    const steps = {
      check: () => clickStep(s, owner, tab, req, { ...target, guard: 'check' }),
      inspect: () => clickStep(s, owner, tab, req, { ...target, guard: 'inspect' }),
      // The element 'inspect' named (its ref), still of the class it had, held to the publish gate when `xGate`.
      approve: ({ guardRef, approve, publish, xGate }) => clickStep(s, owner, tab, req, { guard: 'approve', ref: guardRef, approve, publish, xGate: xGate === true }),
    };
    if (typeof evaluateGate?.click !== 'function') return (await steps.check()).answer;
    return evaluateGate.click({ session: s, req, tabId: tab, urls: pageUrls(s, tab), selector: typeof args.selector === 'string' ? args.selector : '', ...steps });
  }
  // ── The extension's fixed readers (1.5.0): protocol.js READER_IDS, run by id, never a script ──
  const readsReaders = () => compareVersions(bridge.status().extensionVersion, READS_SINCE) >= 0;
  const coded = result => Object.assign(new Error(result?.code || 'OPERATION_FAILED'), { code: result?.code || 'OPERATION_FAILED', detail: errorDetail(result), answer: worded(result) });
  async function read(s, owner, tab, args, req = null) {
    const result = finish(s, tab, await send('read', tab, owner, args, req));
    if (!result.ok) throw coded(result);
    return result;
  }
  // A reader's JSON answer (what an extractor returned), parsed; one cut for length is a refusal, never half an answer.
  function valueOf(result) {
    if (result.truncated) throw Object.assign(new Error('READER_FAILED'), { code: 'READER_FAILED', answer: { ok: false, code: 'READER_FAILED', error: `READER_FAILED: what the page shows is larger than one answer (${result.valueLength} characters of JSON). Read fewer items, or narrow the page first.` } });
    try { return JSON.parse(result.value); } catch { fail('OPERATION_FAILED'); }
  }
  // browser_content format "text" (GET /content): the page's innerText, paged as the Playwright route pages it.
  async function contentText(s, owner, tab, body, req) {
    if (!readsReaders()) {
      // An extension from before the readers: its own content command, as it always answered.
      const args = {};
      for (const k of ['selector', 'maxChars', 'offset']) if (body[k] !== undefined && body[k] !== null && body[k] !== '') args[k] = k === 'selector' ? String(body[k]) : Number(body[k]);
      return finish(s, tab, await send('content', tab, owner, args, req));
    }
    const selector = typeof body.selector === 'string' && body.selector ? body.selector : undefined;
    let result;
    try { result = await read(s, owner, tab, { reader: 'page.text', ...(selector ? { selector } : {}) }, req); }
    catch (error) { if (['NO_MATCH', 'AMBIGUOUS_TARGET', 'INVALID_SELECTOR'].includes(error.code)) return { ok: false, code: error.code, error: SELECTOR_ONE }; throw error; }
    const page = pageOf(result.text || '', body, TEXT_PAGE_DEFAULT, '\n');
    return { ok: true, url: result.url, title: result.title ?? '', text: page.text, totalChars: page.totalChars, ...(selector ? { selector } : {}),
      ...(result.truncated ? { sourceTruncated: true, sourceChars: result.valueLength } : {}) };
  }
  // browser_content format "markdown" (GET /markdown): the page's main content as HTML, read by the same page function
  // the Playwright route runs (lib/browser-extraction.js contentHtmlOf, shipped as the reader 'page.html'), turned into
  // Markdown by the same converter, paged the same way.
  async function contentMarkdown(s, owner, tab, body, req) {
    if (!readsReaders()) fail('EXTENSION_RELOAD_REQUIRED');
    if (typeof htmlToMarkdown !== 'function') throw unsupported('Markdown is unavailable in this server build.');
    const selector = typeof body.selector === 'string' && body.selector ? body.selector : undefined;
    let result;
    try { result = await read(s, owner, tab, { reader: 'page.html', ...(selector ? { selector } : {}) }, req); }
    catch (error) { if (['NO_MATCH', 'AMBIGUOUS_TARGET', 'INVALID_SELECTOR'].includes(error.code)) return { ok: false, code: error.code, error: SELECTOR_ONE }; throw error; }
    const html = result.text || '';
    if (!html) return { ok: true, url: result.url, title: result.title ?? '', markdown: '', tokens: 0 };
    const markdown = htmlToMarkdown(html);
    const page = pageOf(markdown, body, MARKDOWN_PAGE_DEFAULT, '\n\n');
    return { ok: true, url: result.url, title: result.title ?? '', markdown: page.text, tokens: Math.ceil(page.totalChars / 4), totalChars: page.totalChars, ...(selector ? { selector } : {}),
      ...(result.truncated ? { sourceTruncated: true, sourceChars: result.valueLength } : {}) };
  }
  // The paged extraction (POST /extract), as lib/browser-extraction.js runBrowserExtraction runs it on a Playwright
  // page: read, merge and dedupe, scroll, wait until the feed shows something new (or its loading marker ends), read
  // again; the same options, limits, stop reasons and answer. Here the reads and the scroll are the extractor's fixed
  // reader (`body.extractor`, one of protocol.js PAGED_READERS); the `script` and `scrollTarget` the request also
  // carries are for the Playwright backend and are never sent anywhere.
  async function extract(s, owner, tab, body, req) {
    const id = body.extractor;
    if (typeof id !== 'string' || !PAGED_READERS.includes(id)) {
      return { ok: false, actionStarted: false, code: 'UNSUPPORTED_IN_EXTENSION_MODE',
        error: `UNSUPPORTED_IN_EXTENSION_MODE: the extension backend runs only its own fixed extractors, named by id (${PAGED_READERS.join(', ')}); this request names ${typeof id === 'string' ? JSON.stringify(id.slice(0, 64)) : 'none'}. No script was run.` };
    }
    const opts = {};
    for (const name of ['scrolls', 'minItems', 'maxItems', 'maxChars', 'timeoutMs', 'settleMs', 'scrollDistance']) {
      if (body[name] === undefined || body[name] === null) continue;
      const v = body[name];
      if (!Number.isInteger(v) || v < (name === 'scrolls' ? 0 : name === 'maxChars' ? 2 : 1)) return { ok: false, actionStarted: false, error: `${name} must be a ${name === 'scrolls' ? 'nonnegative' : 'positive'} integer` };
      opts[name] = v;
    }
    for (const name of ['fields', 'dedupeKeys']) {
      if (body[name] === undefined) continue;
      if (!Array.isArray(body[name]) || body[name].some(key => typeof key !== 'string' || !key)) return { ok: false, actionStarted: false, error: `${name} must be an array of nonempty strings` };
      opts[name] = body[name];
    }
    opts.scrollDirection = body.scrollDirection === -1 ? -1 : 1;
    opts.scrollIfEmpty = body.scrollIfEmpty === true;
    if (!readsReaders()) fail('EXTENSION_RELOAD_REQUIRED');
    bridge.authorize('read', tab, agent(owner), { reader: id });
    const scrolls = Math.min(Math.max(Math.trunc(opts.scrolls ?? 0), 0), 10), maxItems = Math.max(1, Math.trunc(opts.maxItems || 50));
    const dedupeKeys = opts.dedupeKeys || [], timeoutMs = Math.min(Math.max(opts.timeoutMs || EXTRACTION_TIMEOUT_MS, 1), 30000);
    const deadline = Math.min(now() + timeoutMs, Number.isFinite(req?.browserRequest?.deadline) ? req.browserRequest.deadline : Infinity);
    const signal = req?.browserRequest?.signal;
    const keyOf = item => { for (const key of dedupeKeys) if (item[key] !== null && item[key] !== undefined && item[key] !== '') return `${key}:${item[key]}`; return JSON.stringify(item); };
    const stop = (message, code) => Object.assign(new Error(message), { code, stopCode: code });
    const active = () => {
      if (signal?.aborted) throw stop('Extraction cancelled; collected items are preserved.', 'cancelled');
      if (now() >= deadline) throw stop('Extraction deadline reached; collected items are preserved.', 'deadline');
    };
    const readOnce = async () => {
      active();
      const result = await read(s, owner, tab, { reader: id }, req);
      const items = valueOf(result);
      if (!Array.isArray(items) || items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error('Extractor must return an array of objects.');
      return { items, loading: result.loading === true };
    };
    const collected = new Map();
    let raw = 0, scrollsUsed = 0, stopReason = 'scroll_limit', failureReason, dryRounds = 0, bonusRounds = 0;
    const merge = items => { raw += items.length; const before = collected.size; for (const item of items) collected.set(keyOf(item), item); return collected.size - before; };
    try {
      let { items } = await readOnce();
      for (let round = 0; ; round++) {
        active();
        const added = merge(items);
        const budget = budgetExtractionItems([...collected.values()], opts);
        if (budget.budgetReason) { stopReason = budget.budgetReason; break; }
        if (collected.size >= maxItems) { stopReason = 'max_items'; break; }
        if (opts.minItems && collected.size >= opts.minItems) { stopReason = 'min_items'; break; }
        if (opts.scrollIfEmpty && round === 0 && collected.size === 0) bonusRounds = 1;
        dryRounds = added ? 0 : dryRounds + 1;
        if (dryRounds >= 2) { stopReason = 'end_of_feed'; break; }
        if (round >= scrolls + bonusRounds) break;
        active();
        const distance = (opts.scrollDistance ?? 1200) * opts.scrollDirection;
        const scrolled = await read(s, owner, tab, { reader: id, step: 'scroll', distance: Math.min(100000, Math.abs(distance)), direction: distance < 0 ? 'up' : 'down' }, req);
        let loadingBefore = scrolled.loading === true;
        scrollsUsed++;
        // Wait, within settleMs, for the feed to show an item not seen yet (or for its loading marker to end).
        const until = Math.min(now() + Math.min(opts.settleMs ?? 3000, Math.max(1, deadline - now())), deadline);
        let next = null;
        for (;;) {
          await sleep(Math.max(1, Math.min(150, until - now())));
          const seen = await readOnce();
          loadingBefore ||= seen.loading;
          const fresh = seen.items.some(item => !collected.has(keyOf(item)));
          if (!seen.loading && (fresh || loadingBefore)) { next = seen.items; break; }
          if (now() >= until) {
            if (seen.loading) throw stop('Feed is still loading after the readiness deadline; collected items are preserved.', 'readiness_timeout');
            next = seen.items; break;
          }
        }
        items = next;
      }
    } catch (error) {
      if (error?.code === 'NOT_OWNED' || error?.code === 'TAB_CLOSED' && !collected.size) throw error;
      stopReason = ['deadline', 'cancelled', 'readiness_timeout'].includes(error?.stopCode) ? error.stopCode : 'extraction_error';
      failureReason = error?.answer?.error || (error?.code && !error.stopCode ? safeError(error).error : error?.message) || 'Extraction failed.';
    }
    const budget = budgetExtractionItems([...collected.values()], opts);
    const outcome = { ...budget, raw, scrollsUsed, stopReason: budget.budgetReason || stopReason, partial: !!failureReason && collected.size > 0,
      ...(failureReason ? { failureReason, ...(collected.size === 0 ? { error: failureReason } : {}) } : {}) };
    return { ok: !outcome.error, url: s.tabs.get(tab)?.url || '', ...outcome };
  }
  // A read-only script the MCP tools tagged with the id of the extension's fixed reader that does the same
  // (`body.extractor`; mcp-server/src/tools/browser-readers.ts): that reader runs, and the script never does. An id the
  // extension does not have is refused (never "run the script instead"). Only an extension from before the readers
  // gets the script, as browser_evaluate, exactly as before (Allow User Scripts and the publish gate apply).
  async function evaluateReader(s, owner, tab, body, req) {
    const id = body.extractor;
    if (typeof id !== 'string' || !READER_IDS.includes(id) || PAGED_READERS.includes(id) || ['page.text', 'page.html'].includes(id)) {
      return { ok: false, code: 'INVALID_MESSAGE', error: `INVALID_MESSAGE: ${typeof id === 'string' ? JSON.stringify(id.slice(0, 64)) : 'This value'} is not one of the extension's one-shot readers. Nothing was run.` };
    }
    try { return { ok: true, result: valueOf(await read(s, owner, tab, { reader: id }, req)) }; }
    catch (error) { if (error?.answer) return error.answer; throw error; }
  }
  // browser_session "front" (POST /sessions/:id/front): the extension selects the agent's own tab in its window
  // (chrome.tabs.update, never chrome.windows.update) and reads the page's visibilityState with a fixed function. The
  // answer has the Playwright route's shape ({ ok, tabId, url, method, before, visibilityState, visible, waitedMs }),
  // plus `windowFocused: false`. An extension from before the command is never sent it (it would end the connection on
  // a command it does not know) and never answered as if it had worked: EXTENSION_RELOAD_REQUIRED with the versions.
  // `raise` (RAISE_SINCE, 1.8.0): the extension may also restore and focus the window when the page still reads hidden;
  // the answer then carries `raised` and `windowFocused` as the extension reported them. A raise is never sent to an
  // older extension (its protocol refuses a front with arguments) and never quietly dropped to a plain front: it is
  // EXTENSION_RELOAD_REQUIRED with requiredVersion 1.8.0, and the caller decides (the automatic rule falls back on
  // purpose, and says so).
  async function front(s, owner, tab, { raise = false, req = null } = {}) {
    const running = bridge.status().extensionVersion, required = raise ? RAISE_SINCE : FRONT_SINCE;
    if (compareVersions(running, required) < 0) {
      return { ok: false, code: 'EXTENSION_RELOAD_REQUIRED', error: `EXTENSION_RELOAD_REQUIRED: ${frontNeedsUpdate(running, required)}`, tabId: tab,
        requiredVersion: required, ...(running ? { extensionVersion: running } : {}) };
    }
    const result = worded(finish(s, tab, await send('front', tab, owner, raise ? { raise: true } : {}, req)));
    const raised = raise && result.raised === true;
    const how = { tabId: tab, method: raised ? FRONT_RAISE_METHOD : FRONT_EXTENSION_METHOD, windowFocused: raised && result.windowFocused === true,
      ...(raise ? { raised } : {}) };
    if (!result.ok) {
      const { url: _url, title: _title, raised: _r, windowFocused: _w, ...refusal } = result;
      return { ...refusal, ...how };
    }
    return { ok: true, ...how, url: result.url, ...(typeof result.title === 'string' ? { title: result.title } : {}), before: result.before || 'unknown',
      visibilityState: result.visibilityState, visible: true, waitedMs: result.waitedMs ?? 0 };
  }
  // browser_x_compose_state (POST /sessions/:id/x-compose-state): the fixed reader 'x.compose_state' in the agent's own
  // tab, in the isolated world, without "Allow User Scripts". The answer has the Playwright route's shape: { ok: true,
  // result } with the probe's object (null when the page answered nothing). An extension from before the reader
  // (READER_SINCE) is never sent it (it would end the connection on an id it does not know) and never answered as if it
  // had read: EXTENSION_RELOAD_REQUIRED with the versions, as `front` answers.
  async function composeState(s, owner, tab, req) {
    const running = bridge.status().extensionVersion, required = READER_SINCE[X_COMPOSE_STATE_READER];
    if (compareVersions(running, required) < 0) {
      return { ok: false, code: 'EXTENSION_RELOAD_REQUIRED', error: `EXTENSION_RELOAD_REQUIRED: ${composeStateNeedsUpdate(running, required)}`,
        requiredVersion: required, ...(running ? { extensionVersion: running } : {}) };
    }
    try { return { ok: true, result: valueOf(await read(s, owner, tab, { reader: X_COMPOSE_STATE_READER }, req)) }; }
    catch (error) { if (error?.answer) return error.answer; throw error; }
  }
  // The automatic raise (AUTO_RAISE_HOSTS). Before `op` on the agent's own tab: null when nothing is to be said (not
  // such a host or action, the owner's page, confirmed visible within AUTO_RAISE_FRESH_MS, or front worked), else
  // `{ notice, ... }` for the action's answer. Never refuses the action: whatever happens here, the action runs.
  // Cost: nothing for any other site; for a WhatsApp tab one front command (two reads of the page, no effect when the
  // tab is already shown) at most every AUTO_RAISE_FRESH_MS, and a raise only when the page reads hidden.
  const shownAt = new Map(), warnedOld = new Set();
  async function autoRaise(s, owner, tab, op, req = null) {
    if (!AUTO_RAISE_OPS.includes(op) || owner === OWNER_PAGE || !ownsTab(s, owner, tab) || !autoRaiseHost(s.tabs.get(tab)?.url)) return null;
    const seen = shownAt.get(tab);
    if (seen !== undefined && now() - seen < AUTO_RAISE_FRESH_MS) return null;
    const running = bridge.status().extensionVersion;
    if (compareVersions(running, FRONT_SINCE) < 0) {
      // Nothing to probe with: said once per tab, so a long WhatsApp run is not filled with it.
      if (warnedOld.has(tab)) return null;
      warnedOld.add(tab);
      return { notice: `WhatsApp tab may be hidden: SynaBun could not check or bring it forward, because the paired browser runs Browser Bridge ${running || 'older than ' + FRONT_SINCE} and this needs ${RAISE_SINCE}. A hidden WhatsApp page draws only some rows and a Send can stall. The owner updates the extension in SynaBun Settings → Browser.`, autoRaise: 'unsupported' };
    }
    let active = false;
    try { active = typeof userActive === 'function' && userActive() === true; } catch {}
    const canRaise = compareVersions(running, RAISE_SINCE) >= 0;
    let answer;
    try { answer = await front(s, owner, tab, { raise: canRaise && !active, req }); } catch (error) { answer = safeError(error); }
    if (answer?.ok) {
      shownAt.set(tab, now());
      try { log({ command: 'autoRaise', tab: null, code: answer.raised ? 'RAISED' : 'SHOWN' }); } catch {}
      return null;
    }
    shownAt.delete(tab);
    const code = typeof answer?.code === 'string' ? answer.code : 'OPERATION_FAILED';
    try { log({ command: 'autoRaise', tab: null, code }); } catch {}
    const why = !canRaise ? ` Browser Bridge ${running} only selects the tab; ${RAISE_SINCE} also restores and focuses the window (the owner updates it in SynaBun Settings → Browser).`
      : active ? ' The owner is using the mouse or keyboard right now, so the window was not raised; the next action tries again.'
      : answer?.raised ? ' The window was restored and focused, and the page still reads hidden (another Space, or the operating system kept it back).'
      : '';
    const state = typeof answer?.visibilityState === 'string' ? ` (visibilityState "${answer.visibilityState}")` : '';
    return { notice: `WhatsApp tab is hidden${state}: SynaBun could not bring it forward [${code}], so this action ran on a hidden page, where WhatsApp draws only some message rows and a Send can stall.${why}`,
      autoRaise: 'failed', autoRaiseCode: code };
  }
  // Every agent operation: the automatic raise first (AUTO_RAISE_HOSTS; only on a connected bridge, so a closed browser
  // is started by the operation itself), then the operation. A raise that did not work never stops the operation: its
  // answer carries `visibilityNotice` (the MCP tools show it after their own text).
  async function operation(s, owner, tab, action, body = {}, req = null) {
    const op = aliases[action] || action;
    if (!AUTO_RAISE_OPS.includes(op) || !bridge.status().connected || !s?.tabs?.has(tab)) return operate(s, owner, tab, action, body, req);
    const raising = await autoRaise(s, owner, tab, op, req);
    const result = await operate(s, owner, tab, action, body, req);
    return raising && result && typeof result === 'object' ? { ...result, visibilityNotice: raising.notice, autoRaise: raising.autoRaise, ...(raising.autoRaiseCode ? { autoRaiseCode: raising.autoRaiseCode } : {}) } : result;
  }
  async function operate(s, owner, tab, action, body = {}, req = null) {
    // A browser that was closed is started again (its bridge connects); the tab this call names went with it, so the
    // answer is then TAB_CLOSED below and the agent opens a new one (browser_session create), which finds it running.
    await ready(requestWait(req));
    if (!s || !tab || !s.tabs.has(tab)) fail('TAB_CLOSED');
    if (!ownsTab(s, owner, tab)) fail('NOT_OWNED');
    const op = aliases[action] || action;
    // browser_session "front" (Page.bringToFront on the other backends): the extension's own command (1.7.0), with
    // `raise` (1.8.0) when the caller asks for it.
    if (op === 'front') return front(s, owner, tab, { raise: body.raise === true || body.raise === 'true' });
    if (!supported.has(op)) throw unsupported('This operation is not supported by the extension backend. No debugger is attached; page JavaScript runs through browser_evaluate only.');
    if (op === 'evaluate' && body.extractor !== undefined && body.extractor !== null && readsReaders()) return evaluateReader(s, owner, tab, body, req);
    if (op === 'evaluate') return evaluate(s, owner, tab, body, req);
    if (op === 'x-compose-state') return composeState(s, owner, tab, req);
    if (op === 'content') return contentText(s, owner, tab, body, req);
    if (op === 'markdown') return contentMarkdown(s, owner, tab, body, req);
    if (op === 'extract') return extract(s, owner, tab, body, req);
    let shot;
    if (op === 'screenshot') {
      shot = parseScreenshotOptions(body);
      if (shot.fullPage || shot.width || shot.height || ['selector', 'ref', 'clip', 'region'].some(k => body[k])) throw unsupported('Only the visible viewport can be captured: the extension has no debugger for viewport emulation, element crops or full-page capture. Use maxWidth to downscale the captured image.');
      if (shot.path && screenshotPathRefusal(shot.path, { dataHome })) fail('SCREENSHOT_PATH_REFUSED');
    }
    if (op === 'wait' && body.loadState) {
      // A load-state wait (extension 1.4.0 and later): 'load' and 'networkidle', and from 1.5.0 'domcontentloaded' (the
      // document's readyState, read by a fixed function), for the tab, not for an element (as in the Playwright route,
      // a selector sent with it is not used). None of them needs "Allow User Scripts".
      if (!LOAD_STATES.includes(body.loadState)) return { ok: false, error: 'Invalid loadState. Use: load, domcontentloaded, networkidle' };
      const timeout = milliseconds(body.timeout, NETWORK_IDLE_TIMEOUT_MAX);
      return worded(finish(s, tab, await send('wait', tab, owner, { loadState: body.loadState, ...(timeout ? { timeout } : {}) }, req)));
    }
    if (op === 'snapshot' && body.mode && body.mode !== 'ai') throw unsupported('Extension snapshots support mode="ai" (DOM refs) only.');
    if (HISTORY.includes(op)) {
      // Back and forward take no arguments on the wire; the server and the extension check the landing page.
      bridge.authorize(op, tab, agent(owner), {});
      try { return finish(s, tab, await send(op, tab, owner, {}, req)); }
      catch (error) { if (error?.code === 'SITE_NOT_APPROVED') error.reason = HISTORY_DESTINATION; throw error; }
    }
    const args = {};
    for (const k of argumentKeys) if (body[k] !== undefined && body[k] !== null) args[k] = ['nthMatch', 'distance', 'maxChars', 'offset', 'timeout'].includes(k) ? Number(body[k]) : body[k];
    // The money guard on an address (Browser Bridge has no network layer under it: moneyAddress also reads the host).
    if (op === 'navigate' && moneyGuardActive(s) && typeof args.url === 'string' && moneyAddress(args.url)) return { ok: false, ...moneyNavigationRefusal(args.url), actionStarted: false };
    if (op === 'click' || op === 'press') {
      const refusal = writeRefusal(s, req, tab, op, args.key, guardsClicks());
      if (refusal) return refusal;
    }
    if (op === 'click' && guardsClicks()) return guardedClick(s, owner, tab, args, req);
    if (op === 'snapshot') {
      // An extension with the readers pages its snapshot (offset, default 0) and says how long it is; an older one
      // never gets an offset (it would not know what to answer with).
      if (readsReaders()) args.offset = Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0; else delete args.offset;
      const result = finish(s, tab, await send('snapshot', tab, owner, args, req));
      if (!result.ok || result.snapshotTotal === undefined) return result;
      const { snapshotTotal, snapshotNext, ...rest } = result, more = snapshotNext < snapshotTotal;
      return { ...rest, snapshotBudgetApplied: true, snapshotOffset: args.offset, snapshotTotalChars: snapshotTotal, ...(more ? { snapshotTruncated: true, snapshotNextOffset: snapshotNext } : {}) };
    }
    let upload;
    if (op === 'upload') {
      bridge.authorize(op, tab, agent(owner), args);
      upload = uploadFiles(body.filePaths);
      args.files = upload.names;
    }
    const result = finish(s, tab, await send(op, tab, owner, args, req, upload));
    if (op === 'upload' && result.ok && !result.files) {
      // A still-loaded 1.3.0 extension may already have dispatched events. Do not replay it.
      return { ok: false, error: 'The extension returned no file details. Check the page before retrying and reload SynaBun Browser Bridge.' };
    }
    if (op === 'wait' && result.ok) result.state = body.state || 'visible';
    if (op === 'screenshot' && result.ok) {
      const raw = Buffer.from(result.base64, 'base64'), meta = await sharp(raw).metadata();
      const format = (body.format || shot.path) ? shot.inlineFormat : 'png';
      const imageWidth = Math.max(1, Math.min(meta.width, shot.maxWidth || meta.width, 8192));
      const image = sharp(raw).resize({ width: imageWidth, withoutEnlargement: true });
      const data = await (format === 'jpeg' ? image.jpeg({ quality: shot.quality }) : image.png()).toBuffer();
      let savedPath;
      if (shot.save) {
        const file = sharp(raw);
        const bytes = await (shot.fileFormat === 'jpeg' ? file.jpeg({ quality: shot.fileQuality }) : file.png()).toBuffer();
        const target = shot.path || defaultScreenshotPath({ dataHome, pageUrl: s.tabs.get(tab)?.url, width: meta.width, height: meta.height, format: shot.fileFormat });
        savedPath = writeScreenshotFile(target, bytes, { dataHome });
      }
      return { ok: true, data: data.toString('base64'), mime: `image/${format}`, url: s.tabs.get(tab)?.url || '', title: s.tabs.get(tab)?.title || '',
        width: meta.width, height: meta.height, imageWidth, imageHeight: Math.round(meta.height * imageWidth / meta.width), fullPage: false, ...(savedPath ? { savedPath } : {}) };
    }
    return result;
  }
  // Every URL an operation answers with passes the same filter as the session view; a page off the approved sites
  // gives neither its URL nor its title.
  function finish(s, tab, result) {
    if (result.ok && typeof result.url === 'string') {
      const shown = agentUrl(result.url, bridge.status());
      if (shown !== result.url) { result = { ...result, url: shown }; delete result.title; }
      if (s.tabs.has(tab)) { s.tabs.get(tab).url = shown; if (typeof result.title === 'string') s.tabs.get(tab).title = shown ? result.title : ''; }
    }
    return result;
  }
  async function describeError(error) {
    const body = safeError(error);
    if (body.code === 'EXTENSION_NOT_CONNECTED' || body.code === 'NOT_CONNECTED') {
      // The handshake carries no paired browser/profile identity. Only the connection can be checked live. An unpaired
      // or paused bridge is fixed in SynaBun, not from the extension's popup (which a paused bridge refuses): the advice
      // says so (review round 3, I7b).
      const status = bridge.status();
      const advice = status.connected ? 'The extension has reconnected. Retry the browser tool.'
        : status.paired === false ? 'The SynaBun browser extension is not paired. Pair it in SynaBun Settings → Browser (Start pairing), then retry the browser tool.'
        : status.paused === true ? 'The browser extension bridge is paused: it was disconnected in SynaBun Settings → Browser. Resume it there (Reconnect), then retry the browser tool.'
        // What SynaBun did about a closed browser (lib/browser-extension-launch.js): what it started or found, how long.
        : typeof error?.reason === 'string' && error.reason ? error.reason
        : connectionAdvice();
      body.error = `${body.code}: ${advice}`;
    }
    return body;
  }
  async function denied(res, error) {
    const body = await describeError(error);
    if (body.code === 'UNSUPPORTED_IN_EXTENSION_MODE') body.error = `${body.code}: ${error.message}`;
    else if (body.code === 'SITE_NOT_APPROVED' && typeof error.reason === 'string') body.error = `${body.code}: ${error.reason}`;
    return res.status(body.code === 'TAB_CLOSED' ? 410 : body.code === 'EXTENSION_NOT_CONNECTED' || body.code === 'NOT_CONNECTED' ? 503 : 403).json(body);
  }
  async function middleware(req, res, next) {
    const match = req.path.match(/^\/sessions\/([A-Za-z0-9_-]+)(?:\/(.*))?$/);
    const s = match && sessions.get(match[1]);
    const relevant = s?._profileMode === 'extension' || selected(req) && (req.path === '/acquire' || req.path === '/release' || req.path === '/sessions' && req.method === 'POST' || match && !s);
    if (!relevant) return next();
    try {
      const who = caller(req);
      if (who.automation && (!who.id || who.status !== 'verified')) fail('AUTH_FAILED');
      if (!who.automation && !ownerPage(req)) fail('AUTH_FAILED');
      const owner = who.id || OWNER_PAGE;
      if (req.method === 'POST' && ['/sessions', '/acquire'].includes(req.path)) {
        if (who.automation && ownerOnlyCreateFields(req.body).length) fail('PERMISSION_REQUIRED');
        const adopt = req.body?.takeOverTab;
        if (adopt !== undefined && adopt !== null && typeof adopt !== 'string') fail('INVALID_MESSAGE');
        const acq = await acquire(owner, 'interactive', { adopt: adopt || undefined, waitMs: requestWait(req) });
        const created = sessions.get(acq.browserSessionId);
        if (req.body?.url && req.body.url !== 'about:blank') {
          // A create whose URL does not open leaves nothing behind: the tab it opened is closed (a tab it took over goes
          // back to the owner, open), and the answer says so. A tab the agent already held is left as it was.
          let nav, failure = null;
          try { nav = await operation(created, owner, acq.browserTabId, 'navigate', { url: req.body.url }); } catch (error) { failure = error; }
          if (failure || !nav?.ok) {
            const body = failure ? await describeError(failure) : { ...safeError(nav), ...(typeof nav?.error === 'string' ? { error: nav.error } : {}), ...(nav?.moneyGuard ? { moneyGuard: true } : {}) };
            let released = false;
            if (!acq.reused) { try { await release(acq.browserSessionId, owner, acq.browserTabId); released = true; } catch {} }
            const closing = acq.reused ? 'Your tab stays as it was.' : released ? (adopt ? 'The taken-over tab went back to the owner, open; you hold no tab from this create.' : 'The tab this create opened was closed; nothing was left open.') : 'The tab this create opened could not be closed (the extension did not answer); it stays yours: close it with browser_session close.';
            try { log({ command: 'create', tab: null, code: body.code, ...(errorDetail(body) ? { detail: errorDetail(body) } : {}) }); } catch {}
            return res.status(body.code === 'EXTENSION_NOT_CONNECTED' || body.code === 'NOT_CONNECTED' ? 503 : 403)
              .json({ ...body, error: `${body.error} ${closing}`, tabReleased: released, ...(acq.reused || !released ? { sessionId: acq.browserSessionId, tabId: acq.browserTabId } : {}) });
          }
        }
        return res.json({ ok: true, sessionId: acq.browserSessionId, tabId: acq.browserTabId, profileMode: 'extension', url: created.tabs.get(acq.browserTabId)?.url, wsEndpoint: null, shared: true, ...(adopt ? { tookOver: true } : {}) });
      }
      if (req.path === '/release' && req.method === 'POST') {
        if (req.body?.clientId !== owner) fail('NOT_OWNED');
        for (const s of sessions.values()) if (s._profileMode === 'extension') await release(s.id, owner);
        return res.json({ ok: true });
      }
      if (!s) fail('TAB_CLOSED');
      if (req.method === 'DELETE' && !match[2]) {
        if (who.automation && !s._tabOwners.has(owner)) fail('NOT_OWNED');
        const onlyTab = req.query?.tabId;
        const releasedTabIds = [...s.tabs.keys()].filter(tab => (!onlyTab || tab === onlyTab) && (!who.automation || ownsTab(s, owner, tab)));
        if (who.automation || onlyTab) await release(s.id, owner, onlyTab); else await destroy(s.id);
        return res.json({ ok: true, profileMode: 'extension', sessionKept: sessions.has(s.id), releasedTabIds,
          ...(onlyTab ? { releasedTabId: onlyTab } : {}) });
      }
      const body = { ...req.query, ...req.body };
      const tab = body.tabId || s._tabOwners.get(owner);
      if (!['GET', 'POST'].includes(req.method)) throw unsupported('Tab management is through the extension popup.');
      // Every extension session endpoint is intercepted, including CDP, raw screenshot and UI routes.
      const result = await operation(s, owner, tab, match[2], body, req);
      return res.status(statusOf(result)).json(result);
    } catch (error) {
      const command = supported.has(match?.[2]) || match?.[2] === 'front' ? match[2] : req.method === 'POST' && ['/sessions', '/acquire'].includes(req.path) ? 'create' : 'session', said = safeError(error);
      // An answer of its own (the request's deadline left no time to send the command: 408, nothing sent).
      if (error?.code === 'BROWSER_DEADLINE_EXCEEDED' && error.answer) {
        try { log({ command, tab: null, code: 'TIMEOUT' }); } catch {}
        return res.status(statusOf(error.answer)).json(error.answer);
      }
      try { log({ command, tab: null, code: said.code, ...(errorDetail(said) ? { detail: errorDetail(said) } : {}) }); } catch {}
      return denied(res, error);
    }
  }
  return { acquire, describeError, release, destroy, sync, operation, middleware, agent, session, ownerTabs, ownsTab };
}
