import { migrateStoredTools } from './tool-list-storage.js';
import { configureToolPickerTranslation, toolPickerHTML, readToolPicker, updateToolPicker, taskToolHost as strictToolHost, toolWord } from './tool-list-picker.js';
// SynaBun Neural Interface — the Schedules window.
// A rail of views (Up next, All, Needs attention, Paused, Timers, Activity) and of groups, one
// list of schedules with their details on demand, and the editors in place of the list. What a
// view lists and how a schedule's state reads is decided in schedules-view.js (DOM-free).

import { opencodeModelEnabled, selectorHiddenModels } from './ocp-hidden-models.js';
import { emit, on } from './state.js';
import { storage } from './storage.js';
import { frameRect } from './app-frame.js';
import { t, tp, getLocale } from './i18n.js';
import { KEYS } from './constants.js';
import { isGuest, hasPermission, showGuestToast } from './ui-sync.js';
import { registerLaunchPrefetch } from './launch-prefetch.js';
import { sendToPanel } from './claude-panel-lazy.js';
import { openAntigravityWithPrompt } from './ui-antigravity-panel.js';
import { getProviderMeta } from './provider-icons.js';
import { fetchAutomationApprovals, openApprovalDialog } from './ui-automation-approval.js';
import { scheduleFlag } from './automation-approval-view.js';
import { moreLoginFieldHTML, readMoreLoginField, wireMoreLoginFields, ensureMoreLoginProfiles, loadMoreLoginProfiles } from './morelogin-profile-field.js';
import {
  getNativeLoopRouterClaimToken,
  getNativeLoopRouterWindowId,
} from './ui-native-loop-router.js';
import {
  CLI_PROFILES,
  ensureModelsForProfile,
  onOpencodeModelsChange,
  fetchToolCatalog,
  fetchCodexAccounts,
  getCachedCodexAccounts,
  getCachedToolCatalog,
  getEffortLevelsForModel,
  getEffortLevelsForProfile,
  getModelsForProfile,
  formatModelOptionLabel,
  isDynamicModelProfile,
  migrateLaunchRecords,
  migrateProviderId,
  migrateProviderModel,
  modelSelectorValue,
  modelMatchesSelector,
  normalizeEffortForProfile,
  profileSupportsEffort,
} from './agent-runtime-options.js';
import {
  automationContextOptions,
  automationModelOptions,
  normalizeAutomationSelection,
} from './automation-context.js';
import {
  fetchLoopTemplates,
  fetchSchedules,
  fetchSchedule,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  testSchedule,
  startScheduleTimer,
  cancelScheduleTimer,
  fetchScheduleTimers,
  fetchScheduleGroups,
  createScheduleGroup,
  updateScheduleGroup,
  deleteScheduleGroup,
  reorderScheduleGroups,
  createQuickTimer,
  fetchQuickTimers,
  cancelQuickTimer,
  triggerQuickTimerNow,
} from './api.js';
import {
  LIST_SCOPES,
  SORTS,
  VIEW_SCOPES,
  dayLabel,
  describeCron,
  formatAgo,
  formatCountdown,
  fullDateTime,
  groupIdOf,
  groupSummary,
  inScope,
  lastRunState,
  launchFacts,
  listJoin,
  matchesQuery,
  oneLine,
  scopeCounts,
  setSchedulesViewTranslator,
  shortWhen,
  sortSchedules,
  weekdayName,
  whenLabel,
} from './schedules-view.js';
import {
  closeDropdowns,
  controlOf,
  dropdownHTML,
  setDropdownItems,
  setDropdownValue,
  wireDropdowns,
} from './cc-dropdown.js';

const $ = (id) => document.getElementById(id);
const PANEL_ID = 'schedules-studio-panel';
const POLL_INTERVAL = 1000;
const LAYOUT_KEY = KEYS.PANEL_PREFIX + 'schedules-window';
const DOCK_KEY = 'sched-window-docked';
const DIM_KEY = 'sched-window-dim';
const RAIL_KEY = 'sched-window-rail-collapsed';
const SCOPE_KEY = 'sched-view-scope';
const SORT_KEY = 'sched-view-sort';
const COLLAPSED_KEY = 'sched-collapsed-groups';
const REOPEN_KEY = 'synabun-schedules-reopen'; // sessionStorage, for one reload
const DEFAULT_GROUP_COLOR = '#4fc3f7';

// The Studios' icons and window geometry load on the first open: this module is loaded before the page is shown and
// the boot budget (tests/boot-critical-path.test.mjs) has no room for them. A close during that load cancels the open.
let studioIcons = null;
let studioOpenRect = null;
let _shellLoads = 0;
let _closeCount = 0;
let _panel = null;
let _backdrop = null;
let _abort = null;            // the window's document/window listeners
let _opener = null;           // focus goes back here when the window closes
let _templates = [];
let _schedules = [];
let _groups = [];
let _scheduleTimerData = {};
let _quickTimers = [];
let _loading = false;         // the window waits for a load (opening it, Try again)
let _pendingAction = null;    // an editor asked for before the data is there opens once it is
let _loadError = null;        // what the latest load could not fetch, as a sentence
let _loadSeq = 0;
const _loaded = { schedules: false, templates: false, groups: false }; // each list arrived once
let _timersSeq = 0;
let _timersLoaded = false;
let _timersError = null;
let _cliReport = null;        // what a group's change of CLI did to its schedules (resetSchedulesForCli)
let _frame = null;            // what the main area is built for: list, timers, activity, editor
let _scope = 'all';
let _sort = 'next';
let _query = '';
const _expanded = new Set();
const _collapsed = new Set();
let _scheduleEditor = null;   // the draft while the schedule editor is open
// The "MoreLogin profile" row of the editors and the timer form is morelogin-profile-field.js. MoreLogin's profiles
// change outside SynaBun: the list is asked again for every editor that opens (and by the row's Refresh).
let _mlProfilesFor = null;    // the draft the list was last asked for
let _qtMoreLogin = { moreloginEnvId: null, moreloginEnvName: null }; // the timer form's choice, kept while the window lives
let _groupEditorId = null;    // the group being edited; null with a draft = a new group
let _groupEditorDraft = null;
let _confirm = null;          // { kind: 'schedule' | 'group', id, opener }
// What an agent changed and the owner has not approved (GET /api/automation-approvals; finding 3 of 2026-11-11).
let _approvals = { schedules: {}, templates: {} };
let _draggingScheduleId = null;
let _pollTimer = null;
let _refreshTimer = null;
let _lastAutoRefresh = 0;
let _selectedQtMinutes = null;
let _qtUsesBrowser = null;
let _syncReady = false;
let _promptModal = null;
let _promptBackdrop = null;
let _promptKeyHandler = null;
const _modelLoadRequests = new Set();
// The models switched off in Assistant → Models (GET /api/assistant/hidden-models), per provider; null = not known,
// and then nothing is said. OpenCode's list is ocp-hidden-models.js's. A warning only: no launch looks at them.
// schedule-model-warning.js decides; it loads with the window's data (the boot budget has no room for it).
let _assistantOffLists = null;
let _offListsSeq = 0;
let _warnings = null;
let _warningsLoad = null;

let _launchProfile = migrateProviderId(storage.getItem('as-launch-profile') || 'claude-code');
const _storedLaunchSelection = normalizeAutomationSelection(
  _launchProfile, migrateProviderModel(_launchProfile, storage.getItem('as-launch-model')), storage.getItem('as-launch-context-mode'),
);
let _launchModel = _storedLaunchSelection.model;
let _launchContextMode = _storedLaunchSelection.contextMode || 'default';
storage.setItem('as-launch-model', _launchModel || '');
storage.setItem('as-launch-context-mode', _launchContextMode);
let _launchEffort = storage.getItem('as-launch-effort') || 'off';
let _launchTools = (() => { try { return JSON.parse(storage.getItem('as-launch-tools') || 'null'); } catch { return null; } })();
let _launchAccount = storage.getItem('as-launch-account') || 'default'; // Codex ChatGPT account (CODEX_HOME)
let _codexAccountsRequested = false; // lazy-fetch guard for account selects

const _s = (d) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const ICONS = {
  clock: _s('<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 2.5"/>'),
  next: _s('<path d="M2.5 8h7.5"/><path d="M7 4.5 10.5 8 7 11.5"/><path d="M13.5 3.5v9"/>'),
  plus: _s('<path d="M8 3v10M3 8h10"/>'),
  bolt: _s('<path d="M9 2L4 9h4l-1 5 5-7H8l1-5z"/>'),
  edit: _s('<path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z"/>'),
  script: _s('<path d="M3.5 2h6.5l3 3v8.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-11a.5.5 0 0 1 .5-.5z"/><path d="M5.5 7h5M5.5 9.5h5M5.5 12h3"/>'),
  close: _s('<path d="M4 4l8 8M12 4l-8 8"/>'),
  pause: _s('<path d="M5.5 3.5v9M10.5 3.5v9"/>'),
  play: _s('<path d="M5 3l8 5-8 5V3z"/>'),
  back: _s('<path d="M10 3L5 8l5 5"/>'),
  chevron: _s('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  up: _s('<path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7"/>'),
  down: _s('<path d="M8 3.5v9M4.5 9 8 12.5 11.5 9"/>'),
  folder: _s('<path d="M2.5 5h4l1 1.5h6v6a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/>'),
  list: _s('<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>'),
  alert: _s('<path d="M8 2.3 14.2 13H1.8L8 2.3z"/><path d="M8 6.5v3"/><path d="M8 11.4h.01"/>'),
  timer: _s('<circle cx="8" cy="9" r="5"/><path d="M8 6.5V9l1.6 1"/><path d="M6.5 2h3"/>'),
  activity: _s('<path d="M1.5 8h3l2-4.5 3 9 2-4.5h3"/>'),
  search: _s('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>'),
  trash: _s('<path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 9h6.6l.7-9"/>'),
  move: _s('<path d="M8 2v12M2 8h12"/><path d="M6 4 8 2l2 2M6 12l2 2 2-2M4 6 2 8l2 2M12 6l2 2-2 2"/>'),
  eye: _s('<path d="M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4z"/><circle cx="8" cy="8" r="2"/>'),
  sparkle: _s('<path d="M8 2L9.2 6.8L14 8L9.2 9.2L8 14L6.8 9.2L2 8L6.8 6.8L8 2z"/>'),
  lock: _s('<rect x="4" y="7" width="8" height="7" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
  ok: _s('<circle cx="8" cy="8" r="6"/><path d="M5.5 8.2 7.2 9.9 10.6 6.3"/>'),
  failed: _s('<circle cx="8" cy="8" r="6"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"/>'),
  started: _s('<circle cx="8" cy="8" r="6"/><path d="M6.9 5.7 10.3 8l-3.4 2.3z"/>'),
  stopped: _s('<circle cx="8" cy="8" r="6"/><rect x="6" y="6" width="4" height="4" rx=".5"/>'),
  never: _s('<circle cx="8" cy="8" r="6" stroke-dasharray="2.2 2.2"/>'),
};
const RESULT_ICON = { ok: ICONS.ok, failed: ICONS.failed, started: ICONS.started, stopped: ICONS.stopped, interrupted: ICONS.alert, never: ICONS.never, other: ICONS.never };

// Words: every string the window shows is a `schedules.*` key of i18n/<locale>.json; the ones
// schedules-view.js decides read through the translator set here. What the user named (schedules,
// groups, automations) and what a provider named (models, accounts, CLIs) show as they are.
setSchedulesViewTranslator((key, params) => t(`schedules.view.${key}`, params), getLocale);
// The same strings, escaped for markup.
const te = (key, params) => esc(t(key, params));
const tpe = (key, count, params) => esc(tp(key, count, params));

const VIEWS = {
  upcoming: { icon: ICONS.next },
  all: { icon: ICONS.list },
  attention: { icon: ICONS.alert },
  paused: { icon: ICONS.pause },
  timers: { icon: ICONS.timer },
  activity: { icon: ICONS.activity },
};
const viewLabel = (scope) => t(`schedules.views.${scope}`);

// A preset is a phrase (`key`) or a time of day, which reads the same in every language.
const CRON_PRESET_GROUPS = [
  { group: 'frequency', presets: [
    { key: 'every15min', cron: '*/15 * * * *' },
    { key: 'every30min', cron: '*/30 * * * *' },
    { key: 'everyHour', cron: '0 * * * *' },
    { key: 'every2hours', cron: '0 */2 * * *' },
    { key: 'every6hours', cron: '0 */6 * * *' },
  ] },
  { group: 'daily', presets: [
    { time: '09:00', cron: '0 9 * * *' },
    { time: '12:00', cron: '0 12 * * *' },
    { time: '18:00', cron: '0 18 * * *' },
    { key: 'twiceADay', cron: '0 10,18 * * *' },
    { key: 'threeTimesADay', cron: '0 9,14,19 * * *' },
  ] },
  { group: 'weekly', presets: [
    { key: 'weekdays0900', cron: '0 9 * * 1-5' },
    { key: 'weekdaysTwice', cron: '0 10,18 * * 1-5' },
    { key: 'weekends1000', cron: '0 10 * * 0,6' },
    { key: 'monWedFri', cron: '0 9 * * 1,3,5' },
    { key: 'tueThu', cron: '0 9 * * 2,4' },
  ] },
];
const presetLabel = (preset) => (preset.key ? t(`schedules.presets.${preset.key}`) : preset.time);

// The words of the launch popups that agent-runtime-options.js and automation-context.js write in
// English for every window: the ones the Schedules window shows read in the page's language. A
// word not listed (a level or a description a provider named) shows as it is.
const LAUNCH_WORDS = {
  Off: 'off', Auto: 'auto', Default: 'default', Low: 'low', Med: 'medium', High: 'high', XHigh: 'xhigh', Max: 'max', Ultra: 'ultra',
  'No thinking': 'noThinking', Minimal: 'minimal', Balanced: 'balanced', Deep: 'deep', 'Very deep': 'veryDeep',
  Maximum: 'maximum', 'Config default': 'configDefault', 'Model default': 'modelDefault', Light: 'light',
  'Maximum, with delegation': 'maximumDelegated',
};
const launchWord = (text) => (Object.prototype.hasOwnProperty.call(LAUNCH_WORDS, text) ? t(`schedules.launch.word.${LAUNCH_WORDS[text]}`) : text);

function readJson(key, fallback) {
  try { const value = JSON.parse(storage.getItem(key) || 'null'); return value ?? fallback; } catch { return fallback; }
}

function readScope() {
  const saved = storage.getItem(SCOPE_KEY);
  return saved && (VIEW_SCOPES.includes(saved) || saved === 'ungrouped' || saved.startsWith('group:')) ? saved : 'all';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const domId = (value) => String(value ?? '').replace(/[^\w-]/g, '_');
// A choice of a popup (cc-dropdown.js). The one shown is the last marked `selected`, else the
// first, as in a <select>: a saved value a list lacks is added as a choice of its own, marked.
const opt = (value, label, selected = false) => ({ value: value ?? '', label: String(label ?? ''), selected: !!selected });
const cssColor = (value) => (value && CSS.supports('color', String(value)) ? String(value) : 'var(--stg-off)');

function showToast(msg) {
  const existing = document.querySelector('.as-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'as-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = msg;
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 180);
  }, 2500);
}

function getTemplate(id) {
  return _templates.find(t => t.id === id) || null;
}

function getGroup(id) {
  return _groups.find(g => g.id === id) || null;
}

function orderedGroups() {
  return _groups.map((group, index) => ({ group, index }))
    .sort((a, b) => ((a.group.order ?? a.index) - (b.group.order ?? b.index)) || (a.index - b.index))
    .map(entry => entry.group);
}

const groupIds = () => new Set(_groups.map(g => g.id));
const editorOpen = () => !!_scheduleEditor || !!_groupEditorDraft;
// Until the schedules, the automations and the groups have each loaded once, the list cannot say
// what is where and an editor could only offer less than was saved: neither is shown.
const dataIncomplete = () => !_loaded.schedules || !_loaded.templates || !_loaded.groups;
const editorsWait = () => _loading || dataIncomplete();
const countsKnown = () => !_loading && !dataIncomplete();
const listScope = () => LIST_SCOPES.includes(_scope) || _scope === 'ungrouped' || !!groupIdOf(_scope);

function formatTimerCountdown(firesAtISO) {
  const diff = new Date(firesAtISO) - Date.now();
  if (diff <= 0) return t('schedules.timers.firing');
  const mins = Math.ceil(diff / 60_000);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? t('schedules.timers.countdownHours', { h, m }) : t('schedules.timers.countdownHour', { h });
  }
  return t('schedules.timers.countdownMinutes', { m: mins });
}

// ── Opening and closing ──

export function initSchedulesStudio() {
  // Launch: the lists are read once the page has painted (launch-prefetch.js), so the first open paints from them.
  registerLaunchPrefetch('schedules', () => (isGuest() && !hasPermission('automations') ? undefined : loadData()), { order: 74 });
  on('automations:open-schedules', (opts) => openPanel(opts || {}));
  on('schedules:open', (opts) => openPanel(opts || {}));
  on('schedules:toggle', () => (_panel || _shellLoads ? closePanel() : openPanel({})));
  setupSync();
  // A language change reloads the app (i18n.js): an open window opens again, in the new language,
  // on the view it showed (Settings does the same for itself).
  window.addEventListener('synabun:locale-change', () => {
    if (!_panel) return;
    try { sessionStorage.setItem(REOPEN_KEY, _scope); } catch { /* private mode: the reload leaves it closed */ }
  });
  const reopen = takeReopen();
  if (reopen) setTimeout(() => openPanel({ scope: reopen }), 0);
}

/** The view to open the window on after a reload a language change asked for; read once. */
function takeReopen() {
  try {
    const scope = sessionStorage.getItem(REOPEN_KEY);
    if (scope) sessionStorage.removeItem(REOPEN_KEY);
    return scope && (VIEW_SCOPES.includes(scope) || scope === 'ungrouped' || scope.startsWith('group:')) ? scope : null;
  } catch { return null; }
}

async function openPanel(opts = {}) {
  if (isGuest() && !hasPermission('automations')) {
    showGuestToast(t('schedules.window.guestDisabled'));
    return;
  }
  if (!studioIcons) {
    const closesBefore = _closeCount;
    _shellLoads++;
    try {
      const [{ ICONS }, { openRect }] = await Promise.all([
        import('./skills/studio/sx-dom.js'), import('./skills/studio/sx-geometry.js'),
      ]);
      studioIcons = ICONS;
      studioOpenRect = openRect;
    } finally {
      _shellLoads--;
    }
    if (_closeCount !== closesBefore) return;
  }
  if (_panel) {
    // Rebuilt only when the request changes what shows: an open editor keeps what is typed in it.
    if (applyOpenOptions(opts)) render({ frame: true });
    focusInitial();
    return;
  }

  _opener = document.activeElement;
  // The view, order and folded groups the user left (UI state, synced like the rest).
  _scope = readScope();
  _sort = SORTS.includes(storage.getItem(SORT_KEY)) ? storage.getItem(SORT_KEY) : 'next';
  _collapsed.clear();
  for (const key of readJson(COLLAPSED_KEY, [])) if (typeof key === 'string') _collapsed.add(key);
  _backdrop = document.createElement('div');
  _backdrop.className = 'studio-backdrop sched-backdrop';
  document.body.appendChild(_backdrop);

  _panel = document.createElement('section');
  _panel.className = 'skills-studio-panel sx schedules-studio-panel glass resizable';
  _panel.id = PANEL_ID;
  _panel.setAttribute('role', 'region');
  _panel.setAttribute('aria-labelledby', 'sched-title');
  _panel.innerHTML = buildPanelHTML();
  document.body.appendChild(_panel);
  document.body.classList.add('schedules-window-open');
  placePanel();
  syncWindowControls();

  wirePanel();
  // Before the options: an editor asked for waits for the data (applyOpenOptions). Lists that arrived once (an
  // earlier open, the launch read; sync keeps them while closed) paint at once, and the load below brings them
  // up to date in place (loadFinished → refresh); only a first open shows "Loading schedules…".
  _loading = dataIncomplete();
  applyOpenOptions(opts);
  render({ frame: true });
  if (!_loading) revealExpanded(); // what loadFinished does after a first load
  emit('schedules:window', { open: true });
  startPolling();
  const panel = _panel;
  requestAnimationFrame(() => {
    if (_panel !== panel) return;
    _backdrop?.classList.add('open');
    panel.classList.add('open');
    focusInitial();
  });
  await loadData(); // loadFinished() takes it from there
}

/** Applies what an open request asks for; true when that changes what the window shows. */
function applyOpenOptions(opts = {}) {
  const before = `${_scope}|${!!_scheduleEditor}|${!!_groupEditorDraft}`;
  const fromTab = { cron: listScope() ? _scope : 'all', timers: 'timers', groups: 'all', activity: 'activity' };
  if (opts.tab && fromTab[opts.tab]) setScope(fromTab[opts.tab], { keepEditors: true });
  if (opts.scope) setScope(opts.scope, { keepEditors: true });
  if (opts.groupId) setScope(`group:${opts.groupId}`, { keepEditors: true });
  if ((opts.action === 'new-schedule' || opts.action === 'new-group') && editorsWait()) {
    // An editor is built from the automations and groups: it opens once they have loaded.
    _pendingAction = opts.action;
  } else if (opts.action === 'new-schedule') {
    closeEditors();
    _scheduleEditor = { groupId: groupIdOf(_scope) };
  } else if (opts.action === 'new-group') {
    closeEditors();
    openGroupEditor(null);
  } else if (opts.action === 'quick-timer') {
    closeEditors();
    setScope('timers');
  }
  return before !== `${_scope}|${!!_scheduleEditor}|${!!_groupEditorDraft}` || !!opts.action;
}

function placePanel() {
  const saved = readJson(LAYOUT_KEY, null);
  const rect = studioOpenRect({
    vw: window.innerWidth, vh: window.innerHeight, frame: frameRect(),
    saved: saved && { left: saved.x, top: saved.y },
  });
  for (const [key, value] of Object.entries(rect)) _panel.style[key] = value + 'px';
}

function syncWindowControls() {
  const docked = storage.getItem(DOCK_KEY) === 'true';
  const dimmed = !docked && storage.getItem(DIM_KEY) !== 'false';
  const collapsed = storage.getItem(RAIL_KEY) === 'true';
  _panel.classList.toggle('sx-docked', docked);
  _panel.classList.toggle('sx-rail-collapsed', collapsed);
  _panel.querySelector('.sx-head').classList.toggle('drag-handle', !docked);
  document.body.classList.toggle('sched-studio-docked', docked);
  _backdrop.classList.toggle('backdrop-hidden', !dimmed);
  const dock = $('sched-dock-toggle');
  dock.innerHTML = String(docked ? studioIcons.undock : studioIcons.dock);
  dock.setAttribute('aria-pressed', String(docked));
  $('sched-rail-toggle').setAttribute('aria-pressed', String(collapsed));
  const dim = $('sched-backdrop-toggle');
  dim.disabled = docked;
  dim.title = t(dimmed ? 'schedules.window.hideBackdrop' : 'schedules.window.showBackdrop');
  dim.setAttribute('aria-pressed', String(dimmed));
}

