import { t } from '../i18n.js';
import { answerWorkerQuestion } from '../worker-questions.js';
// ─────────────────────────────────────────────────────────────────────────────
// OpenCode V2 — WebSocket client (multi-panel)
// One WS connection serves every OCP v2 panel on the page. Panels register a
// store via subscribeSession(sessionId, store) and receive only the events for
// that session. session.created events fan out to subscribeSessionCreated()
// listeners (used by the panel manager to spawn child panels).
// ─────────────────────────────────────────────────────────────────────────────

import { createOutcomeNotifications } from './ocp-v2-outcome-notifications.js';
import { getDefaultStore } from './ocp-v2-state.js';
import { notify as uiNotify, NOTIF_TYPE } from '../ui-notifications.js';
import { nativeLoopWindowId } from '../ui-native-window-id.js';
import { registerAutomationSession, automationRunAnswersAsks } from './ocp-v2-automation-ownership.js';
import { applyEvent, resolveEventTargets, askNotifies, eventSessionId, permissionRequestId } from './ocp-v2-events.js';
import { createCapabilities, gatedRequest, replyFailed } from './ocp-v2-caps.js';
import { shouldAutoAccept, autoAcceptRequest, autoAcceptInherited } from './ocp-v2-approvals.js';
import { verifyDescendant, descendantState, knownDescendant, createReconnectNotifier, requestOwner } from './ocp-v2-rehydrate.js';
import { createAskTracker, createTurnClock, readOpenAsks, unreadAsksNotice, TURN_LIMIT_MS } from './ocp-v2-send-logic.js';

// Request types the connected server answers. Empty against a server that
// predates the list; cleared on every disconnect and refilled on reconnect.
export const capabilities = createCapabilities();
export const supports = (...types) => capabilities.hasAll(...types);

const _notifiedPermissionIds = new Set();
const _outcomes = createOutcomeNotifications();

function _fireOutcomeNotify(store, type) {
  const s = store.getState();
  // A sub-agent finishing is an intermediate step of its parent's task, not
  // news on its own: ensureChildSpawn gives every Task/subagent call its own
  // panel and store, so without this a multi-step turn popped one "done" per
  // sub-agent plus one for the task itself. Its own errors still surface —
  // those need attention wherever they happen.
  if (type !== NOTIF_TYPE.ERROR && s.parentSessionId) return;
  if (!_outcomes.take(s, type === NOTIF_TYPE.ERROR ? 'error' : 'done')) return;
  const baseLabel = s.sessionInfo?.title || s.sessionInfo?.info?.title || 'OpenCode';
  const label = s.parentSessionId ? `↳ ${baseLabel}` : baseLabel;
  try {
    uiNotify('panel', type, label, { panel: 'opencode', provider: 'opencode' });
  } catch (err) { console.warn('[ocp-v2-ws] outcome notify failed', err); }
}

let _ws = null;
let _connecting = null;
let _reqSeq = 0;
const _pending = new Map();           // id → { resolve, reject, timeout }
const _eventListeners = new Set();    // (eventType, event) => void  — raw fan-out

const _storesBySession = new Map();   // sessionId → Set<store>
const _allStores = new Set();         // every registered store (server:status broadcast)
const _sessionCreatedListeners = new Set();
// Buffer recent session.created events so a late-arriving subscriber (the
// panel manager registers ONLY after boot() finishes — see ocp-v2-panel.js)
// can still detect sub-agent spawns that fired before it was ready. Without
// this buffer, a child OpenCode session created during boot vanishes from
// the listener fanout and the pill/panel never spawns.
const _sessionCreatedBuffer = [];
const SESSION_CREATED_BUFFER_MAX = 32;
const SESSION_CREATED_BUFFER_TTL_MS = 60_000;

