// ═══════════════════════════════════════════
// SynaBun Neural Interface — the notice that launches keep failing on a browser profile: the page side
// ═══════════════════════════════════════════
//
// Asks GET /api/system/launch-blocks when the page starts and every time its sync socket connects, and is told of
// every change at once (`schedule:launch-blocked`, ui-sync.js). What launch-block-view.js says is drawn in the crash
// notice's shape (styles.css .update-check-toast, .crash-notice, .launch-block-notice: top right, so the bottom
// right stays the update toasts'), one notice per profile, once the loading screen is gone. It stays until a launch
// works on the profile again (the server then sends a list without it) or the owner dismisses it (POST
// /api/system/launch-blocks/dismiss, which tells every other window). Never asked by an invite guest and never
// drawn for one: /api/system is the owner's, and the server sends `schedule:` messages to the owner's pages only.
// An older server answers 404: then there is nothing to show.

import { on } from './state.js';
import { getLocale, t } from './i18n.js';
import { isGuest } from './ui-sync.js';
import { launchBlockView, readLaunchBlockNotices } from './launch-block-view.js';

const NOTICE_URL = '/api/system/launch-blocks';
const WRITE = Object.freeze({ 'Content-Type': 'application/json', 'X-SynaBun-UI': '1', Accept: 'application/json' });
const STACK_ID = 'launch-block-notices';

const translate = (key, params) => t(`launchBlock.${key}`, params);

let _wired = false;
let _asking = null;
let _guest = false;
let _notices = [];          // what the server last said
const _dismissed = new Set(); // dismissed here while the server is asked

const guestPage = () => _guest || isGuest();

function esc(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The loading screen covers the page while it starts: the notices wait for it to go. */
function whenPageShown(run) {
  const overlay = document.getElementById('loading-overlay');
  if (!overlay || overlay.classList.contains('hidden')) { run(); return; }
  const watch = new MutationObserver(() => {
    if (!overlay.classList.contains('hidden')) return;
    watch.disconnect();
    run();
  });
  watch.observe(overlay, { attributes: true, attributeFilter: ['class'] });
}

function stack() {
  let el = document.getElementById(STACK_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = STACK_ID;
    el.className = 'launch-block-stack';
    document.body.appendChild(el);
  }
  return el;
}

function card(view) {
  const el = document.createElement('div');
  el.className = 'update-check-toast crash-notice launch-block-notice';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', view.label);
  el.dataset.noticeId = view.id;
  el.innerHTML = `
      <div class="utc-icon utc-icon--err" aria-hidden="true">!</div>
      <div class="utc-body">
        <div class="utc-title">${esc(view.title)}</div>
        <div class="utc-sub">${esc(view.count)}</div>
        ${view.launches ? `<div class="utc-sub">${esc(view.launches)}</div>` : ''}
        ${view.error ? `<div class="crash-notice-lost-title">${esc(view.errorTitle)}</div><div class="utc-sub launch-block-error">${esc(view.error)}</div>` : ''}
        ${view.did ? `<div class="utc-sub launch-block-did">${esc(view.did)}</div>` : ''}
        <div class="crash-notice-lost-title">${esc(view.fixTitle)}</div>
        <div class="utc-sub">${esc(view.fix)}</div>
        <div class="update-notice-actions">${view.actions.map((item) => `<button class="action-btn action-btn--ghost crash-notice-btn" type="button" data-launch-block-action="${esc(item.id)}">${esc(item.label)}</button>`).join('')}</div>
      </div>`;
  el.querySelector('[data-launch-block-action="dismiss"]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    dismiss(view.id);
  });
  return el;
}

/** Draw exactly the notices that hold now: a card that is still wanted stays as it is (no flicker, focus kept). */
function draw() {
  const wanted = guestPage() ? [] : _notices.filter((notice) => !_dismissed.has(notice.id));
  const existing = document.getElementById(STACK_ID);
  if (!wanted.length) { existing?.remove(); return; }
  const host = stack();
  const keep = new Set(wanted.map((notice) => notice.id));
  for (const el of [...host.children]) if (!keep.has(el.dataset.noticeId)) el.remove();
  for (const notice of wanted) {
    const view = launchBlockView(notice, { t: translate, locale: getLocale() });
    if (!view) continue;
    const fresh = card(view);
    const old = [...host.children].find((el) => el.dataset.noticeId === notice.id);
    if (old) {
      // Same notice, newer numbers: its text is replaced in place.
      if (old.innerHTML !== fresh.innerHTML) {
        fresh.classList.add('show');
        old.replaceWith(fresh);
      }
    } else {
      host.appendChild(fresh);
      requestAnimationFrame(() => fresh.classList.add('show'));
    }
  }
}

function present(notices) {
  _notices = notices;
  for (const id of [..._dismissed]) if (!notices.some((notice) => notice.id === id)) _dismissed.delete(id);
  whenPageShown(draw);
}

/** Ask the server; an older server (404) or a guest (403) has nothing to say. */
export function checkLaunchBlocks() {
  if (guestPage()) return Promise.resolve([]);
  if (_asking) return _asking;
  _asking = (async () => {
    try {
      const res = await fetch(NOTICE_URL, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return [];
      const notices = readLaunchBlockNotices(await res.json());
      present(notices);
      return notices;
    } catch {
      return [];
    }
  })().finally(() => { _asking = null; });
  return _asking;
}

async function dismiss(id) {
  _dismissed.add(id);
  draw();
  try {
    const res = await fetch(`${NOTICE_URL}/dismiss`, { method: 'POST', headers: WRITE, body: JSON.stringify({ id }) });
    if (res.ok) present(readLaunchBlockNotices(await res.json()));
  } catch { /* the server is away: this page keeps it dismissed */ }
}

/** Wire the notices once: ask now, and again every time the sync socket connects. */
export function initLaunchBlockNotice() {
  if (_wired) return;
  _wired = true;
  on('session:info', (info) => {
    _guest = !!info?.isGuest;
    if (_guest) present([]);
    else checkLaunchBlocks();
  });
  on('sync:schedule:launch-blocked', (message) => { if (!guestPage()) present(readLaunchBlockNotices(message)); });
  checkLaunchBlocks();
}
