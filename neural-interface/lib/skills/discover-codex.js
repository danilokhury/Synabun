// ── Discover: the Codex plugin catalog ──
// The plugins Codex itself lists: `plugin/list` of the Codex app-server (and `plugin/read` for what one holds), asked
// of the Codex installed on this computer, under one of SynaBun's Codex accounts, through one bounded conversation
// (lib/codex-app-server-oneshot.js; server.js hands in `session`). SynaBun asks no network host for this catalog:
// Codex does, as it would for its own plugin screen.
//
// Read on codex-cli 0.172.0 (2026-12-02), whose plugin shapes are those of the 0.160.0 schema kept in
// tests/fixtures/codex-app-server-0.160.0.json (only descriptions were added since):
//   - `plugin/list {}` answers `{ marketplaces: [{ name, path, interface: { displayName }, plugins: [PluginSummary] }],
//     marketplaceLoadErrors, featuredPluginIds }`. A signed-out Codex lists its curated marketplace
//     (`openai-api-curated`, "Codex official", a checkout under `CODEX_HOME/.tmp/plugins`); naming remote
//     `marketplaceKinds` without ChatGPT is refused (`chatgpt authentication required for remote plugin catalog`).
//   - A home Codex has just made answers an empty list for a few seconds while it fetches that checkout.
//   - `logo`, `composerIcon` and `screenshots` are absolute paths inside Codex's own plugin folders; `logoUrl` and
//     `screenshotUrls` are addresses (empty for the curated marketplace: the remote catalog fills them).
//   - `plugin/read { marketplacePath, pluginName }` adds `description`, `skills`, `apps`, `mcpServers`, `hooks`.
//   - A plugin that is not there is `-32600 plugin \`x\` was not found in marketplace \`y\``.
//
// Signed in to ChatGPT (read on the owner's computer the same day, sample kept in
// tests/fixtures/codex-app-server-0.172.0-plugins-signed-in.sample.json) the same request answers something else:
//   - one marketplace, `openai-curated-remote` ("OpenAI Curated Remote", no path: its plugins are named to Codex by
//     `remoteMarketplaceName`), with 14,146 plugins in one answer of 39.4 MB after about 20 s, no paging, in the
//     catalog's own order; 23 `featuredPluginIds`; 8 installed.
//   - Every plugin has `interface.displayName`; 5,270 have a name that is only an id
//     (`app-6a83901dde988191b3f3cefdcc19acfa`): the display name is the title, such a name is never shown.
//   - Pictures are addresses, not paths: 33,841 on files.openai.com (signed, long-lived, served to anybody), 403 on
//     chatgpt.com (they need the account's credential: never asked), one on a developer's own host.
// So a refresh neither reads every plugin (plugin/read for 14,000 is not possible: what one holds is read when its
// page or its install sheet is opened) nor fetches a picture (the art route fetches one the first time it is asked
// for: lib/skills/discover-art-lazy.js), and the answer is parsed and written off the server's thread
// (lib/skills/discover-codex-refresh.js).
//
// Everything a listing says was written by somebody else: it is kept as text and numbers, each value by its type,
// cleaned and cut to a length (lib/skills/discover-metadata.js); an address is kept only when it is https; a local
// path is never shown, and is read only as a picture, only from inside Codex's own plugin folders, with every link
// resolved first (`readCodexArtFile`). A value that is missing stays absent.

import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { readConfinedFile } from '../confined-fs.js';
import { CodexAppServerError, codexMalformed } from '../codex-app-server-oneshot.js';
import { cleanLine, cleanText, cleanUrl, cleanTags, cleanColor, githubRepoOf, pluginItemId, METADATA_LIMITS } from './discover-metadata.js';
import { ART_LIMITS, createArtCache } from './discover-art.js';
import { discoverUrlProblem, CODEX_ART_HOSTS } from './discover-transport.js';
import { createCodexCatalogStore, newCatalogVersion } from './discover-codex-store.js';
import { runCodexCatalogWorker } from './discover-codex-refresh.js';

