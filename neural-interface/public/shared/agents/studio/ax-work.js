import { keyOf, agentKeyText } from './ax-views.js';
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
  'agentsStudio.work.answer': 'Answer question',
  'agentsStudio.work.openTask': 'Open task',
  'agentsStudio.work.viewProgress': 'View progress',
  'agentsStudio.work.reviewLand': 'Land changes',
  'agentsStudio.work.readReport': 'Read report',
  'agentsStudio.work.viewOutcome': 'View outcome',
  'agentsStudio.work.waiting': 'Waiting for your answer.',
  'agentsStudio.work.waitingOn': 'Waiting for your answer on {subject}.',
  'agentsStudio.work.permission': 'A worker needs your permission.',
  'agentsStudio.work.decision': 'A worker is waiting for your decision.',
  'agentsStudio.work.failedPart': '{part} could not finish.',
  'agentsStudio.work.failedTests': '{part} tests failed.',
  'agentsStudio.work.failedTestsSafe': '{part} tests failed. {other} changes are safe.',
  'agentsStudio.work.failedTask': 'Failed',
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
  'agentsStudio.work.landed': 'Landed',
  'agentsStudio.work.discarded': 'Discarded',
  'agentsStudio.work.discardedCheck': 'The record cannot be removed yet. Check what remains.',
  'agentsStudio.work.working': 'Running',
  'agentsStudio.work.workingPart': '{part} is in progress.',
  'agentsStudio.work.workingJoined': '{count} parts joined. {part} in progress.',
  'agentsStudio.work.workingJoinedOne': '1 part joined. {part} in progress.',
  'agentsStudio.work.ready': 'Checks passed. Ready to land on {branch}.',
  'agentsStudio.work.queued': 'Queued',
  'agentsStudio.work.paused': 'Paused',
  'agentsStudio.work.idle': 'Available for follow-up',
  'agentsStudio.work.stopped': 'Stopped',
  'agentsStudio.work.completed': 'Completed',
  'agentsStudio.work.reportKept': 'Finished',
  'agentsStudio.work.loading': 'Loading workers and teams…',
  'agentsStudio.work.empty': 'You’re all caught up',
  'agentsStudio.work.missingTeams': 'Team tasks are unavailable.',
  'agentsStudio.work.missingRuns': 'Worker tasks and questions are unavailable.',
  'agentsStudio.work.missingDetails': 'Some team details are unavailable.',
  'agentsStudio.work.offline': 'Connection lost. Reconnect to update tasks.',
  'agentsStudio.work.retry': 'Retry connection',
  'agentsStudio.work.refresh': 'Refresh',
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
  'agentsStudio.work.approvePermission': 'Approve permission',
  'agentsStudio.work.chooseModel': 'Choose model',
  'agentsStudio.work.resolveBlocker': 'Resolve blocker',
  'agentsStudio.work.sendInput': 'Send input',
  'agentsStudio.work.reviewFailure': 'Review failure',
  'agentsStudio.work.readOutcome': 'Read outcome',
  'agentsStudio.work.revision': 'Revision {revision} · Changes to review',
  'agentsStudio.work.reviewDraft': 'Review agent draft',
  'agentsStudio.work.checkReports': 'Check reports',
  'agentsStudio.work.partialResults': 'Review partial results',
  'agentsStudio.work.failedReviewers': 'Check failed reviewers',
  'agentsStudio.work.inspectEdits': 'Inspect local edits',
  'agentsStudio.work.inspectLeftovers': 'Inspect leftovers',
  'agentsStudio.work.cleanupMerged': 'Clean up & remove',
  'agentsStudio.work.cleanWorktrees': 'Clean up worktrees',
  'agentsStudio.work.cleanAll': 'Clean up all landed teams',
  'agentsStudio.work.refreshChecks': 'Refresh landing checks',
  'agentsStudio.work.setCommand': 'Set test command',
  'agentsStudio.work.reviewTests': 'Review test failure',
  'agentsStudio.work.verify': 'Verify changes',
  'agentsStudio.work.reviewBranch': 'Review branch changes',
  'agentsStudio.work.checkTarget': 'Check target branch',
  'agentsStudio.work.checkMerged': 'Check merged work',
  'agentsStudio.work.checkCheckout': 'Check checkout',
  'agentsStudio.work.inspectRecovery': 'Inspect recovery',
  'agentsStudio.work.landingIssue': 'Review landing issue',
  'agentsStudio.work.failedChecks': 'Inspect failed tests',
  'agentsStudio.work.teamIssue': 'Review team issue',
  'agentsStudio.work.conflict': 'Resolve conflict',
  'agentsStudio.work.rejected': 'Review rejected slice',
  'agentsStudio.work.unknown': 'Unknown state. Refresh to check progress.',
  'agentsStudio.work.staleControl': 'Permission request unavailable. Refresh the worker.',
  'agentsStudio.work.inbox': 'Inbox',
  'agentsStudio.work.running': 'Running',
  'agentsStudio.work.teams': 'Teams',
  'agentsStudio.work.agents': 'Agents',
  'agentsStudio.work.manage': 'Manage',
  'agentsStudio.work.history': 'History',
  'agentsStudio.work.searchHistory': 'Search history',
  'agentsStudio.work.search': 'Search tasks and outcomes',
  'agentsStudio.work.results': 'Results',
  'agentsStudio.work.all': 'All',
  'agentsStudio.work.actions': 'Actions',
  'agentsStudio.work.reports': 'Reports',
  'agentsStudio.work.filter': 'Inbox filter',
  'agentsStudio.work.waitGroup': 'Waiting on you',
  'agentsStudio.work.readyGroup': 'Ready for review',
  'agentsStudio.work.recoveryGroup': 'Needs attention',
  'agentsStudio.work.unconfirmedGroup': 'Unconfirmed reviews',
  'agentsStudio.work.failuresGroup': 'Failed or interrupted',
  'agentsStudio.work.cleanupGroup': 'Cleanup',
  'agentsStudio.work.reportsGroup': 'Unread reports',
  'agentsStudio.work.individual': 'Individual runs',
  'agentsStudio.work.inProgress': 'In progress',
  'agentsStudio.work.readyTeams': 'Ready to land',
  'agentsStudio.work.remaining': 'Check remaining work',
  'agentsStudio.work.landedTeams': 'Landed · cleanup available',
  'agentsStudio.work.closed': 'Closed',
  'agentsStudio.work.landedCount': '{count} landed teams',
  'agentsStudio.work.treeCount': '{count} worktrees',
  'agentsStudio.work.treeOne': '1 worktree',
  'agentsStudio.work.joined': '{count} of {total} integrated',
  'agentsStudio.work.reviewed': '{count} of {total} reviewed',
  'agentsStudio.work.cleanInfo': 'Only clean, merged worktrees and branches will be removed. Team records stay in History.',
  'agentsStudio.work.cleanResult': 'Cleaned {cleaned} · Skipped {skipped} · Failed {failed}',
  'agentsStudio.work.changed': 'Safety checks or worktrees changed. Review again.',
  'agentsStudio.work.more': 'Show {count} more',
  'agentsStudio.work.less': 'Show fewer',
  'agentsStudio.work.seen': 'Mark seen',
  'agentsStudio.work.allSeen': 'Mark all seen',
  'agentsStudio.work.ackAll': 'Acknowledge failures',
  'agentsStudio.work.ack': 'Acknowledge',
  'agentsStudio.work.ackInfo': 'Move {count} terminal failures to History? Logs and files stay available. Nothing will be retried.',
  'agentsStudio.work.ackOne': 'Move this outcome to History? Logs and files stay available.',
  'agentsStudio.work.undo': 'Undo',
  'agentsStudio.work.updated': 'Updated {count} · Changed elsewhere {stale} · Failed {failed}',
  'agentsStudio.work.retryUpdate': 'Couldn’t save these changes. Refresh and try again.',
  'agentsStudio.work.restart': 'Restart SynaBun to enable unread reports and acknowledgements. Previous results are in History.',
  'agentsStudio.work.missingInbox': 'Read state unavailable. Refresh to load unread reports.',
  'agentsStudio.work.missingAgents': 'Agent reviews unavailable.',
  'agentsStudio.work.limited': 'Counts include loaded items only.',
  'agentsStudio.work.emptyHelp': 'New questions, reviews and finished reports will appear here.',
  'agentsStudio.work.noActions': 'No pending actions',
  'agentsStudio.work.noReports': 'No unread reports',
  'agentsStudio.work.otherItems': 'Other items are still in your Inbox.',
  'agentsStudio.work.showAll': 'Show all',
  'agentsStudio.work.emptyRunning': 'No work in progress',
  'agentsStudio.work.runningHelp': 'Active workers and teams appear here as they start.',
  'agentsStudio.work.emptyHistory': 'No past work',
  'agentsStudio.work.historyHelp': 'Seen reports and closed work will appear here.',
  'agentsStudio.work.emptyTeams': 'No teams yet',
  'agentsStudio.work.teamsHelp': 'Teams started in the Assistant will appear here with their slices, checks and landing status.',
  'agentsStudio.work.browseAgents': 'Browse agents',
  'agentsStudio.work.noMatch': 'No matches',
  'agentsStudio.work.clear': 'Clear filters',
  'agentsStudio.work.agentName': 'Agent & role',
  'agentsStudio.work.model': 'Model',
  'agentsStudio.work.latest': 'Latest run',
  'agentsStudio.work.noRuns': 'No runs',
  'agentsStudio.work.allAgents': 'All agents',
  'agentsStudio.work.drafts': 'Drafts',
  'agentsStudio.work.create': 'Create agent',
  'agentsStudio.work.agentSearch': 'Search agents, roles or models',
  'agentsStudio.work.filters': 'Filters',
  'agentsStudio.work.allProjects': 'All projects',
  'agentsStudio.work.anyTime': 'Any time',
  'agentsStudio.work.week': 'Last 7 days',
  'agentsStudio.work.month': 'Last 30 days',
  'agentsStudio.work.log': 'Open worker log',
  'agentsStudio.work.viewTeam': 'View team',
  'agentsStudio.work.receipt': 'Completion receipt',
  'agentsStudio.work.finishedAt': 'Finished {time}',
  'agentsStudio.work.reportFailed': 'The outcome changed or couldn’t be loaded. Refresh and try again.',
  'agentsStudio.work.compare': 'Compare changes',
  'agentsStudio.work.close': 'Close',
  'agentsStudio.work.cancel': 'Cancel',
  'agentsStudio.work.backlog': '{count} paused for your input in Inbox.',
  'agentsStudio.work.firstAgent': 'Create your first agent',
  'agentsStudio.work.firstHelp': 'Give a worker a reusable role, a model and instructions. Try a draft before you approve it.',
  'agentsStudio.work.allow': 'Allow once',
  'agentsStudio.work.deny': 'Deny',
  'agentsStudio.work.openWorker': 'Open worker',
  'agentsStudio.work.answered': 'Decision sent.',
  'agentsStudio.work.stalePermission': 'This request already closed. Refresh the worker.',
  'agentsStudio.work.noPreview': 'Refresh landing checks before moving the branch.',
  'agentsStudio.work.readFailed': 'Couldn’t load the report. Try again.',
  // The report dialog (ax-report.js): the outcome chip, the completion reason in words, the body's headings.
  'agentsStudio.work.outcome.done': 'Done',
  'agentsStudio.work.outcome.failed': 'Failed',
  'agentsStudio.work.outcome.stopped': 'Stopped',
  'agentsStudio.work.outcome.blocked': 'Blocked',
  'agentsStudio.work.outcome.partial': 'Partial',
  'agentsStudio.work.reason.tab_closed': 'Closed from its tab',
  'agentsStudio.work.reason.aborted': 'Stopped before it finished',
  'agentsStudio.work.reason.user': 'Stopped by you',
  'agentsStudio.work.reason.idle_timeout': 'Ended after staying idle too long',
  'agentsStudio.work.reason.max_turns': 'Reached its turn limit',
  'agentsStudio.work.reason.time_cap': 'Reached its time limit',
  'agentsStudio.work.reason.budget_cap': 'Reached its spending limit',
  'agentsStudio.work.reason.session_budget_cap': 'Reached the session’s budget',
  'agentsStudio.work.reason.budget_share': 'Used up its share of the budget',
  'agentsStudio.work.reason.budget_unpriced': 'Its usage couldn’t be priced against the budget',
  'agentsStudio.work.reason.server_restart': 'Interrupted by a SynaBun restart',
  'agentsStudio.work.reason.startup_error': 'Couldn’t start',
  'agentsStudio.work.reason.launch_error': 'Couldn’t launch its process',
  'agentsStudio.work.reason.runtime_unavailable': 'Its runtime wasn’t available',
  'agentsStudio.work.reason.browser_unavailable': 'The browser wasn’t available',
  'agentsStudio.work.reason.route_invalid': 'Its model route wasn’t valid',
  'agentsStudio.work.reason.route_declined': 'Its route was declined',
  'agentsStudio.work.reason.route_expired': 'Its route request expired',
  'agentsStudio.work.reason.route_here': 'Handled by the Assistant instead',
  'agentsStudio.work.reason.tools_invalid': 'Its tool settings weren’t valid',
  'agentsStudio.work.reason.steer_undelivered': 'A follow-up couldn’t be delivered',
  'agentsStudio.work.reason.confinement_provider_mismatch': 'Its provider can’t run with these limits',
  'agentsStudio.work.reason.session_removed': 'Its Assistant session was removed',
  'agentsStudio.work.reason.other': 'Ended for another reason',
  'agentsStudio.work.reportFiles': 'Files changed',
  'agentsStudio.work.reportMoreFiles': '{count} more files not shown',
  'agentsStudio.work.reportFollowUps': 'Next steps',
  'agentsStudio.work.reportSummary': 'Summary',
  'agentsStudio.work.reportReadMore': 'Read the full summary',
  'agentsStudio.work.reportShowMore': 'Show {count} more',
  'agentsStudio.work.reportMedia': 'Media',
  'agentsStudio.work.reportMediaAlt': 'Generated image {n}',
  'agentsStudio.work.reportQuestion': 'Question:',
  'agentsStudio.work.reportDetails': 'Details',
  'agentsStudio.work.reportTruncated': 'The data is too long to show in full. Open the worker log for the rest.',
});

