// ═══════════════════════════════════════════
// SynaBun Neural Interface — Agents Studio: a worker's report, as the owner reads it
// ═══════════════════════════════════════════
//
// What "Read report" shows (ax-work-view.js `outcomeActions`): the title, one meta line (an outcome chip in words,
// when it ended, the provider and model, the project), the summary as prose, the files it changed, its follow-ups,
// its media, and the raw result JSON folded away under Details. DOM-free: the view turns the markup into nodes.
// A completion reason is a code of the dispatcher (`tab_closed`): it is said in words or not at all, never as
// written. Every value goes through the Studio's escaping `html`.

import { html, relativeTime, fullTime } from '../../skills/studio/sx-dom.js';
import { resultOf } from './ax-work.js';
import { baseName } from './ax-library.js';

/** The completion reasons the dispatcher writes that have their own words (`agentsStudio.work.reason.<code>`). */
export const REPORT_REASONS = Object.freeze([
  'tab_closed', 'aborted', 'user', 'idle_timeout', 'max_turns', 'time_cap', 'budget_cap', 'session_budget_cap',
  'budget_share', 'budget_unpriced', 'server_restart', 'startup_error', 'launch_error', 'runtime_unavailable',
  'browser_unavailable', 'route_invalid', 'route_declined', 'route_expired', 'route_here', 'tools_invalid',
  'steer_undelivered', 'confinement_provider_mismatch', 'session_removed',
]);
/** Reasons that only say the run ended normally: the outcome chip already says it. */
const ORDINARY = new Set(['complete', 'completed', 'done', 'end_turn', 'finished', 'success']);
export const OUTCOMES = Object.freeze(['done', 'failed', 'stopped', 'blocked', 'partial']);

const text = v => (typeof v === 'string' ? v.trim() : '');
const NONE = /^(?:-\s*)?none\.?$/i;

/** The words key of a completion reason: null when there is nothing to add, `reason.other` for an unknown code. */
export function reasonKey(code) {
  const c = text(code);
  if (!c || ORDINARY.has(c)) return null;
  return REPORT_REASONS.includes(c) ? `reason.${c}` : 'reason.other';
}

/** How the work ended, in one of OUTCOMES. */
export function outcomeOf(task, run) {
  if (task?.outcome === 'partial') return 'partial';
  if (task?.outcome === 'failure') return 'failed';
  const status = resultOf(run)?.status || run?.outcome;
  if (['failed', 'interrupted'].includes(run?.state) || status === 'failed') return 'failed';
  if (['blocked', 'needs_input'].includes(status)) return 'blocked';
  if (['stopped', 'cancelled'].includes(run?.state)) return 'stopped';
  return 'done';
}

