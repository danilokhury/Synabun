import { initDetachedAgentSessions } from './ui-sidepanel-sessions.js';
// ═══════════════════════════════════════════
// SynaBun Neural Interface — Navbar
// Initializes right-side icon buttons and menubar action buttons. The memory map is 3D only.
// Menu items (View, Graph, Bookmarks, Layouts) are handled by ui-menubar.js.
// ═══════════════════════════════════════════

import { state, emit, on } from './state.js';
import { KEYS } from './constants.js';
import { storage } from './storage.js';
import { t } from './i18n.js';
import { loadIfaceConfig, saveIfaceConfig, applyIfaceConfig } from './iface-config.js';
import { registerAction } from './ui-keybinds.js';
import { startTutorial } from './ui-tutorial.js';
import { toggleClaudePanel, isClaudePanelOpen } from './claude-panel-lazy.js';
import { toggleCodexPanel, isCodexPanelOpen } from './ui-codex-panel.js';
import { toggleOpencodePanel, isOpencodePanelOpen } from './ui-opencode-panel-v2.js';
import { toggleAntigravityPanel, isAntigravityPanelOpen } from './ui-antigravity-panel.js';
import { toggleMaritacaPanel, isMaritacaPanelOpen } from './ui-maritaca-panel.js';
import { toggleAssistantPanel, isAssistantPanelOpen, initAssistantPanel } from './ui-assistant-panel.js';
import { initAssistant } from './ui-assistant.js';
import { toggleSessionMonitor, fetchLoopsForBadge, fetchNotificationsForBadge } from './ui-sessions.js';
import { toggleImageGallery } from './ui-image-gallery.js';
import { toggleScheduleQueue } from './ui-schedule-queue.js';
import { initUpdate } from './ui-update.js';
import { initToolUpdates } from './ui-tool-updates.js';
import { initCrashNotice } from './ui-crash-notice.js';
import { initOwnerAuthorityNotice } from './ui-owner-authority.js';
import { initOwnerAccessNotice } from './ui-owner-access.js';
import { initSidepanelTrayPlaceholders } from './ui-sidepanel-tray.js';
import { initDesktopTitleBar } from './desktop-titlebar.js';
import { initToprightOverflow } from './ui-topright-overflow.js';
import { autoCloseNativeLoopTab } from './ui-native-loop-router.js';
import { initTrayAutoClose } from './tray-auto-close.js';
import { initTrayColumns } from './ui-tray-columns.js';

const $ = (id) => document.getElementById(id);

