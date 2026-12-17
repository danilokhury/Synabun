// ── Discover: the catalog behind the store ──
// Discover reads only the public catalogs the owner switched on. A refresh fetches one repository archive pinned to
// a commit (lib/skills/discover-transport.js, discover-archive.js), reads what it says about its skills and plugins
// (discover-metadata.js), keeps their icons locally (discover-art.js) and stores the catalog. Nothing of an archive
// is unpacked to disk, nothing in it is run, and what it says is data: no manifest names a host, a local path or a
// command.
//
//   list / item      the catalog as one item model for every source, with search, filters, facets, a featured row
//                    and each item's install state (joined with the library, the Review queue and what is installed)
//   refresh          one source, by the owner or in the background when Discover is opened and the catalog is over a
//                    day old; one at a time per source; a failure keeps the catalog that was there
//   stage            a skill's folder at its pinned commit → inert staging → scan → a library revision and a pending
//                    review. Staging the same item again reuses its library skill: never a second one
//   prepare/install  the store's one sheet: prepare stages and answers the scan, the license, the targets and the
//                    plan; install is the owner's confirming call (it approves that review and installs exactly that
//                    plan, through the same service functions Review's "Approve & install" uses). A plugin goes
//                    through Claude Code's own installer (lib/plugin-installer.js), behind the same confirmation
//
// Downloads become inert, scanned Review submissions. No CLI, clone, hook or installer of a source is ever run to
// read it.
//
// One source is not an archive: `codex-plugins` is what the Codex on this computer lists (plugin/list of its
// app-server, lib/skills/discover-codex.js). SynaBun asks no host for it; its pictures are read from Codex's own
// plugin folders, or fetched from a short list of OpenAI's file hosts, and pass the same checks as every picture;
// its install is plugin/install, asked of Codex after the same confirmation.
//
// Another is two static files: `antigravity-plugins`, Google's plugin marketplaces for Antigravity
// (lib/skills/discover-antigravity.js, discover-antigravity-source.js), read from www.gstatic.com and no other host.
// Each of its plugins is an archive pinned by its SHA-256: fetched when its page or its sheet is opened, compared
// with that pin, read under limits, inventoried and scanned here, and installed by `agy plugin install <folder>` of a
// folder SynaBun wrote from the checked bytes, after the same confirmation. It is the one plugin source whose sheet
// says "pinned and scanned".
//
// The Codex source can be far larger than the others together (a signed-in Codex listed 14,146 plugins on 2026-12-02;
// the others, 376 items). It is therefore kept apart and handled apart:
//   - its items are not in the Discover record but in files of their own, read into memory once
//     (lib/skills/discover-codex-store.js); the record itself is read again only when its file changed;
//   - what a list answers of them (the item as a page gets it, its search words, its place in the default order)
//     is made once per catalog, not once per request;
//   - its refresh runs off this thread (lib/skills/discover-codex-refresh.js) and reads no plugin one by one: what
//     a plugin holds is asked of Codex when its page or its install sheet is opened, and kept;
//   - a picture it names by address is fetched the first time its art route is asked (discover-art-lazy.js).

import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { localRecord } from './local-store.js';
import { buildBundle, readBundle, createImportStaging, bundlePathProblem } from './bundle.js';
import { readHeadOf } from './export.js';
import { folderDigest } from './library.js';
import { canonicalInside, readConfinedFile, replaceFileAtomic } from '../confined-fs.js';
import { discoverFetch, codexArtFetch, antigravityFetch, archiveUrl, avatarUrl, repoFactsUrl, repoOK, ownerOK, commitOK, TRANSPORT_LIMITS, DISCOVER_HOSTS, CODEX_ART_HOSTS, ANTIGRAVITY_HOSTS } from './discover-transport.js';
import { createAntigravitySource, ANTIGRAVITY_SOURCE_ID } from './discover-antigravity-source.js';
import { openArchive, folderMark } from './discover-archive.js';
import { createArtCache, artHeaders, ART_LIMITS } from './discover-art.js';
import { createLazyArt, addressKey } from './discover-art-lazy.js';
import { codexFailureStatus, isCodexFailure, codexRequestParams, CODEX_SOURCE_ID } from './discover-codex.js';
import { createCodexCatalogStore } from './discover-codex-store.js';
import { describeMarketplace, describeSkillFolders, describeSkill, findIcon, importedMetadata, skillItemId, cleanLine, METADATA_LIMITS } from './discover-metadata.js';
import { queryCatalog, featuredIds, storeShelves, prepareItem, titleOf, listParam, ORDER, SORTS, INSTALL_STATES, KINDS, PROVIDERS } from './discover-query.js';
import { installTargets, defaultTargets, targetState, wholeTarget } from '../../public/shared/skills/studio/sx-subject.js';

export { githubJSON } from './discover-transport.js';

const ANTHROPIC = Object.freeze({ name: 'Anthropic', login: 'anthropics', url: 'https://github.com/anthropics', official: true });
const OPENAI = Object.freeze({ name: 'OpenAI', login: 'openai', url: 'https://github.com/openai', official: true });

export const DISCOVER_SOURCES = Object.freeze([
  { id: 'anthropic', label: 'Anthropic skills', provider: 'claude', layout: 'skills', publisher: ANTHROPIC, repo: 'anthropics/skills', prefix: 'skills/', license: 'Per-skill terms; review LICENSE files', licenseCode: 'perSkill', transport: 'github' },
  { id: 'openai', label: 'OpenAI skills', provider: 'codex', layout: 'skills', publisher: OPENAI, deprecated: true, repo: 'openai/skills', prefix: 'skills/.curated/', license: 'Per-skill terms; review LICENSE files', licenseCode: 'perSkill', transport: 'github' },
  { id: 'claude-plugins', label: 'Claude official plugins', provider: 'claude', layout: 'marketplace', publisher: ANTHROPIC, repo: 'anthropics/claude-plugins-official', prefix: '', license: 'Per-publisher terms', licenseCode: 'perPublisher', transport: 'github' },
  // What the Codex on this computer lists: no repository, no archive (lib/skills/discover-codex.js).
  { id: CODEX_SOURCE_ID, label: 'Codex plugins', provider: 'codex', layout: 'codex-plugins', publisher: { name: 'OpenAI', url: 'https://openai.com', official: true }, license: 'Per-publisher terms', licenseCode: 'perPublisher', transport: 'codex-app-server' },
  // Google's two plugin marketplaces for Antigravity: static files on one host, every plugin an archive pinned by
  // its SHA-256 (lib/skills/discover-antigravity.js). The one plugin source SynaBun pins and scans before an install.
  { id: ANTIGRAVITY_SOURCE_ID, label: 'Antigravity plugins', provider: 'antigravity', layout: 'antigravity-plugins', publisher: { name: 'Google', url: 'https://antigravity.google', official: true }, license: 'Per-publisher terms', licenseCode: 'perPublisher', transport: 'antigravity-marketplace' },
  { id: 'skills-sh', label: 'skills.sh', provider: 'community', license: 'Upstream repository terms', licenseCode: 'upstream', transport: 'catalog-import', reason: 'No verified public catalog API contract; import a catalog of pinned GitHub sources.' },
  { id: 'skillsmp', label: 'SkillsMP', provider: 'community', license: 'Upstream repository terms', licenseCode: 'upstream', transport: 'catalog-import', reason: 'API credentials and terms are not configured; import a catalog of pinned GitHub sources.' },
  { id: 'clawhub', label: 'ClawHub', provider: 'community', license: 'MIT-0 for published skill content', licenseCode: 'mitZero', transport: 'catalog-import', reason: 'Registry artifact API contract is not configured; import a catalog of pinned GitHub mirrors with MIT-0 terms.' },
]);

/** Where the art routes live (lib/skills/api-v2.js registers them under the same address). */
export const DISCOVER_BASE = '/api/skills-studio/v2/discover';
export const DISCOVER_FRESH_MS = 24 * 60 * 60 * 1000;
/** After a failed background refresh the next one waits this long, however often Discover is opened. */
export const DISCOVER_RETRY_MS = 30 * 60 * 1000;
const CATALOG_SCHEMA = 2;
const AVATAR_FRESH_MS = 30 * 24 * 60 * 60 * 1000;
const AVATAR_RETRY_MS = 24 * 60 * 60 * 1000;
const AVATARS_PER_REFRESH = 200;
// The long descriptions of one source together (its detail record holds 16 MB; a character is up to four bytes).
const DETAIL_BUDGET_CHARS = 3 * 1024 * 1024;
const ITEM_ID_RE = /^[a-f0-9]{64}$/;
// The pictures a Codex listing gives as addresses, fetched when they are first asked for: how long one is kept
// before it is fetched again, when one nobody fetched leaves the cache, and how large that cache may grow (the
// oldest leave first). Its concurrency and pace are lib/skills/discover-art-lazy.js LAZY_ART_LIMITS.
const CODEX_ART = Object.freeze({ freshMs: AVATAR_FRESH_MS, pruneMs: 2 * AVATAR_FRESH_MS, cacheBytes: 512 * 1024 * 1024 });
// What one Codex plugin holds (plugin/read), asked when its page or its sheet is opened: how long an answer is
// kept, how many are kept, how many may wait for Codex at once, how long after a failure it is not asked again,
// and how long an install sheet waits for it.
const CODEX_INVENTORY = Object.freeze({ freshMs: 24 * 60 * 60 * 1000, kept: 500, pending: 8, retryMs: 10 * 60 * 1000, sheetWaitMs: 12_000, recordBytes: 4 * 1024 * 1024 });
// The rows of the storefront that are one source's, or one state's, in the order they are shown. Codex's shelf is
// two rows of cards: its own editors feature twenty-three plugins.
const STORE_SHELVES = Object.freeze([
  { key: 'sourceId', value: 'claude-plugins', label: 'plugins' },
  { key: 'sourceId', value: CODEX_SOURCE_ID, label: 'fromCodex', size: 6 },
  { key: 'sourceId', value: ANTIGRAVITY_SOURCE_ID, label: 'fromAntigravity' },
  { key: 'sourceId', value: 'openai', label: 'fromOpenAI' },
  { key: 'sourceId', value: 'anthropic', label: 'fromAnthropic' },
  { key: 'installState', value: 'update_available', label: 'updates' },
]);
/** A source that a refresh reads (a repository's archive, Codex's own list, Antigravity's marketplace files); the others are imported. */
const refreshable = (source) => !!source.repo || source.transport === 'codex-app-server' || source.transport === 'antigravity-marketplace';
const nameOrder = new Intl.Collator();
const EMPTY = Object.freeze([]);

export const isDiscoverItemId = (value) => typeof value === 'string' && ITEM_ID_RE.test(value);
const fail = (status, code, message, extra = {}) => { throw Object.assign(new Error(message), { status, code, ...extra }); };

