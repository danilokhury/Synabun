// ── The tabs SynaBun opened in a browser the user owns, by DevTools target id ──
//
// In a MoreLogin profile (or the user's Chrome over CDP) the browser outlives every SynaBun session: closing a
// session only disconnects, and each tab stays. A tab SynaBun opened is its own to close; every other tab is the
// owner's and is never touched. server.js knew its own tabs by their Playwright page (synabunOpenedPages), which
// is gone the moment the session's connection is: on 2026-11-28 a session was retired because nothing in it
// answered, its frozen TikTok Studio tab stayed in MoreLogin profile P-1, and nothing could tell later that the tab
// was SynaBun's. Every scheduled launch on that profile then failed for 40 hours on that tab's workers
// (lib/browser-network-guard.js).
//
// This registry keeps the DevTools target id of every tab SynaBun opens, per profile, in memory and in
// DATA_HOME/data/browser-own-targets.json (a tab outlives a server restart too). A target id is the browser's own
// name for a tab and lasts as long as that browser runs; a profile that was stopped and started gives every tab a
// new one, so a tab the browser restored is never mistaken for SynaBun's. Two things read it:
//   - the network guard, for a page whose target never answers (`classify`): 'orphan' (SynaBun's tab, no live
//     session works in it: closed), 'live' (a live session's tab: left alone) or 'foreign' (not SynaBun's: left
//     alone);
//   - the retirement of a session that stopped answering (`closeOwnTargets`), which closes the session's own tabs
//     with the browser-level Target.closeTarget, the one close a frozen renderer cannot hold up.
// Nothing here ever closes a target that is not recorded as SynaBun's.
//
// An entry goes when its tab is seen gone: SynaBun closed it, or its page reported its close, and the browser no
// longer lists its target (`createOwnTabCloseWatch`); the guard closed it as an orphan; a new attachment finds it gone
// (`prune`). A close event alone never forgets an entry: a page also reports a close when the connection to its
// browser ends, and its tab stays open. The file is written behind (`OWN_TARGETS_WRITE_DELAY_MS`) and flushed at a
// stop: what a crash loses is an entry (that tab is then the owner's as far as SynaBun can tell, the safe side),
// never a wrong one.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Entries kept at most (the oldest go first: such a tab is then the owner's as far as SynaBun can tell). */
export const OWN_TARGETS_MAX = 1000;
/** An entry older than this is dropped: no browser keeps a target that long without a restart of the profile. */
export const OWN_TARGET_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** A tab opened this recently counts as in use: it may not be in its session's registry yet. */
export const OWN_TARGET_SETUP_GRACE_MS = 2 * 60_000;
/** How long a change waits before the file is written: tabs opened together are one write, not one each. */
export const OWN_TARGETS_WRITE_DELAY_MS = 250;
/** When a recorded tab's page closed, the browser is asked after these delays whether its target is gone. */
export const OWN_TAB_CLOSE_CHECKS_MS = Object.freeze([250, 1_000, 5_000]);

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_RE = /^[A-Za-z0-9_:.-]{1,160}$/;

/** The registry key of a browser: a MoreLogin (or local) profile by its id, else the one attached Chrome. */
export function ownTargetProfileKey({ profileMode = null, envId = null } = {}) {
  if (envId !== null && envId !== undefined && String(envId)) return `ml:${String(envId)}`;
  return profileMode === 'cdp' ? 'cdp' : null;
}

/**
 * @param {object} [opts]
 * @param {string|null} [opts.file]  where the registry is kept (none: memory only)
 * @param {(page: object) => boolean} [opts.inUse]  whether a live session works in this Playwright page now
 */