export function initNavbar() {
  initDetachedAgentSessions();
  // ── Claude panel toggle (topright workspace toolbar) ──
  const assistantPanelBtn = $('topright-assistant-panel-btn');
  const claudePanelBtn = $('topright-claude-panel-btn');
  const codexPanelBtn = $('topright-codex-panel-btn');
  const opencodePanelBtn = $('topright-opencode-panel-btn');
  const antigravityPanelBtn = $('topright-antigravity-panel-btn');
  const maritacaPanelBtn = $('topright-maritaca-panel-btn');
  initSidepanelTrayPlaceholders();
  // The Assistant: shared host wiring (terminal tab + sidepanel), then the
  // sidepanel host, which restores its saved tabs as tray pills.
  initAssistant();
  initAssistantPanel();

  const agentPanels = {
    assistant: {
      isOpen: isAssistantPanelOpen,
      toggle: toggleAssistantPanel,
      button: assistantPanelBtn,
    },
    claude: {
      isOpen: isClaudePanelOpen,
      toggle: toggleClaudePanel,
      button: claudePanelBtn,
    },
    codex: {
      isOpen: isCodexPanelOpen,
      toggle: toggleCodexPanel,
      button: codexPanelBtn,
    },
    opencode: {
      isOpen: isOpencodePanelOpen,
      toggle: toggleOpencodePanel,
      button: opencodePanelBtn,
    },
    antigravity: {
      isOpen: isAntigravityPanelOpen,
      toggle: toggleAntigravityPanel,
      button: antigravityPanelBtn,
    },
    maritaca: {
      isOpen: isMaritacaPanelOpen,
      toggle: toggleMaritacaPanel,
      button: maritacaPanelBtn,
    },
  };

  function syncAgentPanelButtons() {
    for (const panel of Object.values(agentPanels)) {
      panel.button?.classList.toggle('active', !!panel.isOpen());
    }
  }

  async function toggleAgentPanel(target) {
    const selected = agentPanels[target];
    if (!selected) return;

    await selected.toggle();
    syncAgentPanelButtons();
  }

  if (assistantPanelBtn) {
    assistantPanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('assistant');
    });
  }
  registerAction('toggle-assistant-panel', () => toggleAgentPanel('assistant'));
  on('assistant-panel:visibility', () => syncAgentPanelButtons());
  if (claudePanelBtn) {
    claudePanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('claude');
    });
    registerAction('toggle-claude-panel', () => claudePanelBtn.click());
  }
  if (codexPanelBtn) {
    codexPanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('codex');
    });
    on('codex-panel:visibility', (visible) => {
      codexPanelBtn.classList.toggle('active', !!visible);
      syncAgentPanelButtons();
    });
  }
  if (opencodePanelBtn) {
    opencodePanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('opencode');
    });
    on('opencode-panel:visibility', (visible) => {
      opencodePanelBtn.classList.toggle('active', !!visible);
      syncAgentPanelButtons();
    });
  }
  if (antigravityPanelBtn) {
    antigravityPanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('antigravity');
    });
    on('antigravity-panel:visibility', (visible) => {
      antigravityPanelBtn.classList.toggle('active', !!visible);
      syncAgentPanelButtons();
    });
  }
  if (maritacaPanelBtn) {
    maritacaPanelBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await toggleAgentPanel('maritaca');
    });
    on('maritaca-panel:visibility', (visible) => {
      maritacaPanelBtn.classList.toggle('active', !!visible);
      syncAgentPanelButtons();
    });
  }
  on('claude-panel:visibility', () => syncAgentPanelButtons());
  on('opencode-child:visibility', () => syncAgentPanelButtons());

  // ── Sidebar close button ──
  const sidebar = $('category-sidebar');
  const sidebarClose = $('sidebar-close');
  if (sidebarClose && sidebar) {
    sidebarClose.addEventListener('click', () => {
      sidebar.style.display = 'none';
      emit('sidebar:closed');
    });
  }

  // ── Settings ──
  // Note: Settings button click is handled by initSettings() in ui-settings-entry.js (re-exported by ui-settings.js).
  // Do NOT add a click handler here — it would cause duplicate openSettingsModal() calls.

  // ── Trash ──
  // Note: Trash button click is handled by initTrash() in ui-trash.js.
  // Do NOT add a click handler here — it would conflict with the toggle logic.

  // ── Visualization toggle ──
  const vizBtn = $('titlebar-viz-toggle');
  const searchWrapper = $('search-wrapper');
  if (vizBtn) {
    const cfg = loadIfaceConfig();
    const vizOn = cfg.visualizationEnabled !== false;
    vizBtn.classList.toggle('active', vizOn);
    if (searchWrapper) searchWrapper.classList.toggle('viz-hidden', !vizOn);

    vizBtn.addEventListener('click', () => {
      const cfg = loadIfaceConfig();
      cfg.visualizationEnabled = !cfg.visualizationEnabled;
      applyIfaceConfig(cfg);
      saveIfaceConfig(cfg);
      vizBtn.classList.toggle('active', cfg.visualizationEnabled);
      if (searchWrapper) searchWrapper.classList.toggle('viz-hidden', !cfg.visualizationEnabled);
    });

    on('viz:toggle', (enabled) => {
      vizBtn.classList.toggle('active', enabled);
      if (searchWrapper) searchWrapper.classList.toggle('viz-hidden', !enabled);
    });

    registerAction('toggle-focus-mode', () => vizBtn.click());
  }

  // ── Notifications drawer toggle ──
  const sessionsBtn = $('titlebar-sessions-btn');
  const notifCountEl = $('titlebar-notifications-count');
  if (sessionsBtn) {
    sessionsBtn.addEventListener('click', () => {
      toggleSessionMonitor();
      sessionsBtn.classList.toggle('active');
    });
    // Sync button state when window is closed via its own close button or backdrop
    on('session-monitor:closed', () => sessionsBtn.classList.remove('active'));
    registerAction('toggle-session-monitor', () => sessionsBtn.click());

    // Live count badge for the Notifications drawer (rulesets, SynaBun, CLI)
    on('notifications:updated', (data) => {
      const count = data?.unreadCount || 0;
      if (notifCountEl) {
        notifCountEl.textContent = count > 0 ? String(count) : '';
        notifCountEl.hidden = count === 0;
      }
      sessionsBtn.dataset.tooltip = count > 0
        ? `Notifications · ${count} update${count === 1 ? '' : 's'}`
        : 'Notifications';
    });

    // Bootstrap ruleset version fetch so the badge populates without the user
    // ever opening the drawer. Periodic refresh as a fallback alongside loops.
    fetchNotificationsForBadge().catch(() => {});
    setInterval(() => {
      if (document.hidden) return;
      fetchNotificationsForBadge().catch(() => {});
    }, 5 * 60 * 1000);
  }

  // ── Image gallery toggle ──
  const galleryBtn = $('titlebar-gallery-btn');
  if (galleryBtn) {
    galleryBtn.addEventListener('click', () => {
      toggleImageGallery();
      galleryBtn.classList.toggle('active');
    });
    on('image-gallery:closed', () => galleryBtn.classList.remove('active'));
    registerAction('toggle-image-gallery', () => galleryBtn.click());
  }

  // ── Schedule queue toggle ──
  const queueBtn = $('titlebar-queue-btn');
  if (queueBtn) {
    queueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleScheduleQueue();
    });
    registerAction('toggle-schedule-queue', () => queueBtn.click());
  }

  // ── Cost tracker dock button ──
  const costBtn = $('titlebar-cost-btn');
  if (costBtn) {
    costBtn.addEventListener('click', () => emit('cost:dock-toggle'));
    // Update label when cost changes
    on('cost:updated', (data) => {
      if (!data) return;
      const label = costBtn.querySelector('.bar-cost-label');
      if (label && typeof data.sessionCost === 'number') {
        label.textContent = '$' + data.sessionCost.toFixed(2);
      }
    });
    on('cost:dock-state', (docked) => {
      costBtn.classList.toggle('active', docked);
    });
  }

  // Bootstrap stale-loop badge state for the Notifications drawer's Loops tab
  // (the dedicated titlebar alert button was removed; loops still surface via
  // the Notifications drawer count + Loops tab).
  fetchLoopsForBadge().catch(() => {});
  setInterval(() => {
    if (document.hidden) return;
    fetchLoopsForBadge().catch(() => {});
  }, 30000);

  // ── Tutorial toggle (?) ──
  const tutBtn = $('titlebar-tutorial-btn');
  if (tutBtn) {
    tutBtn.addEventListener('click', (event) => { event.stopPropagation(); startTutorial(true); });
  }

  // ── Fullscreen button ──
  const fsBtn = $('titlebar-fullscreen-btn');
  if (fsBtn) {
    const enterIcon = '<svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
    const exitIcon = '<svg viewBox="0 0 24 24"><path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10l7-7"/><path d="M3 21l7-7"/></svg>';

    function updateFsIcon() {
      const isFs = !!document.fullscreenElement;
      fsBtn.innerHTML = isFs ? exitIcon : enterIcon;
      fsBtn.classList.toggle('active', isFs);
      // Lock height so macOS menu bar overlays instead of pushing content down
      if (isFs) {
        document.body.classList.add('is-fullscreen');
        document.documentElement.style.setProperty('--fs-locked-height', window.screen.height + 'px');
      } else {
        document.body.classList.remove('is-fullscreen');
        document.documentElement.style.removeProperty('--fs-locked-height');
      }
    }

    fsBtn.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else {
          await document.documentElement.requestFullscreen();
        }
      } catch (err) {
        console.warn('Fullscreen toggle failed:', err);
      }
    });

    document.addEventListener('fullscreenchange', updateFsIcon);
  }

  // ── Window Controls Overlay (PWA standalone) ──
  // Toggles body.wco-active when the overlay chevron is clicked (traffic lights move into content).
  // Inside the SynaBun desktop app the bar is the window's title bar, and desktop-titlebar.js does this and more.
  if (!initDesktopTitleBar() && 'windowControlsOverlay' in navigator) {
    const wco = navigator.windowControlsOverlay;
    const updateWco = () => document.body.classList.toggle('wco-active', wco.visible);
    updateWco();
    wco.addEventListener('geometrychange', updateWco);
  }

  // ── Clock ──
  const clockEl = $('titlebar-clock');
  if (clockEl) {
    function updateClock() {
      const now = new Date();
      const h = now.getHours().toString().padStart(2, '0');
      const m = now.getMinutes().toString().padStart(2, '0');
      clockEl.textContent = `${h}:${m}`;
    }
    updateClock();
    setInterval(() => { if (!document.hidden) updateClock(); }, 15000);
    // Catch up immediately on return so the clock is never stale
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updateClock(); });
  }

  // ── The workspace tools toggle (#topright-tools-btn) ──
  // A plain on/off button for the dock (the workspace switcher and the tools), remembered across reloads. The agent
  // buttons and the session pills stay where they are either way. A menu the dock had open closes with it.
  const controls = $('topright-controls');
  const toolsBtn = $('topright-tools-btn');
  if (controls && toolsBtn) {
    const showTools = (shown) => {
      if (!shown) emit('panel:close-all-dropdowns');
      controls.classList.toggle('tools-hidden', !shown);
      const label = t(shown ? 'toolbar.hideTools' : 'toolbar.showTools');
      toolsBtn.dataset.tooltip = label;
      toolsBtn.setAttribute('aria-label', label);
      toolsBtn.setAttribute('aria-expanded', String(shown));
    };
    showTools(storage.getItem(KEYS.TOPRIGHT_TOOLS_HIDDEN) !== 'true');
    toolsBtn.addEventListener('click', () => {
      const shown = controls.classList.contains('tools-hidden');
      showTools(shown);
      storage.setItem(KEYS.TOPRIGHT_TOOLS_HIDDEN, String(!shown));
    });
  }

  // ── The whiteboard rail toggle (#wb-hide-btn ↔ #toolbar-show-btn) ──
  // Hides the whiteboard tool rail (#wb-toolbar, Focus Mode) behind a SynaBun logo button above the console button
  // (#term-peek-dock). The workspace toolbar and the session pills (#term-minimized-tray) stay. Remembered across reloads.
  const wbRail = $('wb-toolbar');
  const hideBtn = $('wb-hide-btn');
  const showBtn = $('toolbar-show-btn');
  if (wbRail && hideBtn && showBtn) {
    const setRailHidden = (hidden) => {
      wbRail.classList.toggle('wb-rail-hidden', hidden);
      wbRail.toggleAttribute('inert', hidden);
      hideBtn.setAttribute('aria-pressed', String(hidden));
      showBtn.setAttribute('aria-pressed', String(!hidden));
      showBtn.hidden = !hidden;
    };
    setRailHidden(storage.getItem(KEYS.WHITEBOARD_TOOLBAR_HIDDEN) === 'true');
    const toggle = (hidden) => {
      setRailHidden(hidden);
      storage.setItem(KEYS.WHITEBOARD_TOOLBAR_HIDDEN, String(hidden));
      (hidden ? showBtn : hideBtn).focus({ preventScroll: true });
    };
    hideBtn.addEventListener('click', () => toggle(true));
    showBtn.addEventListener('click', () => toggle(false));
  }

  // ── One row, always: what does not fit the band goes into the ⋯ menu ──
  initToprightOverflow();

  // A pill keeps its width on hover. The tooltip shows its full name unless the producer supplies its own.
  const tray = $('term-minimized-tray');
  if (controls && tray?.parentElement === controls) {
    initTrayColumns(tray, storage);
    initTrayAutoClose(tray, $('topright-auto-close-btn'), storage, t, autoCloseNativeLoopTab);
    const nameTips = (records) => {
      if (records && !records.some(({ target }) => {
        const element = target.nodeType === 1 ? target : target.parentElement;
        return element && !element.closest('.tray-col-head');
      })) return;
      for (const pill of tray.children) {
        if (pill.classList.contains('tray-col-head')) continue;
        const name = pill.querySelector('.term-minimized-pill-label')?.textContent.trim() || '';
        if (pill.hasAttribute('data-tooltip') && pill.dataset.tooltip !== pill.dataset.nameTip) {
          delete pill.dataset.nameTip;
        } else if (name) {
          pill.dataset.tooltip = name;
          pill.dataset.nameTip = name;
        } else if (pill.dataset.nameTip != null) {
          pill.removeAttribute('data-tooltip');
          delete pill.dataset.nameTip;
        }
      }
    };
    new MutationObserver(nameTips).observe(tray, { childList: true, subtree: true, characterData: true });
    nameTips();
  }

  // "Hide all toolbars" is gone: whoever had it on gets every toolbar back, and its key goes with it.
  try { localStorage.removeItem('synabun-toolbar-collapsed'); } catch { /* storage refused: nothing to clear */ }

  // ── Update alert ──
  initUpdate();
  initToolUpdates();
  // ── The notice after an automatic restart (the server crashed and its supervisor started it again) ──
  initCrashNotice();
  // ── The notice that launches keep failing on a browser profile (one per profile, not one per run). It loads
  //    once the page is idle: nothing before the page is shown waits for it (tests/boot-critical-path.test.mjs),
  //    and it asks the server as it starts, so a notice raised meanwhile is not missed. The idle wait has a
  //    timeout: a page left in a hidden tab may never be idle, and still loads it within a few seconds ──
  const LAUNCH_BLOCK_NOTICE_WITHIN_MS = 3000;
  const whenIdle = typeof window.requestIdleCallback === 'function'
    ? (run) => window.requestIdleCallback(run, { timeout: LAUNCH_BLOCK_NOTICE_WITHIN_MS })
    : (run) => setTimeout(run, 1200);
  whenIdle(() => {
    import('./ui-freeze-diagnostics.js').then((notice) => notice.initFreezeDiagnostics()).catch(() => {});
    import('./ui-launch-block-notice.js').then((notice) => notice.initLaunchBlockNotice()).catch(() => {});
    // The notice that an updated Codex or OpenCode failed SynaBun's check (docs/cli-update-resilience.md).
    import('./ui-cli-compat-notice.js').then((notice) => notice.initCliCompatNotice()).catch(() => {});
  });
  // ── The banner while the server cannot identify its callers (macOS: the owner's actions are paused, 503) ──
  initOwnerAuthorityNotice();
  // ── The banner on a page the server refuses the owner's access (SynaBun's automation browser opened it) ──
  initOwnerAccessNotice();
}
