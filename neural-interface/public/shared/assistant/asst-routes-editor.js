// Model routes: draft-only editor. All model data comes through asst-route-models.
// The global default and saved preferences are written together only on Save.
import { clampEffortId, modelEffortIds, fetchClaudeAccounts, fetchCodexAccounts, getCachedClaudeAccounts, getCachedCodexAccounts, getClaudeWorkerAccountId, getCodexWorkerAccountId } from '../agent-runtime-options.js';
import { accountSummary, accountName, accountBadge, accountIdentity } from '../account-view.js';
import { accountUsageText, autoAccountLabel } from '../account-usage.js';
import { putRouting } from './asst-api.js';
import { catalogModelRow, hiddenModelFor, ICON_CARET, openModelMenu } from './asst-brain-picker.js';
import { closeMenu, currentMenu } from './asst-menu.js';
import { cachedRouteModels, cachedRouting, catalogSignature, loadRouteModels, loadRouting, rememberRouting, routeModelLabel, routeModelsStatus, watchRouteModels } from './asst-route-models.js';
import { designRouteSight, openModelsManager, routeCatalogRow, routeEffortChoices, routeModeLabel } from './asst-route.js';
import { DEFAULT_ROUTE_MODE, displayProvider, normalizeRouteMode, PROVIDERS, providerMeta, ROUTE_EFFORT_OFF, ROUTE_MODES } from './asst-state.js';

const ICON_ROUTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h15l-4-4M20 17H5l4 4"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/></svg>';
const ICON_CHOICE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>';
const ICON_AUTO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="3"/></svg>';
const ICON_ISSUE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4v4m0 3v.1"/></svg>';
let editor = null;
let uid = 0;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const rowsOf = catalog => Object.values(catalog || {}).flatMap(v => Array.isArray(v) ? v : []);
// The task classes the translation files name; a test keeps this list equal to them. A class the
// server knows and the strings do not keeps the server's own label, instead of a key that i18n
// would report as missing.
export const TRANSLATED_ROUTE_CLASSES = Object.freeze(['automation', 'browser', 'chat', 'code', 'complex', 'computer', 'design', 'image_gen', 'quick', 'research', 'review', 'shopping', 'video_gen']);
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function translator(t) {
  return (key, fallback, params) => {
    const text = t?.(key, params);
    return typeof text === 'string' && text !== key ? text : String(fallback).replace(/\{(\w+)\}/g, (_, k) => params?.[k] ?? `{${k}}`);
  };
}
function choiceKey(p) { return p ? JSON.stringify([p.kind || 'direct', p.provider || '', p.model || '', p.effort || '', p.accountId || '']) : ''; }

export function routeAccountView(pref, task, brain, accounts, workers = {}, t = null) {
  const tr = translator(t);
  const empty = { label: tr('assistant.routes.editorUnusedValue', '—'), readOnly: true, options: [], hint: '' };
  // Only Claude Code and Codex run under an account (OpenCode and Antigravity sign in inside their own CLIs).
  if (!pref || pref.provider === 'opencode' || pref.provider === 'antigravity') return empty;
  const direct = task.id === 'chat' || routeExecutionKind(pref, task, brain) === 'direct';
  const provider = task.id === 'chat' ? brain.provider : pref.provider;
  if (!['claude-code', 'codex'].includes(provider)) return empty;
  const rows = accounts[provider] || [];
  const providerView = provider === 'codex' ? 'codex' : 'claude';
  const id = task.id === 'chat' ? brain.accountId || 'default' : pref.accountId || (direct ? brain.accountId || 'default' : null);
  const selected = rows.find(a => a.id === id);
  const missing = id && id !== 'auto' && !selected;
  const removed = tr('assistant.routes.account.removed', '{id} · account removed', { id });
  const warning = missing ? tr('assistant.routes.account.removedHint', 'Account removed. Save another account choice before running this route.') : selected?.signedIn === false ? tr('assistant.routes.account.signedOut', 'Signed out. Sign in from the provider account menu before running this route.') : '';
  const worker = rows.find(a => a.id === (workers[provider] || 'default'));
  const label = id === 'auto' ? autoAccountLabel(t) : selected ? accountSummary(selected, providerView) : missing ? removed : tr('assistant.routes.account.workersDefault', 'Workers default');
  const options = [
    { id: '', label: direct ? tr('assistant.routes.editorInConversation', 'This conversation') : tr('assistant.routes.account.workersDefault', 'Workers default'), desc: worker ? accountSummary(worker, providerView) : '', selected: !pref.accountId },
    { id: 'auto', label: autoAccountLabel(t), desc: tr('assistant.accountUsage.autoHint', 'Signed-in subscriptions only. Another account runs on a worker.'), selected: id === 'auto' },
    ...rows.map(a => ({ id: a.id, label: accountName(a, providerView), tag: accountBadge(a, providerView).text, desc: a.signedIn === false ? tr('assistant.routes.account.signedOut', 'Signed out. Sign in from the provider account menu before running this route.') : [accountIdentity(a), accountUsageText(a, t)].filter(Boolean).join(' · '), selected: !!pref.accountId && a.id === id })),
  ];
  return { label, readOnly: task.id === 'chat', options, warning, hint: warning || (selected ? `${label} · ${accountUsageText(selected, t)}` : label) };
}

export function routeModelAccount(pref, provider) { return pref?.provider === provider ? pref.accountId || null : null; }

/** Only actual choices change the draft. Catalog label/by updates are not user edits. */
export function routeEditorPatch(mode, initialMode, prefs, edits) {
  const patch = {};
  if (mode !== initialMode) patch.defaultMode = mode;
  const preferences = Object.fromEntries(Object.entries(edits).filter(([key, p]) => choiceKey(p) !== choiceKey(prefs[key])));
  if (Object.keys(preferences).length) patch.preferences = preferences;
  return patch;
}

/** Same rule as the router's preferenceTarget: direct on another provider is a worker. */
export function routeExecutionKind(pref, row, brain) {
  if (!pref) return row.dispatchOnly ? 'dispatch' : null;
  return row.dispatchOnly || pref.kind !== 'direct' || pref.provider !== brain?.provider ? 'dispatch' : 'direct';
}

/** Availability is an explanation, never a rewrite of the stored preference. */
export function routePreferenceIssue(pref, task, catalog, { hidden = hiddenModelFor, partial = false } = {}) {
  if (!pref) return null;
  if (hidden(pref.provider, pref.model)) return 'disabled';
  if (!catalog || partial) return 'unverified';
  const row = routeCatalogRow(pref, catalog);
  // Design's alias resolution and confirmed sight rule are identical to the existing editor.
  const sight = task.visionOnly ? designRouteSight(pref, catalog) : null;
  if (task.visionOnly && sight !== 'ok') return sight === 'unavailable' ? 'unavailable' : sight === 'blind' ? 'blind' : 'unknownVision';
  if (!row) return 'missing';
  if (row.status === 'unavailable') return 'unavailable';
  if (task.requires && row.outputs?.[task.requires] !== true) return 'incapable';
  if ((task.id === 'computer' || task.id === 'vision') && row.vision === false) return 'blind';
  if (pref.effort && pref.effort !== 'off' && !routeEffortChoices(pref.provider, row).some(e => e.id === pref.effort)) return 'effort';
  return null;
}

