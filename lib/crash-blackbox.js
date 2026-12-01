/**
 * SynaBun — the black box: what a process was doing, written ahead of the crash
 *
 * A native fail-fast (Windows 0xC0000409, an access violation, a kill) ends a
 * process without a last line: whatever a report says about its last seconds
 * has to be on disk already. While a process is healthy its recorder appends
 * small lines to a file of its own:
 *
 *   DATA_HOME/data/crash-reports/blackbox/<role>-<pid>-<start>.jsonl   (+ .1, the segment before it)
 *
 *   start   who it is: role, pid, when it started, SynaBun's version, the runtime, the system
 *   m       a sample every 5 s: rss, heap used / total, external, array buffers, event-loop delay
 *           (p50 / p99 / max) and utilization
 *   ev      something that happened: a child process started or ended (its program's name and flags, never its
 *           arguments), a job, a side-panel tab, a worker run, a note
 *   rq      the requests since the last line: method, route PATTERN, status, duration (never a URL or a body)
 *   st      what was open: counts of tabs, runs, terminals, sockets
 *   stall   the main thread stopped answering (written by the recorder's own thread, so it is on disk while
 *           the main thread is still stuck)
 *   mods    the DLLs / shared objects loaded into the process, and each change to that list
 *   tr      the long view of memory: one point a minute, thinned as it grows, carried into each new segment
 *   fatal   the error a dying process could still name
 *   end     a clean end: a stop that was asked for. A box without it ended unseen
 *
 * Cost: nothing synchronous on the process's own thread. Lines are serialized
 * as they happen and handed, a few times a second, to a worker thread that
 * appends them (the server), or to an asynchronous append (a process with
 * little to say: the supervisor, the desktop app). A sample is one
 * process.memoryUsage() and a histogram read every 5 s. A file is two
 * segments of 384 KB at the most. Only a dying process writes synchronously:
 * its last line, on its way out.
 *
 * The same module reads a box back (readBlackbox, summarizeBlackbox): the
 * supervisor after a crash it saw, the next start after an end nobody saw
 * (lib/crash-process.js). A box is claimed by renaming it, so two readers
 * never make two reports of one death.
 *
 * Imports node: modules only: packaging/desktop/src/crash-blackbox.mjs is this
 * file, byte for byte (packaging/tests/desktop-crash.test.mjs).
 */

import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { isMainThread, parentPort, Worker as NodeWorker, workerData } from 'node:worker_threads';

export const BLACKBOX_VERSION = 1;

export const BLACKBOX_DEFAULTS = Object.freeze({
  sampleMs: 5000,
  /** Lines wait this long, at the most, before they are handed to the writer. */
  flushMs: 250,
  segmentBytes: 384 * 1024,
  /** The recorder's thread calls the main thread stuck after this long without a sample. */
  stallMs: 15_000,
  events: 200,
  requests: 80,
  samples: 150,
  trend: 240,
  stalls: 30,
  /** The loaded modules are read this long after the start, then at this interval (the recorder's thread only). */
  modulesFirstMs: 30_000,
  modulesEveryMs: 30 * 60_000,
  /** Requests slower than this are always kept; the rest only as the most recent ones. */
  slowRequestMs: 1000,
});

const NAME = /^([a-z][a-z-]{1,19})-(\d{1,10})-([0-9a-z]{1,12})\.jsonl$/;
const CLAIM = /^([a-z][a-z-]{1,19})-(\d{1,10})-([0-9a-z]{1,12})\.jsonl\.claimed-(\d+)$/;
/** A claim nobody finished (its claimer died): another reader may take it after this long. */
export const BLACKBOX_CLAIM_STALE_MS = 2 * 60_000;

export function blackboxName({ role, pid, startedAt }) {
  return `${role}-${pid}-${Math.max(0, Math.floor(startedAt)).toString(36)}.jsonl`;
}

/** { role, pid, startedAt } of a box's file name, or null. */
export function parseBlackboxName(name) {
  const found = NAME.exec(String(name)) || CLAIM.exec(String(name));
  if (!found) return null;
  const startedAt = Number.parseInt(found[3], 36);
  return Number.isFinite(startedAt) ? { role: found[1], pid: Number(found[2]), startedAt } : null;
}

const line = (object) => `${JSON.stringify(object)}\n`;

// ── The writers ──

