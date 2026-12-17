// ═══════════════════════════════════════════
// SynaBun Neural Interface — Agents Studio: Teams
// ═══════════════════════════════════════════
//
// A team is one task given to several agents: each works in its own worktree and branch on the files its slice
// owns, the finished slices are joined on an integration branch where the tests run, and the result reaches the
// owner's branch only when the owner lands it (lib/teams/README.md). This place lists the teams and shows one live:
// its slices side by side (state, agent, run, branch, worktree, what it owns, how far it is ahead and behind), the
// integration branch and its last test result, the landing, and the feed of the team's events and messages. Land
// and Discard are the owner's, each behind a question that says what it does.
//
// The list is in two: Open (under way, the rail's count) and Finished (landed, completed, discarded, failed). A
// finished team says what of it is still on disk and in git, and offers the one step that fits: Clean up worktrees
// (landed), Force delete kept work (a discard that kept work), Remove (nothing left); Clear finished removes every
// finished team that can go and says how many stay. Each is behind a question that names what goes.
//
// A ready team whose work somebody merged into its base branch outside SynaBun says "Already on <branch>" instead
// of "Ready to land", in the list and in its detail, and offers Clean up & remove when nothing would be lost (or
// says what is in the way). A card of the Open list that waits on the owner (needs attention, ready; never a running
// one, never one with a live worker) has one quick action beside it: Clean up & remove, Discard & remove (nothing
// of the team on disk) or Discard. The decisions are ax-teams.js `quickActionOf` / `teamView`.
//
// Land follows the server's preview of the landing (`landing.preview`): it is drawn only while a landing sent now
// would be accepted, and otherwise the card says why in the page's words. Its question shows what will move (the
// target branch, its tip, the integration head, the tests on that head) and the request carries those values; an
// answer that they no longer hold (LANDING_PREVIEW_STALE) lands nothing and asks again with the fresh ones. When the
// tests are all that is in the way, Land without tests is a second, plain button with a question of its own, and the
// only request that carries the owner's override. The decisions are ax-teams.js `landWithPreview` / `landQuestionOf`.
// A server without the preview is drawn as before.
//
// The routes are the team scheduler's (GET /teams, /teams/:id, POST /teams/:id/land and /discard; with the
// capabilities `teams-cleanup` and `teams-remove`, POST /teams/:id/cleanup, DELETE /teams/:id and POST
// /teams/clear-finished; with `teams-on-target`, POST /teams/:id/cleanup-merged; with `teams-quick-discard`, the
// list's `liveRuns` / `left` and discard's `remove`). A server that does not have them yet answers "not there": the
// place then says what teams are and waits, without an error; a server without a capability is offered nothing that
// needs it.

import { html, setHTML, ICONS } from '../../skills/studio/sx-dom.js';
import { teamRows, teamView, clearableTeams, quickActionOf, landQuestionOf, landWithPreview, landCopy } from './ax-teams.js';
import { cleanupDialog } from './ax-inbox-actions.js';
import { AX_ICONS } from './ax-icons.js';
import { timeTag, loadingHTML, errorHTML, emptyHTML, errorText, wordOr, shellText } from './ax-ui.js';

let life = null;
let refreshTimer = 0;

/** End the place's listeners (another place is drawn, or this one again). A refresh that is due stays due. */
export function leaveTeams() {
  life?.abort();
  life = null;
}

/** The window closed: nothing is read again. */
export function stopTeams() {
  leaveTeams();
  clearTimeout(refreshTimer);
  refreshTimer = 0;
}

const chip = (label, tone) => html`<span class="sx-state-chip ax-run-state ax-run-state--${tone}">${label}</span>`;
const teamState = (t, state) => wordOr(t, 'agentsStudio.teams.state', state || 'unknown');
const sliceState = (t, state) => wordOr(t, 'agentsStudio.teams.sliceState', state || 'unknown');
const shortCommit = (commit) => String(commit || '').slice(0, 9);
/** A team's status as a chip: "Already on <branch>" for a ready team whose work is there, its status otherwise. */
const statusChip = (t, team) => (team.onTarget ? chip(t('agentsStudio.teams.onTarget', { branch: team.onTarget.branch }), team.tone) : chip(teamState(t, team.status), team.tone));

/**
 * A string of the landing: the translator's, or the module's own English (ax-teams.js LAND_COPY) when the locale
 * file of this build does not have the key yet. The question that moves the owner's branch never shows a key.
 */
const say = (t, key, params) => {
  const said = t(key, params);
  return said === key ? landCopy(key, params) || key : said;
};

/**
 * The landing's question in the Studio's dialog (ax-teams.js `landQuestionOf` says what is in it): the lines before,
 * the facts as the page's fact list (a branch and a hash in monospace, a hash whole in its title, the tests as a
 * status chip), the lines after, and Cancel with the keyboard on it. Answers 'go' or 'cancel'.
 */
function askLanding(ctx, question) {
  const { t } = ctx;
  const lineOf = (line) => {
    const p = document.createElement('p');
    if (line.tone === 'warn') { p.className = 'sx-warn-text'; p.setAttribute('role', 'note'); }
    p.dataset.land = line.id;
    p.textContent = line.key ? say(t, line.key, line.params) : line.text;
    return p;
  };
  let extra = null;
  if (question.facts.length) {
    const facts = document.createElement('dl');
    facts.className = 'ax-facts';
    setHTML(facts, html`${question.facts.map((fact) => html`<div data-land="${fact.id}"><dt>${say(t, fact.label)}</dt><dd${fact.chip ? '' : html` class="sx-mono"`}${fact.value && fact.shown !== fact.value ? html` title="${fact.value}"` : ''}>${fact.chip ? chip(say(t, fact.chip.key), fact.chip.tone) : fact.value ? fact.shown : fact.missing ? say(t, fact.missing) : '—'}</dd></div>`)}`);
    extra = document.createElement('div');
    extra.className = 'ax-dlg-form';
    extra.append(facts, ...question.after.map(lineOf));
  }
  return ctx.ask({
    title: say(t, question.title.key, question.title.params),
    lines: [...question.before.map(lineOf), ...(extra ? [] : question.after.map(lineOf))],
    extra,
    className: 'ax-dlg',
    buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, ...(question.confirm ? [{ id: 'go', label: say(t, question.confirm.key), kind: question.confirm.kind }] : [])],
    focus: 'cancel',
  });
}