const groups = ['waiting', 'recovery', 'unconfirmed', 'failures', 'ready', 'cleanup', 'reports', 'running', 'history'];
const text = value => typeof value === 'string' ? value.trim() : '';
const date = value => typeof value === 'number' ? value : Date.parse(value) || 0;
const terminal = run => run?.terminal === true || isTerminal(run?.state);
const memberTeam = run => run.team?.teamId || run.teamId;
const nameOf = part => part.title || part.id;
const joined = part => part.phase === 'integrated' || part.status === 'integrated';
const lastTurn = run => Array.isArray(run?.turns) ? run.turns.at(-1) : null;
export const resultOf = run => run?.lastResult || lastTurn(run)?.result;
const ended = run => lastTurn(run)?.endedAt || run?.finishedAt || run?.completedAt;
const turn = run => [run.runId, run.resultTurn || lastTurn(run)?.n || run.turnCount || 0, lastTurn(run)?.endedAt || (!run.resultTurn && !run.turnCount && !lastTurn(run) ? run.finishedAt : null)];

function decision(group, state, reason, action, params = {}, at = null) {
  return { group, state, reason: { key: prefix + reason, params }, primary: { action, key: prefix + action }, at };
}
const active = (reason, params) => decision('running', 'working', reason, 'viewProgress', params);
const recovery = (state, reason, action, params, at) => decision('recovery', state, reason, action, params, at);
const history = reason => decision('history', 'settled', reason, 'readOutcome');
const receipt = (reason, at, signature, params) => ({
  ...decision('reports', 'report', reason, 'readReport', params, at), outcome: 'report', signature,
});

