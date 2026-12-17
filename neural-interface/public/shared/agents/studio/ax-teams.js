// ═══════════════════════════════════════════
// SynaBun Neural Interface — Agents Studio: teams, as the page reads them
// ═══════════════════════════════════════════
//
// A team is one task given to several agents, each in its own worktree and branch, joined on an integration branch
// and landed on the owner's branch only by the owner (lib/teams/README.md). The page reads them through
// GET /api/agents-studio/v1/teams and /teams/:id. Those routes belong to the team scheduler, which is built beside
// this page: everything here reads an answer defensively (either spelling of a field the journal and the route may
// use: `id` / `teamId`, `status` / `state`, slices as a list or as a record by id), so a field that is not there
// shows as nothing, never as an error. The words are the journal's own states (lib/teams/schema.js TEAM_STATES,
// SLICE_STATES) and the scheduler's statuses of a team (lib/teams/scheduler.js TEAM_STATUSES, phase P4: a team's
// `status` is the scheduler's, its `state` the journal's, and the status is what the list and the summary say); a
// state this page does not know is shown as written, in the neutral tone. The scheduler's answer for one team
// (lib/teams/api.js `teamDetail`) is read with its parts put back inside the team (ax-api.js `teamDetailOf`): claims
// by `glob`, the landing's `landed` / `refused` records, a slice's `lastReport`, an event's `event`, a message's
// `fromSlice`, the team's `attention`.
//
// A landing is bound to what the owner was shown. The server says what a landing sent now would move
// (`landing.preview`: the target branch and its tip, the integration head, whether the tests passed on that head,
// `canLand`, and the refusal's `code` / `reason` when it cannot); the page offers Land only while `canLand`, sends
// the three values it displayed with the request, and a LANDING_PREVIEW_STALE answer (the branch or the work changed
// meanwhile) lands nothing and is asked about again with the fresh preview (`landWithPreview`). Landing work no test
// verified is a second, separate question, and the only request that carries `allowUntested`. A server without the
// preview is the page as it was: Land for a ready team, an empty request.
// No DOM and no imports.

export const TEAM_STATES = Object.freeze(['creating', 'planned', 'running', 'integrating', 'ready', 'landing', 'merged', 'completed', 'failed', 'cancelled']);
/** The scheduler's statuses of a team (phase P4, lib/teams/scheduler.js TEAM_STATUSES): what `status` holds there. */
export const SCHEDULER_TEAM_STATUSES = Object.freeze(['running', 'needs_attention', 'ready', 'completed', 'landed', 'discarded', 'failed']);
export const SLICE_STATES = Object.freeze(['planned', 'pending', 'blocked', 'running', 'done', 'rejected', 'integrating', 'integrated', 'conflict', 'tests-failed', 'completed', 'failed', 'cancelled']);

const TEAM_TONES = { creating: 'idle', planned: 'idle', running: 'active', integrating: 'active', ready: 'ok', landing: 'active', merged: 'done', completed: 'done', failed: 'err', cancelled: 'off', needs_attention: 'warn', landed: 'done', discarded: 'off' };
/** A team that reached the owner's branch, is on its way there, or was thrown away: nothing more to land or discard. */
const SETTLED_TEAM = new Set(['merged', 'landing', 'landed', 'discarded', 'completed']);
/**
 * A team that is over (the scheduler's closed statuses, lib/teams/scheduler.js CLOSED_TEAM_STATUSES, and the
 * journal's words for the same ends): the Finished list. Every other team, a state this page does not know
 * included, is Open (never offered for removal), and the Open list is the rail's count.
 */