/** A card's quick action: its words and its kind of button (the decision is ax-teams.js `quickActionOf`). */
const QUICK = Object.freeze({
  'cleanup-merged': { label: 'agentsStudio.teams.cleanupMerged', kind: 'primary' },
  'discard-remove': { label: 'agentsStudio.teams.discardRemove', kind: 'danger' },
  discard: { label: 'agentsStudio.teams.discard', kind: 'danger' },
});

function listHTML(ctx, st) {
  const { t } = ctx;
  const label = (key, params) => shellText(t, 'agentsStudio.work.' + key, params);
  if (!st.rows && !st.error) return loadingHTML(t);
  if (st.error) return errorHTML(t, st.error);
  const rows = (st.rows || []).filter(row => !ctx.work.project || row.project === ctx.work.project);
  if (!rows.length) {
    return emptyHTML({
      icon: AX_ICONS.teams, title: st.available === false ? label('missingTeams') : label('emptyTeams'),
      lines: [st.available === false ? t(st.notRunning ? 'agentsStudio.teams.notRunning' : 'agentsStudio.teams.notAvailable') : label('teamsHelp')],
      actions: html`<button type="button" class="sx-btn" data-act="browse-agents">${label('browseAgents')}</button>`,
    });
  }
  const facts = new Map(ctx.work.model?.groups.flatMap(g => g.tasks.filter(t => t.team).map(t => [t.team.id, t])) || []);
  const groups = { inProgress: [], readyTeams: [], remaining: [], landedTeams: [], closed: [] };
  for (const row of rows) {
    const task = facts.get(row.id);
    const group = row.finished && row.removable ? 'closed' : task?.candidate ? 'landedTeams' : task?.group === 'ready' ? 'readyTeams'
      : task?.group === 'running' || !task && row.status === 'running' ? 'inProgress'
      : ['reports', 'history'].includes(task?.group) || !task && row.removable ? 'closed' : 'remaining';
    groups[group].push(row);
  }
  // Whether the server can say a finished team still has worktrees (and remove the ones that do not).
  const removing = ctx.caps.has('teams-remove');
  const clear = clearableTeams(rows);
  const canClear = ctx.owner && !ctx.work.project && removing && clear.removable.length > 0;
  let first = true;
  const rowHTML = (row) => {
    const autofocus = first;
    first = false;
    // The card opens the team; its quick action (the owner's, a team that waits on the owner) is a button of its own
    // beside it, never inside it, and the team's title describes it.
    const quick = ctx.owner ? quickActionOf(row, ctx.caps) : null;
    const titleId = `ax-team-t-${row.id}`;
    const task = facts.get(row.id);
    const parts = task?.team?.slices;
    const readOnly = task?.team?.plan?.readOnly;
    const count = Array.isArray(parts) ? parts.filter(p => [p.phase, p.status].includes(readOnly ? 'completed' : 'integrated')).length : 0;
    const progress = !row.finished && Array.isArray(parts) && parts.length ? label(readOnly ? 'reviewed' : 'joined', { count, total:parts.length }) : '';
    const fact = task?.candidate ? label(task.reason.key.split('.').pop(), task.reason.params)
      : task && !['history','reports','running'].includes(task.group) ? label(task.reason.key.split('.').pop(),task.reason.params) : '';
    return html`<li class="ax-team-item"><button type="button" class="ax-team-row" id="ax-team-row-${row.id}" data-closed="${String(row.finished)}" data-act="open-team" data-team="${row.id}"${autofocus ? html` data-autofocus` : ''}>
      <span class="ax-glyph">${AX_ICONS.teams}</span>
      <span class="ax-team-row-main"><span class="ax-team-title" id="${titleId}">${row.title || row.id}</span>
      <span class="ax-team-id sx-sr">${row.id}</span>
      <span class="ax-team-row-meta">${[task?.qualifier || '',progress,fact].filter(Boolean).join(' · ')}</span></span>
      <span class="ax-team-stage">${statusChip(t, row)}
      ${row.onTarget && !row.onTarget.clean ? html`<span class="ax-team-left">${t('agentsStudio.teams.onTargetBlocked')}</span>` : ''}
      ${progress && !row.finished ? html`<span class="ax-strip" aria-hidden="true">${parts.map((_,i) => html`<i class="${i < count ? 'joined' : ''}"></i>`)}</span>` : ''}</span>${ICONS.chevron}
    </button>${quick ? html`<span class="ax-team-quick"><button type="button" class="sx-btn sx-btn--sm sx-btn--${QUICK[quick].kind}" data-act="quick" data-quick="${quick}" data-team="${row.id}" aria-describedby="${titleId}"${st.busy ? html` disabled` : ''}>${t(QUICK[quick].label)}</button></span>` : ''}</li>`;
  };
  return html`<div class="ax-team-groups">
    ${Object.entries(groups).filter(([,items]) => items.length).map(([name,items]) => html`<section class="ax-team-group" aria-labelledby="ax-teams-${name}">
      <header class="ax-team-group-head"><h4 class="sx-section-title" id="ax-teams-${name}">${label(name)}</h4><span class="ax-team-group-count">${items.length}</span><span class="sx-spacer"></span>
      ${name === 'landedTeams' && items.length > 1 && ctx.caps.has('teams-cleanup') ? html`<button type="button" class="sx-btn" data-act="cleanAll">${label('cleanAll')}</button>` : ''}
      ${name === 'closed' && canClear ? html`<button type="button" class="sx-btn sx-btn--ghost" data-act="clear-finished"${st.busy ? html` disabled` : ''}>${ICONS.trash}${t('agentsStudio.teams.clearFinished')}</button>` : ''}</header>
      <ul class="ax-team-list">${(name === 'closed' && !st.more ? items.slice(0,5) : items).map(rowHTML)}</ul>
      ${name === 'closed' && items.length > 5 ? html`<button type="button" data-act="more" class="sx-btn sx-btn--ghost" aria-expanded="${String(!!st.more)}">${label(st.more ? 'less' : 'more', {count:items.length-5})}</button>` : ''}
    </section>`)}
  </div>`;
}

/** How one thing that is left reads in a list: its folder (or branch), its branch beside it. */
const leftLine = (item) => (item.path && item.branch ? `${item.path} · ${item.branch}` : item.path || item.branch);

/** Why a discard kept a worktree, as a short note: the reason, the files, the commits. */
function keptNote(ctx, kept) {
  if (!kept) return '';
  const { t } = ctx;
  const parts = [kept.reason ? wordOr(t, 'agentsStudio.teams.keptReason', kept.reason) : ''];
  if (kept.files.length) parts.push(ctx.tp('agentsStudio.teams.keptFiles', kept.files.length));
  if (kept.commits) parts.push(ctx.tp('agentsStudio.teams.keptCommits', kept.commits));
  return parts.filter(Boolean).join(' · ');
}

