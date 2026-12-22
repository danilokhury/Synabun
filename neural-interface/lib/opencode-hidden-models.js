// ═══════════════════════════════════════════
// SynaBun — OpenCode hidden models (~/.synabun/data/opencode-hidden-models.json)
// ═══════════════════════════════════════════
//
// Settings → OpenCode per-model checkboxes. A denylist of "providerID/modelID"
// ids, so new models start enabled. This file is the source of truth: the
// Assistant's catalog, router and dispatcher read it here, and every browser
// window mirrors it into localStorage `ocp-hidden-models` for the synchronous
// OpenCode pickers (public/shared/ocp-hidden-models.js). `initialized` stays
// false until the first write, so a window holding choices made before the
// server kept them can migrate them once.
//
// A model changes state only when the owner changes that model. So a click is
// saved as a difference (`update({ hide, show })`, PATCH), made on the document
// that is on disk at that moment: a window whose copy of the list is behind
// (another origin, a write of its own that failed, a broadcast it missed) can
// no longer put the whole of its old list back. `set` (PUT, the whole list) is
// kept for the one-time migration and for a page from before the PATCH.
//
// Every save is one read-modify-write, alone among SynaBun's writers (the
// OS-held mutex of lib/hidden-models-file.js hiddenModelsLockPath), with a
// second look at the file right before the new one takes its place, in one
// rename that is tried again on Windows while another program holds the old
// file. A file that is there and cannot be read or parsed is never "no list":
// reads keep the last list this process saw (else the copy of the last save,
// <file>.bak), `initialized` stays true so no window migrates over it, and
// nothing is saved over it (409 HIDDEN_UNREADABLE). Every change is written to
// the record of changes with who asked (createHiddenModelsAudit).

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { Router } from 'express';
import { createWriterLock } from './rulesets/lock.js';
import { describeHiddenModelsCaller, fileStamp, hiddenModelsLockPath, readLastGood, replaceFileAtomic, saveLastGood, sleepSync } from './hidden-models-file.js';

export const MAX_HIDDEN_MODELS = 5000;
export const HIDDEN_MODELS_SYNC_TYPE = 'opencode:hidden-models-changed';
/** How long a save waits for another process that is saving. */
export const OPENCODE_HIDDEN_LOCK_TIMEOUT_MS = 2000;
/** How many times one save is made again on a file that changed under it before it gives up. */
export const OPENCODE_HIDDEN_SAVE_ATTEMPTS = 3;
/** What the endpoint can do beyond GET and the whole-list PUT; the page sends a PATCH only while `patch` is listed. */
export const OPENCODE_HIDDEN_CAPABILITIES = Object.freeze(['patch', 'changes']);

const FILE_IO = Object.freeze({ mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync });
const NO_FILE = 'absent';

function hiddenError(message, code = 'HIDDEN_MODELS_INVALID', status = 400, extra = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  Object.assign(error, extra);
  return error;
}

const validId = (value) => {
  const id = typeof value === 'string' ? value.trim() : '';
  return id && id.length <= 300 && id.includes('/') && !id.startsWith('/') && !id.endsWith('/') ? id : '';
};

/** Unique, sorted "provider/model" ids; anything else is dropped. */
export function normalizeHiddenModels(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const value of list) {
    const id = validId(value);
    if (!id) continue;
    out.add(id);
    if (out.size >= MAX_HIDDEN_MODELS) break;
  }
  return [...out].sort();
}

