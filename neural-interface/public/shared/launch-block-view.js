// ═══════════════════════════════════════════
// SynaBun Neural Interface — the notice that launches keep failing on a browser profile: what it says
// ═══════════════════════════════════════════
//
// When the launches of one browser profile (a MoreLogin profile, a local one) fail several times in a row, the
// server keeps one notice for it (lib/morelogin-launch-recovery.js, GET /api/system/launch-blocks): which profile,
// how many launches, the error, what SynaBun did about it and what fixes it. The owner's pages show it until a
// launch works there again or the owner dismisses it: one notice for the streak, never one per run. This module
// decides the words; ui-launch-block-notice.js asks the server and draws them.
//
// The fix it names is the one that matches what failed:
//   - restart: the profile's browser does not answer, or a tab in it froze (SynaBun restarts such a profile itself
//     once; it is named when that did not help, or was not allowed: another automation had a tab there);
//   - start-limit: MoreLogin's plan allows no more starts today;
//   - check: anything else (the profile is gone, MoreLogin is closed, …).
//
// No imports and no DOM: `node --test` loads this file as it is (tests/launch-block-view.test.mjs).
// LAUNCH_BLOCK_COPY is the English of every sentence; `launchBlock.*` in i18n/en.json must equal it and
// i18n/pt-BR.json must have the same keys.

export const LAUNCH_BLOCK_COPY = Object.freeze({
  label: 'Runs keep failing to start in a browser profile',
  title: 'Runs in {profile} keep failing to start.',
  countToday: '{count} launches in a row failed, the last at {time}.',
  countEarlier: '{count} launches in a row failed, the last on {date} at {time}.',
  launches: 'Last affected: {names}.',
  errorTitle: 'What the browser answered',
  restartedFailed: 'SynaBun restarted the profile once at {time} and the next launch failed too.',
  restartFailed: 'SynaBun tried to restart the profile at {time} and could not.',
  notRestarted: 'SynaBun did not restart the profile.',
  fixTitle: 'How to fix it',
  fixRestart: 'Stop the profile and start it again, in MoreLogin or in Settings → Connected tools → MoreLogin. If the tab the error names opens again and freezes, close it.',
  fixStartLimit: 'MoreLogin allows no more starts of this profile today. Wait for its daily reset, raise the plan, or keep the profile open so runs need no new start.',
  fixCheck: 'Check the profile in MoreLogin or in Settings → Connected tools → MoreLogin: that it still exists, that MoreLogin is open, and that it starts.',
  profileNamed: '"{name}"',
  profileById: 'profile {id}',
  dismiss: 'Dismiss',
});

/** The fix sentence for each fix the server names. */
export const LAUNCH_BLOCK_FIX_KEYS = Object.freeze({ restart: 'fixRestart', 'start-limit': 'fixStartLimit', check: 'fixCheck' });

/** A sentence of LAUNCH_BLOCK_COPY in English with its {values} filled; an unknown key is itself. */
export function fillLaunchBlockCopy(key, params = {}) {
  const text = Object.prototype.hasOwnProperty.call(LAUNCH_BLOCK_COPY, key) ? LAUNCH_BLOCK_COPY[key] : key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (params[name] != null ? String(params[name]) : whole));
}

const ID = /^[0-9a-f]{16,32}$/;
const FIXES = new Set(Object.keys(LAUNCH_BLOCK_FIX_KEYS));
const FAILED_RESTARTS = new Set(['stop-failed', 'start-failed']);
const line = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const time = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

/**
 * The notices in an answer of GET /api/system/launch-blocks (or a `schedule:launch-blocked` message: both carry
 * `notices`), each checked field by field; what is not a notice is left out.
 */
export function readLaunchBlockNotices(answer) {
  const list = answer && typeof answer === 'object' && Array.isArray(answer.notices) ? answer.notices : [];
  const out = [];
  for (const notice of list) {
    if (!notice || typeof notice !== 'object' || typeof notice.id !== 'string' || !ID.test(notice.id)) continue;
    const envId = line(String(notice.envId ?? ''), 128);
    if (!envId) continue;
    const recovery = notice.recovery && typeof notice.recovery === 'object' && time(notice.recovery.at) && typeof notice.recovery.outcome === 'string'
      ? { at: time(notice.recovery.at), outcome: line(notice.recovery.outcome, 32) } : null;
    out.push({
      id: notice.id, envId, name: line(notice.name, 200),
      count: Number.isInteger(notice.count) && notice.count > 0 ? Math.min(notice.count, 9999) : 1,
      lastAt: time(notice.lastAt), error: line(notice.error, 600),
      fix: FIXES.has(notice.fix) ? notice.fix : 'check',
      launches: (Array.isArray(notice.launches) ? notice.launches : []).map((name) => line(name, 120)).filter(Boolean).slice(0, 5),
      recovery,
    });
    if (out.length >= 10) break;
  }
  return out;
}

/** When something happened, in the reader's locale: { today, date, time } (the date is for another day). */
export function launchBlockTimeParts(at, { now = Date.now(), locale = undefined } = {}) {
  const when = new Date(at);
  if (!Number.isFinite(when.getTime())) return null;
  const day = new Date(now);
  const today = when.getFullYear() === day.getFullYear() && when.getMonth() === day.getMonth() && when.getDate() === day.getDate();
  const format = (fn, options, fallback) => { try { return fn.call(when, locale, options); } catch { return fallback; } };
  return {
    today,
    date: format(Date.prototype.toLocaleDateString, { dateStyle: 'medium' }, when.toISOString().slice(0, 10)),
    time: format(Date.prototype.toLocaleTimeString, { hour: '2-digit', minute: '2-digit' }, when.toISOString().slice(11, 16)),
  };
}

/**
 * What one notice shows, or null: { id, label, title, count, launches, errorTitle, error, did, fixTitle, fix,
 * actions[] }. `t(key, params)` is a sentence of LAUNCH_BLOCK_COPY in the page's language.
 */
export function launchBlockView(notice, { t = fillLaunchBlockCopy, now = Date.now(), locale = undefined } = {}) {
  if (!notice || typeof notice !== 'object' || !notice.id) return null;
  const profile = notice.name ? t('profileNamed', { name: notice.name }) : t('profileById', { id: notice.envId });
  const last = launchBlockTimeParts(notice.lastAt, { now, locale }) || { today: true, date: '', time: '' };
  const restart = notice.recovery ? launchBlockTimeParts(notice.recovery.at, { now, locale }) : null;
  // What SynaBun did is said only for the fix it belongs to: a restart that did not help, or one it could not make.
  let did = '';
  if (notice.fix === 'restart') {
    if (notice.recovery?.outcome === 'restarted-retry-failed' && restart) did = t('restartedFailed', { time: restart.time });
    else if (FAILED_RESTARTS.has(notice.recovery?.outcome) && restart) did = t('restartFailed', { time: restart.time });
    else did = t('notRestarted');
  }
  return {
    id: notice.id,
    label: t('label'),
    title: t('title', { profile }),
    count: t(last.today ? 'countToday' : 'countEarlier', { count: notice.count, date: last.date, time: last.time }),
    launches: notice.launches?.length ? t('launches', { names: notice.launches.join(', ') }) : '',
    errorTitle: t('errorTitle'),
    error: notice.error || '',
    did,
    fixTitle: t('fixTitle'),
    fix: t(LAUNCH_BLOCK_FIX_KEYS[notice.fix] || 'fixCheck'),
    actions: [{ id: 'dismiss', label: t('dismiss') }],
  };
}