/** Appends on the caller's thread, asynchronously, one write at a time. For a process with little to say. */
function createInlineWriter({ path, fs, onError }) {
  let queue = [];
  let writing = false;
  let closed = false;
  const pump = () => {
    if (writing || !queue.length || closed) return;
    writing = true;
    const batch = queue;
    queue = [];
    const run = async () => {
      for (const item of batch) {
        if (item.rotate) {
          try { await fs.promises.rename(path, `${path}.1`); } catch { /* nothing to move yet */ }
        } else {
          await fs.promises.appendFile(path, item.text);
        }
      }
    };
    run().catch(onError).finally(() => { writing = false; pump(); });
  };
  return {
    kind: 'inline',
    write(text) { if (!closed) { queue.push({ text }); pump(); } },
    rotate() { if (!closed) { queue.push({ rotate: true }); pump(); } },
    /** What has not reached the disk yet, taken back: a dying process writes it itself. */
    drain() { const rest = queue.filter(item => item.text).map(item => item.text).join(''); queue = []; return rest; },
    close() { closed = true; },
  };
}

/** Hands lines to the recorder's own thread, which appends them, watches for a stuck main thread and reads the loaded modules. */
function createWorkerWriter({ path, Worker, options, onMessage, onError }) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { synabunBlackbox: { path, stallMs: options.stallMs, modulesFirstMs: options.modulesFirstMs, modulesEveryMs: options.modulesEveryMs, modules: options.modules !== false } },
    // Its own small heap: it holds a few lines at a time.
    resourceLimits: { maxOldGenerationSizeMb: 64 },
    stdout: false,
    stderr: false,
  });
  worker.unref();
  worker.on('message', (message) => { try { onMessage(message); } catch {} });
  worker.on('error', onError);
  let closed = false;
  const post = (message) => { if (!closed) { try { worker.postMessage(message); } catch (error) { onError(error); } } };
  return {
    kind: 'worker',
    write(text) { post({ w: text }); },
    rotate() { post({ rotate: true }); },
    beat(activity) { post({ beat: true, a: activity }); },
    drain() { return ''; },
    close() { closed = true; try { worker.postMessage({ close: true }); } catch {} },
    worker,
  };
}

// ── Recording ──

/** One point a minute, thinned by half whenever the list is full: any uptime in at most `max` points. */
function createTrend(max) {
  let points = [];
  let bucketMs = 60_000;
  let current = null;
  const fold = (a, b) => ({ at: a.at, rss: Math.max(a.rss, b.rss), heapUsed: Math.max(a.heapUsed, b.heapUsed), external: Math.max(a.external, b.external), arrayBuffers: Math.max(a.arrayBuffers, b.arrayBuffers), elMax: Math.max(a.elMax, b.elMax) });
  return {
    add(sample) {
      const point = { at: sample.at, rss: sample.rss, heapUsed: sample.heapUsed, external: sample.external, arrayBuffers: sample.arrayBuffers, elMax: sample.el?.[2] ?? 0 };
      if (current && sample.at - current.at < bucketMs) { current = fold(current, point); return; }
      if (current) points.push(current);
      current = point;
      if (points.length >= max) {
        const halved = [];
        for (let i = 0; i < points.length; i += 2) halved.push(points[i + 1] ? fold(points[i], points[i + 1]) : points[i]);
        points = halved;
        bucketMs *= 2;
      }
    },
    load(list) { points = Array.isArray(list) ? list.slice(-max) : []; },
    list() { return current ? [...points, current] : points.slice(); },
  };
}

const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : 0);

/** The default sample of a Node process: its memory and its event loop since the last sample. */
export function createProcessSampler({ resolutionMs = 20, proc = process } = {}) {
  let histogram = null;
  try { histogram = monitorEventLoopDelay({ resolution: resolutionMs }); histogram.enable(); } catch { histogram = null; }
  let elu = null;
  try { elu = performance.eventLoopUtilization(); } catch { elu = null; }
  const delay = (ns) => Math.max(0, round1(ns / 1e6 - resolutionMs));
  return {
    sample() {
      const memory = proc.memoryUsage();
      let el = [0, 0, 0];
      if (histogram) {
        if (histogram.count) el = [delay(histogram.percentile(50)), delay(histogram.percentile(99)), delay(histogram.max)];
        histogram.reset();
      }
      let utilization = null;
      if (elu) {
        const next = performance.eventLoopUtilization();
        utilization = Math.round(performance.eventLoopUtilization(next, elu).utilization * 1000) / 1000;
        elu = next;
      }
      return { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external, arrayBuffers: memory.arrayBuffers, el, elu: utilization };
    },
    stop() { try { histogram?.disable(); } catch {} },
  };
}

