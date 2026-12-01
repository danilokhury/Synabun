import { freemem, totalmem } from 'node:os';
import { PerformanceObserver, constants as perfConstants, monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { getHeapStatistics } from 'node:v8';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

let activeMonitor;

// `last` alone named whatever marked most recently, and the 2 s capture and maintenance timers mark every second:
// a multi-second recall or write wait that started before them was reported under their names
// (docs/startup-freeze-and-agents-audit.md → Third pass). A stall line now also says what was still in flight
// (beginActivity) and the slowest synchronous work of the stalled interval (instrumentSqlite, timeBlockingWork,
// beginBlockingWork, noteBlockingWork). `markActivity` labels are kept strictly as context (`last:`), never
// timed via nextTick, so unrelated callbacks sharing a turn are never misattributed.
const open = new Map();
let openSeq = 0;
let slowest = null;
const activeSyncSpans = []; // stack of open beginBlockingWork/timeBlockingWork spans on this thread

export function markActivity(label) {
  activeMonitor?.mark(label);
}

/** The activity marked last on this thread, '' when nothing watches. Read by the crash black box at each sample. */
export function lastActivityLabel() {
  return activeMonitor?.activity || '';
}

/**
 * Work that spans several turns of the event loop (a recall, an MCP request, a session-cache job). Returns the
 * function that ends it; a stall while it is open names it with its age. Also marks the label, like markActivity.
 */
export function beginActivity(label) {
  markActivity(label);
  const id = ++openSeq;
  open.set(id, { label, at: performance.now() });
  if (open.size > 200) open.delete(open.keys().next().value);
  let ended = false;
  return () => { if (!ended) { ended = true; open.delete(id); } };
}

/** Synchronous work of `ms` that just ended on this thread (the stall line names the longest of its interval). */
export function noteBlockingWork(label, ms) {
  if (!slowest || ms > slowest.ms) slowest = { label, ms };
}

/**
 * Time a non-SQL synchronous section on this thread. Returns an `end()` callback that records its duration
 * via `noteBlockingWork` when at or over `thresholdMs`. Also keeps the span visible while still running so
 * a stall detected mid-section attributes it immediately.
 */
export function beginBlockingWork(label, { thresholdMs = 50, mark = true } = {}) {
  if (mark) markActivity(label);
  const span = { label, started: performance.now(), thresholdMs, ended: false };
  activeSyncSpans.push(span);
  if (activeSyncSpans.length > 64) activeSyncSpans.shift();
  return () => {
    if (span.ended) return 0;
    span.ended = true;
    const idx = activeSyncSpans.lastIndexOf(span);
    if (idx >= 0) activeSyncSpans.splice(idx, 1);
    const ms = performance.now() - span.started;
    if (ms >= thresholdMs) noteBlockingWork(label, ms);
    return ms;
  };
}

/** Run synchronous function `fn` under a named blocking-work timer (attributed on any stall line). */
export function timeBlockingWork(label, fn, options) {
  const end = beginBlockingWork(label, options);
  try { return fn(); } finally { end(); }
}

/**
 * `label` with the size of what is being worked on, once that is a megabyte or more (`codex:stdout-line 171.0 MB`):
 * a stall under such a label says at once that one large payload held the thread. Smaller work keeps the bare label.
 */
export function sizedLabel(label, chars) {
  return chars >= 1048576 ? `${label} ${(chars / 1048576).toFixed(1)} MB` : label;
}

// ── What a long stall also says ──
// 2026-12-01: a Windows log held 36 stalls of 13 to 26 s, each one "longest sync: unattributed" whatever had run last
// (session-cache:capture, timer:loop-inventory, launch:*, scheduler:teams, mcp:request). No statement and no timed
// section was slow, and the line could not tell four things apart: a thread that computed, a garbage collection, a
// write that blocked (a Node process's writes to a piped stdout or stderr are blocking on Windows, and the supervisor
// reads the server through pipes), and a process the system did not run (memory pressure, a suspended process). A
// stall of `longMs` or more now carries the CPU time used during it and the memory; a slow stdout or stderr write is
// timed like any other synchronous work; the garbage collections that overlapped it get a line of their own, because
// Node hands them over only after the stall.

const MB = 1048576;
const GB = 1073741824;

/**
 * What the CPU time a stall used says about it: 'waiting' (a fifth of the blocked time or less: a blocked write or
 * read, a lock, a process that was not run), 'computing' (four fifths or more), '' in between or when unknown.
 */
export function cpuReading(cpuMs, blockedMs) {
  if (!Number.isFinite(cpuMs) || !(blockedMs > 0)) return '';
  const share = cpuMs / blockedMs;
  return share <= 0.2 ? 'waiting' : share >= 0.8 ? 'computing' : '';
}

/**
 * The CPU and memory part of a long stall's line. The thread's own CPU time is read where Node has it
 * (`process.threadCpuUsage`, 23.9 and later); the process's includes every other thread (garbage collection helpers,
 * worker threads), so alone it can only say that nothing computed. Values that are not numbers are left out.
 */
export function stallVitals({ blockedMs, threadCpuMs = null, processCpuMs = null, rss = null, heapUsed = null, heapLimit = null, freeRam = null, totalRam = null } = {}) {
  const parts = [];
  const cpu = [];
  if (Number.isFinite(threadCpuMs)) {
    const reading = cpuReading(threadCpuMs, blockedMs);
    cpu.push(`thread cpu ${Math.round(threadCpuMs)} ms${reading ? ` [${reading}]` : ''}`);
  }
  if (Number.isFinite(processCpuMs)) {
    const waited = !Number.isFinite(threadCpuMs) && cpuReading(processCpuMs, blockedMs) === 'waiting';
    cpu.push(`process cpu ${Math.round(processCpuMs)} ms${waited ? ' [waiting]' : ''}`);
  }
  if (cpu.length) parts.push(cpu.join(', '));
  const memory = [];
  if (Number.isFinite(rss)) memory.push(`rss ${Math.round(rss / MB)} MB`);
  if (Number.isFinite(heapUsed)) memory.push(`heap ${Math.round(heapUsed / MB)}${heapLimit > 0 ? ` of ${Math.round(heapLimit / MB)}` : ''} MB`);
  if (Number.isFinite(freeRam) && totalRam > 0) memory.push(`free RAM ${(freeRam / GB).toFixed(1)} of ${(totalRam / GB).toFixed(1)} GB`);
  if (memory.length) parts.push(memory.join(', '));
  return parts.join('; ');
}

const GC_KINDS = Object.freeze({
  [perfConstants.NODE_PERFORMANCE_GC_MAJOR]: 'major',
  [perfConstants.NODE_PERFORMANCE_GC_MINOR]: 'minor',
  [perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL]: 'incremental',
  [perfConstants.NODE_PERFORMANCE_GC_WEAKCB]: 'weak callbacks',
});

/**
 * The garbage collections among `entries` ({ startTime, duration, kind }, on the clock of performance.now()) that
 * overlap the interval from `from` to `to`: how long they ran inside it, how many, and the longest with its kind.
 */
export function gcDuring(entries, from, to) {
  let ms = 0;
  let count = 0;
  let longest = null;
  for (const entry of entries || []) {
    const start = Number(entry?.startTime);
    const inside = Math.min(start + Number(entry?.duration), to) - Math.max(start, from);
    if (!(inside > 0)) continue;
    ms += inside;
    count += 1;
    if (!longest || inside > longest.ms) longest = { ms: inside, kind: GC_KINDS[entry.kind] || 'other' };
  }
  return { ms, count, longest };
}

const TIMED_WRITE = Symbol('synabun.loop-stall.timed-write');
/**
 * Time every write to stdout and stderr on this thread: one of `thresholdMs` or more is synchronous work the stall
 * line names (`longest sync: stderr write 19850 ms`). A write to a file is synchronous everywhere, one to a pipe is on
 * Windows, and it lasts for as long as whatever reads the pipe does not. Returns the function that puts the streams'
 * own `write` back. Off with SYNABUN_LOOP_STALL_STDIO=off.
 */
export function instrumentStdio({ thresholdMs = 50, streams = null } = {}) {
  if (process.env.SYNABUN_LOOP_STALL_STDIO === 'off') return () => {};
  const undo = [];
  for (const [name, stream] of streams || [['stdout', process.stdout], ['stderr', process.stderr]]) {
    const original = stream?.write;
    if (typeof original !== 'function' || original[TIMED_WRITE]) continue;
    const timed = function timedWrite(...args) {
      const started = performance.now();
      try { return original.apply(this, args); } finally {
        const ms = performance.now() - started;
        if (ms >= thresholdMs) noteBlockingWork(`${name} write`, ms);
      }
    };
    timed[TIMED_WRITE] = true;
    stream.write = timed;
    // Whoever wrapped the stream after this keeps its wrapper: only this one's own `write` is taken off.
    undo.push(() => { if (stream.write === timed) stream.write = original; });
  }
  return () => { for (const restore of undo.splice(0)) restore(); };
}

// ── Where a stalled thread is (SYNABUN_LOOP_STALL_STACK=1) ──
// Nothing above names work that nobody timed. With the switch on, a second thread watches a counter this thread
// advances at every tick; when it stands still for `stackAfterMs`, that thread asks V8 to pause this one (the
// inspector's Debugger.pause, over a session of its own), reads the call stack and lets it go on at once. A thread
// inside JavaScript stops where it is, and the line names the function. One inside a native call (a file system call
// on a drive that does not answer, a blocked write, a synchronous child process) cannot be stopped there: it stops at
// the first function it calls once that call has returned, and the line says so. As a rule that is still inside the
// function that made the call (`statSync < checkToolPath < …`: the callers are the path the call was made on); when
// nothing more was called on that path, it is whatever ran next. Off unless asked for: it costs a thread, and a pause
// is a pause.

const STALL_WATCH = 'synabun.loop-stall.watch';
// A thread that takes this long to stop after it was asked was not running JavaScript.
const NATIVE_CALL_MS = 200;

/** The line for a stack the watching thread read. `native`: the thread did not stop when asked, only later. */
export function stackLine(stamp, { stalledMs, native = false, frames } = {}) {
  return native
    ? `[loop-stall] ${stamp} the thread had not run for ${stalledMs} ms and did not stop when asked (a native call, or a garbage collection); what it ran next: ${frames}`
    : `[loop-stall] ${stamp} the thread had not run for ${stalledMs} ms and was in: ${frames}`;
}

/**
 * The frames of a paused thread in one line, innermost first: `name (folder/file.js:line) < name (node:fs:1658)`.
 * `scripts` gives the address of a frame that names its script by id only (what V8 sends now: Debugger.scriptParsed).
 */
export function describeFrames(callFrames, { limit = 12, scripts = null } = {}) {
  return (Array.isArray(callFrames) ? callFrames : []).slice(0, limit).map((frame) => {
    const url = String(frame?.url || scripts?.get?.(frame?.location?.scriptId) || '');
    const file = url.startsWith('node:') ? url : url.split(/[\\/]/).filter(Boolean).slice(-2).join('/');
    const line = Number.isInteger(frame?.location?.lineNumber) ? `:${frame.location.lineNumber + 1}` : '';
    return `${frame?.functionName || '(anonymous)'}${file ? ` (${file}${line})` : ''}`;
  }).join(' < ');
}

/** The watching thread's side: runs only in the worker startLoopStallMonitor starts for it. */
async function watchForStalls({ beat, afterMs, everyMs }) {
  const { Session } = await import('node:inspector');
  const beats = new Int32Array(beat);
  let last = Atomics.load(beats, 0);
  let since = performance.now();
  let asked = false;
  const ask = () => {
    let session;
    try { session = new Session(); session.connectToMainThread(); } catch { return; }
    // A session left connected would hold the process at its exit: it is closed whatever happens.
    const close = () => { try { session.disconnect(); } catch { /* closed already */ } };
    const seen = last;
    const from = since;
    // Where each script is: sent for every script as the debugger is switched on, before the pause.
    const scripts = new Map();
    session.on('Debugger.scriptParsed', (message) => {
      if (message?.params?.scriptId && message.params.url) scripts.set(message.params.scriptId, message.params.url);
    });
    const askedAt = performance.now();
    session.once('Debugger.paused', (message) => {
      const stalledMs = Math.round(performance.now() - from);
      // JavaScript stops within a moment of being asked. A thread that took longer was inside a native call (or a
      // garbage collection): what it stopped in is what it ran next, with the callers of that call under it.
      const native = performance.now() - askedAt >= NATIVE_CALL_MS;
      session.post('Debugger.resume', () => close());
      const frames = message?.params?.callFrames || [];
      // A stall that ended before the pause took effect stopped whatever ran next (this monitor's own tick, as a
      // rule): that stack says nothing about the stall.
      const own = /[\\/]loop-stall\.js$/.test(String(frames[0]?.url || scripts.get(frames[0]?.location?.scriptId) || ''));
      if (own || Atomics.load(beats, 0) !== seen) return;
      parentPort.postMessage({ stalledMs, native, frames: describeFrames(frames, { scripts }) });
    });
    // Both at once, never the pause after the answer to the first: a thread inside a native call takes them as that
    // call returns, and must stop there, not a turn later.
    session.post('Debugger.enable', (failed) => { if (failed) close(); });
    session.post('Debugger.pause', (refused) => { if (refused) close(); });
  };
  setInterval(() => {
    const now = Atomics.load(beats, 0);
    if (now !== last) { last = now; since = performance.now(); asked = false; return; }
    if (!asked && performance.now() - since >= afterMs) { asked = true; ask(); }
  }, everyMs);
}
if (!isMainThread && workerData?.[STALL_WATCH]) watchForStalls(workerData[STALL_WATCH]).catch(() => {});

function inFlight(now) {
  const list = [];
  for (const { label, at } of open.values()) { list.push(`${label} ${((now - at) / 1000).toFixed(1)} s`); if (list.length === 3) break; }
  return list.length ? `; in flight: ${list.join(', ')}${open.size > 3 ? ` +${open.size - 3}` : ''}` : '';
}

function longestActiveSpan(now) {
  let best = null;
  for (const span of activeSyncSpans) {
    const ms = now - span.started;
    if (!best || ms > best.ms) best = { label: span.label, ms };
  }
  return best;
}

let sqliteInstrumented = false;
/**
 * Time every synchronous SQLite call on this thread (node:sqlite statements, prepare and exec) and keep the slowest
 * of each monitor interval at or over `thresholdMs`, with the start of its SQL. A few tens of nanoseconds per call.
 * Off with SYNABUN_LOOP_STALL_SQL=off. Only for the thread that runs the monitor: workers have their own classes.
 */
export function instrumentSqlite({ thresholdMs = 50 } = {}) {
  if (sqliteInstrumented || process.env.SYNABUN_LOOP_STALL_SQL === 'off') return false;
  sqliteInstrumented = true;
  const describe = (sql) => String(sql || '').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
  for (const method of ['all', 'get', 'run']) {
    const original = StatementSync.prototype[method];
    if (typeof original !== 'function') continue;
    StatementSync.prototype[method] = function timedStatement(...args) {
      const started = performance.now();
      try { return original.apply(this, args); } finally {
        const ms = performance.now() - started;
        if (ms >= thresholdMs) noteBlockingWork(`sql ${method} ${describe(this.sourceSQL)}`, ms);
      }
    };
  }
  const prepare = DatabaseSync.prototype.prepare;
  if (typeof prepare === 'function') {
    DatabaseSync.prototype.prepare = function timedPrepare(sql, ...rest) {
      const started = performance.now();
      try { return prepare.call(this, sql, ...rest); } finally {
        const ms = performance.now() - started;
        if (ms >= thresholdMs) noteBlockingWork(`sql prepare ${describe(sql)}`, ms);
      }
    };
  }
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function timedExec(sql) {
    const started = performance.now();
    try { return exec.call(this, sql); } finally {
      const ms = performance.now() - started;
      if (ms >= thresholdMs) noteBlockingWork(`sql exec ${describe(sql)}`, ms);
    }
  };
  return true;
}

// All durations use the monotonic clock. Wall time is only for matching the line
// to server logs. A due timer may mark new work before our delayed tick runs.
//
// One line per `rateLimitMs` used to be all there was: on 2026-11-21 the log showed stalls of 0.6 to 2.8 s, none long
// enough to fail two health probes, while pages were shown as offline. Whatever came inside the 30 s after a line was
// dropped, so a run of stalls back to back, or a longer one after a short one, left no trace. Now a stall of `longMs`
// or more is always written (one such stall alone fails a probe: public/shared/api.js fetchHealth, 3 s), and every
// line ends with what the limit kept back since the line before it: how many stalls, their sum and the worst.
export function startLoopStallMonitor({
  thresholdMs = 500, intervalMs = 100, resolution = 20, rateLimitMs = 30_000, longMs = 3000,
  unattributedMs = 10_000,
  log = console.warn,
  detail = null,
  // What a stall of `longMs` or more also says (each has its own kill switch in the environment).
  vitals = process.env.SYNABUN_LOOP_STALL_VITALS !== 'off',
  gc = process.env.SYNABUN_LOOP_STALL_GC !== 'off',
  stdio = true,
  // Garbage collection gets its line when it took this much of the stall: `gcMinMs`, and `gcShare` of the blocked time.
  gcMinMs = 100, gcShare = 0.1,
  // The stalled thread's call stack, read by a second thread once it stood still for `stackAfterMs`. Not given: the
  // environment decides (SYNABUN_LOOP_STALL_STACK=1), read at the first tick, when the data home's .env is loaded.
  stack = undefined, stackAfterMs = 5000,
} = {}) {
  if (activeMonitor) return activeMonitor;
  const delay = monitorEventLoopDelay({ resolution });
  delay.enable();
  let stopped = false;
  const restoreStdio = stdio ? instrumentStdio() : () => {};
  // CPU time is read at every tick, so a stall's own share is what was used since the tick before it.
  const threadCpu = typeof process.threadCpuUsage === 'function' ? (since) => process.threadCpuUsage(since) : null;
  let cpuAt = vitals ? process.cpuUsage() : null;
  let threadAt = vitals && threadCpu ? threadCpu() : null;
  const millis = (usage) => (usage ? (usage.user + usage.system) / 1000 : null);
  function vitalsNow(blocked) {
    const memory = process.memoryUsage();
    return stallVitals({
      blockedMs: blocked,
      threadCpuMs: threadAt ? millis(threadCpu(threadAt)) : null,
      processCpuMs: cpuAt ? millis(process.cpuUsage(cpuAt)) : null,
      rss: memory.rss, heapUsed: memory.heapUsed, heapLimit: getHeapStatistics().heap_size_limit,
      freeRam: freemem(), totalRam: totalmem(),
    });
  }
  // Garbage collections, kept for two minutes: Node reports one only after the turn it ran in.
  const collections = [];
  const keepCollections = (entries) => {
    for (const entry of entries) collections.push({ startTime: entry.startTime, duration: entry.duration, kind: entry.detail?.kind ?? entry.kind });
  };
  let gcObserver = null;
  if (gc) {
    try {
      gcObserver = new PerformanceObserver((list) => keepCollections(list.getEntries()));
      gcObserver.observe({ entryTypes: ['gc'] });
    } catch { gcObserver = null; }
  }
  function sayCollections(stamp, blocked, until) {
    // One turn later: the collections of the stall are handed over by then, and takeRecords() has those that are not.
    setImmediate(() => {
      if (stopped || !gcObserver) return;
      try {
        keepCollections(gcObserver.takeRecords());
        const { ms, count, longest } = gcDuring(collections, until - blocked, until);
        if (!longest || ms < Math.max(gcMinMs, blocked * gcShare)) return;
        log(`[loop-stall] ${stamp} garbage collection took ${Math.round(ms)} ms of that ${Math.round(blocked)} ms stall (${count} ${count === 1 ? 'collection' : 'collections'}, the longest ${longest.kind} ${Math.round(longest.ms)} ms)`);
      } catch { /* the stall has its line already */ }
    });
  }
  // An explicit setting can start the watcher before the first tick and change it later.
  let watch = null;
  let beat = null;
  let watchDecided = false;
  function setStack(enabled, source) {
    watchDecided = true;
    if (stopped || enabled === Boolean(watch)) return;
    if (!enabled) {
      const thread = watch;
      beat = null;
      watch = null;
      return thread.terminate().then(() => log(`[loop-stall] Freeze diagnostics off (${source})`));
    }
    try {
      const counter = new Int32Array(new SharedArrayBuffer(4));
      const options = { beat: counter.buffer, afterMs: stackAfterMs, everyMs: Math.max(10, Math.min(250, Math.floor(stackAfterMs / 4))) };
      const thread = new Worker(new URL(import.meta.url), { workerData: { [STALL_WATCH]: options } });
      thread.on('message', (found) => {
        if (stopped || watch !== thread || !found?.frames) return;
        log(stackLine(new Date().toISOString(), found));
      });
      // A watcher that fails is done without: the stall lines go on as before.
      const clear = () => {
        if (watch !== thread) return;
        watch = null;
        beat = null;
        log(`[loop-stall] Freeze diagnostics off (watcher exited, enabled by ${source})`);
      };
      thread.on('error', clear);
      thread.on('exit', clear);
      thread.unref();
      watch = thread;
      beat = counter;
      log(`[loop-stall] Freeze diagnostics on (${source})`);
    } catch { watch = null; beat = null; }
  }
  let lastTick = performance.now();
  let lastReport = -Infinity;
  let activity = 'startup';
  let held = { count: 0, ms: 0, worst: 0 };
  // One stall is seen twice (by the mark that follows it and by the delayed tick): `seenUntil` counts it once.
  let seenUntil = -Infinity;

  function pickAttribution(now, blocked) {
    const activeSpan = longestActiveSpan(now);
    const specific = !slowest ? activeSpan
      : !activeSpan ? slowest
      : activeSpan.ms > slowest.ms ? activeSpan : slowest;
    const minReport = Math.min(blocked / 4, 100);
    if (specific && specific.ms >= minReport) {
      return `; longest sync: ${specific.label} ${Math.round(specific.ms)} ms`;
    }
    // Never leave a >10 s stall completely unattributed: report whatever timed section ran, or explicitly
    // state it was unattributed (e.g., V8 GC pause, OS sleep, or untagged native/JS work) after `activity`.
    if (blocked >= unattributedMs) {
      if (specific && specific.ms > 0) return `; longest sync: ${specific.label} ${Math.round(specific.ms)} ms`;
      return `; longest sync: unattributed (after ${activity})`;
    }
    return '';
  }

  function check(now, histogram = 0) {
    const blocked = Math.max(now - lastTick - intervalMs, histogram);
    if (blocked < thresholdMs) return;
    const limited = now - lastReport < rateLimitMs;
    if (limited && !(blocked >= longMs)) {
      if (now - blocked >= seenUntil) {
        held = { count: held.count + 1, ms: held.ms + blocked, worst: Math.max(held.worst, blocked) };
        seenUntil = now;
      }
      return;
    }
    if (limited && now - blocked < seenUntil) return; // this long stall already has its line
    lastReport = now;
    seenUntil = now;
    const work = pickAttribution(now, blocked);
    slowest = null;
    const more = held.count
      ? `; ${held.count} more ${held.count === 1 ? 'stall' : 'stalls'} since the last line, ${Math.round(held.ms)} ms in all, worst ${Math.round(held.worst)} ms`
      : '';
    held = { count: 0, ms: 0, worst: 0 };
    // A long stall also says what the host adds (`detail`; the server: how many secrets its scrubbers look for).
    let extra = '';
    if (blocked >= longMs && typeof detail === 'function') {
      try { const text = detail(); if (text) extra = `; ${text}`; } catch { /* the line goes out without it */ }
    }
    if (blocked >= longMs && vitals) {
      try { const text = vitalsNow(blocked); if (text) extra += `; ${text}`; } catch { /* the line goes out without them */ }
    }
    const stamp = new Date().toISOString();
    log(`[loop-stall] ${stamp} blocked ${Math.round(blocked)} ms (last: ${activity}${inFlight(now)}${work}${extra})${more}`);
    if (blocked >= longMs && gcObserver) sayCollections(stamp, blocked, now);
  }

  const timer = setInterval(() => {
    // First of all: the watching thread reads a tick as "it runs again".
    if (beat) Atomics.add(beat, 0, 1);
    const now = performance.now();
    check(now, delay.max / 1e6 - resolution);
    lastTick = now;
    slowest = null;
    delay.reset();
    if (!watchDecided) setStack(stack ?? process.env.SYNABUN_LOOP_STALL_STACK === '1', stack === undefined ? 'SYNABUN_LOOP_STALL_STACK' : 'monitor option');
    if (cpuAt) cpuAt = process.cpuUsage();
    if (threadAt) threadAt = threadCpu();
    while (collections.length && collections[0].startTime + collections[0].duration < now - 120_000) collections.shift();
  }, intervalMs);
  timer.unref();
  activeMonitor = {
    setStack,
    get stackEnabled() { return Boolean(watch); },
    mark(label) {
      check(performance.now());
      activity = label;
    },
    /** The label marked last: what the crash black box says the server was doing (lib/crash-blackbox.js). */
    get activity() { return activity; },
    stop() {
      stopped = true;
      clearInterval(timer);
      delay.disable();
      restoreStdio();
      try { gcObserver?.disconnect(); } catch { /* never observed */ }
      gcObserver = null;
      watchDecided = true;
      const thread = watch;
      watch = null;
      beat = null;
      if (thread) thread.terminate().catch(() => {});
      slowest = null;
      activeSyncSpans.length = 0;
      if (activeMonitor === this) activeMonitor = undefined;
    },
  };
  return activeMonitor;
}