export function createOwnTargetRegistry({ file = null, now = Date.now, log = () => {}, inUse = () => false, max = OWN_TARGETS_MAX, maxAgeMs = OWN_TARGET_MAX_AGE_MS, setupGraceMs = OWN_TARGET_SETUP_GRACE_MS, writeDelayMs = OWN_TARGETS_WRITE_DELAY_MS } = {}) {
  /** targetId → { profile, at }, oldest first. */
  let rows = null;
  /** The pages this process opened: targetId → page, and back. */
  const pages = new Map();
  const ids = new WeakMap();

  const fresh = (row) => row && Number.isFinite(Number(row.at)) && now() - Number(row.at) < maxAgeMs;

  function read() {
    const out = new Map();
    try {
      if (!file || !existsSync(file)) return out;
      const data = JSON.parse(readFileSync(file, 'utf-8'));
      const list = data && typeof data === 'object' && data.targets && typeof data.targets === 'object' ? Object.entries(data.targets) : [];
      for (const [id, row] of list.filter(([id, row]) => ID_RE.test(id) && fresh(row) && KEY_RE.test(String(row.profile || ''))).sort((a, b) => Number(a[1].at) - Number(b[1].at))) {
        out.set(id, { profile: String(row.profile), at: Number(row.at) });
      }
    } catch (error) {
      log(`the tabs SynaBun opened could not be read (${error?.message || error}): none is known as its own, so none is closed`);
    }
    return out;
  }

  // Written behind: one write for the changes of `writeDelayMs`, through a temporary file and a rename (a reader never
  // sees half a file). The file is always the registry as it was at one moment, so a crash before a write loses the
  // latest entries (safe: such a tab is never closed by its id) and never adds one.
  let writeTimer = null;
  function writeNow() {
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    if (!file || !rows) return;
    const temp = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(temp, JSON.stringify({ version: 1, targets: Object.fromEntries(rows) }), { mode: 0o600 });
      renameSync(temp, file);
    } catch (error) {
      try { rmSync(temp, { force: true }); } catch { /* nothing to clean */ }
      log(`a tab SynaBun opened was not saved (${error?.message || error}): it is known as its own until the server restarts`);
    }
  }
  function write() {
    if (!file) return;
    if (!(writeDelayMs > 0)) { writeNow(); return; }
    if (writeTimer) return;
    writeTimer = setTimeout(writeNow, writeDelayMs);
    writeTimer.unref?.();
  }

  const loaded = () => (rows ||= read());
  const drop = (id) => { const page = pages.get(id); pages.delete(id); if (page) ids.delete(page); return loaded().delete(id); };

  return {
    /** SynaBun opened the tab `targetId` in the browser `profileKey` (its Playwright `page`, when this process has it). */
    note(profileKey, targetId, { page = null } = {}) {
      const key = String(profileKey || '');
      const id = String(targetId || '');
      if (!KEY_RE.test(key) || !ID_RE.test(id)) return false;
      const map = loaded();
      map.delete(id); // newest last
      map.set(id, { profile: key, at: now() });
      while (map.size > max) drop(map.keys().next().value);
      if (page && typeof page === 'object') { pages.set(id, page); ids.set(page, id); }
      write();
      return true;
    },
    /** The target id noted for a page this process opened, or null. */
    targetIdOf(page) {
      return (page && typeof page === 'object' && ids.get(page)) || null;
    },
    /** Whether `targetId` is recorded as a tab SynaBun opened in `profileKey`. */
    owns(profileKey, targetId) {
      const row = loaded().get(String(targetId || ''));
      return !!row && fresh(row) && row.profile === String(profileKey || '');
    },
    /**
     * Whose the tab is: 'foreign' (not recorded as SynaBun's in this browser), 'live' (a live session works in its
     * page, or it was opened moments ago and may not be registered yet) or 'orphan' (SynaBun's, and nothing works in
     * it: its session was retired, or it is left from before a restart of the server).
     */
    classify(profileKey, targetId) {
      const id = String(targetId || '');
      const row = loaded().get(id);
      if (!row || !fresh(row) || row.profile !== String(profileKey || '')) return 'foreign';
      const page = pages.get(id);
      if (!page) return 'orphan';
      let used = false;
      try { used = inUse(page) === true; } catch { used = true; } // a doubt keeps the tab
      return used || now() - row.at < setupGraceMs ? 'live' : 'orphan';
    },
    /** The tab is gone (closed, and seen closed): forgotten. Returns whether it was known. */
    forget(targetId) {
      const known = drop(String(targetId || ''));
      if (known) write();
      return known;
    },
    /**
     * The browser `profileKey` holds exactly the targets `present` now: entries of that browser it no longer has
     * are dropped (the profile was restarted, or the tabs were closed). Returns how many went.
     */
    prune(profileKey, present) {
      const key = String(profileKey || '');
      const have = new Set([...(present || [])].map(String));
      let gone = 0;
      for (const [id, row] of [...loaded()]) {
        if (row.profile === key && !have.has(id)) { drop(id); gone += 1; }
      }
      if (gone) write();
      return gone;
    },
    /** Every tab recorded for `profileKey`: [targetId], oldest first. */
    list(profileKey) {
      const key = String(profileKey || '');
      return [...loaded()].filter(([, row]) => row.profile === key && fresh(row)).map(([id]) => id);
    },
    /** A write that is still waiting is done now (the server stops). Never throws. */
    flush() {
      if (writeTimer) writeNow();
    },
    /** Whether a write is waiting (tests). */
    get writePending() { return writeTimer !== null; },
  };
}

