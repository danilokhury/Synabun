import { attr, html, ICONS, setHTML } from '../../skills/studio/sx-dom.js';
import { AX_ICONS } from './ax-icons.js';
import { dropdown, timeTag } from './ax-ui.js';
import { wireDropdowns } from '../../cc-dropdown.js';
import { acknowledgeFailures, cleanupDialog, updateMarks } from './ax-inbox-actions.js';
import { durationText } from './ax-runs.js';
import { baseName } from './ax-library.js';
import { buildWork, markKey, resultOf, validRequest, WORK_COPY } from './ax-work.js';
import { answerBody, answerHTML, editAnswer, newAnswer, permissionChoice } from './ax-work-answer.js';
import { reportBodyHTML, reportMetaHTML, reportModel } from './ax-report.js';

const prefix = 'agentsStudio.work.';
export const workPlace = view => ['inbox', 'running', 'history'].includes(view.place);
let expiryTimer = 0;
let life = null;
let refreshTimer = 0;
const invalidTeams = new Set();

function words(t, name, params = {}) {
  const key = name.startsWith(prefix) ? name : prefix + name;
  const translated = t(key, params);
  if (translated && translated !== key) return translated;
  return WORK_COPY[key].replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '');
}

export function newWorkState() {
  return { model: null, filter: 'all', query: '', days: '', agent: '', project: '', folds: new Set(),
    inbox: null, inboxError: false, undo: [], feedback: '', saving: false, teams: null, runs: null, details: new Map(), missingDetails: false,
    loading: false, seq: 0, offline: false, drafts: new Map(), expanded: null, consumed: new Set(),
    notice: '', returnTo: null, scrollTop: 0 };
}

export function workNeedsYou(st) { return st.model?.counts.inbox ?? 0; }

export function leaveWork() { life?.abort(); life = null; }

export function stopWork() {
  leaveWork();
  clearTimeout(expiryTimer);
  clearTimeout(refreshTimer);
  refreshTimer = 0;
  invalidTeams.clear();
}

function tell(ctx, st, key) {
  st.feedback = '';
  st.notice = key;
  if (workPlace(ctx.view)) ctx.announce?.(words(ctx.t, key));
}

function draw(ctx) { ctx.render({ keepFocus: true }); }
// Markup made by the Studio's escaping `html` as an element of the page (none outside a browser).
function nodeOf(tag, className, markup) {
  const doc = globalThis.document;
  if (!doc) return null;
  const el = doc.createElement(tag);
  el.className = className;
  setHTML(el, markup);
  return el;
}
const taskList = model => model?.groups.flatMap(g => g.tasks) || [];
const requestOf = task => task?.question?.pending.requestId;

function reconcileAnswers(ctx, st, runs) {
  const byId = new Map(runs.map(r => [r.runId, r]));
  for (const [id, draft] of st.drafts) {
    const run = byId.get(draft.runId);
    if (draft.busy || (!run && runs.length >= 500) || run?.pending?.some(p => p.requestId === id && validRequest(p, Date.now()))) continue;
    if (st.expanded === id) { st.expanded = null; tell(ctx, st, 'stale'); }
    st.drafts.delete(id);
  }
  const pending = new Set(runs.flatMap(r => (r.pending || []).map(p => p.requestId)));
  for (const id of st.consumed) if (!pending.has(id)) st.consumed.delete(id);
}

function visibleRuns(st, runs) {
  if (!runs || !st.consumed.size) return runs;
  return runs.map(run => ({ ...run, pending: run.pending?.filter(p => !st.consumed.has(p.requestId)) }));
}

// Keep both team and off-roster worker reads bounded. Stop taking work when the window closes.
async function readLimited(queue, isCurrent, read) {
  let i = 0;
  async function lane() {
    while (i < queue.length && isCurrent()) await read(queue[i++]);
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, lane));
}

// Status/detail reads inspect Git. Skip settled records that need no lookup;
// a burst of worker changes reuses other teams' details.
async function readDetails(ctx, rows, cached, changed, isCurrent) {
  const details = new Map();
  const queue = [];
  for (const row of rows) {
    if (['landed', 'merged', 'discarded', 'cancelled'].includes(row.status) && row.removable) continue;
    if (row.slices > 0 && Array.isArray(row.reportSlices) && row.reportSlices.length === row.slices) {
      details.set(row.id, { status: row.status, plan: { readOnly: true }, slices: row.reportSlices });
      continue;
    }
    const saved = cached.get(row.id);
    if (changed && !changed.has(row.id) && saved?.status === row.status) details.set(row.id, saved);
    else queue.push(row);
  }
  let missing = false;
  await readLimited(queue, isCurrent, async row => {
    try {
      const { team } = await ctx.api.team(row.id);
      if (team) details.set(row.id, team);
      else missing = true;
    } catch { missing = true; }
  });
  return { details, missing };
}

