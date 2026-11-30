/**
 * A launch that fails on its profile's browser: one restart of the profile, one retry, and one notice (2026-11-29).
 *
 * On 2026-11-28 a frozen tab left in MoreLogin profile P-1 by a retired session made every scheduled launch on that
 * profile fail for 40 hours ("Network guard: Target.setAutoAttach timed out", lib/browser-network-guard.js). The
 * launcher refused each run, correctly (never another profile, never Chrome), and did nothing else: the same tab
 * failed the next launch, agents may not stop a profile they hold nothing in, and nobody was told.
 *
 * Now, when a run's browser acquisition (server.js acquireSharedBrowserTab: a scheduled launch, a loop launch, a
 * run's recovery) fails because the guard timed out or the profile's browser does not answer (`launchFailureKind`),
 * the server itself stops and starts the profile through MoreLogin's local API (a local profile through its own
 * launcher) and the acquisition is tried once more. This is the server's recovery for the run being launched, not a
 * tool: what an agent may stop or start is unchanged (lib/browser-session-close.js profileStopDecision).
 *
 * It does not restart when (`restartRefusal`):
 *   - the owner has a session of that profile open in SynaBun (a page watches it) that no other automation works in:
 *     a restart would close the owner's tabs under them (review of 2026-11-29, finding 1);
 *   - another automation holds a tab or a hold in that profile, or started it: a restart would close their tabs;
 *   - MoreLogin holds the profile's start for its plan's daily limit: a stop could not be followed by a start;
 *   - the profile was closed outside SynaBun and this is not a new scheduled firing (which alone may start it);
 *   - it restarted the profile recently: every start of a MoreLogin profile spends one of the plan's daily launches,
 *     so a restart that helped is not repeated for RESTART_OK_INTERVAL_MS and one that did not for
 *     RESTART_FAILED_INTERVAL_MS, and none goes past RESTARTS_PER_DAY in RESTART_CAP_WINDOW_MS (`daily-cap`: a tab that
 *     froze again after each restart that helped would restart the profile every 15 minutes).
 *
 * A restart that is decided is under way for that profile until its start ended (`restarting`): an attachment to it
 * from outside its acquisition queue (an agent's browser_session create, POST /api/browser/sessions, the owner's page,
 * a new tab in a session of it) waits for it (`whenRestarted`, RESTART_ATTACH_WAIT_MS at most) or is refused with
 * MORELOGIN_PROFILE_RESTARTING, because the stop would cut it off. Who holds the profile is asked again before
 * SynaBun's tabs are closed and right before the stop; one that appeared meanwhile cancels the restart with the usual
 * refusal (review of e8937e79, N1).
 * A refusal, a failed stop or start and a failed retry all fail the run with the reason; the run never moves to
 * another profile or browser, and nothing loops (one restart and one retry per acquisition).
 *
 * Right before the stop, the tabs SynaBun recorded as its own in that profile (lib/browser-own-targets.js) are closed
 * with the browser-level Target.closeTarget (`closeOwnTabs`; review of 2026-11-29, finding 2): MoreLogin reopens a
 * profile's tabs at its next start under new target ids, which nothing knows as SynaBun's, so a frozen tab left open
 * would come straight back with the restart. Only recorded tabs, never the owner's; bounded (CLOSE_TABS_WAIT_MS): a
 * browser that does not answer the close does not hold the restart up, and the stop follows.
 *
 * Each outcome is kept in the profile's row of DATA_HOME/data/morelogin-profile-failures.json
 * (lib/morelogin-profile-failures.js `profiles`) and logged. The same row counts the launches that failed on the
 * profile in a row; at LAUNCH_NOTICE_AFTER the owner gets ONE notice (profile, error, fix), not one per run. It
 * goes when a launch on the profile works again, or when the owner dismisses it; a new streak raises a new one.
 *
 * No imports and no DOM: everything it touches is handed in.
 */

