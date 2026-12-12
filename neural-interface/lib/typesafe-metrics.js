// Heavy settings reads have their own short-lived read-only connections. A cold
// JSON aggregate can outlast the retrieval reader's deadline: don't queue recall
// behind it or retry it synchronously on the HTTP thread.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { jobCounts, readJudgedCoverage, readLogCount, readLogStats, STATS_TTL_MS } from '../../mcp-server/dist/services/typesafe-metrics.js';
import { runOnWorker } from './skills/worker-run.js';

function query(db, { kind, withStats, coverage }) {
  if (kind === 'coverage') return readJudgedCoverage(db);
  if (kind === 'backfill') return { coverage: coverage ?? readJudgedCoverage(db), jobs: jobCounts(db) };
  const logCount = readLogCount(db);
  if (kind === 'count') return logCount;
  const active = Number(db.prepare("SELECT count(*) AS n FROM memory_relations WHERE kind='supersedes' AND automatic=1 AND active=1").get().n);
  return { logCount, active, logStats: withStats ? readLogStats(() => db, Date.now()) : null };
}

if (parentPort && workerData?.typeSafeMetrics) {
  const task = workerData.typeSafeMetrics;
  const db = new DatabaseSync(task.path, { readOnly: true });
  let result;
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN');
    result = query(db, task);
  } finally { db.close(); }
  parentPort.postMessage({ t: 'done', result });
}

async function read(db, task) {
  // The open handle is authoritative even during a path change. Only a private
  // in-memory database has to be read on the connection that created it.
  const path = typeof db.location === 'function' ? db.location() : db.prepare('PRAGMA database_list').get().file;
  if (!path) return query(db, task);
  const { result } = await runOnWorker(new URL(import.meta.url), { typeSafeMetrics: { path, ...task } }, { timeoutMs: 90_000, heapMb: 128 });
  if (db.isOpen === false) throw new Error('The memory store changed while reading settings.');
  return result;
}

export function createTypeSafeMetrics(run = read, now = Date.now) {
  // A reopen (even of the same file) starts with a clean cache. Only the log
  // windows have a TTL. Counts and coverage are fresh after each batch.
  const stores = new WeakMap();
  function stateFor(db) {
    if (!stores.has(db)) stores.set(db, {});
    return stores.get(db);
  }
  function share(db, key, start) {
    const state = stateFor(db);
    if (state[key]) return state[key];
    const work = start().finally(() => { if (state[key] === work) delete state[key]; });
    state[key] = work;
    return work;
  }
  function backfill(db, coverage) {
    return share(db, 'backfill', () => run(db, { kind: 'backfill', coverage }));
  }
  function activity(db) {
    return share(db, 'activity', async () => {
      const state = stateFor(db);
      const cached = state.stats && now() - state.stats.at < STATS_TTL_MS ? state.stats.value : null;
      const result = await run(db, { kind: 'activity', withStats: !cached });
      if (result.logStats) state.stats = { value: result.logStats, at: now() };
      return { ...result, logStats: result.logStats ?? cached };
    });
  }
  return {
    backfill,
    coverage(db) {
      const current = stateFor(db).backfill;
      return current ? current.then(r => r.coverage) : share(db, 'coverage', () => run(db, { kind: 'coverage' }));
    },
    afterChange(db, coverage) {
      // No request starting after a control operation should join a pre-change job count.
      const state = stateFor(db);
      delete state.config;
      delete state.backfill;
      return backfill(db, coverage);
    },
    count: db => share(db, 'count', () => run(db, { kind: 'count' })),
    config(db) {
      return share(db, 'config', async () => {
        const [counts, totals] = await Promise.all([backfill(db), activity(db)]);
        return { counts, ...totals };
      });
    },
  };
}
