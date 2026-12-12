// ═══════════════════════════════════════════
// SynaBun Neural Interface — Loading Overlay
// Health check, server start, server-offline retry, command copy,
// and the restart the user asked for (the same screen, one more reason)
// ═══════════════════════════════════════════

import { fetchHealth, startHealth } from './api.js';
import { emit, on } from './state.js';
import { t } from './i18n.js';
import { concealOverlay, revealOverlay } from './loading-teardown.js';
import {
  START_LIMITS, START_STORAGE, createStartBridge, fetchStartBeacon, isMacPlatform, isWindowsPlatform,
  manualStartCommands, openStartLink, startBeaconTarget, startButtonUsable, startStatusView,
} from './start-bridge.js';
// Imported with the app, not when it is needed: once the server is down
// nothing more can be fetched, and that is exactly when the overlay wants it.
import { createMascot } from './synabun-mascot.js';
import { isDesktopApp } from './desktop-bridge.js';
import { createServerPresence, probeFailureKind } from './server-presence.js';

const $ = (id) => document.getElementById(id);
const diagnose = (event, data) => window.synabunLoadingDiagnostics?.record(event, data);

// ── Internal refs (resolved once on init) ──
let _statusDot = null;
let _initCallback = null;
// The server-offline state: watches for the server and owns the Start button.
let _offlineBridge = null;
// The title the overlay was given for "offline" (a start replaces it while it runs).
let _offlineTitle = '';
// The mascot rig in the overlay, mounted the first time the server is offline.
let _mascot = null;
// The overlay was put over the running app for a restart. Everything the page
// held (sockets, terminals, panel sessions) was the old server's, so once the
// server is back the page loads again instead of carrying on.
let _restartShown = false;
let currentBoot = '';
let appWasVisible = false;
let reloadPending = false;
// The tab's title from before the restart, for when it is refused.
let _restartTitle = null;

// What the mascot does for each thing the page knows about a start
// (startStatusView's `mascot`), as poses of the shared rig.
const MASCOT_POSE = {
  asleep: 'sleep',
  waking: 'wait',
  working: 'think',
  ready: 'success',
  failed: 'error',
  stalled: 'offline',
};

function stored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

// Inside the desktop app the app starts and restarts its server itself: no
// Start button, no command to type. The sentences of a start that point at
// them say what to do in the app instead (desktop.offline.* in i18n).
const DESKTOP_LINES = { stalled: 'stalled', restartStalled: 'stalled', gaveUp: 'stalled', failedHint: 'failedHint' };

function desktopLine(line) {
  const key = isDesktopApp() ? DESKTOP_LINES[line.key] : null;
  return key ? t(`desktop.offline.${key}`) : '';
}

/** The command box under the overlay: a terminal command, which the desktop app has no use for. */
function showStartCommand(show) {
  const $box = $('loading-server-cmd-box');
  if ($box) $box.style.display = show ? '' : 'none';
}

// ═══════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════

/**
 * Show an error state on the loading overlay.
 * @param {string}  title         Main heading text
 * @param {string}  sub           Subtitle / description
 * @param {boolean} canStart      Whether to show the "Start" action button
 * @param {boolean} serverOffline Whether to show the server-offline UI (mascot + command)
 */
