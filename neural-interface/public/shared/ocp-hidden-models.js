// ═══════════════════════════════════════════
// SynaBun — OpenCode hidden models (client)
// ═══════════════════════════════════════════
// Settings → OpenCode per-model checkboxes: a denylist of "providerID/modelID"
// ids, so new models start enabled. The server (/api/opencode/hidden-models,
// lib/opencode-hidden-models.js) is the source of truth, so every window and
// origin and the Assistant's router agree. localStorage `ocp-hidden-models`
// stays as the Settings mirror; a mirror change
// fires the document event `ocp-hidden-models-changed`.
//
// A click is saved as a difference, never as this window's whole list: the
// mirror is one window's copy (per origin, and behind whenever a write of its
// own failed or a broadcast was missed), and sending it whole used to switch
// off again whatever had been switched on elsewhere since. So:
//   changeHiddenModels({ hide, show })  the ids of this click → PATCH; the
//                                       server's answer becomes the mirror
//   setHiddenModels(ids, off, {source}) the same for the ids a control names, each
//                                       sent with the state the click wants (the
//                                       Settings switches and Enable / Disable all)
//   saveHiddenModels(set)               the same, from the set a caller built:
//                                       only what differs from the mirror is sent
// Answers and broadcasts are ordered by the server's (generation, version), so
// a broadcast of a later change that arrives before the answer of an earlier
// request is never undone by that answer.
// A change the server did not take (it is restarting, the file is locked) is
// tried again, then given up: the mirror goes back to the server's list and
// `ocp-hidden-models-save-failed` says so, instead of this window showing a
// state that the next reload silently undoes.
// A server from before the PATCH (it lists no `patch` capability) gets the
// whole list, built from the list it has at that moment plus the click.
// Before the server kept this list it lived only in localStorage: the first
// window that finds the server store never written pushes its local list up once.

export const HIDDEN_MODELS_KEY = 'ocp-hidden-models';
export const HIDDEN_MODELS_EVENT = 'ocp-hidden-models-changed';
/** Fired on `document` when a change could not be saved; `detail` = { error, code, hide, show }. The mirror is the server's list again by then. */
export const HIDDEN_MODELS_SAVE_FAILED_EVENT = 'ocp-hidden-models-save-failed';
const ENDPOINT = '/api/opencode/hidden-models';
/** The waits before a change that was not taken is sent again (ms). */
export const SAVE_RETRY_WAITS_MS = Object.freeze([400, 1500]);
/** How long a read of the list may take. Without an end, a request that never answers would hold back every later read. */
export const HIDDEN_MODELS_TIMEOUT_MS = 10_000;

let _chain = Promise.resolve();
let _pending = 0;
let _hydrating = null;
let _migrationRefused = false; // the server refused the one-time import (403: a guest): never sent again by this page
let _canPatch = null; // null: not asked yet
let _serverList = null; // the list of the server's newest answer
let _serverVersion = -1; // its version,
let _serverGeneration = null; // the generation that version counts in (a server that says it), and
let _acceptedSeq = 0; //    which request of this window it answered: an older answer that arrives late is not taken for news
let _seq = 0; // requests of this window, in the order they were sent
let _failed = null; // the failure of a change in the current run of writes
let _preEdit = null; // the copy as it was before the current run of writes began: put back when nothing is known of the server

// A mirror can be stale, missing, or already updated by another window. Only
// a server answer can open the pickers. Hide immediately, show on confirmation.
let selectorHidden = null;
let selectorFailed = false; // the last read brought no usable list, and this window never had one
const pendingHides = new Set();
const listeners = new Set();

export function onOpencodeVisibilityChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publishVisibility() {
  if (!_serverList) return;
  const next = new Set([..._serverList, ...pendingHides].map(id => id.toLowerCase()));
  if (selectorHidden && next.size === selectorHidden.size && [...next].every(id => selectorHidden.has(id))) return;
  selectorHidden = next;
  tellPickers();
}

function tellPickers() {
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* independent pickers */ }
  }
}

export function opencodeVisibilityKnown() { return selectorHidden !== null; }
/**
 * 'known', 'loading' or 'unavailable' (it could not be read: a picker says so instead of loading for ever). Stays
 * 'unavailable' until a read brings the list; a picker asks again when it is opened (hydrateHiddenModels).
 */
