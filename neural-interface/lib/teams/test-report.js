/**
 * parseTestOutput(text) reads combined TAP/Vitest output and returns { parsed, kinds, counts, failures, sections,
 * records }. Counts are { tests, pass, fail, skip, todo, cancelled }, null where unknown. Failures have an opaque
 * stable id, leaf name, relative file (or null), suite (ancestors joined by " > "), a bounded diagnostic excerpt,
 * the index of their section, and `cancelled: true` when the test did not run to its own end (its parent ended it,
 * or the run was aborted; a test that ran out of its own time did run). `sections` has one { kind, counts, finished }
 * per runner of a chained command, in output order; `finished` says its closing summary was read. `records` maps a
 * TAP test's name path to [results seen, results that ran]: Node's TAP gives a passing test no file, so a pass is
 * told apart by its name and by how many tests carry that name.
 * passEvidence(parsed, reference, failure) says whether a test that failed in `reference` ran and passed in
 * `parsed`: 'record' (its own TAP result), 'counts' (its runner finished and lost no test), or null. A test that is
 * not named as failing is not thereby one that passed: a chain that stopped early never ran it.
 * buildFailureReport({ output, exitCode, parsed, maxChars = 8000, newFailureIds?, unconfirmedFailureIds?,
 * flakyFailureIds?, knownFailureIds?, details?, logPath?, earlierLogPaths? }) returns a bounded string. The ID
 * collections accept arrays or sets; `details` maps an ID to one line about it. Pass the complete output to both.
 * writeFullLog({ dir, name, output, keep = 20 }) synchronously saves the complete output and returns its absolute
 * path. Supply a dedicated log directory, one filename (the .log suffix is optional), and keep at least one log.
 */

import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { canonicalInside, makeConfinedDir, replaceFileAtomic } from '../confined-fs.js';
import { isPlainName } from '../path-confine.js';

const COUNT_KEYS = ['tests', 'pass', 'fail', 'skip', 'todo', 'cancelled'];
const countsOf = (value) => Object.fromEntries(COUNT_KEYS.map(key => [key, value]));
const EXCERPT_LINES = 20;
const EXCERPT_CHARS = 1600;

const TAP_HEADER = /^TAP version (?:13|14)\s*$/;
const VITEST_HEADER = /^\s*(?:RUN|DEV)\s+v[\d.]+\s*(.*)$/;
const TAP_RESULT = /^( *)(not ok|ok)\s+(\d+)\b(?:\s+-?\s*(.*))?$/;
const TAP_SUMMARY = /^# (tests|pass|fail|skipped|todo|cancelled)\s+(\d+)\s*$/;
const TAP_CANCELLED = new Set(['cancelledByParent', 'testAborted', 'testTimeoutFailure']);
const VITEST_FILE = /^\s*[❯×✓✔]\s+(.+?)\s+\(\d+ tests?\b/;
const VITEST_TOTAL = /^\s*Tests\s+(\d+\s+(?:failed|passed|skipped|todo|pending)\b.*)$/;
const tapStart = line => TAP_HEADER.test(line) || TAP_RESULT.test(line) || /^ *# Subtest: /.test(line) || TAP_SUMMARY.test(line);
const vitestStart = line => VITEST_HEADER.test(line) || vitestFailureTitle(line) || VITEST_FILE.test(line)
  || VITEST_TOTAL.test(line) || /^\s*(?:Test Files\s+\d|×\s)/.test(line);

// A Vitest detail starts with a filename or a file > test path. A command can also print "FAIL build step".
function vitestFailureTitle(line) {
  const title = /^\s*FAIL\s+(\S.*)$/.exec(line)?.[1].trim();
  if (title && (/\s>\s/.test(title) || /\.[\w-]+(?:\s+\[.*\])?$/.test(title))) return title;
  return null;
}

function unquote(value) {
  const text = value.trim();
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  return text;
}

function relativeFile(value, root = '') {
  if (!value) return null;
  let path = unquote(value).replaceAll('\\', '/').replace(/:\d+(?::\d+)?$/, '');
  if (path.startsWith('file://')) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { path = path.slice(7); }
  }
  path = posix.normalize(path).replace(/^\/(?=[a-z]:\/)/i, '');
  if (!/^(?:\/|[a-z]:\/|\.\.\/)/i.test(path)) return path;
  const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/';
  if (root && path.startsWith(prefix)) return path.slice(prefix.length);
  // Node prints absolute locations without a checkout root. Keep the repo/package path when identifiable,
  // otherwise the test basename is the only portable component supplied by the reporter.
  const parts = path.split('/');
  const worktree = parts.lastIndexOf('.worktrees');
  if (worktree >= 0 && parts.length > worktree + 3) return parts.slice(worktree + 3).join('/');
  const anchor = parts.findIndex(p => /^(?:neural-interface|mcp-server|packages|apps|tests?|__tests__|specs?|src|lib)$/.test(p));
  if (anchor >= 0) return parts.slice(anchor).join('/');
  const temp = parts.findLastIndex(p => /^(?:tmp|temp|T)$/i.test(p));
  if (temp >= 0 && parts.length > temp + 2) return parts.slice(temp + 2).join('/');
  return parts.at(-1);
}