export function showLoadingError(title, sub, canStart, serverOffline) {
  const $overlay = $('loading-overlay');
  if (!$overlay) return;

  if (window.synabunLoadingDiagnostics) {
    // A title from any other caller stays out of diagnostics, as do all subtitles.
    const known = ['loading.serverOffline', 'loading.connectionFailed', 'loading.health.databaseUnreachable.title',
      'loading.health.remoteUnreachable.title', 'loading.health.authError.title', 'loading.health.connectionError.title'];
    diagnose('overlay-error', { title: known.find(key => t(key) === title) || 'other', serverOffline: !!serverOffline });
  }
  $overlay.classList.add('error');
  if (serverOffline) $overlay.classList.add('server-offline');
  else $overlay.classList.remove('server-offline');

  if (_statusDot) _statusDot.classList.add('error');

  const $text = $('loading-text');
  const $sub = $('loading-sub');
  if ($text) $text.textContent = title;
  if ($sub) $sub.textContent = sub;
  if (serverOffline) _offlineTitle = title;

  // Offline, the button asks the OS to start the server (synabun://start); it
  // is left out only when that launcher is known not to be registered, and in
  // the desktop app, which starts its server itself.
  const desktopApp = isDesktopApp();
  const offlineStart = !!serverOffline && !desktopApp && startButtonUsable(stored(START_STORAGE.launcher));
  const $action = $('loading-action');
  const $btn = $('loading-action-btn');
  if (canStart || offlineStart) {
    if ($action) $action.style.display = 'block';
    if ($btn) $btn.disabled = false;
    const $label = $('loading-action-label');
    if ($label) $label.textContent = serverOffline ? t('loading.startServer') : t('common.start');
  } else {
    if ($action) $action.style.display = 'none';
  }

  clearStartStatus();
  clearRestartLook();

  if (serverOffline) {
    const $hint = $('loading-server-cmd-hint');
    if ($hint) $hint.textContent = desktopApp ? t('desktop.offline.hint') : offlineStart ? t('loading.runCommandOr') : t('loading.runCommandSetup');
    if (desktopApp) showStartCommand(false);
    watchForServer();
  } else {
    stopWatchingForServer();
  }
}

/**
 * Hide the loading overlay with a fade-out transition.
 * @param {number} [delay=400] Milliseconds before adding the hidden class
 */
export function hideLoading(delay = 400) {
  const $overlay = $('loading-overlay');
  if ($overlay) setTimeout(() => {
    if (_offlineBridge) {
      diagnose('hide-skipped', { state: _offlineBridge.state });
      return;
    }
    diagnose('overlay-conceal', { reason: 'hide' });
    markOnce(OVERLAY_HIDDEN_MARK);
    dropOtherOverlays($overlay);
    concealOverlay($overlay);
  }, delay);
}

/**
 * The page has one loading overlay, the one this module drives (the first in the document). A first frame and a
 * shell of different versions (one of them from a cache) can leave a second one over the app: it goes.
 */
function dropOtherOverlays($overlay) {
  const others = [...document.querySelectorAll('[id="loading-overlay"]')].filter(el => el !== $overlay);
  for (const el of others) el.remove();
  if (others.length) diagnose('overlay-dedupe', { removed: Math.min(others.length, 20) });
}

/** The moment the overlay started to fade for the first time on this page (the time the user waited). */
export const OVERLAY_HIDDEN_MARK = 'synabun:overlay-hidden';

function markOnce(name) {
  try {
    if (typeof performance?.mark !== 'function') return;
    if (performance.getEntriesByName?.(name, 'mark')?.length) return;
    performance.mark(name);
  } catch {}
}

/**
 * Show the loading overlay (remove hidden class).
 */
export function showLoading() {
  const $overlay = $('loading-overlay');
  if ($overlay) {
    diagnose('overlay-reveal', { reason: 'show' });
    revealOverlay($overlay);
  }
}

/**
 * Reset the loading overlay back to its initial "Connecting" state
 * and clear any error classes.
 */
function resetLoadingToConnecting() {
  const $overlay = $('loading-overlay');
  if (!$overlay) return;

  $overlay.classList.remove('error', 'server-offline');
  stopWatchingForServer();

  const $text = $('loading-text');
  const $sub = $('loading-sub');
  const $action = $('loading-action');
  const $actionStatus = $('loading-action-status');
  const $retryStatus = $('loading-retry-status');

  if ($text) $text.textContent = t('loading.connecting');
  if ($sub) $sub.textContent = t('loading.initializingNeural');
  if ($action) $action.style.display = 'none';
  if ($actionStatus) $actionStatus.textContent = '';
  if ($retryStatus) $retryStatus.textContent = '';
  clearStartStatus();
  clearRestartLook();
  if (_statusDot) _statusDot.classList.remove('error');
}