/**
 * Start the black box of this process. Never throws: a recorder that cannot start is one that records nothing
 * (`recording` false), and every method still answers.
 *
 * @param {object} o
 * @param {string} o.dir          crashPaths(dataHome).blackbox
 * @param {string} o.role         'server' | 'supervisor' | 'desktop-main' | …
 * @param {object} [o.header]     what the box says about its process: { app, system, program, flags, ppid, bootId }
 * @param {'worker'|'inline'} [o.mode]  'worker' also watches for a stuck main thread and reads the loaded modules
 * @param {() => object} [o.state]      counts of what is open (tabs, runs, …), read at every sample: numbers only
 * @param {() => string} [o.activity]   the name of what the process was last doing
 */
export function startBlackbox({
  dir, role, pid = process.pid, startedAt = Date.now(), header = {}, mode = 'inline', state = null, activity = null,
  sampler = null, fs = nodeFs, Worker = NodeWorker, now = () => Date.now(), options = {},
  setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
} = {}) {
  const opt = { ...BLACKBOX_DEFAULTS, ...options };
  const path = join(dir, blackboxName({ role, pid, startedAt }));
  const rings = { events: [], requests: [], samples: [], stalls: [], children: new Map(), state: null, modules: null, moduleChanges: [], lastActivity: '' };
  const trend = createTrend(opt.trend);
  let recording = false;
  let writer = null;
  let pending = '';
  let flushTimer = null;
  let sampleTimer = null;
  let bytes = 0;
  let ended = false;
  let lastStateText = '';
  let errors = 0;
  let ownSampler = null;

  const startLine = () => ({ t: 'start', v: BLACKBOX_VERSION, at: now(), role, pid, startedAt, ...header });
  const onError = () => {
    // A box that cannot be written (a full disk, a folder that went away) stops quietly after a few tries: the
    // process it records must never pay for it.
    if (++errors >= 5) stop();
  };

  function push(ring, item, max) {
    ring.push(item);
    if (ring.length > max) ring.splice(0, ring.length - max);
  }

  function flush() {
    if (flushTimer !== null) { clearTimeoutImpl(flushTimer); flushTimer = null; }
    if (!pending || !writer) return;
    const text = pending;
    pending = '';
    writer.write(text);
  }

  function emit(object) {
    if (!recording || ended) return;
    const text = line(object);
    pending += text;
    bytes += text.length;
    if (bytes > opt.segmentBytes) {
      // A new segment begins with what a reader needs to read it alone: who, the long view, what is open.
      flush();
      writer.rotate();
      bytes = 0;
      const carry = [startLine(), { t: 'tr', at: now(), pts: trend.list() }];
      if (rings.state) carry.push({ t: 'st', at: now(), s: rings.state });
      if (rings.children.size) carry.push({ t: 'ch', at: now(), list: [...rings.children.values()] });
      if (rings.modules) carry.push({ t: 'mods', at: now(), list: rings.modules });
      for (const item of carry) { const more = line(item); pending += more; bytes += more.length; }
      flush();
      return;
    }
    if (flushTimer === null) {
      flushTimer = setTimeoutImpl(() => { flushTimer = null; flush(); }, opt.flushMs);
      flushTimer?.unref?.();
    }
  }

  function takeSample() {
    if (!recording || ended) return;
    let sample;
    try { sample = { at: now(), ...(sampler || ownSampler).sample() }; } catch { return; }
    push(rings.samples, sample, opt.samples);
    trend.add(sample);
    emit({ t: 'm', ...sample });
    if (typeof activity === 'function') { try { rings.lastActivity = String(activity() || '').slice(0, 160); } catch {} }
    writer?.beat?.(rings.lastActivity);
    sampleState(sample.at);
  }

  function sampleState(at = now()) {
    if (!recording || ended) return;
    if (typeof state === 'function') {
      try {
        const counts = state();
        const text = JSON.stringify(counts);
        if (counts && typeof counts === 'object' && text !== lastStateText && text.length < 4000) {
          lastStateText = text;
          rings.state = counts;
          emit({ t: 'st', at, s: counts });
        }
      } catch { /* a counter that throws is left out */ }
    }
  }

  function onWorkerMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.stall) {
      const last = rings.stalls.at(-1);
      if (last && last.at === message.stall.at) Object.assign(last, message.stall);
      else push(rings.stalls, message.stall, opt.stalls);
    }
    if (Array.isArray(message.mods)) rings.modules = message.mods.slice(0, 600);
    if (message.modsChange) push(rings.moduleChanges, message.modsChange, 20);
    if (message.failed) onError();
  }

  function stop() {
    recording = false;
    if (sampleTimer !== null) { clearIntervalImpl(sampleTimer); sampleTimer = null; }
    if (flushTimer !== null) { clearTimeoutImpl(flushTimer); flushTimer = null; }
    try { writer?.close(); } catch {}
    try { ownSampler?.stop(); } catch {}
  }

  /** The lines that have not reached the disk, and `last`, appended by this thread now: a dying process's own write. */
  function appendNow(last) {
    try {
      if (flushTimer !== null) { clearTimeoutImpl(flushTimer); flushTimer = null; }
      const text = `${writer?.drain?.() || ''}${pending}${last ? line(last) : ''}`;
      pending = '';
      if (text) fs.appendFileSync(path, text);
      return true;
    } catch {
      return false;
    }
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
    const first = line(startLine());
    // The first line is written before anything else can go wrong, so a process that dies while it starts leaves a box.
    fs.writeFileSync(path, first, { flag: 'a' });
    bytes = first.length;
    if (mode === 'worker') {
      try { writer = createWorkerWriter({ path, Worker, options: opt, onMessage: onWorkerMessage, onError }); } catch { writer = null; }
    }
    if (!writer) writer = createInlineWriter({ path, fs, onError });
    if (!sampler) ownSampler = createProcessSampler();
    recording = true;
    sampleTimer = setIntervalImpl(takeSample, opt.sampleMs);
    sampleTimer?.unref?.();
    takeSample();
  } catch {
    recording = false;
  }

  return {
    path,
    get recording() { return recording && !ended; },
    get mode() { return writer?.kind || 'off'; },
    /** Something that happened: `kind` a short word, `fields` small plain values (never content). */
    note(kind, fields = {}) {
      const event = { at: now(), kind: String(kind).slice(0, 24), ...fields };
      push(rings.events, event, opt.events);
      emit({ t: 'ev', ...event });
    },
    /** A request that ended: its route pattern, never its URL. */
    request({ method = '', route = '', status = 0, ms = 0 } = {}) {
      const item = { at: now(), method: String(method).slice(0, 8), route: String(route).slice(0, 120), status: Number(status) || 0, ms: Math.round(Number(ms) || 0) };
      push(rings.requests, item, opt.requests);
      emit({ t: 'rq', ...item });
    },
    /** A child process this process started: its program and flags (lib/crash-process.js commandShape). */
    childStarted({ pid: childPid, cmd = '', flags = '' } = {}) {
      const child = { at: now(), pid: childPid ?? null, cmd: String(cmd).slice(0, 80), flags: String(flags).slice(0, 200) };
      if (Number.isInteger(childPid)) {
        rings.children.set(childPid, child);
        if (rings.children.size > 200) rings.children.delete(rings.children.keys().next().value);
      }
      push(rings.events, { ...child, kind: 'spawn' }, opt.events);
      emit({ t: 'ev', kind: 'spawn', ...child });
    },
    childEnded(childPid, { code = null, signal = null } = {}) {
      const child = rings.children.get(childPid);
      rings.children.delete(childPid);
      const event = { at: now(), kind: 'child-exit', pid: childPid ?? null, cmd: child?.cmd || '', ...(code !== null ? { code } : {}), ...(signal ? { signal } : {}) };
      push(rings.events, event, opt.events);
      emit({ t: 'ev', ...event });
    },
    /** What the recorder holds in memory, in the shape readBlackbox gives: a dying process's own report needs no file. */
    snapshot() {
      return {
        header: startLine(),
        lastAt: rings.samples.at(-1)?.at ?? startedAt,
        samples: rings.samples.slice(),
        trend: trend.list(),
        events: rings.events.slice(),
        requests: rings.requests.slice(),
        stalls: rings.stalls.slice(),
        children: [...rings.children.values()],
        state: rings.state,
        modules: rings.modules,
        moduleChanges: rings.moduleChanges.slice(),
        lastActivity: rings.lastActivity,
        fatal: null,
        end: null,
      };
    },
    /** The error a dying process can still name, written by this thread at once. */
    fatal(error) {
      if (!recording) return false;
      return appendNow({ t: 'fatal', at: now(), ...error });
    },
    /**
     * A stop of this process was asked for. Written by this thread at once (a stop is no hot path); the process goes
     * on recording while it shuts down. A box that says this and then falls silent ended as it was asked to.
     */
    stopping(reason = 'stop') {
      if (!recording || ended) return false;
      return appendNow({ t: 'stopping', at: now(), reason: String(reason).slice(0, 40) });
    },
    /**
     * The end. `clean: true` for a stop that was asked for (the box is then no crash to anyone); `reported` names the
     * crash report the process wrote about itself. Written by this thread at once; nothing is recorded after it.
     */
    end({ clean = false, reason = '', code = null, reported = null } = {}) {
      if (ended) return false;
      const ok = recording ? appendNow({ t: 'end', at: now(), clean: !!clean, reason: String(reason).slice(0, 40), ...(code !== null ? { code } : {}), ...(reported ? { reported } : {}) }) : false;
      ended = true;
      stop();
      return ok;
    },
    /** A clean end whose box nobody needs: removed (a stop asked for leaves nothing behind). */
    discard() {
      ended = true;
      stop();
      for (const file of [path, `${path}.1`]) { try { fs.rmSync(file, { force: true }); } catch {} }
    },
    sampleState,
    flushSync() { return appendNow(null); },
    stop,
  };
}

