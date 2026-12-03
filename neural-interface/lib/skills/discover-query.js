import { createHash } from 'node:crypto';

// ── Discover: finding things in the catalog ──
// Search, filters, order, pages, facets, shelves and the featured row, over items as the list route answers them.
// Pure: no file, no clock, no network; the same input gives the same answer.
//
// The catalog can be long (the remote catalog of a signed-in Codex: 14,146 plugins beside a few hundred items of
// every other source). So what a search compares is worked out once per item and kept with the item object for as
// long as that object lives (a WeakMap: the Codex catalog's items live as long as the catalog is in memory, the
// others for one request), a list of names is compared with one collator, a facet lists its largest values only,
// and the default order needs no comparison at all.

export const QUERY_LIMITS = Object.freeze({ defaultLimit: 60, maxLimit: 500, queryChars: 200, terms: 8, featured: 12, featuredPerSource: 4, facetValues: 60, shelfItems: 3, categoryShelves: 2 });
export const SORTS = Object.freeze(['featured', 'relevance', 'name', 'updated', 'stars']);
export const INSTALL_STATES = Object.freeze(['none', 'staged', 'installed', 'update_available']);
export const KINDS = Object.freeze(['skill', 'plugin']);
export const PROVIDERS = Object.freeze(['claude', 'codex', 'opencode', 'antigravity', 'community']);
/**
 * Where an item stands in the default order: `item[ORDER] = [source, rank]`: the place of its source among the
 * sources, and its own place inside its source (its source's featured items first, then the source's own order).
 * A symbol: it is never part of what a page is given. Items without it are ordered as before (featured, official
 * publishers, name).
 */
export const ORDER = Symbol('discover.order');

const ASCII = /^[\x00-\x7F]*$/;
// (Plain ASCII, which most of a catalog is, has no accent to take off.)
const fold = (value) => { const text = String(value ?? ''); return ASCII.test(text) ? text.toLowerCase() : text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase(); };
const collator = new Intl.Collator();
/**
 * What an item is called. A name that is only an id (`nameIsId`: Codex's `app-6a83901dde988191b3f3cefdcc19acfa`)
 * is no title: such an item is called by its display name, or by nothing.
 */
export const titleOf = (item) => item.displayName || (item.nameIsId ? '' : item.name) || '';

const KEYS = new WeakMap();
/** The folded words of an item, worked out once for as long as the item object lives. */
function keysOf(item) {
  let keys = KEYS.get(item);
  if (!keys) {
    keys = {
      // An id-only name is not a word anybody searches for: it weighs nothing.
      name: item.nameIsId ? '' : fold(item.name), display: fold(item.displayName), title: fold(titleOf(item)),
      tags: (item.tags || []).map(fold), publisher: fold(item.publisher?.name), category: fold(item.category), description: fold(item.description),
    };
    KEYS.set(item, keys);
  }
  return keys;
}
/** Works the words of items out ahead of a first search (a long catalog, while it is read into memory). */
export const prepareItem = (item) => { keysOf(item); };