/** Why a finished team's record cannot go, when nothing that is left is the reason. */
function blockedText(t, code) {
  const said = t(`agentsStudio.teams.removalBlocked.${code}`);
  return said === `agentsStudio.teams.removalBlocked.${code}` ? t('agentsStudio.teams.removalBlocked.other') : said;
}

/** Why a team stayed in the list after a step that would have removed it (the answer's `removal`). */
function stayReason(t, removal) {
  const code = removal?.code;
  return !code || code === 'TEAM_WORKTREES_LEFT' ? t('agentsStudio.teams.leftTag') : blockedText(t, code);
}

/**
 * A finished team's worktrees and branches: what is still on disk and in git, and the one step that fits (the
 * owner's only). Nothing is drawn for a server that does not say (no `removal`).
 */
function diskHTML(ctx, st, team) {
  const { t } = ctx;
  const r = team.removal;
  if (!team.finished || !r) return '';
  const busy = st.busy ? html` disabled` : '';
  const keptBy = new Map(team.kept.filter((item) => item.sliceId).map((item) => [item.sliceId, item]));
  const lead = r.next === 'cleanup' ? 'agentsStudio.teams.cleanupLead' : r.next === 'force_discard' ? 'agentsStudio.teams.keptLead' : 'agentsStudio.teams.byHandLead';
  const owner = ctx.owner;
  const actions = [
    owner && team.canCleanup && ctx.caps.has('teams-cleanup') ? html`<button type="button" class="sx-btn sx-btn--primary" data-act="cleanup"${busy}>${ICONS.trash}${t('agentsStudio.teams.cleanup')}</button>` : '',
    owner && team.canForceDiscard ? html`<button type="button" class="sx-btn sx-btn--danger" data-act="force-discard"${busy}>${ICONS.trash}${t('agentsStudio.teams.forceDiscard')}</button>` : '',
    owner && team.canRemove && ctx.caps.has('teams-remove') ? html`<button type="button" class="sx-btn sx-btn--danger" data-act="remove"${busy}>${ICONS.trash}${t('agentsStudio.teams.remove')}</button>` : '',
  ].filter(Boolean);
  return html`<section class="ax-side-card ax-team-disk" aria-labelledby="ax-team-disk-title">
    <h4 class="sx-section-title" id="ax-team-disk-title">${AX_ICONS.branch} ${t('agentsStudio.teams.diskTitle')}</h4>
    ${r.removable ? html`<p class="sx-note">${t('agentsStudio.teams.diskClean')}</p>` : ''}
    ${!r.removable && r.left.length ? html`<p class="sx-field-note${r.next === 'force_discard' ? ' sx-warn-text' : ''}" role="note">${t(lead)}</p>
      <ul class="sx-plain-list ax-left-list">${r.left.map((item) => { const note = keptNote(ctx, keptBy.get(item.sliceId)); return html`<li><span class="sx-mono ax-left-path">${item.path || item.branch}</span>${item.path && item.branch ? html`<span class="sx-mono sx-dim">${item.branch}</span>` : ''}${note ? html`<span class="sx-help">${note}</span>` : ''}</li>`; })}</ul>` : ''}
    ${!r.removable && !r.left.length ? html`<p class="sx-field-note sx-warn-text" role="note">${blockedText(t, r.code)}</p>` : ''}
    ${actions.length ? html`<div class="sx-row ax-team-actions">${actions}</div>` : ''}
  </section>`;
}

/**
 * A ready team whose work is on its base branch already (merged outside SynaBun): where it is, and either the one
 * step that fits (Clean up & remove, the owner's) or exactly what keeps the worktrees and branches from going
 * (uncommitted edits per worktree, commits the base branch lacks, a live worker, git's own words).
 */
function onTargetHTML(ctx, st, team) {
  const o = team.onTarget;
  if (!o) return '';
  const { t } = ctx;
  const branch = o.branch;
  const problems = [
    ...o.dirty.map((item) => html`<li><span class="sx-mono ax-left-path">${ctx.tp('agentsStudio.teams.onTargetDirty', item.files.length, { path: item.path })}</span><span class="sx-mono sx-dim">${item.files.slice(0, 6).join(', ')}${item.files.length > 6 ? ' …' : ''}</span></li>`),
    ...o.unmerged.map((item) => html`<li><span class="sx-mono ax-left-path">${ctx.tp('agentsStudio.teams.onTargetUnmerged', item.commits, { branch: item.branch, target: branch })}</span></li>`),
    ...(o.runs === null ? [html`<li><span class="sx-help">${t('agentsStudio.teams.onTargetNoRuns')}</span></li>`] : o.runs > 0 ? [html`<li><span class="sx-help">${ctx.tp('agentsStudio.teams.onTargetRuns', o.runs)}</span></li>`] : []),
    ...o.other.map((line) => html`<li><span class="sx-mono sx-dim">${line}</span></li>`),
  ];
  const offer = ctx.owner && team.canCleanupMerged && ctx.caps.has('teams-on-target');
  return html`<section class="ax-side-card ax-team-ontarget${o.clean ? '' : ' is-blocked'}" aria-labelledby="ax-team-ontarget-title">
    <h4 class="sx-section-title" id="ax-team-ontarget-title">${AX_ICONS.branch} ${t('agentsStudio.teams.onTarget', { branch })}</h4>
    <p class="sx-note">${t('agentsStudio.teams.onTargetLead', { branch })}</p>
    ${o.clean ? html`<p class="sx-field-note" role="note">${t('agentsStudio.teams.onTargetClean', { branch })}</p>` : html`<p class="sx-field-note sx-warn-text" role="note">${t('agentsStudio.teams.onTargetNotClean')}</p>
      ${problems.length ? html`<ul class="sx-plain-list ax-left-list">${problems}</ul>` : ''}
      <p class="sx-help">${t('agentsStudio.teams.onTargetFix', { branch })}</p>`}
    ${offer ? html`<div class="sx-row ax-team-actions"><button type="button" class="sx-btn sx-btn--primary" data-act="cleanup-merged"${st.busy ? html` disabled` : ''}>${ICONS.trash}${t('agentsStudio.teams.cleanupMerged')}</button></div>` : ''}
  </section>`;
}