// ═══════════════════════════════════════════
// HEALTH CHECK (called during init)
// ═══════════════════════════════════════════

/**
 * Keep what a health answer says about this install for the moment the server
 * is down and cannot be asked: where it lives, how it was installed, and
 * whether the Start Server launcher is registered.
 */
export function rememberHealth(health) {
  if (!health) return;
  if (!currentBoot && health.bootId) {
    currentBoot = health.bootId;
    window.synabunLoadingDiagnostics?.setBoot(currentBoot);
  }
  try {
    if (health.projectDir) {
      localStorage.setItem('synabun-project-dir', health.projectDir);
    }
    if (health.install) localStorage.setItem(START_STORAGE.install, health.install);
    if (health.startLauncher) localStorage.setItem(START_STORAGE.launcher, health.startLauncher);
    if (health.entry) localStorage.setItem(START_STORAGE.entry, health.entry);
  } catch {}
  if (health.projectDir) updateCmdText(health.projectDir);
}

/**
 * Run the health check pre-flight. If the database is unhealthy,
 * show the appropriate loading error. Returns true if healthy (or
 * the health endpoint itself failed, in which case we proceed).
 * Returns false if the database is known-unhealthy.
 */
export async function checkHealth() {
  try {
    const health = await fetchHealth();
    rememberHealth(health);
    if (!health.ok) {
      const messages = {
        db_missing:         [t('loading.health.databaseUnreachable.title'), health.detail || t('loading.health.databaseUnreachable.sub')],
        db_error:           [t('loading.health.databaseUnreachable.title'), health.detail || t('loading.health.databaseUnreachable.sub')],
        remote_unreachable: [t('loading.health.remoteUnreachable.title'), health.detail || t('loading.health.remoteUnreachable.sub')],
        auth_error:         [t('loading.health.authError.title'), health.detail || t('loading.health.authError.sub')],
      };
      const [title, sub] = messages[health.reason] || [t('loading.health.connectionError.title'), health.detail || t('loading.health.connectionError.sub')];
      showLoadingError(title, sub, !!health.canAutoStart);
      return false;
    }
    return true;
  } catch {
    // /api/health itself failed — try to restore cached path for offline display
    const cached = localStorage.getItem('synabun-project-dir');
    if (cached) updateCmdText(cached);
    return true;
  }
}

/**
 * Update the command text element with the restart command.
 */
function updateCmdText(projectDir) {
  const cmdEl = $('loading-cmd-text');
  if (!cmdEl) return;
  const commands = manualStartCommands({
    projectDir,
    install: stored(START_STORAGE.install),
    entry: stored(START_STORAGE.entry),
    windows: isWindowsPlatform(navigator),
  });
  // One box: the command for this install (the checkout's when it is not known).
  cmdEl.textContent = commands[commands.length - 1].command;
}

// ═══════════════════════════════════════════
// INTERNAL — Server offline: Start Server + reconnect
// ═══════════════════════════════════════════

function stopWatchingForServer() {
  if (_offlineBridge) {
    diagnose('bridge-stopped', { state: _offlineBridge.state });
    _offlineBridge.stop();
  }
  _offlineBridge = null;
  poseMascot('asleep');
}

/** The lines a start writes under the button, emptied. */
function clearStartStatus() {
  for (const id of ['loading-action-status', 'loading-action-elapsed', 'loading-action-hint', 'loading-action-log']) {
    const el = $(id);
    if (el) el.textContent = '';
  }
  const $trail = $('loading-action-trail');
  if ($trail) $trail.replaceChildren();
}

/** What a restart changed about the overlay's look, undone. */
function clearRestartLook() {
  const $overlay = $('loading-overlay');
  if ($overlay) $overlay.classList.remove('over-app', 'restart-busy', 'restart-refused');
  const btn = $('loading-action-btn');
  if (btn) btn.style.display = '';
}

/**
 * The overlay's mascot as the shared rig, so a start can be acted out. The
 * markup's own still drawing stays as the fallback when the rig cannot mount.
 */