function saveLayout() {
  if (!_panel || _panel.classList.contains('sx-docked')) return;
  const rect = _panel.getBoundingClientRect();
  // Only the position is used on open; a size saved earlier is left as it was.
  const before = readJson(LAYOUT_KEY, null);
  try {
    storage.setItem(LAYOUT_KEY, JSON.stringify({
      ...(before && typeof before === 'object' ? before : {}), x: Math.round(rect.left), y: Math.round(rect.top),
    }));
  } catch { /* the default layout is used next time */ }
}

function closePanel() {
  _closeCount++;
  if (!_panel) return;
  saveLayout();
  stopPolling();
  clearTimeout(_refreshTimer);
  closePromptScheduleModal();
  _abort?.abort();
  _abort = null;
  _backdrop?.remove();
  _backdrop = null;
  _panel.remove();
  _panel = null;
  _frame = null;
  _confirm = null;
  _loading = false;
  _pendingAction = null;
  _scheduleEditor = null;
  _groupEditorId = null;
  _groupEditorDraft = null;
  _draggingScheduleId = null;
  document.body.classList.remove('schedules-window-open', 'sched-studio-docked');
  emit('schedules:window', { open: false });
  const opener = _opener;
  _opener = null;
  if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
}

function focusInitial() {
  if (!_panel) return;
  const failed = _loadError && dataIncomplete() ? _panel.querySelector('#sched-list [data-action="retry-load"]') : null;
  const target = (_scheduleEditor && $('sched-ed-name')) || (_groupEditorDraft && $('sched-ge-name')) || failed
    || $('sched-search') || $('sched-load-note')?.querySelector('button') || $('sched-qt-template');
  controlOf(target)?.focus({ preventScroll: true });
}

function buildPanelHTML() {
  return `
    ${['t', 'r', 'b', 'l', 'tl', 'tr', 'bl', 'br'].map(edge => `<div aria-hidden="true" class="resize-handle resize-handle-${edge}" data-resize="${edge}"></div>`).join('')}
    <header class="sx-head drag-handle" data-drag="${PANEL_ID}">
      <span class="sx-head-mark" aria-hidden="true">${ICONS.clock}</span>
      <h3 class="sx-title" id="sched-title">${te('schedules.window.title')}</h3>
      <span class="sx-head-note" id="sched-total-count"></span>
      <span class="sx-spacer"></span>
      <button type="button" class="sx-icon-btn" id="sched-rail-toggle" aria-controls="sched-rail" aria-label="${te('skillsStudio.shell.collapseRail')}" title="${te('skillsStudio.shell.collapseRail')}">${studioIcons.library}</button>
      <button type="button" class="sx-icon-btn" id="sched-dock-toggle" aria-label="${te('skillsStudio.shell.dock')}" title="${te('skillsStudio.shell.dockHelp')}"></button>
      <button type="button" class="sx-icon-btn" id="sched-backdrop-toggle" aria-label="${te('skillsStudio.shell.dim')}" title="${te('skillsStudio.shell.dim')}">${studioIcons.dim}</button>
      <button type="button" class="sx-icon-btn sx-close" id="sched-close" aria-label="${te('schedules.window.close')}" title="${te('schedules.window.closeTip')}">${studioIcons.close}</button>
    </header>
    <div class="sx-body sched-body">
      <nav class="sx-rail sched-rail" id="sched-rail" aria-label="${te('schedules.window.railLabel')}"></nav>
      <section class="sx-main sched-main" aria-labelledby="sched-view-title">
        <!-- A window too narrow for the rail: its views and groups as a popup, and New group. Outside
             the frame below, which each view and editor replaces, so it is there in every one. -->
        <div class="sched-narrow-nav" id="sched-narrow-nav">
          <span class="sched-sr" id="sched-scope-label">${te('schedules.window.viewLabel')}</span>
          ${dropdownHTML('sched-scope-select', [], { classes: 'sched-scope-select', labelledBy: 'sched-scope-label', inputAttrs: 'data-change="scope"' })}
          <button type="button" class="sx-btn sched-btn" data-action="group-new" id="sched-narrow-new-group">${ICONS.plus}<span>${te('schedules.rail.newGroup')}</span></button>
        </div>
        <div class="sched-frame" id="sched-main"></div>
      </section>
    </div>
    <div class="ss-file-dialog-overlay sched-dialog-layer" id="sched-dialog-layer" hidden></div>
  `;
}

function wirePanel() {
  _abort = new AbortController();
  const { signal } = _abort;
  $('sched-close')?.addEventListener('click', closePanel, { signal });
  for (const [id, key] of [['sched-rail-toggle', RAIL_KEY], ['sched-dock-toggle', DOCK_KEY], ['sched-backdrop-toggle', DIM_KEY]]) {
    const button = $(id);
    button.addEventListener('click', () => {
      if (key === DOCK_KEY) saveLayout(); // Save the floating rectangle before docking.
      storage.setItem(key, String(button.getAttribute('aria-pressed') !== 'true'));
      syncWindowControls();
    }, { signal });
  }

  _panel.addEventListener('click', handleClick, { signal });
  _panel.addEventListener('change', handleChange, { signal });
  _panel.addEventListener('input', handleInput, { signal });
  _panel.addEventListener('dragstart', handleDragStart, { signal });
  _panel.addEventListener('dragend', handleDragEnd, { signal });
  _panel.addEventListener('dragover', handleDragOver, { signal });
  _panel.addEventListener('dragleave', handleDragLeave, { signal });
  _panel.addEventListener('drop', handleDrop, { signal });
  _panel.addEventListener('keydown', handlePanelKeydown, { signal });
  // The popups (cc-dropdown.js): one set of listeners for every one the window draws.
  wireDropdowns(_panel, { signal });
  wireMoreLoginFields(_panel, { signal });
  _panel.addEventListener('change', event => {
    if (!['sched-ge-browser', 'sched-ed-browser'].includes(event.target.id)) return;
    const group = event.target.id === 'sched-ge-browser';
    const inherited = group ? false : getGroup(_scheduleEditor?.groupId)?.usesBrowser ?? getTemplate(_scheduleEditor?.templateId)?.usesBrowser;
    const usesBrowser = event.target.value === '' ? !!inherited : event.target.value === 'true';
    const input = $(group ? 'sched-ge-mcp' : 'sched-ed-mcp');
    updateToolPicker(input, readToolPicker(input, { requested: true }), { inheritLabel: toolWord(group ? 'noOverride' : 'templateDefault'), usesBrowser });
  }, { signal });
  // Capture: the menubar's own Escape (it closes an open menu) has run by the time a bubbling
  // listener hears the key, so a menu that was open is seen here first.
  window.addEventListener('keydown', handleEscape, { capture: true, signal });
}

// ── Data ──
// The list and the editors are built from three lists, the schedules, the automations and the
// groups, fetched together with a deadline each. A list that fails keeps what an earlier load
// brought (sync updates keep it current), so an open editor never loses a saved choice to it.
// The timers are fetched apart: a slow answer there holds the Timers view, nothing else.

const LOAD_DEADLINE = 15_000;

/** The request, or a failure (marked `timeout`) once it has had LOAD_DEADLINE to answer. */
function withDeadline(request) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(t('schedules.load.noAnswer', { seconds: LOAD_DEADLINE / 1000 }));
      err.timeout = true;
      reject(err);
    }, LOAD_DEADLINE);
  });
  return Promise.race([request, late]).finally(() => clearTimeout(timer));
}

// The reason is the server's or the network's own words ("HTTP 500"): it shows as it came.
const failureReason = (result) => String(result.reason?.message || t('schedules.load.unexpected')).replace(/\.$/, '');

async function loadData() {
  _launchTools = await migrateStoredTools(storage, 'as-launch-tools', 'as-launch-mcp-profile');
  const seq = ++_loadSeq;
  loadTimers();
  loadSwitchedOffModels();
  const [schedules, templates, groups, approvals] = await Promise.allSettled([
    withDeadline(fetchSchedules()), withDeadline(fetchLoopTemplates()), withDeadline(fetchScheduleGroups()),
    withDeadline(fetchAutomationApprovals()),
  ]);
  if (seq !== _loadSeq) return; // a newer load is under way: it finishes for both
  _approvals = approvals.status === 'fulfilled' && approvals.value ? approvals.value : { schedules: {}, templates: {} };
  const failed = [];
  // A record still saved for the Gemini CLI reads as Antigravity's (migrateLaunchRecords).
  if (schedules.status === 'fulfilled' && Array.isArray(schedules.value)) {
    _schedules = migrateLaunchRecords(schedules.value);
    _loaded.schedules = true;
  } else failed.push(['schedules', failureReason(schedules)]);
  if (templates.status === 'fulfilled' && Array.isArray(templates.value)) {
    _templates = migrateLaunchRecords(templates.value);
    _loaded.templates = true;
  } else failed.push(['automations', failureReason(templates)]);
  if (groups.status === 'fulfilled' && Array.isArray(groups.value)) {
    _groups = migrateLaunchRecords(groups.value);
    _loaded.groups = true;
    if (groupIdOf(_scope) && !getGroup(groupIdOf(_scope))) setScope('all', { keepEditors: true });
  } else failed.push(['groups', failureReason(groups)]);
  _loadError = failed.length
    ? t('schedules.load.failed', {
      lists: listJoin(failed.map(([what]) => t(`schedules.load.list.${what}`))),
      reasons: [...new Set(failed.map(([, why]) => why))].join('; '),
    })
    : null;
  loadFinished();
}

/** The one end of every load: opening the window, Try again and a live refresh all finish here. */
function loadFinished() {
  if (!_panel) return;
  const gated = _loading;
  _loading = false;
  let opened = false;
  if (_pendingAction && !dataIncomplete()) {
    const action = _pendingAction;
    _pendingAction = null;
    applyOpenOptions({ action });
    opened = true;
  }
  if (!gated && !opened) { refresh(); return; }
  const focusWasHere = document.activeElement === document.body || _panel.contains(document.activeElement)
    || document.activeElement?.id === 'menubar-schedules-btn';
  render({ frame: true });
  if (gated) revealExpanded();
  if (opened || (focusWasHere && !_panel.contains(document.activeElement))) focusInitial();
}

/** The timers waiting to fire: only the Timers view and its count read them. */
async function loadTimers() {
  const seq = ++_timersSeq;
  const [timers, quick] = await Promise.allSettled([withDeadline(fetchScheduleTimers()), withDeadline(fetchQuickTimers())]);
  if (seq !== _timersSeq) return;
  const failed = [];
  if (timers.status === 'fulfilled' && timers.value && typeof timers.value === 'object') _scheduleTimerData = timers.value;
  else failed.push(failureReason(timers));
  if (quick.status === 'fulfilled' && Array.isArray(quick.value)) _quickTimers = migrateLaunchRecords(quick.value);
  else failed.push(failureReason(quick));
  _timersLoaded = true;
  _timersError = failed.length ? t('schedules.load.timersFailed', { reasons: [...new Set(failed)].join('; ') }) : null;
  if (!_panel) return;
  renderRail();
  renderActiveTimersInto();
}

/** Fetch again, soon (several sync events tend to arrive together). */
function scheduleRefresh(delay = 400) {
  clearTimeout(_refreshTimer);
  _refreshTimer = setTimeout(() => { loadData(); }, delay);
}

function startPolling() {
  stopPolling();
  _pollTimer = setInterval(() => {
    if (!_panel) { stopPolling(); return; }
    if (document.hidden) return; // no point ticking countdowns in a hidden tab
    updateTimerCountdowns();
  }, POLL_INTERVAL);
}

function stopPolling() {
  if (_pollTimer) clearInterval(_pollTimer);
  _pollTimer = null;
}

// ── Rendering ──

function setScope(scope, { keepEditors = false } = {}) {
  _scope = scope;
  if (!keepEditors) closeEditors();
  try { storage.setItem(SCOPE_KEY, scope); } catch { /* not remembered */ }
}

function closeEditors() {
  _scheduleEditor = null;
  _groupEditorId = null;
  _groupEditorDraft = null;
}

/** Everything the window shows. `frame` rebuilds the main area's skeleton as well as its content. */
function render({ frame = false } = {}) {
  if (!_panel) return;
  const count = $('sched-total-count');
  if (count) count.textContent = countsKnown() ? String(_schedules.length) : '';
  renderRail();
  renderMain(frame);
}

/** A sync update: the editors keep what is being typed; everything else follows the data. */
function refresh() {
  if (!_panel) return;
  if (editorOpen()) {
    const count = $('sched-total-count');
    if (count) count.textContent = countsKnown() ? String(_schedules.length) : '';
    renderRail();
    return;
  }
  render();
}

function renderRail() {
  const rail = $('sched-rail');
  if (!rail) return;
  const now = Date.now();
  const counts = scopeCounts(_schedules, now);
  const timers = _quickTimers.length + Object.keys(_scheduleTimerData).length;
  const ids = groupIds();
  const view = (scope, count, { alert = false } = {}) => {
    const { icon } = VIEWS[scope];
    const current = _scope === scope;
    const countHTML = count == null || !countsKnown() ? '' : `<span class="sx-rail-count sched-nav-count${alert && count ? ' sched-nav-count--alert' : ''}">${count}</span>`;
    return `<button type="button" class="sx-rail-item sched-nav-item" data-action="set-scope" data-scope="${scope}"${current ? ' aria-current="page"' : ''}>
      <span class="sched-nav-icon">${icon}</span><span class="sched-nav-label">${esc(viewLabel(scope))}</span>${countHTML}</button>`;
  };
  const groupRows = orderedGroups().map(group => {
    const members = _schedules.filter(s => s.groupId === group.id);
    const summary = groupSummary(members, now);
    const scope = `group:${group.id}`;
    const facts = [
      tp('schedules.count.schedules', summary.total),
      summary.attention ? tp('schedules.count.attention', summary.attention) : '',
      group.mutualExclusion ? t('schedules.rail.oneAtATimeFact') : '',
    ].filter(Boolean).join(', ');
    const name = t('schedules.rail.groupLabel', { name: group.name, facts });
    return `<button type="button" class="sx-rail-item sched-nav-item" data-action="set-scope" data-scope="${esc(scope)}" data-drop-group="${esc(group.id)}" aria-label="${esc(name)}"${_scope === scope ? ' aria-current="page"' : ''}>
      <span class="sched-nav-icon"><span class="sched-dot" style="--dot:${esc(cssColor(group.color))}"></span></span>
      <span class="sched-nav-label">${esc(group.name)}</span>
      ${group.mutualExclusion ? `<span class="sched-nav-flag" data-tooltip="${te('schedules.oneAtATime')}">${ICONS.lock}</span>` : ''}
      ${summary.attention ? `<span class="sched-nav-flag sched-nav-flag--alert" data-tooltip="${tpe('schedules.rail.attentionTip', summary.attention)}">${ICONS.alert}${summary.attention}</span>` : ''}
      <span class="sx-rail-count sched-nav-count">${summary.total}</span>
    </button>`;
  }).join('');
  const ungrouped = _schedules.filter(s => !s.groupId || !ids.has(s.groupId)).length;

  // Redrawn on every live update: the focused item and the scroll position stay.
  const active = document.activeElement;
  const focusKey = active && rail.contains(active)
    ? (active.dataset.scope ? `[data-scope="${CSS.escape(active.dataset.scope)}"]` : active.dataset.action ? `[data-action="${active.dataset.action}"]` : null)
    : null;
  const scroll = rail.scrollTop;
  rail.innerHTML = `
    ${view('upcoming', counts.upcoming)}
    ${view('all', counts.all)}
    ${view('attention', counts.attention, { alert: true })}
    ${view('paused', counts.paused)}
    <div class="sched-rail-sep" role="presentation"></div>
    ${view('timers', timers || null)}
    ${view('activity', null)}
    <div class="sched-rail-head"><span id="sched-rail-groups">${te('schedules.rail.groups')}</span><button type="button" class="sx-icon-btn sched-icon-btn" data-action="group-new" aria-label="${te('schedules.rail.newGroup')}" data-tooltip="${te('schedules.rail.newGroup')}"${editorsWait() ? ' disabled' : ''}>${ICONS.plus}</button></div>
    <div role="group" aria-labelledby="sched-rail-groups">
      ${groupRows || (countsKnown() ? `<div class="sched-rail-empty">${te('schedules.rail.noGroups')}</div>` : '')}
      <button type="button" class="sx-rail-item sched-nav-item" data-action="set-scope" data-scope="ungrouped" data-drop-group="" aria-label="${countsKnown() ? te('schedules.rail.groupLabel', { name: viewLabel('ungrouped'), facts: tp('schedules.count.schedules', ungrouped) }) : esc(viewLabel('ungrouped'))}"${_scope === 'ungrouped' ? ' aria-current="page"' : ''}>
        <span class="sched-nav-icon">${ICONS.folder}</span><span class="sched-nav-label">${esc(viewLabel('ungrouped'))}</span><span class="sx-rail-count sched-nav-count">${countsKnown() ? ungrouped : ''}</span>
      </button>
    </div>
  `;
  rail.scrollTop = scroll;
  if (focusKey) rail.querySelector(focusKey)?.focus({ preventScroll: true });
  renderNarrowNav();
}

function renderMain(rebuild = false) {
  const main = $('sched-main');
  if (!main) return;
  // An editor that is on screen gives its typed values to the draft before it is drawn again.
  if (_groupEditorDraft) {
    if (rebuild || _frame !== 'group-editor') {
      if (_frame === 'group-editor') collectGroupEditorDraft();
      renderGroupEditor(_groupEditorId ? getGroup(_groupEditorId) : null);
    }
    return;
  }
  if (_scheduleEditor) {
    if (rebuild || _frame !== 'schedule-editor') {
      if (_frame === 'schedule-editor') collectScheduleEditorDraft();
      renderScheduleEditor();
    }
    return;
  }
  if (_scope === 'timers') {
    if (rebuild || _frame !== 'timers') renderTimersView();
    else { renderNote(); renderActiveTimersInto(); }
    return;
  }
  const frame = _scope === 'activity' ? 'activity' : 'list';
  if (rebuild || _frame !== frame) buildListFrame(frame);
  renderViewHead();
  if (frame === 'activity') renderActivityList();
  else renderList();
}

function buildListFrame(frame) {
  const main = $('sched-main');
  _frame = frame;
  const activity = frame === 'activity';
  // A rebuild (the data arriving, a view switch) must not drop a search being typed.
  const search = document.activeElement?.id === 'sched-search' ? document.activeElement : null;
  const caret = search ? [search.selectionStart, search.selectionEnd] : null;
  main.innerHTML = `
    <div class="sx-place-head sched-view-head" id="sched-view-head"></div>
    <div class="sched-toolbar">
      <div class="sched-search">
        ${ICONS.search}
        <label class="sched-sr" for="sched-search">${activity ? te('schedules.list.searchRuns') : te('schedules.list.searchSchedules')}</label>
        <input id="sched-search" type="search" autocomplete="off" spellcheck="false"
          placeholder="${activity ? te('schedules.list.searchRunsPlaceholder') : te('schedules.list.searchPlaceholder')}" value="${esc(_query)}">
        <button type="button" class="sx-icon-btn sched-icon-btn" data-action="clear-search" aria-label="${te('schedules.list.clearSearch')}"${_query ? '' : ' hidden'}>${ICONS.close}</button>
        <kbd aria-hidden="true">/</kbd>
      </div>
      ${activity ? '' : `<span class="sched-sort" id="sched-sort-wrap"><span class="sched-sr" id="sched-sort-label">${te('schedules.list.order')}</span>
      ${dropdownHTML('sched-sort', [
        opt('next', t('schedules.list.sortNext'), _sort === 'next'),
        opt('name', t('schedules.list.sortName'), _sort === 'name'),
        opt('last', t('schedules.list.sortLast'), _sort === 'last'),
      ], { labelledBy: 'sched-sort-label', inputAttrs: 'data-change="sort"' })}</span>`}
    </div>
    <div class="sched-load-note" id="sched-load-note" role="status"></div>
    <div class="sched-list" id="sched-list" tabindex="-1"></div>
    <footer class="sched-footer">
      <span id="sched-status" role="status" aria-live="polite" aria-atomic="true"></span>
      ${activity ? '' : `<span class="sched-footer-hint">${ICONS.move}${te('schedules.list.dragHint')}</span>`}
    </footer>
  `;
  if (caret) {
    const input = $('sched-search');
    input?.focus({ preventScroll: true });
    try { input?.setSelectionRange(caret[0], caret[1]); } catch { /* type=search keeps its caret */ }
  }
}

function headActions({ group = null } = {}) {
  // An editor needs the automations and groups: nothing opens one before they have loaded.
  const wait = editorsWait() ? ' disabled' : '';
  return `<div class="sched-view-actions">
    ${group ? `<button type="button" class="sx-btn sched-btn" data-action="group-edit" data-id="${esc(group.id)}"${wait}>${ICONS.edit}<span>${te('schedules.head.editGroup')}</span></button>` : ''}
    <button type="button" class="sx-btn sched-btn sx-btn--ghost" data-action="schedule-prompt" data-tooltip="${te('schedules.head.promptTip')}">${ICONS.sparkle}<span>${te('schedules.head.prompt')}</span></button>
    <button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="schedule-new"${wait}>${ICONS.plus}<span>${te('schedules.head.newSchedule')}</span></button>
  </div>`;
}

function groupOverridesText(group) {
  const parts = [];
  if (group.profile) parts.push(CLI_PROFILES.find(c => c.id === group.profile)?.label || group.profile);
  if (group.model) parts.push(group.model);
  if (group.contextMode && group.contextMode !== 'default') parts.push(t('schedules.overrides.context', { value: group.contextMode }));
  if (group.effort) parts.push(t('schedules.overrides.thinking', { value: group.effort }));
  if (group.tools) parts.push(t('schedules.overrides.mcp', { value: group.tools.join(', ') }));
  if (group.usesBrowser === true) parts.push(t('schedules.overrides.browserOn'));
  else if (group.usesBrowser === false) parts.push(t('schedules.overrides.browserOff'));
  if (group.moreloginEnvId) parts.push(t('schedules.overrides.morelogin', { value: group.moreloginEnvName || group.moreloginEnvId }));
  return parts.join(' · ');
}

/** "4 schedules · 3 active · 1 paused · 1 needs attention": the facts of a set of schedules. */
function countsLine({ total, active, paused, attention }) {
  return [
    tp('schedules.count.schedules', total),
    tp('schedules.count.active', active),
    tp('schedules.count.paused', paused),
    attention ? tp('schedules.count.attention', attention) : '',
  ].filter(Boolean).join(' · ');
}