/** A restart that was followed by a working launch is not repeated before this. */
export const RESTART_OK_INTERVAL_MS = 15 * 60_000;
/** A restart that did not help (or could not be completed) is not repeated before this. */
export const RESTART_FAILED_INTERVAL_MS = 6 * 60 * 60_000;
/** Launches failing in a row on one profile before the owner is told. */
export const LAUNCH_NOTICE_AFTER = 2;
/** How long a stopped profile may take to leave MoreLogin's list of running profiles. */
export const STOP_WAIT_MS = 30_000;
/** How long the close of SynaBun's own tabs before the stop may take; the stop follows whatever it got done. */
export const CLOSE_TABS_WAIT_MS = 10_000;
/**
 * Recovery restarts of one profile in RESTART_CAP_WINDOW_MS at most. With RESTART_OK_INTERVAL_MS alone, a tab that
 * freezes again after each restart that helped could restart the profile every 15 minutes, each start spending one of
 * MoreLogin's 20 daily launches. Counted in the profile's row of morelogin-profile-failures.json (`restarts`), so a
 * restart of the server does not reset it.
 */
export const RESTARTS_PER_DAY = 3;
/** The rolling window RESTARTS_PER_DAY counts in. */
export const RESTART_CAP_WINDOW_MS = 24 * 60 * 60_000;
/** The longest an attachment to a profile waits for SynaBun's restart of it (`whenRestarted`) before it is refused. */
export const RESTART_ATTACH_WAIT_MS = 90_000;

// What a failed start says when the user has to act, or SynaBun chose not to start: never a reason to restart.
const NEVER_RESTART_CODES = new Set([
  'MORELOGIN_START_REFUSED', 'MORELOGIN_CLOSED_OUTSIDE', 'MORELOGIN_PROFILE_WINDOWLESS', 'MORELOGIN_NOT_CHROMIUM',
  'MORELOGIN_NOT_DEVTOOLS', 'MORELOGIN_PROFILE_NOT_ALLOWED', 'NATIVE_SERVE_UNVERIFIED', 'PROFILE_PINS_FULL',
  'MORELOGIN_PROFILE_RESTARTING', 'PROFILE_CHANGED_DURING_RESTART',
]);

/** The error of an attachment to profile `label` refused while SynaBun restarts it (code MORELOGIN_PROFILE_RESTARTING). */
export function restartingError(label, { since = null, owner = null, waitedMs = null, now = Date.now() } = {}) {
  const waited = Number.isFinite(waitedMs) && waitedMs > 0 ? ` and did not finish within ${Math.round(waitedMs / 1000)} s` : '';
  const started = Number.isFinite(Number(since)) ? ` at ${recoveryTime(Number(since), now)}` : '';
  return Object.assign(new Error(`${label} is being restarted by SynaBun to clear a launch that failed on it (started${started}${owner ? ` for ${String(owner).slice(0, 64)}` : ''})${waited}: nothing attaches to it until the restart is over, because the stop would cut that attachment off. Try again in a minute.`), {
    code: 'MORELOGIN_PROFILE_RESTARTING', status: 409,
  });
}

/**
 * What kind of failure a failed browser start is, for the restart: 'guard-timeout' (the network guard waited for a
 * target that never answered), 'browser-unresponsive' (the profile's browser is listed running and does not answer:
 * no tab could be opened, DevTools did not answer in time, the connection dropped while attaching), or null (anything
 * else: MoreLogin itself is unreachable, the start was refused, the profile cannot be driven, a policy refusal).
 * `failure`: { error, code } as server.js browserStartFailure gives it, or an Error.
 */
export function launchFailureKind(failure) {
  if (!failure || failure.sharedPreflight) return null;
  if (failure.code && NEVER_RESTART_CODES.has(String(failure.code))) return null;
  const text = String(failure.error || failure.message || '');
  if (!text) return null;
  // MoreLogin's app or local API is what does not answer: the profile cannot be stopped or started through it.
  if (/MoreLogin app is not reachable|MoreLogin desktop app was not found|local API does not answer/i.test(text)) return null;
  if (/Network guard: [A-Za-z.]+ timed out/.test(text)) return 'guard-timeout';
  if (failure.code === 'BACKGROUND_TAB_FAILED' || /Could not open the browser tab in the background/i.test(text)) return 'browser-unresponsive';
  if (/Network guard CDP disconnected|Network guard: DevTools endpoint answered|Network guard: no DevTools WebSocket endpoint/i.test(text)) return 'browser-unresponsive';
  if (/connectOverCDP[^\n]*(?:Timeout|timed out)|Timeout \d+ms exceeded|Opening handshake has timed out|WebSocket error|socket hang up/i.test(text)) return 'browser-unresponsive';
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT/.test(text) && /127\.0\.0\.1|localhost|DevTools|CDP/i.test(text)) return 'browser-unresponsive';
  return null;
}

