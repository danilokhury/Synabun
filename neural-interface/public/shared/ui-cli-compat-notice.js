// ═══════════════════════════════════════════
// SynaBun Neural Interface — the notice that a CLI stopped working with SynaBun after an update: the page side
// ═══════════════════════════════════════════
//
// One notice per CLI (Codex, OpenCode) whose check failed after an update (lib/cli-compat/,
// docs/cli-update-resilience.md): which tool and version, what the check found, the commands that put the last
// working version back, Check again and Dismiss. What cli-compat-view.js says is drawn in the crash notice's shape
// (styles.css .update-check-toast, .crash-notice, .cli-compat-notice: top right, beside the launch-block notices
// when both are there), once the loading screen is gone. A notice leaves when the tool passes (the server then
// reports no failure) or the owner dismisses it; a dismissed one comes back only for another failure (a new
// version, or something else found), never because a later check found the same again. Settings → Executable paths
// keeps showing it either way. Never drawn for an invite guest (cli-compat-watch.js asks nothing then).

import { getLocale, t } from './i18n.js';
import { cliCompatNoticeView, failedCliCompat } from './cli-compat-view.js';
import { recheckCliCompat, watchCliCompat } from './cli-compat-watch.js';

const STACK_ID = 'cli-compat-notices';

const translate = (key, params) => t(`cliCompat.${key}`, params);

let _wired = false;
let _failed = [];             // the failed statuses the server last reported
const _dismissed = new Set(); // notice ids dismissed in this page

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

/**
 * Both stacks are children of <body>, and the stylesheet puts this one to the left of the launch-block stack when it
 * comes after it (a sibling rule; no :has()). So it is kept after it, whichever was made first.
 */
function keepAfterLaunchBlocks() {
  const el = document.getElementById(STACK_ID);
  if (!el) return;
  for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.classList.contains('launch-block-stack') && !next.classList.contains('cli-compat-stack')) { document.body.appendChild(el); return; }
  }
}

function stack() {
  let el = document.getElementById(STACK_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = STACK_ID;
    el.className = 'launch-block-stack cli-compat-stack';
    document.body.appendChild(el);
  }
  return el;
}

function card(view) {
  const el = document.createElement('div');
  el.className = 'update-check-toast crash-notice launch-block-notice cli-compat-notice';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', view.label);
  el.dataset.noticeId = view.id;
  el.dataset.tool = view.tool;
  el.innerHTML = `
      <div class="utc-icon utc-icon--err" aria-hidden="true">!</div>
      <div class="utc-body">
        <div class="utc-title">${esc(view.title)}</div>
        <div class="utc-sub">${esc(view.held)}</div>
        ${view.error ? `<div class="crash-notice-lost-title">${esc(view.errorTitle)}</div><div class="utc-sub launch-block-error">${esc(view.error)}</div>` : ''}
        <div class="crash-notice-lost-title">${esc(view.fix.title)}</div>
        <div class="utc-sub">${esc(view.fix.text)}</div>
        ${view.fix.commands.map((command) => `<code class="cli-compat-command">${esc(command)}</code>`).join('')}
        ${view.fix.note ? `<div class="utc-sub cli-compat-note">${esc(view.fix.note)}</div>` : ''}
        <div class="utc-sub cli-compat-said" data-cli-compat-said role="status" aria-live="polite" hidden></div>
        <div class="update-notice-actions">${view.actions.map((item) => `<button class="action-btn action-btn--ghost crash-notice-btn" type="button" data-cli-compat-action="${esc(item.id)}"${item.disabled ? ' disabled' : ''}>${esc(item.label)}</button>`).join('')}</div>
      </div>`;
  el.querySelector('[data-cli-compat-action="dismiss"]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    _dismissed.add(view.id);
    draw();
  });
  el.querySelector('[data-cli-compat-action="recheck"]')?.addEventListener('click', async (event) => {
    event.stopPropagation();
    try { await recheckCliCompat(view.tool); } catch (error) {
      // The card may have been drawn again meanwhile: the sentence goes on the one that is on the page now.
      const now = [...(document.getElementById(STACK_ID)?.children || [])].find((node) => node.dataset.tool === view.tool);
      const said = now?.querySelector('[data-cli-compat-said]');
      if (said) { said.textContent = translate('errorRequest', { message: error?.message || String(error) }); said.hidden = false; }
    }
  });
  return el;
}

/** Draw exactly the notices that hold now: a card that is still wanted and says the same stays as it is. */
function draw() {
  const views = _failed.map((status) => cliCompatNoticeView(status, { t: translate, locale: getLocale() })).filter((view) => view && !_dismissed.has(view.id));
  const existing = document.getElementById(STACK_ID);
  if (!views.length) { existing?.remove(); return; }
  const host = stack();
  const keep = new Set(views.map((view) => view.tool));
  for (const el of [...host.children]) if (!keep.has(el.dataset.tool)) el.remove();
  for (const view of views) {
    const fresh = card(view);
    const old = [...host.children].find((el) => el.dataset.tool === view.tool);
    if (old) {
      if (old.dataset.noticeId !== fresh.dataset.noticeId || old.innerHTML !== fresh.innerHTML) {
        fresh.classList.add('show');
        old.replaceWith(fresh);
      }
    } else {
      host.appendChild(fresh);
      requestAnimationFrame(() => fresh.classList.add('show'));
    }
  }
  keepAfterLaunchBlocks();
}

/** Wire the notices once. */
export function initCliCompatNotice() {
  if (_wired) return;
  _wired = true;
  // The launch-block stack may be made after this one: direct children of <body> only, nothing deeper is watched.
  try { new MutationObserver(keepAfterLaunchBlocks).observe(document.body, { childList: true }); } catch { /* no observer: the order of the next draw decides */ }
  watchCliCompat((snapshot) => {
    _failed = failedCliCompat(snapshot.statuses);
    // A dismissal is kept only while its failed check is the one that stands.
    const ids = new Set(_failed.map((status) => cliCompatNoticeView(status, { t: translate })?.id));
    for (const id of [..._dismissed]) if (!ids.has(id)) _dismissed.delete(id);
    whenPageShown(draw);
  });
}
