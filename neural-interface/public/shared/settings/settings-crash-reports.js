// ═══════════════════════════════════════════
// SETTINGS — App → Maintenance: the crash reports (what the row says)
// ═══════════════════════════════════════════
//
// SynaBun keeps a report of every abnormal end of one of its processes
// (docs/crash-logs.md; lib/crash-reports.js at the package root). This row is
// where the owner finds them without the Assistant: how many there are, their
// folder, the newest one as text for a bug report, and the only place they are
// deleted (an agent's `crash_log` tool only reads).
//
//   GET  /api/system/crash-reports           { ok, dir, count, reports, groups }
//   GET  /api/system/crash-reports/latest    { ok, report, text, file }
//   POST /api/system/crash-reports/clear     { ok, removed, count }
//
// A server from before this feature answers 404 (public/ reloads at any time,
// lib/ only at a restart): the row is then not shown. This file decides;
// settings-app-pane.js draws. No imports and no DOM: `node --test` loads it as
// it is (tests/settings-crash-reports.test.mjs).

export const CRASH_REPORTS_URL = '/api/system/crash-reports';
const K = 'settings.redesign.app.crash';
const ID = /^\d{8}T\d{6}Z-[a-z][a-z-]{1,19}-[0-9a-f]{8}$/;

/** The server's list, checked field by field: { count, latestAt, sameAsLatest, dir } or null when there is none to show. */
export function readCrashReportsAnswer(answer) {
  if (!answer || typeof answer !== 'object' || answer.ok !== true || !Array.isArray(answer.reports)) return null;
  const reports = answer.reports.filter(item => item && typeof item.id === 'string' && ID.test(item.id) && Number.isFinite(Number(item.at)));
  const latest = reports[0] || null;
  // How often the newest crash happened: the reports with its signature.
  const sameAsLatest = latest && typeof latest.signature === 'string' && latest.signature
    ? reports.filter(item => item.signature === latest.signature).length
    : latest ? 1 : 0;
  return {
    count: reports.length,
    latestAt: latest ? Number(latest.at) : null,
    latestId: latest ? latest.id : null,
    sameAsLatest,
    dir: typeof answer.dir === 'string' ? answer.dir.slice(0, 1024) : '',
  };
}

/**
 * What the row shows: { shown, lineKey, lineParams, hintKey, canOpen, canCopy, canClear }.
 * `state` is readCrashReportsAnswer's answer (null: a server without the feature, a guest, a page on another
 * computer); `folders` whether this page may open a folder (settings-app.js maintenanceRow).
 */
export function crashReportsRow({ state, folders = false, when = (at) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') } = {}) {
  if (!state) return { shown: false, lineKey: '', lineParams: {}, hintKey: '', canOpen: false, canCopy: false, canClear: false };
  if (!state.count) {
    return { shown: true, lineKey: `${K}.none`, lineParams: {}, hintKey: '', canOpen: !!folders, canCopy: false, canClear: false };
  }
  const repeated = state.sameAsLatest > 1;
  return {
    shown: true,
    lineKey: state.count === 1 ? `${K}.one` : repeated ? `${K}.manyRepeated` : `${K}.many`,
    lineParams: { count: state.count, when: when(state.latestAt), same: state.sameAsLatest },
    hintKey: `${K}.hint`,
    canOpen: !!folders,
    canCopy: true,
    canClear: true,
  };
}

/** What a clear button says and does at each click: the first asks, the second (within `windowMs`) deletes. */
export function createClearConfirm({ windowMs = 5000, now = () => Date.now() } = {}) {
  let armedAt = null;
  const live = () => armedAt !== null && now() - armedAt <= windowMs;
  return {
    /** 'ask' on the first click, 'clear' on the one that follows it in time. */
    click() {
      if (live()) { armedAt = null; return 'clear'; }
      armedAt = now();
      return 'ask';
    },
    get armed() { return live(); },
    reset() { armedAt = null; },
  };
}
