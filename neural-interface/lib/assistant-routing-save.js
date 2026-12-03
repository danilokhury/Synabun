// ═══════════════════════════════════════════
// SynaBun — Assistant: how a saved route is checked and saved
// ═══════════════════════════════════════════
//
// One place for what happens when a row of Model routes is saved, whoever asks:
//   the routes editor         PUT /api/assistant/routing (lib/assistant-api.js), the owner's page only
//   an approved route change  lib/assistant-route-proposals.js, after the owner approved the Assistant's proposal
// Both run the same checks on the same catalog, save through the config store (lib/assistant-config.js patchRouting:
// the shape, the provider, the account id, the version) and tell every window (`assistant:routing-changed`).
//
//   check(preferences)  → { preferences, corrections } or throws ROUTING_INVALID with the field:
//     a class that needs sight (design)   a new or changed route must be a worker on a model confirmed to see and
//                                         available (the router's designFit). It fails closed: without a catalog
//                                         value the route is refused. Clearing the row is always allowed, and a
//                                         route the user already has is not checked again.
//     a class that makes a medium         always a worker, on a model that generates the medium (targetMakes)
//     every route with an effort          the effort is one its model takes (corrected, and reported)
//   save({ preferences | taskClass + preference, patch?, expectedVersion, beforeCommit? })
//                       → { routing, version, corrections }: check, then one patchRouting and one broadcast

import { designFit, targetMakes } from './assistant-router.js';
import { normalizeEffort } from './effort-levels.js';

function routingInvalid(field, message) {
  const error = new Error(message);
  error.code = 'ROUTING_INVALID';
  error.field = field;
  error.status = 400;
  return error;
}

/** The same saved route (kind, provider, model, effort), whatever its label or bookkeeping. */
export function samePreference(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return (a.kind || 'dispatch') === (b.kind || 'dispatch') && String(a.provider || '') === String(b.provider || '')
    && String(a.model || '') === String(b.model || '') && String(a.effort || '') === String(b.effort || '');
}

export function createRoutingSaver({ configStore, catalog = null, taskClasses = {}, broadcastSync = () => {} } = {}) {
  if (!configStore) throw new Error('createRoutingSaver requires configStore');
  const classKeys = () => [...Object.keys(taskClasses || {}), 'vision'];

  async function catalogValue() {
    if (!catalog?.full) return null;
    try { return await catalog.full(); } catch { return catalog.peek?.() || null; }
  }

  async function checkSight(preferences) {
    const saved = configStore.routing?.()?.preferences || {};
    let cat;
    for (const [key, pref] of Object.entries(preferences)) {
      const meta = taskClasses?.[key] || null;
      if (meta?.vision !== true || !pref || typeof pref !== 'object' || samePreference(pref, saved[key])) continue;
      if (pref.kind === 'direct') throw routingInvalid(`preferences.${key}`, `${meta.label} always runs on a worker: pick a model, not "here".`);
      if (!pref.provider) continue; // patchRouting refuses it with the precise field
      const name = pref.label || pref.model || `the ${pref.provider} default model`;
      if (cat === undefined) cat = await catalogValue();
      if (!cat) throw routingInvalid(`preferences.${key}`, `Can't confirm that ${name} can see images right now: the model catalog is unavailable. Try again shortly, or clear the ${meta.label} row.`);
      const fit = designFit(cat, { ...pref, kind: 'dispatch' });
      if (fit !== 'ok') {
        throw routingInvalid(`preferences.${key}`, `${name} ${fit === 'blind' ? "can't see images" : fit === 'unavailable' ? "isn't available right now" : "isn't known to see images"}; ${meta.label} needs a model that can.`);
      }
    }
  }

  /** The preferences of a routing patch, checked: → { preferences, corrections }. */
  async function check(raw) {
    const corrections = [];
    if (!raw || typeof raw !== 'object') return { preferences: raw, corrections };
    await checkSight(raw);
    if (!catalog?.full) return { preferences: raw, corrections };
    const cat = await catalogValue();
    const preferences = {};
    for (const [key, value] of Object.entries(raw)) {
      let pref = value;
      const meta = taskClasses?.[key] || null;
      if (pref && typeof pref === 'object' && meta?.requires) {
        if (meta.dispatchOnly) pref = { ...pref, kind: 'dispatch' };
        if (cat && pref.provider && !targetMakes(cat, pref, meta.requires)) {
          throw routingInvalid(`preferences.${key}`, `${pref.label || pref.model || `the ${pref.provider} default model`} can't generate ${meta.requires === 'video' ? 'videos' : 'images'}; ${meta.label} needs a model that does.`);
        }
      }
      if (!pref || typeof pref !== 'object' || !pref.effort) { preferences[key] = pref; continue; }
      const { effort, corrected } = normalizeEffort({ provider: pref.provider, model: pref.model || null, effort: pref.effort, catalog: cat });
      if (corrected) corrections.push({ key, field: 'effort', from: corrected.from, to: corrected.to, reason: 'effort_unsupported' });
      preferences[key] = { ...pref, effort };
    }
    return { preferences, corrections };
  }

  /**
   * Save a routing patch (`patch`: any of the config store's routing fields), or one row (`taskClass` + `preference`,
   * null clears it). `expectedVersion`, when given, must be the routing version on disk (409 VERSION_CONFLICT).
   * `beforeCommit`, when given, is called right before the write, after every check: it throws to write nothing
   * (an approved route change whose card was closed meanwhile).
   */
  async function save({ patch = null, taskClass = null, preference = undefined, expectedVersion = null, beforeCommit = null } = {}) {
    if (!configStore.patchRouting) {
      const error = new Error('Routing settings are read-only');
      error.code = 'CONFIG_UNAVAILABLE';
      error.status = 503;
      throw error;
    }
    const clean = { ...(patch && typeof patch === 'object' ? patch : {}) };
    if (taskClass) clean.preferences = { ...(clean.preferences || {}), [taskClass]: preference === undefined ? null : preference };
    let corrections = [];
    if (clean.preferences && typeof clean.preferences === 'object') {
      const checked = await check(clean.preferences);
      clean.preferences = checked.preferences;
      corrections = checked.corrections;
    }
    // The caller's last word, synchronous with the write: nothing is awaited between it and patchRouting.
    if (typeof beforeCommit === 'function') beforeCommit();
    const saved = configStore.patchRouting(clean, { expectedVersion, taskClasses: classKeys() });
    try { broadcastSync({ type: 'assistant:routing-changed', version: configStore.version() }); } catch { /* the file is saved */ }
    return { routing: saved.routing, version: saved.version, corrections, preference: taskClass ? saved.routing?.preferences?.[taskClass] || null : undefined };
  }

  return { check, save };
}