const KIND_WORDS = {
  'guard-timeout': 'a tab in it does not answer',
  'browser-unresponsive': 'its browser does not answer',
};

/** "14:05" today, else "2026-11-28 14:05": a moment as a reason names it, in the server's own time. */
export function recoveryTime(ms, now = Date.now()) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 'an earlier moment';
  const p = (n) => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? time : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`;
}

/** The recovery restarts of `restarts` (a row's list of times) inside the window that ends `now`, oldest first. */
export function recentRestarts(restarts, now = Date.now(), windowMs = RESTART_CAP_WINDOW_MS) {
  return (Array.isArray(restarts) ? restarts : []).map(Number).filter((at) => Number.isFinite(at) && at <= now && now - at < windowMs).sort((a, b) => a - b);
}

/**
 * Why the profile is not restarted now, or null (it may be). Pure.
 * → { reason: 'owner-session' | 'in-use' | 'start-limit' | 'closed-outside' | 'daily-cap' | 'recently-restarted', sentence, ...details }
 * `restarts`: the times of the recovery restarts kept in the profile's row.
 */
export function restartRefusal({ label = 'the profile', others = [], ownerSessions = [], startLimit = null, closedOutside = null, scheduled = false, last = null, restarts = [], now = Date.now(),
  okIntervalMs = RESTART_OK_INTERVAL_MS, failedIntervalMs = RESTART_FAILED_INTERVAL_MS, perDay = RESTARTS_PER_DAY, capWindowMs = RESTART_CAP_WINDOW_MS } = {}) {
  if (ownerSessions.length) {
    const one = ownerSessions.length === 1;
    const named = ownerSessions.slice(0, 3).map((id) => text(String(id), 64)).filter(Boolean).join(', ');
    return {
      reason: 'owner-session', sessions: ownerSessions.length,
      sentence: `SynaBun did not restart ${label} to clear it: the owner has ${one ? 'a session' : `${ownerSessions.length} sessions`} of that profile open in SynaBun (${one ? 'session' : 'sessions'} ${named}${ownerSessions.length > 3 ? ', …' : ''}, watched in a browser view), and a restart would close ${one ? 'its tabs' : 'their tabs'} under them. Nothing was stopped or closed. To clear it, close that browser view and launch again, or stop and start the profile in MoreLogin or in SynaBun → Settings → Connected tools → MoreLogin.`,
    };
  }
  if (others.length) {
    return {
      reason: 'in-use', others: others.length,
      sentence: `SynaBun did not restart ${label} to clear it: ${others.length} other automation${others.length === 1 ? ' holds' : 's hold'} a tab in that profile, and a restart would close ${others.length === 1 ? 'its tab' : 'their tabs'}. When ${others.length === 1 ? 'that run ends' : 'those runs end'} the next launch restarts it; to clear it now, stop and start the profile in MoreLogin or in SynaBun → Settings → Connected tools → MoreLogin.`,
    };
  }
  if (startLimit) {
    return {
      reason: 'start-limit', resetAt: startLimit.resetAt || null,
      sentence: `SynaBun did not restart ${label} to clear it: MoreLogin's daily start limit is reached for it${startLimit.resetAt ? ` until ${recoveryTime(Date.parse(startLimit.resetAt), now)}` : ''}, so a stopped profile could not be started again.`,
    };
  }
  if (closedOutside && !scheduled) {
    return {
      reason: 'closed-outside',
      sentence: `SynaBun did not restart ${label} to clear it: the profile was closed outside SynaBun, and only the owner or a new scheduled run starts it again.`,
    };
  }
  const recent = recentRestarts(restarts, now, capWindowMs);
  if (perDay > 0 && recent.length >= perDay) {
    // The next restart is allowed once enough of these have left the window.
    const next = recent[recent.length - perDay] + capWindowMs;
    return {
      reason: 'daily-cap', count: recent.length, until: next,
      sentence: `SynaBun did not restart ${label} again: it restarted it ${recent.length} times in the last ${Math.round(capWindowMs / 3_600_000)} hours to clear failed launches, the most it does in that time (each start of a MoreLogin profile spends one of the plan's daily launches). The next restart is allowed at ${recoveryTime(next, now)}. To clear it now, stop and start the profile in MoreLogin or in SynaBun → Settings → Connected tools → MoreLogin, and close the tab the error names if it keeps coming back.`,
    };
  }
  if (last && Number.isFinite(Number(last.at)) && last.outcome && last.outcome !== 'refused') {
    const worked = last.outcome === 'restarted-ok';
    const until = Number(last.at) + (worked ? okIntervalMs : failedIntervalMs);
    if (now < until) {
      return {
        reason: 'recently-restarted', until,
        sentence: `SynaBun did not restart ${label} again: it restarted it at ${recoveryTime(Number(last.at), now)}${worked ? '' : ' and that did not clear it'}, and does not restart it again before ${recoveryTime(until, now)} (each start of a MoreLogin profile spends one of the plan's daily launches). To clear it now, stop and start the profile in MoreLogin or in SynaBun → Settings → Connected tools → MoreLogin${worked ? '' : ', and close the tab the error names if it comes back'}.`,
      };
    }
  }
  return null;
}

