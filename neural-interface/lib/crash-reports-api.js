// ═══════════════════════════════════════════
// SynaBun — /api/system/crash-reports: the crash reports, for the owner's pages
// ═══════════════════════════════════════════
//
//   GET  /api/system/crash-reports              { ok, dir, count, reports: [summary], groups: [by signature] }
//   GET  /api/system/crash-reports/:id          { ok, report: summary, text, file }     `latest` is an id too
//   POST /api/system/crash-reports/:id/delete   { ok, count }                           the owner's page only
//   POST /api/system/crash-reports/clear        { ok, removed, count }                  the owner's page only
//
// The reports are files in DATA_HOME/data/crash-reports (lib/crash-reports.js at the package root, docs/crash-logs.md):
// one per abnormal end of a SynaBun process, already redacted when they were written. The crash notice and Settings →
// App read them here: where the file is, its text to copy, how often the same crash happened.
//
// Agents read crash reports through the MCP tool `crash_log` (mcp-server/src/tools/crash-log.ts), which reads the
// same files and has no action that removes one. These routes are the owner's pages': /api/system is admin-only
// (lib/request-gate.js), every route takes the owner's guard by itself (lib/http-guards.js ownerRouteGuard) and
// refuses an agent's request (uiOnly), and the two that remove carry X-SynaBun-UI: 1, a JSON body and this boot's
// page secret (lib/page-session.js), as the crash notice's dismissal does. A request names an id, never a path.

import { Router } from 'express';
import {
  clearCrashReports, crashPaths, crashReportIds, deleteCrashReport, groupCrashReports, isCrashReportId, listCrashReports, readCrashReport, summarizeCrashReport,
} from '../../lib/crash-reports.js';
import { sendGuardError, uiOnly } from './http-guards.js';

/**
 * @param {object} deps
 * @param {string} deps.dataHome
 * @param {import('express').RequestHandler} deps.guard   the owner's guard (lib/http-guards.js ownerRouteGuard)
 * @param {{ verify(req): boolean, require: import('express').RequestHandler }} [deps.pageSession]  lib/page-session.js
 * @param {(message: object) => void} [deps.broadcast]    the owner's open pages (`crash-reports:changed`)
 */
export function createCrashReportsApi({ dataHome, guard, pageSession = null, broadcast = () => {}, log = () => {} } = {}) {
  if (!dataHome || typeof guard !== 'function') throw new Error('createCrashReportsApi needs the data home and the owner\'s guard');
  const router = Router();
  const dir = crashPaths(dataHome).dir;

  router.use(guard, uiOnly, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/', (req, res) => {
    const reports = listCrashReports(dataHome);
    res.json({ ok: true, dir, count: reports.length, reports, groups: groupCrashReports(reports) });
  });

  const ownerWrite = (req, res, next) => {
    if (req.get('x-synabun-ui') !== '1') return sendGuardError(res, 403, 'UI_HEADER_REQUIRED', 'Crash reports are removed from SynaBun\'s own page.');
    if (pageSession && !pageSession.verify(req)) return pageSession.require(req, res, next);
    if (!req.is('application/json')) return res.status(415).json({ ok: false, code: 'JSON_REQUIRED', error: 'Send JSON.' });
    next();
  };

  router.post('/clear', ownerWrite, (req, res) => {
    const removed = clearCrashReports(dataHome);
    log(`[crash-reports] cleared ${removed} ${removed === 1 ? 'report' : 'reports'}`);
    try { broadcast({ type: 'crash-reports:changed', count: crashReportIds(dataHome).length }); } catch {}
    res.json({ ok: true, removed, count: crashReportIds(dataHome).length });
  });

  router.get('/:id', (req, res) => {
    const id = req.params.id;
    if (id !== 'latest' && !isCrashReportId(id)) return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'Name a report by its id, or "latest".' });
    const found = readCrashReport(dataHome, id);
    if (!found) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'There is no such crash report.' });
    res.json({ ok: true, report: summarizeCrashReport(found.report), text: found.text, file: found.files.text, dir });
  });

  router.post('/:id/delete', ownerWrite, (req, res) => {
    const id = req.params.id;
    if (!isCrashReportId(id)) return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'Name a report by its id.' });
    if (!readCrashReport(dataHome, id)) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'There is no such crash report.' });
    const gone = deleteCrashReport(dataHome, id);
    if (!gone) return res.status(500).json({ ok: false, code: 'NOT_REMOVED', error: 'The report could not be removed.' });
    log(`[crash-reports] removed ${id}`);
    const count = crashReportIds(dataHome).length;
    try { broadcast({ type: 'crash-reports:changed', count }); } catch {}
    res.json({ ok: true, count });
  });

  return router;
}