function mountMascot() {
  if (_mascot) return;
  const host = $('loading-mascot');
  if (!host) return;
  try {
    const still = host.querySelector('svg');
    // eyes: 'rig': the drawing's smile and props with the rig's own 60 fps pill eyes, as in the side panel.
    _mascot = createMascot(host, { width: 160, height: 80, pose: 'sleep', active: false, eyes: 'rig' });
    // The rig already paints a vector face for every pose. Show it until the
    // current raster artwork loads, and again if the next pose cannot load.
    const svg = _mascot.el;
    const art = svg?.querySelector('.syna-art');
    art?.addEventListener('load', () => svg.classList.add('art-ready'));
    art?.addEventListener('error', () => svg.classList.remove('art-ready'));
    if (still && still !== _mascot.el) still.style.display = 'none';
  } catch {
    _mascot = null;
  }
}

/** 'asleep' is the still sleeping face (the overlay's own bob and z carry it); every other state plays its pose. */
function poseMascot(state) {
  const host = $('loading-mascot');
  if (host) host.setAttribute('data-state', state);
  if (!_mascot) return;
  try {
    _mascot.setPose(MASCOT_POSE[state] || 'sleep');
    _mascot.setActive(state !== 'asleep');
  } catch {}
}

/**
 * Draw one snapshot of the start: the sentence (a live region, written only
 * when it changes), the page's own clock, and the steps the launcher reported
 * with the time each one happened. Nothing here is estimated.
 */
function renderStart(snap) {
  const platform = isWindowsPlatform(navigator) ? 'windows' : isMacPlatform(navigator) ? 'mac' : 'linux';
  const view = startStatusView(snap, { platform });
  const say = (line) => (line ? desktopLine(line) || t(`loading.start.${line.key}`, line.params) : '');
  // A restart this page asked for or was told of, while it runs.
  const restarting = !!snap.restart && (view.busy || view.state === 'online');

  poseMascot(view.mascot);

  const $overlay = $('loading-overlay');
  if ($overlay) {
    // While a restart runs there is nothing to press and no command to type;
    // refused, the server is still there and only the way back is offered.
    $overlay.classList.toggle('restart-busy', restarting);
    $overlay.classList.toggle('restart-refused', view.state === 'refused');
  }

  const $text = $('loading-text');
  if ($text) {
    const title = view.heading ? t(`loading.start.${view.heading}`)
      : view.mascot === 'waking' || view.mascot === 'working' ? t('loading.start.headingStarting')
        : view.mascot === 'ready' ? t('loading.start.headingReady')
          : view.mascot === 'failed' ? t('loading.start.headingFailed')
            : _offlineTitle || t('loading.serverOffline');
    if ($text.textContent !== title) $text.textContent = title;
  }

  // Under the title: whose restart this is, for as long as it is one.
  const $sub = $('loading-sub');
  if ($sub && _restartShown) {
    const sub = view.state === 'refused' ? t('loading.restartSubRefused')
      : restarting ? (snap.restart.asked ? t('loading.restartSubAsked') : t('loading.restartSubTold'))
        : t('loading.serverNotRunning');
    if ($sub.textContent !== sub) $sub.textContent = sub;
  }

  const btn = $('loading-action-btn');
  const $label = $('loading-action-label');
  if (btn) {
    btn.disabled = view.busy || view.state === 'online';
    // No dead button: when a restart did not bring the server back, Start is
    // offered only if its launcher is there (the command below always is).
    const startOffered = view.button === 'start' || view.button === 'retry';
    // The desktop app keeps only the way back from a refused restart.
    btn.style.display = (isDesktopApp() ? view.button !== 'back' : _restartShown && startOffered && !startButtonUsable(stored(START_STORAGE.launcher))) ? 'none' : '';
  }
  if ($label) {
    $label.textContent = view.button === 'starting' ? t('loading.starting')
      : view.button === 'retry' ? t('common.retry')
        : view.button === 'back' ? t('loading.restartBack') : t('loading.startServer');
  }

  const $status = $('loading-action-status');
  const line = say(view.headline);
  if ($status && $status.textContent !== line) $status.textContent = line;

  const $elapsed = $('loading-action-elapsed');
  if ($elapsed) {
    $elapsed.textContent = view.elapsed;
    $elapsed.setAttribute('aria-label', view.elapsed ? `${t(`loading.start.${view.elapsedLabel}`)}: ${view.elapsed}` : '');
  }

  const $hint = $('loading-action-hint');
  if ($hint) $hint.textContent = say(view.hint);

  const $trail = $('loading-action-trail');
  if ($trail) {
    $trail.replaceChildren(...view.trail.map((row) => {
      const item = document.createElement('li');
      const what = document.createElement('span');
      what.textContent = t(`loading.start.${row.key}`);
      const when = document.createElement('span');
      when.className = 'at';
      when.textContent = row.time;
      item.append(what, when);
      return item;
    }));
  }

  const $log = $('loading-action-log');
  if ($log) $log.textContent = view.error?.log ? t('loading.start.failedLog', { path: view.error.log }) : '';
}

