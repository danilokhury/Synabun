/**
 * SynaBun — crash reports: the durable record of every abnormal end
 *
 * Every process of SynaBun whose death a person meets as "SynaBun crashed" (the
 * Neural Interface server, its supervisor, the MCP server, the desktop app and
 * its renderer / GPU processes) ends in one report here:
 *
 *   DATA_HOME/data/crash-reports/
 *     crash-<id>.json     the report, machine-readable (CRASH_REPORT_VERSION)
 *     crash-<id>.txt      the same report as a person reads it (renderCrashReportText)
 *     blackbox/           the flight recorders of running processes (lib/crash-blackbox.js)
 *     node-reports/       Node's own diagnostic reports of a fatal error, until they are read into a report
 *     dumps/              the desktop app's local crash dumps (never uploaded, never part of a report)
 *
 * A report is written by whoever can: the dying process itself for a JavaScript
 * failure, whatever survives it (the supervisor, the desktop app) for a native
 * crash or a kill, and the next start for an end nobody saw (lib/crash-process.js
 * sweepUncleanEnds). They all go through recordCrash(), which keeps ONE report
 * per death of a process: a later writer adds what it knows (the exit status,
 * what recovery did, what Windows recorded) to the report that is there.
 *
 * Privacy: a report is made to be handed to other people. Every string passes
 * the caller's `redact` (lib/log-redact.js redactSecrets) and loses the home
 * folder's name; a report holds no environment but an allowlist, no command
 * line but a program's name and its flags, no request but its route pattern,
 * and never a prompt, a message, a memory or a file's content. A writer that
 * hands in no `redact` is refused.
 *
 * Writes are whole (a temporary file renamed into place), tried again while a
 * scanner holds the folder (Windows), and land in the system's temp folder when
 * the data home cannot take them; the next sweep brings those home. Retention is
 * bounded by count and by size. Nothing here throws.
 *
 * Imports node: modules only. packaging/desktop/src/crash-reports.mjs is this
 * file, byte for byte (the desktop window cannot reach the application's
 * files); packaging/tests/desktop-crash.test.mjs fails when the two differ.
 */

import { createHash, randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const CRASH_REPORT_VERSION = 1;
export const CRASH_REPORTS_FOLDER = 'crash-reports';

/** Every process a report can be about. */
export const CRASH_ROLES = Object.freeze(['server', 'supervisor', 'mcp', 'desktop-main', 'desktop-renderer', 'desktop-gpu', 'desktop-utility', 'pty-host']);

/**
 * What a report can say happened. `severity` 'crash' is something that went wrong inside SynaBun; 'info' is an end
 * SynaBun did not cause and could not prevent (the computer shut down), kept so that "it was not a crash" has a record.
 */
export const CRASH_KINDS = Object.freeze({
  'js-error': { severity: 'crash', words: 'a JavaScript error nothing handled' },
  'node-fatal': { severity: 'crash', words: 'a fatal error inside Node.js or V8' },
  'out-of-memory': { severity: 'crash', words: 'it ran out of memory' },
  'native-crash': { severity: 'crash', words: 'a native crash (a fail-fast or an invalid memory access)' },
  killed: { severity: 'crash', words: 'it was ended by force from outside' },
  hang: { severity: 'crash', words: 'it had stopped responding when it ended' },
  'crash-loop': { severity: 'crash', words: 'it kept crashing and was not started again' },
  'startup-failure': { severity: 'crash', words: 'it ended before it was up' },
  'unclean-end': { severity: 'crash', words: 'it ended without saying why' },
  'machine-restart': { severity: 'info', words: 'the computer shut down, restarted or lost power while it ran' },
  'renderer-crash': { severity: 'crash', words: 'the window\'s page process ended' },
  'gpu-crash': { severity: 'crash', words: 'the graphics process ended' },
  'child-crash': { severity: 'crash', words: 'a helper process ended' },
});

/** How many reports are kept, and how much disk they may take; the oldest go first. */
export const CRASH_RETENTION = Object.freeze({
  maxReports: 40,
  maxBytes: 24 * 1024 * 1024,
  /** Reports of an end SynaBun did not cause (severity 'info': the computer went down): only the newest few are kept, so they never push a crash out. */
  maxInfoReports: 5,
  /** Node diagnostic reports nobody read into a crash report, and black boxes nobody claimed: removed past this age. */
  strayMaxAgeMs: 14 * 24 * 60 * 60 * 1000,
  maxDumps: 5,
  maxDumpBytes: 256 * 1024 * 1024,
});

/** The bounds of one report: what keeps a file small enough to send and to read. */
export const CRASH_LIMITS = Object.freeze({
  string: 2000,
  message: 1200,
  stackLines: 60,
  stackLine: 400,
  logLines: 120,
  logLine: 400,
  events: 80,
  requests: 60,
  samples: 150,
  trend: 240,
  stalls: 30,
  modules: 400,
  notes: 30,
  env: 60,
});

const ID = /^\d{8}T\d{6}Z-[a-z][a-z-]{1,19}-[0-9a-f]{8}$/;
const FILE = /^crash-(\d{8}T\d{6}Z-[a-z][a-z-]{1,19}-[0-9a-f]{8})\.json$/;
// What a write to a folder someone else holds for a moment answers (Windows: an antivirus scanning what it just saw).
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE', 'ENOTEMPTY']);

/** True for the id of a report: the only thing a request, a tool or a page ever names. */
export function isCrashReportId(id) {
  return typeof id === 'string' && ID.test(id);
}

/** Where everything is. */
export function crashPaths(dataHome) {
  const dir = join(dataHome, 'data', CRASH_REPORTS_FOLDER);
  return {
    dir,
    blackbox: join(dir, 'blackbox'),
    nodeReports: join(dir, 'node-reports'),
    dumps: join(dir, 'dumps'),
    /**
     * Where a report goes while the data home cannot take it: a folder of the system's temp folder that belongs to
     * this data home alone (named after it), so one install never adopts another's report.
     */
    fallback: join(tmpdir(), 'synabun-crash-reports', createHash('sha1').update(resolve(dataHome)).digest('hex').slice(0, 16)),
  };
}

export function crashReportFiles(dataHome, id) {
  const { dir } = crashPaths(dataHome);
  return { json: join(dir, `crash-${id}.json`), text: join(dir, `crash-${id}.txt`) };
}

const stampOf = (at) => new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

export function newCrashReportId(role, at = Date.now(), random = () => randomBytes(4).toString('hex')) {
  const clean = CRASH_ROLES.includes(role) ? role : 'server';
  return `${stampOf(at)}-${clean}-${random()}`;
}

// ── Scrubbing ──

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `scrub(text)`: the caller's secret redaction, then the home folder (and so the account's name) out of every path:
 * C:\Users\jane\AppData\… and /Users/jane/… read ~\AppData\… and ~/…. `home` is this computer's unless handed in.
 */