// ── The recorder's own thread ──

function foreignModules(list, { execPath = process.execPath, platform = process.platform } = {}) {
  const norm = (value) => String(value).replace(/\\/g, '/').toLowerCase();
  const own = norm(execPath).split('/').slice(0, -1).join('/');
  const system = platform === 'win32'
    ? [/^[a-z]:\/windows\//]
    : [/^\/usr\/lib/, /^\/lib/, /^\/system\//, /^\/usr\/local\/lib\/node/, /^linux-vdso/, /^\/opt\/homebrew\/(?:cellar|opt|lib)\//];
  return list.filter((item) => {
    const path = norm(item);
    if (!path.includes('/')) return false;
    if (own && path.startsWith(`${own}/`)) return false;
    if (path === norm(execPath)) return false;
    return !system.some(pattern => pattern.test(path));
  });
}

/** The shared objects of a Node diagnostic report, as plain paths. */
function sharedObjectsOf(report) {
  const list = Array.isArray(report?.sharedObjects) ? report.sharedObjects : [];
  return [...new Set(list.filter(item => typeof item === 'string' && item))];
}

function runBlackboxWorker({ path, stallMs, modulesFirstMs, modulesEveryMs, modules }) {
  const fs = nodeFs;
  let failures = 0;
  const append = (text) => {
    try { fs.appendFileSync(path, text); failures = 0; } catch { if (++failures === 3) parentPort.postMessage({ failed: true }); }
  };
  let lastBeat = Date.now();
  let activity = '';
  let stall = null;
  parentPort.on('message', (message) => {
    if (message.w) append(message.w);
    if (message.rotate) { try { fs.renameSync(path, `${path}.1`); } catch { /* nothing to move */ } }
    if (message.beat) {
      const at = Date.now();
      if (stall) {
        // It answers again: the stall's whole length, once.
        const done = { at: stall.at, ms: at - stall.at, a: stall.a, open: false };
        append(line({ t: 'stall', ...done }));
        parentPort.postMessage({ stall: { at: done.at, ms: done.ms, activity: done.a, open: false } });
        stall = null;
      }
      lastBeat = at;
      activity = typeof message.a === 'string' ? message.a : activity;
    }
    if (message.close) process.exit(0);
  });
  // The main thread is stuck when its samples stop: written while it is stuck, and again as it goes on.
  const watch = setInterval(() => {
    const at = Date.now();
    if (at - lastBeat < stallMs) return;
    stall = { at: lastBeat, a: activity };
    append(line({ t: 'stall', at: lastBeat, ms: at - lastBeat, a: activity, open: true }));
    parentPort.postMessage({ stall: { at: lastBeat, ms: at - lastBeat, activity, open: true } });
  }, Math.max(1000, Math.round(stallMs / 3)));
  watch.unref();

  // The loaded modules (DLLs, shared objects) of the whole process, from Node's own diagnostic report, read on this
  // thread: an antivirus or another program that injects a DLL shows here. The first list whole, then its changes.
  if (modules && process.report && typeof process.report.getReport === 'function') {
    let known = null;
    const read = () => {
      try {
        try { if ('excludeNetwork' in process.report) process.report.excludeNetwork = true; } catch {}
        const list = sharedObjectsOf(process.report.getReport());
        if (!list.length) return;
        if (!known) {
          known = new Set(list);
          append(line({ t: 'mods', at: Date.now(), list }));
          parentPort.postMessage({ mods: list });
          return;
        }
        const now = new Set(list);
        const add = list.filter(item => !known.has(item));
        const del = [...known].filter(item => !now.has(item));
        if (!add.length && !del.length) return;
        known = now;
        const change = { at: Date.now(), added: add.slice(0, 60), removed: del.slice(0, 60) };
        append(line({ t: 'mods', at: change.at, add: change.added, del: change.removed }));
        parentPort.postMessage({ mods: list, modsChange: change });
      } catch { /* this Node cannot say: the report goes without the list */ }
    };
    const first = setTimeout(() => {
      read();
      const every = setInterval(read, modulesEveryMs);
      every.unref();
    }, modulesFirstMs);
    first.unref();
  }
}

if (!isMainThread && workerData && workerData.synabunBlackbox && parentPort) runBlackboxWorker(workerData.synabunBlackbox);

// ── The system said the session ends ──

const SESSION_END_FILE = 'session-end.json';

/** Why every process of SynaBun is about to end, when someone knows: the system's session ends, the app quits, an update replaces it. */
export const EXPECTED_END_REASONS = Object.freeze(['session-end', 'app-quit', 'update']);
/** A box that falls silent this long before, or this long after, such a moment ended because of it. */
export const EXPECTED_END_WINDOW_MS = Object.freeze({ before: 10_000, after: 120_000 });

/**
 * Everything is about to end, and someone knows why: the operating system told the desktop app that the session
 * ends (Windows: shutdown, restart or sign-out, which ends every process without a word), the app is quitting, or an
 * update is replacing it and ends what holds its files. Written beside the boxes, by this thread, at once: the boxes
 * that fall silent in that moment ended as they were asked to, and no report is made of them. (A computer that goes
 * down without telling anyone, a power loss, leaves no such mark: that is reported, as a 'machine-restart'.)
 */
export function markSessionEnd(dir, { fs = nodeFs, now = Date.now(), reason = 'session-end' } = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, SESSION_END_FILE), JSON.stringify({ at: now, reason: EXPECTED_END_REASONS.includes(reason) ? reason : 'session-end' }));
    return true;
  } catch {
    return false;
  }
}

