// Cheap gates for the background memory timers that share the Neural
// Interface event loop with terminal I/O.
//
// maintenanceStatus() (mcp-server) runs ~9 queries — GROUP BYs over every
// memory_jobs row, relation lists, retrieval and TypeSafe stats — and the 2 s
// maintenance and capture timers each called it just to read the paused flag,
// stalling the loop ~30-40 ms twice every 2 s. runMaintenanceBatch() also
// opened a BEGIN IMMEDIATE transaction on every tick, which waits synchronously
// (busy_timeout) whenever another process holds the write lock.
//
// These gates read one kv row and probe idx_memory_jobs_status_kind, so an idle
// tick costs microseconds and never takes the write lock. The probes mirror
// runMaintenanceBatch's own claim query: pending non-judge jobs under the retry
// limit, or a `running` claim older than 5 minutes (which the batch resets).

import { beginActivity, markActivity } from './loop-stall.js';
import { getDb } from '../../mcp-server/dist/services/sqlite.js';
import { maintenancePaused, runMaintenanceBatch } from '../../mcp-server/dist/services/memory-maintenance.js';

export { maintenancePaused };

const STALE_RUNNING_MS = 300_000;

export function maintenanceHasWork(d = getDb(), now = Date.now()) {
  if (d.prepare("SELECT 1 FROM memory_jobs WHERE status='pending' AND kind!='judge' AND attempts<3 LIMIT 1").get()) return true;
  const staleBefore = new Date(now - STALE_RUNNING_MS).toISOString();
  return !!d.prepare("SELECT 1 FROM memory_jobs WHERE status='running' AND updated_at<? LIMIT 1").get(staleBefore);
}

let maintenanceTimer = null;
let batchInFlight = false;

/**
 * Drop-in replacement for mcp-server's startMemoryMaintenance(): same batch,
 * same cadence, but a tick with nothing to do returns before touching the
 * expensive status queries or the write lock.
 */
export function startGatedMemoryMaintenance({ intervalMs = 2000, runBatch = runMaintenanceBatch } = {}) {
  if (maintenanceTimer) return;
  maintenanceTimer = setInterval(() => {
    if (batchInFlight) return;
    try {
      const d = getDb();
      if (maintenancePaused(d) || !maintenanceHasWork(d)) return;
    } catch {
      return;
    }
    // Marked only when a batch really runs. Marking every tick made this timer, which fires every 2 s whether or
    // not there is work, the `last:` of nearly every stall line: on 2026-11-29 a 71 s stall in the Codex panel's
    // stdout handler was reported under this name although no job row had changed.
    markActivity('timer:memory-maintenance');
    batchInFlight = true;
    const endActivity = beginActivity('memory:maintenance-batch');
    Promise.resolve()
      .then(() => runBatch())
      .catch((error) => console.error('[memory maintenance]', error?.message || error))
      .finally(() => { batchInFlight = false; endActivity(); });
  }, intervalMs);
  maintenanceTimer.unref?.();
}

export function stopGatedMemoryMaintenance() {
  if (maintenanceTimer) clearInterval(maintenanceTimer);
  maintenanceTimer = null;
}