export function validRequest(p, now) {
  if (!p?.requestId) return false;
  if (p.expiresAt == null || p.expiresAt === '') return true;
  const expires = Number.isFinite(+p.expiresAt) ? +p.expiresAt : Date.parse(p.expiresAt);
  return !Number.isFinite(expires) || expires > now;
}

function waiting(runs, now) {
  const live = runs.filter(r => !terminal(r));
  const requests = live.flatMap(run => (run.pending || []).filter(p => validRequest(p, now))
    .map(p => ({ run, p, at: p.createdAt || run.createdAt })));
  const first = requests.sort((a, b) => date(a.at) - date(b.at) || a.run.runId.localeCompare(b.run.runId))[0];
  if (first) {
    const { run, p, at } = first;
    const q = p.questions?.[0] || p.input?.questions?.[0] || Object.values(p.input?.requestedSchema?.properties || {})[0];
    const subject = text(q?.question || q?.text || q?.header || q?.title || p.input?.message);
    const question = p.kind === 'question';
    return { ...decision('waiting', question ? 'question' : 'permission', question ? 'waiting' : 'permission',
      question ? 'answer' : 'approvePermission', {}, at), worker: run, control: p, subject,
      ...(question && { question: { runId: run.runId, provider: run.provider, pending: p } }) };
  }
  const pending = live.filter(r => r.state === 'awaiting_route' || r.turnState === 'needs_input'
    || (r.state === 'idle' && ['needs_input', 'blocked'].includes(resultOf(r)?.status || r.outcome)))
    .sort((a, b) => date(ended(a) || a.createdAt) - date(ended(b) || b.createdAt))[0];
  if (!pending) return null;
  const action = pending.state === 'awaiting_route' ? 'chooseModel'
    : (resultOf(pending)?.status || pending.outcome) === 'blocked' ? 'resolveBlocker' : 'sendInput';
  return { ...decision('waiting', 'decision', 'decision', action, {}, ended(pending)), worker: pending,
    subject: text(resultOf(pending)?.question || resultOf(pending)?.summary) };
}