export const CODEX_SOURCE_ID = 'codex-plugins';
export const CODEX_PLUGIN_LIMITS = Object.freeze({
  marketplaces: 64,
  // How many plugins a catalog keeps. Codex listed 14,146 on 2026-12-02 and every one is kept; this is the room
  // left for the list to grow, not a page size. Past it the catalog's own order decides, with every featured and
  // every installed plugin kept first, and the source's row says "N of M".
  items: 60_000,
  listTimeoutMs: 90_000,      // plugin/list (a signed-in Codex took about 20 s for its remote catalog)
  readTimeoutMs: 8_000,       // one plugin/read of a refresh
  readBudgetMs: 25_000,       // every plugin/read of a refresh together: what is not read by then has no inventory
  // A list this short is read plugin by plugin at the refresh (the signed-out, curated one: 51). A longer one is
  // not: what a plugin holds is asked when its page or its sheet is opened (`readPlugin`).
  eagerReads: 100,
  readOneTimeoutMs: 20_000,   // plugin/read for one plugin's page (Codex may ask its catalog for it)
  syncWaitMs: 15_000,         // how long an empty list of a new home is asked again
  syncPollMs: 1_500,
  catalogTimeoutMs: 140_000,  // the whole conversation of a refresh
  installTimeoutMs: 180_000,  // plugin/install
  // What a refresh reads from Codex: the remote catalog was one line of 39.4 MB, and it grows. Four times that.
  maxBytes: 192 * 1024 * 1024,
  // Every other conversation (one plugin read, one install) is small.
  smallMaxBytes: 16 * 1024 * 1024,
  pathChars: 1024, apps: 30, names: 100, capabilities: 12, prompts: 3, promptChars: 512, screenshotCandidates: 12,
  localArtIds: 2000,          // how many items with pictures of their own in the cache a catalog remembers
  hostsListed: 10,
});
/** The marketplaces that are Codex's own: only a plugin of one of them can have an official publisher. */
export const CODEX_OWN_MARKETPLACES = Object.freeze(['openai-curated', 'openai-api-curated', 'openai-bundled', 'openai-curated-remote']);
/** Why the listing says a plugin cannot be installed (an item's `unavailable`). */
export const CODEX_UNAVAILABLE = Object.freeze(['install_not_available', 'disabled_by_admin', 'plan_not_eligible', 'required_app_unavailable']);

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}@[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const oneOf = (value, allowed) => (typeof value === 'string' && allowed.includes(value) ? value : undefined);
const pathOf = (value) => (typeof value === 'string' && value && value.length <= CODEX_PLUGIN_LIMITS.pathChars && !value.includes('\0') && isAbsolute(value) ? value : null);
const versionOf = (value) => cleanLine(typeof value === 'number' ? String(value) : value, 32);

/** The stable id of a Codex plugin's item: the source and the plugin's own id (`name@marketplace`). */
export const codexPluginItemId = (pluginId, sourceId = CODEX_SOURCE_ID) => pluginItemId(sourceId, 'codex', pluginId);

/**
 * Whether a plugin's name is only an id (`app-6a83901dde988191b3f3cefdcc19acfa`, a UUID): 5,270 of the remote
 * catalog's 14,146. Such a name identifies the plugin to Codex and nothing else: it is never a title, never
 * searched and never the letters of a tile.
 */
export const codexNameIsId = (name) => typeof name === 'string' && (/(?:^|[-_.])[0-9a-f]{16,}$/i.test(name) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(name));

/** Why a listing says a plugin cannot be installed, or undefined when it can. */
function unavailableOf(p) {
  const reason = oneOf(p.disabledReason, ['disabled_by_admin', 'plan_not_eligible', 'required_app_unavailable', 'unknown']);
  if (p.availability === 'DISABLED_BY_ADMIN' || reason === 'disabled_by_admin') return 'disabled_by_admin';
  if (reason === 'plan_not_eligible' || reason === 'required_app_unavailable') return reason;
  if (reason === 'unknown' || p.installPolicy === 'NOT_AVAILABLE') return 'install_not_available';
  return undefined;
}

/** What a `plugin/read` answer says a plugin holds and needs. */
function inventoryOf(read) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const cut = (names) => [...new Set(names.map((n) => cleanLine(n, 120)).filter(Boolean))].slice(0, CODEX_PLUGIN_LIMITS.names);
  // A skill is named `plugin:skill`; its own display name reads better where it has one.
  const skills = list(read.skills).filter(isMap).map((s) => cleanLine(s.interface?.displayName, 120) || String(s.name || '').split(':').pop());
  const apps = list(read.apps).filter(isMap).filter((a) => typeof a.name === 'string');
  const servers = list(read.mcpServers).filter((s) => typeof s === 'string');
  const hooks = list(read.hooks).filter(isMap).map((h) => (typeof h.eventName === 'string' ? h.eventName : h.key));
  const requires = [];
  for (const app of apps.slice(0, CODEX_PLUGIN_LIMITS.apps)) {
    const name = cleanLine(app.name, 80);
    if (!name) continue;
    const description = cleanLine(app.description, METADATA_LIMITS.shortText);
    requires.push({ type: 'app', name, ...(description ? { description } : {}) });
  }
  for (const name of cut(servers)) requires.push({ type: 'mcp', name });
  return {
    contains: { skills: list(read.skills).length, hooks: list(read.hooks).length, mcpServers: servers.length, apps: apps.length },
    names: { skills: cut(skills), hooks: cut(hooks), mcpServers: cut(servers), apps: cut(apps.map((a) => a.name)) },
    requires: requires.slice(0, METADATA_LIMITS.requires),
  };
}