function sliceHTML(ctx, slice) {
  const { t } = ctx;
  return html`<article class="ax-slice ax-slice--${slice.tone}" aria-label="${slice.title || slice.id}">
    <header class="ax-slice-head"><h5 class="ax-slice-title">${slice.title || slice.id}</h5>${chip(sliceState(t, slice.status), slice.tone)}</header>
    ${slice.task ? html`<p class="ax-slice-task" title="${slice.task}">${slice.task}</p>` : ''}
    <dl class="ax-facts ax-slice-facts">
      ${slice.agentRef ? html`<div><dt>${t('agentsStudio.teams.agent')}</dt><dd class="sx-mono">${slice.agentRef}</dd></div>` : ''}
      ${slice.branch ? html`<div><dt>${t('agentsStudio.teams.branch')}</dt><dd class="sx-mono">${slice.branch}</dd></div>` : ''}
      ${slice.worktree ? html`<div><dt>${t('agentsStudio.teams.worktree')}</dt><dd class="sx-mono" title="${slice.worktree}">${slice.worktree}</dd></div>` : ''}
      ${slice.ahead !== null || slice.behind !== null ? html`<div><dt>${t('agentsStudio.teams.aheadBehind')}</dt><dd class="sx-mono">${t('agentsStudio.teams.aheadBehindValue', { ahead: slice.ahead ?? 0, behind: slice.behind ?? 0 })}</dd></div>` : ''}
      ${slice.dependsOn.length ? html`<div><dt>${t('agentsStudio.teams.dependsOn')}</dt><dd class="sx-mono">${slice.dependsOn.join(', ')}</dd></div>` : ''}
    </dl>
    ${slice.note ? html`<p class="sx-field-note sx-warn-text">${slice.note}</p>` : ''}
    ${slice.ownedPaths.length ? html`<details class="sx-details ax-slice-owned"><summary>${ctx.tp('agentsStudio.teams.owned', slice.ownedPaths.length)}</summary><ul class="sx-plain-list ax-paths">${slice.ownedPaths.map((path) => html`<li class="sx-mono">${path}</li>`)}</ul></details>` : ''}
    ${slice.runId ? html`<button type="button" class="sx-btn sx-btn--sm" data-act="focus-run" data-run="${slice.runId}">${AX_ICONS.runs}${t('agentsStudio.runs.focus')}</button>` : ''}
  </article>`;
}

