// SynaBun Neural Interface — does a schedule run on a model the user switched off? (DOM-free)
//
// A scheduled launch does not look at the switched-off lists (Assistant → Models for Claude Code, Codex and
// Antigravity; Settings → OpenCode for OpenCode): a schedule keeps running on such a model, and the Schedules
// window only says so. Nothing here blocks a save, a switch, a "Run now" or a launch.
//
// "The model a schedule runs on" is exactly what server.js launchScheduledLoop takes: resolveAutomationOverrides
// (the schedule's own value, else its group's, else its template's, field by field, as the launch does), then
// normalizeAutomationSelection and the context mode it settles on (resolveAutomationLaunchChoice: none = 'default').
// Which id that is and what "switched off" means are switched-off-models.js's (a context version is its own switch; a
// list that is not known says nothing), shared with the template editor and exported here too.

import { normalizeAutomationSelection, resolveAutomationOverrides, validAutomationContextMode } from './automation-context.js';
import { contextVersionId, switchedOffModel } from './switched-off-models.js';

export { ASSISTANT_LIST_PROVIDERS, assistantListsFrom, switchedOffModel } from './switched-off-models.js';

/** Where the run's model comes from: 'schedule' | 'group' | 'template' (the first level that names one). */
function modelSource(schedule, group, template) {
  if (schedule?.model) return 'schedule';
  if (group?.model) return 'group';
  if (template?.model) return 'template';
  return null;
}

/**
 * The model a launch of `schedule` uses, with `group` and `template` as the launch reads them:
 * { profile, model, contextMode, id, source, sourceName } — `model` the base id, `id` the id of the context the
 * run uses (the one a switch names), `source` the level the model comes from and `sourceName` that group's or
 * template's name. null when no model is set (the provider's default) or the context cannot run on that provider
 * (the launch refuses it before it starts).
 */
export function effectiveScheduleModel(schedule = {}, group = null, template = null) {
  const resolved = resolveAutomationOverrides(schedule || {}, group || {}, template || {});
  const selection = normalizeAutomationSelection(resolved.profile, resolved.model, resolved.contextMode);
  if (!selection.model) return null;
  const contextMode = selection.contextMode || 'default';
  if (!validAutomationContextMode(resolved.profile, contextMode)) return null;
  const source = modelSource(schedule, group, template);
  const sourceName = source === 'group' ? (group?.name || '') : source === 'template' ? (template?.name || '') : '';
  return { profile: resolved.profile, model: selection.model, contextMode, id: contextVersionId(resolved.profile, selection.model, contextMode), source, sourceName };
}

/**
 * What the Schedules window says about `schedule`: null, or { profile, model, contextMode, id, offId, source,
 * sourceName, enabled }. `activeOnly`: a paused schedule gets nothing (the list); the editor passes false and
 * words the note by `enabled`.
 */
export function scheduleModelWarning(schedule, { group = null, template = null, lists = null, activeOnly = true } = {}) {
  if (!schedule) return null;
  const enabled = schedule.enabled !== false;
  if (activeOnly && !enabled) return null;
  const run = effectiveScheduleModel(schedule, group, template);
  if (!run) return null;
  const offId = switchedOffModel(run.profile, run.id, lists);
  return offId ? { ...run, offId, enabled } : null;
}

/** Where the user switches `profile`'s models on again, as an i18n key stem ('assistant' | 'opencode'). */
export function switchPlaceOf(profile) {
  return profile === 'opencode' ? 'opencode' : 'assistant';
}