/**
 * A `plugin/list` answer as catalog items.
 * @param {object} listing the answer of plugin/list
 * @param {object} o
 * @param {object} o.source the DISCOVER_SOURCES row of this catalog
 * @param {Map<string, object>} [o.details] plugin id → the `plugin` of its plugin/read answer
 * @param {number} [o.limit] how many plugins are kept (CODEX_PLUGIN_LIMITS.items)
 * @returns {{ entries: { item: object, detail: object, art: { icon: object[], screenshots: object[] } }[], featuredIds: string[], marketplaces: object[], marketplacePaths: Record<string, string>, loadErrors: number, listed: number }}
 *   `art`: where a picture may come from, in the order they are tried: `{ path }` (a local file) or `{ url }`.
 *   `listed`: how many plugins the listing names; more than `entries` only past the limit, where the listing's own
 *   order decides after every featured and every installed plugin.
 */
export function describeCodexPlugins(listing, { source, details = new Map(), limit = CODEX_PLUGIN_LIMITS.items } = {}) {
  if (!isMap(listing) || !Array.isArray(listing.marketplaces)) throw codexMalformed('plugin/list', 'no list of marketplaces');
  const entries = [];
  const byPluginId = new Map();
  const marketplaces = [];
  // Where Codex keeps each marketplace that is a file of this computer: for the catalog's own use, never shown.
  const marketplacePaths = {};
  // What the listing names, once each, in its order.
  const seen = new Set();
  const markets = [];
  let listed = 0;
  for (const m of listing.marketplaces.slice(0, CODEX_PLUGIN_LIMITS.marketplaces)) {
    if (!isMap(m) || typeof m.name !== 'string' || !NAME_RE.test(m.name) || !Array.isArray(m.plugins)) continue;
    const plugins = [];
    for (const p of m.plugins) {
      if (!isMap(p) || typeof p.id !== 'string' || !PLUGIN_ID_RE.test(p.id) || typeof p.name !== 'string' || !NAME_RE.test(p.name) || seen.has(p.id)) continue;
      seen.add(p.id);
      plugins.push(p);
    }
    listed += plugins.length;
    markets.push({ m, plugins });
  }
  // Past the limit: the featured and the installed ones are in, then the listing's own order fills the rest.
  let kept = null;
  if (listed > limit) {
    const featured = new Set((Array.isArray(listing.featuredPluginIds) ? listing.featuredPluginIds : []).filter((id) => typeof id === 'string'));
    kept = new Set();
    for (const { plugins } of markets) for (const p of plugins) if (kept.size < limit && (p.installed === true || featured.has(p.id))) kept.add(p.id);
    for (const { plugins } of markets) for (const p of plugins) { if (kept.size >= limit) break; kept.add(p.id); }
  }
  for (const { m, plugins } of markets) {
    const marketLabel = cleanLine(m.interface?.displayName, 80);
    const marketplacePath = pathOf(m.path);
    const own = CODEX_OWN_MARKETPLACES.includes(m.name);
    let count = 0;
    for (const p of plugins) {
      if (kept && !kept.has(p.id)) continue;
      const ui = isMap(p.interface) ? p.interface : {};
      const read = isMap(details.get(p.id)) ? details.get(p.id) : null;
      const developer = cleanLine(ui.developerName, 80);
      const id = codexPluginItemId(p.id, source.id);
      const version = versionOf(p.version);
      const localVersion = versionOf(p.localVersion);
      const installPolicy = oneOf(p.installPolicy, ['NOT_AVAILABLE', 'AVAILABLE', 'INSTALLED_BY_DEFAULT']);
      const authPolicy = oneOf(p.authPolicy, ['ON_INSTALL', 'ON_USE']);
      // (The plugin service says ENABLED where the app-server's own word is AVAILABLE.)
      const availability = p.availability === 'ENABLED' ? 'AVAILABLE' : oneOf(p.availability, ['AVAILABLE', 'DISABLED_BY_ADMIN']);
      const capabilities = (Array.isArray(ui.capabilities) ? ui.capabilities : []).map((c) => cleanLine(c, 40)).filter(Boolean).slice(0, CODEX_PLUGIN_LIMITS.capabilities);
      const item = {
        id, kind: 'plugin', sourceId: source.id, name: p.name, provider: source.provider,
        // The publisher is the developer the listing names; "official" only for OpenAI in one of Codex's own marketplaces.
        publisher: { name: developer || marketLabel || source.label, official: own && (developer || '').toLowerCase() === 'openai' },
        plugin: {
          id: p.id, name: p.name, marketplace: m.name,
          origin: oneOf(p.source?.type, ['local', 'git', 'npm', 'remote']) || 'other', listed: true,
          installed: p.installed === true, enabled: p.enabled === true,
          ...(installPolicy ? { installPolicy } : {}), ...(authPolicy ? { authPolicy } : {}), ...(availability ? { availability } : {}),
          ...(capabilities.length ? { capabilities } : {}),
          ...(version ? { version } : {}), ...(localVersion ? { localVersion } : {}),
          // Codex marks a plugin whose installation must be shown to the person first: the install sheet says so.
          ...(p.mustShowInstallationInterstitial === true ? { interstitial: true } : {}),
        },
        license: { text: source.license, declared: false, ...(source.licenseCode ? { code: source.licenseCode } : {}) },
        // Where Codex keeps the marketplace: handed back to Codex for an install, never shown.
        codex: { ...(marketplacePath ? { marketplacePath } : {}) },
      };
      // The display name is the title whenever the listing gives one. A name that is only an id is marked: it is
      // then no title, no search word and no monogram (lib/skills/discover-query.js, sx-store-item.js).
      if (codexNameIsId(p.name)) item.nameIsId = true;
      const displayName = cleanLine(ui.displayName, METADATA_LIMITS.displayName);
      if (displayName && displayName !== p.name) item.displayName = displayName;
      const description = cleanLine(ui.shortDescription, METADATA_LIMITS.description) || cleanLine(read?.description, METADATA_LIMITS.description);
      if (description) item.description = description;
      const category = cleanLine(ui.category, 40);
      if (category) item.category = category;
      const tags = cleanTags(p.keywords);
      if (tags.length) item.tags = tags;
      if (version || localVersion) item.version = version || localVersion;
      const homepage = cleanUrl(ui.websiteUrl);
      if (homepage) item.homepage = homepage;
      const brandColor = cleanColor(ui.brandColor);
      if (brandColor) item.brandColor = brandColor;
      if (p.source?.type === 'git') {
        const repo = githubRepoOf(p.source.url);
        const repoUrl = repo ? `https://github.com/${repo}` : cleanUrl(p.source.url);
        if (repoUrl) item.repoUrl = repoUrl;
      }
      const unavailable = unavailableOf(p);
      if (unavailable) item.unavailable = unavailable;

      const detail = { codex: { marketplace: { name: m.name, ...(marketLabel ? { displayName: marketLabel } : {}) } } };
      const long = cleanText(ui.longDescription, METADATA_LIMITS.longDescriptionChars);
      if (long) { detail.longDescription = long; detail.longDescriptionSource = 'listing'; }
      for (const key of ['privacyPolicyUrl', 'termsOfServiceUrl']) {
        const url = cleanUrl(ui[key]);
        if (url) detail[key] = url;
      }
      const prompts = (Array.isArray(ui.defaultPrompt) ? ui.defaultPrompt : []).map((line) => cleanLine(line, CODEX_PLUGIN_LIMITS.promptChars)).filter(Boolean).slice(0, CODEX_PLUGIN_LIMITS.prompts);
      if (prompts.length) { detail.defaultPrompt = prompts[0]; detail.defaultPrompts = prompts; }
      const plans = (Array.isArray(p.eligiblePlanTypes) ? p.eligiblePlanTypes : []).map((plan) => cleanLine(plan, 40)).filter(Boolean).slice(0, 12);
      if (plans.length) detail.codex.eligiblePlanTypes = plans;
      if (read) {
        const inventory = inventoryOf(read);
        item.contains = inventory.contains;
        if (inventory.requires.length) item.requires = inventory.requires;
        detail.containsNames = inventory.names;
        const full = cleanLine(read.description, METADATA_LIMITS.description);
        if (full && full !== item.description) detail.fullDescription = full;
      }

      const file = (value) => { const path = pathOf(value); return path ? { path } : null; };
      const address = (value) => { const url = cleanUrl(value); return url ? { url } : null; };
      const shots = [...(Array.isArray(ui.screenshots) ? ui.screenshots : []).map(file), ...(Array.isArray(ui.screenshotUrls) ? ui.screenshotUrls : []).map(address)];
      const art = {
        // The store's surface is dark: the dark-mode logo first; a local file before an address of the same picture.
        icon: [file(ui.logoDark), address(ui.logoUrlDark), file(ui.logo), address(ui.logoUrl), file(ui.composerIcon), address(ui.composerIconUrl)].filter(Boolean),
        screenshots: shots.filter(Boolean).slice(0, CODEX_PLUGIN_LIMITS.screenshotCandidates),
      };
      const entry = { item, detail, art };
      byPluginId.set(p.id, entry);
      entries.push(entry);
      count++;
    }
    marketplaces.push({ name: m.name, ...(marketLabel ? { displayName: marketLabel } : {}), plugins: count, remote: !marketplacePath });
    if (marketplacePath) marketplacePaths[m.name] = marketplacePath;
  }
  const featuredIds = [...new Set((Array.isArray(listing.featuredPluginIds) ? listing.featuredPluginIds : []).map((id) => (typeof id === 'string' ? byPluginId.get(id)?.item.id : null)).filter(Boolean))];
  return { entries, featuredIds, marketplaces, marketplacePaths, loadErrors: Array.isArray(listing.marketplaceLoadErrors) ? listing.marketplaceLoadErrors.length : 0, listed };
}