function renderViewHead() {
  const head = $('sched-view-head');
  if (!head) return;
  const now = Date.now();
  const counts = scopeCounts(_schedules, now);
  let title = VIEWS[_scope] ? viewLabel(_scope) : t('schedules.window.title');
  let dot = '';
  let sub = '';
  let meta = '';
  let group = null;
  if (_scope === 'all') {
    sub = countsLine({ total: counts.all, active: counts.active, paused: counts.paused, attention: counts.attention });
  } else if (_scope === 'upcoming') {
    // One row per schedule, at its next run (a schedule that runs three times today is listed once).
    sub = counts.upcoming ? tp('schedules.head.upcoming', counts.upcoming) : t('schedules.head.upcomingNone');
  } else if (_scope === 'attention') {
    sub = t('schedules.head.attention');
  } else if (_scope === 'paused') {
    sub = t('schedules.head.paused');
  } else if (_scope === 'activity') {
    sub = t('schedules.head.activity');
  } else if (_scope === 'ungrouped') {
    title = viewLabel('ungrouped');
    sub = t('schedules.head.ungrouped');
  } else if (groupIdOf(_scope)) {
    group = getGroup(groupIdOf(_scope));
    if (group) {
      title = group.name;
      dot = `<span class="sched-dot" style="--dot:${esc(cssColor(group.color))}" aria-hidden="true"></span>`;
      const summary = groupSummary(_schedules.filter(s => s.groupId === group.id), now);
      sub = countsLine(summary);
      if (group.mutualExclusion) sub = `${sub} · ${t('schedules.oneAtATime')}`;
      const overrides = groupOverridesText(group);
      if (overrides) meta = `<p class="sched-view-meta sched-group-overrides">${te('schedules.head.groupLaunch', { settings: overrides })}</p>`;
    }
  }
  if (_loading) sub = t('schedules.list.loading');
  else if (dataIncomplete()) sub = '';
  // A live update changes counts, not the head's controls: keep them (and the focus on them).
  const key = `${_scope}|${title}|${dot}|${meta}|${editorsWait()}`;
  if (head.dataset.key === key) {
    const subEl = head.querySelector('.sched-view-sub');
    if (subEl && subEl.textContent !== sub) subEl.textContent = sub;
  } else {
    head.dataset.key = key;
    head.innerHTML = `
      <div class="sched-view-titles">
        <h2 class="sx-place-title" id="sched-view-title">${dot}${esc(title)}</h2>
        <p class="sched-view-sub">${esc(sub)}</p>
        ${meta}
      </div>
      ${headActions({ group })}
    `;
  }
}

/** The rail as a popup with its counts, and New group, for a window too narrow to show the rail. */
function renderNarrowNav() {
  const scope = $('sched-scope-select');
  if (scope) {
    const counts = scopeCounts(_schedules, Date.now());
    const timers = _quickTimers.length + Object.keys(_scheduleTimerData).length;
    const n = (label, value) => (!countsKnown() || !value && value !== 0 ? label : t('schedules.rail.withCount', { label, count: value }));
    const views = [['upcoming', counts.upcoming], ['all', counts.all], ['attention', counts.attention], ['paused', counts.paused], ['timers', timers || null], ['activity', null]]
      .map(([id, count]) => opt(id, n(viewLabel(id), count)));
    const groups = orderedGroups().map(g => opt(`group:${g.id}`, n(g.name, _schedules.filter(s => s.groupId === g.id).length)));
    const entries = [{ group: t('schedules.rail.views'), options: views }, { group: t('schedules.rail.groups'), options: [...groups, opt('ungrouped', viewLabel('ungrouped'))] }];
    // Redrawn only when it changes (an open popup stays open, its highlighted choice too).
    const key = JSON.stringify(entries);
    if (scope._key !== key) { setDropdownItems(scope, entries); scope._key = key; }
    setDropdownValue(scope, _scope);
  }
  const newGroup = $('sched-narrow-new-group');
  if (newGroup) newGroup.disabled = editorsWait();
}

function setStatus(text) {
  const status = $('sched-status');
  if (status) status.textContent = text;
}

/**
 * The line above the list. A load that failed: without every list, the list views show the
 * failure in place of the list; with an earlier copy of each, this line says so above the copy
 * (and in Timers, which has none). Otherwise, on a group's page, what its change of CLI did to
 * its schedules, until dismissed.
 */
function renderNote() {
  const note = $('sched-load-note');
  if (!note) return;
  const listView = _frame === 'list' || _frame === 'activity';
  const failed = _loading || !_loadError || (listView && dataIncomplete()) ? ''
    : dataIncomplete() ? _loadError : t('schedules.note.showingBefore', { error: _loadError });
  const report = !failed && _frame === 'list' ? cliReportNote() : null;
  const kind = failed ? 'load' : report?.kind || '';
  const text = failed || report?.text || '';
  const key = `${kind}|${text}`;
  if (note.dataset.key === key) return; // unchanged: a live update does not announce it again
  note.dataset.key = key;
  note.classList.toggle('sched-load-note--ok', kind === 'ok');
  note.classList.toggle('sched-load-note--busy', kind === 'busy');
  const icon = kind === 'ok' ? ICONS.ok : kind === 'busy' ? ICONS.clock : ICONS.alert;
  const action = kind === 'load' ? `<button type="button" class="sx-btn sched-btn" data-action="retry-load">${te('schedules.note.tryAgain')}</button>`
    : kind === 'busy' ? '' : `<button type="button" class="sx-btn sched-btn" data-action="dismiss-report">${te('schedules.note.dismiss')}</button>`;
  note.innerHTML = text ? `${icon}<span>${esc(text)}</span>${action}` : '';
}

/** What the last change of a group's CLI did to its schedules, for that group's page. */
function cliReportNote() {
  const r = _cliReport;
  if (!r || _scope !== `group:${r.groupId}`) return null;
  if (r.pending) return { kind: 'busy', text: t('schedules.cliReport.clearing') };
  const cli = r.profile ? CLI_PROFILES.find(p => p.id === r.profile)?.label || r.profile : null;
  const kept = r.changed.length + r.failed.length;
  // Each sentence is whole in every language; the report is the sentences that apply, in order.
  const parts = [cli ? t('schedules.cliReport.nowRuns', { cli }) : t('schedules.cliReport.noCli')];
  if (r.reset.length) parts.push(t('schedules.cliReport.cleared', { names: listJoin(r.reset) }));
  else if (!kept) parts.push(t('schedules.cliReport.noneLeft'));
  if (r.changed.length) parts.push(tp('schedules.cliReport.changed', r.changed.length, { names: listJoin(r.changed) }));
  if (r.failed.length) parts.push(tp('schedules.cliReport.failed', r.failed.length, { names: listJoin(r.failed) }));
  if (kept) parts.push(tp('schedules.cliReport.open', kept));
  return { kind: kept ? 'warn' : 'ok', text: parts.join(' ') };
}

function loadFailedHTML() {
  const waiting = _pendingAction ? t(_pendingAction === 'new-group' ? 'schedules.loadFailed.waitingGroup' : 'schedules.loadFailed.waitingSchedule') : '';
  return emptyState(ICONS.alert, t('schedules.loadFailed.title'), [_loadError || t('schedules.loadFailed.notEverything'), waiting].filter(Boolean).join(' '),
    `<button type="button" class="sx-btn sched-btn" data-action="retry-load">${te('schedules.note.tryAgain')}</button>`);
}

/** Keep the place: scroll position and the focused control survive a re-render of the list. */
function captureListState(list) {
  const active = document.activeElement;
  const inside = active && list.contains(active);
  return {
    scroll: list.scrollTop,
    focus: inside ? {
      id: active.id || null,
      scheduleId: active.closest('[data-schedule-id]')?.dataset.scheduleId || null,
      groupId: active.closest('[data-group-section]')?.dataset.groupSection || null,
      action: active.dataset.action || active.dataset.change || null,
    } : null,
  };
}

function restoreListState(list, saved) {
  list.scrollTop = saved.scroll;
  const f = saved.focus;
  if (!f) return;
  let target = f.id ? document.getElementById(f.id) : null;
  if (!target && f.scheduleId) {
    const row = [...list.querySelectorAll('[data-schedule-id]')].find(el => el.dataset.scheduleId === f.scheduleId);
    target = row && f.action ? controlOf(row.querySelector(`[data-action="${f.action}"], [data-change="${f.action}"]`)) : row?.querySelector('.sched-row-toggle');
  }
  if (!target && f.groupId) {
    const section = [...list.querySelectorAll('[data-group-section]')].find(el => el.dataset.groupSection === f.groupId);
    target = section?.querySelector(`[data-action="${f.action}"]`) || section?.querySelector('.sched-group-toggle');
  }
  target?.focus({ preventScroll: true });
}

function scheduleExtras(s) {
  return [getTemplate(s.templateId)?.name, getGroup(s.groupId)?.name];
}

function visibleSchedules() {
  const now = Date.now();
  const ids = groupIds();
  return _schedules.filter(s => inScope(s, _scope, { now, groupIds: ids }) && matchesQuery(s, _query, scheduleExtras(s)));
}

function renderList() {
  const list = $('sched-list');
  if (!list) return;
  const saved = captureListState(list);
  const clear = _panel?.querySelector('[data-action="clear-search"]');
  if (clear) clear.hidden = !_query;
  // Up next is in time order by definition: no order to choose there.
  const sortWrap = $('sched-sort-wrap');
  if (sortWrap) sortWrap.hidden = _scope === 'upcoming';
  renderNote();

  if (_loading) {
    list.innerHTML = emptyState(ICONS.clock, t('schedules.list.loading'), '');
    setStatus(t('schedules.list.statusLoading'));
    return;
  }
  if (dataIncomplete()) {
    list.innerHTML = loadFailedHTML();
    setStatus(t('schedules.list.statusNotLoaded'));
    return;
  }

  const now = Date.now();
  const shown = visibleSchedules();
  const scopeTotal = _schedules.filter(s => inScope(s, _scope, { now, groupIds: groupIds() })).length;
  const query = _query.trim();
  if (!_schedules.length) {
    list.innerHTML = emptyState(ICONS.clock, t('schedules.empty.none'), t('schedules.empty.noneText'),
      `<button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="schedule-new">${ICONS.plus}<span>${te('schedules.head.newSchedule')}</span></button>
       <button type="button" class="sx-btn sched-btn" data-action="schedule-prompt">${ICONS.sparkle}<span>${te('schedules.head.prompt')}</span></button>`);
  } else if (!shown.length && query) {
    const elsewhere = _scope !== 'all' && _schedules.some(s => matchesQuery(s, _query, scheduleExtras(s)));
    list.innerHTML = emptyState(ICONS.search, t('schedules.empty.noMatch', { query }),
      elsewhere ? t('schedules.empty.elsewhere') : t('schedules.empty.tryAnother'),
      `<button type="button" class="sx-btn sched-btn" data-action="clear-search">${te('schedules.list.clearSearch')}</button>
       ${elsewhere ? `<button type="button" class="sx-btn sched-btn" data-action="search-all">${te('schedules.empty.searchAll')}</button>` : ''}`);
  } else if (!shown.length) {
    list.innerHTML = scopeEmptyState();
  } else if (_scope === 'all') {
    list.innerHTML = renderGroupedList(shown, now);
  } else if (_scope === 'upcoming') {
    list.innerHTML = renderUpcomingList(shown, now);
  } else {
    const rows = sortSchedules(shown, _sort).map(s => rowHTML(s, { now, showGroup: !groupIdOf(_scope) })).join('');
    list.innerHTML = `<div class="sched-box"><ul class="sched-rows" aria-label="${esc(VIEWS[_scope] ? viewLabel(_scope) : t('schedules.window.title'))}">${rows}</ul></div>`;
  }
  setStatus(query ? tp('schedules.list.statusMatch', shown.length, { query }) : tp('schedules.list.statusShowing', scopeTotal, { shown: shown.length }));
  restoreListState(list, saved);
}

function emptyState(icon, title, text, actions = '') {
  return `<div class="sx-empty sched-empty">
    <div class="sx-placeholder-icon sched-empty-icon">${icon}</div>
    <h3 class="sx-empty-title">${esc(title)}</h3>
    ${text ? `<p>${esc(text)}</p>` : ''}
    ${actions ? `<div class="sched-empty-actions">${actions}</div>` : ''}
  </div>`;
}

function scopeEmptyState() {
  if (_scope === 'attention') return emptyState(ICONS.ok, t('schedules.empty.attention'), t('schedules.empty.attentionText'));
  if (_scope === 'paused') return emptyState(ICONS.pause, t('schedules.empty.paused'), t('schedules.empty.pausedText'));
  if (_scope === 'upcoming') return emptyState(ICONS.next, t('schedules.empty.upcoming'), t('schedules.empty.upcomingText'));
  if (_scope === 'ungrouped') return emptyState(ICONS.folder, t('schedules.empty.ungrouped'), '');
  return emptyState(ICONS.folder, t('schedules.empty.group'), t('schedules.empty.groupText'),
    `<button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="schedule-new">${ICONS.plus}<span>${te('schedules.head.newSchedule')}</span></button>`);
}

/** All schedules: one box per group, in the groups' order, then the ungrouped ones. */
function renderGroupedList(shown, now) {
  const ids = groupIds();
  const sections = orderedGroups().map(group => ({ group, items: shown.filter(s => s.groupId === group.id) }));
  sections.push({ group: null, items: shown.filter(s => !s.groupId || !ids.has(s.groupId)) });
  return sections.filter(section => section.items.length).map(({ group, items }) => {
    const key = group ? group.id : '__ungrouped';
    const collapsed = !_query.trim() && _collapsed.has(key);
    const listId = `sched-rows-${domId(key)}`;
    const all = group ? _schedules.filter(s => s.groupId === group.id) : items;
    const summary = groupSummary(all, now);
    const meta = [
      summary.attention ? `<span class="is-alert">${ICONS.alert} ${tpe('schedules.count.attention', summary.attention)}</span>` : '',
      summary.paused ? `<span>${tpe('schedules.count.paused', summary.paused)}</span>` : '',
      group?.mutualExclusion ? `<span>${ICONS.lock} ${te('schedules.oneAtATime')}</span>` : '',
    ].filter(Boolean).join('<span aria-hidden="true">·</span>');
    const name = group ? group.name : viewLabel('ungrouped');
    return `<section class="sched-box${collapsed ? ' is-collapsed' : ''}" data-group-section="${esc(key)}">
      <div class="sched-group-head" data-drop-group="${group ? esc(group.id) : ''}">
        <button type="button" class="sched-group-toggle" data-action="group-collapse" data-key="${esc(key)}" aria-expanded="${!collapsed}" aria-controls="${listId}">
          <span class="sched-group-chevron">${ICONS.chevron}</span>
          ${group ? `<span class="sched-dot" style="--dot:${esc(cssColor(group.color))}" aria-hidden="true"></span>` : `<span class="sched-nav-icon">${ICONS.folder}</span>`}
          <span class="sched-group-name">${esc(name)}</span>
          <span class="sched-group-count">${items.length === all.length ? items.length : te('schedules.list.shownOf', { shown: items.length, total: all.length })}</span>
        </button>
        ${meta ? `<span class="sched-group-meta">${meta}</span>` : ''}
        ${group ? `<button type="button" class="sx-icon-btn sched-icon-btn" data-action="group-edit" data-id="${esc(group.id)}" aria-label="${te('schedules.list.editGroupNamed', { name })}" data-tooltip="${te('schedules.head.editGroup')}">${ICONS.edit}</button>` : ''}
      </div>
      <ul class="sched-rows" id="${listId}" aria-label="${esc(name)}"${collapsed ? ' hidden' : ''}>
        ${sortSchedules(items, _sort).map(s => rowHTML(s, { now, showGroup: false })).join('')}
      </ul>
    </section>`;
  }).join('');
}

/** Up next: the runs of the coming day in time order, under Today / Tomorrow. */
function renderUpcomingList(shown, now) {
  const ordered = sortSchedules(shown, 'next');
  const days = new Map();
  for (const s of ordered) {
    const label = dayLabel(s.nextRun, now) || t('schedules.list.later');
    if (!days.has(label)) days.set(label, []);
    days.get(label).push(s);
  }
  return [...days.entries()].map(([label, items], i) => `
    <section class="sched-section" aria-labelledby="sched-day-${i}">
      <h3 class="sched-section-title" id="sched-day-${i}">${esc(label)}<span>${tpe('schedules.count.schedules', items.length)}</span></h3>
      <div class="sched-box"><ul class="sched-rows">${items.map(s => rowHTML(s, { now, showGroup: true })).join('')}</ul></div>
    </section>`).join('');
}

function nextRunHTML(s, now) {
  if (!s.enabled) return `<span class="sched-next" data-state="paused"><span class="sched-next-rel">${te('schedules.row.paused')}</span></span>`;
  const countdown = formatCountdown(s.nextRun, now);
  const when = s.nextRun ? whenLabel(s.nextRun, now) : '';
  return `<span class="sched-next" data-state="${countdown.state}" data-countdown="${esc(s.nextRun || '')}"${when ? ` title="${esc(when)}"` : ''}>
    <span class="sched-next-rel">${esc(countdown.text)}</span>${s.nextRun ? `<span class="sched-next-abs">${esc(shortWhen(s.nextRun, now))}</span>` : ''}</span>`;
}

function lastRunHTML(s, now, run = lastRunState(s), { ago: withAgo = true } = {}) {
  const ago = withAgo && s.lastRun ? formatAgo(s.lastRun, now) : '';
  const title = s.lastRun ? fullDateTime(s.lastRun) : '';
  return `<span class="sched-last" data-kind="${run.kind}"${title ? ` title="${esc(title)}"` : ''}>
    <span class="sched-last-word">${RESULT_ICON[run.kind] || ICONS.never}<span>${esc(run.label)}</span></span>${ago ? `<span class="sched-last-ago">${esc(ago)}</span>` : ''}</span>`;
}

// ── The flag of a schedule an agent changed (finding 3 of the re-review of 2026-11-11) ──
/** The server's summary for a marked schedule, or one built from the records' own marks (an older server). */
function approvalSummary(s) {
  const summary = _approvals.schedules?.[s.id];
  if (summary) return summary;
  const template = getTemplate(s.templateId);
  if (s.taskBy !== 'agent' && template?.editedBy !== 'agent') return null;
  return { case: 'unknown', marks: { schedule: s.taskBy === 'agent', template: template?.editedBy === 'agent', scheduleFrom: s.unreviewedFrom || 'agent', templateFrom: template?.unreviewedFrom || 'agent' }, account: null };
}
function approvalRowBit(s) {
  const flag = scheduleFlag(approvalSummary(s), t);
  return flag ? `<span aria-hidden="true">·</span><span class="aap-flag" data-tone="${flag.tone}" data-tooltip="${esc(flag.text)}">${esc(flag.short)}</span>` : '';
}
function approvalNoteHTML(s) {
  const flag = scheduleFlag(approvalSummary(s), t);
  if (!flag) return '';
  return `<div class="aap-flag-note" data-tone="${flag.tone}" role="note"><p>${esc(flag.text)}</p>
    <button type="button" class="aap-btn" data-action="schedule-approve" data-id="${esc(s.id)}">${te('automationApproval.flag.review')}</button></div>`;
}

// ── A schedule that runs on a model the user switched off (schedule-model-warning.js decides) ──
// Said in the list (active schedules) and next to the editor's model field; it blocks nothing.
function loadWarningModule() {
  _warningsLoad ||= import('./schedule-model-warning.js')
    .then((mod) => { _warnings = mod; return mod; })
    .catch(() => { _warningsLoad = null; return null; });
  return _warningsLoad;
}
function switchedOffLists() {
  return { ...(_assistantOffLists || {}), opencode: selectorHiddenModels() };
}
function modelWarningOf(s, { activeOnly = true } = {}) {
  if (!_warnings) return null; // not loaded yet: nothing is known
  return _warnings.scheduleModelWarning(s, { group: getGroup(s?.groupId), template: getTemplate(s?.templateId), lists: switchedOffLists(), activeOnly });
}
function modelOffSentence(w) {
  const place = t(_warnings.switchPlaceOf(w.profile) === 'opencode' ? 'schedules.modelOff.placeOpencode' : 'schedules.modelOff.placeAssistant');
  return t('schedules.modelOff.title', { model: w.id, place });
}
function modelOffRowBit(s) {
  const w = modelWarningOf(s);
  if (!w) return '';
  const tip = `${modelOffSentence(w)} ${t('schedules.modelOff.runs')}`;
  return `<span aria-hidden="true">·</span><span class="aap-flag sched-model-off" data-tone="warn" data-tooltip="${esc(tip)}"><span>${te('schedules.modelOff.flag', { model: w.id })}</span></span>`;
}
function modelOffNoteHTML(w) {
  if (!w) return '';
  const fix = w.source === 'group' ? t('schedules.modelOff.fixGroup', { name: w.sourceName })
    : w.source === 'template' ? t('schedules.modelOff.fixTemplate', { name: w.sourceName })
      : t('schedules.modelOff.fixOwn');
  const runs = t(w.enabled ? 'schedules.modelOff.runs' : 'schedules.modelOff.runsWhenActive');
  return `<div class="aap-flag-note sched-model-off-note" data-tone="warn" role="note"><p>${esc(`${modelOffSentence(w)} ${runs} ${fix}`)}</p></div>`;
}
/** The editor's choices as the form shows them now (the draft before the form is drawn). */
function editorModelRecord() {
  const d = _scheduleEditor || {};
  if (!$('sched-ed-name')) return d;
  return {
    profile: $('sched-ed-profile')?.value || null,
    model: $('sched-ed-model')?.value || null,
    contextMode: $('sched-ed-context')?.value || null,
    groupId: $('sched-ed-group')?.value || null,
    templateId: $('sched-ed-template')?.value || d.templateId || null,
    enabled: $('sched-ed-enabled')?.checked ?? d.enabled,
  };
}
/** The note next to the editor's model field follows what the form shows. */
function updateEditorModelWarning() {
  const slot = $('sched-ed-model-off');
  if (!slot || !_scheduleEditor) return;
  const html = modelOffNoteHTML(modelWarningOf(editorModelRecord(), { activeOnly: false }));
  if (slot.innerHTML !== html) slot.innerHTML = html;
  const trigger = controlOf($('sched-ed-model'));
  if (trigger) {
    if (html) trigger.setAttribute('aria-describedby', 'sched-ed-model-off');
    else trigger.removeAttribute('aria-describedby');
  }
}
/** A list changed (a model switched on or off here or in another window): the rows and the open editor again. */
function modelWarningsChanged() {
  if (!_panel) return;
  if (_scheduleEditor) updateEditorModelWarning();
  else if (!editorOpen()) renderList();
}
/** The Assistant's lists of switched-off models; a failure or a refusal (a guest) leaves them unknown. */
async function loadSwitchedOffModels() {
  const seq = ++_offListsSeq;
  const answer = (async () => {
    try {
      const res = await fetch('/api/assistant/hidden-models');
      return res.ok ? await res.json().catch(() => null) : null;
    } catch { return null; }
  })();
  const [mod, data] = await Promise.all([loadWarningModule(), answer]);
  if (!mod || seq !== _offListsSeq) return; // a broadcast or a later answer came first
  _assistantOffLists = mod.assistantListsFrom(data);
  modelWarningsChanged();
}

/** A model switched on or off (Assistant → Models, here or in another window): the broadcast carries every list. */
function applySwitchedOffBroadcast(msg) {
  if (_warnings && msg?.providers && typeof msg.providers === 'object') {
    _offListsSeq += 1; // an answer still on its way is older than this
    _assistantOffLists = _warnings.assistantListsFrom({ ok: true, providers: msg.providers });
    modelWarningsChanged();
  } else loadSwitchedOffModels();
}

