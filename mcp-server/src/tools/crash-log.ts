/**
 * crash_log: SynaBun's own crash reports, read-only, for any agent session of the user's.
 *
 * Every abnormal end of a SynaBun process (the server, its supervisor, the MCP server, the desktop app and its page
 * and graphics processes) leaves a report in DATA_HOME/data/crash-reports (lib/crash-reports.js at the package root,
 * docs/crash-logs.md). This tool lists them, shows one as it is written, and gives the evidence a diagnosis needs,
 * sized for a model's context:
 *
 *   list       the reports, newest first, and how often each crash (signature) happened
 *   read       one report's own text (the latest unless an id is given), in pages
 *   evidence   one part of a report within a budget: the log's last lines, what Windows recorded, the last activity,
 *              memory over time, the loaded modules, or the earlier crashes with the same signature
 *
 * It reads the files itself, so it answers while the Neural Interface is down (a stdio session after a crash), and
 * it has no action that removes anything: only the owner deletes or clears reports, in SynaBun's own page. A report
 * is redacted when it is written; nothing here adds to it. Always on (services/tool-catalog.ts ALWAYS_ON_TOOLS).
 */

import { z } from 'zod/v3';
import { text } from './response.js';
import { getDataHome } from '../../../lib/paths.js';
import {
  CRASH_KINDS, CRASH_REPORT_PRIVACY_NOTE, crashPaths, formatBytes, formatDuration, groupCrashReports, isCrashReportId, listCrashReports, readCrashReport,
  type CrashReport, type CrashReportSummary,
} from '../../../lib/crash-reports.js';

export const CRASH_LOG_ACTIONS = ['list', 'read', 'evidence'] as const;
export const CRASH_LOG_EVIDENCE = ['overview', 'log', 'windows', 'activity', 'memory', 'modules', 'similar'] as const;

export const crashLogSchema = {
  action: z.enum(CRASH_LOG_ACTIONS).describe(
    'list = the crash reports, newest first, grouped by signature (the same crash N times). read = one report\'s full text as it is written on disk (the latest unless id is given), paged with offset. evidence = one part of a report within a token budget (see part).'
  ),
  id: z.string().max(64).optional().describe('A report id from action "list". Omit it for the latest report.'),
  part: z.enum(CRASH_LOG_EVIDENCE).optional().describe(
    'For evidence: overview (default: how it ended, recovery, the error or the Windows events, memory at the end, the last log lines, earlier same crashes) · log (the last lines of the process\'s log) · windows (Application Error / Windows Error Reporting: faulting module, offset, fail-fast code, report folder) · activity (last events, requests by route pattern, child processes, what was open) · memory (memory over time, event-loop delay, stalls) · modules (DLLs / shared objects loaded from outside the runtime and the system) · similar (earlier reports with the same signature).'
  ),
  offset: z.coerce.number().int().min(0).optional().describe('For read: the character offset to continue from (the previous answer names it).'),
  limit: z.coerce.number().int().min(1).max(40).optional().describe('For list: how many reports (default 15).'),
  token_budget: z.coerce.number().int().min(300).max(16000).optional().describe('Estimated output tokens: default 6000 for read, 2500 for evidence, 1500 for list.'),
};

export const crashLogDescription =
  'SynaBun\'s crash log: the reports SynaBun writes when one of its own processes crashes, hangs, is killed or ends unexpectedly (the server, its supervisor, the MCP server, the desktop app). Use it whenever the user asks to see the crash log or a crash report, says SynaBun crashed, closed, froze, restarted by itself or "the server stopped", or asks why or to debug it. Call action "read" (no id = the latest) and SHOW the report\'s real text, then diagnose from it: the signature and how often it happened (action "list"), the likely cause, what to try, and what to send to the SynaBun developer; action "evidence" gives the log lines, the Windows event details, memory over time, the loaded modules and earlier crashes with the same signature. Read-only: it cannot delete or clear reports (the owner does that in Settings → App). Reports hold no secrets, prompts, messages or file contents. This is about SynaBun itself, not about crashes of the user\'s own project.';

type Args = { action: (typeof CRASH_LOG_ACTIONS)[number]; id?: string; part?: (typeof CRASH_LOG_EVIDENCE)[number]; offset?: number; limit?: number; token_budget?: number };