/** What fixes a profile whose launches keep failing, as the notice names it: 'restart' | 'start-limit' | 'check'. */
export function launchFixOf({ kind = null, code = null } = {}) {
  if (kind) return 'restart';
  if (code === 'MORELOGIN_START_REFUSED') return 'start-limit';
  return 'check';
}

const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const sleep = (ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

/**
 * @param {object} deps
 * @param {{ profile(envId): object|null, setProfile(envId, row): object|null, profileEntries(): Array }} deps.store
 *   lib/morelogin-profile-failures.js createProfileFailureStore
 * @param {(envId: string, ownerKey: string) => string[]} deps.holders  the OTHER automations that hold a tab or a
 *   hold in a session on that profile, or started it
 * @param {(envId: string, ownerKey: string) => string[]} [deps.ownerSessions]  the sessions of that profile the owner
 *   has open in SynaBun (a page watches them) and no other automation works in
 * @param {(envId: string) => Promise<{ asked?: number, closed?: string[], pending?: string[], kept?: string|null, error?: string|null }>} [deps.closeOwnTabs]
 *   close the tabs recorded as SynaBun's own in that profile, right before the stop (only those, never the owner's)
 * @param {(envId: string) => ({ resetAt?: string }|null)} [deps.startLimit]  MoreLogin's daily start limit held for it
 * @param {(envId: string) => (object|null)} [deps.closedOutside]  the mark of a close outside SynaBun
 * @param {(envId: string) => Promise<boolean>} deps.running  whether the profile's browser is listed as running
 * @param {(envId: string) => Promise<unknown>} deps.stop     stop it (MoreLogin's local API, or the local launcher)
 * @param {(envId: string, how: { scheduled: boolean }) => Promise<unknown>} deps.start    start it (`scheduled`: for
 *   a new scheduled firing, which alone may start a profile closed outside SynaBun)
 * @param {(envId: string) => void} [deps.stopping]  told right before the stop: it is SynaBun's own, not an outside close
 * @param {(envId: string, name: string|null) => string} [deps.describe]  how a profile is named
 * @param {(notices: object[], change: object) => void} [deps.announce]  the notices changed (raised, cleared, dismissed)
 */
export function createLaunchRecovery({
  store, holders, ownerSessions = () => [], closeOwnTabs = null, startLimit = () => null, closedOutside = () => null, running, stop, start, stopping = () => {},
  describe = (envId, name) => (name ? `profile "${name}" (${envId})` : `profile ${envId}`),
  announce = () => {}, log = () => {}, now = Date.now, newId = () => Math.random().toString(16).slice(2, 18).padEnd(16, '0'),
  noticeAfter = LAUNCH_NOTICE_AFTER, stopWaitMs = STOP_WAIT_MS, pollMs = 500, closeTabsWaitMs = CLOSE_TABS_WAIT_MS,
  okIntervalMs = RESTART_OK_INTERVAL_MS, failedIntervalMs = RESTART_FAILED_INTERVAL_MS,
  perDay = RESTARTS_PER_DAY, capWindowMs = RESTART_CAP_WINDOW_MS, attachWaitMs = RESTART_ATTACH_WAIT_MS,
} = {}) {
  if (!store || typeof holders !== 'function' || typeof running !== 'function' || typeof stop !== 'function' || typeof start !== 'function') {
    throw new Error('createLaunchRecovery needs the store, the holders and the profile\'s running, stop and start');
  }
  const rowOf = (envId) => { try { return store.profile(String(envId)) || {}; } catch { return {}; } };
  const keep = (envId, row) => { try { return store.setProfile(String(envId), row); } catch { return null; } };
  const record = (envId, name, recovery) => {
    const row = rowOf(envId);
    keep(envId, { ...row, name: name || row.name || null, recovery: { at: now(), ...recovery } });
  };
  /**
   * The restarts under way: envId → { since, owner, done, finish }. From the moment a restart is decided (in the same
   * step as the check of who holds the profile) until its start ended, an attachment to that profile from outside its
   * acquisition queue (an agent's browser_session create, POST /api/browser/sessions, the owner's page, a new tab in a
   * session of it) waits for it (`whenRestarted`) or is refused (`restartingError`): the stop would cut it off.
   */
  const underWay = new Map();
  /** Who holds the profile now: { others, watched } (a doubt is a holder: nothing restarts on it). */
  const holdersOf = (id, ownerKey) => {
    let others = [];
    try { others = [...new Set(holders(id, ownerKey) || [])]; } catch { others = ['unknown']; }
    let watched = [];
    try { watched = [...new Set((ownerSessions(id, ownerKey) || []).map(String))]; } catch { others = [...others, 'unknown']; }
    return { others, watched };
  };

  /**
   * The tabs recorded as SynaBun's own in profile `id` are closed before its stop (`closeOwnTabs`). Bounded by
   * `closeTabsWaitMs`, never throws: whatever it got done, the stop follows. → what the outcome keeps, or null when
   * nothing was recorded there: { asked, closed, pending, kept, error } (counts; `kept`: one stays for the window).
   */
  async function closeRecordedTabs(id, label) {
    if (typeof closeOwnTabs !== 'function') return null;
    let timer = null;
    let result = null;
    let gaveUp = null;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => closeOwnTabs(id)),
        new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`no answer within ${closeTabsWaitMs >= 1000 ? `${Math.round(closeTabsWaitMs / 1000)} s` : `${closeTabsWaitMs} ms`}`)), closeTabsWaitMs); timer.unref?.(); }),
      ]);
    } catch (failure) { gaveUp = text(failure?.message || String(failure), 200) || 'it failed'; } finally { clearTimeout(timer); }
    const count = (list) => (Array.isArray(list) ? list.length : 0);
    const asked = Number.isFinite(Number(result?.asked)) ? Number(result.asked) : count(result?.closed) + count(result?.pending) + (result?.kept ? 1 : 0);
    if (!gaveUp && !asked) return null;
    const summary = {
      asked: gaveUp && !result ? null : asked, closed: count(result?.closed), pending: count(result?.pending), kept: !!result?.kept,
      error: gaveUp || (result?.error ? text(String(result.error), 200) : null),
    };
    log(`${label}: closed ${summary.closed} of the ${summary.asked ?? 'recorded'} tab(s) SynaBun had opened in it, before the stop`
      + `${summary.pending ? `; ${summary.pending} not seen closed` : ''}${summary.kept ? '; one stays open so the browser keeps its window' : ''}`
      + `${summary.error ? `; ${gaveUp ? 'the close was given up' : 'the browser answered'}: ${summary.error}` : ''}; the stop follows`);
    return summary;
  }

  /** The notice of a row as the owner's page is shown it, or null (none raised, or dismissed). */
  function noticeOf(envId, row) {
    if (!row?.notice?.id || row.notice.dismissedAt || !row.streak) return null;
    return {
      id: row.notice.id, envId: String(envId), name: row.name || null, raisedAt: row.notice.at,
      count: row.streak.count, firstAt: row.streak.firstAt, lastAt: row.streak.lastAt,
      error: row.streak.error || '', code: row.streak.code || null, kind: row.streak.kind || null,
      fix: launchFixOf(row.streak), launches: row.streak.launches || [],
      recovery: row.recovery ? { at: row.recovery.at, outcome: row.recovery.outcome, reason: row.recovery.reason || null } : null,
    };
  }
  function notices() {
    try { return store.profileEntries().map(([envId, row]) => noticeOf(envId, row)).filter(Boolean); } catch { return []; }
  }

  /**
   * The restart itself, once decided (`attempt` holds the profile's mark around it). Who holds the profile is asked
   * again before SynaBun's tabs are closed and right before the stop: an attachment that began before the mark (and so
   * neither waited nor was refused) cancels the restart with the usual refusal, before anything of it is closed.
   */
  async function restartNow({ id, label, kind, name, ownerKey, scheduled, beforeStop, refuse }) {
    const heldNow = () => {
      const { others, watched } = holdersOf(id, ownerKey);
      return others.length || watched.length ? restartRefusal({ label, others, ownerSessions: watched, now: now() }) : null;
    };
    log(`restarting ${label} for ${ownerKey || 'a run'}: ${KIND_WORDS[kind]} and no other automation holds a tab in it; the launch is then tried once more`);
    // What the caller still holds of that browser (a session that cannot open a tab) goes first.
    if (typeof beforeStop === 'function') { try { await beforeStop(); } catch { /* the restart ends it anyway */ } }
    // What the outcome keeps of the close of SynaBun's own tabs before the stop (null: nothing was recorded there).
    let tabs = null;
    const withTabs = (outcome) => (tabs ? { ...outcome, tabs } : outcome);
    try {
      let up = false;
      try { up = await running(id); } catch { up = true; }
      if (up) {
        const appeared = heldNow();
        if (appeared) return refuse(appeared);
        // SynaBun's own tabs go first: MoreLogin reopens what is open at the stop, under ids nobody knows as SynaBun's.
        tabs = await closeRecordedTabs(id, label);
        const appearedLate = heldNow();
        if (appearedLate) return refuse(appearedLate);
        try { stopping(id); } catch { /* the stop goes on */ }
        await stop(id);
        // Real elapsed time, whatever clock the records use: this wait must end.
        const until = Date.now() + stopWaitMs;
        for (;;) {
          let still = true;
          try { still = await running(id); } catch { still = true; }
          if (!still) break;
          if (Date.now() >= until) throw Object.assign(new Error(`it is still listed as running ${Math.round(stopWaitMs / 1000)} s after it was stopped`), { step: 'stop' });
          await sleep(pollMs);
        }
      }
    } catch (error) {
      const why = text(error?.message || String(error), 300) || 'no reason was given';
      log(`${label} could not be stopped for the restart: ${why}`);
      record(id, name, withTabs({ outcome: 'stop-failed', kind, reason: why, owner: ownerKey || null }));
      return { restarted: false, kind, reason: 'stop-failed', sentence: `SynaBun tried to restart ${label} to clear it and could not stop it: ${why}. Stop and start the profile in MoreLogin.` };
    }
    // Each start spends one of MoreLogin's daily launches: counted for the daily cap before it is asked for.
    const row = rowOf(id);
    keep(id, { ...row, restarts: [...recentRestarts(row.restarts, now(), capWindowMs), now()] });
    try { await start(id, { scheduled: scheduled === true }); } catch (error) {
      const why = text(error?.message || String(error), 300) || 'no reason was given';
      log(`${label} was stopped for the restart and could not be started again: ${why}`);
      record(id, name, withTabs({ outcome: 'start-failed', kind, reason: why, owner: ownerKey || null, ...(error?.code ? { code: String(error.code).slice(0, 64) } : {}) }));
      return { restarted: false, kind, reason: 'start-failed', needsUser: true, sentence: `SynaBun stopped ${label} to clear it and could not start it again: ${why}. The profile is stopped now; start it in MoreLogin or in SynaBun → Settings → Connected tools → MoreLogin.` };
    }
    record(id, name, withTabs({ outcome: 'restarted', kind, reason: null, owner: ownerKey || null }));
    log(`${label} was stopped and started again; retrying the launch once`);
    return { restarted: true, kind, ...(tabs ? { tabs } : {}) };
  }

  return {
    kindOf: launchFailureKind,
    notices,

    /**
     * A run's acquisition failed with `failure` on profile `envId`: restart the profile when that can clear it.
     * → { restarted: true, kind } (stopped and started: try the acquisition once more), or
     *   { restarted: false, kind, reason, sentence, needsUser? } (nothing to restart for, refused, or the stop or the
     *   start failed: the run fails, and `sentence` is added to its error). Never throws.
     */
    async attempt({ ownerKey, envId, name = null, failure, scheduled = false, beforeStop = null } = {}) {
      const kind = launchFailureKind(failure);
      const id = String(envId || '');
      if (!kind || !id) return { restarted: false, kind: null, reason: null, sentence: '' };
      const label = describe(id, name);
      // Another restart of this profile is under way (one launch's recovery waits in the profile's queue, so this is
      // a caller outside it): it is not started twice.
      if (underWay.has(id)) {
        const busy = underWay.get(id);
        log(`${label} is not restarted for ${ownerKey || 'a run'} (${KIND_WORDS[kind]}): a restart of it is under way`);
        return { restarted: false, kind, reason: 'restart-under-way', sentence: restartingError(label, { since: busy.since, owner: busy.owner, now: now() }).message };
      }
      const refuse = (refusal) => {
        log(`${label} is not restarted for ${ownerKey || 'a run'} (${KIND_WORDS[kind]}): ${refusal.reason}`);
        // A refusal is no restart: the last real one stays what the next decision reads.
        const row = rowOf(id);
        keep(id, { ...row, name: name || row.name || null, refused: { at: now(), reason: refusal.reason, kind, owner: ownerKey || null } });
        return { restarted: false, kind, reason: refusal.reason, sentence: refusal.sentence };
      };
      const { others, watched } = holdersOf(id, ownerKey);
      let limit = null;
      let outside = null;
      try { limit = startLimit(id) || null; } catch { limit = null; }
      try { outside = closedOutside(id) || null; } catch { outside = null; }
      const before = rowOf(id);
      const refusal = restartRefusal({ label, others, ownerSessions: watched, startLimit: limit, closedOutside: outside, scheduled, last: before.recovery || null, restarts: before.restarts, now: now(), okIntervalMs, failedIntervalMs, perDay, capWindowMs });
      if (refusal) return refuse(refusal);
      // Decided, in the same step as the check of who holds the profile: from now until its start ended, attachments
      // to it from outside the queue wait or are refused (`restarting`, `whenRestarted`).
      let finish = () => {};
      const done = new Promise((resolve) => { finish = resolve; });
      underWay.set(id, { since: now(), owner: ownerKey || null, name: name || null, done, finish });
      try {
        return await restartNow({ id, label, kind, name, ownerKey, scheduled, beforeStop, refuse });
      } finally {
        underWay.delete(id);
        finish();
      }
    },

    /** The restart of profile `envId` under way, or null: { since, owner }. */
    restarting(envId) {
      const busy = underWay.get(String(envId || ''));
      return busy ? { since: busy.since, owner: busy.owner } : null;
    },

    /**
     * Wait for the restart of profile `envId` under way, `timeoutMs` at most. → true when none is under way (any
     * more), false when it was still under way at the end of the wait. Never rejects.
     */
    async whenRestarted(envId, { timeoutMs = attachWaitMs } = {}) {
      const busy = underWay.get(String(envId || ''));
      if (!busy) return true;
      let timer = null;
      const over = await Promise.race([
        busy.done.then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); timer.unref?.(); }),
      ]).finally(() => clearTimeout(timer));
      return over || !underWay.has(String(envId || ''));
    },

    /** The error an attachment to a profile under restart is refused with (MORELOGIN_PROFILE_RESTARTING). */
    restartingError: (envId, { name = null, waitedMs = null } = {}) => {
      const busy = underWay.get(String(envId || ''));
      return restartingError(describe(String(envId || ''), name || busy?.name || null), { since: busy?.since ?? null, owner: busy?.owner ?? null, waitedMs, now: now() });
    },

    /**
     * The retry after a restart ended (`ok`, else `error`). Returns the sentence a failed retry adds to the run's
     * error ('' when it worked).
     */
    settled({ envId, name = null, ownerKey = null, ok, error = null } = {}) {
      const id = String(envId || '');
      if (!id) return '';
      const row = rowOf(id);
      const kind = row.recovery?.kind || null;
      const label = describe(id, name || row.name || null);
      // What was closed before the stop stays with the outcome of the restart it belongs to.
      const tabs = row.recovery?.tabs ? { tabs: row.recovery.tabs } : {};
      if (ok) {
        record(id, name, { outcome: 'restarted-ok', kind, reason: null, owner: ownerKey, ...tabs });
        log(`${label}: the launch works again after the restart`);
        return '';
      }
      const why = text(String(error || ''), 300) || 'no reason was given';
      record(id, name, { outcome: 'restarted-retry-failed', kind, reason: why, owner: ownerKey, ...tabs });
      log(`${label}: the launch failed again after the restart (${why}); it is not restarted again for this launch`);
      return `SynaBun restarted ${label} once to clear it and the retry failed too; it does not restart it again for this launch, nor before ${recoveryTime(now() + failedIntervalMs, now())}.`;
    },

    /**
     * A launch failed on profile `envId` (after whatever recovery was tried). Counts it; at `noticeAfter` in a row
     * the owner is told, once for the streak. → { count, raised: notice|null }
     */
    launchFailed({ envId, name = null, failure = null, launch = null } = {}) {
      const id = String(envId || '');
      if (!id) return { count: 0, raised: null };
      const row = rowOf(id);
      const at = now();
      const previous = row.streak && Number.isFinite(Number(row.streak.count)) ? row.streak : null;
      const launches = [...new Set([...(previous?.launches || []), text(launch || '', 120)].filter(Boolean))].slice(-5);
      const streak = {
        count: (previous?.count || 0) + 1, firstAt: previous?.firstAt || at, lastAt: at,
        error: text(String(failure?.error || failure?.message || ''), 600) || 'no reason was given',
        code: failure?.code ? String(failure.code).slice(0, 64) : null, kind: launchFailureKind(failure), launches,
      };
      let notice = row.notice || null;
      let raised = null;
      if (!notice && streak.count >= noticeAfter) notice = { id: String(newId()).slice(0, 32), at, dismissedAt: null };
      const kept = keep(id, { ...row, name: name || row.name || null, streak, notice });
      if (notice && !row.notice) {
        raised = noticeOf(id, kept || { ...row, name, streak, notice });
        log(`${describe(id, name || row.name || null)}: ${streak.count} launches in a row failed on it (${streak.error}); the owner is told once`);
        try { announce(notices(), { raised }); } catch { /* the page asks when it loads */ }
      }
      return { count: streak.count, raised };
    },

    /** A launch works on profile `envId` again: its streak and its notice are over. → whether a notice was cleared. */
    launchSucceeded(envId) {
      const id = String(envId || '');
      if (!id) return false;
      const row = rowOf(id);
      if (!row.streak && !row.notice) return false;
      const shown = !!noticeOf(id, row);
      keep(id, { ...row, streak: null, notice: null, refused: null });
      if (row.streak) log(`${describe(id, row.name || null)}: a launch works again after ${row.streak.count} failed in a row`);
      if (shown) { try { announce(notices(), { cleared: id }); } catch { /* the page asks when it loads */ } }
      return shown;
    },

    /** The owner dismissed notice `noticeId`: not shown again for this streak. → whether one was dismissed. */
    dismiss(noticeId) {
      const wanted = String(noticeId || '');
      if (!wanted) return false;
      let entries = [];
      try { entries = store.profileEntries(); } catch { return false; }
      for (const [envId, row] of entries) {
        if (row?.notice?.id !== wanted || row.notice.dismissedAt) continue;
        keep(envId, { ...row, notice: { ...row.notice, dismissedAt: now() } });
        try { announce(notices(), { dismissed: wanted }); } catch { /* the page asks when it loads */ }
        return true;
      }
      return false;
    },
  };
}
