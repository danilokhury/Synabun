// ═══════════════════════════════════════════
// SynaBun Neural Interface — a CLI that stopped working with SynaBun after an update: what the page says
// ═══════════════════════════════════════════
//
// SynaBun checks the installed Codex and OpenCode whenever their file changes (lib/cli-compat/,
// docs/cli-update-resilience.md): the same start it makes of them, in a throwaway home, with no account. The answer
// of GET /api/cli/compat is one status per CLI: `pass`, `fail` (with what the check found and the commands that put
// back the last version that passed), `checking`, `unknown` (not checked yet), `missing` (not installed) or `off`.
// This module decides the words of the three places that show it: the notice at the top right of every page
// (ui-cli-compat-notice.js), the rows of Settings → Executable paths (ui-cli-compat.js) and the Assistant's banner
// (asst-panel.js). The check's own error, the commands and the sentence that goes with them are the server's and
// are shown as they are (a command is not translated, and the note names the same programs).
//
// No imports and no DOM: `node --test` loads this file as it is (tests/cli-compat-view.test.mjs).
// CLI_COMPAT_COPY is the English of every sentence; `cliCompat.*` in i18n/en.json must equal it and
// i18n/pt-BR.json must have the same keys.

export const CLI_COMPAT_COPY = Object.freeze({
  label: 'A command-line tool stopped working with SynaBun after an update',
  title: '{tool} {version} does not work with this SynaBun.',
  titleNoVersion: 'The installed {tool} does not work with this SynaBun.',
  held: 'Nothing new starts on it until it passes the check. What is already running goes on, and its model lists show what the last working version reported.',
  errorTitle: 'What the check found',
  fixTitle: 'How to go back',
  fixCommands: 'To go back to {tool} {version}, which passed the check (installed with {method}), run in a terminal:',
  fixNone: 'No earlier {tool} that passed the check is on record. Install an earlier version, or choose another {tool} in Settings → Executable paths.',
  recheck: 'Check again',
  checking: 'Checking…',
  dismiss: 'Dismiss',
  banner: '{tool} {version} stopped working with SynaBun after an update. New runs on it are refused; Settings → Executable paths shows how to go back.',
  bannerNoVersion: '{tool} stopped working with SynaBun after an update. New runs on it are refused; Settings → Executable paths shows how to go back.',
  rowLabel: '{tool} check',
  badgePass: 'Works',
  badgeFail: 'Does not work',
  badgeChecking: 'Checking',
  badgeUnknown: 'Not checked yet',
  badgeOff: 'Off',
  rowPass: '{tool} {version} passed the check on {date} at {time}.',
  rowPassToday: '{tool} {version} passed the check today at {time}.',
  rowFail: '{tool} {version} failed the check: {error}',
  rowChecking: 'Starting {tool} in a throwaway home to see that it still works with SynaBun.',
  rowUnknown: '{tool} has not been checked yet. It is checked when its file changes and when you ask.',
  rowOff: 'The check after an update is switched off (SYNABUN_CLI_COMPAT=off).',
  rowWarning: 'It passed with a note: {warning}',
  rowHelp: 'After every update of the tool, SynaBun starts it once the way it does for real work, in a throwaway home with no account, and moves to the new version only when that works.',
  errorRequest: 'The check could not be asked for: {message}',
});

/** A sentence of CLI_COMPAT_COPY in English with its {values} filled; an unknown key is itself. */
export function fillCliCompatCopy(key, params = {}) {
  const text = Object.prototype.hasOwnProperty.call(CLI_COMPAT_COPY, key) ? CLI_COMPAT_COPY[key] : key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (params[name] != null ? String(params[name]) : whole));
}

export const CLI_COMPAT_STATES = Object.freeze(['pass', 'fail', 'checking', 'unknown', 'missing', 'off']);

const TOOL = /^[a-z][a-z0-9-]{0,31}$/;
const line = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
/** A time as the server writes it (an ISO date, or milliseconds) → milliseconds, or null. */
const time = (value) => {
  const at = typeof value === 'string' && /\D/.test(value) ? Date.parse(value) : Number(value);
  return Number.isFinite(at) && at > 0 ? at : null;
};

/** "codex-cli 0.178.0" → "0.178.0"; a version with no number in it is kept as written. */
export function cliCompatVersion(version) {
  const text = line(String(version ?? ''), 60);
  const match = text.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  return match ? match[0] : text;
}

function readRollback(value) {
  if (!value || typeof value !== 'object') return null;
  const commands = (Array.isArray(value.commands) ? value.commands : []).map((command) => line(command, 300)).filter(Boolean).slice(0, 4);
  return { method: line(value.method, 60), version: cliCompatVersion(value.version), commands, note: line(value.note, 600) };
}

/**
 * The statuses in an answer of GET /api/cli/compat (or of a re-check: both carry `tools`), each checked field by
 * field, in the server's order. Something that is not a status is left out; an answer that is none gives [].
 */
export function readCliCompat(answer) {
  const tools = answer && typeof answer === 'object' && answer.tools && typeof answer.tools === 'object' ? answer.tools : null;
  if (!tools) return [];
  const out = [];
  for (const [tool, status] of Object.entries(tools)) {
    if (!TOOL.test(tool) || !status || typeof status !== 'object' || !CLI_COMPAT_STATES.includes(status.state)) continue;
    out.push({
      tool,
      label: line(status.label, 60) || tool,
      state: status.state,
      checking: status.checking === true || status.state === 'checking',
      version: cliCompatVersion(status.version),
      lastGoodVersion: cliCompatVersion(status.lastGoodVersion),
      checkedAt: time(status.checkedAt),
      error: line(status.error, 600),
      warnings: (Array.isArray(status.warnings) ? status.warnings : []).map((warning) => line(warning, 300)).filter(Boolean).slice(0, 5),
      rollback: status.state === 'fail' ? readRollback(status.rollback) : null,
    });
    if (out.length >= 8) break;
  }
  return out;
}