function detailHTML(ctx, st) {
  const { t } = ctx;
  if (!st.team && (st.detailLoading || st.detailFor !== ctx.view.teamId)) return loadingHTML(t);
  if (st.detailError) return errorHTML(t, st.detailError);
  if (!st.team) return emptyHTML({ icon: AX_ICONS.teams, title: t('agentsStudio.teams.goneTitle'), lines: [t('agentsStudio.teams.goneHelp')], actions: html`<button type="button" class="sx-btn" data-act="back">${t('agentsStudio.teams.backToList')}</button>` });
  const team = teamView(st.team);
  const report = ctx.work?.model?.groups.flatMap(g => g.tasks).find(task => task.team?.id === team.id && task.outcome === 'report');
  const i = team.integration;
  const l = team.landing;
  const tests = i.tests;
  // What a landing sent now would move (the server's preview; null on a server without it, or for a team that is over).
  const preview = team.landPreview;
  const why = team.landWhy;
  // Why Land is not offered: its work is on its base branch already, the preview's refusal in the page's words (the
  // server's own sentence for a code the page does not know), or, without a preview, that the team is not ready yet.
  const landHelp = team.onTarget ? t('agentsStudio.teams.onTargetNothingToLand', { branch: team.onTarget.branch })
    : why ? (why.key ? say(t, why.key, why.params) : why.text)
      : team.status === 'ready' && !preview ? shellText(t, 'agentsStudio.work.noPreview') : t('agentsStudio.teams.landNotReady');
  // Without a preview the branch cannot move.
  const landButton = !preview || team.canLand;
  const busy = st.busy ? html` disabled` : '';
  return html`<div class="ax-team">
    <section class="ax-team-summary" aria-label="${t('agentsStudio.teams.summary')}">
      <dl class="ax-facts">
        <div><dt>${t('agentsStudio.teams.status')}</dt><dd>${statusChip(t, team)}</dd></div>
        ${team.project ? html`<div><dt>${t('agentsStudio.teams.project')}</dt><dd class="sx-mono" title="${team.project}">${team.project}</dd></div>` : ''}
        ${team.density ? html`<div><dt>${t('agentsStudio.teams.densityLabel')}</dt><dd>${wordOr(t, 'agentsStudio.teams.density', team.density)}</dd></div>` : ''}
        ${team.baseBranch || team.baseCommit ? html`<div><dt>${t('agentsStudio.teams.base')}</dt><dd class="sx-mono">${team.baseBranch}${team.baseCommit ? ` @ ${shortCommit(team.baseCommit)}` : ''}</dd></div>` : ''}
        ${team.createdAt ? html`<div><dt>${t('agentsStudio.teams.created')}</dt><dd>${timeTag(team.createdAt, ctx.locale)}</dd></div>` : ''}
      </dl>
      ${team.attention ? html`<p class="sx-field-note sx-warn-text ax-team-attention" role="note">${team.attention}</p>` : ''}
    </section>
    ${report ? html`<button type="button" class="sx-btn" data-act="team-report">${shellText(t,'agentsStudio.work.readReport')}</button>` : ''}
    ${onTargetHTML(ctx, st, team)}
    ${st.team.removal?.blocker ? html`<p class="sx-warn-text">${st.team.removal.blocker}</p>` : ''}
    ${diskHTML(ctx, st, team)}
    <section aria-labelledby="ax-team-slices-title">
      <h4 class="sx-section-title" id="ax-team-slices-title">${ctx.tp('agentsStudio.teams.slices', team.slices.length)}</h4>
      ${team.slices.length ? html`<div class="ax-slices">${team.slices.map((slice) => sliceHTML(ctx, slice))}</div>` : html`<p class="sx-note">${t('agentsStudio.teams.noSlices')}</p>`}
    </section>
    ${team.readOnly ? html`<p class="sx-note">${t('agentsStudio.teams.readOnly')}</p>${ctx.owner && team.canDiscard ? html`<div class="ax-team-actions"><button type="button" class="sx-btn sx-btn--danger" data-act="discard"${st.busy ? html` disabled` : ''}>${ICONS.trash}${t('agentsStudio.teams.discard')}</button></div>` : ''}` : html`<div class="ax-team-cols">
      <section class="ax-side-card" aria-labelledby="ax-team-int-title">
        <h4 class="sx-section-title" id="ax-team-int-title">${AX_ICONS.branch} ${t('agentsStudio.teams.integration')}</h4>
        <dl class="ax-facts">
          ${i.state ? html`<div><dt>${t('agentsStudio.teams.status')}</dt><dd>${wordOr(t, 'agentsStudio.teams.state', i.state)}</dd></div>` : ''}
          ${i.branch ? html`<div><dt>${t('agentsStudio.teams.branch')}</dt><dd class="sx-mono">${i.branch}</dd></div>` : ''}
          ${i.head ? html`<div><dt>${t('agentsStudio.teams.head')}</dt><dd class="sx-mono">${shortCommit(i.head)}</dd></div>` : ''}
          ${i.lastGood ? html`<div><dt>${t('agentsStudio.teams.lastGood')}</dt><dd class="sx-mono">${shortCommit(i.lastGood)}</dd></div>` : ''}
          <div><dt>${t('agentsStudio.teams.tests')}</dt><dd>${!tests ? t('agentsStudio.teams.testsNone') : html`<span class="sx-state-chip ax-run-state ax-run-state--${tests.passed === true ? 'ok' : tests.passed === false ? 'err' : 'idle'}">${t(tests.passed === true ? 'agentsStudio.teams.testsPassed' : tests.passed === false ? 'agentsStudio.teams.testsFailed' : 'agentsStudio.teams.testsUnknown')}</span>${tests.at ? html` ${timeTag(tests.at, ctx.locale)}` : ''}`}</dd></div>
          ${tests?.command ? html`<div><dt>${t('agentsStudio.teams.testCommand')}</dt><dd class="sx-mono">${tests.command}</dd></div>` : ''}
        </dl>
        ${ctx.owner && team.status === 'ready' && ctx.caps.has('team-comparison') && preview?.targetHead && preview.integrationHead ? html`<button type="button" class="sx-btn" data-act="compare">${shellText(t,'agentsStudio.work.compare')}</button>` : ''}
        ${tests?.summary ? html`<details class="sx-details"><summary>${t('agentsStudio.teams.testOutput')}</summary><pre class="sx-pre sx-pre--sm">${tests.summary}</pre></details>` : ''}
      </section>
      <section class="ax-side-card" aria-labelledby="ax-team-land-title">
        <h4 class="sx-section-title" id="ax-team-land-title">${ICONS.publish} ${t('agentsStudio.teams.landing')}</h4>
        <dl class="ax-facts">
          <div><dt>${t('agentsStudio.teams.status')}</dt><dd>${team.onTarget ? t('agentsStudio.teams.onTarget', { branch: team.onTarget.branch }) : l.state ? wordOr(t, 'agentsStudio.teams.landingState', l.state) : t(team.status === 'merged' || team.status === 'landed' ? 'agentsStudio.teams.landed' : 'agentsStudio.teams.notLanded')}</dd></div>
          ${preview?.targetBranch ? html`<div><dt>${t('agentsStudio.teams.target')}</dt><dd class="sx-mono"${preview.targetHead ? html` title="${preview.targetHead}"` : ''}>${preview.targetBranch}${preview.targetHead ? ` @ ${shortCommit(preview.targetHead)}` : ''}</dd></div>` : l.targetBranch ? html`<div><dt>${t('agentsStudio.teams.target')}</dt><dd class="sx-mono">${l.targetBranch}</dd></div>` : ''}
          ${l.commit ? html`<div><dt>${t('agentsStudio.teams.head')}</dt><dd class="sx-mono">${shortCommit(l.commit)}</dd></div>` : ''}
          ${l.at ? html`<div><dt>${t('agentsStudio.teams.landedAt')}</dt><dd>${timeTag(l.at, ctx.locale)}</dd></div>` : ''}
        </dl>
        ${l.error ? html`<p class="sx-field-note sx-err-text">${l.error}</p>` : ''}
        ${ctx.owner ? html`${!team.canLand && why ? html`<p class="sx-field-note${why.tone === 'warn' ? ' sx-warn-text' : ''}" role="note" data-land-why="${why.code || 'other'}">${landHelp}</p>` : ''}<div class="sx-row ax-team-actions">
          ${landButton ? html`<button type="button" class="sx-btn sx-btn--primary" data-act="land"${team.canLand && !st.busy ? '' : html` disabled`} title="${team.canLand ? t('agentsStudio.teams.landHelp') : landHelp}">${ICONS.publish}${t('agentsStudio.teams.land')}</button>` : ''}
          ${team.canLandUntested ? html`<button type="button" class="sx-btn" data-act="land-untested"${busy} title="${say(t, 'agentsStudio.teams.landUntestedHelp')}">${say(t, 'agentsStudio.teams.landUntested')}</button>` : ''}
          <button type="button" class="sx-btn sx-btn--danger" data-act="discard"${team.canDiscard && !st.busy ? '' : html` disabled`}>${ICONS.trash}${t('agentsStudio.teams.discard')}</button>
        </div>${team.canLand || why ? '' : html`<p class="sx-help">${landHelp}</p>`}` : ''}
      </section>
    </div>`}
    <section aria-labelledby="ax-team-feed-title">
      <h4 class="sx-section-title" id="ax-team-feed-title">${t('agentsStudio.teams.feed')}</h4>
      ${team.feed.length ? html`<ol class="ax-feed" id="ax-team-feed">${team.feed.map((item) => html`<li class="ax-feed-item${item.message ? ' is-message' : ''}">
          <span class="ax-feed-time">${timeTag(item.at, ctx.locale)}</span>
          <span class="ax-feed-kind">${item.message ? t('agentsStudio.teams.message') : item.kind}</span>
          ${item.from ? html`<span class="sx-mono ax-feed-from">${item.from}</span>` : ''}
          ${item.text ? html`<span class="ax-feed-text">${item.text}</span>` : ''}
        </li>`)}</ol>` : html`<p class="sx-note">${t('agentsStudio.teams.feedEmpty')}</p>`}
    </section>
    ${team.claims.length ? html`<details class="sx-details ax-claims"><summary>${ctx.tp('agentsStudio.teams.claims', team.claims.length)}</summary><ul class="sx-plain-list ax-paths">${team.claims.map((claim) => html`<li class="sx-mono">${claim.path}${claim.sliceId ? html` <span class="sx-dim">· ${claim.sliceId}</span>` : ''}</li>`)}</ul></details>` : ''}
  </div>`;
}

