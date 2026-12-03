// ── Discover: the Antigravity plugin marketplaces as a source ──
// What lib/skills/discover.js asks of this source (`antigravity-plugins`): a refresh of its two marketplace files,
// where each of its items stands for the owner (agy's own list), what one plugin holds (its archive, read when its
// page or its sheet is opened), the install sheet, and the install. The parts that read a marketplace file, an
// archive or agy's output are lib/skills/discover-antigravity.js; this file keeps what was read and decides when
// something is asked.
//
// What is asked of the network, all of it of www.gstatic.com through `transport` (antigravityFetch):
//   a refresh             the two marketplace files, and each logo they name that is not kept yet
//   a plugin's page       its archive, once, when the owner's own page opens it (so the page can say what it holds)
//   a plugin's sheet      its archive, when it is not kept yet
// An archive is compared with the SHA-256 the marketplace pins before a byte of it is kept or read; one that
// differs is dropped and the request is refused (`archive_hash_mismatch`).
//
// What is run: `agy plugin list --json` (what is installed), `agy plugin validate <folder> --json` (agy's own word
// on a staged folder, shown beside the scan) and, only on the owner's confirming call, `agy plugin install
// <folder>` of a folder SynaBun wrote from the checked archive. Never anything of a plugin.

import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { localRecord } from './local-store.js';
import { canonicalInside, replaceFileAtomic } from '../confined-fs.js';
import { ART_LIMITS } from './discover-art.js';
import { describeAntigravityMarketplace, sha256Of, ANTIGRAVITY_MARKETPLACES, ANTIGRAVITY_LIMITS, ANTIGRAVITY_SOURCE_ID } from './discover-antigravity.js';
import { runArchiveTask } from './discover-antigravity-task.js';

const CATALOG_SCHEMA = 2;
const INSTALLED_FRESH_MS = 60_000;
const INVENTORY_RETRY_MS = 10 * 60 * 1000;
const INVENTORY_PENDING = 4;
// What an archive was refused for: nothing of it is kept, and asking again gives the same answer.
const REFUSALS = Object.freeze(['archive_hash_mismatch', 'unsafe_source', 'plugin_manifest_invalid', 'source_limit', 'catalog_incomplete']);
const fail = (status, code, message, extra = {}) => { throw Object.assign(new Error(message), { status, code, ...extra }); };

/**
 * @param {object} o
 * @param {object} o.source the DISCOVER_SOURCES row
 * @param {string} o.dataDir DATA_HOME/data/skills @param {string} o.cacheDir DATA_HOME/cache/skills-discover
 * @param {object} o.art the art cache (createArtCache)
 * @param {Function} o.transport antigravityFetch, or a stand-in with its answer's shape
 * @param {object|null} o.cli createAntigravityCli(), or a stand-in: `{ runtime(), list(), validate(dir), install(dir) }`
 * @param {() => boolean} o.isEnabled whether the owner has the source on (asked before every request)
 * @param {() => object} o.catalogOf the source's stored catalog @param {(change: (catalog: object) => object) => void} o.updateCatalog
 * @param {(detail: object) => void} o.writeDetails
 * @param {(event: object) => void} o.announce @param {() => string[]} [o.shippedNames] the skills SynaBun ships
 */
