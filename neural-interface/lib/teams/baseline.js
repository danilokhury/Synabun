// The integration lock covers the candidate, its baseline and its confirming runs. The baseline is
// journaled separately so a restart or a failed join cannot lose a completed comparison.
import { constants as bufferLimits } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { readConfinedFile, replaceFileAtomic } from '../confined-fs.js';
import { COORDINATION_LIMITS } from '../coordination/contract.js';
import { gitSaid, parseWorktreeList } from './git.js';
import { integrationWorktreePath } from './schema.js';
import { buildFailureReport, failureTitle, parseTestOutput, passEvidence, writeFullLog } from './test-report.js';

const idsOf = parsed => [...new Set(parsed.failures.map(f => f.id))];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** Save the complete streams before shortening anything for the journal or a worker. */
export function gateRun({ result, commit, command, at, durationMs, dir, kind }) {
  const output = String(result?.output ?? '');
  const exitCode = result?.exitCode ?? (result?.ok === true ? 0 : null);
  const timedOut = result?.timedOut === true;
  let error = result?.error ? String(result.error).slice(0, 1000) : null;
  let logPath = null;
  try {
    logPath = writeFullLog({ dir, name: `${at}-${kind}-${commit.slice(0, 12)}-${randomUUID()}.log`, output });
  } catch (cause) {
    error = `Could not save the ${kind} log: ${cause.message}`;
  }
  const parsed = parseTestOutput(output);
  if (!error) {
    if (timedOut) error = 'The test command timed out.';
    else if (result?.signal) error = `The test command stopped on ${result.signal}.`;
    else if (exitCode === null) error = 'The test command did not return an exit code.';
    else if (exitCode !== 0 && (exitCode >= 128 || /^Bail out!/m.test(output))) error = 'The test command terminated abnormally.';
    else if (exitCode !== 0 && !parsed.parsed) error = 'Could not parse test output.';
    else if (exitCode !== 0 && !parsed.failures.length) error = 'The command failed without identifying a failing test.';
  }
  return { exitCode, parsed, logPath, output, error, commit, command, at, timedOut, durationMs, sandbox: result?.sandbox };
}

function baselinePath(record, id) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('Invalid baseline worktree ID.');
  return join(dirname(integrationWorktreePath(record.projectPath, record.teamId)), '.baseline-' + id);
}

/** A journaled UUID selects one private detached checkout. Repeating cleanup after a restart is safe. */
export async function removeBaselineWorktree(record, git, id) {
  const cwd = record.projectPath;
  const place = baselinePath(record, id);
  const expected = join(realpathSync(cwd), relative(cwd, place));
  const list = await git(['worktree', 'list', '--porcelain'], { cwd });
  if (!list.ok) throw new Error(gitSaid(list));
  const entry = parseWorktreeList(list.stdout).find(tree => resolve(tree.path) === expected);
  const present = existsSync(place);
  if (!entry && !present) return;
  if (!entry?.detached || (present && realpathSync(place) !== expected)) {
    throw new Error(`The baseline path no longer names the team's detached worktree: ${place}`);
  }
  const out = await git(['worktree', 'remove', '--force', place], { cwd });
  if (!out.ok) throw new Error(`Could not remove the baseline worktree at ${place}: ${gitSaid(out)}`);
}

/** Only an intact list written for this commit and command can excuse a candidate failure. */
function readBaselineIds(cached, teamDir, idsPath) {
  if (cached.idsPath !== idsPath || !cached.idsSha256 || !cached.counts || !Number.isInteger(cached.exitCode)) return null;
  try {
    const bytes = readConfinedFile(teamDir, idsPath, { maxBytes: bufferLimits.MAX_STRING_LENGTH });
    if (sha256(bytes) !== cached.idsSha256) return null;
    const ids = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(ids) || ids.length !== cached.failureCount || !ids.every(id => typeof id === 'string')) return null;
    if ((cached.exitCode === 0) !== (ids.length === 0)) return null;
    return ids;
  } catch {
    return null;
  }
}