function hasReport(run) {
  const result = resultOf(run);
  const outcome = result?.status || run?.outcome;
  const final = outcome === 'done' || (!outcome && run?.state === 'completed');
  return final && !!(text(result?.summary || run?.summary) || result?.json != null || result?.files?.length);
}

function runDecision(run, now) {
  const wait = waiting([run], now);
  if (wait) return wait;
  const outcome = resultOf(run)?.status || run.outcome;
  if (run.state === 'failed' || run.state === 'interrupted' || (run.state === 'completed' && outcome && outcome !== 'done')) {
    return { ...decision('failures', 'failed', 'failedTask', 'reviewFailure', {}, run.finishedAt),
      outcome: 'failure', signature: [turn(run), run.finishedAt, outcome] };
  }
  switch (run.state) {
    case 'stopped': return history('stopped');
    case 'idle': if (!hasReport(run)) return active('idle');
      // fall through: closing an idle worker must not reissue the same turn
    case 'completed': return receipt(hasReport(run) ? 'reportKept' : 'completed', ended(run), turn(run));
    case 'queued': return active('queued');
    case 'suspended': return active('paused');
    case 'awaiting_permission': return active('staleControl');
    case 'starting': case 'running': case 'resuming': return active('working');
    default: return active('unknown');
  }
}

