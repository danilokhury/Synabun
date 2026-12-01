/**
 * The desktop app's part in SynaBun's crash reports (docs/crash-logs.md).
 *
 * The reports, the black box and the exit words are the application's own
 * modules, copied here byte for byte (crash-reports.mjs, crash-blackbox.mjs,
 * server-exit.mjs: the window cannot reach the application's files); this
 * file is what the app does with them:
 *
 *   the app itself      its black box (a line every 30 s, and what its windows do), an error nothing handled in the
 *                       main process (reported, and the app goes on), and at its next start the report of a run
 *                       that ended without quitting (it was killed, it crashed natively, the computer went down)
 *   its other processes the window's page (`render-process-gone`) and the graphics or a helper process
 *                       (`child-process-gone`): one report each, with Electron's reason and the exit code decoded
 *   a page that keeps   the page is loaded again after it ends; more than 5 times in a minute it is not, and the
 *   ending              status page says so (createReloadGuard)
 *   local dumps         Electron's crash reporter writes its dumps into the reports' folder (never uploaded:
 *                       crashReporterOptions); a report names the dumps of its moment, never contains one
 *   the stopped page    where the crash report of the server's end is, and its text for the clipboard, read from
 *                       the disk: the page works with the server down (reportOfStoppedServer)
 *
 * Plain Node, no Electron: main.mjs hands in what is Electron's (the versions,
 * the events). Tested in packaging/tests/desktop-crash.test.mjs.
 */

import * as nodeFs from 'node:fs';
import * as nodeOs from 'node:os';
import { join } from 'node:path';
import {
  amendCrashReport, crashPaths, crashReportFiles, describeError, findCrashReport, isCrashReportId, pruneCrashReports, readCrashReport, recordCrash,
} from './crash-reports.mjs';
import {
  claimBlackbox, endedAsExpected, listBlackboxes, markSessionEnd, readBlackbox, readSessionEnd, removeBlackbox, startBlackbox, summarizeBlackbox,
} from './crash-blackbox.mjs';
import { describeExit } from './server-exit.mjs';

/** A page that ended is loaded again; more than this many times within the window it is not. */
export const RELOAD_LIMIT = 5;
export const RELOAD_WINDOW_MS = 60_000;

/**
 * Electron's crash reporter, for dumps that stay on this computer: nothing is uploaded, and no server is named.
 * `app.setPath('crashDumps', crashPaths(dataHome).dumps)` goes first (main.mjs).
 */
export function crashReporterOptions() {
  return { productName: 'SynaBun', companyName: 'SynaBun', submitURL: '', uploadToServer: false, ignoreSystemCrashHandler: false, compress: false };
}

/** Electron's own word for how a process ended, as a report's kind. */
const GONE_KINDS = Object.freeze({
  crashed: 'native-crash',
  oom: 'out-of-memory',
  'abnormal-exit': 'unclean-end',
  killed: 'killed',
  'launch-failed': 'startup-failure',
  'integrity-failure': 'startup-failure',
  'memory-eviction': 'out-of-memory',
});

/** True for an end that is no crash: Electron ended the process itself, or it exited with code 0. */
export function isCleanGone(details) {
  const reason = String(details?.reason || '');
  return reason === 'clean-exit' || (reason === '' && Number(details?.exitCode) === 0);
}

/**
 * `render-process-gone` / `child-process-gone` details as a report's fields: { role, kind, exit, name }.
 * `type` is the child process's type ('GPU', 'Utility', 'Zygote', …), or 'renderer' for a page.
 */
