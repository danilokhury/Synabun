// ── Discover: a picture fetched the first time it is asked for ──
// The remote catalog of a signed-in Codex names some 34,000 pictures by address. A refresh fetches none of them.
// A picture is fetched when a page first asks the local art route for it (a card that came into view, the hero, a
// detail's gallery): from the address kept with the item, through the one bounded GET of the Codex art hosts
// (lib/skills/discover-transport.js codexArtFetch), checked by its bytes like every picture
// (lib/skills/discover-art.js), kept in the local cache under the hash of its address, and served from that cache
// from then on. The address itself never leaves the server.
//
// A page of cards asks for dozens at once, and a catalog is long. So:
//   - a few fetches at a time, fewer per host, and a pace per host (a pause between two starts);
//   - a line that is only so long: past it the route answers at once that it has no picture (the page draws the
//     item's tile), and the next page view asks again;
//   - a picture that failed is not asked again for a while: minutes after a host that did not answer, hours after
//     an answer that will not change (not found, refused, not a picture, too large);
//   - a host that fails again and again is left alone for a minute, and what waits for it is answered at once;
//   - the route waits only so long for a fetch: after that it answers that it has no picture, and the fetch goes
//     on for the next view.

import { createHash } from 'node:crypto';

export const LAZY_ART_LIMITS = Object.freeze({
  concurrency: 6,                  // fetches at a time
  perHost: 4,                      // of them, to one host
  paceMs: 25,                      // between two starts to one host (forty a second at the very most)
  queue: 240,                      // pictures waiting for a fetch
  waitMs: 8_000,                   // how long a request waits for its picture
  fetchTimeoutMs: 8_000,           // one fetch
  retryMs: 5 * 60 * 1000,          // after a host that did not answer, or said "later"
  refusedMs: 6 * 60 * 60 * 1000,   // after an answer that will not change
  negatives: 5_000,                // how many failures are remembered
  hostFailures: 8,                 // failures in a row before a host is left alone
  hostPauseMs: 60_000,
  freshMs: 30 * 24 * 60 * 60 * 1000,   // a kept picture is fetched again after this
  hostsListed: 10,
});

export const addressKey = (url) => createHash('sha256').update(String(url)).digest('hex');
const hostOf = (url) => { try { return new URL(url).hostname.slice(0, 80); } catch { return '?'; } };

/**
 * @param {object} o
 * @param {object} o.art the art cache (createArtCache): getRemote / putRemote
 * @param {(url: string, o: { maxBytes: number, timeoutMs: number }) => Promise<{ bytes: Buffer|null }>} o.transport
 * @param {(use: string) => number} o.maxBytes the byte limit of a kind of picture
 * @param {() => boolean} [o.allowed] asked before every fetch: false stops it (the source was switched off)
 * @param {() => number} [o.now] the clock of what is remembered (how old a kept picture is, when a failure may be asked again)
 * @param {() => number} [o.tick] the clock of the pace between two fetches (a steady one: never the calendar's)
 */