const isFileName = (name) => /^(?:file:\/\/|\/|[A-Za-z]:[\\/]|\S.*\.[cm]?[jt]sx?(?::\d+(?::\d+)?)?$)/.test(name);

function failure(file, names, excerpt = '', extra = null) {
  return {
    id: JSON.stringify([file, ...names]), name: names.at(-1), file,
    suite: names.slice(0, -1).join(' > '), excerpt, ...extra,
  };
}

export const failureTitle = f => [f.file !== f.name && f.file, f.suite, f.name].filter(Boolean).join(' > ');

function excerptOf(lines) {
  return lines.slice(0, EXCERPT_LINES).join('\n').trim().slice(0, EXCERPT_CHARS);
}

// Only the diagnostic's own keys are metadata. Text in an error, stack or diff may itself look like TAP.
function tapDiagnostic(lines, start, indent) {
  const marker = /^( +)---\s*$/.exec(lines[start] || '');
  const fields = {};
  let excerpt = '';
  if (!marker || marker[1].length <= indent) return { fields, excerpt, next: start };
  const pad = marker[1];
  let next = start + 1;
  let errorAt = -1;
  for (; next < lines.length; next++) {
    const line = lines[next];
    if (line && !line.startsWith(pad)) break;
    const text = line.slice(pad.length);
    if (text.trimEnd() === '...') break;
    const field = /^(error|location|type|failureType):\s*(.*)$/.exec(text);
    if (field) {
      fields[field[1]] = unquote(field[2]);
      if (field[1] === 'error') errorAt = next;
    }
  }
  if (errorAt >= 0) {
    const detail = lines.slice(errorAt + 1, Math.min(next, errorAt + EXCERPT_LINES + 1)).map(line => line.slice(pad.length));
    if (!/^[|>][+-]?$/.test(fields.error)) detail.unshift(fields.error);
    excerpt = excerptOf(detail);
  } else {
    excerpt = fields.failureType || '';
  }
  if (lines[next]?.trim() === '...') next++;
  return { fields, excerpt, next };
}

