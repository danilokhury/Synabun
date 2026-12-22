// ═══════════════════════════════════════════
// SynaBun — Assistant: "Continued from a summary", as words (DOM-free)
// ═══════════════════════════════════════════
//
// A `synabun.continued` event stands in the chat where a new provider session started from the chat's summary
// (docs/assistant-chat-summary.md). This module says what its line reads and turns the answer of
// GET /api/assistant/sessions/:id/summary into the groups asst-summary.js draws. No DOM: unit-tested in Node.
//
// SUMMARY_COPY is the English; `assistant.summary.*` in i18n/*.json must equal it.

import { providerLabel } from './asst-state.js';

export const CONTINUED_EVENT = 'synabun.continued';

export const SUMMARY_COPY = Object.freeze({
  title: 'Continued from a summary',
  'why.late': 'after a break',
  'why.account': 'another account',
  'why.move': '{from} → {to}',
  about: 'A new session started here with this summary and the latest messages. The whole chat stays stored, and the model can search it.',
  version: 'Version {version} · up to message {covered} · {time}',
  startedFrom: 'This session started from version {version}. Below is the summary as it is now.',
  none: 'There is no summary of this chat right now.',
  loading: 'Reading the summary…',
  failed: 'Could not read the summary: {error}',
  goal: 'Goal',
  rules: 'Your rules and decisions, word for word',
  rulesOrder: 'Newest first. Where two differ, the newer one counts.',
  replaced: 'Replaced later',
  open: 'Still open',
  state: 'State',
  tried: 'Tried without success',
  files: 'Files changed',
  corrections: 'Your corrections',
  correctionsHint: 'Your words are kept as you write them, and no update changes them. They win over the summary. The model gets them with your next message.',
  write: 'Write a correction',
  edit: 'Edit',
  save: 'Save',
  cancel: 'Cancel',
  saving: 'Saving…',
  saved: 'Saved.',
  saveFailed: 'Not saved: {error}',
  changed: 'Not saved: your corrections were changed in another window. They now read: “{text}”. Save again to replace them with yours.',
  changedEmpty: 'Not saved: your corrections were removed in another window. Save again to keep yours.',
});

/** One string: the page's translation, else the English. */
export function summaryText(t, key, params = null) {
  const id = `assistant.summary.${key}`;
  const fill = (text) => (params ? String(text).replace(/\{(\w+)\}/g, (hole, name) => (params[name] ?? hole)) : text);
  let text;
  try { text = typeof t === 'function' ? t(id, params || undefined) : null; } catch { text = null; }
  return typeof text === 'string' && text && text !== id ? fill(text) : fill(SUMMARY_COPY[key] ?? key);
}

const messageNumber = (rule) => Number(String(rule.m).slice(1)) || 0;
const upstream = (side) => String(side?.model || '').split('/')[0];

/** Why a new session was needed, in the line's few words; '' when there is nothing more to say. */
export function continuedWhy(event, t) {
  const { reason, from, to } = event || {};
  if (reason === 'late' || reason === 'account') return summaryText(t, `why.${reason}`);
  const [before, after] = reason === 'provider' ? [providerLabel(from?.provider), providerLabel(to?.provider)] : reason === 'model_provider' ? [upstream(from), upstream(to)] : [];
  return before && after ? summaryText(t, 'why.move', { from: before, to: after }) : '';
}

/**
 * The summary as groups of rows. `answer`: what the server sent; `event`: the line it is opened from.
 * → { notes: [text], groups: [{ key, title, note?, rows: [{ text, meta?, muted? }] }] }
 */
export function summaryView(answer, event, { t = null, formatTime = (iso) => String(iso) } = {}) {
  const tr = (key, params) => summaryText(t, key, params);
  const { summary } = answer;
  if (!summary) return { notes: [tr('none')], groups: [] };
  const notes = [tr('about'), tr('version', { version: summary.version, covered: summary.covered, time: formatTime(summary.updatedAt) })];
  if (event?.version && event.version !== summary.version) notes.push(tr('startedFrom', { version: event.version }));
  const items = (list) => (list || []).map(({ m, text }) => ({ text, meta: m }));
  const groups = [
    { key: 'goal', rows: summary.goal ? [{ text: summary.goal }] : [] },
    // Those in force first, the newest on top: two that say different things may both be there. A replaced one stays
    // readable, marked.
    {
      key: 'rules', ...(summary.rules.filter((rule) => !rule.replacedBy).length > 1 ? { note: tr('rulesOrder') } : {}),
      rows: [...summary.rules].sort((a, b) => !!a.replacedBy - !!b.replacedBy || messageNumber(b) - messageNumber(a)).map((rule) => ({
        text: `“${rule.quote}”`, meta: [rule.m, rule.at ? formatTime(rule.at) : '', rule.replacedBy ? tr('replaced') : ''].filter(Boolean).join(' · '), muted: !!rule.replacedBy,
      })),
    },
    { key: 'open', rows: items(summary.open) },
    { key: 'state', rows: items(summary.state) },
    { key: 'tried', rows: items(summary.failed) },
    { key: 'files', rows: (summary.files || []).map(({ path, m }) => ({ text: path, meta: m })) },
  ];
  return { notes, groups: groups.filter((group) => group.rows.length).map((group) => ({ ...group, title: tr(group.key) })) };
}
