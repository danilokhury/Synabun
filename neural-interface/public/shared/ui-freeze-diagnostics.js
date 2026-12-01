import { on } from './state.js';
import { isGuest } from './ui-sync.js';
import { te, tx } from './settings/settings-kit.js';
import { createFreezePrompt, freezeDiagnostics } from './freeze-diagnostics.js';

let initialized = false;
export function initFreezeDiagnostics() {
  if (initialized) return;
  initialized = true;
  let notice;
  const key = name => te('settings.redesign.app.freezePrompt.' + name);
  const prompt = createFreezePrompt({
    request: payload => freezeDiagnostics(fetch, payload),
    hide() { notice?.remove(); notice = null; },
    failed() { notice.querySelector('[role="status"]').textContent = tx('settings.redesign.app.saveFailed'); },
    show() {
      if (notice) return;
      notice = document.createElement('aside');
      notice.id = 'freeze-diagnostics-notice';
      notice.className = 'update-check-toast crash-notice show';
      notice.setAttribute('aria-labelledby', 'freeze-diagnostics-title');
      notice.setAttribute('aria-live', 'polite');
      notice.innerHTML = `<div class="utc-body">
        <div class="utc-title" id="freeze-diagnostics-title">${te('settings.redesign.control.sys015.label')}</div>
        <div class="utc-sub">${key('body')}</div>
        <div class="utc-sub" role="status"></div>
        <div class="update-notice-actions">
          <button type="button" class="action-btn" data-answer="on">${key('on')}</button>
          <button type="button" class="action-btn action-btn--ghost" data-answer="not-now">${key('later')}</button>
          <button type="button" class="action-btn action-btn--ghost" data-answer="dismissed" aria-label="${key('close')}">×</button>
        </div></div>`;
      notice.addEventListener('click', e => {
        const button = e.target.closest('[data-answer]');
        if (button) prompt.answer(button.dataset.answer);
      });
      document.body.appendChild(notice);
    },
  });
  on('session:info', info => prompt.refresh(!!info?.isGuest || isGuest()));
  on('sync:freeze-diagnostics:changed', () => prompt.refresh(isGuest()));
  prompt.refresh(isGuest());
}