export async function loadWork(ctx, st, { changedTeams = null } = {}) {
  const seq = ++st.seq;
  const gen = ctx.gen();
  const current = () => st.seq === seq && ctx.alive(gen);
  st.loading = true;
  try {
    const reuseTeams = changedTeams?.size === 0 && st.teams && !st.offline && !st.missingDetails;
    const supported = !!ctx.caps?.has('inbox-state');
    const stateRead = supported ? ctx.api.inboxState().catch(() => null) : null;
    let teamRead, runRead;
    if (reuseTeams) {
      [runRead] = await Promise.allSettled([ctx.api.workRuns(supported)]);
      if (!current()) return;
      // A worker event has no new team projection. If the worker read failed,
      // probe the other source to distinguish partial coverage from disconnection.
      if (runRead.status === 'fulfilled') teamRead = { value: { available: true, teams: st.teams } };
      else [teamRead] = await Promise.allSettled([ctx.api.teams({ work: true })]);
    } else {
      [teamRead, runRead] = await Promise.allSettled([ctx.api.teams({ work: true }), ctx.api.workRuns(supported)]);
    }
    if (!current()) return;
    const teams = teamRead.value?.available && Array.isArray(teamRead.value.teams) ? teamRead.value.teams : null;
    const runs = Array.isArray(runRead.value?.runs) ? runRead.value.runs : null;
    const networkFailure = read => read.status === 'rejected' && !read.reason?.status;
    const offline = globalThis.navigator?.onLine === false || [teamRead, runRead].every(networkFailure);
    const previous = st.model;
    const state = await stateRead;
    const { details, missing } = teams ? await readDetails(ctx, teams, st.details, changedTeams, current) : { details: new Map(), missing: false };
    if (!current()) return;
    // A slice may be outside the roster or have lost its team pin.
    const ids = new Set(runs?.map(r => r.runId));
    const unseen = [...details.values()].filter(d => d.status === 'completed' || d.plan?.readOnly || ['running','needs_attention','ready'].includes(d.status)).flatMap(d => Array.isArray(d.slices) ? d.slices : [])
      .map(p => p.runId).filter(id => id && !ids.has(id));
    const workerIds = [...new Set(unseen)];
    const workers = new Map();
    await readLimited(workerIds, current, async id => {
      try {
        const { run } = await ctx.api.worker(id);
        if (run?.runId === id && !run.removed) workers.set(id, run);
      } catch { /* missing below */ }
    });
    if (!current()) return;
    for (const id of workerIds) if (workers.has(id)) runs?.push(workers.get(id));
    const missingWorkers = workers.size !== workerIds.length;
    if (missingWorkers) {
      // A scheduler brief lacks the final structured result, turn and files.
      // Never infer a clean or failed review when its direct read failed.
      const found = new Set(runs?.map(r => r.runId));
      for (const [id, detail] of details) {
        if (!Array.isArray(detail.slices)) continue;
        details.set(id, { ...detail, slices: detail.slices.map(p => p.runId && !found.has(p.runId) && p.run && !p.run.pending?.length
          ? { ...p, run:null } : p) });
      }
    }
    if (runs) reconcileAnswers(ctx, st, runs);
    if (teams) { st.teams = teams; st.details = details; }
    if (runs) { st.runs = runs; st.capped = runRead.value.capped; }
    st.offline = offline;
    st.missingDetails = missing || missingWorkers;
    st.missing = [...(!teams ? ['teams'] : []), ...(!runs ? ['runs'] : [])];
    st.inboxError = supported && !state;
    st.legacy = !supported && !!ctx.caps;
    if (state) st.inbox = state;
    projectWork(ctx, st);
    if (previous && workPlace(ctx.view) && previous.counts.inbox !== st.model.counts.inbox) {
      ctx.announce?.(words(ctx.t, 'inbox') + ' · ' + st.model.counts.inbox);
    }
    clearTimeout(expiryTimer);
    const expiry = Math.min(...(st.runs || []).flatMap(r => (r.pending || []).map(p =>
      Number(p.expiresAt) || Date.parse(p.expiresAt)).filter(n => n > Date.now())));
    if (Number.isFinite(expiry)) expiryTimer = setTimeout(() => onWorkChanged(ctx, st), Math.min(2147483647, expiry - Date.now() + 1));
  } finally {
    if (st.seq === seq) st.loading = false;
  }
}

