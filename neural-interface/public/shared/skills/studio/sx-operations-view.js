// Health/usage and Discover share the Studio shell in both variants. Requests die with this render's lifetime.
import { renderStore } from './sx-store.js';
import { scanFindingText } from './sx-scan.js';
import { studioErrorText } from './sx-errors.js';
import { protectionEntries, scannerState } from './sx-operations.js';
import { html, setHTML, attr } from './sx-dom.js';

let life = null;
export function leaveOperationsPlace() { life?.abort(); life = null; }
export async function renderOperationsPlace(host, ctx, place) {
  leaveOperationsPlace();
  const controller = life = new AbortController();
  const { signal } = controller;
  const alive = () => !signal.aborted && host.isConnected;
  const t = (key, args) => ctx.t(`skillsStudio.operations.${key}`, args);
  setHTML(host, html`<section class="sx-place"><div class="sx-place-scroll"><div class="sx-create" id="sx-operations">
    <h3 class="sx-place-title" tabindex="-1" data-autofocus>${t(place)}</h3><p role="status">${t('loading')}</p>
  </div></div></section>`);
  if (!ctx.caps.has(place === 'discover' ? 'discover-store' : 'health')) {
    setHTML(host.querySelector('#sx-operations'), html`<p class="sx-note">${t('restart')}</p>`); return;
  }
  if (place === 'discover') return renderStore(host, ctx, signal);
  try {
    const config = await ctx.api.fetchSkillOperations();
    const data = await ctx.api.fetchSkillHealth();
    const usage = await ctx.api.fetchSkillUsage();
    if (!alive()) return;
    const settings = config.settings;
    const box = host.querySelector('#sx-operations');
    setHTML(box, html`<h3 class="sx-place-title" tabindex="-1" data-autofocus>${t(place)}</h3>
      <p class="sx-help">${t('healthHelp')}</p>
      <p id="sx-ops-message" role="status" aria-live="polite"></p>
      ${healthHTML(data, usage, settings, config.scanners)}`);
    async function action(fn) {
      box.querySelectorAll('button, input').forEach((e) => { e.disabled = true; });
      try { await fn(); if (alive()) renderOperationsPlace(host, ctx, place); }
      catch (e) { if (alive()) { box.querySelectorAll('button, input').forEach((e) => { e.disabled = ctx.guest; }); setHTML(box.querySelector('#sx-ops-message'), html`<span class="sx-err-text">${t('failed', { error: studioErrorText(ctx.t, e) })}</span>`); } }
    }
    box.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-ops]'); if (!button || ctx.guest) return;
      const act = button.dataset.ops;
      if (act === 'save') action(() => ctx.api.configureSkillOperations({ telemetryEnabled: box.querySelector('#sx-usage-enabled').checked, retentionDays: Number(box.querySelector('#sx-retention').value), healthEnabled: box.querySelector('#sx-health-enabled').checked, cadenceHours: Number(box.querySelector('#sx-cadence').value), protectedSkillIds: [...box.querySelectorAll('input[data-protect]:checked')].map((e) => e.dataset.protect) }));
      if (act === 'check') action(() => ctx.api.checkSkillHealth());
      if (act === 'clear') action(async () => {
        const answer = await ctx.ask({ title: t('clear'), lines: [t('clearHelp')], buttons: [{ id: 'cancel', label: ctx.t('skillsStudio.dialog.cancel') }, { id: 'go', label: t('clear'), kind: 'danger' }], focus: 'cancel' });
        if (answer === 'go' && alive()) await ctx.api.clearSkillUsage();
      });
    }, { signal });
  } catch (e) { if (alive()) setHTML(host.querySelector('#sx-operations'), html`<p class="sx-note sx-note--warn" role="alert">${t('failed', { error: studioErrorText(ctx.t, e) })}</p>`); }

  function healthHTML(data, usage, settings, scanners) {
    const nameOf = (id) => ctx.data?.skills?.find((s) => s.skillId === id)?.name || id;
    // Per runtime (health.js runtimeVerification): which are not confirmed yet, which have no listing to ask.
    const runtimeNames = (list) => list.map((rt) => (['claude', 'codex', 'opencode', 'antigravity'].includes(rt) ? ctx.t(`skillsStudio.runtime.${rt}`) : rt)).join(', ');
    const staticOnly = (r) => Object.entries(r.runtimes || {}).filter(([, v]) => v?.verification === 'static-only').map(([rt]) => rt);
    return html`<div class="sx-ops-grid"><section class="sx-ops-card">
      <h4 class="sx-section-title">${t('collection')}</h4><label class="sx-choice"><input type="checkbox" id="sx-usage-enabled"${attr('checked', settings.telemetryEnabled)}${attr('disabled', ctx.guest)}> ${t('collect')}</label>
      <label class="sx-field-label" for="sx-retention">${t('retention')}</label><input class="sx-input" type="number" id="sx-retention" min="1" max="365" value="${settings.retentionDays}"${attr('disabled', ctx.guest)}>
      <p class="sx-help">${t('privacy')}</p><button class="sx-btn" type="button" data-ops="clear"${attr('disabled', ctx.guest)}>${t('clear')}</button>
    </section><section class="sx-ops-card"><h4 class="sx-section-title">${t('scheduleTitle')}</h4>
      <label class="sx-choice"><input type="checkbox" id="sx-health-enabled"${attr('checked', settings.healthEnabled)}${attr('disabled', ctx.guest)}> ${t('schedule')}</label>
      <label class="sx-field-label" for="sx-cadence">${t('cadence')}</label><input class="sx-input" type="number" id="sx-cadence" min="1" max="168" value="${settings.cadenceHours}"${attr('disabled', ctx.guest)}>
      <p class="sx-help">${t('lastCheck', { at: data.checkedAt ? new Date(data.checkedAt).toLocaleString() : t('never') })}</p>
      <button class="sx-btn" type="button" data-ops="check"${attr('disabled', ctx.guest || data.running)}>${t('check')}</button>
    </section></div><button class="sx-btn sx-btn--primary" type="button" data-ops="save"${attr('disabled', ctx.guest)}>${t('save')}</button>
    <h4 class="sx-section-title">${t('protected')}</h4><p class="sx-help">${t('protectedHelp')}</p><div class="sx-ops-grid">${protectionEntries(ctx.data?.skills || []).map((s) => html`<label class="sx-choice"><input type="checkbox" data-protect="${s.skillId}"${attr('checked', settings.protectedSkillIds.includes(s.skillId))}${attr('disabled', ctx.guest)}> ${s.name} · ${ctx.t(`skillsStudio.versions.source.${s.sourceCode}`)} · ${s.detail}</label>`)}</div>
    <h4 class="sx-section-title">${t('coverage')}</h4><ul class="sx-plain-list">${['claude', 'codex', 'opencode'].map((r) => html`<li>${t(`coverage_${r}`)}</li>`)}</ul>
    <h4 class="sx-section-title">${t('usage')}</h4>${usage.rows.length ? html`<div class="sx-ops-grid">${usage.rows.map((r) => html`<article class="sx-ops-card"><strong>${nameOf(r.skillId)} · ${r.runtime}</strong><p class="sx-help">${r.revisionId}</p><p>${t('counts', r)}</p></article>`)}</div>` : html`<p class="sx-help">${t('noUsage')}</p>`}
    <h4 class="sx-section-title">${t('installations')}</h4>${data.rows.length ? html`<div class="sx-ops-grid">${data.rows.map((r) => html`<article class="sx-ops-card"><strong>${r.name || nameOf(r.skillId)} · ${r.runtime}</strong>
      <p class="sx-help">${r.revisionId}</p><p class="${r.issues.length ? 'sx-warn-text' : 'sx-help'}">${t(`state_${r.status}`)}</p>
      ${r.unverifiedRuntimes?.length ? html`<p class="sx-help">${t('unverifiedRuntimes', { runtimes: runtimeNames(r.unverifiedRuntimes) })}</p>` : ''}
      ${staticOnly(r).length ? html`<p class="sx-help">${t('staticOnlyRuntimes', { runtimes: runtimeNames(staticOnly(r)) })}</p>` : ''}
      <ul class="sx-plain-list">${r.issues.map((i) => html`<li>${t(`issue_${i}`)}</li>`)}</ul>
      ${r.scan ? html`<p class="sx-help">${r.scan.engine} ${r.scan.engineVersion} · ${r.scan.policy}</p><ul class="sx-plain-list">${r.scan.findings.slice(0, 12).map((f) => html`<li>${f.severity} · ${f.ruleId} · ${f.file || ''}${f.line ? `:${f.line}` : ''} — ${scanFindingText(t, f)}</li>`)}</ul>` : ''}
    </article>`)}</div>` : html`<p class="sx-help">${t('noChecks')}</p>`}
    <h4 class="sx-section-title">${t('proposals')}</h4><p class="sx-help">${t('proposalHelp')}</p><ul class="sx-plain-list">${data.proposals.map((p) => html`<li>${nameOf(p.skillId)} · ${p.runtime} · ${t('proposalFailures', { count: p.evidence.failures })}</li>`)}</ul>
    <h4 class="sx-section-title">${t('scanners')}</h4><p class="sx-help">${t('scannerHelp')}</p><ul class="sx-plain-list">${scanners.map((s) => html`<li>${s.id} · ${s.licenseCode ? t(`licenses.${s.licenseCode}`) : s.license} · ${s.enabled ? `${t('enabled')} · ` : ''}${t(scannerState(s))}</li>`)}</ul>`;
  }
}
