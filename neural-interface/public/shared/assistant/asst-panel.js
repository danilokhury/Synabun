import { createRouteReplayGuard } from './route-identity.js';
import { fetchToolCatalog } from '../agent-runtime-options.js';
// ═══════════════════════════════════════════
// SynaBun Assistant — panel (mount / lifecycle)
// ═══════════════════════════════════════════
// mountAssistant(viewport, { sessionId, brain, host }) builds the assistant
// UI inside a viewport owned by a host and returns the controller the host
// talks to. Two hosts mount this same component — the terminal tab
// (ui-terminal.js, `.term-viewport.assistant-viewport`) and the sidepanel
// (asst-sidepanel.js, `.asp-viewport`) — so every feature exists in both.
// Never branch on which host this is: `host.id` only rides along on the
// assistant:new / assistant:resume / assistant:focused events so New and
// History open in the same host (ui-assistant.js routes them), and
// `host.notifySource` picks the Settings → Notifications source.
// Layout: a flush toolbar (route mode · context · computer | agents · cost ·
// history · new · "⋯") · banners · transcript (role=log, not a live region:
// each rack speaks through its own status/alert, and the turn's answer and
// errors through one panel status) · bottom card
// (computer tray, agents tray, composer: input · attach · model · effort ·
// permission mode / send). `host.toolbarSlot` is placement only: a host that
// has its own header (the sidepanel) passes an element and the same toolbar,
// with the same wiring, lives there instead of at the top of the root. The tab is
// always called SynaBun unless the user renames it; the session's own title
// (first prompt) only names it in the history menu and in notifications.
// Notifies through ui-notifications when hidden. The mascot on screen (the
// empty state's hero, the live rack's stage) wears the panel's state through
// asst-mascot.js: watching you type, blocked on a card, offline, asleep, and a
// success or error when a turn that did real work ends.

import { emit, on, state as appState } from '../state.js';
import { storage } from '../storage.js';
import { KEYS } from '../constants.js';
import { getLocale, t } from '../i18n.js';
// The account words of the brain picker and the accounts manager (account-view.js) in the page's language.
// Here, not in those modules: node tests load them, and i18n.js reads the page's storage.
import '../account-i18n.js';
import { forgetGreeting, mountGreeting } from '../greeting/greeting-card.js';
import { notify, NOTIF_TYPE } from '../ui-notifications.js';
import { isGuest, hasPermission } from '../ui-sync.js';
import { getWhiteboardElementById } from '../ui-whiteboard.js';
import { focusNativeLoopRun } from '../ui-native-loop-router.js';
import { wireFileLinks } from '../ui-file-links.js';
import { watchEmpty } from '../shown-children.js';
import { injectAssistantStyles } from './asst-styles.js';
import { tipsSeen, tourOffered } from '../tour/tour-state.js';
import { createAssistantSocket } from './asst-ws.js';
import { createRenderer, ICON_ASSISTANT, mdInto } from './asst-render.js';
import { createLimitDismissals } from './asst-limit-dismissals.js';
import { createMascotDirector, MASCOT_TIMING, turnEndPose } from './asst-mascot.js';
import { lastInputAt, onKey, onPointer } from '../synabun-ticker.js';
import { assistantSwitchSummary, buildControlResponse, closedControlState, normalizeControlRequest, renderControlCard } from './asst-control.js';
import { buildPromptText, createComposer } from './asst-composer.js';
import { buildDispatchSpec, parseSlashCommand, slashHelpMarkdown } from './asst-slash.js';
import { resolveStopTarget } from './asst-stop.js';
import { plural } from './asst-tool-kinds.js';
import { cachedProjects, createBrainPicker, openModelMenu, testDensityLabel } from './asst-brain-picker.js';
import { agentDensityCap, agentDensityLabel } from './asst-brain-picker.js'; // agents-p4
import { normalizeAgentDensity } from './asst-state.js'; // agents-p4
import { createRovingToolbar } from './asst-roving.js';
import { openAccountsManager } from './asst-accounts.js';
import { createAgentsDock } from './asst-agents-dock.js';
import { activityOf } from './asst-scenes.js';
import { steerBreakBefore, steerNoticeText, steerTranslator } from './asst-state.js'; // steer's boot part (asst-steer.js loads on demand: steerModule)
import { registerLaunchPrefetch } from '../launch-prefetch.js';
import { createLazyModule } from '../lazy-module.js';
import { createUsageGauge } from './asst-usage.js';
import { closeMenu, currentMenuAnchor, isMenuOpen, openMenu } from './asst-menu.js';
import { createRouteModeControl, openModelsManager, openRoutesEditor, refreshModelsManager, renderRouteCard, routeModeLabel } from './asst-route.js';
import { prewarmRoutesEditor } from './asst-route-models.js';
import { budgetChipText, budgetSpendText, budgetTone, closeBudgetEditor, createBudgetController, mountBudgetChip, openBudgetEditor } from './asst-budget.js';
import { computerRemoteView, createComputerPanel, createComputerToggle, normalizeComputerRemote, openFrameLightbox, closeFrameLightbox, requestDesktopStatus, requestDesktopStop } from './asst-computer.js';
import {
  applyLimit, applyLimitPacket, applyUsagePacket, usagePacketValid, BRAIN_PROVIDERS, brainLabel, createRenameWriter, createTabState, DEFAULT_ROUTE_MODE, deserializeTabState, fmtCost, fmtRunLine, limitExpiresIn, limitNoticeText, modelShortName,
  brainModePatch, isBrainProvider, normalizeBrain, normalizeComputerMode, permissionModeLabel, normalizeRouteMode, normalizeTestDensity, projectLabel, providerMeta, providerShortLabel, readStoredBrain, runFromPayload,
  serializeTabState, sessionStatus, slashBrainEffort, tabStorageKey, userSessionTitle, conversationCanWait,
} from './asst-state.js';
import { idleQueue } from '../idle-queue.js';
import { correctChatSummary, getChatSummary, listAssistantBackgroundTasks, readAssistantBackgroundOutput, stopAssistantBackgroundTask } from './asst-api.js';
import { watchTranscriptRows } from '../transcript-rows.js';
import { createMarkSettle } from './asst-motion-gate.js';
import {
  closeAssistantSession, dispatchAssistantRun, escalateAssistantRun, focusAssistantRun, getAssistantRun,
  fetchManageCatalog, getAssistantRunResult, getAssistantSession, getAssistantSessionUsage, getRouting, killAllAssistantRuns, removeAssistantRun, clearFinishedAssistantRuns,
  listAssistantSessions, patchAssistantSession, patchHiddenModels, setAdminSandbox, stopAssistantRun, uploadAssistantAttachment, readAssistantShellOutput,
  answerRouteChange, getWorkerGuard, setWorkerGuard,
} from './asst-api.js';

const ICON_SESSIONS = '<svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h12"/></svg>';
const ICON_AGENTS = '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 19a6 6 0 0 1 12 0M14.5 19a4.5 4.5 0 0 1 7-3.7"/></svg>';
const ICON_NEW = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_COG = '<svg viewBox="0 0 24 24"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_ROUTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h13l-3-3M20 17H7l3 3"/></svg>';
const ICON_COMPUTER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6M18.5 6l-.8 13a2 2 0 0 1-2 1.9H8.3a2 2 0 0 1-2-1.9L5.5 6M10 11v6M14 11v6"/></svg>';
const REPLAY_WAIT_MS = 1500; // a replay that stops short of its count is drawn after this long

// Steer's controller and its POST (asst-steer.js) load in an idle moment after the page is shown or at the first
// steer, whichever comes first (lazy-module.js), so the page does not wait for them at boot; what the panel draws
// with from the first frame is in asst-state.js. A browser keeps a failed module address failed for the life of the
// page (a server restart can refuse the idle load), so a later attempt asks under a new address.
let steerAttempts = 0;
const steerModule = createLazyModule(() => {
  const attempt = steerAttempts++;
  return attempt ? import(`./asst-steer.js?retry=${attempt}`) : import('./asst-steer.js');
}, { name: 'Assistant steer' });
if (typeof document !== 'undefined') registerLaunchPrefetch('assistant-steer', () => steerModule.load(), { order: 17 });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function esc(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function tt(key, fallback, params) {
  const v = t(key, params);
  if (v && v !== key && typeof v === 'string') return v;
  return params ? String(fallback).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? params[k] : `{${k}}`)) : fallback;
}

function num(value) {
  const n = Number(value);
  return value != null && value !== '' && Number.isFinite(n) ? n : null;
}

function relativeTime(value) {
  const ms = new Date(value || 0).getTime();
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return tt('assistant.time.justNow', 'just now');
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

// Renames on their way to a session record. One writer for the page, not one per tab: a write
// outlives the tab that asked for it, and every Sessions menu waits for all of them.
const renames = createRenameWriter({ patch: patchAssistantSession });

function clipCopy(text) {
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {});
}

/**
 * mountAssistant(viewport, { sessionId, brain, host, session })
 * host: { id: 'terminal'|'sidepanel', notifySource: 'cli'|'panel',
 *         setLabel(text), setName?(text, renamed) (a rename that was not saved: the tab's name and its
 *         renamed flag go back, saved label included), setStatus('idle'|'working'|'action'|'done'), setBrain(brain),
 *         isVisible() → bool, toolbarSlot?: Element (where the toolbar goes; default the root),
 *         takeHeroOrigin?() → DOMRect | null (a character the host showed while starting: the empty state's flies in from it) }
 * The hooks may fire during mount, before this returns.
 * The tab label is always "SynaBun"; a user rename arrives via controller.setTitle
 * and is written to the session record (saveRename), where every session list reads it.
 */
