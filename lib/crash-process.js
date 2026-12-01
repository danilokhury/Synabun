/**
 * SynaBun — a Node process's own part in the crash reports
 *
 * lib/crash-reports.js is the store and lib/crash-blackbox.js the flight
 * recorder; this module is what a Node process of SynaBun (the Neural
 * Interface server, its supervisor, the MCP server) does with them:
 *
 *   startCrashGuard({ role, dataHome, … })   the process's black box, Node's diagnostic report switched on for a
 *                                            fatal error, and `reportFatal(error)`: the report a dying process
 *                                            writes about itself, synchronously, on its way out
 *   reportProcessEnd({ … })                  the report a survivor writes about a process it saw end (the
 *                                            supervisor about the server): the exit status, the black box the dead
 *                                            process left, its last log lines, what recovery did
 *   sweepUncleanEnds(dataHome, …)            at a start: every black box whose process is gone without a clean end
 *                                            becomes a report (the supervisor died too, the app was killed, the
 *                                            computer lost power)
 *   attachPendingWindowsEvents(dataHome)     Windows: what the Application log says about a native crash, added to
 *                                            its report when it is read late
 *   guardSupervisor({ … })                   an error in the supervisor itself is reported and survived; one that
 *                                            repeats stops the server cleanly instead of leaving it unsupervised
 *
 * What it puts in a report is chosen for privacy here: the environment is an
 * allowlist (allowedEnv), a command line is a program's name and its flags
 * (commandShape), a Node diagnostic report is read for its stacks, heap and
 * handle counts and then removed (extractNodeReport: its environment and its
 * network interfaces never reach a report).
 *
 * Everything that decides on the platform or reaches outside (the file
 * system, the clock, wevtutil, process.kill) is handed in, so
 * tests/crash-process.test.mjs plays Windows from here. Nothing throws.
 */

import * as nodeFs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import * as nodeOs from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from './log-redact.js';
import { describeExit } from './server-exit.js';
import {
  CRASH_LIMITS, CRASH_ROLES, adoptFallbackReports, amendCrashReport, crashPaths, describeError, findCrashReport, pendingWindowsLookups, pruneCrashReports, recordCrash,
} from './crash-reports.js';
import { claimBlackbox, endedAsExpected, listBlackboxes, readBlackbox, readSessionEnd, removeBlackbox, startBlackbox, summarizeBlackbox } from './crash-blackbox.js';
import { FAST_FAIL_CODES, describeWindowsCrash, lookupWindowsCrash as nodeLookupWindowsCrash, lookupWindowsShutdown as nodeLookupWindowsShutdown } from './windows-crash-event.js';

/** Off switches, for a person who suspects the recorder itself: SYNABUN_CRASH_BLACKBOX=off, SYNABUN_CRASH_CHILDREN=off, SYNABUN_CRASH_MODULES=off. */
const off = (env, name) => String(env?.[name] || '').toLowerCase() === 'off';

// ── What a report may say about the process and the computer ──

/**
 * The only environment variables a report names. Their values are still redacted and lose the home folder; anything
 * else in the environment (tokens, keys, proxies with passwords, paths) is never read.
 */
export const ENV_ALLOWLIST = Object.freeze([
  'NODE_ENV', 'NODE_OPTIONS', 'NODE_VERSION', 'UV_THREADPOOL_SIZE', 'ELECTRON_RUN_AS_NODE',
  'NEURAL_PORT', 'SYNABUN_SUPERVISED', 'SYNABUN_DATA_HOME', 'SYNABUN_PTY_HOST', 'SYNABUN_TYPESAFE', 'SYNABUN_WHATSAPP', 'SYNABUN_GREETING',
  'SYNABUN_LAUNCH_WARMUP', 'SYNABUN_BROWSER_V2', 'SYNABUN_GIT_BASH', 'SYNABUN_DESKTOP_HELPER', 'SYNABUN_RUN_MODE', 'SYNABUN_OPEN_BROWSER',
  'SYNABUN_CRASH_BLACKBOX', 'SYNABUN_CRASH_CHILDREN', 'SYNABUN_CRASH_MODULES', 'SYNABUN_LOOP_STALL_SQL', 'SYNABUN_RESTART_REPORT',
  'LANG', 'LC_ALL', 'TZ', 'TERM_PROGRAM', 'OS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'NUMBER_OF_PROCESSORS',
]);

export function allowedEnv(env = process.env) {
  const out = {};
  for (const name of ENV_ALLOWLIST) {
    const value = env?.[name];
    if (typeof value === 'string' && value) out[name] = value.slice(0, 300);
  }
  return out;
}

const OS_NAMES = { Windows_NT: 'Windows', Darwin: 'macOS', Linux: 'Linux' };

/** The computer and the runtime, as a report names them. */
export function systemInfo({ os = nodeOs, proc = process, intl = Intl } = {}) {
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const cpus = safe(() => os.cpus(), []) || [];
  return {
    platform: proc.platform,
    osName: OS_NAMES[safe(() => os.type(), '')] || safe(() => os.type(), ''),
    // Windows: "Windows 11 Pro"; macOS and Linux: the kernel's version line.
    osVersion: safe(() => os.version(), ''),
    // Windows: 10.0.<build>.
    osRelease: safe(() => os.release(), ''),
    arch: proc.arch,
    locale: safe(() => intl.DateTimeFormat().resolvedOptions().locale, '') || String(proc.env?.LANG || ''),
    tzOffsetMin: safe(() => -new Date().getTimezoneOffset(), null),
    node: proc.versions?.node || '',
    v8: proc.versions?.v8 || '',
    electron: proc.versions?.electron || '',
    chrome: proc.versions?.chrome || '',
    totalMem: safe(() => os.totalmem(), null),
    freeMem: safe(() => os.freemem(), null),
    cpus: cpus.length || null,
    cpuModel: cpus[0]?.model || '',
    machineUptimeSec: safe(() => Math.round(os.uptime()), null),
  };
}