// Only the final worker of each slice counts. A missing record is unknown, never a failed reviewer.
function reports(team, parts, members, workers) {
  const closed = team.status === 'completed';
  if (!closed && !team.plan?.readOnly) return null;
  const byPart = new Map();
  for (const r of members) {
    const id = r.team?.sliceId;
    if (id) byPart.set(id, byPart.has(id) ? null : r);
  }
  if (!parts.length && !closed) return null;
  const finals = parts.length ? parts.map(p => members.find(r => r.runId === p.runId) || p.run) : [...byPart.values()];
  if (!closed && parts.some((p, i) => !['failed', 'completed', 'cancelled'].includes(p.phase) && !terminal(finals[i]))) return null;
  const observations = finals.map((r, i) => {
    if (r && terminal(r)) return hasReport(r);
    if (parts[i]?.phase === 'failed' && !parts[i].runId) return false;
    return undefined;
  });
  const actual = finals.filter(Boolean);
  if (!workers || observations.length !== workers || observations.includes(undefined)
      || new Set(actual.map(r => r.runId)).size !== actual.length || new Set(parts.map(p => p.id)).size !== parts.length) {
    return decision('unconfirmed', 'partial', 'reportsUnknown', 'checkReports');
  }
  const signature = actual.map(turn).sort(([a], [b]) => a.localeCompare(b));
  const at = Math.max(0, ...actual.map(r => date(ended(r))));
  const arrived = observations.filter(Boolean).length;
  const missing = workers - arrived;
  if (!missing) return { ...receipt(workers === 1 ? 'reportReady' : 'reportsReady', at, signature, { count: workers }), finals: actual };
  const key = arrived === 1 ? (missing === 1 ? 'partialOneEach' : 'partialOneMissing') : (missing === 1 ? 'partialOneArrived' : 'partial');
  return { ...recovery('partial', key, arrived ? 'partialResults' : 'failedReviewers', { arrived, missing }, at),
    finals: actual, ...(closed && { outcome: 'partial', signature: [signature, arrived, missing] }) };
}

