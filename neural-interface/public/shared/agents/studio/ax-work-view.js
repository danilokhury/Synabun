import { attr, html, ICONS, setHTML } from '../../skills/studio/sx-dom.js';
import { baseName } from './ax-library.js';
import { buildWork, WORK_COPY } from './ax-work.js';
import { answerBody, answerHTML, editAnswer, newAnswer } from './ax-work-answer.js';

const prefix = 'agentsStudio.work.';
const groupKeys = { 'needs-you': 'needsYou', active: 'active', 'in-review': 'inReview', finished: 'finished' };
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
  return { model: null, displayed: null, teams: null, runs: null, details: new Map(), missingDetails: false,
    loading: false, seq: 0, offline: false, drafts: new Map(), expanded: null, consumed: new Set(),
    notice: '', returnTo: null, scrollTop: 0 };
}

export function workNeedsYou(st) { return st.model?.counts.needsYou ?? 0; }

export function leaveWork() { life?.abort(); life = null; }

export function stopWork() {
  leaveWork();
  clearTimeout(refreshTimer);
  refreshTimer = 0;
  invalidTeams.clear();
}

function tell(ctx, st, key) {
  st.notice = key;
  if (ctx.view.place === 'work') ctx.announce?.(words(ctx.t, key));
}

function draw(ctx) { ctx.render({ keepFocus: true }); }
const taskList = model => model?.groups.flatMap(g => g.tasks) || [];
const requestOf = task => task?.question?.pending.requestId;