/**
 * A picture a listing names by a local path, read only from inside Codex's own plugin folders.
 * The path is resolved first, with every link in it: what it really is must be inside one of `roots` (resolved
 * too), a regular file, and no larger than `maxBytes`. A path that climbs out, a link that points out, a folder, a
 * device or a file that is not there is refused, and nothing of it is read.
 * @param {string[]} roots @param {string} path @param {number} [maxBytes]
 * @returns {{ ok: true, bytes: Buffer } | { ok: false, reason: 'not_a_path'|'outside'|'unreadable'|'too_large' }}
 */
export function readCodexArtFile(roots, path, maxBytes = ART_LIMITS.iconBytes) {
  if (!pathOf(path)) return { ok: false, reason: 'not_a_path' };
  let reason = 'outside';
  for (const root of Array.isArray(roots) ? roots : []) {
    if (typeof root !== 'string' || !root) continue;
    try { return { ok: true, bytes: readConfinedFile(root, path, { maxBytes }) }; }
    catch (err) {
      if (err?.status === 413) reason = 'too_large';
      else if (err?.status !== 403 && reason === 'outside') reason = 'unreadable';
    }
  }
  return { ok: false, reason };
}

/** The folders of a Codex home that hold plugin files: the only places a listing's local picture is read from. */
export const codexArtRoots = (home) => (typeof home === 'string' && home ? [join(home, 'plugins'), join(home, '.tmp', 'plugins'), join(home, '.tmp', 'marketplaces'), join(home, '.tmp', 'bundled-marketplaces')] : []);

