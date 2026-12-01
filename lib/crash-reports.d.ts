export interface CrashReportSummary {
  id: string;
  at: number;
  role: string;
  kind: string;
  severity: string;
  title: string;
  exit: string;
  signature: string;
  signatureText: string;
  module: string;
  recovery: string;
  uptimeMs: number | null;
  version: string;
  occurrences: number;
}

export interface CrashReportGroup {
  signature: string;
  text: string;
  kind: string;
  role: string;
  severity: string;
  count: number;
  firstAt: number;
  lastAt: number;
  ids: string[];
  modules: string[];
}

/** The report as it is stored: see lib/crash-reports.js buildCrashReport. */
export type CrashReport = Record<string, any>;

export const CRASH_REPORT_VERSION: number;
export const CRASH_REPORTS_FOLDER: string;
export const CRASH_ROLES: readonly string[];
export const CRASH_KINDS: Readonly<Record<string, { severity: string; words: string }>>;
export const CRASH_REPORT_PRIVACY_NOTE: string;
export function isCrashReportId(id: unknown): id is string;
export function crashPaths(dataHome: string): { dir: string; blackbox: string; nodeReports: string; dumps: string; fallback: string };
export function crashReportFiles(dataHome: string, id: string): { json: string; text: string };
export function crashReportIds(dataHome: string, options?: object): string[];
export function listCrashReports(dataHome: string, options?: { limit?: number }): CrashReportSummary[];
export function groupCrashReports(summaries: CrashReportSummary[]): CrashReportGroup[];
export function readCrashReport(dataHome: string, id?: string | null, options?: object): { report: CrashReport; text: string; files: { json: string; text: string } } | null;
export function summarizeCrashReport(report: CrashReport): CrashReportSummary;
export function renderCrashReportText(report: CrashReport): string;
export function formatDuration(ms: number): string;
export function formatBytes(bytes: number): string;
export function describeError(error: unknown, origin?: string): Record<string, any> | null;
export function recordCrash(dataHome: string, incident: Record<string, any>, options: { redact: (text: string) => string; [key: string]: any }): { ok: boolean; id?: string; report?: CrashReport; jsonPath?: string; textPath?: string | null; created?: boolean; fallback?: boolean; error?: string };