/**
 * Forgets a recorded tab once it is seen gone. `seen(profileKey, targetId, browser)` is called when SynaBun closed the
 * tab, or its page reported its close; `list(browser)` asks that browser, over the session's own connection (so it is
 * the browser the tab was opened in), which targets it has now, and answers null when it cannot be asked (the
 * connection ended, it did not answer). An entry is forgotten only when the browser answered and no longer lists the
 * target: a page reports a close too when the connection to its browser ends, and the tab is then still open. A target
 * still listed is asked about again after each delay of `checksMs`, then kept (the next attachment to that browser
 * prunes what is gone). The checks of one browser are made together. Never throws.
 */
export function createOwnTabCloseWatch({ registry, list, checksMs = OWN_TAB_CLOSE_CHECKS_MS, log = () => {} } = {}) {
  if (!registry || typeof list !== 'function') throw new Error('createOwnTabCloseWatch needs the registry and a way to list the targets of a browser');
  /** browser → { ids: Map<targetId, { key, step }>, timer } */
  const waiting = new Map();
  const delays = (Array.isArray(checksMs) && checksMs.length ? checksMs : OWN_TAB_CLOSE_CHECKS_MS).map((ms) => Math.max(0, Number(ms) || 0));

  function schedule(browser, batch) {
    if (batch.timer) return;
    const next = Math.min(...[...batch.ids.values()].map((entry) => delays[Math.min(entry.step, delays.length - 1)]));
    batch.timer = setTimeout(() => { batch.timer = null; void check(browser); }, next);
    batch.timer.unref?.();
  }

  async function check(browser) {
    const batch = waiting.get(browser);
    if (!batch) return 0;
    if (batch.timer) { clearTimeout(batch.timer); batch.timer = null; }
    waiting.delete(browser);
    let present = null;
    try { present = await list(browser); } catch { present = null; }
    // The browser could not be asked: nothing is known to be gone, so nothing is forgotten.
    if (!Array.isArray(present)) return 0;
    const have = new Set(present.map(String));
    let gone = 0;
    const again = new Map();
    for (const [id, entry] of batch.ids) {
      if (!registry.owns(entry.key, id)) continue; // forgotten meanwhile
      if (!have.has(id)) { if (registry.forget(id)) gone += 1; continue; }
      if (entry.step + 1 < delays.length) again.set(id, { key: entry.key, step: entry.step + 1 });
      else log(`tab ${id} reported its close and its browser still lists it: it stays known as SynaBun's`);
    }
    if (again.size) {
      const merged = waiting.get(browser) || { ids: new Map(), timer: null };
      for (const [id, entry] of again) if (!merged.ids.has(id)) merged.ids.set(id, entry);
      waiting.set(browser, merged);
      schedule(browser, merged);
    }
    return gone;
  }

  return {
    /** The tab `targetId` of `profileKey` was closed, or its page said so: checked against `browser` shortly. */
    seen(profileKey, targetId, browser) {
      const key = String(profileKey || '');
      const id = String(targetId || '');
      if (!browser || !key || !id || !registry.owns(key, id)) return false;
      const batch = waiting.get(browser) || { ids: new Map(), timer: null };
      if (!batch.ids.has(id)) batch.ids.set(id, { key, step: 0 });
      waiting.set(browser, batch);
      schedule(browser, batch);
      return true;
    },
    /** Check `browser`'s closed tabs now (before its connection ends). → how many were forgotten. */
    confirm(browser) {
      return waiting.has(browser) ? check(browser) : Promise.resolve(0);
    },
    /** How many closed tabs wait for their check (tests). */
    pending() { return [...waiting.values()].reduce((sum, batch) => sum + batch.ids.size, 0); },
  };
}

// The browser's own pages that do not count as a tab that keeps its window open: extension and DevTools pages and
// the browser's own UI (server.js otherOpenPageCount reads the same way).
const windowTab = (target) => target?.type === 'page' && !target.subtype
  && !/^(?:chrome-extension|devtools):|^chrome(?:-untrusted)?:\/\/[^/]*\.top-chrome\b/i.test(target.url || '');

