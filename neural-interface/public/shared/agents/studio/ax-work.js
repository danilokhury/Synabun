import { keyOf } from './ax-views.js';
import { isTerminal } from './ax-runs.js';
import { teamDetailOf } from './ax-api.js';

const prefix = 'agentsStudio.work.';
export const WORK_COPY = Object.freeze({
  'agentsStudio.work.title': 'Work',
  'agentsStudio.work.needsYou': 'Needs you',
  'agentsStudio.work.active': 'Active',
  'agentsStudio.work.inReview': 'In review',
  'agentsStudio.work.finished': 'Finished',
  'agentsStudio.work.task': 'Task',
  'agentsStudio.work.progress': 'Progress',
  'agentsStudio.work.who': 'Project / workers',
  'agentsStudio.work.oneWorker': '1 worker',
  'agentsStudio.work.teamOf': 'Team of {count}',
  'agentsStudio.work.noWorkers': 'No workers',
  'agentsStudio.work.noProject': 'Project unavailable',
  'agentsStudio.work.untitled': 'Untitled task',
  'agentsStudio.work.answer': 'Answer',
  'agentsStudio.work.openTask': 'Open task',
  'agentsStudio.work.viewProgress': 'View progress',
  'agentsStudio.work.reviewLand': 'Review and land on {branch}',
  'agentsStudio.work.readReport': 'Read report',
  'agentsStudio.work.viewOutcome': 'View outcome',
  'agentsStudio.work.waiting': 'Waiting for your answer.',
  'agentsStudio.work.waitingOn': 'Waiting for your answer on {subject}.',
  'agentsStudio.work.permission': 'A worker needs your permission.',
  'agentsStudio.work.decision': 'A worker is waiting for your decision.',
  'agentsStudio.work.failedPart': '{part} could not finish.',
  'agentsStudio.work.failedTests': '{part} tests failed.',
  'agentsStudio.work.failedTestsSafe': '{part} tests failed. {other} changes are safe.',
  'agentsStudio.work.failedTask': 'The worker could not finish.',
  'agentsStudio.work.teamFailed': 'The team could not finish.',
  'agentsStudio.work.noCommand': '{count} parts joined. No test command set.',
  'agentsStudio.work.noCommandOne': '1 part joined. No test command set.',
  'agentsStudio.work.noCommandUnknown': 'No test command set.',
  'agentsStudio.work.noPass': 'Current commit has no passing check.',
  'agentsStudio.work.branchMissing': 'The destination branch {branch} is missing.',
  'agentsStudio.work.branchMoved': 'The destination branch {branch} has moved.',
  'agentsStudio.work.landingBlocked': 'The team cannot land its changes yet.',
  'agentsStudio.work.previewMissing': 'Landing checks are unavailable.',
  'agentsStudio.work.attention': 'The team needs your attention.',
  'agentsStudio.work.partial': '{arrived} reports arrived. {missing} reviewers returned none.',
  'agentsStudio.work.partialOneMissing': '{arrived} reports arrived. 1 reviewer returned none.',
  'agentsStudio.work.partialOneArrived': '1 report arrived. {missing} reviewers returned none.',
  'agentsStudio.work.partialOneEach': '1 report arrived. 1 reviewer returned none.',
  'agentsStudio.work.reportsUnknown': 'Review finished. Report availability is unconfirmed.',
  'agentsStudio.work.reportsReady': 'Review finished. All {count} reports available.',
  'agentsStudio.work.reportReady': 'Review finished. The report is available.',
  'agentsStudio.work.onBranch': 'Changes are on {branch}. Check the remaining work.',
  'agentsStudio.work.landedCheck': 'Changes landed. Check whether anything remains.',
  'agentsStudio.work.copies': 'Landed on {branch}. {count} working copies remain.',
  'agentsStudio.work.copy': 'Landed on {branch}. 1 working copy remains.',
  'agentsStudio.work.dirty': '{part} has {count} uncommitted files.',
  'agentsStudio.work.dirtyOne': '{part} has 1 uncommitted file.',
  'agentsStudio.work.landed': 'Changes landed and working copies were removed.',
  'agentsStudio.work.discarded': 'The task was discarded.',
  'agentsStudio.work.discardedCheck': 'The task was discarded. Check whether anything remains.',
  'agentsStudio.work.working': 'Work is in progress.',
  'agentsStudio.work.workingPart': '{part} is in progress.',
  'agentsStudio.work.workingJoined': '{count} parts joined. {part} in progress.',
  'agentsStudio.work.workingJoinedOne': '1 part joined. {part} in progress.',
  'agentsStudio.work.ready': 'Checks passed. Ready to land on {branch}.',
  'agentsStudio.work.queued': 'Waiting for a worker to start.',
  'agentsStudio.work.paused': 'Work is paused.',
  'agentsStudio.work.idle': 'The worker is waiting for more work.',
  'agentsStudio.work.stopped': 'Work stopped.',
  'agentsStudio.work.completed': 'Work finished.',
  'agentsStudio.work.reportKept': 'Work finished. The report is available.',
  'agentsStudio.work.loading': 'Loading tasks',
  'agentsStudio.work.empty': 'Nothing needs an answer or review',
  'agentsStudio.work.missingTeams': 'Team tasks are unavailable.',
  'agentsStudio.work.missingRuns': 'Worker tasks and questions are unavailable.',
  'agentsStudio.work.missingDetails': 'Some team details are unavailable.',
  'agentsStudio.work.offline': 'Connection lost. Reconnect to update tasks.',
  'agentsStudio.work.retry': 'Retry connection',
  'agentsStudio.work.refresh': 'Refresh tasks',
  'agentsStudio.work.capped': 'Showing the latest 500 worker records. Earlier tasks may be missing.',
  'agentsStudio.work.freeText': 'Your answer',
  'agentsStudio.work.custom': 'Another answer',
  'agentsStudio.work.yes': 'Yes',
  'agentsStudio.work.no': 'No',
  'agentsStudio.work.submit': 'Send answer',
  'agentsStudio.work.sent': 'Answer sent.',
  'agentsStudio.work.stale': 'This question was answered elsewhere or closed.',
  'agentsStudio.work.answerFailed': 'The answer could not be sent. Try again.',
  'agentsStudio.work.answerUnsupported': 'This server cannot accept an answer here.',
  'agentsStudio.work.required': 'Answer each required question.',
});