export function mountAssistant(viewport, { sessionId, brain, host = {}, session = null } = {}) {
  injectAssistantStyles();
  const saved = deserializeTabState(storage.getItem(tabStorageKey(sessionId)));
  let greetingId = null; // the greeting this conversation opened with, until its first prompt carries it
  const defaultTitle = tt('assistant.defaultTitle', 'SynaBun');
  const st = createTabState(sessionId, brain || session?.brain || saved?.brain || readStoredBrain(storage), {
    title: defaultTitle,
    // The agents tray starts collapsed; it only expands on request.
    dockOpen: saved ? saved.dockOpen : storage.getItem(KEYS.ASSISTANT_DOCK_OPEN) === '1',
    dockShowAll: saved ? saved.dockShowAll : storage.getItem(KEYS.ASSISTANT_DOCK_SHOW_ALL) === '1',
    draft: saved?.draft || '',
    costUsd: Number(session?.costUsd) || saved?.costUsd || 0,
    providerSessionId: session?.providerSessionId || null,
    routeMode: saved?.routeMode ?? null,
    computerUse: saved?.computerUse ?? null,
    testDensity: saved?.testDensity ?? null,
    agentDensity: saved?.agentDensity ?? null, // agents-p4
    usageView: saved?.usageView || null,
  });
  Object.assign(st, {
    status: 'idle',                                // the brain's own: its turn, its cards (setStatus)
    workers: { working: 0, waiting: 0 },           // its dispatched agents, from the agents tray (sessionStatus)
    shownStatus: 'idle',                           // what the host shows: both together (pushStatus)
    dispatchUsd: 0,
    serverCost: false,
    engine: '',
    sdkVersion: '',
    routing: null,                                 // server view { mode, effectiveMode, defaultMode, askBelow }
    features: { routing: null, computer: null, testDensity: null, rename: null, adminSandbox: null },   // null = unknown yet
    testDensityEffective: null,                    // server view: the level in effect
    agentDensityEffective: null,                   // agents-p4: server view: the Agent density in effect
    adminSandbox: null,                            // server view: the global Admin sandbox setting (every agent)
    brainCapabilities: null,
    computerEffective: st.computerUse === true,
    desktopSupported: null,
    setupInfo: null,
    desktopActive: false,
    desktopProbe: false,
    routingProbe: false,
    sessionTitle: String(session?.title || ''),  // the server's name (the user's rename, else the first prompt): history + notifications
    // Whether this session holds a chat (a prompt was sent): until then the server keeps it as a draft,
    // New reuses it, and leaving it for another session closes it (nothing of it is stored).
    chatStarted: !!session?.chatStartedAt || Number(session?.turns) > 0,
  });
  let recordName = userSessionTitle(session); // the name the session record holds as the user's ('' = never renamed)
  const controls = new Map(); // requestId → { card, origin, kind }
  // Cards answered here (requestId → card): one the server closed before the answer
  // arrived (control_cancelled after it) says so instead of keeping "Allowed".
  const answeredCards = new Map();
  const routeCards = new Map(); // routeId → route card entry
  const routeReplay = createRouteReplayGuard(); // late control replays must not reopen an answered card
  const clarifyCards = new Set(); // requestIds of clarify cards shown here (the card records their outcome)
  // Prompts this panel sent (request_id → { payload, row }): one the server refuses comes back to the composer.
  const sentQueries = new Map();
  const pendingUiActions = new Map();
  let followupActions = null; // negotiated by this socket on attach
  let querySeq = 0;
  // A reattach's buffered replay: the packets that went out while this panel was away. They are
  // collected (reattach_result says how many), filtered against what is on screen (renderer.planReplay:
  // the journal snapshot drew most of them) and drawn like the journal; the reattach_result, not a
  // replayed `done`, `aborted` or `turn_started`, says whether a turn runs now.
  let replay = null; // { left, packets, timer }
  let replaying = false;
  const unsubs = [];
  let destroyed = false;
  let brainChange = null;
  let confirmedBrain = st.brain;
  let persistTimer = null;
  let helpModal = null;
  let director = null; // the mascot on screen (asst-mascot.js), made once the renderer and the composer exist

  // ── DOM ──
  const root = el('div', 'asst-root');
  root.dataset.status = 'idle';
  root.innerHTML = `
    <div class="asst-bar" role="toolbar" aria-label="${esc(tt('assistant.toolbar.label', 'Assistant controls'))}">
      <div class="asst-bar-left">
        <div class="asst-bar-group" data-group="route"></div>
        <div class="asst-bar-group" data-group="context"></div>
        <div class="asst-bar-group" data-group="computer"></div>
      </div>
      <div class="asst-bar-right">
        <button type="button" class="asst-iconbtn asst-act-bgtasks" hidden aria-pressed="false" data-tooltip="${esc(tt('bgTasks.toggle', 'Background tasks'))}" aria-label="${esc(tt('bgTasks.toggle', 'Background tasks'))}"><svg viewBox="0 0 24 24"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg></button>
        <button type="button" class="asst-iconbtn asst-act-agents" hidden aria-pressed="false" data-tooltip="${esc(tt('assistant.topbar.agents', 'Dispatched agents'))}" aria-label="${esc(tt('assistant.topbar.agents', 'Dispatched agents'))}">${ICON_AGENTS}<span class="asst-count">0</span></button>
        <button type="button" class="asst-cost" hidden aria-label="${esc(tt('assistant.budget.title', 'Budget'))}"></button>
        <button type="button" class="asst-iconbtn asst-act-sessions" data-tooltip="${esc(tt('assistant.topbar.sessions', 'Sessions'))}" aria-label="${esc(tt('assistant.topbar.sessions', 'Sessions'))}" aria-haspopup="menu" aria-expanded="false">${ICON_SESSIONS}</button>
        <button type="button" class="asst-iconbtn asst-act-new" data-tooltip="${esc(tt('assistant.topbar.new', 'New assistant session'))}" aria-label="${esc(tt('assistant.topbar.new', 'New assistant session'))}">${ICON_NEW}</button>
        <button type="button" class="asst-iconbtn asst-act-more" data-tooltip="${esc(tt('assistant.toolbar.more', 'More options'))}" aria-label="${esc(tt('assistant.toolbar.more', 'More options'))}" aria-haspopup="menu" aria-expanded="false">${ICON_COG}</button>
      </div>
    </div>
    <div class="asst-banners" aria-live="polite"></div>
    <div class="asst-transcript" role="log" aria-live="off" tabindex="0" aria-label="${esc(tt('assistant.transcript', 'Conversation'))}"></div>
    <div class="asst-announce" role="status" aria-live="polite" aria-atomic="true"></div>
    <div class="asst-bottom">
      <div class="asst-computer-host"></div>
      <div class="asst-dock-host"></div>
      <div class="asst-usage-host" hidden></div>
      <div class="asst-composer-host"></div>
    </div>
  `;
  viewport.appendChild(root);

  const barEl = root.querySelector('.asst-bar');
  const barGroups = Object.fromEntries([...barEl.querySelectorAll('.asst-bar-group')].map((g) => [g.dataset.group, g]));
  // A group none of whose controls shows is hidden through data-empty (shown-children.js), never a :has().
  const barEmpty = watchEmpty(barEl, '.asst-bar-group');
  const costEl = root.querySelector('.asst-cost');
  const bannersEl = root.querySelector('.asst-banners');
  const transcriptEl = root.querySelector('.asst-transcript');
  const announcer = root.querySelector('.asst-announce');
  const agentsBtn = root.querySelector('.asst-act-agents');
  const agentsCount = agentsBtn.querySelector('.asst-count');
  const bgBtn = root.querySelector('.asst-act-bgtasks');
  const sessionsBtn = root.querySelector('.asst-act-sessions');
  const newBtn = root.querySelector('.asst-act-new');
  const moreBtn = root.querySelector('.asst-act-more');
  // Every bar element is held above: from here on the bar may live outside the root.
  if (host.toolbarSlot) host.toolbarSlot.appendChild(barEl);

  // ── Background tasks (public/shared/bg-tasks/): the Claude brain's background shells and watches ──
  // The view takes the transcript's place in the panel; the bar's toggle and the host's pill carry "⟳ N".
  // Its modules load on first use, for a Claude brain only: never before the page is shown
  // (tests/boot-critical-path.test.mjs). Events that arrive while they load wait in order.
  let bg = null;
  let bgLoad = null;
  let bgPending = [];
  let bgScroll = 0;
  let paintBadge = null;
  const bgClaude = () => (st.brain?.provider || 'claude-code') === 'claude-code';
  function ensureBg() {
    if (bg || destroyed) return Promise.resolve(bg);
    bgLoad ||= Promise.all([import('../bg-tasks/bg-tasks-panel.js'), import('../bg-tasks/bg-tasks-claude.js'), import('../bg-tasks/bg-tasks-view.js'), import('../cp/cp-bg-tasks.js')])
      .then(([panelMod, claudeMod, viewMod, cpMod]) => {
        if (destroyed) return null;
        paintBadge = viewMod.paintBgBadge;
        bg = panelMod.createBgTasksPanel({
          key: `assistant:${sessionId}`,
          factsOf: (ev) => (bgClaude() ? claudeMod.claudeFactsFromEvent(ev) : []),
          liveFactOf: (tasks) => claudeMod.claudeLiveFact(tasks),
          storage,
          t,
          overlay: false,
          api: {
            list: () => listAssistantBackgroundTasks(sessionId),
            output: ({ taskId, cursor, tail, limit }) => readAssistantBackgroundOutput(sessionId, { taskId, cursor, tail, limit }),
            stop: (taskId) => stopAssistantBackgroundTask(sessionId, taskId),
          },
          onChange: () => paintBgButton(),
          onShownChange: (shown) => {
            // In place of the transcript: the transcript keeps its place for when the view closes.
            if (shown) { bgScroll = transcriptEl.scrollTop; transcriptEl.hidden = true; }
            else { transcriptEl.hidden = false; transcriptEl.scrollTop = bgScroll; }
            paintBgButton();
          },
        });
        cpMod.wireNoticeCardClicks(transcriptEl, (taskId) => openBg(taskId));
        const pending = bgPending;
        bgPending = [];
        for (const ev of pending) feedBg(ev);
        return bg;
      })
      .catch(() => { bgLoad = null; return null; });
    return bgLoad;
  }
  /** One live event of the brain: its facts, and a task's report as a card. */
  function feedBg(ev) {
    if (!bg) { if (bgPending.length < 500) bgPending.push(ev); ensureBg(); return; }
    let cards = [];
    try { cards = bg.onEvent(ev); } catch { cards = []; }
    for (const { view } of cards) if (view) renderer.appendNode(bg.card(view));
  }
  const bgRelevant = (ev) => ev.type === 'assistant' || ev.type === 'user'
    || (ev.type === 'system' && (String(ev.subtype || '').startsWith('task_') || ev.subtype === 'background_tasks_changed'));
  function rebuildBg() { if (bgClaude()) ensureBg().then((b) => b?.rebuild()).catch(() => {}); }
  function paintBgButton() {
    if (destroyed || !bg) return;
    const counts = bg.counts();
    const open = bg.isShown();
    bgBtn.hidden = !counts.total && !open;
    bgBtn.classList.toggle('active', open);
    bgBtn.setAttribute('aria-pressed', String(open));
    paintBadge?.(bgBtn, counts.running, { t, corner: true, onClick: () => toggleBg() });
    try { host.setBackgroundTasks?.(counts.running, () => openBg()); } catch { /* an older host */ }
  }
  function openBg(taskId = null) {
    if (!bg) return;
    bg.show(root, taskId);
    // Right where the transcript is (the host appends it last).
    const view = root.querySelector(':scope > .sbt-view');
    if (view && view.previousElementSibling !== transcriptEl) transcriptEl.after(view);
  }
  function toggleBg() { if (!bg) return; if (bg.isShown()) bg.hide(); else openBg(); }
  bgBtn.addEventListener('click', () => toggleBg());

  // ── Helpers ──
  // A worker-only provider provider-icons.js does not know yet keeps its own name (asst-state.js providerMeta).
  const providerIcon = (p) => providerMeta(p).icon;
  const providerColor = (p) => providerMeta(p).color;
  const visible = () => { try { return host.isVisible ? !!host.isVisible() : true; } catch { return true; } };

  // ── Just-in-time tips (../tour/tour-tips.js): once each, ever; never in a replay or while the tour runs ──
  function tip(id, targetOf) {
    if (destroyed || replaying || !visible() || guestBlocked() || tipsSeen(storage).has(id)) return;
    requestAnimationFrame(() => {
      if (destroyed) return;
      let target = null;
      try { target = targetOf(); } catch { target = null; }
      if (!target?.isConnected) return;
      import('../tour/tour-tips.js')
        .then(async ({ ensureTourStyles, showTip }) => {
          await ensureTourStyles();
          if (!destroyed && target.isConnected) showTip(id, { storage, tr: (key) => t(key), root, target, renderer, reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches });
        })
        .catch(() => { /* a tip is never worth an error */ });
    });
  }
  const hostId = host.id || null; // routing only (assistant:new / resume / focused) — never a feature switch

  function persist() {
    if (destroyed) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        storage.setItem(tabStorageKey(sessionId), JSON.stringify(serializeTabState(st)));
        storage.setItem(KEYS.ASSISTANT_BRAIN, JSON.stringify(st.brain));
        storage.setItem(KEYS.ASSISTANT_DOCK_OPEN, st.dockOpen ? '1' : '0');
        storage.setItem(KEYS.ASSISTANT_DOCK_SHOW_ALL, st.dockShowAll ? '1' : '0');
      } catch { /* storage unavailable */ }
    }, 300);
  }

  /** The tab's name: "SynaBun", or what the user renamed it to (controller.setTitle). */
  function setTitle(text) {
    const next = String(text || '').trim();
    if (!next) return;
    st.title = next;
    syncTabLabel();
    persist();
  }

  /** Push the name to the tab; the host ignores it for renamed tabs and unchanged labels. */
  function syncTabLabel() {
    try { host.setLabel?.(st.title); } catch { /* ignore */ }
  }

  /** What the session record says about its name (a session view: the rename's answer, a broadcast, an attach). */
  function applyRecordName(meta) {
    if (!meta || typeof meta !== 'object' || !meta.title || (meta.id && meta.id !== sessionId)) return;
    st.sessionTitle = String(meta.title);
    recordName = userSessionTitle(meta);
  }

  /**
   * A rename names the session, not this tab: it goes to the session record, which the Sessions
   * menu and every other list read, through the page's one writer (`renames`). A host also calls
   * setTitle when it mounts a renamed tab (`restored`): the name the record already holds is not
   * written again, one it lacks (a rename made before the record kept names) is, and it never
   * replaces a name on its way. "SynaBun" is no name: it is written only to take a rename back.
   * `from` is the name the tab had before: a write that fails puts it back (renameFailed).
   */
  function saveRename(from, restored = false) {
    if (destroyed || (restored && renames.pending(sessionId))) return;
    renames.save(sessionId, st.title, {
      from, recordName, recordTitle: st.sessionTitle, keepsRenames: st.features.rename === true, defaultTitle,
      onSaved: applyRecordName,
      onFailed: renameFailed,
    });
  }

  /**
   * A rename that did not reach the record: the tab goes back to the name the record answers to,
   * in the host and in the label it saved, and the transcript says so. A name with nothing to go
   * back to (a restored one, or the name the tab already shows) stays: the next mount sends it again.
   */
  function renameFailed({ name, back }) {
    const previous = back || defaultTitle;
    if (destroyed || previous === st.title) return;
    st.userRenamed = previous !== defaultTitle;
    st.title = previous;
    try { host.setName?.(previous, st.userRenamed); } catch { /* ignore */ }
    persist();
    renderer.appendStatus(tt('assistant.status.renameFailed', 'Could not save the name “{name}”. The session is still called “{previous}”.', { name, previous }), 'warn');
  }

  /** Notifications say which conversation: the rename, else the session's first-prompt title. */
  function notifyLabel() {
    return st.userRenamed ? st.title : (st.sessionTitle || st.title);
  }

  /** Through the host's Settings source ('cli' terminal / 'panel' sidepanel); a click routes to assistant:show. */
  function notifyUser(type) {
    notify(host.notifySource || 'cli', type, notifyLabel(), { sessionId, provider: 'assistant', panel: 'assistant' });
  }

  /** root[data-status] (the session's status, sessionStatus) and data-computer drive status styling (the live dot, the Computer switch). */
  function renderStatus() {
    root.dataset.status = st.shownStatus || 'idle';
    if (st.desktopActive) root.dataset.computer = 'active';
    else delete root.dataset.computer;
  }

  /** The brain's own status: its turn ('working', 'done', 'idle') and its cards ('action'). */
  function setStatus(status) {
    st.status = status || 'idle';
    pushStatus(true);
    syncBlocked();
  }

  /**
   * What the host shows (tray pill, header, terminal badge) is the session's status: the brain's own and
   * its dispatched agents' together (asst-state.js sessionStatus), so the gold stays while a worker works
   * after the turn that dispatched it ended, and a worker that waits on you makes the session need you.
   * The brain's own changes always reach the host; a change of the agents' counts only when the status moved.
   */
  function pushStatus(always = false) {
    if (destroyed) return;
    const next = sessionStatus(st.status, st.workers);
    if (!always && next === st.shownStatus) return;
    st.shownStatus = next;
    renderStatus();
    try { host.setStatus?.(next); } catch { /* ignore */ }
  }

  /**
   * The newest card waiting on the user (permission, question, plan, clarify, route): the mascot's eyes
   * go to it, and the rack whose call it holds says "Waiting for you" (clock stopped, no gold).
   */
  function syncBlocked() {
    if (!director) return; // mounting: the renderer and the director come first
    let card = null;
    let own = null; // the newest card of this session's own brain (a worker's relayed card holds no call here)
    for (const entry of controls.values()) {
      if (!entry.card?.el?.isConnected) continue;
      card = entry.card.el;
      if (!entry.origin?.runId) own = entry;
    }
    renderer.setWaiting(!!own, own?.toolUseId || null);
    director.setBlocked(card ? () => card.getBoundingClientRect() : null);
  }

  /** The call a control card holds, when its packet names it (Claude tool_use_id, Codex item, OpenCode call). */
  function controlToolUseId(normalized) {
    const req = normalized?.raw?.request || normalized?.raw || {};
    const native = req.brain_native || {};
    const id = req.tool_use_id ?? req.toolUseId ?? req.toolUseID ?? req.callID ?? native.toolCallId ?? native.params?.itemId ?? req.input?.tool_use_id ?? null;
    return id != null && id !== '' ? String(id) : null;
  }

  let announceTimer = 0;
  /** One polite line for screen readers (the transcript itself is not a live region). */
  function announce(text) {
    const line = String(text || '').replace(/\s+/g, ' ').trim();
    if (!line) return;
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announceTimer = setTimeout(() => { if (!destroyed) announcer.textContent = line.length > 220 ? `${line.slice(0, 219).replace(/\s+\S*$/, '')}…` : line; }, 60);
  }

  function totalCost() {
    return (Number(st.costUsd) || 0) + (Number(st.dispatchUsd) || 0);
  }

  function renderCost() {
    // The confirmed SessionBudget includes both brain and worker spend.
    const budget = st.budget && Number.isFinite(Number(st.budget.spentUsd)) ? st.budget : null;
    const total = budget ? Number(budget.spentUsd) : totalCost();
    costEl.textContent = budget ? budgetSpendText(budget, { t }) : fmtCost(total);
    costEl.hidden = !budget && !(total > 0);
    const tone = budgetTone(budget);
    if (tone && tone !== 'ok') costEl.dataset.tone = tone;
    else delete costEl.dataset.tone;
    const tip = budget
      ? budgetChipText(budget, { t, brainMetered: st.brainMetered !== false })
      : Number(st.dispatchUsd) > 0
        ? tt('assistant.topbar.costSplit', 'Session {session} · agents {agents}', { session: fmtCost(st.costUsd || 0), agents: fmtCost(st.dispatchUsd) })
        : tt('assistant.topbar.cost', 'Session cost');
    costEl.setAttribute('data-tooltip', tip);
    costEl.setAttribute('aria-label', `${tt('assistant.budget.title', 'Budget')}: ${tip}`);
  }

  function brainModelLabel() {
    return st.brainCapabilities?.label || picker?.modelLabel?.() || modelShortName(st.brain.model) || providerShortLabel(st.brain.provider);
  }

  function setRunning(running, { label } = {}) {
    const was = st.running;
    st.running = !!running;
    if (st.running) st.turnStartedAt = st.turnStartedAt || Date.now();
    else st.turnStartedAt = 0;
    composer.setRunning(st.running);
    if (st.running) { renderer.showWorking(label); setStatus('working'); if (!was) director?.turnStarted(); }
    else { renderer.hideWorking(); }
  }

  function banner(id, text, { tone = '', action = null } = {}) {
    let node = bannersEl.querySelector(`[data-banner="${id}"]`);
    if (!text) { node?.remove(); return; }
    if (!node) { node = el('div', 'asst-banner'); node.dataset.banner = id; bannersEl.appendChild(node); }
    node.className = `asst-banner${tone ? ` ${tone}` : ''}`;
    node.innerHTML = `<span class="asst-banner-text">${esc(text)}</span>`;
    if (action) {
      const btn = el('button', 'asst-btn asst-btn-secondary', action.label);
      btn.type = 'button';
      btn.addEventListener('click', () => action.onClick?.());
      node.appendChild(btn);
    }
  }

  function toast(text) {
    if (!text) return;
    renderer.appendStatus(text, 'info');
  }

  function guestBlocked() {
    return isGuest() && !hasPermission('terminal');
  }

  function computerAvailable() {
    return st.features.computer === true && st.desktopSupported !== false;
  }

  function routingAvailable() {
    return st.features.routing === true;
  }

  // ── File links ──
  // A link to a file the code editor can open opens it there (shared with the other panels): one listener
  // for the transcript, whatever drew the message. A relative path is a path in the brain's project.
  wireFileLinks(transcriptEl, {
    cwd: () => st.brain?.project || '',
    textLinks: 'a.file-link',
    // A path the editor does not open keeps what a click on it did: it is copied.
    copyPath: (link) => {
      clipCopy((link.textContent || '').replace(/:\d+$/, ''));
      link.style.opacity = '0.5';
      setTimeout(() => { link.style.opacity = ''; }, 300);
    },
  });

  // ── Renderer ──
  let emptyBudgetChip = null;
  const budgetController = createBudgetController({ t, sessionId, onSaved: (data) => {
    if (destroyed) return;
    if (data?.session) st.budget = data.session;
    renderCost();
  } });
  // Rows far from the screen are skipped by the engine, at their exact size (transcript-rows.js). Left
  // alone whatever their place: a row that is being written, a rack that still works, the open cards at the
  // bottom, the "Working…" row, the empty state and the limit dock (it sticks to the transcript's edge).
  // Nor a row a holder's off-screen mark just changed under (a run card, a rack, a route line:
  // asst-motion-gate.js). Chromium styles nothing inside a row it skips, so a mark written after its row was
  // made far paused no loop under it: the row stays plain until the mark has been styled, then goes far.
  // Nor a rack whose stage is folding (`is-folding`, asst-render.js): a row skipped then would keep the height
  // it had as it was skipped, the stage's or a half-folded one. The renderer says when the fold was measured.
  const markSettle = createMarkSettle({ reconsider: (row) => rowWatcher.reconsider(row) });
  const transcriptRowOf = (el) => {
    let node = el;
    while (node && node.parentNode !== transcriptEl) node = node.parentNode;
    return node || null;
  };
  const rowWatcher = watchTranscriptRows(transcriptEl, {
    skip: (row) => {
      if (markSettle.holds(row)) return true;
      const c = row.classList;
      return c.contains('streaming') || c.contains('asst-ask-tail') || c.contains('asst-limit-dock')
        || c.contains('asst-working') || c.contains('asst-empty')
        || (c.contains('asst-rack') && (row.dataset.state !== 'settled' || c.contains('is-folding')));
    },
  });
  // The shell commands of an OpenCode brain: what they are comes over the socket, what they print is read in
  // pages only while a block shows it (asst-shell-logic.js). Display data, in this tab only. Its modules load with
  // the first command, so a tab of another brain, and the app's first paint, never pay for them.
  let shellTracker = null;
  let shellParts = null;     // { logic, block } once loaded
  let shellLoading = null;
  let shellsListed = false;  // this server tells commands (it sends the list on every attach)
  let shellPackets = [];
  function applyShellPacket(packet) {
    if (packet.type === 'assistant:shell') shellTracker.apply(packet.shell);
    else shellTracker.applyList(packet.shells);
  }
  function receiveShellPacket(packet) {
    shellsListed = true;
    if (shellTracker) { applyShellPacket(packet); return; }
    if (packet.type === 'assistant:shells' && !packet.shells?.length && !shellLoading) return;
    shellPackets.push(packet);
    shellLoading ||= Promise.all([import('./asst-shell-logic.js'), import('./asst-shell.js')]).then(([logic, block]) => {
      if (destroyed) return;
      shellParts = { logic, block };
      shellTracker = logic.createShellTracker({ read: (args) => readAssistantShellOutput(sessionId, args) });
      shellTracker.onChange((shell) => renderer.noteShell(shell));
      const waiting = shellPackets;
      shellPackets = [];
      for (const held of waiting) applyShellPacket(held);
    }).catch((error) => { shellLoading = null; shellPackets = []; console.warn('[assistant] the terminal block did not load', error); });
  }
  const renderer = createRenderer(transcriptEl, {
    t,
    // A steer read from the journal: "Interrupted.", the break and the notice, as the live view drew them.
    onSteerEntry: (steer) => steerEntry(steer),
    shells: {
      forCall: (id) => shellTracker?.forCall(id) || null,
      view: (id) => shellTracker?.view(id) || null,
      label: (shell) => shellParts?.logic.shellStateLabel(shell, tt) || '',
      failedLate: (shell) => !!shellParts?.logic.shellFailedLate(shell),
      supported: () => shellsListed,
      terminal: (id, callbacks) => shellParts.block.mountShellTerminal(shellTracker, id, { t: tt, ...callbacks }),
    },
    providerIcon,
    providerColor,
    copy: clipCopy,
    onFocusRun: (runId) => focusRun(runId),
    onStopRun: (runId) => stopRun(runId),
    onReadRun: (runId) => readRun(runId),
    onEscalateRun: (runId, target) => escalateRun(runId, target),
    // Steer (asst-steer.js): the card's one-line input, or the composer's target chip.
    onSteerRun: (runId, text) => steerRunFromCard(runId, text),
    onSteerRunInComposer: (runId, text) => steerTargetFromCard(runId, text),
    locale: () => getLocale(),
    // The chat's summary, read and corrected from its "Continued from a summary" line (asst-summary.js).
    summary: { read: () => getChatSummary(sessionId), save: (text, revision) => correctChatSummary(sessionId, text, revision) },
    onMemoryClick: (id) => { if (id) emit('memory:open', { id }); },
    onMotionMark: (el) => { markSettle.hold(transcriptRowOf(el)); },
    onRackFolded: (row) => { rowWatcher.reconsider(row); },
    // The greeting this conversation opens with (lib/greeting/ decides whether there is one): its id
    // goes back with the first prompt, so the brain is told once what was said.
    greeting: (slot) => (guestBlocked() ? null : mountGreeting(slot, {
      surface: 'assistant', session: sessionId, cwd: st.brain?.project || null, t,
      onOpenMemory: (id) => { if (id) emit('memory:open', { id }); },
    }).then((greeting) => { greetingId = greeting?.id || null; return greeting; })),
    brainLabel: () => brainModelLabel(),
    onChangeRoutes: () => openRoutes(),
    onRouteEvent: (ev) => handleRouteCardEvent(ev),
    emptySuggestions: () => emptySuggestions(),
    // "Choose a project" in the empty state is the toolbar's Working project field (asst-brain-picker.js).
    mountEmptyProject: (slot) => picker.mountEmptyProject(slot),
    mountEmptyBudget: (slot) => {
      emptyBudgetChip?.destroy();
      emptyBudgetChip = mountBudgetChip(slot, budgetController, { t, mascot: () => director });
      return emptyBudgetChip.el;
    },
    unmountEmptyControls: () => {
      picker.mountEmptyProject(null);
      emptyBudgetChip?.destroy();
      emptyBudgetChip = null;
    },
    // The first-visit row asks for the Workspace tour on this panel (ui-tutorial.js); the others fill the composer.
    onSuggestion: (template, s) => {
      if (s?.action === 'tour') { emit('tour:open', { host: controller.tourHost(), from: 'starter' }); return; }
      composer.fillTemplate(template);
    },
    // Stamped cards wait for the socket's acceptance. Older cards use their plain send text.
    onFollowup: (text, meta, card) => {
      if (!meta.surfaceId || followupActions === false) { submit(clickPayload(text)); return; }
      if (followupActions === null) { card.retry(tt('assistant.banner.reconnecting', 'Reconnecting to the assistant…')); return false; }
      const surfaceId = meta.surfaceId;
      const action = { ...meta.action, surfaceId, timestamp: new Date().toISOString() };
      return sendUiAction(card, { surfaceId, action, displayText: text });
    },
    onUiError: (surfaceId, error) => {
      if (!guestBlocked()) sock.send({ type: 'ui_error', surfaceId, error: { version: '1.0', error } });
    },
    onUiSubmit: (card, { action, values }) => sendUiAction(card, { surfaceId: card.surfaceId, action, values }),
    onFollowupOther: () => composer.focus(),
    onLimitRetry: (text) => { submit(clickPayload(text)); },
    onSwitchProvider: (anchor, meta) => continueOnAnotherProvider(anchor, meta),
    limitInfo: () => st.limit,
    // The limit card's × hides that limit's countdown for this conversation, across reloads (storage.js).
    limitScope: () => st.sessionId || sessionId || '',
    limitDismissals: createLimitDismissals({ storage }),
    brainProvider: () => st.brain.provider,
    heroOrigin: () => { try { return host.takeHeroOrigin?.() || null; } catch { return null; } },
    onMascotChange: () => director?.retarget(),
    onInit: (ev) => {
      if (ev.session_id) st.providerSessionId = ev.session_id;
      if (ev.model && !st.brain.model) { st.brain = { ...st.brain, model: ev.model }; picker.render(); }
      if (ev.permissionMode) { const patch = brainModePatch(st.brain, ev.permissionMode); if (Object.entries(patch).some(([k, v]) => st.brain[k] !== v)) { st.brain = { ...st.brain, ...patch }; picker.render(); } }
    },
    onResult: (ev) => {
      // A replayed result belongs to a turn the reattach_result already accounted for.
      if (replaying) return;
      // The runtime's assistant:cost packet is authoritative; this only covers older servers.
      if (!st.serverCost && Number.isFinite(Number(ev.total_cost_usd))) { st.costUsd = (Number(st.costUsd) || 0) + Number(ev.total_cost_usd); renderCost(); persist(); }
      if (ev.session_id) st.providerSessionId = ev.session_id;
      finishTurn({ aborted: false });
    },
    onStatus: (status) => { if (st.running) renderer.showWorking(status === 'compacting' ? tt('assistant.compacting', 'compacting…') : undefined); },
    // An older server forwards the provider's limit report with every response: same notice, same upsert.
    onLimit: (info) => { if (applyLimit(st, info)) renderLimit(); },
    onModeChanged: (mode, planMode) => {
      // 'plan' is the plan flag; leaving it (a Claude plan approved) keeps the approval mode.
      const patch = brainModePatch(st.brain, mode, planMode);
      if (!Object.entries(patch).some(([k, v]) => st.brain[k] !== v)) return;
      st.brain = { ...st.brain, ...patch };
      picker.render();
      renderer.appendStatus(tt('assistant.status.mode', 'Permission mode: {mode}', { mode: permissionModeLabel(st.brain, (id, fallback) => tt(`assistant.brain.modes.${id}`, fallback)) }));
      persist();
    },
  });

  /** What a click sends: the text alone, shaped like a typed message with nothing attached. */
  function clickPayload(text) {
    return { text: String(text ?? ''), images: [], files: [], uploads: [], memories: [] };
  }

  function emptySuggestions() {
    const project = projectLabel(st.brain.project, cachedProjects()) || tt('assistant.empty.thisProject', 'this project');
    const list = [];
    // Until the Workspace tour is completed or skipped, its starter comes first. It never opens by itself.
    if (tourOffered(storage) && !guestBlocked()) list.push({ id: 'tour', action: 'tour', kind: 'ask', label: tt('tour.starter', 'Show me the workspace'), meta: tt('tour.starterTime', '2 min') });
    if (computerAvailable()) list.push({ id: 'computer', label: tt('assistant.empty.suggestComputer', 'Use my Mac to…'), template: tt('assistant.empty.templateComputer', 'Use my Mac to {caret}') });
    list.push({ id: 'web', label: tt('assistant.empty.suggestWeb', 'Look up … on the web'), template: tt('assistant.empty.templateWeb', 'Look up {caret} on the web') });
    list.push({ id: 'shopping', label: tt('assistant.empty.suggestShopping', 'I want to buy…'), template: tt('assistant.empty.templateShopping', 'I want to buy {caret}') });
    list.push({ id: 'fix', label: tt('assistant.empty.suggestFix', 'Fix … in {project}', { project }), template: tt('assistant.empty.templateFix', 'Fix {caret} in {project}', { project }) });
    list.push({ id: 'skill', label: tt('assistant.empty.suggestSkill', 'Create Skill'), template: tt('assistant.empty.templateSkill', 'Create a skill that {caret}') });
    list.push({ id: 'schedule', label: tt('assistant.empty.suggestSchedule', 'Schedule …'), template: tt('assistant.empty.templateSchedule', 'Schedule {caret}') });
    list.push({ id: 'remember', label: tt('assistant.empty.suggestRemember', 'Remember …'), template: tt('assistant.empty.templateRemember', 'Remember {caret}') });
    return list;
  }

  // ── Composer ──
  const composer = createComposer(root.querySelector('.asst-composer-host'), {
    t,
    describeSlash: (cmd) => tt(cmd.descKey, cmd.desc),
    resolveMemory: (id) => appState.allNodes?.find(n => n.id === id) || null,
    resolveWhiteboardImage: (id) => { const wb = getWhiteboardElementById(id); return wb?.type === 'image' && wb.dataUrl ? { dataUrl: wb.dataUrl } : null; },
    onDraftChange: (text) => { st.draft = text; persist(); director?.type(!!String(text || '').trim()); renderer.setDrafting?.(!!String(text || '').trim()); },
    onFocusChange: (focused) => { if (focused) director?.touch(); else director?.stopTyping(); },
    onAbort: () => abort(),
    onToast: toast,
    onRemoveQueued: (idx) => { if (idx >= 0) { st.queue.splice(idx, 1); composer.setQueue(st.queue); } },
    onSubmit: (payload) => submit(payload),
    locale: () => getLocale(),
    // Files that do not go inline: saved on the server, the prompt carries the path.
    uploadFile: (file, opts) => uploadAssistantAttachment(file, { ...opts, sessionId }),
  });
  if (st.draft) composer.setText(st.draft);

  // ── The mascot on screen wears the panel's state (asst-mascot.js) ──
  director = createMascotDirector({
    getTarget: () => renderer.mascot(),
    caret: () => composer.caretPoint(),
    env: {
      input: (fn) => { const offPointer = onPointer(fn); const offKey = onKey(fn); return () => { offPointer(); offKey(); }; },
      lastInputAt,
    },
  });

  // ── Toolbar (flush under the tabs): brain · route · context · computer ──
  const routeChip = createRouteModeControl(barGroups.route, {
    t,
    getMode: () => routeModeView(),
    brainName: () => brainModelLabel(),
    onChange: (mode) => setRouteMode(mode),
    onOpenModels: () => openModels(),
    onOpenEditor: () => openRoutes(),
    menuPlacement: 'below',
    // Pending routes the server counts but no open card shows: one click replays them.
    getWaiting: () => Math.max(0, (Number(st.pendingRoutes) || 0) - [...routeCards.values()].filter((card) => !card.collapsed).length),
    onShowWaiting: () => sock.send({ type: 'reattach' }),
  });

  const accountHooks = () => ({ t, onChanged: () => picker.refresh(true), onSelect: (id) => applyBrain({ ...st.brain, accountId: id, accountPolicy: id === 'auto' ? 'auto' : 'manual' }, { requiresSwitch: true, field: 'account' }) });
  // The worker sandbox (Protect workers: one value for every worker; Settings has the same setting). Its module loads
  // at the first connection: nothing of it is needed before the page is shown (tests/boot-critical-path.test.mjs).
  let workerSandbox = null;
  let workerSandboxView = () => null;
  function loadWorkerSandbox() {
    if (workerSandbox) { workerSandbox.load(); return; }
    import('../worker-sandbox.js').then((m) => {
      if (destroyed || workerSandbox) return;
      workerSandbox = m.createWorkerSandbox({
        read: getWorkerGuard,
        save: setWorkerGuard,
        ask: () => m.askWorkerSandboxOff({ tr: tt }),
        onChange: () => { if (!destroyed) picker.render(); },
        onSaved: (mode) => {
          // The server tells every window; this one's Settings and other panels hear it even while the sync socket is away.
          emit('sync:agents:worker-guard-changed', { mode });
          if (!destroyed) renderer.appendStatus(m.workerSandboxStatus(mode, tt));
        },
        onError: (err) => { if (!destroyed) renderer.appendStatus(m.workerSandboxFailure(err, tt), 'error'); },
      });
      workerSandboxView = () => {
        const view = m.describeWorkerSandbox(workerSandbox.mode(), tt);
        return view && { ...view, busy: workerSandbox.busy() };
      };
      workerSandbox.load();
    }).catch(() => { /* asked again at the next connection; the switch stays hidden meanwhile */ });
  }

  // Model · effort · permission mode · account sit in the composer row next to attach; project and MCP in the toolbar.
  const picker = createBrainPicker({ brain: composer.el.querySelector('.asst-composer-brain'), context: barGroups.context }, {
    getSessionId: () => st.sessionId,
    t,
    mascot: () => director,
    getBrain: () => st.brain,
    getRunning: () => st.running,
    onChange: (next, meta) => applyBrain(next, meta),
    onAddAccount: (provider) => openAccountsManager({ provider, ...accountHooks() }).openAdd(),
    onManageAccounts: (provider) => openAccountsManager({ provider, ...accountHooks() }),
    onToast: toast,
    onManageModels: () => openModels(),
    getMenuAnchor: () => moreBtn,
    // Composer fields open upward, toolbar fields downward.
    menuPlacement: 'auto',
    // Test density sits right after the permission mode; hidden on a server that does not know it.
    getTestDensity: () => testDensityView(),
    onTestDensity: (level) => setTestDensity(level),
    // agents-p4: Agent density sits right after Test density; hidden on a server that does not know it.
    getAgentDensity: () => agentDensityView(),
    onAgentDensity: (level) => setAgentDensity(level),
    // The global Admin sandbox switch, in the permission menu; hidden on a server that does not serve it.
    getAdminSandbox: () => adminSandboxView(),
    onAdminSandbox: (enabled) => changeAdminSandbox(enabled),
    // The global worker sandbox, next to the densities; hidden while this panel does not know its state.
    getWorkerSandbox: () => workerSandboxView(),
    onWorkerSandbox: () => workerSandbox?.toggle(),
    // The registered projects arrived: their labels name the project in the fields and the "Fix … in" suggestion.
    onProjects: () => { picker.render(); renderer.refreshEmpty(); },
  });

  const computerToggle = createComputerToggle(barGroups.computer, {
    t,
    onToggle: (enabled) => setComputerUse(enabled),
    onRemoteInfo: () => explainRemoteComputer(),
  });
  // The composer row's fields lead the toolbar's arrow order (model first, "⋯" last).
  const roving = createRovingToolbar(barEl, { lead: composer.el.querySelector('.asst-composer-brain') });

  // ── Computer use (setup tray + live activity) ──
  const computerPanel = createComputerPanel(root.querySelector('.asst-computer-host'), {
    t,
    sessionId,
    isEnabled: () => st.computerEffective && computerAvailable(),
    onStatus: (status, info) => {
      st.setupInfo = info;
      if (status && typeof status === 'object' && 'supported' in status) st.desktopSupported = status.supported === true;
      if (st.features.computer == null && status?.supported === true) st.features.computer = true;
      applyFeatures();
    },
    onActivity: (active) => {
      if (st.desktopActive === active) return;
      st.desktopActive = active;
      renderStatus();
      computerToggle.set({ active });
    },
    onOpenFrame: ({ src, marker, caption, returnFocus }) => openFrameLightbox({ src, marker, caption, t, returnFocus }),
  });

  // ── Agents tray ──
  const dock = createAgentsDock(root.querySelector('.asst-dock-host'), {
    t,
    sessionId,
    open: st.dockOpen,
    showAll: st.dockShowAll,
    onFocus: (runId) => focusRun(runId),
    onStop: (runId) => stopRun(runId),
    onRead: (runId) => readRun(runId),
    onEscalate: (runId, target) => escalateRun(runId, target),
    onSteer: (runId, text) => steerRunFromCard(runId, text),
    onSteerInComposer: (runId, text) => steerTargetFromCard(runId, text),
    locale: () => getLocale(),
    onStopAll: () => stopAll(),
    onRemove: (runId) => removeRun(runId),
    onClearFinished: () => clearFinished(),
    // A mini scene or a lane: that run's card in the transcript (drawn first when this window never got it).
    onReveal: (runId) => {
      if (renderer.revealRun(runId)) return;
      const run = dock.getRun(runId);
      if (run) { renderer.restoreRuns([run]); renderer.revealRun(runId); }
    },
    // Whatever told the tray (the sync bus, its fetch), the transcript's card and route line follow.
    onRunChange: (run) => renderer.syncRun(run),
    onToggle: (open) => { st.dockOpen = open; agentsBtn.setAttribute('aria-pressed', open ? 'true' : 'false'); persist(); },
    onShowAllChange: (showAll) => { st.dockShowAll = showAll; persist(); },
    onCountChange: ({ total, active, attention, working = 0, waiting = 0, visible: shown }) => {
      agentsCount.textContent = String(active || total);
      agentsCount.classList.toggle('attention', attention > 0);
      agentsBtn.hidden = !shown;
      agentsBtn.classList.toggle('attention', attention > 0);
      // Whatever told the tray (this socket, the sync bus, its fetch after a reload): the session's status follows.
      st.workers = { working, waiting };
      pushStatus();
    },
  });
  agentsBtn.setAttribute('aria-pressed', st.dockOpen ? 'true' : 'false');

  const usage = createUsageGauge(root.querySelector('.asst-usage-host'), { t, sessionId });
  // The first usage strip on screen gets its tip (once, ever).
  const usageHostEl = root.querySelector('.asst-usage-host');
  if (typeof MutationObserver === 'function' && !tipsSeen(storage).has('usage')) {
    const usageTipWatch = new MutationObserver(() => {
      if (usageHostEl.hidden) return;
      usageTipWatch.disconnect();
      tip('usage', () => usageHostEl.querySelector('.asst-usage-strip') || usageHostEl);
    });
    usageTipWatch.observe(usageHostEl, { attributes: true, attributeFilter: ['hidden'] });
    unsubs.push(() => usageTipWatch.disconnect());
  }
  if (st.usageView) { usage.apply({ type: 'assistant:usage', ...st.usageView }); usage.setConnection('reconnecting'); }
  let usageFetchSeq = 0;
  let usageSocketOpened = false;
  let usageWarned = false;
  function fetchUsage() {
    const seq = ++usageFetchSeq;
    getAssistantSessionUsage(sessionId).then((data) => {
      if (!destroyed && seq === usageFetchSeq && data?.ok) {
        if (data.budget) budgetController.receiveSession(data.budget);
        if (data.usage) applyUsage(data.usage);
      }
    }).catch(() => { /* older servers do not expose usage */ });
  }
  function applyUsage(packet) {
    if (packet?.sessionId === sessionId && !usagePacketValid(packet)) {
      if (!usageWarned) { console.warn('[assistant] invalid usage packet'); usageWarned = true; }
      return;
    }
    const was = st.usageView;
    if (!applyUsagePacket(st, packet)) return;
    if (!usage.apply(st.usageView)) { st.usageView = was; return; }
    for (const agent of st.usageView.task?.agents || []) {
      if (agent.scope !== 'run' || !agent.runId) continue;
      const tokens = agent.tokens || null;
      const fidelity = agent.fidelity || st.usageView.task.fidelity;
      dock.patchUsageRun(agent.runId, tokens, fidelity);
      renderer.patchRunUsage(agent.runId, tokens, fidelity);
      if (Number.isSafeInteger(tokens?.total)) steer.onRunTokens(agent.runId, tokens.total);
    }
    persist();
  }

  // The provider's usage limit: one line under the usage gauge, replaced in place (st.limit is
  // one notice or null). It is never a transcript row, and it goes when the provider says the
  // limit is no longer near or its reset time passes.
  const limitEl = el('div', 'asst-limit');
  limitEl.hidden = true;
  limitEl.setAttribute('role', 'status');
  limitEl.setAttribute('aria-live', 'polite');
  root.querySelector('.asst-usage-host').after(limitEl);
  let limitTimer = null;
  function renderLimit({ expired = false } = {}) {
    clearTimeout(limitTimer);
    limitTimer = null;
    const limit = st.limit;
    // The waiting card of this turn's limit error counts to the reported reset; a report the runtime cleared
    // (another provider or account) takes it away, one whose reset passed leaves it to say so.
    renderer.noteLimit(limit, { expired });
    limitEl.hidden = !limit;
    limitEl.dataset.status = limit?.status || '';
    const text = limitNoticeText(limit, tt);
    if (limitEl.textContent !== text) limitEl.textContent = text;
    const wait = limitExpiresIn(limit);
    if (wait == null) return;
    limitTimer = setTimeout(() => {
      if (destroyed) return;
      if (limitExpiresIn(st.limit) > 0) { renderLimit(); return; } // a wait longer than one timer can hold
      st.limit = null;
      renderLimit({ expired: true });
    }, Math.min(wait + 250, 2 ** 31 - 1));
  }

  function sendUiAction(card, payload) {
    if (guestBlocked()) return false;
    const requestId = `ui-${++querySeq}`;
    pendingUiActions.set(requestId, card);
    const retry = (message) => { pendingUiActions.delete(requestId); card.retry(message); };
    const send = async () => {
      while (brainChange) if (await brainChange === false) { retry(); return; }
      if (!pendingUiActions.has(requestId) || destroyed) return;
      if (!sock.send({ type: 'ui_action', request_id: requestId, ...payload, locale: getLocale() })) {
        retry(tt('assistant.banner.reconnecting', 'Reconnecting to the assistant…'));
      }
    };
    send().catch(() => retry(tt('assistant.ui.retry', 'Send again when the Assistant is ready.')));
    return 'pending';
  }

  // ── Socket ──
  const sock = createAssistantSocket(sessionId, {
    onPacket: (packet) => handlePacket(packet),
    onStatus: (status, extra) => {
      st.connected = status === 'open';
      if (!st.connected) {
        followupActions = null;
        renderer.setUiForms(null);
        for (const card of pendingUiActions.values()) card.retry();
        pendingUiActions.clear();
      }
      usage.setConnection(status);
      // Read at every (re)connection: a change made while this page was away sent it no event.
      if (status === 'open' && !isGuest()) loadWorkerSandbox();
      if (status === 'open') { if (usageSocketOpened) fetchUsage(); usageSocketOpened = true; }
      if (status === 'open') { banner('conn', ''); st.attachedElsewhere = false; banner('elsewhere', ''); director.setOffline(false); }
      else if (status === 'reconnecting') { banner('conn', tt('assistant.banner.reconnecting', 'Reconnecting to the assistant…'), { tone: 'info' }); director.setOffline(true); }
      else if (status === 'attached-elsewhere') {
        st.attachedElsewhere = true;
        banner('elsewhere', tt('assistant.banner.attachedElsewhere', 'This session is open in another window.'), {
          action: { label: tt('assistant.banner.takeOver', 'Take over'), onClick: () => { sock.takeOver(); banner('elsewhere', ''); } },
        });
      }
      if (extra?.message && status === 'attached-elsewhere') { /* message already shown by the error handler */ }
    },
  });

  // ── Packet handling ──
  /** A reattach replays `count` buffered packets next: collect them, then draw what is not on screen yet. */
  function startReplay(count, openUiSurfaceIds) {
    if (replay) flushReplay();
    if (!(count > 0)) { renderer.planReplay([]); renderer.reconcileUiForms(openUiSurfaceIds); return; } // nothing buffered: the snapshot has no replay to meet
    replay = { left: count, openUiSurfaceIds, packets: [], timer: setTimeout(() => flushReplay(), REPLAY_WAIT_MS) };
  }

  function flushReplay() {
    const batch = replay;
    replay = null;
    if (!batch || destroyed) return;
    clearTimeout(batch.timer);
    const packets = renderer.planReplay(batch.packets);
    replaying = true;
    try { for (const packet of packets) handlePacket(packet); }
    finally { replaying = false; }
    renderer.reconcileUiForms(batch.openUiSurfaceIds);
  }

  function handlePacket(packet) {
    if (destroyed || !packet?.type) return;
    // A command's state is live state, never history: it is not one of the packets a reattach counted.
    if (packet.type === 'assistant:shell' || packet.type === 'assistant:shells') {
      if (!packet.sessionId || packet.sessionId === sessionId) receiveShellPacket(packet);
      return;
    }
    if (replay && packet.type !== 'reattach_result') {
      replay.packets.push(packet);
      if ((replay.left -= 1) <= 0) flushReplay();
      return;
    }
    // Replayed history: the reattach_result already said whether a turn runs now.
    if (replaying && (packet.type === 'done' || packet.type === 'aborted' || packet.type === 'turn_started')) return;
    if (replaying && packet.type === 'error') { if (!packet.request_id) renderer.appendError(packet.message || tt('assistant.errorGeneric', 'Something went wrong')); return; }
    switch (packet.type) {
      case 'engine':
        st.engine = packet.engine || '';
        st.sdkVersion = packet.sdkVersion || '';
        return;
      case 'event':
        handleEvent(packet.event);
        return;
      case 'control_request':
        showControl(packet, null);
        return;
      case 'control_cancelled': {
        // A plan card a newer message replaced, or that timed out, reads Expired. A card answered
        // here whose request closed before the answer arrived says so too: that answer did nothing.
        const id = String(packet.request_id);
        const answered = controls.has(id) ? null : answeredCards.get(id);
        const kind = controls.get(id)?.kind || answered?.el?.dataset?.kind;
        const label = closedControlState(packet.reason, kind) === 'expired' ? tt('assistant.control.state.expired', 'Expired') : tt('assistant.control.state.cancelled', 'Cancelled');
        if (answered) { answered.expire(label); answeredCards.delete(id); return; }
        lockControl(packet.request_id, label);
        return;
      }
      case 'control_resolved':
        // Answered somewhere else (WhatsApp, another window): this card is done. A route-change card says how
        // it was answered (`outcome`), in whichever window it was.
        lockControl(packet.request_id, packet.outcome === 'approved' ? tt('assistant.routeChange.state.approved', 'Approved')
          : packet.outcome === 'declined' ? tt('assistant.routeChange.state.notNow', 'Not now')
            : resolvedLabel(packet.origin, tt('assistant.control.state.answered', 'Answered')));
        return;
      case 'assistant:ui_settled': {
        if (packet.state === 'stale') {
          for (const [id, card] of pendingUiActions) if (card.surfaceId === packet.surfaceId) pendingUiActions.delete(id);
          renderer.handleEvent(packet);
          return;
        }
        const action = packet.action;
        if (packet.state !== 'answered' || packet.surfaceId !== action?.surfaceId) return;
        for (const [id, card] of pendingUiActions) if (card.surfaceId === action.surfaceId) pendingUiActions.delete(id);
        const accepted = renderer.settleUiAction(action);
        if (accepted && !replaying) { st.chatStarted = true; setRunning(true); }
        return;
      }
      case 'reattach_result':
        if (packet.lastUiAction) renderer.settleUiAction(packet.lastUiAction);
        rebuildBg();
        // Whether a turn runs now: a route the journal left open is that turn's, or nobody's.
        renderer.reattached(!!(packet.ok && packet.running));
        if (packet.ok) {
          if (packet.sessionId) st.providerSessionId = packet.sessionId;
          if (packet.resynced) rehydrate({ force: true, openUiSurfaceIds: packet.openUiSurfaceIds });
          if (packet.running) setRunning(true);
          else if (st.running) finishTurn({ aborted: false, silent: true });
          startReplay(Number(packet.replayed) || 0, packet.openUiSurfaceIds);
        } else if (st.running) {
          finishTurn({ aborted: false, silent: true });
        }
        return;
      case 'rewind_result':
        renderer.appendStatus(packet.ok ? tt('assistant.status.rewound', 'Files rewound to checkpoint') : `${tt('assistant.status.rewindFailed', 'Rewind failed')}: ${packet.error || ''}`);
        return;
      case 'stderr':
        if (packet.text?.trim()) renderer.appendStatus(packet.text.trim());
        return;
      case 'steered':
        // The brain's turn was cut by a steer (lib/assistant-runtime.js: { target: 'brain', text, at }): one notice
        // where it was cut (this window's own steer drew it already), from the journal too.
        steer.onSteered(packet);
        return;
      case 'turn_started':
        // The CLI began a turn on its own (a background agent finished, a
        // scheduled wakeup fired); its `done` finishes it.
        if (!st.running) setRunning(true);
        return;
      case 'done':
        renderer.clearStopFailure?.();
        finishTurn({ aborted: false });
        return;
      case 'aborted':
        renderer.clearStopFailure?.();
        finishTurn({ aborted: true });
        return;
      case 'stop_failed':
        // Stop could not end a command in the background: the turn goes on (its Stop button too), and the panel
        // says which and why; from the second failure, "Stop anyway" ends the turn here. (The words load only now.)
        stopView().then((view) => {
          const failure = view?.describeStopFailure(packet, t);
          if (!failure) return;
          renderer.appendStopFailure(failure.message, failure.canForce
            ? { forceLabel: view.shellStopText('anyway', {}, t), onForce: () => sock.send({ type: 'abort', force: true }) }
            : {});
          announce(failure.message);
        });
        return;
      case 'stop_abandoned':
        stopView().then((view) => {
          const left = view?.describeAbandoned(packet.shells, t);
          if (left) renderer.appendStatus(left, 'warn');
        });
        return;
      case 'error': {
        // The server no longer has this session: no error row and no retry loop; the host closes the tab.
        if (packet.code === 'SESSION_NOT_FOUND') { sessionGone(); return; }
        const card = pendingUiActions.get(packet.request_id);
        if (card) {
          pendingUiActions.delete(packet.request_id);
          if (['UNKNOWN_SURFACE', 'STALE_SURFACE'].includes(packet.code)) card.stale();
          else card.retry(packet.code === 'ASSISTANT_BUSY' ? tt('assistant.ui.busy', 'The Assistant is busy. Send again when it finishes.') : packet.message);
          return;
        }
        // A rejected route answer keeps its card open with the message.
        const routeCard = packet.request_id ? routeCardByRequest(packet.request_id) : null;
        if (routeCard) { routeCard.fail(packet.message, packet.code); return; }
        if (packet.code === 'ROUTE_INVALID') { renderer.appendError(packet.message || tt('assistant.routes.invalid', 'That route is not available. Pick another option.')); return; }
        // A prompt of this panel that did not run (the approved plan goes first, the brain is mid-turn…):
        // its text goes back into the composer, and the reattach_result after it says what runs now.
        const refused = packet.request_id ? sentQueries.get(String(packet.request_id)) : null;
        if (refused) {
          sentQueries.delete(String(packet.request_id));
          refused.row?.remove?.();
          composer.restore(refused.payload);
          renderer.appendError(`${packet.message || tt('assistant.errorGeneric', 'Something went wrong')} ${tt('assistant.status.notSent', 'Your message is back in the input box.')}`);
          return;
        }
        renderer.appendError(packet.message || tt('assistant.errorGeneric', 'Something went wrong'));
        announce(tt('assistant.announce.error', 'Error: {text}', { text: packet.message || tt('assistant.errorGeneric', 'Something went wrong') }));
        if (st.running) finishTurn({ aborted: true, silent: true, errored: true });
        notifyUser(NOTIF_TYPE.ERROR);
        return;
      }
      case 'mode_changed':
        handleEvent({ type: 'mode_changed', mode: packet.mode, planMode: packet.planMode });
        return;
      case 'assistant:session':
        if (packet.reason === 'attached') {
          followupActions = packet.followupActions === true;
          renderer.setUiForms(packet.uiForms === true);
        }
        applySessionMeta(packet.session || packet);
        return;
      case 'assistant:dispatch': {
        steer.onSteered(packet); // a 'steered' run event rides here too
        const run = runFromPayload(packet);
        if (run) { dock.upsertRun(run); renderer.upsertRunCard(dock.getRun(run.runId) || run); tip('run', () => renderer.getRunCard(run.runId)); }
        return;
      }
      case 'assistant:permission-request':
        showControl({ request_id: packet.request_id || packet.requestId || packet.request?.requestId, request: packet.request, provider: packet.provider, runId: packet.runId }, { runId: packet.runId, provider: packet.provider || dock.getRun(packet.runId)?.provider });
        return;
      case 'assistant:mailbox':
        renderer.appendMailbox(packet.items || packet.events || packet.mailbox || []);
        return;
      case 'assistant:budget':
        budgetController.receiveSession(packet.budget);
        return;
      case 'assistant:cost':
        applyCost(packet);
        return;
      case 'assistant:usage':
        ++usageFetchSeq;
        applyUsage(packet);
        return;
      case 'assistant:limit':
        if (applyLimitPacket(st, packet)) renderLimit();
        return;
      case 'assistant:sessions':
        showSessionsMenu(packet.sessions || []);
        return;
      case 'assistant:desktop':
        computerPanel.applyDesktop(packet);
        return;
      case 'assistant:desktop-setup':
        computerPanel.applySetup(packet);
        return;
      default:
        return;
    }
  }

  function handleEvent(ev) {
    if (!ev?.type) return;
    // One registry for what is on screen (the renderer's): the journal snapshot registers there too.
    if (!renderer.claimEvent(ev)) return;
    // The Background tasks registry hears every live event; a replayed one is history (the rebuild reads it).
    if (!replaying && bgClaude() && bgRelevant(ev)) feedBg(ev);
    const draw = (event) => renderer.handleEvent(event, replaying ? { replay: true } : undefined);
    switch (ev.type) {
      case 'synabun.dispatch': {
        const run = runFromPayload(ev);
        if (run) { dock.upsertRun(run); renderer.upsertRunCard(dock.getRun(run.runId) || run); tip('run', () => renderer.getRunCard(run.runId)); }
        return;
      }
      case 'synabun.dispatch_result': {
        const run = runFromPayload(ev);
        if (run) { dock.upsertRun(run); renderer.upsertRunCard(dock.getRun(run.runId) || run, { result: ev.result ?? null }); }
        return;
      }
      case 'synabun.dispatch_control_request':
        showControl({ request_id: ev.request_id || ev.request?.requestId, request: ev.request, provider: ev.provider, runId: ev.runId }, { runId: ev.runId, provider: ev.provider || dock.getRun(ev.runId)?.provider });
        return;
      case 'synabun.user_prompt':
        // A prompt from WhatsApp started a turn this panel did not send (a replayed one is history).
        if (!replaying && ev.origin && ev.origin !== 'ui' && !st.running) setRunning(true);
        draw(ev);
        return;
      case 'synabun.dispatch_control_resolved':
        lockControl(ev.request_id, resolvedLabel(ev.resolvedBy));
        if (ev.runId) dock.patchRun(ev.runId, { turnState: 'running' });
        return;
      case 'synabun.mailbox':
        // The runtime starts a turn of its own right after this (a decided route card, a worker's
        // result): the panel works with it, or the brain's last line ("waiting for your choice")
        // reads as the end. A refused turn ends it again (error, or reattach_result running:false).
        if (!replaying && !st.running) setRunning(true);
        renderer.appendMailbox(ev.items || ev.events || []);
        return;
      case 'synabun.continuation':
        // A "do it here" pick on another model: its turn starts now. Running first, so the
        // renderer binds the approved route's scene to this turn.
        if (!replaying && !st.running) setRunning(true);
        draw(ev);
        return;
      case 'synabun.clarify':
        if (settleClarifyCard(ev)) return;
        draw(ev);
        return;
      case 'synabun.cost':
        applyCost(ev);
        return;
      case 'steered':
      case 'synabun.steered':
        // The brain's turn was cut by a steer (this window's, another's, WhatsApp's): one notice where it was cut.
        if (!replaying) steer.onSteered(ev);
        return;
      default:
        draw(ev);
    }
  }

  function applyCost(packet) {
    const session = num(packet?.sessionUsd ?? packet?.sessionCostUsd ?? packet?.totalUsd);
    if (session != null) st.costUsd = session;
    else if (!packet?.runId && num(packet?.costUsd) != null) st.costUsd = num(packet.costUsd);
    if (num(packet?.dispatchUsd) != null) st.dispatchUsd = num(packet.dispatchUsd);
    if (packet?.budget && typeof packet.budget === 'object') budgetController.receiveSession(packet.budget);
    if (typeof packet?.brainMetered === 'boolean') st.brainMetered = packet.brainMetered;
    if (packet?.runId && num(packet.costUsd) != null) dock.patchRun(packet.runId, { costUsd: num(packet.costUsd) });
    if (session != null) st.serverCost = true;
    renderCost();
    persist();
  }

  function applySessionMeta(meta) {
    if (!meta || typeof meta !== 'object') return;
    if (meta.id && meta.id !== sessionId) return;
    // The server's title names the conversation (history, notifications); the tab's name is the host's.
    applyRecordName(meta);
    if (meta.chatStartedAt || Number(meta.turns) > 0) st.chatStarted = true;
    if (meta.brain && typeof meta.brain === 'object') {
      const next = normalizeBrain({ ...st.brain, ...meta.brain, provider: meta.brain.provider || meta.brain.brain || st.brain.provider });
      confirmedBrain = next;
      if (JSON.stringify(next) !== JSON.stringify(st.brain)) { st.brain = next; picker.render(); host.setBrain?.(next); persist(); }
    } else if (typeof meta.brain === 'string') {
      const next = normalizeBrain({ ...st.brain, provider: meta.brain, model: meta.model ?? st.brain.model, effort: meta.effort ?? st.brain.effort, accountId: meta.accountId ?? st.brain.accountId, tools: meta.tools ?? st.brain.tools, project: meta.cwd ?? st.brain.project });
      confirmedBrain = next;
      if (JSON.stringify(next) !== JSON.stringify(st.brain)) { st.brain = next; picker.render(); host.setBrain?.(next); persist(); }
    }
    if (meta.budget && typeof meta.budget === 'object') budgetController.receiveSession(meta.budget);
    if (Number.isFinite(Number(meta.costUsd))) { st.costUsd = Number(meta.costUsd); renderCost(); }
    if (Object.hasOwn(meta, 'providerSessionId')) st.providerSessionId = meta.providerSessionId || null;
    if (meta.routing && typeof meta.routing === 'object') {
      st.routing = {
        mode: normalizeRouteMode(meta.routing.mode, null),
        effectiveMode: normalizeRouteMode(meta.routing.effectiveMode, null),
        defaultMode: normalizeRouteMode(meta.routing.defaultMode, null),
        askBelow: meta.routing.askBelow ?? null,
      };
      st.routeMode = st.routing.mode;
    }
    if (meta.features && typeof meta.features === 'object') {
      if (typeof meta.features.routing === 'boolean') st.features.routing = meta.features.routing;
      // The Model routes editor paints from these at once: read them now, in idle time, not at its first open.
      if (st.features.routing === true) prewarmRoutesEditor();
      if (typeof meta.features.computer === 'boolean') st.features.computer = meta.features.computer;
      if (typeof meta.features.testDensity === 'boolean') st.features.testDensity = meta.features.testDensity;
      if (typeof meta.features.agentDensity === 'boolean') st.features.agentDensity = meta.features.agentDensity; // agents-p4
      if (typeof meta.features.rename === 'boolean') st.features.rename = meta.features.rename;
      if (typeof meta.features.adminSandbox === 'boolean') st.features.adminSandbox = meta.features.adminSandbox;
    }
    if (typeof meta.adminSandbox === 'boolean') st.adminSandbox = meta.adminSandbox;
    if ('testDensityExplicit' in meta) st.testDensity = normalizeTestDensity(meta.testDensityExplicit, null);
    if (meta.testDensity) st.testDensityEffective = normalizeTestDensity(meta.testDensity);
    // agents-p4: the session's own Agent density (null: not set) and the level in effect.
    if ('agentDensityExplicit' in meta) st.agentDensity = normalizeAgentDensity(meta.agentDensityExplicit, null);
    if (meta.agentDensity) st.agentDensityEffective = normalizeAgentDensity(meta.agentDensity);
    if (typeof meta.computerUse === 'boolean') st.computerEffective = meta.computerUse;
    if ('computerUseExplicit' in meta) st.computerUse = normalizeComputerMode(meta.computerUseExplicit, null);
    // A WhatsApp conversation: what is in effect and why (not a per-conversation switch). null on the desktop.
    if ('computerRemote' in meta) st.computerRemote = normalizeComputerRemote(meta.computerRemote);
    if (meta.brainCapabilities && typeof meta.brainCapabilities === 'object') st.brainCapabilities = meta.brainCapabilities;
    if (Array.isArray(meta.pendingRoutes)) {
      for (const pending of meta.pendingRoutes) {
        if (pending && typeof pending === 'object' && pending.request && (pending.request_id || pending.requestId)) showControl(pending, null);
      }
    } else if (typeof meta.pendingRoutes === 'number') {
      // The session view carries a count; the route chip shows any the panel is missing.
      st.pendingRoutes = Math.max(0, meta.pendingRoutes);
      routeChip.render();
    }
    applyFeatures();
    // Every attach sends meta: this also heals a restored float whose saved label came back.
    syncTabLabel();
    persist();
  }

  function applyFeatures() {
    if (destroyed) return;
    routeChip.setVisible(routingAvailable());
    routeChip.render();
    picker.render();
    const showComputer = st.features.computer === true || st.desktopSupported === true;
    computerToggle.set({
      visible: showComputer,
      enabled: st.computerEffective,
      supported: st.desktopSupported !== false,
      setupState: st.setupInfo?.state || 'loading',
      platform: st.setupInfo?.platform || '',
      active: st.desktopActive,
      remote: st.computerRemote || null,
    });
    if (showComputer && !st.desktopProbe) {
      st.desktopProbe = true;
      computerPanel.refresh().catch(() => {});
    }
    computerPanel.render();
    renderer.refreshEmpty();
    roving.sync();
  }

  /** Features unknown after the first meta (older server)? Probe the endpoints once. */
  function probeFeatures() {
    if (st.features.routing == null && !st.routingProbe) {
      st.routingProbe = true;
      getRouting()
        .then((data) => {
          st.features.routing = true;
          if (!st.routing) {
            const def = normalizeRouteMode(data?.routing?.defaultMode, DEFAULT_ROUTE_MODE);
            st.routing = { mode: st.routeMode, effectiveMode: st.routeMode || def, defaultMode: def, askBelow: data?.routing?.askBelow ?? null };
          }
          applyFeatures();
        })
        .catch(() => { st.features.routing = false; applyFeatures(); });
    }
    if (st.features.computer == null && !st.desktopProbe) {
      st.desktopProbe = true;
      requestDesktopStatus()
        .then((status) => {
          st.desktopSupported = status?.supported === true;
          st.features.computer = status?.supported === true;
          computerPanel.applyStatus(status);
          applyFeatures();
        })
        .catch((err) => { st.features.computer = false; computerPanel.checkFailed?.(err); applyFeatures(); });
    }
  }

  function routeModeView() {
    const r = st.routing || {};
    return { mode: normalizeRouteMode(st.routeMode, null) || r.mode || null, effectiveMode: r.effectiveMode, defaultMode: r.defaultMode, askBelow: r.askBelow };
  }

  function setRouteMode(mode, { quiet = false } = {}) {
    const next = normalizeRouteMode(mode, null);
    st.routeMode = next;
    const def = st.routing?.defaultMode || DEFAULT_ROUTE_MODE;
    st.routing = { ...(st.routing || {}), mode: next, effectiveMode: next || def, defaultMode: def };
    routeChip.render();
    persist();
    sock.send({ type: 'set_route_mode', mode: next });
    try { if (next) storage.setItem(KEYS.ASSISTANT_ROUTE_MODE, next); } catch { /* storage unavailable */ }
    if (!quiet) renderer.appendStatus(tt('assistant.status.routeMode', 'Model routing: {mode}', { mode: routeModeLabel(next || def, t) }));
  }

  /** Fresh tabs inherit the last-used route mode (like the brain). */
  function applyLastUsedRouteMode() {
    if (saved || !routingAvailable() || !st.routing || st.routing.mode != null) return;
    let last = null;
    try { last = normalizeRouteMode(storage.getItem(KEYS.ASSISTANT_ROUTE_MODE), null); } catch { last = null; }
    if (last && last !== st.routing.effectiveMode) setRouteMode(last, { quiet: true });
  }

  /** The level the composer shows: this session's, else the server's; null while the server does not know the setting. */
  function testDensityView() {
    if (st.features.testDensity !== true) return null;
    return normalizeTestDensity(st.testDensity || st.testDensityEffective);
  }

  function setTestDensity(level, { quiet = false } = {}) {
    const next = normalizeTestDensity(level);
    st.testDensity = next;
    st.testDensityEffective = next;
    picker.render();
    persist();
    sock.send({ type: 'set_test_density', level: next });
    try { storage.setItem(KEYS.ASSISTANT_TEST_DENSITY, next); } catch { /* storage unavailable */ }
    if (!quiet) renderer.appendStatus(tt('assistant.status.testDensity', 'Test density: {level}', { level: testDensityLabel(next, t) }));
  }

  // ── agents-p4: Agent density (the twin of Test density above) ──
  /** The level the composer shows: this session's, else the server's; null while the server does not know the setting. */
  function agentDensityView() {
    if (st.features.agentDensity !== true) return null;
    return normalizeAgentDensity(st.agentDensity || st.agentDensityEffective);
  }

  function setAgentDensity(level, { quiet = false } = {}) {
    const next = normalizeAgentDensity(level);
    st.agentDensity = next;
    st.agentDensityEffective = next;
    picker.render();
    persist();
    sock.send({ type: 'set_agent_density', level: next });
    try { storage.setItem(KEYS.ASSISTANT_AGENT_DENSITY, next); } catch { /* storage unavailable */ }
    if (!quiet) renderer.appendStatus(tt('assistant.status.agentDensity', 'Agent density: {level} ({cap})', { level: agentDensityLabel(next, t), cap: agentDensityCap(next, t) }));
  }

  /** Fresh tabs inherit the last-used Agent density (like the Test density). */
  function applyLastUsedAgentDensity() {
    if (saved || st.features.agentDensity !== true || st.agentDensity != null) return;
    let last = null;
    try { last = normalizeAgentDensity(storage.getItem(KEYS.ASSISTANT_AGENT_DENSITY), null); } catch { last = null; }
    if (last && last !== agentDensityView()) setAgentDensity(last, { quiet: true });
  }

  /** The global Admin sandbox setting (true / false), or null while the server does not serve it. */
  function adminSandboxView() {
    if (st.features.adminSandbox !== true || typeof st.adminSandbox !== 'boolean') return null;
    return st.adminSandbox;
  }

  /** Every agent SynaBun starts follows it; every window hears the change (sync:agents:admin-sandbox-changed). */
  async function changeAdminSandbox(enabled) {
    const before = st.adminSandbox;
    st.adminSandbox = enabled === true;
    picker.render();
    try {
      const view = await setAdminSandbox(st.adminSandbox);
      if (typeof view?.adminSandbox === 'boolean') st.adminSandbox = view.adminSandbox;
      picker.render();
      renderer.appendStatus(st.adminSandbox
        ? tt('assistant.adminSandbox.statusOn', 'Admin sandbox: on. On Windows, Codex may ask for administrator approval once per account to set up its sandbox.')
        : tt('assistant.adminSandbox.statusOff', 'Admin sandbox: off. No agent SynaBun starts asks for administrator approval for a sandbox.'));
    } catch (err) {
      st.adminSandbox = before;
      picker.render();
      toast(err?.message || String(err));
    }
  }

  /** Fresh tabs inherit the last-used test density (like the route mode). */
  function applyLastUsedTestDensity() {
    if (saved || st.features.testDensity !== true || st.testDensity != null) return;
    let last = null;
    try { last = normalizeTestDensity(storage.getItem(KEYS.ASSISTANT_TEST_DENSITY), null); } catch { last = null; }
    if (last && last !== testDensityView()) setTestDensity(last, { quiet: true });
  }

  /** A WhatsApp conversation's Computer switch says why it is what it is (the status line of the transcript). */
  function explainRemoteComputer() {
    const view = computerRemoteView(st.computerRemote, t);
    if (!view) return false;
    renderer.appendStatus(tt('assistant.status.computerRemote', 'Computer use in this WhatsApp conversation: {why}.', { why: view.tip }));
    return true;
  }

  function setComputerUse(enabled) {
    // Not a per-conversation switch in a WhatsApp conversation: nothing is sent, nothing bounces.
    if (st.computerRemote) { explainRemoteComputer(); return; }
    const next = enabled === true;
    const wasActive = st.desktopActive;
    if (next && !st.computerEffective) tip('computer', () => (isRendered(computerToggle.el) ? computerToggle.el : moreBtn));
    st.computerUse = next;
    st.computerEffective = next;
    persist();
    sock.send({ type: 'set_computer_use', enabled: next });
    if (!next && wasActive) {
      sock.send({ type: 'desktop_stop' });
      if (!sock.isOpen()) requestDesktopStop({ scope: 'session', assistantSessionId: sessionId });
    }
    // Permissions can be revoked while the toggle was off: re-read the status.
    if (next) computerPanel.refresh().catch(() => {});
    applyFeatures();
  }

  function finishTurn({ aborted, silent = false, errored = false } = {}) {
    const wasRunning = st.running;
    // Once per turn (a result and its `done` both land here): success after real work, error when it failed.
    const stats = renderer.turnStats();
    const pose = wasRunning ? turnEndPose({
      aborted: aborted && !errored,
      errored: errored || stats.errored,
      lastFailed: stats.lastFailed,
      calls: stats.calls,
      elapsedMs: st.turnStartedAt ? Date.now() - st.turnStartedAt : 0,
    }) : null;
    const answer = wasRunning && !aborted ? renderer.turnAnswer() : '';
    renderer.finishTurn({ holdMs: pose ? MASCOT_TIMING.oneShotMs[pose] : 0, guess: !aborted && !errored });
    if (wasRunning) director.turnEnded(pose);
    if (answer && !silent) announce(tt('assistant.announce.replied', 'SynaBun replied: {text}', { text: answer }));
    st.running = false;
    st.turnStartedAt = 0;
    composer.setRunning(false);
    if (aborted) {
      if (!silent) renderer.appendStatus(tt('assistant.status.aborted', 'Aborted.'));
      setStatus('idle');
    } else if (wasRunning) {
      setStatus('done');
      if (!visible() && !silent) notifyUser(NOTIF_TYPE.DONE);
    } else {
      setStatus('idle');
    }
    if (controls.size) setStatus('action');
    if (st.queue.length) {
      const next = st.queue.shift();
      composer.setQueue(st.queue);
      setTimeout(() => { if (!destroyed && !st.running) sendQuery(next); }, 250);
    }
  }

  // ── Controls ──
  function routeCardByRequest(requestId) {
    for (const card of routeCards.values()) if (card.requestId === String(requestId)) return card;
    return null;
  }

  function showControl(packet, origin) {
    const normalized = normalizeControlRequest({ ...packet, provider: packet.provider || (origin ? origin.provider : st.brain.provider) }, { origin });
    if (!normalized) return;
    if (controls.has(normalized.requestId)) return;
    if (normalized.kind === 'route' && routeReplay.has(normalized.route)) return;
    renderer.hideWorking();
    const entry = renderControlCard(null, normalized, {
      t,
      md: renderer.md,
      providerIcon,
      scrollEnd: () => renderer.scrollEnd(),
      onRespond: (n, decision) => respondControl(n, decision),
      // A question card's Esc, and its answer when focus was in it: back to the message box.
      focusComposer: () => composer.focus(),
      renderRoute: (_container, n) => mountRouteCard(n),
    });
    if (!entry) return;
    if (normalized.kind !== 'route') renderer.appendNode(entry.el);
    controls.set(normalized.requestId, { card: entry, origin, kind: normalized.kind, toolUseId: origin?.runId ? null : controlToolUseId(normalized) });
    if (normalized.kind === 'clarify') clarifyCards.add(normalized.requestId);
    setStatus('action');
    if (origin?.runId) dock.patchRun(origin.runId, { turnState: 'awaiting_permission' });
    if (!visible()) notifyUser(NOTIF_TYPE.ASK);
    renderer.scrollEnd(true);
    syncBlocked();
  }

  function mountRouteCard(n) {
    const routeId = n.routeId || n.route?.routeId || n.request?.routeId;
    if (routeId && routeCards.has(routeId)) return routeCards.get(routeId);
    const card = renderRouteCard(null, n, {
      t,
      providerIcon,
      brainLabel: () => brainModelLabel(),
      getBrain: () => st.brain,
      shouldFocus: () => visible() && !composer.hasContent() && !isMenuOpen(),
      onRespond: (response) => {
        sock.send({ type: 'control_response', request_id: card.requestId, response });
        if (st.running) renderer.showWorking();
      },
      onCancel: (packet) => sock.send(packet),
      onCollapse: (routeId, line) => {
        renderer.registerRouteLine(routeId, line);
        controls.delete(card.requestId);
        if (!controls.size) setStatus(st.running ? 'working' : 'idle');
        routeChip.render();
      },
      onDone: () => composer.focus(),
      onToast: toast,
      onChangeRoutes: () => openRoutes(),
      scrollEnd: () => renderer.scrollEnd(),
    });
    if (!card) return null;
    renderer.removeRouteLine(card.routeId);
    renderer.appendNode(card.el);
    routeReplay.record(n.route || n);
    routeCards.set(card.routeId, card);
    routeChip.render();
    tip('route', () => card.el);
    requestAnimationFrame(() => { if (!destroyed && !card.collapsed) card.focusIfIdle(); });
    return card;
  }

  /** `synabun.route` for a route that has a card: the card represents it until it settles. */
  function handleRouteCardEvent(ev) {
    const routeId = ev?.route?.routeId;
    const card = routeId ? routeCards.get(routeId) : null;
    const phase = ev.phase || 'decided';
    if (routeId && phase !== 'card' && phase !== 'pending') routeReplay.record(ev.route);
    if (!card) return false;
    if (phase === 'card' || phase === 'pending') return true;
    card.settle(phase, ev.route);
    card.destroy();
    routeCards.delete(routeId);
    controls.delete(card.requestId);
    routeChip.render();
    if (!controls.size) setStatus(st.running ? 'working' : 'idle');
    return true;
  }

  /**
   * `synabun.clarify` for a clarify card this window showed: the card is the
   * record (locked with the outcome when it was answered elsewhere or in chat),
   * so no second line. Without a card (another window, a reload) the renderer
   * draws the outcome line.
   */
  function settleClarifyCard(ev) {
    const phase = ev?.phase || '';
    if (phase === 'card') return true;
    const requestId = ev?.brief?.round?.requestId ? String(ev.brief.round.requestId) : '';
    if (!requestId || !clarifyCards.has(requestId)) return false;
    const label = phase === 'chat' ? tt('assistant.control.state.answeredInChat', 'Answered in chat')
      : phase === 'answered' ? tt('assistant.control.state.answered', 'Answered')
        : phase === 'declined' ? tt('assistant.control.state.skipped', 'Skipped')
          : tt('assistant.control.state.cancelled', 'Cancelled');
    lockControl(requestId, label);
    return true;
  }

  /**
   * The user's answer to a saved-route change the Assistant proposed. It goes to the proposal's own route, which
   * the server takes from the owner's page alone (never this socket): approved → the row is saved and the card says
   * so; overtaken or refused → the card says "Not applied" and a toast says why; the server busy → the card takes
   * the click again.
   */
  async function answerRouteChangeCard(n, decision) {
    const held = controls.get(n.requestId) || null;
    const card = held?.card || null;
    const approve = decision.behavior === 'allow';
    try {
      const result = await answerRouteChange(n.requestId, approve ? 'approve' : 'later');
      if (destroyed || !controls.has(n.requestId)) return;
      lockControl(n.requestId);
      card?.setStatus?.(result?.status === 'approved' ? tt('assistant.routeChange.state.approved', 'Approved') : tt('assistant.routeChange.state.notNow', 'Not now'));
    } catch (err) {
      // A decision can arrive over the socket while the page's competing POST is in flight.
      if (destroyed || !controls.has(n.requestId)) return;
      const why = err?.message || String(err);
      if ((err?.code === 'ROUTE_CHANGE_BUSY' || err?.retryable) && card?.reopen) {
        // Nothing was changed and the card is still open on the server: it takes the click again.
        card.reopen();
        setStatus('action');
        syncBlocked();
      } else {
        lockControl(n.requestId);
        card?.expire?.(tt('assistant.routeChange.state.notApplied', 'Not applied'));
        if (err?.code === 'ROUTE_CHANGE_NOT_OPEN') {
          // The decision packet may arrive after this HTTP response.
          if (card) answeredCards.set(n.requestId, card);
          while (answeredCards.size > 20) answeredCards.delete(answeredCards.keys().next().value);
          return;
        }
      }
      toast(`${tt('assistant.routeChange.failed', 'The saved route was not changed')}: ${why}`);
    }
  }

  function respondControl(n, decision) {
    if (n.kind === 'route_change') { answerRouteChangeCard(n, decision); return; }
    const response = buildControlResponse(n, decision);
    if (n.kind === 'clarify') {
      // The server's clarifier owns it: a brain waiting in agent_clarify continues; an idle one gets a mailbox turn.
      sock.send({ type: 'control_response', request_id: n.requestId, response });
      if (st.running) renderer.showWorking();
      controls.delete(n.requestId);
      if (!controls.size) setStatus(st.running ? 'working' : 'idle');
      return;
    }
    if (n.origin?.runId) {
      sock.send({ type: 'dispatch_control_response', runId: n.origin.runId, request_id: n.requestId, response });
      dock.patchRun(n.origin.runId, { turnState: 'running' });
    } else {
      sock.send({ type: 'control_response', request_id: n.requestId, response });
      if (!st.running) setRunning(true);
      else renderer.showWorking();
      const card = controls.get(n.requestId)?.card;
      if (card?.expire) answeredCards.set(n.requestId, card);
      while (answeredCards.size > 20) answeredCards.delete(answeredCards.keys().next().value);
    }
    controls.delete(n.requestId);
    if (!controls.size) setStatus(st.running ? 'working' : 'idle');
    syncBlocked();
  }

  /** "The Assistant switched off codex/gpt-5.5" for a change event the Assistant made in another conversation, else ''. */
  function assistantSwitchText(msg, { ownSession = '' } = {}) {
    const said = assistantSwitchSummary(msg, { ownSession });
    if (!said) return '';
    return [
      said.off.length ? tt('assistant.models.assistantOff', 'The Assistant switched off {models}', { models: said.off.join(', ') }) : '',
      said.on.length ? tt('assistant.models.assistantOn', 'The Assistant switched on {models}', { models: said.on.join(', ') }) : '',
    ].filter(Boolean).join(' · ');
  }

  /** The locked-card label for who answered: WhatsApp by name, the panel as `fallback`. */
  function resolvedLabel(who, fallback = null) {
    if (who === 'whatsapp') return tt('assistant.control.state.answeredOnWhatsApp', 'Answered on WhatsApp');
    if (who && who !== 'ui') return tt('assistant.control.state.resolvedBy', 'Resolved by {who}', { who });
    return fallback || tt('assistant.control.state.resolved', 'Resolved');
  }

  function lockControl(requestId, label) {
    const entry = controls.get(String(requestId));
    const routeCard = routeCardByRequest(requestId);
    if (routeCard) {
      routeCard.lock(label);
      routeCard.destroy();
      routeCards.delete(routeCard.routeId);
      routeChip.render();
    } else if (entry) {
      entry.card.lock(label);
      if (label && entry.kind === 'route_change') entry.card.setStatus(label);
    } else if (label && answeredCards.get(String(requestId))?.el?.dataset?.kind === 'route_change') {
      answeredCards.get(String(requestId)).setStatus(label);
      answeredCards.delete(String(requestId));
    }
    if (!entry && !routeCard) return;
    controls.delete(String(requestId));
    if (!controls.size) setStatus(st.running ? 'working' : 'idle');
    syncBlocked();
  }

  // ── Steer: redirect work under way (asst-steer.js) ──
  const steerT = steerTranslator(t, getLocale());
  let steerAvailable = true; // an older server answers without the route: then Enter while busy queues
  /** The kinds of the transcript rows above `row`, nearest first (steerBreakBefore reads them). */
  function rowKindsAbove(row, max = 6) {
    const kinds = [];
    for (let node = row?.previousElementSibling; node && kinds.length < max; node = node.previousElementSibling) {
      const c = node.classList;
      // The cut turn's own rows under its reply (its usage / automation line, a route line) are 'route'.
      kinds.push(c.contains('msg-assistant') ? 'assistant' : c.contains('asst-divider') ? 'divider' : c.contains('msg-user') ? 'user' : c.contains('asst-status') ? 'status' : c.contains('asst-route-line') ? 'route' : 'other');
    }
    return kinds;
  }
  /** "#2 Fix the login bug": the run as the tray numbers it. */
  function runLabelOf(run) {
    if (!run) return '';
    const index = dock.getRuns().findIndex((r) => r.runId === run.runId);
    const title = String(run.title || run.task || run.runId || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return index >= 0 ? `#${index + 1} ${title}` : title;
  }
  function steerNotice(text, { kind = 'steer', action = null, cut = false, quiet = false } = {}) {
    const row = renderer.appendStatus(text, kind === 'steer' ? 'info' : kind === 'error' ? 'error' : 'warn');
    if (!row) return null;
    // A steer that cut the Assistant's own reply: a break between that reply and what follows (asst-state.js).
    if (steerBreakBefore({ kind, cut, prevKinds: rowKindsAbove(row) })) {
      const rule = document.createElement('div');
      rule.className = 'asst-divider asst-steer-break';
      rule.setAttribute('role', 'separator');
      row.before(rule);
    }
    row.classList.add('asst-steer-notice');
    row.dataset.steer = kind;
    if (action?.label && typeof action.run === 'function') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'asst-btn asst-btn-secondary asst-steer-retry';
      button.textContent = action.label;
      button.addEventListener('click', async () => {
        button.disabled = true;
        const outcome = await action.run();
        if (outcome === false) button.disabled = false;
        else button.remove();
      });
      row.appendChild(button);
    }
    if (!quiet) announce(text);
    return row;
  }
  /** A steer read from the journal (asst-render.js drawSteer): what the live view drew for it, in the same order. */
  function steerEntry({ target = 'brain', runId = null, title = '', text = '', cut = false } = {}) {
    if (!String(text).trim()) return;
    if (target === 'run') {
      const run = runId ? dock.getRun(runId) : null;
      steerNotice(steerNoticeText(text, steerT, { run: runLabelOf(run) || String(title || runId || '').slice(0, 60) }), { kind: 'steer', quiet: true });
      return;
    }
    // The cut turn ended "Interrupted." live (its 'aborted' is not journaled), above that turn's usage / route lines;
    // a saved one there already is not drawn twice.
    if (cut) {
      const aborted = tt('assistant.status.aborted', 'Aborted.');
      const row = renderer.appendStatus(aborted);
      let above = row?.previousElementSibling || null;
      let firstRoute = null;
      while (above?.classList.contains('asst-route-line')) { firstRoute = above; above = above.previousElementSibling; }
      if (row && above?.classList.contains('asst-status') && String(above.textContent || '').trim() === aborted) row.remove();
      else if (row && firstRoute) firstRoute.before(row);
    }
    steerNotice(steerNoticeText(text, steerT), { kind: 'steer', cut, quiet: true });
  }
  // The controller is made once asst-steer.js has loaded (steerModule); until then `steer` waits for the load, and a
  // load that fails leaves the plain path: the words are sent, or queued behind the turn that runs.
  let steerCtl = null;
  const makeSteer = ({ createSteerController, postSteer }) => (steerCtl ||= createSteerController({
    t: steerT,
    sessionId: () => sessionId,
    isRunning: () => st.running,
    steerable: () => steerAvailable,
    setSteerable: (value) => { steerAvailable = value !== false; composer.setSteerable(steerAvailable); },
    post: (body) => postSteer(body),
    queue: (payload) => { st.queue.push(payload); composer.setQueue(st.queue); return 'queued'; },
    send: (payload) => (sendQuery(payload) ? 'sent' : false),
    promptText: (payload) => buildPromptText(payload),
    getRun: (runId) => dock.getRun(runId),
    runLabel: runLabelOf,
    patchRun: (runId, patch) => { const run = dock.patchRun(runId, patch); if (run) renderer.syncRun(run); return run; },
    setActivity: (runId, activity) => { renderer.setRunActivity(runId, activity); dock.setRunActivity(runId, activity); },
    notice: steerNotice,
    setTarget: (target, text = '') => {
      composer.setSteerTarget(target);
      if (target && text && !composer.getText().trim()) composer.setText(text);
    },
    focusComposer: () => composer.focus(),
  }));
  const steerNow = () => steerCtl || (steerModule.module ? makeSteer(steerModule.module) : null);
  const steerLoaded = () => steerModule.load().then(makeSteer);
  /** Run `fn(controller)` now when it is there, else after the load (in order); nothing when the load fails. */
  const withSteer = (fn) => {
    const ctl = steerNow();
    if (ctl) return fn(ctl);
    steerLoaded().then((c) => { if (!destroyed) fn(c); }, () => {});
    return undefined;
  };
  const steerUnavailable = (err) => steerNotice(steerT('failed', { error: err?.message || String(err || '?') }), { kind: 'error' });
  const steer = {
    async submit(payload) {
      let ctl = steerNow();
      if (!ctl) {
        try { ctl = await steerLoaded(); } catch (err) {
          if (payload.steerTarget?.runId) { steerUnavailable(err); return false; } // the words stay in the composer
          if (st.running) { st.queue.push(payload); composer.setQueue(st.queue); return 'queued'; }
          return sendQuery(payload) ? 'sent' : false;
        }
      }
      return ctl.submit(payload);
    },
    async steerRun(runId, text) {
      let ctl = steerNow();
      if (!ctl) { try { ctl = await steerLoaded(); } catch (err) { steerUnavailable(err); return false; } }
      return ctl.steerRun(runId, text);
    },
    targetRun: (runId, text, opts) => withSteer((ctl) => ctl.targetRun(runId, text, opts)),
    // Before the load nothing of this panel is marked steering: the packet is read once the controller is there.
    onSteered: (packet) => withSteer((ctl) => ctl.onSteered(packet)) === true,
    onTurnStarted: (runId) => withSteer((ctl) => ctl.onTurnStarted(runId)) === true,
    // Only a loaded controller has marked a run: before the load there is nothing to take away.
    onRunOutput: (runId, payload, activity) => steerNow()?.onRunOutput(runId, payload, activity) === true,
    onRunTokens: (runId, total) => steerNow()?.onRunTokens(runId, total) === true,
  };
  /** The card's one-line input: true when the steer went (the input closes). */
  async function steerRunFromCard(runId, text) {
    const outcome = await steer.steerRun(runId, text);
    const went = outcome === 'steered' || outcome === 'ended';
    if (went) composer.focus(); // the input closes: focus goes back to the composer
    return went;
  }
  /** The card hands its run to the composer: the next message steers it. */
  function steerTargetFromCard(runId, text = '') {
    const index = dock.getRuns().findIndex((r) => r.runId === runId);
    return steer.targetRun(runId, text, { index: index >= 0 ? index + 1 : null });
  }

  // ── Sending ──
  function sendQuery(payload) {
    if (guestBlocked()) return false;
    const prompt = buildPromptText(payload);
    if (!prompt && !payload.images?.length) return false;
    const b = st.brain;
    const msg = {
      type: 'query',
      prompt,
      cwd: b.project || undefined,
      model: b.model || undefined,
      effort: b.effort || undefined,
      permissionMode: b.permissionMode || 'default',
      planMode: b.planMode === true,
      brain: { ...b },
      // A refusal carries it back to this panel alone (the 'error' case restores the text).
      request_id: `q-${Date.now().toString(36)}-${(querySeq += 1)}`,
    };
    if (payload.images?.length) msg.images = payload.images.map(i => ({ base64: i.base64, mediaType: i.mediaType }));
    // The typed words apart from long pastes (asst-composer.js): what the server may learn about the user from.
    if (typeof payload.typed === 'string') msg.typed = payload.typed;
    // The greeting shown when this conversation opened: echoed once, with the first prompt.
    if (greetingId) { msg.greetingId = greetingId; greetingId = null; forgetGreeting('assistant', sessionId); }
    const row = renderer.appendUser(payload.display ?? payload.text, { images: payload.images, files: [...(payload.files || []), ...(payload.uploads || [])], memories: payload.memories });
    director.sent();
    sentQueries.set(msg.request_id, { payload, row });
    while (sentQueries.size > 20) sentQueries.delete(sentQueries.keys().next().value);
    st.turnStartedAt = Date.now();
    setRunning(true);
    sock.send(msg);
    st.chatStarted = true; // the server stores the session with this prompt
    // Name the conversation like the server will (its first prompt) — not the tab.
    if (!st.userRenamed && (!st.sessionTitle || /^(?:SynaBun|Assistant(?: \d+)?)$/.test(st.sessionTitle))) {
      const guess = String(payload.text || '').split('\n')[0].trim().slice(0, 60);
      if (guess) st.sessionTitle = guess;
    }
    return true;
  }

  async function submit(payload) {
    if (guestBlocked()) return false;
    while (brainChange) { if (await brainChange === false) return false; }
    if (destroyed) return false;
    const parsed = parseSlashCommand(payload.text);
    if (parsed && !parsed.passthrough) {
      const handled = await runSlash(parsed, payload);
      return handled === false ? false : 'sent';
    }
    // Steer (asst-steer.js): Enter while a turn runs cuts it and sends now, a targeted run is steered,
    // Queue (Alt+Enter, or a server that cannot steer) waits for the turn as before.
    if (payload.mode || payload.steerTarget || st.running) return steer.submit(payload);
    return sendQuery(payload) ? 'sent' : false;
  }

  function clearTranscript() {
    renderer.clear(); // what was on screen is forgotten with it
    renderer.showEmpty();
  }

  async function runSlash(parsed, payload) {
    switch (parsed.name) {
      case 'help':
        renderer.appendUser(payload.text);
        renderer.appendAssistantMarkdown(slashHelpMarkdown((c) => tt(c.descKey, c.desc)));
        return true;
      case 'clear':
        clearTranscript();
        return true;
      case 'compact':
        compact();
        return true;
      case 'new':
        if (parsed.error === 'not_brain') { toast(notBrainText(parsed.provider)); return false; }
        newSession(parsed.provider || null);
        return true;
      case 'resume':
        if (parsed.sessionId) resume(parsed.sessionId);
        else renames.settled().then(() => { if (!destroyed) sock.send({ type: 'list_sessions' }); }); // a rename on its way is in the list
        return true;
      case 'stop':
        // /stop all: every run of the session, at once. /stop <target>: the one run it names, or nothing.
        if (parsed.all) await stopAll();
        else if (parsed.target) await stopNamedRun(parsed.target);
        else abort();
        return true;
      case 'agents': {
        const runs = dock.getRuns();
        const lines = runs.length ? runs.map((r, i) => `- ${fmtRunLine(r, { index: i + 1 })}`) : [`_${tt('assistant.dock.emptyShort', 'No dispatched agents yet.')}_`];
        renderer.appendUser(payload.text);
        renderer.appendAssistantMarkdown(`**${tt('assistant.dock.title', 'Agents')}**\n\n${lines.join('\n')}`);
        if (!parsed.all && runs.length) dock.setOpen(true);
        return true;
      }
      case 'recall':
        if (parsed.error) { toast(tt('assistant.slash.needsQuery', 'Usage: /recall <query>')); return false; }
        return queueOrSend({ ...payload, display: payload.text, text: tt('assistant.prompts.recall', 'Use the SynaBun recall tool to search memory for: "{query}". Summarize the most relevant results with their IDs.', { query: parsed.query }) });
      case 'remember':
        if (parsed.error) { toast(tt('assistant.slash.needsText', 'Usage: /remember <text>')); return false; }
        return queueOrSend({ ...payload, display: payload.text, text: tt('assistant.prompts.remember', 'Store this in SynaBun memory with the remember tool (pick a fitting category, project, tags and importance): {text}', { text: parsed.text }) });
      case 'model': {
        if (parsed.error === 'not_brain') { toast(notBrainText(parsed.provider)); return false; }
        if (!parsed.model && !parsed.provider) { picker.openField('model'); return true; }
        const next = { ...st.brain };
        let requiresSwitch = false;
        if (parsed.provider && parsed.provider !== st.brain.provider) { next.provider = parsed.provider; next.model = ''; next.effort = null; next.agent = null; next.accountId = null; requiresSwitch = true; }
        if (parsed.model) next.model = parsed.model;
        // Claude Code: `off` is Off (no thinking, `none`), as the picker's Off; auto / default is the model's default.
        if (parsed.effort) next.effort = slashBrainEffort(next.provider, parsed.effort);
        applyBrain(normalizeBrain(next), { requiresSwitch, field: 'model' });
        picker.refresh().catch(() => {});
        return true;
      }
      case 'project':
        if (!parsed.path) { picker.openField('project'); return true; }
        applyBrain({ ...st.brain, project: parsed.path === 'none' ? null : parsed.path }, { requiresSwitch: false, field: 'project' });
        return true;
      case 'models':
        if (parsed.error) { toast(tt('assistant.slash.modelsUsage', 'Usage: /models [list | hide <id…> | show <id…>]')); return false; }
        if (parsed.action === 'open') { openModels(parsed.tab); return true; }
        return runModelsSlash(parsed, payload);
      case 'budget':
        openBudget();
        return true;
      case 'routes':
        if (parsed.error) { toast(tt('assistant.slash.routesUsage', 'Usage: /routes [always|unsure|never]')); return false; }
        if (!routingAvailable()) { toast(tt('assistant.slash.routesUnavailable', 'Model routing is not available on this server.')); return true; }
        if (parsed.mode) setRouteMode(parsed.mode);
        else openRoutes();
        return true;
      case 'computer':
        if (parsed.error) { toast(tt('assistant.slash.computerUsage', 'Usage: /computer [on|off]')); return false; }
        if (!computerAvailable()) { toast(tt('assistant.slash.computerUnavailable', 'Computer use is not available here.')); return true; }
        // A WhatsApp conversation: the command answers with what is in effect and why.
        if (st.computerRemote) { explainRemoteComputer(); return true; }
        setComputerUse(parsed.mode ? parsed.mode === 'on' : !st.computerEffective);
        renderer.appendStatus(st.computerEffective ? tt('assistant.status.computerOn', 'Computer use is on.') : tt('assistant.status.computerOff', 'Computer use is off.'));
        return true;
      case 'dispatch': {
        if (parsed.error) {
          toast(dispatchErrorText(parsed));
          return false;
        }
        await dispatch(parsed, payload);
        return true;
      }
      default:
        return queueOrSend(payload);
    }
  }

  /** /model or /new naming a provider that runs dispatched work only (none today: all four can be the brain). */
  function notBrainText(provider) {
    return tt('assistant.slash.notBrain', '{provider} runs dispatched work only, never the Assistant itself. Send it a task with /dispatch {id} <task>.', { provider: providerShortLabel(provider), id: provider });
  }

  function dispatchErrorText(parsed) {
    switch (parsed.error) {
      case 'missing_provider': return tt('assistant.slash.dispatchProvider', 'Usage: /dispatch <claude|codex|opencode|antigravity> [flags] <task>');
      case 'invalid_provider': return tt('assistant.slash.dispatchInvalidProvider', 'Unknown provider "{provider}". Use claude, codex, opencode or antigravity.', { provider: parsed.provider });
      case 'unknown_flag': return tt('assistant.slash.dispatchUnknownFlag', 'Unknown flag --{flag}', { flag: parsed.flag });
      case 'missing_flag_value': return tt('assistant.slash.dispatchFlagValue', 'Flag --{flag} needs a value', { flag: parsed.flag });
      case 'missing_task': return tt('assistant.slash.dispatchTask', 'Add the task text after the flags');
      default: return tt('assistant.slash.dispatchBad', 'Could not parse /dispatch');
    }
  }

  function queueOrSend(payload) {
    if (st.running) { st.queue.push(payload); composer.setQueue(st.queue); return true; }
    return sendQuery(payload);
  }

  async function dispatch(parsed, payload) {
    const spec = buildDispatchSpec(parsed, st.brain, { assistantSessionId: sessionId, toolCatalog: await fetchToolCatalog() });
    renderer.appendUser(payload.text);
    try {
      const res = await dispatchAssistantRun(spec);
      const run = runFromPayload(res) || res?.run;
      if (run) {
        dock.upsertRun(run);
        renderer.upsertRunCard(dock.getRun(run.runId) || run);
        if (res.queued) renderer.appendStatus(tt('assistant.status.queued', 'Queued at position {position} (concurrency limit).', { position: res.position ?? '?' }));
      } else {
        renderer.appendStatus(tt('assistant.status.dispatched', 'Dispatched.'));
      }
    } catch (err) {
      renderer.appendError(`${tt('assistant.status.dispatchFailed', 'Dispatch failed')}: ${err?.message || err}`);
    }
  }

  // What a Stop that could not end a command says (public/shared/shell-stop-view.js), loaded on its first use.
  let stopViewLoad = null;
  function stopView() {
    stopViewLoad ||= import('../shell-stop-view.js').catch(() => { stopViewLoad = null; return null; });
    return stopViewLoad;
  }

  function abort() {
    if (!st.running && !controls.size) return;
    sock.send({ type: 'abort' });
    renderer.appendStatus(tt('assistant.status.aborting', 'Aborting…'));
  }

  function compact() {
    sock.send({ type: 'compact' });
    renderer.appendDivider(tt('assistant.compacting', 'compacting…'));
    if (!st.running) setRunning(true, { label: tt('assistant.compacting', 'compacting…') });
  }

  /** Nobody chatted in this session yet (and nothing runs in it): New reuses it, leaving it closes it. */
  function unused() {
    return !st.chatStarted && !st.running;
  }

  function newSession(provider) {
    // Only a brain provider names a new session's brain (Claude Code, Codex, OpenCode or Antigravity).
    if (provider && !isBrainProvider(provider)) provider = null;
    const b = provider ? normalizeBrain({ ...st.brain, provider, model: '', effort: null, agent: null, accountId: null }) : st.brain;
    // This one is still empty: it is the new session (the server keeps one draft, not a pile of them).
    // /new <provider> switches its brain as the picker does; what only this page showed (/help) is cleared.
    if (unused() && !destroyed) {
      if (provider && provider !== st.brain.provider) applyBrain(b, { requiresSwitch: true, field: 'provider' });
      if (!renderer.isEmpty()) clearTranscript();
      composer.focus();
      return;
    }
    emit('assistant:new', { brain: b, host: hostId });
  }

  /** Open another assistant session; this one goes with it when nobody chatted in it (`replaces`). */
  function openOther(id) {
    emit('assistant:resume', { sessionId: id, host: hostId, replaces: unused() ? sessionId : null });
  }

  function resume(id) {
    if (!id) return;
    if (String(id).startsWith('assistant-')) { if (id !== sessionId) openOther(id); return; }
    sock.send({ type: 'resume', providerSessionId: id });
    st.chatStarted = true; // a provider conversation: the server stores the session with it
    renderer.appendDivider(tt('assistant.status.resuming', 'resuming {id}', { id: String(id).slice(0, 8) }));
  }

  function applyBrain(next, meta = {}) {
    const before = st.brain;
    st.brain = normalizeBrain(next);
    const applied = st.brain;
    picker.render();
    host.setBrain?.(st.brain);
    persist();
    if (before.project !== st.brain.project) renderer.refreshEmpty();
    if (meta.silent) return;
    if (meta.requiresSwitch) {
      const b = st.brain;
      // One acknowledged PATCH owns a switch; a second socket write could resolve Auto twice.
      renderer.appendDivider(`${tt('assistant.status.brain', 'brain')} → ${brainLabel(b)}`);
      renderer.forgetSeen(); // the new brain's ids start over
    } else if (before.permissionMode !== st.brain.permissionMode || !!before.planMode !== !!st.brain.planMode) {
      sock.send({ type: 'set_permission_mode', mode: st.brain.permissionMode, planMode: st.brain.planMode === true });
    }
    const previousChange = brainChange;
    const patch = { brain: applied, ...(meta.restartBrain ? { restartBrain: true } : {}) };
    // Another model, provider or account: the brain's usage-limit countdown was the old one's. It goes once
    // the switch is acknowledged; a limit the new brain hits brings its own card.
    const leavesLimit = ['provider', 'model', 'accountId'].some((field) => (before[field] || '') !== (applied[field] || ''));
    const change = Promise.resolve(previousChange).then(() => patchAssistantSession(sessionId, patch)).then((result) => {
      const record = result.session || result;
      if (record.brain) confirmedBrain = normalizeBrain(record.brain);
      if (!destroyed && brainChange === change) applySessionMeta(record);
      if (!destroyed && leavesLimit) renderer.clearLimitWait?.();
      return true;
    }).catch((err) => {
      // A refused switch keeps the old conversation and account on screen.
      if (destroyed) return false;
      renderer.appendError(err.message || String(err));
      if (st.brain !== applied) return false;
      st.brain = confirmedBrain;
      picker.render();
      if (applied.project !== confirmedBrain.project) renderer.refreshEmpty();
      host.setBrain?.(confirmedBrain);
      persist();
      return false;
    }).finally(() => { if (brainChange === change) brainChange = null; });
    brainChange = change;
    return change;
  }

  // "Continue with another provider" on the Assistant's own limit-wait card: the same model menu
  // the toolbar's model field opens (never a native select), minus the limited provider, then the
  // existing switch (applyBrain → acknowledged PATCH) and, where the blocked prompt is known, Retry now's
  // own resend (submit) — in that order, so the server sees the switch before the retried prompt.
  function continueOnAnotherProvider(anchor, { excludeProvider = '', retryText = '' } = {}) {
    if (!anchor) return;
    const providers = BRAIN_PROVIDERS.filter((p) => p !== excludeProvider);
    if (!providers.length) return;
    openModelMenu(anchor, {
      brain: st.brain,
      t,
      providers,
      title: tt('assistant.limitWait.switchProvider', 'Continue with another provider'),
      warnSwitch: true,
      allowCustom: false, // a custom id here would resolve to the (still limited) current provider
      onToast: toast,
      onManageModels: () => openModels(),
      onSelect: async (target) => {
        if (!target?.provider) return;
        const switched = await picker.switchProvider(target.provider, target.model || '');
        if (switched === false) return;
        if (destroyed) return;
        renderer.clearLimitWait();
        if (retryText) submit(clickPayload(retryText));
      },
    }).catch(() => {});
  }

  // ── Runs ──
  async function focusRun(runId) {
    if (!runId) return;
    focusAssistantRun(runId).catch(() => {});
    // The user's own Focus: a run whose tab was closed opens again.
    try { await focusNativeLoopRun(runId, { reopen: true }); } catch { /* router not ready */ }
  }

  async function stopRun(runId) {
    if (!runId) return;
    try { await stopAssistantRun(runId); toast(tt('assistant.status.stopRequested', 'Stop requested for {id}', { id: String(runId).slice(0, 8) })); }
    catch (err) { renderer.appendError(`${tt('assistant.status.stopFailed', 'Stop failed')}: ${err?.message || err}`); }
  }

  async function removeRun(runId) {
    if (!runId) return;
    try {
      const res = await removeAssistantRun(runId, sessionId);
      dock.dropRuns(res?.removed?.length ? res.removed : [runId]);
    } catch (err) {
      renderer.appendError(`${tt('assistant.run.removeFailed', 'Could not remove the run')}: ${err?.message || err}`);
    }
  }

  async function clearFinished() {
    try {
      const res = await clearFinishedAssistantRuns(sessionId);
      dock.dropRuns(res?.removed || []);
    } catch (err) {
      renderer.appendError(`${tt('assistant.run.removeFailed', 'Could not remove the run')}: ${err?.message || err}`);
    }
  }

  /**
   * /stop <target>: the run of this session it names (its id or the start of it, its title, the words
   * of its title: asst-stop.js), and only that one. A target that fits none, or more than one, stops nothing.
   */
  async function stopNamedRun(target) {
    const found = resolveStopTarget(target, dock.getRuns());
    if (found.run && !found.error) return stopRun(found.run.runId);
    if (found.passthrough) return stopRun(found.passthrough); // a full id the tray has not loaded: the server knows
    const name = (run) => `${run.title || run.runId}${run.title ? ` (${String(run.runId).slice(0, 8)})` : ''}`;
    const message = found.error === 'ambiguous'
      ? tt('assistant.slash.stopAmbiguous', '"{target}" matches {count} agents: {list}. Nothing was stopped; name one of them.', { target, count: found.matches.length, list: found.matches.map(name).join(', ') })
      : found.error === 'finished'
        ? tt('assistant.slash.stopFinished', '{name} has already finished.', { name: name(found.run) })
        : tt('assistant.slash.stopNoMatch', 'No agent of this session matches "{target}". Nothing was stopped; /agents lists them.', { target });
    renderer.appendStatus(message);
  }

  async function stopAll() {
    try {
      const res = await killAllAssistantRuns(sessionId);
      const count = Array.isArray(res?.stopped) ? res.stopped.length : null;
      toast(count === null ? tt('assistant.status.stopAllRequested', 'Stopping all dispatched agents…') : plural(tt, 'assistant.status.stopAllDone', count, 'Stopped {count} agent.', 'Stopped {count} agents.'));
    } catch (err) { renderer.appendError(`${tt('assistant.status.stopFailed', 'Stop failed')}: ${err?.message || err}`); }
  }

  async function escalateRun(runId, target) {
    if (!runId) return;
    try {
      const res = await escalateAssistantRun(runId, target || undefined);
      const run = runFromPayload(res) || res?.run;
      if (run) { dock.upsertRun(run); renderer.upsertRunCard(dock.getRun(run.runId) || run); }
      renderer.appendStatus(tt('assistant.status.escalated', 'Escalated {id}.', { id: String(runId).slice(0, 8) }));
      const current = dock.getRun(runId);
      if (current?.escalation) {
        const patched = dock.patchRun(runId, { escalation: { ...current.escalation, started: true } });
        if (patched) renderer.upsertRunCard(patched);
      }
    } catch (err) {
      renderer.appendError(`${tt('assistant.status.escalateFailed', 'Escalation failed')}: ${err?.message || err}`);
    }
  }

  async function readRun(runId) {
    if (!runId) return;
    try {
      let result = null;
      try { result = await getAssistantRunResult(runId); } catch { /* not finished yet */ }
      const payload = result?.result ?? result;
      const run = dock.getRun(runId) || runFromPayload(await getAssistantRun(runId).catch(() => null));
      const head = `**${tt('assistant.run.resultOf', 'Result of')} ${run?.title || String(runId).slice(0, 8)}**`;
      let body = '';
      if (payload && typeof payload === 'object') {
        const bits = [];
        if (payload.status) bits.push(`_${payload.status}_`);
        if (payload.summary) bits.push(payload.summary);
        if (Array.isArray(payload.files) && payload.files.length) bits.push(`${tt('assistant.run.files', 'Files')}: ${payload.files.map(f => `\`${f}\``).join(', ')}`);
        // Image / video creation: each generated file, images shown inline, with its path.
        const media = (Array.isArray(payload.media) ? payload.media : []).filter(m => m?.url && /^\/api\/assistant\/runs\//.test(String(m.url)));
        if (media.length) bits.push(media.map(m => (m.kind === 'image' ? `![](${m.url})\n\`${m.path}\`` : `[${tt('assistant.run.mediaVideoLink', 'Video')}](${m.url}) · \`${m.path}\``)).join('\n\n'));
        if (Array.isArray(payload.follow_ups) && payload.follow_ups.length) bits.push(`${tt('assistant.run.followUps', 'Follow-ups')}:\n${payload.follow_ups.map(f => `- ${f}`).join('\n')}`);
        if (payload.question) bits.push(`**${tt('assistant.run.question', 'Question')}:** ${payload.question}`);
        if (!bits.length && payload.raw) bits.push(String(payload.raw).slice(0, 4000));
        if (!bits.length && payload.text) bits.push(String(payload.text).slice(0, 4000));
        body = bits.join('\n\n');
      } else if (typeof payload === 'string') body = payload.slice(0, 4000);
      if (!body) body = `_${tt('assistant.run.noResult', 'No result yet')}_ · ${run ? fmtRunLine(run) : runId}`;
      renderer.appendAssistantMarkdown(`${head}\n\n${body}`);
      if (run) renderer.upsertRunCard(run, { result: payload && typeof payload === 'object' ? payload : null });
    } catch (err) {
      renderer.appendError(`${tt('assistant.run.readFailed', 'Could not read result')}: ${err?.message || err}`);
    }
  }

  // ── Menus ──
  /**
   * The Sessions menu: New, then every session that holds a chat (the server lists no other). Each row
   * opens its session; its Remove (hover / focus, → from the row, Delete) asks in the row itself, then
   * removes the session for good: its running turn and agents stop (the question says so), every host
   * drops its tab, and the session showing here is replaced by a fresh one, as New does.
   */
  function showSessionsMenu(list) {
    let sessions = (Array.isArray(list) ? list : []).filter(s => s?.id);
    let asking = null; // the id of the row that asks "Remove …?"
    const nameOf = (s) => s.title || s.label || s.id;
    const build = () => {
      const items = [
        { id: 'new', label: tt('assistant.topbar.new', 'New assistant session'), desc: brainLabel(st.brain), icon: ICON_NEW, onSelect: () => newSession(null) },
        { kind: 'separator' },
      ];
      if (!sessions.length) items.push({ kind: 'info', label: tt('assistant.sessions.empty', 'No other sessions') });
      else items.push({ kind: 'header', label: tt('assistant.sessions.recent', 'Recent') });
      for (const s of sessions.slice(0, 30)) {
        const isCurrent = s.id === sessionId;
        const name = nameOf(s);
        if (s.id === asking) { items.push(removeQuestion(s, name, isCurrent)); continue; }
        const b = s.brain && typeof s.brain === 'object' ? s.brain : { provider: s.brain, model: s.model, effort: s.effort };
        items.push({
          kind: 'radio',
          id: s.id,
          label: name,
          desc: [brainLabel(b), relativeTime(s.updatedAt || s.createdAt), s.status].filter(Boolean).join(' · '),
          selected: isCurrent,
          onSelect: () => { if (!isCurrent) openOther(s.id); },
          action: {
            id: `remove:${s.id}`,
            icon: ICON_TRASH,
            label: tt('assistant.sessions.removeNamed', 'Remove “{title}”', { title: name }),
            tooltip: tt('assistant.sessions.remove', 'Remove session'),
            onSelect: () => ask(s.id),
          },
        });
      }
      return items;
    };
    /** "Remove “name”? …" with Remove and Cancel, in place of the row (it still matches the filter by name). */
    const removeQuestion = (s, name, isCurrent) => {
      const runs = Math.max(0, Number(s.activeRuns) || 0);
      const running = isCurrent ? st.running : s.running === true;
      const question = [
        tt('assistant.sessions.removeAsk', 'Remove “{title}” for good?', { title: name }),
        running ? tt('assistant.sessions.removeStopsTurn', 'Its running turn stops.') : '',
        runs ? tt('assistant.sessions.removeStopsAgents', 'Its running agents stop ({count}).', { count: runs }) : '',
      ].filter(Boolean).join(' ');
      return {
        kind: 'buttons',
        id: `ask:${s.id}`,
        className: 'asst-dd-confirm',
        label: question,
        buttons: [
          { id: `remove-yes:${s.id}`, label: tt('assistant.sessions.removeConfirm', 'Remove'), danger: true, keywords: name, keepOpen: true, onSelect: () => confirmRemove(s, isCurrent) },
          { id: `remove-no:${s.id}`, label: tt('common.cancel', 'Cancel'), keywords: name, keepOpen: true, onSelect: () => cancel() },
        ],
      };
    };
    const handle = openMenu(sessionsBtn, {
      title: tt('assistant.topbar.sessions', 'Sessions'),
      items: build(),
      role: 'menu',
      placement: 'below',
      width: 300,
      filter: sessions.length > 8,
      filterPlaceholder: tt('assistant.sessions.filter', 'Filter sessions…'),
      // Esc while a row asks: back to the row, the menu stays open.
      onEscape: () => { if (!asking) return false; cancel(); return true; },
    });
    function ask(id) {
      asking = id;
      handle?.update({ items: build(), focus: `remove-no:${id}` });
    }
    function cancel() {
      const id = asking;
      asking = null;
      handle?.update({ items: build(), focus: id });
    }
    function confirmRemove(s, isCurrent) {
      asking = null;
      const name = nameOf(s);
      const done = (result) => {
        if (result?.ok) return;
        const text = tt('assistant.sessions.removeFailed', 'Could not remove “{title}”: {error}', { title: name, error: result?.error || tt('assistant.errorGeneric', 'Something went wrong') });
        if (destroyed) return;
        renderer.appendError(text);
        announce(text);
      };
      if (isCurrent) {
        // This panel's own session: a fresh one takes its place (as New), then this one goes.
        closeMenu();
        emit('assistant:remove', { sessionId: s.id, fresh: true, brain: st.brain, done });
        return;
      }
      // Another session (open elsewhere or not): its row goes now, and focus stays in the list.
      const at = sessions.findIndex((row) => row.id === s.id);
      sessions = sessions.filter((row) => row.id !== s.id);
      const next = sessions[Math.min(at, sessions.length - 1)];
      handle?.update({ items: build(), focus: next ? next.id : 'new' });
      emit('assistant:remove', { sessionId: s.id, fresh: false, done });
    }
  }

  function engineText() {
    if (!st.engine) return '';
    return `${st.engine}${st.sdkVersion ? ` ${st.sdkVersion}` : ''}`;
  }

  /** Shown in the bar right now (container queries hide controls without touching attributes). */
  function isRendered(node) {
    return !!node && !node.hidden && node.isConnected && node.getClientRects().length > 0;
  }

  /** The toolbar "⋯": whatever the bar cannot show at this width, then conversation actions. */
  function openMore() {
    const fields = picker.fieldSummary().filter((f) => !f.hidden && !isRendered(picker.buttons[f.field]));
    const routeHidden = routeChip.isVisible() && !isRendered(routeChip.el);
    const computerHidden = !computerToggle.el.hidden && !isRendered(computerToggle.el);
    const agentsHidden = !agentsBtn.hidden && !isRendered(agentsBtn);
    const items = [];
    if (fields.length || routeHidden || computerHidden || agentsHidden) {
      items.push({ kind: 'header', label: tt('assistant.toolbar.conversation', 'This conversation') });
      for (const f of fields) {
        items.push({ id: `field-${f.field}`, ...(typeof f.checked === 'boolean' ? { kind: 'check', checked: f.checked } : {}), label: f.label, desc: f.value, icon: f.icon, color: f.color, onSelect: () => picker.openField(f.field, moreBtn) });
      }
      if (routeHidden) {
        items.push({ id: 'route-mode', label: tt('assistant.routes.title', 'Model routing'), desc: routeModeLabel(routeChip.mode(), t), icon: ICON_ROUTE, onSelect: () => routeChip.open(moreBtn) });
      }
      if (computerHidden) {
        items.push({
          kind: 'check',
          id: 'computer',
          label: tt('assistant.computer.use', 'Computer use'),
          // A WhatsApp conversation: the item shows what is in effect and why; picking it explains, never toggles.
          ...(st.computerRemote ? { desc: computerRemoteView(st.computerRemote, t)?.tip || '' } : {}),
          icon: ICON_COMPUTER,
          checked: st.computerRemote ? computerRemoteView(st.computerRemote, t)?.on === true : st.computerEffective,
          disabled: st.desktopSupported === false,
          onSelect: () => setComputerUse(!st.computerEffective),
        });
      }
      if (agentsHidden) {
        items.push({ kind: 'check', id: 'agents', label: tt('assistant.topbar.agents', 'Dispatched agents'), desc: agentsCount.textContent, icon: ICON_AGENTS, checked: dock.isOpen(), onSelect: () => toggleDock() });
      }
      items.push({ kind: 'separator' });
    }
    items.push({ id: 'attach', label: tt('assistant.composer.attach', 'Attach files'), onSelect: () => composer.openFilePicker() });
    items.push({ id: 'compact', label: tt('assistant.topbar.compact', 'Compact context'), onSelect: () => compact() });
    if (routingAvailable()) items.push({ id: 'routes', label: tt('assistant.routes.editor', 'Model routes…'), icon: ICON_ROUTE, onSelect: () => openRoutes() });
    items.push({ id: 'models', label: tt('assistant.models.menu', 'Models…'), onSelect: () => openModels() });
    items.push({ id: 'budget', label: tt('assistant.budget.menu', 'Budget…'), desc: budgetSpendText(st.budget, { t }), onSelect: () => openBudget() });
    items.push({ id: 'clear', label: tt('assistant.topbar.clear', 'Clear transcript'), onSelect: () => clearTranscript() });
    items.push({ id: 'help', label: tt('assistant.topbar.helpShortcuts', 'Help & shortcuts'), onSelect: () => openHelp() });
    items.push({ kind: 'separator' });
    if (engineText()) items.push({ kind: 'info', label: tt('assistant.topbar.engine', 'Engine'), value: engineText() });
    items.push({ kind: 'info', label: tt('assistant.topbar.cost', 'Session cost'), value: fmtCost(totalCost()) || '$0.00' });
    if (Number(st.dispatchUsd) > 0) items.push({ kind: 'info', label: tt('assistant.topbar.agentsCost', 'Agents'), value: fmtCost(st.dispatchUsd) });
    openMenu(moreBtn, { label: tt('assistant.toolbar.more', 'More options'), items, role: 'menu', placement: 'below', width: 280 });
    tip('more', () => document.querySelector('.asst-dd-menu'));
  }

  // Assistant → Models: switch models off (hidden from routing, dispatch and every model menu).
  function openModels(tab = 'available') {
    openModelsManager({
      t,
      tab,
      providerIcon,
      getBrain: () => st.brain,
      onToast: toast,
      onChanged: () => picker.refresh().catch(() => {}),
    }).catch(() => {});
  }

  /** /models list|hide|show: one PATCH, then a short report (the server resolves ids and providers). */
  async function runModelsSlash(parsed, payload) {
    renderer.appendUser(payload.text);
    try {
      if (parsed.action === 'list') {
        // Per provider: how many are on, then every archived id (context variants
        // are their own ids; "not listed" = no provider lists it any more).
        const data = await fetchManageCatalog();
        const lines = Object.entries(data?.models || {}).map(([provider, rows]) => {
          const list = Array.isArray(rows) ? rows : [];
          const archived = Array.isArray(data?.archived?.[provider]) ? data.archived[provider] : [];
          const ids = archived.slice(0, 60).map((a) => `\`${a.id}\`${a.listed ? '' : ` (${tt('assistant.models.notListed', 'not listed')})`}`);
          if (archived.length > ids.length) ids.push(tt('assistant.models.moreArchived', '+{count} more — /models archived', { count: String(archived.length - ids.length) }));
          const on = tt('assistant.models.countOn', '{on} of {total} on', { on: String(list.filter((r) => !r.hidden).length), total: String(list.length) });
          return `- **${provider}** — ${on}; ${tt('assistant.models.tabArchived', 'Archived')}: ${ids.length ? ids.join(', ') : tt('assistant.models.noneHidden', 'none off')}`;
        });
        renderer.appendAssistantMarkdown(`**${tt('assistant.models.title', 'Models')}**\n\n${lines.join('\n')}`);
        return true;
      }
      const res = await patchHiddenModels({ [parsed.action]: parsed.ids, source: 'slash-models' });
      const done = (res?.applied || []).map((a) => `\`${a.provider}/${a.id}\``).join(', ');
      renderer.appendStatus(parsed.action === 'hide'
        ? tt('assistant.models.hiddenNow', 'Switched off: {models}', { models: done })
        : tt('assistant.models.shownNow', 'Switched on: {models}', { models: done }));
      picker.refresh(!res?.opencodeVisibility).catch(() => {});
      return true;
    } catch (err) {
      renderer.appendError(`${tt('assistant.models.saveFailed', 'Could not update the model')}: ${err?.message || err}`);
      return true;
    }
  }

  // Assistant → Budget: one saved amount plus the current session's live split.
  function openBudget() {
    openBudgetEditor({
      t,
      sessionId,
      controller: budgetController,
      onToast: toast,
      onSaved: (res) => { if (res?.session) { st.budget = res.session; renderCost(); } },
    }).catch(() => {});
  }

  function openRoutes() {
    openRoutesEditor({
      t,
      providerIcon,
      getBrain: () => st.brain,
      brainName: () => brainModelLabel(),
      getRouting: () => st.routing,
      onToast: toast,
      onSaved: (routing) => {
        if (routing?.defaultMode) {
          const def = normalizeRouteMode(routing.defaultMode, DEFAULT_ROUTE_MODE);
          st.routing = { ...(st.routing || {}), defaultMode: def, effectiveMode: st.routeMode || def };
          routeChip.render();
        }
        toast(tt('assistant.routes.saved', 'Model routes saved.'));
      },
    }).catch(() => {});
  }

  // ── Help ──
  function openHelp() {
    if (helpModal) { helpModal.remove(); helpModal = null; return; }
    const overlay = el('div', 'asst-modal-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', tt('assistant.help.title', 'Assistant help'));
    const modal = el('div', 'asst-modal');
    modal.innerHTML = `<div class="asst-modal-head"><span class="asst-icon">${ICON_ASSISTANT}</span><span>${esc(tt('assistant.help.title', 'Assistant help'))}</span><button type="button" class="asst-iconbtn asst-modal-close" aria-label="${esc(tt('common.close', 'Close'))}">${ICON_CLOSE}</button></div><div class="asst-modal-body asst-md"></div>`;
    const body = modal.querySelector('.asst-modal-body');
    const keys = [
      `- \`Enter\` — ${tt('assistant.help.keySend', 'send')} · \`Shift+Enter\` — ${tt('assistant.help.keyNewline', 'new line')} · \`Esc\` — ${tt('assistant.help.keyAbort', 'abort the running turn')}`,
      `- ${tt('assistant.help.keyRoute', 'Route card: `1`–`4` choose · `↑`/`↓` move · `Enter` runs · `Esc` cancels')}`,
      `- ${tt('assistant.help.keyComputer', '`Esc` anywhere stops computer control immediately')}`,
      `- ${tt('assistant.help.keyToolbar', 'Toolbar: `←`/`→` move between controls · `Home`/`End` jump to the ends')}`,
      `- ${tt('assistant.help.keyDrop', 'Drop files, memories from the graph or images from the whiteboard onto the composer to attach them.')}`,
    ];
    mdInto(body, `${tt('assistant.help.intro', 'The assistant thinks with the selected brain (Claude, Codex or OpenCode), recalls memories on every turn and can dispatch work to the sidepanel agents.')}\n\n${slashHelpMarkdown((c) => tt(c.descKey, c.desc))}\n\n**${tt('assistant.help.keys', 'Keys')}**\n\n${keys.join('\n')}`);
    overlay.appendChild(modal);
    const returnTo = document.activeElement;
    const close = () => {
      overlay.remove();
      helpModal = null;
      document.removeEventListener('keydown', onKey, true);
      if (returnTo?.isConnected) { try { returnTo.focus({ preventScroll: true }); } catch { /* ignore */ } }
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else e.stopPropagation(); };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    modal.querySelector('.asst-modal-close').addEventListener('click', close);
    document.body.appendChild(overlay);
    helpModal = overlay;
    modal.querySelector('.asst-modal-close').focus();
  }

  // ── Toolbar wiring (right group) ──
  sessionsBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (isMenuOpen(sessionsBtn)) { closeMenu(); return; }
    let list = [];
    // A rename still on its way to a record is in the list this opens: this tab's, another tab's, a closed one's.
    try { await renames.settled(); list = await listAssistantSessions(); } catch { /* server not ready */ }
    if (!destroyed) showSessionsMenu(list);
  });
  function toggleDock() {
    dock.setOpen(!dock.isOpen());
    agentsBtn.setAttribute('aria-pressed', dock.isOpen() ? 'true' : 'false');
  }
  agentsBtn.addEventListener('click', () => toggleDock());
  newBtn.addEventListener('click', () => newSession(null));
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isMenuOpen(moreBtn)) { closeMenu(); return; }
    openMore();
  });
  // The spend chip opens the Budget tab.
  costEl.addEventListener('click', () => openBudget());

  // Esc stops computer control from anywhere, before any other handler runs.
  const onEscCapture = (e) => {
    if (e.key !== 'Escape' || destroyed) return;
    if (computerPanel.isActive()) computerPanel.stop('esc');
  };
  document.addEventListener('keydown', onEscCapture, true);

  // Esc inside the assistant aborts a running turn — after route cards, menus,
  // the slash list and the composer had their turn (they preventDefault), so
  // the same key cancels a card instead of the turn. Both hosts rely on this.
  const onRootKey = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || destroyed || !st.running) return;
    e.preventDefault();
    e.stopPropagation();
    abort();
  };
  // A toolbar placed in the host's header is still part of the assistant.
  const surfaces = root.contains(barEl) ? [root] : [root, barEl];
  surfaces.forEach((node) => node.addEventListener('keydown', onRootKey));

  // Last-used tracking for Apps → Assistant / `a` / Ctrl+A (ui-assistant.js).
  const onFocusIn = () => { if (!destroyed) { emit('assistant:focused', { sessionId, host: hostId }); director.touch(); } };
  surfaces.forEach((node) => node.addEventListener('focusin', onFocusIn));

  // ── Bus ──
  // A panel banner has no transcript row, focus change, sound or effect on the running turn.
  if (!isGuest()) void import('../browser-extension-updates.js').then(({ watchExtensionUpdateMention }) => {
    if (!destroyed) unsubs.push(watchExtensionUpdateMention(t, (text, action) => banner('extension-update', text, { tone: 'info', action })));
  }).catch(error => console.warn('[assistant] Browser extension notice unavailable:', error.message));
  // cli-compat: a Codex or OpenCode that failed SynaBun's check after an update takes no new run; the banner says
  // which, for as long as it holds (cli-compat-watch.js; docs/cli-update-resilience.md).
  if (!isGuest()) void Promise.all([import('../cli-compat-watch.js'), import('../cli-compat-view.js')]).then(([watch, view]) => {
    if (destroyed) return;
    const say = (key, params) => t(`cliCompat.${key}`, params);
    unsubs.push(watch.watchCliCompat((snapshot) => {
      if (destroyed) return;
      const failed = view.failedCliCompat(snapshot.statuses);
      const checking = failed.some((status) => status.checking);
      banner('cli-compat', view.cliCompatBanner(failed, { t: say }), {
        tone: 'error',
        action: failed.length ? {
          label: say(checking ? 'checking' : 'recheck'),
          onClick: () => { if (!checking) for (const status of failed) watch.recheckCliCompat(status.tool).catch(() => {}); },
        } : null,
      });
    }));
  }).catch(error => console.warn('[assistant] CLI check notice unavailable:', error.message));
  unsubs.push(on('sync:assistant:session-updated', (msg) => { const s = msg?.session || msg; if (s?.id === sessionId) applySessionMeta(s); }));
  unsubs.push(on('sync:assistant:budget', (msg) => { if ((msg?.assistantSessionId || msg?.sessionId) === sessionId) budgetController.receiveSession(msg.budget); }));
  unsubs.push(on('sync:assistant:budget-changed', () => budgetController.load()));
  unsubs.push(on('sync:assistant:cost', (msg) => { if (!msg?.assistantSessionId || msg.assistantSessionId === sessionId) applyCost(msg); }));
  unsubs.push(on('sync:assistant:mailbox', (msg) => {
    if (msg?.assistantSessionId !== sessionId) return;
    const draw = () => renderer.appendMailbox(msg.items || msg.events || []);
    // Something happened in a tab whose conversation still waited for idle time: it loads now, and the
    // mailbox goes under its history (loadConversation, below).
    loadConversation();
    if (afterLoad) afterLoad.push(draw);
    else draw();
  }));
  unsubs.push(on('sync:assistant:permission-request', (msg) => {
    const run = runFromPayload(msg);
    const runId = msg?.runId || run?.runId || null;
    const owned = (msg?.assistantSessionId || run?.assistantSessionId) === sessionId || (runId && dock.getRun(runId));
    if (!owned) return;
    const requestId = msg.request_id || msg.requestId || msg.request?.requestId;
    if (!requestId || controls.has(String(requestId))) return;
    const provider = msg.provider || dock.getRun(runId)?.provider || null;
    showControl({ request_id: requestId, request: msg.request, provider, runId }, { runId, provider });
  }));
  unsubs.push(on('sync:assistant:permission-resolved', (msg) => {
    const requestId = msg?.request_id || msg?.requestId;
    if (requestId) lockControl(requestId, resolvedLabel(msg.resolvedBy));
  }));
  // What this session's workers do right now (Claude and Codex workers stream their events to the page,
  // OpenCode workers a compact copy of their tool calls: lib/opencode-worker-activity.js):
  // their stages and the tray's scenes follow the current call.
  unsubs.push(on('sync:sidepanel:provider-event', (msg) => {
    const runId = msg?.run?.runId;
    if (!runId || !dock.getRun(runId)) return;
    // A steered run's next turn begins: "Steering…" goes, it works as usual.
    const evType = msg.event?.type;
    if (evType === 'turn_started' || evType === 'turn.started' || (evType === 'system' && msg.event?.subtype === 'init')) steer.onTurnStarted(runId);
    if (steer.onSteered(msg.event ? { ...msg.event, runId } : null)) return;
    const activity = activityOf(msg.event);
    // The steer's turn shows something (text, a call, thinking): "Steering…" goes.
    steer.onRunOutput(runId, msg.event, activity);
    if (!activity) return;
    const stamped = { ...activity, at: Date.now() };
    renderer.setRunActivity(runId, stamped);
    dock.setRunActivity(runId, stamped);
  }));
  // A run of this session steered (here, in another window, by the brain's agent_send steer:true): "Steering…" and
  // the notice, once. The run event may come on its own or inside a dispatch update.
  for (const name of ['sync:assistant:steered', 'sync:assistant:run-steered', 'sync:assistant:dispatch']) {
    unsubs.push(on(name, (msg) => {
      const owned = !msg?.assistantSessionId || msg.assistantSessionId === sessionId;
      if (owned) steer.onSteered(name === 'sync:assistant:dispatch' ? msg : { ...msg, type: 'steered' });
    }));
  }
  unsubs.push(on('sync:assistant:desktop', (msg) => computerPanel.applyDesktop(msg)));
  unsubs.push(on('sync:assistant:desktop-setup', (msg) => computerPanel.applySetup(msg)));
  // Models switched on/off elsewhere: the open Models manager reloads (the menus drop their cache on their own).
  unsubs.push(on('sync:assistant:hidden-models-changed', (msg) => {
    refreshModelsManager();
    // A switch the Assistant made (agent_models), in any conversation: this window says so. The conversation it
    // was made in already carries the line; a model never changes without the user seeing it.
    const said = assistantSwitchText(msg, { ownSession: st.sessionId || sessionId || '' });
    if (said && visible()) toast(said);
  }));
  unsubs.push(on('sync:opencode:hidden-models-changed', () => refreshModelsManager()));
  unsubs.push(on('sync:assistant:routing-changed', (msg) => {
    const routing = msg?.routing || msg;
    const def = normalizeRouteMode(routing?.defaultMode, null);
    if (!def) return;
    st.routing = { ...(st.routing || {}), defaultMode: def, effectiveMode: st.routeMode || def };
    routeChip.render();
  }));
  // The global Admin sandbox setting changed in some window (this one included): every panel shows it.
  unsubs.push(on('sync:agents:admin-sandbox-changed', (msg) => {
    if (typeof msg?.adminSandbox !== 'boolean' || msg.adminSandbox === st.adminSandbox) return;
    st.adminSandbox = msg.adminSandbox;
    picker.render();
  }));
  // The worker sandbox changed in some window, in Settings or in another panel: every panel shows it.
  unsubs.push(on('sync:agents:worker-guard-changed', (msg) => { workerSandbox?.apply(msg?.mode); }));
  unsubs.push(on('session:info', () => updateGuest()));
  unsubs.push(on('permissions:changed', () => updateGuest()));

  function updateGuest() {
    composer.setDisabled(guestBlocked(), tt('assistant.composer.guestBlocked', 'Assistant access is disabled by the host'));
  }

  // ── Rehydration ──
  /**
   * The server no longer has this session: a draft it dropped (a restart before its first prompt, a
   * page away too long) or one removed while this page missed the broadcast. The tab closes; one that
   * was showing with no chat in it is replaced by a fresh session (asst-hosts.js gone), never left dead.
   */
  let gone = false;
  function sessionGone() {
    if (gone || destroyed) return;
    gone = true;
    sock.close();
    emit('assistant:gone', { sessionId, fresh: visible() && unused(), brain: st.brain });
  }

  async function rehydrate({ force = false, openUiSurfaceIds } = {}) {
    try {
      const data = await getAssistantSession(sessionId);
      const meta = data?.session || data;
      applySessionMeta(meta);
      const transcript = data?.transcript || data?.messages || meta?.transcript || [];
      if (force) renderer.clear();
      if (Array.isArray(transcript) && transcript.length) renderer.renderTranscript(transcript);
      renderer.reconcileUiForms(openUiSurfaceIds);
      renderer.showEmpty(); // no-op once the transcript has rows
      // A conversation with nothing in it yet may be greeted; a restored one never is.
      if (Array.isArray(transcript) && !transcript.length && !(Number(meta?.turns) > 0)) renderer.offerGreeting();
      for (const run of (Array.isArray(data?.runs) ? data.runs : [])) dock.upsertRun(run);
      // Run cards are not journaled: the runs the tray fetched come back into the transcript, next to the
      // calls that dispatched them, and a worker that still works is live at once (its stage, its route line).
      dock.ready.then(() => { if (!destroyed) renderer.restoreRuns(dock.getRuns()); });
    } catch (err) {
      if (err?.status === 404) { sessionGone(); return; }
      console.warn('[assistant] could not restore the conversation', err);
      renderer.showEmpty();
    }
  }

  // ── Boot ──
  syncTabLabel(); // legacy "Assistant 11" / first-prompt tab labels become "SynaBun"
  renderCost();
  renderStatus();
  updateGuest();
  host.setBrain?.(st.brain);
  if (session && typeof session === 'object') applySessionMeta(session);
  else applyFeatures();
  // The conversation: read, drawn, then connected. At once for the tab that is on screen and for a session
  // that is at work; a quiet tab nobody looks at (a restored tab behind the one showing, every tab of a closed
  // panel) waits for its turn in the page's idle time, or for being shown, whichever is first. All of them
  // used to do it in the page's start, one transcript after another in the same tasks (95 ms of them).
  // The order inside is what it always was (rehydrate, then the socket), so nothing is drawn before the
  // history; only when it starts changed.
  let loadStarted = false;
  let cancelIdleLoad = null;
  // While a conversation that waited is being read: what was asked of the tab meanwhile and draws a row (a
  // prompt handed to it as it is shown). It runs after the history, never above it. null otherwise: a tab
  // that loaded at once takes a prompt at once, as it always did.
  let afterLoad = null;
  function loadConversation() {
    if (loadStarted || destroyed) return;
    loadStarted = true;
    if (cancelIdleLoad) afterLoad = [];
    cancelIdleLoad?.();
    cancelIdleLoad = null;
    rehydrate().finally(() => {
      const held = afterLoad;
      afterLoad = null;
      if (destroyed || gone) return;
      probeFeatures();
      applyLastUsedRouteMode();
      applyLastUsedTestDensity();
      applyLastUsedAgentDensity(); // agents-p4
      sock.connect();
      for (const run of held || []) {
        try { run(); } catch (err) { console.error('[assistant] a request held for the conversation failed', err); }
      }
    });
  }
  if (conversationCanWait({ visible: visible(), session })) {
    cancelIdleLoad = idleQueue().add(loadConversation);
    // A quiet session whose agents are still at work is not quiet: the tray knows once it has read its runs.
    dock.ready.then(() => {
      const counts = dock.counts();
      if (Number(counts?.active) > 0 || Number(counts?.attention) > 0) loadConversation();
    }).catch(() => {});
  } else {
    loadConversation();
  }
  fetchUsage();
  budgetController.load();

  const controller = {
    sessionId,
    el: root,
    getBrain: () => st.brain,
    setBrain: (b, meta) => applyBrain(b, meta || { requiresSwitch: false, field: 'external' }),
    getTitle: () => st.title,
    /** A rename (the host's tab, float header or ✎), or with `restored` the name a host puts back when it mounts a renamed tab. */
    setTitle: (text, { restored = false } = {}) => {
      const next = String(text || '').trim();
      if (!next) return;
      const from = restored ? next : st.title; // a restored name has none to go back to
      st.userRenamed = next !== defaultTitle; // the default name is no rename
      setTitle(next);
      saveRename(from, restored);
    },
    isRunning: () => st.running,
    isConnected: () => st.connected,
    send: (text, extra = {}) => {
      const go = () => submit({ text: String(text ?? ''), images: extra.images || [], files: extra.files || [], uploads: extra.uploads || [], memories: extra.memories || [] });
      loadConversation();
      if (afterLoad) { afterLoad.push(go); return undefined; } // its history is on its way: the prompt goes under it
      return go();
    },
    abort,
    compact,
    newSession,
    resume,
    setRouteMode: (mode) => setRouteMode(mode),
    setComputerUse: (enabled) => setComputerUse(enabled),
    /**
     * What the Workspace tour presents on (public/shared/tour/): this panel's own board,
     * its controls and its director, while the empty state shows its character and nothing
     * runs. null otherwise (the tour then uses a session-free preview).
     */
    tourHost() {
      const hero = renderer.mascot();
      if (destroyed || st.running || hero?.kind !== 'hero' || hero.parked?.()) return null;
      return {
        root, transcript: transcriptEl, announcer, bar: barEl, renderer, director, composer,
        live: true,
        computer: computerAvailable(),
        refreshStarters: () => renderer.refreshEmpty(),
        focusComposer: () => composer.focus(),
      };
    },
    attachMemory: (node) => composer.addMemory(node),
    attachImageDataUrl: (dataUrl, name) => composer.addImageDataUrl(dataUrl, name),
    insertText: (text) => composer.insertText(text),
    /** A file path from the explorer ("send to panel") → the composer, as inline code. */
    attachPath: (path) => { if (path) { composer.insertText(`\`${path}\` `); composer.focus(); } },
    /** The server's name for the conversation (the user's rename, else the first prompt): tooltips. */
    getConversationTitle: () => st.sessionTitle || '',
    /** The session's status as its host shows it: the brain's own with its dispatched agents' (sessionStatus). */
    getStatus: () => st.shownStatus || 'idle',
    focus: () => composer.focus(),
    onShown: () => { loadConversation(); syncTabLabel(); renderer.scrollEnd(true); if (visible()) composer.focus(); director.touch(); rebuildBg(); },
    /** The tab is wanted (shown, or about to be used): its conversation loads now instead of in idle time. */
    wake: () => loadConversation(),
    onHidden: () => { closeMenu(); picker.close(); director.stopTyping(); },
    counts: () => dock.counts(),
    destroy: ({ closeServer = false } = {}) => {
      if (destroyed) return;
      try { bg?.dispose({ forget: closeServer }); } catch { /* ignore */ }
      destroyed = true;
      cancelIdleLoad?.();
      cancelIdleLoad = null;
      shellTracker?.destroy();
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
      clearTimeout(announceTimer);
      if (replay) { clearTimeout(replay.timer); replay = null; }
      closeBudgetEditor(budgetController);
      emptyBudgetChip?.destroy();
      budgetController.destroy();
      director.destroy();
      usage.destroy();
      clearTimeout(limitTimer);
      try { storage.setItem(tabStorageKey(sessionId), JSON.stringify(serializeTabState(st))); } catch { /* ignore */ }
      unsubs.forEach(off => { try { off(); } catch { /* ignore */ } });
      document.removeEventListener('keydown', onEscCapture, true);
      surfaces.forEach((node) => { node.removeEventListener('keydown', onRootKey); node.removeEventListener('focusin', onFocusIn); });
      // Its own menu closes; another panel's stays open (its Sessions menu may be what removed this session).
      const menuAnchor = currentMenuAnchor();
      if (!menuAnchor || !menuAnchor.isConnected || root.contains(menuAnchor) || barEl.contains(menuAnchor)) closeMenu();
      closeFrameLightbox();
      if (helpModal) { helpModal.remove(); helpModal = null; }
      for (const card of routeCards.values()) card.destroy();
      routeCards.clear();
      routeReplay.clear();
      sock.close();
      roving.destroy();
      picker.destroy();
      routeChip.destroy();
      computerToggle.destroy();
      computerPanel.destroy();
      dock.destroy();
      composer.destroy();
      markSettle.dispose();
      rowWatcher.disconnect();
      renderer.destroy();
      barEmpty.disconnect();
      barEl.remove(); // it may live in the host's header
      root.remove();
      if (closeServer) {
        closeAssistantSession(sessionId).catch(() => {});
        try { storage.removeItem(tabStorageKey(sessionId)); } catch { /* ignore */ }
      }
    },
  };
  return controller;
}