export function describeGone(details = {}, type = 'renderer') {
  const reason = /^[a-z][a-z-]{0,29}$/.test(String(details.reason || '')) ? String(details.reason) : 'unknown';
  const code = Number.isInteger(details.exitCode) ? details.exitCode : null;
  // Chromium's own exit codes are small numbers that mean nothing as a process status; a Windows NTSTATUS does.
  const decoded = code !== null ? describeExit({ code }) : null;
  const meaningful = decoded && decoded.hex ? decoded : null;
  const kind = meaningful?.kind === 'native-crash' ? 'native-crash'
    : meaningful?.kind === 'out-of-memory' ? 'out-of-memory'
      : GONE_KINDS[reason] || 'unclean-end';
  const role = type === 'renderer' ? 'desktop-renderer' : /^gpu$/i.test(type) ? 'desktop-gpu' : 'desktop-utility';
  return {
    role,
    kind: role === 'desktop-renderer' && kind === 'unclean-end' ? 'renderer-crash' : role === 'desktop-gpu' && kind === 'unclean-end' ? 'gpu-crash' : kind,
    exit: {
      code,
      hex: meaningful?.hex || null,
      name: meaningful?.name || null,
      kind: meaningful?.kind || 'exit',
      detail: meaningful?.detail || '',
      text: meaningful?.text || (code !== null ? `exit code ${code}, ${reason}` : reason),
      reason,
    },
    name: String(details.name || details.serviceName || type || '').slice(0, 80),
  };
}

/** So many reloads of a page within a window: `note()` counts one and says whether that is too many. */
export function createReloadGuard({ limit = RELOAD_LIMIT, windowMs = RELOAD_WINDOW_MS, now = () => Date.now() } = {}) {
  const times = [];
  return {
    limit,
    windowMs,
    note() {
      const at = now();
      times.push(at);
      while (times.length && at - times[0] > windowMs) times.shift();
      return { count: times.length, exceeded: times.length > limit };
    },
    reset() { times.length = 0; },
  };
}

function systemInfo({ os = nodeOs, proc = process } = {}) {
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const cpus = safe(() => os.cpus(), []) || [];
  const names = { Windows_NT: 'Windows', Darwin: 'macOS', Linux: 'Linux' };
  return {
    platform: proc.platform,
    osName: names[safe(() => os.type(), '')] || safe(() => os.type(), ''),
    osVersion: safe(() => os.version(), ''),
    osRelease: safe(() => os.release(), ''),
    arch: proc.arch,
    locale: safe(() => Intl.DateTimeFormat().resolvedOptions().locale, ''),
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

/** The dump files written since `since` (Electron's crash reporter), newest first, as names relative to the dumps folder. */
export function recentDumps(dumpsDir, { since = 0, fs = nodeFs, limit = 5 } = {}) {
  const found = [];
  const walk = (dir, prefix) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      let stat;
      try { stat = fs.statSync(path); } catch { continue; }
      if (stat.isDirectory()) walk(path, `${prefix}${name}/`);
      else if (/\.dmp$/i.test(name) && stat.mtimeMs >= since) found.push({ name: `${prefix}${name}`, at: stat.mtimeMs });
    }
  };
  walk(dumpsDir, '');
  return found.sort((a, b) => b.at - a.at).slice(0, limit).map(item => item.name);
}