const groups = ['needs-you', 'active', 'in-review', 'finished'];
// Priority within Needs you. The request time breaks ties across teams and workers.
const rank = { question: 0, permission: 0, decision: 0, failed: 1, verification: 2, blocked: 2, partial: 3, housekeeping: 4 };
const text = value => typeof value === 'string' ? value.trim() : '';
const date = value => typeof value === 'number' ? value : Date.parse(value) || 0;
const terminal = run => run?.terminal === true || isTerminal(run?.state);
const memberTeam = run => run.team?.teamId || run.teamId;
const byCreated = (a, b) => date(a.createdAt) - date(b.createdAt);
const nameOf = part => part.title || part.id;
const joined = part => part.phase === 'integrated' || part.status === 'integrated';

function decision(group, state, reason, action, params = {}, at = null) {
  return { group, state, reason: { key: prefix + reason, params }, primary: { action: action === 'answer' ? 'answer' : 'open', key: prefix + action }, at };
}
const needs = (state, reason, params, at, action = 'openTask') => decision('needs-you', state, reason, action, params, at);
const active = (reason, params) => decision('active', 'working', reason, 'viewProgress', params);
const review = (state, reason, action, params) => decision('in-review', state, reason, action, params);
const finished = reason => decision('finished', 'settled', reason, 'viewOutcome');

function waiting(runs, now) {
  const requests = [];
  for (const run of runs) {
    if (terminal(run)) continue;
    for (const p of run.pending || []) {
      if (!p?.requestId || (p.expiresAt && date(p.expiresAt) && date(p.expiresAt) <= now)) continue;
      requests.push({ run, p, createdAt: p.createdAt || run.createdAt });
    }
  }
  const first = requests.sort(byCreated)[0];
  if (first) {
    const { run, p, createdAt } = first;
    if (p.kind !== 'question') return needs('permission', 'permission', {}, createdAt);
    const q = p.questions?.[0] || p.input?.questions?.[0] || Object.values(p.input?.requestedSchema?.properties || {})[0];
    const subject = text(q?.header || q?.title || q?.question || q?.text).replace(/[.?!]+$/, '');
    return { ...needs('question', subject ? 'waitingOn' : 'waiting', { subject }, createdAt, 'answer'),
      question: { runId: run.runId, provider: run.provider, pending: p } };
  }
  const pending = runs.find(run => !terminal(run) && (run.state === 'awaiting_permission' || run.state === 'awaiting_route'
    || run.turnState === 'needs_input' || (run.state === 'idle' && ['needs_input', 'blocked'].includes(run.outcome || run.lastResult?.status))));
  return pending ? needs('decision', 'decision', {}, pending.turns?.at(-1)?.endedAt) : null;
}

function hasReport(run) {
  const result = run?.lastResult || run?.turns?.at(-1)?.result;
  const outcome = result?.status || run?.outcome;
  const final = outcome === 'done' || (!outcome && run?.state === 'completed');
  return final && !!(text(result?.summary || run?.summary) || result?.json != null || result?.files?.length);
}