function parseTap(lines, start, seen) {
  const failures = [];
  const stack = [];
  const observed = countsOf(0);
  const summary = {};
  let records = 0;
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (i > start && (TAP_HEADER.test(line) || vitestStart(line))) break;
    const subtest = /^( *)# Subtest: (.*)$/.exec(line);
    if (subtest) {
      const indent = subtest[1].length;
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      stack.push({ indent, name: subtest[2].trim(), firstFailure: failures.length });
      continue;
    }
    const total = TAP_SUMMARY.exec(line);
    if (total) {
      summary[total[1] === 'skipped' ? 'skip' : total[1]] = Number(total[2]);
      continue;
    }
    const record = TAP_RESULT.exec(line);
    if (!record) continue;
    records++;
    const indent = record[1].length;
    const { fields, excerpt, next } = tapDiagnostic(lines, i + 1, indent);
    i = next - 1;
    while (stack.length && stack.at(-1).indent > indent) stack.pop();
    const frame = stack.at(-1)?.indent === indent ? stack.pop() : null;
    const title = record[4] || '';
    const directive = /(?:^|\s+)#\s*(TODO|SKIP)\b/i.exec(title);
    const name = title.slice(0, directive?.index ?? title.length).trim() || frame?.name;
    let outcome = 'pass';
    if (directive) outcome = directive[1].toLowerCase();
    else if (record[2] === 'not ok') outcome = TAP_CANCELLED.has(fields.failureType) ? 'cancelled' : 'fail';
    if (fields.type !== 'suite') {
      observed.tests++;
      observed[outcome]++;
    }
    if (directive && frame) failures.length = frame.firstFailure;
    if (!name) continue;
    const fileName = isFileName(name) ? relativeFile(name) : null;
    const parents = stack.map(parent => parent.name);
    // A test that ran out of its own time ran; one its parent or an abort ended did not.
    const ran = outcome === 'pass' || outcome === 'fail' || fields.failureType === 'testTimeoutFailure';
    const key = JSON.stringify([...parents.filter(parent => !isFileName(parent)), fileName || name]);
    const tally = seen.get(key) || [0, 0];
    tally[0]++;
    if (ran) tally[1]++;
    seen.set(key, tally);
    if (outcome !== 'fail' && outcome !== 'cancelled') continue;
    const wrapperFile = parents.find(isFileName);
    const file = relativeFile(fields.location) || fileName || relativeFile(wrapperFile);
    const childFailed = (frame && failures.length > frame.firstFailure)
      || (fileName && fields.failureType === 'subtestsFailed' && failures.at(-1)?.file === file);
    const isRollup = fields.failureType === 'subtestsFailed' || !fields.failureType || (fileName && fields.error === 'test failed');
    if (childFailed && isRollup) continue;
    const names = parents.map(parent => isFileName(parent) ? relativeFile(parent) : parent)
      .filter(parent => parent !== file);
    failures.push(failure(file, [...names, fileName || name], excerpt, { key, ...(ran ? null : { cancelled: true }) }));
  }
  // The footer is authoritative: node counts a failed parent test but excludes describe() suites.
  const counts = Object.keys(summary).length ? { ...countsOf(null), ...summary } : records ? observed : countsOf(null);
  return { counts, failures, next: i, finished: summary.tests !== undefined };
}

function parseVitest(lines, start) {
  const details = [];
  let firstWithoutDiagnostic = 0;
  const crosses = [];
  const root = VITEST_HEADER.exec(lines[start])?.[1]?.trim();
  let counts = countsOf(null);
  let file = null;
  let finished = false;
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (i > start && (VITEST_HEADER.test(line) || tapStart(line))) break;
    const total = VITEST_TOTAL.exec(line);
    if (total) {
      finished = true;
      counts = countsOf(0);
      const keys = { failed: 'fail', passed: 'pass', skipped: 'skip', pending: 'skip', todo: 'todo' };
      for (const [, number, status] of total[1].matchAll(/(\d+)\s+(failed|passed|skipped|pending|todo)\b/g)) {
        counts[keys[status]] += Number(number);
        counts.tests += Number(number);
      }
      const reportedTotal = /\((\d+)\)\s*$/.exec(total[1]);
      if (reportedTotal) counts.tests = Number(reportedTotal[1]);
      continue;
    }
    const title = vitestFailureTitle(line);
    if (title) {
      const [location, ...names] = title.split(/\s+>\s+/);
      const source = relativeFile(location.replace(/^\[[^\]]+\]\s+|\s+\[.*\]$/g, ''), root);
      const diagnostic = [];
      while (i + 1 < lines.length) {
        const following = lines[i + 1];
        if (/^\s*(?:FAIL\s|Test Files\s|Tests\s+\d|⎯{2,})/.test(following) || VITEST_HEADER.test(following) || TAP_HEADER.test(following)) break;
        if (diagnostic.length < EXCERPT_LINES) diagnostic.push(following);
        i++;
      }
      details.push(failure(source, names.length ? names : [source]));
      // Vitest groups identical errors under consecutive FAIL headings and prints their diagnostic once.
      const excerpt = excerptOf(diagnostic);
      if (excerpt || !vitestFailureTitle(lines[i + 1] || '')) {
        for (; firstWithoutDiagnostic < details.length; firstWithoutDiagnostic++) details[firstWithoutDiagnostic].excerpt = excerpt;
      }
      continue;
    }
    const fileLine = VITEST_FILE.exec(line);
    if (fileLine) {
      file = relativeFile(fileLine[1], root);
      continue;
    }
    const cross = /^\s*×\s+(.+)$/.exec(line);
    if (cross) {
      const names = cross[1].replace(/\s+[\d.]+\s*(?:ms|s)\s*$/, '').trim().split(/\s+>\s+/);
      const error = /^\s*→\s*(.*)$/.exec(lines[i + 1] || '');
      crosses.push(failure(file, names, error ? excerptOf([error[1]]) : ''));
    }
  }
  // In the progress list Vitest often omits suite names. Its later FAIL record identifies the same test in full.
  const byName = new Map();
  for (const f of details) {
    if (!byName.has(f.name)) byName.set(f.name, []);
    byName.get(f.name).push(f);
  }
  const progressOnly = crosses.filter(f => {
    const candidates = byName.get(f.name);
    const match = candidates?.findIndex(d => (!f.file || d.file === f.file) && (!f.suite || d.suite === f.suite)) ?? -1;
    if (match < 0) return true;
    candidates.splice(match, 1);
    return false;
  });
  return { counts, failures: details.concat(progressOnly), next: i, finished };
}