const BULLET = /^\s*(?:[-*•]|\d{1,3}[.)])\s+/;
// A sentence ends at . ! ? (or …) followed by a space and a capital, a digit, a quote or a bracket.
const SENTENCE = /(?<=[.!?…])\s+(?=[A-Z0-9À-Ý"“'‘(\[`])/u;

/**
 * A summary as blocks of prose: paragraphs at blank lines, bullet lines as a list (an indented line continues the
 * item), and a paragraph longer than `target` characters split at sentence ends into paragraphs of about that size
 * (never inside a sentence).
 * @returns {({ type: 'p', text: string } | { type: 'ul', items: string[] })[]}
 */
export function proseBlocks(value, { target = 260 } = {}) {
  const out = [];
  const source = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return out;
  for (const chunk of source.split(/\n\s*\n/)) {
    const lines = chunk.split('\n').filter(l => l.trim());
    let para = [];
    let list = null;
    const flushPara = () => {
      if (!para.length) return;
      const joined = para.join(' ');
      para = [];
      if (joined.length <= target) { out.push({ type: 'p', text: joined }); return; }
      let current = '';
      for (const sentence of joined.split(SENTENCE)) {
        if (current && current.length + sentence.length + 1 > target) { out.push({ type: 'p', text: current }); current = sentence; }
        else current = current ? `${current} ${sentence}` : sentence;
      }
      if (current) out.push({ type: 'p', text: current });
    };
    const flushList = () => { if (list?.length) out.push({ type: 'ul', items: list }); list = null; };
    for (const line of lines) {
      if (BULLET.test(line)) { flushPara(); (list ||= []).push(line.replace(BULLET, '').trim()); }
      else if (list && /^\s/.test(line)) list[list.length - 1] += ` ${line.trim()}`;
      else { flushList(); para.push(line.trim()); }
    }
    flushPara();
    flushList();
  }
  return out;
}

const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const scalarText = v => (typeof v === 'number' && !Number.isFinite(v) ? 'null' : JSON.stringify(v));

/**
 * JSON for reading: a container whose one-line form fits in `width` stays on one line (`[526, 522, 184, 32]`,
 * `{ "a": 1 }`); a long array of scalars is packed several to a line; the rest is indented as usual. Stops at
 * `maxChars` and says so (`truncated`).
 * @returns {{ text: string, truncated: boolean }}
 */
export function compactJson(value, { width = 72, indent = 2, maxChars = 120000, maxDepth = 40 } = {}) {
  const pad = n => ' '.repeat(n * indent);
  const inline = (v, depth = 0) => {
    if (isScalar(v)) return scalarText(v);
    if (depth > 3) return null;
    if (Array.isArray(v)) {
      const parts = v.map(x => inline(x, depth + 1));
      return parts.includes(null) ? null : `[${parts.join(', ')}]`;
    }
    if (typeof v === 'object') {
      const keys = Object.keys(v).filter(k => v[k] !== undefined);
      if (!keys.length) return '{}';
      const parts = keys.map(k => { const x = inline(v[k], depth + 1); return x === null ? null : `${JSON.stringify(k)}: ${x}`; });
      return parts.includes(null) ? null : `{ ${parts.join(', ')} }`;
    }
    return 'null';
  };
  const render = (v, level, used) => {
    if (isScalar(v)) return scalarText(v);
    if (typeof v !== 'object') return 'null';
    if (level > maxDepth) return '"…"';
    const one = inline(v);
    if (one !== null && one.length + used <= width) return one;
    const inner = pad(level + 1);
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      if (v.every(isScalar)) {
        const rows = [];
        let row = '';
        for (const item of v.map(scalarText)) {
          if (row && inner.length + row.length + item.length + 2 > width) { rows.push(row + ','); row = item; }
          else row = row ? `${row}, ${item}` : item;
        }
        rows.push(row);
        return `[\n${rows.map(r => inner + r).join('\n')}\n${pad(level)}]`;
      }
      return `[\n${v.map(x => inner + render(x, level + 1, inner.length)).join(',\n')}\n${pad(level)}]`;
    }
    const keys = Object.keys(v).filter(k => v[k] !== undefined);
    if (!keys.length) return '{}';
    return `{\n${keys.map(k => {
      const head = `${inner}${JSON.stringify(k)}: `;
      return head + render(v[k], level + 1, head.length);
    }).join(',\n')}\n${pad(level)}}`;
  };
  let out;
  try { out = render(value, 0, 0); } catch { out = String(value); }
  if (out.length <= maxChars) return { text: out, truncated: false };
  const cut = out.lastIndexOf('\n', maxChars);
  return { text: out.slice(0, cut > 0 ? cut : maxChars), truncated: true };
}

/** The files a result names: its `changes` (path and note), then any other file it lists, each once. */
export function reportFiles(result) {
  const rows = [];
  const seen = new Set();
  const add = (path, note = '') => {
    const p = text(path).replace(/^`([^`]+)`$/, '$1');   // only a path wrapped whole in backticks
    if (!p || NONE.test(p) || seen.has(p)) return;
    seen.add(p);
    rows.push({ path: p, note: text(note) });
  };
  for (const c of Array.isArray(result?.changes) ? result.changes : []) {
    if (typeof c === 'string') add(c);
    else if (c && typeof c === 'object') add(c.path || c.file, c.note || c.summary || c.description);
  }
  for (const f of Array.isArray(result?.files) ? result.files : []) add(typeof f === 'string' ? f : f?.path);
  return rows;
}

/** The follow-ups a result lists, without "none". */
export function reportFollowUps(result) {
  const list = Array.isArray(result?.follow_ups) ? result.follow_ups : [];
  return list.map(f => (typeof f === 'string' ? f : text(f?.text || f?.title))).map(text).filter(f => f && !NONE.test(f));
}

/** Media the dispatcher collected for the run: only its own media route is ever used as an address. */
export function reportMedia(result) {
  const list = Array.isArray(result?.media) ? result.media : [];
  return list.filter(m => m && typeof m.url === 'string' && /^\/api\/assistant\/runs\/[^/?#]+\/media\/\d+$/.test(m.url))
    .map(m => ({ url: m.url, name: baseName(text(m.path)) || m.url.split('/').at(-1),
      image: m.kind === 'image' || /^image\//.test(m.mime || '') }));
}

const date = v => (typeof v === 'number' ? new Date(v).toISOString() : text(v) || null);

/**
 * Everything the report dialog shows, from the row (`task`) and the worker read again just now (`current`).
 */
export function reportModel(task, current = task) {
  const runs = current?.run ? [current.run] : current?.finals || [];
  const run = current?.run || null;
  const completed = run?.finishedAt || run?.turns?.at?.(-1)?.endedAt || current?.team?.settledAt
    || (current?.finals && task.at !== task.createdAt ? task.at : null);
  const sections = runs.map(r => {
    const result = resultOf(r);
    const summary = text(result?.summary) || text(r.summary);
    return {
      title: task.team ? text(r.title) || r.runId : '',
      error: text(r.error),
      reason: reasonKey(r.stopReason || r.completionReason),
      blocks: proseBlocks(summary),
      question: text(result?.question),
      files: reportFiles(result),
      followUps: reportFollowUps(result),
      media: reportMedia(result),
      json: result?.json ?? null,
      empty: !summary && !text(r.error),
    };
  });
  return {
    outcome: outcomeOf(task, run),
    at: date(completed),
    reason: run ? reasonKey(run.stopReason || run.completionReason) : null,
    provider: text(run?.provider),
    model: text(run?.model),
    project: text(task.project || run?.cwd || current?.team?.project),
    workers: task.team ? (task.workers || runs.length) : 0,
    receipt: !!run && !resultOf(run) && run.state === 'completed',
    sections,
  };
}

// Workers write light markdown: `code` and **bold** are read as such, everything else stays text (escaped).
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/;
/** A line of report text with its `code` and **bold** spans as markup; never any other HTML. */
export function inlineHTML(value) {
  const parts = String(value ?? '').split(INLINE).filter(p => p !== '');
  return html`${parts.map(p => (p.length > 2 && p[0] === '`' && p.at(-1) === '`' ? html`<code>${p.slice(1, -1)}</code>`
    : p.length > 4 && p.startsWith('**') && p.endsWith('**') ? html`<strong>${p.slice(2, -2)}</strong>` : p))}`;
}

/** A file path (has a folder or an extension), as opposed to a note a worker put in its changes ("SynaBun memory …"). */
export const isPath = p => !/\s/.test(p.trim()) && (/[\\/]/.test(p) || /\.[a-z0-9]{1,8}$/i.test(p));

/**
 * The status under the title: the outcome chip and why it ended, then the facts (when, who, where) on a quieter line.
 * `say(key, params)` gives a Work string (`agentsStudio.work.<key>`); `provider(id)` the provider's name.
 */
export function reportMetaHTML(model, { say, locale, provider = id => id, now = Date.now() }) {
  const facts = [];
  if (model.at) {
    const ago = relativeTime(model.at, locale, now);
    if (ago) facts.push(html`<time datetime="${model.at}" title="${fullTime(model.at, locale)}">${ago}</time>`);
  }
  const who = [model.provider && provider(model.provider), model.model].filter(Boolean).join(' · ');
  if (who) facts.push(html`<span class="ax-report-who">${who}</span>`);
  if (model.workers) facts.push(html`<span>${say('teamOf', { count: model.workers })}</span>`);
  if (model.project) facts.push(html`<span class="ax-report-project" title="${model.project}">${baseName(model.project) || model.project}</span>`);
  return html`<span class="ax-report-status"><span class="sx-label ax-outcome ax-outcome--${model.outcome}">${say(`outcome.${model.outcome}`)}</span>${model.reason ? html`<span class="ax-report-why">${say(model.reason)}</span>` : ''}</span>
    ${facts.length ? html`<span class="ax-report-facts">${facts.map((f, i) => html`${i ? html`<span class="ax-report-dot" aria-hidden="true">·</span>` : ''}${f}`)}</span>` : ''}`;
}

const blockHTML = b => (b.type === 'ul' ? html`<ul>${b.items.map(i => html`<li>${inlineHTML(i)}</li>`)}</ul>` : html`<p>${inlineHTML(b.text)}</p>`);
const FILES_SHOWN = 5;
const NEXT_SHOWN = 3;

function fileHTML(f) {
  if (!isPath(f.path)) return html`<li class="ax-report-file ax-report-file--note"><span>${inlineHTML(f.path)}${f.note ? html` — ${inlineHTML(f.note)}` : ''}</span></li>`;
  const cut = Math.max(f.path.lastIndexOf('/'), f.path.lastIndexOf('\\')) + 1;
  return html`<li class="ax-report-file"><code title="${f.path}">${cut ? html`<span class="ax-report-dir">${f.path.slice(0, cut)}</span>` : ''}${f.path.slice(cut)}</code>${f.note ? html`<span class="ax-report-file-note">${inlineHTML(f.note)}</span>` : ''}</li>`;
}

function sectionHTML(section, model, say, fallback) {
  const files = section.files.slice(0, 200);
  const [lead, ...rest] = section.blocks;
  const next = section.question || section.followUps.length;
  return html`<section class="ax-report-section">
    ${section.title ? html`<h4 class="ax-report-sub">${section.title}</h4>` : ''}
    ${section.reason && section.title ? html`<p class="ax-report-note">${say(section.reason)}</p>` : ''}
    ${section.error ? html`<p class="ax-report-error" role="note">${section.error}</p>` : ''}
    ${next ? html`<div class="ax-report-next ax-report-next--${model.outcome}">
      <h5 class="ax-report-h">${say('reportFollowUps')}</h5>
      ${section.question ? html`<p class="ax-report-question"><strong>${say('reportQuestion')}</strong> ${inlineHTML(section.question)}</p>` : ''}
      ${section.followUps.length ? html`<ol class="ax-report-list">${section.followUps.slice(0, NEXT_SHOWN).map(f => html`<li>${inlineHTML(f)}</li>`)}</ol>` : ''}
      ${section.followUps.length > NEXT_SHOWN ? html`<details class="ax-report-more"><summary>${say('reportShowMore', { count: section.followUps.length - NEXT_SHOWN })}</summary>
        <ol class="ax-report-list" start="${NEXT_SHOWN + 1}">${section.followUps.slice(NEXT_SHOWN).map(f => html`<li>${inlineHTML(f)}</li>`)}</ol></details>` : ''}
    </div>` : ''}
    ${lead ? html`<div class="ax-report-prose">
      <h5 class="ax-report-h">${say('reportSummary')}</h5>
      ${blockHTML(lead)}
      ${rest.length ? html`<details class="ax-report-more"><summary>${say('reportReadMore')}</summary>${rest.map(blockHTML)}</details>` : ''}
    </div>` : section.empty ? html`<p class="ax-report-note">${model.receipt ? say('receipt') : fallback}</p>` : ''}
    ${files.length ? html`<div class="ax-report-block">
      <h5 class="ax-report-h">${say('reportFiles')} <small>${section.files.length}</small></h5>
      <ul class="ax-report-files">${files.slice(0, FILES_SHOWN).map(fileHTML)}</ul>
      ${files.length > FILES_SHOWN ? html`<details class="ax-report-more"><summary>${say('reportShowMore', { count: files.length - FILES_SHOWN })}</summary>
        <ul class="ax-report-files">${files.slice(FILES_SHOWN).map(fileHTML)}</ul></details>` : ''}
      ${section.files.length > files.length ? html`<p class="ax-report-note">${say('reportMoreFiles', { count: section.files.length - files.length })}</p>` : ''}
    </div>` : ''}
    ${section.media.length ? html`<div class="ax-report-block"><h5 class="ax-report-h">${say('reportMedia')}</h5>
      <ul class="ax-report-media">${section.media.map((m, i) => html`<li><a href="${m.url}" target="_blank" rel="noopener" tabindex="0" title="${m.name}">${m.image
        ? html`<img src="${m.url}" alt="${say('reportMediaAlt', { n: i + 1 })}" loading="lazy" decoding="async">` : html`<span>${m.name}</span>`}</a></li>`)}</ul></div>` : ''}
    ${section.json != null ? detailsHTML(section.json, say) : ''}
  </section>`;
}

function detailsHTML(json, say) {
  const { text: body, truncated } = compactJson(json);
  return html`<details class="ax-report-details"><summary tabindex="0">${say('reportDetails')}</summary>
    <pre class="ax-report-json" tabindex="0" aria-label="${say('reportDetails')}">${body}</pre>
    ${truncated ? html`<p class="ax-report-note">${say('reportTruncated')}</p>` : ''}</details>`;
}

/** The body: one section per worker (a team's report shows each member's). `fallback` is the row's own sentence. */
export function reportBodyHTML(model, { say, fallback = '' }) {
  if (!model.sections.length) return html`<p class="ax-report-note">${fallback}</p>`;
  return html`${model.workers && fallback ? html`<p class="ax-report-lead">${fallback}</p>` : ''}${model.sections.map(s => sectionHTML(s, model, say, fallback))}`;
}