function url() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/opencode-v2`;
}

export function isConnected() {
  return _ws && _ws.readyState === WebSocket.OPEN;
}

export async function connect() {
  if (isConnected()) return _ws;
  if (_connecting) return _connecting;

  _connecting = new Promise((resolve, reject) => {
    const ws = new WebSocket(url());
    _ws = ws;
    let opened = false;

    ws.addEventListener('open', () => {
      opened = true;
      console.log('[ocp-v2-ws] open');
      try { ws.send(JSON.stringify({ type: 'identify', windowId: nativeLoopWindowId })); }
      catch (err) { console.warn('[ocp-v2-ws] identify failed', err); }
      _connecting = null;
      _reconnects.opened();
      asksOpened();
      resolve(ws);
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handleMessage(msg);
    });

    ws.addEventListener('close', () => {
      console.log('[ocp-v2-ws] close');
      _ws = null;
      _connecting = null;
      capabilities.clear();
      _reconnects.closed();
      for (const [, p] of _pending) { p.timeout.cancel(); p.reject(new Error('websocket closed')); }
      // What waits on the user is not known again until the server's lists are read after the reconnect
      // (rebuildAsks): until then no turn's clock counts. A socket that never opened lost nothing.
      if (opened) _asks.hold();
      asksClosed();
      _pending.clear();
      broadcastServerStatus({ status: 'reconnecting' });
      setTimeout(() => { connect().catch(() => {}); }, 1500);
      if (!opened) reject(new Error('websocket failed to open'));
    });

    ws.addEventListener('error', (err) => {
      console.warn('[ocp-v2-ws] error', err);
      if (!opened) broadcastServerStatus({ status: 'error' });
      if (!opened) {
        _connecting = null;
        reject(err);
      }
    });
  });

  return _connecting;
}

function broadcastServerStatus(payload) {
  if (_allStores.size === 0) getDefaultStore().setServerStatus(payload);
  for (const store of _allStores) store.setServerStatus(payload);
}

// Why OpenCode cannot be used, as the server says it (an OpenCode version
// SynaBun does not drive, a port held by an OpenCode server it did not start,
// a web page where the API should be): one line in each panel's error list,
// never a second copy of the same sentence while the panel keeps retrying.
function broadcastServerProblem(text) {
  const message = typeof text === 'string' ? text.trim().slice(0, 600) : '';
  if (!message) return;
  const stores = _allStores.size ? [..._allStores] : [getDefaultStore()];
  for (const store of stores) {
    const errors = store.getState?.().errors || [];
    if (errors.some((err) => err?.message === message)) continue;
    store.pushError?.({ message, kind: 'server' });
  }
}

export function disconnect() {
  if (_ws) {
    try { _ws.close(); } catch {}
    _ws = null;
  }
}

// ── Per-panel registration ────────────────────────────────────────────────
// Bind a store to a sessionId so subsequent events for that session mutate
// only this store. Returns an unsubscribe.
export function subscribeSession(sessionId, store) {
  if (!store) return () => {};
  _allStores.add(store);
  if (!sessionId) {
    // Not yet bound — caller should call again once a session exists.
    return () => { _allStores.delete(store); };
  }
  let set = _storesBySession.get(sessionId);
  if (!set) { set = new Set(); _storesBySession.set(sessionId, set); }
  set.add(store);
  readAsksOf(sessionId);
  return () => {
    const s = _storesBySession.get(sessionId);
    if (s) {
      s.delete(store);
      if (!s.size) _storesBySession.delete(sessionId);
    }
    _allStores.delete(store);
  };
}

/** True when some panel is bound to this session. */
export function hasSessionStore(sessionId) {
  return !!_storesBySession.get(sessionId)?.size;
}

// session.created events — used by the panel manager to detect sub-agent
// spawns (info.parentID points at the parent session). Newly attached
// listeners replay the recent buffer so a late subscription still catches
// child sessions that fired during boot.
export function subscribeSessionCreated(cb) {
  _sessionCreatedListeners.add(cb);
  const now = Date.now();
  for (const entry of _sessionCreatedBuffer) {
    if (now - entry.ts > SESSION_CREATED_BUFFER_TTL_MS) continue;
    try { cb(entry.event); } catch (e) { console.warn('[ocp-v2-ws] session.created replay listener error', e); }
  }
  return () => _sessionCreatedListeners.delete(cb);
}

function handleMessage(msg) {
  if (msg.type === 'server:status') {
    const payload = { status: msg.status, port: msg.port, version: msg.version, managed: msg.managed };
    // Broadcast to every registered store; also poke the default singleton
    // so legacy callers (no panel registered yet) still see status.
    broadcastServerStatus(payload);
    if (msg.status === 'error' && msg.error) broadcastServerProblem(msg.error);
    return;
  }

  if (msg.type === 'providers:changed') {
    document.dispatchEvent(new CustomEvent('ocp-providers-changed'));
    return;
  }

  if (msg.type === 'capabilities') {
    capabilities.set(msg.capabilities);
    _reconnects.capabilities();
    asksReady();
    return;
  }

  if (msg.type === 'event') {
    // Native OpenCode runs travel over a different WebSocket than the run
    // router. Register ownership before any child-session listener runs so a
    // fast Task spawn cannot flash a child panel during the attach race.
    if (msg.nativeRunId && msg.nativeRootSessionId) {
      registerAutomationSession(msg.nativeRootSessionId, msg.nativeRunId);
    }
    _asks.note(msg.eventType, msg.event || {});
    handleEvent(msg.eventType, msg.event || {});
    fanout(msg.eventType, msg.event || {});
    return;
  }

  if (msg.id != null && _pending.has(msg.id)) {
    const p = _pending.get(msg.id);
    _pending.delete(msg.id);
    p.timeout.cancel();
    if (msg.type === 'init:result') {
      capabilities.set(msg.capabilities);
      if (msg.ready === false && msg.problem) broadcastServerProblem(msg.problem);
      asksReady();
    }
    p.resolve(msg);
    return;
  }
}

function handleEvent(eventType, ev) {
  if (eventType === 'session.idle' || eventType === 'session.error' || eventType === 'session.deleted') {
    const sessionId = eventSessionId(ev);
    if (sessionId) clearStoredAsks((owner) => owner === sessionId);
  }
  // session.created → broadcast to manager listeners (child-panel spawning).
  // Don't dispatch as a state mutation — the spawned panel's own subscribeSession
  // call will catch its own subsequent message events.
  if (eventType === 'session.created') {
    rememberParent(ev);
    _sessionCreatedBuffer.push({ ts: Date.now(), event: ev });
    if (_sessionCreatedBuffer.length > SESSION_CREATED_BUFFER_MAX) {
      _sessionCreatedBuffer.splice(0, _sessionCreatedBuffer.length - SESSION_CREATED_BUFFER_MAX);
    }
    for (const cb of _sessionCreatedListeners) {
      try { cb(ev); } catch (e) { console.warn('[ocp-v2-ws] session.created listener error', e); }
    }
    return;
  }

  // session.updated can be the first event that carries a child's parentID.
  if (eventType === 'session.updated') rememberParent(ev);
  // (A request that is answered while it is being handed over: handOverRequests.)
  if (ANSWERED.has(eventType)) noteAnswered(ev);

  const targets = resolveEventTargets({
    eventType, ev, storesBySession: _storesBySession, parentOf: _parentOf, allStores: _allStores,
  });
  for (const store of targets) applyEvent(store, eventType, ev, EVENT_HOOKS);
}

// child sessionID → parent sessionID, learned from session.created/updated.
// Lets a sub-agent's permission or question reach the panel of its parent
// when no child panel is open for it.
const _parentOf = new Map();

// Requests that wait on the user, by session (a sub-agent's count for its parent): a turn's send does not
// count the time they wait (createTurnClock). A permission left open for more than 30 minutes used to end
// the turn's send with "request timeout: message:send" while the turn went on in OpenCode. Across a lost
// socket they are held from the close and read again from the server after the reconnect (rebuildAsks); a
// session a panel is bound to after the page loaded has its own read once (readAsksOf).
const _asks = createAskTracker({ parentOf: _parentOf });
/** True while `sessionId`, or a sub-agent below it, waits on a permission or a question. */
export const sessionWaitsOnUser = (sessionId) => _asks.waits(sessionId);
export const sessionHasOpenAsks = (sessionId) => _asks.hasOpenAsks(sessionId);
/** `listener()` whenever what waits on the user may have changed; returns an unsubscribe. */
export const onAsksChanged = (listener) => _asks.subscribe(listener);

function storedAsks(belongsTo) {
  const asks = [];
  for (const store of _allStores) {
    const state = store.getState();
    for (const req of state.pendingPermissions || []) {
      if (belongsTo(requestOwner(req) || state.sessionId)) asks.push([store, 'removePendingPermission', permissionRequestId(req)]);
    }
    for (const req of state.pendingQuestions || []) {
      if (belongsTo(requestOwner(req) || state.sessionId)) asks.push([store, 'removePendingQuestion', req.id]);
    }
  }
  return asks;
}

function clearStoredAsks(belongsTo) {
  for (const [store, remove, id] of storedAsks(belongsTo)) store[remove](id);
}

function rememberParent(ev) {
  const info = ev?.info || ev?.session || ev || {};
  const childId = info.id || ev?.sessionID || ev?.sessionId;
  const parentId = info.parentID || info.parentId || info.parent_id || ev?.parentID || ev?.parentId;
  if (childId && parentId && childId !== parentId) _parentOf.set(childId, parentId);
}

/**
 * A parent link the server reported some other way than a session event: the
 * children it listed for a session (the panel manager's scan after a reload).
 * Not for a link that was only inferred (a task tool's part): such a link is
 * read from the session itself when it is needed (isDescendantSession).
 */
export function rememberSessionParent(childId, parentId) {
  const child = String(childId || '');
  const parent = String(parentId || '');
  if (child && parent && child !== parent) _parentOf.set(child, parent);
}

// The parent session of `sessionId` as far as the page knows it: the link the
// server reported, else the one the panel on that session was made with.
function parentSessionOf(sessionId) {
  const known = _parentOf.get(sessionId);
  if (known) return known;
  for (const store of _storesBySession.get(sessionId) || []) {
    const parent = store.getState().parentSessionId;
    if (parent) return parent;
  }
  return '';
}

// Requests that were answered a moment ago (the newest 256 ids).
const ANSWERED = new Set(['permission.replied', 'question.replied', 'question.rejected']);
const _answered = new Set();
function noteAnswered(ev) {
  const id = String(ev?.requestID || ev?.id || ev?.permissionID || '');
  if (!id) return;
  _answered.delete(id);
  _answered.add(id);
  while (_answered.size > 256) _answered.delete(_answered.values().next().value);
}

// Roots: sessions the server said have no parent (saves asking again).
const _rootSessions = new Set();

/**
 * Verified ancestry: is `sessionId` a sub-agent session (at any depth) of
 * `ancestorId`? Known links come from session events; an unknown one is read
 * from the session itself. Anything that cannot be established is false.
 */
export function isDescendantSession(sessionId, ancestorId) {
  return verifyDescendant(sessionId, ancestorId, { parentOf: _parentOf, roots: _rootSessions, fetchParent: fetchSessionParent });
}

// The same question with "could not be read" kept apart from "no" (true, false or null): what the open
// requests read from the server need, so that a sub-agent whose place is unknown keeps its parent waiting.
function sessionAncestry(sessionId, ancestorId) {
  return descendantState(sessionId, ancestorId, { parentOf: _parentOf, roots: _rootSessions, fetchParent: fetchSessionParent });
}

async function fetchSessionParent(id) {
  const res = await api.sessionGet(id);
  if (!res || res.error || (typeof res.status === 'number' && res.status >= 400) || !res.data?.id) return null;
  return String(res.data.parentID || res.data.parentId || '');
}

/**
 * The same question answered from what is already known (session events and
 * earlier verified lookups), without asking the server. For rendering: a card
 * is drawn only for a request of the bound session or of a known sub-agent.
 */
export function isKnownDescendantSession(sessionId, ancestorId) {
  return knownDescendant(sessionId, ancestorId, _parentOf);
}

// ── What waits on the user, read from the server ───────────────────────────
// The stream says what is asked and answered while the socket is up. What was asked before (the page loaded,
// a panel was bound to another session, the socket was down) is read from the server (permission:list and
// question:list), one session at a time: its clocks wait until then. After a
// reconnect every bound session is read again (rebuildAsks). A list that cannot be read is read again a few
// times; then the session's clocks count again and its panel says so (noteUnreadAsks).

// A sub-agent runs on its parent's serve, in its folder: a bound parent's lists hold its requests too.
function underSession(sessionId, isAncestor) {
  let cursor = parentSessionOf(sessionId);
  for (let depth = 0; cursor && depth < 12; depth++) {
    if (isAncestor(cursor)) return true;
    cursor = parentSessionOf(cursor);
  }
  return false;
}

// The sessions whose lists were read (or are out) since the socket opened.
const _asksRead = new Set();
let _askTabs = new Map(); // session ID → cwd, including tabs with no bound panel
// Bound sessions waiting for the socket to say what it serves before their lists are read.
const _asksUnread = new Set();
let _asksReady = false;
let _asksReadyTimer = null;
let _asksFlushTimer = null;
const asksKnown = (sessionId) => _asksRead.has(sessionId) || underSession(sessionId, (id) => _asksRead.has(id));

export function trackTabAsks(tabs) {
  for (const sessionId of _askTabs.keys()) {
    if (tabs.has(sessionId) || hasSessionStore(sessionId)) continue;
    _asksRead.delete(sessionId);
    _asksUnread.delete(sessionId);
    _asks.release([sessionId]);
  }
  _askTabs = tabs;
  for (const sessionId of tabs.keys()) readAsksOf(sessionId);
}

function askSession(sessionId, kinds) {
  const s = [...(_storesBySession.get(sessionId) || [])][0]?.getState?.() || {};
  const sessionDir = s.sessionInfo?.directory || s.sessionInfo?.info?.directory;
  return { sessionId, cwd: sessionDir || _askTabs.get(sessionId) || s.cwd, ...(kinds ? { kinds } : {}) };
}

// `want`: null for every bound session (not one under another), else the sessions (and lists) to read.
// The first read of sessions bound at a page load (or later) looks up no sub-agent's place: the panel manager
// reads the session tree right then, for the pills, and the read again a second later finds the links it
// learned (a list holding a request whose place is not known yet is unresolved meanwhile: its session waits).
// After a reconnect the tree is known; only a sub-agent spawned during the outage is looked up.
function readAsks(want, { attempt = 1, partial = false } = {}) {
  const bound = new Set([..._storesBySession.keys(), ..._askTabs.keys()]);
  const sessions = want
    ? want.filter(({ sessionId }) => bound.has(sessionId)).map(({ sessionId, kinds }) => askSession(sessionId, kinds))
    : [...bound].filter((sessionId) => !underSession(sessionId, (id) => bound.has(id))).map((sessionId) => askSession(sessionId));
  for (const { sessionId } of sessions) _asksRead.add(sessionId);
  return readOpenAsks(api, sessions, {
    ancestry: sessionAncestry,
    known: (owner, root) => knownDescendant(owner, root, _parentOf),
    ...(partial && attempt === 1 ? { maxLookups: 0 } : {}),
  });
}

// The tracker gave up on some lists: the panels of those sessions say that their clock counts again.
function noteUnreadAsks(result) {
  if (!result) return;
  const lost = result.unread
    ? [..._storesBySession.keys()].map((sessionId) => ({ sessionId, kinds: undefined }))
    : result.gaveUp || [];
  for (const { sessionId, kinds } of lost) {
    const message = unreadAsksNotice(kinds);
    for (const store of _storesBySession.get(sessionId) || []) {
      if ((store.getState?.().errors || []).some((err) => err?.message === message)) continue;
      store.pushError?.({ message, notice: true });
    }
  }
}

function rebuildAsks() {
  return _asks.rebuild(readAsks).then(noteUnreadAsks);
}

// A session a panel was bound to: unless its lists (or a bound parent's) were read since the socket opened,
// its clocks wait from now and its lists are read once the socket can serve them.
function readAsksOf(sessionId) {
  if (!sessionId || asksKnown(sessionId) || _asksUnread.has(sessionId)) return;
  _asksUnread.add(sessionId);
  _asks.expect([sessionId]);
  flushAsksSoon();
}

function flushAsksSoon() {
  if (_asksFlushTimer || !_asksReady || !_asksUnread.size) return;
  _asksFlushTimer = setTimeout(() => {
    _asksFlushTimer = null;
    if (!_asksReady) return;
    // Those no panel is bound to any more are let go by the tracker (not in its answer); those whose lists
    // were read meanwhile (their own, or a bound parent's) wait for nothing more.
    // A sub-agent read in the same go as its parent is read with it.
    const batch = [..._asksUnread];
    const known = batch.filter((sessionId) => _storesBySession.has(sessionId)
      && (asksKnown(sessionId) || underSession(sessionId, (id) => id !== sessionId && batch.includes(id) && (hasSessionStore(id) || _askTabs.has(id)))));
    const sessions = batch.filter((sessionId) => !known.includes(sessionId));
    _asksUnread.clear();
    if (known.length) _asks.release(known);
    if (!sessions.length) return;
    _asks.rebuild(readAsks, { sessions }).then(noteUnreadAsks)
      .catch((err) => console.warn('[ocp-v2-ws] reading the open questions failed', err));
  }, 0);
}

// The lists can be asked for once the socket said what it serves (capabilities, init:result), or, from a
// server that does not say, a moment after it opened.
function asksOpened() {
  clearTimeout(_asksReadyTimer);
  _asksReadyTimer = setTimeout(asksReady, 1500);
}

function asksReady() {
  clearTimeout(_asksReadyTimer);
  _asksReadyTimer = null;
  if (!isConnected()) return;
  _asksReady = true;
  flushAsksSoon();
}

// (A session still to be read stays so: a socket that never opened read nothing, and after a reconnect
// rebuildAsks reads every bound session anyway.)
function asksClosed() {
  clearTimeout(_asksReadyTimer);
  clearTimeout(_asksFlushTimer);
  _asksReadyTimer = null;
  _asksFlushTimer = null;
  _asksReady = false;
  _asksRead.clear();
}

// The socket came back after an outage: whatever was sent meanwhile reached no
// panel. Listeners re-read their session (the primary panel does it through its
// auto-heal; the panel manager does it for the sub-agent panel).
const _reconnectListeners = new Set();
const _reconnects = createReconnectNotifier(() => {
  rebuildAsks().catch((err) => console.warn('[ocp-v2-ws] reading the open questions again failed', err));
  for (const fn of _reconnectListeners) {
    try { fn(); } catch (e) { console.warn('[ocp-v2-ws] reconnect listener error', e); }
  }
});
export function onReconnect(listener) {
  _reconnectListeners.add(listener);
  return () => _reconnectListeners.delete(listener);
}

// A sub-agent's panel follows the switch of the session that spawned it, up
// the chain: a sub-agent of a sub-agent follows the session in the main panel.
// The chain is the sessions' own (child → parent), not the panels that happen
// to be open: a sub-agent whose parent's panel was closed still inherits.
function autoAcceptEnabledFor(store) {
  const s = store.getState();
  if (s.autoAccept) return true;
  return autoAcceptInherited(s.sessionId, {
    parentOf: (sessionId) => (sessionId === s.sessionId && s.parentSessionId) || parentSessionOf(sessionId),
    isOn: (sessionId) => [...(_storesBySession.get(sessionId) || [])].some((panel) => panel.getState().autoAccept === true),
  });
}

function sessionLabel(store) {
  const s = store.getState();
  const baseLabel = s.sessionInfo?.title || s.sessionInfo?.info?.title || 'OpenCode';
  return s.parentSessionId ? `↳ ${baseLabel}` : baseLabel;
}

const _compactedListeners = new Set();
/** Called with the store after OpenCode compacted its session (transcript changed). */
export function onSessionCompacted(listener) {
  _compactedListeners.add(listener);
  return () => _compactedListeners.delete(listener);
}

// What the reducer cannot do itself: desktop notifications and refetches.
const EVENT_HOOKS = {
  onOutcome(store, outcome) {
    _fireOutcomeNotify(store, outcome === 'error' ? NOTIF_TYPE.ERROR : NOTIF_TYPE.DONE);
  },
  onAsk(store, id, kind, ev) {
    if (!id || _notifiedPermissionIds.has(id)) return;
    _notifiedPermissionIds.add(id);
    // A live automation answers its own session's permission asks by itself (a protected worker's
    // OpenCode asks for every shell call): the card shows while the reply is out, nothing is announced.
    if (!askNotifies(kind, ev, { runAnswers: automationRunAnswersAsks })) return;
    // Auto-accept is the user's standing answer for this session: reply and
    // stay quiet. A refused reply leaves the card up for them.
    if (kind === 'permission' && shouldAutoAccept(autoAcceptEnabledFor(store), ev)) {
      const s = store.getState();
      // The label of the session that asked, read now: by the time the reply
      // is back the store may show another session's title.
      const label = sessionLabel(store);
      autoAcceptRequest(store, api, ev, { cwd: s.cwd || s.sessionInfo?.directory || undefined, isDescendant: isDescendantSession })
        .then((accepted) => { if (!accepted) notifyAsk(store, label); })
        .catch((err) => console.warn('[ocp-v2-ws] auto-accept failed', err));
      return;
    }
    notifyAsk(store);
  },
  onAskCleared(id) {
    if (id) _notifiedPermissionIds.delete(id);
  },
  onCompacted(store) {
    for (const fn of _compactedListeners) {
      try { fn(store); } catch (e) { console.warn('[ocp-v2-ws] compacted listener error', e); }
    }
  },
};

function notifyAsk(store, label = sessionLabel(store)) {
  try {
    uiNotify('panel', NOTIF_TYPE.ASK, label, { panel: 'opencode', provider: 'opencode' });
  } catch (err) { console.warn('[ocp-v2-ws] notify failed', err); }
}

/**
 * A panel was closed while requests were waiting in it: its own, or those of
 * sub-agents below it that have no panel. OpenCode still waits for an answer,
 * so each goes, at once, where it would have gone had that panel never
 * existed: to the nearest session above its own that has a panel
 * (resolveEventTargets). Call it after the closed panel's store was
 * unsubscribed.
 * A request whose chain of parents is not known here (its sub-agent was
 * announced by a task card only) has the chain read first, up to `within`
 * (the session the main panel has as a tab), and is shown then, unless it was
 * answered while that read was out.
 * A request that was announced when it was raised is not announced again.
 */
export function handOverRequests(store, { within = '' } = {}) {
  const s = store.getState();
  const asks = [
    ...(s.pendingPermissions || []).map((req) => ['permission.asked', req]),
    ...(s.pendingQuestions || []).map((req) => ['question.asked', req]),
  ];
  for (const [eventType, held] of asks) {
    // (`_auto`: a reply the closed panel sent is still out; refused, the card stays.)
    const { _auto, ...req } = held || {};
    const deliver = () => {
      const targets = resolveEventTargets({ eventType, ev: req, storesBySession: _storesBySession, parentOf: _parentOf, allStores: _allStores });
      for (const target of targets) applyEvent(target, eventType, req, EVENT_HOOKS);
      return targets.length > 0;
    };
    if (deliver() || !within) continue;
    isDescendantSession(requestOwner(req), within)
      .then((known) => { if (known && !_answered.has(String(req.requestID || req.id || req.permissionID || ''))) deliver(); })
      .catch((err) => console.warn('[ocp-v2-ws] handing over a closed panel\'s request failed', err));
  }
}

// ── Public: subscribe to raw events (any session) ────────────────────────
export function onEvent(listener) {
  _eventListeners.add(listener);
  return () => _eventListeners.delete(listener);
}

function fanout(eventType, ev) {
  for (const fn of _eventListeners) {
    try { fn(eventType, ev); } catch (e) { console.warn('[ocp-v2-ws] event listener error', e); }
  }
}

// ── Request/response (id-correlated, 30s default timeout) ──

// `turnOf`: the session whose turn the request waits for (a prompt, a command). Its clock stops while that
// session waits on the user, so only working time counts toward `timeoutMs` (createTurnClock).
function request(payload, timeoutMs = 30000, { turnOf = '' } = {}) {
  return new Promise(async (resolve, reject) => {
    try { await connect(); } catch (e) { return reject(e); }
    const id = ++_reqSeq;
    const expire = () => {
      _pending.delete(id);
      reject(new Error(`request timeout: ${payload.type}`));
    };
    let timeout;
    if (turnOf) {
      timeout = createTurnClock({ ms: timeoutMs, paused: () => sessionWaitsOnUser(turnOf), subscribe: onAsksChanged, onExpire: expire });
    } else {
      const timer = setTimeout(expire, timeoutMs);
      timeout = { cancel: () => clearTimeout(timer) };
    }
    _pending.set(id, { resolve, reject, timeout });
    _ws.send(JSON.stringify({ ...payload, id }));
  });
}

const workerQuestionRuns = new Map();
export const hasWorkerQuestions = (sessionId) => workerQuestionRuns.has(sessionId);
export const forgetWorkerQuestions = (sessionId) => workerQuestionRuns.delete(sessionId);
const workerQuestions = (run) => (run?.pending || []).filter((p) => p.kind === 'question').map((p) => ({ ...p.input, id: p.protocol?.id, sessionID: run.providerSessionId, _workerRequestId: p.requestId }));

export function syncOpenCodeWorkerQuestions(run) {
  if (run.runMode !== 'task') return;
  const sid = run.providerSessionId;
  const previous = workerQuestions(workerQuestionRuns.get(sid));
  workerQuestionRuns.set(sid, run);
  const next = workerQuestions(run);
  for (const req of previous) if (!next.some((n) => n.id === req.id)) _asks.note('question.replied', { id: req.id, sessionID: sid });
  for (const req of next) _asks.note('question.asked', req);
  for (const store of _storesBySession.get(sid) || []) {
    for (const req of previous) if (!next.some((n) => n.id === req.id)) store.removePendingQuestion(req.id);
    for (const req of next) store.addPendingQuestion(req);
  }
}

async function answerOpenCodeWorker({ sessionId, requestId, answers }, reject = false) {
  let run = workerQuestionRuns.get(sessionId);
  let pending = workerQuestions(run).find((q) => q.id === requestId);
  // An SSE question can precede the run update. Read the authoritative pending request before answering.
  if (!pending) {
    const res = await fetch(`/api/assistant/runs/${encodeURIComponent(run.runId)}`);
    if (!res.ok) throw new Error(t('workerQuestion.deliveryFailed'));
    const body = await res.json();
    if (!body.run) throw new Error(t('workerQuestion.deliveryFailed'));
    run = body.run; pending = workerQuestions(run).find((q) => q.id === requestId);
  }
  if (pending) await answerWorkerQuestion(run.runId, pending._workerRequestId, { decision: reject ? 'deny' : 'answer', answers });
  for (const store of _storesBySession.get(sessionId) || []) store.removePendingQuestion(requestId);
  return { ok: true, data: true };
}

async function settleAsk(eventType, sessionId, requestId, response) {
  const result = await response;
  if (!replyFailed(result)) {
    const event = { sessionID: sessionId, requestID: requestId };
    _asks.note(eventType, event);
    handleEvent(eventType, event);
  }
  return result;
}

// `force`: "Stop anyway" (offered after a second Stop that could not end a command): the turn ends even while that
// command may still run. A server from before it ignores the flag (a plain Stop).
async function abortSession(sessionId, { force = false } = {}) {
  const pending = _asks.openAsksOf(sessionId);
  const stored = storedAsks((owner) => owner === sessionId || knownDescendant(owner, sessionId, _parentOf));
  const result = await request({ type: 'message:abort', sessionId, ...(force ? { force: true } : {}) });
  if (!replyFailed(result)) {
    // Stop can finish after a new turn has started. Clear only the requests seen when Stop was pressed.
    for (const ask of pending) _asks.note(`${ask.kind}.replied`, { requestID: ask.id, sessionID: ask.owner });
    for (const [store, remove, id] of stored) store[remove](id);
  }
  return result;
}

export const api = {
  init:           ()              => request({ type: 'init', windowId: nativeLoopWindowId }),
  // options: { search, archived, roots, limit }. A server without
  // feature:session-list-filters ignores them and lists every live session.
  sessionList:    (options)       => request(options ? { type: 'session:list', options } : { type: 'session:list' }),
  sessionCreate:  (body, cwd)     => request({ type: 'session:create', body, cwd }),
  sessionGet:     (sessionId)     => request({ type: 'session:get', sessionId }),
  sessionUpdate:  (sessionId, body) => request({ type: 'session:update', sessionId, body }),
  sessionDelete:  (sessionId)     => request({ type: 'session:delete', sessionId }),
  sessionMessages:(sessionId)     => request({ type: 'session:messages', sessionId }),
  sessionContext: ({ sessionId, cwd } = {}) => request({ type: 'session:context', sessionId, cwd }),
  // `human` / `greetingId`: lib/greeting/ (a server that does not know them ignores them).
  send: ({ sessionId, parts, model, agent, mode, variant, cwd, tools, noAbortPrev, human, greetingId }) =>
    request({ type: 'message:send', sessionId, parts, model, agent, mode, variant, cwd, tools, noAbortPrev: !!noAbortPrev, ...(human ? { human: true } : {}), ...(greetingId ? { greetingId } : {}) }, TURN_LIMIT_MS, { turnOf: sessionId }),
  abort: abortSession,
  compact: ({ sessionId, cwd, tools } = {}) => request({ type: 'session:compact', sessionId, cwd, tools }, 5 * 60 * 1000),
  permissionReply: ({ sessionId, permissionId, response, cwd, message }) =>
    settleAsk('permission.replied', sessionId, permissionId,
      request({ type: 'permission:reply', sessionId, permissionId, response, cwd, message })),
  questionList:   ({ cwd, sessionId } = {})   => workerQuestionRuns.has(sessionId) ? Promise.resolve({ data: workerQuestions(workerQuestionRuns.get(sessionId)) }) : request({ type: 'question:list', cwd, sessionId }),
  questionReply: ({ requestId, answers, cwd, sessionId }) =>
    settleAsk('question.replied', sessionId, requestId, workerQuestionRuns.has(sessionId)
      ? answerOpenCodeWorker({ requestId, answers, sessionId })
      : request({ type: 'question:reply', requestId, answers, cwd, sessionId })),
  questionReject: ({ requestId, sessionId }) =>
    settleAsk('question.rejected', sessionId, requestId, workerQuestionRuns.has(sessionId)
      ? answerOpenCodeWorker({ requestId, sessionId }, true)
      : request({ type: 'question:reject', requestId, sessionId })),
  toolsGet:  (sessionId) => gated({ type: 'mcp:tools:get', sessionId }),
  toolsSet:  (sessionId, tools) => gated({ type: 'mcp:tools:set', sessionId, tools }, 45_000),

  // ── Newer request types: sent only when the server lists them (see
  //    ocp-v2-caps.js); otherwise they resolve { ok:false, unsupported:true }.
  sessionStatus:  ({ sessionId, cwd } = {}) => gated({ type: 'session:status', sessionId, cwd }),
  permissionList: ({ sessionId, cwd } = {}) => gated({ type: 'permission:list', sessionId, cwd }),
  sessionTodo:    ({ sessionId, cwd } = {}) => gated({ type: 'session:todo', sessionId, cwd }),
  // The shell commands of the session's tool calls, and a page of what one printed (ocp-v2-shell-logic.js).
  shellList:      ({ sessionId, cwd } = {}) => gated({ type: 'shell:list', sessionId, cwd }),
  shellOutput:    ({ sessionId, shellId, cwd, cursor, tail, limit } = {}) => gated({ type: 'shell:output', sessionId, shellId, cwd, cursor, tail, limit }),
  sessionRevert:   ({ sessionId, messageID, partID, cwd } = {}) => gated({ type: 'session:revert', sessionId, messageID, partID, cwd }),
  sessionUnrevert: ({ sessionId, cwd } = {}) => gated({ type: 'session:unrevert', sessionId, cwd }),
  sessionFork:     ({ sessionId, messageID, cwd } = {}) => gated({ type: 'session:fork', sessionId, messageID, cwd }),
  sessionChildren: ({ sessionId, cwd } = {}) => gated({ type: 'session:children', sessionId, cwd }),
  commandList:     ({ cwd } = {}) => gated({ type: 'command:list', cwd }),
  // A command is a turn: it can run as long as a prompt does.
  commandRun:      ({ sessionId, command, arguments: args, agent, model, variant, parts, cwd, tools } = {}) =>
    gated({ type: 'command:run', sessionId, command, arguments: args, agent, model, variant, parts, cwd, tools }, TURN_LIMIT_MS, { turnOf: sessionId }),
  sessionShell:    ({ sessionId, command, agent, model, cwd, tools } = {}) =>
    gated({ type: 'session:shell', sessionId, command, agent, model, cwd, tools }, 10 * 60 * 1000),
  findFiles:       ({ query, cwd, dirs } = {}) => gated({ type: 'find:files', query, cwd, dirs }, 10000),
  findSymbols:     ({ sessionId, query, cwd } = {}) => gated({ type: 'find:symbols', sessionId, query, cwd }, 10000),
  resourceList:    ({ sessionId, cwd } = {}) => gated({ type: 'resource:list', sessionId, cwd }, 15000),
  referenceList:   ({ sessionId, cwd } = {}) => gated({ type: 'reference:list', sessionId, cwd }, 15000),
  agentList:       ({ cwd } = {}) => gated({ type: 'agent:list', cwd }, 15000),
  sessionDiff:     ({ sessionId, messageID, cwd } = {}) => gated({ type: 'session:diff', sessionId, messageID, cwd }),
  vcsGet:          ({ cwd } = {}) => gated({ type: 'vcs:get', cwd }),
  vcsStatus:       ({ cwd } = {}) => gated({ type: 'vcs:status', cwd }),
  vcsDiff:         ({ cwd, mode } = {}) => gated({ type: 'vcs:diff', cwd, mode }, 60_000),
  mcpStatus:       ({ sessionId, cwd } = {}) => gated({ type: 'mcp:status', sessionId, cwd }),
  mcpConnect:      ({ sessionId, name, cwd } = {}) => gated({ type: 'mcp:connect', sessionId, name, cwd }, 60_000),
  mcpDisconnect:   ({ sessionId, name, cwd } = {}) => gated({ type: 'mcp:disconnect', sessionId, name, cwd }, 60_000),
  // Registers a server on the serve running this session and, with `persist`,
  // saves it to the OpenCode config in the same request (see ocp-v2-status.js).
  mcpAdd:          ({ sessionId, name, config, persist, cwd } = {}) => gated({ type: 'mcp:add', sessionId, name, config, persist: persist === true, cwd }, 60_000),
  envStatus:       ({ sessionId, cwd } = {}) => gated({ type: 'env:status', sessionId, cwd }),
};

function gated(payload, timeoutMs, options) {
  return gatedRequest(capabilities, request, payload, timeoutMs, options);
}