function runDecision(run, now) {
  const wait = waiting([run], now);
  if (wait) return wait;
  switch (run.state) {
    case 'failed':
    case 'interrupted': return needs('failed', 'failedTask', {}, run.finishedAt);
    case 'stopped': return finished('stopped');
    case 'completed': return finished(hasReport(run) ? 'reportKept' : 'completed');
    case 'idle': return hasReport(run) ? finished('reportKept') : active('idle');
    case 'queued': return active('queued');
    case 'suspended': return active('paused');
    default: return active('working');
  }
}

// A closed read-only team has no per-part projection in the list. Count only
// identifiable final workers. Missing history cannot prove that a report never arrived.
function reports(team, parts, members, workers) {
  const closed = team.status === 'completed';
  if (!closed && !team.plan?.readOnly) return null;
  let observations;
  if (parts.length) {
    observations = parts.map(part => {
      const run = members.find(r => r.runId === part.runId) || part.run;
      if (run && terminal(run)) return hasReport(run);
      if (!part.runId && part.phase === 'failed') return false;
      return undefined;
    });
    if (!closed && parts.some(p => !['failed', 'completed', 'cancelled'].includes(p.phase) && !terminal(p.run))) return null;
  } else if (closed) {
    const byPart = new Map();
    for (const r of members) {
      const id = r.team?.sliceId;
      if (id) byPart.set(id, byPart.has(id) ? null : r);
    }
    observations = [...byPart.values()].map(r => r && terminal(r) ? hasReport(r) : undefined);
  } else return null;
  if (!workers || observations.length !== workers || observations.includes(undefined)) {
    return closed ? review('report', 'reportsUnknown', 'readReport') : needs('partial', 'reportsUnknown', {}, team.attention?.at, 'readReport');
  }
  const arrived = observations.filter(Boolean).length;
  const missing = workers - arrived;
  if (!missing) return review('report', workers === 1 ? 'reportReady' : 'reportsReady', 'readReport', { count: workers });
  const key = arrived === 1 ? (missing === 1 ? 'partialOneEach' : 'partialOneArrived') : (missing === 1 ? 'partialOneMissing' : 'partial');
  return needs('partial', key, { arrived, missing }, team.attention?.at, 'readReport');
}

function landing(team, parts) {
  const target = team.alreadyOnTarget;
  const branch = target?.branch || team.landing?.landed?.targetBranch || team.baseBranch;
  const dirty = target?.dirty?.find(item => item.files?.length);
  if (dirty) {
    const part = parts.find(p => p.id === dirty.sliceId);
    // The scheduler returns at most 50 file names.
    if (part && dirty.files.length < 50) return needs('housekeeping', dirty.files.length === 1 ? 'dirtyOne' : 'dirty', { part: nameOf(part), count: dirty.files.length });
  }
  if (team.removable || team.removal?.removable || team.landing?.cleanup?.complete || (target && team.left === 0)) return finished('landed');
  const left = team.removal?.left || [];
  const copies = left.filter(item => item.worktree).length;
  if (branch && copies) return needs('housekeeping', copies === 1 ? 'copy' : 'copies', { branch, count: copies }, team.landing?.landed?.at);
  return needs('housekeeping', branch ? 'onBranch' : 'landedCheck', { branch }, team.landing?.landed?.at);
}

function ready(team, parts) {
  const p = team.landing?.preview;
  if (!p) return needs('blocked', 'previewMissing');
  const branch = p.targetBranch;
  // Older previews checked the commit but not the command. Both are visible in the detail.
  const checked = team.integration?.tests;
  const differentCommand = checked && checked.command !== undefined && JSON.stringify(checked.command) !== JSON.stringify(p.testCommand);
  if (p.canLand === true && p.testsPassedOnHead === true && p.testCommand && !differentCommand && branch) {
    return review('ready', 'ready', 'reviewLand', { branch });
  }
  if (p.code === 'TEAM_NOT_READY') return active('working');
  if (p.code === 'TESTS_NOT_PASSED' || p.code === 'NO_TEST_COMMAND' || p.canLand === true) {
    const count = parts.filter(joined).length;
    const reason = p.testCommand ? 'noPass' : count === 1 ? 'noCommandOne' : count ? 'noCommand' : 'noCommandUnknown';
    const at = team.events?.findLast(e => e.event === 'team_ready')?.at;
    return needs('verification', reason, { count }, at);
  }
  const reason = { NOT_FAST_FORWARD: 'branchMoved', TARGET_NOT_FOUND: 'branchMissing', NOTHING_TO_LAND: 'onBranch' }[p.code];
  return needs('blocked', (branch && reason) || 'landingBlocked', { branch });
}