export function createOpencodeHiddenModelsStore({
  path, now = Date.now, log = () => {}, audit = null,
  lockPath = path ? hiddenModelsLockPath(path) : null, lockTimeoutMs = OPENCODE_HIDDEN_LOCK_TIMEOUT_MS,
  // The file calls (node:fs by default) and the wait between two tries of a rename: seams for tests.
  fs: io = FILE_IO, sleep = sleepSync,
} = {}) {
  if (!path) throw new Error('createOpencodeHiddenModelsStore requires path');
  const empty = Object.freeze({ models: [], initialized: false, version: 0, updatedAt: null });
  let cached = null; // { stamp, value, set, readable }
  let unreadableSaid = null; // the reading that was last reported as unreadable (said once, not on every read)
  const listeners = new Set();
  let currentGeneration = Math.max(1, Math.floor(Number(now()) || 1)); // see generation()
  let lastVersion = null;

  const revisionOf = (raw) => createHash('sha256').update(raw).digest('hex');
  function revisionOnDisk() {
    try { return revisionOf(io.readFileSync(path, 'utf8')); }
    catch (error) { return error?.code === 'ENOENT' ? NO_FILE : `unreadable:${error?.code || 'read'}`; }
  }
  const valueOf = (doc) => ({ models: normalizeHiddenModels(doc.models), initialized: true, version: Number(doc.version) || 0, updatedAt: doc.updatedAt || null });
  function parse(raw) {
    // A byte order mark in front (a hand edit saved by a Windows editor) is not part of the document.
    const doc = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
    const problem = opencodeHiddenShapeProblem(doc);
    if (problem) throw new Error(problem);
    return valueOf(doc);
  }
  /**
   * The list to go by while the file cannot be read: the last this process saw, else the copy of the last save,
   * else none, marked `unknown` (still a written store, so no window migrates over it): an unknown list is never
   * "nothing is off". The Assistant withholds OpenCode from routing and dispatch while it is unknown
   * (lib/assistant-catalog.js hiddenListUnknown); selectors wait for a known list.
   */
  function lastGood(why) {
    let value = cached?.value?.initialized && !cached.value.unknown ? cached.value : null;
    let from = value ? 'memory' : null;
    if (!value) {
      const raw = readLastGood(path);
      if (raw !== null) { try { value = parse(raw); from = 'backup'; } catch { value = null; } }
    }
    if (!value) { value = { ...empty, initialized: true, unknown: true, unknownReason: `${basename(path)} could not be read (${why}) and no copy of a last save exists` }; from = 'nothing'; }
    if (unreadableSaid !== why) {
      unreadableSaid = why;
      const detail = `${path} could not be read (${why}); the list in use is ${from === 'memory' ? 'the last one read' : from === 'backup' ? 'the copy of the last save' : 'unknown until the file is fixed (the Assistant routes and dispatches nothing to OpenCode meanwhile)'}, and nothing is saved over the file`;
      try { log('hidden-models:unreadable', detail); } catch { /* nothing to say it to */ }
      try { audit?.note?.({ store: 'opencode', provider: 'opencode', reason: 'unreadable', detail }); } catch { /* the record is a help */ }
    }
    return value;
  }
  /** The document on disk, never the copy in memory: { value, rev, readable, exists }. */
  function load() {
    let raw;
    try { raw = io.readFileSync(path, 'utf8'); }
    catch (error) {
      if (error?.code === 'ENOENT') return { value: empty, rev: NO_FILE, readable: true, exists: false };
      return { value: lastGood(error?.code || 'read error'), rev: `unreadable:${error?.code || 'read'}`, readable: false, exists: true };
    }
    try {
      const value = parse(raw);
      unreadableSaid = null;
      return { value, rev: revisionOf(raw), readable: true, exists: true };
    } catch (error) {
      return { value: lastGood(error?.message || 'not JSON'), rev: revisionOf(raw), readable: false, exists: true };
    }
  }
  function remember(found, stamp) {
    noteVersion(found.value.version);
    cached = { stamp, value: found.value, set: new Set(found.value.models.map(id => id.toLowerCase())), readable: found.readable };
    return cached.value;
  }
  // The generation of the count of versions: a page orders the answers and broadcasts it gets by (generation,
  // version), so an older answer that arrives late never replaces a newer one. It starts at this process's start
  // and moves on whenever the version on disk goes back (a restored backup, a file removed and made again), so
  // a lower version of a newer generation is still taken. A number that only grows, within this process and
  // across restarts (a clock reading in ms). (Its two variables are at the top.)
  function noteVersion(version) {
    if (lastVersion !== null && version < lastVersion) currentGeneration = Math.max(currentGeneration + 1, Math.floor(Number(now()) || 0));
    lastVersion = version;
  }
  /** The current generation (see above). */
  function generation() { read(); return currentGeneration; }
  function read() {
    const seen = fileStamp(path, io);
    // The look itself failed: that says nothing about the file, so the list stays as it was read last.
    if (seen.state === 'unknown' && cached) return cached.value;
    if (cached && seen.state !== 'unknown' && cached.stamp === seen.stamp) return cached.value;
    return remember(load(), seen.state === 'unknown' ? null : seen.stamp);
  }
  // Read the ids and their revision together, even if another process writes the file.
  function snapshot() { return { ...read(), generation: currentGeneration }; }
  function list() { return read().models; }
  function hiddenSet() { read(); return cached.set; }
  // The completion picker asks one id at a time. An unknown list withholds every id.
  function has(id) { return hiddenSet().has(String(id || '').trim().toLowerCase()) || !!cached.value.unknown; }
  /** Whether the file, when there is one, could be read at the last look. */
  function readable() { read(); return cached.readable !== false; }
  /** False while the file cannot be read and neither this process nor the copy of the last save knows the list. */
  function known() { return read().unknown !== true; }
  /** Why the list is unknown (a sentence), or null while it is known. */
  function unknownReason() { const value = read(); return value.unknown ? (value.unknownReason || `${basename(path)} could not be read`) : null; }

  /** Run `fn` as the only SynaBun writer of the file. Throws (nothing was changed) when the mutex cannot be had. */
  function alone(fn) {
    const lock = createWriterLock(lockPath, { timeoutMs: lockTimeoutMs });
    try { lock.enter(); } catch (error) {
      lock.close();
      if (error?.code === 'BUSY') throw hiddenError('Another SynaBun process is saving the OpenCode model list right now, so nothing was changed. Try again in a moment.', 'HIDDEN_BUSY', 503, { retryable: true });
      throw hiddenError(`SynaBun could not lock the OpenCode model list (${lockPath}): ${error?.cause?.message || error?.message || error}. Nothing was changed.`, 'HIDDEN_LOCK_UNAVAILABLE', 503);
    }
    try { return fn(); } finally { lock.leave(); lock.close(); }
  }

  /**
   * One read-modify-write. `decide(current)` gets the list as it is on disk at that moment and answers the
   * whole list after the change, or null for none; it runs again when the file changed before the new one
   * could take its place. An absent file is written even for an unchanged list (the store then counts as
   * written). `meta` = { reason, caller } for the record and the listeners.
   * Returns { models, initialized, version, updatedAt, changed, added, removed }.
   */
  function change(decide, meta = {}) {
    const saved = alone(() => {
      for (let attempt = 1; ; attempt += 1) {
        const found = load();
        if (!found.readable) throw hiddenError(`The OpenCode model list (${path}) could not be read as JSON right now, so it was left as it is. If it stays that way, fix or remove it.`, 'HIDDEN_UNREADABLE', 409, { retryable: true });
        const current = found.value;
        // A whole list made on an earlier version would put back what was changed since (checked here, inside the mutex).
        if (meta.expectedVersion !== undefined && Number(meta.expectedVersion) !== current.version) throw reloadRequired(current.version);
        const wanted = decide(current);
        const models = wanted ? normalizeHiddenModels(wanted) : current.models;
        const before = new Set(current.models);
        const after = new Set(models);
        const added = models.filter((id) => !before.has(id));
        const removed = current.models.filter((id) => !after.has(id));
        const changed = added.length > 0 || removed.length > 0;
        if (!changed && !(wanted && !found.exists)) return { value: current, changed: false, added, removed, wrote: false };
        const next = { models, version: current.version + 1, updatedAt: new Date(now()).toISOString() };
        const body = JSON.stringify(next, null, 2) + '\n';
        io.mkdirSync(dirname(path), { recursive: true });
        const tmp = `${path}.${process.pid}.${now()}.tmp`;
        try {
          io.writeFileSync(tmp, body, 'utf8');
          // Once more, with the new file ready: a writer outside the mutex (a hand edit, an older build) may
          // have saved since `found` was read. Its document is the newer one: the change is made again on it.
          if (revisionOnDisk() !== found.rev) {
            if (attempt >= OPENCODE_HIDDEN_SAVE_ATTEMPTS) throw hiddenError('The OpenCode model list kept changing while SynaBun was saving it, so it was left as it is. Try again in a moment.', 'HIDDEN_BUSY', 503, { retryable: true });
            continue;
          }
          replaceFileAtomic(tmp, path, { io, sleep });
        } finally {
          try { io.rmSync(tmp, { force: true }); } catch { /* nothing left */ }
        }
        saveLastGood(path, body);
        const value = { ...next, initialized: true };
        const seen = fileStamp(path, io);
        remember({ value, readable: true }, seen.state === 'present' ? seen.stamp : null);
        return { value, changed, added, removed, wrote: true };
      }
    });
    if (saved.changed) {
      try { audit?.record?.({ store: 'opencode', provider: 'opencode', reason: meta.reason || 'user', added: saved.added, removed: saved.removed, total: saved.value.models.length, version: saved.value.version, caller: meta.caller || null }); } catch { /* the record is a help */ }
    }
    // Outside the mutex: a listener may read or save in its turn. (`set` tells its listeners of every call, as it always did.)
    if (saved.changed || meta.always) for (const listener of listeners) { try { listener(saved.value, { changed: saved.changed, added: saved.added, removed: saved.removed, reason: meta.reason || null }); } catch { /* a listener's own trouble */ } }
    return { ...saved.value, changed: saved.changed, added: saved.added, removed: saved.removed };
  }

  /**
   * Replace the whole list. `meta.expectedVersion`: the version the list was made on; a different one on disk is
   * refused (409 HIDDEN_RELOAD_REQUIRED, `version` = the one on disk) and nothing changes. The route always
   * passes one; a caller of the store that leaves it out replaces whatever is there.
   */
  function set(models, meta = {}) {
    if (!Array.isArray(models)) throw hiddenError('models must be an array of "provider/model" ids');
    return change(() => models, { reason: 'whole-list', ...meta, always: true });
  }

  /** The whole list, only while the store was never written (decided inside the mutex). Returns the state plus `migrated`. */
  function migrate(models, meta = {}) {
    if (!Array.isArray(models)) throw hiddenError('models must be an array of "provider/model" ids');
    if (read().initialized) return { ...cached.value, changed: false, added: [], removed: [], migrated: false };
    let did = false;
    const result = change((current) => { did = !current.initialized; return did ? models : null; }, { reason: 'migration', ...meta });
    return { ...result, migrated: did };
  }

  /**
   * Switch models off (`hide`) and on (`show`), on the list as it is on disk when the change is saved: every
   * other id stays as it is there. Ids are matched without regard to case. Returns the new state plus
   * `changed`, `added` (now off) and `removed` (now on).
   */
  function update({ hide = [], show = [] } = {}, meta = {}) {
    const key = (id) => String(id).trim().toLowerCase();
    const hideIds = (Array.isArray(hide) ? hide : []).map(validId).filter(Boolean);
    const showKeys = new Set((Array.isArray(show) ? show : []).map((id) => (typeof id === 'string' ? key(id) : '')).filter(Boolean));
    return change((current) => {
      const next = new Map(current.models.map((id) => [key(id), id]));
      for (const id of hideIds) if (!next.has(key(id))) next.set(key(id), id);
      for (const k of showKeys) next.delete(k);
      return [...next.values()];
    }, { reason: 'user', ...meta });
  }

  function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  return { read, snapshot, list, hiddenSet, has, readable, known, unknownReason, generation, set, migrate, update, change, onChange, path, lockPath };
}