const utc = (at: number | null | undefined) => (typeof at === 'number' && Number.isFinite(at) ? new Date(at).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC') : 'unknown');
const estimateTokens = (value: string) => Math.ceil(Buffer.byteLength(value, 'utf8') / 3);

/** `lines` joined, as many as fit the budget; `fromEnd` keeps the last ones (a log's end is what matters). */
function fit(lines: string[], budget: number, { fromEnd = false }: { fromEnd?: boolean } = {}): { text: string; left: number } {
  const kept: string[] = [];
  let used = 0;
  const source = fromEnd ? [...lines].reverse() : lines;
  for (const line of source) {
    const cost = estimateTokens(line) + 1;
    if (used + cost > budget) break;
    kept.push(line);
    used += cost;
  }
  const left = lines.length - kept.length;
  const ordered = fromEnd ? kept.reverse() : kept;
  const note = left > 0 ? `[${left} more ${left === 1 ? 'line' : 'lines'} not shown: ask again with a larger token_budget]` : '';
  return { text: (fromEnd ? [note, ...ordered] : [...ordered, note]).filter(Boolean).join('\n'), left };
}

function summaryLine(item: CrashReportSummary, index: number): string {
  const up = typeof item.uptimeMs === 'number' ? `, up ${formatDuration(item.uptimeMs)}` : '';
  const recovery = item.recovery ? ` → ${item.recovery}` : '';
  const info = item.severity === 'info' ? ' [not a fault of SynaBun]' : '';
  const times = item.occurrences > 1 ? ` ×${item.occurrences}` : '';
  return `${index + 1}. ${item.id}  ${utc(item.at)}  ${item.role}  ${item.kind}${item.exit ? ` (${item.exit})` : ''}${up}${recovery}${times}  sig ${item.signature}${item.module ? ` [${item.module}]` : ''}${info}`;
}

function listReports(dataHome: string, args: Args): string {
  const all = listCrashReports(dataHome);
  const dir = crashPaths(dataHome).dir;
  if (!all.length) {
    return `No crash reports. SynaBun writes one whenever one of its processes ends unexpectedly; none is on record in ${dir}.\nIf SynaBun just stopped and nothing is here, the end may not have been seen yet: an end nobody saw is reported at the next start of SynaBun.`;
  }
  const groups = groupCrashReports(all);
  const lines = [`Crash reports: ${all.length}, newest first. Folder: ${dir}`, '', 'The same crash, by signature:'];
  for (const group of groups) {
    lines.push(`- ${group.signature} ×${group.count}  ${group.text}${group.modules.length ? ` [${group.modules.join(', ')}]` : ''}  first ${utc(group.firstAt)}, last ${utc(group.lastAt)}${group.severity === 'info' ? '  [not a fault of SynaBun]' : ''}`);
  }
  lines.push('', 'Reports:');
  const shown = all.slice(0, args.limit ?? 15);
  shown.forEach((item, index) => lines.push(summaryLine(item, index)));
  if (shown.length < all.length) lines.push(`(${all.length - shown.length} older not shown: raise limit)`);
  lines.push('', 'Next: action "read" shows a report\'s full text (no id = the latest); action "evidence" gives one part of it within a budget.');
  return fit(lines, args.token_budget ?? 1500).text;
}

function resolve(dataHome: string, id: string | undefined) {
  if (id !== undefined && id !== '' && id !== 'latest' && !isCrashReportId(id)) return { error: `"${id}" is not a report id. Call action "list" for the ids, or leave id out for the latest report.` };
  const found = readCrashReport(dataHome, id || 'latest');
  if (!found) {
    return { error: id && id !== 'latest'
      ? `There is no crash report ${id}. Call action "list" for the reports on record.`
      : `No crash reports are on record in ${crashPaths(dataHome).dir}. An end nobody saw is reported at the next start of SynaBun.` };
  }
  return { found };
}

/** The reports with the same signature as `report`, itself left out, newest first. */
function sameSignature(dataHome: string, report: CrashReport): CrashReportSummary[] {
  const key = report.signature?.key;
  return key ? listCrashReports(dataHome).filter((item) => item.signature === key && item.id !== report.id) : [];
}

function readReport(dataHome: string, args: Args): string {
  const { found, error } = resolve(dataHome, args.id);
  if (!found) return error!;
  const all = listCrashReports(dataHome);
  const position = all.findIndex((item) => item.id === found.report.id);
  const same = sameSignature(dataHome, found.report);
  const body = found.text;
  const offset = Math.min(args.offset ?? 0, body.length);
  const header = offset === 0 ? [
    `Crash report ${found.report.id}${position >= 0 ? ` (${position + 1} of ${all.length}, newest first)` : ''}`,
    `File: ${found.files.text}`,
    same.length
      ? `Same signature (${found.report.signature?.key}): ${same.length} other ${same.length === 1 ? 'report' : 'reports'}, ${utc(Math.min(...same.map((item) => item.at)))} to ${utc(Math.max(...same.map((item) => item.at)))}. Action "evidence" part "similar" lists them.`
      : `Same signature (${found.report.signature?.key}): no other report.`,
    'Show the report below to the user as it is, then explain it. It is redacted when written: nothing in it is a secret.',
    '',
  ].join('\n') : '';
  // A page ends at a line: a report cut in the middle of a line reads as damaged.
  const budgetChars = Math.max(600, ((args.token_budget ?? 6000) - estimateTokens(header)) * 3);
  let end = Math.min(body.length, offset + budgetChars);
  if (end < body.length) {
    const lineEnd = body.lastIndexOf('\n', end);
    if (lineEnd > offset) end = lineEnd + 1;
  }
  const page = body.slice(offset, end);
  const more = end < body.length
    ? `\n[Report continues: ${body.length - end} more characters. Call crash_log action "read"${args.id ? ` id "${found.report.id}"` : ''} with offset ${end}.]`
    : `\n[End of report ${found.report.id}.]`;
  return `${header}${page}${more}`;
}

function windowsEvidence(report: CrashReport): string[] {
  const windows = report.windows;
  if (report.system?.platform !== 'win32') return ['This crash was not on Windows: there is no Windows event log to read.'];
  if (!windows) return ['No Windows event lookup was made for this report (it is made for a native crash and for an end nobody saw).'];
  const lines: string[] = [];
  const crash = windows.applicationError;
  if (crash) {
    lines.push(`Application Error (event 1000) at ${utc(crash.time)}:`);
    lines.push(`  faulting application: ${crash.app} ${crash.appVersion || ''}`.trimEnd());
    lines.push(`  faulting module: ${crash.module} ${crash.moduleVersion || ''}`.trimEnd());
    lines.push(`  exception code: 0x${crash.exceptionCode}, offset 0x${String(crash.offset || '').replace(/^0x/i, '')}`);
    if (crash.modulePath) lines.push(`  module path: ${crash.modulePath}`);
    if (crash.appPath) lines.push(`  application path: ${crash.appPath}`);
    const module = String(crash.module || '').toLowerCase();
    // What the module's name says about where to look, without claiming a cause.
    if (/^(?:node|synabun|electron)[\w.-]*\.exe$/.test(module)) lines.push('  → the fault is inside the runtime itself (Node.js / V8 / libuv, or the app\'s own executable). With fail-fast code 7 that is abort(): a fatal error of V8 (out of memory: see memory) or a failed native assertion (see the log\'s last lines).');
    else if (/^(?:ntdll|kernelbase|kernel32|ucrtbase|vcruntime\d*|msvcp\d*)\.dll$/.test(module)) lines.push('  → a system or C runtime library: the fault was raised there on behalf of the caller (abort(), heap corruption, an invalid argument). The module that called it is not named by Windows; the report folder\'s Report.wer lists the loaded modules.');
    else lines.push('  → a module that is neither the runtime nor the system\'s core: check it against part "modules" (an antivirus, a banking / security plugin or another injected DLL is a common cause of a crash inside a process it was loaded into).');
  }
  const wer = windows.wer;
  if (wer) {
    lines.push(`Windows Error Reporting (event 1001): bucket ${wer.bucket || '?'}`);
    if (Number.isInteger(wer.fastFail)) lines.push(`  fail-fast code: ${wer.fastFail}${wer.fastFailMeaning ? ` = ${wer.fastFailMeaning}` : ''}`);
    if (wer.folder) lines.push(`  report folder (Report.wer, on the user's computer): ${wer.folder}`);
  }
  if (!crash) {
    if (windows.status === 'pending') lines.push('Windows had not written its events when this report was made. The next start of SynaBun looks again and adds them to this report.');
    else if (windows.status === 'unavailable') lines.push('The Windows event log could not be read.');
    else lines.push('Windows recorded no Application Error (event 1000) for this process. That is what a kill from outside looks like (Task Manager, an installer, another program), or Windows Error Reporting is turned off.');
  }
  return lines;
}

function activityEvidence(report: CrashReport): string[] {
  const activity = report.activity;
  if (!activity) return ['This report has no black box: the process left no record of its last activity (it had none, or it could not be read).'];
  const end = report.process?.endedAt;
  const ago = (at: number) => (typeof end === 'number' && typeof at === 'number' ? `-${((end - at) / 1000).toFixed(1)}s` : '?');
  const lines: string[] = [];
  if (activity.lastSeenAt) lines.push(`Last sign of life: ${utc(activity.lastSeenAt)}${typeof end === 'number' ? ` (${formatDuration(Math.max(0, end - activity.lastSeenAt))} before the end)` : ''}`);
  if (activity.stalledMs) lines.push(`The main thread had not answered for ${formatDuration(activity.stalledMs)} when it ended${activity.stalledDuring ? ` (last activity: ${activity.stalledDuring})` : ''}.`);
  if (activity.lastActivity) lines.push(`Last named activity: ${activity.lastActivity}`);
  if (activity.state) lines.push(`Open when it ended: ${Object.entries(activity.state).map(([key, value]) => `${key}=${value}`).join(', ') || 'nothing counted'}`);
  const children = Array.isArray(activity.children) ? activity.children : [];
  if (children.length) lines.push('Child processes still running:', ...children.map((child: any) => `  pid ${child.pid}  ${child.cmd} ${child.flags || ''}`.trimEnd()));
  const events = Array.isArray(activity.events) ? activity.events : [];
  if (events.length) {
    lines.push(`Events (newest last, ${events.length}):`);
    for (const event of events) {
      const { at, kind, ...rest } = event;
      lines.push(`  ${ago(at)}  ${kind}  ${Object.entries(rest).map(([key, value]) => `${key}=${value}`).join(' ')}`.trimEnd());
    }
  }
  const requests = Array.isArray(activity.requests) ? activity.requests : [];
  if (requests.length) {
    lines.push(`Requests (newest last, ${requests.length}; route patterns, never URLs):`);
    for (const request of requests) lines.push(`  ${ago(request.at)}  ${request.method} ${request.route} → ${request.status} in ${request.ms} ms`);
  }
  return lines;
}

function memoryEvidence(report: CrashReport): string[] {
  const memory = report.memory;
  const lines: string[] = [];
  const row = (sample: any) => `rss ${formatBytes(sample.rss)}, heap ${formatBytes(sample.heapUsed)}${sample.heapTotal ? ` of ${formatBytes(sample.heapTotal)}` : ''}, external ${formatBytes(sample.external)}, array buffers ${formatBytes(sample.arrayBuffers)}`;
  if (!memory) lines.push('This report has no memory samples (no black box).');
  else {
    if (memory.last) lines.push(`At the end: ${row(memory.last)}`);
    if (memory.peak) lines.push(`Peak: ${row(memory.peak)} at ${utc(memory.peak.at)}`);
    if (memory.first) lines.push(`At start: ${row(memory.first)}`);
    if (typeof memory.rssGrowthPerMin === 'number') lines.push(`Trend: rss ${memory.rssGrowthPerMin >= 0 ? '+' : ''}${formatBytes(memory.rssGrowthPerMin)} per minute over the last ${formatDuration(memory.trendSpanMs)}`);
  }
  const system = report.system || {};
  if (system.totalMem) lines.push(`Computer: total ${formatBytes(system.totalMem)}, free ${formatBytes(system.freeMem)} when the report was written`);
  const heap = report.node?.heap;
  if (heap) lines.push(`V8 heap (Node's diagnostic report): used ${formatBytes(heap.usedMemory)}, committed ${formatBytes(heap.totalCommittedMemory)}, limit ${formatBytes(heap.heapSizeLimit)}`);
  const loop = report.eventLoop;
  if (loop?.last) lines.push(`Event-loop delay in the last sample: p50 ${loop.last.p50} ms, p99 ${loop.last.p99} ms, max ${loop.last.max} ms; worst recorded ${Math.round(loop.worstMs || 0)} ms`);
  for (const stall of loop?.stalls || []) lines.push(`Stall at ${utc(stall.at)}: ${formatDuration(stall.ms)}${stall.activity ? ` during ${stall.activity}` : ''}${stall.open ? ' (still stuck when it ended)' : ''}`);
  for (const point of memory?.series || []) lines.push(`  ${utc(point.at)}  rss ${formatBytes(point.rss)}  heap ${formatBytes(point.heapUsed)}  external ${formatBytes(point.external)}  array buffers ${formatBytes(point.arrayBuffers)}`);
  return lines;
}

function modulesEvidence(report: CrashReport): string[] {
  const modules = report.modules;
  if (!modules) return ['This report has no list of loaded modules (it is read a little after a process starts, by its black box).'];
  const lines = [`Modules (DLLs / shared objects) loaded into the process: ${modules.count ?? modules.list?.length ?? '?'}`];
  const foreign = Array.isArray(modules.foreign) ? modules.foreign : [];
  lines.push(foreign.length
    ? 'Loaded from outside the runtime and the operating system (what an antivirus, a security or banking plugin, an overlay or a driver\'s helper injects):'
    : 'None of them comes from outside the runtime and the operating system.');
  for (const path of foreign) lines.push(`  ${path}`);
  for (const change of modules.changes || []) {
    lines.push(`Changed at ${utc(change.at)}:`, ...(change.added || []).map((path: string) => `  + ${path}`), ...(change.removed || []).map((path: string) => `  - ${path}`));
  }
  if (Array.isArray(modules.list) && modules.list.length) lines.push('All of them:', ...modules.list.map((path: string) => `  ${path}`));
  return lines;
}

function similarEvidence(dataHome: string, report: CrashReport): string[] {
  const same = sameSignature(dataHome, report);
  if (!same.length) return [`No other report has the signature ${report.signature?.key} (${report.signature?.text}). This is the only time this crash is on record.`];
  const all = [...same, { ...listCrashReports(dataHome).find((item) => item.id === report.id)! }].filter(Boolean).sort((a, b) => b.at - a.at);
  const uptimes = all.map((item) => item.uptimeMs).filter((value): value is number => typeof value === 'number');
  const lines = [
    `Signature ${report.signature?.key}: ${report.signature?.text}`,
    `${all.length} reports with it, ${utc(all.at(-1)!.at)} to ${utc(all[0].at)}.`,
  ];
  if (uptimes.length) lines.push(`Uptime before it: shortest ${formatDuration(Math.min(...uptimes))}, longest ${formatDuration(Math.max(...uptimes))}.`);
  const versions = [...new Set(all.map((item) => item.version).filter(Boolean))];
  if (versions.length) lines.push(`SynaBun versions: ${versions.join(', ')}`);
  const modules = [...new Set(all.map((item) => item.module).filter(Boolean))];
  if (modules.length) lines.push(`Faulting modules Windows named: ${modules.join(', ')}`);
  all.forEach((item, index) => lines.push(`${summaryLine(item, index)}${item.id === report.id ? '  ← this report' : ''}`));
  return lines;
}

function logEvidence(report: CrashReport): string[] {
  const files = report.log?.files || [];
  if (!files.length) return ['This report holds no log lines (the process printed nothing its reporter could read).'];
  const lines: string[] = [];
  for (const file of files) lines.push(`── last lines of ${file.name} (${file.lines.length}) ──`, ...file.lines);
  return lines;
}

function overviewEvidence(dataHome: string, report: CrashReport): string[] {
  const lines = [`${report.title}`, `Kind: ${report.kind} (${CRASH_KINDS[report.kind]?.words || ''})${report.severity === 'info' ? ' — not a fault inside SynaBun' : ''}`];
  const exit = report.exit;
  if (exit) lines.push(`Exit: ${exit.signal ? `signal ${exit.signal}` : exit.code !== null && exit.code !== undefined ? `code ${exit.code}${exit.hex ? ` = ${exit.hex}` : ''}` : exit.reason || 'unknown'}${exit.name ? ` (${exit.name})` : ''}${exit.detail ? `: ${exit.detail}` : ''}`);
  if (report.recovery) lines.push(`Recovery: ${report.recovery.action}${report.recovery.crashesInWindow !== undefined ? `, crash ${report.recovery.crashesInWindow} of ${report.recovery.limit ?? '?'} allowed in ${report.recovery.windowSec ?? '?'} s` : ''}${report.recovery.detail ? `. ${report.recovery.detail}` : ''}`);
  if (report.error) lines.push(`Error: ${report.error.name}${report.error.code ? ` [${report.error.code}]` : ''}: ${report.error.message}`, ...(report.error.stack || []).slice(0, 8).map((frame: string) => `  ${frame}`));
  if (report.node?.message) lines.push(`Node.js diagnostic report: ${report.node.message}`);
  if (report.system?.platform === 'win32' || report.windows) lines.push('', 'Windows:', ...windowsEvidence(report).map((line) => `  ${line}`));
  const memory = memoryEvidence(report).filter((line) => !line.startsWith('  ')).slice(0, 8);
  if (memory.length) lines.push('', 'Memory and event loop:', ...memory.map((line) => `  ${line}`));
  const activity = report.activity;
  if (activity) lines.push('', `Activity: last sign of life ${utc(activity.lastSeenAt)}${activity.stalledMs ? `, main thread stuck for ${formatDuration(activity.stalledMs)}` : ''}${activity.state ? `; open: ${Object.entries(activity.state).map(([key, value]) => `${key}=${value}`).join(', ')}` : ''}`);
  const foreign = report.modules?.foreign || [];
  if (foreign.length) lines.push('', `Modules from outside the runtime and the system (${foreign.length}): ${foreign.slice(0, 8).join('; ')}${foreign.length > 8 ? '; …' : ''}`);
  const same = sameSignature(dataHome, report);
  lines.push('', same.length ? `The same crash (signature ${report.signature?.key}) is on record ${same.length} more ${same.length === 1 ? 'time' : 'times'}, since ${utc(Math.min(...same.map((item) => item.at)))}.` : `No other report has this signature (${report.signature?.key}).`);
  for (const note of report.notes || []) lines.push(`Note: ${note}`);
  const log = logEvidence(report);
  if (report.log?.files?.length) lines.push('', ...log.slice(-40));
  return lines;
}

function evidence(dataHome: string, args: Args): string {
  const { found, error } = resolve(dataHome, args.id);
  if (!found) return error!;
  const report = found.report;
  const part = args.part ?? 'overview';
  const budget = args.token_budget ?? 2500;
  const head = [`Crash report ${report.id} — evidence: ${part}`, `File: ${found.files.text}`, ''];
  const body = part === 'log' ? logEvidence(report)
    : part === 'windows' ? windowsEvidence(report)
      : part === 'activity' ? activityEvidence(report)
        : part === 'memory' ? memoryEvidence(report)
          : part === 'modules' ? modulesEvidence(report)
            : part === 'similar' ? similarEvidence(dataHome, report)
              : overviewEvidence(dataHome, report);
  const used = estimateTokens(head.join('\n'));
  // A log is read from its end: the last lines are the ones that say why.
  const fitted = fit(body, Math.max(200, budget - used - 40), { fromEnd: part === 'log' });
  const tail = part === 'overview'
    ? `\nOther parts: ${CRASH_LOG_EVIDENCE.filter((name) => name !== 'overview').join(', ')}. The full report: action "read".\n${CRASH_REPORT_PRIVACY_NOTE}`
    : '';
  return `${head.join('\n')}${fitted.text}${tail}`;
}

export async function handleCrashLog(args: Args, { dataHome = getDataHome() }: { dataHome?: string } = {}) {
  try {
    if (args.action === 'list') return text(listReports(dataHome, args));
    if (args.action === 'read') return text(readReport(dataHome, args));
    return text(evidence(dataHome, args));
  } catch (error) {
    return { content: [{ type: 'text' as const, text: `crash_log could not read the crash reports: ${(error as Error)?.message || error}` }], isError: true };
  }
}