/** Read the teams list (and the open team) again. */
export async function loadTeams(ctx, st, { teamId = null } = {}) {
  const gen = ctx.gen();
  st.loading = true;
  try {
    const res = await ctx.api.teams();
    if (!ctx.alive(gen)) return;
    st.available = res.available;
    st.notRunning = res.notRunning === true;
    st.rows = teamRows(res.teams);
    st.error = null;
  } catch (error) {
    if (!ctx.alive(gen)) return;
    st.error = error;
  }
  st.loading = false;
  if (teamId && ctx.view.teamId === teamId) await loadTeam(ctx, st, teamId);
}

async function loadTeam(ctx, st, teamId) {
  const gen = ctx.gen();
  const read = ++st.detailRead;
  st.detailLoading = true;
  try {
    const res = await ctx.api.team(teamId);
    if (!ctx.alive(gen) || read !== st.detailRead) return;
    st.team = res.team;
    st.teamId = teamId;
    st.detailError = null;
  } catch (error) {
    if (!ctx.alive(gen) || read !== st.detailRead) return;
    st.detailError = error;
  }
  // Read once for this team: a team that is gone (or a server without the route) is not asked for again by a redraw.
  st.detailFor = teamId;
  st.detailLoading = false;
}

/** A team changed somewhere (`assistant:team-changed`): read it again a moment later, the place kept as it is. */
export function onTeamChanged(ctx, st, teamId) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const open = ctx.view.place === 'teams' ? ctx.view.teamId : null;
    await loadTeams(ctx, st, { teamId: open && (!teamId || teamId === open) ? open : null });
    if (ctx.view.place === 'teams') ctx.render({ keepFocus: true });
  }, 250);
}

export function newTeamsState() {
  return { rows: null, available: null, notRunning: false, loading: false, error: null, team: null, teamId: null, detailFor: null, detailRead: 0, detailLoading: false, detailError: null, busy: false };
}