/**
 * While the overlay says the server is offline: keep asking for it, and let
 * the Start button hand the OS a synabun://start link. Reconnects by itself
 * the moment the server answers, however it was started. While a start is
 * under way it shows what the launcher itself reports (its beacon), never a
 * guess: see start-bridge.js.
 */
function watchForServer() {
  if (_offlineBridge) return;
  openBridge().watch();
}

/**
 * Is the server answering, which server is it (`bootId`), and does it say it
 * is on its way out for a restart. One that predates those two says neither.
 */
async function probeServer(observe) {
  let health;
  try { health = await fetchHealth(); }
  catch (error) { observe?.('unreachable', ''); throw error; }
  const seen = {
    up: health?.ok === true,
    boot: typeof health?.bootId === 'string' ? health.bootId : '',
    stopping: health?.restarting === true,
  };
  observe?.(!seen.up ? 'unhealthy' : seen.stopping ? 'stopping' : 'healthy', seen.boot);
  return seen;
}

/** The bridge behind the overlay, for either reason it is up: the server is offline, or it is being restarted. */
function openBridge() {
  mountMascot();
  const beaconAt = startBeaconTarget(window.location);
  let lastProbe;
  function observeProbe(result, boot) {
    if (_offlineBridge !== bridge || (lastProbe?.result === result && lastProbe.boot === boot)) return;
    lastProbe = { result, boot };
    diagnose('bridge-probe', { result, seenBoot: boot });
  }
  let previousRestart = '';
  function observeRestart({ restart }) {
    if (!restart) return;
    const flags = { asked: restart.asked, accepted: restart.acceptedAt !== null, down: restart.downAt !== null, refused: !!restart.refused };
    const key = JSON.stringify(flags);
    if (key !== previousRestart) diagnose('restart-snapshot', flags);
    previousRestart = key;
  }
  const bridge = createStartBridge({
    probe: () => probeServer(observeProbe),
    launch: () => openStartLink({ document, location: window.location, userAgent: navigator.userAgent }),
    beacon: beaconAt ? () => fetchStartBeacon(beaconAt) : null,
    port: beaconAt ? beaconAt.port : 0,
    onUpdate(snap) {
      if (_offlineBridge !== bridge) return;
      observeRestart(snap);
      renderStart(snap);
    },
    onState(state, { boot }) {
      if (_offlineBridge !== bridge) return;
      diagnose('bridge-state', { state });
      observeRestart(bridge.snapshot());
      if (state === 'online') recoverConnection(boot);
    },
  });
  _offlineBridge = bridge;
  diagnose('bridge-created', { reason: _restartShown ? 'restart' : 'offline', state: bridge.state });
  return bridge;
}