export function cleanupCandidate(team) {
  const removal = team?.removal;
  const landed = team?.landing?.landed;
  const branch = landed?.targetBranch || team?.baseBranch;
  if (!branch || team.status !== 'landed' || !team.plan || team.plan.readOnly === true || team.alreadyOnTarget?.branch
      || removal?.next !== 'cleanup' || removal.safeToClean !== true || !Array.isArray(removal.left)
      || team.liveRuns > 0 || team.slices?.some?.(s => s.dirty === true || s.dirty?.length || s.run?.active)) return null;
  const count = removal.left.filter(row => row.worktree === true).length;
  if (!count) return null;
  return { id: team.id, title: team.title || team.id, branch, count,
    signature: JSON.stringify([team.project, team.createdAt, branch, landed?.to, removal.left]) };
}

function landing(team, parts) {
  const target = team.alreadyOnTarget;
  const branch = target?.branch || team.landing?.landed?.targetBranch || team.baseBranch;
  const dirty = target?.dirty?.find(item => item.files?.length);
  const tidy = (reason, action, params) => decision('cleanup', 'housekeeping', reason, action, params, team.settledAt);
  if (dirty || team.removal?.blocker?.includes('dirty')) {
    const part = parts.find(p => p.id === dirty?.sliceId);
    return part && dirty.files.length < 50
      ? tidy(dirty.files.length === 1 ? 'dirtyOne' : 'dirty', 'inspectEdits', { part: nameOf(part), count: dirty.files.length })
      : tidy('landedCheck', 'inspectEdits');
  }
  if (target && !['landed', 'merged'].includes(team.status)) {
    return tidy('onBranch', target.clean === true ? 'cleanupMerged' : 'inspectLeftovers', { branch });
  }
  if (team.removal?.removable === true || (!team.removal && (team.removable || team.landing?.cleanup?.complete))) {
    const at = team.settledAt || team.landing?.landed?.at || team.createdAt;
    return receipt('landed', at, [team.createdAt, at]);
  }
  const candidate = cleanupCandidate(team);
  if (candidate) return { ...tidy(candidate.count === 1 ? 'copy' : 'copies', 'cleanWorktrees', { branch, count: candidate.count }), candidate };
  return tidy(branch ? 'onBranch' : 'landedCheck', 'inspectLeftovers', { branch });
}