/** The caller holds the same per-team lock for integrate and testIntegration. */
export async function baselineFor({ record, command, teamDir, sandbox, git, state, setup, run, now }) {
  const commit = record.baseCommit;
  const testCommandHash = sha256(JSON.stringify(command));
  const idsPath = resolve(teamDir, `baseline-${commit}-${testCommandHash}.json`);
  const cached = record.baseline;
  if (cached?.commit === commit && cached.testCommandHash === testCommandHash) {
    const failureIds = readBaselineIds(cached, teamDir, idsPath);
    if (failureIds !== null) return { ...cached, failureIds };
  }

  const at = now();
  const id = randomUUID();
  const place = baselinePath(record, id);
  const cwd = record.projectPath;
  const baseline = {
    commit, testCommandHash, exitCode: null, counts: parseTestOutput('').counts, failureCount: null,
    idsPath: null, idsSha256: null, logPath: null, at, durationMs: 0,
  };
  let failureIds = [];
  let error;
  let pending = record.baselineWorktreeId || null;
  try {
    if (pending) await removeBaselineWorktree(record, git, pending);
    await state.writeTeam(record.teamId, 'integrating', { baselineWorktreeId: id });
    pending = id;
    const tree = await git(['worktree', 'add', '--detach', '-q', place, commit], { cwd });
    if (!tree.ok) throw new Error(`Could not check out the base commit: ${gitSaid(tree)}`);
    if (setup) await setup({ projectPath: cwd, worktree: place, teamId: record.teamId, sliceId: 'integration', git });
    const base = await run(place, commit, 'baseline');
    Object.assign(baseline, { exitCode: base.exitCode, counts: base.parsed.counts, logPath: base.logPath, at: base.at, durationMs: base.durationMs });
    if (base.error) throw new Error(base.error);
    if (base.sandbox !== sandbox) throw new Error('The base and candidate ran under different sandboxes.');
    failureIds = base.exitCode === 0 ? [] : idsOf(base.parsed);
    const bytes = Buffer.from(JSON.stringify(failureIds));
    replaceFileAtomic(idsPath, bytes);
    Object.assign(baseline, { failureCount: failureIds.length, idsPath, idsSha256: sha256(bytes) });
  } catch (cause) {
    error = String(cause.message || cause).slice(0, 1000);
    baseline.durationMs = now() - at;
  } finally {
    if (pending === id) {
      try {
        await removeBaselineWorktree(record, git, id);
        pending = null;
      } catch (cause) {
        error = String(cause.message || cause).slice(0, 1000);
        baseline.idsSha256 = null;
      }
    }
  }
  await state.writeTeam(record.teamId, 'integrating', { baseline, baselineWorktreeId: pending });
  return { ...baseline, failureIds, error };
}

// A matching name alone cannot explain a lost file, more cancellations, or extra unnamed failures.
function countProblem(run, baseline, fresh) {
  if (run.exitCode === 0) return null;
  const counts = run.parsed.counts;
  const base = baseline.counts;
  if (counts.cancelled > (base.cancelled ?? 0)) return 'The run reports more cancelled tests than the base.';
  if (base.tests != null && counts.tests != null && counts.tests < base.tests) return 'The run reports fewer tests than the base. A test file may have stopped early.';
  if (counts.fail != null && counts.fail > (base.fail ?? baseline.failureIds.length) + fresh.length) return 'The test failure count exceeds the failures explained by the base and named tests.';
  return null;
}

/**
 * How many more times the candidate may run after its first run, to confirm what that run reported. One is enough
 * when it executes every test the first run named; the second is for a confirming run that was cut short (a flaky
 * failure of its own stopped the command before the tests in question ran).
 */
export const MAX_CONFIRMING_RUNS = 2;

// The order the journal keeps IDs in when a verdict has more of them than an entry holds.
const ID_LISTS = ['new', 'unconfirmed', 'flaky', 'known'];
const clip = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