export function projectWork(ctx, st) {
  // Dispatcher projects are names, team and definition scopes are paths.
  // Resolve a registered path when possible, without merging same-name projects.
  const projectOf = row => {
    const path = row.cwd || row.scope?.path || row.project;
    const known = ctx.info?.projects?.find(p => path === p.path || path?.startsWith(p.path + '/'));
    return known?.path || row.project || path;
  };
  const all = [...(st.teams || []), ...(st.runs || []).filter(r => !r.team && !r.teamId), ...(ctx.agents || []).filter(a => a.draft?.status === 'in_review')];
  st.projects = [...new Set(all.map(projectOf).filter(Boolean))];
  const runs = visibleRuns(st, st.runs);
  const scoped = row => !st.project || projectOf(row) === st.project;
  const teams = st.teams?.filter(scoped);
  const ids = new Set(teams?.map(t => t.id));
  const agents = ctx.caps && !ctx.caps.has('reviews') ? [] : ctx.agents?.filter(scoped);
  st.model = buildWork({ teams, teamDetails: st.details, agents, capped: st.capped,
    runs: runs?.filter(r => !st.project || (r.team?.teamId || r.teamId ? ids.has(r.team?.teamId || r.teamId) : scoped(r))),
    inbox: st.inbox || (st.legacy || st.inboxError ? { cutover: Infinity } : null) });
  const visible = taskList(st.model);
  const names = new Set(visible.map(t => projectOf(t.team || t.run || t.agent)).filter(Boolean));
  st.scope = names.size === 1 ? baseName([...names][0]) : '';
  const previous = new Map();
  for (const task of visible) {
    const project = projectOf(task.team || task.run || task.agent);
    task.qualifier = !st.scope && !st.project && project && previous.get(task.group) !== project ? baseName(project) : '';
    previous.set(task.group, project);
  }
  st.model.coverage.missing = [...(st.missing || []), ...(ctx.loadError ? ['agents'] : []), ...(st.inboxError ? ['inbox'] : [])];
}

export function onWorkChanged(ctx, st, event = {}) {
  if (event.teamId) invalidTeams.add(event.teamId);
  else if (event.type === 'assistant:team-changed') invalidTeams.add('*');
  if (refreshTimer) return;
  const gen = ctx.gen();
  const refresh = async () => {
    if (!ctx.alive(gen)) { refreshTimer = 0; return; }
    if (st.loading) { refreshTimer = setTimeout(refresh, 250); return; }
    refreshTimer = 0;
    const changedTeams = invalidTeams.has('*') ? null : new Set(invalidTeams);
    invalidTeams.clear();
    await loadWork(ctx, st, { changedTeams });
    if (ctx.alive(gen)) {
      if (workPlace(ctx.view) || ctx.view.place === 'library' || ctx.view.place === 'teams' && !ctx.view.teamId) draw(ctx);
      else ctx.refreshWorkBadge?.();
    }
  };
  refreshTimer = setTimeout(refresh, 250);
}

export function stylesheet(doc) {
  if (doc.getElementById('ax-work-style')) return;
  const link = doc.createElement('link');
  link.id = 'ax-work-style';
  link.rel = 'stylesheet';
  link.href = new URL('./ax-work.css', import.meta.url).href;
  doc.head.append(link);
}

const groupTitles = { waiting: 'waitGroup', recovery: 'recoveryGroup', unconfirmed: 'unconfirmedGroup',
  failures: 'failuresGroup', ready: 'readyGroup', cleanup: 'cleanupGroup', reports: 'reportsGroup',
  teams: 'teams', individual: 'individual', history: 'results' };
const canWrite = st => st.inbox && !st.inboxError && !st.offline;
const asIso = at => typeof at === 'number' ? new Date(at).toISOString() : at;
const titleOf = (task, say) => task.title || say('untitled');
const muted = (act, label, disabled = false) => html`<button type="button" id="ax-${act}" class="sx-btn sx-btn--ghost" data-act="${act}"${attr('disabled', disabled)}>${label}</button>`;