export function parseTestOutput(text) {
  const lines = stripVTControlCharacters(String(text ?? '')).split(/\r\n?|\n/);
  const kinds = new Set();
  let counts = countsOf(null);
  const failures = [];
  const sections = [];
  const records = new Map();
  let parsed = false;
  for (let i = 0; i < lines.length; i++) {
    const kind = tapStart(lines[i]) ? 'tap' : vitestStart(lines[i]) ? 'vitest' : null;
    if (!kind) continue;
    const run = kind === 'tap' ? parseTap(lines, i, records) : parseVitest(lines, i);
    i = run.next - 1;
    if (!kinds.size) {
      counts = { ...run.counts };
    } else {
      for (const key of COUNT_KEYS) {
        counts[key] = counts[key] === null || run.counts[key] === null ? null : counts[key] + run.counts[key];
      }
    }
    kinds.add(kind);
    for (const f of run.failures) failures.push(Object.assign(f, { section: sections.length }));
    sections.push({ kind, counts: run.counts, finished: run.finished });
    parsed ||= run.failures.length > 0 || COUNT_KEYS.some(key => run.counts[key] !== null);
  }
  return { parsed, kinds: [...kinds], counts, failures, sections, records };
}

/**
 * `failure` is a test as `reference` (a parse in which it failed or was cancelled) names it. Did it run and pass in
 * `parsed`, another run of the same command on the same commit? Only positive evidence counts:
 *   'record'  its own TAP result is there: as many results carry its name as in the reference, and as many of them
 *             ran (one more when it was cancelled there). A name several files share is never guessed at.
 *   'counts'  the runner it belongs to is in the same place of the chain, read its closing summary and reports no
 *             fewer tests, and no more cancelled, skipped or todo ones, than when the test failed.
 * null: it failed or was cancelled here too, its runner was never reached, its file stopped early, or nothing says.
 */
export function passEvidence(parsed, reference, failure) {
  if (parsed.failures.some(f => f.id === failure.id)) return null;
  if (failure.key != null) {
    const [seenThen, ranThen] = reference.records.get(failure.key) || [0, 0];
    const [seen, ran] = parsed.records.get(failure.key) || [0, 0];
    if (seenThen > 0 && seen >= seenThen && ran >= ranThen + (failure.cancelled ? 1 : 0)) return 'record';
  }
  const at = failure.section;
  const now = parsed.sections;
  const then = reference.sections;
  if (failure.cancelled || !then[at] || !now[at]) return null;
  for (let i = 0; i <= at; i++) {
    if (now[i].kind !== then[i].kind) return null;
    if (i < at && now[i].counts.tests !== then[i].counts.tests) return null;
  }
  const a = now[at].counts;
  const b = then[at].counts;
  if (!now[at].finished || a.tests === null || b.tests === null || a.tests < b.tests) return null;
  if (['cancelled', 'skip', 'todo'].some(key => (a[key] ?? 0) > (b[key] ?? 0))) return null;
  return 'counts';
}

