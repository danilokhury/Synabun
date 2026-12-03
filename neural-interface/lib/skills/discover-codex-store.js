// ── Discover: where the Codex plugin catalog is kept ──
// A signed-in Codex lists its whole remote catalog: 14,146 plugins on 2026-12-02, far more than every other source
// together. That list does not live in the Discover record (one JSON document, read whole): it has files of its
// own, in the cache folder (DATA_HOME/cache/skills-discover/catalog, which no backup carries: Codex gives the list
// again), written once per refresh and read into memory once.
//
//   <source>.<version>.rows   line 1: the head; then lines of up to ROWS_PER_LINE rows (a JSON array a line). A row
//                             is an item in a compact form (short keys, nothing that is the same for every item)
//   <source>.<version>.pack   one line per item, in the rows' order: what only one item's own page needs (its long
//                             description, its links, the addresses of its pictures). A row says where its line is
//                             (byte offset, length), so one item is read without reading the file
//
// A refresh writes both under a new version and the Discover record then names that version: a reader never sees
// half a catalog. What is in memory is the rows of the version in use, kept until its file is another file (its
// identity, size and modification time are looked at, the file is not read again).
//
// The addresses of the pictures stay in the pack: they are signed addresses, read only by the art route when a
// picture is first asked for, and never part of what a page is given.

import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const CODEX_STORE_SCHEMA = 1;
export const CODEX_STORE_LIMITS = Object.freeze({
  rowsPerLine: 128,
  rowsBytes: 256 * 1024 * 1024,   // the rows file, read whole
  packLineBytes: 512 * 1024,      // one item's line of the pack
  sliceMs: 6,                     // how long a background read works before it gives the thread back
});

const VERSION_RE = /^[a-z0-9]{6,24}$/;
const SOURCE_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ORIGINS = ['remote', 'local', 'git', 'npm', 'other'];
const INSTALL = ['AVAILABLE', 'NOT_AVAILABLE', 'INSTALLED_BY_DEFAULT'];
const AUTH = ['ON_INSTALL', 'ON_USE'];
const AVAILABILITY = ['AVAILABLE', 'DISABLED_BY_ADMIN'];
const code = (list, value) => { const at = list.indexOf(value); return at === -1 ? undefined : at; };

/** A new version name: when it was made, and something no other refresh has. */
export const newCatalogVersion = (now = Date.now()) => `${Math.floor(now).toString(36)}${randomBytes(4).toString('hex')}`.slice(0, 24);
export const isCatalogVersion = (value) => typeof value === 'string' && VERSION_RE.test(value);

/**
 * An item as a row. Everything the item model of a Codex plugin holds is carried (tests/skills-discover-codex-store
 * compares every item with what comes back), under short keys, without what every item of the source shares (its
 * kind, source, provider and license come from the source's row when it is read).
 * @param {object} item an item of lib/skills/discover-codex.js describeCodexPlugins
 * @param {{ marketplaces: Map<string, number> }} ctx the head's marketplaces, by name
 */
export function codexItemToRow(item, { marketplaces }) {
  const p = item.plugin || {};
  const flags = (p.installed ? 1 : 0) | (p.enabled ? 2 : 0) | (item.publisher?.official ? 4 : 0) | (item.nameIsId ? 8 : 0) | (p.interstitial ? 16 : 0);
  const row = { i: item.id, n: item.name, m: marketplaces.get(p.marketplace) ?? 0 };
  if (p.id !== `${p.name}@${p.marketplace}`) row.P = p.id;
  if (flags) row.f = flags;
  const set = (key, value) => { if (value !== undefined && value !== null && value !== '') row[key] = value; };
  set('g', code(ORIGINS, p.origin) || undefined);   // remote (0) is not written
  set('ip', code(INSTALL, p.installPolicy) === undefined ? undefined : code(INSTALL, p.installPolicy) + 1);
  set('ap', code(AUTH, p.authPolicy) === undefined ? undefined : code(AUTH, p.authPolicy) + 1);
  set('av', code(AVAILABILITY, p.availability) === undefined ? undefined : code(AVAILABILITY, p.availability) + 1);
  if (p.capabilities?.length) row.cp = p.capabilities;
  set('v', p.version); set('lv', p.localVersion);
  set('pn', item.publisher?.name); set('d', item.displayName); set('s', item.description); set('c', item.category);
  if (item.tags?.length) row.t = item.tags;
  set('h', item.homepage); set('b', item.brandColor); set('r', item.repoUrl); set('u', item.unavailable);
  if (item.contains) row.q = item.contains;
  if (item.requires?.length) row.rq = item.requires;
  if (item.art) row.a = item.art;
  return row;
}