function rowHTML(task, st, say, ctx) {
  const qid = requestOf(task);
  const expanded = !!qid && st.expanded === qid;
  const title = titleOf(task, say);
  const g = task.group;
  const report = g === 'reports';
  const icon = { waiting: task.control?.kind === 'question' ? ICONS.info : ICONS.lock,
    ready: task.agent ? AX_ICONS.mark : AX_ICONS.branch, recovery: ICONS.warn, failures: ICONS.err,
    unconfirmed: ICONS.file, history: ICONS.history, cleanup: AX_ICONS.branch, running: task.team ? AX_ICONS.teams : AX_ICONS.runs }[g];
  const reason = say(task.reason.key, task.reason.params);
  const worker = task.worker || task.run;
  const slice = task.team && task.worker && task.team.slices?.find?.(p => p.runId === task.worker.runId);
  const qualifier = task.qualifier;
  let info = reason;
  if (g === 'waiting') info = [slice?.title || worker?.agentPin?.name || worker?.provider, task.subject || task.control?.toolName || reason].filter(Boolean).join(' · ');
  if (g === 'failures') info = '';
  if (g === 'unconfirmed' || report) info = '';
  if (g === 'running' && worker) info = [worker.agentPin?.name || worker.provider, worker.turns?.at?.(-1)?.label || reason].filter(Boolean).join(' · ');
  if (g === 'history' && task.run) info = ctx.t('agentsStudio.runs.state.' + task.run.state) || reason;
  if (task.team?.removal?.blocker) info = task.team.removal.blocker;
  const label = say(task.primary.key, task.reason.params);
  const unavailable = st.offline || (st.saving && !!task.mark) || (st.missing?.includes('runs') && !!worker);
  return html`<li class="ax-work-item" data-task="${task.id}">
    <div class="ax-work-grid">
      <span class="ax-glyph" aria-hidden="true">${icon || ''}</span>
      <div class="ax-copy"><strong id="ax-work-title-${task.id}">${title}</strong>
      ${info || qualifier ? html`<span class="ax-work-reason" title="${task.project}">${[qualifier, info].filter(Boolean).join(' · ')}</span>` : ''}</div>
      ${report || g === 'history' ? timeTag(asIso(task.at), ctx.locale) : g === 'running' ? durationText(worker?.elapsedMs) : ''}
      <div class="ax-controls">
        <button type="button" class="sx-btn" id="ax-work-action-${task.id}" data-act="${task.primary.action}"${attr('disabled', unavailable)}
          aria-label="${label} · ${title}"${attr('aria-expanded', qid ? String(expanded) : null)}>${label}</button>
        ${report && canWrite(st) ? html`<button type="button" class="sx-btn sx-btn--ghost" id="ax-seen-${task.id}" data-act="seen" aria-label="${say('seen')} · ${title}"${attr('disabled', st.saving)}>${ICONS.ok}${say('seen')}</button>` : ''}
      </div>
    </div>${expanded ? answerHTML(st.drafts.get(qid), say, unavailable) : ''}
  </li>`;
}

function groupHTML(id, tasks, st, say, ctx) {
  if (!tasks.length) return '';
  const reports = id === 'reports';
  const limit = reports ? (st.filter === 'reports' || !st.model.counts.actions ? 6 : 2)
    : id === 'history' ? 30 : ['waiting', 'individual', 'teams', 'ready'].includes(id) ? 10 : 3;
  const candidates = tasks.filter(t => t.candidate);
  const bundle = candidates.length > 1;
  const expanded = st.folds.has(id);
  const rows = bundle ? tasks.filter(t => !t.candidate) : tasks;
  const count = candidates.reduce((n, task) => n + task.candidate.count, 0);
  const renderRow = task => rowHTML(task, st, say, ctx);
  const more = rows.length - limit;
  const bulk = reports && canWrite(st) ? muted('allSeen', say('allSeen'), st.saving)
    : id === 'failures' && canWrite(st) ? muted('ackAll', say('ackAll'), st.saving) : '';
  return html`<section class="ax-work-group" id="ax-work-${id}" aria-labelledby="ax-work-h-${id}">
    <header><h4 id="ax-work-h-${id}" tabindex="-1">${say(groupTitles[id])} <small>${tasks.length}</small></h4>${bulk}</header>
    <ul>${(expanded ? rows : rows.slice(0, limit)).map(renderRow)}
    ${bundle ? html`<li class="ax-work-grid">
      <span class="ax-glyph">${AX_ICONS.branch}</span>
      <div class="ax-copy"><button type="button" id="ax-landed-fold" class="sx-link" data-act="fold" data-group="landed" aria-expanded="${String(st.folds.has('landed'))}">${say('landedCount',{count:candidates.length})}${ICONS.chevron}</button>
      <span>${say('treeCount',{count})}</span></div>
      <button type="button" class="sx-btn" data-act="cleanAll"${attr('disabled',st.offline || st.cleaning)}>${say('cleanAll')}</button>
    </li>${st.folds.has('landed') ? candidates.map(renderRow) : ''}` : ''}
    ${more > 0 ? html`<li class="ax-fold"><button type="button" id="ax-fold-${id}" data-act="fold" data-group="${id}" class="sx-btn sx-btn--ghost" aria-expanded="${String(expanded)}">${ICONS.chevron}${say(expanded ? 'less' : 'more', { count: more })}</button></li>` : ''}</ul>
  </section>`;
}