/** The last such moment ({ at, reason }), or null. */
export function readSessionEnd(dir, { fs = nodeFs } = {}) {
  try {
    const saved = JSON.parse(fs.readFileSync(join(dir, SESSION_END_FILE), 'utf8'));
    return Number.isFinite(saved?.at) ? { at: saved.at, reason: EXPECTED_END_REASONS.includes(saved.reason) ? saved.reason : 'session-end' } : null;
  } catch {
    return null;
  }
}

/** True when a box whose last line was written at `lastAt` fell silent because of the moment `marked` names. */
export function endedAsExpected(marked, lastAt) {
  if (!marked || !Number.isFinite(lastAt)) return false;
  return lastAt >= marked.at - EXPECTED_END_WINDOW_MS.before && lastAt <= marked.at + EXPECTED_END_WINDOW_MS.after;
}

// ── Reading a box back ──

/** The boxes in `dir`: [{ name, path, role, pid, startedAt, mtimeMs, size, claimedBy }], oldest first. */
export function listBlackboxes(dir, { fs = nodeFs } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const parsed = parseBlackboxName(name);
    if (!parsed) continue;
    const path = join(dir, name);
    let stat;
    try { stat = fs.statSync(path); } catch { continue; }
    const claim = CLAIM.exec(name);
    out.push({ name, path, ...parsed, mtimeMs: stat.mtimeMs, size: stat.size, claimedBy: claim ? Number(claim[4]) : null });
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * Take a box for reading: renamed, so that of two readers only one has it. Returns the entry with its new path, or
 * null when another reader took it. A claim whose claimer died is taken over once it is BLACKBOX_CLAIM_STALE_MS old.
 */
export function claimBlackbox(entry, { fs = nodeFs, pid = process.pid, now = Date.now() } = {}) {
  if (!entry) return null;
  if (entry.claimedBy !== null && (entry.claimedBy === pid || now - entry.mtimeMs < BLACKBOX_CLAIM_STALE_MS)) return entry.claimedBy === pid ? entry : null;
  const base = entry.path.replace(/\.claimed-\d+$/, '');
  const claimed = `${base}.claimed-${pid}`;
  try {
    fs.renameSync(entry.path, claimed);
    // The claim's age is counted from now, not from the box's last line.
    try { const at = new Date(now); fs.utimesSync(claimed, at, at); } catch {}
    return { ...entry, path: claimed, segment: `${base}.1`, claimedBy: pid };
  } catch {
    return null;
  }
}

/** A box that was read into a report: gone, with the segment before it. */
export function removeBlackbox(entry, { fs = nodeFs } = {}) {
  const base = entry.path.replace(/\.claimed-\d+$/, '');
  for (const file of [entry.path, `${base}.1`, base]) { try { fs.rmSync(file, { force: true }); } catch {} }
}

function parseLines(text) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    if (!raw) continue;
    // A line the process died while writing is not JSON: left out.
    try { const value = JSON.parse(raw); if (value && typeof value === 'object') out.push(value); } catch {}
  }
  return out;
}