/** Complete a healthy retry, whether the person pressed Retry or the bridge saw it first. */
function recoverConnection(boot) {
  // Older servers have no boot ID. A running page then needs a fresh session
  // after an outage, while an unfinished first boot can retry initialization.
  const needsReload = currentBoot && boot ? currentBoot !== boot : appWasVisible;
  diagnose('recover', { seenBoot: boot, needsReload, appWasVisible, restartShown: _restartShown, reloadPending });
  if (reloadPending) return;
  if (_restartShown || needsReload) {
    reloadPending = true;
    diagnose('reload-scheduled', { reason: _restartShown ? 'restart' : currentBoot && boot ? 'boot-changed' : 'unknown-boot' });
    setTimeout(() => window.location.reload(), START_LIMITS.reloadDelayMs);
    return;
  }
  resetLoadingToConnecting();
  if (appWasVisible) {
    appWasVisible = false;
    diagnose('overlay-conceal', { reason: 'recovered' });
    concealOverlay($('loading-overlay'));
    return;
  }
  emit('loading:retried');
  if (_initCallback) _initCallback();
}

// ═══════════════════════════════════════════
// Restart Server
// ═══════════════════════════════════════════

/**
 * The user chose Restart Server. The screen changes here, in the click: the
 * overlay is up and says a restart was asked for before the request has even
 * left, and nothing on the way to that first frame waits for the network.
 * From there it shows what is really known (start-bridge.js `restart()`): the
 * server's answer, its own word that it is shutting down, the probe that finds
 * it gone, the supervisor's report of bringing it back. The page loads again
 * by itself when another server than the one that was asked answers.
 */
export function requestServerRestart() {
  return beginRestart({ request: postRestart });
}

/** Ask for the restart: { ok, boot } when the server says it will, { ok: false, status, message } when it will not. */
async function postRestart() {
  const res = await fetch('/api/server/restart', { method: 'POST', signal: AbortSignal.timeout(10000) });
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok || !body || body.ok === false) {
    return { ok: false, status: res.status, message: String(body?.error || body?.message || '') };
  }
  return { ok: true, boot: typeof body.bootId === 'string' ? body.bootId : '' };
}

/**
 * Show the restart: this window asked for it (`request`), or the server told
 * every window that it is restarting (`announced`, over the sync socket).
 */
function beginRestart({ request = null, announced = false, boot = '' } = {}) {
  diagnose('restart-request', { asked: !!request, announced, restartShown: _restartShown, hasBridge: !!_offlineBridge });
  // Already on screen (this window asked, and here is the server saying so too).
  if (_restartShown && _offlineBridge) {
    _offlineBridge.restart({ announced, boot });
    return false;
  }
  // The overlay is up because the server is offline: there is nothing to restart.
  if (_offlineBridge) return false;
  const $overlay = $('loading-overlay');
  if (!$overlay) return false;

  _restartShown = true;
  _restartTitle = document.title;
  document.title = t('loading.start.headingRestarting');
  _offlineTitle = t('loading.serverOffline');
  // `over-app`: no fade-in and above whatever is open. The screen is there in the frame of the click.
  $overlay.classList.add('over-app', 'error', 'server-offline');
  diagnose('overlay-reveal', { reason: 'restart' });
  revealOverlay($overlay);
  // Nothing behind the screen keeps the keyboard (a terminal, an editor).
  try { document.activeElement?.blur?.(); } catch {}
  if (_statusDot) _statusDot.classList.add('error');
  const $action = $('loading-action');
  if ($action) $action.style.display = 'block';
  const $hint = $('loading-server-cmd-hint');
  if (isDesktopApp()) {
    if ($hint) $hint.textContent = t('desktop.offline.hint');
    showStartCommand(false);
  } else if ($hint) $hint.textContent = startButtonUsable(stored(START_STORAGE.launcher)) ? t('loading.runCommandOr') : t('loading.runCommandSetup');
  const $retry = $('loading-retry-status');
  if ($retry) $retry.textContent = '';
  clearStartStatus();
  return openBridge().restart({ request, announced, boot });
}