function verdict(run, { newFailureIds = [], unconfirmedFailureIds = [], flakyFailureIds = [], knownFailureIds = [], failures, details, logPaths, error = run.error, note, baseline, notConfirmed = null } = {}) {
  const { commit, command, at, durationMs, exitCode, timedOut, logPath } = run;
  const prefix = (error || note) ? (error || note).slice(0, 1000) + '\n' : '';
  const rerun = !!logPaths && logPaths.length > 1;
  // Judged over several runs, the report lists every test that was classified, whichever run named it.
  const parsed = failures ? { ...run.parsed, failures } : run.parsed;
  const output = prefix + buildFailureReport({
    ...run, parsed, newFailureIds, unconfirmedFailureIds, flakyFailureIds, knownFailureIds, details,
    earlierLogPaths: rerun ? logPaths.slice(0, -1) : [], maxChars: 8000 - prefix.length,
  });
  const ids = { new: newFailureIds, unconfirmed: unconfirmedFailureIds, flaky: flakyFailureIds, known: knownFailureIds };
  const tests = {
    // A test that failed and was never seen to run again is never passed over.
    ok: !error && !newFailureIds.length && !unconfirmedFailureIds.length,
    commit, command, at, durationMs, exitCode, timedOut, logPath, output,
    parsed: run.parsed.parsed, counts: run.parsed.counts,
    newFailureIds, knownFailureIds, flakyFailureIds, unconfirmedFailureIds, rerun,
    ...(run.sandbox ? { sandbox: run.sandbox } : {}),
    ...(rerun ? { firstLogPath: logPaths[0], logPaths } : {}),
    ...(baseline ? { baselineCommit: baseline.commit, baselineLogPath: baseline.logPath } : {}),
    ...(error ? { error } : {}), ...(note ? { note } : {}),
    ...(notConfirmed ? { notConfirmed } : {}),
  };
  // The slice/team entry also contains its commits and timestamps. Keep the verdict and report
  // even if a runner emits thousands of failures, or one exceptionally long name.
  const limit = COORDINATION_LIMITS.journalDataBytes - 1024;
  if (Buffer.byteLength(JSON.stringify(tests)) > limit) {
    tests.failureIdCounts = Object.fromEntries(ID_LISTS.map(key => [key, ids[key].length]));
    for (const key of ID_LISTS) tests[key + 'FailureIds'] = [];
    let room = limit - Buffer.byteLength(JSON.stringify(tests));
    if (room < 0) {
      tests.command = '(see the team test command)';
      room = limit - Buffer.byteLength(JSON.stringify(tests));
    }
    for (const key of ID_LISTS) {
      for (const id of ids[key]) {
        const bytes = Buffer.byteLength(JSON.stringify(id)) + 1;
        if (bytes > room) break;
        tests[key + 'FailureIds'].push(id);
        room -= bytes;
      }
    }
  }
  return tests;
}

/**
 * The gate's verdict on a candidate commit. `first` is its first run (gateRun), `getBaseline()` the pinned base's
 * failures (run once, only when needed), `repeat(n)` runs the same command on the same commit again (n = 1, 2).
 *
 * No baseline is needed to accept a successful command or reject one that gave no usable failures. A run whose
 * every named failure also fails on the base is judged on that run alone. Anything else the candidate named is
 * judged test by test, over the runs in which that test executed:
 *   new          it failed in two runs. The join is refused and the slice gets it back.
 *   flaky        it failed (or was cancelled) in one run and passed in another. Reported, never blocking.
 *   unconfirmed  it failed once and no other run executed it: the command stopped before its suite, its file
 *                stopped early, it was cancelled. The join is refused: a test that did not run confirms nothing,
 *                in either direction.
 * A confirming run is added while a test is still unconfirmed and nothing is new yet, up to `maxConfirmingRuns`.
 * A failure a confirming run brings of its own is judged the same way, against the runs before it too. A
 * confirming run that ends in an error (no parse, a timeout, a moved branch) ends the gate with that error.
 */