function isAliveDefault(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

/**
 * The app's crash reporting over one data home.
 *
 * @param {object} o
 * @param {string} o.dataHome
 * @param {string} o.version
 * @param {(text: string) => string} o.redact   log-redact.mjs redactSecrets
 * @param {(line: string) => void} [o.log]
 */
export function createDesktopCrash({
  dataHome, version = '', redact, log = () => {}, fs = nodeFs, os = nodeOs, proc = process, now = () => Date.now(), isAlive = isAliveDefault,
  startBox = startBlackbox, blackbox = true,
} = {}) {
  if (typeof redact !== 'function') throw new TypeError('createDesktopCrash needs the redaction function');
  const paths = crashPaths(dataHome);
  const startedAt = Math.round(now() - (typeof proc.uptime === 'function' ? proc.uptime() * 1000 : 0));
  const app = { version, install: 'desktop' };
  let box = null;
  if (blackbox) {
    try {
      box = startBox({
        dir: paths.blackbox, role: 'desktop-main', pid: proc.pid, startedAt, mode: 'inline', fs, now,
        header: { ppid: proc.ppid, app, system: systemInfo({ os, proc }), program: 'SynaBun' },
        options: { sampleMs: 30_000 },
      });
    } catch (error) {
      log(`the crash black box did not start: ${error?.message || error}`);
    }
  }
  const base = () => ({ app, system: systemInfo({ os, proc }) });
  const snapshot = () => (box ? summarizeBlackbox(box.snapshot(), { endedAt: now(), execPath: proc.execPath, platform: proc.platform }) : null);
  const say = (result, what) => {
    if (result?.ok) log(`crash report ${result.id} written (${what}): ${result.textPath || result.jsonPath}`);
    else log(`the crash report (${what}) could not be written: ${result?.error || 'unknown'}`);
    return result;
  };

  return {
    paths,
    box,
    note(kind, fields) { try { box?.note(kind, fields); } catch {} },
    /** An error nothing handled in the main process: reported, and the app goes on (a window is worth more than a clean slate). */
    reportMainError(error, origin = 'uncaughtException') {
      const state = snapshot();
      return say(recordCrash(dataHome, {
        ...base(),
        kind: 'js-error',
        terminal: false,
        source: 'desktop',
        process: { role: 'desktop-main', pid: proc.pid, ppid: proc.ppid, startedAt, endedAt: now(), program: 'SynaBun' },
        error: describeError(error instanceof Error || (error && typeof error === 'object') ? error : new Error(String(error)), origin),
        recovery: { action: 'continued', by: 'desktop' },
        activity: state?.activity || null,
        memory: state?.memory || null,
        eventLoop: state?.eventLoop || null,
      }, { redact, fs, now }), origin);
    },
    /**
     * A page's process, the graphics process or a helper process ended. `recovery` is what the app does next
     * ('reloaded', 'gave-up', 'none'). Returns recordCrash's answer, or null for an end that is no crash.
     */
    reportProcessGone(details, { type = 'renderer', recovery = 'none', reloads = null, quitting = false } = {}) {
      if (quitting || isCleanGone(details)) return null;
      const gone = describeGone(details, type);
      try { box?.note('process-gone', { type, reason: gone.exit.reason, code: gone.exit.code ?? '' }); } catch {}
      const state = snapshot();
      return say(recordCrash(dataHome, {
        ...base(),
        kind: gone.kind,
        // One report per end: each of these processes is a new one, with no pid Electron names for it.
        terminal: true,
        source: 'desktop',
        process: { role: gone.role, pid: null, ppid: proc.pid, startedAt: null, endedAt: now(), name: gone.name },
        exit: gone.exit,
        recovery: {
          action: recovery,
          by: 'desktop',
          ...(reloads ? { crashesInWindow: reloads.count, limit: reloads.limit, windowSec: Math.round(reloads.windowMs / 1000) } : {}),
          ...(type !== 'renderer' ? { detail: 'Chromium starts its graphics and helper processes again by itself.' } : {}),
        },
        activity: state?.activity || null,
        memory: state?.memory || null,
        dumps: recentDumps(paths.dumps, { since: now() - 60_000, fs }),
        windows: proc.platform === 'win32' && gone.kind === 'native-crash' ? { status: 'pending' } : null,
      }, { redact, fs, now }), `${gone.role} ${gone.exit.reason}`);
    },
    /**
     * At a start: an earlier run of the app that never said it quit (it was killed, it crashed natively, the
     * computer went down) becomes a report, with the dumps of its last moment. Returns the reports written.
     */
    sweep({ minAgeMs = 5000 } = {}) {
      const written = [];
      try {
        const at = now();
        const marked = readSessionEnd(paths.blackbox, { fs });
        const machineBootAt = (() => { try { return at - os.uptime() * 1000; } catch { return null; } })();
        for (const entry of listBlackboxes(paths.blackbox, { fs })) {
          if (entry.role !== 'desktop-main' || entry.pid === proc.pid) continue;
          if (at - entry.mtimeMs < minAgeMs || (isAlive(entry.pid) && at - entry.mtimeMs < 24 * 60 * 60 * 1000)) continue;
          const claimed = claimBlackbox(entry, { fs, pid: proc.pid, now: at });
          if (!claimed) continue;
          const read = readBlackbox(claimed.path, { fs });
          const state = read ? summarizeBlackbox(read, {}) : null;
          // Quitting, an update, or the system ending the session: said beforehand, so no report.
          const asked = !!marked && endedAsExpected(marked, state?.lastAt);
          if (!state || state.clean || asked || findCrashReport(dataHome, { role: 'desktop-main', pid: entry.pid, startedAt: entry.startedAt, terminal: true }, { fs })) {
            removeBlackbox(claimed, { fs });
            continue;
          }
          const endedAt = state.lastAt || entry.mtimeMs;
          const wentDown = Number.isFinite(machineBootAt) && machineBootAt > endedAt + 5000;
          const unresponsive = (read.events || []).filter(event => event.kind === 'unresponsive' || event.kind === 'responsive').at(-1);
          const result = recordCrash(dataHome, {
            app: state.header?.app?.version ? state.header.app : app,
            system: { ...systemInfo({ os, proc }), ...(state.header?.system || {}), freeMem: (() => { try { return os.freemem(); } catch { return null; } })() },
            kind: wentDown ? 'machine-restart' : unresponsive?.kind === 'unresponsive' ? 'hang' : 'unclean-end',
            source: 'desktop-next-start',
            process: { role: 'desktop-main', pid: entry.pid, ppid: state.header?.ppid ?? null, startedAt: state.header?.startedAt ?? entry.startedAt, endedAt, program: 'SynaBun' },
            recovery: { action: 'reported-at-next-start', by: 'desktop' },
            activity: state.activity,
            memory: state.memory,
            eventLoop: state.eventLoop,
            dumps: recentDumps(paths.dumps, { since: endedAt - 60_000, fs }),
            windows: proc.platform === 'win32' && !wentDown ? { status: 'pending' } : null,
            notes: unresponsive?.kind === 'unresponsive' ? ['The window had stopped responding when the app ended.'] : [],
          }, { redact, fs, now });
          if (result.ok) { written.push({ id: result.id, kind: result.report.kind }); removeBlackbox(claimed, { fs }); }
          say(result, 'an earlier run of the app that ended without quitting');
        }
        pruneCrashReports(dataHome, { fs, now: at });
      } catch (error) {
        log(`the sweep of earlier runs failed: ${error?.message || error}`);
      }
      return written;
    },
    /** The app is quitting, or installing an update, and stops the server: what ends in this moment was asked to. */
    expectEnd(reason = 'app-quit') {
      try { box?.stopping(reason); } catch {}
      return markSessionEnd(paths.blackbox, { fs, now: now(), reason });
    },
    /** The system says the session ends (Windows: shutdown, restart, sign-out): no process gets to say goodbye. */
    sessionEnding() {
      markSessionEnd(paths.blackbox, { fs, now: now(), reason: 'session-end' });
      try { box?.end({ clean: true, reason: 'session-end' }); } catch {}
    },
    /** The app quits as asked: its box is no crash to anyone. */
    quit() { try { box?.discard(); } catch {} },
    /** What Windows recorded, added to a report late (main.mjs has no lookup of its own: the supervisor's next start does it). */
    amend(id, patch) { return amendCrashReport(dataHome, id, patch, { redact, fs, now }); },
  };
}

/**
 * Where the crash report of the server's end is, for the stopped page: { id, file, dir } of the report the
 * supervisor's record names (`error.reportId`, lib/start-launcher.js), or null when it names none or the file is gone.
 */
export function reportOfStoppedServer(dataHome, record, { fs = nodeFs } = {}) {
  const id = record?.error?.reportId;
  if (!isCrashReportId(id)) return null;
  const files = crashReportFiles(dataHome, id);
  try { if (!fs.existsSync(files.json)) return null; } catch { return null; }
  return { id, file: files.text, dir: crashPaths(dataHome).dir };
}

/** A report's own text, read from the disk (the server is down): for the clipboard. null when it cannot be read. */
export function crashReportText(dataHome, id, { fs = nodeFs } = {}) {
  return readCrashReport(dataHome, id, { fs })?.text || null;
}