export function historyMatches(tasks, { query, days, agent }, now = Date.now()) {
  const needle = query.trim().toLowerCase();
  return tasks.filter(t => {
    const run = t.run;
    if (agent && agent !== run?.agentRef) return false;
    if (days && (Date.parse(asIso(t.at)) || 0) < now - days * 86400000) return false;
    return [t.title, t.project, run?.state, run?.error, run?.agentRef, t.team?.status, t.outcome,
      ...[run, ...t.finals || []].map(r => JSON.stringify(resultOf(r)))].join(' ').toLowerCase().includes(needle);
  });
}

function bodyHTML(ctx, st, say) {
  const { model, offline } = st;
  if (!model) return html`<p role="status">${say('loading')}</p>`;
  const { missing, runsCapped } = model.coverage;
  const partial = offline || missing.length || runsCapped || st.missingDetails;
  const { buckets: b, counts } = model;
  const place = ctx.view.place;
  const history = place === 'history';
  const group = (id, rows = b[id]) => groupHTML(id, rows, st, say, ctx);
  const picker = (id, label, options, current) => dropdown(id, options.map(([value, label]) => ({ value, label, selected: value === current })), { label: say(label) });
  const blank = (heading, help, act, label) => html`<div class="sx-empty">${ICONS.ok}<h4 class="sx-empty-title">${say(heading)}</h4>
    ${help ? html`<p>${say(help)}</p>` : ''}${act ? muted(act, say(label)) : ''}</div>`;
  const project = st.projects?.length > 1 || st.project ? picker('ax-project', 'allProjects', [['', say('allProjects')],
    ...[...new Set([...st.projects, st.project].filter(Boolean))].map(p => [p, baseName(p)])], st.project) : '';
  let body = '', controls = '';
  if (history) {
    const agents = [...new Set(b.history.map(t => t.run?.agentRef).filter(Boolean))];
    const rows = historyMatches(b.history, st);
    controls = html`<div class="ax-controls"><span class="sx-search">${ICONS.search}<input type="search" id="ax-history-search" placeholder="${say('search')}" aria-label="${say('search')}" value="${st.query}" data-autofocus></span>
      ${picker('ax-days','anyTime',[['',say('anyTime')],['7',say('week')],['30',say('month')]],st.days)}
      ${agents.length || st.agent ? picker('ax-agent','allAgents',[['',say('allAgents')],...agents.map(a => [a,a])],st.agent) : ''}</div>`;
    body = rows.length ? group('history', rows) : st.query || st.agent || st.days || st.project ? blank('noMatch', '', 'clear', 'clear')
      : partial ? '' : blank('emptyHistory','historyHelp');
  } else if (place === 'running') {
    body = html`${b.waiting.length ? html`<p>${say('backlog', { count: b.waiting.length })}</p>` : ''}
      ${group('teams', b.running.filter(t => t.team))}${group('individual', b.running.filter(t => t.run))}
      ${!b.running.length && !partial ? blank('emptyRunning','runningHelp','agents','browseAgents') : ''}`;
  } else {
    if (counts.inbox) controls = html`<div class="sx-seg" role="group" aria-label="${say('filter')}">
      ${['all', 'actions', 'reports'].map(f => html`<button type="button" id="ax-filter-${f}" data-act="filter" data-filter="${f}" aria-pressed="${String(st.filter === f)}">${say(f)} <small>${f === 'all' ? counts.inbox : counts[f]}</small></button>`)}
    </div>`;
    const visible = model.groups.filter(g => !['running','history'].includes(g.id) && g.tasks.length
      && (st.filter === 'all' || (st.filter === 'reports') === (g.id === 'reports')));
    body = visible.length ? visible.map(g => group(g.id)) : counts.inbox
      ? blank(st.filter === 'actions' ? 'noActions' : 'noReports', 'otherItems','all','showAll')
      : partial ? '' : blank('empty','emptyHelp','history','searchHistory');
  }
  return html`<header class="ax-pagehead"><h3 id="ax-work-heading" tabindex="-1">${say(place)}</h3>
    ${history ? '' : controls}${project}
    <button type="button" class="sx-btn sx-btn--ghost" id="ax-work-refresh" data-act="refresh" aria-label="${say(offline ? 'retry' : 'refresh')}" title="${say('refresh')}">${ICONS.update}${offline ? say('retry') : ''}</button></header>
    ${history ? controls : ''}
    ${st.legacy && place === 'inbox' ? html`<p class="sx-note">${say('restart')}</p>` : ''}
    ${partial ? html`<p class="sx-warn-text" role="status">${offline ? say('offline') : missing.map(s => say('missing' + s[0].toUpperCase() + s.slice(1)) + ' ')}
      ${st.missingDetails ? say('missingDetails') : ''} ${runsCapped ? say('capped') : ''} ${say('limited')}</p>` : ''}
    ${st.feedback || st.notice ? html`<div class="ax-feedback" role="status">${st.feedback || say(st.notice)} ${st.undo.length ? muted('undo', say('undo'), st.saving || !canWrite(st)) : ''}</div>` : ''}
    ${body}`;
}