const within = (promise, ms, what) => {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} timed out`)), ms); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Close the tabs `targetIds` of one browser with the browser-level Target.closeTarget (it asks nothing of a tab's
 * renderer, so a frozen tab closes too). `openers`: ways to a browser-level CDP client ({ send(method, params),
 * detach() }), tried in order until one lists the browser's targets; a session that stopped answering is given a
 * fresh connection first and its own second.
 *
 * The browser keeps a window: when the tabs to close are its only ones, an empty tab is opened first (in the
 * background); when that fails, the last of them stays open and is reported as `kept`. A tab the browser no longer
 * has counts as closed, but only on the word of a browser shown to be the one the tabs were opened in: an opener
 * marked `{ open, sameBrowser: true }` (the session's own connection), or one whose browser lists at least one of
 * `targetIds` or of `known` (other tabs recorded for that browser). A DevTools port can belong to another browser
 * by now (the profile was restarted on another port, another program took it): there SynaBun's ids are all absent,
 * and that says nothing. Such an opener is passed over, and when no opener can be trusted the ids are reported as
 * `unverified`, neither closed nor forgotten. Bounded (`timeoutMs` per step) and never throws.
 * → { closed: [id], pending: [id] (asked, not seen gone), unverified: [id] (no browser shown to be theirs answered),
 *     kept: id|null, placeholder: id|null, via: index|null, error }
 */
export async function closeOwnTargets(openers, targetIds, { timeoutMs = 3000, keepWindow = true, known = [], log = () => {} } = {}) {
  const wanted = [...new Set((targetIds || []).map(String).filter((id) => ID_RE.test(id)))];
  const out = { closed: [], pending: [], unverified: [], kept: null, placeholder: null, via: null, error: null };
  if (wanted.length === 0) return out;
  const evidence = new Set([...wanted, ...(known || []).map(String)]);
  const list = async (cdp) => (await within(cdp.send('Target.getTargets'), timeoutMs, 'listing the tabs of the browser')).targetInfos || [];
  let untrusted = false;
  for (const [index, opener] of (openers || []).entries()) {
    const open = typeof opener === 'function' ? opener : opener?.open;
    const sameBrowser = typeof opener === 'object' && opener?.sameBrowser === true;
    if (typeof open !== 'function') continue;
    let cdp = null;
    try {
      let late = null;
      const opening = Promise.resolve().then(open);
      opening.then((client) => { if (late) Promise.resolve().then(() => client?.detach?.()).catch(() => {}); }, () => {});
      try { cdp = await within(opening, timeoutMs, 'connecting to the browser'); } catch (error) { late = true; throw error; }
      if (!cdp || typeof cdp.send !== 'function') throw new Error('no browser-level connection');
      const before = await list(cdp);
      const present = new Set(before.map((target) => target.targetId));
      if (!sameBrowser && ![...evidence].some((id) => present.has(id))) {
        // None of SynaBun's tabs of this browser is there: another browser answers, or every one is gone. In doubt the
        // entries stay (a new attachment to the profile prunes them on its own connection).
        untrusted = true;
        log(`the browser reached by connection ${index + 1} lists none of the ${evidence.size} tab(s) SynaBun recorded for it: it may be another browser, so nothing is taken as closed on its word`);
        continue;
      }
      out.via = index;
      const stillOpen = wanted.filter((id) => present.has(id));
      out.closed.push(...wanted.filter((id) => !present.has(id)));
      let closing = stillOpen;
      if (keepWindow && stillOpen.length && before.filter((target) => windowTab(target) && !stillOpen.includes(target.targetId)).length === 0) {
        try {
          const made = await within(cdp.send('Target.createTarget', { url: 'about:blank', background: true }), timeoutMs, 'opening an empty tab');
          out.placeholder = made?.targetId || null;
        } catch (error) { log(`no empty tab could be opened to keep the window (${error?.message || error})`); }
        if (!out.placeholder) { out.kept = stillOpen.at(-1); closing = stillOpen.slice(0, -1); }
      }
      await Promise.all(closing.map((targetId) => within(cdp.send('Target.closeTarget', { targetId }), timeoutMs, 'closing a tab').catch((error) => {
        if (!/No target with given id/i.test(error?.protocolMessage || error?.message || '')) log(`tab ${targetId} was not confirmed closed (${error?.message || error})`);
      })));
      // Gone when the browser no longer lists it: a close is asynchronous, and a frozen tab takes a moment.
      let left = closing;
      const until = Date.now() + timeoutMs;
      while (left.length) {
        let after = null;
        try { after = new Set((await list(cdp)).map((target) => target.targetId)); } catch { break; }
        left = left.filter((id) => after.has(id));
        if (!left.length || Date.now() >= until) break;
        await new Promise((resolve) => { const timer = setTimeout(resolve, 100); timer.unref?.(); });
      }
      out.closed.push(...closing.filter((id) => !left.includes(id)));
      out.pending = left;
      out.error = null;
      return out;
    } catch (error) {
      out.error = error?.message || String(error);
      if (out.via !== null) { out.pending = wanted.filter((id) => !out.closed.includes(id) && id !== out.kept); return out; }
    } finally {
      if (cdp) Promise.resolve().then(() => cdp.detach?.()).catch(() => {});
    }
  }
  if (untrusted) {
    out.unverified = wanted;
    out.error = 'no browser that answered could be shown to be the one these tabs were opened in';
    return out;
  }
  out.pending = wanted;
  return out;
}