export async function judgeGate(first, getBaseline, repeat, { maxConfirmingRuns = MAX_CONFIRMING_RUNS } = {}) {
  if (first.error || first.exitCode === 0) return verdict(first);
  const baseline = await getBaseline();
  if (baseline.error) {
    const log = baseline.logPath ? ` (base log: ${baseline.logPath})` : '';
    return verdict(first, { baseline, error: `Cannot compare with the base: ${baseline.error}${log}` });
  }
  const baseIds = new Set(baseline.failureIds);
  const runs = [];
  const named = []; // per run: what it named as failed or cancelled, by ID
  const unusable = new Map(); // run index -> why its result says nothing
  const known = new Set();
  const candidates = new Map();
  const label = at => `run ${at + 1}`;

  function read(run, problem = null) {
    const at = runs.push(run) - 1;
    const mine = new Map(problem || run.exitCode === 0 ? [] : run.parsed.failures.map(f => [f.id, f]));
    named.push(mine);
    if (problem) unusable.set(at, problem);
    for (const [id, f] of mine) {
      if (baseIds.has(id)) { known.add(id); continue; }
      const seen = candidates.get(id);
      // What a test is compared against is a run in which it executed, when there is one.
      if (!seen || (seen.failure.cancelled && !f.cancelled)) candidates.set(id, { id, failure: f, from: at });
    }
  }

  function outcomeOf(candidate, at) {
    if (unusable.has(at)) return 'none';
    if (runs[at].exitCode === 0) return 'pass';
    const mine = named[at].get(candidate.id);
    if (mine) return mine.cancelled ? 'none' : 'fail';
    return passEvidence(runs[at].parsed, runs[candidate.from].parsed, candidate.failure) ? 'pass' : 'none';
  }

  function judge() {
    const out = { fresh: [], flaky: [], pending: [] };
    for (const candidate of candidates.values()) {
      candidate.outcomes = runs.map((_, at) => outcomeOf(candidate, at));
      const failed = candidate.outcomes.filter(outcome => outcome === 'fail').length;
      out[failed >= 2 ? 'fresh' : candidate.outcomes.includes('pass') ? 'flaky' : 'pending'].push(candidate);
    }
    return out;
  }

  /** Why a run says nothing about a test: what the lead needs to tell a flaky chain from a broken test. */
  function whyNot(candidate, at) {
    if (unusable.has(at)) return `${label(at)} gave no usable result (${clip(unusable.get(at), 160)})`;
    if (named[at].get(candidate.id)?.cancelled) return `${label(at)}: it was cancelled before it finished`;
    const sections = runs[at].parsed.sections;
    const failed = [...named[at].values()];
    if (candidate.failure.section >= sections.length) {
      const last = failed.filter(f => f.section === sections.length - 1);
      const stop = last.find(f => !baseIds.has(f.id)) || last[0];
      return stop ? `${label(at)}: the chain stopped at ${clip(failureTitle(stop), 200)} before this test's suite ran`
        : `${label(at)}: the command stopped before this test's suite ran`;
    }
    const file = candidate.failure.file;
    if (file && failed.some(f => f.file === file && f.name === file)) return `${label(at)}: its file stopped early (${file} failed as a whole)`;
    return `${label(at)}: nothing shows that it ran`;
  }

  function describe(candidate, pending) {
    const at = wanted => candidate.outcomes.flatMap((outcome, i) => (outcome === wanted ? [label(i)] : []));
    const parts = [];
    if (at('fail').length) parts.push(`failed in ${at('fail').join(' and ')}`);
    if (at('pass').length) parts.push(`passed in ${at('pass').join(' and ')}`);
    const missed = pending ? candidate.outcomes.flatMap((outcome, i) => (outcome === 'none' ? [whyNot(candidate, i)] : [])) : [];
    return [parts.join(', '), ...missed].filter(Boolean).join('; ');
  }

  read(first);
  if (!candidates.size) {
    // Only failures the base has: nothing to confirm, and this run alone is judged.
    const error = countProblem(first, baseline, []);
    const note = !error && known.size ? `known base failures: ${known.size}` : '';
    return verdict(first, { baseline, knownFailureIds: [...known], failures: [...named[0].values()], error, note });
  }

  let judged = judge();
  let stopped = null;
  for (let n = 1; n <= maxConfirmingRuns && !stopped && judged.pending.length && !judged.fresh.length; n++) {
    const run = await repeat(n);
    stopped = run.error || (run.sandbox !== first.sandbox ? 'The candidate rerun used a different sandbox.' : null);
    read(run, stopped);
    judged = judge();
  }

  const last = runs.at(-1);
  const pending = new Set(judged.pending);
  const details = new Map([...candidates.values()].map(candidate => [candidate.id, describe(candidate, pending.has(candidate))]));
  // Every test that was classified is listed, with the diagnostic of the last run that named it.
  const shown = new Map();
  for (const mine of named) for (const [id, f] of mine) shown.set(id, f);
  const newFailureIds = judged.fresh.map(candidate => candidate.id);
  const flakyFailureIds = judged.flaky.map(candidate => candidate.id);
  const unconfirmedFailureIds = judged.pending.map(candidate => candidate.id);

  // What could not be confirmed and why, in a few bounded lines: whoever decides what happens next (the team's
  // lead, when nothing is new) reads this without parsing the report.
  let notConfirmed = null;
  if (judged.pending.length && !newFailureIds.length) {
    const reasons = [...new Set(judged.pending.flatMap(candidate => candidate.outcomes.flatMap((outcome, i) => (outcome === 'none' && i !== candidate.from ? [whyNot(candidate, i)] : []))))];
    notConfirmed = {
      count: judged.pending.length, runs: runs.length,
      tests: judged.pending.slice(0, 3).map(candidate => clip(failureTitle(candidate.failure), 160)),
      reasons: reasons.slice(0, 3), moreReasons: Math.max(0, reasons.length - 3),
    };
  }

  let error = stopped;
  if (!error && !newFailureIds.length) {
    if (notConfirmed) {
      const { count: n, tests: names, reasons, moreReasons } = notConfirmed;
      error = `Could not confirm ${n} failing ${n === 1 ? 'test' : 'tests'} in ${runs.length} runs: no second run executed ${n === 1 ? 'it' : 'them'}. `
        + `Not confirmed: ${names.join('; ')}${n > names.length ? `; and ${n - names.length} more` : ''}. `
        + `${reasons.join('; ')}${moreReasons ? '; …' : ''}. `
        + 'A test that did not run is neither passed nor called new. Nothing here shows the slice at fault: what stops the chain is what needs a fix, and the gate has to run again on this commit.';
    } else {
      // Every test the candidate named is flaky or the base's. One whole run must still show that nothing was
      // lost without a name: a chain cut short is explained by its named failure only in another run.
      const fresh = at => [...named[at].keys()].filter(id => !baseIds.has(id));
      if (!runs.some((run, at) => !countProblem(run, baseline, fresh(at)))) error = countProblem(last, baseline, fresh(runs.length - 1));
    }
  }
  const notes = [];
  if (!error) {
    if (!newFailureIds.length) {
      if (known.size) notes.push(`known base failures: ${known.size}`);
      notes.push('no new failure repeated');
    }
    if (flakyFailureIds.length) notes.push(`flaky, not blocking: ${flakyFailureIds.length} (failed in one run, passed in another)`);
    if (unconfirmedFailureIds.length) notes.push(`not confirmed: ${unconfirmedFailureIds.length} (failed once, did not run again)`);
  }
  return verdict(last, {
    baseline, newFailureIds, unconfirmedFailureIds, flakyFailureIds, knownFailureIds: [...known],
    failures: [...shown.values()], details, logPaths: runs.map(run => run.logPath), error, note: notes.join('. '),
    notConfirmed,
  });
}