/** How a plugin is named to plugin/read and plugin/install: by its marketplace's file, or by a remote marketplace's name. */
const refOf = ({ marketplacePath = null, marketplace, pluginName }) => (marketplacePath ? { marketplacePath, pluginName } : { remoteMarketplaceName: marketplace, pluginName });
/** The same, as a page may be shown it: a marketplace's file is a folder of this computer and stays out. */
export const codexRequestParams = ({ marketplacePath = null, marketplace, pluginName }) => (marketplacePath ? { marketplaceName: marketplace, pluginName } : { remoteMarketplaceName: marketplace, pluginName });

function checkListing(listing) {
  if (!isMap(listing) || !Array.isArray(listing.marketplaces)) throw codexMalformed('plugin/list', 'no list of marketplaces');
  return listing;
}

const defaultSleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/**
 * The conversation of a refresh: plugin/list, asked again for a bounded while when a new home lists nothing yet,
 * and plugin/read for each plugin only when the list is short (CODEX_PLUGIN_LIMITS.eagerReads).
 * @param {object} rpc the conversation (lib/codex-app-server-oneshot.js)
 * @returns {Promise<{ listing: object, details: Map<string, object>, inventory: 'read'|'partial'|'on_demand', ms: object, answerBytes?: number }>}
 */
export async function fetchCodexListing(rpc, { limits: L = CODEX_PLUGIN_LIMITS, sleep = defaultSleep, now = Date.now } = {}) {
  const started = Date.now();
  let listing = checkListing(await rpc.request('plugin/list', {}, { timeoutMs: L.listTimeoutMs }));
  // A home Codex has just made is still fetching its curated marketplace: the list is empty for a few seconds.
  const until = now() + L.syncWaitMs;
  while (!listing.marketplaces.length && !(listing.marketplaceLoadErrors || []).length && now() < until) {
    await sleep(L.syncPollMs);
    listing = checkListing(await rpc.request('plugin/list', {}, { timeoutMs: L.listTimeoutMs }));
  }
  const listMs = Date.now() - started;
  const total = listing.marketplaces.reduce((n, m) => n + (Array.isArray(m?.plugins) ? m.plugins.length : 0), 0);
  const details = new Map();
  let inventory = total > L.eagerReads ? 'on_demand' : 'read';
  if (inventory === 'read') {
    const deadline = now() + L.readBudgetMs;
    reads: for (const m of listing.marketplaces.slice(0, L.marketplaces)) {
      if (!isMap(m) || typeof m.name !== 'string' || !Array.isArray(m.plugins)) continue;
      for (const p of m.plugins) {
        if (!isMap(p) || typeof p.id !== 'string' || typeof p.name !== 'string' || !NAME_RE.test(p.name) || details.has(p.id)) continue;
        if (now() > deadline) { inventory = 'partial'; break reads; }
        try {
          const got = await rpc.request('plugin/read', refOf({ marketplacePath: pathOf(m.path), marketplace: m.name, pluginName: p.name }), { timeoutMs: L.readTimeoutMs });
          if (isMap(got?.plugin)) details.set(p.id, got.plugin);
        } catch (err) {
          // Codex's own refusal of one plugin (it is not there any more) leaves that one without an inventory;
          // anything else (an older Codex without the method, a conversation that ended) ends the reading.
          if (err?.code !== 'codex_rpc_error') { inventory = 'partial'; break reads; }
        }
      }
    }
  }
  const answerBytes = typeof rpc.bytes === 'function' ? rpc.bytes() : undefined;
  return { listing, details, inventory, ms: { list: listMs, reads: Date.now() - started - listMs }, ...(Number.isFinite(answerBytes) ? { answerBytes } : {}) };
}