/**
 * A box as it was left: the segment before the current one, then the current one. Returns
 *   { header, lastAt, samples, trend, events, requests, stalls, children, state, modules, moduleChanges, fatal, end }
 * or null when no line of it can be read.
 */
export function readBlackbox(path, { fs = nodeFs, limits = BLACKBOX_DEFAULTS } = {}) {
  const base = String(path).replace(/\.claimed-\d+$/, '');
  let lines = [];
  for (const file of [`${base}.1`, path]) {
    try { lines = lines.concat(parseLines(fs.readFileSync(file, 'utf8'))); } catch { /* that segment is not there */ }
  }
  if (!lines.length) return null;
  const box = { header: null, lastAt: 0, samples: [], trend: [], events: [], requests: [], stalls: [], children: [], state: null, modules: null, moduleChanges: [], lastActivity: '', fatal: null, stopping: null, end: null };
  const children = new Map();
  let modules = null;
  for (const item of lines) {
    const { t, ...rest } = item;
    if (Number.isFinite(rest.at)) box.lastAt = Math.max(box.lastAt, rest.at + (t === 'stall' && Number.isFinite(rest.ms) ? rest.ms : 0));
    if (t === 'start') box.header = { ...box.header, ...rest };
    else if (t === 'm') box.samples.push(rest);
    else if (t === 'tr') box.trend = Array.isArray(rest.pts) ? rest.pts : box.trend;
    else if (t === 'rq') box.requests.push(rest);
    else if (t === 'st') box.state = rest.s ?? null;
    else if (t === 'ch') { children.clear(); for (const child of Array.isArray(rest.list) ? rest.list : []) if (Number.isInteger(child?.pid)) children.set(child.pid, child); }
    else if (t === 'ev') {
      box.events.push(rest);
      if (rest.kind === 'spawn' && Number.isInteger(rest.pid)) children.set(rest.pid, { at: rest.at, pid: rest.pid, cmd: rest.cmd, flags: rest.flags });
      if (rest.kind === 'child-exit') children.delete(rest.pid);
    } else if (t === 'stall') {
      const stall = { at: rest.at, ms: rest.ms, activity: rest.a || '', open: rest.open === true };
      if (stall.activity) box.lastActivity = stall.activity;
      const last = box.stalls.at(-1);
      if (last && last.at === stall.at) Object.assign(last, stall);
      else box.stalls.push(stall);
    } else if (t === 'mods') {
      if (Array.isArray(rest.list)) modules = new Set(rest.list);
      else if (modules) {
        for (const added of rest.add || []) modules.add(added);
        for (const removed of rest.del || []) modules.delete(removed);
        box.moduleChanges.push({ at: rest.at, added: rest.add || [], removed: rest.del || [] });
      }
    } else if (t === 'fatal') box.fatal = rest;
    else if (t === 'stopping') box.stopping = rest;
    else if (t === 'end') box.end = rest;
  }
  // The long view: the trend the last segment carried, then the samples after it.
  box.samples = box.samples.slice(-limits.samples * 4);
  box.events = box.events.slice(-limits.events);
  box.requests = box.requests.slice(-limits.requests);
  box.stalls = box.stalls.slice(-limits.stalls);
  box.children = [...children.values()];
  box.modules = modules ? [...modules] : null;
  return box;
}