export function createLazyArt({ art, transport, maxBytes, allowed = () => true, now = Date.now, tick = () => performance.now(), limits = {}, setTimer = setTimeout }) {
  const L = { ...LAZY_ART_LIMITS, ...limits };
  const inflight = new Map();   // key.use → the fetch under way
  const negative = new Map();   // key.use → { until, reason }
  const hosts = new Map();      // host → { active, lastStart, failures, pausedUntil, fetched, failed }
  const queue = [];
  let active = 0;
  let pumpTimer = null;
  const totals = { asked: 0, cached: 0, fetched: 0, failed: 0, busy: 0, remembered: 0 };
  const sizes = new Map();      // key.use → { width, height } of a picture that was served (a gallery keeps its place)
  const noteSize = (id, got) => { if (got?.width && got?.height) { if (sizes.size >= 4000) sizes.delete(sizes.keys().next().value); sizes.set(id, { width: got.width, height: got.height }); } return got; };

  const hostRow = (host) => { let h = hosts.get(host); if (!h) { h = { active: 0, lastStart: -Infinity, failures: 0, pausedUntil: 0, fetched: 0, failed: 0 }; hosts.set(host, h); } return h; };

  function remember(id, reason, ms) {
    if (negative.size >= L.negatives) { let drop = Math.ceil(L.negatives / 10); for (const key of negative.keys()) { negative.delete(key); if (--drop <= 0) break; } }
    negative.set(id, { until: now() + ms, reason });
  }

  async function fetchOne(job) {
    const h = hostRow(job.host);
    try {
      if (!allowed()) return null;
      const got = await transport(job.url, { maxBytes: maxBytes(job.use), timeoutMs: L.fetchTimeoutMs });
      if (!got?.bytes) { h.failed++; totals.failed++; remember(job.id, 'empty', L.retryMs); return null; }
      const put = art.putRemote(job.key, got.bytes, job.use);
      if (!put.ok) { h.failed++; totals.failed++; remember(job.id, 'content', L.refusedMs); return null; }
      h.failures = 0; h.fetched++; totals.fetched++;
      return noteSize(job.id, { bytes: got.bytes, type: put.type, width: put.width, height: put.height });
    } catch (err) {
      h.failed++; totals.failed++;
      const status = Number.isInteger(err?.upstreamStatus) ? err.upstreamStatus : null;
      const final = err?.code === 'source_limit' || err?.code === 'invalid_source_address' || (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429);
      remember(job.id, final ? 'refused' : 'unreachable', final ? L.refusedMs : L.retryMs);
      // A host that does not answer (no status at all), again and again: left alone for a while.
      if (status === null && !final) { if (++h.failures >= L.hostFailures) { h.pausedUntil = now() + L.hostPauseMs; h.failures = 0; } } else h.failures = 0;
      return null;
    }
  }

  function pump() {
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
    let wake = Infinity;
    for (let at = 0; at < queue.length && active < L.concurrency;) {
      const job = queue[at];
      const h = hostRow(job.host);
      const t = tick();
      if (h.pausedUntil > now()) { queue.splice(at, 1); totals.failed++; job.done(null); continue; }
      if (h.active >= L.perHost) { at++; continue; }
      const ready = h.lastStart + L.paceMs;
      if (ready > t) { wake = Math.min(wake, ready - t); at++; continue; }
      queue.splice(at, 1);
      h.active++; h.lastStart = t; active++;
      fetchOne(job).then((value) => value, () => null).then((value) => { h.active--; active--; job.done(value); pump(); });
    }
    if (queue.length && wake !== Infinity) { pumpTimer = setTimer(pump, Math.max(1, wake)); pumpTimer.unref?.(); }
  }

  /** The picture of one address, from the cache or fetched now; null when it cannot be had (for now). */
  function one(url, use) {
    const key = addressKey(url);
    const id = `${key}.${use}`;
    const kept = art.getRemote(key, use, { maxAgeMs: L.freshMs, now: now() });
    if (kept) { totals.cached++; return Promise.resolve(noteSize(id, kept)); }
    // An older copy is still a picture: it is what a failed fetch falls back on.
    const stale = () => art.getRemote(key, use, { maxAgeMs: Infinity, now: now() });
    const no = negative.get(id);
    if (no) { if (no.until > now()) { totals.remembered++; return Promise.resolve(stale()); } negative.delete(id); }
    if (inflight.has(id)) return inflight.get(id);
    if (queue.length >= L.queue) { totals.busy++; return Promise.resolve(stale()); }
    const promise = new Promise((done) => { queue.push({ id, key, url, use, host: hostOf(url), done }); })
      .then((value) => value || stale())
      .finally(() => { if (inflight.get(id) === promise) inflight.delete(id); });
    inflight.set(id, promise);
    pump();
    return promise;
  }

  /**
   * The first of `urls` that gives a picture, within the time a request waits.
   * @param {string[]} urls where the picture may be, in the order they are tried
   * @param {'icon'|'screenshot'} use
   * @returns {Promise<{ bytes: Buffer, type: string, width: number|null, height: number|null }|null>}
   */
  function picture(urls, use) {
    totals.asked++;
    const list = (Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string' && u).slice(0, 4);
    if (!list.length) return Promise.resolve(null);
    // A picture one of the addresses gave before is the picture: an earlier address that gives none is not asked again for it.
    for (const url of list) { const key = addressKey(url); const kept = art.getRemote(key, use, { maxAgeMs: L.freshMs, now: now() }); if (kept) { totals.cached++; return Promise.resolve(noteSize(`${key}.${use}`, kept)); } }
    const found = (async () => { for (const url of list) { const got = await one(url, use); if (got) return got; } return null; })();
    let timer;
    const late = new Promise((done) => { timer = setTimer(() => done(null), L.waitMs); timer.unref?.(); });
    return Promise.race([found, late]).finally(() => clearTimeout(timer));
  }

  /** What was fetched and what failed since the server started, for the source's row. */
  function stats() {
    const rows = [...hosts.entries()].filter(([, h]) => h.fetched || h.failed).map(([host, h]) => ({ host, fetched: h.fetched, failed: h.failed, ...(h.pausedUntil > now() ? { paused: true } : {}) }))
      .sort((a, b) => b.failed - a.failed || b.fetched - a.fetched || a.host.localeCompare(b.host)).slice(0, L.hostsListed);
    return { ...totals, waiting: queue.length, hosts: rows };
  }

  /** The size of a picture that was served since the server started, or null. */
  const sizeOf = (url, use) => (typeof url === 'string' && url ? sizes.get(`${addressKey(url)}.${use}`) || null : null);

  return { picture, stats, sizeOf, forget: () => negative.clear(), limits: L };
}
