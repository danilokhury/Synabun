// ═══════════════════════════════════════════
// SynaBun Neural Interface — the "works with SynaBun" rows of Settings
// ═══════════════════════════════════════════
//
// The page side of cli-compat-view.js in Settings → AI connections → Executable paths: one row per CLI SynaBun
// checks after an update (Codex, OpenCode; lib/cli-compat/, docs/cli-update-resilience.md). A row says whether the
// installed version passed the check, what the check found when it did not, the commands that put the last working
// version back, and has Check again. The rows are drawn from the server's answer (cli-compat-watch.js): a server
// that has no such route (an older one) leaves the block empty, and a CLI that is not installed has no row.

import { getLocale, t } from './i18n.js';
import { cliCompatRowView } from './cli-compat-view.js';
import { recheckCliCompat, refreshCliCompat, watchCliCompat } from './cli-compat-watch.js';

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3zm-1.2 13.6-3.4-3.4 1.4-1.4 2 2 4.4-4.4 1.4 1.4-5.8 5.800z"/></svg>';

const translate = (key, params) => t(`cliCompat.${key}`, params);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

/** Where the rows go: empty until the server says what there is to show. */
export function cliCompatRowsHtml() {
  return `
            <div id="cli-compat-rows" data-cli-compat-rows hidden></div>`;
}

function rowHtml(status, view) {
  const id = 'cli-compat-' + status.tool;
  const fix = view.fix;
  return `
              <div class="cli-path-row" id="${escapeHtml(id)}" data-cli-compat-row="${escapeHtml(status.tool)}">
                <div class="cli-path-icon" style="color:var(--t-secondary)">${ICON}</div>
                <div class="cli-path-field">
                  <span class="cli-path-label" id="${escapeHtml(id)}-label">${escapeHtml(view.label)}</span>
                  <div class="cli-path-input-row">
                    <span class="stg-help" role="status" aria-live="polite" aria-labelledby="${escapeHtml(id)}-label" style="flex:1;min-width:0;margin:0">${escapeHtml(view.line)}</span>
                    ${view.recheck || view.busy ? `<button type="button" class="cli-detect-btn" data-cli-compat-recheck="${escapeHtml(status.tool)}"${view.busy ? ' disabled' : ''}>${escapeHtml(translate(view.busy ? 'checking' : 'recheck'))}</button>` : ''}
                    <span class="cli-path-status${view.badge?.tone ? ` ${escapeHtml(view.badge.tone)}` : ''}">${escapeHtml(view.badge?.text || '')}</span>
                  </div>
                  ${view.note ? `<div class="stg-help">${escapeHtml(view.note)}</div>` : ''}
                  ${fix ? `<div class="stg-help">${escapeHtml(fix.text)}</div>${fix.commands.map((command) => `<code class="cli-compat-command">${escapeHtml(command)}</code>`).join('')}${fix.note ? `<div class="stg-help">${escapeHtml(fix.note)}</div>` : ''}` : ''}
                  <div class="stg-help" data-cli-compat-said role="status" aria-live="polite" hidden></div>
                </div>
              </div>`;
}

/**
 * Fill the block and keep it current while it is on the page. Returns `{ stop }`; the watch also ends by itself
 * once the block has left the page.
 */
export function wireCliCompatRows(host) {
  if (!host) return { stop: () => {} };
  let last = '';
  let end = () => {};

  function draw(snapshot) {
    if (host.isConnected === false) { end(); return; }
    const rows = (snapshot.supported ? snapshot.statuses : [])
      .map((status) => ({ status, view: cliCompatRowView(status, { t: translate, locale: getLocale() }) }))
      .filter((row) => row.view.visible);
    const html = rows.length ? `${rows.map((row) => rowHtml(row.status, row.view)).join('')}
              <div class="stg-help">${escapeHtml(translate('rowHelp'))}</div>` : '';
    if (html === last) return;
    last = html;
    host.innerHTML = html;
    host.hidden = !rows.length;
  }

  host.addEventListener('click', async (event) => {
    const button = event.target?.closest?.('[data-cli-compat-recheck]');
    if (!button || button.disabled) return;
    const tool = button.dataset.cliCompatRecheck;
    try { await recheckCliCompat(tool); } catch (error) {
      const said = host.querySelector(`[data-cli-compat-row="${tool}"] [data-cli-compat-said]`);
      if (said) { said.textContent = translate('errorRequest', { message: error?.message || String(error) }); said.hidden = false; }
    }
  });

  end = watchCliCompat(draw);
  // Settings was opened: what it shows is asked for now, not what the page learned earlier.
  refreshCliCompat();
  return { stop: () => end() };
}