export function opencodeVisibilityState() { return selectorHidden ? 'known' : selectorFailed ? 'unavailable' : 'loading'; }
export function opencodeModelEnabled(id) {
  if (!selectorHidden) return false;
  const key = String(id || '').trim().toLowerCase();
  return key.includes('/') ? !selectorHidden.has(key) : !hiddenModelMatch(key, selectorHidden);
}
export function selectorHiddenModels() { return selectorHidden && new Set(selectorHidden); }

// The Assistant catalog, PATCH and sync message carry the store's revision.
// A catalog from before revisions may fill a cold window only.
export function acceptOpencodeVisibility(data) {
  const ids = data?.providers?.opencode ?? data?.hidden?.opencode ?? data?.opencodeHidden;
  const meta = data?.opencodeVisibility;
  if (data?.ok === false || data?.hiddenUnknown?.opencode || !Array.isArray(ids) || (meta?.initialized === false && readMirror().length)) return;
  if (_serverGeneration !== null && (finite(meta?.generation) === null || finite(meta?.version) === null)) return;
  applyHiddenModels(ids, meta?.version, 0, meta?.generation);
}

function readMirror() {
  try {
    const value = JSON.parse(localStorage.getItem(HIDDEN_MODELS_KEY) || '[]');
    return Array.isArray(value) ? value.map(String) : [];
  } catch { return []; }
}

function writeMirror(list) {
  try { localStorage.setItem(HIDDEN_MODELS_KEY, JSON.stringify(list)); } catch {}
}