/** The statuses that say a CLI does not work now. */
export function failedCliCompat(statuses) {
  return (Array.isArray(statuses) ? statuses : []).filter((status) => status?.state === 'fail');
}

/**
 * What tells one failure from another of the same CLI: the version and what the check found. A dismissed notice
 * comes back for a new one, never because the same failure was found again by a later check.
 */
export function cliCompatNoticeId(status) {
  return status ? `${status.tool}:${status.version || '-'}:${status.error || ''}` : '';
}

/** When something happened, in the reader's locale: { today, date, time }. */
export function cliCompatTimeParts(at, { now = Date.now(), locale = undefined } = {}) {
  const when = new Date(at);
  if (!at || !Number.isFinite(when.getTime())) return null;
  const day = new Date(now);
  const today = when.getFullYear() === day.getFullYear() && when.getMonth() === day.getMonth() && when.getDate() === day.getDate();
  const format = (fn, options, fallback) => { try { return fn.call(when, locale, options); } catch { return fallback; } };
  return {
    today,
    date: format(Date.prototype.toLocaleDateString, { dateStyle: 'medium' }, when.toISOString().slice(0, 10)),
    time: format(Date.prototype.toLocaleTimeString, { hour: '2-digit', minute: '2-digit' }, when.toISOString().slice(11, 16)),
  };
}

/** How to go back, for a failed status: { title, text, commands[], note }. */
export function cliCompatFix(status, { t = fillCliCompatCopy } = {}) {
  const rollback = status?.rollback || null;
  const tool = status?.label || '';
  if (rollback?.commands?.length) {
    return { title: t('fixTitle'), text: t('fixCommands', { tool, version: rollback.version, method: rollback.method }), commands: rollback.commands, note: rollback.note || '' };
  }
  // No version on record that passed: the server's note says what can be done; without one, the page's own sentence.
  return { title: t('fixTitle'), text: rollback?.note || t('fixNone', { tool }), commands: [], note: '' };
}

/**
 * What the notice of one failed CLI shows, or null for a status that is no failure:
 * { id, tool, label, title, held, errorTitle, error, fix: { title, text, commands, note }, actions[] }.
 */
export function cliCompatNoticeView(status, { t = fillCliCompatCopy } = {}) {
  if (!status || status.state !== 'fail') return null;
  const tool = status.label;
  return {
    id: cliCompatNoticeId(status),
    tool: status.tool,
    label: t('label'),
    title: status.version ? t('title', { tool, version: status.version }) : t('titleNoVersion', { tool }),
    held: t('held'),
    errorTitle: t('errorTitle'),
    error: status.error,
    fix: cliCompatFix(status, { t }),
    actions: [
      { id: 'recheck', label: status.checking ? t('checking') : t('recheck'), disabled: status.checking },
      { id: 'dismiss', label: t('dismiss'), disabled: false },
    ],
  };
}

/** The Assistant's banner: one sentence per failed CLI, joined; '' when every CLI works. */
export function cliCompatBanner(statuses, { t = fillCliCompatCopy } = {}) {
  return failedCliCompat(statuses)
    .map((status) => (status.version ? t('banner', { tool: status.label, version: status.version }) : t('bannerNoVersion', { tool: status.label })))
    .join(' ');
}

/**
 * The row of Settings → Executable paths for one CLI:
 * { visible, label, badge: { text, tone }, line, note, fix, recheck, busy }. A CLI that is not installed has no
 * row (the path row above it already says so). `tone` is a class of `.cli-path-status`.
 */
export function cliCompatRowView(status, { t = fillCliCompatCopy, now = Date.now(), locale = undefined } = {}) {
  const hidden = { visible: false, label: '', badge: null, line: '', note: '', fix: null, recheck: false, busy: false };
  if (!status || status.state === 'missing') return hidden;
  const tool = status.label;
  const row = (badge, tone, text, extra = {}) => ({ ...hidden, visible: true, label: t('rowLabel', { tool }), badge: { text: t(badge), tone }, line: text, recheck: true, ...extra });
  if (status.state === 'off') return row('badgeOff', null, t('rowOff'), { recheck: false });
  if (status.state === 'checking') return row('badgeChecking', 'custom', t('rowChecking', { tool }), { busy: true, recheck: false });
  if (status.state === 'unknown') return row('badgeUnknown', null, t('rowUnknown', { tool }));
  if (status.state === 'pass') {
    const when = cliCompatTimeParts(status.checkedAt, { now, locale }) || { today: true, date: '', time: '' };
    const text = t(when.today ? 'rowPassToday' : 'rowPass', { tool, version: status.version, date: when.date, time: when.time });
    return row('badgePass', 'detected', text, { note: status.warnings[0] ? t('rowWarning', { warning: status.warnings[0] }) : '', busy: status.checking });
  }
  return row('badgeFail', 'not-found', t('rowFail', { tool, version: status.version, error: status.error }), { fix: cliCompatFix(status, { t }), busy: status.checking });
}