/** The words of a query (lower case, without accents), at most eight. */
export function termsOf(q) {
  return fold(String(q ?? '').slice(0, QUERY_LIMITS.queryChars)).split(/[^\p{L}\p{N}_.+#-]+/u).filter(Boolean).slice(0, QUERY_LIMITS.terms);
}

/**
 * How well an item answers the words: 0 when one of them is nowhere in its name, display name, description, tags,
 * category or publisher; more for a word in the name than for one in the description.
 */
export function relevance(item, terms) {
  if (!terms.length) return 1;
  const { name, display, tags, publisher, category, description } = keysOf(item);
  let total = 0;
  for (const term of terms) {
    let score = 0;
    if (name === term || display === term) score = 100;
    else if ((name && name.startsWith(term)) || display.startsWith(term)) score = 60;
    else if (name.includes(term) || display.includes(term)) score = 40;
    else if (tags.includes(term)) score = 30;
    else if (publisher.includes(term) || category.includes(term) || tags.some((t) => t.includes(term))) score = 20;
    else if (description.includes(term)) score = 10;
    if (!score) return 0;
    total += score;
  }
  return total;
}

const FILTERS = Object.freeze({
  provider: (item) => item.provider,
  kind: (item) => item.kind,
  category: (item) => item.category || '',
  publisher: (item) => item.publisher?.name || '',
  sourceId: (item) => item.source?.id,
  installState: (item) => item.installState,
});

/** A filter value of a request: one value or several (comma-separated, or repeated), as a list of at most twenty. */
export function listParam(value) {
  const parts = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string').flatMap((v) => v.split(','));
  return [...new Set(parts.map((v) => v.trim().slice(0, 120)).filter(Boolean))].slice(0, 20);
}

/** The filters of a request, ready to be asked of every item: only the ones that say something, folded once. */
function wantedOf(filters) {
  const out = [];
  for (const key of Object.keys(FILTERS)) {
    const wanted = filters[key];
    if (!wanted || !wanted.length) continue;
    const folded = key === 'category' || key === 'publisher';
    out.push({ key, folded, values: new Set(folded ? wanted.map(fold) : wanted) });
  }
  return out;
}
function passes(item, wanted, skip = null) {
  for (const w of wanted) {
    if (w.key === skip) continue;
    const have = w.folded ? keysOf(item)[w.key] : FILTERS[w.key](item);
    if (!w.values.has(have)) return false;
  }
  return true;
}

function compare(sort, scores) {
  const byName = (a, b) => collator.compare(keysOf(a).title, keysOf(b).title) || (a.id < b.id ? -1 : 1);
  if (sort === 'name') return byName;
  if (sort === 'updated') return (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || byName(a, b);
  if (sort === 'stars') return (a, b) => (b.stars ?? -1) - (a.stars ?? -1) || byName(a, b);
  if (sort === 'relevance') return (a, b) => (scores.get(b.id) || 0) - (scores.get(a.id) || 0) || byName(a, b);
  return (a, b) => Number(!!b.featured) - Number(!!a.featured) || Number(!!b.publisher?.official) - Number(!!a.publisher?.official) || byName(a, b);
}

/**
 * The default order of a store with sources of very different sizes: one item of each source in turn (the sources
 * in their order, each in its own: its featured items, then what its own catalog puts first), until the shorter
 * sources are through; the rest follows. A catalog of fourteen thousand plugins beside one of nineteen skills does
 * not push the nineteen to page four hundred. No comparison of names: the order is each item's `ORDER`.
 */
export function interleaved(items) {
  const groups = new Map();
  for (const item of items) {
    const at = item[ORDER][0];
    let group = groups.get(at);
    if (!group) groups.set(at, group = []);
    group.push(item);
  }
  const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, group]) => group.sort((a, b) => a[ORDER][1] - b[ORDER][1] || (a.id < b.id ? -1 : 1)));
  const longest = ordered.reduce((n, group) => Math.max(n, group.length), 0);
  const out = [];
  for (let at = 0; at < longest; at++) for (const group of ordered) if (at < group.length) out.push(group[at]);
  return out;
}
const everyOrdered = (items) => items.every((item) => Array.isArray(item[ORDER]));
/** Items in the order a store shows them when nothing is searched. */
function defaultOrder(items) {
  return everyOrdered(items) ? interleaved(items) : items.slice().sort(compare('featured', new Map()));
}

/**
 * The values of a facet with how many items each has, the largest first, `QUERY_LIMITS.facetValues` at most (a
 * catalog has thousands of publishers; a menu does not), and the values in use whatever their place. A category
 * and a publisher are one value however they are written (`Productivity`, `productivity`): the commonest writing
 * names it.
 */
function counts(items, read, { folded = null, keep = null } = {}) {
  const map = new Map();
  for (const item of items) {
    const value = read(item);
    if (value === undefined || value === null) continue;
    // (`folded`: the item's own folded word for this facet, worked out once per item.)
    const key = folded ? keysOf(item)[folded] : value;
    let row = map.get(key);
    if (!row) map.set(key, row = { key, count: 0, id: value, labels: null });
    row.count++;
    // A second way of writing the same value: from here on the writings are counted, and the commonest names it.
    if (folded && (row.labels || value !== row.id)) {
      if (!row.labels) row.labels = new Map([[row.id, row.count - 1]]);
      row.labels.set(value, (row.labels.get(value) || 0) + 1);
    }
  }
  const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const rows = [...map.values()];
  for (const row of rows) if (row.labels) row.id = [...row.labels.entries()].sort((a, b) => b[1] - a[1] || plain(String(a[0]), String(b[0])))[0][0];
  // (Thousands of values with one item each: ordered by their characters, not by a language's rules.)
  rows.sort((a, b) => b.count - a.count || plain(String(a.id), String(b.id)));
  const top = rows.slice(0, QUERY_LIMITS.facetValues);
  if (keep?.size && rows.length > top.length) for (const row of rows.slice(QUERY_LIMITS.facetValues)) if (keep.has(row.key)) top.push(row);
  return top.map(({ id, count }) => ({ id, count }));
}

