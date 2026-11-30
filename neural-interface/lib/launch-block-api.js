// ═══════════════════════════════════════════
// SynaBun — /api/system/launch-blocks: the notice that launches keep failing on a browser profile
// ═══════════════════════════════════════════
//
//   GET  /api/system/launch-blocks           { ok, notices }   the profiles whose launches failed in a row
//   POST /api/system/launch-blocks/dismiss   { id }            { ok, notices }: what is left
//
// When the launches of one browser profile fail several times in a row (lib/morelogin-launch-recovery.js: two, after
// whatever restart SynaBun tried), the owner is told once: which profile, the error, what SynaBun did and what fixes
// it. Before 2026-11-29 nothing said so: on 2026-11-28 every schedule of one group failed for 40 hours, each with its
// own "Schedule failed" toast on a page nobody had open. The owner's pages ask when they load and every time their
// sync socket connects (public/shared/ui-launch-block-notice.js) and are told of a change at once
// (`schedule:launch-blocked` on the sync socket, which invite guests never get). A notice goes when a launch on the
// profile works again, or when the owner dismisses it (not shown again for that streak of failures).
//
// The owner's only, like the crash notice (lib/crash-notice-api.js): /api/system is admin-only
// (lib/request-gate.js), every route takes the owner's guard by itself and refuses an agent's request (uiOnly), and
// the dismissal is the owner's write from SynaBun's own page (X-SynaBun-UI: 1, a JSON body, this boot's page secret).
// A request names a notice's id, never a profile or a path.

import { Router } from 'express';
import { sendGuardError, uiOnly } from './http-guards.js';

const ID = /^[0-9a-f]{16,32}$/;
const KINDS = new Set(['guard-timeout', 'browser-unresponsive']);
const FIXES = new Set(['restart', 'start-limit', 'check']);
const OUTCOMES = new Set(['restarted', 'restarted-ok', 'restarted-retry-failed', 'stop-failed', 'start-failed']);
const line = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const time = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

/** A notice as a page is shown it, field by field; null for anything that is not one. */
export function launchBlockNoticeOf(notice) {
  if (!notice || typeof notice !== 'object' || typeof notice.id !== 'string' || !ID.test(notice.id)) return null;
  const envId = line(String(notice.envId ?? ''), 128);
  if (!envId) return null;
  const recovery = notice.recovery && typeof notice.recovery === 'object' && OUTCOMES.has(notice.recovery.outcome) && time(notice.recovery.at)
    ? { at: time(notice.recovery.at), outcome: notice.recovery.outcome } : null;
  return {
    id: notice.id, envId, name: line(notice.name, 200) || null,
    count: Number.isInteger(notice.count) && notice.count > 0 ? Math.min(notice.count, 9999) : 1,
    firstAt: time(notice.firstAt), lastAt: time(notice.lastAt),
    error: line(notice.error, 600), code: line(notice.code, 64) || null,
    kind: KINDS.has(notice.kind) ? notice.kind : null,
    fix: FIXES.has(notice.fix) ? notice.fix : 'check',
    launches: (Array.isArray(notice.launches) ? notice.launches : []).map((name) => line(name, 120)).filter(Boolean).slice(0, 5),
    recovery,
  };
}

/**
 * @param {object} deps
 * @param {() => { notices(): object[], dismiss(id: string): boolean }} deps.recovery  lib/morelogin-launch-recovery.js
 *   (read at each request: server.js makes it after the first routes are mounted)
 * @param {import('express').RequestHandler} deps.guard   the owner's guard (lib/http-guards.js ownerRouteGuard)
 * @param {{ verify(req): boolean, require: import('express').RequestHandler }} [deps.pageSession]  lib/page-session.js:
 *   the page secret a dismissal carries (without one, as in a unit test, none is asked)
 */
export function createLaunchBlockApi({ recovery, guard, pageSession = null, log = () => {} } = {}) {
  if (typeof recovery !== 'function' || typeof guard !== 'function') throw new Error('createLaunchBlockApi needs the launch recovery and the owner\'s guard');
  const router = Router();
  const current = () => {
    try { return (recovery()?.notices?.() || []).map(launchBlockNoticeOf).filter(Boolean); } catch { return []; }
  };

  router.use(guard, uiOnly, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/', (req, res) => { res.json({ ok: true, notices: current() }); });

  router.post('/dismiss', (req, res, next) => {
    if (req.get('x-synabun-ui') !== '1') return sendGuardError(res, 403, 'UI_HEADER_REQUIRED', 'A notice is dismissed from SynaBun\'s own page.');
    // The page secret: what a local process that merely sends the page's headers lacks.
    if (pageSession && !pageSession.verify(req)) return pageSession.require(req, res, next);
    next();
  }, (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ ok: false, code: 'JSON_REQUIRED', error: 'Send JSON.' });
    const id = req.body?.id;
    if (typeof id !== 'string' || !ID.test(id)) return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'Send { id } of the notice.' });
    let dismissed = false;
    try { dismissed = recovery()?.dismiss?.(id) === true; } catch { dismissed = false; }
    if (dismissed) log(`[launch-block] dismissed ${id}`);
    // The recovery announces the change itself (`schedule:launch-blocked`); every other window drops it then.
    res.json({ ok: true, notices: current() });
  });

  return router;
}