function teamDecision(team, parts, members, workers, now) {
  const wait = waiting(members, now);
  if (wait) return wait;
  if (['landed', 'merged'].includes(team.status) || team.alreadyOnTarget?.branch) return landing(team, parts);
  if (['discarded', 'cancelled'].includes(team.status)) return team.removable === false ? needs('housekeeping', 'discardedCheck') : finished('discarded');
  const report = reports(team, parts, members, workers);
  if (report) return report;
  if (team.status === 'needs_attention' || team.status === 'failed') {
    const failed = parts.find(p => ['tests_failed', 'tests-failed'].includes(p.phase) || p.status === 'tests-failed') ||
      parts.find(p => p.id === team.attention?.sliceId || ['failed', 'rejected', 'conflict'].includes(p.phase));
    if (!failed) return needs('failed', team.status === 'failed' ? 'teamFailed' : 'attention', {}, team.attention?.at);
    const tests = failed.phase === 'tests_failed' || failed.status === 'tests-failed' || failed.lastReport?.code === 'TESTS_FAILED';
    const rollback = failed.lastReport?.report;
    const integration = team.integration;
    const expected = rollback?.before || integration?.lastGood;
    const restored = rollback?.clean !== false && !integration?.moved &&
      (integration?.head && expected ? integration.head === expected : rollback?.clean === true);
    const other = restored ? parts.find(p => p !== failed && joined(p)) : null;
    return needs('failed', tests ? (other ? 'failedTestsSafe' : 'failedTests') : 'failedPart',
      { part: nameOf(failed), other: other && nameOf(other) }, failed.lastReport?.at || team.attention?.at);
  }
  if (team.status === 'ready') return ready(team, parts);
  const work = parts.find(p => ['working', 'finishing', 'dispatched'].includes(p.phase));
  if (!work) return active('working');
  const count = team.plan?.readOnly ? 0 : parts.filter(joined).length;
  return active(count === 1 ? 'workingJoinedOne' : count ? 'workingJoined' : 'workingPart', { count, part: nameOf(work) });
}

export function buildWork({ teams, teamDetails = {}, runs, now = 0 } = {}) {
  const time = typeof now === 'string' ? Date.parse(now) : Number(now);
  const grouped = groups.map(id => ({ id, tasks: [] }));
  teams = Array.isArray(teams) ? teams : null;
  runs = Array.isArray(runs) ? runs : null;
  const missing = [...(teams ? [] : ['teams']), ...(runs ? [] : ['runs'])];
  const memberOfPart = new Map();
  const members = new Map();
  function add(base, result) {
    const { group, at, ...fields } = result;
    grouped.find(g => g.id === group).tasks.push({ ...base, ...fields, at: at || base.createdAt });
  }
  const details = new Map();
  for (const [id, raw] of teamDetails instanceof Map ? teamDetails : Object.entries(teamDetails || {})) {
    const detail = raw?.team ? teamDetailOf(raw) : raw;
    details.set(id, detail);
    for (const part of Array.isArray(detail?.slices) ? detail.slices : []) if (part.runId) memberOfPart.set(part.runId, id);
  }
  for (const r of runs || []) {
    if (!r?.runId) continue;
    const owner = memberTeam(r) || memberOfPart.get(r.runId);
    if (owner) {
      if (!members.has(owner)) members.set(owner, []);
      members.get(owner).push(r);
      continue;
    }
    add({ id: 'run-' + r.runId, kind: 'run', title: r.title || text(r.task).split('\n')[0], project: r.project || r.cwd || '',
      workers: 1, createdAt: r.createdAt || '', open: { type: 'run', runId: r.runId, agent: keyOf(r.agentPin) } }, runDecision(r, time));
  }
  for (const row of teams || []) {
    if (!row?.id) continue;
    const team = { ...row, ...details.get(row.id) };
    team.left ??= row.left;
    const parts = Array.isArray(team.slices) ? team.slices : [];
    const workers = Array.isArray(team.slices) ? parts.length : Number.isInteger(row.slices) ? row.slices : 0;
    const current = members.get(row.id) || [];
    const known = new Set(current.map(r => r.runId));
    // A detail can still see its current worker after it falls outside the roster.
    const projected = parts.flatMap(p => p.run && !known.has(p.run.runId) ? [p.run] : []);
    add({ id: 'team-' + row.id, kind: 'team', title: row.title || '', project: row.project || '', workers, createdAt: row.createdAt || '',
      open: { type: 'team', teamId: row.id } }, teamDecision(team, parts, [...current, ...projected], workers, time));
  }
  for (const g of grouped) {
    g.tasks.sort((a, b) => (g.id === 'needs-you' ? rank[a.state] - rank[b.state] || date(a.at) - date(b.at) : date(b.at) - date(a.at))
      || byCreated(a, b) || a.id.localeCompare(b.id));
  }
  return { groups: grouped, counts: { needsYou: grouped[0].tasks.length }, coverage: { runsCapped: (runs?.length || 0) >= 500, missing } };
}