/** 409 HIDDEN_RELOAD_REQUIRED: a whole list made on another version than the one on disk. */
function reloadRequired(version) {
  return hiddenError(
    'The model list changed since this page read it, so its whole list was not saved (it would have put back what was switched since). Reload the page and switch the models again.',
    'HIDDEN_RELOAD_REQUIRED', 409, { version },
  );
}

/**
 * What is wrong with a parsed document of the OpenCode list, or null for a good one: a JSON object whose `models`
 * is an array of strings, `version` (when there) a whole number ≥ 0, `updatedAt` (when there) a string or null.
 * Anything else ({"models": null}, a list of numbers) is a file that cannot be read, never an empty list.
 */
export function opencodeHiddenShapeProblem(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'not a JSON object';
  if (!Array.isArray(doc.models)) return '"models" is not a list';
  if (doc.models.some((id) => typeof id !== 'string')) return '"models" holds something that is not an id';
  if (doc.version !== undefined && doc.version !== null && !(Number.isInteger(doc.version) && doc.version >= 0)) return '"version" is not a whole number';
  if (doc.updatedAt !== undefined && doc.updatedAt !== null && typeof doc.updatedAt !== 'string') return '"updatedAt" is not a date';
  return null;
}

/**
 * GET   /         → { ok, models, initialized, version, generation, updatedAt, readable, unknown?, capabilities }
 *                 (`generation` + `version` order answers and broadcasts: see the store's generation())
 * PATCH /         { hide?: [], show?: [], source? } → the new state plus changed / added / removed. The click of
 *                 one model (or of a card's enable all / disable all): only those ids change.
 * PUT   /         { models, migrate?, version?, source? } → the new state. `migrate: true` writes only while the
 *                 store was never written (one-time localStorage import). Without it the whole list is replaced,
 *                 and only on the `version` it was made on: no version (a tab opened before the PATCH, which
 *                 sent its whole old list) or another one is 409 HIDDEN_RELOAD_REQUIRED with the version on
 *                 disk, and nothing changes.
 * GET   /changes  → { ok, changes: [...] }: the record of changes, newest first (owner only; `audit` given).
 * Guests may read the list (their pickers need it) but not write. `ownerGate(req, res)` (server.js
 * hiddenModelsOwnerGate) is asked before every write: it answers the request and returns anything but true for a
 * caller that is not the owner's own page (an agent's own call, a request without the page secret); without one
 * (a test) every non-guest writes, as before. 409 HIDDEN_UNREADABLE and 503 HIDDEN_BUSY /
 * HIDDEN_LOCK_UNAVAILABLE: nothing was changed.
 */