export const FINISHED_TEAM_STATUSES = Object.freeze(['landed', 'completed', 'discarded', 'failed', 'merged', 'cancelled']);
const FINISHED_TEAM = new Set(FINISHED_TEAM_STATUSES);
/** What the server says to do about a closed team that still has something on disk (lib/teams/scheduler.js removalOf). */
export const REMOVAL_NEXT = Object.freeze(['cleanup', 'force_discard', 'by_hand']);
/** Why a closed team's record cannot go yet, when it is not what is left on disk (`agentsStudio.teams.removalBlocked.*`). */
export const REMOVAL_BLOCKED = Object.freeze(['TEAM_RUNS_ACTIVE', 'DISPATCH_UNAVAILABLE', 'PROJECT_NOT_FOUND', 'NOT_A_REPOSITORY', 'GIT_UNAVAILABLE', 'TEAM_NEEDS_RECOVERY', 'TEAM_OPEN']);
/** Why a discard kept a worktree or a branch (lib/teams/worktrees.js `kept[].reason`; `agentsStudio.teams.keptReason.*`). */
export const KEPT_REASONS = Object.freeze(['uncommitted_changes', 'unintegrated_commits', 'folder_is_not_a_worktree', 'worktree_not_removed', 'branch_not_removed', 'worktree_not_verified', 'worker_commits']);
const SLICE_TONES = { planned: 'idle', pending: 'idle', blocked: 'warn', running: 'active', done: 'ok', rejected: 'err', integrating: 'active', integrated: 'done', completed: 'done', conflict: 'err', 'tests-failed': 'err', failed: 'err', cancelled: 'off' };

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 4000) => (typeof value === 'string' ? value.slice(0, max) : '');
const first = (...values) => values.find((value) => value !== undefined && value !== null && value !== '');
const number = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
const stateOf = (value) => text(first(value?.status, value?.state), 40).toLowerCase();

/** The tone of a team's or a slice's state: idle / active / ok / done / warn / err / off. */
export const teamTone = (state) => TEAM_TONES[state] || 'idle';
export const sliceTone = (state) => SLICE_TONES[state] || 'idle';
/** Is a team over (Finished)? */
export const isFinishedTeam = (status) => FINISHED_TEAM.has(String(status || '').toLowerCase());

/** The open statuses a card offers a quick action on: a team that waits on the owner. Never a running team. */
export const QUICK_TEAM_STATUSES = Object.freeze(['needs_attention', 'ready']);
/** The quick actions of a card: Clean up & remove, Discard & remove, Discard. */
export const QUICK_ACTIONS = Object.freeze(['cleanup-merged', 'discard-remove', 'discard']);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

/**
 * A ready team whose work is on its base branch already (lib/teams/scheduler.js `onTargetOf`), or null: where
 * (`branch`), whether its worktrees and branches could go now (`clean`), and, in a team's detail, what keeps it from
 * being clean (uncommitted files per worktree, branches with commits the base branch lacks, a live worker, other).
 * Only for a ready team: any other status, or an answer without a branch, is null.
 */
export function onTargetOf(team) {
  const o = isObject(team?.alreadyOnTarget) ? team.alreadyOnTarget : null;
  if (!o || stateOf(team) !== 'ready' || team?.plan?.readOnly === true) return null;
  const branch = text(o.branch, 300);
  if (!branch) return null;
  const list = (value) => (Array.isArray(value) ? value.filter(isObject) : []);
  return {
    branch,
    head: text(o.head, 80),
    clean: o.clean === true,
    runs: count(o.runs),
    dirty: list(o.dirty).map((item) => ({ sliceId: text(item.sliceId, 128) || null, path: text(item.path, 1024), files: (Array.isArray(item.files) ? item.files : []).filter((f) => typeof f === 'string').slice(0, 50) })).filter((item) => item.path).slice(0, 20),
    unmerged: list(o.unmerged).map((item) => ({ sliceId: text(item.sliceId, 128) || null, branch: text(item.branch, 300), commits: (Array.isArray(item.commits) ? item.commits : []).filter((c) => typeof c === 'string').length })).filter((item) => item.branch).slice(0, 20),
    other: (Array.isArray(o.other) ? o.other : []).filter((line) => typeof line === 'string' && line).map((line) => line.slice(0, 600)).slice(0, 10),
  };
}

/** A row of the teams list. */
export function teamRow(team) {
  const t = isObject(team) ? team : {};
  const slices = Array.isArray(t.slices) ? t.slices.length : isObject(t.slices) ? Object.keys(t.slices).length : number(first(t.slices, t.sliceCount, t.slicesCount));
  const status = stateOf(t);
  const onTarget = onTargetOf(t);
  return {
    id: text(first(t.id, t.teamId), 128),
    title: text(first(t.title, t.plan?.title, t.name), 200),
    project: text(first(t.project, t.projectPath, t.plan?.projectPath), 1024),
    // A ready team whose work is on its base branch already says so instead of "Ready to land".
    status, tone: onTarget ? (onTarget.clean ? 'done' : 'warn') : teamTone(status),
    density: text(first(t.density, t.plan?.density), 40),
    slices: slices ?? null,
    createdAt: text(first(t.createdAt, t.created_at), 40),
    updatedAt: text(first(t.updatedAt, t.updated_at), 40),
    finished: isFinishedTeam(status),
    // Only a finished team the server said can go now (nothing of it on disk or in git, no live worker).
    removable: isFinishedTeam(status) && t.removable === true,
    onTarget,
    // An open team that waits on the owner: its live workers and what of it is on disk (null: not said).
    liveRuns: count(t.liveRuns),
    left: count(t.left),
  };
}