function ready(team, parts) {
  const p = team.landing?.preview;
  if (!p) return recovery('blocked', 'previewMissing', 'refreshChecks');
  const branch = p.targetBranch;
  const checked = team.integration?.tests;
  const different = checked && checked.command !== undefined && JSON.stringify(checked.command) !== JSON.stringify(p.testCommand);
  if (p.canLand && ![p.targetHead, p.integrationHead].every(h => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(h))) return recovery('blocked', 'previewMissing', 'refreshChecks');
  if (p.canLand === true && p.testsPassedOnHead === true && p.testCommand && !different && branch && checked?.ok !== false && (!checked?.commit || checked.commit === p.integrationHead)) {
    return decision('ready', 'ready', 'ready', 'reviewLand', { branch });
  }
  if (p.code === 'TEAM_NOT_READY') return active('working');
  if (p.code === 'TESTS_NOT_PASSED' || p.code === 'NO_TEST_COMMAND' || p.canLand === true) {
    const count = parts.filter(joined).length;
    const reason = p.testCommand ? 'noPass' : count === 1 ? 'noCommandOne' : count ? 'noCommand' : 'noCommandUnknown';
    return recovery('verification', reason, !p.testCommand ? 'setCommand' : checked?.ok === false ? 'reviewTests' : 'verify', { count });
  }
  const reason = { NOT_FAST_FORWARD: 'branchMoved', TARGET_NOT_FOUND: 'branchMissing', NOTHING_TO_LAND: 'onBranch' }[p.code];
  const action = { NOT_FAST_FORWARD: 'reviewBranch', TARGET_NOT_FOUND: 'checkTarget', NOTHING_TO_LAND: 'checkMerged',
    DIRTY_FILES_AFFECTED: 'inspectEdits', CHECKOUT_BUSY: 'checkCheckout', CHECKOUT_REFUSED: 'checkCheckout',
    MERGE_CONFLICT: 'conflict' }[p.code] || (/INTEGRATION|RECOVERY|JOURNAL/.test(p.code) ? 'inspectRecovery' : 'landingIssue');
  return recovery('blocked', (branch && reason) || 'landingBlocked', action, { branch });
}

function teamDecision(team, parts, members, workers, now) {
  const wait = waiting(members, now);
  if (wait) return wait;
  if (['landed', 'merged'].includes(team.status) || team.alreadyOnTarget?.branch) return landing(team, parts);
  if (['discarded', 'cancelled'].includes(team.status)) return team.removable === false
    ? decision('cleanup', 'housekeeping', 'discardedCheck', 'inspectLeftovers') : history('discarded');
  const report = reports(team, parts, members, workers);
  if (report) return report;
  if (team.status === 'needs_attention' || team.status === 'failed') {
    const failed = parts.find(p => ['tests_failed', 'tests-failed'].includes(p.phase) || p.status === 'tests-failed') ||
      parts.find(p => p.id === team.attention?.sliceId || ['failed', 'rejected', 'conflict'].some(s => [p.phase, p.status].includes(s)));
    const tests = failed && (['tests_failed', 'tests-failed'].includes(failed.phase) || failed.status === 'tests-failed' || failed.lastReport?.code === 'TESTS_FAILED');
    const rollback = failed?.lastReport?.report;
    const integration = team.integration;
    const expected = rollback?.before || integration?.lastGood;
    const restored = rollback && rollback.clean !== false && !integration?.moved &&
      (integration?.head && expected ? integration.head === expected : rollback.clean === true);
    const other = restored ? parts.find(p => p !== failed && joined(p)) : null;
    const action = tests ? 'failedChecks' : !failed ? 'teamIssue' : [failed.phase, failed.status].includes('conflict') ? 'conflict'
      : [failed.phase, failed.status].includes('rejected') ? 'rejected' : 'reviewFailure';
    const reason = tests ? (other ? 'failedTestsSafe' : 'failedTests') : failed ? 'failedPart' : team.status === 'failed' ? 'teamFailed' : 'attention';
    const issue = recovery('failed', reason, action, { part: failed && nameOf(failed), other: other && nameOf(other) },
      failed?.lastReport?.at || team.attention?.at);
    // Acknowledging a closed failure cannot dismiss kept work or an unverified checkout.
    if (team.status === 'failed' && team.removable && parts.length) return { ...issue, group: 'failures', outcome: 'failure',
      signature: [team.createdAt, issue.at, parts.map(p => [p.id, p.runId, p.lastReport?.at])] };
    return issue;
  }
  if (team.status === 'ready' && !team.plan?.readOnly) return ready(team, parts);
  const work = parts.find(p => ['working', 'finishing', 'dispatched'].includes(p.phase));
  if (!work) return active(['running','creating','planned','integrating','landing','ready'].includes(team.status) ? 'working' : 'unknown');
  const count = team.plan?.readOnly ? 0 : parts.filter(joined).length;
  return active(count === 1 ? 'workingJoinedOne' : count ? 'workingJoined' : 'workingPart', { count, part: nameOf(work) });
}