/**
 * A row as the item it was.
 * @param {object} row @param {{ source: object, marketplaces: object[] }} ctx the source's row of DISCOVER_SOURCES
 *   and the head's marketplaces
 */
export function codexRowToItem(row, { source, marketplaces }) {
  const market = marketplaces[row.m] || marketplaces[0] || { name: 'unknown' };
  const f = row.f || 0;
  const version = row.v;
  const localVersion = row.lv;
  const item = {
    id: row.i, kind: 'plugin', sourceId: source.id, name: row.n, provider: source.provider,
    publisher: { name: row.pn || market.displayName || source.label, official: !!(f & 4) },
    plugin: {
      id: row.P || `${row.n}@${market.name}`, name: row.n, marketplace: market.name,
      origin: ORIGINS[row.g || 0], listed: true, installed: !!(f & 1), enabled: !!(f & 2),
      ...(row.ip ? { installPolicy: INSTALL[row.ip - 1] } : {}), ...(row.ap ? { authPolicy: AUTH[row.ap - 1] } : {}), ...(row.av ? { availability: AVAILABILITY[row.av - 1] } : {}),
      ...(row.cp ? { capabilities: row.cp } : {}),
      ...(version ? { version } : {}), ...(localVersion ? { localVersion } : {}),
      ...(f & 16 ? { interstitial: true } : {}),
    },
    license: { text: source.license, declared: false, ...(source.licenseCode ? { code: source.licenseCode } : {}) },
    codex: { ...(market.path ? { marketplacePath: market.path } : {}) },
  };
  if (f & 8) item.nameIsId = true;
  if (row.d) item.displayName = row.d;
  if (row.s) item.description = row.s;
  if (row.c) item.category = row.c;
  if (row.t) item.tags = row.t;
  if (version || localVersion) item.version = version || localVersion;
  if (row.h) item.homepage = row.h;
  if (row.b) item.brandColor = row.b;
  if (row.r) item.repoUrl = row.r;
  if (row.u) item.unavailable = row.u;
  if (row.q) item.contains = row.q;
  if (row.rq) item.requires = row.rq;
  if (row.a) item.art = row.a;
  return item;
}

function writeAll(fd, text) {
  const bytes = Buffer.from(text, 'utf8');
  let at = 0;
  while (at < bytes.length) at += writeSync(fd, bytes, at, bytes.length - at);
  return bytes.length;
}

/**
 * @param {object} o
 * @param {string} o.dir the folder of the catalog's files
 * @param {object} o.source the DISCOVER_SOURCES row of the catalog
 */