function rowHTML(s, { now = Date.now(), showGroup = false } = {}) {
  const run = lastRunState(s);
  const failing = run.kind === 'failed';
  const open = _expanded.has(s.id);
  const group = getGroup(s.groupId);
  const detailId = `sched-detail-${domId(s.id)}`;
  const groupBit = showGroup && group
    ? `<span class="sched-row-group"><span class="sched-dot" style="--dot:${esc(cssColor(group.color))}" aria-hidden="true"></span>${esc(group.name)}</span>`
    : '';
  // The summary line drags (onto a group); the details stay selectable, an error message copyable.
  return `<li class="sched-row${s.enabled ? '' : ' is-paused'}${failing ? ' is-failing' : ''}${open ? ' is-open' : ''}" data-schedule-id="${esc(s.id)}">
    <div class="sched-row-line" data-action="schedule-expand" data-id="${esc(s.id)}" draggable="true">
      <span class="sched-switch-cell">
        <button type="button" class="sched-switch" role="switch" aria-checked="${!!s.enabled}" data-action="schedule-toggle" data-id="${esc(s.id)}"
          aria-label="${te('schedules.row.switchLabel', { name: s.name })}" data-tooltip="${s.enabled ? te('schedules.row.pause') : te('schedules.row.resume')}"></button>
      </span>
      <button type="button" class="sched-row-toggle" data-action="schedule-expand" data-id="${esc(s.id)}" aria-expanded="${open}"${open ? ` aria-controls="${detailId}"` : ''}>
        <span class="sched-row-name">${esc(s.name)}</span>
        <span class="sched-row-sub">${groupBit}${groupBit ? '<span aria-hidden="true">·</span>' : ''}<span>${esc(describeCron(s.cron))}</span>${approvalRowBit(s)}${modelOffRowBit(s)}</span>
        ${failing ? `<span class="sched-row-reason">${esc(oneLine(run.reason))}</span>` : ''}
      </button>
      ${nextRunHTML(s, now)}
      ${lastRunHTML(s, now, run)}
      <span class="sched-row-chevron" aria-hidden="true">${ICONS.chevron}</span>
    </div>
    ${open ? `<div class="sched-detail" id="${detailId}">${detailHTML(s, now, run)}</div>` : ''}
  </li>`;
}

function detailHTML(s, now, run) {
  const template = getTemplate(s.templateId);
  const group = getGroup(s.groupId);
  const toolCatalog = getCachedToolCatalog();
  const facts = launchFacts(s, { group, template, profiles: CLI_PROFILES, toolCatalog, translate: t });
  const sourceNote = (source) => (['group', 'automation', 'default'].includes(source)
    ? ` <span class="sched-source">${te(`schedules.detail.source.${source}`)}</span>` : '');
  const next = s.enabled
    ? (s.nextRun ? `${esc(whenLabel(s.nextRun, now))} · <span data-countdown="${esc(s.nextRun)}">${esc(formatCountdown(s.nextRun, now).text)}</span>` : esc(formatCountdown(null, now).text))
    : te('schedules.row.paused');
  const last = run.kind === 'never' ? esc(run.label)
    : `<span class="${run.kind === 'failed' ? 'is-failed' : ''}">${esc(run.label)}</span>${s.lastRun ? ` · ${esc(whenLabel(s.lastRun, now))}` : ''}`;
  // Any entry counts: with day themes, the server runs a schedule only on the days that have one.
  const themes = [1, 2, 3, 4, 5, 6, 0].filter(d => s.dayThemes?.[String(d)]).map(d => weekdayName(d));
  const groupOptions = [
    opt('', viewLabel('ungrouped'), !s.groupId),
    ...orderedGroups().map(g => opt(g.id, g.name, s.groupId === g.id)),
  ];
  const fact = (label, value, cls = '') => `<div class="sched-fact"><dt>${esc(label)}</dt><dd${cls ? ` class="${cls}"` : ''}>${value}</dd></div>`;
  return `
    ${approvalNoteHTML(s)}
    <div class="sched-detail-grid">
      <section class="sched-facts-block">
      <h4 class="sched-facts-title">${te('schedules.detail.runs')}</h4>
      <dl class="sched-facts">
        ${fact(t('schedules.detail.automation'), template ? esc(template.name) : `<span class="is-failed">${te('schedules.detail.missingAutomation')}</span>`)}
        ${fact(t('schedules.detail.timetable'), `${esc(describeCron(s.cron))} <span class="sched-source">(${esc(s.cron || '')})</span>`)}
        ${fact(t('schedules.detail.nextRun'), next)}
        ${fact(t('schedules.detail.lastRun'), last)}
        ${run.reason ? fact(t(run.kind === 'failed' ? 'schedules.detail.error' : 'schedules.detail.detail'), esc(oneLine(run.reason))) : ''}
        ${fact(t('schedules.detail.runCount'), esc(String(s.runCount || 0)))}
        ${fact(t('schedules.detail.timeZone'), esc(s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone))}
        ${themes.length ? fact(t('schedules.detail.dayThemes'), `${esc(themes.join(', '))} <span class="sched-source">${te('schedules.detail.themedDaysOnly')}</span>`) : ''}
      </dl>
      </section>
      <section class="sched-facts-block">
      <h4 class="sched-facts-title">${te('schedules.detail.launchSettings')}</h4>
      <dl class="sched-facts">
        ${facts.map(f => fact(f.label, `${esc(f.value)}${sourceNote(f.source)}`, f.mono ? 'sched-mono' : '')).join('')}
      </dl>
      </section>
    </div>
    <div class="sched-detail-bar">
      <div class="sched-detail-group"><span aria-hidden="true">${te('schedules.detail.group')}</span>
        ${dropdownHTML(`sched-move-${domId(s.id)}`, groupOptions, { label: t('schedules.detail.groupOf', { name: s.name }), inputAttrs: `data-change="move-group" data-id="${esc(s.id)}"` })}
      </div>
      <span class="sched-detail-spacer"></span>
      <button type="button" class="sx-btn sched-btn" data-action="schedule-test" data-id="${esc(s.id)}" data-tooltip="${te('schedules.detail.runNowTip')}">${ICONS.bolt}<span>${te('schedules.detail.runNow')}</span></button>
      <button type="button" class="sx-btn sched-btn" data-action="schedule-edit-prompt" data-id="${esc(s.id)}" data-template-id="${esc(s.templateId || '')}" data-tooltip="${te('schedules.detail.editPromptTip')}">${ICONS.script}<span>${te('schedules.detail.editPrompt')}</span></button>
      <button type="button" class="sx-btn sched-btn" data-action="schedule-edit" data-id="${esc(s.id)}">${ICONS.edit}<span>${te('schedules.detail.editSchedule')}</span></button>
      <button type="button" class="sx-btn sched-btn sx-btn--danger" data-action="schedule-delete" data-id="${esc(s.id)}">${ICONS.trash}<span>${te('schedules.detail.delete')}</span></button>
    </div>`;
}

function renderActivityList() {
  const list = $('sched-list');
  if (!list) return;
  const saved = captureListState(list);
  const clear = _panel?.querySelector('[data-action="clear-search"]');
  if (clear) clear.hidden = !_query;
  renderNote();
  if (_loading || dataIncomplete()) {
    list.innerHTML = _loading ? emptyState(ICONS.clock, t('schedules.list.loading'), '') : loadFailedHTML();
    return;
  }
  const now = Date.now();
  const ran = _schedules.filter(s => s.lastRun);
  const shown = sortSchedules(ran.filter(s => matchesQuery(s, _query, scheduleExtras(s))), 'last');
  const query = _query.trim();
  if (!shown.length) {
    list.innerHTML = query
      ? emptyState(ICONS.search, t('schedules.empty.noRunMatch', { query }), t('schedules.empty.tryAnother'), `<button type="button" class="sx-btn sched-btn" data-action="clear-search">${te('schedules.list.clearSearch')}</button>`)
      : emptyState(ICONS.activity, t('schedules.empty.noRuns'), t('schedules.empty.noRunsText'));
    setStatus(query ? t('schedules.list.statusNoMatches') : t('schedules.empty.noRuns'));
    restoreListState(list, saved);
    return;
  }
  list.innerHTML = `<div class="sched-box"><ul class="sched-rows sched-rows--activity" aria-label="${te('schedules.activity.listLabel')}">${shown.map(s => {
    const run = lastRunState(s);
    const template = getTemplate(s.templateId);
    const sub = run.kind === 'failed' && run.reason ? oneLine(run.reason) : template?.name || t('schedules.detail.missingAutomation');
    const next = s.enabled ? formatCountdown(s.nextRun, now).text : t('schedules.row.paused');
    return `<li class="sched-row" data-schedule-id="${esc(s.id)}">
      <button type="button" class="sched-activity-btn" data-action="reveal-schedule" data-id="${esc(s.id)}" aria-label="${te('schedules.activity.rowLabel', { name: s.name, result: run.label, ago: formatAgo(s.lastRun, now) })}">
        ${lastRunHTML(s, now, run, { ago: false })}
        <span class="sched-activity-main"><span class="sched-row-name">${esc(s.name)}</span><span class="sched-row-sub"><span>${esc(sub)}</span></span></span>
        <span class="sched-activity-when"><span>${esc(formatAgo(s.lastRun, now))}</span><span>${esc(whenLabel(s.lastRun, now))}</span></span>
        <span class="sched-activity-when sched-activity-next"><span>${s.enabled ? te('schedules.activity.next') : ''}</span><span>${esc(next)}</span></span>
        <span class="sched-row-chevron" aria-hidden="true">${ICONS.chevron}</span>
      </button>
    </li>`;
  }).join('')}</ul></div>`;
  setStatus(query ? tp('schedules.activity.statusMatch', shown.length, { query }) : tp('schedules.count.runs', shown.length));
  restoreListState(list, saved);
}

/** After a reopen, the schedule that was open shows again. */
function revealExpanded() {
  const id = [..._expanded].at(-1);
  if (!id) return;
  const row = [..._panel.querySelectorAll('.sched-row')].find(el => el.dataset.scheduleId === id);
  row?.scrollIntoView({ block: 'nearest' });
}

function revealSchedule(id) {
  const schedule = _schedules.find(s => s.id === id);
  if (!schedule) return;
  _query = '';
  setScope('all');
  if (schedule.groupId) _collapsed.delete(schedule.groupId);
  _expanded.add(id);
  render({ frame: true });
  const row = [..._panel.querySelectorAll('.sched-row')].find(el => el.dataset.scheduleId === id);
  row?.scrollIntoView({ block: 'center' });
  row?.querySelector('.sched-row-toggle')?.focus({ preventScroll: true });
}

// ── Timers ──

function renderTimersView() {
  const main = $('sched-main');
  if (!main) return;
  _frame = 'timers';
  const selectedTemplate = $('sched-qt-template')?.value || '';
  const customMinutes = $('sched-qt-custom-min')?.value || '';
  const selectedSchedule = $('sched-existing-timer-schedule')?.value || '';
  const scheduleMinutes = $('sched-existing-timer-min')?.value || '';
  const templateOptions = [opt('', t('schedules.form.chooseAutomation')), ..._templates.map(tpl => opt(tpl.id, tpl.name, selectedTemplate === tpl.id))];
  const scheduleOptions = [opt('', t('schedules.timers.chooseSchedule')), ...sortSchedules(_schedules, 'name').map(s => opt(s.id, s.name, selectedSchedule === s.id))];
  const profileOptions = CLI_PROFILES.map(p => opt(p.id, p.label, p.id === _launchProfile));
  const modelOptions = renderModelOptions(_launchProfile, _launchModel, { accountId: _launchAccount });
  const contextOptions = renderContextOptions(_launchProfile, _launchModel, _launchContextMode, { accountId: _launchAccount });
  const effortOptions = renderEffortOptions(_launchProfile, _launchEffort, { model: _launchModel, accountId: _launchAccount });
  const accountOptions = renderAccountOptions(_launchAccount, false);
  const showEffort = profileSupportsEffort(_launchProfile);
  const showMcp = strictToolHost(_launchProfile);
  const showAccount = _launchProfile === 'codex';
  const usesBrowser = _qtUsesBrowser !== null ? _qtUsesBrowser : !!getTemplate(selectedTemplate)?.usesBrowser;
  // The form is drawn again on many changes: its MoreLogin choice is read first and put back.
  _qtMoreLogin = readMoreLoginField('sched-qt-mlprofile') || _qtMoreLogin;
  ensureMoreLoginProfiles();
  const qtPresetButtons = [5, 15, 30, 60, 120, 240]
    .map(min => `<button type="button" class="sx-btn sx-btn--sm sched-chip" data-action="qt-select" data-minutes="${min}" aria-pressed="${_selectedQtMinutes === min}">${min >= 60 ? te('schedules.timers.presetHours', { n: min / 60 }) : te('schedules.timers.presetMinutes', { n: min })}</button>`)
    .join('');

  const modelLoadKey = `${_launchProfile}:${_launchAccount}`;
  if (isDynamicModelProfile(_launchProfile) && !_modelLoadRequests.has(modelLoadKey)) {
    _modelLoadRequests.add(modelLoadKey);
    ensureModelsForProfile(_launchProfile, false, _launchAccount).then(() => { if (_panel && _frame === 'timers') renderTimersView(); });
  }
  if (showAccount) ensureCodexAccountsLoaded(() => { if (_panel && _frame === 'timers') renderTimersView(); });
  if (showMcp && !getCachedToolCatalog()) {
    fetchToolCatalog().then(catalog => { if (catalog && _panel && _frame === 'timers') renderTimersView(); });
  }

  main.innerHTML = `
    <div class="sx-place-head sched-view-head">
      <div class="sched-view-titles">
        <h2 class="sx-place-title" id="sched-view-title">${esc(viewLabel('timers'))}</h2>
        <p class="sched-view-sub">${te('schedules.timers.sub')}</p>
      </div>
    </div>
    <div class="sched-load-note" id="sched-load-note" role="status"></div>
    <div class="sched-editor-body">
      <div class="sched-form">
        <section class="sched-form-section" aria-labelledby="sched-timers-active-title">
          <h3 class="sx-section-title sched-form-title" id="sched-timers-active-title">${te('schedules.timers.waiting')}</h3>
          <div id="sched-active-timers"></div>
        </section>
        <section class="sched-form-section" aria-labelledby="sched-qt-title">
          <h3 class="sx-section-title sched-form-title" id="sched-qt-title">${te('schedules.timers.runOnce')}</h3>
          <div class="sched-form-group">
            ${dropdownRow('sched-qt-template', t('schedules.form.automation'), templateOptions)}
            ${dropdownRow('sched-qt-profile', t('schedules.form.cli'), profileOptions)}
            ${dropdownRow('sched-qt-model', t('schedules.form.model'), modelOptions)}
            ${dropdownRow('sched-qt-context', t('schedules.form.context'), contextOptions)}
            ${dropdownRow('sched-qt-effort', t('schedules.form.thinking'), effortOptions, { hidden: !showEffort })}
            ${toolRow('sched-qt-mcp', _launchTools, { provider: _launchProfile, usesBrowser })}
            ${dropdownRow('sched-qt-account', t('schedules.form.account'), accountOptions, { hidden: !showAccount, rowId: 'sched-qt-account-field' })}
            ${formRow('sched-qt-browser', t('schedules.timers.usesBrowser'), toggleHTML('sched-qt-browser', usesBrowser), { toggle: true })}
            ${moreLoginFieldHTML({ id: 'sched-qt-mlprofile', value: _qtMoreLogin.moreloginEnvId || '', savedName: _qtMoreLogin.moreloginEnvName || null, context: 'run' })}
            ${formRow('sched-qt-custom-min', t('schedules.timers.startIn'), `<span class="sched-chip-list" role="group" aria-label="${te('schedules.timers.delay')}">${qtPresetButtons}</span>
              <input class="sx-input sched-input" id="sched-qt-custom-min" type="number" min="1" max="1440" value="${esc(customMinutes)}" placeholder="${te('schedules.timers.minutesPlaceholder')}" aria-label="${te('schedules.timers.minutesFromNow')}">`, { top: true })}
          </div>
          <div class="sched-form-actions">
            <button type="button" class="sx-btn sched-btn" data-action="qt-now">${ICONS.bolt}<span>${te('schedules.detail.runNow')}</span></button>
            <button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="qt-go">${ICONS.timer}<span>${te('schedules.timers.start')}</span></button>
          </div>
        </section>
        <section class="sched-form-section" aria-labelledby="sched-st-title">
          <h3 class="sx-section-title sched-form-title" id="sched-st-title">${te('schedules.timers.fireSaved')}</h3>
          <p class="sched-form-intro">${te('schedules.timers.fireSavedIntro')}</p>
          <div class="sched-form-group">
            ${dropdownRow('sched-existing-timer-schedule', t('schedules.timers.schedule'), scheduleOptions)}
            ${formRow('sched-existing-timer-min', t('schedules.timers.minutesFromNow'), `<input class="sx-input sched-input" id="sched-existing-timer-min" type="number" min="1" max="1440" value="${esc(scheduleMinutes)}" placeholder="15">`)}
          </div>
          <div class="sched-form-actions">
            <button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="schedule-timer-create">${te('schedules.timers.set')}</button>
          </div>
        </section>
      </div>
    </div>
  `;
  renderNote();
  renderActiveTimersInto();

  const qtProfile = $('sched-qt-profile');
  qtProfile?.addEventListener('change', () => {
    _launchProfile = qtProfile.value;
    storage.setItem('as-launch-profile', _launchProfile);
    const models = automationModelOptions(_launchProfile, getModelsForProfile(_launchProfile, _launchAccount));
    _launchModel = (models.find(m => m.tier === 'default') || models[0])?.id || '';
    storage.setItem('as-launch-model', _launchModel);
    _launchContextMode = 'default';
    storage.setItem('as-launch-context-mode', _launchContextMode);
    _launchEffort = 'off';
    storage.setItem('as-launch-effort', _launchEffort);
    renderTimersView();
  });
  $('sched-qt-model')?.addEventListener('change', (e) => {
    _launchModel = e.target.value || null;
    storage.setItem('as-launch-model', _launchModel);
    _launchContextMode = 'default';
    storage.setItem('as-launch-context-mode', _launchContextMode);
    const contextPopup = $('sched-qt-context');
    if (contextPopup) setDropdownItems(contextPopup, renderContextOptions(_launchProfile, _launchModel, _launchContextMode, { accountId: _launchAccount }));
    const effortPopup = $('sched-qt-effort');
    if (effortPopup) setDropdownItems(effortPopup, renderEffortOptions(_launchProfile, _launchEffort, { model: _launchModel, accountId: _launchAccount }));
  });
  $('sched-qt-context')?.addEventListener('change', (e) => {
    _launchContextMode = e.target.value || 'default';
    storage.setItem('as-launch-context-mode', _launchContextMode);
  });
  $('sched-qt-effort')?.addEventListener('change', (e) => {
    _launchEffort = e.target.value || 'off';
    storage.setItem('as-launch-effort', _launchEffort);
  });
  $('sched-qt-mcp')?.addEventListener('change', (e) => {
    _launchTools = readToolPicker(e.target);
    storage.setItem('as-launch-tools', JSON.stringify(_launchTools));
    updateToolPicker(e.target, _launchTools, { inheritLabel: toolWord('templateDefault'), usesBrowser });
  });
  $('sched-qt-account')?.addEventListener('change', (e) => {
    _launchAccount = e.target.value || 'default';
    storage.setItem('as-launch-account', _launchAccount);
    _launchContextMode = 'default';
    storage.setItem('as-launch-context-mode', _launchContextMode);
    ensureModelsForProfile('codex', false, _launchAccount).then(() => {
      const models = automationModelOptions('codex', getModelsForProfile('codex', _launchAccount));
      if (!models.some((model) => model.id === _launchModel)) _launchModel = (models.find((model) => model.isDefault) || models[0])?.id || null;
      storage.setItem('as-launch-model', _launchModel || '');
      const modelPopup = $('sched-qt-model');
      if (modelPopup) setDropdownItems(modelPopup, renderModelOptions('codex', _launchModel, { accountId: _launchAccount }));
      const contextPopup = $('sched-qt-context');
      if (contextPopup) setDropdownItems(contextPopup, renderContextOptions('codex', _launchModel, _launchContextMode, { accountId: _launchAccount }));
    });
  });
  $('sched-qt-browser')?.addEventListener('change', (e) => {
    _qtUsesBrowser = e.target.checked;
    const input = $('sched-qt-mcp');
    updateToolPicker(input, readToolPicker(input, { requested: true }), { inheritLabel: toolWord('templateDefault'), usesBrowser: _qtUsesBrowser });
  });
  $('sched-qt-template')?.addEventListener('change', (e) => {
    const template = getTemplate(e.target.value);
    const browser = $('sched-qt-browser');
    if (browser && template) {
      browser.checked = !!template.usesBrowser;
      _qtUsesBrowser = null;
      const input = $('sched-qt-mcp');
      updateToolPicker(input, readToolPicker(input, { requested: true }), { inheritLabel: toolWord('templateDefault'), usesBrowser: browser.checked });
    }
  });
}

onOpencodeModelsChange(() => {
  if (!_panel) return;
  const schedule = _scheduleEditor;
  const profile = schedule && (schedule.profile || getGroup(schedule.groupId)?.profile || getTemplate(schedule.templateId)?.profile);
  for (const [id, provider] of [['sched-qt-model', _launchProfile], ['sched-ge-model', _groupEditorDraft?.profile], ['sched-ed-model', profile]]) {
    const input = $(id);
    if (input && provider === 'opencode') setDropdownItems(input, renderModelOptions(provider, input.value, { showService: id !== 'sched-qt-model' }));
  }
  modelWarningsChanged(); // an OpenCode model switched on or off: the warnings say so at once
});

// The choices of each launch popup (cc-dropdown.js entries, `opt`).
function renderModelOptions(profile, selected, { showService = false, accountId = 'default' } = {}) {
  const models = automationModelOptions(profile, getModelsForProfile(profile, accountId));
  selected = normalizeAutomationSelection(profile, selected).model || '';
  // Keep the saved override intact without offering it as a choice.
  const saved = profile === 'opencode' && selected && !opencodeModelEnabled(selected)
    ? { ...opt(selected, t('schedules.toast.modelUnavailable'), true), disabled: true }
    : opt(selected, t('schedules.launch.saved', { value: selected }), true);
  if (!models.length) {
    // List not loaded yet — preserve any stored selection so saving the form cannot
    // blank it (a blank popup makes save send model:null, which DELETES the override).
    if (selected) return [opt('', t('schedules.launch.templateOrDefault')), saved];
    return [opt('', t('schedules.launch.default'), true)];
  }
  const known = !!selected && models.some(m => modelMatchesSelector(m, selected));
  const current = selected || '';
  const opts = [
    opt('', t('schedules.launch.templateOrDefault'), !current),
    ...models.map(m => opt(modelSelectorValue(m), formatModelOptionLabel(m, {
      includeService: showService && profile === 'opencode',
    }), modelMatchesSelector(m, current))),
  ];
  // Preserve a stored model that isn't in the (still-loading or curated) list so the
  // dropdown never silently blanks it and a save can't wipe the persisted override.
  if (selected && !known) opts.push(saved);
  return opts;
}