export function buildFailureReport({
  output, exitCode, parsed = parseTestOutput(output), maxChars = 8000, newFailureIds, unconfirmedFailureIds,
  flakyFailureIds, knownFailureIds, details, logPath, earlierLogPaths = [],
}) {
  const limit = Math.max(0, Math.floor(maxChars) || 0);
  const summary = parsed.parsed ? COUNT_KEYS.map(key => `${key} ${parsed.counts[key] ?? '?'}`).join(', ')
    : 'Could not parse test output.';
  let report = `Exit code: ${exitCode ?? 'unknown'}\n${summary}`.slice(0, limit);
  // A new failure blocks the join and comes first; so does one that could not be confirmed. A flaky test and a
  // failure the base has are listed apart, after them: neither is the slice's to repair.
  const groups = [
    [new Set(newFailureIds), '[NEW] '], [new Set(unconfirmedFailureIds), '[NOT CONFIRMED] '], [null, ''],
    [new Set(flakyFailureIds), '[flaky] '], [new Set(knownFailureIds), '[also fails on base] '],
  ];
  const rank = f => { const at = groups.findIndex(([ids]) => ids?.has(f.id)); return at < 0 ? 2 : at; };
  const about = id => (details instanceof Map ? details.get(id) : details?.[id]) || '';
  const entries = parsed.failures.slice().sort((a, b) => rank(a) - rank(b)).map(f => ({
    label: `\n- ${groups[rank(f)][1]}${failureTitle(f)}`,
    excerpt: [about(f.id), f.excerpt].filter(Boolean).join('\n'),
  }));

  // Reserve space for names and the log before spending any on diagnostics. Even the first large assertion
  // must leave the next test identifiable and the full diagnostics reachable.
  const earlier = earlierLogPaths.filter(Boolean);
  const log = logPath ? `\nFull log: ${logPath}${earlier.length ? `\nEarlier runs: ${earlier.join(', ')}` : ''}` : '';
  let room = limit - report.length;
  const includeLog = log.length + Math.min(80, entries[0]?.label.length ?? 0) <= room;
  if (includeLog) room -= log.length;
  const visible = [];
  for (const entry of entries) {
    if (entry.label.length > room) {
      if (!visible.length && room > 0) {
        visible.push({ label: entry.label.slice(0, room), excerpt: '' });
        room = 0;
      }
      break;
    }
    visible.push(entry);
    room -= entry.label.length;
  }
  const omitted = entries.length - visible.length;
  const more = omitted ? `\n… ${omitted} more failing tests` : '';
  const showMore = more.length <= room;
  if (showMore) room -= more.length;
  for (const [index, entry] of visible.entries()) {
    report += entry.label;
    const allowance = Math.floor(room / (visible.length - index));
    if (entry.excerpt && allowance > 3) {
      const detail = ('\n  ' + entry.excerpt.replaceAll('\n', '\n  ')).slice(0, allowance);
      report += detail;
      room -= detail.length;
    }
  }
  if (showMore) report += more;
  if (includeLog) report += log;
  const prefix = '\nOutput tail:\n';
  const tailRoom = limit - report.length - prefix.length;
  if (output && tailRoom > 0) report += prefix + stripVTControlCharacters(String(output)).slice(-tailRoom);
  return report;
}

export function writeFullLog({ dir, name, output, keep = 20 }) {
  if (typeof dir !== 'string' || !dir.trim()) throw new TypeError('Supply a directory for the test logs.');
  if (!isPlainName(name)) throw new TypeError('A test log name must be one filename.');
  if (!Number.isSafeInteger(keep) || keep < 1) throw new RangeError('Keep at least one test log.');
  const root = makeConfinedDir(dirname(resolve(dir)), resolve(dir));
  const filename = name.endsWith('.log') ? name : name + '.log';
  const path = join(root, filename);
  canonicalInside(root, path);
  replaceFileAtomic(path, output);

  // Only regular log files participate in retention. unlink never follows the last component or removes a directory.
  const older = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === filename || !entry.name.endsWith('.log') || !entry.isFile()) continue;
    const file = join(root, entry.name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile()) older.push({ file, stat });
  }
  older.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || a.file.localeCompare(b.file));
  for (const { file, stat } of older.slice(keep - 1)) {
    try {
      const now = lstatSync(file, { throwIfNoEntry: false });
      if (!now || now.ino !== stat.ino || now.dev !== stat.dev) continue;
      canonicalInside(root, file);
      unlinkSync(file);
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
  return path;
}