/** What a lazily fetched picture is called in a local address: a mark of its address, never the address. */
const addressMark = (url) => createHash('sha256').update(url).digest('hex').slice(0, 12);

/**
 * What a refresh read, as a catalog on disk (lib/skills/discover-codex-store.js), and what the source's row says of
 * it. Runs where the refresh runs: on a worker thread for the server (the listing of a signed-in Codex is 40 MB),
 * in place for a test.
 *
 * Pictures: a local path is read now, only from inside Codex's own plugin folders, checked and kept in the art
 * cache under the item (as for every source). An address is not fetched here: when its host is one of `hosts` it
 * is kept with the item (in the pack, which no page is given) for the art route to fetch the first time that
 * picture is asked for; any other host is counted and the picture is not had.
 * @param {{ listing: object, details?: Map<string, object>, inventory?: string, ms?: object, answerBytes?: number }} got
 * @param {object} build
 * @param {object} build.source the DISCOVER_SOURCES row
 * @param {string} build.storeDir @param {string} build.artDir
 * @param {string[]} [build.roots] Codex's own plugin folders (codexArtRoots)
 * @param {readonly string[]} [build.hosts] where a picture may be fetched from (CODEX_ART_HOSTS)
 * @param {string[]} [build.previousLocalArt] the items of the catalog before that had pictures in the cache
 * @param {number} [build.limit] @param {string} [build.version]
 */
export function writeCodexCatalog(got, build) {
  const started = Date.now();
  const { source } = build;
  const described = describeCodexPlugins(got?.listing, { source, details: got?.details instanceof Map ? got.details : new Map(), limit: build.limit || CODEX_PLUGIN_LIMITS.items });
  // Codex could not load its marketplaces and lists nothing: that is no catalog to replace the kept one with.
  if (!described.entries.length && described.loadErrors) throw Object.assign(new Error('Codex could not load its plugin marketplaces. The saved catalog is kept.'), { status: 502, code: 'source_unavailable' });
  const art = createArtCache({ dir: build.artDir });
  const roots = Array.isArray(build.roots) ? build.roots : [];
  const hosts = Array.isArray(build.hosts) && build.hosts.length ? build.hosts : CODEX_ART_HOSTS;
  const had = new Set(Array.isArray(build.previousLocalArt) ? build.previousLocalArt : []);
  const stats = { items: described.entries.length, icons: 0, withScreenshots: 0, screenshots: 0, offered: 0, local: 0, lazy: 0, refused: { outside: 0, host: 0, content: 0 }, refusedHosts: [] };
  const refusedHosts = new Map();
  const recordOf = (put) => ({ type: put.type, ...(put.width ? { width: put.width, height: put.height } : {}), v: put.sha256.slice(0, 12) });
  /** An address that may be fetched later, or null (its host is then counted). */
  function fetchable(url) {
    if (!discoverUrlProblem(url, hosts)) return url;
    stats.refused.host++;
    try { const host = new URL(url).hostname.slice(0, 80); refusedHosts.set(host, (refusedHosts.get(host) || 0) + 1); } catch { /* not an address: counted, not named */ }
    return null;
  }
  function local(id, slot, path, maxBytes) {
    const read = readCodexArtFile(roots, path, maxBytes);
    if (!read.ok) { stats.refused[read.reason === 'too_large' ? 'content' : 'outside']++; return null; }
    const put = art.putItem(id, slot, read.bytes);
    if (!put.ok) { stats.refused.content++; return null; }
    stats.local++;
    return recordOf(put);
  }
  const localArt = [];
  const store = createCodexCatalogStore({ dir: build.storeDir, source });
  const writer = store.writer({ version: build.version || newCatalogVersion(), marketplaces: described.marketplaces.map((m) => ({ name: m.name, ...(m.displayName ? { displayName: m.displayName } : {}), ...(described.marketplacePaths[m.name] ? { path: described.marketplacePaths[m.name] } : {}) })) });
  try {
    for (const entry of described.entries) {
      const id = entry.item.id;
      const record = {};
      const addresses = {};
      // Only an item that has, or had, a file of its own in the cache has slots to keep in order.
      const slots = had.has(id) || entry.art.icon.some((c) => c.path) || entry.art.screenshots.some((c) => c.path);
      stats.offered += entry.art.icon.length + entry.art.screenshots.length;
      // The logo: the first local file that is a picture; else the addresses, in their order, for later.
      const iconUrls = entry.art.icon.filter((c) => c.url).map((c) => fetchable(c.url)).filter(Boolean);
      for (const candidate of entry.art.icon) {
        if (!candidate.path) continue;
        const kept = local(id, 'icon', candidate.path, ART_LIMITS.iconBytes);
        if (kept) { record.icon = kept; break; }
      }
      if (!record.icon && iconUrls.length) { record.icon = { lazy: 1, v: addressMark(iconUrls[0]) }; addresses.icon = iconUrls.slice(0, 3); stats.lazy++; }
      if (!record.icon?.type && slots) art.dropSlot(id, 'icon');
      if (record.icon) stats.icons++;
      // Screenshots, in the listing's order, six at most: a local file is kept now, an address is for later.
      const shots = [];
      for (const candidate of entry.art.screenshots) {
        if (shots.length >= ART_LIMITS.screenshots) { if (candidate.url) fetchable(candidate.url); continue; }
        if (candidate.path) {
          const kept = local(id, `shot${shots.length}`, candidate.path, ART_LIMITS.screenshotBytes);
          if (kept) shots.push(kept);
        } else if (fetchable(candidate.url)) {
          shots.push({ lazy: 1, v: addressMark(candidate.url) });
          (addresses.shots ||= []).push(candidate.url);
          stats.lazy++;
        }
      }
      if (slots) for (let n = 0; n < ART_LIMITS.screenshots; n++) if (!shots[n]?.type) art.dropSlot(id, `shot${n}`);
      if (shots.length) { record.screenshots = shots; stats.withScreenshots++; stats.screenshots += shots.length; }
      const stored = { ...entry.item };
      if (record.icon || record.screenshots) stored.art = record;
      if (record.icon?.type || shots.some((s) => s.type)) localArt.push(id);
      writer.add(stored, { d: entry.detail, ...(addresses.icon || addresses.shots ? { a: addresses } : {}) });
    }
    // What left the list leaves the cache.
    const ids = new Set(described.entries.map((e) => e.item.id));
    for (const old of had) if (!ids.has(old)) art.dropItem(old);
    stats.refusedHosts = [...refusedHosts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, CODEX_PLUGIN_LIMITS.hostsListed).map(([host, count]) => ({ host, count }));
    const written = writer.finish({ listed: described.listed });
    return {
      version: written.version, count: written.count, listed: described.listed, featuredIds: described.featuredIds,
      marketplaces: described.marketplaces, loadErrors: described.loadErrors,
      inventory: got?.inventory || 'read', art: stats, localArt: localArt.slice(0, CODEX_PLUGIN_LIMITS.localArtIds),
      bytes: { ...written.bytes, ...(Number.isFinite(got?.answerBytes) ? { answer: got.answerBytes } : {}) },
      ms: { ...(got?.ms || {}), build: Date.now() - started },
    };
  } catch (err) { writer.abort(); throw err; }
}

