// SynaBun Neural Interface — which models and context versions the user switched off (DOM-free)
//
// The lists: Assistant → Models for Claude Code, Codex and Antigravity (GET /api/assistant/hidden-models), Settings →
// OpenCode for OpenCode (ocp-hidden-models.js). One matching rule for every page that reads them: the Schedules
// window's warning (schedule-model-warning.js) and the template editor (ui-automation-studio.js).
//
// A context version is its own switch (lib/assistant-catalog.js hiddenModelId): Codex "gpt-x[extended]", Claude
// "opus[1m]". Automations store the base model and the context mode apart, so the id to check is the base model with
// the suffix of its context, never the other one.
//
// The matching rule is hiddenModelId's (and asst-brain-picker.js hiddenModelFor's): Claude Code, Codex and
// Antigravity match the id itself, case-insensitive, and nothing else (an alias such as "opus" is off only when
// "opus" is on the list); OpenCode matches its full "provider/model" id or a bare model id (ocp-hidden-models.js
// hiddenModelMatch). A list that is not known (not loaded, failed, unreadable) is null: then nothing is off.
//
// Pages load this module by address, after the page is shown: the boot budget has no room for it
// (tests/boot-critical-path.test.mjs).

import { automationContextOptions, normalizeAutomationSelection } from './automation-context.js';
import { hiddenModelMatch } from './ocp-hidden-models.js';

/** The providers whose switched-off list is GET /api/assistant/hidden-models's (OpenCode's is ocp-hidden-models.js). */
export const ASSISTANT_LIST_PROVIDERS = Object.freeze(['claude-code', 'codex', 'antigravity']);

const CONTEXT_SUFFIX = Object.freeze({ codex: { extended: '[extended]' }, 'claude-code': { '1m': '[1m]' } });

/** The id a switch names for base model `model` at `contextMode` ("gpt-x" + "extended" → "gpt-x[extended]"). */
export function contextVersionId(profile, model, contextMode) {
  return `${model}${CONTEXT_SUFFIX[profile]?.[contextMode] || ''}`;
}

/**
 * The switched-off entry `id` names for `profile`, else null. `lists` is { [provider]: ids | Set | null }:
 * a provider whose list is null or absent is unknown, and an unknown list never says a model is off.
 */
export function switchedOffModel(profile, id, lists) {
  const want = String(id || '').trim();
  if (!want || !profile) return null;
  const list = lists?.[profile];
  if (list === null || list === undefined || typeof list[Symbol.iterator] !== 'function') return null;
  if (profile === 'opencode') return hiddenModelMatch(want, list);
  const key = want.toLowerCase();
  for (const entry of list) if (String(entry).toLowerCase() === key) return String(entry);
  return null;
}

/**
 * The context versions `model` can be chosen at (automationContextOptions over the provider's `models`) and which of
 * them are switched off: { off, usable, allOff } — context modes, in the menu's order. `allOff`: no version is left,
 * so the model itself is not a choice.
 * While the provider's models are not loaded, its versions are not known and nothing is off. `contextMode` is the
 * version a saved selection runs at: when its row cannot say which versions exist (not listed, or the static
 * stand-in list), that version counts as one, so a saved "opus" at 1M is not off because "opus" is.
 */
export function contextVersions(profile, model, models, lists, contextMode = null) {
  const base = normalizeAutomationSelection(profile, model).model;
  const rows = Array.isArray(models) ? models : [];
  const modes = automationContextOptions(profile, base, rows).map((choice) => choice.id);
  const row = rows.find((entry) => entry?.id === base);
  if (contextMode && !modes.includes(contextMode) && (!row || row.catalogSource === 'fallback')) modes.push(contextMode);
  const isOff = (mode) => !!base && rows.length > 0 && !!switchedOffModel(profile, contextVersionId(profile, base, mode), lists);
  const off = modes.filter(isOff);
  return { off, usable: modes.filter((mode) => !off.includes(mode)), allOff: off.length === modes.length };
}

/**
 * The lists of a GET /api/assistant/hidden-models answer (or the providers of an assistant:hidden-models-changed
 * broadcast) for switchedOffModel: { 'claude-code', codex, antigravity } as arrays, each null when the answer does
 * not know it (no answer, a refusal, an unreadable file). OpenCode's comes from ocp-hidden-models.js instead.
 */
export function assistantListsFrom(data) {
  const out = Object.fromEntries(ASSISTANT_LIST_PROVIDERS.map((p) => [p, null]));
  if (!data || typeof data !== 'object' || data.ok === false) return out;
  const providers = data.providers && typeof data.providers === 'object' ? data.providers : null;
  if (!providers || data.readable?.assistant === false) return out;
  for (const p of ASSISTANT_LIST_PROVIDERS) {
    if (data.hiddenUnknown?.[p]) continue;
    if (Array.isArray(providers[p])) out[p] = providers[p].map(String);
  }
  return out;
}