/** The restart did not happen and the server is still there: give the app back. */
function dismissRestart() {
  resetLoadingToConnecting();
  _restartShown = false;
  if (_restartTitle !== null) document.title = _restartTitle;
  _restartTitle = null;
  const $overlay = $('loading-overlay');
  if ($overlay) {
    diagnose('overlay-conceal', { reason: 'dismissed' });
    concealOverlay($overlay);
  }
}

// ═══════════════════════════════════════════
// INTERNAL — Action handlers
// ═══════════════════════════════════════════

/**
 * Handle the "Start Server" / retry action button click.
 * Calls /api/health/start and re-triggers init on success.
 */
async function handleStartAction() {
  // A restart the server refused: the button is the way back to the app.
  if (_offlineBridge && _offlineBridge.state === 'refused') { dismissRestart(); return; }
  // Server offline: nothing to call, the OS starts it.
  if (_offlineBridge) { _offlineBridge.start(); return; }

  const btn = $('loading-action-btn');
  const $status = $('loading-action-status');
  const $label = $('loading-action-label');

  if (btn) btn.disabled = true;
  if ($label) $label.textContent = t('loading.starting');
  if ($status) $status.textContent = t('loading.takeMoment');

  try {
    const data = await startHealth();
    if (data.ok && data.ready) {
      // Success — reset overlay and re-init
      resetLoadingToConnecting();
      emit('loading:started');
      if (_initCallback) _initCallback();
    } else {
      if ($status) $status.textContent = data.error || t('loading.couldNotStart');
      if (btn) btn.disabled = false;
      if ($label) $label.textContent = t('common.retry');
    }
  } catch (err) {
    if ($status) $status.textContent = t('loading.somethingWrong');
    if (btn) btn.disabled = false;
    if ($label) $label.textContent = t('common.retry');
  }
}

/**
 * Handle the "Copy command to clipboard" button in the server-offline panel.
 */
function handleCopyCommand() {
  const cmdEl = $('loading-cmd-text');
  const btn = $('loading-cmd-copy');
  if (!cmdEl || !btn) return;

  const cmd = cmdEl.textContent;
  navigator.clipboard.writeText(cmd).then(() => {
    btn.innerHTML = '<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    btn.style.color = 'rgba(100,255,100,0.7)';
    setTimeout(() => {
      btn.innerHTML = '<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
      btn.style.color = '';
    }, 1500);
  });
}

/**
 * Handle the "Retry Connection" button in the server-offline panel.
 * Pings /api/health and re-triggers init on success.
 */
async function handleRetryConnection() {
  const bridge = _offlineBridge;
  const $status = $('loading-retry-status');
  if ($status) $status.textContent = t('loading.checking');

  try {
    const health = await fetchHealth();
    if (_offlineBridge !== bridge) return;
    // fetchHealth uses AbortSignal.timeout(3000) internally
    if (health?.ok === true && !health.restarting && !_restartShown) {
      if ($status) $status.textContent = t('loading.connectedLoading');
      recoverConnection(health.bootId);
    } else {
      if ($status) $status.textContent = t('loading.notReadyYet');
      setTimeout(() => { if ($status) $status.textContent = ''; }, 3000);
    }
  } catch {
    if (_offlineBridge !== bridge) return;
    if ($status) $status.textContent = t('loading.stillOffline');
    setTimeout(() => { if ($status) $status.textContent = ''; }, 3000);
  }
}

// ═══════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════

/**
 * Initialize the loading overlay. Wires up all event listeners for:
 * - Start Server button
 * - Copy command button
 * - Retry connection button
 *
 * @param {Object}   options
 * @param {Function} options.onInit   Callback to invoke when the user triggers
 *                                    a retry/start and it succeeds. This should
 *                                    be the variant's init() function.
 */