/**
 * @param {object} o
 * @param {string} o.dataDir DATA_HOME/data/skills (the catalog and the staging live here)
 * @param {string} [o.cacheDir] where the archives and the art are kept (outside every backup: DATA_HOME/cache/skills-discover)
 * @param {object} o.service the Skills Service
 * @param {() => object} o.settings the operations settings (`sources`: what the owner enabled)
 * @param {Function} [o.transport] discoverFetch, or a stand-in with its answer's shape
 * @param {object|null} [o.plugins] how Claude Code plugins are installed and read here:
 *   `{ runtime(): { available, reason? }, installed(): Record<'name@marketplace', { version?, gitCommitSha? }>, install({ marketplaceSource, marketplaceName, pluginName }): Promise<object> }`
 * @param {object|null} [o.codex] the Codex plugin catalog (lib/skills/discover-codex.js createCodexPluginSource):
 *   `{ runtime(), refreshCatalog({ source, storeDir, artDir, previousLocalArt }), readPlugin({ pluginName, marketplace,
 *   marketplacePath }), install({ pluginId, pluginName, marketplace, marketplacePath }), artRoots() }`. Without it
 *   the source says Codex is not here
 * @param {Function} [o.artTransport] codexArtFetch, or a stand-in: the one fetch of a picture a Codex listing names by address
 * @param {object|null} [o.antigravity] agy's plugin commands (lib/skills/discover-antigravity.js createAntigravityCli):
 *   `{ runtime(), list(), validate(dir), install(dir) }`. Without it the source lists, and says agy is not here
 * @param {Function} [o.antigravityTransport] antigravityFetch, or a stand-in: every request of the Antigravity
 *   marketplaces (their two files, their logos, a plugin's archive)
 * @param {Function} [o.antigravityTask] runArchiveTask, or a stand-in (tests)
 */