// Reading from Inbox, History, an explicit report link or a team uses the
// same success boundary. Merely entering a team does not open its report.
export function outcomeActions(ctx, st) {
  const gen = ctx.gen();
  const say = (key, params) => words(ctx.t, key, params);
  const redraw = () => {
    if (!ctx.alive(gen)) return;
    if (workPlace(ctx.view) || ctx.view.place === 'teams') draw(ctx);
    else if (st.feedback) ctx.toast?.(st.feedback);
  };
  const reload = async () => { await loadWork(ctx, st); redraw(); };
  const save = async (action, items) => {
    if (!items.length || st.saving || !canWrite(st) || !ctx.alive(gen)) return;
    st.saving = true;
    try {
      const result = await updateMarks(ctx.api, action, items);
      if (!ctx.alive(gen)) return;
      if (result.state) {
        st.inbox = result.state;
        if (result.applied.length) st.undo = action === 'undo' ? [] : result.applied;
        projectWork(ctx, st);
      }
      st.feedback = (result.state ? say('updated', { count: result.applied.length, stale: result.stale.length, failed: result.failed.length })
        : say('retryUpdate')) + (result.failed.length ? ' · ' + result.failed.join(', ') : '');
      ctx.announce?.(st.feedback);
      if (result.stale.length || result.failed.length || st.loading) await loadWork(ctx, st);
    } finally {
      st.saving = false;
      redraw();
      if (ctx.alive(gen)) ctx.refreshWorkBadge?.();
    }
  };

  const outcome = async task => {
    if (st.offline || st.saving || st.reading) return;
    const source = ctx.view;
    // Read the exact worker again before displaying a report. An out-of-date
    // row or a failed read is never a receipt.
    let current = task;
    if (task.run) {
      st.reading = task.id;
      try {
        const { run } = await ctx.api.worker(task.run.runId);
        current = taskList(buildWork({ runs: [run], teams: [] })).find(t => t.id === task.id);
        if (!current || run.removed || (task.mark && (!current.mark || markKey(task.mark) !== markKey(current.mark)))) throw new Error();
      } catch {
        if (ctx.alive(gen) && ctx.view === source) {
          st.feedback = say('reportFailed');
          await reload();
        }
        return;
      } finally { st.reading = null; }
    }
    if (!ctx.alive(gen) || ctx.view !== source) return;
    // The report (ax-report.js): a meta line under the title, the summary as prose, files, follow-ups, media, and
    // the raw JSON folded under Details. Opening an unread report marks that version seen once the dialog is drawn
    // (SPEC → Reports), with Undo in the feedback bar; a failed read above never gets here. Failures and partials
    // are not reports: they keep their explicit Acknowledge.
    const report = reportModel(task, current);
    const fallback = say(task.reason.key, task.reason.params);
    const provider = id => { const key = `agentsStudio.provider.${id}`; const said = ctx.t(key); return said && said !== key ? said : id; };
    const meta = nodeOf('p', 'ax-report-meta', reportMetaHTML(report, { say, locale: ctx.locale, provider }));
    const body = nodeOf('div', 'ax-report-body', reportBodyHTML(report, { say, fallback }));
    const canAck = canWrite(st) && task.group !== 'history' && ['failure', 'partial'].includes(task.outcome);
    const canSeen = canWrite(st) && task.group === 'reports' && !!task.mark;
    // Where the keyboard goes when marking the report takes its row out of the list while the dialog is open.
    const row = globalThis.document?.getElementById('ax-work-action-' + task.id)?.closest?.('[data-task]');
    const neighbour = row?.nextElementSibling?.dataset?.task || row?.previousElementSibling?.dataset?.task;
    let marked = false;
    const result = await ctx.ask({ title: titleOf(task, say), className: 'ax-report', extra: body, wide: true,
      focus: canAck ? 'ack' : 'close', report,
      buttons: [{ id: 'close', label: say('close') }, ...(task.team && ctx.view.teamId === task.team.id ? [] : [{ id: 'open', label: say(task.team ? 'viewTeam' : 'log') }]),
        ...(canAck ? [{ id: 'ack', label: say('ack'), kind: 'primary' }] : [])],
      onOpen: ui => {
        if (canSeen && !marked) { marked = true; void save('seen', [task.mark]); }
        if (!ui?.body) return;
        if (meta) ui.body.before(meta);
        ui.body.tabIndex = 0;   // a long report scrolls from the keyboard too
      },
    });
    if (!ctx.alive(gen)) return;
    // The dialog gives the keyboard back to the button that opened it; if a refresh redrew the row meanwhile,
    // to the row's action now, and once the row has left the list (marked seen), to its neighbour or the heading.
    const doc = globalThis.document;
    if (doc && (!doc.activeElement || doc.activeElement === doc.body)) {
      (doc.getElementById('ax-work-action-' + task.id) || (neighbour && doc.getElementById('ax-work-action-' + neighbour))
        || doc.getElementById('ax-work-heading'))?.focus({ preventScroll: true });
    }
    if (result === 'open') ctx.go(task.open);
    if (result === 'ack' && canAck) await save(task.outcome === 'partial' ? 'partial' : 'acknowledge', [task.mark]);
  };

  return { save, outcome };
}