/** A context choice of automation-context.js in the page's language (its size stays as written). */
function contextChoiceLabel(choice) {
  if (choice.id === 'default') return choice.size ? t('schedules.launch.contextDefaultSize', { size: choice.size }) : t('schedules.launch.contextProviderDefault');
  if (choice.id === 'extended' && choice.size) return t('schedules.launch.contextExtendedSize', { size: choice.size });
  return choice.label;
}

function renderContextOptions(profile, model, selected, { accountId = 'default', inherit = false } = {}) {
  const models = getModelsForProfile(profile, accountId);
  const choices = automationContextOptions(profile, model, models);
  const current = selected || (inherit ? '' : 'default');
  const options = inherit ? [opt('', t('schedules.launch.noOverride'), !current)] : [];
  for (const choice of choices) options.push(opt(choice.id, contextChoiceLabel(choice), current === choice.id));
  if (current && !choices.some((choice) => choice.id === current)) {
    options.push(opt(current, t('schedules.launch.unavailable', { value: current }), true));
  }
  return options;
}

function contextChoiceAvailable(profile, model, contextMode, accountId = 'default') {
  return !contextMode || automationContextOptions(profile, model, getModelsForProfile(profile, accountId))
    .some((choice) => choice.id === contextMode);
}

function modelChoiceAvailable(profile, model, accountId = 'default') {
  if (profile === 'opencode' && model) return opencodeModelEnabled(model);
  if (profile !== 'codex' || !model) return true;
  const models = getModelsForProfile('codex', accountId);
  return !models.length || models.some((entry) => entry.id === model);
}

// The model row a selector names in the profile's list (null: no model, or one the list lacks).
function effortModelRow(profile, model, accountId = 'default') {
  if (!model) return null;
  return getModelsForProfile(profile, accountId).find(m => modelMatchesSelector(m, model) || m.id === model) || null;
}

// The effort choices of a profile, for the model when it is known (getEffortLevelsForModel): Auto
// (`off`, the model's default), Off (`none`, thinking disabled) where the model can run it, then its
// levels. `inheritLabel` adds the "no override" choice ('') of the editors, apart from an explicit
// `off`, which is a value of its own: a run takes the model's default over the group's level.
function renderEffortOptions(profile, selected, { inheritLabel = null, model = null, accountId = 'default' } = {}) {
  const row = effortModelRow(profile, model, accountId);
  const levels = row ? getEffortLevelsForModel(profile, row) : getEffortLevelsForProfile(profile);
  const value = selected || '';
  if (!inheritLabel && !levels.length) return [opt('off', t('schedules.launch.default'), true)];
  const known = !!value && levels.some(e => e.id === value);
  const opts = inheritLabel ? [opt('', inheritLabel, !value)] : [];
  for (const e of levels) {
    opts.push(opt(e.id, e.desc ? t('schedules.launch.effortOption', { level: launchWord(e.label), desc: launchWord(e.desc) }) : launchWord(e.label), e.id === value));
  }
  // A saved level this model does not list (set for another CLI or model, or by hand) stays selected,
  // so saving the form cannot drop it (the model, MCP and account popups do the same).
  if (value && !known) opts.push(opt(value, t('schedules.launch.saved', { value }), true));
  return opts;
}

function toolRow(id, tools, { provider, inheritLabel = toolWord('templateDefault'), usesBrowser } = {}) {
  return formRow(id, toolWord('label'), strictToolHost(provider)
    ? toolPickerHTML(id, tools, { labelledBy: `${id}-label`, provider, inheritLabel, usesBrowser })
    : `<span>${esc(toolWord('focus'))}</span>`, { labelId: `${id}-label` });
}

// The choices of the Codex account popup. `allowInherit` adds a
// "Template/group default" option (used by schedule/group forms); the timers
// tab passes false so it always resolves to a concrete account.
function renderAccountOptions(selected, allowInherit = false) {
  const accounts = getCachedCodexAccounts();
  const known = !!selected && accounts.some(a => a.id === selected);
  // A saved account the list does not show (the list has not loaded yet, or the account is gone)
  // stays selected: the editors collect the popup before they redraw, and a blank one would clear it.
  const keep = allowInherit && !!selected && !known;
  const current = known || keep ? selected : (allowInherit ? '' : 'default');
  const opts = accounts.map(a => {
    // The default account is "Default" in SynaBun's own list (agent-runtime-options.js): that word is
    // the page's; an account's own label or address shows as it is.
    const ownDefault = a.isDefault && (a.label === 'Default' || (!a.label && !a.email));
    const label = ownDefault ? t('schedules.launch.default') : a.label || a.email || a.id;
    return opt(a.id, a.planType ? t('schedules.launch.accountPlan', { label, plan: a.planType }) : label, a.id === current);
  });
  if (allowInherit) opts.unshift(opt('', t('schedules.launch.templateOrGroupDefault'), !current));
  if (keep) opts.push(opt(selected, t('schedules.launch.saved', { value: selected }), true));
  return opts;
}

// Kick off a one-time fetch of accounts; re-render the active view when ready.
function ensureCodexAccountsLoaded(rerender) {
  if (_codexAccountsRequested) return;
  _codexAccountsRequested = true;
  fetchCodexAccounts().then(() => { if (_panel) rerender?.(); }).catch(() => {});
}

function renderActiveTimersInto() {
  const box = $('sched-active-timers');
  if (!box) return;
  const scheduleTimers = Object.entries(_scheduleTimerData).map(([scheduleId, timer]) => {
    const schedule = _schedules.find(s => s.id === scheduleId);
    const name = schedule?.name || t('schedules.timers.schedule');
    return `
      <div class="sched-timer-row" data-timer-id="${esc(scheduleId)}" data-timer-kind="schedule">
        <span class="sched-timer-name">${esc(name)}<span class="sched-timer-meta">${te('schedules.timers.savedOnce')}</span></span>
        <strong class="sched-timer-count" data-fires-at="${esc(timer.firesAt)}">${esc(formatTimerCountdown(timer.firesAt))}</strong>
        <button type="button" class="sx-btn sched-btn" data-action="schedule-timer-cancel" data-id="${esc(scheduleId)}" aria-label="${te('schedules.timers.cancelFor', { name })}">${te('schedules.timers.cancel')}</button>
      </div>`;
  }).join('');

  const quickTimers = _quickTimers.map(timer => {
    const meta = [
      timer.profile ? CLI_PROFILES.find(p => p.id === timer.profile)?.label || timer.profile : '',
      timer.model,
      timer.contextMode && timer.contextMode !== 'default' ? t('schedules.overrides.context', { value: timer.contextMode }) : '',
      timer.effort ? t('schedules.overrides.thinking', { value: timer.effort }) : '',
      timer.tools ? t('schedules.overrides.mcp', { value: timer.tools.join(', ') }) : '',
      timer.moreloginEnvId ? t('schedules.overrides.morelogin', { value: timer.moreloginEnvName || timer.moreloginEnvId }) : '',
    ].filter(Boolean).join(' · ');
    return `
      <div class="sched-timer-row" data-timer-id="${esc(timer.id)}" data-timer-kind="quick">
        <span class="sched-timer-name">${esc(timer.templateName)}<span class="sched-timer-meta">${esc(meta || t('schedules.timers.automationOnce'))}</span></span>
        <strong class="sched-timer-count" data-fires-at="${esc(timer.firesAt)}">${esc(formatTimerCountdown(timer.firesAt))}</strong>
        <button type="button" class="sx-btn sched-btn" data-action="qt-cancel" data-id="${esc(timer.id)}" aria-label="${te('schedules.timers.cancelFor', { name: timer.templateName })}">${te('schedules.timers.cancel')}</button>
      </div>`;
  }).join('');

  // The timers load on their own: until they answer (or when they could not), say so here.
  const note = _timersError
    ? `<div class="sched-load-note">${ICONS.alert}<span>${esc(_timersError)}</span><button type="button" class="sx-btn sched-btn" data-action="retry-timers">${te('schedules.note.tryAgain')}</button></div>`
    : '';
  const empty = _timersError ? '' : `<p class="sched-form-intro">${_timersLoaded ? te('schedules.timers.none') : te('schedules.timers.loading')}</p>`;
  box.innerHTML = note + (scheduleTimers || quickTimers ? `<div class="sched-form-group">${quickTimers}${scheduleTimers}</div>` : empty);
}

// ── Form pieces (Settings grouped rows) ──

function formRow(id, label, control, { help = '', hidden = false, top = false, rowId = '', toggle = false, labelId = '' } = {}) {
  // A switch sits at the end of its row, its explanation under the label (as in Settings).
  if (toggle) {
    return `<div class="sched-form-row sched-form-row--switch"${rowId ? ` id="${rowId}"` : ''}${hidden ? ' hidden' : ''}>
      <div class="sched-form-stack">
        <label class="sched-form-label" for="${id}">${esc(label)}</label>
        ${help ? `<p class="sched-help" id="${id}-help">${help}</p>` : ''}
      </div>
      <div class="sched-form-control">${control}</div>
    </div>`;
  }
  // A popup is named by its label (aria-labelledby): its value lives in a hidden input no label can point at.
  const labelAttrs = labelId ? `id="${labelId}"` : `for="${id}"`;
  return `<div class="sched-form-row${top || help ? ' sched-form-row--top' : ''}"${rowId ? ` id="${rowId}"` : ''}${hidden ? ' hidden' : ''}>
    <label class="sched-form-label" ${labelAttrs}>${esc(label)}</label>
    <div class="sched-form-stack">
      <div class="sched-form-control">${control}</div>
      ${help ? `<p class="sched-help" id="${id}-help">${help}</p>` : ''}
    </div>
  </div>`;
}

/** A row with a popup (cc-dropdown.js): its value is the hidden input `id`, its choices `entries`. */
function dropdownRow(id, label, entries, rowOpts = {}) {
  return formRow(id, label, dropdownHTML(id, entries, { labelledBy: `${id}-label` }), { ...rowOpts, labelId: `${id}-label` });
}

function toggleHTML(id, checked, describedBy = '') {
  return `<label class="sched-toggle"><input type="checkbox" id="${id}" role="switch"${checked ? ' checked' : ''}${describedBy ? ` aria-describedby="${describedBy}"` : ''}><span class="sched-toggle-track" aria-hidden="true"></span></label>`;
}