export function createAntigravitySource({ source, dataDir, cacheDir, art, transport, cli = null, isEnabled, catalogOf, updateCatalog, writeDetails, announce, shippedNames = () => [], now = Date.now, runTask = runArchiveTask }) {
  const L = ANTIGRAVITY_LIMITS;
  const sourceId = source.id;
  const archivesDir = join(cacheDir, 'archives', 'antigravity');
  const stagingRoot = join(dataDir, 'discover-plugin-staging');
  const store = localRecord(dataDir, 'discover-antigravity', { installed: null, receipts: {}, inventory: {} }, 8 * 1024 * 1024);
  const examined = new Map();     // sha256 → what the archive holds (the last few looked at: a sheet and its install)
  const pending = new Map();      // itemId → the read under way
  const failed = new Map();       // itemId → { until, code }
  let record = null;
  let listing = null;
  const confirmations = new Map();
  let installs = Promise.resolve();

  // Folders a stopped install left behind are nobody's: agy copied what it took.
  rm(stagingRoot, { recursive: true, force: true }).catch(() => {});

  function load() {
    if (!record) {
      try { record = store.read(); } catch { record = null; }
      if (!record || typeof record !== 'object' || Array.isArray(record)) record = {};
      for (const key of ['receipts', 'inventory']) if (!record[key] || typeof record[key] !== 'object' || Array.isArray(record[key])) record[key] = {};
      if (!record.installed || typeof record.installed !== 'object' || typeof record.installed.plugins !== 'object') record.installed = null;
    }
    return record;
  }
  function save() { try { store.write(load()); } catch { /* kept in memory until the next change */ } }
  const tell = (event) => { try { announce({ type: 'discover.changed', sourceId, ...event }); } catch { /* nobody listens */ } };

  // ── agy ──

  /** Whether agy is on this computer: never a process, never a failure. */
  function runtime() {
    if (!cli || typeof cli.runtime !== 'function') return { id: 'antigravity', available: false, reason: 'not_wired' };
    try {
      const r = cli.runtime() || {};
      return { id: 'antigravity', available: r.available === true, ...(typeof r.version === 'string' && r.version ? { version: r.version.slice(0, 40) } : {}), ...(r.available === true ? {} : { reason: r.reason || 'not_found' }) };
    } catch { return { id: 'antigravity', available: false, reason: 'not_found' }; }
  }

  /** agy's own list, read now and kept: `{ changed, plugins }`, or null when it could not be had. */
  function refreshInstalled() {
    if (listing) return listing;
    if (!cli || typeof cli.list !== 'function' || !runtime().available) return Promise.resolve(null);
    listing = Promise.resolve().then(() => cli.list()).then((got) => {
      if (!got?.ok || !Array.isArray(got.plugins)) return null;
      const plugins = Object.create(null);
      for (const p of got.plugins) plugins[p.name] = { ...(p.disabledReason ? { disabledReason: p.disabledReason } : {}), ...(p.version ? { version: p.version } : {}), enabled: p.enabled === true, ...(p.path ? { path: p.path } : {}) };
      const state = load();
      const changed = JSON.stringify(state.installed?.plugins || {}) !== JSON.stringify(plugins);
      state.installed = { at: now(), plugins };
      // A receipt of a plugin agy no longer lists describes nothing.
      for (const name of Object.keys(state.receipts)) if (!plugins[name]) delete state.receipts[name];
      save();
      return { changed, plugins: got.plugins };
    }).catch(() => null).finally(() => { listing = null; });
    return listing;
  }

  /** The owner's page opened Discover: agy's list is read again when what is kept is over a minute old. */
  function touch() {
    if (!isEnabled() || listing || !runtime().available) return;
    if (now() - (load().installed?.at || 0) < INSTALLED_FRESH_MS) return;
    refreshInstalled().then((got) => { if (got?.changed) tell({}); });
  }

  /**
   * Where a plugin stands for the owner, from agy's list as last read. Out of date when the marketplace lists
   * another version than the one installed, or when SynaBun installed the version that is there from another
   * archive than the one the marketplace pins now.
   */
  function installStateOf(item) {
    const state = load();
    const have = state.installed?.plugins?.[item.name];
    if (!have || !Object.hasOwn(state.installed.plugins, item.name)) return { installState: 'none' };
    const receipt = Object.hasOwn(state.receipts, item.name) ? state.receipts[item.name] : null;
    const current = receipt && (!have.version || receipt.version === have.version) ? receipt : null;
    // The same name in the other marketplace: the one SynaBun installed is the one that is installed.
    if (current && current.itemId !== item.id) return { installState: 'none' };
    const behind = !!(item.version && have.version && item.version !== have.version) || !!(current && item.pin && current.sha256 !== item.pin.sha256);
    return {
      installState: behind ? 'update_available' : 'installed',
      install: { origin: current ? 'synabun' : 'external', ...(have.disabledReason ? { disabledReason: have.disabledReason } : {}), plugin: `${item.name}@${item.plugin?.marketplace || ''}`, enabled: have.enabled === true, ...(have.version ? { installedVersion: have.version } : {}), ...(have.path ? { path: have.path } : {}), ...(current ? { installedSha256: current.sha256 } : {}) },
    };
  }

  // ── A refresh ──

  async function refresh() {
    const before = catalogOf();
    updateCatalog((catalog) => ({ ...catalog, attemptedAt: now() }));
    try {
      const items = [];
      const detail = {};
      const markets = [];
      const refused = { logos: 0, archives: 0, entries: 0 };
      const hosts = new Map();
      for (const market of ANTIGRAVITY_MARKETPLACES) {
        if (!isEnabled()) fail(403, 'source_disabled', 'The owner must enable this source in Discover first.');
        const got = await transport(market.url, { maxBytes: L.marketplaceBytes, timeoutMs: L.marketplaceTimeoutMs, accept: 'application/json' });
        let doc = null;
        try { doc = JSON.parse(got?.bytes ? got.bytes.toString('utf-8') : ''); } catch { doc = null; }
        const described = describeAntigravityMarketplace(doc, market, source);
        for (const entry of described.entries) { items.push(entry.item); detail[entry.item.id] = entry.detail; }
        for (const key of Object.keys(refused)) refused[key] += described.refused[key];
        for (const [host, count] of Object.entries(described.refusedHosts)) hosts.set(host, (hosts.get(host) || 0) + count);
        markets.push({ key: market.key, name: market.name, official: market.official, plugins: described.entries.length, listed: described.listed, ...(described.declaredName && described.declaredName !== market.name ? { declaredName: described.declaredName } : {}) });
      }
      const old = new Map((Array.isArray(before.items) ? before.items : []).map((i) => [i.id, i]));
      const logos = await fetchLogos(items, old);
      // What left the catalog leaves the cache.
      const ids = new Set(items.map((i) => i.id));
      for (const id of old.keys()) if (!ids.has(id)) art.dropItem(id);
      if (!isEnabled()) fail(403, 'source_disabled', 'The owner must enable this source in Discover first.');
      writeDetails(detail);
      updateCatalog((catalog) => ({
        schema: CATALOG_SCHEMA, items, checkedAt: now(), error: null, attemptedAt: catalog.attemptedAt || now(),
        antigravity: { marketplaces: markets, refused, refusedHosts: [...hosts.entries()].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count).slice(0, 10), logos },
      }));
      pruneArchives(new Set(items.map((i) => i.pin?.sha256).filter(Boolean)));
      const state = load();
      for (const id of Object.keys(state.inventory)) if (!ids.has(id)) delete state.inventory[id];
      failed.clear();
      save();
      // What is installed, read from agy now (a refresh without agy is still a refresh).
      await refreshInstalled();
    } catch (err) {
      updateCatalog((catalog) => ({ ...catalog, error: typeof err?.code === 'string' && err.code ? err.code : 'source_unavailable' }));
      throw err;
    }
  }

  /**
   * The logos the marketplace files name, kept in the art cache at a refresh. A logo already kept from the same
   * address is not asked again (the address carries the file's own version), so a refresh after the first fetches
   * only what changed. A few at a time, within a time budget; what is left waits for the next refresh. A logo that
   * cannot be had or is not a picture is no failure: the item shows its tile.
   */
  async function fetchLogos(items, old) {
    const stats = { offered: 0, kept: 0, fetched: 0, refused: 0, failed: 0, waiting: 0 };
    const wanted = [];
    for (const item of items) {
      const was = old.get(item.id);
      if (!item.logoUrl) {
        // A picture read from the plugin's own archive stays while the archive is the same.
        if (was?.art?.icon?.from === 'archive' && was.pin?.sha256 === item.pin?.sha256 && art.getItem(item.id, 'icon')) item.art = was.art;
        else art.dropItem(item.id);
        continue;
      }
      stats.offered++;
      if (was?.art?.icon && was.logoUrl === item.logoUrl && art.getItem(item.id, 'icon')) { item.art = was.art; stats.kept++; continue; }
      if (wanted.length < L.logos) wanted.push(item); else stats.waiting++;
    }
    const deadline = Date.now() + L.logoBudgetMs;
    let next = 0;
    let unanswered = 0;
    const worker = async () => {
      while (next < wanted.length && unanswered < 8 && Date.now() < deadline && isEnabled()) {
        const item = wanted[next++];
        try {
          const got = await transport(item.logoUrl, { maxBytes: ART_LIMITS.iconBytes, timeoutMs: L.logoTimeoutMs, accept: 'image/svg+xml,image/png,image/webp,image/jpeg,image/gif' });
          const put = got?.bytes ? art.putItem(item.id, 'icon', got.bytes) : { ok: false };
          if (put.ok) { item.art = { icon: { type: put.type, ...(put.width ? { width: put.width, height: put.height } : {}), v: put.sha256.slice(0, 12) } }; stats.fetched++; unanswered = 0; }
          else { art.dropItem(item.id); stats.refused++; unanswered = 0; }
        } catch (err) {
          art.dropItem(item.id);
          stats.failed++;
          // A host that does not answer at all, again and again: the rest waits for the next refresh.
          if (Number.isInteger(err?.upstreamStatus)) unanswered = 0; else unanswered++;
        }
      }
    };
    await Promise.all(Array.from({ length: L.logoConcurrency }, worker));
    stats.waiting += wanted.length - next;
    for (const item of wanted.slice(next)) { const was = old.get(item.id); if (was?.art?.icon && art.getItem(item.id, 'icon')) item.art = was.art; }
    return stats;
  }

  // ── Archives ──

  const archivePath = (sha256) => join(archivesDir, `${sha256}.zip`);

  /** The archives kept: the newest few, within a size, and none the marketplace no longer pins. */
  function pruneArchives(pinned = null) {
    let names = [];
    try { names = readdirSync(archivesDir); } catch { return; }
    const rows = [];
    for (const name of names) {
      const sha = /^([a-f0-9]{64})\.zip$/.exec(name)?.[1];
      const path = join(archivesDir, name);
      if (!sha || (pinned && !pinned.has(sha))) { try { rmSync(path, { force: true }); } catch { /* next time */ } continue; }
      try { const st = statSync(path); rows.push({ path, at: st.mtimeMs, size: st.size }); } catch { /* gone */ }
    }
    rows.sort((a, b) => b.at - a.at);
    let bytes = 0;
    rows.forEach((row, n) => { bytes += row.size; if (n >= L.archivesKept || bytes > L.archivesKeptBytes) { try { rmSync(row.path, { force: true }); } catch { /* next time */ } } });
  }

  /** The archive a plugin is pinned to, kept on disk: the copy kept before, else downloaded and checked now. */
  async function archiveFor(item) {
    const path = archivePath(item.pin.sha256);
    if (existsSync(path)) return { path, kept: true };
    if (!isEnabled()) fail(403, 'source_disabled', 'The owner must enable this source in Discover first.');   // revocation stops the next outbound request
    const got = await transport(item.pin.url, { maxBytes: L.archiveBytes, timeoutMs: L.archiveTimeoutMs, accept: 'application/zip,application/octet-stream' });
    if (!got?.bytes?.length) fail(502, 'source_unavailable', 'The source sent no archive. Local skills are still available.');
    const actual = sha256Of(got.bytes);
    // Not the bytes the marketplace pins: nothing of them is written anywhere.
    if (actual !== item.pin.sha256) fail(409, 'archive_hash_mismatch', 'The archive is not the one the marketplace pins: its SHA-256 differs. Nothing of it was kept.', { expected: item.pin.sha256, actual });
    mkdirSync(archivesDir, { recursive: true, mode: 0o700 });
    replaceFileAtomic(canonicalInside(archivesDir, path), got.bytes, { mode: 0o600 });
    pruneArchives();
    return { path, kept: false };
  }

  /** One read at a time per plugin: a second one while the first is on its way waits for it. */
  function serial(itemId, fn) {
    const before = pending.get(itemId) || Promise.resolve();
    const run = before.then(fn, fn);
    const held = run.then(() => {}, () => {});
    pending.set(itemId, held);
    held.then(() => { if (pending.get(itemId) === held) pending.delete(itemId); });
    return run;
  }

  /**
   * What a plugin's pinned archive holds, would run, and its scan; with `stageDir`, also written out as that folder.
   * @returns {Promise<{ examined: object, staged: { dir: string, files: number }|null }>}
   */
  function examine(item, { stageDir = null } = {}) {
    return serial(item.id, async () => {
      if (!item.pin) fail(409, 'plugin_unavailable', 'This plugin cannot be installed from here.', { reason: item.unavailable || 'not_pinned' });
      const sha256 = item.pin.sha256;
      for (let attempt = 0; ; attempt++) {
        let kept = null;
        const have = examined.get(sha256) || null;
        try {
          kept = await archiveFor(item);
          const out = await runTask({ archivePath: kept.path, sha256, name: item.name, examine: !have, shippedNames: shippedNames(), stageDir, logoBytes: !have && !item.art?.icon ? ART_LIMITS.iconBytes : 0 });
          const result = have || out.examined;
          if (!have) remember(item, result, out.logo || null);
          failed.delete(item.id);
          return { examined: result, staged: out.staged || null };
        } catch (err) {
          // A kept copy that is no longer the pinned bytes (or is gone) leaves, and the archive is fetched once more.
          if (kept?.kept && attempt === 0 && ['archive_hash_mismatch', 'archive_missing'].includes(err?.code)) { try { rmSync(kept.path, { force: true }); } catch { /* fetched over it */ } continue; }
          if (kept && REFUSALS.includes(err?.code)) { try { rmSync(kept.path, { force: true }); } catch { /* pruned later */ } }
          failed.set(item.id, { until: now() + INVENTORY_RETRY_MS, code: typeof err?.code === 'string' ? err.code : 'source_unavailable' });
          throw err;
        }
      }
    });
  }

  function remember(item, result, logo) {
    examined.delete(item.pin.sha256);
    examined.set(item.pin.sha256, result);
    while (examined.size > 24) examined.delete(examined.keys().next().value);
    const state = load();
    state.inventory[item.id] = {
      scanRevision: 2, sha256: item.pin.sha256, at: now(), contains: result.contains, names: result.names,
      runs: result.runs.slice(0, 24), runCount: result.runCount, connects: result.connects.slice(0, 24),
      scan: { status: result.scan.status, gate: result.scan.gate, counts: result.scan.counts, findings: result.scan.findingCount, complete: result.scan.coverage?.complete !== false },
      archive: { bytes: result.bytes, files: result.files, unpackedBytes: result.unpackedBytes, executables: result.executables },
    };
    const ids = Object.keys(state.inventory);
    if (ids.length > L.inventoriesKept) for (const id of ids.sort((a, b) => (state.inventory[a].at || 0) - (state.inventory[b].at || 0)).slice(0, ids.length - L.inventoriesKept)) delete state.inventory[id];
    save();
    // The plugin's own logo, for an item the marketplace gave no usable picture.
    if (logo && !item.art?.icon) {
      const put = art.putItem(item.id, 'icon', Buffer.from(logo));
      if (put.ok) {
        const icon = { type: put.type, ...(put.width ? { width: put.width, height: put.height } : {}), v: put.sha256.slice(0, 12), from: 'archive' };
        updateCatalog((catalog) => {
          const stored = Array.isArray(catalog.items) ? catalog.items.find((i) => i.id === item.id) : null;
          if (stored && !stored.art?.icon) stored.art = { icon };
          return catalog;
        });
      }
    }
  }

  /**
   * What is known of what a plugin holds, for its page. With `ask` (the owner's own page) an archive that was not
   * read yet is fetched and read in the background, and the pages are told when it was.
   * @returns {{ inventory: 'read'|'loading'|'unavailable'|'unknown', inventoryError?: string, contains?, names?, runs?, runCount?, connects?, scan?, archive? }}
   */
  function extras(item, { ask = false } = {}) {
    if (!item.pin) return { inventory: 'unknown' };
    const entry = load().inventory[item.id];
    if (entry?.scanRevision === 2 && entry.sha256 === item.pin.sha256) return { inventory: 'read', contains: entry.contains, names: entry.names, runs: entry.runs, runCount: entry.runCount, connects: entry.connects, scan: entry.scan, archive: entry.archive };
    if (pending.has(item.id)) return { inventory: 'loading' };
    const no = failed.get(item.id);
    if (no && no.until > now()) return { inventory: 'unavailable', inventoryError: no.code };
    if (!ask || pending.size >= INVENTORY_PENDING || !isEnabled()) return { inventory: 'unknown' };
    examine(item).then(() => true, () => false).then(() => tell({ itemId: item.id }));
    return { inventory: 'loading' };
  }

  // ── The sheet and the install ──

  const newStageDir = (name) => join(stagingRoot, randomBytes(9).toString('hex'), name);
  function dropStage(dir) { if (dir) rm(join(dir, '..'), { recursive: true, force: true }).catch(() => {}); }

  /** What the owner confirms: this plugin, this exact archive, and what the scan said of it. */
  function confirmDigestOf(item, result) {
    const scan = result.scan;
    const evidence = createHash('sha256').update(JSON.stringify([scan.engineVersion, scan.policy, scan.status, scan.gate, scan.findingCount, scan.findings.map((f) => [f.ruleId, f.file, f.line])])).digest('hex');
    return createHash('sha256').update(`antigravity-plugin-install:${item.id}:${item.name}@${item.plugin.marketplace}:${item.pin.sha256}:${item.version || ''}:${evidence}`).digest('hex');
  }
  const scanPasses = (scan) => scan && scan.status !== 'error' && scan.status !== 'incomplete' && scan.coverage?.complete !== false && scan.gate !== 'blocked';

  /**
   * The sheet of an Antigravity plugin: its archive downloaded (or the kept copy), compared with its pin, read,
   * inventoried and scanned; agy's own check of the staged folder when agy is here; nothing installed.
   * @param {object} item the stored item @param {object} view the item as a page gets it
   */
  async function sheet(item, view) {
    const rt = runtime();
    const base = {
      kind: 'plugin', item: view, runtime: rt,
      plugin: `${item.name}@${item.plugin.marketplace}`,
      marketplace: { name: item.plugin.marketplace, official: item.plugin.official === true },
      // The program and its words; the folder is the one SynaBun writes from the checked archive at the install.
      command: ['agy', 'plugin', 'install'],
      license: item.license || { text: source.license, declared: false, code: source.licenseCode },
    };
    if (item.unavailable || !item.pin) return { ...base, installable: false, unavailable: item.unavailable || 'not_pinned', pinned: false, scanned: false, confirmDigest: null };
    const stageDir = rt.available && cli && typeof cli.validate === 'function' ? newStageDir(item.name) : null;
    let got;
    try { got = await examine(item, { stageDir }); } catch (err) { dropStage(stageDir); throw err; }
    let validate = { ran: false, reason: rt.available ? 'unreadable' : 'not_found' };
    if (got.staged) {
      try { validate = await cli.validate(got.staged.dir); } catch { validate = { ran: false, reason: 'unreadable' }; }
      dropStage(got.staged.dir);
    }
    const ex = got.examined;
    const state = installStateOf(item);
    return {
      ...base, installable: true,
      pin: { sha256: item.pin.sha256, url: item.pin.url, verified: true },
      archive: { bytes: ex.bytes, files: ex.files, unpackedBytes: ex.unpackedBytes, executables: ex.executables },
      contains: ex.contains, containsNames: ex.names,
      runs: ex.runs, runCount: ex.runCount, connects: ex.connects,
      scan: ex.scan, validate,
      ...(ex.manifest.version && item.version && ex.manifest.version !== item.version ? { manifestVersion: ex.manifest.version } : {}),
      ...(state.install ? { installed: state.install } : {}),
      pinned: true, scanned: true,
      confirmDigest: confirmDigestOf(item, ex),
    };
  }

  /**
   * The owner's confirming call. Nothing is asked of agy before the confirmation is the one of this exact archive
   * and its scan lets it through. Then: the checked archive written out as a folder, `agy plugin install <folder>`,
   * the folder removed, and agy's own list read to confirm.
   * @param {object} item the stored item @param {{ confirmDigest?: string }} body
   */
  function install(item, body = {}) {
    const run = installs.then(() => installNow(item, body));
    installs = run.then(() => {}, () => {});
    return run;
  }

  async function installNow(item, body) {
    const gone = (reason) => fail(424, 'plugin_runtime_unavailable', 'Antigravity\'s command line (agy) is not on this computer: it installs its own plugins.', { runtime: { id: 'antigravity', available: false, reason } });
    if (item.unavailable || !item.pin) fail(409, 'plugin_unavailable', 'This plugin cannot be installed from here.', { reason: item.unavailable || 'not_pinned' });
    const { examined: ex } = await examine(item);
    const confirmDigest = confirmDigestOf(item, ex);
    if (body.confirmDigest !== confirmDigest) fail(409, 'confirm_changed', 'The catalog changed since this was shown: look at it again.', { confirmDigest });
    if (!scanPasses(ex.scan)) fail(409, 'scan_blocked', 'The scan of this plugin does not let it be installed.', { scan: { status: ex.scan.status, gate: ex.scan.gate } });
    const rt = runtime();
    if (!rt.available || !cli || typeof cli.install !== 'function') gone(rt.reason || 'not_found');
    const stageDir = newStageDir(item.name);
    let result;
    try {
      const { staged } = await examine(item, { stageDir });
      result = await cli.install(staged.dir);
    } finally { dropStage(stageDir); }
    if (result?.notFound) gone('not_found');
    if (!result?.ok) fail(502, 'plugin_install_failed', 'agy did not install the plugin.', { runtime: { id: 'antigravity', available: true }, cause: result?.timedOut ? 'timeout' : 'exit', ...(Number.isInteger(result?.code) ? { exitCode: result.code } : {}), detail: String(result?.output || '').slice(0, L.detailChars) });
    // agy's own word that it is there.
    const listed = await refreshInstalled();
    const have = listed?.plugins?.find((p) => p.name === item.name) || null;
    if (!have) fail(502, 'plugin_install_failed', 'agy answered the install, but its list does not show the plugin.', { runtime: { id: 'antigravity', available: true }, cause: 'not_listed', detail: String(result.output || '').slice(0, L.detailChars) });
    const state = load();
    confirmations.delete(item.id);
    state.receipts[item.name] = { itemId: item.id, marketplace: item.plugin.marketplace, sha256: item.pin.sha256, ...(have.version ? { version: have.version } : {}), at: now() };
    save();
    tell({ itemId: item.id });
    return {
      kind: 'plugin', ok: true, plugin: `${item.name}@${item.plugin.marketplace}`, runtime: 'antigravity',
      alreadyInstalled: result.replaced === true,
      installed: { name: have.name, enabled: have.enabled === true, ...(have.version ? { version: have.version } : {}), ...(have.path ? { path: have.path } : {}), components: have.components },
      pin: { sha256: item.pin.sha256 },
      output: String(result.output || '').slice(0, L.detailChars),
    };
  }

  // Serialize management with installs. Each preparation supersedes the previous
  // one for this item and is consumed before agy can change anything.
  function manage(item, action, digest, confirm) {
    const run = installs.then(async () => {
      if (!isEnabled()) fail(403, 'source_disabled', 'The source is disabled.');
      if (!['enable', 'disable', 'uninstall'].includes(action)) fail(400, 'invalid_action', 'Unknown plugin action.');
      const token = confirmations.get(item.id);
      if (confirm) {
        if (!token || digest !== token.digest || action !== token.action) fail(409, 'confirm_changed', 'Prepare this action again.');
        confirmations.delete(item.id);
      }
      const rt = runtime();
      if (!rt.available) fail(424, 'plugin_runtime_unavailable', 'Antigravity is unavailable.', { runtime: rt });
      async function listed() {
        if (listing) await listing;
        const result = await refreshInstalled();
        if (!result) fail(502, 'plugin_action_failed', 'Could not read the installed plugin list.', { cause: 'list' });
        return result.plugins.find(p => p.name === item.name) || null;
      }
      const before = await listed();
      const state = installStateOf(item);
      const snapshot = JSON.stringify([before, state]);
      if (confirm && token.snapshot !== snapshot) fail(409, 'confirm_changed', 'The installed plugin changed.');
      if (!before || state.installState === 'none') fail(409, 'plugin_not_installed', 'This plugin is not installed.');
      if (action !== 'uninstall' && before.enabled === (action === 'enable')) fail(409, 'confirm_changed', 'The plugin is already in that state.');
      if (!confirm) {
        const digest = createHash('sha256').update(JSON.stringify([item.id, action, snapshot, randomBytes(32).toString('hex')])).digest('hex');
        confirmations.set(item.id, { action, digest, snapshot });
        return { action, name: before.name, command: ['agy', 'plugin', action, before.name], confirmDigest: digest, ...state };
      }
      if (!isEnabled()) fail(403, 'source_disabled', 'The source is disabled.');
      const result = await cli.action(action, before.name);
      if (result.notFound) fail(424, 'plugin_runtime_unavailable', 'Antigravity is unavailable.', { runtime: { id: 'antigravity', available: false } });
      const after = await listed();
      tell({ itemId: item.id });
      if (!result.ok) fail(502, 'plugin_action_failed', 'Antigravity could not complete the action.', { cause: result.timedOut ? 'timeout' : 'exit', detail: result.output });
      if (action === 'uninstall' ? !!after : !after || after.enabled !== (action === 'enable')) {
        fail(409, 'plugin_action_failed', 'Antigravity exited successfully but its list does not show the requested change.', { cause: 'unchanged', detail: result.output });
      }
      return { action, installed: after, output: result.output, ...installStateOf(item) };
    });
    installs = run.catch(() => {});
    return run;
  }

  /** What the source's row says of this source beyond the common fields. */
  function rowExtras(catalog, on) {
    const a = on && catalog?.antigravity ? catalog.antigravity : null;
    const installed = load().installed;
    return {
      runtime: runtime(),
      ...(a ? { antigravity: { marketplaces: a.marketplaces || [], refused: a.refused || { logos: 0, archives: 0, entries: 0 }, refusedHosts: a.refusedHosts || [], logos: a.logos || null, ...(installed ? { installed: Object.keys(installed.plugins).length } : {}) } } : {}),
    };
  }

  return { runtime, refresh, refreshInstalled, touch, installStateOf, extras, sheet, install, manage, rowExtras, paths: { archivesDir, stagingRoot } };
}

export { ANTIGRAVITY_SOURCE_ID };
