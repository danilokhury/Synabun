// ═══════════════════════════════════════════
// SynaBun — bringing a run's own tab to the front (browser_session action "front")
// ═══════════════════════════════════════════
//
// Every tab SynaBun opens is opened in the background (lib/browser-background-tab.js), so an automation never
// brings the browser window forward or switches the user's macOS Space. A page in a background tab is hidden: on a
// MoreLogin browser its document.visibilityState is 'hidden' (2026-12-04), Chromium throttles it, and some pages draw
// nothing there (WhatsApp Web's message list stayed at one row for 44 s in a group). This module is the one place a
// tab is selected on purpose, and only when the caller asks for it (POST /api/browser/sessions/:id/front): never on
// create or navigate.
//
// The call is Page.bringToFront, the only CDP command that selects a tab. In Chromium it is WebContents::Activate()
// plus Focus(), and Activate goes through the browser's ActivateContents, which selects the tab in its tab strip AND
// activates its window. So, inferred from Chromium's implementation and not measured on a MoreLogin browser yet: the
// browser window is raised and its application activated at the operating-system level; on macOS it comes forward
// and, with "When switching to an application, switch to a Space with open windows for the application" on (the
// default), the Space switches to the window's. CDP has no command that selects a tab without that (Target.activateTarget
// is the same Activate without the Focus). The tool description says so; tests/browser-tab-front-window.browser.mjs
// measures it on a real window when asked to (SYNABUN_HEADFUL_TESTS=1).
//
// The answer says what the page reports afterwards (document.visibilityState, polled for `settleMs`), so a caller can
// tell "selected and visible" from "selected, but the window is minimized or hidden" (still 'hidden': TAB_NOT_VISIBLE).

import { noteBroughtToFront } from './browser-background-tab.js';

export const FRONT_METHOD = 'Page.bringToFront';
// How long the page gets to report itself visible after the call.
export const FRONT_SETTLE_MS = 2000;
// How long the command itself and one read of the page may take.
const FRONT_STEP_MS = 5000;
const READ_MS = 1500;

/** A refusal of the front call, with its code and what was read. */
export class TabFrontError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'TabFrontError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const within = (work, ms, what) => {
  let timer;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
};

/** The page's document.visibilityState ('visible', 'hidden', 'prerender'), or 'unknown' when it does not answer in time. */
export async function readVisibility(page, { timeoutMs = READ_MS } = {}) {
  try {
    const state = await within(() => page.evaluate(() => document.visibilityState), timeoutMs, 'reading the page visibility');
    return typeof state === 'string' && state ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Select `page`'s tab in its window with Page.bringToFront and report what the page says afterwards.
 * Resolves { method, before, visibilityState, visible: true, waitedMs } once the page reports 'visible' (within
 * `settleMs`). Rejects with TabFrontError: FRONT_FAILED when the browser refused or did not answer the command,
 * TAB_NOT_VISIBLE when it answered but the page still is not visible after `settleMs` (a minimized window, a hidden
 * browser application, or a page that does not answer: `visibilityState` says which reading it was).
 * The caller decides whose tab it is (server.js getTargetPage): this module never picks a tab.
 */
export async function bringTabToFront(page, { stepMs = FRONT_STEP_MS, settleMs = FRONT_SETTLE_MS, pollMs = 100, readMs = READ_MS, now = Date.now,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  if (!page || typeof page.bringToFront !== 'function') {
    throw new TabFrontError('This tab cannot be brought to the front: its browser offers no Page.bringToFront.', 'FRONT_UNSUPPORTED');
  }
  if (page.isClosed?.() === true) throw new TabFrontError('The tab is closed.', 'TAB_CLOSED');
  const before = await readVisibility(page, { timeoutMs: readMs });
  const started = now();
  try {
    await within(() => page.bringToFront(), stepMs, FRONT_METHOD);
  } catch (error) {
    throw new TabFrontError(`The browser did not bring the tab to the front (${FRONT_METHOD}: ${error?.message || error}). Nothing else was changed.`, 'FRONT_FAILED', { before, visibilityState: before });
  }
  // From here the tab is the selected one of its window, whatever the page reports.
  try { noteBroughtToFront(page); } catch { /* only the screenshot log's reading */ }
  let visibilityState = await readVisibility(page, { timeoutMs: readMs });
  while (visibilityState !== 'visible' && now() - started < settleMs) {
    await sleep(pollMs);
    visibilityState = await readVisibility(page, { timeoutMs: readMs });
  }
  const waitedMs = Math.max(0, now() - started);
  if (visibilityState !== 'visible') {
    throw new TabFrontError(
      `The tab is now the selected tab of its window, but the page still reports visibilityState "${visibilityState}" after ${waitedMs} ms: its window may be minimized, the browser application hidden, or the page not answering. Nothing else was changed; check the window, then call front again.`,
      'TAB_NOT_VISIBLE', { before, visibilityState, waitedMs, selected: true });
  }
  return { method: FRONT_METHOD, before, visibilityState, visible: true, waitedMs };
}