/** Draw Teams in the main area: the list, or one team. */
export function renderTeams(main, ctx, st) {
  leaveTeams();
  life = new AbortController();
  const { signal } = life;
  const { t } = ctx;
  const teamId = ctx.view.teamId;
  if (teamId && st.teamId !== teamId) {
    st.detailRead++;
    st.detailLoading = false;
    st.team = null;
    st.teamId = teamId;
    st.detailError = null;
    st.detailFor = null;
  }
  const row = teamId ? (st.rows || []).find((r) => r.id === teamId) : null;
  const title = teamId ? (st.team ? teamView(st.team).title : row?.title) || teamId : t('agentsStudio.rail.teams');
  setHTML(main, html`<section class="sx-place ax-place" aria-labelledby="ax-teams-title">
    <header class="sx-place-head">
      ${teamId ? html`<button type="button" class="sx-link" data-act="back">${ICONS.back}${shellText(t, 'agentsStudio.work.' + (ctx.view.from || 'teams'))}</button>` : ''}
      <h3 class="sx-place-title" id="ax-teams-title" tabindex="-1"${teamId ? html` data-autofocus` : ''}>${title}</h3>
      ${teamId ? html`<span class="sx-mono sx-dim">${teamId}</span>` : ctx.work?.project ? html`<button type="button" class="sx-btn" data-act="all-projects">${shellText(t,'agentsStudio.work.allProjects')}</button>` : ''}
      <span class="sx-spacer"></span>
      <button type="button" class="sx-btn sx-btn--sm" data-act="refresh">${ICONS.update}${t('agentsStudio.runs.refresh')}</button>
    </header>
    <div class="sx-place-scroll" id="ax-teams-body">${teamId ? detailHTML(ctx, st) : listHTML(ctx, st)}</div>
  </section>`);
  if (!teamId && st.returnTo) {
    const list = main.querySelector('#ax-teams-body');
    list.scrollTop = st.returnTo.top;
    document.getElementById(st.returnTo.id)?.focus({ preventScroll:true });
    st.returnTo = null;
  }
  // The feed opens at its newest entry.
  const feed = main.querySelector('#ax-team-feed');
  if (feed) feed.scrollTop = feed.scrollHeight;

  const reload = async () => { await loadTeams(ctx, st, { teamId: ctx.view.teamId }); if (ctx.view.place === 'teams') ctx.render({ keepFocus: true }); };
  if (st.rows === null && !st.loading && !st.error) reload();
  else if (teamId && st.detailFor !== teamId && !st.detailLoading) loadTeam(ctx, st, teamId).then(() => { if (ctx.view.place === 'teams') ctx.render({ keepFocus: true }); });

  const gen = ctx.gen();
  const afterWrite = () => {
    if (!ctx.alive(gen)) return;
    ctx.refreshWork?.();
    return reload();
  };

  /**
   * Land, or Land without tests (`untested`: the owner's own decision, the only request with the override). The
   * question shows what will move and the request carries exactly those values. When the server answers that they
   * no longer hold, nothing was landed and nothing is sent again by itself: the question comes back with the fresh
   * values (or, when they offer nothing any more, with why), for the owner to confirm again or cancel.
   */
  const land = async (untested) => {
    const view = teamView(st.team);
    if (!(untested ? view.canLandUntested : view.canLand)) return;
    const name = view.title || view.id;
    const branch = view.landing.targetBranch || view.baseBranch || t('agentsStudio.teams.yourBranch');
    const failedOn = view.integration.tests?.passed === false ? view.integration.tests.commit : '';
    let done = null;
    try {
      done = await landWithPreview({
        preview: view.landPreview,
        untested,
        ask: ({ preview, offer, stale }) => askLanding(ctx, landQuestionOf({ preview, offer, stale, name, branch, failedOn })),
        send: (body) => { st.busy = true; ctx.render({ keepFocus: true }); return ctx.api.landTeam(view.id, body); },
      });
      if (done.outcome === 'landed') ctx.toast(t('agentsStudio.teams.landedToast'));
    } catch (error) {
      ctx.toast(t('agentsStudio.teams.landFailed', { error: errorText(t, error) }), 'error');
    }
    // Cancelled before anything was asked of the server: the page is as it was.
    if (done && done.outcome !== 'landed' && !done.stale) return;
    st.busy = false;
    await afterWrite();
  };

  const discard = async () => {
    const view = teamView(st.team);
    const answer = await ctx.ask({
      title: t('agentsStudio.teams.discardTitle', { name: view.title || view.id }),
      lines: [t('agentsStudio.teams.discardAsk'), t('agentsStudio.teams.discardKeeps')],
      className: 'ax-dlg',
      buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, { id: 'go', label: t('agentsStudio.teams.discard'), kind: 'danger' }],
      focus: 'cancel',
    });
    if (answer !== 'go') return;
    st.busy = true;
    ctx.render({ keepFocus: true });
    try {
      const out = await ctx.api.discardTeam(view.id, {});
      const kept = Array.isArray(out?.kept) ? out.kept.length : 0;
      // What holds work is kept: say so, and where it can be deleted.
      ctx.toast(kept ? ctx.tp('agentsStudio.teams.discardKeptToast', kept) : t('agentsStudio.teams.discardedToast'));
    } catch (error) {
      ctx.toast(t('agentsStudio.teams.discardFailed', { error: errorText(t, error) }), 'error');
    }
    st.busy = false;
    await afterWrite();
  };

  /** The things a question lists: at most ten, then how many more. */
  const listed = (items) => [...items.slice(0, 10).map((item) => `• ${leftLine(item)}`), items.length > 10 ? ctx.tp('agentsStudio.teams.moreItems', items.length - 10) : null];

  /** Clean up worktrees, Force delete kept work, or Remove: one finished team, behind its question. */
  const finish = async (which) => {
    const view = teamView(st.team);
    const name = view.title || view.id;
    const left = view.removal?.left || [];
    const asks = {
      cleanup: {
        title: t('agentsStudio.teams.cleanupTitle', { name }),
        lines: [t('agentsStudio.teams.cleanupAsk'), ...listed(left), t('agentsStudio.teams.cleanupSafe', { branch: view.landing.targetBranch || view.baseBranch || t('agentsStudio.teams.yourBranch') })],
        label: t('agentsStudio.teams.cleanup'), kind: 'primary',
      },
      'force-discard': {
        title: t('agentsStudio.teams.forceTitle', { name }),
        lines: [t('agentsStudio.teams.forceAsk'), ...listed(left), t('agentsStudio.teams.forceWarn')],
        label: t('agentsStudio.teams.forceDiscard'), kind: 'danger',
      },
      remove: {
        title: t('agentsStudio.teams.removeTitle', { name }),
        lines: [t('agentsStudio.teams.removeAsk'), t('agentsStudio.teams.removeKeeps')],
        label: t('agentsStudio.teams.remove'), kind: 'danger',
      },
    };
    const q = asks[which];
    const answer = await ctx.ask({ title: q.title, lines: q.lines, className: 'ax-dlg', buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, { id: 'go', label: q.label, kind: q.kind }], focus: 'cancel' });
    if (answer !== 'go') return;
    st.busy = true;
    ctx.render({ keepFocus: true });
    try {
      if (which === 'cleanup') {
        await ctx.api.cleanupTeam(view.id);
        ctx.toast(t('agentsStudio.teams.cleanedToast'));
      } else if (which === 'force-discard') {
        const out = await ctx.api.discardTeam(view.id, { force: true });
        const kept = Array.isArray(out?.kept) ? out.kept.length : 0;
        ctx.toast(kept ? ctx.tp('agentsStudio.teams.forceIncomplete', kept) : t('agentsStudio.teams.forcedToast'), kept ? 'error' : 'info');
      } else {
        await ctx.api.removeTeam(view.id);
        ctx.toast(t('agentsStudio.teams.removedToast'));
        st.busy = false;
        // The team is gone: back to the list, read again.
        st.rows = (st.rows || []).filter((row) => row.id !== view.id);
        st.team = null;
        ctx.go({ type: 'back' });
        await afterWrite();
        return;
      }
    } catch (error) {
      const key = which === 'cleanup' ? 'agentsStudio.teams.cleanupFailed' : which === 'force-discard' ? 'agentsStudio.teams.forceFailed' : 'agentsStudio.teams.removeFailed';
      ctx.toast(t(key, { error: errorText(t, error) }), 'error');
    }
    st.busy = false;
    await afterWrite();
  };

  /** A team that left the list: drawn without it now (the reload confirms), and its detail closed when it was open. */
  const dropTeam = (teamId) => {
    st.rows = (st.rows || []).filter((row) => row.id !== teamId);
    if (st.teamId === teamId) st.team = null;
    if (ctx.view.teamId === teamId) ctx.go({ type: 'back' });
  };

  /**
   * Clean up & remove a ready team whose work is on its base branch already: behind a question that says where the
   * work is, what is deleted and that git is asked again first (the server refuses, deleting nothing, if a worktree
   * got edits or a branch got commits since this page read it).
   */
  const cleanupMerged = async ({ id, name, branch, count, items = [] }) => {
    const answer = await ctx.ask({
      title: t('agentsStudio.teams.cleanupMergedTitle', { name }),
      lines: [ctx.tp('agentsStudio.teams.cleanupMergedAsk', count, { branch }), ...listed(items), t('agentsStudio.teams.cleanupMergedSafe', { branch })],
      className: 'ax-dlg',
      buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, { id: 'go', label: t('agentsStudio.teams.cleanupMerged'), kind: 'primary' }],
      focus: 'cancel',
    });
    if (answer !== 'go') return;
    st.busy = true;
    ctx.render({ keepFocus: true });
    try {
      const out = await ctx.api.cleanupMergedTeam(id);
      if (out?.teamRemoved === false) ctx.toast(t('agentsStudio.teams.cleanupMergedKeptToast', { reason: stayReason(t, out.removal) }));
      else { ctx.toast(t('agentsStudio.teams.cleanupMergedToast', { branch: out?.branch || branch })); dropTeam(id); }
    } catch (error) {
      ctx.toast(t('agentsStudio.teams.cleanupMergedFailed', { error: errorText(t, error) }), 'error');
    }
    st.busy = false;
    await afterWrite();
  };

  /**
   * A card's Discard, or Discard & remove when nothing of the team is on disk or in git. Each question says whether
   * the card leaves the list: Discard moves it to Finished; Discard & remove takes it off, and keeps the team (in
   * Finished, discarded) when a worktree or branch holding work turns up after all.
   */
  const quickDiscard = async (row, remove) => {
    const name = row.title || row.id;
    const answer = await ctx.ask({
      title: t(remove ? 'agentsStudio.teams.discardRemoveTitle' : 'agentsStudio.teams.discardTitle', { name }),
      lines: remove
        ? [t('agentsStudio.teams.discardRemoveAsk'), t('agentsStudio.teams.discardRemoveSafe')]
        : [t('agentsStudio.teams.discardAsk'), t('agentsStudio.teams.discardMoves'), t('agentsStudio.teams.discardKeeps')],
      className: 'ax-dlg',
      buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, { id: 'go', label: t(remove ? 'agentsStudio.teams.discardRemove' : 'agentsStudio.teams.discard'), kind: 'danger' }],
      focus: 'cancel',
    });
    if (answer !== 'go') return;
    st.busy = true;
    ctx.render({ keepFocus: true });
    try {
      const out = await ctx.api.discardTeam(row.id, remove ? { remove: true } : {});
      const kept = Array.isArray(out?.kept) ? out.kept.length : 0;
      if (kept) ctx.toast(ctx.tp('agentsStudio.teams.discardKeptToast', kept));
      else if (remove && out?.teamRemoved === true) { ctx.toast(t('agentsStudio.teams.discardRemovedToast')); dropTeam(row.id); }
      else if (remove) ctx.toast(t('agentsStudio.teams.discardStaysToast', { reason: stayReason(t, out?.removal) }));
      else ctx.toast(t('agentsStudio.teams.discardedToast'));
    } catch (error) {
      ctx.toast(t('agentsStudio.teams.discardFailed', { error: errorText(t, error) }), 'error');
    }
    st.busy = false;
    await afterWrite();
  };

  /** Clear finished: every finished team with nothing left goes; the rest stay, and the toast says how many. */
  const clearFinished = async () => {
    const { removable, kept } = clearableTeams(st.rows || []);
    if (!removable.length) return;
    const answer = await ctx.ask({
      title: t('agentsStudio.teams.clearTitle'),
      lines: [ctx.tp('agentsStudio.teams.clearAsk', removable.length), kept ? ctx.tp('agentsStudio.teams.clearSkips', kept) : null, t('agentsStudio.teams.removeKeeps')],
      className: 'ax-dlg',
      buttons: [{ id: 'cancel', label: t('agentsStudio.action.cancel') }, { id: 'go', label: t('agentsStudio.teams.clearFinished'), kind: 'danger' }],
      focus: 'cancel',
    });
    if (answer !== 'go') return;
    st.busy = true;
    ctx.render({ keepFocus: true });
    try {
      const out = await ctx.api.clearFinishedTeams();
      const removed = Array.isArray(out?.removed) ? out.removed.length : 0;
      const skipped = Array.isArray(out?.skipped) ? out.skipped.length : 0;
      const said = [removed ? ctx.tp('agentsStudio.teams.clearedToast', removed) : t('agentsStudio.teams.clearNothing'), skipped ? ctx.tp('agentsStudio.teams.clearSkippedToast', skipped) : ''].filter(Boolean).join(' ');
      ctx.toast(said, removed ? 'info' : 'error');
    } catch (error) {
      ctx.toast(t('agentsStudio.teams.clearFailed', { error: errorText(t, error) }), 'error');
    }
    st.busy = false;
    await afterWrite();
  };

  main.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-act]');
    if (!el || !main.contains(el) || el.disabled) return;
    const act = el.dataset.act;
    if (act === 'team-report') {
      const report = ctx.work.model.groups.flatMap(g => g.tasks).find(task => task.team?.id === teamId && task.outcome === 'report');
      if (report) ctx.readOutcome(report);
    } else if (act === 'open-team') {
      st.returnTo = { id: el.id, top: main.querySelector('#ax-teams-body').scrollTop };
      ctx.go({ type: 'team', teamId: el.dataset.team });
    } else if (act === 'all-projects') {
      ctx.work.project = '';
      ctx.saveWork();
      ctx.refreshWork();
      ctx.render();
    } else if (act === 'browse-agents') ctx.go({ type:'place', place:'agents' });
    else if (act === 'more') { st.more = !st.more; ctx.render({keepFocus:true}); }
    else if (act === 'compare') {
      const view = teamView(st.team);
      el.disabled = true;
      ctx.api.comparison(view.id, view.landPreview).then(out => {
        if (signal.aborted) return;
        const extra = document.createElement('pre');
        extra.className = 'sx-pre';
        extra.textContent = out.diff;
        return ctx.ask({ title: view.title, wide: true, lines: [out.targetHead + ' → ' + out.integrationHead], extra,
          buttons: [{ id:'close', label:shellText(t,'agentsStudio.work.close') }] });
      }).catch(error => { if (!signal.aborted) { ctx.toast(errorText(t,error),'error'); reload(); } })
        .finally(() => { el.disabled = false; });
    } else if (act === 'cleanAll') {
      const candidates = ctx.work.model.buckets.cleanup.flatMap(task => task.candidate ? [task.candidate] : []);
      cleanupDialog(ctx, candidates, (key, params) => shellText(t, 'agentsStudio.work.' + key, params)).then(result => { if (result) reload(); });
    }
    else if (act === 'back') ctx.go({ type: 'back' });
    else if (act === 'refresh' || act === 'retry') { st.error = null; st.detailError = null; ctx.refreshWork?.(); reload(); }
    else if (act === 'focus-run') ctx.focusRun(el.dataset.run);
    else if (act === 'land' || act === 'land-untested') land(act === 'land-untested');
    else if (act === 'discard') discard();
    else if (act === 'cleanup' || act === 'force-discard' || act === 'remove') finish(act);
    else if (act === 'clear-finished') clearFinished();
    else if (act === 'quick') {
      // A card's own action: never the card's click (which opens the team).
      e.stopPropagation();
      const row = (st.rows || []).find((r) => r.id === el.dataset.team);
      const which = row ? quickActionOf(row, ctx.caps) : null;
      if (!which || which !== el.dataset.quick) return;
      if (which === 'cleanup-merged') cleanupMerged({ id: row.id, name: row.title || row.id, branch: row.onTarget.branch, count: row.left ?? 1 });
      else quickDiscard(row, which === 'discard-remove');
    } else if (act === 'cleanup-merged' && st.team) {
      const view = teamView(st.team);
      if (!view.canCleanupMerged) return;
      const items = [...view.slices.filter((slice) => slice.worktree || slice.branch).map((slice) => ({ path: slice.worktree, branch: slice.branch })), ...(view.integration.branch ? [{ path: '', branch: view.integration.branch }] : [])];
      cleanupMerged({ id: view.id, name: view.title || view.id, branch: view.onTarget.branch, count: items.length || 1, items });
    }
  }, { signal });
}