const pickSample = (sample) => ({ at: sample.at, rss: sample.rss, heapUsed: sample.heapUsed, heapTotal: sample.heapTotal ?? null, external: sample.external, arrayBuffers: sample.arrayBuffers });

/** At most `max` points of `list`, evenly spread, the last one always kept. */
function thin(list, max) {
  if (list.length <= max) return list;
  const out = [];
  const step = (list.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(list[Math.round(i * step)]);
  return out;
}

/**
 * What a report says of a box: { clean, fatal, header, activity, memory, eventLoop, modules }. `endedAt` is when the
 * process was seen to end (the supervisor's clock), or nothing when nobody saw it: then it is the box's last line.
 */
export function summarizeBlackbox(box, { endedAt = null, sampleMs = BLACKBOX_DEFAULTS.sampleMs, execPath, platform } = {}) {
  if (!box) return null;
  const end = Number.isFinite(endedAt) ? endedAt : box.lastAt;
  const samples = box.samples || [];
  const last = samples.at(-1) || null;
  const openStall = (box.stalls || []).filter(stall => stall.open).at(-1) || null;
  // The stall the process died in: the recorder's thread saw it, and it had not ended.
  const stalledMs = openStall && (!last || openStall.at >= last.at - sampleMs) ? Math.max(openStall.ms, end - openStall.at) : 0;
  const silentMs = Math.max(0, end - (box.lastAt || end));

  const long = [...(box.trend || []).map(point => ({ ...point, heapTotal: null })), ...samples.filter(sample => !(box.trend || []).length || sample.at > (box.trend.at(-1)?.at ?? 0))].map(pickSample);
  const all = long.length ? long : samples.map(pickSample);
  let peak = null;
  for (const point of [...all, ...samples.map(pickSample)]) if (!peak || point.rss > peak.rss) peak = point;
  // The growth of the last half hour, a straight line between its ends.
  let rssGrowthPerMin = null;
  let trendSpanMs = null;
  if (all.length >= 2) {
    const lastPoint = all.at(-1);
    const from = all.find(point => lastPoint.at - point.at <= 30 * 60_000) || all[0];
    trendSpanMs = lastPoint.at - from.at;
    if (trendSpanMs >= 60_000) rssGrowthPerMin = Math.round((lastPoint.rss - from.rss) / (trendSpanMs / 60_000));
  }
  const recent = samples.slice(-12).map(pickSample);
  const earlier = thin(all.filter(point => !recent.length || point.at < recent[0].at), 36);

  const worstMs = Math.max(0, ...samples.map(sample => sample.el?.[2] ?? 0), ...(box.trend || []).map(point => point.elMax ?? 0), ...(box.stalls || []).map(stall => stall.ms ?? 0));
  const modules = box.modules || null;
  return {
    // A clean end, or a stop that was asked for and then cut short by force: neither is a crash.
    clean: box.end?.clean === true || (!!box.stopping && !box.fatal),
    stopping: box.stopping || null,
    end: box.end || null,
    fatal: box.fatal || null,
    header: box.header || null,
    lastAt: box.lastAt || null,
    silentMs,
    stalledMs,
    activity: {
      lastSeenAt: box.lastAt || null,
      ...(stalledMs ? { stalledMs, stalledDuring: openStall.activity || box.lastActivity || '' } : {}),
      ...(box.lastActivity ? { lastActivity: box.lastActivity } : {}),
      state: box.state || null,
      events: (box.events || []).slice(-80),
      requests: (box.requests || []).slice(-60),
      children: (box.children || []).slice(-40),
    },
    memory: all.length || last ? {
      first: all[0] || null,
      last: last ? pickSample(last) : all.at(-1),
      peak,
      ...(rssGrowthPerMin !== null ? { rssGrowthPerMin, trendSpanMs } : {}),
      series: [...earlier, ...recent],
    } : null,
    eventLoop: samples.length || (box.stalls || []).length ? {
      last: last?.el ? { p50: last.el[0], p99: last.el[1], max: last.el[2], ...(last.elu !== null && last.elu !== undefined ? { utilization: last.elu } : {}) } : null,
      worstMs,
      stalls: (box.stalls || []).slice(-30).map(stall => ({ at: stall.at, ms: stall.ms, activity: stall.activity || '', ...(stall.open ? { open: true } : {}) })),
    } : null,
    modules: modules ? {
      count: modules.length,
      foreign: foreignModules(modules, { execPath, platform }).slice(0, 80),
      changes: (box.moduleChanges || []).slice(-10),
      list: modules.slice(0, 400),
    } : null,
  };
}