const baseName = (path) => String(path ?? '').replace(/^["']|["']$/g, '').split(/[\\/]/).pop() || '';

/**
 * A command as a report names it: the program's file name and the names of its flags. Never an argument's value: a
 * prompt, a path, a URL or a token given on a command line stays out. `node script.js` also names the script's file.
 */
export function commandShape(file, args = [], { shell = false, platform = process.platform } = {}) {
  let program = String(file ?? '');
  let list = Array.isArray(args) ? args.filter(arg => typeof arg === 'string') : [];
  if (shell && !list.length && /\s/.test(program.trim())) {
    // A command line for a shell: its first word is the program, the rest its arguments.
    const words = program.trim().match(/"[^"]*"|'[^']*'|\S+/g) || [];
    program = words[0] || '';
    list = words.slice(1);
  }
  const cmd = baseName(program).slice(0, 80);
  const flags = [];
  let script = '';
  const isShell = /^(?:sh|bash|zsh|dash|fish|cmd|powershell|pwsh)(?:\.exe)?$/i.test(cmd);
  const runs = /^(?:node|bun|deno|python\d?)(?:\.exe)?$/i.test(cmd) || isShell;
  let takesCommand = false;
  for (const arg of list) {
    const flag = /^(--?[A-Za-z][\w-]{0,40})(?:=|$)/.exec(arg) || (platform === 'win32' || isShell ? /^(\/[A-Za-z?]{1,6})$/.exec(arg) : null);
    if (flag) {
      if (flags.length < 14) flags.push(flag[1]);
      // A shell's command follows -c, /c or -Command: of it, only the name of the program it starts.
      takesCommand = isShell && /^(?:-[a-z]*c|\/c|-Command)$/i.test(flag[1]);
      continue;
    }
    if (!script && takesCommand) {
      const first = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(arg);
      const name = baseName(first ? (first[1] || first[2] || first[3]) : '');
      if (/^[\w.@+-]{1,60}$/.test(name)) script = name;
    } else if (!script && runs && /\.(?:[cm]?js|ts|py|sh|cmd|bat|ps1)$/i.test(arg)) {
      script = baseName(arg).slice(0, 60);
    }
    takesCommand = false;
  }
  return { cmd, flags: `${flags.join(' ')}${script ? `${flags.length ? ' ' : ''}[${script}]` : ''}` };
}

/**
 * The system of a process that is gone: what its black box said of it when it started (its runtime's versions),
 * with the computer's memory as it is now.
 */
function systemOf(header, current) {
  const then = header?.system && typeof header.system === 'object' ? header.system : null;
  if (!then) return current;
  return { ...current, ...then, freeMem: current.freeMem, totalMem: current.totalMem ?? then.totalMem, machineUptimeSec: current.machineUptimeSec };
}

/** This process as a report names it: { program, flags } of its own command line. */
export function processIdentity(proc = process) {
  const shape = commandShape(proc.execPath, [...(proc.execArgv || []), ...(proc.argv || []).slice(1)], { platform: proc.platform });
  return { program: shape.cmd, flags: shape.flags ? shape.flags.split(' ') : [] };
}

/** When this process started, by the system's clock: what its supervisor's "spawned at" is within a moment of. */
export function processStartedAt(proc = process, now = Date.now()) {
  return Math.round(now - proc.uptime() * 1000);
}

// ── Logs ──

/** The last `maxLines` lines of a file, reading at most its last `maxBytes`. [] when it cannot be read. */
export function tailLines(path, { maxLines = CRASH_LIMITS.logLines, maxBytes = 96 * 1024, fs = nodeFs } = {}) {
  let fd = null;
  try {
    fd = fs.openSync(path, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    let lines = buffer.toString('utf8').split(/\r?\n/);
    // The first line of a file read from its middle is half a line.
    if (size > length) lines = lines.slice(1);
    return lines.filter(line => line.trim()).slice(-maxLines);
  } catch {
    return [];
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
  }
}

/**
 * The last lines of log files, for a report: [{ name, path }] → { files: [{ name, lines }] }. With `notAfter`, a file
 * something wrote to later than that (a newer run's lines would be read as this crash's) is left out.
 */
export function logTails(files, { fs = nodeFs, notAfter = null, maxLines } = {}) {
  const out = [];
  for (const file of files || []) {
    if (Array.isArray(file.lines)) { if (file.lines.length) out.push({ name: file.name, lines: file.lines.slice(-(maxLines || CRASH_LIMITS.logLines)) }); continue; }
    if (notAfter !== null) {
      try { if (fs.statSync(file.path).mtimeMs > notAfter + 15_000) continue; } catch { continue; }
    }
    const lines = tailLines(file.path, { fs, maxLines });
    if (lines.length) out.push({ name: file.name, lines });
  }
  return out.length ? { files: out } : null;
}

// ── Node's own diagnostic report ──

/**
 * Have Node write its diagnostic report when it meets a fatal error (V8 out of memory, a failed internal check): the
 * one moment a process cannot report itself. Only on a Node that can leave the environment out of that file
 * (process.report.excludeEnv, Node 22.13+): on an older one nothing is switched on, and a report says so.
 * Returns { enabled, reason }.
 */
export function configureNodeReports({ dir, proc = process, fs = nodeFs } = {}) {
  const report = proc.report;
  if (!report || typeof report !== 'object') return { enabled: false, reason: 'this runtime has no diagnostic report' };
  try {
    if (!('excludeEnv' in report)) return { enabled: false, reason: `Node ${proc.versions?.node} cannot leave the environment out of its diagnostic report (needs 22.13 or newer)` };
    fs.mkdirSync(dir, { recursive: true });
    report.excludeEnv = true;
    if ('excludeNetwork' in report) report.excludeNetwork = true;
    report.directory = dir;
    report.compact = true;
    report.reportOnFatalError = true;
    return { enabled: true, reason: '' };
  } catch (error) {
    return { enabled: false, reason: String(error?.message || error).slice(0, 160) };
  }
}

/** What a crash report keeps of a Node diagnostic report: its stacks, the V8 heap, the open handles by type, the loaded modules. */
export function extractNodeReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const header = raw.header && typeof raw.header === 'object' ? raw.header : {};
  const js = raw.javascriptStack && typeof raw.javascriptStack === 'object' ? raw.javascriptStack : {};
  const heap = raw.javascriptHeap && typeof raw.javascriptHeap === 'object' ? raw.javascriptHeap : null;
  const handles = {};
  for (const handle of Array.isArray(raw.libuv) ? raw.libuv : []) {
    const type = typeof handle?.type === 'string' ? handle.type : '';
    if (type && type !== 'loop') handles[type] = (handles[type] || 0) + 1;
  }
  const spaces = heap?.heapSpaces && typeof heap.heapSpaces === 'object'
    ? Object.entries(heap.heapSpaces).map(([name, space]) => ({ name, used: space?.used ?? null, committed: space?.committedMemory ?? null })).slice(0, 16)
    : [];
  const jsStack = [js.message, ...(Array.isArray(js.stack) ? js.stack : [])].filter(line => typeof line === 'string' && line && line !== 'Unavailable.');
  return {
    event: String(header.event || '').slice(0, 200),
    trigger: String(header.trigger || '').slice(0, 80),
    message: String(header.event || js.message || '').slice(0, 300),
    pid: Number.isInteger(header.processId) ? header.processId : null,
    at: Number(header.dumpEventTimeStamp) || null,
    javascriptStack: jsStack.slice(0, 40),
    nativeStack: (Array.isArray(raw.nativeStack) ? raw.nativeStack : []).map(frame => String(frame?.symbol || frame?.pc || '').trim()).filter(Boolean).slice(0, 40),
    heap: heap ? {
      usedMemory: heap.usedMemory ?? null,
      totalCommittedMemory: heap.totalCommittedMemory ?? null,
      heapSizeLimit: heap.memoryLimit ?? heap.heapSizeLimit ?? null,
      externalMemory: heap.externalMemory ?? null,
      mallocedMemory: heap.mallocedMemory ?? null,
      spaces,
    } : null,
    handles,
    sharedObjects: Array.isArray(raw.sharedObjects) ? raw.sharedObjects.filter(item => typeof item === 'string').slice(0, 600) : [],
  };
}

/** True when a Node diagnostic report says the process ran out of memory. */
export function nodeReportIsOutOfMemory(extract) {
  return !!extract && /out of memory|allocation failed|OOM/i.test(`${extract.event} ${extract.trigger} ${extract.message}`);
}

/**
 * The diagnostic report Node wrote for process `pid` (in `dir`, its files named report.<date>.<time>.<pid>.…),
 * read into what a crash report keeps and then removed: the raw file never leaves the computer and never stays.
 */
export function takeNodeReport(dir, { pid, since = 0, fs = nodeFs } = {}) {
  if (!Number.isInteger(pid)) return null;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  let found = null;
  for (const name of names.sort()) {
    const parts = /^report\.\d{8}\.\d{6}\.(\d+)\./.exec(name);
    if (!parts || Number(parts[1]) !== pid) continue;
    const path = join(dir, name);
    try {
      if (fs.statSync(path).mtimeMs < since - 5000) continue;
      found = extractNodeReport(JSON.parse(fs.readFileSync(path, 'utf8'))) || found;
    } catch { /* cut short by the crash it describes: nothing to read */ }
    try { fs.rmSync(path, { force: true }); } catch {}
  }
  return found;
}

// ── Child processes ──

/**
 * Tell the black box about every child process this process starts and how each one ends: the program and its flags
 * (commandShape), its pid, its exit code or signal, and how long a synchronous one held the thread. Wraps
 * node:child_process once (module.syncBuiltinESMExports makes `import { spawn }` see it); a wrapper only observes:
 * the call, its result and its errors are the original's.
 */
export function instrumentChildProcesses({ box, minSyncMs = 200, platform = process.platform } = {}) {
  if (!box) return false;
  let cp;
  try { cp = createRequire(import.meta.url)('node:child_process'); } catch { return false; }
  if (cp.__synabunCrashInstrumented) { cp.__synabunCrashInstrumented.box = box; return true; }
  const state = { box };
  let depth = 0;
  const shapeOf = (name, args) => {
    const [file, second, third] = args;
    const list = Array.isArray(second) ? second : [];
    const options = (Array.isArray(second) ? third : second) || {};
    const shell = name === 'exec' || name === 'execSync' || (options && typeof options === 'object' && !!options.shell);
    return commandShape(file, list, { shell, platform });
  };
  const watch = (child, shape) => {
    if (!child || typeof child.once !== 'function') return;
    state.box.childStarted({ pid: Number.isInteger(child.pid) ? child.pid : null, ...shape });
    child.once('exit', (code, signal) => { try { state.box.childEnded(child.pid, { code, signal }); } catch {} });
  };
  const wrapAsync = (name) => {
    const original = cp[name];
    if (typeof original !== 'function') return;
    const wrapper = function (...args) {
      if (depth) return original.apply(this, args);
      depth += 1;
      let child;
      try { child = original.apply(this, args); } finally { depth -= 1; }
      try { watch(child, shapeOf(name, args)); } catch {}
      return child;
    };
    const descriptors = Object.getOwnPropertyDescriptors(original);
    // util.promisify(exec) and (execFile) use a function of their own that starts the child without passing through
    // the wrapper: it is watched too (its promise carries the child).
    const custom = Symbol.for('nodejs.util.promisify.custom');
    if (typeof original[custom] === 'function') {
      const promised = original[custom];
      descriptors[custom] = {
        ...descriptors[custom],
        value(...args) {
          const promise = promised.apply(this, args);
          try { watch(promise?.child, shapeOf(name, args)); } catch {}
          return promise;
        },
      };
    }
    try { Object.defineProperties(wrapper, descriptors); } catch {}
    cp[name] = wrapper;
  };
  const wrapSync = (name) => {
    const original = cp[name];
    if (typeof original !== 'function') return;
    const wrapper = function (...args) {
      if (depth) return original.apply(this, args);
      depth += 1;
      const startedAt = Date.now();
      try {
        return original.apply(this, args);
      } finally {
        depth -= 1;
        const ms = Date.now() - startedAt;
        // A synchronous child holds the thread: one that took long is worth a line.
        if (ms >= minSyncMs) { try { state.box.note('sync-child', { ...shapeOf(name, args), ms }); } catch {} }
      }
    };
    try { Object.defineProperties(wrapper, Object.getOwnPropertyDescriptors(original)); } catch {}
    cp[name] = wrapper;
  };
  try {
    // exec() calls execFile(), and fork() and execFile() call spawn(), inside the module: the depth keeps one line per child.
    for (const name of ['spawn', 'execFile', 'exec', 'fork']) wrapAsync(name);
    for (const name of ['spawnSync', 'execFileSync', 'execSync']) wrapSync(name);
    Object.defineProperty(cp, '__synabunCrashInstrumented', { value: state, enumerable: false });
    syncBuiltinESMExports();
    return true;
  } catch {
    return false;
  }
}

// ── Windows ──

/** What lookupWindowsCrash found ({ crash, report } or null), as a report keeps it. */
export function windowsSection(found, { status = null, now = Date.now() } = {}) {
  if (!found?.crash) return { status: status || 'none', lookedUpAt: now };
  const wer = found.report || null;
  return {
    status: 'found',
    lookedUpAt: now,
    applicationError: found.crash,
    ...(wer ? { wer: { bucket: wer.bucket, fastFail: wer.fastFail, fastFailMeaning: Number.isInteger(wer.fastFail) ? (FAST_FAIL_CODES[wer.fastFail] || '') : '', folder: wer.folder } } : {}),
    summary: describeWindowsCrash(found.crash, found.report),
  };
}

/**
 * Windows: reports of a native crash whose events were not read when the report was written (the supervisor ended
 * first, the app itself died) are looked up now and completed. Resolves the ids it completed. Never rejects.
 */
export async function attachPendingWindowsEvents(dataHome, {
  platform = process.platform, lookupWindowsCrash = nodeLookupWindowsCrash, fs = nodeFs, now = () => Date.now(), redact = redactSecrets, limit = 3,
} = {}) {
  const done = [];
  if (platform !== 'win32') return done;
  try {
    for (const item of pendingWindowsLookups(dataHome, { fs, now: now(), limit })) {
      if (!Number.isInteger(item.pid)) continue;
      // One look, at once: these events are minutes or days old.
      const found = await lookupWindowsCrash({ pid: item.pid, since: item.startedAt, platform, waits: [0], budgetMs: 12_000 }).catch(() => null);
      // Still nothing a week of looks later is "none"; until then it stays pending for the next start.
      const old = now() - item.endedAt > 10 * 60_000;
      if (!found && !old) continue;
      const result = amendCrashReport(dataHome, item.id, { windows: windowsSection(found, { status: 'none', now: now() }), source: 'windows-event-log' }, { redact, fs, now });
      if (result.ok) done.push(item.id);
    }
  } catch { /* best effort */ }
  return done;
}

// ── Classifying an end ──

/** A main thread that had not answered for this long when its process was ended was hung, not merely busy. */
export const HANG_MS = 20_000;

/**
 * What kind of end this was, from everything known about it:
 *   status     lib/server-exit.js describeExit's answer (or null when nobody saw the exit)
 *   box        summarizeBlackbox's answer (or null)
 *   node       extractNodeReport's answer (or null)
 *   listened   the server said it was listening before it ended
 *   machineBootAt   when this computer started (a box that fell silent before it: the computer went down)
 */
export function classifyEnd({ status = null, box = null, node = null, listened = true, selfReported = false, machineBootAt = null, hangMs = HANG_MS } = {}) {
  if (node) return nodeReportIsOutOfMemory(node) ? 'out-of-memory' : 'node-fatal';
  if (status?.kind === 'out-of-memory') return 'out-of-memory';
  if (status?.kind === 'native-crash') return 'native-crash';
  if (status?.kind === 'node-fatal') return 'node-fatal';
  if (selfReported || box?.fatal) return 'js-error';
  if (!status && box?.lastAt) {
    if (Number.isFinite(machineBootAt) && machineBootAt > box.lastAt + 5000) return 'machine-restart';
  }
  if ((box?.stalledMs || 0) >= hangMs) return 'hang';
  if (status && !listened) return 'startup-failure';
  if (status?.kind === 'killed' || status?.kind === 'error') return 'killed';
  return 'unclean-end';
}

// ── A process's own guard ──

/**
 * The crash guard of this process: its black box, Node's diagnostic report for a fatal error, and the report it
 * writes about itself when it can still speak.
 *
 * @param {object} o
 * @param {'server'|'supervisor'|'mcp'|'pty-host'} o.role
 * @param {string} o.dataHome
 * @param {{ version: string, install: string }} o.app
 * @param {'worker'|'inline'|'none'} [o.mode]   'none': no black box (a short-lived process: the MCP server on stdio)
 * @param {() => object} [o.state]      counts of what is open, for the box
 * @param {() => string} [o.activity]   the name of what the process was last doing
 * @param {() => object} [o.logs]       [{ name, path }] of this process's log files, read for a report it writes itself
 */
export function startCrashGuard({
  role, dataHome, app = {}, mode = 'inline', state = null, activity = null, logs = null, bootId = null, children = false, spawnedAt = null,
  proc = process, os = nodeOs, fs = nodeFs, now = () => Date.now(), redact = redactSecrets, options = {}, startBox = startBlackbox,
} = {}) {
  const paths = crashPaths(dataHome);
  const startedAt = spawnedAt ?? processStartedAt(proc, now());
  const identity = processIdentity(proc);
  const nodeReportDir = join(paths.nodeReports, role);
  const notes = [];
  let nodeReports = { enabled: false, reason: 'not configured' };
  try { nodeReports = configureNodeReports({ dir: nodeReportDir, proc, fs }); } catch {}
  if (!nodeReports.enabled && nodeReports.reason) notes.push(`Node's diagnostic report on a fatal error is off: ${nodeReports.reason}.`);

  let box = null;
  if (mode !== 'none' && !off(proc.env, 'SYNABUN_CRASH_BLACKBOX')) {
    try {
      box = startBox({
        dir: paths.blackbox, role, pid: proc.pid, startedAt, mode, state, activity, fs, now,
        header: { ppid: proc.ppid, app, system: systemInfo({ os, proc }), ...identity, ...(bootId ? { bootId } : {}) },
        options: { ...options, ...(off(proc.env, 'SYNABUN_CRASH_MODULES') ? { modules: false } : {}) },
      });
      if (children && !off(proc.env, 'SYNABUN_CRASH_CHILDREN')) instrumentChildProcesses({ box, platform: proc.platform });
    } catch { box = null; }
  }

  let reported = null;
  const incidentBase = () => ({
    source: role,
    process: { role, pid: proc.pid, ppid: proc.ppid, startedAt, endedAt: now(), ...identity, ...(bootId ? { bootId } : {}) },
    app,
    system: systemInfo({ os, proc }),
    env: role === 'pty-host' ? undefined : allowedEnv(proc.env),
    notes,
  });

  return {
    role,
    paths,
    startedAt,
    box,
    get reported() { return reported; },
    note(kind, fields) { try { box?.note(kind, fields); } catch {} },
    /** An express middleware: every finished request, as its route pattern (never its URL), into the box. */
    requestMiddleware({ skip = () => false } = {}) {
      return (req, res, next) => {
        if (!box?.recording) { next(); return; }
        const began = now();
        res.once('finish', () => {
          try {
            const route = req.route?.path !== undefined ? `${req.baseUrl || ''}${typeof req.route.path === 'string' ? req.route.path : '(pattern)'}` : '(no route)';
            if (skip(route, req, res)) return;
            box.request({ method: req.method, route, status: res.statusCode, ms: now() - began });
          } catch { /* a request is never held up for its line */ }
        });
        next();
      };
    },
    /**
     * The report of an error this process could not handle, written now, by this thread. `terminal: false` for an
     * error the process survives. Returns recordCrash's answer.
     */
    reportFatal(error, origin = 'uncaughtException', { terminal = true, kind = 'js-error', recovery = null } = {}) {
      try {
        const described = describeError(error instanceof Error || (error && typeof error === 'object') ? error : new Error(String(error)), origin);
        if (terminal) { try { box?.fatal({ origin, name: described.name, message: redact(String(described.message)).slice(0, 600) }); } catch {} }
        const snapshot = box ? summarizeBlackbox(box.snapshot(), { endedAt: now(), execPath: proc.execPath, platform: proc.platform }) : null;
        let node = null;
        try { if (proc.report?.getReport && terminal) node = extractNodeReport(proc.report.getReport(error instanceof Error ? error : undefined)); } catch { node = null; }
        let log = null;
        try { if (typeof logs === 'function') log = logTails(logs(), { fs }); } catch { log = null; }
        const result = recordCrash(dataHome, {
          ...incidentBase(),
          kind,
          terminal,
          error: described,
          recovery: recovery || (terminal ? null : { action: 'continued', by: role }),
          activity: snapshot?.activity || null,
          memory: snapshot?.memory || null,
          eventLoop: snapshot?.eventLoop || null,
          modules: snapshot?.modules || (node?.sharedObjects?.length ? { count: node.sharedObjects.length, list: node.sharedObjects.slice(0, 400) } : null),
          lost: snapshot?.activity?.state ? { running: snapshot.activity.state } : null,
          node: node ? { event: node.event, trigger: node.trigger, heap: node.heap, handles: node.handles } : null,
          log,
        }, { redact, fs, now, attempts: 4, delayMs: 30 });
        if (result.ok && terminal) {
          reported = result.id;
          try { box?.end({ clean: false, reason: origin, reported: result.id }); } catch {}
        }
        return result;
      } catch (failure) {
        return { ok: false, error: String(failure?.message || failure).slice(0, 200) };
      }
    },
    /**
     * A stop of this process was asked for (Stop Server, a restart, an update, a signal, the app quitting). Said in
     * the box at once: if the process is then ended by force before it gets to its own end, nobody reads that as a
     * crash.
     */
    stopping(reason = 'stop') {
      try { return box?.stopping(reason) || false; } catch { return false; }
    },
    /**
     * This process ends. A stop that was asked for (`clean`) leaves no box; any other end leaves it, with its last
     * line, for whoever puts the report together. For the `exit` handler: synchronous.
     */
    end({ clean = false, reason = '', code = null } = {}) {
      try {
        if (!box) return;
        if (clean) box.discard();
        else if (!reported) box.end({ clean: false, reason, code });
      } catch { /* the process ends either way */ }
    },
  };
}

// ── A survivor's report of a process it saw end ──

/**
 * The supervisor's (or any survivor's) report of a process that ended. Reads and removes the black box the dead
 * process left and the diagnostic report Node may have written, classifies the end, and records it: into the report
 * the dying process wrote about itself when there is one. Returns recordCrash's answer, with `kind`.
 *
 * @param {object} o
 * @param {string} o.dataHome
 * @param {string} o.role            the process that ended
 * @param {number|null} o.pid
 * @param {number} o.startedAt       when the survivor started it
 * @param {object} o.status          describeExit's answer
 * @param {boolean} [o.listened]     the server had said it listened
 * @param {object} [o.recovery]      what the survivor does next
 * @param {object[]} [o.logs]        [{ name, lines }] or [{ name, path }]
 */
export function reportProcessEnd({
  dataHome, role = 'server', pid = null, startedAt = null, endedAt = null, status = null, listened = true, recovery = null, logs = null,
  lost = null, app = {}, source = 'supervisor', kind = null, error = null, notes = [], windowsPending = false, readBox = true, hangMs = HANG_MS,
  os = nodeOs, proc = process, fs = nodeFs, now = () => Date.now(), redact = redactSecrets,
} = {}) {
  try {
    const paths = crashPaths(dataHome);
    const at = endedAt ?? now();
    // (`readBox: false`: a report about a process that still runs and still writes its box, the caller's own.)
    const entry = readBox && Number.isInteger(pid) ? listBlackboxes(paths.blackbox, { fs }).filter(item => item.role === role && item.pid === pid).at(-1) : null;
    const claimed = entry ? claimBlackbox(entry, { fs, pid: proc.pid, now: now() }) : null;
    // A box that could not be taken (Windows: a scanner holds the file the dead process just wrote, and a held file
    // cannot be renamed) is still read where it is: the report must not go without it. It stays on disk, and a later
    // sweep removes it once it finds this report.
    const read = claimed ? readBlackbox(claimed.path, { fs }) : entry ? readBlackbox(entry.path, { fs }) : null;
    const box = read ? summarizeBlackbox(read, { endedAt: at }) : null;
    const node = takeNodeReport(join(paths.nodeReports, role), { pid, since: startedAt ?? 0, fs });
    const self = Number.isInteger(pid) ? findCrashReport(dataHome, { role, pid, startedAt: box?.header?.startedAt ?? startedAt, terminal: true }, { fs }) : null;
    const decided = kind || classifyEnd({ status, box, node, listened, selfReported: !!self, hangMs });
    const header = box?.header || {};
    const extraNotes = [...notes];
    if (!read && readBox && Number.isInteger(pid)) extraNotes.push('No black box of this process was found: its last activity and memory are not in this report.');
    if (box && box.silentMs > 20_000 && !box.stalledMs) extraNotes.push(`The process wrote nothing to its black box for ${Math.round(box.silentMs / 1000)} s before it ended.`);
    const result = recordCrash(dataHome, {
      kind: decided,
      source,
      process: {
        role, pid, ppid: header.ppid ?? proc.pid,
        // The dead process's own start time when its box says it: the two writers then name one process.
        startedAt: header.startedAt ?? startedAt, endedAt: at,
        ...(header.program ? { program: header.program, flags: header.flags } : {}),
        ...(header.bootId ? { bootId: header.bootId } : {}),
      },
      app: header.app?.version ? header.app : app,
      system: systemOf(header, systemInfo({ os, proc })),
      exit: status,
      error: error || (box?.fatal ? { name: box.fatal.name || 'Error', message: box.fatal.message || '', origin: box.fatal.origin || '', stack: [] } : null),
      recovery,
      activity: box?.activity || null,
      memory: box?.memory || null,
      eventLoop: box?.eventLoop || null,
      modules: box?.modules || (node?.sharedObjects?.length ? { count: node.sharedObjects.length, list: node.sharedObjects.slice(0, 400) } : null),
      lost: lost || (box?.activity?.state ? { running: box.activity.state } : null),
      node: node ? { event: node.event, trigger: node.trigger, message: node.message, javascriptStack: node.javascriptStack, nativeStack: node.nativeStack, heap: node.heap, handles: node.handles } : null,
      log: logTails(logs, { fs }),
      windows: windowsPending ? { status: 'pending' } : null,
      notes: extraNotes,
    }, { redact, fs, now });
    if (claimed && result.ok) removeBlackbox(claimed, { fs });
    return { ...result, kind: decided };
  } catch (failure) {
    return { ok: false, error: String(failure?.message || failure).slice(0, 200) };
  }
}

/**
 * The black box of a process whose end was asked for (a stop, a restart, an update): removed, so that no later
 * sweep reads it as an end nobody saw. For the survivor that knows the end was asked for.
 */
export function discardBlackbox(dataHome, { role = 'server', pid, fs = nodeFs } = {}) {
  if (!Number.isInteger(pid)) return 0;
  let count = 0;
  try {
    for (const entry of listBlackboxes(crashPaths(dataHome).blackbox, { fs })) {
      if (entry.role !== role || entry.pid !== pid) continue;
      removeBlackbox(entry, { fs });
      count += 1;
    }
  } catch { /* a later sweep finds its clean end */ }
  return count;
}

/** What Windows recorded about a crash, read after its report was written: added to that report. */
export function amendWithWindowsEvents(dataHome, id, found, { fs = nodeFs, now = () => Date.now(), redact = redactSecrets } = {}) {
  return amendCrashReport(dataHome, id, { windows: windowsSection(found, { status: 'none', now: now() }), source: 'windows-event-log' }, { redact, fs, now });
}

/** What the supervisor of the server uses of this module (lib/server-supervisor.js `crashReports`); a test hands in its own. */
export const SUPERVISOR_CRASH_REPORTS = Object.freeze({
  ended: (info) => reportProcessEnd(info),
  windows: (dataHome, id, found) => amendWithWindowsEvents(dataHome, id, found),
  discard: (dataHome, target) => discardBlackbox(dataHome, target),
});

// ── At a start: ends nobody saw ──

function isAliveDefault(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/** A box is left alone this long after its last line: its supervisor may be writing its report right now. */
export const SWEEP_MIN_AGE_MS = 30_000;
/** A pid that answers is believed for this long after the box's last line; after that the pid is someone else's. */
export const SWEEP_PID_REUSE_MS = 24 * 60 * 60 * 1000;
/** Boxes that fell silent within this of each other ended together. */
export const SWEEP_TOGETHER_MS = 15_000;
const ROLE_RANK = ['desktop-main', 'supervisor', 'server', 'mcp', 'pty-host'];

function terminalHostEndNote(entry, box) {
  const state = box.activity?.state;
  const counts = state ? ` Last recorded terminals: ${state.interactiveTerminals || 0} interactive, ${state.loopTerminals || 0} loop-owned.` : '';
  return `Terminal host (pty-host, pid ${entry.pid}) ended with the server.${counts}`;
}

/**
 * Every black box whose process is gone without a clean end becomes a report: the end nobody saw (the supervisor
 * died with its server, the desktop app was killed, the computer lost power). Boxes that fell silent together are
 * ONE report, about the outermost process, naming the others: everything ending at once is one event. Run at the
 * start of a supervisor, of the desktop app and of an unsupervised server; `self` is the caller's own box.
 *
 * Returns [{ id, kind, role, pid }] of the reports written.
 */
export function sweepUncleanEnds(dataHome, {
  self = null, app = {}, isAlive = isAliveDefault, os = nodeOs, proc = process, fs = nodeFs, now = () => Date.now(), redact = redactSecrets,
  minAgeMs = SWEEP_MIN_AGE_MS, logs = null, source = 'next-start',
} = {}) {
  const written = [];
  try {
    const paths = crashPaths(dataHome);
    adoptFallbackReports(dataHome, { fs });
    const at = now();
    const machineBootAt = (() => { try { return at - os.uptime() * 1000; } catch { return null; } })();
    const sessionEnd = readSessionEnd(paths.blackbox, { fs });
    const dead = [];
    for (const entry of listBlackboxes(paths.blackbox, { fs })) {
      if (self && entry.role === self.role && entry.pid === self.pid) continue;
      const age = at - entry.mtimeMs;
      if (age < minAgeMs) continue;
      if (isAlive(entry.pid) && age < SWEEP_PID_REUSE_MS) continue;
      const claimed = claimBlackbox(entry, { fs, pid: proc.pid, now: at });
      if (!claimed) continue;
      const read = readBlackbox(claimed.path, { fs });
      const box = read ? summarizeBlackbox(read, {}) : null;
      // A clean end, or a process that reported itself: its box is no news.
      if (!box || box.clean || box.end?.reported || findCrashReport(dataHome, { role: entry.role, pid: entry.pid, startedAt: entry.startedAt, terminal: true }, { fs })) {
        removeBlackbox(claimed, { fs });
        continue;
      }
      // Someone knew everything was about to end, and said so (lib/crash-blackbox.js markSessionEnd): the app was
      // quitting, an update was replacing it, or the system told the app that the session ends (a shutdown, a
      // restart, a sign-out). An end that was asked for: no report.
      if (sessionEnd && endedAsExpected(sessionEnd, box.lastAt) && !box.fatal) {
        removeBlackbox(claimed, { fs });
        continue;
      }
      // The supervisor can finish the server's report before its terminal host notices the lost IPC channel.
      // Join that already-recorded death using the actual parent pid and the same silence window as the box sweep.
      if (entry.role === 'pty-host' && !box.fatal) {
        const parent = findCrashReport(dataHome, { role: 'server', pid: box.header?.ppid, terminal: true, since: box.lastAt - SWEEP_TOGETHER_MS }, { fs });
        if (parent && Math.abs(parent.process.endedAt - box.lastAt) <= SWEEP_TOGETHER_MS) {
          const joined = amendCrashReport(dataHome, parent.id, { source, notes: [terminalHostEndNote(entry, box)] }, { fs, now, redact });
          if (joined.ok) removeBlackbox(claimed, { fs });
          continue;
        }
      }
      dead.push({ entry: claimed, box });
    }
    // Ended together: one event.
    dead.sort((a, b) => (a.box.lastAt || 0) - (b.box.lastAt || 0));
    const groups = [];
    for (const item of dead) {
      const group = groups.at(-1);
      if (group && Math.abs((item.box.lastAt || 0) - (group[0].box.lastAt || 0)) <= SWEEP_TOGETHER_MS) group.push(item);
      else groups.push([item]);
    }
    for (const group of groups) {
      group.sort((a, b) => ROLE_RANK.indexOf(a.entry.role) - ROLE_RANK.indexOf(b.entry.role));
      const [main, ...others] = group;
      // What the server was doing says most: its box's activity is the report's when it ended with the others.
      const richest = group.find(item => item.entry.role === 'server') || main;
      const { entry, box } = main;
      const header = box.header || {};
      const node = takeNodeReport(join(paths.nodeReports, entry.role), { pid: entry.pid, since: entry.startedAt, fs });
      const kind = classifyEnd({ status: null, box, node, machineBootAt });
      const notes = [];
      if (others.length) notes.push(`Ended at the same moment: ${others.map(item => `${item.entry.role} (pid ${item.entry.pid})`).join(', ')}. Everything ending at once points outside SynaBun: the computer shut down, restarted or lost power, the session was signed out, or something ended the whole process tree.`);
      for (const item of others) {
        if (item.entry.role === 'pty-host') notes.push(terminalHostEndNote(item.entry, item.box));
      }
      if (kind === 'machine-restart') notes.push('This computer started again after the last line of the black box.');
      const endedAt = box.lastAt || entry.mtimeMs;
      const result = recordCrash(dataHome, {
        // Everything gone at once with nothing else to go by is an end from outside, not an end "without a reason".
        kind: kind === 'unclean-end' && others.length ? 'killed' : kind,
        source,
        process: { role: entry.role, pid: entry.pid, ppid: header.ppid ?? null, startedAt: header.startedAt ?? entry.startedAt, endedAt, ...(header.program ? { program: header.program, flags: header.flags } : {}), ...(header.bootId ? { bootId: header.bootId } : {}) },
        app: header.app?.version ? header.app : app,
        system: systemOf(header, systemInfo({ os, proc })),
        error: box.fatal ? { name: box.fatal.name || 'Error', message: box.fatal.message || '', origin: box.fatal.origin || '', stack: [] } : null,
        recovery: { action: 'reported-at-next-start', by: source },
        activity: richest.box.activity,
        memory: richest.box.memory,
        eventLoop: richest.box.eventLoop,
        modules: richest.box.modules,
        lost: richest.box.activity?.state ? { running: richest.box.activity.state } : null,
        node: node ? { event: node.event, trigger: node.trigger, message: node.message, javascriptStack: node.javascriptStack, nativeStack: node.nativeStack, heap: node.heap, handles: node.handles } : null,
        log: typeof logs === 'function' ? logTails(logs(entry.role), { fs, notAfter: endedAt }) : null,
        // A native crash nobody saw may still be in the Windows Application log.
        windows: proc.platform === 'win32' && kind !== 'machine-restart' && !box.fatal ? { status: 'pending' } : null,
        notes,
      }, { redact, fs, now });
      if (result.ok) {
        written.push({ id: result.id, kind: result.report.kind, role: entry.role, pid: entry.pid, endedAt, together: others.length });
        for (const item of group) removeBlackbox(item.entry, { fs });
      }
    }
    // Node's own diagnostic reports that nobody read into a crash report: a process without a black box (the MCP
    // server) or without a supervisor that met a fatal error (V8 out of memory, a failed check).
    written.push(...sweepNodeReports(dataHome, { paths, app, os, proc, fs, now, redact, minAgeMs, source }));
    pruneCrashReports(dataHome, { fs, now: at });
  } catch { /* a sweep that fails is tried again by the next start */ }
  return written;
}

/**
 * Every diagnostic report Node left in node-reports/<role>/ becomes a crash report (or is added to the report of
 * that death, when its supervisor wrote one without it), and the raw file is removed. One per process.
 */
function sweepNodeReports(dataHome, { paths, app, os, proc, fs, now, redact, minAgeMs, source }) {
  const written = [];
  let roles = [];
  try { roles = fs.readdirSync(paths.nodeReports); } catch { return written; }
  const at = now();
  for (const role of roles) {
    if (!CRASH_ROLES.includes(role)) continue;
    const dir = join(paths.nodeReports, role);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const pids = new Map();
    for (const name of names) {
      const found = /^report\.\d{8}\.\d{6}\.(\d+)\./.exec(name);
      if (!found) continue;
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(join(dir, name)).mtimeMs; } catch { continue; }
      // A file a moment old may be the one a supervisor is reading right now.
      if (at - mtimeMs < minAgeMs) continue;
      pids.set(Number(found[1]), Math.max(pids.get(Number(found[1])) || 0, mtimeMs));
    }
    for (const [pid, mtimeMs] of pids) {
      const node = takeNodeReport(dir, { pid, fs });
      if (!node) continue;
      const endedAt = Number.isFinite(node.at) && node.at > 0 ? node.at : mtimeMs;
      // The report of that death, when there is one (within ten minutes of this file: a pid is used again in time).
      const existing = findCrashReport(dataHome, { role, pid, terminal: true, since: endedAt - 10 * 60_000 }, { fs });
      const result = recordCrash(dataHome, {
        kind: nodeReportIsOutOfMemory(node) ? 'out-of-memory' : 'node-fatal',
        source,
        // (a start nobody knows is written as the end: no uptime is made up from it)
        process: { role, pid, startedAt: existing?.process?.startedAt ?? endedAt, endedAt },
        app,
        system: systemInfo({ os, proc }),
        recovery: existing ? null : { action: 'reported-at-next-start', by: source },
        node: { event: node.event, trigger: node.trigger, message: node.message, javascriptStack: node.javascriptStack, nativeStack: node.nativeStack, heap: node.heap, handles: node.handles },
        modules: node.sharedObjects?.length ? { count: node.sharedObjects.length, list: node.sharedObjects.slice(0, 400) } : null,
        notes: existing ? [] : ['Put together from the diagnostic report Node.js wrote as it met a fatal error: nothing else is known of this process.'],
      }, { redact, fs, now });
      if (result.ok) written.push({ id: result.id, kind: result.report.kind, role, pid, endedAt, together: 0 });
    }
  }
  return written;
}

/**
 * Windows: was the computer shut down, restarted or cut off around the time a sweep's reports ended? The System log
 * says (events 1074 and 6006: asked for; 6008 and Kernel-Power 41: not). A report whose end is that moment becomes a
 * 'machine-restart' with what the log said. Resolves the ids it changed. Never rejects.
 */
export async function attachWindowsShutdown(dataHome, written, {
  platform = process.platform, lookupWindowsShutdown = nodeLookupWindowsShutdown, fs = nodeFs, now = () => Date.now(), redact = redactSecrets,
} = {}) {
  const changed = [];
  if (platform !== 'win32') return changed;
  try {
    for (const item of written || []) {
      if (!Number.isFinite(item.endedAt) || !['machine-restart', 'killed', 'unclean-end'].includes(item.kind)) continue;
      const found = await lookupWindowsShutdown({ around: item.endedAt, platform }).catch(() => null);
      if (!found) continue;
      const result = amendCrashReport(dataHome, item.id, {
        // (a kind that says how it ended is never replaced: lib/crash-reports.js mergeCrashReport)
        kind: 'machine-restart',
        source: 'windows-event-log',
        notes: [`Windows recorded at ${new Date(found.time).toISOString()}: ${found.words}.`],
      }, { redact, fs, now });
      if (result.ok) changed.push(item.id);
    }
  } catch { /* best effort */ }
  return changed;
}

// ── The supervisor's own guard ──

/**
 * An error nothing handled in the supervisor itself. A supervisor that dies leaves its server running with nobody to
 * start it again, so the error is reported (a crash report, `continued`) and the supervisor goes on. More than
 * `limit` of them within `windowMs` is a supervisor that cannot do its job: it says so, stops the server cleanly and
 * ends (`giveUp`), which the app's stopped page shows.
 *
 * @param {object} o
 * @param {ReturnType<typeof startCrashGuard>} o.crash
 * @param {(error: object) => void} o.giveUp   stop the server and end the supervisor
 */
export function guardSupervisor({ crash, giveUp, print = { fail() {} }, proc = process, limit = 3, windowMs = 60_000, now = () => Date.now() } = {}) {
  const seen = [];
  let gaveUp = false;
  const handle = (origin) => (error) => {
    if (gaveUp) return;
    const at = now();
    seen.push(at);
    while (seen.length && at - seen[0] > windowMs) seen.shift();
    const exceeded = seen.length > limit;
    let result = null;
    try {
      result = crash?.reportFatal(error, origin, {
        terminal: false,
        recovery: exceeded
          ? { action: 'gave-up', by: 'supervisor', crashesInWindow: seen.length, limit, windowSec: Math.round(windowMs / 1000), detail: 'The supervisor kept failing: it stopped the server and ended.' }
          : { action: 'continued', by: 'supervisor', crashesInWindow: seen.length, limit, windowSec: Math.round(windowMs / 1000) },
      });
    } catch { result = null; }
    try { print.fail(`The supervisor met an error it did not handle (${origin}): ${error?.message || error}${result?.id ? `. Crash report ${result.id}` : ''}`); } catch {}
    if (!exceeded) return;
    gaveUp = true;
    try { giveUp({ code: 'SUPERVISOR_FAILED', message: `the supervisor failed ${seen.length} times in ${Math.round(windowMs / 1000)} s (the last time: ${String(error?.message || error).slice(0, 160)})`, reportId: result?.id || null }); } catch {}
  };
  const onException = handle('uncaughtException');
  const onRejection = handle('unhandledRejection');
  proc.on('uncaughtException', onException);
  proc.on('unhandledRejection', onRejection);
  return {
    get count() { return seen.length; },
    remove() { proc.off('uncaughtException', onException); proc.off('unhandledRejection', onRejection); },
  };
}

export { describeExit };