/**
 * The one quick action a card of the Open list offers, or null. Never on a running team, on a team with a live
 * worker or on one whose workers the server did not count; never without the capability its route needs.
 *   cleanup-merged   a ready team whose work is on its base branch already, clean (`teams-on-target`)
 *   discard-remove   needs attention or ready, nothing of it on disk or in git (`teams-quick-discard`)
 *   discard          needs attention or ready, with worktrees or branches (`teams-quick-discard`)
 * A ready team on its base branch that is not clean gets none: discarding it would say its landed work was given up.
 * @param {object} row  a teamRow
 * @param {{ has: (cap: string) => boolean }} caps
 */
export function quickActionOf(row, caps) {
  const has = (cap) => typeof caps?.has === 'function' && caps.has(cap);
  if (!row?.id || row.finished || !QUICK_TEAM_STATUSES.includes(row.status)) return null;
  if (row.onTarget) return row.onTarget.clean && has('teams-on-target') ? 'cleanup-merged' : null;
  if (!has('teams-quick-discard') || row.liveRuns !== 0 || row.left === null) return null;
  return row.left === 0 ? 'discard-remove' : 'discard';
}

/** The list, newest first, a team without an id left out. */
export function teamRows(teams) {
  return (Array.isArray(teams) ? teams : []).map(teamRow).filter((row) => row.id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** The list in two: the teams under way (Open) and the teams that are over (Finished), each newest first. */
export function splitTeams(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return { open: list.filter((row) => !row.finished), finished: list.filter((row) => row.finished) };
}

/** How many teams are under way (the rail's count): the Open list. A team that waits on the owner is under way. */
export function activeTeams(rows) {
  return splitTeams(rows).open.length;
}

/** The finished teams Clear finished removes (the server checks each again) and how many it leaves. */
export function clearableTeams(rows) {
  const { finished } = splitTeams(rows);
  const removable = finished.filter((row) => row.removable);
  return { removable, kept: finished.length - removable.length };
}

/** A closed team's removal view (lib/teams/scheduler.js `removalView`), or null when the answer has none. */
export function removalOf(team) {
  const r = isObject(team?.removal) ? team.removal : null;
  if (!r) return null;
  const left = (Array.isArray(r.left) ? r.left : []).filter(isObject).map((item) => ({
    sliceId: text(item.sliceId, 128) || null,
    path: text(item.path, 1024),
    branch: text(item.branch, 300),
    worktree: item.worktree === true,
    branchExists: item.branchExists === true,
  })).filter((item) => item.path || item.branch).slice(0, 200);
  return {
    removable: r.removable === true,
    code: text(r.code, 80) || null,
    next: REMOVAL_NEXT.includes(r.next) ? r.next : null,
    message: text(r.message, 1200),
    left,
  };
}

/** What a discard kept, and why (the scheduler's `cleanup.kept`, in the landing part of the answer). */
export function keptWork(team) {
  const cleanup = isObject(team?.landing?.cleanup) ? team.landing.cleanup : isObject(team?.cleanup) ? team.cleanup : {};
  return (Array.isArray(cleanup.kept) ? cleanup.kept : []).filter(isObject).map((item) => ({
    sliceId: text(item.sliceId, 128) || null,
    path: text(item.path, 1024),
    branch: text(item.branch, 300),
    reason: text(item.reason, 60),
    files: (Array.isArray(item.files) ? item.files : []).filter((f) => typeof f === 'string').slice(0, 20),
    commits: number(item.commits),
  })).slice(0, 100);
}

function sliceOf(raw, plan) {
  const s = isObject(raw) ? raw : {};
  const id = text(first(s.id, s.sliceId), 128);
  const planned = isObject(plan) ? plan : {};
  const status = stateOf(s) || 'planned';
  const ab = isObject(s.aheadBehind) ? s.aheadBehind : s;
  return {
    id,
    title: text(first(s.title, planned.title, id), 200),
    task: text(first(s.task, planned.task), 4000),
    agentRef: text(first(s.agentRef, s.agent_ref, planned.agentRef, planned.agent_ref), 200),
    status, tone: sliceTone(status),
    runId: text(first(s.runId, s.run_id), 128) || null,
    worktree: text(first(s.worktree, s.worktreePath, s.path), 1024),
    branch: text(first(s.branch, s.branchName), 300),
    ownedPaths: (Array.isArray(first(s.ownedPaths, s.owned, s.paths, planned.ownedPaths)) ? first(s.ownedPaths, s.owned, s.paths, planned.ownedPaths) : []).filter((p) => typeof p === 'string').slice(0, 200),
    dependsOn: (Array.isArray(first(s.dependsOn, planned.dependsOn)) ? first(s.dependsOn, planned.dependsOn) : []).filter((p) => typeof p === 'string'),
    ahead: number(first(ab.ahead, s.ahead)),
    behind: number(first(ab.behind, s.behind)),
    note: text(first(s.cleanup?.kept ? `Worktree kept: ${s.cleanup.kept.reason} (${s.cleanup.kept.path})` : null, s.error, s.reason, s.note, isObject(s.lastReport) ? s.lastReport.message : null), 600),
    updatedAt: text(first(s.updatedAt, s.updated_at), 40),
  };
}

/** The slices of a team, in the plan's order (a slice the plan does not name comes after). */
export function sliceRows(team) {
  const t = isObject(team) ? team : {};
  const planned = Array.isArray(t.plan?.slices) ? t.plan.slices.filter(isObject) : [];
  const stored = Array.isArray(t.slices) ? t.slices.filter(isObject) : isObject(t.slices) ? Object.entries(t.slices).map(([id, slice]) => ({ id, ...(isObject(slice) ? slice : {}) })) : [];
  const byId = new Map(stored.map((slice) => [text(first(slice.id, slice.sliceId), 128), slice]));
  const out = [];
  for (const plan of planned) {
    const id = text(plan.id, 128);
    if (!id) continue;
    out.push(sliceOf({ id, ...(byId.get(id) || {}) }, plan));
    byId.delete(id);
  }
  for (const [id, slice] of byId) if (id) out.push(sliceOf(slice, null));
  return out;
}

/** The integration branch: its state, where its head is, and the last test run on it. */
export function integrationOf(team) {
  const i = isObject(team?.integration) ? team.integration : {};
  const tests = isObject(first(i.tests, i.lastTest, i.test)) ? first(i.tests, i.lastTest, i.test) : null;
  const passed = tests ? (tests.ok === true || tests.passed === true || tests.status === 'passed' ? true : (tests.ok === false || tests.passed === false || tests.status === 'failed' ? false : null)) : null;
  return {
    state: stateOf(i),
    branch: text(first(i.branch, i.branchName), 300),
    head: text(first(i.head, i.commit), 80),
    lastGood: text(first(i.lastGood, i.last_good), 80),
    tests: tests ? {
      passed,
      command: Array.isArray(tests.command) ? tests.command.join(' ') : text(first(tests.command, tests.cmd), 600),
      exitCode: number(first(tests.exitCode, tests.code)),
      at: text(first(tests.at, tests.finishedAt, tests.createdAt), 40),
      commit: text(first(tests.commit, tests.head), 80),
      summary: text(first(tests.summary, tests.output, tests.tail), 2000),
    } : null,
  };
}

/** The answer of a landing whose bound values no longer hold: nothing moved, and `preview` is what holds now. */
export const LANDING_PREVIEW_STALE = 'LANDING_PREVIEW_STALE';
/**
 * Why Land is not offered, as the page says it (`agentsStudio.teams.landWhy.*`): the refusal codes of a landing
 * (lib/teams/landing.js), TESTS_NOT_PASSED in two (a team with a test command, and one without: NO_TEST_COMMAND), and
 * `other` for a refusal that came without a sentence. Any other code is said with the server's own `reason`.
 */
export const LAND_WHY = Object.freeze(['TESTS_NOT_PASSED', 'NO_TEST_COMMAND', 'NOT_FAST_FORWARD', 'NOTHING_TO_LAND', 'TEAM_NOT_READY', 'TARGET_NOT_FOUND', 'other']);
const LAND_WHY_CODES = new Set(['NOT_FAST_FORWARD', 'NOTHING_TO_LAND', 'TEAM_NOT_READY', 'TARGET_NOT_FOUND']);

/**
 * The English of the landing's strings (`agentsStudio.teams.land*` in i18n/en.json must equal it; the contract test
 * compares). The page says a string through its translator and falls back to this one, so the question that moves
 * the owner's branch never shows a key: `public/` reloads at any time, a locale file an older build left does not.
 */
export const LAND_COPY = Object.freeze({
  'agentsStudio.teams.landTip': 'Current tip',
  'agentsStudio.teams.landTipMissing': 'Branch not found',
  'agentsStudio.teams.landHead': 'Integration head',
  'agentsStudio.teams.landTests': 'Tests on this head',
  'agentsStudio.teams.landTestsNotPassed': 'Not passed',
  'agentsStudio.teams.landNoTestCommand': 'No test command',
  'agentsStudio.teams.landStale': 'The branch or the team\'s work changed since this dialog opened. Nothing was landed.',
  'agentsStudio.teams.landStaleAgain': 'These are the values now. Confirm again to land them, or cancel.',
  'agentsStudio.teams.landUntested': 'Land without tests',
  'agentsStudio.teams.landUntestedHelp': 'Your own decision: land work that no test verified',
  'agentsStudio.teams.landUntestedTitle': 'Land "{name}" without tests?',
  'agentsStudio.teams.landUntestedAsk': '{branch} will be moved to the team\'s integrated result.',
  'agentsStudio.teams.landUntestedWarn': 'This work was not verified by tests: no test run passed on this head. Landing it is your own decision.',
  'agentsStudio.teams.landWhy.TESTS_NOT_PASSED': 'Land is not offered: the tests have not passed on the integration head.',
  'agentsStudio.teams.landWhy.NO_TEST_COMMAND': 'Land is not offered: this team has no test command, so no test verified its work.',
  'agentsStudio.teams.landWhy.NOT_FAST_FORWARD': 'Land is not offered: {branch} has commits the team\'s work lacks, so it cannot be moved forward to it.',
  'agentsStudio.teams.landWhy.NOTHING_TO_LAND': 'Nothing to land: {branch} already has everything the team integrated.',
  'agentsStudio.teams.landWhy.TEAM_NOT_READY': 'Land is not offered yet: not every slice is joined on the integration branch.',
  'agentsStudio.teams.landWhy.TARGET_NOT_FOUND': 'Land is not offered: the branch {branch} is not in this project.',
  'agentsStudio.teams.landWhy.other': 'Land is not offered for this team right now.',
});

/** A string of LAND_COPY with its values put in ('' for a key it does not have). */
export function landCopy(key, params = null) {
  const said = typeof LAND_COPY[key] === 'string' ? LAND_COPY[key] : '';
  return said.replace(/\{(\w+)\}/g, (whole, name) => (params && params[name] !== undefined && params[name] !== null ? String(params[name]) : whole));
}

/** A commit id as the page shows it: its first nine characters. */
export const shortHash = (commit) => String(commit || '').slice(0, 9);

/**
 * What a landing sent now would move (`landing.preview` of a team's answer, or the `preview` of a stale refusal), or
 * null when the answer has none (a server from before it). A commit id is kept whole or not at all: it is sent back
 * as it came. `canLand` holds only with a target branch and both heads, because those are what the request binds.
 */
export function landingPreviewOf(raw) {
  if (!isObject(raw)) return null;
  const whole = (value, max) => (typeof value === 'string' && value && value.length <= max ? value : null);
  const targetBranch = whole(raw.targetBranch, 300);
  const head = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value : null;
  const targetHead = head(raw.targetHead);
  const integrationHead = head(raw.integrationHead);
  return {
    targetBranch: targetBranch || '',
    targetHead,
    integrationHead,
    testCommand: (Array.isArray(raw.testCommand) ? raw.testCommand.filter((part) => typeof part === 'string').join(' ').slice(0, 600) : text(raw.testCommand, 600)) || null,
    testsPassedOnHead: raw.testsPassedOnHead === true,
    canLand: raw.canLand === true && raw.testsPassedOnHead === true && !!raw.testCommand && !!targetBranch && !!targetHead && !!integrationHead,
    code: text(raw.code, 80) || null,
    reason: text(raw.reason, 600),
  };
}

/**
 * Why a landing with this preview is not offered, or null (no preview, or it can land): the refusal's `code`, the
 * page's sentence for it (`key` with its `params`) or, for a code the page has no sentence for, the server's own
 * (`text`).
 */
export function landWhyOf(preview) {
  if (!preview || preview.canLand) return null;
  const code = preview.code;
  const word = code === 'TESTS_NOT_PASSED' ? (preview.testCommand ? 'TESTS_NOT_PASSED' : 'NO_TEST_COMMAND')
    : LAND_WHY_CODES.has(code) ? code
      : preview.reason ? null : 'other';
  return {
    code,
    key: word ? `agentsStudio.teams.landWhy.${word}` : null,
    params: { branch: preview.targetBranch },
    text: word ? '' : preview.reason,
    // A team still under way, or one with nothing left to land, is the usual course; the rest is in the owner's way.
    tone: code === 'TEAM_NOT_READY' || code === 'NOTHING_TO_LAND' ? 'info' : 'warn',
  };
}

/**
 * What the owner may confirm with this preview: 'land' (it can land as it is), 'untested' (only when asked for:
 * the one refusal is TESTS_NOT_PASSED and there is a branch and both heads to bind), or null (nothing).
 */
export function landOfferOf(preview, { untested = false } = {}) {
  if (!preview) return null;
  if (preview.canLand) return 'land';
  if (untested && !preview.commandChanged && preview.code === 'TESTS_NOT_PASSED' && preview.targetBranch && preview.targetHead && preview.integrationHead) return 'untested';
  return null;
}

/**
 * The body of the land request for a preview: the branch and the two heads the owner was shown, and `allowUntested`
 * only for the untested offer (never for a preview that can land as it is). null: nothing may be sent.
 */
export function landRequest(preview, { untested = false } = {}) {
  const offer = landOfferOf(preview, { untested });
  if (!offer) return null;
  const body = { targetBranch: preview.targetBranch, expectedTargetHead: preview.targetHead, expectedIntegrationHead: preview.integrationHead };
  if (offer === 'untested') body.allowUntested = true;
  return body;
}

/** Was this landing refused because what it was bound to no longer holds? */
export const isStaleLanding = (error) => error?.code === LANDING_PREVIEW_STALE;
/** The fresh preview a stale refusal carries (`preview` in the refusal's body), or null. */
export const stalePreviewOf = (error) => (isStaleLanding(error) ? landingPreviewOf(error?.body?.preview ?? error?.preview) : null);

/**
 * The question of a landing, as the dialog draws it: its title, the lines before the facts, the facts (the target
 * branch, its tip, the integration head, the tests on that head) and the lines after, and the button that confirms
 * (none when nothing may be confirmed). The facts are the preview's own values: the same ones `landRequest` sends.
 * @param {object} o
 * @param {object|null} o.preview   landingPreviewOf(...), or null on a server without one
 * @param {'land'|'untested'|null} o.offer
 * @param {boolean} [o.stale]       a landing was just refused as stale: this preview is the fresh one
 * @param {string} [o.name]         the team's title
 * @param {string} [o.branch]       the branch to name when there is no preview
 * @param {string} [o.failedOn]     the commit the last test run failed on (the integration's record), if it failed
 */
export function landQuestionOf({ preview = null, offer = null, stale = false, name = '', branch = '', failedOn = '' } = {}) {
  // Every key is written out whole: the contract test reads the keys the Studio says from its modules' text.
  const untested = offer === 'untested';
  const line = (id, key, { params = null, text: said = '', tone = null } = {}) => ({ id, key, params, text: said, tone });
  const before = [];
  if (stale) before.push(line('stale', 'agentsStudio.teams.landStale', { tone: 'warn' }));
  if (stale && offer) before.push(line('again', 'agentsStudio.teams.landStaleAgain'));
  if (offer) before.push(line('ask', untested ? 'agentsStudio.teams.landUntestedAsk' : 'agentsStudio.teams.landAsk', { params: { branch: preview?.targetBranch || branch } }));
  const fact = (id, label, value, { shown = value, missing = null, chip = null } = {}) => ({ id, label, value, shown, missing, chip });
  const facts = !preview ? [] : [
    fact('target', 'agentsStudio.teams.target', preview.targetBranch),
    fact('tip', 'agentsStudio.teams.landTip', preview.targetHead, { shown: shortHash(preview.targetHead), missing: 'agentsStudio.teams.landTipMissing' }),
    fact('head', 'agentsStudio.teams.landHead', preview.integrationHead, { shown: shortHash(preview.integrationHead) }),
    fact('tests', 'agentsStudio.teams.landTests', null, {
      shown: '',
      chip: preview.testsPassedOnHead ? { key: 'agentsStudio.teams.testsPassed', tone: 'ok' }
        : !preview.testCommand ? { key: 'agentsStudio.teams.landNoTestCommand', tone: 'warn' }
          : failedOn && failedOn === preview.integrationHead ? { key: 'agentsStudio.teams.testsFailed', tone: 'err' } : { key: 'agentsStudio.teams.landTestsNotPassed', tone: 'warn' },
    }),
  ];
  const after = [];
  if (untested) after.push(line('untested', 'agentsStudio.teams.landUntestedWarn', { tone: 'warn' }));
  else if (offer) after.push(line('refuses', 'agentsStudio.teams.landRefuses'));
  else {
    const why = landWhyOf(preview);
    if (why) after.push(line('why', why.key, { params: why.params, text: why.text, tone: why.tone === 'warn' ? 'warn' : null }));
  }
  return {
    title: { key: untested ? 'agentsStudio.teams.landUntestedTitle' : 'agentsStudio.teams.landTitle', params: { name } },
    before, facts, after,
    confirm: untested ? { key: 'agentsStudio.teams.landUntested', kind: 'danger' } : offer ? { key: 'agentsStudio.teams.land', kind: 'primary' } : null,
  };
}

/**
 * One landing, from its question to its answer. `ask({ preview, offer, stale })` puts the question to the owner and
 * answers 'go' or anything else; `send(body)` posts the request. The request carries exactly the preview that was
 * confirmed. A
 * stale refusal lands nothing and is never sent again by itself: the question is asked again with the fresh preview
 * (which may offer nothing any more: then it only says why). Any other refusal is thrown.
 * @returns {Promise<{ outcome: 'landed'|'cancelled'|'blocked', preview: object|null, stale: boolean, body?: object, out?: object }>}
 */
export async function landWithPreview({ preview = null, untested = false, ask, send }) {
  let shown = preview;
  let stale = false;
  for (;;) {
    const offer = landOfferOf(shown, { untested });
    const answer = await ask({ preview: shown, offer, stale });
    if (!offer) return { outcome: 'blocked', preview: shown, stale };
    if (answer !== 'go') return { outcome: 'cancelled', preview: shown, stale };
    const body = landRequest(shown, { untested });
    try {
      return { outcome: 'landed', preview: shown, stale, body, out: await send(body) };
    } catch (error) {
      const fresh = stalePreviewOf(error);
      if (!fresh) throw error;
      shown = fresh;
      stale = true;
    }
  }
}

/** The landing: whether the team's result reached the owner's branch, and how. */
export function landingOf(team) {
  const l = isObject(team?.landing) ? team.landing : {};
  // The scheduler keeps the landing git made (`landed`: targetBranch, mode, mergeCommit, to, at) and the last refusal
  // (`refused`: code, message, at) as records of their own.
  const landed = isObject(l.landed) ? l.landed : {};
  const refused = isObject(l.refused) ? l.refused : {};
  const str = (value) => (typeof value === 'string' ? value : null);
  return {
    state: stateOf(l),
    targetBranch: text(first(str(l.targetBranch), str(landed.targetBranch), str(l.target), str(team?.baseBranch)), 300),
    mode: text(first(str(l.mode), str(landed.mode)), 20),
    commit: text(first(str(l.commit), str(l.head), str(landed.mergeCommit), str(landed.to)), 80),
    at: text(first(str(l.at), str(l.landedAt), str(l.finishedAt), str(landed.at)), 40),
    error: text(first(str(l.error), str(l.reason), str(refused.message)), 600),
    // What a landing sent now would move (null: a server from before the preview).
    preview: landingPreviewOf(l.preview),
  };
}

/** The claims: which slice holds which path. */
export function claimRows(team) {
  const claims = Array.isArray(team?.claims) ? team.claims : [];
  return claims.filter(isObject).map((claim) => ({
    path: text(first(claim.path, claim.glob, claim.resource, claim.key), 1024),
    sliceId: text(first(claim.sliceId, claim.slice, claim.owner), 128),
  })).filter((row) => row.path).slice(0, 500);
}

/** The team's events and messages as one feed, newest last, the last `limit` of them. */
export function feedItems(team, limit = 100) {
  const rows = [];
  const take = (list, kindWord) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isObject(item)) continue;
      const body = first(item.text, item.body, item.message, item.summary, item.data?.text, item.data?.summary);
      rows.push({
        seq: number(first(item.seq, item.id)),
        kind: text(first(item.kind, item.type, item.event, kindWord), 80),
        message: kindWord === 'message' || item.kind === 'message' || item.type === 'message',
        at: text(first(item.at, item.createdAt, item.created_at, item.time), 40),
        from: text(first(item.fromSlice, item.from, item.sender, item.sliceId, item.slice, item.runId, item.author), 200),
        text: typeof body === 'string' ? body.slice(0, 2000) : '',
      });
    }
  };
  take(team?.events, 'event');
  take(team?.messages, 'message');
  rows.sort((a, b) => String(a.at).localeCompare(String(b.at)) || (a.seq ?? 0) - (b.seq ?? 0));
  return rows.slice(-Math.max(1, limit));
}

