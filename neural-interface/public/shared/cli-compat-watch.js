// ═══════════════════════════════════════════
// SynaBun Neural Interface — a CLI that stopped working with SynaBun after an update: asking the server
// ═══════════════════════════════════════════
//
// One reader of GET /api/cli/compat for the whole page (lib/cli-compat/, docs/cli-update-resilience.md). It asks
// when the first place that shows the answer starts, every time the server says a check ended
// (`assistant:cli-compat-changed`, ui-sync.js) and every time the sync socket connects (a restarted server may
// know something else). The three places that show it (ui-cli-compat-notice.js, the rows of Settings in
// ui-cli-compat.js, the Assistant's banner) are told through watchCliCompat. Never asked by an invite guest:
// /api/cli is the owner's. An older server answers 404: then there is nothing to show (`supported: false`).

import { on } from './state.js';
import { isGuest } from './ui-sync.js';
import { readCliCompat } from './cli-compat-view.js';

const URL = '/api/cli/compat';
const WRITE = Object.freeze({ 'Content-Type': 'application/json', 'X-SynaBun-UI': '1', Accept: 'application/json' });

const _watchers = new Set();
let _wired = false;
let _asking = null;
let _guest = false;
let _snapshot = { supported: null, statuses: [] };

const guestPage = () => _guest || isGuest();

function tell(snapshot) {
  _snapshot = snapshot;
  for (const watcher of [..._watchers]) { try { watcher(snapshot); } catch { /* one place's failure is its own */ } }
}

/** The last answer: `{ supported: true | false | null (not asked yet), statuses }`. */
export function cliCompatSnapshot() { return _snapshot; }

/** Ask the server now. Resolves with the snapshot; never rejects. */
export function refreshCliCompat() {
  if (guestPage()) { tell({ supported: false, statuses: [] }); return Promise.resolve(_snapshot); }
  if (_asking) return _asking;
  _asking = (async () => {
    try {
      const res = await fetch(URL, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) { tell({ supported: false, statuses: [] }); return _snapshot; }
      tell({ supported: true, statuses: readCliCompat(await res.json()) });
    } catch { /* the server is away: what was known stays */ }
    return _snapshot;
  })().finally(() => { _asking = null; });
  return _asking;
}

/**
 * The owner's "Check again" for one CLI. The server answers when the check has ended (a few seconds). Resolves with
 * the snapshot; rejects with the reason when the request itself failed.
 */
export async function recheckCliCompat(tool) {
  // The places that show it say "Checking…" at once.
  tell({ ..._snapshot, statuses: _snapshot.statuses.map((status) => (status.tool === tool ? { ...status, checking: true } : status)) });
  let res;
  try {
    res = await fetch(`${URL}/recheck/${encodeURIComponent(tool)}`, { method: 'POST', headers: WRITE, body: '{}' });
  } catch (error) {
    await refreshCliCompat();
    throw error;
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok || !body?.tools) {
    await refreshCliCompat();
    throw new Error(body?.error || body?.code || `HTTP ${res.status}`);
  }
  tell({ supported: true, statuses: readCliCompat(body) });
  return _snapshot;
}

function wire() {
  if (_wired) return;
  _wired = true;
  on('session:info', (info) => {
    _guest = !!info?.isGuest;
    if (_guest) tell({ supported: false, statuses: [] });
    else refreshCliCompat();
  });
  on('sync:assistant:cli-compat-changed', () => { if (!guestPage()) refreshCliCompat(); });
  refreshCliCompat();
}

/**
 * Be told of every answer, starting with the one that is known now (when one is). Returns the function that ends
 * the watch.
 */
export function watchCliCompat(watcher) {
  if (typeof watcher !== 'function') return () => {};
  _watchers.add(watcher);
  wire();
  if (_snapshot.supported !== null) { try { watcher(_snapshot); } catch { /* its own */ } }
  return () => { _watchers.delete(watcher); };
}