// An editor is drawn again when a list it needs arrives (models, MCP presets, accounts), which
// can be while the user types: the focused field (and its caret), the scroll position and an
// opened Day themes section are put back as they were.
function redrawEditor(main, html) {
  const active = document.activeElement;
  const focusId = active && main.contains(active) ? active.id : '';
  const caret = focusId && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = main.querySelector('.sched-editor-body')?.scrollTop ?? 0;
  const opened = main.querySelector('details.sched-form-section')?.open;
  main.innerHTML = html;
  const body = main.querySelector('.sched-editor-body');
  if (body) body.scrollTop = scroll;
  const details = main.querySelector('details.sched-form-section');
  if (details && opened) details.open = true;
  const field = focusId ? document.getElementById(focusId) : null;
  if (field) {
    field.focus({ preventScroll: true });
    if (caret) try { field.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
  }
}

function editorHead({ back, title, sub, titleId }) {
  return `<header class="sx-place-head sched-editor-head">
    <button type="button" class="sx-icon-btn sched-icon-btn" data-action="${back}" aria-label="${te('schedules.editor.back')}" data-tooltip="${te('schedules.editor.backTip')}">${ICONS.back}</button>
    <div class="sched-editor-titles"><h2 class="sx-place-title" id="${titleId}">${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
  </header>`;
}

// ── Group editor ──

function openGroupEditor(id) {
  _scheduleEditor = null;
  const group = id ? getGroup(id) : null;
  _groupEditorId = group ? group.id : null;
  // `_original` is the group as it was when the editor opened: a save sends only what the user
  // changed from it, so a change made elsewhere meanwhile (a sync update) is never undone.
  _groupEditorDraft = group
    ? { name: group.name, color: group.color, mutualExclusion: !!group.mutualExclusion, profile: group.profile || null, model: group.model || null, contextMode: group.contextMode || null, effort: group.effort || null, tools: group.tools || null, codexAccountId: group.codexAccountId || null, usesBrowser: group.usesBrowser, moreloginEnvId: group.moreloginEnvId || null, moreloginEnvName: group.moreloginEnvName || null, _original: JSON.parse(JSON.stringify(group)) }
    : { name: '', color: DEFAULT_GROUP_COLOR, mutualExclusion: false, profile: null, model: null, contextMode: null, effort: null, tools: null, codexAccountId: null, usesBrowser: undefined, moreloginEnvId: null, moreloginEnvName: null };
  loadMoreLoginProfiles(); // asked again for every editor that opens
  ensureModelsForProfile(_groupEditorDraft.profile || 'claude-code', false, _groupEditorDraft.codexAccountId || 'default').then(() => {
    if (_panel && _groupEditorDraft) {
      collectGroupEditorDraft();
      renderGroupEditor(_groupEditorId ? getGroup(_groupEditorId) : null);
    }
  });
}

function collectGroupEditorDraft() {
  if (!_groupEditorDraft || !$('sched-ge-name')) return;
  const browserRaw = $('sched-ge-browser')?.value || '';
  Object.assign(_groupEditorDraft, {
    name: $('sched-ge-name')?.value ?? _groupEditorDraft.name,
    color: $('sched-ge-color')?.value || _groupEditorDraft.color,
    mutualExclusion: $('sched-ge-mutex')?.checked ?? _groupEditorDraft.mutualExclusion,
    profile: $('sched-ge-profile')?.value || null,
    model: $('sched-ge-model')?.value || null,
    contextMode: $('sched-ge-context')?.value || null,
    effort: $('sched-ge-effort')?.value || null,
    tools: readEditorTools('sched-ge-mcp', _groupEditorDraft?.tools),
    codexAccountId: $('sched-ge-account')?.value || null,
    usesBrowser: browserRaw === '' ? undefined : browserRaw === 'true',
  });
  // Only from a row on screen: a hidden row (MoreLogin not in use) keeps what the draft holds.
  const mlChoice = readMoreLoginField('sched-ge-mlprofile');
  if (mlChoice) Object.assign(_groupEditorDraft, mlChoice);
}

function renderGroupEditor(group) {
  const main = $('sched-main');
  if (!main || !_groupEditorDraft) return;
  _frame = 'group-editor';
  // A group deleted elsewhere while it is edited is still this group (a save then says it is gone).
  const creating = !_groupEditorId;
  const d = _groupEditorDraft;
  const profileForModels = d.profile || 'claude-code';
  const accountId = d.codexAccountId || 'default';
  const profileOptions = [
    opt('', t('schedules.launch.noOverride'), !d.profile),
    ...CLI_PROFILES.map(p => opt(p.id, p.label, d.profile === p.id)),
  ];
  const modelOptions = renderModelOptions(profileForModels, d.model || '', { showService: true, accountId });
  const contextOptions = renderContextOptions(profileForModels, d.model, d.contextMode, { accountId, inherit: true });
  const effortOptions = renderEffortOptions(profileForModels, d.effort || '', { inheritLabel: t('schedules.launch.noOverride'), model: d.model, accountId });
  const accountOptions = renderAccountOptions(d.codexAccountId || '', true);
  const showEffort = profileSupportsEffort(profileForModels);
  const showMcp = strictToolHost(profileForModels);
  const showAccount = profileForModels === 'codex';
  const rerender = () => { if (_panel && _groupEditorDraft) { collectGroupEditorDraft(); renderGroupEditor(_groupEditorId ? getGroup(_groupEditorId) : null); } };
  if (showAccount) ensureCodexAccountsLoaded(rerender);
  if (showMcp && !getCachedToolCatalog()) fetchToolCatalog().then(catalog => { if (catalog) rerender(); });
  const browserValue = d.usesBrowser === true ? 'true' : d.usesBrowser === false ? 'false' : '';
  const ordered = orderedGroups();
  const position = group ? ordered.findIndex(g => g.id === group.id) : -1;
  const members = group ? _schedules.filter(s => s.groupId === group.id).length : 0;

  redrawEditor(main, `
    <div class="sched-editor">
      ${editorHead({ back: 'group-editor-cancel', title: t(creating ? 'schedules.groupEditor.newTitle' : 'schedules.head.editGroup'), sub: creating ? t('schedules.groupEditor.newSub') : (group || d._original)?.name, titleId: 'sched-view-title' })}
      <div class="sched-editor-body">
        <div class="sched-form">
          <section class="sched-form-section" aria-labelledby="sched-ge-sec-group">
            <h3 class="sx-section-title sched-form-title" id="sched-ge-sec-group">${te('schedules.form.group')}</h3>
            <div class="sched-form-group">
              ${formRow('sched-ge-name', t('schedules.form.name'), `<input class="sx-input sched-input" id="sched-ge-name" type="text" value="${esc(d.name || '')}" placeholder="${te('schedules.groupEditor.namePlaceholder')}" autocomplete="off">`)}
              ${formRow('sched-ge-color', t('schedules.groupEditor.colour'), `<input class="sx-input sched-input" id="sched-ge-color" type="color" value="${esc(/^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : DEFAULT_GROUP_COLOR)}">`)}
              ${formRow('sched-ge-mutex', t('schedules.oneAtATime'), toggleHTML('sched-ge-mutex', !!d.mutualExclusion, 'sched-ge-mutex-help'),
                { help: te('schedules.groupEditor.oneAtATimeHelp'), toggle: true })}
            </div>
          </section>
          <section class="sched-form-section" aria-labelledby="sched-ge-sec-launch">
            <h3 class="sx-section-title sched-form-title" id="sched-ge-sec-launch">${te('schedules.form.launchOverrides')}</h3>
            <p class="sched-form-intro">${te('schedules.groupEditor.launchIntro')}</p>
            <div class="sched-form-group">
              ${dropdownRow('sched-ge-profile', t('schedules.form.cli'), profileOptions)}
              ${dropdownRow('sched-ge-model', t('schedules.form.model'), modelOptions)}
              ${dropdownRow('sched-ge-context', t('schedules.form.context'), contextOptions)}
              ${dropdownRow('sched-ge-effort', t('schedules.form.thinking'), effortOptions, { hidden: !showEffort })}
              ${toolRow('sched-ge-mcp', d.tools, { provider: profileForModels, inheritLabel: toolWord('noOverride'), usesBrowser: d.usesBrowser })}
              ${dropdownRow('sched-ge-account', t('schedules.form.account'), accountOptions, { hidden: !showAccount, rowId: 'sched-ge-account-field' })}
              ${dropdownRow('sched-ge-browser', t('schedules.form.browser'), [
                opt('', t('schedules.launch.noOverride'), browserValue === ''),
                opt('true', t('schedules.launch.alwaysOn'), browserValue === 'true'),
                opt('false', t('schedules.launch.alwaysOff'), browserValue === 'false'),
              ])}
              ${moreLoginFieldHTML({ id: 'sched-ge-mlprofile', value: d.moreloginEnvId || '', savedName: d.moreloginEnvName || null, context: 'group' })}
            </div>
          </section>
          ${!group ? '' : `
          <section class="sched-form-section" aria-labelledby="sched-ge-sec-order">
            <h3 class="sx-section-title sched-form-title" id="sched-ge-sec-order">${te('schedules.groupEditor.order')}</h3>
            <div class="sched-form-group">
              <div class="sched-form-row">
                <span class="sched-form-label">${te('schedules.groupEditor.position', { position: position + 1, count: ordered.length })}</span>
                <div class="sched-form-control">
                  <button type="button" class="sx-btn sched-btn" data-action="group-up" data-id="${esc(group.id)}"${position <= 0 ? ' disabled' : ''}>${ICONS.up}<span>${te('schedules.groupEditor.moveUp')}</span></button>
                  <button type="button" class="sx-btn sched-btn" data-action="group-down" data-id="${esc(group.id)}"${position >= ordered.length - 1 ? ' disabled' : ''}>${ICONS.down}<span>${te('schedules.groupEditor.moveDown')}</span></button>
                </div>
              </div>
            </div>
          </section>
          <section class="sched-form-section" aria-labelledby="sched-ge-sec-delete">
            <h3 class="sx-section-title sched-form-title" id="sched-ge-sec-delete">${te('schedules.groupEditor.delete')}</h3>
            <div class="sched-form-group">
              <div class="sched-form-row">
                <span class="sched-form-label">${members ? tpe('schedules.groupEditor.membersStay', members) : te('schedules.groupEditor.empty')}</span>
                <div class="sched-form-control">
                  <button type="button" class="sx-btn sched-btn sx-btn--danger" data-action="group-delete" data-id="${esc(group.id)}">${ICONS.trash}<span>${te('schedules.groupEditor.deleteGroup')}</span></button>
                </div>
              </div>
            </div>
          </section>`}
        </div>
      </div>
      <footer class="sched-editor-actions">
        <button type="button" class="sx-btn sched-btn" data-action="group-editor-cancel">${te('schedules.editor.cancel')}</button>
        <button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="group-editor-save" data-id="${esc(_groupEditorId || '')}">${creating ? te('schedules.groupEditor.create') : te('schedules.editor.save')}</button>
      </footer>
    </div>`);
  wireGroupEditor();
}

function wireGroupEditor() {
  const profileSelect = $('sched-ge-profile');
  profileSelect?.addEventListener('change', () => {
    collectGroupEditorDraft();
    _groupEditorDraft.profile = profileSelect.value || null;
    _groupEditorDraft.model = null;
    _groupEditorDraft.contextMode = _groupEditorDraft.profile ? 'default' : null;
    _groupEditorDraft.effort = null;
    _groupEditorDraft.tools = null;
    _groupEditorDraft.codexAccountId = null;
    const rerender = () => { if (_panel && _groupEditorDraft) renderGroupEditor(_groupEditorId ? getGroup(_groupEditorId) : null); };
    ensureModelsForProfile(_groupEditorDraft.profile || 'claude-code', false, 'default').then(() => { collectGroupEditorDraft(); rerender(); });
    rerender();
  });
  $('sched-ge-model')?.addEventListener('change', (e) => {
    _groupEditorDraft.model = e.target.value || null;
    _groupEditorDraft.contextMode = _groupEditorDraft.model ? 'default' : null;
    const contextPopup = $('sched-ge-context');
    if (contextPopup) setDropdownItems(contextPopup, renderContextOptions(_groupEditorDraft.profile || 'claude-code', _groupEditorDraft.model, _groupEditorDraft.contextMode, { accountId: _groupEditorDraft.codexAccountId || 'default', inherit: true }));
    const effortPopup = $('sched-ge-effort');
    if (effortPopup) setDropdownItems(effortPopup, renderEffortOptions(_groupEditorDraft.profile || 'claude-code', effortPopup.value || '', { inheritLabel: t('schedules.launch.noOverride'), model: _groupEditorDraft.model, accountId: _groupEditorDraft.codexAccountId || 'default' }));
  });
  $('sched-ge-context')?.addEventListener('change', (e) => { _groupEditorDraft.contextMode = e.target.value || null; });
  $('sched-ge-account')?.addEventListener('change', (e) => {
    _groupEditorDraft.codexAccountId = e.target.value || null;
    _groupEditorDraft.contextMode = 'default';
    ensureModelsForProfile('codex', false, _groupEditorDraft.codexAccountId || 'default').then(() => {
      if (!_groupEditorDraft) return;
      const account = _groupEditorDraft.codexAccountId || 'default';
      const modelPopup = $('sched-ge-model');
      if (modelPopup) setDropdownItems(modelPopup, renderModelOptions('codex', _groupEditorDraft.model, { accountId: account }));
      const contextPopup = $('sched-ge-context');
      if (contextPopup) setDropdownItems(contextPopup, renderContextOptions('codex', _groupEditorDraft.model, _groupEditorDraft.contextMode, { accountId: account, inherit: true }));
    });
  });
}

// ── Schedule editor ──

function renderScheduleEditor() {
  const main = $('sched-main');
  if (!main) return;
  _frame = 'schedule-editor';
  const s = _scheduleEditor || {};
  const isEdit = !!s.id;
  // A saved automation or group the lists do not show (deleted elsewhere, or not in what loaded)
  // stays selected: a popup without it would show the first choice, and a save would move it.
  const templateOptions = [
    opt('', t('schedules.form.chooseAutomation')),
    ..._templates.map(tpl => opt(tpl.id, t('schedules.scheduleEditor.automationOption', { name: tpl.name, category: tpl.category || t('schedules.scheduleEditor.customCategory') }), s.templateId === tpl.id)),
    ...(s.templateId && !getTemplate(s.templateId) ? [opt(s.templateId, t('schedules.launch.saved', { value: s.templateId }), true)] : []),
  ];
  const groupOptions = [
    opt('', viewLabel('ungrouped'), !s.groupId),
    ...orderedGroups().map(g => opt(g.id, g.name, s.groupId === g.id)),
    ...(s.groupId && !getGroup(s.groupId) ? [opt(s.groupId, t('schedules.launch.saved', { value: s.groupId }), true)] : []),
  ];
  const tz = s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const profileOptions = [
    opt('', t('schedules.launch.templateDefault'), !s.profile),
    ...CLI_PROFILES.map(p => opt(p.id, p.label, s.profile === p.id)),
  ];
  const template = getTemplate(s.templateId);
  const group = s.groupId ? getGroup(s.groupId) : null;
  const profileForModels = s.profile || group?.profile || template?.profile || 'claude-code';
  const accountId = s.codexAccountId || group?.codexAccountId || template?.codexAccountId || 'default';
  const effectiveModel = s.model || group?.model || template?.model || null;
  const modelOptions = renderModelOptions(profileForModels, s.model || '', { showService: true, accountId });
  const contextOptions = renderContextOptions(profileForModels, effectiveModel, s.contextMode, { accountId, inherit: true });
  const effortOptions = renderEffortOptions(profileForModels, s.effort || '', { inheritLabel: t('schedules.launch.templateOrDefault'), model: effectiveModel, accountId });
  const accountOptions = renderAccountOptions(s.codexAccountId || '', true);
  const showEffort = profileSupportsEffort(profileForModels);
  const showMcp = strictToolHost(profileForModels);
  const showAccount = profileForModels === 'codex';
  if (showAccount) ensureCodexAccountsLoaded(() => { if (_panel && _scheduleEditor) { collectScheduleEditorDraft(); renderScheduleEditor(); } });
  const browserValue = s.usesBrowser === true ? 'true' : s.usesBrowser === false ? 'false' : '';
  const cron = s.cron || '0 9 * * *';
  const presetsHTML = CRON_PRESET_GROUPS.map(group => {
    const name = t(`schedules.presets.group.${group.group}`);
    return `
    <div class="sched-preset-group" role="group" aria-label="${te('schedules.scheduleEditor.presetGroup', { group: name })}">
      <span>${esc(name)}</span>
      <div class="sched-chip-list">${group.presets.map(p => `<button type="button" class="sx-btn sx-btn--sm sched-chip" data-action="cron-preset" data-cron="${esc(p.cron)}" aria-pressed="${p.cron === cron}" data-tooltip="${esc(describeCron(p.cron))}">${esc(presetLabel(p))}</button>`).join('')}</div>
    </div>`;
  }).join('');
  const dayOrder = [1, 2, 3, 4, 5, 6, 0];
  const hasThemes = dayOrder.some(idx => s.dayThemes?.[String(idx)]);
  // A textarea, not an input: a theme can span lines, and an input would drop its line breaks.
  // Clearing the text keeps the day's entry (and its label: the day still runs); Remove takes the
  // whole entry away.
  const dayThemes = dayOrder.map(idx => {
    const entry = s.dayThemes?.[String(idx)];
    const day = weekdayName(idx, { long: true });
    const help = entry?.label ? te('schedules.scheduleEditor.themeLabel', { label: entry.label }) : '';
    // A day without an entry keeps the button's room, so the fields line up.
    const remove = entry
      ? `<button type="button" class="sx-icon-btn sched-icon-btn sched-icon-btn--danger sched-day-remove" data-action="day-theme-remove" data-day="${idx}" aria-label="${te('schedules.scheduleEditor.removeTheme', { day })}" data-tooltip="${te('schedules.scheduleEditor.removeThemeTip')}">${ICONS.trash}</button>`
      : '<span class="sx-icon-btn sched-icon-btn sched-day-remove sched-day-remove--room" aria-hidden="true"></span>';
    return formRow(`sched-ed-day-${idx}`, day,
      `<textarea class="sx-input sched-input sched-textarea" id="sched-ed-day-${idx}" data-day="${idx}" rows="2" spellcheck="false" placeholder="${te('schedules.scheduleEditor.themePlaceholder', { day })}"${help ? ` aria-describedby="sched-ed-day-${idx}-help"` : ''}>${esc(entry?.contextOverride || '')}</textarea>${remove}`,
      { help });
  }).join('');

  const modelLoadKey = `${profileForModels}:${accountId}`;
  if (isDynamicModelProfile(profileForModels) && !_modelLoadRequests.has(modelLoadKey)) {
    _modelLoadRequests.add(modelLoadKey);
    ensureModelsForProfile(profileForModels, false, accountId).then(() => {
      if (_panel && _scheduleEditor) { collectScheduleEditorDraft(); renderScheduleEditor(); }
    });
  }
  if (showMcp && !getCachedToolCatalog()) {
    fetchToolCatalog().then(catalog => { if (catalog && _panel && _scheduleEditor) { collectScheduleEditorDraft(); renderScheduleEditor(); } });
  }
  // MoreLogin's profiles are asked once per editor that opens (they change outside SynaBun); Refresh asks again.
  if (_scheduleEditor && _mlProfilesFor !== _scheduleEditor) {
    _mlProfilesFor = _scheduleEditor;
    loadMoreLoginProfiles();
  }
  // A schedule without a profile of its own runs in its group's, when the group has one.
  const groupProfileName = group?.moreloginEnvId ? (group.moreloginEnvName || String(group.moreloginEnvId)) : '';

  redrawEditor(main, `
    <div class="sched-editor">
      ${editorHead({ back: 'schedule-editor-close', title: t(isEdit ? 'schedules.detail.editSchedule' : 'schedules.head.newSchedule'), sub: isEdit ? s.name : t('schedules.scheduleEditor.newSub'), titleId: 'sched-view-title' })}
      <div class="sched-editor-body">
        ${isEdit ? approvalNoteHTML(_schedules.find(x => x.id === s.id) || s) : ''}
        <div class="sched-form">
          <section class="sched-form-section" aria-labelledby="sched-ed-sec-basics">
            <h3 class="sx-section-title sched-form-title" id="sched-ed-sec-basics">${te('schedules.timers.schedule')}</h3>
            <div class="sched-form-group">
              ${formRow('sched-ed-name', t('schedules.form.name'), `<input class="sx-input sched-input" id="sched-ed-name" type="text" value="${esc(s.name || '')}" placeholder="${te('schedules.scheduleEditor.namePlaceholder')}" autocomplete="off">`)}
              ${dropdownRow('sched-ed-template', t('schedules.form.automation'), templateOptions)}
              ${dropdownRow('sched-ed-group', t('schedules.form.group'), groupOptions)}
              ${formRow('sched-ed-enabled', t('schedules.scheduleEditor.active'), toggleHTML('sched-ed-enabled', s.enabled !== false, 'sched-ed-enabled-help'),
                { help: te('schedules.scheduleEditor.activeHelp'), toggle: true })}
            </div>
          </section>

          <section class="sched-form-section" aria-labelledby="sched-ed-sec-when">
            <h3 class="sx-section-title sched-form-title" id="sched-ed-sec-when">${te('schedules.scheduleEditor.when')}</h3>
            <div class="sched-form-group">
              <div class="sched-form-row sched-form-row--top">
                <label class="sched-form-label" for="sched-ed-cron">${te('schedules.scheduleEditor.cron')}</label>
                <div class="sched-form-stack">
                  <div class="sched-form-control"><input class="sx-input sched-input sched-mono" id="sched-ed-cron" type="text" value="${esc(cron)}" placeholder="0 9 * * *" spellcheck="false" autocomplete="off" aria-describedby="sched-ed-cron-desc"></div>
                  <p class="sched-help" id="sched-ed-cron-desc" aria-live="polite">${esc(describeCron(cron))}</p>
                </div>
              </div>
              <div class="sched-form-row sched-form-row--top">
                <span class="sched-form-label">${te('schedules.scheduleEditor.presets')}</span>
                <div class="sched-presets">${presetsHTML}</div>
              </div>
              ${formRow('sched-ed-tz', t('schedules.detail.timeZone'), `<input class="sx-input sched-input" id="sched-ed-tz" type="text" value="${esc(tz)}" spellcheck="false" autocomplete="off">`)}
            </div>
          </section>

          <section class="sched-form-section" aria-labelledby="sched-ed-sec-launch">
            <h3 class="sx-section-title sched-form-title" id="sched-ed-sec-launch">${te('schedules.form.launchOverrides')}</h3>
            <p class="sched-form-intro">${te('schedules.scheduleEditor.launchIntro')}</p>
            <div id="sched-ed-model-off" aria-live="polite">${modelOffNoteHTML(modelWarningOf(s, { activeOnly: false }))}</div>
            <div class="sched-form-group">
              ${dropdownRow('sched-ed-profile', t('schedules.form.cli'), profileOptions)}
              ${dropdownRow('sched-ed-model', t('schedules.form.model'), modelOptions)}
              ${dropdownRow('sched-ed-context', t('schedules.form.context'), contextOptions)}
              ${dropdownRow('sched-ed-effort', t('schedules.form.thinking'), effortOptions, { hidden: !showEffort })}
              ${toolRow('sched-ed-mcp', s.tools, { provider: profileForModels, usesBrowser: s.usesBrowser ?? group?.usesBrowser ?? template?.usesBrowser })}
              ${dropdownRow('sched-ed-account', t('schedules.form.account'), accountOptions, { hidden: !showAccount, rowId: 'sched-ed-account-field' })}
              ${dropdownRow('sched-ed-browser', t('schedules.form.browser'), [
                opt('', t('schedules.launch.templateDefault'), browserValue === ''),
                opt('true', t('schedules.launch.alwaysOn'), browserValue === 'true'),
                opt('false', t('schedules.launch.alwaysOff'), browserValue === 'false'),
              ])}
              ${moreLoginFieldHTML({ id: 'sched-ed-mlprofile', value: s.moreloginEnvId || '', savedName: s.moreloginEnvName || null, context: 'schedule',
                inheritLabel: groupProfileName ? t('schedules.form.moreloginGroupProfile', { name: groupProfileName }) : '' })}
            </div>
          </section>

          <details class="sched-form-section"${hasThemes ? ' open' : ''}>
            <summary class="sx-section-title sched-form-title">${te('schedules.detail.dayThemes')} <small>${te('schedules.scheduleEditor.optional')}</small></summary>
            <p class="sched-form-intro">${te('schedules.scheduleEditor.dayThemesIntro')}</p>
            <div class="sched-form-group" id="sched-ed-daythemes">${dayThemes}</div>
          </details>
        </div>
      </div>
      <footer class="sched-editor-actions">
        <button type="button" class="sx-btn sched-btn" data-action="schedule-editor-close">${te('schedules.editor.cancel')}</button>
        <button type="button" class="sx-btn sched-btn sx-btn--primary" data-action="schedule-editor-save">${isEdit ? te('schedules.editor.save') : te('schedules.scheduleEditor.create')}</button>
      </footer>
    </div>
  `);

  $('sched-ed-cron')?.addEventListener('input', updateCronDesc);
  $('sched-ed-template')?.addEventListener('change', (e) => {
    collectScheduleEditorDraft();
    _scheduleEditor.templateId = e.target.value || null;
    _scheduleEditor.model = null;
    _scheduleEditor.contextMode = null;
    _scheduleEditor.effort = null;
    _scheduleEditor.tools = null;
    _scheduleEditor.codexAccountId = null;
    renderScheduleEditor();
  });
  $('sched-ed-group')?.addEventListener('change', (e) => {
    collectScheduleEditorDraft();
    _scheduleEditor.groupId = e.target.value || null;
    renderScheduleEditor();
  });
  $('sched-ed-profile')?.addEventListener('change', (e) => {
    collectScheduleEditorDraft();
    _scheduleEditor.profile = e.target.value || null;
    _scheduleEditor.model = null;
    _scheduleEditor.contextMode = _scheduleEditor.profile ? 'default' : null;
    _scheduleEditor.effort = null;
    _scheduleEditor.tools = null;
    _scheduleEditor.codexAccountId = null;
    renderScheduleEditor();
  });
  $('sched-ed-model')?.addEventListener('change', (e) => {
    _scheduleEditor.model = e.target.value || null;
    _scheduleEditor.contextMode = _scheduleEditor.model ? 'default' : null;
    const contextPopup = $('sched-ed-context');
    if (contextPopup) setDropdownItems(contextPopup, renderContextOptions(profileForModels, _scheduleEditor.model || group?.model || template?.model, _scheduleEditor.contextMode, { accountId, inherit: true }));
    const effortPopup = $('sched-ed-effort');
    if (effortPopup) setDropdownItems(effortPopup, renderEffortOptions(profileForModels, effortPopup.value || '', { inheritLabel: t('schedules.launch.templateOrDefault'), model: _scheduleEditor.model || group?.model || template?.model, accountId }));
    updateEditorModelWarning();
  });
  $('sched-ed-context')?.addEventListener('change', (e) => { _scheduleEditor.contextMode = e.target.value || null; updateEditorModelWarning(); });
  $('sched-ed-enabled')?.addEventListener('change', updateEditorModelWarning);
  updateEditorModelWarning();
  $('sched-ed-account')?.addEventListener('change', (e) => {
    _scheduleEditor.codexAccountId = e.target.value || null;
    _scheduleEditor.contextMode = 'default';
    const nextAccount = _scheduleEditor.codexAccountId || 'default';
    ensureModelsForProfile('codex', false, nextAccount).then(() => {
      if (!_scheduleEditor) return;
      const modelPopup = $('sched-ed-model');
      if (modelPopup) setDropdownItems(modelPopup, renderModelOptions('codex', _scheduleEditor.model, { accountId: nextAccount, showService: true }));
      const contextPopup = $('sched-ed-context');
      if (contextPopup) setDropdownItems(contextPopup, renderContextOptions('codex', _scheduleEditor.model || effectiveModel, _scheduleEditor.contextMode, { accountId: nextAccount, inherit: true }));
      updateEditorModelWarning(); // the account sets the context back to its default
    });
  });
}

function updateCronDesc() {
  const input = $('sched-ed-cron');
  const desc = $('sched-ed-cron-desc');
  if (!input) return;
  const value = input.value.trim();
  const valid = value.split(/\s+/).length === 5;
  if (!valid && value) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  if (desc) desc.textContent = valid ? describeCron(value) : t('schedules.scheduleEditor.cronHelp');
  _panel?.querySelectorAll('[data-action="cron-preset"]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.cron === value)));
}

// ── Saving what was saved before: only what the user changed ──
// The server reads a launch field as: absent = keep, null or '' = clear, a value = set (and a
// group pushes every changed launch field onto its schedules). So an edit sends a field only when
// the form's value differs from the saved one: a popup that cannot show a saved value yet, or a
// save of an untouched form, never clears anything.
const LAUNCH_FIELDS = ['profile', 'model', 'contextMode', 'effort', 'tools', 'codexAccountId', 'usesBrowser'];
// What a CLI's choice decides: a model, context, thinking level, tool list or account of one CLI
// means nothing to another, so a change of CLI resets them (the editors' CLI popups do the same).
const CLI_DEPENDENT = ['model', 'contextMode', 'effort', 'tools', 'codexAccountId'];
// A missing picker is not a request to clear tools (focus hosts and catalog loading).
function readEditorTools(id, saved) {
  const input = $(id);
  return input ? readToolPicker(input) : saved ?? null;
}

const blankToNull = (value) => (value === undefined || value === null || value === '' ? null : value);
const sameValue = (a, b) => stableJson(blankToNull(a)) === stableJson(blankToNull(b));

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

// The day themes as the form shows them, over the draft's. An entry the user did not touch is
// kept exactly (its label too); an edited one keeps its other fields. A day's entry is what lets a
// themed schedule run that day (server.js skips a day without one), so an entry goes only once
// nothing is left in it, or when its Remove button takes it out of the draft.
function collectDayThemes(saved) {
  const out = saved && typeof saved === 'object' ? JSON.parse(JSON.stringify(saved)) : {};
  _panel?.querySelectorAll('#sched-ed-daythemes textarea[data-day]').forEach(field => {
    const day = field.dataset.day;
    const value = field.value.trim();
    const before = out[day] && typeof out[day] === 'object' ? out[day] : null;
    if (value === String(before?.contextOverride ?? '').trim()) return;
    if (value) { out[day] = { ...(before || {}), contextOverride: value }; return; }
    if (!before) return;
    const { contextOverride, ...rest } = before;
    if (Object.keys(rest).length) out[day] = rest;
    else delete out[day];
  });
  return out;
}

function collectScheduleEditorDraft() {
  // Only from a form on screen: an absent popup would read as "no value" and wipe the draft.
  if (!_scheduleEditor || !$('sched-ed-name')) return;
  const dayThemes = collectDayThemes(_scheduleEditor.dayThemes);
  const browserRaw = $('sched-ed-browser')?.value || '';
  Object.assign(_scheduleEditor, {
    name: $('sched-ed-name')?.value ?? _scheduleEditor.name,
    templateId: $('sched-ed-template')?.value || _scheduleEditor.templateId,
    groupId: $('sched-ed-group')?.value || null,
    timezone: $('sched-ed-tz')?.value || _scheduleEditor.timezone,
    cron: $('sched-ed-cron')?.value || _scheduleEditor.cron,
    profile: $('sched-ed-profile')?.value || null,
    model: $('sched-ed-model')?.value || null,
    contextMode: $('sched-ed-context')?.value || null,
    effort: $('sched-ed-effort')?.value || null,
    tools: readEditorTools('sched-ed-mcp', _scheduleEditor?.tools),
    codexAccountId: $('sched-ed-account')?.value || null,
    usesBrowser: browserRaw === '' ? undefined : browserRaw === 'true',
    enabled: $('sched-ed-enabled')?.checked ?? _scheduleEditor.enabled,
    dayThemes,
  });
  // Only from a row on screen: a hidden row (MoreLogin not in use) keeps what the draft holds.
  const mlChoice = readMoreLoginField('sched-ed-mlprofile');
  if (mlChoice) Object.assign(_scheduleEditor, mlChoice);
}

function markInvalid(id, message) {
  const field = controlOf($(id)); // a popup's trigger, not its hidden input
  field?.setAttribute('aria-invalid', 'true');
  field?.focus();
  showToast(message);
}

async function saveScheduleFromEditor() {
  if (editorsWait()) { showToast(t('schedules.toast.notLoaded')); return; }
  const original = _scheduleEditor?._original || null;
  const name = $('sched-ed-name')?.value?.trim();
  const templateId = $('sched-ed-template')?.value;
  const cron = $('sched-ed-cron')?.value?.trim();
  const timezone = $('sched-ed-tz')?.value?.trim();
  const groupId = $('sched-ed-group')?.value || null;
  const enabled = $('sched-ed-enabled')?.checked ?? true;
  const browserRaw = $('sched-ed-browser')?.value || '';
  const launch = {
    profile: $('sched-ed-profile')?.value || null,
    model: $('sched-ed-model')?.value || null,
    contextMode: $('sched-ed-context')?.value || null,
    // 'off' is a choice of its own (no thinking), never the same as "no override".
    effort: $('sched-ed-effort')?.value || null,
    tools: readEditorTools('sched-ed-mcp', _scheduleEditor?.tools),
    // Read whatever the CLI: a saved account is kept while its row is hidden, never cleared by it.
    codexAccountId: $('sched-ed-account')?.value || null,
    usesBrowser: browserRaw === '' ? null : browserRaw === 'true',
  };

  if (!name) { markInvalid('sched-ed-name', t('schedules.toast.nameRequired')); return; }
  if (!templateId) { markInvalid('sched-ed-template', t('schedules.toast.automationRequired')); return; }
  if (!cron || cron.split(/\s+/).length !== 5) { markInvalid('sched-ed-cron', t('schedules.toast.cronRequired')); return; }

  const template = getTemplate(templateId);
  const group = groupId ? getGroup(groupId) : null;
  // What the run would use is checked when the choice that decides it changed (or for a new schedule).
  const choiceChanged = !original || !sameValue(templateId, original.templateId) || !sameValue(groupId, original.groupId)
    || ['profile', 'model', 'contextMode', 'codexAccountId'].some(k => !sameValue(launch[k], original[k]));
  if (choiceChanged) {
    const effectiveProfile = launch.profile || group?.profile || template?.profile || 'claude-code';
    const effectiveModel = launch.model || group?.model || template?.model || null;
    const effectiveAccount = launch.codexAccountId || group?.codexAccountId || template?.codexAccountId || 'default';
    if (!modelChoiceAvailable(effectiveProfile, effectiveModel, effectiveAccount)) {
      showToast(t('schedules.toast.modelUnavailable')); return;
    }
    if (!contextChoiceAvailable(effectiveProfile, effectiveModel, launch.contextMode, effectiveAccount)) {
      showToast(t('schedules.toast.contextUnavailable')); return;
    }
  }

  collectScheduleEditorDraft(); // the day themes as shown, without the ones removed
  const dayThemes = _scheduleEditor?.dayThemes || {};
  const moreloginEnvId = _scheduleEditor?.moreloginEnvId ? String(_scheduleEditor.moreloginEnvId) : null;
  const moreloginEnvName = moreloginEnvId ? (_scheduleEditor?.moreloginEnvName || null) : null;
  let payload;
  if (original) {
    payload = {};
    for (const [key, value] of Object.entries({ name, templateId, cron, groupId, enabled })) {
      if (!sameValue(value, original[key])) payload[key] = value;
    }
    // A schedule without a zone shows the browser's; leaving that as shown keeps it without one.
    const shownZone = original.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (timezone !== shownZone) payload.timezone = timezone;
    if (stableJson(dayThemes) !== stableJson(original.dayThemes || {})) payload.dayThemes = dayThemes;
    for (const key of LAUNCH_FIELDS) if (!sameValue(launch[key], original[key])) payload[key] = launch[key];
    // The MoreLogin profile: sent when it changed (null goes back to the default AI browser).
    if (!sameValue(moreloginEnvId, original.moreloginEnvId)) {
      payload.moreloginEnvId = moreloginEnvId;
      payload.moreloginEnvName = moreloginEnvName;
    }
    // A save never approves what an agent changed (finding 3 of the re-review of 2026-11-11): it sends only what
    // changed, and the server keeps `taskBy` whatever it carries. The owner approves with the flag's Review button.
    if (!Object.keys(payload).length) {
      _scheduleEditor = null;
      render({ frame: true });
      focusRow(original.id);
      showToast(t('schedules.toast.noChanges'));
      return;
    }
  } else {
    payload = { name, templateId, cron, timezone, groupId, enabled, dayThemes };
    for (const key of LAUNCH_FIELDS) if (launch[key] !== null) payload[key] = launch[key];
    if (moreloginEnvId) Object.assign(payload, { moreloginEnvId, moreloginEnvName });
  }

  // The save belongs to this editor: once answered, it closes only this one (an editor or a view
  // opened while the save was on its way stays as it is).
  const draft = _scheduleEditor;
  const panel = _panel;
  try {
    let saved;
    if (draft?.id) {
      saved = await updateSchedule(draft.id, payload);
      const idx = _schedules.findIndex(s => s.id === saved.id);
      if (idx >= 0) _schedules[idx] = saved;
      showToast(t('schedules.toast.updated'));
    } else {
      saved = await createSchedule(payload);
      if (!_schedules.some(s => s.id === saved.id)) _schedules.push(saved);
      showToast(t('schedules.toast.created'));
    }
    if (_panel !== panel || _scheduleEditor !== draft) { refresh(); return; }
    _scheduleEditor = null;
    if (saved?.id) _expanded.add(saved.id);
    render({ frame: true });
    if (saved?.id) {
      const row = [..._panel.querySelectorAll('.sched-row')].find(el => el.dataset.scheduleId === saved.id);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector('.sched-row-toggle')?.focus({ preventScroll: true });
    }
  } catch (err) {
    showToast(t('schedules.toast.saveFailed', { error: err.message }));
  }
}

// ── Events ──

async function handleClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el || !_panel?.contains(el) || el.disabled) return;
  const action = el.dataset.action;
  const id = el.dataset.id;

  switch (action) {
    case 'set-scope':
      _query = _scope === el.dataset.scope ? _query : '';
      setScope(el.dataset.scope || 'all');
      render({ frame: true });
      break;
    case 'schedule-expand':
      toggleExpanded(id, el);
      break;
    case 'schedule-approve':
      // The owner's review of what an agent changed: the schedule and its template in one dialog (ui-automation-approval.js).
      openApprovalDialog({
        kind: 'schedule', id, opener: el,
        onApproved: () => { showToast(t('automationApproval.toast.approved')); loadData(); },
        onError: (message) => showToast(message),
      });
      break;
    case 'group-collapse': {
      const key = el.dataset.key;
      if (!key) break;
      if (_collapsed.has(key)) _collapsed.delete(key); else _collapsed.add(key);
      try { storage.setItem(COLLAPSED_KEY, JSON.stringify([..._collapsed])); } catch { /* not remembered */ }
      renderList();
      break;
    }
    case 'clear-search':
      _query = '';
      { const input = $('sched-search'); if (input) input.value = ''; }
      renderMain();
      $('sched-search')?.focus();
      break;
    case 'search-all':
      setScope('all');
      render({ frame: true });
      $('sched-search')?.focus();
      break;
    case 'retry-load':
      _loading = true;
      render({ frame: true });
      await loadData(); // loadFinished() redraws, and opens an editor asked for meanwhile
      break;
    case 'retry-timers':
      _timersError = null;
      _timersLoaded = false;
      renderActiveTimersInto();
      await loadTimers();
      break;
    case 'dismiss-report':
      _cliReport = null;
      renderNote();
      $('sched-search')?.focus();
      break;
    case 'reveal-schedule':
      revealSchedule(id);
      break;
    case 'schedule-new':
      applyOpenOptions({ action: 'new-schedule' });
      render({ frame: true });
      $('sched-ed-name')?.focus();
      break;
    case 'schedule-edit': {
      const schedule = editorsWait() ? null : _schedules.find(s => s.id === id);
      if (schedule) {
        _groupEditorId = null;
        _groupEditorDraft = null;
        // `_original` is the schedule as saved: a save sends only what differs from it.
        _scheduleEditor = { ...JSON.parse(JSON.stringify(schedule)), _original: JSON.parse(JSON.stringify(schedule)) };
        render({ frame: true });
        $('sched-ed-name')?.focus();
      }
      break;
    }
    case 'schedule-edit-prompt': {
      const templateId = el.dataset.templateId;
      if (!templateId) { showToast(t('schedules.toast.noAutomation')); break; }
      closePanel();
      emit('automations:open', { templateId });
      break;
    }
    case 'schedule-editor-close': {
      const editedId = _scheduleEditor?.id;
      _scheduleEditor = null;
      render({ frame: true });
      focusRow(editedId);
      break;
    }
    case 'schedule-editor-save':
      // One save at a time: a second click while one is on its way would send it again.
      el.disabled = true;
      try { await saveScheduleFromEditor(); } finally { if (el.isConnected) el.disabled = false; }
      break;
    case 'cron-preset': {
      const cronInput = $('sched-ed-cron');
      if (cronInput) {
        cronInput.value = el.dataset.cron || cronInput.value;
        updateCronDesc();
      }
      break;
    }
    case 'schedule-toggle':
      await toggleSchedule(id, el);
      break;
    case 'schedule-test':
      await fireSchedule(id, el);
      break;
    case 'schedule-delete':
      openConfirm({ kind: 'schedule', id, opener: el });
      break;
    case 'confirm-cancel':
      closeConfirm();
      break;
    case 'confirm-accept':
      await acceptConfirm(el);
      break;
    case 'group-new':
      applyOpenOptions({ action: 'new-group' });
      render({ frame: true });
      $('sched-ge-name')?.focus();
      break;
    case 'schedule-prompt':
      openPromptScheduleModal();
      break;
    case 'prompt-modal-close':
      closePromptScheduleModal();
      break;
    case 'prompt-modal-pick':
      handlePromptPick(el.dataset.runtime);
      break;
    case 'group-edit':
      if (editorsWait() || !getGroup(id)) break;
      openGroupEditor(id);
      render({ frame: true });
      $('sched-ge-name')?.focus();
      break;
    case 'day-theme-remove': {
      // The whole entry goes, label too: an entry, even an empty one, is what makes the day run.
      if (!_scheduleEditor) break;
      collectScheduleEditorDraft();
      const day = el.dataset.day;
      const themes = { ...(_scheduleEditor.dayThemes || {}) };
      delete themes[day];
      _scheduleEditor.dayThemes = themes;
      renderScheduleEditor();
      $(`sched-ed-day-${day}`)?.focus();
      showToast(t('schedules.toast.themeRemoved', { day: weekdayName(day, { long: true }) }));
      break;
    }
    case 'group-editor-save':
      el.disabled = true;
      try { await saveGroupFromEditor(id || null); } finally { if (el.isConnected) el.disabled = false; }
      break;
    case 'group-editor-cancel': {
      const editedId = _groupEditorId;
      _groupEditorId = null;
      _groupEditorDraft = null;
      render({ frame: true });
      if (editedId) _panel?.querySelector(`.sched-nav-item[data-scope="group:${CSS.escape(editedId)}"]`)?.focus();
      break;
    }
    case 'group-delete':
      openConfirm({ kind: 'group', id, opener: el });
      break;
    case 'group-up':
      await moveGroup(id, -1);
      break;
    case 'group-down':
      await moveGroup(id, 1);
      break;
    case 'qt-select': {
      const minutes = Number(el.dataset.minutes);
      _selectedQtMinutes = _selectedQtMinutes === minutes ? null : minutes;
      _panel.querySelectorAll('[data-action="qt-select"]').forEach(chip => chip.setAttribute('aria-pressed', String(Number(chip.dataset.minutes) === _selectedQtMinutes)));
      const custom = $('sched-qt-custom-min');
      if (custom && _selectedQtMinutes) custom.value = '';
      break;
    }
    case 'qt-go':
      await createQuickTimerFromForm(false);
      break;
    case 'qt-now':
      await createQuickTimerFromForm(true);
      break;
    case 'qt-cancel':
      await cancelQuickTimerById(id);
      break;
    case 'schedule-timer-create':
      await createExistingScheduleTimer();
      break;
    case 'schedule-timer-cancel':
      await cancelExistingScheduleTimer(id);
      break;
  }
}