export function renderWork(main, ctx, st) {
  leaveWork();
  life = new AbortController();
  const { signal } = life;
  const doc = main.ownerDocument;
  stylesheet(doc);
  if (globalThis.navigator?.onLine === false) st.offline = true;
  const gen = ctx.gen();
  const redraw = () => { if (ctx.alive(gen) && workPlace(ctx.view)) draw(ctx); };
  const reload = async () => { await loadWork(ctx, st); redraw(); };
  const say = (key, params) => words(ctx.t, key, params);
  const latest = new Map(taskList(st.model).map(task => [task.id, task]));
  const focused = doc.activeElement?.closest('[data-task]');
  const focusId = focused && doc.activeElement.id;
  const next = focused?.nextElementSibling?.dataset?.task || focused?.previousElementSibling?.dataset?.task;
  setHTML(main, html`<section class="sx-place ax-place" aria-labelledby="ax-work-heading">
    <div class="sx-place-scroll ax-work-scroll" tabindex="0">${bodyHTML(ctx, st, say)}</div></section>`);
  const scroller = main.querySelector('.ax-work-scroll');
  if (main.querySelector('.cc-dropdown')) wireDropdowns(main, { signal });
  if (st.returnTo) {
    scroller.scrollTop = st.scrollTop;
    (doc.getElementById(st.returnTo) || doc.getElementById('ax-work-heading'))?.focus({ preventScroll: true });
    st.returnTo = null;
  } else if (focusId && !doc.getElementById(focusId)) {
    (doc.getElementById('ax-work-action-' + next) || doc.getElementById('ax-work-heading'))?.focus({ preventScroll: true });
  }
  if (!st.model && !st.loading) void reload();
  const draft = () => st.drafts.get(st.expanded);
  main.addEventListener('input', e => {
    if (e.target.id === 'ax-history-search') { st.query = e.target.value; redraw(); }
    else editAnswer(draft(), e.target);
  }, { signal });
  main.addEventListener('change', e => {
    const name = { 'ax-days': 'days', 'ax-project': 'project', 'ax-agent': 'agent' }[e.target.id];
    if (!name) return;
    st[name] = e.target.value;
    ctx.saveWork?.();
    projectWork(ctx, st);
    redraw();
  }, { signal });

  const { save, outcome } = outcomeActions(ctx, st);
  if (st.model && st.reportLink) {
    const id = st.reportLink;
    st.reportLink = null;
    const linked = latest.get(id);
    if (linked?.outcome === 'report') void outcome(linked);
    else ctx.toast?.(say('reportFailed'), 'error');
  }

  main.addEventListener('click', async e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    const { act, group, filter } = btn.dataset;
    if (act === 'refresh') { if (ctx.loadError) await ctx.reload?.({ quiet:true }); await reload(); return; }
    if (act === 'fold') { if (st.folds.has(group)) st.folds.delete(group); else st.folds.add(group); redraw(); return; }
    if (act === 'filter' || act === 'all') { st.filter = filter || 'all'; ctx.saveWork?.(); redraw(); return; }
    if (act === 'clear') { st.days = st.agent = st.project = st.query = ''; ctx.saveWork?.(); projectWork(ctx, st); redraw(); return; }
    if (act === 'agents' || act === 'history') return ctx.go({ type: 'place', place: act });
    if (st.offline || st.sending) return;
    const b = st.model.buckets;
    if (act === 'allSeen') return save('seen', b.reports.map(t => t.mark));
    if (act === 'undo') return save('undo', st.undo);
    if (act === 'ackAll') return save('acknowledge', await acknowledgeFailures(ctx, b.failures, say));
    if (act === 'cleanAll') return cleanupDialog(ctx, b.cleanup.flatMap(t => t.candidate ? [t.candidate] : []), say);
    const task = latest.get(btn.closest('[data-task]')?.dataset.task);
    if (!task) return;
    if (act === 'seen') return save('seen', [task.mark]);
    if (act === 'cleanWorktrees' && task.candidate) return cleanupDialog(ctx, [task.candidate], say);
    if (task.control && !validRequest(task.control, Date.now())) return reload();
    if (act === 'answer' && task.question) {
      const id = requestOf(task);
      if (!st.drafts.has(id)) st.drafts.set(id, newAnswer(task.question));
      if (!st.drafts.get(id).fields.length || st.drafts.get(id).problem === 'answerUnsupported') return ctx.go({ type: 'run', runId: task.worker.runId });
      st.expanded = st.expanded === id ? null : id;
      st.notice = st.feedback = '';
      redraw();
      if (st.expanded) main.querySelector('.ax-work-answer input')?.focus();
      return;
    }
    if (task.outcome || task.group === 'history' && task.run || task.finals) return outcome(task);
    if (act === 'approvePermission' && ctx.owner && !st.sending) {
      const choice = permissionChoice(task.worker, task.control);
      if (choice) {
        const answer = await ctx.ask({ title: titleOf(task, say), lines: choice.lines, className: 'ax-dlg', focus: 'cancel',
          buttons: [{ id:'cancel', label:say('cancel') }, { id:'open', label:say('openWorker') },
            { id:'deny', label:say('deny') }, { id:'allow', label:say('allow'), kind:'primary' }] });
        if (!ctx.alive(gen) || st.offline) return;
        if (answer === 'open') return ctx.go({ type:'run', runId:task.worker.runId });
        if (answer !== 'allow' && answer !== 'deny') return;
        const { requestId } = task.control;
        if (!taskList(st.model).some(t => t.worker?.runId === task.worker.runId && t.control?.requestId === requestId && validRequest(t.control, Date.now()))) {
          tell(ctx, st, 'stalePermission');
          return reload();
        }
        st.sending = requestId;
        try {
          const result = await ctx.api.answerWorkerQuestion(task.worker.runId, requestId, choice[answer]);
          if (!ctx.alive(gen)) return;
          st.consumed.add(requestId);
          tell(ctx, st, result.stale ? 'stalePermission' : 'answered');
        } catch { tell(ctx, st, 'answerFailed'); }
        finally { st.sending = null; if (ctx.alive(gen)) await reload(); }
        return;
      }
    }
    if (task.worker) return ctx.go({ type: 'run', runId: task.worker.runId });
    if (act === 'checkReports') {
      await reload();
      if (!ctx.alive(gen) || !workPlace(ctx.view)) return;
      const fresh = taskList(st.model).find(t => t.id === task.id);
      if (!fresh || fresh.group !== task.group) return;
    }
    st.returnTo = btn.id;
    st.scrollTop = scroller.scrollTop;
    ctx.go(task.open);
  }, { signal });
  main.addEventListener('submit', async e => {
    e.preventDefault();
    const d = draft();
    const task = d && taskList(st.model).find(t => requestOf(t) === d.requestId);
    if (task && !validRequest(task.question.pending, Date.now())) { await reload(); return; }
    if (!task || d.busy || st.offline || e.target.dataset.request !== d.requestId) return;
    const response = answerBody(d);
    if (!response) { d.problem = 'required'; redraw(); return; }
    d.busy = true;
    d.problem = '';
    redraw();
    try {
      const result = await ctx.api.answerWorkerQuestion(d.runId, d.requestId, response);
      if (!ctx.alive(gen)) return;
      st.consumed.add(d.requestId);
      st.drafts.delete(d.requestId);
      if (st.expanded === d.requestId) {
        st.expanded = null;
        st.returnTo = 'ax-work-action-' + task.id;
        st.scrollTop = scroller.scrollTop;
      }
      tell(ctx, st, result.stale ? 'stale' : 'sent');
      st.runs = (st.runs || []).map(r => result.run?.runId === r.runId ? result.run : r);
      st.seq++;
      st.loading = false;
      projectWork(ctx, st);
      redraw();
      await reload();
    } catch (error) {
      if (!ctx.alive(gen)) return;
      d.problem = [404, 405, 501].includes(error.status) ? 'answerUnsupported' : 'answerFailed';
      ctx.announce?.(say(d.problem));
      if (!error.status) await reload();
    } finally {
      d.busy = false;
      redraw();
    }
  }, { signal });
  doc.defaultView?.addEventListener('offline', () => { st.offline = true; redraw(); }, { signal });
  doc.defaultView?.addEventListener('online', reload, { signal });
}