export function createCodexCatalogStore({ dir, source }) {
  if (!SOURCE_RE.test(String(source?.id))) throw new Error('A catalog store needs its source.');
  const fileOf = (version, kind) => join(dir, `${source.id}.${version}.${kind}`);
  let held = null;      // { version, mark, catalog }: the rows in memory
  let warming = null;   // { version, promise }: a background read under way

  const markOf = (st) => `${st.ino}:${st.size}:${st.mtimeMs}`;

  /**
   * Writes a catalog: `add` each item with its pack, in order, then `finish`. Synchronous (a refresh writes from
   * its worker thread). Nothing is the catalog until the Discover record names the version.
   * @param {{ version?: string, marketplaces: { name: string, displayName?: string, path?: string }[] }} o
   */
  function writer({ version = newCatalogVersion(), marketplaces = [] } = {}) {
    if (!isCatalogVersion(version)) throw new Error('Not a catalog version.');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    const packFd = openSync(fileOf(version, 'pack') + tmp, 'wx', 0o600);
    const byName = new Map(marketplaces.map((m, n) => [m.name, n]));
    const rows = [];
    let packAt = 0;
    let done = false;
    const cleanup = () => { for (const kind of ['pack', 'rows']) { try { rmSync(fileOf(version, kind) + tmp, { force: true }); } catch { /* nothing left */ } } };
    return {
      version,
      add(item, pack = {}) {
        const row = codexItemToRow(item, { marketplaces: byName });
        const line = `${JSON.stringify(pack)}\n`;
        const length = writeAll(packFd, line);
        if (length > CODEX_STORE_LIMITS.packLineBytes) throw Object.assign(new Error('One plugin says more than a catalog keeps of one.'), { code: 'codex_too_large' });
        row.k = [packAt, length - 1];
        packAt += length;
        rows.push(row);
      },
      /** @param {object} [extra] what the head carries beside the counts (`listed`: how many plugins Codex listed) */
      finish(extra = {}) {
        if (done) throw new Error('This catalog was already written.');
        done = true;
        closeSync(packFd);
        const head = { schema: CODEX_STORE_SCHEMA, sourceId: source.id, version, count: rows.length, ...extra, marketplaces };
        const rowsFd = openSync(fileOf(version, 'rows') + tmp, 'wx', 0o600);
        let rowsBytes = 0;
        try {
          rowsBytes += writeAll(rowsFd, `${JSON.stringify(head)}\n`);
          for (let at = 0; at < rows.length; at += CODEX_STORE_LIMITS.rowsPerLine) rowsBytes += writeAll(rowsFd, `${JSON.stringify(rows.slice(at, at + CODEX_STORE_LIMITS.rowsPerLine))}\n`);
        } finally { closeSync(rowsFd); }
        renameSync(fileOf(version, 'pack') + tmp, fileOf(version, 'pack'));
        renameSync(fileOf(version, 'rows') + tmp, fileOf(version, 'rows'));
        return { version, count: rows.length, bytes: { rows: rowsBytes, pack: packAt } };
      },
      abort() { if (done) return; done = true; try { closeSync(packFd); } catch { /* closed */ } cleanup(); },
    };
  }

  /** The lines of a rows file as a catalog; `pause` is awaited between slices when it is given. */
  function* parse(version, bytes) {
    const items = [];
    const index = new Map();
    const pack = [];
    let head = null;
    let from = 0;
    while (from < bytes.length) {
      let to = bytes.indexOf(10, from);
      if (to === -1) to = bytes.length;
      if (to > from) {
        const data = JSON.parse(bytes.toString('utf8', from, to));
        if (!head) {
          if (!data || data.schema !== CODEX_STORE_SCHEMA || data.sourceId !== source.id || !Array.isArray(data.marketplaces)) throw new Error('Not a catalog of this source.');
          head = data;
        } else if (Array.isArray(data)) {
          for (const row of data) {
            if (!row || typeof row.i !== 'string' || typeof row.n !== 'string' || index.has(row.i)) continue;
            index.set(row.i, items.length);
            items.push(codexRowToItem(row, { source, marketplaces: head.marketplaces }));
            pack.push(Array.isArray(row.k) ? row.k[0] : -1, Array.isArray(row.k) ? row.k[1] : 0);
          }
          yield;
        }
      }
      from = to + 1;
    }
    if (!head) throw new Error('A catalog without a head.');
    return { version, head, items, index, pack };
  }

  function keep(version, mark, catalog) { held = { version, mark, catalog }; return catalog; }

  /**
   * The catalog of a version, from memory when its file is still the file that was read; else read now, whole
   * (a first use that nothing warmed). Null when there is no such catalog.
   */
  function load(version) {
    if (!isCatalogVersion(version)) return null;
    let st;
    try { st = statSync(fileOf(version, 'rows')); } catch { if (held?.version === version) held = null; return null; }
    if (held?.version === version && held.mark === markOf(st)) return held.catalog;
    if (st.size > CODEX_STORE_LIMITS.rowsBytes) return null;
    try {
      const steps = parse(version, readFileSync(fileOf(version, 'rows')));
      let step = steps.next();
      while (!step.done) step = steps.next();
      return keep(version, markOf(st), step.value);
    } catch { return null; }
  }

  /**
   * The same, without holding the thread: the file is read off it and its lines are taken a slice at a time.
   * One read per version at a time; `load` answers from memory once it is done.
   */
  function warm(version) {
    if (!isCatalogVersion(version)) return Promise.resolve(null);
    if (warming?.version === version) return warming.promise;
    const promise = (async () => {
      let st;
      try { st = await stat(fileOf(version, 'rows')); } catch { return null; }
      if (held?.version === version && held.mark === markOf(st)) return held.catalog;
      if (st.size > CODEX_STORE_LIMITS.rowsBytes) return null;
      try {
        const steps = parse(version, await readFile(fileOf(version, 'rows')));
        let started = Date.now();
        let step = steps.next();
        while (!step.done) {
          if (Date.now() - started >= CODEX_STORE_LIMITS.sliceMs) { await new Promise((r) => setImmediate(r)); started = Date.now(); }
          step = steps.next();
        }
        return keep(version, markOf(st), step.value);
      } catch { return null; }
    })().finally(() => { if (warming?.promise === promise) warming = null; });
    warming = { version, promise };
    return promise;
  }

  /** One item's line of the pack, or null. */
  function readPack(catalog, itemId) {
    const at = catalog?.index.get(itemId);
    if (at === undefined) return null;
    const offset = catalog.pack[at * 2];
    const length = catalog.pack[at * 2 + 1];
    if (!(offset >= 0) || !(length > 0) || length > CODEX_STORE_LIMITS.packLineBytes) return null;
    let fd;
    try {
      fd = openSync(fileOf(catalog.version, 'pack'), 'r');
      if (offset + length > fstatSync(fd).size) return null;
      const bytes = Buffer.alloc(length);
      let got = 0;
      while (got < length) { const n = readSync(fd, bytes, got, length - got, offset + got); if (!n) return null; got += n; }
      const data = JSON.parse(bytes.toString('utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
    } catch { return null; }
    finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } } }
  }

  /**
   * Changes items of the catalog in use (Codex installed a plugin): the rows are written again under the same
   * version, whole and in one rename, and what is in memory is what was written.
   * @param {string} version @param {(items: object[], index: Map<string, number>) => void} change
   */
  function patch(version, change) {
    const catalog = load(version);
    if (!catalog) return null;
    change(catalog.items, catalog.index);
    const byName = new Map(catalog.head.marketplaces.map((m, n) => [m.name, n]));
    const rows = catalog.items.map((item, n) => ({ ...codexItemToRow(item, { marketplaces: byName }), k: [catalog.pack[n * 2], catalog.pack[n * 2 + 1]] }));
    const tmp = `${fileOf(version, 'rows')}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeAll(fd, `${JSON.stringify(catalog.head)}\n`);
      for (let at = 0; at < rows.length; at += CODEX_STORE_LIMITS.rowsPerLine) writeAll(fd, `${JSON.stringify(rows.slice(at, at + CODEX_STORE_LIMITS.rowsPerLine))}\n`);
    } catch (err) { closeSync(fd); rmSync(tmp, { force: true }); throw err; }
    closeSync(fd);
    renameSync(tmp, fileOf(version, 'rows'));
    // A new catalog object: whatever was derived from the old one (the views a list answers) is made again.
    const next = { ...catalog };
    keep(version, markOf(statSync(fileOf(version, 'rows'))), next);
    return next;
  }

  /** The files of every version but `keepVersion` leave (and what a stopped write left behind). */
  function prune(keepVersion = null) {
    let names = [];
    try { names = readdirSync(dir); } catch { return 0; }
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith(`${source.id}.`)) continue;
      const m = name.slice(source.id.length + 1).match(/^([a-z0-9]{6,24})\.(rows|pack)(\.tmp-[0-9]+-[a-f0-9]+)?$/);
      if (!m || (m[1] === keepVersion && !m[3])) continue;
      // (a write under way in another thread has a temporary name of this minute: left alone)
      if (m[3]) { try { if (Date.now() - statSync(join(dir, name)).mtimeMs < 10 * 60 * 1000) continue; } catch { continue; } }
      try { rmSync(join(dir, name), { force: true }); removed++; } catch { /* next time */ }
    }
    if (held && held.version !== keepVersion) held = null;
    return removed;
  }

  /** How large the files of a version are, or null. */
  function sizes(version) {
    try { return { rows: statSync(fileOf(version, 'rows')).size, pack: statSync(fileOf(version, 'pack')).size }; } catch { return null; }
  }

  return { dir, writer, load, warm, readPack, patch, prune, sizes, has: (version) => isCatalogVersion(version) && !!sizes(version), inMemory: (version) => held?.version === version };
}