export function createSkillDiscover({ dataDir, cacheDir = resolve(dataDir, '..', '..', 'cache', 'skills-discover'), service, settings, transport = discoverFetch, plugins = null, codex = null, artTransport = codexArtFetch, antigravity = null, antigravityTransport = antigravityFetch, antigravityTask = undefined, liveRoots, now = Date.now }) {
  const store = localRecord(dataDir, 'discover', { catalogs: {}, avatars: {} });
  const details = (sourceId) => localRecord(dataDir, `discover-detail-${sourceId}`, {});
  const staging = createImportStaging({ dir: join(dataDir, 'discover-staging'), liveRoots });
  const art = createArtCache({ dir: join(cacheDir, 'art') });
  const archivesDir = join(cacheDir, 'archives');
  const refreshing = new Map();   // sourceId → the refresh under way
  const busyItems = new Map();    // itemId → the stage under way
  const CODEX_SOURCE = DISCOVER_SOURCES.find((s) => s.id === CODEX_SOURCE_ID);
  const CODEX_AT = DISCOVER_SOURCES.indexOf(CODEX_SOURCE);
  const catalogDir = join(cacheDir, 'catalog');
  const codexStore = createCodexCatalogStore({ dir: catalogDir, source: CODEX_SOURCE });
  const codexViews = new WeakMap();   // a catalog in memory → what a list answers of it

  const sourceOf = (id) => { const s = DISCOVER_SOURCES.find((s) => s.id === id); if (!s) fail(400, 'invalid_source', 'Unknown Discover source.'); return s; };
  const isEnabled = (id) => settings().sources.includes(id);
  function enabled(id) { sourceOf(id); if (!isEnabled(id)) fail(403, 'source_disabled', 'The owner must enable this source in Discover first.'); }
  const lazyArt = createLazyArt({ art, transport: artTransport, maxBytes: (use) => (use === 'screenshot' ? ART_LIMITS.screenshotBytes : ART_LIMITS.iconBytes), allowed: () => isEnabled(CODEX_SOURCE_ID), now, limits: { freshMs: CODEX_ART.freshMs } });
  // The stored catalog as last read, kept until its file is another file (a page of pictures asks for it once per
  // picture, a list once per request: the record is not parsed again for each). Whoever reads it only reads; every
  // change goes through update(), which reads the file itself and drops this copy.
  let memo = null;
  function load() {
    const state = store.read();
    if (!state.catalogs || typeof state.catalogs !== 'object') state.catalogs = {};
    if (!state.avatars || typeof state.avatars !== 'object') state.avatars = {};
    return state;
  }
  function readState() {
    const stamp = store.stamp();
    if (!memo || memo.stamp !== stamp) memo = { state: load(), stamp };
    return memo.state;
  }
  /** Change the stored state: read, change, write (a refresh and an import never write over each other's source). */
  function update(change) { memo = null; const state = load(); change(state); store.write(state); memo = null; return state; }

  // The Antigravity plugin marketplaces: what is kept of them, what agy says is installed, and what a plugin's
  // pinned archive holds (lib/skills/discover-antigravity-source.js).
  const AGY_SOURCE = DISCOVER_SOURCES.find((s) => s.id === ANTIGRAVITY_SOURCE_ID);
  const agy = createAntigravitySource({
    source: AGY_SOURCE, dataDir, cacheDir, art, transport: antigravityTransport, cli: antigravity,
    isEnabled: () => isEnabled(ANTIGRAVITY_SOURCE_ID),
    catalogOf: () => readState().catalogs[ANTIGRAVITY_SOURCE_ID] || {},
    updateCatalog: (change) => { update((state) => { state.catalogs[ANTIGRAVITY_SOURCE_ID] = change(state.catalogs[ANTIGRAVITY_SOURCE_ID] || {}); }); },
    writeDetails: (detail) => details(ANTIGRAVITY_SOURCE_ID).write(detail),
    announce: (event) => service.announce(event),
    shippedNames: () => { try { return service.bundledNames?.() || []; } catch { return []; } },
    now, ...(antigravityTask ? { runTask: antigravityTask } : {}),
  });

  // ── The Codex catalog in memory ──

  /** The Codex catalog the record names, from memory (read now, whole, when nothing read it before); or null. */
  function codexCatalog(state) {
    const version = state.catalogs[CODEX_SOURCE_ID]?.store?.version;
    return version ? codexStore.load(version) : null;
  }
  /**
   * What a list answers of a Codex catalog, made once per catalog: each item as a page gets it, its search words,
   * and its place in the default order (the plugins Codex's own editors feature, in their order, then the
   * catalog's own order). Made a slice at a time so that it can be made without holding the thread.
   */
  function* codexViewSteps(catalog, head) {
    const upstream = (Array.isArray(head?.featuredIds) ? head.featuredIds : []).filter((id) => catalog.index.has(id) && !catalog.items[catalog.index.get(id)].unavailable);
    const place = new Map(upstream.map((id, n) => [id, n]));
    const ctx = { state: { avatars: {} }, index: new Map(), plugins: {} };
    const row = { item: null, source: CODEX_SOURCE, catalog: null };
    const items = new Array(catalog.items.length);
    for (let n = 0; n < catalog.items.length; n++) {
      row.item = catalog.items[n];
      const view = publicItem(row, ctx);
      const featured = place.get(view.id);
      view.featured = featured !== undefined;
      view[ORDER] = [CODEX_AT, featured !== undefined ? featured : upstream.length + n];
      prepareItem(view);
      items[n] = view;
      if (n % 256 === 255) yield;
    }
    return { items, index: catalog.index, upstream, featured: upstream.map((id) => items[catalog.index.get(id)]) };
  }
  function codexView(state) {
    const catalog = codexCatalog(state);
    if (!catalog) return null;
    let view = codexViews.get(catalog);
    if (!view) {
      const steps = codexViewSteps(catalog, state.catalogs[CODEX_SOURCE_ID]);
      let step = steps.next();
      while (!step.done) step = steps.next();
      codexViews.set(catalog, view = step.value);
    }
    return view;
  }
  /**
   * The Codex catalog read into memory without holding the thread: its file off the thread, its rows and what a
   * list answers of them a few milliseconds at a time. A route awaits this before it lists (it is nothing when the
   * catalog is in memory already); whoever lists without it reads the catalog whole, once.
   */
  let warming = null;
  function ready() {
    if (!isEnabled(CODEX_SOURCE_ID)) return Promise.resolve();
    const state = readState();
    const head = state.catalogs[CODEX_SOURCE_ID];
    const version = head?.store?.version;
    if (!version) return Promise.resolve();
    if (codexStore.inMemory(version)) { const held = codexStore.load(version); if (held && codexViews.has(held)) return Promise.resolve(); }
    if (warming?.version === version) return warming.promise;
    const promise = (async () => {
      const catalog = await codexStore.warm(version);
      if (!catalog || codexViews.has(catalog)) return;
      const steps = codexViewSteps(catalog, head);
      let started = Date.now();
      let step = steps.next();
      while (!step.done) {
        if (Date.now() - started >= 6) { await new Promise((r) => setImmediate(r)); started = Date.now(); }
        step = steps.next();
      }
      if (!codexViews.has(catalog)) codexViews.set(catalog, step.value);
    })().catch(() => {}).finally(() => { if (warming?.promise === promise) warming = null; });
    warming = { version, promise };
    return promise;
  }

  // ── The stored catalog → the item model ──

  /** An item as stored, whatever wrote it: a catalog from before the item model is read as the little it says. */
  function storedItems(sourceId, catalog) {
    const source = DISCOVER_SOURCES.find((s) => s.id === sourceId);
    // (The Codex catalog kept in files of its own is not in the record: codexCatalog / codexView answer for it.)
    if (!source || !Array.isArray(catalog?.items) || catalog.store) return [];
    if (catalog.schema === CATALOG_SCHEMA) return catalog.items;
    return catalog.items.filter((i) => i && repoOK(i.repo) && commitOK(i.commit) && typeof i.subpath === 'string' && !bundlePathProblem(i.subpath)).map((i) => ({
      id: skillItemId(sourceId, i.repo, i.subpath), kind: 'skill', sourceId, repo: i.repo, subpath: i.subpath, commit: i.commit,
      name: cleanLine(i.name, METADATA_LIMITS.name) || i.subpath.split('/').pop(), provider: source.provider,
      publisher: source.publisher ? { ...source.publisher } : { name: i.repo.split('/')[0], login: i.repo.split('/')[0] },
      license: catalog.evidence ? { text: cleanLine(i.license, 500) || source.license, declared: true } : { text: source.license, declared: false, code: source.licenseCode },
      repoUrl: `https://github.com/${i.repo}`,
    }));
  }

  /**
   * Every item kept in the record itself (every source but a Codex catalog in files of its own), of the enabled
   * sources, with an index by id; made once per record as read and per set of enabled sources.
   */
  const storedMemo = new WeakMap();
  function allStored(state) {
    const sources = settings().sources;
    const sig = sources.join(',');
    const held = storedMemo.get(state);
    if (held?.sig === sig) return held;
    const rows = [];
    const byId = new Map();
    for (const source of DISCOVER_SOURCES) {
      if (!sources.includes(source.id)) continue;
      const catalog = state.catalogs[source.id];
      for (const item of storedItems(source.id, catalog)) { const row = { item, source, catalog }; rows.push(row); if (!byId.has(item.id)) byId.set(item.id, row); }
    }
    const made = { sig, rows, byId };
    storedMemo.set(state, made);
    return made;
  }

  function findStored(itemId, state = readState()) {
    if (!isDiscoverItemId(itemId)) fail(400, 'invalid_id', 'Not a Discover item id.');
    let hit = allStored(state).byId.get(itemId) || null;
    if (!hit && isEnabled(CODEX_SOURCE_ID)) {
      const catalog = codexCatalog(state);
      const at = catalog?.index.get(itemId);
      if (at !== undefined) hit = { item: catalog.items[at], source: CODEX_SOURCE, catalog: state.catalogs[CODEX_SOURCE_ID], codex: catalog };
    }
    if (!hit) fail(404, 'item_not_found', 'That enabled catalog has no such item.');
    return hit;
  }

  // ── What the owner already has of an item ──

  /** itemId → the library skill staged from it, its installations and its newest review. */
  function libraryIndex() {
    const index = new Map();
    let skills = [];
    try { skills = service.library.listSkills().filter((s) => s.origin?.kind === 'discover'); } catch { skills = []; }
    if (!skills.length) return index;
    const installs = new Map();
    try { for (const i of service.deployer.listInstallations({ active: true })) installs.set(i.skillId, [...(installs.get(i.skillId) || []), i]); } catch { /* none readable: nothing shows as installed */ }
    const reviews = new Map();
    try { for (const r of service.reviewStates()) if (!reviews.has(r.skillId)) reviews.set(r.skillId, r); } catch { /* the queue is not readable: no review is named */ }
    for (const skill of skills) {
      let id = isDiscoverItemId(skill.origin.itemId) ? skill.origin.itemId : null;
      if (!id && typeof skill.origin.sourceId === 'string' && repoOK(skill.origin.repo)) {
        // A skill staged before items had a stable id: its source, repository and folder say which item it is.
        let subpath = typeof skill.origin.subpath === 'string' ? skill.origin.subpath : null;
        if (!subpath && skill.pointers.latest) { try { subpath = service.library.checkedRevisionFolder(skill.pointers.latest).revision.source?.subpath || null; } catch { subpath = null; } }
        if (subpath) id = skillItemId(skill.origin.sourceId, skill.origin.repo, subpath);
      }
      if (!id) continue;
      const row = { skill, installs: installs.get(skill.skillId) || [], review: reviews.get(skill.skillId) || null };
      const held = index.get(id);
      // Two library skills of one item (made before a second staging was reused): the installed one counts, else the newer.
      if (!held || row.installs.length > held.installs.length || (row.installs.length === held.installs.length && String(skill.createdAt) > String(held.skill.createdAt))) index.set(id, row);
    }
    return index;
  }

  function pluginsInstalled() {
    if (!plugins || typeof plugins.installed !== 'function') return {};
    try { return plugins.installed() || {}; } catch { return {}; }
  }

  /** Where an item stands for this owner. */
  function installStateOf(item, index, installedPlugins) {
    // An Antigravity plugin: agy's own list, as last read (lib/skills/discover-antigravity-source.js).
    if (item.kind === 'plugin' && item.sourceId === ANTIGRAVITY_SOURCE_ID) return agy.installStateOf(item);
    if (item.kind === 'plugin' && item.sourceId === CODEX_SOURCE_ID) {
      // Codex's own record, as its list said at the last refresh (or at an install made from here).
      const p = item.plugin || {};
      if (!p.installed) return { installState: 'none' };
      const update = !!(p.version && p.localVersion && p.version !== p.localVersion);
      return { installState: update ? 'update_available' : 'installed', install: { plugin: p.id, enabled: p.enabled === true, ...(p.localVersion ? { installedVersion: p.localVersion } : {}) } };
    }
    if (item.kind === 'plugin') {
      const key = item.plugin?.marketplace ? `${item.plugin.name}@${item.plugin.marketplace}` : null;
      const have = key ? installedPlugins[key] : null;
      if (!have) return { installState: 'none' };
      const installedVersion = typeof have.version === 'string' && have.version && have.version !== 'unknown' ? have.version : null;
      const update = !!(item.version && installedVersion && installedVersion !== item.version && !commitOK(installedVersion) && !/^[a-f0-9]{7,}$/.test(installedVersion));
      return { installState: update ? 'update_available' : 'installed', install: { plugin: key, ...(installedVersion ? { installedVersion } : {}) } };
    }
    const row = index.get(item.id);
    if (!row || !row.skill.revisions?.length) return { installState: 'none' };
    const { skill, installs, review } = row;
    const install = { skillId: skill.skillId, revisionId: skill.pointers.latest || null, ...(review ? { reviewId: review.reviewId, reviewState: review.state } : {}) };
    if (!installs.length) return { installState: 'staged', install };
    install.installations = installs.length;
    // Out of date when what is installed came from other bytes than the catalog lists now.
    let behind = false;
    for (const revisionId of new Set(installs.map((i) => i.sourceRevisionId))) {
      let source = null;
      try { source = service.library.checkedRevisionFolder(revisionId).revision.source; } catch { source = null; }
      if (!source) continue;
      if (item.contentDigest && source.digest) { if (source.digest !== `sha256:${item.contentDigest}`) behind = true; }
      else if (source.resolvedCommit && source.resolvedCommit !== item.commit && !item.contentDigest) behind = true;
      if (source.resolvedCommit) install.installedCommit = source.resolvedCommit;
    }
    return { installState: behind ? 'update_available' : 'installed', install };
  }

  function publicItem({ item, source, catalog }, ctx) {
    const facts = catalog?.facts || null;
    // Stars and the last push are the source repository's: a plugin kept in another repository has neither here.
    const ownRepo = item.repo === source.repo && (item.kind !== 'plugin' || item.plugin?.origin === 'local');
    const login = item.publisher?.login && ownerOK(item.publisher.login) ? item.publisher.login : null;
    const avatar = login && ctx.state.avatars[login.toLowerCase()]?.ok ? `${DISCOVER_BASE}/publishers/${login.toLowerCase()}/avatar?v=${ctx.state.avatars[login.toLowerCase()].fetchedAt}` : null;
    const publisher = { name: item.publisher?.name || source.label, official: item.publisher?.official === true };
    if (item.publisher?.url) publisher.url = item.publisher.url;
    if (avatar) publisher.avatarUrl = avatar;
    const out = {
      id: item.id, kind: item.kind, name: item.name,
      // A name that is only an id (a Codex plugin's `app-6a83…`): a page never shows it nor draws letters from it.
      ...(item.nameIsId ? { nameIsId: true } : {}),
      ...(item.displayName ? { displayName: item.displayName } : {}),
      ...(item.description ? { description: item.description } : {}),
      publisher, provider: item.provider || source.provider, source: { id: source.id, label: source.label },
      ...(item.category ? { category: item.category } : {}),
      ...(item.tags?.length ? { tags: item.tags } : {}),
      ...(item.version ? { version: item.version } : {}),
      license: item.license || { text: source.license, declared: false, code: source.licenseCode },
      ...(item.homepage ? { homepage: item.homepage } : {}),
      ...(item.repoUrl ? { repoUrl: item.repoUrl } : {}),
      // The item's own picture when it has one; else none, with the publisher's avatar to fall back on.
      icon: item.art?.icon ? `${DISCOVER_BASE}/items/${item.id}/icon?v=${item.art.icon.v}` : null,
      iconFallback: avatar,
      screenshots: (item.art?.screenshots || []).map((shot, n) => `${DISCOVER_BASE}/items/${item.id}/screenshots/${n}?v=${shot.v}`),
      ...(item.brandColor ? { brandColor: item.brandColor } : {}),
      ...(item.contains ? { contains: item.contains, ...(item.containsPartial ? { containsPartial: true } : {}) } : {}),
      ...(item.requires?.length ? { requires: item.requires } : {}),
      ...(ownRepo && facts?.pushedAt ? { updatedAt: facts.pushedAt } : {}),
      ...(ownRepo && Number.isFinite(facts?.stars) ? { stars: facts.stars } : {}),
      ...(Number.isFinite(item.size) ? { size: item.size, fileCount: item.fileCount } : {}),
      featured: false,
      ...(item.parentId ? { parentId: item.parentId } : {}),
      ...(item.children?.length ? { children: item.children } : {}),
      ...installStateOf(item, ctx.index, ctx.plugins),
      // Where it comes from, exactly: what staging pins.
      repo: item.repo, ...(item.subpath ? { subpath: item.subpath } : {}), commit: item.commit, sourceId: source.id,
      ...(item.plugin ? { plugin: item.plugin } : {}),
      // The archive a plugin is pinned to (the Antigravity marketplaces): its SHA-256 and where it is fetched from.
      ...(item.pin ? { pin: { sha256: item.pin.sha256, url: item.pin.url } } : {}),
      ...(item.unavailable ? { unavailable: item.unavailable } : {}),
    };
    return out;
  }

  function context(state) { return { state, index: libraryIndex(), plugins: pluginsInstalled() }; }

  /**
   * The featured row of the day, made once per record as read, per catalog in memory, per day and per set of
   * enabled sources (it depends on nothing a request changes).
   */
  const featuredMemo = new WeakMap();
  function featuredOf(state, others, view) {
    const day = new Date(now()).toISOString().slice(0, 10);
    const key = `${day}|${settings().sources.join(',')}`;
    const held = featuredMemo.get(state);
    if (held && held.key === key && held.view === view) return held.ids;
    const upstream = {};
    for (const source of DISCOVER_SOURCES) if (Array.isArray(state.catalogs[source.id]?.featuredIds)) upstream[source.id] = state.catalogs[source.id].featuredIds;
    // Of a Codex catalog whose own editors feature plugins, only those can be featured: the rest is not looked at.
    const codex = view ? (view.upstream.length ? view.featured : view.items) : EMPTY;
    if (view && !view.upstream.length) delete upstream[CODEX_SOURCE_ID];
    const ids = featuredIds(codex.length ? others.concat(codex) : others, { sourceOrder: DISCOVER_SOURCES.map((s) => s.id), upstream, day, hasIcon: (i) => !!i.icon });
    featuredMemo.set(state, { key, view, ids });
    return ids;
  }

  /**
   * Every item of the enabled sources as a page gets it, with the featured row and each item's place in the
   * default order. The Codex catalog's items are the ones made once for the catalog (codexView); the others are
   * made for this answer, with the owner's install state as it is now.
   * @returns {{ items: object[], featured: string[], find: (id: string) => object|null }}
   */
  function everyItem(state) {
    const ctx = context(state);
    const others = allStored(state).rows.map((row) => publicItem(row, ctx));
    const view = isEnabled(CODEX_SOURCE_ID) ? codexView(state) : null;
    const featured = featuredOf(state, others, view);
    const marks = new Map(featured.map((id, n) => [id, n]));
    const byId = new Map();
    // The others, source by source: the featured ones first (in the row's order), then official publishers, then names.
    const bySource = new Map();
    for (const item of others) {
      item.featured = marks.has(item.id);
      if (!byId.has(item.id)) byId.set(item.id, item);
      const group = bySource.get(item.source.id);
      if (group) group.push(item); else bySource.set(item.source.id, [item]);
    }
    for (const [sourceId, group] of bySource) {
      const at = DISCOVER_SOURCES.findIndex((s) => s.id === sourceId);
      const sorted = group.slice().sort((a, b) => (marks.get(a.id) ?? Infinity) - (marks.get(b.id) ?? Infinity) || Number(!!b.publisher?.official) - Number(!!a.publisher?.official) || nameOrder.compare(titleOf(a).toLowerCase(), titleOf(b).toLowerCase()) || (a.id < b.id ? -1 : 1));
      sorted.forEach((item, rank) => { item[ORDER] = [at, rank]; });
    }
    let codex = view ? view.items : EMPTY;
    // A Codex catalog without a list of its own editors is featured by the day's rule: those few lead it today.
    if (view && !view.upstream.length) {
      const picked = featured.filter((id) => view.index.has(id));
      if (picked.length) {
        codex = codex.slice();
        picked.forEach((id, n) => { const at = view.index.get(id); const copy = { ...codex[at], featured: true }; copy[ORDER] = [CODEX_AT, n - picked.length]; codex[at] = copy; byId.set(id, copy); });
      }
    }
    const find = (id) => byId.get(id) || (view && view.index.has(id) ? codex[view.index.get(id)] : null);
    return { items: codex.length ? others.concat(codex) : others, featured, find };
  }

  /** Whether the files of the Codex catalog the record names are gone (a restored data home: the cache is not in a backup). */
  const codexFilesGone = (catalog) => !!catalog?.store?.version && !codexStore.has(catalog.store.version);

  function sourceRows(state) {
    const sources = settings().sources;
    return DISCOVER_SOURCES.map((s) => {
      const catalog = state.catalogs[s.id] || {};
      const on = sources.includes(s.id);
      const gone = s.id === CODEX_SOURCE_ID && codexFilesGone(catalog);
      const checkedAt = gone ? null : catalog.checkedAt || null;
      const kept = catalog.store && !gone ? catalog.store : null;
      return {
        ...s, enabled: on, checkedAt, error: catalog.error || null,
        refreshing: refreshing.has(s.id),
        // Older than a day (or never read): opening Discover refreshes it in the background.
        stale: on && refreshable(s) && (!checkedAt || now() - checkedAt > DISCOVER_FRESH_MS),
        itemCount: !on ? 0 : kept ? kept.count : allStored(state).rows.reduce((n, row) => n + (row.source.id === s.id && !row.item.parentId ? 1 : 0), 0),
        // How many the source lists, when that is more than the catalog keeps ("N of M").
        ...(on && kept && kept.listed > kept.count ? { listedCount: kept.listed } : {}),
        ...(catalog.commit ? { commit: catalog.commit } : {}),
        ...(Number.isFinite(catalog.facts?.stars) ? { stars: catalog.facts.stars } : {}),
        ...(catalog.facts?.pushedAt ? { updatedAt: catalog.facts.pushedAt } : {}),
        ...(catalog.factsError ? { factsError: catalog.factsError } : {}),
        ...(catalog.attemptedAt ? { attemptedAt: catalog.attemptedAt } : {}),
        // The Codex source: whether Codex is here and signed in (as SynaBun knows it now), and what its last list held.
        ...(s.transport === 'codex-app-server' ? { runtime: codexRuntime() } : {}),
        // The Antigravity source: whether agy is here (it installs), its two marketplaces, what was not fetched.
        ...(s.transport === 'antigravity-marketplace' ? agy.rowExtras(catalog, on) : {}),
        ...(on && catalog.codex ? {
          codex: {
            marketplaces: catalog.codex.marketplaces || [], loadErrors: catalog.codex.loadErrors || 0,
            // Whether what each plugin holds is in the catalog (`read`), in part (`partial`), or asked of Codex
            // when a plugin's page is opened (`on_demand`: a list too long to read plugin by plugin).
            inventory: catalog.codex.inventory !== false, inventoryMode: catalog.codex.inventoryMode || (catalog.codex.inventory === false ? 'partial' : 'read'),
            remote: (catalog.codex.marketplaces || []).some((m) => m.remote === true),
            ...(catalog.codex.bytes ? { bytes: catalog.codex.bytes } : {}), ...(catalog.codex.ms ? { ms: catalog.codex.ms } : {}),
          },
          // What the refresh found of pictures, and what was fetched since (pictures named by address are fetched
          // when they are first shown): `fetches` counts since this server started.
          ...(catalog.codex.art ? { art: { ...catalog.codex.art, fetches: lazyArt.stats() } } : {}),
        } : {}),
      };
    });
  }

  /** Whether Codex is on this computer and its account signed in: never a process, never a failure. */
  function codexRuntime() {
    if (!codex || typeof codex.runtime !== 'function') return { id: 'codex', available: false, signedIn: null, reason: 'not_wired' };
    try {
      const r = codex.runtime() || {};
      return { id: 'codex', available: r.available === true, signedIn: r.signedIn === true ? true : r.signedIn === false ? false : null, ...(r.reason ? { reason: r.reason } : {}), ...(r.account ? { account: { id: r.account.id, label: r.account.label } } : {}) };
    } catch { return { id: 'codex', available: false, signedIn: null, reason: 'not_found' }; }
  }

  const DISCLOSURE = `Enabled refreshes ask ${DISCOVER_HOSTS.join(', ')} for a repository's public archive at a commit, its star count and its publishers' avatars. The Codex plugin source asks the Codex installed on this computer for its own list; a picture that list names by address is fetched only from ${CODEX_ART_HOSTS.join(', ')}, the first time it is shown. The Antigravity plugin source asks ${ANTIGRAVITY_HOSTS.join(', ')} for its two marketplace files and their logos, and for a plugin's archive when its page or its install sheet is opened. No local skill content or usage is sent. Cached metadata and badges are not security approval.`;

  /**
   * The catalog: sources, one page of items, facets, the featured row.
   * @param {object} [q] sourceId, q, provider, kind, category, publisher, installState (one value, several
   *   comma-separated, or a list), sort, order, offset, limit, children; `shelves`: the storefront's shelves too
   */
  function list({ sourceId = null, q = '', provider, kind, category, publisher, installState, sort = null, order = null, offset = 0, limit = undefined, children = false, shelves = false } = {}) {
    const state = readState();
    if (sourceId !== null && sourceId !== undefined && sourceId !== '') sourceOf(sourceId);
    const { items, featured, find } = everyItem(state);
    const filters = {
      provider: listParam(provider).filter((v) => PROVIDERS.includes(v)), kind: listParam(kind).filter((v) => KINDS.includes(v)),
      category: listParam(category), publisher: listParam(publisher), sourceId: sourceId ? [sourceId] : [],
      installState: listParam(installState).filter((v) => INSTALL_STATES.includes(v)),
    };
    const page = queryCatalog(items, { q: typeof q === 'string' ? q : '', filters, sort: SORTS.includes(sort) ? sort : null, order: order === 'desc' ? 'desc' : null, offset: Number(offset) || 0, limit: limit === undefined ? undefined : Number(limit) || undefined, children: children === true || children === 'true' || children === '1' });
    return {
      sources: sourceRows(state), ...page,
      featured: featured.map((id) => find(id)).filter(Boolean),
      ...(shelves === true || shelves === 'true' || shelves === '1' ? { shelves: storeShelves(items, { sourceShelves: STORE_SHELVES }) } : {}),
      disclosure: DISCLOSURE, freshMs: DISCOVER_FRESH_MS,
    };
  }

  // ── What a Codex plugin holds, asked when it is looked at ──

  /**
   * The remote catalog of a signed-in Codex is too long to read plugin by plugin, so its listing says nothing of
   * what a plugin holds (skills, apps, MCP servers, hooks) and needs. That is asked of Codex (plugin/read) when a
   * plugin's page or its install sheet is opened, one plugin at a time, and kept (the answers of the last few
   * hundred plugins looked at, each for a day or until the plugin's version changes).
   */
  const inventory = (() => {
    const record = localRecord(catalogDir, 'codex-inventory', {}, CODEX_INVENTORY.recordBytes);
    let all = null;
    const pending = new Map();   // itemId → the read under way
    const failed = new Map();    // itemId → when it may be asked again
    let chain = Promise.resolve();
    const load = () => { if (!all) { try { all = record.read(); } catch { all = {}; } if (!all || typeof all !== 'object' || Array.isArray(all)) all = {}; } return all; };
    function save(id, entry) {
      const kept = load();
      kept[id] = entry;
      const ids = Object.keys(kept);
      if (ids.length > CODEX_INVENTORY.kept) for (const old of ids.sort((a, b) => (kept[a].at || 0) - (kept[b].at || 0)).slice(0, ids.length - CODEX_INVENTORY.kept)) delete kept[old];
      try { record.write(kept); } catch { /* kept in memory until the next one */ }
    }
    /** What is known of an item now: `{ state: 'read', entry }`, or `loading`, `unavailable`, `unknown`. */
    function known(stored) {
      const entry = load()[stored.id];
      if (entry && (entry.v || '') === (stored.plugin?.version || '') && now() - entry.at <= CODEX_INVENTORY.freshMs) return { state: 'read', entry };
      if (pending.has(stored.id)) return { state: 'loading', ...(entry ? { entry } : {}) };
      if ((failed.get(stored.id) || 0) > now()) return { state: 'unavailable', ...(entry ? { entry } : {}) };
      return { state: 'unknown', ...(entry ? { entry } : {}) };
    }
    /** Ask Codex (or join the read under way). Resolves to the entry, or null when it could not be read. */
    function ask(stored) {
      const id = stored.id;
      if (pending.has(id)) return pending.get(id);
      if ((failed.get(id) || 0) > now() || pending.size >= CODEX_INVENTORY.pending || !codex || typeof codex.readPlugin !== 'function') return Promise.resolve(null);
      const p = stored.plugin || {};
      const run = chain.then(() => {
        if (!isEnabled(CODEX_SOURCE_ID)) return null;
        return codex.readPlugin({ pluginName: p.name, marketplace: p.marketplace, marketplacePath: stored.codex?.marketplacePath || null });
      }).then((got) => {
        if (!got?.contains) { failed.set(id, now() + CODEX_INVENTORY.retryMs); return null; }
        const entry = { at: now(), v: p.version || '', contains: got.contains, names: got.names || {}, requires: Array.isArray(got.requires) ? got.requires : [], ...(got.fullDescription ? { fullDescription: got.fullDescription } : {}) };
        failed.delete(id);
        save(id, entry);
        return entry;
      }, () => { failed.set(id, now() + CODEX_INVENTORY.retryMs); return null; })
        .finally(() => { pending.delete(id); });
      chain = run.then(() => {}, () => {});
      pending.set(id, run);
      return run;
    }
    return { known, ask, forget: () => { failed.clear(); } };
  })();
  /** Whether what a stored Codex plugin holds was left to be asked later (a list too long to read one by one). */
  const needsInventory = (row) => !!row.codex && !row.item.contains && row.catalog?.codex?.inventoryMode === 'on_demand';

  /**
   * One item, with what its detail view shows.
   * @param {string} itemId
   * @param {{ ask?: boolean }} [o] `ask`: a Codex plugin whose contents are not known yet is read from Codex in the
   *   background (the owner's own page asks; a reader's request starts no process), and a change is announced
   */
  function item(itemId, { ask = false } = {}) {
    const state = readState();
    const row = findStored(itemId, state);
    const ctx = context(state);
    // Over every enabled source, as the list does: "featured" is decided across the sources.
    const { find } = everyItem(state);
    let view = find(itemId) || publicItem(row, ctx);
    let detail = {};
    let pack = null;
    if (row.codex) { pack = codexStore.readPack(row.codex, itemId); detail = { ...(pack?.d || {}) }; }
    else { try { detail = details(row.source.id).read()[itemId] || {}; } catch { detail = {}; } }
    if (needsInventory(row)) {
      let have = inventory.known(row.item);
      if (have.state === 'unknown' && ask && codexRuntime().available) {
        inventory.ask(row.item).then(() => { try { service.announce({ type: 'discover.changed', sourceId: row.source.id, itemId }); } catch { /* nobody listens */ } });
        have = inventory.known(row.item);
      }
      if (have.entry) {
        view = { ...view, contains: have.entry.contains, ...(have.entry.requires.length ? { requires: have.entry.requires } : {}) };
        detail.containsNames = have.entry.names;
        if (have.entry.fullDescription && have.entry.fullDescription !== view.description) detail.fullDescription = have.entry.fullDescription;
      }
      detail.inventory = have.state;
    }
    // An Antigravity plugin: what its pinned archive holds, once it was read (the owner's own page has it fetched
    // and read in the background; a reader's request fetches nothing).
    if (row.source.id === ANTIGRAVITY_SOURCE_ID) {
      const more = agy.extras(row.item, { ask });
      if (more.contains) {
        const { containsPartial, ...rest } = view;
        view = { ...rest, contains: more.contains };
        detail.containsNames = more.names;
        detail.runs = more.runs; detail.runCount = more.runCount; detail.connects = more.connects;
        detail.scan = more.scan; detail.archive = more.archive;
      }
      detail.inventory = more.inventory;
      if (more.inventoryError) detail.inventoryError = more.inventoryError;
    }
    const children = (row.item.children || []).map((id) => find(id)).filter(Boolean);
    const parent = row.item.parentId ? find(row.item.parentId) || null : null;
    // Each screenshot with its size, so a page can keep its place before the picture arrives (a picture that is
    // fetched when it is first asked for has a size once it was).
    let lazy = 0;
    const shots = (row.item.art?.screenshots || []).map((shot, n) => {
      const size = shot.lazy ? lazyArt.sizeOf(pack?.a?.shots?.[lazy++], 'screenshot') : shot;
      return { src: view.screenshots[n], ...(size?.width && size?.height ? { width: size.width, height: size.height } : {}) };
    }).filter((shot) => shot.src);
    return {
      item: view,
      detail: {
        ...detail,
        ...(shots.length ? { screenshots: shots } : {}),
        license: { ...view.license, sourceTerms: row.source.license, sourceCode: row.source.licenseCode, ...(row.catalog?.evidence ? { evidence: row.catalog.evidence } : {}) },
        children, ...(parent ? { parent: { id: parent.id, kind: parent.kind, name: parent.name, ...(parent.displayName ? { displayName: parent.displayName } : {}) } } : {}),
        source: { ...sourceRows(state).find((s) => s.id === row.source.id) },
      },
    };
  }

  // ── Art ──

  function artOf(found) {
    if (!found) fail(404, 'art_not_found', 'There is no such picture.');
    return { bytes: found.bytes, type: found.type, headers: artHeaders(found.type) };
  }
  /**
   * Where a picture of an item is: in the item's own slot of the cache (read from an archive or from Codex's
   * plugin folders at a refresh), or at addresses kept with the item (fetched when it is first asked for).
   * @param {string} itemId @param {'icon'|number} slot
   * @returns {{ slot: string } | { urls: string[], use: 'icon'|'screenshot' } | null}
   */
  function artPlace(itemId, slot) {
    const row = findStored(itemId);
    const isIcon = slot === 'icon';
    if (!isIcon && (!Number.isInteger(slot) || slot < 0 || slot > 5)) return null;
    const stored = row.item.art || null;
    const record = isIcon ? stored?.icon : stored?.screenshots?.[slot];
    if (record?.lazy) {
      if (!row.codex) return null;
      const addresses = codexStore.readPack(row.codex, itemId)?.a || {};
      if (isIcon) return { urls: Array.isArray(addresses.icon) ? addresses.icon : [], use: 'icon' };
      const at = stored.screenshots.slice(0, slot).filter((shot) => shot.lazy).length;
      return { urls: [addresses.shots?.[at]].filter(Boolean), use: 'screenshot' };
    }
    return { slot: isIcon ? 'icon' : `shot${slot}` };
  }
  /** A picture as it is in the local cache now: nothing is fetched for it. */
  function cached(itemId, slot) {
    const place = artPlace(itemId, slot);
    if (!place) return null;
    if (place.slot) return art.getItem(itemId, place.slot);
    for (const url of place.urls) { const kept = art.getRemote(addressKey(url), place.use, { maxAgeMs: Infinity, now: now() }); if (kept) return kept; }
    return null;
  }
  function icon(itemId) { return artOf(cached(itemId, 'icon')); }
  function screenshot(itemId, n) { return artOf(cached(itemId, n)); }
  /**
   * A picture for the art route: from the local cache; a picture kept as an address is fetched now when it is not
   * there yet (lib/skills/discover-art-lazy.js: bounded, paced, checked), and is not had when that fails.
   * @param {string} itemId @param {'icon'|number} slot
   */
  async function picture(itemId, slot) {
    const place = artPlace(itemId, slot);
    if (!place) return artOf(null);
    if (place.slot) return artOf(art.getItem(itemId, place.slot));
    return artOf(await lazyArt.picture(place.urls, place.use));
  }
  function avatar(login) {
    const name = String(login || '').toLowerCase();
    if (!ownerOK(name) || !readState().avatars[name]?.ok) fail(404, 'art_not_found', 'There is no such picture.');
    return artOf(art.getAvatar(name));
  }

  // ── Archives ──

  const archivePath = (sourceId) => join(archivesDir, `${sourceId}.zip`);
  function keepArchive(sourceId, bytes) {
    try {
      mkdirSync(archivesDir, { recursive: true, mode: 0o700 });
      replaceFileAtomic(canonicalInside(archivesDir, archivePath(sourceId)), bytes, { mode: 0o600 });
      return true;
    } catch { return false; }
  }
  /** The archive kept at the last refresh of a source, when it is still the bytes that were kept. */
  function keptArchive(sourceId, catalog) {
    if (!catalog?.archive?.sha256) return null;
    try {
      const bytes = readConfinedFile(archivesDir, archivePath(sourceId), { maxBytes: TRANSPORT_LIMITS.archiveBytes });
      if (createHash('sha256').update(bytes).digest('hex') !== catalog.archive.sha256) return null;
      return openArchive(bytes);
    } catch { return null; }
  }
  async function download(repo, ref, etag = null) {
    if (!repoOK(repo) || !(ref === 'HEAD' || commitOK(ref))) fail(400, 'invalid_source_pin', 'A public GitHub repository and a full commit are required.');
    return transport(archiveUrl(repo, ref), { maxBytes: TRANSPORT_LIMITS.archiveBytes, timeoutMs: TRANSPORT_LIMITS.archiveTimeoutMs, accept: 'application/zip', etag });
  }
  /** The archive an item is pinned to: the one kept at refresh when it is that commit, else fetched at that commit. */
  async function archiveOf({ item, source, catalog }) {
    if (catalog?.commit === item.commit && item.repo === source.repo) {
      const kept = keptArchive(source.id, catalog);
      if (kept && kept.commit === item.commit) return kept;
    }
    enabled(source.id);   // revocation stops the next outbound request
    const got = await download(item.repo, item.commit);
    const archive = openArchive(got.bytes);
    if (archive.commit !== item.commit) fail(409, 'source_changed', 'The upstream archive is not the pinned commit.');
    return archive;
  }

  // ── Refresh ──

  // (async so that a refusal is a rejection; the refresh under way is noted before the first wait)
  async function refresh(sourceId) {
    enabled(sourceId);
    const source = sourceOf(sourceId);
    if (!refreshable(source)) fail(409, 'catalog_import_required', source.reason);
    if (!refreshing.has(sourceId)) {
      const run = runRefresh(source).finally(() => { if (refreshing.get(sourceId) === run) refreshing.delete(sourceId); });
      refreshing.set(sourceId, run);
    }
    return refreshing.get(sourceId).then(() => list({ sourceId }));
  }

  async function runRefresh(source) {
    if (source.transport === 'codex-app-server') return runCodexRefresh(source);
    if (source.transport === 'antigravity-marketplace') return agy.refresh();
    const sourceId = source.id;
    const before = readState().catalogs[sourceId] || {};
    update((state) => { state.catalogs[sourceId] = { ...state.catalogs[sourceId], attemptedAt: now() }; });
    try {
      // The repository at its newest commit, as one archive. Unchanged since the copy kept here: no body comes back.
      const kept = before.schema === CATALOG_SCHEMA && before.archive?.etag ? keptArchive(sourceId, before) : null;
      const got = await download(source.repo, 'HEAD', kept ? before.archive.etag : null);
      let next;
      if (got.notModified && kept) next = { ...before };
      else {
        if (!got.bytes) fail(502, 'source_unavailable', 'The source sent no archive. Local skills are still available.');
        next = build(source, openArchive(got.bytes), got, before);
        keepArchive(sourceId, got.bytes);
      }
      next.checkedAt = now();
      next.error = null;
      // Stars and the last push: one small request, and never a reason to lose the catalog that was just read.
      if (isEnabled(sourceId)) Object.assign(next, await facts(source, before));
      update((state) => { state.catalogs[sourceId] = { ...next, attemptedAt: state.catalogs[sourceId]?.attemptedAt || now() }; });
      if (isEnabled(sourceId)) await avatars(sourceId, next.items);
    } catch (err) {
      update((state) => { state.catalogs[sourceId] = { ...state.catalogs[sourceId], error: err.code || 'source_unavailable' }; });
      throw err;
    }
  }

  /** A catalog from an archive: its items, their art in the cache, their details beside the catalog. */
  function build(source, archive, got, before) {
    const described = source.layout === 'marketplace' ? describeMarketplace(archive, source) : describeSkillFolders(archive, source);
    const items = [];
    const detail = {};
    let budget = DETAIL_BUDGET_CHARS;
    for (const entry of described.entries) {
      const stored = { ...entry.item };
      if (entry.icon) {
        const put = art.putItem(stored.id, 'icon', entry.icon.bytes);
        if (put.ok) stored.art = { icon: { type: put.type, ...(put.width ? { width: put.width, height: put.height } : {}), v: put.sha256.slice(0, 12) } };
      }
      if (!stored.art) art.dropItem(stored.id);
      const d = { ...entry.detail };
      if (typeof d.longDescription === 'string') {
        if (d.longDescription.length > budget) { delete d.longDescription; delete d.longDescriptionSource; d.longDescriptionTruncated = true; } else budget -= d.longDescription.length;
      }
      detail[stored.id] = d;
      items.push(stored);
    }
    // What left the catalog leaves the cache.
    const ids = new Set(items.map((i) => i.id));
    for (const old of Array.isArray(before.items) ? before.items : []) if (old?.id && !ids.has(old.id) && isDiscoverItemId(old.id)) art.dropItem(old.id);
    details(source.id).write(detail);
    return {
      schema: CATALOG_SCHEMA, commit: archive.commit, items,
      archive: { sha256: archive.sha256, bytes: archive.bytes, ...(got.etag ? { etag: got.etag } : {}) },
      ...(described.marketplace ? { marketplace: described.marketplace } : {}),
      ...(before.facts ? { facts: before.facts } : {}),
    };
  }

  async function facts(source, before) {
    try {
      const got = await transport(repoFactsUrl(source.repo), { maxBytes: 2 * 1024 * 1024, timeoutMs: TRANSPORT_LIMITS.jsonTimeoutMs, etag: before.facts?.etag || null });
      if (got.notModified && before.facts) return { facts: { ...before.facts, checkedAt: now() }, factsError: null };
      const data = JSON.parse(got.bytes.toString('utf-8'));
      const out = { checkedAt: now(), ...(got.etag ? { etag: got.etag } : {}) };
      if (Number.isInteger(data?.stargazers_count) && data.stargazers_count >= 0) out.stars = data.stargazers_count;
      if (typeof data?.pushed_at === 'string' && Number.isFinite(Date.parse(data.pushed_at))) out.pushedAt = new Date(Date.parse(data.pushed_at)).toISOString();
      const description = cleanLine(data?.description, 300);
      if (description) out.description = description;
      const spdx = cleanLine(data?.license?.spdx_id, 40);
      if (spdx && spdx !== 'NOASSERTION') out.license = spdx;
      return { facts: out, factsError: null };
    } catch (err) {
      // What was known stays; the reason is kept for the source's row.
      return { ...(before.facts ? { facts: before.facts } : {}), factsError: err?.code || 'source_unavailable' };
    }
  }

  async function avatars(sourceId, items) {
    const state = readState();
    const wanted = [...new Set(items.map((i) => (ownerOK(i.publisher?.login) ? i.publisher.login.toLowerCase() : null)).filter(Boolean))]
      .filter((login) => { const have = state.avatars[login]; return !have || now() - have.fetchedAt > (have.ok ? AVATAR_FRESH_MS : AVATAR_RETRY_MS); })
      .slice(0, AVATARS_PER_REFRESH);
    if (!wanted.length) return;
    const results = {};
    let failures = 0;
    let next = 0;
    const worker = async () => {
      while (next < wanted.length && failures < 5 && isEnabled(sourceId)) {
        const login = wanted[next++];
        try {
          const got = await transport(avatarUrl(login), { maxBytes: TRANSPORT_LIMITS.avatarBytes, timeoutMs: TRANSPORT_LIMITS.avatarTimeoutMs, accept: 'image/png,image/jpeg,image/webp,image/gif' });
          const put = got.bytes ? art.putAvatar(login, got.bytes) : { ok: false };
          results[login] = { ok: put.ok === true, fetchedAt: now(), ...(put.ok ? { type: put.type } : {}) };
        } catch (err) {
          // A publisher without an avatar is remembered as such; a host that does not answer is asked again next time.
          if (err?.upstreamStatus === 404) results[login] = { ok: false, fetchedAt: now() };
          else failures++;
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (Object.keys(results).length) update((s) => { Object.assign(s.avatars, results); });
  }

  /**
   * Opening Discover: every enabled source whose catalog is over a day old (or was never read) is refreshed in the
   * background, one refresh per source at a time, and not again within half an hour of a failed attempt. Never at
   * start, never for a source that is off. The answer names the sources a refresh was started for.
   */
  function refreshStale() {
    const state = readState();
    const started = [];
    // What agy says is installed is read again when it is over a minute old (never for a reader's request).
    agy.touch();
    const sources = settings().sources;
    for (const source of DISCOVER_SOURCES) {
      if (!refreshable(source) || !sources.includes(source.id) || refreshing.has(source.id)) continue;
      const catalog = state.catalogs[source.id] || {};
      // (A Codex catalog whose files are gone, after a restore, counts as never read.)
      const gone = source.id === CODEX_SOURCE_ID && codexFilesGone(catalog);
      if (catalog.checkedAt && !gone && now() - catalog.checkedAt <= DISCOVER_FRESH_MS) continue;
      if (catalog.attemptedAt && now() - catalog.attemptedAt <= DISCOVER_RETRY_MS && (catalog.error || !catalog.checkedAt)) continue;
      started.push(source.id);
      refresh(source.id).then(() => true, () => false).then((ok) => { try { service.announce({ type: 'discover.changed', sourceId: source.id, ok }); } catch { /* nobody listens */ } });
    }
    return started;
  }

  // ── The Codex plugin catalog ──

  /**
   * What the Codex on this computer lists, as a catalog: one conversation with its app-server (plugin/list; and
   * plugin/read for each plugin only when the list is short), read, mapped and written off this thread
   * (lib/skills/discover-codex.js refreshCatalog), then named by the record and read into memory. No picture is
   * fetched: a local file is read from Codex's own plugin folders, an address is kept for the art route.
   * A failure (Codex is not installed, the account is signed out, this Codex does not know the method, no answer
   * in time, an answer that is not a list, one that is too large) keeps the catalog that was there and records
   * its code.
   */
  async function runCodexRefresh(source) {
    const sourceId = source.id;
    const before = readState().catalogs[sourceId] || {};
    update((state) => { state.catalogs[sourceId] = { ...state.catalogs[sourceId], attemptedAt: now() }; });
    try {
      if (!codex || typeof codex.refreshCatalog !== 'function') fail(424, 'codex_not_installed', 'Codex is not installed on this computer.');
      // The items of the catalog before that have pictures of their own in the cache: what leaves the list leaves it.
      const previousLocalArt = before.store ? (Array.isArray(before.codex?.localArt) ? before.codex.localArt : []) : (Array.isArray(before.items) ? before.items.filter((i) => i?.art && isDiscoverItemId(i.id)).map((i) => i.id) : []);
      const started = Date.now();
      const got = await codex.refreshCatalog({ source: structuredClone(source), storeDir: catalogDir, artDir: art.dir, previousLocalArt });
      // Switched off while Codex answered: what was written is nobody's catalog and leaves.
      if (!isEnabled(sourceId)) { codexStore.prune(before.store?.version || null); enabled(sourceId); }
      const next = {
        schema: CATALOG_SCHEMA, store: { version: got.version, count: got.count, listed: got.listed }, featuredIds: got.featuredIds, checkedAt: now(), error: null,
        codex: {
          marketplaces: got.marketplaces, loadErrors: got.loadErrors, inventory: got.inventory !== 'partial', inventoryMode: got.inventory,
          art: got.art, localArt: got.localArt, bytes: got.bytes, ms: { ...got.ms, refresh: Date.now() - started },
        },
      };
      update((state) => { state.catalogs[sourceId] = { ...next, attemptedAt: state.catalogs[sourceId]?.attemptedAt || now() }; });
      codexStore.prune(got.version);
      // (The build before kept this source's details in a record of their own: they are in the pack now.)
      if (Array.isArray(before.items)) { try { details(sourceId).write({}); } catch { /* it is read by nobody */ } }
      inventory.forget();
      // In memory before the refresh answers, without holding the thread; old pictures leave in the background.
      await ready();
      art.pruneRemoteBounded({ maxAgeMs: CODEX_ART.pruneMs, maxBytes: CODEX_ART.cacheBytes, now: now() }).catch(() => {});
    } catch (err) {
      const code = typeof err?.code === 'string' && err.code ? err.code : 'source_unavailable';
      update((state) => { state.catalogs[sourceId] = { ...state.catalogs[sourceId], error: code }; });
      // A failure of the conversation with Codex answers with the status of its kind.
      if (isCodexFailure(err) && typeof err.status !== 'number') throw Object.assign(new Error(err.message), { status: codexFailureStatus(code), code, ...(err.method ? { method: err.method } : {}) });
      throw err;
    }
  }

  // ── An owner-imported catalog ──

  function importCatalog(sourceId, entries) {
    enabled(sourceId);
    const source = sourceOf(sourceId);
    if (!Array.isArray(entries) || entries.length > 500) fail(400, 'invalid_catalog', 'A catalog has at most 500 pinned entries.');
    const detail = {};
    const seen = new Set();
    const items = entries.map((e, n) => {
      if (!e || typeof e !== 'object' || Array.isArray(e) || !repoOK(e.repo) || !commitOK(e.commit) || bundlePathProblem(e.subpath) || typeof e.license !== 'string' || !e.license || e.license.length > 500) fail(400, 'invalid_catalog', 'Each entry needs repo, full commit, safe subpath and declared license.');
      if (sourceId === 'clawhub' && e.license !== 'MIT-0') fail(422, 'license_conflict', 'ClawHub content must carry MIT-0 terms.');
      const meta = importedMetadata(e);
      if (meta.problem) fail(400, 'invalid_catalog', `Entry ${n + 1}: "${String(meta.problem).slice(0, 60)}" is not a field of a catalog entry, or its value is not allowed (text within its length, https addresses, a path inside the folder).`, { field: meta.problem, entry: n });
      const id = skillItemId(sourceId, e.repo, e.subpath);
      if (seen.has(id)) fail(400, 'invalid_catalog', `Entry ${n + 1} names a folder the catalog already lists.`, { entry: n });
      seen.add(id);
      const owner = e.repo.split('/')[0];
      const { publisher, iconPath, ...fields } = meta.fields;
      if (Object.keys(meta.detail).length) detail[id] = meta.detail;
      return {
        id, kind: 'skill', sourceId, repo: e.repo, commit: e.commit, subpath: e.subpath,
        ...fields, name: fields.name || e.subpath.split('/').pop(),
        provider: source.provider,
        // The publisher is a claim of the catalog's: never "official".
        publisher: { name: publisher?.name || owner, ...(publisher?.url ? { url: publisher.url } : { url: `https://github.com/${owner}` }), login: owner, official: false },
        license: { text: e.license, declared: true },
        repoUrl: `https://github.com/${e.repo}/tree/${e.commit}/${e.subpath.split('/').map(encodeURIComponent).join('/')}`,
        ...(iconPath ? { iconPath } : {}),
      };
    });
    const before = readState().catalogs[sourceId] || {};
    const ids = new Set(items.map((i) => i.id));
    for (const old of Array.isArray(before.items) ? before.items : []) if (old?.id && isDiscoverItemId(old.id) && !ids.has(old.id)) art.dropItem(old.id);
    details(sourceId).write(detail);
    update((state) => { state.catalogs[sourceId] = { schema: CATALOG_SCHEMA, items, checkedAt: now(), error: null, evidence: 'owner-imported catalog; unverified publisher claim' }; });
    return list({ sourceId });
  }

  // ── Staging ──

  /** One thing at a time per item: a second Get while the first is on its way waits for it, then reuses its result. */
  function serial(itemId, fn) {
    const before = busyItems.get(itemId) || Promise.resolve();
    const run = before.then(fn, fn);
    const held = run.then(() => {}, () => {});
    busyItems.set(itemId, held);
    held.then(() => { if (busyItems.get(itemId) === held) busyItems.delete(itemId); });
    return run;
  }

  /** The files of a skill's folder at its pinned commit, complete, or a refusal before anything is made. */
  function folderOf(archive, entry) {
    const selected = archive.under(entry.subpath);
    const rel = (f) => f.path.slice(entry.subpath.length + 1);
    if (!selected.length || selected.length > METADATA_LIMITS.stageFiles || selected.some((f) => f.link || f.unsafe || bundlePathProblem(rel(f)))) fail(422, 'unsafe_source', 'The source is empty, too large, or contains links or unsupported paths.');
    if (selected.reduce((n, f) => n + f.size, 0) > METADATA_LIMITS.stageBytes) fail(413, 'source_limit', 'The skill is larger than the staging limit.');
    const mark = folderMark(selected, entry.subpath);
    if (entry.contentDigest && mark !== entry.contentDigest) fail(409, 'source_changed', 'The upstream folder is not what the catalog listed. Refresh the catalog.');
    const files = [];
    let size = 0;
    for (const f of selected) {
      const bytes = archive.read(f.path, 8 * 1024 * 1024);
      size += bytes.length;
      if (size > METADATA_LIMITS.stageBytes) fail(413, 'source_limit', 'The skill is larger than the staging limit.');
      files.push({ path: rel(f), bytes, executable: f.executable });
    }
    // The repository's license is evidence too; it is kept beside a skill that has no LICENSE of its own.
    if (!selected.some((f) => /\/LICENSE(?:\.[^/]+)?$/i.test(f.path))) {
      const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].find((name) => archive.has(name));
      if (license) files.push({ path: 'LICENSE.upstream', bytes: archive.read(license, 2 * 1024 * 1024), executable: false });
    }
    return { files, mark };
  }

  function stage(itemId, author) { return serial(String(itemId), () => stageNow(itemId, author)); }

  async function stageNow(itemId, author) {
    const row = findStored(itemId);
    const entry = row.item;
    enabled(entry.sourceId);
    if (entry.kind !== 'skill') fail(400, 'not_a_skill', 'A plugin is installed by its own assistant, not staged as a skill.');
    const licenseText = entry.license?.text || row.source.license;
    const provenance = { id: entry.id, sourceId: entry.sourceId, repo: entry.repo, subpath: entry.subpath, commit: entry.commit, name: entry.name, license: licenseText };
    const held = libraryIndex().get(entry.id)?.skill || null;
    const latest = held?.pointers.latest ? await service.library.getRevision(held.pointers.latest) : null;

    let revision = null;
    let skill = held;
    let stagingId = null;
    let created = false;
    // The same bytes as the catalog lists are in the library already: nothing is fetched and nothing is made.
    if (latest && entry.contentDigest && latest.source?.digest === `sha256:${entry.contentDigest}`) revision = latest;
    else {
      const archive = await archiveOf(row);
      const { files, mark } = folderOf(archive, entry);
      if (!entry.contentDigest || entry.iconPath) enrichImported(row, archive, mark);
      const name = readHeadOf(files).parsed.data?.name;
      const read = readBundle(buildBundle({ type: 'skill', name, files, dirs: [] }).bundle);
      const digest = folderDigest({ files: read.files, dirs: read.dirs });
      if (latest && latest.contentDigest === digest) revision = latest;
      else {
        // A catalog's files are scanned off the server's thread, here and before the library takes them.
        const scan = await service.scanFolderAsync(read, { name, digest });
        stagingId = staging.stage(read, { provenance, scan, license: licenseText });
        const staged = staging.load(stagingId);
        const source = { kind: 'github', uri: `https://github.com/${entry.repo}`, subpath: entry.subpath, requestedRef: entry.commit, resolvedCommit: entry.commit, stagingId, digest: `sha256:${mark}` };
        const origin = { kind: 'discover', sourceId: entry.sourceId, repo: entry.repo, subpath: entry.subpath, itemId: entry.id, license: licenseText };
        if (held) {
          revision = await service.library.putRevision(held.skillId, { files: staged.files, dirs: staged.dirs, parentRevisionId: latest?.revisionId || null, source, author, note: `Discover: ${entry.repo}@${entry.commit.slice(0, 12)}` });
        } else {
          const made = await service.library.createSkill({ name, files: staged.files, dirs: staged.dirs, source, author, origin });
          skill = made.skill;
          revision = made.revision;
          created = true;
        }
        service.announce({ type: 'revision.created', skillId: skill.skillId, revisionId: revision.revisionId });
      }
    }
    skill = service.library.getSkill(skill.skillId);
    stagingId = stagingId || revision.source?.stagingId || null;
    const { files } = await service.library.readRevisionFiles(revision.revisionId);
    const installName = (() => { try { return readHeadOf(files).parsed.data?.name || skill.name; } catch { return skill.name; } })();
    // Waited for off the thread: the review that is submitted below reads the same scan and finds it.
    const scan = await service.scanFolderAsync({ files }, { name: installName, digest: revision.contentDigest, skill });

    // A revision the owner approved before needs no second review; anything else waits in the queue, once.
    let reviewId = null;
    let reviewState = null;
    if (skill.pointers.approved === revision.revisionId) {
      const approval = service.reviewStates({ skillId: skill.skillId }).find((r) => r.submittedRevisionId === revision.revisionId && ['approved', 'publishing', 'published', 'partial', 'publish_failed'].includes(r.state));
      reviewId = approval?.reviewId || null;
      reviewState = approval?.state || 'approved';
    } else {
      const review = await service.submitReview({ revisionId: revision.revisionId, author, assumptions: [`License: ${licenseText}. Publisher claims need review.`], releaseNotes: `Discovered from ${entry.repo}@${entry.commit}:${entry.subpath}. Inert staging ${stagingId || 'kept from an earlier staging'}.` });
      reviewId = review.review.reviewId;
      reviewState = review.review.state;
    }
    return { stagingId, skillId: skill.skillId, revisionId: revision.revisionId, reviewId, reviewState, scan, provenance, installed: false, created, reused: !created && !!held };
  }

  /** An imported entry says little: once its archive is read, its own SKILL.md and icon fill what the catalog left out. */
  function enrichImported(row, archive, mark) {
    const { item: entry, source } = row;
    try {
      const described = describeSkill(archive, { source: { ...source, repo: entry.repo, publisher: entry.publisher }, subpath: entry.subpath });
      const iconFound = findIcon(archive, entry.subpath, entry.iconPath ? [entry.iconPath] : []);
      const put = iconFound ? art.putItem(entry.id, 'icon', iconFound.bytes) : null;
      update((state) => {
        const stored = state.catalogs[source.id]?.items?.find((i) => i.id === entry.id);
        if (!stored || state.catalogs[source.id].schema !== CATALOG_SCHEMA) return;
        stored.contentDigest = mark;
        if (!stored.description && described?.item.description) stored.description = described.item.description;
        if (described && !Number.isFinite(stored.size)) { stored.size = described.item.size; stored.fileCount = described.item.fileCount; }
        if (put?.ok) stored.art = { icon: { type: put.type, ...(put.width ? { width: put.width, height: put.height } : {}), v: put.sha256.slice(0, 12) } };
      });
      if (described) {
        const record = details(source.id);
        const all = record.read();
        all[entry.id] = { ...described.detail, ...(all[entry.id] || {}) };
        record.write(all);
      }
    } catch { /* what the catalog said stays */ }
  }

  // ── The store's one sheet ──

  async function availableTargets(skillId) {
    let roots = [];
    try { roots = (await service.catalogScan()).roots || []; } catch { roots = []; }
    const all = installTargets({ roots, config: service.getConfig(), projects: [] });
    let skill = null;
    try { skill = service.getSkill(skillId); } catch { skill = null; }
    const view = service.assistantsView();
    const chosen = defaultTargets(all, { skill, row: null, assistants: view.effective });
    // Which runtimes are on this computer, as the host knows it (null: it does not say), and what each target has of
    // the skill now: a sheet says both, so a skill installed for one runtime can be added to another from the store.
    const here = Array.isArray(view.installed) ? view.installed : null;
    const facts = new Map(all.map((t) => [t.key, { exists: t.status === 'ok', installed: !here || t.runtime === 'agents' ? null : here.includes(t.runtime), state: targetState(t, { skill, row: null }).state }]));
    return { all, chosen, facts };
  }

  function pluginSheet(row, state) {
    const entry = row.item;
    const runtime = (() => {
      if (!plugins || typeof plugins.runtime !== 'function') return { id: 'claude', available: false, reason: 'not_wired' };
      try { const r = plugins.runtime() || {}; return { id: 'claude', available: r.available === true, ...(r.available === true ? {} : { reason: r.reason || 'not_found' }) }; } catch { return { id: 'claude', available: false, reason: 'not_found' }; }
    })();
    const installable = !!(entry.plugin?.listed && entry.plugin?.marketplace);
    const key = installable ? `${entry.plugin.name}@${entry.plugin.marketplace}` : null;
    // What the owner confirms: this plugin of this marketplace, as the catalog lists it now.
    const confirmDigest = createHash('sha256').update(`plugin-install:${entry.id}:${row.source.repo}:${key}:${entry.commit}`).digest('hex');
    const ctx = context(state);
    return {
      kind: 'plugin', item: publicItem(row, ctx), runtime, installable,
      marketplace: { name: entry.plugin?.marketplace || null, source: `https://github.com/${row.source.repo}` },
      ...(key ? { plugin: key, command: ['claude', 'plugin', 'install', key, '--scope', 'user'] } : {}),
      contains: entry.contains || null,
      license: entry.license || { text: row.source.license, declared: false, code: row.source.licenseCode },
      // Claude Code fetches the marketplace itself, at its newest commit: SynaBun does not pin or scan a plugin.
      pinned: false, scanned: false,
      confirmDigest,
    };
  }

  /**
   * The sheet of a Codex plugin: what is asked of Codex (plugin/install of this plugin, in this account, named as
   * the request names it), whether Codex is here and signed in, what Codex says the plugin holds and needs (from
   * the listing, or read from Codex for this plugin when the listing is too long to say), what its sign-in policy
   * means, and the digest the owner's confirmation carries. Codex fetches and keeps the plugin itself: SynaBun does
   * not pin or scan it.
   */
  function codexSheet(row, state) {
    const entry = row.item;
    const p = entry.plugin || {};
    const runtime = codexRuntime();
    const account = runtime.account || { id: 'default', label: 'Default' };
    const installable = !entry.unavailable && p.listed === true && typeof p.id === 'string';
    let detail = {};
    if (row.codex) detail = codexStore.readPack(row.codex, entry.id)?.d || {};
    else { try { detail = details(row.source.id).read()[entry.id] || {}; } catch { detail = {}; } }
    // What the plugin holds: the catalog's own word, else what Codex answered for this plugin (prepare asked).
    const read = needsInventory(row) ? inventory.known(entry) : null;
    const contains = entry.contains || read?.entry?.contains || null;
    const containsNames = detail.containsNames || read?.entry?.names || null;
    const requires = entry.requires || read?.entry?.requires || [];
    // What the owner confirms: this plugin, in this account, as Codex listed it.
    const confirmDigest = createHash('sha256').update(`codex-plugin-install:${entry.id}:${p.id}:${account.id}:${p.version || ''}:${p.localVersion || ''}:${p.installPolicy || ''}:${p.authPolicy || ''}`).digest('hex');
    return {
      kind: 'plugin', item: publicItem(row, context(state)),
      runtime: { id: 'codex', available: runtime.available, signedIn: runtime.signedIn, ...(runtime.reason ? { reason: runtime.reason } : {}) },
      account: { id: account.id, label: account.label },
      installable, ...(entry.unavailable ? { unavailable: entry.unavailable } : {}),
      // The request as it is sent: a plugin of a remote marketplace is named by that marketplace's name; one of a
      // marketplace kept on this computer by the marketplace's file, which is a local path and is not shown.
      ...(typeof p.id === 'string' ? { plugin: p.id, request: { method: 'plugin/install', plugin: p.id, params: codexRequestParams({ marketplacePath: entry.codex?.marketplacePath || null, marketplace: p.marketplace, pluginName: p.name }) } } : {}),
      marketplace: { name: p.marketplace || null, remote: p.origin === 'remote' || !entry.codex?.marketplacePath, ...(detail.codex?.marketplace?.displayName ? { displayName: detail.codex.marketplace.displayName } : {}) },
      contains, ...(containsNames ? { containsNames } : {}),
      requires,
      // Whether what it holds is known: `read`, or why not (`unavailable`: Codex did not say; `unknown`: not asked).
      ...(read ? { inventory: read.entry ? 'read' : read.state === 'loading' ? 'unknown' : read.state } : {}),
      ...(p.authPolicy ? { authPolicy: p.authPolicy } : {}), ...(p.capabilities?.length ? { capabilities: p.capabilities } : {}),
      // Codex marks a plugin whose installation it wants shown to the person before it happens: this sheet is that.
      ...(p.interstitial ? { interstitial: true } : {}),
      license: entry.license || { text: row.source.license, declared: false, code: row.source.licenseCode },
      pinned: false, scanned: false,
      confirmDigest,
    };
  }

  /**
   * "Get": everything one install sheet shows. A skill is staged (or its staged copy reused), scanned and put in
   * the Review queue exactly as Stage for review does, and a plan is made for the targets named (or the owner's
   * assistants); nothing is installed. A plugin answers what it holds and whether Claude Code is here to install it.
   * @param {string} itemId @param {{ targets?: object[]|null, author: object }} o
   */
  async function prepare(itemId, { targets = null, author }) {
    const state = readState();
    const row = findStored(itemId, state);
    enabled(row.source.id);
    if (row.item.kind === 'plugin' && row.source.transport === 'codex-app-server') {
      // A plugin of a list too long to have been read one by one: Codex is asked what this one holds, for a
      // bounded while, so that the sheet can say it. The sheet is shown either way.
      if (needsInventory(row) && inventory.known(row.item).state !== 'read' && codexRuntime().available) {
        let timer;
        await Promise.race([inventory.ask(row.item), new Promise((done) => { timer = setTimeout(done, CODEX_INVENTORY.sheetWaitMs); timer.unref?.(); })]);
        clearTimeout(timer);
      }
      return codexSheet(row, readState());
    }
    // An Antigravity plugin: its archive is fetched, compared with its pin, read and scanned for this sheet.
    if (row.item.kind === 'plugin' && row.source.id === ANTIGRAVITY_SOURCE_ID) {
      const sheet = await agy.sheet(row.item, publicItem(row, context(state)));
      // (Reading the archive may have given the item a picture: the sheet shows the item as it is now.)
      const fresh = readState();
      return { ...sheet, item: publicItem(findStored(itemId, fresh), context(fresh)) };
    }
    if (row.item.kind === 'plugin') return pluginSheet(row, state);
    const staged = await stage(itemId, author);
    const { all, chosen, facts } = await availableTargets(staged.skillId);
    const named = Array.isArray(targets) && targets.length ? targets : all.filter((t) => chosen.has(t.key)).map((t) => wholeTarget(t.target));
    let plan = null;
    let planError = null;
    if (named.length) {
      try { plan = await service.installPlan({ revisionId: staged.revisionId, targets: named }); }
      catch (err) { if (Array.isArray(targets) && targets.length) throw err; planError = { code: err?.code || 'plan_failed', message: String(err?.message || err).slice(0, 300) }; }
    }
    const fresh = readState();
    const again = findStored(itemId, fresh);
    const license = again.item.license || { text: again.source.license, declared: false, code: again.source.licenseCode };
    return {
      kind: 'skill', item: publicItem(again, context(fresh)),
      staged: { skillId: staged.skillId, revisionId: staged.revisionId, reviewId: staged.reviewId, reviewState: staged.reviewState, stagingId: staged.stagingId, created: staged.created, reused: staged.reused },
      scan: { status: staged.scan.status, gate: staged.scan.gate, digest: staged.scan.digest, counts: staged.scan.counts, coverage: { complete: staged.scan.coverage?.complete !== false }, engine: staged.scan.engine, engineVersion: staged.scan.engineVersion, policy: staged.scan.policy, findings: (staged.scan.findings || []).slice(0, 50) },
      license: { ...license, sourceTerms: again.source.license, ...(again.catalog?.evidence ? { evidence: again.catalog.evidence } : {}), upstreamFile: (() => { try { return service.library.checkedRevisionFolder(staged.revisionId).files.some((f) => f.path === 'LICENSE.upstream'); } catch { return false; } })() },
      targets: {
        available: all.map((t) => ({ key: t.key, target: wholeTarget(t.target), runtime: t.runtime, scope: t.scope, accountId: t.accountId, accountLabel: t.accountLabel, path: t.path, off: !!t.off, shared: !!t.shared, runtimes: t.runtimes, ...facts.get(t.key), selected: named.some((n) => keyOf(n) === t.key) })),
        selected: named,
      },
      plan, ...(planError ? { planError } : {}),
    };
  }
  const keyOf = (t) => (t?.scope === 'project' ? `${t.runtime}:project:${t.projectPath}` : `${t?.runtime}:user:${t?.accountId || 'default'}`);

  /**
   * "Install": the owner's confirming call. A skill: the review prepare made is approved (as Review's Approve does:
   * the same check of the scan, the same pointer) and exactly the plan that was shown is installed (its digest, the
   * decisions per target). A plugin: Claude Code installs it, after the owner confirmed what prepare showed.
   */
  async function install(itemId, body = {}) {
    const state = readState();
    const row = findStored(itemId, state);
    enabled(row.source.id);
    if (row.item.kind === 'plugin' && row.source.transport === 'codex-app-server') return serial(String(itemId), () => installCodexPlugin(itemId, body));
    if (row.item.kind === 'plugin' && row.source.id === ANTIGRAVITY_SOURCE_ID) {
      const out = await agy.install(row.item, body);
      const fresh = readState();
      return { ...out, item: publicItem(findStored(itemId, fresh), context(fresh)) };
    }
    if (row.item.kind === 'plugin') return installPlugin(row, state, body);
    const { revisionId, reviewId = null, targets, planDigest, decisions } = body;
    const held = libraryIndex().get(itemId)?.skill || null;
    if (!held || !held.revisions.includes(revisionId)) fail(409, 'prepare_required', 'Prepare this item first: that version is not the one staged from it.');
    const queue = service.reviewStates({ skillId: held.skillId }).filter((r) => r.submittedRevisionId === revisionId);
    // The review this confirmation answers: the one named, else the one waiting for this version (the queue never
    // keeps a submission pending for a version the owner installed from here).
    const review = reviewId ? queue.find((r) => r.reviewId === reviewId) : queue.find((r) => r.state === 'pending') || null;
    if (reviewId && !review) fail(409, 'prepare_required', 'Prepare this item first: that review is not of this version.');
    if (review?.state === 'pending') await service.decideReview(review.reviewId, { decision: 'approve', reason: 'Approved from Discover\'s install sheet.', by: { kind: 'owner' } });
    const out = await service.install({ revisionId, targets, planDigest, decisions, principal: { kind: 'owner' }, reviewId: review?.reviewId || null });
    const fresh = readState();
    return { kind: 'skill', ok: out.ok, partial: out.partial, results: out.results, plan: out.plan, item: publicItem(findStored(itemId, fresh), context(fresh)) };
  }

  async function installPlugin(row, state, body) {
    const sheet = pluginSheet(row, state);
    if (!sheet.installable) fail(409, 'plugin_not_listed', 'The marketplace does not list this plugin by name, so Claude Code cannot install it from there.');
    if (body.confirmDigest !== sheet.confirmDigest) fail(409, 'confirm_changed', 'The catalog changed since this was shown: look at it again.', { confirmDigest: sheet.confirmDigest });
    if (!sheet.runtime.available || typeof plugins?.install !== 'function') fail(424, 'plugin_runtime_unavailable', 'Claude Code is not installed on this computer: its command line installs plugins.', { runtime: sheet.runtime });
    const result = await plugins.install({ marketplaceSource: sheet.marketplace.source, marketplaceName: row.item.plugin.marketplace, pluginName: row.item.plugin.name });
    if (!result?.ok) {
      if (result?.notFound) fail(424, 'plugin_runtime_unavailable', 'Claude Code is not installed on this computer: its command line installs plugins.', { runtime: { id: 'claude', available: false, reason: 'not_found' } });
      fail(502, 'plugin_install_failed', 'Claude Code did not install the plugin.', { detail: String(result?.error || '').slice(0, 2000) });
    }
    try { service.announce({ type: 'discover.changed', sourceId: row.source.id, itemId: row.item.id }); } catch { /* nobody listens */ }
    const fresh = readState();
    return { kind: 'plugin', ok: true, plugin: sheet.plugin, alreadyInstalled: result.alreadyInstalled === true, item: publicItem(findStored(row.item.id, fresh), context(fresh)) };
  }

  /**
   * A Codex plugin, on the owner's confirming call: Codex's own plugin/install, of the plugin its list names now,
   * in the account the sheet showed. Nothing is asked of Codex before the confirmation matches.
   */
  async function installCodexPlugin(itemId, body) {
    const state = readState();
    const row = findStored(itemId, state);
    enabled(row.source.id);
    const sheet = codexSheet(row, state);
    const runtimeGone = (reason) => fail(424, 'plugin_runtime_unavailable', reason === 'signed_out' ? 'Codex is signed out: sign in to it first.' : reason === 'method_unknown' ? 'This Codex does not install plugins this way: update Codex.' : 'Codex is not installed on this computer: it installs its own plugins.', { runtime: { id: 'codex', available: reason !== 'not_found' && reason !== 'not_wired', signedIn: reason === 'signed_out' ? false : sheet.runtime.signedIn, reason } });
    const unavailable = (reason) => fail(409, 'plugin_unavailable', 'Codex says this plugin cannot be installed here.', { reason: reason || 'install_not_available' });
    if (!sheet.installable) unavailable(row.item.unavailable);
    if (body.confirmDigest !== sheet.confirmDigest) fail(409, 'confirm_changed', 'The catalog changed since this was shown: look at it again.', { confirmDigest: sheet.confirmDigest });
    if (!codex || typeof codex.install !== 'function' || !sheet.runtime.available) runtimeGone(sheet.runtime.reason === 'not_wired' ? 'not_wired' : 'not_found');
    if (sheet.runtime.signedIn === false) runtimeGone('signed_out');
    let result;
    const p = row.item.plugin;
    try { result = await codex.install({ pluginId: p.id, pluginName: p.name, marketplace: p.marketplace, marketplacePath: row.item.codex?.marketplacePath || null }); }
    catch (err) {
      if (err?.code === 'codex_not_installed') runtimeGone('not_found');
      if (err?.code === 'codex_not_signed_in') runtimeGone('signed_out');
      if (err?.code === 'codex_method_unknown') runtimeGone('method_unknown');
      if (err?.code === 'plugin_not_listed') fail(409, 'plugin_not_listed', 'Codex does not list this plugin any more. Refresh the catalog.');
      if (err?.code === 'plugin_unavailable') unavailable(err.reason);
      fail(502, 'plugin_install_failed', 'Codex did not install the plugin.', { runtime: { id: 'codex', available: true }, detail: String(err?.rpcMessage || err?.message || err || '').slice(0, 2000), ...(typeof err?.code === 'string' ? { cause: err.code } : {}) });
    }
    if (!result?.ok) fail(502, 'plugin_install_failed', 'Codex did not install the plugin.', { runtime: { id: 'codex', available: true }, detail: '' });
    // Codex's record now has it: the kept list says so until the next refresh reads it again.
    const mark = (stored) => { if (stored?.plugin) { stored.plugin.installed = true; stored.plugin.enabled = true; } };
    const version = readState().catalogs[row.source.id]?.store?.version;
    if (version) { codexStore.patch(version, (items, index) => mark(items[index.get(row.item.id)])); await ready(); }
    else update((s) => mark(s.catalogs[row.source.id]?.items?.find((i) => i.id === row.item.id)));
    try { service.announce({ type: 'discover.changed', sourceId: row.source.id, itemId: row.item.id }); } catch { /* nobody listens */ }
    const fresh = readState();
    return {
      kind: 'plugin', ok: true, plugin: sheet.plugin, runtime: 'codex', account: sheet.account, alreadyInstalled: result.alreadyInstalled === true,
      appsNeedingAuth: Array.isArray(result.appsNeedingAuth) ? result.appsNeedingAuth : [], ...(result.authPolicy ? { authPolicy: result.authPolicy } : {}),
      item: publicItem(findStored(row.item.id, fresh), context(fresh)),
    };
  }

  function manage(itemId, action, digest, confirm) {
    const row = findStored(itemId, readState());
    enabled(row.source.id);
    if (row.source.id !== ANTIGRAVITY_SOURCE_ID) fail(400, 'invalid_action', 'Only Antigravity plugins support this action.');
    return agy.manage(row.item, action, digest, confirm);
  }

  return { manage, list, item, icon, screenshot, picture, avatar, ready, refresh, refreshStale, importCatalog, stage, prepare, install, refreshingNow: () => [...refreshing.keys()], antigravityInstalled: () => agy.refreshInstalled(), paths: { cacheDir, archivesDir, catalogDir, antigravity: agy.paths } };
}