/**
 * The Codex plugin catalog as Discover asks it.
 * @param {object} o
 * @param {(run: Function, options?: object) => Promise<any>} o.session one bounded conversation with the account's
 *   app-server (server.js codexAppServerOneShot)
 * @param {() => object} [o.spec] how that app-server is started (server.js codexAppServerSpecOf: command, arguments,
 *   environment, the account's key), or a thrown refusal. With it a refresh runs its conversation on a worker
 *   thread (lib/skills/discover-codex-refresh.js): the process is still started and ended here, with the caller's
 *   own spawn. Without it (a test's stand-in session) the refresh runs in place
 * @param {() => { available: boolean, signedIn?: boolean|null, account?: { id: string, label: string } }} [o.runtime]
 *   whether Codex is on this computer and the account signed in, as SynaBun knows it now (cheap, never a process)
 * @param {() => string|null} [o.home] the account's CODEX_HOME
 */
export function createCodexPluginSource({ session, spec = null, runtime = () => ({ available: false }), home = () => null, sleep = defaultSleep, now = Date.now, limits = {}, worker = process.env.SYNABUN_DISCOVER_CODEX_WORKER !== 'off', runWorker = runCodexCatalogWorker }) {
  const L = { ...CODEX_PLUGIN_LIMITS, ...limits };
  const client = { clientName: 'synabun-discover', clientTitle: 'SynaBun Discover' };
  const artRoots = () => { try { return codexArtRoots(home()); } catch { return []; } };

  function runtimeNow() {
    let r = {};
    try { r = runtime() || {}; } catch { r = {}; }
    const account = { id: cleanLine(r.account?.id, 64) || 'default', label: cleanLine(r.account?.label, 80) || 'Default' };
    const available = r.available === true;
    const signedIn = r.signedIn === true ? true : r.signedIn === false ? false : null;
    return { id: 'codex', available, signedIn, account, ...(available ? (signedIn === false ? { reason: 'signed_out' } : {}) : { reason: r.reason || 'not_found' }) };
  }

  /**
   * A refresh: what Codex lists now, written as a catalog (writeCodexCatalog), and what the source's row says of it.
   * @param {{ source: object, storeDir: string, artDir: string, previousLocalArt?: string[] }} build
   */
  async function refreshCatalog(build) {
    const options = { timeoutMs: L.catalogTimeoutMs, maxBytes: L.maxBytes, ...client };
    const full = { ...build, roots: artRoots(), limit: L.items };
    if (typeof spec === 'function' && worker) return runWorker({ spec: spec(), session: options, limits: L, build: full });
    const got = await session((rpc) => fetchCodexListing(rpc, { limits: L, sleep, now }), options);
    return writeCodexCatalog(got, full);
  }

  /**
   * What one plugin holds and needs: plugin/read, asked when its page or its install sheet is opened.
   * @param {{ pluginName: string, marketplace: string, marketplacePath?: string|null }} o
   * @returns {Promise<{ contains: object, names: object, requires: object[], fullDescription?: string }>}
   */
  function readPlugin({ pluginName, marketplace, marketplacePath = null }) {
    return session(async (rpc) => {
      const got = await rpc.request('plugin/read', refOf({ marketplacePath: pathOf(marketplacePath), marketplace, pluginName }), { timeoutMs: L.readOneTimeoutMs });
      if (!isMap(got?.plugin)) throw codexMalformed('plugin/read', 'no plugin');
      const full = cleanLine(got.plugin.description, METADATA_LIMITS.description);
      return { ...inventoryOf(got.plugin), ...(full ? { fullDescription: full } : {}) };
    }, { timeoutMs: L.readOneTimeoutMs + 15_000, maxBytes: L.smallMaxBytes, ...client });
  }

  /**
   * plugin/install, for the owner's confirmed request. The account must be signed in; Codex must still know the
   * plugin and say it can be installed: it is read from Codex first (plugin/read of that one plugin: the whole list
   * of a signed-in Codex is 40 MB and twenty seconds), and what is sent names it as the catalog does.
   * @param {{ pluginId: string, pluginName: string, marketplace: string, marketplacePath?: string|null }} o
   */
  function install({ pluginId, pluginName, marketplace, marketplacePath = null }) {
    const ref = refOf({ marketplacePath: pathOf(marketplacePath), marketplace, pluginName });
    return session(async (rpc) => {
      const gone = () => Object.assign(new Error('Codex does not list that plugin any more.'), { code: 'plugin_not_listed' });
      if (typeof pluginName !== 'string' || !NAME_RE.test(pluginName) || typeof marketplace !== 'string' || !NAME_RE.test(marketplace)) throw gone();
      let read;
      try { read = await rpc.request('plugin/read', ref, { timeoutMs: L.readOneTimeoutMs }); }
      catch (err) {
        if (err?.code === 'codex_rpc_error' && /not found|no such|unknown plugin|does not exist/i.test(String(err.rpcMessage || err.message || ''))) throw gone();
        throw err;
      }
      if (!isMap(read?.plugin)) throw gone();
      // What Codex says of the plugin now. When it names one, it must be this one, and installable; a Codex that
      // answers the read without a summary has found the plugin all the same, and is the one that installs it.
      const summary = isMap(read.plugin.summary) && typeof read.plugin.summary.id === 'string' ? read.plugin.summary : null;
      if (summary && (summary.id !== pluginId || summary.name !== pluginName)) throw gone();
      const reason = summary ? unavailableOf(summary) : undefined;
      if (reason) throw Object.assign(new Error('Codex says this plugin cannot be installed.'), { code: 'plugin_unavailable', reason });
      const out = await rpc.request('plugin/install', { ...ref, installAttemptId: randomUUID() }, { timeoutMs: L.installTimeoutMs });
      if (!isMap(out)) throw codexMalformed('plugin/install', 'not an object');
      const apps = (Array.isArray(out.appsNeedingAuth) ? out.appsNeedingAuth : []).filter(isMap).slice(0, L.apps).map((app) => {
        const name = cleanLine(app.name, 80);
        const installUrl = cleanUrl(app.installUrl);
        const description = cleanLine(app.description, METADATA_LIMITS.shortText);
        return name ? { name, ...(description ? { description } : {}), ...(installUrl ? { installUrl } : {}) } : null;
      }).filter(Boolean);
      return { ok: true, alreadyInstalled: summary?.installed === true, appsNeedingAuth: apps, ...(oneOf(out.authPolicy, ['ON_INSTALL', 'ON_USE']) ? { authPolicy: out.authPolicy } : {}) };
    }, { timeoutMs: L.installTimeoutMs + L.readOneTimeoutMs + 30_000, maxBytes: L.smallMaxBytes, requireAccount: true, ...client });
  }

  return { runtime: runtimeNow, refreshCatalog, readPlugin, install, artRoots, limits: L };
}

/** A failure of the Codex conversation as Discover answers it: the HTTP status that goes with its code. */
export function codexFailureStatus(code) {
  if (code === 'codex_not_installed' || code === 'codex_not_signed_in' || code === 'codex_method_unknown') return 424;
  if (code === 'codex_timeout') return 504;
  return 502;
}
export const isCodexFailure = (err) => err instanceof CodexAppServerError || (typeof err?.code === 'string' && err.code.startsWith('codex_'));
