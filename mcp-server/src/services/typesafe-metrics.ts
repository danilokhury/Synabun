// Read-only settings queries shared by the HTTP worker and synchronous MCP callers.
// No application imports: the worker must never initialize, migrate or write the store.
import type { DatabaseSync } from 'node:sqlite';

export function readLogCount(d: DatabaseSync): number {
  return Number(d.prepare('SELECT count(*) AS n FROM typesafe_log').get()?.n ?? 0);
}

export interface LogWindowStats { calls: number; failures: number; avgMs: number; inputTokens: number }
export interface TypeSafeLogStats {
  at: string; oldest: string | null;
  surfaces: Record<string, { h24: LogWindowStats; d7: LogWindowStats }>;
  totals: { h24: LogWindowStats; d7: LogWindowStats };
}

export const STATS_TTL_MS = 10_000;
const emptyWindow = (): LogWindowStats => ({ calls: 0, failures: 0, avgMs: 0, inputTokens: 0 });

/**
 * Real-time judgments over the last 24 h and 7 days, read from the log rather
 * than from per-process counters, so they survive a restart and include every
 * process. Riders count toward their own surface; tokens count toward the lead,
 * which is the request that paid for them. Backfill and bench are excluded.
 */
export function readLogStats(open: () => DatabaseSync, now: number): TypeSafeLogStats {
  const h24 = new Date(now - 86_400_000).toISOString();
  const d7 = new Date(now - 7 * 86_400_000).toISOString();
  const value: TypeSafeLogStats = { at: new Date(now).toISOString(), oldest: null, surfaces: {}, totals: { h24: emptyWindow(), d7: emptyWindow() } };
  try {
    const d = open();
    value.oldest = (d.prepare('SELECT MIN(created_at) AS t FROM typesafe_log').get() as { t: string | null } | undefined)?.t ?? null;
    const perSurface = d.prepare(`SELECT s.value AS surface,
        SUM(l.created_at>=?) AS calls24, SUM(l.created_at>=? AND l.error IS NOT NULL) AS failures24,
        AVG(CASE WHEN l.created_at>=? AND l.error IS NULL AND l.cached=0 THEN l.latency_ms END) AS avg24,
        SUM(CASE WHEN l.created_at>=? AND s.value=l.surface THEN l.input_tokens ELSE 0 END) AS tokens24,
        COUNT(*) AS calls7, SUM(l.error IS NOT NULL) AS failures7,
        AVG(CASE WHEN l.error IS NULL AND l.cached=0 THEN l.latency_ms END) AS avg7,
        SUM(CASE WHEN s.value=l.surface THEN l.input_tokens ELSE 0 END) AS tokens7
      FROM typesafe_log l, json_each(COALESCE(l.surfaces, json_array(l.surface))) s
      WHERE l.created_at>=? AND l.origin NOT IN ('backfill','bench') GROUP BY s.value`).all(h24, h24, h24, h24, d7);
    for (const r of perSurface) {
      value.surfaces[String(r.surface)] = {
        h24: { calls: Number(r.calls24) || 0, failures: Number(r.failures24) || 0, avgMs: Math.round(Number(r.avg24) || 0), inputTokens: Number(r.tokens24) || 0 },
        d7: { calls: Number(r.calls7) || 0, failures: Number(r.failures7) || 0, avgMs: Math.round(Number(r.avg7) || 0), inputTokens: Number(r.tokens7) || 0 },
      };
    }
    const totals = d.prepare(`SELECT SUM(created_at>=?) AS calls24, SUM(created_at>=? AND error IS NOT NULL) AS failures24,
        AVG(CASE WHEN created_at>=? AND error IS NULL AND cached=0 THEN latency_ms END) AS avg24,
        SUM(CASE WHEN created_at>=? THEN input_tokens ELSE 0 END) AS tokens24,
        COUNT(*) AS calls7, SUM(error IS NOT NULL) AS failures7,
        AVG(CASE WHEN error IS NULL AND cached=0 THEN latency_ms END) AS avg7, SUM(input_tokens) AS tokens7
      FROM typesafe_log WHERE created_at>=? AND origin NOT IN ('backfill','bench')`).get(h24, h24, h24, h24, d7) as Record<string, unknown> | undefined;
    if (totals) {
      value.totals = {
        h24: { calls: Number(totals.calls24) || 0, failures: Number(totals.failures24) || 0, avgMs: Math.round(Number(totals.avg24) || 0), inputTokens: Number(totals.tokens24) || 0 },
        d7: { calls: Number(totals.calls7) || 0, failures: Number(totals.failures7) || 0, avgMs: Math.round(Number(totals.avg7) || 0), inputTokens: Number(totals.tokens7) || 0 },
      };
    }
  } catch { /* an unreadable log reads as empty */ }
  return value;
}

export interface BackfillJobCounts { pending: number; running: number; complete: number; failed: number }
export function jobCounts(d: DatabaseSync): BackfillJobCounts {
  const counts: BackfillJobCounts = { pending: 0, running: 0, complete: 0, failed: 0 };
  for (const row of d.prepare("SELECT status,count(*) AS n FROM memory_jobs WHERE kind='judge' GROUP BY status").all()) {
    const status = String(row.status) as keyof BackfillJobCounts;
    if (status in counts) counts[status] = Number(row.n);
  }
  return counts;
}

/** One row per live memory, including those without metadata (memory_id is the primary key). */
export function readJudgedCoverage(d: DatabaseSync): { judged: number; total: number } {
  const row = d.prepare(`SELECT count(md.judged_at) AS judged, count(*) AS total
    FROM memories m LEFT JOIN memory_metadata md ON md.memory_id=m.id
    WHERE m.trashed_at IS NULL`).get()!;
  return { judged: Number(row.judged), total: Number(row.total) };
}