function reconcileAnswers(ctx, st, runs) {
  const byId = new Map(runs.map(r => [r.runId, r]));
  for (const [id, draft] of st.drafts) {
    const run = byId.get(draft.runId);
    if (draft.busy || (!run && runs.length >= 500) || run?.pending?.some(p => p.requestId === id)) continue;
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

// Status/detail reads inspect git on the server. Only open teams get one;
// a burst of worker changes reuses other teams' details.
async function readDetails(ctx, rows, cached, changed, isCurrent) {
  const details = new Map();
  const queue = [];
  for (const row of rows) {
    if (!['running', 'needs_attention', 'ready'].includes(row.status)) continue;
    const saved = cached.get(row.id);
    if (changed && !changed.has(row.id) && saved?.status === row.status) details.set(row.id, saved);
    else queue.push(row);
  }
  let i = 0;
  let missing = false;
  async function lane() {
    while (i < queue.length && isCurrent()) {
      const row = queue[i++];
      try {
        const { team } = await ctx.api.team(row.id);
        if (team) details.set(row.id, team);
        else missing = true;
      } catch { missing = true; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, lane));
  return { details, missing };
}

export async function loadWork(ctx, st, { changedTeams = null } = {}) {
  const seq = ++st.seq;
  const gen = ctx.gen();
  const current = () => st.seq === seq && ctx.alive(gen);
  st.loading = true;
  try {
    const reuseTeams = changedTeams?.size === 0 && st.teams && !st.offline && !st.missingDetails;
    let teamRead, runRead;
    if (reuseTeams) {
      [runRead] = await Promise.allSettled([ctx.api.workRuns()]);
      if (!current()) return;
      // A worker event has no new team projection. If the worker read failed,
      // probe the other source to distinguish partial coverage from disconnection.
      if (runRead.status === 'fulfilled') teamRead = { value: { available: true, teams: st.teams } };
      else [teamRead] = await Promise.allSettled([ctx.api.teams()]);
    } else {
      [teamRead, runRead] = await Promise.allSettled([ctx.api.teams(), ctx.api.workRuns()]);
    }
    if (!current()) return;
    const teams = teamRead.value?.available && Array.isArray(teamRead.value.teams) ? teamRead.value.teams : null;
    const runs = Array.isArray(runRead.value?.runs) ? runRead.value.runs : null;
    const networkFailure = read => read.status === 'rejected' && !read.reason?.status;
    const offline = globalThis.navigator?.onLine === false || [teamRead, runRead].every(networkFailure);
    const previous = st.model;
    const previousNotice = st.notice;
    const { details, missing } = teams ? await readDetails(ctx, teams, st.details, changedTeams, current) : { details: new Map(), missing: false };
    if (!current()) return;
    if (runs) reconcileAnswers(ctx, st, runs);
    if (teams || !offline) { st.teams = teams; st.details = details; }
    if (runs || !offline) st.runs = runs;
    st.offline = offline;
    st.missingDetails = missing;
    st.model = buildWork({ teams: st.teams, teamDetails: st.details, runs: visibleRuns(st, st.runs), now: Date.now() });
    st.model.coverage.missing = [...(!teams ? ['teams'] : []), ...(!runs ? ['runs'] : [])];
    if (previous && ctx.view.place === 'work' && previousNotice === st.notice && !st.model.coverage.missing.length) {
      if (previous.counts.needsYou !== st.model.counts.needsYou) {
        ctx.announce?.(words(ctx.t, 'needsYou') + ' · ' + st.model.counts.needsYou);
      } else {
        const old = new Map(taskList(previous).map(t => [t.id, t.reason.key]));
        const changed = taskList(st.model).find(t => old.get(t.id) !== t.reason.key);
        if (changed) ctx.announce?.(words(ctx.t, changed.reason.key, changed.reason.params));
      }
    }
  } finally {
    if (st.seq === seq) st.loading = false;
  }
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
      if (ctx.view.place === 'work') draw(ctx);
      else ctx.refreshWorkBadge?.();
    }
  };
  refreshTimer = setTimeout(refresh, 250);
}

function rowHTML(task, st, say) {
  const disabled = attr('disabled', st.offline);
  const qid = requestOf(task);
  const expanded = !!qid && st.expanded === qid;
  const title = task.title || say('untitled');
  const workers = task.workers === 1 ? say('oneWorker') : task.workers ? say('teamOf', { count: task.workers }) : say('noWorkers');
  return html`<li class="ax-work-item" data-task="${task.id}" aria-labelledby="ax-work-title-${task.id}">
    <div class="ax-work-grid">
      <button type="button" class="sx-link ax-work-title" id="ax-work-title-${task.id}" data-act="open"${disabled}>${title}</button>
      <span class="ax-work-reason">${say(task.reason.key, task.reason.params)}</span>
      <span class="ax-work-who">${baseName(task.project) || say('noProject')}<small>${workers}</small></span>
      <button type="button" class="sx-btn sx-btn--sm" id="ax-work-action-${task.id}" data-act="${task.primary.action}"${disabled}
        ${attr('aria-expanded', qid ? String(expanded) : null)}>${say(task.primary.key, task.reason.params)}</button>
    </div>${expanded ? answerHTML(st.drafts.get(qid), say, st.offline) : ''}
  </li>`;
}

function bodyHTML(model, st, say) {
  if (!model) return html`<p role="status">${say('loading')}</p>`;
  const { missing, runsCapped } = model.coverage;
  const complete = !st.offline && !missing.length && !runsCapped && !st.missingDetails;
  const empty = complete && model.groups.slice(0, 3).every(g => !g.tasks.length);
  return html`${st.offline ? html`<p class="sx-note-warn" role="status">${say('offline')}</p>` : missing.map(s =>
    html`<p class="sx-note-warn" role="status">${say(s === 'teams' ? 'missingTeams' : 'missingRuns')}</p>`)}
    ${st.missingDetails ? html`<p role="status">${say('missingDetails')}</p>` : ''}
    ${runsCapped ? html`<p role="status">${say('capped')}</p>` : ''}
    ${empty ? html`<div class="sx-empty">${ICONS.ok}<h4 class="sx-empty-title">${say('empty')}</h4></div>` : ''}
    ${taskList(model).length ? html`<div class="ax-work-cols ax-work-grid" aria-hidden="true"><span>${say('task')}</span><span>${say('progress')}</span><span>${say('who')}</span></div>` : ''}
    ${model.groups.map(group => html`<section class="ax-work-group" id="ax-work-${group.id}" aria-labelledby="ax-work-h-${group.id}">
      <h4 class="sx-section-title" id="ax-work-h-${group.id}">${say(groupKeys[group.id])} <small>${group.tasks.length}</small></h4>
      ${group.tasks.length ? html`<ul>${group.tasks.map(task => rowHTML(task, st, say))}</ul>` : ''}
    </section>`)}
    ${st.notice ? html`<p class="ax-work-notice">${say(st.notice)}</p>` : ''}`;
}

function stylesheet(doc) {
  if (doc.getElementById('ax-work-style')) return;
  const link = doc.createElement('link');
  link.id = 'ax-work-style';
  link.rel = 'stylesheet';
  link.href = new URL('./ax-work.css', import.meta.url).href;
  doc.head.append(link);
}

export function renderWork(main, ctx, st) {
  leaveWork();
  life = new AbortController();
  const { signal } = life;
  const doc = main.ownerDocument;
  stylesheet(doc);
  if (globalThis.navigator?.onLine === false) st.offline = true;
  const gen = ctx.gen();
  const redraw = () => { if (ctx.alive(gen) && ctx.view.place === 'work') draw(ctx); };
  const reload = async () => { await loadWork(ctx, st); redraw(); };
  const say = (key, params) => words(ctx.t, key, params);
  const focused = doc.activeElement?.closest('[data-task]');
  const previousFocus = focused && doc.activeElement.id;
  // During traversal keep the visible order until focus leaves the task list.
  // A consumed question or lost connection must still update immediately.
  const latest = new Map(taskList(st.model).map(task => [task.id, task]));
  const canHold = focused && main.contains(focused) && st.displayed && !st.offline && !st.model.coverage.missing.length &&
    taskList(st.displayed).every(task => latest.has(task.id) && requestOf(latest.get(task.id)) === requestOf(task));
  let model = st.model;
  if (canHold) {
    model = { ...st.model, groups: st.displayed.groups.map(g => {
      const currentGroup = new Map(st.model.groups.find(group => group.id === g.id).tasks.map(t => [t.id, t]));
      return { ...g, tasks: g.tasks.map(t => currentGroup.get(t.id) || t) };
    }) };
  }
  st.displayed = model;
  setHTML(main, html`<section class="sx-place ax-place" aria-labelledby="ax-work-heading">
    <header class="sx-place-head"><h3 class="sx-place-title" id="ax-work-heading" tabindex="-1">${say('title')}</h3>
      <span class="sx-spacer"></span><button class="sx-btn sx-btn--sm" id="ax-work-refresh" type="button" data-act="refresh">${ICONS.update}${say(st.offline ? 'retry' : 'refresh')}</button></header>
    <div class="sx-place-scroll ax-work-scroll" tabindex="0" aria-labelledby="ax-work-heading">${bodyHTML(model, st, say)}</div>
  </section>`);
  const scroller = main.querySelector('.ax-work-scroll');
  if (st.returnTo) {
    const opener = doc.getElementById(st.returnTo);
    scroller.scrollTop = st.scrollTop;
    (opener || doc.getElementById('ax-work-heading'))?.focus({ preventScroll: true });
    st.returnTo = null;
  } else if (previousFocus && !doc.getElementById(previousFocus)) {
    const action = doc.getElementById('ax-work-action-' + focused.dataset.task);
    (action && !action.disabled ? action : doc.getElementById('ax-work-refresh'))?.focus({ preventScroll: true });
  }
  if (!model && !st.loading) void reload();
  const draft = () => st.drafts.get(st.expanded);
  main.addEventListener('input', e => editAnswer(draft(), e.target), { signal });
  main.addEventListener('focusout', e => {
    if (canHold && e.relatedTarget && !e.relatedTarget.closest('[data-task]')) queueMicrotask(() => { if (!signal.aborted) redraw(); });
  }, { signal });
  main.addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.act === 'refresh') { void reload(); return; }
    const task = latest.get(btn.closest('[data-task]')?.dataset.task);
    if (!task || st.offline) return;
    if (btn.dataset.act === 'answer' && task.question) {
      const id = requestOf(task);
      if (!st.drafts.has(id)) st.drafts.set(id, newAnswer(task.question));
      st.expanded = st.expanded === id ? null : id;
      st.notice = '';
      redraw();
      if (st.expanded) main.querySelector('.ax-work-answer input')?.focus();
    } else {
      st.returnTo = btn.id;
      st.scrollTop = scroller.scrollTop;
      ctx.go(task.open);
    }
  }, { signal });
  main.addEventListener('submit', async e => {
    e.preventDefault();
    const d = draft();
    const task = d && taskList(st.model).find(t => requestOf(t) === d.requestId);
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
      st.model = buildWork({ teams: st.teams, teamDetails: st.details, runs: visibleRuns(st, st.runs), now: Date.now() });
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