function sameList(a, b) {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function notify() {
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent(HIDDEN_MODELS_EVENT));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What differs between two lists: the ids to switch off (`hide`) and on (`show`) to get from `before` to `after`. */
export function diffHiddenModels(before, after) {
  const was = new Set([...before].map(String));
  const now = new Set([...after].map(String));
  return { hide: [...now].filter((id) => !was.has(id)), show: [...was].filter((id) => !now.has(id)) };
}

/** `list` after switching `hide` off and `show` on. */
export function applyHiddenChange(list, { hide = [], show = [] } = {}) {
  const next = new Set([...list].map(String));
  for (const id of hide) next.add(String(id));
  for (const id of show) next.delete(String(id));
  return [...next];
}

/** One request → { ok, status, data, seq, error, code, retryable }. Never throws. `timeoutMs`: given up after that long. */
async function call(method, body, { timeoutMs = 0 } = {}) {
  const seq = (_seq += 1);
  const ctrl = timeoutMs ? new AbortController() : null;
  const timer = ctrl && setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  try {
    const res = await fetch(ENDPOINT, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) return { ok: true, status: res.status, data, seq };
    // A busy or restarting server is worth another try; a refusal (403, a bad id, an unreadable file, a 503 that
    // says itself it will not pass, as the owner check's PEER_UNAVAILABLE does) is not.
    const retryable = data?.retryable === true || (data?.retryable !== false && (res.status === 502 || res.status === 503 || res.status === 504));
    return { ok: false, status: res.status, data, seq, error: data?.error || `HTTP ${res.status}`, code: data?.code || null, retryable };
  } catch (error) {
    return { ok: false, status: 0, data: null, seq, error: error?.message || 'network error', code: 'NETWORK', retryable: true };
  } finally { clearTimeout(timer); }
}

const finite = (value) => (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

/**
 * Take a server answer's list as the newest known one, unless a newer one was seen already.
 * A server that says the generation its versions count in (`generation`, which moves on when the count starts
 * again: a restored backup, a restart): the highest (generation, version) is the newest, whichever request or
 * broadcast brought it. A broadcast of a later change can arrive before the answer of an earlier request, and
 * that answer is older news.
 * A server that does not (a build from before generations): the answer of a request this window sent later
 * (`seq`), or a higher version of the list; a message with neither is taken as it comes.
 */
function noteServer(data, seq = 0) {
  if (data?.unknown || !Array.isArray(data?.models) || data.models.some(id => typeof id !== 'string' || !id.includes('/'))) return false;
  const version = finite(data.version);
  const generation = finite(data.generation);
  if (generation !== null && version !== null) {
    if (_serverGeneration !== null && (generation < _serverGeneration || (generation === _serverGeneration && version < _serverVersion))) return false;
    _serverGeneration = generation;
  } else {
    const later = seq > _acceptedSeq;
    if (!later && !(version !== null ? version > _serverVersion : seq === 0)) return false;
  }
  if (seq > _acceptedSeq) _acceptedSeq = seq;
  if (version !== null) _serverVersion = version;
  _serverList = data.models.map(String);
  publishVisibility();
  if (Array.isArray(data.capabilities)) _canPatch = data.capabilities.includes('patch');
  return true;
}

/** The hidden set as this window knows it (the localStorage mirror). */
export function getHiddenModels() {
  return new Set(readMirror());
}

/** The hidden id a model id names (full "provider/model", or a bare model id), else null. */
export function hiddenModelMatch(id, hidden = getHiddenModels()) {
  const want = String(id || '').trim().toLowerCase();
  if (!want) return null;
  for (const h of hidden) {
    const full = String(h).toLowerCase();
    if (full === want || (!want.includes('/') && full.split('/').slice(1).join('/') === want)) return String(h);
  }
  return null;
}

/**
 * Mirror the server's list locally; fires the change event when it differs.
 * Ignored while this window's own change is still on its way (its answer
 * brings the list as it is after it). `version` and `generation` (the server's,
 * when the caller has them: a broadcast carries both) keep an older message
 * from replacing a newer answer.
 */
export function applyHiddenModels(models, version = null, seq = 0, generation = null) {
  if (!Array.isArray(models)) return false;
  if (!noteServer({ models, version, generation }, seq)) return false;
  if (_pending > 0) return false;
  const next = (_serverList || models).map(String);
  if (sameList(readMirror(), next)) return false;
  writeMirror(next);
  notify();
  return true;
}

/** Send one change: a PATCH where the server has it, else the whole list built from the server's own at that moment. */
async function sendChange(change) {
  if (_canPatch === null) {
    const seen = await call('GET');
    if (!seen.ok) return seen;
    noteServer(seen.data, seen.seq);
    _canPatch = Array.isArray(seen.data.capabilities) && seen.data.capabilities.includes('patch');
  }
  if (_canPatch) {
    const res = await call('PATCH', { hide: change.hide, show: change.show, source: change.source || undefined });
    // A page newer than the server it talks to after all (the capability came from an earlier server): the old way.
    if (!res.ok && (res.status === 404 || res.status === 405)) _canPatch = false;
    else return res;
  }
  const base = await call('GET');
  if (!base.ok) return base;
  noteServer(base.data, base.seq);
  // With the version it was made on: a server that checks it refuses the list if another window saved meanwhile.
  return call('PUT', { models: applyHiddenChange(base.data.models || [], change), version: finite(base.data.version) ?? undefined, source: change.source || undefined });
}

/**
 * Switch models off (`hide`) and on (`show`): the mirror at once, then the
 * server (changes are sent one after the other, each as its own difference).
 * Resolves { ok, models, error?, code? } once this change was taken or given
 * up. Callers fire the change event for their own optimistic update, as before.
 */
export function changeHiddenModels({ hide = [], show = [], source = null } = {}) {
  const change = { hide: [...new Set([...hide].map(String))], show: [...new Set([...show].map(String))], source };
  if (!change.hide.length && !change.show.length) return Promise.resolve({ ok: true, models: readMirror(), changed: false });
  // The copy before the first change of this run: what this window goes back to when a change fails and the server
  // never answered (it was down from the start), instead of showing what nothing saved.
  if (_preEdit === null) _preEdit = readMirror();
  writeMirror(applyHiddenChange(readMirror(), change));
  _pending += 1;
  for (const id of change.hide) pendingHides.add(id);
  publishVisibility();
  const run = _chain.catch(() => null).then(async () => {
    let res = await sendChange(change);
    for (const ms of SAVE_RETRY_WAITS_MS) {
      if (res.ok || !res.retryable) break;
      await wait(ms);
      res = await sendChange(change);
    }
    if (res.ok) noteServer(res.data, res.seq);
    else _failed = { error: res.error, code: res.code, hide: change.hide, show: change.show };
    return res;
  }).then(async (res) => {
    _pending -= 1;
    if (_pending > 0) return res; // a later change of this window is still on its way: its answer settles the mirror
    const failed = _failed;
    _failed = null;
    if (failed) {
      // Not saved: this window must not go on showing what the server does not have.
      const seen = await call('GET');
      if (seen.ok) noteServer(seen.data, seen.seq);
    }
    if (_pending === 0) {
      // The server's newest list, when this window ever had one; else (it never answered) the copy as it was
      // before this run of changes, when one of them failed.
      const settled = _serverList || (failed ? _preEdit : null);
      _preEdit = null;
      pendingHides.clear();
      publishVisibility();
      if (settled && !sameList(readMirror(), settled)) { writeMirror(settled); notify(); }
    }
    if (failed && typeof document !== 'undefined') document.dispatchEvent(new CustomEvent(HIDDEN_MODELS_SAVE_FAILED_EVENT, { detail: failed }));
    return res;
  });
  _chain = run;
  return run.then((res) => ({ ok: res.ok, models: readMirror(), error: res.ok ? undefined : res.error, code: res.ok ? undefined : res.code }));
}

/**
 * Save the hidden set a caller built from getHiddenModels(): only what differs
 * from the mirror is sent, so a mirror that is behind the server never puts
 * its old entries back. Callers fire the change event.
 */
export function saveHiddenModels(set, { source = 'settings-opencode' } = {}) {
  return changeHiddenModels({ ...diffHiddenModels(readMirror(), set), source });
}

/**
 * Switch exactly the models `ids` off (`hidden` true) or on (false), every one of them, whatever this window's
 * copy says about them: what a click names. A switch, a card's "Enable all" / "Disable all" and the Maritaca card
 * use it (saveHiddenModels sends only what differs from the copy, so an id the copy already shows in the wanted
 * state, wrongly, would never reach the server). `source` names the control in the record of changes.
 * Callers fire the change event.
 */
export function setHiddenModels(ids, hidden, { source = null } = {}) {
  const list = [...new Set([...(ids || [])].map((id) => String(id || '').trim()).filter(Boolean))];
  return changeHiddenModels(hidden ? { hide: list, source } : { show: list, source });
}

/** Pull the server's list into the mirror (and migrate a pre-server local list once). */
export function hydrateHiddenModels() {
  if (_hydrating) return _hydrating;
  _hydrating = (async () => {
    try {
      const seen = await call('GET', undefined, { timeoutMs: HIDDEN_MODELS_TIMEOUT_MS });
      if (!seen.ok) return getHiddenModels();
      const data = seen.data;
      if (data.unknown || !Array.isArray(data.models)) return getHiddenModels();
      const local = readMirror();
      if (data.initialized === false && local.length && _pending === 0) {
        // A refusal is asked once: a 403 (a guest) stays one. A failure (5xx, the network) may pass later.
        const migrated = _migrationRefused ? { ok: false, status: 403 } : await call('PUT', { models: local, migrate: true, source: 'migration' }, { timeoutMs: HIDDEN_MODELS_TIMEOUT_MS });
        if (!migrated.ok && migrated.status === 403) _migrationRefused = true;
        if (migrated.ok && !migrated.data.unknown && migrated.data?.models) applyHiddenModels(migrated.data.models, migrated.data.version, migrated.seq, migrated.data.generation);
        // Not taken (a guest, an error): this window still knows what to hide, the server's list and its own
        // ids, so the pickers open. Nothing more is written to the server.
        else applyHiddenModels([...new Set([...data.models.map(String), ...local.filter(id => id.includes('/'))])], data.version, seen.seq, data.generation);
      } else {
        // What this server can do is read from every answer of its own: a restart may have changed it.
        _canPatch = Array.isArray(data.capabilities) && data.capabilities.includes('patch');
        applyHiddenModels(data.models, data.version, seen.seq, data.generation);
      }
    } catch {}
    return getHiddenModels();
  })().finally(() => {
    _hydrating = null;
    // Said once: a picker that asks again on every such message would otherwise never stop asking.
    if (!selectorHidden && !selectorFailed) { selectorFailed = true; tellPickers(); }
  });
  return _hydrating;
}

if (typeof window !== 'undefined' && typeof fetch === 'function') hydrateHiddenModels();