export function initLoading({ onInit } = {}) {
  _initCallback = onInit || null;
  _statusDot = $('status-dot');
  diagnose('overlay-reveal', { reason: 'init' });
  if ($('loading-overlay')) dropOtherOverlays($('loading-overlay'));

  // ── Populate command with cached path ──
  const cached = localStorage.getItem('synabun-project-dir');
  if (cached) updateCmdText(cached);

  // ── Start Server / retry action button ──
  const actionBtn = $('loading-action-btn');
  if (actionBtn) actionBtn.addEventListener('click', handleStartAction);

  // ── Copy command to clipboard ──
  const copyBtn = $('loading-cmd-copy');
  if (copyBtn) copyBtn.addEventListener('click', handleCopyCommand);

  // ── Retry connection ──
  const retryBtn = $('loading-retry-btn');
  if (retryBtn) retryBtn.addEventListener('click', handleRetryConnection);

  // Not answering in time is not being gone (server-presence.js): a refused
  // connection is offline after one confirmation, an unanswered one only once
  // it has lasted, and never in a hidden tab.
  const presence = createServerPresence();
  let probing = false;
  let heldSaid = '';
  async function checkConnection() {
    if (probing || _offlineBridge) return;
    probing = true;
    try {
      const hidden = () => document.visibilityState === 'hidden';
      let kind = '';
      const ask = () => probeServer().catch((error) => { kind = probeFailureKind(error); return null; });
      let seen = await ask();
      let verdict = '';
      let confirm = false;
      if (!seen) {
        diagnose('probe-miss', { reason: 'unreachable', confirmation: false });
        verdict = presence.missed(kind, { hidden: hidden() });
        // A close or a refused request after sleep can precede a healthy
        // answer. Confirm the miss immediately, without waiting for another interval.
        if (verdict === 'confirm' && !_offlineBridge) {
          confirm = true;
          seen = await ask();
          if (!seen) {
            diagnose('probe-miss', { reason: 'unreachable', confirmation: true });
            verdict = presence.missed(kind, { hidden: hidden(), confirmed: kind !== 'timeout' });
          }
        }
      }
      if (_offlineBridge) { presence.reset(); return; }
      if (!seen && verdict !== 'offline') {
        // Slow, or a hidden tab that cannot tell: nothing is shown. Said once per row and again when its reason changes.
        const row = presence.snapshot();
        if (row && heldSaid !== `${row.held}`) { heldSaid = `${row.held}`; diagnose('probe-held', { reason: row.held === 'hidden' ? 'hidden' : 'slow', misses: Math.min(20, row.misses) }); }
        return;
      }
      if (seen) {
        const row = presence.answered();
        if (row.recovered && heldSaid) diagnose('probe-answered', { misses: Math.min(20, row.misses), seconds: Math.min(3600, Math.round(row.ms / 1000)) });
        heldSaid = '';
      } else {
        presence.reset();
        heldSaid = '';
      }
      if (seen?.up && !seen.stopping && !(currentBoot && seen.boot && currentBoot !== seen.boot)) {
        if (!currentBoot) {
          currentBoot = seen.boot;
          window.synabunLoadingDiagnostics?.setBoot(currentBoot);
        }
        return;
      }
      if (seen) diagnose('probe-miss', { reason: !seen.up ? 'unhealthy' : seen.stopping ? 'stopping' : 'boot-changed', confirmation: confirm });
      // Preserve a specific startup database error until the app actually ran.
      const overlay = $('loading-overlay');
      if (!overlay || (seen && !seen.up && overlay.classList.contains('error') && !overlay.classList.contains('hidden'))) return;
      appWasVisible = overlay.classList.contains('hidden');
      diagnose('overlay-reveal', { reason: 'probe' });
      revealOverlay(overlay);
      showLoadingError(t('loading.serverOffline'), t('loading.serverNotRunning'), false, true);
      if (appWasVisible) overlay.classList.add('over-app');
    } finally { probing = false; }
  }
  setInterval(checkConnection, 3000);
  on('sync:disconnected', checkConnection);
  // A tab that was hidden could not tell slow from gone; it looks the moment it is shown.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkConnection(); });

  // ── The server says it is restarting (ui-sync.js): every window shows it ──
  on('server:restarting', (msg) => beginRestart({ announced: true, boot: typeof msg?.bootId === 'string' ? msg.bootId : '' }));
}