export function createOpencodeHiddenModelsRouter({ store, isGuestRequest = () => false, broadcastSync = () => {}, audit = null, ownerGate = null } = {}) {
  if (!store) throw new Error('createOpencodeHiddenModelsRouter requires a store');
  const router = Router();
  const generation = () => (typeof store.generation === 'function' ? store.generation() : undefined);
  const view = (value) => ({ models: value.models, initialized: value.initialized, version: value.version, generation: generation(), updatedAt: value.updatedAt, ...(value.unknown ? { unknown: true } : {}) });
  const fail = (res, error) => res.status(error.status || 500).json({
    ok: false, error: error.message, code: error.code || null, retryable: error.retryable === true || undefined,
    ...(Number.isFinite(error.version) ? { version: error.version, generation: generation() } : {}),
  });
  const announce = (result) => { if (result.changed) broadcastSync({ type: HIDDEN_MODELS_SYNC_TYPE, models: result.models, version: result.version, generation: generation() }); };
  router.get('/', (req, res) => {
    try { res.json({ ok: true, ...view(store.read()), readable: typeof store.readable === 'function' ? store.readable() : true, capabilities: OPENCODE_HIDDEN_CAPABILITIES }); }
    catch (error) { res.status(500).json({ ok: false, error: error.message }); }
  });
  router.get('/changes', (req, res) => {
    if (isGuestRequest(req)) return res.status(403).json({ ok: false, error: 'Admin only' });
    try { res.json({ ok: true, changes: audit?.recent?.(req.query?.limit) || [] }); }
    catch (error) { res.status(500).json({ ok: false, error: error.message }); }
  });
  router.patch('/', (req, res) => {
    if (isGuestRequest(req)) return res.status(403).json({ ok: false, error: 'Admin only' });
    if (ownerGate && ownerGate(req, res) !== true) return undefined;
    try {
      const body = req.body || {};
      const toList = (value) => (Array.isArray(value) ? value : (typeof value === 'string' && value.trim() ? [value] : []));
      const hide = toList(body.hide);
      const show = toList(body.show);
      if (!hide.length && !show.length) throw hiddenError('Pass hide and/or show: arrays of "provider/model" ids.', 'MODELS_REQUIRED');
      if (hide.length + show.length > MAX_HIDDEN_MODELS) throw hiddenError(`At most ${MAX_HIDDEN_MODELS} ids per request.`, 'TOO_MANY');
      const result = store.update({ hide, show }, { caller: describeHiddenModelsCaller(req, { via: 'PATCH /api/opencode/hidden-models' }) });
      announce(result);
      res.json({ ok: true, changed: result.changed, added: result.added, removed: result.removed, ...view(result) });
    } catch (error) { fail(res, error); }
  });
  router.put('/', (req, res) => {
    if (isGuestRequest(req)) return res.status(403).json({ ok: false, error: 'Admin only' });
    if (ownerGate && ownerGate(req, res) !== true) return undefined;
    try {
      const caller = describeHiddenModelsCaller(req, { via: 'PUT /api/opencode/hidden-models' });
      if (req.body?.migrate === true) {
        const result = store.migrate(req.body?.models, { caller });
        announce(result);
        return res.json({ ok: true, migrated: result.migrated, changed: result.changed, ...view(result) });
      }
      // The whole list is taken only together with the version it was made on: a tab opened before the PATCH
      // existed sends the list it loaded then, and saving it would switch back whatever changed since.
      const version = req.body?.version;
      if (!Number.isInteger(version)) throw reloadRequired(store.read().version);
      const result = store.set(req.body?.models, { caller, expectedVersion: version });
      announce(result);
      res.json({ ok: true, migrated: false, changed: result.changed, ...view(result) });
    } catch (error) { fail(res, error); }
  });
  return router;
}