export async function openRoutesEditor(hooks = {}) {
  if (editor) { editor.focus(); return editor; }
  const tr = translator(hooks.t);
  const id = `asst-routes-${++uid}`;
  const returnTo = hooks.returnTo ?? document.activeElement;
  const overlay = el('div', 'asst-modal-overlay asst-routes-overlay');
  overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', `${id}-title`);
  const modal = el('div', 'asst-modal asst-routes-modal');
  const head = el('div', 'asst-modal-head');
  const icon = el('span', 'asst-icon'); icon.innerHTML = ICON_ROUTE; icon.setAttribute('aria-hidden', 'true');
  const title = el('span', '', tr('assistant.routes.editorTitle', 'Model routes')); title.id = `${id}-title`;
  const closeBtn = button('asst-iconbtn asst-modal-close', tr('common.close', 'Close'), () => close('close'));
  closeBtn.innerHTML = ICON_X;
  head.append(icon, title, closeBtn);
  const body = el('div', 'asst-modal-body');
  const cue = button('asst-routes-scroll-cue', '', () => body.scrollBy({ top: body.clientHeight * 0.7, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }));
  cue.hidden = true;
  const confirmation = el('div', 'asst-routes-confirm'); confirmation.hidden = true;
  const foot = el('div', 'asst-modal-foot');
  const resetAllBtn = button('asst-btn asst-btn-secondary asst-routes-reset-all', tr('assistant.routes.resetAll', 'Reset all'), () => confirm('reset', 'reset-all'));
  const draft = el('span', 'asst-routes-draft'); draft.setAttribute('role', 'status');
  const cancelBtn = button('asst-btn asst-btn-secondary asst-routes-cancel', tr('common.cancel', 'Cancel'), () => close('cancel'));
  const saveBtn = button('asst-btn asst-btn-primary asst-routes-save', tr('common.save', 'Save'), save);
  closeBtn.dataset.focusKey = 'close'; resetAllBtn.dataset.focusKey = 'reset-all';
  cancelBtn.dataset.focusKey = 'cancel'; saveBtn.dataset.focusKey = 'save';
  foot.append(resetAllBtn, draft, cancelBtn, saveBtn);
  modal.append(head, body, cue, confirmation, foot); overlay.append(modal);

  // modelsLoading: no catalog to draw from yet (rows are drawn, their checks wait).
  // catalogRefreshing: rows are drawn from the page's last catalog while a new build is read.
  const state = { data: null, catalog: null, version: null, mode: DEFAULT_ROUTE_MODE, initialMode: DEFAULT_ROUTE_MODE, prefs: {}, patch: {}, loading: true, modelsLoading: true, catalogRefreshing: false, modelError: false, error: '', conflict: false, saving: false, confirm: null, suspended: false, offline: navigator.onLine === false, menuFocus: '', notice: '' };
  state.expandedTask = null;
  let pendingTaskScroll = null;
  // A mode change restores its starting view. Opening a disclosure never edits routing.
  state.showTasks = null;
  const tasksOpen = () => state.showTasks ?? (state.mode === 'never');
  const effectivePref = key => own(state.patch, key) ? state.patch[key] : state.prefs[key] || null;
  const changes = () => routeEditorPatch(state.mode, state.initialMode, state.prefs, state.patch);
  const dirty = () => Object.keys(changes()).length > 0;
  const countChoices = () => new Set([...Object.keys(state.prefs), ...Object.keys(state.patch)].filter(k => effectivePref(k))).size;
  const brain = () => hooks.getBrain?.() || {};
  const threshold = () => Math.round((state.data?.routing?.askBelow ?? hooks.getRouting?.()?.askBelow ?? 0.75) * 100);
  const modelsWatch = watchRouteModels(catalog => {
    if (!overlay.isConnected || !state.data) return;
    const focusKey = document.activeElement?.dataset?.focusKey || state.menuFocus;
    state.catalog = catalog; state.modelError = routeModelsStatus().partial; state.modelsLoading = false;
    state.notice = tr('assistant.routes.editorState.modelsUpdated', 'Model list updated. Your unsaved changes are kept.');
    if (currentMenu()) state.pendingRender = true;
    else render(focusKey);
  });

  function button(cls, label, action) {
    const b = el('button', cls, label); b.type = 'button'; if (label) b.setAttribute('aria-label', label); if (action) b.addEventListener('click', action); return b;
  }
  function fieldButton(cls, task, field, label, action) {
    const b = button(`asst-dd ${cls}`, '', action);
    b.dataset.focusKey = `${task.id}-${field}`;
    b.setAttribute('aria-label', tr('assistant.routes.fieldLabel', '{task}: {field}, {value}', { task: task.label, field, value: label }));
    b.append(el('span', 'asst-dd-label', label));
    return b;
  }
  function caret(b) { const c = el('span', 'asst-dd-caret'); c.innerHTML = ICON_CARET; c.setAttribute('aria-hidden', 'true'); b.append(c); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); }
  function focus(key) {
    const target = key && [...modal.querySelectorAll('[data-focus-key]')].find(n => n.dataset.focusKey === key && !n.disabled);
    (target || closeBtn).focus({ preventScroll: true });
  }
  function finishClose() {
    if (!overlay.isConnected) return;
    closeMenu(); modelsWatch.stop(); resizeObserver?.disconnect();
    window.removeEventListener('keydown', onKey, true); document.removeEventListener('focusin', onFocus, true);
    window.removeEventListener('online', network); window.removeEventListener('offline', network);
    overlay.remove(); editor = null;
    try { hooks.onClose?.(); } catch { /* host callback */ }
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
  }
  function close(initiator) {
    if (state.saving || state.suspended) return;
    if (dirty()) { confirm('discard', typeof initiator === 'string' ? initiator : undefined); return; }
    finishClose();
  }
  function confirmationOff() {
    state.confirm = null; confirmation.hidden = true; body.inert = false; foot.hidden = false; closeBtn.disabled = state.saving; updateFoot(); focus(state.confirmFocus);
  }
  // `initiator` is the focus key of the button that asked: WebKit on macOS does not focus
  // a button on click, so the active element cannot say which control to return to.
  function confirm(kind, initiator) {
    if (state.saving || !state.data || (kind === 'reset' && !countChoices())) return;
    closeMenu(); state.confirmFocus = initiator || document.activeElement?.dataset?.focusKey; state.confirm = kind;
    body.inert = true; cue.hidden = true; foot.hidden = true; closeBtn.disabled = true; confirmation.hidden = false; confirmation.innerHTML = '';
    confirmation.setAttribute('role', 'group'); confirmation.setAttribute('aria-labelledby', `${id}-confirm`);
    const copy = el('div', 'asst-routes-confirm-copy');
    const label = el('strong', '', kind === 'discard' ? tr('assistant.routes.editorState.discardTitle', 'Discard unsaved changes?') : tr('assistant.routes.editorState.resetTitle', 'Reset {count} saved choices?', { count: countChoices() })); label.id = `${id}-confirm`;
    copy.append(label, el('span', '', kind === 'discard' ? tr('assistant.routes.editorState.discardDesc', 'Your saved settings will stay as they are.') : tr('assistant.routes.editorState.resetDesc', 'The assistant will choose for these tasks. Nothing changes until you save.')));
    const keep = button('asst-btn asst-btn-secondary asst-routes-keep', tr('assistant.routes.editorState.keepEditing', 'Keep editing'), confirmationOff);
    const proceed = button('asst-btn asst-btn-secondary asst-routes-confirm-action', kind === 'discard' ? tr('assistant.routes.editorState.discard', 'Discard changes') : tr('assistant.routes.editorState.resetConfirm', 'Reset choices'), () => {
      if (kind === 'discard') { finishClose(); return; }
      for (const key of new Set([...Object.keys(state.prefs), ...Object.keys(state.patch)])) state.patch[key] = null;
      confirmationOff(); render('task-routes');
    });
    confirmation.append(copy, keep, proceed); keep.focus();
  }
  function tabbables() {
    return [...modal.querySelectorAll('button, input, [tabindex="0"]')].filter(n => !n.disabled && !n.closest('[hidden], [inert]') && n.getClientRects().length && (n.type !== 'radio' || n.checked));
  }
  function onKey(e) {
    if (state.suspended) return;
    const menu = currentMenu();
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (menu) closeMenu({ restoreFocus: true });
      else if (state.confirm) confirmationOff();
      else if (state.expandedTask) { const key = state.expandedTask; state.expandedTask = null; render(`${key}-toggle`); }
      else close();
      return;
    }
    if (e.key === 'Tab') {
      const nodes = tabbables(); if (!nodes.length) { e.preventDefault(); return; }
      if (menu) {
        closeMenu({ restoreFocus: true });
        const i = nodes.indexOf(document.activeElement);
        e.preventDefault(); e.stopImmediatePropagation(); nodes[(i + (e.shiftKey ? -1 : 1) + nodes.length) % nodes.length].focus();
      } else if ((!e.shiftKey && document.activeElement === nodes.at(-1)) || (e.shiftKey && document.activeElement === nodes[0]) || !modal.contains(document.activeElement)) {
        e.preventDefault(); e.stopImmediatePropagation(); (e.shiftKey ? nodes.at(-1) : nodes[0]).focus();
      }
    }
  }
  function onFocus(e) {
    if (!state.suspended && !overlay.contains(e.target) && !currentMenu()?.contains(e.target)) (tabbables()[0] || closeBtn).focus();
    // New lists arrived while a menu was open: drawn once focus is back in the dialog.
    if (state.pendingRender && !state.suspended && !currentMenu() && overlay.contains(e.target)) render(e.target?.dataset?.focusKey);
  }
  function network() { state.offline = navigator.onLine === false; render(); }
  overlay.addEventListener('keydown', e => e.stopPropagation());
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  body.addEventListener('scroll', updateCue, { passive: true });
  // Own Escape before the workspace's document capture shortcuts (including
  // the whiteboard). The listener is removed with this editor and suspended
  // while the Models manager is open.
  window.addEventListener('keydown', onKey, true); document.addEventListener('focusin', onFocus, true);
  window.addEventListener('online', network); window.addEventListener('offline', network);
  document.body.append(overlay);
  // On the next frame: showing or hiding the cue resizes the body it is measured from, and a
  // write inside the observer's own callback makes WebKit report a ResizeObserver loop error.
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    const viewportResized = entries.some(entry => entry.target === overlay);
    requestAnimationFrame(() => {
      if (viewportResized) updateCollapsedHeight();
      updateCue();
    });
  }) : null;
  resizeObserver?.observe(body);
  resizeObserver?.observe(overlay);
  editor = { el: overlay, close, focus: () => focus() };

  function updateCollapsedHeight() {
    if (!overlay.isConnected || !state.data || state.confirm || state.suspended) return;
    const scroll = body.scrollTop;
    // Keep the current task list and measure it with every inline editor closed.
    modal.dataset.measureCollapsed = '';
    const height = modal.getBoundingClientRect().height;
    delete modal.dataset.measureCollapsed;
    modal.style.setProperty('--asst-routes-collapsed-height', `${height}px`);
    body.scrollTop = scroll;
  }

  function updateCue() {
    if (!overlay.isConnected || state.confirm || state.suspended) return;
    const more = tasksOpen() && body.scrollHeight - body.clientHeight - body.scrollTop > 4;
    cue.hidden = !more;
    cue.textContent = tr('assistant.routes.editorState.moreBelow', 'More task routes below ↓'); cue.setAttribute('aria-label', cue.textContent);
  }
  function scrollTaskIntoView(row) {
    if (!row?.isConnected || pendingTaskScroll !== row.dataset.taskClass || state.confirm || state.suspended) return;
    pendingTaskScroll = null;
    updateCue();
    const bounds = row.getBoundingClientRect();
    const top = bounds.top - body.getBoundingClientRect().top - body.clientTop;
    const height = body.clientHeight;
    // Keep the summary at the top if the expanded row is taller than the scroller.
    const delta = top < 0 || bounds.height > height ? top : Math.max(0, top + bounds.height - height);
    if (Math.abs(delta) > 0.5) body.scrollBy({ top: delta, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
  function issueText(issue, task) {
    switch (issue) {
      case 'disabled': return tr('assistant.routes.issue.disabled', 'Hidden in Models. Show it there or choose another model.');
      case 'missing': return tr('assistant.routes.issue.missing', 'Not in the current list. Reload models, choose a listed model or reset this choice.');
      case 'unavailable': return tr('assistant.routes.issue.unavailable', 'Model unavailable. Choose an available model or reset this choice.');
      case 'blind': return tr('assistant.routes.issue.blind', 'This task needs vision. Choose a model that can see images.');
      case 'unknownVision': return tr('assistant.routes.issue.unknownVision', 'Vision is unverified. Choose a model known to see images or reset this choice.');
      case 'incapable': return tr('assistant.routes.issue.incapable', 'This model cannot generate {medium}. Choose one that can.', { medium: tr(`assistant.routes.medium.${task.requires === 'video' ? 'videos' : 'images'}`, task.requires === 'video' ? 'videos' : 'images') });
      case 'effort': return tr('assistant.routes.issue.effort', 'Saved effort is unsupported. Choose a supported level or use the default.');
      default: return tr('assistant.routes.issue.unverified', 'Could not verify this model. Reload models before relying on this choice.');
    }
  }
  function tasks() {
    const list = (state.data?.taskClasses || []).filter(c => c?.id).map(c => ({ ...c, visionOnly: c.vision === true, label: TRANSLATED_ROUTE_CLASSES.includes(c.id) ? tr(`assistant.routes.classes.${c.id}.label`, c.label || c.id) : (c.label || c.id), description: TRANSLATED_ROUTE_CLASSES.includes(c.id) ? tr(`assistant.routes.classes.${c.id}.desc`, c.description || '') : (c.description || '') }));
    // Actionable tasks first; Chat is retained for compatibility but never routed.
    const chat = list.findIndex(task => task.id === 'chat'); if (chat >= 0) list.push(...list.splice(chat, 1));
    if (!list.some(t => t.id === 'vision')) list.push({ id: 'vision', label: tr('assistant.routes.visionRow', 'Screenshots & images'), description: tr('assistant.routes.visionDesc', 'Fallback when a task needs a model that can see.'), defaultKind: 'direct', visionOnly: false });
    return list;
  }
  // One choice redraws its own row and the footer; the rest of the table stands.
  function setChoice(key, pref, focusKey) {
    state.patch[key] = pref;
    const noticeShown = !!state.notice; state.notice = '';
    const current = body.querySelector(`.asst-routes-row[data-task-class="${CSS.escape(key)}"]`);
    const task = current && !noticeShown && !state.confirm && !state.pendingRender ? tasks().find(t => t.id === key) : null;
    if (!task) { render(focusKey); return; }
    current.replaceWith(taskRow(task)); updateFoot();
    if (focusKey && !state.suspended) focus(focusKey);
  }
  function effortName(value) { return tr(`assistant.routes.efforts.${value}`, value); }
  function defaultEffort(row) { return row?.defaultEffort ? tr('assistant.routes.effortAutoDefault', 'Default · {effort}', { effort: effortName(row.defaultEffort) }) : tr('assistant.routes.effortDefaultUnknown', 'Default · unknown'); }
  function updateFoot() {
    const changed = dirty(); const count = Object.keys(changes().preferences || {}).length + (own(changes(), 'defaultMode') ? 1 : 0);
    draft.textContent = state.saving ? tr('assistant.routes.editorState.saving', 'Saving…') : changed ? count === 1 ? tr('assistant.routes.editorState.unsavedOne', '1 unsaved change') : tr('assistant.routes.editorState.unsaved', '{count} unsaved changes', { count }) : tr('assistant.routes.editorState.noChanges', 'No unsaved changes');
    draft.dataset.dirty = changed ? 'true' : 'false';
    const invalidEdit = tasks().some(t => {
      const p = changes().preferences?.[t.id]; if (!p) return false;
      const issue = routePreferenceIssue(p, t, state.catalog, { partial: state.modelError });
      return (t.visionOnly || t.requires) && issue && issue !== 'effort';
    });
    saveBtn.disabled = !state.data || !changed || state.loading || state.saving || state.conflict || state.offline || invalidEdit;
    saveBtn.title = invalidEdit ? tr('assistant.routes.editorState.fixChoices', 'Fix the highlighted choices or reset them before saving.') : '';
    resetAllBtn.disabled = !state.data || !countChoices() || state.saving;
    resetAllBtn.hidden = !state.data || !tasksOpen();
    const countLabel = body.querySelector('.asst-routes-choice-count');
    const choices = countChoices();
    if (countLabel) countLabel.textContent = choices === 1 ? tr('assistant.routes.oneChoice', '1 choice') : tr('assistant.routes.choiceCount', '{count} choices', { count: choices });
    const validation = body.querySelector('.asst-routes-validation');
    if (validation) validation.hidden = !invalidEdit;
    cancelBtn.disabled = state.saving; closeBtn.disabled = state.saving || !!state.confirm;
    body.inert = state.saving || !!state.confirm;
    modal.dataset.dirty = changed ? 'true' : 'false';
    updateCollapsedHeight();
  }
  function banner(text, actionLabel, action, tone = 'status') {
    const b = el('div', `asst-routes-error${tone === 'status' ? ' asst-routes-notice' : ''}`); b.setAttribute('role', tone === 'error' ? 'alert' : 'status'); b.append(el('span', '', text));
    if (action) b.append(button('asst-btn asst-btn-secondary', actionLabel, action)); body.append(b);
  }
  function render(focusKey, reveal = false) {
    state.pendingRender = false;
    const scroll = body.scrollTop;
    const active = focusKey || document.activeElement?.dataset?.focusKey;
    body.innerHTML = ''; body.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    if (state.error) banner(state.error, tr('assistant.routes.reload', 'Reload'), () => load(true), 'error');
    if (state.offline) banner(tr('assistant.routes.editorState.offline', 'Offline. Your edits are kept. Reconnect to save or reload models.'));
    if (state.notice) banner(state.notice);
    if (state.loading && !state.data) body.append(el('div', 'asst-modal-note', tr('assistant.routes.editorState.loadingRoutes', 'Loading routing settings and models…')));
    if (!state.data) { updateFoot(); return; }
    const section = el('section', 'asst-routes-section asst-routes-ask');
    const askHead = el('div', 'asst-routes-section-head asst-routes-ask-head');
    const heading = el('h2', 'asst-routes-section-title', tr('assistant.routes.globalMode', 'Default for conversations')); heading.id = `${id}-modes`;
    askHead.append(heading);
    const modes = el('div', 'asst-routes-modes'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-labelledby', heading.id);
    const modeCopy = {
      'always-ask': 'Confirm each actionable task. Your saved route is offered first when available.',
      'ask-unsure': 'Saved routes guide suggestions. Confirm below {pct}% confidence or when the proposed model cannot run the task.',
      never: 'Runs valid saved routes immediately. The assistant chooses for unassigned tasks.',
    };
    for (const mode of ROUTE_MODES) {
      const label = el('label', 'asst-routes-mode'); label.dataset.mode = mode;
      const input = document.createElement('input'); input.type = 'radio'; input.name = `${id}-mode`; input.value = mode; input.checked = mode === state.mode; input.dataset.focusKey = `mode-${mode}`;
      input.setAttribute('aria-labelledby', `${id}-${mode}-label`); if (input.checked) input.setAttribute('aria-describedby', `${id}-mode-desc`);
      const name = el('span', 'asst-routes-mode-label', routeModeLabel(mode, hooks.t)); name.id = `${id}-${mode}-label`;
      label.append(input, name);
      input.addEventListener('change', () => {
        if (!input.checked) return;
        closeMenu(); state.mode = mode; state.showTasks = null; state.expandedTask = null;
        state.notice = ''; body.scrollTop = 0; render(`mode-${mode}`);
      }); modes.append(label);
    }
    const desc = el('p', 'asst-routes-mode-desc', tr(`assistant.routes.modeSummary.${state.mode}`, modeCopy[state.mode], { pct: threshold() })); desc.id = `${id}-mode-desc`;
    desc.title = desc.textContent;
    askHead.append(modes);
    const current = hooks.getRouting?.();
    section.append(askHead, desc);
    if (current) {
      const scope = current.mode != null
        ? tr('assistant.routes.sessionOverride', 'This conversation uses {mode}. Change its override in the routing menu.', { mode: routeModeLabel(current.effectiveMode || current.mode, hooks.t) })
        : tr('assistant.routes.followsDefault', 'This conversation follows the default.');
      section.append(el('p', 'asst-routes-session-note', scope));
    }
    body.append(section);
    const top = el('div', 'asst-routes-section-head asst-routes-task-head');
    const taskHeading = el('h2', 'asst-routes-section-title');
    const taskLabel = tr('assistant.routes.taskRoutes', 'Task routes');
    const disclosure = button('asst-routes-disclosure', '', () => {
      state.showTasks = !tasksOpen(); state.expandedTask = null; render('task-routes', state.showTasks);
    });
    disclosure.dataset.focusKey = 'task-routes';
    disclosure.setAttribute('aria-expanded', String(tasksOpen()));
    disclosure.setAttribute('aria-controls', `${id}-assignments`);
    const arrow = el('span', 'asst-routes-chevron'); arrow.innerHTML = ICON_CARET;
    disclosure.append(arrow, el('span', '', taskLabel), el('span', 'asst-routes-choice-count'));
    taskHeading.append(disclosure);
    const brainLabel = hooks.brainName?.() || routeModelLabel(brain(), state.catalog) || tr('assistant.routes.theBrain', 'The assistant');
    taskHeading.title = tr('assistant.routes.brainLabel', 'Routing brain: {model}', { model: brainLabel });
    top.append(taskHeading); body.append(top);
    const validation = el('p', 'asst-routes-validation', tr('assistant.routes.editorState.fixChoices', 'Fix the highlighted choices or reset them before saving.'));
    validation.setAttribute('role', 'status'); validation.hidden = true; body.append(validation);
    const assignments = el('div', 'asst-routes-reveal asst-routes-assignments'); assignments.hidden = !tasksOpen();
    const table = el('section', 'asst-routes-section'); table.id = `${id}-assignments`; table.setAttribute('aria-label', taskLabel);
    assignments.append(table); body.append(assignments);
    if (tasksOpen()) {
      table.classList.add('asst-routes-tasks');
      renderAssignments(top, table);
    } else cue.hidden = true;
    updateFoot(); body.scrollTop = scroll;
    if (active && !state.confirm && !state.suspended) focus(active);
    const rowToScroll = pendingTaskScroll && pendingTaskScroll === state.expandedTask
      ? body.querySelector(`.asst-routes-row[data-task-class="${CSS.escape(pendingTaskScroll)}"]`)
      : null;
    const trigger = reveal && !matchMedia('(prefers-reduced-motion: reduce)').matches
      ? body.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)
      : null;
    const region = trigger && document.getElementById(trigger.getAttribute('aria-controls'))?.closest('.asst-routes-reveal');
    if (region) {
      region.style.setProperty('--asst-routes-reveal-height', `${region.getBoundingClientRect().height}px`);
      region.dataset.opening = '';
      const finishReveal = () => {
        delete region.dataset.opening;
        scrollTaskIntoView(rowToScroll);
      };
      region.addEventListener('animationend', finishReveal, { once: true });
      region.addEventListener('animationcancel', finishReveal, { once: true });
    } else scrollTaskIntoView(rowToScroll);
    requestAnimationFrame(updateCue);
  }
  function renderAssignments(top, table) {
    const actions = el('div', 'asst-routes-list-actions');
    // A new build in progress is said in place of the Reload action, never as a spinner over the rows.
    const reloadText = state.modelsLoading ? tr('assistant.routes.editorState.loadingModels', 'Loading models…') : state.catalogRefreshing ? tr('assistant.routes.editorState.modelsUpdating', 'Updating models…') : tr('assistant.routes.reloadModels', 'Reload models');
    const reload = button('asst-btn asst-btn-secondary asst-routes-reload-models', reloadText, reloadModels); reload.disabled = state.modelsLoading || state.catalogRefreshing || state.saving || state.offline; reload.dataset.focusKey = 'reload-models';
    reload.dataset.state = state.modelsLoading ? 'loading' : state.catalogRefreshing ? 'refreshing' : 'idle';
    const manage = button('asst-btn asst-btn-secondary asst-routes-manage-models', tr('assistant.models.manage', 'Manage models…'), () => manageModels('manage-models')); manage.dataset.focusKey = 'manage-models';
    actions.append(manage, reload); top.append(actions);
    if (!state.modelsLoading && state.modelError) {
      const note = el('div', 'asst-routes-catalog-note'); note.setAttribute('role', 'status'); note.append(el('span', '', tr('assistant.routes.editorState.modelsFailed', 'Could not refresh the model list. Showing provider lists where available. Reload models to verify your choices.'))); table.append(note);
    } else if (!state.modelsLoading && !rowsOf(state.catalog).length) table.append(el('div', 'asst-routes-catalog-note', tr('assistant.routes.editorState.modelsEmpty', 'No models are available. Check Models or connect a provider, then reload.')));
    const list = el('div', 'asst-routes-list'); list.setAttribute('aria-busy', state.modelsLoading || state.catalogRefreshing ? 'true' : 'false');
    const taskList = tasks();
    const groups = [
      ['everyday', 'Everyday', ['quick', 'research', 'chat']],
      ['engineering', 'Engineering', ['code', 'complex', 'review']],
      ['desktop', 'Web & desktop', ['browser', 'shopping', 'computer', 'automation']],
      ['media', 'Design & media', ['design', 'image_gen', 'video_gen', 'vision']],
    ];
    const otherIds = taskList.filter(t => !groups.some(([, , ids]) => ids.includes(t.id))).map(t => t.id);
    groups.push(['other', 'Other tasks', otherIds]);
    for (const [key, label, ids] of groups) {
      const members = taskList.filter(t => ids.includes(t.id));
      if (!members.length) continue;
      const group = el('section', 'asst-routes-group');
      const heading = el('h3', '', tr(`assistant.routes.groups.${key}`, label));
      heading.id = `${id}-group-${key}`; group.setAttribute('aria-labelledby', heading.id); group.append(heading);
      for (const task of members) group.append(taskRow(task));
      list.append(group);
    }
    if (!taskList.some(task => task.id !== 'vision')) table.append(el('div', 'asst-modal-note', tr('assistant.routes.editorState.tasksEmpty', 'No task classes are available on this server.')));
    table.append(list);
  }
  function taskRow(task) {
    const pref = effectivePref(task.id);
    const model = pref ? routeCatalogRow(pref, state.catalog) : null;
    // Before the first catalog a choice is neither verified nor unverified: its check waits for the lists.
    const issue = state.modelsLoading ? null : routePreferenceIssue(pref, task, state.catalog, { partial: state.modelError });
    const node = el('div', 'asst-routes-row'); node.dataset.taskClass = task.id;
    const nameId = `${id}-task-${task.id}`;
    node.setAttribute('role', 'group'); node.setAttribute('aria-labelledby', nameId);
    const expanded = state.expandedTask === task.id;
    const details = el('div', 'asst-routes-details'); details.id = `${nameId}-details`; details.hidden = !expanded;
    const main = el('div', 'asst-routes-row-main');
    const description = el('div', 'asst-routes-row-desc', task.description); description.title = task.description;
    main.append(description);
    if (task.dispatchOnly || task.id === 'shopping' || task.id === 'computer' || task.id === 'vision') {
      const requirements = [];
      if (task.id === 'shopping') requirements.push(tr('assistant.routes.needsBrowser', 'Needs the browser'));
      if (task.dispatchOnly) requirements.push(tr('assistant.routes.workerOnly', 'Worker only'));
      if (task.visionOnly || task.id === 'computer' || task.id === 'vision') requirements.push(tr('assistant.routes.needsVision', 'Needs vision'));
      if (task.requires) requirements.push(tr(`assistant.routes.needs.${task.requires}`, task.requires));
      main.title = [task.description, requirements.join(' · ')].filter(Boolean).join(' — ');
    }
    let capabilityNote = null;
    const capable = rowsOf(state.catalog).some(m => task.requires ? m.outputs?.[task.requires] === true && m.status !== 'unavailable' : m.vision === true && m.status !== 'unavailable');
    if ((task.requires || task.visionOnly) && !state.modelsLoading && !state.modelError && !capable) {
      const empty = task.requires ? tr('assistant.routes.noCapableModel', 'No model in your catalog can make {medium} yet.', { medium: tr(`assistant.routes.medium.${task.requires === 'video' ? 'videos' : 'images'}`, task.requires) }) : tr('assistant.routes.noSeeingModel', 'No model in your catalog can see images yet.');
      description.hidden = true;
      capabilityNote = el('div', 'asst-routes-row-note', empty); capabilityNote.title = empty;
    }
    details.append(main);
    const modelCell = el('div', 'asst-routes-cell asst-routes-model-cell');
    modelCell.append(el('span', 'asst-routes-cell-label', tr('assistant.routes.columns.model', 'Model')));
    const automatic = task.id === 'shopping'
      ? tr('assistant.routes.useBrowserRoute', 'Use Browser route')
      : tr('assistant.routes.brainDecides', 'Assistant chooses');
    const label = pref ? routeModelLabel(pref, state.catalog) : automatic;
    const modelBtn = fieldButton('asst-routes-model', task, tr('assistant.routes.columns.model', 'Model'), label, async () => {
      if (currentMenu()) { closeMenu({ restoreFocus: true }); return; }
      state.menuFocus = modelBtn.dataset.focusKey;
      const emptyLabel = task.requires ? tr('assistant.routes.noCapableModel', 'No model in your catalog can make {medium} yet.', { medium: tr(`assistant.routes.medium.${task.requires === 'video' ? 'videos' : 'images'}`, task.requires) }) : tr('assistant.routes.noSeeingModel', 'No model in your catalog can see images yet.');
      const menu = await openModelMenu(modelBtn, {
        // Every provider a route can name (Antigravity included).
        brain: brain(), t: hooks.t, includeHere: true, hereLabel: automatic, title: task.label, providers: PROVIDERS,
        current: pref ? { provider: pref.provider, model: pref.model } : null, onToast: hooks.onToast,
        routingEditor: true, onManageModels: () => manageModels(modelBtn.dataset.focusKey),
        ...(task.requires ? { accept: (_p, m) => m.outputs?.[task.requires] === true, allowCustom: false, emptyLabel } : {}),
        ...(task.visionOnly ? { accept: (_p, m) => m.vision === true && m.status !== 'unavailable', allowCustom: false, emptyLabel } : {}),
        onSelect: target => {
          if (target?.here) setChoice(task.id, null, modelBtn.dataset.focusKey);
          else if (target?.model) {
            const nextRow = catalogModelRow(target.provider, target.model, state.catalog);
            const levels = modelEffortIds(nextRow);
            // Off stays Off only on a model that can run without thinking; elsewhere it goes back to the default, never to a level.
            const effort = !pref?.effort ? null
              : pref.effort === ROUTE_EFFORT_OFF ? (routeEffortChoices(target.provider, nextRow).some(e => e.off) ? ROUTE_EFFORT_OFF : null)
              : levels ? clampEffortId(pref.effort, levels) : pref.provider === target.provider ? pref.effort : null;
            setChoice(task.id, { kind: task.dispatchOnly ? 'dispatch' : pref?.kind || task.defaultKind || 'direct', provider: target.provider, model: target.model, effort, accountId: routeModelAccount(pref, target.provider), label: target.label || target.model }, modelBtn.dataset.focusKey);
          }
        },
      });
      if (menu && overlay.isConnected && !state.suspended) adoptMenu(menu, overlay);
    });
    // Keys are stable across translations; accessible names use the translated field.
    modelBtn.dataset.focusKey = `${task.id}-model`; caret(modelBtn); modelBtn.setAttribute('aria-haspopup', 'dialog');
    modelBtn.title = label;
    if (pref?.provider) { const shown = providerMeta(displayProvider(pref)); const mark = el('span', 'asst-icon'); mark.setAttribute('aria-hidden', 'true'); mark.innerHTML = shown.icon; mark.style.color = shown.color; modelBtn.prepend(mark); }
    modelCell.append(modelBtn);
    const source = el('span', 'asst-routes-source');
    let sourceText = pref ? tr('assistant.routes.source.yours', 'Your choice') : automatic;
    source.dataset.source = issue === 'disabled' ? 'disabled' : issue ? 'incapable' : pref ? 'yours' : 'default';
    if (issue) { sourceText = tr(`assistant.routes.issueLabel.${issue}`, tr('assistant.routes.issueLabel.unverified', 'Unverified')); source.setAttribute('data-tooltip', issueText(issue, task)); }
    const edited = own(changes().preferences || {}, task.id); source.dataset.edited = String(edited);
    if (edited) sourceText += tr('assistant.routes.editorState.edited', ' · edited');
    source.id = `${nameId}-source`; source.setAttribute('role', 'img'); source.setAttribute('aria-label', sourceText); source.title = sourceText;
    source.innerHTML = issue ? ICON_ISSUE : pref ? ICON_CHOICE : ICON_AUTO;
    modelBtn.insertBefore(source, modelBtn.querySelector('.asst-dd-caret')); modelBtn.setAttribute('aria-describedby', source.id);
    details.append(modelCell);

    const efforts = pref ? routeEffortChoices(pref.provider, model) : [];
    const hasEffort = efforts.some(e => !e.off);
    const effortText = !pref ? tr('assistant.routes.brainDecides', 'Assistant chooses') : pref.effort ? effortName(pref.effort) : hasEffort ? defaultEffort(model) : tr('assistant.routes.effortNotSupported', 'Not supported');
    const effortBtn = fieldButton('asst-routes-effort', task, tr('assistant.routes.columns.effort', 'Effort'), effortText, () => {
      state.menuFocus = effortBtn.dataset.focusKey;
      const menu = openMenuFor(effortBtn, tr('assistant.brain.effort', 'Thinking effort'), [
        { kind: 'radio', id: '', label: defaultEffort(model), desc: tr('assistant.routes.effortNote', 'Default effort uses the model default when the brain does not propose a level.'), selected: !pref.effort, onSelect: () => setChoice(task.id, { ...pref, effort: null }, effortBtn.dataset.focusKey) },
        ...efforts.map(e => ({ kind: 'radio', id: e.id, label: effortName(e.id), selected: e.id === pref.effort, onSelect: () => setChoice(task.id, { ...pref, effort: e.id }, effortBtn.dataset.focusKey) })),
      ]); return menu;
    });
    effortBtn.dataset.focusKey = `${task.id}-effort`; effortBtn.disabled = !pref || (!hasEffort && !pref.effort); if (!effortBtn.disabled) caret(effortBtn);
    effortBtn.title = effortText;
    // The model control already names who chooses an automatic route. Keep the
    // other cells quiet, and retain the complete default effort in the name/menu.
    const unusedValue = tr('assistant.routes.editorUnusedValue', '—');
    const effortValue = effortBtn.disabled ? unusedValue : pref.effort ? effortText : tr('assistant.routes.editorEffortAuto', 'Auto');
    effortBtn.querySelector('.asst-dd-label').textContent = effortValue;
    if (effortValue !== unusedValue && effortValue !== effortText) effortBtn.setAttribute('aria-label', tr('assistant.routes.fieldLabel', '{task}: {field}, {value}', { task: task.label, field: tr('assistant.routes.columns.effort', 'Effort'), value: `${effortValue} · ${effortText}` }));
    const effortCell = el('div', 'asst-routes-cell asst-routes-effort-cell'); effortCell.append(el('span', 'asst-routes-cell-label', tr('assistant.routes.columns.effort', 'Effort')), effortBtn); details.append(effortCell);
    const kind = routeExecutionKind(pref, task, brain());
    const runLabel = task.id === 'chat' ? tr('assistant.routes.inConversation', 'In conversation') : !pref ? task.dispatchOnly ? tr('assistant.routes.workerChooses', 'Worker · assistant chooses') : tr('assistant.routes.brainDecides', 'Assistant chooses') : kind === 'direct' ? tr('assistant.routes.inConversation', 'In conversation') : tr('assistant.routes.onWorker', '{provider} worker', { provider: providerMeta(pref.provider).label });
    const run = fieldButton('asst-routes-run', task, tr('assistant.routes.columns.run', 'Runs in'), runLabel, () => openMenuFor(run, tr('assistant.routes.columns.run', 'Runs in'), [
      { kind: 'radio', id: 'direct', label: tr('assistant.routes.inConversation', 'In conversation'), desc: tr('assistant.routes.conversationDesc', 'Continue this conversation on the chosen model for this task.'), selected: kind === 'direct', onSelect: () => setChoice(task.id, { ...pref, kind: 'direct' }, run.dataset.focusKey) },
      { kind: 'radio', id: 'dispatch', label: tr('assistant.routes.onWorker', '{provider} worker', { provider: providerMeta(pref?.provider).label }), desc: tr('assistant.routes.workerDesc', 'Hand the task to a worker and show its result here.'), selected: kind === 'dispatch', onSelect: () => setChoice(task.id, { ...pref, kind: 'dispatch' }, run.dataset.focusKey) },
    ]));
    run.dataset.focusKey = `${task.id}-run`; run.disabled = !pref || task.dispatchOnly || pref.provider !== brain().provider || task.id === 'chat';
    const inConversation = task.id === 'chat' || (pref && kind === 'direct');
    const runValue = inConversation ? tr('assistant.routes.editorInConversation', 'This conversation') : pref ? providerMeta(pref.provider).label : unusedValue;
    run.querySelector('.asst-dd-label').textContent = runValue;
    if (inConversation) run.setAttribute('aria-label', tr('assistant.routes.fieldLabel', '{task}: {field}, {value}', { task: task.label, field: tr('assistant.routes.columns.run', 'Runs in'), value: runValue }));
    if (!run.disabled) caret(run);
    run.title = runLabel;
    if (task.dispatchOnly) run.title = tr('assistant.routes.workerOnly', 'Worker only');
    else if (pref && pref.provider !== brain().provider && task.id !== 'chat') run.title = tr('assistant.routes.otherProviderWorker', 'A model from another provider runs on a worker.');
    const runCell = el('div', 'asst-routes-cell asst-routes-run-cell'); runCell.append(el('span', 'asst-routes-cell-label', tr('assistant.routes.columns.run', 'Runs in')), run); details.append(runCell);
    const account = routeAccountView(pref, task, brain(), { 'claude-code': getCachedClaudeAccounts(), codex: getCachedCodexAccounts() }, { 'claude-code': getClaudeWorkerAccountId(), codex: getCodexWorkerAccountId() }, hooks.t);
    const accountCell = el('div', 'asst-routes-cell asst-routes-account-cell');
    const accountBtn = fieldButton('asst-routes-account', task, tr('assistant.routes.columns.account', 'Account'), account.label, () => {
      state.menuFocus = `${task.id}-account`;
      openMenuFor(accountBtn, tr('assistant.routes.columns.account', 'Account'), account.options.map(o => ({ ...o, kind: 'radio', onSelect: () => setChoice(task.id, { ...pref, accountId: o.id || null }, `${task.id}-account`) })));
    });
    accountBtn.dataset.focusKey = `${task.id}-account`; accountBtn.disabled = account.readOnly; accountBtn.title = account.hint;
    if (!account.readOnly) caret(accountBtn);
    if (account.warning) accountBtn.classList.add('asst-dd-warn');
    accountCell.append(el('span', 'asst-routes-cell-label', tr('assistant.routes.columns.account', 'Account')), accountBtn); details.append(accountCell);
    const resetCell = el('div', 'asst-routes-reset-cell');
    if (pref) { const reset = button('asst-iconbtn asst-routes-reset', tr('assistant.routes.reset', 'Reset {taskClass}', { taskClass: task.label }), () => setChoice(task.id, null, `${task.id}-model`)); reset.dataset.focusKey = `${task.id}-reset`; reset.title = reset.getAttribute('aria-label'); reset.innerHTML = ICON_RESET; resetCell.append(reset); }
    details.append(resetCell);
    // The summary names the exception. The open editor explains it beside the affected fields.
    if (account.warning) { const note = el('div', 'asst-routes-row-warning', account.warning); note.title = account.warning; note.id = `${nameId}-account-warning`; accountBtn.setAttribute('aria-describedby', note.id); description.hidden = true; main.append(note); }
    if (capabilityNote) main.append(capabilityNote);
    if (issue) { description.hidden = true; main.querySelector('.asst-routes-row-note')?.remove(); const note = el('div', 'asst-routes-row-warning', issueText(issue, task)); note.title = note.textContent; note.id = `${nameId}-issue`; modelBtn.setAttribute('aria-describedby', `${source.id} ${note.id}`); modelBtn.title = `${label} — ${note.textContent}`; main.append(note); }
    if (task.id === 'chat' || task.id === 'vision') {
      description.hidden = true;
      const text = task.id === 'chat' ? tr('assistant.routes.chatInactive', 'Plain chat stays on the current brain. A stored Chat choice is not applied in any mode.') : tr('assistant.routes.visionFallback', 'Vision fallback, not a task class. Used when the chosen model cannot see image input.');
      const context = el('div', 'asst-routes-row-context', text); context.title = text; context.id = `${nameId}-context`; main.append(context);
      modelBtn.setAttribute('aria-describedby', `${modelBtn.getAttribute('aria-describedby')} ${context.id}`);
      if (task.id === 'chat') node.dataset.inactive = 'true';
    }
    const summary = button('asst-routes-toggle', '', () => {
      closeMenu(); state.expandedTask = expanded ? null : task.id; pendingTaskScroll = state.expandedTask; render(`${task.id}-toggle`, !expanded);
    });
    summary.dataset.focusKey = `${task.id}-toggle`;
    summary.setAttribute('aria-expanded', String(expanded)); summary.setAttribute('aria-controls', details.id);
    const summaryName = el('span', 'asst-routes-summary-name asst-routes-row-label', task.label); summaryName.id = nameId;
    const summaryValue = el('span', 'asst-routes-summary-value');
    if (pref?.provider) {
      const mark = el('span', 'asst-icon'); mark.setAttribute('aria-hidden', 'true');
      const shown = providerMeta(displayProvider(pref)); mark.innerHTML = shown.icon; mark.style.color = shown.color; summaryValue.append(mark);
    }
    summaryValue.append(el('span', 'asst-routes-summary-model', label));
    let statusText = '';
    if (issue) statusText = tr(`assistant.routes.issueLabel.${issue}`, 'Unverified');
    else if (capabilityNote) statusText = tr('assistant.routes.noMatch', 'No capable model');
    else if (account.warning) statusText = tr('assistant.routes.checkAccount', 'Check account');
    else if (task.id === 'chat') statusText = tr('assistant.routes.notApplied', 'Not applied');
    else if (task.id === 'vision') statusText = tr('assistant.routes.fallbackLabel', 'Fallback');
    if (edited && !statusText) statusText = tr('assistant.routes.choiceEdited', 'Edited');
    const status = el('span', 'asst-routes-summary-status', statusText);
    status.hidden = !statusText;
    const chevron = el('span', 'asst-routes-chevron'); chevron.innerHTML = ICON_CARET; chevron.setAttribute('aria-hidden', 'true');
    summary.append(summaryName, summaryValue, status, chevron);
    summary.title = [task.label, label, pref ? runLabel : '', issue ? issueText(issue, task) : ''].filter(Boolean).join(' · ');
    summary.setAttribute('aria-label', [task.label, pref && providerMeta(displayProvider(pref)).label, label, pref?.effort && effortName(pref.effort), pref && runLabel, statusText].filter(Boolean).join(' · '));
    node.dataset.custom = String(!!pref);
    node.dataset.issue = String(!!(issue || account.warning || capabilityNote));
    const reveal = el('div', 'asst-routes-reveal'); reveal.append(details);
    node.append(summary, reveal);
    return node;
  }
  async function manageModels(focusKey = 'reload-models') {
    closeMenu(); state.suspended = true; overlay.hidden = true;
    try {
      await openModelsManager({ ...hooks, tab: 'archived', onClose: () => { state.suspended = false; overlay.hidden = false; focus(focusKey); reloadModels(); } });
    } catch { state.suspended = false; overlay.hidden = false; focus(focusKey); }
  }
  async function reloadModels() {
    if (state.modelsLoading || state.catalogRefreshing || state.offline) return;
    const restoreFocus = document.activeElement?.dataset.focusKey === 'reload-models';
    state.modelsLoading = true; closeMenu(); render();
    try { state.catalog = await loadRouteModels(); state.modelError = routeModelsStatus().partial; modelsWatch.seed(state.catalog); }
    catch { state.modelError = true; }
    if (!overlay.isConnected) return;
    state.modelsLoading = false; state.notice = state.modelError ? '' : tr('assistant.routes.editorState.modelsUpdated', 'Model list updated. Your unsaved changes are kept.');
    render(restoreFocus && document.activeElement === closeBtn ? 'reload-models' : undefined);
  }
  function adoptRouting(data, pending) {
    state.data = data; state.version = data.version ?? null; state.initialMode = normalizeRouteMode(data.routing?.defaultMode, DEFAULT_ROUTE_MODE);
    state.mode = pending.defaultMode || state.initialMode; state.prefs = { ...(data.routing?.preferences || {}) }; state.patch = pending.preferences || {}; state.conflict = false;
  }
  // Rows are drawn from the page's last catalog; a new build replaces them only when it draws differently.
  let catalogRefresh = 0;
  async function refreshCatalog() {
    const mine = ++catalogRefresh;
    state.catalogRefreshing = true;
    let next = null, failed = false;
    try { next = await loadRouteModels(); } catch { failed = true; }
    if (!overlay.isConnected || mine !== catalogRefresh) return;
    state.catalogRefreshing = false;
    const partial = failed || routeModelsStatus().partial;
    // A build without the server's catalog (the window's lists standing in) never replaces a complete one
    // the rows already show: they stay, marked unverified, and Reload models is offered again.
    if (next && partial && state.catalog && !state.modelError) next = null;
    const changed = next && catalogSignature(next) !== catalogSignature(state.catalog);
    const checksChanged = state.modelsLoading || partial !== state.modelError;
    if (next) { state.catalog = next; modelsWatch.seed(next); state.modelError = partial; } else state.modelError = true;
    state.modelsLoading = false;
    // The same lists: only the Reload action changes back. Otherwise the rows are drawn again where
    // the user is (focus kept); an open menu is not taken away: the rows follow once it closes.
    if (changed || checksChanged || !next) { if (!currentMenu()) render(document.activeElement?.dataset?.focusKey); else state.pendingRender = true; }
    else { const reload = body.querySelector('.asst-routes-reload-models'); if (reload) { reload.textContent = tr('assistant.routes.reloadModels', 'Reload models'); reload.setAttribute('aria-label', reload.textContent); reload.disabled = state.saving || state.offline; reload.dataset.state = 'idle'; } body.querySelector('.asst-routes-list')?.setAttribute('aria-busy', 'false'); }
  }
  async function load(preserve = false) {
    const pending = preserve ? changes() : {};
    state.loading = true; state.error = '';
    // First paint from what the page already has: the routing answer kept from the last open
    // (or the panel's warm-up) and the last catalog loaded. Both are read again right after.
    const kept = !preserve && cachedRouting();
    const catalog = cachedRouteModels();
    state.catalog = catalog; state.modelsLoading = !catalog; state.modelError = catalog ? routeModelsStatus().partial : false; modelsWatch.seed(catalog);
    if (kept) { adoptRouting(kept, pending); state.loading = false; }
    const catalogDone = refreshCatalog(); // starts now; the paint below already says "Updating models…"
    render();
    // Accounts: the cached lists draw the Account column now; the fresh ones redraw it if they differ.
    const accountsBefore = JSON.stringify([getCachedClaudeAccounts(), getCachedCodexAccounts()]);
    const accountsDone = Promise.allSettled([fetchClaudeAccounts(true), fetchCodexAccounts(true)]).then(() => {
      if (overlay.isConnected && state.data && JSON.stringify([getCachedClaudeAccounts(), getCachedCodexAccounts()]) !== accountsBefore && !currentMenu()) render(document.activeElement?.dataset?.focusKey);
    });
    let routingChanged = false;
    try {
      const data = await loadRouting();
      if (!overlay.isConnected) return;
      const moved = state.data && (data.version ?? null) !== state.version;
      // A later version while the user already edits: say so, as a Reload does; otherwise adopt it quietly.
      if (!state.data || moved || preserve) {
        adoptRouting(data, state.data ? changes() : pending);
        routingChanged = true;
        if (preserve || (moved && dirty())) state.notice = tr('assistant.routes.editorState.settingsReloaded', 'Latest settings loaded. Your edits are kept; review them before saving.');
      }
    } catch (err) {
      if (!overlay.isConnected) return;
      state.error = err.status === 403 ? tr('assistant.routes.editorState.permission', 'You do not have permission to edit routing settings.') : err.status === 404 ? tr('assistant.routes.unavailable', 'Model routing is not available on this server yet.') : tr('assistant.routes.loadFailed', 'Could not load model routes');
    }
    state.loading = false;
    if (routingChanged || !kept || state.notice || state.error) render(document.activeElement?.dataset?.focusKey); else updateFoot();
    if (!preserve && !kept) focus();
    // The open is done at the first complete paint; the catalog and the accounts finish on their own.
    catalogDone.catch(() => {}); accountsDone.catch(() => {});
  }
  async function save() {
    if (saveBtn.disabled) return;
    const patch = changes(); state.saving = true; state.error = ''; updateFoot(); closeMenu();
    try {
      const res = await putRouting(patch, state.version);
      // The next open paints from what was just saved.
      rememberRouting({ ...state.data, ...res, routing: res?.routing || state.data?.routing });
      try { hooks.onSaved?.(res?.routing || null, res); } catch { /* host callback */ }
      finishClose();
    } catch (err) {
      state.saving = false;
      if (err.status === 409 || err.code === 'VERSION_CONFLICT') { state.conflict = true; state.error = tr('assistant.routes.conflict', 'Settings changed elsewhere. Reload to keep your edits and review the latest choices.'); }
      else if (err.code === 'ROUTING_INVALID') state.error = tr('assistant.routes.invalidField', 'Invalid routing setting: {field}', { field: err.message || '' });
      else state.error = err.status === 403 ? tr('assistant.routes.editorState.permission', 'You do not have permission to edit routing settings.') : tr('assistant.routes.saveFailed', 'Could not save. Your edits are kept; try again.');
      render();
    }
  }
  render(); closeBtn.focus(); await load(); return editor || { el: overlay, close, focus };
}

import { openMenu } from './asst-menu.js';
function openMenuFor(anchor, title, items) {
  if (currentMenu()) { closeMenu({ restoreFocus: true }); return null; }
  const menu = openMenu(anchor, { title, items, className: `asst-route-field-menu${anchor.classList.contains('asst-routes-account') ? ' asst-route-account-menu' : ''}`, role: 'menu' });
  const overlay = anchor.closest('.asst-routes-overlay'); if (overlay) adoptMenu(menu, overlay); return menu;
}
function adoptMenu(menu, overlay) {
  const active = menu.el.contains(document.activeElement) ? document.activeElement : null;
  for (const item of menu.el.querySelectorAll('.asst-dd-item')) if (!item.title) item.title = item.textContent.trim();
  overlay.append(menu.el); active?.focus({ preventScroll: true });
}