function toggleExpanded(id, el) {
  if (!id) return;
  if (_expanded.has(id)) _expanded.delete(id); else _expanded.add(id);
  const row = el.closest('.sched-row');
  if (!row) { renderList(); return; }
  // Redraw only this row, so the list keeps its place and the focus stays on the row.
  const schedule = _schedules.find(s => s.id === id);
  if (!schedule) return;
  const showGroup = !!row.querySelector('.sched-row-group');
  const template = document.createElement('template');
  template.innerHTML = rowHTML(schedule, { now: Date.now(), showGroup }).trim();
  const next = template.content.firstElementChild;
  row.replaceWith(next);
  next.querySelector('.sched-row-toggle')?.focus({ preventScroll: true });
  if (_expanded.has(id)) next.querySelector('.sched-detail')?.scrollIntoView({ block: 'nearest' });
}

function focusRow(id) {
  if (!id || !_panel) { $('sched-search')?.focus(); return; }
  const row = [..._panel.querySelectorAll('.sched-row')].find(el => el.dataset.scheduleId === id);
  if (row) {
    row.scrollIntoView({ block: 'nearest' });
    row.querySelector('.sched-row-toggle')?.focus({ preventScroll: true });
  } else {
    $('sched-search')?.focus();
  }
}

async function handleChange(e) {
  const el = e.target;
  const kind = el.dataset?.change;
  if (kind === 'sort') {
    _sort = SORTS.includes(el.value) ? el.value : 'next';
    try { storage.setItem(SORT_KEY, _sort); } catch { /* not remembered */ }
    renderList();
  } else if (kind === 'scope') {
    _query = '';
    setScope(el.value || 'all');
    render({ frame: true });
    controlOf($('sched-scope-select'))?.focus();
  } else if (kind === 'move-group') {
    await moveScheduleToGroup(el.dataset.id, el.value || null);
  }
}

function handleInput(e) {
  if (e.target.id === 'sched-search') {
    _query = e.target.value;
    if (_scope === 'activity') renderActivityList(); else renderList();
  } else {
    // A popup's choice arrives on its hidden input; the mark is on its trigger.
    const field = controlOf(e.target);
    if (field.getAttribute('aria-invalid') === 'true' && field.id !== 'sched-ed-cron') field.removeAttribute('aria-invalid');
  }
}

function handlePanelKeydown(e) {
  if (_confirm && e.key === 'Tab') {
    // Keep the focus inside the dialog.
    const layer = $('sched-dialog-layer');
    const focusable = [...(layer?.querySelectorAll('button:not(:disabled)') || [])];
    if (!focusable.length) return;
    const index = focusable.indexOf(document.activeElement);
    const next = index < 0 ? 0 : (index + (e.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
    e.preventDefault();
    focusable[next].focus();
    return;
  }
  const typing = e.target.closest('input, textarea, select, [contenteditable], [role="combobox"]');
  const find = (!typing && e.key === '/') || ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f');
  if (find && !editorOpen() && !_confirm && $('sched-search') && _scope !== 'timers') {
    e.preventDefault();
    e.stopPropagation();
    $('sched-search').focus();
    $('sched-search').select();
  }
}

function handleEscape(e) {
  if (e.key !== 'Escape' || !_panel || _promptModal) return;
  if (document.querySelector('.menubar-item.open')) return; // the menubar closes its menu first
  const target = e.target;
  // Escape in another window belongs to that window.
  if (target && target !== document.body && !_panel.contains(target) && !target.closest?.('#title-bar')) return;
  e.preventDefault();
  e.stopPropagation();
  // An open popup closes first, and the focus goes back to it (this runs before its own key handler).
  if (closeDropdowns(_panel, { focus: true })) return;
  if (_confirm) { closeConfirm(); return; }
  if (_scheduleEditor) {
    const editedId = _scheduleEditor.id;
    _scheduleEditor = null;
    render({ frame: true });
    focusRow(editedId);
    return;
  }
  if (_groupEditorDraft) {
    _groupEditorId = null;
    _groupEditorDraft = null;
    render({ frame: true });
    $('sched-search')?.focus();
    return;
  }
  if (_query && target?.id === 'sched-search') {
    _query = '';
    target.value = '';
    renderMain();
    return;
  }
  closePanel();
}

// ── Drag a schedule onto a group ──

function handleDragStart(e) {
  const row = e.target.closest?.('.sched-row-line[draggable="true"]')?.closest('.sched-row');
  if (!row) return;
  _draggingScheduleId = row.dataset.scheduleId;
  row.classList.add('is-dragging');
  try { e.dataTransfer.setData('text/plain', _draggingScheduleId); } catch {}
  e.dataTransfer.effectAllowed = 'move';
}

function clearDropTargets() {
  _panel?.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
}

function handleDragEnd() {
  _draggingScheduleId = null;
  _panel?.querySelectorAll('.sched-row.is-dragging').forEach(el => el.classList.remove('is-dragging'));
  clearDropTargets();
}

function handleDragOver(e) {
  if (!_draggingScheduleId) return;
  const target = e.target.closest('[data-drop-group]');
  if (!target) { clearDropTargets(); return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (!target.classList.contains('drop-target')) {
    clearDropTargets();
    target.classList.add('drop-target');
  }
}

function handleDragLeave(e) {
  const target = e.target.closest?.('[data-drop-group]');
  if (target && !target.contains(e.relatedTarget)) target.classList.remove('drop-target');
}

async function handleDrop(e) {
  if (!_draggingScheduleId) return;
  const target = e.target.closest('[data-drop-group]');
  if (!target) return;
  e.preventDefault();
  const id = _draggingScheduleId;
  handleDragEnd();
  await moveScheduleToGroup(id, target.dataset.dropGroup || null);
}

// ── Writes ──

function replaceSchedule(updated) {
  const idx = _schedules.findIndex(s => s.id === updated.id);
  if (idx >= 0) _schedules[idx] = updated;
  else _schedules.push(updated);
}

async function moveScheduleToGroup(id, groupId) {
  const schedule = _schedules.find(s => s.id === id);
  if (!schedule || (schedule.groupId || null) === (groupId || null)) return;
  try {
    replaceSchedule(await updateSchedule(id, { groupId }));
    showToast(t('schedules.toast.movedTo', { group: groupId ? getGroup(groupId)?.name || t('schedules.toast.aGroup') : viewLabel('ungrouped') }));
    refresh();
  } catch (err) {
    showToast(t('schedules.toast.moveFailed', { error: err.message }));
    refresh();
  }
}

async function toggleSchedule(id, el = null) {
  const schedule = _schedules.find(s => s.id === id);
  if (!schedule) return;
  el?.setAttribute('aria-busy', 'true');
  try {
    replaceSchedule(await updateSchedule(id, { enabled: !schedule.enabled }));
    const updated = _schedules.find(s => s.id === id);
    showToast(t(updated?.enabled ? 'schedules.toast.resumed' : 'schedules.toast.paused', { name: schedule.name }));
    refresh();
  } catch (err) {
    el?.removeAttribute('aria-busy');
    showToast(t('schedules.toast.toggleFailed', { error: err.message }));
  }
}

async function fireSchedule(id, el = null) {
  if (el) el.disabled = true;
  try {
    await testSchedule(id, {
      sidepanelWindowId: getNativeLoopRouterWindowId(),
      sidepanelClaimToken: getNativeLoopRouterClaimToken(),
    });
    showToast(t('schedules.toast.launching'));
  } catch (err) {
    showToast(t('schedules.toast.runFailed', { error: err.message }));
  } finally {
    if (el?.isConnected) el.disabled = false;
  }
}

// ── Confirmation (destructive actions) ──

function openConfirm({ kind, id, opener }) {
  const layer = $('sched-dialog-layer');
  if (!layer) return;
  let title, name, text, accept;
  if (kind === 'schedule') {
    const schedule = _schedules.find(s => s.id === id);
    if (!schedule) return;
    title = t('schedules.confirm.scheduleTitle');
    name = schedule.name;
    text = t('schedules.confirm.scheduleText');
    accept = t('schedules.confirm.scheduleAccept');
  } else {
    const group = getGroup(id);
    if (!group) return;
    const count = _schedules.filter(s => s.groupId === id).length;
    title = t('schedules.confirm.groupTitle');
    name = group.name;
    text = count ? tp('schedules.groupEditor.membersStay', count) : t('schedules.groupEditor.empty');
    accept = t('schedules.confirm.groupAccept');
  }
  _confirm = { kind, id, opener };
  layer.innerHTML = `<div class="ss-fd-backdrop" aria-hidden="true"></div><div class="ss-file-dialog ss-dlg sched-dialog" role="alertdialog" aria-modal="true" aria-labelledby="sched-dialog-title" aria-describedby="sched-dialog-text">
    <h4 class="ss-dlg-title" id="sched-dialog-title">${esc(title)}</h4>
    <div class="ss-dlg-body">
      <p class="sched-dialog-name">${esc(name)}</p>
      <p class="sched-help" id="sched-dialog-text">${esc(text)}</p>
    </div>
    <div class="ss-dlg-actions sched-dialog-actions">
      <button type="button" class="sx-btn sched-btn" data-action="confirm-cancel">${te('schedules.editor.cancel')}</button>
      <button type="button" class="sx-btn sched-btn sx-btn--danger" data-action="confirm-accept">${ICONS.trash}<span>${esc(accept)}</span></button>
    </div>
  </div>`;
  layer.hidden = false;
  for (const part of _panel.querySelectorAll(':scope > .sx-head, :scope > .sched-body')) part.inert = true;
  layer.querySelector('[data-action="confirm-cancel"]')?.focus();
}

function closeConfirm() {
  const layer = $('sched-dialog-layer');
  if (layer) { layer.hidden = true; layer.innerHTML = ''; }
  for (const part of _panel?.querySelectorAll(':scope > .sx-head, :scope > .sched-body') || []) part.inert = false;
  const opener = _confirm?.opener;
  _confirm = null;
  if (opener?.isConnected) opener.focus();
}

async function acceptConfirm(button) {
  if (!_confirm) return;
  const { kind, id } = _confirm;
  button.disabled = true;
  try {
    if (kind === 'schedule') {
      await deleteSchedule(id);
      _schedules = _schedules.filter(s => s.id !== id);
      _expanded.delete(id);
      showToast(t('schedules.toast.deleted'));
    } else {
      await deleteScheduleGroup(id);
      _groups = _groups.filter(g => g.id !== id);
      for (const schedule of _schedules) if (schedule.groupId === id) schedule.groupId = null;
      if (_scope === `group:${id}`) setScope('ungrouped', { keepEditors: true });
      if (_groupEditorId === id) { _groupEditorId = null; _groupEditorDraft = null; }
      showToast(t('schedules.toast.groupDeleted'));
    }
    _confirm.opener = null;
    closeConfirm();
    render({ frame: true });
    $('sched-search')?.focus();
  } catch (err) {
    button.disabled = false;
    showToast(t(kind === 'schedule' ? 'schedules.toast.deleteFailed' : 'schedules.toast.groupDeleteFailed', { error: err.message }));
  }
}

// ── Groups ──

async function saveGroupFromEditor(id) {
  if (editorsWait()) { showToast(t('schedules.toast.notLoaded')); return; }
  collectGroupEditorDraft();
  const name = $('sched-ge-name')?.value?.trim();
  if (!name) { markInvalid('sched-ge-name', t('schedules.toast.groupNameRequired')); return; }
  const color = $('sched-ge-color')?.value || null;
  const mutualExclusion = !!$('sched-ge-mutex')?.checked;
  const browserRaw = $('sched-ge-browser')?.value || '';
  const launch = {
    profile: $('sched-ge-profile')?.value || null,
    model: $('sched-ge-model')?.value || null,
    contextMode: $('sched-ge-context')?.value || null,
    effort: $('sched-ge-effort')?.value || null, // 'off' stays explicit
    tools: readEditorTools('sched-ge-mcp', _groupEditorDraft?.tools),
    codexAccountId: $('sched-ge-account')?.value || null, // read whatever the CLI: hidden is not cleared
    usesBrowser: browserRaw === '' ? null : browserRaw === 'true',
  };
  // The group as it was when the editor opened, not as a sync update has made it since.
  const existing = id ? _groupEditorDraft?._original || getGroup(id) || {} : null;
  if (!existing || ['profile', 'model', 'contextMode', 'codexAccountId'].some(k => !sameValue(launch[k], existing[k]))) {
    const effectiveProfile = launch.profile || 'claude-code';
    if (!modelChoiceAvailable(effectiveProfile, launch.model, launch.codexAccountId || 'default')) {
      showToast(t('schedules.toast.modelUnavailable')); return;
    }
    if (!contextChoiceAvailable(effectiveProfile, launch.model, launch.contextMode, launch.codexAccountId || 'default')) {
      showToast(t('schedules.toast.contextUnavailable')); return;
    }
  }

  // The save belongs to this editor: once it is answered, the window goes to the group only while
  // this editor is still the one open. One opened meanwhile (or a closed window) is left as it is.
  const draft = _groupEditorDraft;
  const panel = _panel;
  const stillHere = () => !!draft && _panel === panel && _groupEditorDraft === draft;

  // The group's MoreLogin profile: read at launch by its schedules that have none of their own, never copied onto them.
  const moreloginEnvId = _groupEditorDraft?.moreloginEnvId ? String(_groupEditorDraft.moreloginEnvId) : null;
  const moreloginEnvName = moreloginEnvId ? (_groupEditorDraft?.moreloginEnvName || null) : null;

  if (!id) {
    try {
      const payload = { name, color, mutualExclusion };
      for (const key of LAUNCH_FIELDS) if (launch[key] !== null) payload[key] = launch[key];
      if (moreloginEnvId) Object.assign(payload, { moreloginEnvId, moreloginEnvName });
      const group = await createScheduleGroup(payload);
      if (!_groups.some(g => g.id === group.id)) _groups.push(group);
      showToast(t('schedules.toast.groupCreated'));
      if (!stillHere()) { refresh(); return; }
      _groupEditorId = null;
      _groupEditorDraft = null;
      _query = '';
      setScope(`group:${group.id}`);
      render({ frame: true });
      _panel?.querySelector(`.sched-nav-item[data-scope="group:${CSS.escape(group.id)}"]`)?.focus();
    } catch (err) {
      showToast(t('schedules.toast.groupFailed', { error: err.message }));
    }
    return;
  }

  // Send only what the user changed. The server pushes a changed group launch field onto every
  // schedule in the group, so an unchanged one sent anyway would overwrite their own choices.
  // The colour counts as changed when it differs from what showed (an unset one shows the default).
  const payload = {};
  if (name !== String(existing.name ?? '').trim()) payload.name = name;
  const shownColor = /^#[0-9a-f]{6}$/i.test(existing.color || '') ? existing.color.toLowerCase() : DEFAULT_GROUP_COLOR;
  if (color && color.toLowerCase() !== shownColor) payload.color = color;
  if (mutualExclusion !== !!existing.mutualExclusion) payload.mutualExclusion = mutualExclusion;
  for (const key of LAUNCH_FIELDS) if (!sameValue(launch[key], existing[key])) payload[key] = launch[key];
  // A new CLI: what the old one decided goes, explicitly (also what the group never set itself).
  const cliChanged = !sameValue(launch.profile, existing.profile);
  if (cliChanged) for (const key of CLI_DEPENDENT) payload[key] = launch[key];
  if (!sameValue(moreloginEnvId, existing.moreloginEnvId)) Object.assign(payload, { moreloginEnvId, moreloginEnvName });
  if (!Object.keys(payload).length) {
    _groupEditorId = null;
    _groupEditorDraft = null;
    render({ frame: true });
    _panel?.querySelector(`.sched-nav-item[data-scope="group:${CSS.escape(id)}"]`)?.focus();
    showToast(t('schedules.toast.noChanges'));
    return;
  }
  // What each schedule of the group holds as the user saves: a reset afterwards writes only over
  // values that are still these.
  const members = cliChanged ? captureMembers(id, launch) : [];
  try {
    const updated = await updateScheduleGroup(id, payload);
    const idx = _groups.findIndex(g => g.id === id);
    if (idx >= 0) _groups[idx] = updated;
    if (stillHere()) {
      _groupEditorId = null;
      _groupEditorDraft = null;
      setScope(`group:${id}`);
      render({ frame: true });
      _panel?.querySelector(`.sched-nav-item[data-scope="group:${CSS.escape(id)}"]`)?.focus();
    }
    if (!cliChanged) {
      showToast(t('schedules.toast.groupUpdated'));
    } else {
      _cliReport = { groupId: id, profile: launch.profile, pending: true };
      renderNote();
      const result = await resetSchedulesForCli(id, launch, members);
      _cliReport = { groupId: id, profile: launch.profile, ...result };
      renderNote();
      const kept = result.changed.length + result.failed.length;
      showToast(kept ? tp('schedules.toast.groupUpdatedKept', kept) : t('schedules.toast.groupUpdated'));
    }
    // The schedules show what the save pushed onto them. From here on nothing is navigated:
    // the user may have opened something else meanwhile, and it stays as it is.
    await loadData();
  } catch (err) {
    showToast(t('schedules.toast.groupUpdateFailed', { error: err.message }));
  }
}

const RESET_KEYS = ['profile', ...CLI_DEPENDENT];

/** The schedules of a group that hold a value of their own the group's new launch values replace. */
function captureMembers(groupId, launch) {
  return _schedules.filter(s => s.groupId === groupId)
    .map(s => ({ id: s.id, name: s.name || s.id, values: Object.fromEntries(RESET_KEYS.map(k => [k, blankToNull(s[k])])) }))
    .filter(m => RESET_KEYS.some(k => m.values[k] !== null && !sameValue(m.values[k], launch[k])));
}

// server.js pushes a group field onto the group's schedules only when the group's own value
// changed. A schedule's own model, context, thinking, tools or account under a group that had
// none of its own would survive a change of CLI and launch the new CLI with the old one's model.
// So after the group is saved, each schedule that was in it when the user saved is read again
// right before its write, and gets the group's new values only while it is still in the group and
// each of those values is still what it was at the save (or what the save itself pushed onto it).
// One that moved or took a newer value meanwhile is left alone; one that cannot be read is not
// written, and when a read gets no answer at all the rest are not tried. Never from a cached list.
async function resetSchedulesForCli(groupId, launch, members) {
  const report = { reset: [], changed: [], failed: [] };
  const target = (key) => blankToNull(launch[key]);
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    let fresh;
    try {
      fresh = await withDeadline(fetchSchedule(member.id));
    } catch (err) {
      if (err?.timeout) { report.failed.push(...members.slice(i).map(m => m.name)); break; }
      report.failed.push(member.name);
      continue;
    }
    const name = fresh?.name || member.name;
    const moved = !fresh || fresh.groupId !== groupId;
    const changed = moved || RESET_KEYS.some(key => {
      const now = blankToNull(fresh[key]);
      return !sameValue(now, member.values[key]) && !sameValue(now, target(key));
    });
    if (changed) { report.changed.push(name); continue; }
    const reset = {};
    for (const key of RESET_KEYS) if (blankToNull(fresh[key]) !== null && !sameValue(fresh[key], target(key))) reset[key] = launch[key];
    if (!Object.keys(reset).length) continue; // the save's own push already did it
    try {
      const saved = await updateSchedule(member.id, reset);
      const idx = _schedules.findIndex(s => s.id === saved?.id);
      if (idx >= 0) _schedules[idx] = saved;
      report.reset.push(name);
    } catch {
      report.failed.push(name);
    }
  }
  return report;
}

async function moveGroup(id, direction) {
  const ordered = orderedGroups();
  const idx = ordered.findIndex(g => g.id === id);
  const next = idx + direction;
  if (idx < 0 || next < 0 || next >= ordered.length) return;
  const copy = [...ordered];
  const [moved] = copy.splice(idx, 1);
  copy.splice(next, 0, moved);
  try {
    collectGroupEditorDraft();
    await reorderScheduleGroups(copy.map(g => g.id));
    _groups = copy.map((g, i) => ({ ...g, order: i }));
    renderRail();
    if (_groupEditorDraft) renderGroupEditor(getGroup(id));
    else renderMain(true);
    // Keep the focus on the button that was pressed, or on the other one once it reached an end.
    const pressed = _panel?.querySelector(`[data-action="${direction < 0 ? 'group-up' : 'group-down'}"]`);
    (pressed && !pressed.disabled ? pressed : _panel?.querySelector(`[data-action="${direction < 0 ? 'group-down' : 'group-up'}"]`))?.focus();
  } catch (err) {
    showToast(t('schedules.toast.reorderFailed', { error: err.message }));
  }
}

// ── Prompt a Schedule ──

function openPromptScheduleModal() {
  if (_promptModal) return;

  _promptBackdrop = document.createElement('div');
  _promptBackdrop.className = 'sched-prompt-backdrop';
  _promptBackdrop.addEventListener('click', closePromptScheduleModal);
  document.body.appendChild(_promptBackdrop);

  const claudeMeta = getProviderMeta('claude-code');
  const antigravityMeta = getProviderMeta('antigravity');
  const opencodeMeta = getProviderMeta('opencode');
  const codexMeta = getProviderMeta('codex');
  _promptModal = document.createElement('div');
  _promptModal.className = 'sched-prompt-modal sx glass';
  _promptModal.setAttribute('role', 'dialog');
  _promptModal.setAttribute('aria-modal', 'true');
  _promptModal.setAttribute('aria-labelledby', 'sched-prompt-title');
  _promptModal.innerHTML = `
    <header class="sx-head sched-prompt-head">
      <div class="sched-prompt-head-text">
        <span class="sched-prompt-icon">${ICONS.sparkle}</span>
        <div>
          <h3 id="sched-prompt-title">${te('schedules.prompt.title')}</h3>
          <p>${te('schedules.prompt.sub')}</p>
        </div>
      </div>
      <button class="sx-icon-btn sx-close sched-prompt-close" data-action="prompt-modal-close" aria-label="${te('schedules.prompt.close')}">${ICONS.close}</button>
    </header>
    <div class="sched-prompt-tiles">
      <button class="sx-card sched-prompt-tile" style="--provider-color:${claudeMeta.color};" data-action="prompt-modal-pick" data-runtime="claude-code">
        <span class="sched-prompt-tile-logo" aria-hidden="true">${claudeMeta.icon}</span>
        <span class="sched-prompt-tile-body">
          <span class="sched-prompt-tile-title">${claudeMeta.label}</span>
          <span class="sched-prompt-tile-sub">Anthropic</span>
        </span>
        <span class="sched-prompt-pill sched-prompt-pill--active">${te('schedules.prompt.ready')}</span>
      </button>
      <button class="sx-card sched-prompt-tile" style="--provider-color:${antigravityMeta.color};" data-action="prompt-modal-pick" data-runtime="antigravity">
        <span class="sched-prompt-tile-logo" aria-hidden="true">${antigravityMeta.icon}</span>
        <span class="sched-prompt-tile-body">
          <span class="sched-prompt-tile-title">${antigravityMeta.label}</span>
          <span class="sched-prompt-tile-sub">Google</span>
        </span>
        <span class="sched-prompt-pill sched-prompt-pill--active">${te('schedules.prompt.ready')}</span>
      </button>
      <button class="sx-card sched-prompt-tile disabled" style="--provider-color:${opencodeMeta.color};" disabled aria-disabled="true">
        <span class="sched-prompt-tile-logo" aria-hidden="true">${opencodeMeta.icon}</span>
        <span class="sched-prompt-tile-body">
          <span class="sched-prompt-tile-title">${opencodeMeta.label}</span>
          <span class="sched-prompt-tile-sub">${te('schedules.prompt.multiProvider')}</span>
        </span>
        <span class="sched-prompt-pill">${te('schedules.prompt.planned')}</span>
      </button>
      <button class="sx-card sched-prompt-tile disabled" style="--provider-color:${codexMeta.color};" disabled aria-disabled="true">
        <span class="sched-prompt-tile-logo" aria-hidden="true">${codexMeta.icon}</span>
        <span class="sched-prompt-tile-body">
          <span class="sched-prompt-tile-title">Codex CLI</span>
          <span class="sched-prompt-tile-sub">OpenAI</span>
        </span>
        <span class="sched-prompt-pill">${te('schedules.prompt.planned')}</span>
      </button>
    </div>
  `;
  _promptModal.addEventListener('click', handlePromptModalClick);
  document.body.appendChild(_promptModal);

  _promptKeyHandler = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePromptScheduleModal(); } };
  document.addEventListener('keydown', _promptKeyHandler);

  requestAnimationFrame(() => {
    _promptBackdrop?.classList.add('open');
    _promptModal?.classList.add('open');
    _promptModal?.querySelector('.sched-prompt-tile:not(.disabled)')?.focus();
  });
}

function handlePromptModalClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el || !_promptModal?.contains(el)) return;
  const action = el.dataset.action;
  if (action === 'prompt-modal-close') {
    closePromptScheduleModal();
  } else if (action === 'prompt-modal-pick') {
    handlePromptPick(el.dataset.runtime, el);
  }
}

function closePromptScheduleModal() {
  if (_promptKeyHandler) {
    document.removeEventListener('keydown', _promptKeyHandler);
    _promptKeyHandler = null;
  }
  const hadModal = !!_promptModal;
  _promptBackdrop?.remove();
  _promptModal?.remove();
  _promptBackdrop = null;
  _promptModal = null;
  if (hadModal && _panel) _panel.querySelector('[data-action="schedule-prompt"]')?.focus();
}

async function handlePromptPick(runtime, triggerEl = null) {
  if (runtime !== 'claude-code' && runtime !== 'antigravity') {
    showToast(t('schedules.toast.comingSoon'));
    return;
  }
  if (triggerEl) {
    triggerEl.disabled = true;
    triggerEl.setAttribute('aria-busy', 'true');
  }
  try {
    if (runtime === 'antigravity') {
      // The Antigravity panel reads `/synabun …` as the bundled skill only on a server whose panel bridge says so
      // (lib/antigravity/panel-bridge.js 'synabun-command'); an older one would send the words as they are.
      if (!(await antigravityTakesSynabunCommands())) { showToast(t('schedules.toast.restartForAntigravity')); return; }
      await openAntigravityWithPrompt('/synabun schedule', { newTab: true, send: true });
    } else {
      await sendToPanel('/synabun schedule', { newTab: true, tabLabel: t('schedules.prompt.tabLabel'), autoSubmit: true });
    }
  } catch (err) {
    showToast(t(runtime === 'antigravity' ? 'schedules.toast.antigravityPanelFailed' : 'schedules.toast.panelFailed', { error: err.message }));
  } finally {
    closePromptScheduleModal();
  }
}

/** Whether this server's Antigravity panel runs `/synabun …` (GET /api/antigravity/panel lists 'synabun-command'). */
async function antigravityTakesSynabunCommands() {
  try {
    const res = await fetch('/api/antigravity/panel');
    if (!res.ok) return false;
    const body = await res.json();
    return Array.isArray(body?.capabilities) && body.capabilities.includes('synabun-command');
  } catch { return false; }
}

// ── Timers: writes ──

async function createQuickTimerFromForm(runNow) {
  const templateId = $('sched-qt-template')?.value;
  if (!templateId) { markInvalid('sched-qt-template', t('schedules.toast.chooseAutomation')); return; }
  const customVal = Number($('sched-qt-custom-min')?.value);
  const minutes = customVal >= 1 ? customVal : _selectedQtMinutes;
  if (!runNow && !minutes) { showToast(t('schedules.toast.chooseDelay')); return; }
  const template = getTemplate(templateId);
  const profile = $('sched-qt-profile')?.value || 'claude-code';
  const model = $('sched-qt-model')?.value || null;
  const contextMode = $('sched-qt-context')?.value || 'default';
  if (!modelChoiceAvailable(profile, model, _launchAccount)) {
    showToast(t('schedules.toast.modelUnavailable')); return;
  }
  if (!contextChoiceAvailable(profile, model, contextMode, _launchAccount)) {
    showToast(t('schedules.toast.contextUnavailable')); return;
  }
  const effortRaw = $('sched-qt-effort')?.value || null;
  const effort = normalizeEffortForProfile(profile, effortRaw);
  const tools = strictToolHost(profile) ? readToolPicker($('sched-qt-mcp')) : null;
  const codexAccountId = profile === 'codex' ? ($('sched-qt-account')?.value || _launchAccount || 'default') : undefined;
  const usesBrowser = _qtUsesBrowser !== null ? _qtUsesBrowser : !!template?.usesBrowser;
  // The MoreLogin profile of this one run (none: the default AI browser).
  _qtMoreLogin = readMoreLoginField('sched-qt-mlprofile') || _qtMoreLogin;
  const moreloginEnvId = _qtMoreLogin.moreloginEnvId || undefined;
  const moreloginEnvName = moreloginEnvId ? (_qtMoreLogin.moreloginEnvName || undefined) : undefined;
  try {
    if (runNow) {
      const result = await triggerQuickTimerNow(templateId, {
        profile, model, contextMode, effort, tools, usesBrowser, codexAccountId, moreloginEnvId, moreloginEnvName,
        sidepanelWindowId: getNativeLoopRouterWindowId(),
        sidepanelClaimToken: getNativeLoopRouterClaimToken(),
      });
      showToast(t('schedules.toast.runningNow', { name: result.templateName }));
    } else {
      const result = await createQuickTimer(templateId, minutes, { profile, model, contextMode, effort, tools, usesBrowser, codexAccountId, moreloginEnvId, moreloginEnvName });
      if (!_quickTimers.some(t => t.id === result.timerId)) {
        _quickTimers.push({ id: result.timerId, templateId, templateName: result.templateName, firesAt: result.firesAt, minutes: result.minutes, profile: result.profile, model: result.model, contextMode: result.contextMode, effort: result.effort, tools: result.tools, usesBrowser: result.usesBrowser, moreloginEnvId: result.moreloginEnvId, moreloginEnvName: result.moreloginEnvName });
      }
      _selectedQtMinutes = null;
      _panel?.querySelectorAll('[data-action="qt-select"]').forEach(chip => chip.setAttribute('aria-pressed', 'false'));
      showToast(t('schedules.toast.timerSet', { name: result.templateName }));
    }
    renderActiveTimersInto();
    renderRail();
  } catch (err) {
    showToast(t(runNow ? 'schedules.toast.runNowFailed' : 'schedules.toast.timerFailed', { error: err.message }));
  }
}

async function cancelQuickTimerById(id) {
  try {
    await cancelQuickTimer(id);
    _quickTimers = _quickTimers.filter(t => t.id !== id);
    renderActiveTimersInto();
    renderRail();
    showToast(t('schedules.toast.timerCancelled'));
  } catch (err) {
    showToast(t('schedules.toast.cancelFailed', { error: err.message }));
  }
}

async function createExistingScheduleTimer() {
  const scheduleId = $('sched-existing-timer-schedule')?.value;
  const minutes = Number($('sched-existing-timer-min')?.value);
  if (!scheduleId) { markInvalid('sched-existing-timer-schedule', t('schedules.toast.chooseSchedule')); return; }
  if (!minutes || minutes < 1) { markInvalid('sched-existing-timer-min', t('schedules.toast.minutesRequired')); return; }
  try {
    const result = await startScheduleTimer(scheduleId, minutes);
    _scheduleTimerData[scheduleId] = { firesAt: result.firesAt, minutes: result.minutes };
    renderActiveTimersInto();
    renderRail();
    showToast(t('schedules.toast.scheduleTimerSet'));
  } catch (err) {
    showToast(t('schedules.toast.timerFailed', { error: err.message }));
  }
}

async function cancelExistingScheduleTimer(id) {
  try {
    await cancelScheduleTimer(id);
    delete _scheduleTimerData[id];
    renderActiveTimersInto();
    renderRail();
    showToast(t('schedules.toast.timerCancelled'));
  } catch (err) {
    showToast(t('schedules.toast.cancelFailed', { error: err.message }));
  }
}

// ── Every second: countdowns ──

function updateTimerCountdowns() {
  if (!_panel) return;
  const now = Date.now();
  _panel.querySelectorAll('.sched-timer-count[data-fires-at]').forEach(el => {
    el.textContent = formatTimerCountdown(el.dataset.firesAt);
  });
  let stale = false;
  _panel.querySelectorAll('[data-countdown]').forEach(el => {
    const iso = el.dataset.countdown;
    if (!iso) return;
    const countdown = formatCountdown(iso, now);
    const rel = el.querySelector('.sched-next-rel') || el;
    if (rel.textContent !== countdown.text) rel.textContent = countdown.text;
    if (el.classList.contains('sched-next')) el.dataset.state = countdown.state;
    if (Date.parse(iso) < now - 90_000) stale = true;
  });
  // A run's time has passed and no update came: ask the server, at most once a minute.
  if (stale && now - _lastAutoRefresh > 60_000 && !editorOpen()) {
    _lastAutoRefresh = now;
    scheduleRefresh(0);
  }
}

// ── Live updates over the sync socket ──

function setupSync() {
  if (_syncReady) return;
  _syncReady = true;

  on('sync:assistant:hidden-models-changed', applySwitchedOffBroadcast);
  on('sync:schedule:created', (data) => {
    if (!data?.schedule) return;
    if (!_schedules.some(s => s.id === data.schedule.id)) _schedules.push(data.schedule);
    refresh();
  });
  on('sync:schedule:updated', (data) => {
    if (!data?.schedule) return;
    replaceSchedule(data.schedule);
    refresh();
  });
  on('sync:schedule:deleted', (data) => {
    if (!data?.scheduleId) return;
    _schedules = _schedules.filter(s => s.id !== data.scheduleId);
    _expanded.delete(data.scheduleId);
    refresh();
  });
  on('sync:schedule:fired', (data) => {
    if (data?.scheduleName) showToast(t('schedules.toast.fired', { name: data.scheduleName }));
    if (_panel) scheduleRefresh();
  });
  on('sync:schedule:completed', (data) => {
    if (_panel) scheduleRefresh();
    if (data?.terminalSessionId && data.surface !== 'sidepanel') {
      emit('terminal:attach-floating', {
        terminalSessionId: data.terminalSessionId,
        profile: data.profile || 'claude-code',
        snapToPanel: false,
      });
    }
  });
  on('sync:schedule:failed', (data) => {
    if (data?.reason) showToast(t('schedules.toast.scheduleFailed', { reason: data.reason }));
    if (_panel) scheduleRefresh();
  });
  on('sync:schedule:timer-set', (data) => {
    if (data?.scheduleId && data?.firesAt) {
      _scheduleTimerData[data.scheduleId] = { firesAt: data.firesAt, minutes: data.minutes };
      if (_panel) { renderRail(); renderActiveTimersInto(); }
    }
  });
  on('sync:schedule:timer-fired', (data) => {
    if (data?.scheduleName) showToast(t('schedules.toast.timerFired', { name: data.scheduleName }));
    if (data?.scheduleId) delete _scheduleTimerData[data.scheduleId];
    if (_panel) { renderRail(); renderActiveTimersInto(); }
  });
  on('sync:schedule:timer-cancelled', (data) => {
    if (data?.scheduleId) delete _scheduleTimerData[data.scheduleId];
    if (_panel) { renderRail(); renderActiveTimersInto(); }
  });
  on('sync:schedule-group:created', (data) => {
    if (data?.group && !_groups.some(g => g.id === data.group.id)) _groups.push(data.group);
    refresh();
  });
  on('sync:schedule-group:updated', (data) => {
    if (!data?.group) return;
    const idx = _groups.findIndex(g => g.id === data.group.id);
    if (idx >= 0) _groups[idx] = data.group;
    else _groups.push(data.group);
    refresh();
  });
  on('sync:schedule-group:deleted', (data) => {
    if (!data?.groupId) return;
    _groups = _groups.filter(g => g.id !== data.groupId);
    for (const schedule of _schedules) if (schedule.groupId === data.groupId) schedule.groupId = null;
    if (_scope === `group:${data.groupId}`) setScope('ungrouped', { keepEditors: true });
    refresh();
  });
  on('sync:schedule-group:reordered', (data) => {
    if (Array.isArray(data?.groups)) _groups = migrateLaunchRecords(data.groups);
    refresh();
  });
  on('sync:quick-timer:set', (data) => {
    if (data?.timerId && !_quickTimers.some(t => t.id === data.timerId)) {
      _quickTimers.push({ id: data.timerId, templateName: data.templateName, firesAt: data.firesAt, minutes: data.minutes, profile: data.profile, model: data.model, contextMode: data.contextMode, effort: data.effort, tools: data.tools, usesBrowser: data.usesBrowser, moreloginEnvId: data.moreloginEnvId, moreloginEnvName: data.moreloginEnvName });
      if (_panel) { renderRail(); renderActiveTimersInto(); }
    }
  });
  on('sync:quick-timer:fired', (data) => {
    if (data?.templateName) showToast(t('schedules.toast.timerFired', { name: data.templateName }));
    if (data?.timerId) _quickTimers = _quickTimers.filter(t => t.id !== data.timerId);
    if (_panel) { renderRail(); renderActiveTimersInto(); }
  });
  on('sync:quick-timer:fired-now', (data) => {
    if (data?.templateName) showToast(t('schedules.toast.runningNow', { name: data.templateName }));
  });
  on('sync:quick-timer:cancelled', (data) => {
    if (data?.timerId) _quickTimers = _quickTimers.filter(t => t.id !== data.timerId);
    if (_panel) { renderRail(); renderActiveTimersInto(); }
  });
  on('sync:quick-timer:failed', (data) => {
    if (data?.reason) showToast(t('schedules.toast.timerFailed', { error: data.reason }));
  });
}


configureToolPickerTranslation(t);