/**
 * One page of the catalog.
 * @param {object[]} items every item of the enabled sources, as the route answers them
 * @param {object} [o]
 * @param {string} [o.q] words to find
 * @param {object} [o.filters] { provider, kind, category, publisher, sourceId, installState }: lists of accepted values
 * @param {string} [o.sort] one of SORTS (default: relevance with words, featured without)
 * @param {'asc'|'desc'} [o.order] `desc` turns the order around
 * @param {number} [o.offset] @param {number} [o.limit]
 * @param {boolean} [o.children] list the skills inside plugins as rows of their own too
 * @returns {{ items: object[], total: number, offset: number, limit: number, nextOffset: number|null, sort: string, facets: object }}
 */
export function queryCatalog(items, { q = '', filters = {}, sort = null, order = null, offset = 0, limit = QUERY_LIMITS.defaultLimit, children = false } = {}) {
  const terms = termsOf(q);
  const scores = new Map();
  let pool = items;
  if (terms.length || !children) {
    pool = [];
    for (const item of items) {
      if (item.parentId && !children) continue;
      if (terms.length) {
        const score = relevance(item, terms);
        if (!score) continue;
        scores.set(item.id, score);
      }
      pool.push(item);
    }
  }
  const chosen = SORTS.includes(sort) ? sort : (terms.length ? 'relevance' : 'featured');
  const wanted = wantedOf(filters);
  let matched = wanted.length ? pool.filter((item) => passes(item, wanted)) : pool;
  matched = chosen === 'featured' ? defaultOrder(matched) : matched.slice().sort(compare(chosen, scores));
  if (order === 'desc') matched.reverse();
  const size = Math.min(QUERY_LIMITS.maxLimit, Math.max(1, Number.isInteger(limit) ? limit : QUERY_LIMITS.defaultLimit));
  const start = Math.max(0, Number.isInteger(offset) ? offset : 0);
  const page = matched.slice(start, start + size);
  // A facet counts what choosing each of its values would give: the other filters apply, its own does not.
  const others = (key) => (wanted.some((w) => w.key !== key) ? pool.filter((item) => passes(item, wanted, key)) : pool);
  const facet = (key, read, o) => counts(others(key), read, { ...o, keep: wanted.find((w) => w.key === key)?.values || null });
  return {
    items: page, total: matched.length, offset: start, limit: size, nextOffset: start + size < matched.length ? start + size : null, sort: chosen,
    facets: {
      providers: facet('provider', FILTERS.provider),
      kinds: facet('kind', FILTERS.kind),
      categories: facet('category', (item) => item.category || null, { folded: 'category' }),
      publishers: facet('publisher', (item) => item.publisher?.name || null, { folded: 'publisher' }),
      sources: facet('sourceId', FILTERS.sourceId),
      installStates: facet('installState', FILTERS.installState),
    },
  };
}

/**
 * The shelves of the storefront, each with the first items of its row and how many there are behind "See all".
 *   - Two categories: the ones the most sources have items in (then the largest), so a shelf is not one source's
 *     alone when it need not be; each shows one item of each of its sources in turn.
 *   - The rows the caller names (`sourceShelves`: one per source, updates), in the caller's order, each in its
 *     source's own order (its featured items first: Codex's featured plugins fill the Codex shelf in their order).
 * What cannot be installed and the skills inside plugins are on no shelf.
 * @param {object[]} items every item, as the route answers them
 * @param {{ sourceShelves?: { key: 'sourceId'|'installState', value: string, label: string, size?: number }[] }} [o]
 * @returns {{ key: string, value: string, title?: string, label?: string, items: object[], total: number }[]}
 */