// The registry belongs to one owner. A mark describes only one outcome, never a whole run.
export const markKey = ({ kind, id, scope, outcome, version }) => JSON.stringify([kind, id, scope, outcome, version]);

export function buildWork({ teams, teamDetails = {}, runs, agents = [], inbox, capped, now = Date.now() } = {}) {
  const time = typeof now === 'string' ? Date.parse(now) : Number(now);
  const buckets = Object.fromEntries(groups.map(id => [id, []]));
  teams = Array.isArray(teams) ? teams : null;
  runs = Array.isArray(runs) ? runs : null;
  const missing = [...(teams ? [] : ['teams']), ... (runs ? [] : ['runs'])];
  const marks = new Set((inbox?.marks || []).map(markKey));
  const memberOfPart = new Map();
  const members = new Map();
  const teamIds = new Set(teams?.map(t => t.id));
  function add(base, result) {
    const { signature, ...fields } = result;
    const task = { ...base, ...fields, at: result.at || base.createdAt };
    if (result.outcome) {
      const mark = { kind: base.kind, id: base.run?.runId || base.team.id, scope: base.run?.cwd || base.project,
        outcome: result.outcome, version: JSON.stringify(signature) };
      task.mark = mark;
      // A durable cutover covers even older, paged-out history without copying transcripts.
      const historical = result.outcome === 'report' && inbox?.cutover != null && date(task.at) <= inbox.cutover;
      if (historical || marks.has(markKey(mark))) {
        task.group = 'history';
        task.primary = history('settled').primary;
      }
    }
    buckets[task.group].push(task);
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
    if (owner && (teamIds.has(owner) || terminal(r))) {
      if (!members.has(owner)) members.set(owner, []);
      members.get(owner).push(r);
      continue;
    }
    add({ id: 'run-' + r.runId, kind: 'run', run: r, title: r.title || text(r.task).split('\n')[0], project: r.project || r.cwd || '',
      workers: 1, createdAt: r.createdAt || '', open: { type: 'run', runId: r.runId, agent: keyOf(r.agentPin) } }, runDecision(r, time));
  }
  for (const row of teams || []) {
    if (!row?.id) continue;
    const team = { ...row, ...details.get(row.id) };
    team.left ??= row.left;
    const parts = Array.isArray(team.slices) ? team.slices : [];
    const workers = Number.isInteger(row.slices) ? row.slices : parts.length;
    const current = members.get(row.id) || [];
    const known = new Set(current.map(r => r.runId));
    const projected = parts.flatMap(p => p.run && !known.has(p.run.runId) ? [p.run] : []);
    add({ id: 'team-' + row.id, kind: 'team', team, title: row.title || '', project: row.project || '', workers, createdAt: row.createdAt || '',
      open: { type: 'team', teamId: row.id } }, teamDecision(team, parts, [...current, ...projected], workers, time));
  }
  for (const agent of agents) {
    const key = keyOf(agent);
    if (!key || agent.draft?.status !== 'in_review') continue;
    add({ id: 'agent-' + encodeURIComponent(agentKeyText(key)) + '-' + agent.draft.revision, kind: 'agent', agent, title: agent.name || key.id,
      project: key.scope.path || '', createdAt: agent.draft.createdAt || agent.updatedAt, open: { type: 'review-agent', key } },
      decision('ready', 'draft', 'revision', 'reviewDraft', { revision: agent.draft.revision }));
  }
  const grouped = groups.map(id => {
    const tasks = buckets[id];
    const order = ['reports', 'history', 'running'].includes(id) ? -1 : 1;
    tasks.sort((a, b) => order * (date(a.at) - date(b.at)) || a.id.localeCompare(b.id));
    return { id, tasks };
  });
  const actions = grouped.slice(0, -3).reduce((n, g) => n + g.tasks.length, 0);
  const counts = { inbox: actions + buckets.reports.length, actions, reports: buckets.reports.length,
    running: buckets.running.filter(t => t.run?.state !== 'idle').length };
  return { groups: grouped, buckets, counts, coverage: { runsCapped: capped ?? (runs?.length || 0) >= 500, missing } };
}