/** One team as the page draws it. */
export function teamView(team) {
  const row = teamRow(team);
  const slices = sliceRows(team);
  const integration = integrationOf(team);
  const readOnly = team?.plan?.readOnly === true;
  // A finished team: the server's look at git and the disk (null from a server without it: nothing is offered).
  const removal = row.finished ? removalOf(team) : null;
  const leftWith = (next) => !!removal && !removal.removable && removal.next === next && removal.left.length > 0;
  const landing = landingOf(team);
  const preview = landing.preview;
  const checked = team?.integration?.tests;
  if (preview?.canLand && checked && (checked.ok === false || checked.commit && checked.commit !== preview.integrationHead ||
      checked.command !== undefined && JSON.stringify(checked.command) !== JSON.stringify(team.landing.preview.testCommand))) {
    preview.canLand = false;
    preview.testsPassedOnHead = false;
    preview.code = 'TESTS_NOT_PASSED';
    preview.commandChanged = true;
  }
  // A team that can still be landed from here: not read-only, not over, not on its base branch already.
  const landable = !readOnly && !row.finished && !SETTLED_TEAM.has(row.status) && !row.onTarget;
  return {
    ...row,
    slices,
    readOnly,
    removal,
    kept: keptWork(team),
    // Landed, its worktrees and branches still there: the owner cleans them up (merged and clean, or nothing goes).
    canCleanup: !readOnly && team?.removal?.safeToClean !== false && (row.status === 'landed' || row.status === 'merged') && leftWith('cleanup'),
    // Discarded (or failed) with work kept: the owner deletes it with a forced discard.
    canForceDiscard: !readOnly && ['discarded', 'cancelled', 'failed'].includes(row.status) && leftWith('force_discard'),
    // Nothing of it is left and no worker lives: its record can go.
    canRemove: row.finished && removal?.removable === true,
    baseBranch: text(first(team?.baseBranch, team?.plan?.baseBranch), 300),
    baseCommit: text(first(team?.baseCommit, team?.plan?.baseCommit), 80),
    integration, landing, claims: claimRows(team), feed: feedItems(team),
    // What the scheduler waits on the owner for (status `needs_attention`): its sentence, shown as text.
    attention: text(isObject(team?.attention) ? first(team.attention.message, team.attention.code) : team?.attention, 600),
    // No branch movement without the reviewed heads and current test evidence.
    canLand: !!preview && landable && preview.canLand,
    // The preview of a team that can still be landed from here (null: none, or the team is over or on its branch).
    landPreview: preview && landable ? preview : null,
    // Why Land is not offered, in the page's words (null: it is offered, there is no preview, or the team is over).
    landWhy: preview && landable ? landWhyOf(preview) : null,
    // The tests are all that is in the way: landing untested work is offered apart, as the owner's own decision.
    canLandUntested: !!preview && landable && landOfferOf(preview, { untested: true }) === 'untested',
    // A team that reached the owner's branch, or is on its way there, is not thrown away from here; neither is one
    // whose work is on its base branch already (a discard would record its landed work as given up).
    canDiscard: !!row.id && !SETTLED_TEAM.has(row.status) && team?.removed !== true && !row.onTarget,
    // Its work is on its base branch already and nothing would be lost: Clean up & remove.
    canCleanupMerged: !!row.onTarget && row.onTarget.clean,
    sliceCounts: slices.reduce((acc, slice) => { acc[slice.tone] = (acc[slice.tone] || 0) + 1; return acc; }, {}),
  };
}