export function createScrubber({ redact, home = safe(homedir, '') } = {}) {
  if (typeof redact !== 'function') throw new TypeError('a crash report needs the redaction function (lib/log-redact.js redactSecrets)');
  const patterns = [];
  if (home && home.length > 3) {
    // Either slash between its folders (and doubled ones); its own first slash is one slash, so the two of
    // file:///Users/jane stay.
    const parts = home.split(/[\\/]+/);
    const flexible = parts.map(escapeRe).join('[\\\\/]+').replace(/^\[\\\\\/\]\+/, '[\\\\/]');
    patterns.push([new RegExp(flexible, 'gi'), '~']);
  }
  // Any account's folder, this computer's or one a log line names.
  patterns.push([/\b([A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+)[^\\/\s"'<>|:*?]+/g, '~']);
  patterns.push([/(^|[\s"'=(:,])\/(?:Users|home)\/[^/\s"'<>:]+/g, '$1~']);
  return (value) => {
    let text = String(value ?? '');
    if (!text) return text;
    try { text = String(redact(text)); } catch { return '[unreadable]'; }
    for (const [pattern, replacement] of patterns) text = text.replace(pattern, replacement);
    return text;
  };
}

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text);

/** Every string inside `value` scrubbed and cut, arrays and objects copied, at most `depth` levels and `maxItems` per list. */
function scrubDeep(value, scrub, { depth = 6, max = CRASH_LIMITS.string, maxItems = 500 } = {}) {
  if (typeof value === 'string') return cut(scrub(value), max);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') return undefined;
  if (depth <= 0) return undefined;
  if (Array.isArray(value)) return value.slice(0, maxItems).map(item => scrubDeep(item, scrub, { depth: depth - 1, max, maxItems })).filter(item => item !== undefined);
  const out = {};
  let count = 0;
  for (const [key, item] of Object.entries(value)) {
    if (++count > maxItems) break;
    const clean = scrubDeep(item, scrub, { depth: depth - 1, max, maxItems });
    if (clean !== undefined) out[String(key).slice(0, 80)] = clean;
  }
  return out;
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const int = (value) => (Number.isInteger(value) ? value : null);
const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '');

// ── Building a report ──

/** An error as a report keeps it: { name, message, code, origin, stack[] }, or null. */
export function describeError(error, origin = '') {
  if (error === undefined || error === null) return null;
  const isError = typeof error === 'object';
  const stack = isError && typeof error.stack === 'string' ? error.stack : '';
  const message = isError ? String(error.message ?? '') : String(error);
  const lines = stack.split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
  // The stack's first lines repeat the name and the message: only the frames are kept as the stack.
  const frames = lines.filter(line => /^\s*at\s/.test(line));
  return {
    name: text(isError ? String(error.name || error.constructor?.name || 'Error') : typeof error, 80),
    message,
    code: isError && (typeof error.code === 'string' || typeof error.code === 'number') ? String(error.code).slice(0, 60) : '',
    origin: text(origin, 40),
    stack: frames.length ? frames : lines.slice(1),
    ...(isError && error.cause ? { cause: describeError(error.cause, 'cause') } : {}),
  };
}

function cleanError(error, scrub) {
  if (!error || typeof error !== 'object') return null;
  const stack = (Array.isArray(error.stack) ? error.stack : String(error.stack || '').split(/\r?\n/))
    .filter(line => typeof line === 'string' && line.trim())
    .slice(0, CRASH_LIMITS.stackLines)
    .map(line => cut(scrub(line.trim()), CRASH_LIMITS.stackLine));
  return {
    name: text(scrub(error.name || 'Error'), 80),
    message: cut(scrub(error.message || ''), CRASH_LIMITS.message),
    code: text(scrub(error.code || ''), 60),
    origin: text(error.origin || '', 40),
    stack,
    ...(error.cause ? { cause: cleanError(error.cause, scrub) } : {}),
  };
}

function cleanExit(exit) {
  if (!exit || typeof exit !== 'object') return null;
  const code = int(exit.code);
  const signal = typeof exit.signal === 'string' && /^SIG[A-Z0-9]{1,10}$/.test(exit.signal) ? exit.signal : null;
  const hex = typeof exit.hex === 'string' && /^0x[0-9A-Fa-f]{8}$/.test(exit.hex) ? `0x${exit.hex.slice(2).toUpperCase()}` : null;
  if (code === null && !signal && !hex && !exit.reason) return null;
  return {
    code, signal, hex,
    name: text(exit.name || '', 60) || null,
    kind: typeof exit.kind === 'string' && /^[a-z][a-z-]{0,23}$/.test(exit.kind) ? exit.kind : 'exit',
    detail: text(exit.detail || '', 300),
    text: text(exit.text || '', 200),
    // Electron's own word for how a renderer or a helper process ended ('crashed', 'oom', 'killed', 'launch-failed', …).
    ...(typeof exit.reason === 'string' && /^[a-z][a-z-]{0,29}$/.test(exit.reason) ? { reason: exit.reason } : {}),
  };
}

/** The first frame of a stack that is SynaBun's or the program's own (not node:internal), without line noise. */
function topFrame(stack) {
  for (const line of stack || []) {
    const found = /^\s*at\s+(?:async\s+)?(?:(.+?)\s+\()?(.*?)(?::(\d+))?(?::\d+)?\)?$/.exec(String(line));
    if (!found) continue;
    const where = String(found[2] || '').replace(/^file:\/\/\/?/, '').replace(/\\/g, '/');
    if (!where || /^node:/.test(where) || where === 'native' || where === '<anonymous>') continue;
    const file = where.split('/').slice(-2).join('/');
    return `${found[1] ? `${found[1]} ` : ''}${file}${found[3] ? `:${found[3]}` : ''}`.slice(0, 160);
  }
  return '';
}

/**
 * What makes two reports "the same crash": the process, the kind, how it ended and, for a JavaScript failure, the
 * error's name and the place it was thrown. The faulting module Windows names later is shown beside it, never part
 * of the key: a report read before and after that lookup stays in one group.
 */
export function signatureOf(report) {
  const parts = [report.process?.role || 'unknown', report.kind || 'unknown'];
  const exit = report.exit;
  if (exit?.hex) parts.push(exit.hex);
  else if (exit?.signal) parts.push(exit.signal);
  else if (exit?.reason) parts.push(exit.reason);
  else if (Number.isInteger(exit?.code) && report.kind !== 'js-error') parts.push(`exit ${exit.code}`);
  const error = report.error;
  if (error?.name) {
    parts.push(error.name + (error.code ? ` ${error.code}` : ''));
    const frame = topFrame(error.stack);
    // A failure without a frame is told apart by its message, numbers out (ports, pids, sizes change every time).
    parts.push(frame || String(error.message || '').replace(/\d+/g, '#').slice(0, 80));
  } else if (report.node?.message) {
    parts.push(String(report.node.message).replace(/\d+/g, '#').slice(0, 80));
  }
  const words = parts.filter(Boolean).join(' | ');
  const module = report.windows?.applicationError?.module || '';
  return {
    key: createHash('sha1').update(words).digest('hex').slice(0, 12),
    text: words,
    ...(module ? { module: String(module).slice(0, 120) } : {}),
  };
}

function titleOf(report) {
  const who = {
    server: 'SynaBun\'s server', supervisor: 'SynaBun\'s server supervisor', mcp: 'SynaBun\'s MCP server',
    'desktop-main': 'The SynaBun app', 'desktop-renderer': 'The SynaBun window\'s page', 'desktop-gpu': 'The SynaBun app\'s graphics process',
    'desktop-utility': 'A helper process of the SynaBun app', 'pty-host': /^pt(?:-|$)/i.test(report.system?.locale || '') ? 'O host de terminais do SynaBun' : 'SynaBun\'s terminal host',
  }[report.process?.role] || 'A SynaBun process';
  const kind = CRASH_KINDS[report.kind]?.words || 'it ended unexpectedly';
  // The error or the exit status says more than the kind's words when it names the same thing.
  const error = report.error ? `${report.error.name}: ${report.error.message}`.slice(0, 180) : '';
  const exit = report.exit ? `${report.exit.text || report.exit.reason || ''}${report.exit.name && report.exit.name !== report.exit.signal ? `, ${report.exit.name}` : ''}` : '';
  return `${who}: ${kind}${error || exit ? ` (${error || exit})` : ''}`.slice(0, 320);
}

function cleanSystem(system = {}, scrub) {
  return {
    platform: text(system.platform, 20),
    osName: text(scrub(system.osName || ''), 80),
    osVersion: text(scrub(system.osVersion || ''), 160),
    osRelease: text(system.osRelease, 60),
    arch: text(system.arch, 20),
    locale: text(system.locale, 40),
    tzOffsetMin: int(system.tzOffsetMin),
    node: text(system.node, 40),
    v8: text(system.v8, 40),
    electron: text(system.electron, 40) || null,
    chrome: text(system.chrome, 40) || null,
    totalMem: num(system.totalMem),
    freeMem: num(system.freeMem),
    cpus: int(system.cpus),
    cpuModel: text(scrub(system.cpuModel || ''), 120),
    machineUptimeSec: num(system.machineUptimeSec),
  };
}

function cleanProcess(proc = {}, scrub) {
  return {
    role: CRASH_ROLES.includes(proc.role) ? proc.role : 'server',
    pid: int(proc.pid),
    ppid: int(proc.ppid),
    startedAt: num(proc.startedAt),
    endedAt: num(proc.endedAt),
    uptimeMs: num(proc.uptimeMs),
    ...(proc.program ? { program: text(scrub(proc.program), 120) } : {}),
    ...(Array.isArray(proc.flags) ? { flags: proc.flags.filter(flag => typeof flag === 'string').slice(0, 30).map(flag => text(scrub(flag), 80)) } : {}),
    ...(proc.bootId ? { bootId: text(String(proc.bootId), 64) } : {}),
    ...(proc.name ? { name: text(scrub(proc.name), 80) } : {}),
  };
}

function cleanRecovery(recovery, scrub) {
  if (!recovery || typeof recovery !== 'object') return null;
  const actions = ['restarted', 'gave-up', 'continued', 'reloaded', 'stopped', 'none', 'reported-at-next-start'];
  return {
    action: actions.includes(recovery.action) ? recovery.action : 'none',
    ...(int(recovery.crashesInWindow) !== null ? { crashesInWindow: recovery.crashesInWindow } : {}),
    ...(int(recovery.limit) !== null ? { limit: recovery.limit } : {}),
    ...(num(recovery.windowSec) !== null ? { windowSec: recovery.windowSec } : {}),
    ...(recovery.by ? { by: text(recovery.by, 40) } : {}),
    ...(recovery.detail ? { detail: cut(scrub(recovery.detail), 400) } : {}),
  };
}

function cleanLog(log, scrub) {
  if (!log || typeof log !== 'object' || !Array.isArray(log.files)) return null;
  const files = [];
  for (const file of log.files.slice(0, 6)) {
    if (!file || !Array.isArray(file.lines)) continue;
    files.push({
      name: text(scrub(file.name || ''), 80),
      lines: file.lines.slice(-CRASH_LIMITS.logLines).map(line => cut(scrub(String(line ?? '')), CRASH_LIMITS.logLine)),
    });
  }
  return files.length ? { files } : null;
}

function cleanWindows(windows, scrub) {
  if (!windows || typeof windows !== 'object') return null;
  const status = ['found', 'pending', 'none', 'unavailable'].includes(windows.status) ? windows.status : 'none';
  const crash = windows.applicationError && typeof windows.applicationError === 'object' ? windows.applicationError : null;
  const wer = windows.wer && typeof windows.wer === 'object' ? windows.wer : null;
  return {
    status,
    ...(num(windows.lookedUpAt) !== null ? { lookedUpAt: windows.lookedUpAt } : {}),
    ...(crash ? {
      applicationError: {
        time: num(crash.time),
        app: text(scrub(crash.app || ''), 120), appVersion: text(crash.appVersion, 60),
        module: text(scrub(crash.module || ''), 120), moduleVersion: text(crash.moduleVersion, 60),
        exceptionCode: text(crash.exceptionCode, 20), offset: text(crash.offset, 40), pid: int(crash.pid),
        appPath: text(scrub(crash.appPath || ''), 300), modulePath: text(scrub(crash.modulePath || ''), 300),
        reportId: text(crash.reportId, 80),
      },
    } : {}),
    ...(wer ? {
      wer: {
        bucket: text(wer.bucket, 40),
        fastFail: int(wer.fastFail),
        fastFailMeaning: text(wer.fastFailMeaning || '', 200),
        folder: text(scrub(wer.folder || ''), 300),
      },
    } : {}),
    ...(windows.summary ? { summary: cut(scrub(windows.summary), 600) } : {}),
  };
}

/**
 * A report from what a writer knows (an "incident"). Everything is checked field by field, scrubbed and cut: what a
 * tool, a page or a person is shown comes from here only.
 *
 * @param {object} incident  { kind, process, app, system, exit, error, recovery, lost, activity, memory, eventLoop,
 *                             log, node, modules, windows, env, dumps, notes, terminal, source, at }
 * @param {{ redact: (text: string) => string, now?: () => number, id?: string }} options
 */
export function buildCrashReport(incident = {}, { redact, scrub = null, now = () => Date.now(), id = null, home } = {}) {
  const clean = scrub || createScrubber({ redact, home });
  const at = num(incident.at) ?? now();
  const proc = cleanProcess(incident.process, clean);
  if (proc.endedAt === null) proc.endedAt = at;
  // (a start nobody knows is written as the end: no uptime is made up from it)
  if (proc.uptimeMs === null && proc.startedAt !== null && proc.endedAt > proc.startedAt) proc.uptimeMs = proc.endedAt - proc.startedAt;
  const kind = Object.prototype.hasOwnProperty.call(CRASH_KINDS, incident.kind) ? incident.kind : 'unclean-end';
  const report = {
    v: CRASH_REPORT_VERSION,
    id: isCrashReportId(id) ? id : newCrashReportId(proc.role, at),
    createdAt: at,
    updatedAt: now(),
    kind,
    severity: CRASH_KINDS[kind].severity,
    title: '',
    // The process is gone (true), or it reported an error and went on (false).
    terminal: incident.terminal !== false,
    occurrences: 1,
    sources: [text(incident.source || 'self', 40)],
    process: proc,
    app: {
      version: text(String(incident.app?.version ?? ''), 40),
      install: text(String(incident.app?.install ?? ''), 40),
    },
    system: cleanSystem(incident.system, clean),
    exit: cleanExit(incident.exit),
    error: cleanError(incident.error, clean),
    recovery: cleanRecovery(incident.recovery, clean),
    lost: incident.lost ? scrubDeep(incident.lost, clean, { depth: 3, max: 300, maxItems: 40 }) : null,
    activity: incident.activity ? scrubDeep(incident.activity, clean, { depth: 5, max: 300, maxItems: 200 }) : null,
    memory: incident.memory ? scrubDeep(incident.memory, clean, { depth: 4, max: 200, maxItems: 400 }) : null,
    eventLoop: incident.eventLoop ? scrubDeep(incident.eventLoop, clean, { depth: 4, max: 200, maxItems: 400 }) : null,
    log: cleanLog(incident.log, clean),
    node: incident.node ? scrubDeep(incident.node, clean, { depth: 5, max: 500, maxItems: 400 }) : null,
    modules: incident.modules ? scrubDeep(incident.modules, clean, { depth: 3, max: 300, maxItems: CRASH_LIMITS.modules }) : null,
    windows: cleanWindows(incident.windows, clean),
    env: incident.env ? scrubDeep(incident.env, clean, { depth: 1, max: 300, maxItems: CRASH_LIMITS.env }) : null,
    dumps: Array.isArray(incident.dumps) ? incident.dumps.slice(0, 10).map(name => text(clean(String(name)), 160)) : [],
    notes: (Array.isArray(incident.notes) ? incident.notes : []).slice(0, CRASH_LIMITS.notes).map(note => cut(clean(String(note)), 400)),
  };
  report.signature = signatureOf(report);
  report.title = titleOf(report);
  return report;
}

/** The kinds a later, better-informed writer may replace: what a writer says when it only knows that something ended. */
const WEAK_KINDS = new Set(['unclean-end', 'killed', 'startup-failure']);

/**
 * What a later writer knows, added to a report that is there: its exit status, what recovery did, what Windows
 * recorded, a log's last lines. A field the report has is kept unless the newcomer's is the better-informed one (the
 * exit status and the Windows events always are; a kind only replaces a weak one).
 */
export function mergeCrashReport(existing, incident = {}, options = {}) {
  const added = buildCrashReport({ ...incident, process: { ...existing.process, ...(incident.process || {}), role: existing.process?.role } }, { ...options, id: existing.id });
  const merged = { ...existing, updatedAt: added.updatedAt };
  const has = (key) => incident[key] !== undefined && incident[key] !== null;
  if (has('exit') && added.exit) merged.exit = added.exit;
  if (has('recovery') && added.recovery) merged.recovery = added.recovery;
  if (has('windows') && added.windows && (added.windows.status === 'found' || !existing.windows || existing.windows.status !== 'found')) merged.windows = added.windows;
  for (const key of ['error', 'lost', 'activity', 'memory', 'eventLoop', 'log', 'node', 'modules', 'env']) {
    if (has(key) && added[key] && !existing[key]) merged[key] = added[key];
  }
  // A kind that only says "it ended" gives way to one that says how; a kind that says how is never replaced.
  if (has('kind') && incident.kind !== existing.kind && WEAK_KINDS.has(existing.kind) && (!WEAK_KINDS.has(incident.kind) || existing.kind === 'unclean-end')) {
    merged.kind = added.kind;
  }
  // Node's own diagnostic report, read late, says more than an exit status: 0xC0000409 after a heap limit was the
  // process running out of memory, not a fault in a module.
  if (has('node') && added.node && ['out-of-memory', 'node-fatal'].includes(incident.kind) && ['native-crash', 'killed'].includes(existing.kind)) merged.kind = added.kind;
  merged.severity = CRASH_KINDS[merged.kind]?.severity || 'crash';
  merged.dumps = [...new Set([...(existing.dumps || []), ...added.dumps])].slice(0, 10);
  merged.notes = [...new Set([...(existing.notes || []), ...added.notes])].slice(0, CRASH_LIMITS.notes);
  merged.sources = [...new Set([...(existing.sources || []), ...added.sources])].slice(0, 8);
  if (incident.terminal === false && existing.terminal === false) merged.occurrences = Math.min(9999, (existing.occurrences || 1) + 1);
  if (incident.terminal !== false) merged.terminal = true;
  merged.process = {
    ...existing.process,
    // (when it ended is the first writer's word: a later one read another clock, or a file's time)
    ...((existing.process?.endedAt ?? null) === null && added.process.endedAt !== null ? { endedAt: added.process.endedAt } : {}),
    ...(existing.process?.startedAt === null && added.process.startedAt !== null ? { startedAt: added.process.startedAt } : {}),
  };
  if (merged.process.startedAt !== null && merged.process.endedAt !== null) merged.process.uptimeMs = Math.max(0, merged.process.endedAt - merged.process.startedAt);
  if (!merged.app?.version && added.app.version) merged.app = added.app;
  if (!merged.system?.platform && added.system.platform) merged.system = added.system;
  const seenBefore = existing.signature?.seenBefore;
  merged.signature = { ...signatureOf(merged), ...(Number.isInteger(seenBefore) ? { seenBefore } : {}) };
  merged.title = titleOf(merged);
  return merged;
}

// ── The text a person reads ──

const pad = (label) => `${label}:`.padEnd(13);
const two = (n) => String(n).padStart(2, '0');

function utc(at) {
  if (!Number.isFinite(at)) return 'unknown';
  return new Date(at).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function local(at, offsetMin) {
  if (!Number.isFinite(at) || !Number.isInteger(offsetMin)) return '';
  const shifted = new Date(at + offsetMin * 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  return `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}:${two(shifted.getUTCSeconds())} UTC${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** 4 h 15 min, 37 s, 1 d 02 h. */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min ${two(total % 60)} s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${two(minutes % 60)} min`;
  return `${Math.floor(hours / 24)} d ${two(hours % 24)} h`;
}

/** 1.4 GB, 312 MB, 18 KB. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  const abs = Math.abs(bytes);
  if (abs >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (abs >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (abs >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

const section = (title, lines) => (lines.length ? ['', title, '-'.repeat(title.length), ...lines] : []);

/** "Windows 11 Pro 10.0.26100", "macOS Darwin Kernel Version 27.2.0: …": the name, the version and the build, each once. */
function osLine(system) {
  const name = system.osName || system.platform || '?';
  const version = system.osVersion || '';
  const head = version && version.toLowerCase().startsWith(name.toLowerCase()) ? version : [name, version].filter(Boolean).join(' ');
  return system.osRelease && !head.includes(system.osRelease) ? `${head} ${system.osRelease}` : head;
}

function exitLines(report) {
  const exit = report.exit;
  const lines = [];
  if (exit) {
    const head = exit.signal ? `signal ${exit.signal}` : exit.code !== null ? `exit code ${exit.code}${exit.hex ? ` = ${exit.hex}` : ''}` : exit.reason ? `reason "${exit.reason}"` : 'no exit status';
    lines.push(`${head}${exit.name && exit.name !== exit.signal ? ` (${exit.name})` : ''}`);
    if (exit.detail) lines.push(`Meaning: ${exit.detail}`);
    if (exit.reason && (exit.code !== null || exit.signal)) lines.push(`Reported as: ${exit.reason}`);
  }
  lines.push(`Classified as: ${report.kind}: ${CRASH_KINDS[report.kind]?.words || ''}`);
  if (report.severity === 'info') lines.push('This is not a fault inside SynaBun: it is kept so that the end has a record.');
  return lines;
}

function recoveryLines(report) {
  const recovery = report.recovery;
  if (!recovery) return [];
  const words = {
    restarted: 'The process was started again automatically.',
    'gave-up': 'It was NOT started again: it had crashed too often in a short time.',
    continued: 'The process went on running after reporting this error.',
    reloaded: 'The page was loaded again.',
    stopped: 'It was not started again.',
    none: 'Nothing was restarted.',
    'reported-at-next-start': 'Nobody saw it end: this report was put together at the next start.',
  }[recovery.action];
  const lines = [words];
  if (recovery.crashesInWindow !== undefined) lines.push(`Crashes in the last ${recovery.windowSec ?? '?'} s: ${recovery.crashesInWindow}${recovery.limit !== undefined ? ` (limit ${recovery.limit})` : ''}`);
  if (recovery.detail) lines.push(recovery.detail);
  return lines;
}

function lostLines(lost) {
  if (!lost || typeof lost !== 'object') return [];
  const lines = [];
  const counts = lost.running && typeof lost.running === 'object' ? Object.entries(lost.running).filter(([, n]) => Number(n) > 0) : [];
  if (counts.length) lines.push(`Running when it ended: ${counts.map(([name, n]) => `${name} ${n}`).join(', ')}`);
  else if (lost.running) lines.push('Nothing was recorded as running when it ended.');
  for (const note of Array.isArray(lost.notes) ? lost.notes : []) lines.push(String(note));
  return lines;
}

function activityLines(activity, endedAt) {
  if (!activity || typeof activity !== 'object') return [];
  const lines = [];
  const ago = (at) => (Number.isFinite(at) && Number.isFinite(endedAt) ? `-${((endedAt - at) / 1000).toFixed(1)}s`.padStart(9) : '        ?');
  if (Number.isFinite(activity.lastSeenAt)) lines.push(`Last sign of life: ${utc(activity.lastSeenAt)}${Number.isFinite(endedAt) ? ` (${formatDuration(Math.max(0, endedAt - activity.lastSeenAt))} before the end)` : ''}`);
  if (Number.isFinite(activity.stalledMs) && activity.stalledMs > 0) lines.push(`Main thread not responding for: ${formatDuration(activity.stalledMs)} when it ended${activity.stalledDuring ? ` (last activity: ${activity.stalledDuring})` : ''}`);
  if (activity.lastActivity) lines.push(`Last named activity: ${activity.lastActivity}`);
  if (activity.state && typeof activity.state === 'object') {
    const pairs = Object.entries(activity.state).filter(([, value]) => typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean');
    if (pairs.length) lines.push(`State: ${pairs.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  }
  const events = Array.isArray(activity.events) ? activity.events : [];
  if (events.length) {
    lines.push('', `Recent events (newest last, time before the end):`);
    for (const event of events) {
      const { at, kind, ...rest } = event || {};
      const detail = Object.entries(rest).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(' ') : value}`).join(' ');
      lines.push(`  ${ago(at)}  ${String(kind || 'event').padEnd(11)} ${detail}`.trimEnd());
    }
  }
  const requests = Array.isArray(activity.requests) ? activity.requests : [];
  if (requests.length) {
    lines.push('', 'Recent requests (newest last; route patterns only):');
    for (const request of requests) lines.push(`  ${ago(request.at)}  ${String(request.method || '').padEnd(6)} ${request.route || ''} → ${request.status ?? '?'} in ${request.ms ?? '?'} ms`);
  }
  const children = Array.isArray(activity.children) ? activity.children : [];
  if (children.length) {
    lines.push('', 'Child processes still running when it ended:');
    for (const child of children) lines.push(`  pid ${child.pid ?? '?'}  ${child.cmd || ''}${child.flags ? ` ${child.flags}` : ''}${Number.isFinite(child.at) ? `  (started ${ago(child.at).trim()})` : ''}`);
  }
  return lines;
}

function memoryLines(memory, system) {
  if (!memory || typeof memory !== 'object') return [];
  const lines = [];
  const row = (sample) => `rss ${formatBytes(sample.rss)}, heap ${formatBytes(sample.heapUsed)} of ${formatBytes(sample.heapTotal)}, external ${formatBytes(sample.external)}, array buffers ${formatBytes(sample.arrayBuffers)}`;
  if (memory.last) lines.push(`At the end:  ${row(memory.last)}`);
  if (memory.peak) lines.push(`Peak:        ${row(memory.peak)}`);
  if (memory.first) lines.push(`At start:    ${row(memory.first)}`);
  if (Number.isFinite(memory.heapLimit)) lines.push(`Heap limit:  ${formatBytes(memory.heapLimit)}`);
  if (Number.isFinite(system?.totalMem)) lines.push(`Computer:    total ${formatBytes(system.totalMem)}, free ${formatBytes(system.freeMem)}`);
  if (Number.isFinite(memory.rssGrowthPerMin)) lines.push(`Trend:       rss ${memory.rssGrowthPerMin >= 0 ? '+' : ''}${formatBytes(memory.rssGrowthPerMin)} per minute over the last ${formatDuration(memory.trendSpanMs)}`);
  const series = Array.isArray(memory.series) ? memory.series : [];
  if (series.length) {
    lines.push('', 'Over time (UTC   rss / heap used / external / array buffers):');
    for (const point of series) lines.push(`  ${utc(point.at).slice(11, 19)}  ${formatBytes(point.rss).padStart(8)} / ${formatBytes(point.heapUsed).padStart(8)} / ${formatBytes(point.external).padStart(8)} / ${formatBytes(point.arrayBuffers).padStart(8)}`);
  }
  return lines;
}

function eventLoopLines(eventLoop) {
  if (!eventLoop || typeof eventLoop !== 'object') return [];
  const lines = [];
  if (eventLoop.last) lines.push(`Delay in the last sample: p50 ${eventLoop.last.p50} ms, p99 ${eventLoop.last.p99} ms, max ${eventLoop.last.max} ms`);
  if (Number.isFinite(eventLoop.worstMs)) lines.push(`Worst delay recorded: ${Math.round(eventLoop.worstMs)} ms`);
  const stalls = Array.isArray(eventLoop.stalls) ? eventLoop.stalls : [];
  if (stalls.length) {
    lines.push('Stalls (the main thread did not answer):');
    for (const stall of stalls) lines.push(`  ${utc(stall.at).slice(11, 19)}  ${formatDuration(stall.ms)}${stall.activity ? `  during: ${stall.activity}` : ''}`);
  }
  return lines;
}

function nodeLines(node) {
  if (!node || typeof node !== 'object') return [];
  const lines = [];
  if (node.event || node.trigger) lines.push(`Node.js diagnostic report: ${[node.event, node.trigger].filter(Boolean).join(' / ')}`);
  if (node.message) lines.push(`Message: ${node.message}`);
  if (Array.isArray(node.javascriptStack) && node.javascriptStack.length) lines.push('JavaScript stack:', ...node.javascriptStack.map(line => `  ${line}`));
  if (Array.isArray(node.nativeStack) && node.nativeStack.length) lines.push('Native stack:', ...node.nativeStack.map(line => `  ${line}`));
  if (node.heap && typeof node.heap === 'object') {
    lines.push(`V8 heap: used ${formatBytes(node.heap.usedMemory)}, committed ${formatBytes(node.heap.totalCommittedMemory)}, limit ${formatBytes(node.heap.heapSizeLimit)}`);
    for (const space of Array.isArray(node.heap.spaces) ? node.heap.spaces : []) lines.push(`  ${String(space.name).padEnd(24)} used ${formatBytes(space.used)} of ${formatBytes(space.committed)}`);
  }
  if (node.handles && typeof node.handles === 'object') lines.push(`Open handles: ${Object.entries(node.handles).map(([type, count]) => `${type} ${count}`).join(', ')}`);
  return lines;
}

function windowsLines(windows) {
  if (!windows) return [];
  const lines = [];
  const crash = windows.applicationError;
  if (crash) {
    lines.push(`Application Error (event 1000) at ${utc(crash.time)}`);
    lines.push(`  Faulting application: ${crash.app || '?'} ${crash.appVersion || ''}`.trimEnd());
    lines.push(`  Faulting module:      ${crash.module || '?'} ${crash.moduleVersion || ''}`.trimEnd());
    lines.push(`  Exception code:       0x${crash.exceptionCode || '?'}    offset 0x${String(crash.offset || '?').replace(/^0x/i, '')}`);
    if (crash.modulePath) lines.push(`  Module path:          ${crash.modulePath}`);
    if (crash.appPath) lines.push(`  Application path:     ${crash.appPath}`);
  }
  const wer = windows.wer;
  if (wer) {
    lines.push(`Windows Error Reporting (event 1001): bucket ${wer.bucket || '?'}`);
    if (Number.isInteger(wer.fastFail)) lines.push(`  Fail-fast code: ${wer.fastFail}${wer.fastFailMeaning ? ` (${wer.fastFailMeaning})` : ''}`);
    if (wer.folder) lines.push(`  Report folder:  ${wer.folder}`);
  }
  if (!crash && windows.status === 'pending') lines.push('Not read yet: Windows writes these events a few seconds after the crash. The next start of SynaBun looks again and adds them here.');
  if (!crash && windows.status === 'none') lines.push('No Application Error / Windows Error Reporting event was found for this process (Windows Error Reporting may be turned off).');
  if (!crash && windows.status === 'unavailable') lines.push('The Windows event log could not be read.');
  return lines;
}

function modulesLines(modules) {
  if (!modules || typeof modules !== 'object') return [];
  const lines = [];
  const foreign = Array.isArray(modules.foreign) ? modules.foreign : [];
  if (foreign.length) lines.push('Loaded from outside Node.js and the operating system (antivirus, injected tools, drivers\' helpers):', ...foreign.map(path => `  ${path}`));
  for (const change of Array.isArray(modules.changes) ? modules.changes : []) {
    lines.push(`Changed at ${utc(change.at)}:${(change.added || []).map(path => `\n  + ${path}`).join('')}${(change.removed || []).map(path => `\n  - ${path}`).join('')}`);
  }
  if (Number.isInteger(modules.count)) lines.push(`Modules loaded in all: ${modules.count} (the whole list is in the .json file)`);
  return lines;
}

export const CRASH_REPORT_PRIVACY_NOTE = 'Never in a crash report: API keys, tokens, cookies, passwords, page secrets, memories, prompts, messages and the contents of files. Command lines are a program name and its flags, requests are route patterns, the environment is a short allowlist, and the home folder reads "~".';

/** The report as a person reads it. Made from the report alone: the .txt file and the tool's answer are the same text. */
export function renderCrashReportText(report) {
  if (!report || typeof report !== 'object') return '';
  const proc = report.process || {};
  const system = report.system || {};
  const lines = [
    'SynaBun crash report',
    '====================',
    `${pad('Report')}${report.id}`,
    `${pad('What')}${report.title}`,
    `${pad('When')}${utc(proc.endedAt ?? report.createdAt)}${local(proc.endedAt ?? report.createdAt, system.tzOffsetMin) ? ` (local ${local(proc.endedAt ?? report.createdAt, system.tzOffsetMin)})` : ''}`,
    `${pad('Process')}${proc.role || '?'}${proc.name ? ` "${proc.name}"` : ''}${proc.pid !== null && proc.pid !== undefined ? ` (pid ${proc.pid})` : ''}${Number.isFinite(proc.uptimeMs) ? `, up ${formatDuration(proc.uptimeMs)}` : ''}`,
    `${pad('SynaBun')}${report.app?.version || '?'}${report.app?.install ? ` (${report.app.install})` : ''}`,
    `${pad('System')}${osLine(system)} (${system.arch || '?'})${system.locale ? `, locale ${system.locale}` : ''}`,
    `${pad('Runtime')}Node ${system.node || '?'}${system.electron ? `, Electron ${system.electron}` : ''}${system.chrome ? `, Chromium ${system.chrome}` : ''}`,
    `${pad('Memory')}total ${formatBytes(system.totalMem)}, free ${formatBytes(system.freeMem)}${Number.isInteger(system.cpus) ? `, ${system.cpus} CPUs` : ''}`,
    `${pad('Signature')}${report.signature?.key || '?'}  ${report.signature?.text || ''}${report.signature?.module ? `  [module ${report.signature.module}]` : ''}`,
  ];
  if (Number.isInteger(report.signature?.seenBefore)) {
    lines.push(`${pad('Seen before')}${report.signature.seenBefore ? `${report.signature.seenBefore} earlier ${report.signature.seenBefore === 1 ? 'report has' : 'reports have'} this signature` : 'no earlier report has this signature'}`);
  }
  if (report.occurrences > 1) lines.push(`${pad('Repeated')}${report.occurrences} times in this process`);
  lines.push(...section('HOW IT ENDED', exitLines(report)));
  lines.push(...section('RECOVERY', recoveryLines(report)));
  lines.push(...section('WHAT WAS LOST', lostLines(report.lost)));
  if (report.error) {
    const error = report.error;
    const errorLines = [`${error.name}${error.code ? ` [${error.code}]` : ''}: ${error.message}`];
    if (error.origin) errorLines.push(`Raised as: ${error.origin}`);
    errorLines.push(...(error.stack || []).map(line => `  ${line}`));
    if (error.cause) errorLines.push(`Caused by ${error.cause.name}: ${error.cause.message}`, ...(error.cause.stack || []).map(line => `  ${line}`));
    lines.push(...section('ERROR', errorLines));
  }
  lines.push(...section('NODE.JS / V8', nodeLines(report.node)));
  lines.push(...section('WINDOWS EVENT LOG', windowsLines(report.windows)));
  lines.push(...section('LAST ACTIVITY', activityLines(report.activity, proc.endedAt)));
  lines.push(...section('MEMORY', memoryLines(report.memory, system)));
  lines.push(...section('EVENT LOOP', eventLoopLines(report.eventLoop)));
  lines.push(...section('LOADED MODULES', modulesLines(report.modules)));
  for (const file of report.log?.files || []) lines.push(...section(`LOG: last lines of ${file.name}`, file.lines));
  if (report.dumps?.length) lines.push(...section('LOCAL CRASH DUMPS', [...report.dumps.map(name => `  ${name}`), 'A dump is a copy of the process\'s memory: it can hold anything that was in it. It stays on this computer; send one only to someone you trust with that.']));
  if (report.env && Object.keys(report.env).length) lines.push(...section('ENVIRONMENT (allowlist)', Object.entries(report.env).map(([key, value]) => `${key}=${value}`)));
  if (report.notes?.length) lines.push(...section('NOTES', report.notes));
  lines.push(...section('ABOUT THIS REPORT', [
    `Written by: ${(report.sources || []).join(', ') || 'unknown'}; last updated ${utc(report.updatedAt)}`,
    CRASH_REPORT_PRIVACY_NOTE,
  ]));
  return `${lines.join('\n')}\n`;
}

// ── Disk ──

// A pause without a timer: a dying process has no next turn of its event loop to wait in.
const napBuffer = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;
function nap(ms) {
  if (ms <= 0) return;
  if (napBuffer) { try { Atomics.wait(napBuffer, 0, 0, ms); return; } catch { /* the main thread of a page: fall through */ } }
  const until = Date.now() + ms;
  while (Date.now() < until) { /* a few milliseconds, once, on the way out */ }
}

/**
 * Write `content` whole: a temporary file beside it, renamed over it. A folder someone holds for a moment is tried
 * again (`attempts` times, `delayMs` apart, each pause a little longer). { ok } or { ok: false, error }.
 */
export function writeFileWhole(path, content, { fs = nodeFs, attempts = 5, delayMs = 40, pause = nap, pid = process.pid } = {}) {
  const temp = `${path}.${pid}.tmp`;
  let failure = null;
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
    if (attempt) pause(delayMs * attempt);
    try {
      fs.writeFileSync(temp, content);
      try {
        fs.renameSync(temp, path);
      } catch (error) {
        // Windows: the file being replaced is open somewhere (a reader, a scanner). Writing it in place is better
        // than no report; a reader of half a file reads the .tmp-less name again on its next try.
        if (!HELD.has(error?.code)) throw error;
        fs.writeFileSync(path, content);
        try { fs.rmSync(temp, { force: true }); } catch {}
      }
      return { ok: true, attempts: attempt + 1 };
    } catch (error) {
      failure = error;
      try { fs.rmSync(temp, { force: true }); } catch {}
      if (!HELD.has(error?.code)) break;
    }
  }
  return { ok: false, error: String(failure?.code || failure?.message || failure || 'unknown').slice(0, 80) };
}

function readJsonFile(path, fs) {
  try {
    const value = JSON.parse(fs.readFileSync(path, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** The ids of the reports on disk, newest first (their ids start with their time). */
export function crashReportIds(dataHome, { fs = nodeFs } = {}) {
  let names = [];
  try { names = fs.readdirSync(crashPaths(dataHome).dir); } catch { return []; }
  return names.map(name => FILE.exec(name)?.[1]).filter(Boolean).sort().reverse();
}

/** One report: { report, text, files } or null. `id` is an id, or 'latest'. */
export function readCrashReport(dataHome, id = 'latest', { fs = nodeFs } = {}) {
  const wanted = id === 'latest' || id === undefined || id === null || id === '' ? crashReportIds(dataHome, { fs })[0] : id;
  if (!isCrashReportId(wanted)) return null;
  const files = crashReportFiles(dataHome, wanted);
  const report = readJsonFile(files.json, fs);
  if (!report || report.id !== wanted) return null;
  return { report, text: renderCrashReportText(report), files };
}

/** What a list shows of one report. */
export function summarizeCrashReport(report) {
  return {
    id: report.id,
    at: report.process?.endedAt ?? report.createdAt,
    role: report.process?.role || '',
    kind: report.kind,
    severity: report.severity || 'crash',
    title: report.title || '',
    exit: report.exit?.text || '',
    signature: report.signature?.key || '',
    signatureText: report.signature?.text || '',
    module: report.windows?.applicationError?.module || '',
    recovery: report.recovery?.action || '',
    uptimeMs: report.process?.uptimeMs ?? null,
    version: report.app?.version || '',
    occurrences: report.occurrences || 1,
  };
}

/** The reports on disk, newest first: [{ id, at, role, kind, title, exit, signature, … }]. */
export function listCrashReports(dataHome, { fs = nodeFs, limit = CRASH_RETENTION.maxReports } = {}) {
  const out = [];
  for (const id of crashReportIds(dataHome, { fs })) {
    if (out.length >= limit) break;
    const report = readJsonFile(crashReportFiles(dataHome, id).json, fs);
    if (report && report.id === id) out.push(summarizeCrashReport(report));
  }
  return out;
}

/** Reports that are the same crash, by signature: [{ signature, text, count, firstAt, lastAt, ids, kind, role }], the most frequent first. */
export function groupCrashReports(summaries) {
  const groups = new Map();
  for (const item of summaries || []) {
    if (!item?.signature) continue;
    const group = groups.get(item.signature) || { signature: item.signature, text: item.signatureText, kind: item.kind, role: item.role, severity: item.severity, count: 0, firstAt: item.at, lastAt: item.at, ids: [], modules: [] };
    group.count += 1;
    group.firstAt = Math.min(group.firstAt, item.at);
    group.lastAt = Math.max(group.lastAt, item.at);
    group.ids.push(item.id);
    if (item.module && !group.modules.includes(item.module)) group.modules.push(item.module);
    groups.set(item.signature, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

/** The report of this death of this process, when one is there: the one a later writer adds to. */
export function findCrashReport(dataHome, { role, pid, startedAt = null, terminal = true, signature = null, since = 0 } = {}, { fs = nodeFs } = {}) {
  if (!Number.isInteger(pid)) return null;
  for (const id of crashReportIds(dataHome, { fs })) {
    if (!id.includes(`-${role}-`)) continue;
    const report = readJsonFile(crashReportFiles(dataHome, id).json, fs);
    if (!report || report.process?.pid !== pid || report.process?.role !== role) continue;
    if ((report.createdAt || 0) < since) continue;
    // The same pid, started at the same moment (a few seconds apart at most: the process's own clock, and its
    // supervisor's when it started it).
    if (startedAt !== null && report.process.startedAt !== null && Math.abs(report.process.startedAt - startedAt) > 5000) continue;
    if (terminal ? report.terminal === false : (report.terminal !== false || (signature && report.signature?.key !== signature))) continue;
    return report;
  }
  return null;
}

function removeQuietly(path, fs) {
  try { fs.rmSync(path, { force: true }); return true; } catch { return false; }
}

/** Remove what retention does not keep: the oldest reports past the count or the size, and old strays. */
export function pruneCrashReports(dataHome, { fs = nodeFs, retention = CRASH_RETENTION, now = Date.now() } = {}) {
  const paths = crashPaths(dataHome);
  const removed = [];
  let bytes = 0;
  let kept = 0;
  let info = 0;
  for (const id of crashReportIds(dataHome, { fs })) {
    const files = crashReportFiles(dataHome, id);
    let size = 0;
    for (const file of [files.json, files.text]) { try { size += fs.statSync(file).size; } catch {} }
    const isInfo = readJsonFile(files.json, fs)?.severity === 'info';
    const over = kept >= retention.maxReports || (kept > 0 && bytes + size > retention.maxBytes) || (isInfo && info >= (retention.maxInfoReports ?? Infinity));
    if (over) {
      removeQuietly(files.json, fs);
      removeQuietly(files.text, fs);
      removed.push(id);
      continue;
    }
    kept += 1;
    bytes += size;
    if (isInfo) info += 1;
  }
  // Temporary files a writer left when it died between its write and its rename, and what nobody claimed.
  const sweep = (dir, { recurse = false, keep = () => false } = {}) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      let stat;
      try { stat = fs.statSync(path); } catch { continue; }
      if (stat.isDirectory()) { if (recurse) sweep(path, { keep }); continue; }
      if (keep(name)) continue;
      if (now - stat.mtimeMs > retention.strayMaxAgeMs || (/\.tmp$/.test(name) && now - stat.mtimeMs > 60 * 60 * 1000)) removeQuietly(path, fs);
    }
  };
  sweep(paths.dir, { keep: name => FILE.test(name) || /^crash-.*\.txt$/.test(name) });
  sweep(paths.blackbox);
  sweep(paths.nodeReports, { recurse: true });
  // The desktop app's dumps: the newest few, within a size.
  try {
    const dumps = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const path = join(dir, name);
        const stat = fs.statSync(path);
        if (stat.isDirectory()) walk(path);
        else if (/\.dmp$/i.test(name)) dumps.push({ path, size: stat.size, at: stat.mtimeMs });
      }
    };
    walk(paths.dumps);
    dumps.sort((a, b) => b.at - a.at);
    let total = 0;
    dumps.forEach((dump, index) => {
      total += dump.size;
      if (index >= retention.maxDumps || (index > 0 && total > retention.maxDumpBytes)) removeQuietly(dump.path, fs);
    });
  } catch { /* no dumps folder */ }
  return removed;
}

/** The owner's own: remove one report. True when none of that id is left. */
export function deleteCrashReport(dataHome, id, { fs = nodeFs } = {}) {
  if (!isCrashReportId(id)) return false;
  const files = crashReportFiles(dataHome, id);
  const json = removeQuietly(files.json, fs);
  removeQuietly(files.text, fs);
  return json && !fs.existsSync(files.json);
}

/** The owner's own: remove every report (the black boxes of running processes stay). Returns how many went. */
export function clearCrashReports(dataHome, { fs = nodeFs } = {}) {
  let count = 0;
  for (const id of crashReportIds(dataHome, { fs })) if (deleteCrashReport(dataHome, id, { fs })) count += 1;
  return count;
}

function saveReport(dataHome, report, { fs, attempts, delayMs, pause }) {
  const json = `${JSON.stringify(report, null, 2)}\n`;
  const body = renderCrashReportText(report);
  const tryIn = (dir) => {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (error) { return { ok: false, error: String(error?.code || error?.message).slice(0, 80) }; }
    const jsonPath = join(dir, `crash-${report.id}.json`);
    const textPath = join(dir, `crash-${report.id}.txt`);
    const first = writeFileWhole(jsonPath, json, { fs, attempts, delayMs, pause });
    if (!first.ok) return first;
    // The text is the same report again: one that could not be written is made from the .json when it is read.
    const second = writeFileWhole(textPath, body, { fs, attempts: Math.min(attempts, 2), delayMs, pause });
    return { ok: true, jsonPath, textPath: second.ok ? textPath : null };
  };
  const paths = crashPaths(dataHome);
  const home = tryIn(paths.dir);
  if (home.ok) return { ...home, fallback: false };
  // The data home cannot take it (a full or locked disk, a folder that went away): the system's temp folder keeps it
  // until a later sweep brings it home (adoptFallbackReports).
  const away = tryIn(paths.fallback);
  if (away.ok) return { ...away, fallback: true, error: home.error };
  return { ok: false, error: home.error || away.error };
}

/**
 * Record a crash: ONE report per death of a process. When a report of that death is there (the dying process wrote
 * it, and this is its supervisor; or the other way round) the incident is added to it; else a new report is written.
 * An error a process reported and survived (`terminal: false`) is one report per signature in that process, counted.
 *
 * Returns { ok, id, report, jsonPath, textPath, created, fallback } or { ok: false, error }. Never throws.
 */
export function recordCrash(dataHome, incident = {}, {
  redact, fs = nodeFs, now = () => Date.now(), attempts = 5, delayMs = 40, pause = nap, retention = CRASH_RETENTION, home,
} = {}) {
  try {
    if (!dataHome) return { ok: false, error: 'no data home' };
    const scrub = createScrubber({ redact, home });
    const options = { scrub, now };
    const fresh = buildCrashReport(incident, options);
    const lookup = { role: fresh.process.role, pid: fresh.process.pid, startedAt: fresh.process.startedAt };
    const existing = fresh.terminal
      ? findCrashReport(dataHome, { ...lookup, terminal: true }, { fs })
      : findCrashReport(dataHome, { ...lookup, terminal: false, signature: fresh.signature.key }, { fs });
    let report;
    if (existing) {
      report = mergeCrashReport(existing, incident, options);
    } else {
      report = fresh;
      const earlier = listCrashReports(dataHome, { fs }).filter(item => item.signature === report.signature.key).length;
      report.signature = { ...report.signature, seenBefore: earlier };
    }
    const saved = saveReport(dataHome, report, { fs, attempts, delayMs, pause });
    if (!saved.ok) return { ok: false, error: saved.error, report };
    if (!existing) { try { pruneCrashReports(dataHome, { fs, retention, now: now() }); } catch {} }
    return { ok: true, id: report.id, report, jsonPath: saved.jsonPath, textPath: saved.textPath, created: !existing, fallback: saved.fallback };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 200) };
  }
}

/**
 * Add to the report `id` (what Windows recorded, read late; what recovery did). The patch is an incident's fields.
 * Returns the same as recordCrash, or { ok: false } when there is no such report.
 */
export function amendCrashReport(dataHome, id, patch = {}, { redact, fs = nodeFs, now = () => Date.now(), attempts = 5, delayMs = 40, pause = nap, home } = {}) {
  try {
    const found = readCrashReport(dataHome, id, { fs });
    if (!found) return { ok: false, error: 'no such report' };
    const report = mergeCrashReport(found.report, { ...patch, terminal: found.report.terminal, process: patch.process || {} }, { scrub: createScrubber({ redact, home }), now });
    // A patch never counts as one more occurrence.
    report.occurrences = found.report.occurrences || 1;
    const saved = saveReport(dataHome, report, { fs, attempts, delayMs, pause });
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, id: report.id, report, jsonPath: saved.jsonPath, textPath: saved.textPath, created: false, fallback: saved.fallback };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 200) };
  }
}

/** Reports that were written to the temp folder while the data home could not take them: brought home. Returns their ids. */
export function adoptFallbackReports(dataHome, { fs = nodeFs } = {}) {
  const paths = crashPaths(dataHome);
  const adopted = [];
  let names = [];
  try { names = fs.readdirSync(paths.fallback); } catch { return adopted; }
  for (const name of names) {
    const id = FILE.exec(name)?.[1];
    if (!id) continue;
    const from = join(paths.fallback, name);
    const report = readJsonFile(from, fs);
    if (!report || report.id !== id) continue;
    try {
      fs.mkdirSync(paths.dir, { recursive: true });
      const files = crashReportFiles(dataHome, id);
      if (!fs.existsSync(files.json)) {
        const written = writeFileWhole(files.json, `${JSON.stringify(report, null, 2)}\n`, { fs });
        if (!written.ok) continue;
        writeFileWhole(files.text, renderCrashReportText(report), { fs, attempts: 2 });
        adopted.push(id);
      }
      removeQuietly(from, fs);
      removeQuietly(join(paths.fallback, `crash-${id}.txt`), fs);
    } catch { /* stays where it is for the next sweep */ }
  }
  return adopted;
}

/** Reports of a native crash on Windows whose events were not read yet: [{ id, pid, startedAt, endedAt }], newest first. */
export function pendingWindowsLookups(dataHome, { fs = nodeFs, maxAgeMs = 7 * 24 * 60 * 60 * 1000, now = Date.now(), limit = 3 } = {}) {
  const out = [];
  for (const id of crashReportIds(dataHome, { fs })) {
    if (out.length >= limit) break;
    const report = readJsonFile(crashReportFiles(dataHome, id).json, fs);
    if (!report || report.windows?.status !== 'pending' || now - (report.createdAt || 0) > maxAgeMs) continue;
    out.push({ id, pid: report.process?.pid ?? null, startedAt: report.process?.startedAt ?? 0, endedAt: report.process?.endedAt ?? report.createdAt });
  }
  return out;
}