export function storeShelves(items, { sourceShelves = [] } = {}) {
  const pool = items.filter((item) => !item.parentId && !item.unavailable);
  const byCategory = new Map();
  for (const item of pool) {
    if (!item.category) continue;
    const key = keysOf(item).category;
    let row = byCategory.get(key);
    if (!row) byCategory.set(key, row = { key, count: 0, sources: new Set(), labels: new Map() });
    row.count++;
    row.sources.add(item.source?.id);
    row.labels.set(item.category, (row.labels.get(item.category) || 0) + 1);
  }
  const shelves = [...byCategory.values()]
    .map((row) => ({ ...row, label: [...row.labels.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0] }))
    .sort((a, b) => b.sources.size - a.sources.size || b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, QUERY_LIMITS.categoryShelves)
    .map((row) => ({ key: 'category', value: row.label, title: row.label, items: defaultOrder(pool.filter((item) => item.category && keysOf(item).category === row.key)).slice(0, QUERY_LIMITS.shelfItems), total: row.count }));
  for (const shelf of sourceShelves) {
    const read = FILTERS[shelf.key];
    if (!read) continue;
    const own = pool.filter((item) => read(item) === shelf.value);
    if (!own.length) continue;
    shelves.push({ key: shelf.key, value: shelf.value, label: shelf.label, items: defaultOrder(own).slice(0, shelf.size || QUERY_LIMITS.shelfItems), total: own.length });
  }
  return shelves;
}

/**
 * The featured row: at most twelve items, at most four of a source.
 *
 * Who chooses: a source whose own editors feature items (`upstream`: Codex's `featuredPluginIds`) is featured by
 * them, in their order. A source without such a list is featured by a rule: an item with a description worth
 * showing, an own icon first, then an order that changes every UTC day.
 *
 * The two hero slots are the row's first two: one skill, then one plugin. Each slot is one source's a day, in
 * turn among the sources that have something of that kind to feature (so Claude Code's plugins and Codex's share
 * the plugin hero day by day, however long either catalog is). Inside the source of the day, a list of its own
 * editors gives its picks one after another, a different one each turn; a rule gives the day's first.
 * @param {object[]} items
 * @param {object} [o]
 * @param {string[]} [o.sourceOrder] @param {Record<string, string[]>} [o.upstream] @param {string} [o.day] YYYY-MM-DD
 * @param {(item: object) => boolean} [o.hasIcon] whether an item has a picture of its own (default: `item.hasIcon`)
 */
export function featuredIds(items, { sourceOrder = [], upstream = {}, day = '', hasIcon = (item) => !!item.hasIcon } = {}) {
  const words = value => fold(value).match(/[\p{L}\p{N}]+/gu)?.join(' ') || '';
  function eligible(item) {
    const description = words(item.description);
    return description.split(' ').length >= 3 &&
      ![words(item.name), words(item.displayName)].includes(description);
  }
  const rank = id => createHash('sha256').update(day + '/' + id).digest('hex');
  const dayNumber = Number.isFinite(Date.parse(day)) ? Math.floor(Date.parse(day) / 86400000) : 0;
  const edited = sourceOrder.map(source => upstream[source]?.length > 0);
  const pools = sourceOrder.map(source => {
    const own = items.filter(i => (i.source?.id || i.sourceId) === source && !i.parentId && !i.unavailable);
    if (upstream[source]?.length) {
      const byId = new Map(own.map(i => [i.id, i]));
      return [...new Set(upstream[source])].map(id => byId.get(id)).filter(Boolean);
    }
    return own.filter(eligible).map(item => ({item, score:rank(item.id)}))
      .sort((a,b) => Number(!!hasIcon(b.item)) - Number(!!hasIcon(a.item)) || a.score.localeCompare(b.score))
      .map(entry => entry.item);
  });
  const taken = pools.map(() => 0);
  const result = [];
  function take(source, index) {
    result.push(pools[source].splice(index, 1)[0].id);
    taken[source]++;
  }
  for (const kind of KINDS) {
    const sources = pools.map((_, source) => source).filter(source => pools[source].some(i => i.kind === kind));
    if (!sources.length) continue;
    const source = sources[dayNumber % sources.length];
    const ofKind = pools[source].map((i, index) => (i.kind === kind ? index : -1)).filter(index => index >= 0);
    take(source, edited[source] ? ofKind[Math.floor(dayNumber / sources.length) % ofKind.length] : ofKind[0]);
  }
  while (result.length < QUERY_LIMITS.featured) {
    const available = pools.map((_, source) => source).filter(source => pools[source].length && taken[source] < QUERY_LIMITS.featuredPerSource);
    if (!available.length) break;
    available.sort((a,b) => taken[a] - taken[b]);
    take(available[0], 0);
  }
  return result;
}
