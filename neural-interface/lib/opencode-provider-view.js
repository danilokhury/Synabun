// ═══════════════════════════════════════════
// SynaBun Neural Interface — OpenCode provider views
// ═══════════════════════════════════════════
// GET /api/opencode/providers/full answers with OpenCode's provider list,
// `{ all, default, connected }`. `all` is the whole models.dev catalog (on a
// typical install 231 providers and 9,069 models, about 7 MB of JSON) while a
// model picker only ever lists the providers that are connected (two or three).
// The compact view keeps those, with every field of their models a picker,
// the context gauge, the composer or the Assistant's catalog reads, and leaves
// out what none of them reads (credentials and request options included).
// Pure: no I/O, so the route, the catalog's in-process read and the tests share it.

import { applyOpencodeCostOverride } from './assistant-pricing.js';

const PROVIDER_FIELDS_LEFT_OUT = new Set(['env', 'options', 'key', 'npm', 'api']);
const MODEL_FIELDS_LEFT_OUT = new Set(['options', 'headers', 'provider']);

/** An answer of OpenCode's /provider: `{ all: [...] }` (an object; a web page or an error body is not one). */
export function isProviderCatalog(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  return Array.isArray(data.all) || (!!data.all && typeof data.all === 'object');
}

function providersOf(data) {
  if (Array.isArray(data?.all)) return data.all;
  return data?.all && typeof data.all === 'object' ? Object.values(data.all) : [];
}

/**
 * Whether a provider list is the serve's own list, or the answer of a serve that has not loaded it yet.
 *
 * An OpenCode 2 serve answers its health check (/api/info) before it has loaded a location's catalog, and until then
 * /api/provider, /api/model and /api/integration answer 200 with empty lists (measured on 2.6.4, 2026-12-18: the
 * first read of a location after a start is always empty, the lists arrive some hundred milliseconds to seconds
 * later with `integration.updated`, `provider.updated` and `model.updated`). A loaded serve always lists something:
 * the integrations of the catalog it ships with are there with no account at all (`all` holds every provider and
 * every integration, connected or not). So an answer with nothing in `all` is "not loaded yet", never "this
 * OpenCode has no models": it is not kept, not announced and not taken for a list. "Nothing connected" is a loaded
 * list whose `connected` is empty.
 */
export function providerCatalogLoaded(data) {
  return isProviderCatalog(data) && providersOf(data).length > 0;
}

/**
 * The same question of the compact view, whose `all` holds the connected providers only: `total` is the size of the
 * whole catalog it was made from. (A compact view from before `total` existed is taken as loaded.)
 */
export function compactCatalogLoaded(compact) {
  if (!isProviderCatalog(compact)) return false;
  if (compact.total === undefined) return true;
  return Number(compact.total) > 0 || providersOf(compact).length > 0;
}

/**
 * The events of an OpenCode serve after which its provider list is read again. Every name any OpenCode 2 has used
 * for it stays listed: 2.6 announces a loaded or changed catalog as `provider.updated` / `model.updated` /
 * `integration.updated` and no longer as `catalog.updated`, and sends `models-dev.refreshed` only when it fetched the
 * catalog anew (measured on 2.6.4, 2026-12-18). public/shared/ocp-v2/ocp-v2-status-logic.js keeps the same list for
 * the panel (PROVIDER_CATALOG_EVENTS there; tests/opencode-provider-loaded.test.mjs compares the two).
 */
export const PROVIDER_CATALOG_EVENTS = Object.freeze([
  'catalog.updated', 'models-dev.refreshed', 'provider.updated', 'model.updated', 'integration.updated', 'integration.connection.updated',
]);
export function isProviderCatalogEvent(eventType) {
  const type = String(eventType || '');
  return PROVIDER_CATALOG_EVENTS.includes(type) || type.startsWith('integration.');
}

function slimModel(model, providerId = null, modelId = null) {
  if (!model || typeof model !== 'object') return model;
  const out = {};
  for (const [key, value] of Object.entries(model)) if (!MODEL_FIELDS_LEFT_OUT.has(key)) out[key] = value;
  const pid = providerId || model.providerID || null;
  const mid = model.id || model.modelID || modelId || null;
  // Like the catalog and the OpenCode 2 client: an overridden model gets its price even when the
  // upstream row has no cost; a row with neither keeps no cost key.
  if (pid && mid) {
    const cost = applyOpencodeCostOverride(pid, mid, out.cost);
    if (cost !== undefined) out.cost = cost;
  }
  return out;
}

function slimProvider(provider) {
  const out = {};
  const pid = provider?.id || provider?.providerID || null;
  for (const [key, value] of Object.entries(provider || {})) {
    if (PROVIDER_FIELDS_LEFT_OUT.has(key)) continue;
    if (key === 'models') {
      if (Array.isArray(value)) out.models = value.map((model) => slimModel(model, pid));
      else if (value && typeof value === 'object') out.models = Object.fromEntries(Object.entries(value).map(([id, model]) => [id, slimModel(model, pid, id)]));
      else out.models = value;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * The providers a picker lists: the connected ones (every provider when the
 * answer names none), in OpenCode's order, `default` and `connected` as given.
 */
export function compactProviderCatalog(data) {
  if (!isProviderCatalog(data)) return null;
  const connected = Array.isArray(data.connected) ? data.connected.map((entry) => String(entry && typeof entry === 'object' ? (entry.id || entry.name || '') : entry || '')).filter(Boolean) : null;
  const wanted = connected ? new Set(connected) : null;
  const all = providersOf(data).filter((provider) => provider?.id && (!wanted || wanted.has(String(provider.id)))).map(slimProvider);
  return {
    all,
    default: data.default && typeof data.default === 'object' ? { ...data.default } : {},
    ...(Array.isArray(data.connected) ? { connected: [...data.connected] } : {}),
    // How many providers the whole catalog has (Settings → OpenCode says how many it hides).
    total: providersOf(data).length,
  };
}

/** What makes two answers the same list for a picker: connected providers, their model ids, the defaults, the catalog's size. */
export function providerCatalogSignature(data) {
  if (!isProviderCatalog(data)) return '';
  const providers = providersOf(data);
  const connected = Array.isArray(data.connected) ? data.connected.map(String) : null;
  const listed = providers
    .filter((provider) => provider?.id && (!connected || connected.includes(String(provider.id))))
    .map((provider) => {
      const models = Array.isArray(provider.models) ? provider.models.map((m) => m?.id || '') : Object.keys(provider.models || {});
      return `${provider.id}:${models.join(',')}`;
    });
  let modelCount = 0;
  for (const provider of providers) modelCount += Array.isArray(provider?.models) ? provider.models.length : Object.keys(provider?.models || {}).length;
  return JSON.stringify([connected, listed, data.default || {}, providers.length, modelCount]);
}
