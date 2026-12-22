// ═══════════════════════════════════════════
// SynaBun Assistant — model routing UI
// ═══════════════════════════════════════════
// The assistant's brain decides where each task runs (here, a dispatched
// agent, the computer). This module renders that decision:
//   · createRouteModeControl — toolbar chip: Always ask / Ask when unsure / Never ask
//   · renderRouteCard        — the route card (control_request subtype 'route')
//   · createRouteLine        — the compact "⇄ code → Sonnet 5 · high · 86%" transcript line
//   · openRoutesEditor       — "Model routes…" modal (per task-class preferences)
// normalizeRouteRequest / routeOptions / buildRouteResponse / routeLineParts
// are pure (node:test covers them); nothing touches `document` at import time.
//
// The card's Here / Dispatch switch reads the packet's `sides` / `defaults`
// (routeCardSides; derived from the options' kinds for an older server).
// Wire contract: answer = control_response { kind:'route', optionId, target?,
// remember, decline? }; "Other…" sends optionId:'other' + target. Invalid
// answers come back as { type:'error', code:'ROUTE_INVALID' } — the card stays
// open. `synabun.route` events (phase card|auto|decided|pending|expired|
// declined|cancelled) update the line in place by routeId.

import { fetchClaudeAccounts, fetchCodexAccounts, getEffortLevelsForModel } from '../agent-runtime-options.js';
import { onOpencodeVisibilityChange, opencodeModelEnabled } from '../ocp-hidden-models.js';
import { fetchManageCatalog, patchHiddenModels } from './asst-api.js';
import { catalogModelRow, fmtModelPrice, hiddenModelFor, ICON_CARET, invalidateModelCatalog, openModelMenu } from './asst-brain-picker.js';
// The Routes editor's model lists (where they come from, how they stay current): asst-route-models.js.
import { closeMenu, isMenuOpen, openMenu } from './asst-menu.js';
import { decorateControlHead } from './asst-control.js';
import { accountSummary } from '../account-view.js';
import { accountUsageText, autoAccountLabel } from '../account-usage.js';
import { registerLaunchPrefetch } from '../launch-prefetch.js';
import { createLazyModule } from '../lazy-module.js';
import {
  DEFAULT_ROUTE_MODE,
  displayProvider,
  fmtConfidence,
  modelShortName,
  normalizeBrain,
  normalizeProvider,
  normalizeRouteMode,
  providerLabel,
  providerMeta,
  ROUTE_MODES,
  routeKindLabel,
  routeTargetLabel,
  routeEffortWord,
  routeLabelEffortWord,
  ROUTE_EFFORT_OFF,
  OPTIONAL_PROVIDERS,
  UNPRICED_PROVIDERS,
} from './asst-state.js';

function str(v) { return v == null ? '' : String(v).trim(); }

/**
 * The route card's effort choices for a model (Auto is the card's own first item): Off (`none`, no
 * thinking) first where the model can honor it, then its levels. Mirrors lib/effort-levels.js
 * supportsEffortOff: Claude Code whenever the model thinks at all (the SDK disables thinking);
 * Codex / OpenCode only when the model lists `none`; Antigravity never. → [{ id, label, off }].
 */
export function routeEffortChoices(provider, row) {
  const levels = getEffortLevelsForModel(provider, row).filter(e => e.id !== 'off');
  const offId = ROUTE_EFFORT_OFF;
  const rest = levels.filter(e => String(e.id).toLowerCase() !== offId).map(e => ({ id: e.id, label: e.label || e.id, off: false }));
  const listsOff = levels.some(e => String(e.id).toLowerCase() === offId);
  // (A Claude model whose CLI cannot turn its thinking off, `thinkingOff: false`, offers no Off.)
  const alwaysOn = provider === 'claude-code' && !!row && (row.thinkingOff === false || row.supportsThinkingOff === false);
  const canOff = provider === 'claude-code' ? rest.length > 0 && !alwaysOn : provider === 'antigravity' ? false : listsOff;
  return canOff ? [{ id: offId, label: 'Off', off: true }, ...rest] : rest;
}
function num(v) { const n = Number(v); return v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(n) ? n : null; }
function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
function arr(v) { return Array.isArray(v) ? v : []; }
function firstStr(...values) { for (const v of values) { const s = str(v); if (s) return s; } return ''; }

export function routeDisplayAccount(target, t = null) {
  if (target?.accountId === 'auto') return autoAccountLabel(t);
  if (target?.account) return [accountSummary(target.account, target.provider === 'codex' ? 'codex' : 'claude'), accountUsageText(target.account, t)].join(' · ');
  return target?.accountId ? tf(t)('assistant.routes.account.removed', '{id} · account removed', { id: target.accountId }) : '';
}
function routeAccountError(error, t) {
  if (error?.code === 'ACCOUNT_NO_SUBSCRIPTION') return tf(t)('assistant.accountUsage.noSubscription', 'Auto requires a signed-in subscription account.');
  return error?.code === 'ACCOUNT_NOT_FOUND'
    ? tf(t)('assistant.routes.account.removedHint', 'Account removed. Save another account choice before running this route.')
    : tf(t)('assistant.routes.account.signedOut', 'Signed out. Sign in from the provider account menu before running this route.');
}

/** Local translator: hooks.t when it resolves, else the fallback with {param} interpolation. */
function tf(t) {
  return (key, fallback, params) => {
    const v = typeof t === 'function' ? t(key, params) : undefined;
    if (v && v !== key && typeof v === 'string') return v;
    return params ? String(fallback).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? params[k] : `{${k}}`)) : fallback;
  };
}

/**
 * A task class in the user's language, keyed by its id (`assistant.routes.taskClass.<id>`); the server's
 * label (English) is the fallback. `lower` is the sentence form.
 */
export function routeClassLabel(taskClass, serverLabel, t, { lower = false } = {}) {
  const tr = tf(t);
  const id = str(taskClass);
  const base = str(serverLabel) || humanizeClass(id);
  const label = id ? tr(`assistant.routes.taskClass.${id}`, base) : base;
  return lower ? label.toLowerCase() : label;
}

/**
 * An effort id in the user's language (`assistant.routes.effortWord.<id>`), for display only: the id that is
 * sent back to the server never changes. A locale that only repeats the id (English), or has no key, and an
 * id nothing names (an OpenCode variant) keep `fallback` (default: the card's own word, "none" → "off").
 */
export function routeEffortLabel(effort, t, fallback) {
  const id = str(effort);
  const raw = routeEffortWord(id);
  const base = fallback == null ? raw : fallback;
  if (!id) return base;
  const v = tf(t)(`assistant.routes.effortWord.${id.toLowerCase()}`, '');
  return v && v !== raw ? v : base;
}

/** A row's title with its trailing effort word in the user's language (the stored title stays English). */
export function routeTitleLocalized(o, t) {
  const title = str(o?.title);
  if (!o?.titleEffort || !o?.effort) return title;
  const word = routeEffortLabel(o.effort, t);
  return word === routeEffortWord(o.effort) ? title : `${routeTitleWithoutEffort(title, o.effort)} · ${word}`;
}

function humanizeClass(value) {
  const s = str(value).replace(/[_-]+/g, ' ');
  return s ? s[0].toUpperCase() + s.slice(1) : 'General';
}

// ── Mode labels ─────────────────────────────────────────────────────────────

export function routeModeLabel(mode, t) {
  const tr = tf(t);
  const m = normalizeRouteMode(mode, DEFAULT_ROUTE_MODE);
  if (m === 'always-ask') return tr('assistant.routes.mode.always', 'Always ask');
  if (m === 'never') return tr('assistant.routes.mode.never', 'Never ask');
  return tr('assistant.routes.mode.unsure', 'Ask when unsure');
}

export function routeModeDescription(mode, model, t, askBelow = 0.75) {
  const tr = tf(t);
  const m = normalizeRouteMode(mode, DEFAULT_ROUTE_MODE);
  if (m === 'always-ask') return tr('assistant.routes.mode.alwaysDesc', 'Confirm every actionable task.');
  if (m === 'never') return tr('assistant.routes.mode.neverDesc', 'Run saved routes immediately; otherwise the assistant chooses.');
  return tr('assistant.routes.mode.unsureDesc', 'Confirm below {pct}% confidence or when a model cannot run the task.', { pct: Math.round(askBelow * 100) });
}

// ── Pure model ──────────────────────────────────────────────────────────────

function priceOf(p) {
  const o = obj(p);
  if (!o) return null;
  const input = num(o.input);
  const output = num(o.output);
  if (input == null && output == null) return null;
  return { input, output, unit: str(o.unit) || null };
}

function normalizeRouteOption(o) {
  const src = obj(o);
  if (!src) return null;
  const id = str(src.id);
  if (!id) return null;
  return {
    id,
    kind: str(src.kind) || 'direct',
    provider: normalizeProvider(src.provider, str(src.provider) || null),
    model: str(src.model),
    effort: str(src.effort) || null,
    ...(Object.hasOwn(src, 'accountId') ? { accountId: src.accountId, accountChoice: src.accountChoice || null, account: obj(src.account), accountError: obj(src.accountError) } : {}),
    // 'direct' on a worker ("here" on an account other than this conversation's): it runs on a worker.
    accountKind: str(src.accountKind) || null,
    label: str(src.label),
    badge: str(src.badge) || null,
    // Always ask: the user's saved route for the class (its side starts on it; the card still asks).
    saved: src.saved === true,
    tier: str(src.tier) || null,
    vision: src.vision === true,
    price: priceOf(src.price),
    contextWindow: num(src.contextWindow),
    ...(src.agentRef ? { agentRef: str(src.agentRef) } : {}),
    reason: str(src.reason),
    warning: str(src.warning) || null,
    budget: str(src.budget) || null,
    disabled: src.disabled === true,
    disabledReason: str(src.disabledReason) || null,
  };
}

function normalizeRouteSides(sides) {
  const src = obj(sides);
  if (!src) return null;
  const side = (s) => (obj(s) ? { available: s.available !== false, reason: str(s.reason) || null, code: str(s.code) || null } : null);
  return { direct: side(src.direct), dispatch: side(src.dispatch) };
}

export function routeSplitText(split, t) {
  if (!split || !Number.isInteger(split.workers)) return '';
  const label = tf(t)( 'assistant.routes.splitWorkers', '{count} workers planned', { count: split.workers });
  return `${label}: ${arr(split.slices).map(String).join(' · ')}${split.reason ? ` — ${split.reason}` : ''}`;
}

/** Normalize a route control packet (or its `request`) into the card model. */
export function normalizeRouteRequest(packet) {
  const p = obj(packet);
  if (!p) return null;
  const req = obj(p.request) || p;
  const requestId = firstStr(p.request_id, p.requestId, req.request_id, req.requestId);
  const routeId = firstStr(req.routeId, req.route_id, p.routeId) || requestId;
  if (!requestId && !routeId) return null;
  const brain = obj(req.brain) || {};
  const other = obj(req.other) || {};
  const remember = obj(req.remember) || {};
  const decline = obj(req.decline) || {};
  return {
    requestId: requestId || routeId,
    routeId,
    origin: str(req.origin) || 'agent_route',
    runIds: arr(req.runIds).map(String).filter(Boolean),
    workflowId: str(req.workflowId) || null,
    sessionId: str(req.sessionId) || null,
    taskId: str(req.taskId) || null, taskKey: str(req.taskKey),
    mode: normalizeRouteMode(req.mode, null),
    reasons: arr(req.reasons).map(String).filter(Boolean),
    taskClass: str(req.taskClass) || 'general',
    taskClassLabel: str(req.taskClassLabel) || humanizeClass(req.taskClass),
    summary: str(req.summary),
    plannedSplit: obj(req.plannedSplit),
    confidence: num(req.confidence),
    needsVision: req.needsVision === true,
    // Image / video creation: the medium the model must generate ('image' | 'video'), always on a worker.
    requires: req.requires === 'image' || req.requires === 'video' ? req.requires : null,
    needsHost: req.needsHost === true || req.sides?.dispatch?.code === 'host_only',
    // The task needs host access and the worker sandbox is off: a worker may take it, without a sandbox.
    hostAccess: req.hostAccess === true && req.needsHost !== true && req.sides?.dispatch?.code !== 'host_only',
    dispatchOnly: req.dispatchOnly === true,
    // Design: only models that can see.
    visionOnly: req.visionOnly === true,
    brain: {
      provider: normalizeProvider(brain.provider, str(brain.provider) || null),
      model: str(brain.model),
      label: str(brain.label),
      vision: brain.vision === true,
    },
    options: arr(req.options).map(normalizeRouteOption).filter(Boolean),
    defaultOptionId: str(req.defaultOptionId) || null,
    // The Here / Dispatch switch, as the router read it (null from a server older than the switch).
    sides: normalizeRouteSides(req.sides),
    defaults: obj(req.defaults) ? { direct: str(req.defaults.direct) || null, dispatch: str(req.defaults.dispatch) || null } : null,
    other: {
      allowed: other.allowed !== false,
      providers: arr(other.providers).map(String),
      catalogPath: str(other.catalogPath) || '/api/assistant/catalog',
    },
    remember: {
      available: remember.available === true,
      taskClass: str(remember.taskClass) || str(req.taskClass) || null,
      label: str(remember.label),
      current: remember.current == null ? null : str(remember.current),
    },
    decline: { allowed: decline.allowed !== false, label: str(decline.label) },
    // A WhatsApp conversation at Ask: approving this option also lets the assistant control the Mac for the task.
    computer: obj(req.computer) && str(req.computer.optionId) ? { optionId: str(req.computer.optionId) } : null,
    createdAt: req.createdAt || null,
    expiresAt: req.expiresAt || null,
  };
}

function modelKey(model) {
  return str(model).toLowerCase().replace(/:\d+$/, '');
}

/** Same destination: kind + provider + model + effort. */
export function sameRouteTarget(a, b) {
  if (!a || !b) return false;
  return (str(a.kind) || 'direct') === (str(b.kind) || 'direct')
    && str(a.provider) === str(b.provider)
    && modelKey(a.model) === modelKey(b.model)
    && (str(a.effort) || '') === (str(b.effort) || '') && str(a.accountId) === str(b.accountId);
}

const BADGE_RANK = { suggested: 0, remembered: 1, current: 2, capable: 3, cheaper: 4, stronger: 5 };

/** "images" / "videos" for an image / video creation class. */
function mediumWords(medium, tr) {
  return medium === 'video' ? tr('assistant.routes.medium.videos', 'videos') : tr('assistant.routes.medium.images', 'images');
}

function reasonLabel(reason, tr, medium = null) {
  switch (reason) {
    case 'always-ask': return tr('assistant.routes.reason.always', 'you asked to confirm routes');
    case 'low_confidence': return tr('assistant.routes.reason.lowConfidence', 'low confidence');
    case 'model_missing': return tr('assistant.routes.reason.modelMissing', 'model unavailable');
    case 'model_unknown': return tr('assistant.routes.reason.modelUnknown', 'unknown model');
    case 'model_disabled': return tr('assistant.routes.reason.modelDisabled', 'model disabled in OpenCode settings');
    case 'needs_vision': return tr('assistant.routes.reason.needsVision', 'needs vision');
    case 'needs_output': return tr('assistant.routes.reason.needsOutput', 'needs a model that makes {medium}', { medium: mediumWords(medium, tr) });
    case 'no_capable_model': return tr('assistant.routes.reason.noCapableModel', 'no model can make this');
    default: return str(reason).replace(/[_-]+/g, ' ');
  }
}

export function routeReasonLabels(n, t) {
  const tr = tf(t);
  return arr(n?.reasons).map(r => reasonLabel(r, tr, n?.requires)).filter(Boolean);
}

/** The word for a route kind in the user's language: "here", "dispatch", "computer". */
export function routeKindWord(kind, t = null) {
  const key = str(kind).toLowerCase();
  const word = key === 'direct' ? 'here' : key;
  return ['here', 'dispatch', 'computer'].includes(word) ? tf(t)(`assistant.routes.kind.${word}`, routeKindLabel(key)) : routeKindLabel(key);
}

function badgeText(o, n, tr) {
  const pct = fmtConfidence(n?.confidence);
  if (o.saved) return tr('assistant.routes.badge.saved', 'Saved route');
  switch (o.badge) {
    case 'suggested': return pct ? tr('assistant.routes.badge.suggestedPct', 'Suggested · {pct}', { pct }) : tr('assistant.routes.badge.suggested', 'Suggested');
    case 'remembered': return tr('assistant.routes.badge.remembered', 'Your choice');
    // On a worker, the model this conversation runs on is "the same model"; here it is the current one.
    case 'current': return o.kind === 'dispatch' ? tr('assistant.routes.badge.sameModel', 'Same model') : tr('assistant.routes.badge.current', 'Current');
    case 'capable':
      if (n?.requires) return n.requires === 'video' ? tr('assistant.routes.badge.makesVideo', 'Makes video') : tr('assistant.routes.badge.makesImages', 'Makes images');
      if (n?.visionOnly || n?.needsVision) return tr('assistant.routes.badge.canSee', 'Can see');
      return tr('assistant.routes.badge.canRun', 'Can run it');
    case 'cheaper': return tr('assistant.routes.badge.cheaper', 'Cheaper');
    case 'stronger': return tr('assistant.routes.badge.stronger', 'Stronger');
    default: return o.badge ? humanizeClass(o.badge) : '';
  }
}

// ── The effort in a row's title ───────────────────────────────────────────
// Two "here" rows can be on one model and differ only by effort (the brain's suggestion and the saved
// route, in Always ask): the title names the effort, so the row the card opens on reads as what it is.
// A title is read for the card's own words ("off" for `none`, the id otherwise) and the router's
// (lib/assistant-router.js effortWord: "thinking off"); it is written in the card's.

/** Whether `title` already ends in `effort` (" · high", " · thinking off"). */
export function routeTitleHasEffort(title, effort) {
  return !!routeLabelEffortWord(title, effort);
}

/** `title` without its trailing effort (`effort` as it was), else as it is. */
export function routeTitleWithoutEffort(title, effort) {
  const text = str(title);
  const word = routeLabelEffortWord(text, effort);
  return word ? text.slice(0, text.length - word.length - 3) : text;
}

/** `base` with ` · <effort>` in the card's words (none → "off"); no effort (or the auto "off"): `base`. */
export function routeTitleWithEffort(base, effort) {
  const text = str(base);
  const level = str(effort);
  return level && level !== 'off' && !routeTitleHasEffort(text, level) ? `${text} · ${routeEffortWord(level)}` : text;
}

/**
 * A row with another effort (the card's effort field): its title with the new effort in place of the
 * one it named → { title, titleEffort }. A worker row whose label never named an effort gets one too.
 */
export function routeRetitled(o, effort) {
  const base = o?.titleEffort ? routeTitleWithoutEffort(o.title, o.effort) : str(o?.title);
  const title = routeTitleWithEffort(base, effort);
  return { title, titleEffort: routeTitleHasEffort(title, effort) };
}

/**
 * A "here" option's model as the router labels it ("Do it here with ‹model›"), without the lead and
 * without an effort a label may carry: what the title and a decided route name. '' with no label.
 */
export function routeHereModelLabel(o) {
  return routeTitleWithoutEffort(str(o?.label).replace(/^do it here with\s+/i, ''), o?.effort);
}

/**
 * Display options for the card: the default (suggested) first and preselected,
 * then "Do it here with ‹current model›", remembered, cheaper, stronger.
 * An option identical to the "here" option replaces it (keeping its badge);
 * identical targets are listed once.
 */
export function routeOptions(n, { brainLabel = '', t = null } = {}) {
  if (!n) return [];
  const tr = tf(t);
  let options = n.options.map(o => ({ ...o }));
  let defaultId = n.defaultOptionId;
  const here = options.find(o => o.id === 'here');
  if (here) {
    const dup = options.find(o => o !== here && o.kind === 'direct' && sameRouteTarget(o, here));
    if (dup) {
      dup.isHere = true;
      options = options.filter(o => o !== here);
      if (defaultId === 'here') defaultId = dup.id;
    }
  }
  const kept = [];
  for (const o of options) {
    if (n.needsHost && o.kind !== 'direct') continue;
    const twin = kept.find(k => sameRouteTarget(k, o));
    if (twin) {
      if (defaultId === o.id) defaultId = twin.id;
      if (o.id === 'here') twin.isHere = true;
      continue;
    }
    kept.push(o);
  }
  // A direct option on the brain's own model is "here" too (the server drops the
  // separate 'here' option when a suggestion already targets it).
  const brainProvider = str(n.brain?.provider);
  for (const o of kept) {
    if (!o.isHere && o.id !== 'here' && o.kind === 'direct' && brainProvider && o.provider === brainProvider
      && modelKey(o.model) === modelKey(n.brain?.model)) o.isHere = true;
  }
  // Only a direct option is "here": a "here" the account rule moved to a worker (kind "dispatch") is a worker row.
  const hereRow = (o) => o.kind === 'direct' && (o.id === 'here' || !!o.isHere);
  const rank = (o) => (o.id === defaultId ? -2 : hereRow(o) ? -1 : (BADGE_RANK[o.badge] ?? 9));
  kept.sort((a, b) => rank(a) - rank(b));
  if (!kept.some(o => o.id === defaultId && !o.disabled)) defaultId = kept.find(o => !o.disabled)?.id || null;
  const hereModel = brainLabel || routeTargetLabel(n.brain) || tr('assistant.routes.currentModel', 'the current model');
  // The router labels every option done here "Do it here with <model>" (English): the title names the model once,
  // in the user's language ("Do it here with Do it here with Sonnet 5" before).
  const labelOf = routeHereModelLabel;
  return kept.map((o, i) => {
    const isHere = hereRow(o);
    const label = routeTargetLabel(o);
    // "here" is the brain's own model: prefer its display label over a raw id. Another model of its
    // provider (a continuation) is done here too, and says so the same way. A row done here names its
    // effort ("… · high"); a worker row's label already does when it has one.
    const title = isHere ? routeTitleWithEffort(tr('assistant.routes.doHere', 'Do it here with {model}', { model: labelOf(o) || hereModel }), o.effort)
      : o.kind === 'direct' ? routeTitleWithEffort(tr('assistant.routes.doHere', 'Do it here with {model}', { model: labelOf(o) || modelShortName(o.model) || o.id }), o.effort)
        : (label || o.id);
    return {
      ...o,
      number: i + 1,
      here: isHere,
      title,
      // The grey line under the title leaves the effort out when the title already says it.
      titleEffort: routeTitleHasEffort(title, o.effort),
      badgeText: badgeText(o, n, tr),
      disabledReason: o.budget === 'share_used_up' || o.budget === 'unpriced' ? routeBudgetReason({ provider: o.provider, unpriced: o.budget === 'unpriced' }, t) : o.disabledReason,
      selected: o.id === defaultId,
    };
  });
}

export const ROUTE_SIDES = Object.freeze(['direct', 'dispatch']);

/**
 * The card's Here / Dispatch switch (pure): `options` (routeOptions) split by where they run, each
 * side numbered from 1, with whether it can be chosen, why not, and the option it starts on.
 * → { initial: 'direct' | 'dispatch', sides: { direct, dispatch } }, a side being
 * { kind, options, available, reason, code, needsPick, defaultId }.
 * The router says which side can run (n.sides) and where each starts (n.defaults); a card from a
 * server older than the switch has neither, so both are read from the options: there, a card with
 * no worker option still has a Dispatch side, empty, that asks for a model (`needsPick`: the model
 * picker answers optionId "other" with a dispatch target, which every server takes).
 */
export function routeCardSides(n, options, { t = null } = {}) {
  const tr = tf(t);
  const server = n?.sides || null;
  const side = (kind) => {
    const list = arr(options).filter((o) => (o.kind === 'direct' ? 'direct' : 'dispatch') === kind).map((o, i) => ({ ...o, number: i + 1 }));
    const usable = list.filter((o) => !o.disabled);
    const said = server?.[kind] || null;
    const out = { kind, options: list, available: usable.length > 0, reason: null, code: null, needsPick: false, defaultId: null };
    if (kind === 'dispatch' && n?.needsHost) {
      return { ...out, options: [], available: false, code: 'host_only', reason: tr('assistant.routes.side.hostOnly', 'The worker sandbox keeps this task here: it needs access the sandbox blocks. To let a worker run it, turn the sandbox off with the Worker sandbox toggle.') };
    }
    out.defaultId = (usable.find((o) => o.id === n?.defaultOptionId) || usable.find((o) => o.id === n?.defaults?.[kind]) || usable.find((o) => o.selected) || usable[0])?.id || null;
    if (out.available) return out;
    if (kind === 'direct' && n?.dispatchOnly) {
      return { ...out, code: 'worker_only', reason: tr('assistant.routes.side.workerOnly', '{taskClass} always runs on a worker.', { taskClass: routeClassLabel(n.taskClass, n.taskClassLabel, t) }) };
    }
    if (kind === 'direct' && (said?.code === 'account_worker' || arr(options).some((o) => o.kind === 'dispatch' && o.accountKind === 'direct'))) {
      return { ...out, code: 'account_worker', reason: tr('assistant.routes.side.accountWorker', "This conversation's account can't take it now, so it runs on a worker.") };
    }
    // A worker can still be picked by model (an older server sent none, or every one offered is blocked).
    if (kind === 'dispatch' && n?.other?.allowed !== false) {
      return { ...out, available: true, needsPick: true, code: list.length ? 'disabled' : 'none', reason: tr('assistant.routes.side.pickWorker', 'Pick a worker model to run it.') };
    }
    const blocked = list.find((o) => o.disabled);
    return {
      ...out, code: said?.code || (blocked ? 'disabled' : 'none'),
      reason: blocked?.disabledReason || said?.reason || (kind === 'direct' ? tr('assistant.routes.side.noHere', 'Nothing in this conversation can run this task.') : tr('assistant.routes.side.noWorker', 'No worker model can run this task.')),
    };
  };
  const sides = { direct: side('direct'), dispatch: side('dispatch') };
  const chosen = arr(options).find((o) => o.selected && !o.disabled);
  let initial = chosen ? (chosen.kind === 'direct' ? 'direct' : 'dispatch') : null;
  if (!initial || !sides[initial].available) initial = sides.direct.available && sides.direct.defaultId ? 'direct' : 'dispatch';
  return { initial: n?.needsHost ? 'direct' : initial, sides };
}

/** control_response payload for a route card. `decline:true` is the Cancel answer. */
export function buildRouteResponse(n, choice = {}) {
  if (choice.decline) return { kind: 'route', optionId: null, remember: false, decline: true, ...(choice.reason ? { reason: choice.reason } : {}) };
  const optionId = str(choice.optionId) || n?.defaultOptionId || null;
  const out = { kind: 'route', optionId, remember: choice.remember === true && n?.remember?.available === true };
  if (optionId === 'other') {
    const target = obj(choice.target) || {};
    out.target = {
      kind: str(target.kind) || 'direct',
      provider: normalizeProvider(target.provider, str(target.provider) || null),
      model: str(target.model),
      effort: str(target.effort) || null,
      accountId: str(target.accountId) || null,
    };
  }
  return out;
}

/** Cancel packet when the card does not accept a decline answer. */
export function buildRouteCancel(n, reason = 'user') {
  return { type: 'control_cancelled', request_id: n?.requestId || null, reason };
}

const TERMINAL_PHASES = new Set(['decided', 'auto', 'expired', 'declined', 'cancelled']);

const CONTEXT_SUFFIX = /\[(1m|extended)\]$/i;

/**
 * The row a model id names through the catalog's aliases when no row has it as its id or
 * selector (pure), as the router's findModel resolves it: the id in another case; for Claude
 * the model an alias row runs as at the same context window ("claude-opus-5-5" → opus,
 * "claude-opus-5-5[1m]" → opus[1m], a legacy "<id>:<window>" too); for OpenCode a bare model
 * id that names exactly one row. null when nothing resolves.
 */
function aliasRow(provider, model, rows) {
  let want = String(model || '').trim();
  const legacy = provider === 'claude-code' ? want.match(/^([^:]+):(\d+)$/) : null;
  if (legacy) want = Number(legacy[2]) > 200000 ? `${legacy[1]}[1m]` : legacy[1];
  want = want.toLowerCase();
  if (!want) return null;
  const byId = rows.find(m => String(m.id).toLowerCase() === want);
  if (byId) return byId;
  if (provider === 'claude-code') {
    const runsAs = (m) => `${String(m.upstream).replace(CONTEXT_SUFFIX, '')}${(String(m.id).match(CONTEXT_SUFFIX) || [''])[0]}`.toLowerCase();
    return rows.find(m => m.upstream && runsAs(m) === want) || null;
  }
  if (provider === 'opencode' && !want.includes('/')) {
    const hits = rows.filter(m => String(m.id).split('/').slice(1).join('/').toLowerCase() === want);
    return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

/**
 * Can a saved Design route run, as the router judges it (pure)? 'ok', 'blind', 'unknown'
 * (the row says nothing about sight, or the loaded catalog has no row for the model) or
 * 'unavailable'; null when there is no route or no catalog to tell. A model missing from the
 * list resolves through its alias first (a saved "claude-opus-5-5" is judged by the opus row,
 * unavailable included); a claude-* id nothing resolves is unknown, as it is for the router.
 */
export function designRouteSight(pref, catalog) {
  if (!pref?.provider || !catalog) return null;
  const rows = Array.isArray(catalog[pref.provider]) ? catalog[pref.provider] : [];
  const row = pref.model ? catalogModelRow(pref.provider, pref.model, catalog) || aliasRow(pref.provider, pref.model, rows) : rows.find(m => m.isDefault) || null;
  if (!row) return 'unknown';
  if (row.vision === false) return 'blind';
  if (row.vision !== true) return 'unknown';
  return row.status === 'unavailable' ? 'unavailable' : 'ok';
}

/** Saved ids may resolve through a listed alias; all metadata still comes from this catalog. */
export function routeCatalogRow(pref, catalog) {
  if (!pref?.provider || !catalog) return null;
  const rows = Array.isArray(catalog[pref.provider]) ? catalog[pref.provider] : [];
  return pref.model ? catalogModelRow(pref.provider, pref.model, catalog) || aliasRow(pref.provider, pref.model, rows) : rows.find(m => m.isDefault) || null;
}

/**
 * Budget messages are UI copy; never show the server's English disabledReason. `unpriced` (option.budget
 * 'unpriced'): the provider reports tokens and no price, so a session with a budget cannot hold its spend.
 */
export function routeBudgetReason({ provider, dry, unpriced = false } = {}, t) {
  const tr = tf(t);
  if (provider && unpriced) return tr('assistant.routes.budgetUnpriced', 'Budget: {provider} reports tokens, not prices, so a session with a budget cannot run it. Pick another option, or switch the budget to No limit.', { provider: providerLabel(provider) });
  if (provider) return tr('assistant.routes.budgetProvider', "Budget: the {provider} share of this session's budget is used up.", { provider: providerLabel(provider) });
  // A provider that reports no prices (Antigravity) never had a share under a budget: it is not "used up".
  const list = [...new Set(arr(dry))].filter(id => !UNPRICED_PROVIDERS.includes(id)).map(id => providerLabel(id));
  if (!list.length) return tr('assistant.routes.budgetSpent', "Budget: this session's budget is spent.");
  return tr(list.length === 1 ? 'assistant.routes.budgetDryOne' : 'assistant.routes.budgetDryMany',
    list.length === 1 ? 'Budget: the {list} share is used up.' : 'Budget: the {list} shares are used up.', { list: list.join(', ') });
}

/** Text parts of a route line (pure). */
export function routeLineParts(route, phase = 'decided', { brainLabel = '', t = null } = {}) {
  const tr = tf(t);
  const r = obj(route) || {};
  const target = obj(r.target);
  const cls = (r.taskClass ? routeClassLabel(r.taskClass, firstStr(r.taskClassLabel, r.taskClass), t) : firstStr(r.taskClassLabel)) || tr('assistant.routes.task', 'task');
  const kind = target ? (str(target.kind) || 'direct') : '';
  const effort = target ? str(target.effort) : '';
  const confidence = fmtConfidence(r.confidence);
  let state = '';
  if (phase === 'pending' || phase === 'card') state = tr('assistant.routes.state.pending', 'waiting for your choice');
  else if (phase === 'expired') state = tr('assistant.routes.state.expired', 'route expired');
  // Image / video creation with no model that makes the medium (design: none that can see): nobody declined, nothing can run it.
  else if (phase === 'declined' && str(r.reasonCode) === 'no_capable_model') {
    state = str(r.needs) === 'vision' ? tr('assistant.routes.reason.noSeeingModel', 'no model can see images') : tr('assistant.routes.reason.noCapableModel', 'no model can make this');
  }
  else if (str(r.reasonCode) === 'budget_exhausted') state = routeBudgetReason({ dry: r.dry }, t);
  else if (str(r.reasonCode) === 'BUDGET_UNPRICED') state = routeBudgetReason({ provider: r.provider, unpriced: true }, t);
  else if (phase === 'declined') state = tr('assistant.routes.state.declined', 'declined');
  else if (phase === 'cancelled') state = tr('assistant.routes.state.cancelled', 'cancelled');
  let decided = '';
  switch (r.source === 'budget' ? 'budget' : str(r.decidedBy)) {
    case 'budget': decided = tr('assistant.routes.budgetDecision', 'budget re-route'); break;
    case 'brain': decided = tr('assistant.routes.decidedBy', 'decided by {model}', { model: brainLabel || tr('assistant.routes.theBrainLower', 'the assistant') }); break;
    case 'user': decided = tr('assistant.routes.youChose', 'you chose'); break;
    case 'remembered': decided = tr('assistant.routes.remembered', 'your saved choice'); break;
    case 'timeout': decided = tr('assistant.routes.timeout', 'default after timeout'); break;
    default: decided = r.remembered ? tr('assistant.routes.remembered', 'your saved choice') : '';
  }
  const meta = [];
  if (kind === 'dispatch' && r.agentRef) meta.push(r.agentRef);
  if (r.plannedSplit?.workers) meta.push(tf(t)('assistant.routes.splitWorkers', '{count} workers planned', { count: r.plannedSplit.workers }));
  const accountLabel = routeDisplayAccount(target, t);
  if (accountLabel) meta.push(accountLabel);
  if (effort && effort !== 'off') meta.push(routeEffortLabel(effort, t));
  if (confidence) meta.push(confidence);
  return {
    taskClass: cls,
    kind,
    kindLabel: kind && kind !== 'direct' ? routeKindWord(kind, t) : '',
    provider: target ? normalizeProvider(target.provider, str(target.provider) || null) : null,
    targetLabel: target && !state ? routeTargetLabel(target) : '',
    meta,
    stateText: state,
    muted: phase === 'expired' || phase === 'declined' || phase === 'cancelled',
    pending: phase === 'pending' || phase === 'card',
    decidedText: decided,
    reason: target?.accountError ? routeAccountError(target.accountError, t) : str(r.reason),
    alternatives: arr(r.alternatives).map(a => routeTargetLabel(a, { effort: true })).filter(Boolean),
    corrections: arr(r.corrections).map(c => correctionText(c, tr)).filter(Boolean),
  };
}

/** One "Adjusted" entry: the server's text, else "<field>: from → to" for the older shapes. */
function correctionText(c, tr) {
  if (typeof c === 'string') return c;
  if (!c || typeof c !== 'object') return '';
  if (['account_auto', 'account_limited', 'accounts_all_limited'].includes(c.reason) && c.usage) {
    const key = c.reason === 'account_auto' ? 'autoPicked' : c.reason === 'account_limited' ? 'fallbackPicked' : 'allLimitedPicked';
    const fallbacks = { autoPicked: 'Auto chose {to}: {usage}', fallbackPicked: '{from} out of usage → {to}: {usage}', allLimitedPicked: 'All subscriptions limited; soonest reset → {to}: {usage}' };
    const text = tr(`assistant.accountUsage.${key}`, fallbacks[key], { from: str(c.from), to: str(c.to), usage: accountUsageText({ mode: 'subscription', usage: c.usage }, (key, params) => tr(key, key, params)) });
    return text + (c.workerForAccount ? ' · ' + tr('assistant.accountUsage.directWorkerHint', 'Runs on a worker because this conversation belongs to another account.') : '');
  }
  if (c.reason === 'remembered_route') return tr('assistant.routes.correction.remembered', 'your saved route {to} replaced {from}', { to: str(c.to), from: str(c.from) });
  if (c.reason === 'remembered_disabled') return tr('assistant.routes.correction.rememberedDisabled', 'saved route {from} is disabled, kept the pick', { from: str(c.from) });
  if (c.reason === 'remembered_host') return tr('assistant.routes.correction.rememberedHost', 'Skipped the saved route {from} because this task requires host access.', { from: str(c.from) });
  if (c.reason === 'superseded_run_active' && arr(c.runs).length) {
    const runs = c.runs.map(r => [str(r?.runId), str(r?.title)].filter(Boolean).join(' — ')).filter(Boolean).join(', ');
    return tr('assistant.routes.correction.supersededRunActive', 'Workers from the previous dispatch are still active ({runs}).', { runs });
  }
  // A "here" pick that runs on a worker: another account, or another provider than this conversation's.
  if (c.reason === 'account_worker') return tr('assistant.routes.correction.accountWorker', '{to}: runs on a worker, because this conversation belongs to another account', { to: str(c.to) });
  if (c.reason === 'other_provider' && c.provider) return tr('assistant.routes.correction.otherProvider', "{provider} is not this conversation's provider, so it runs on a worker", { provider: providerLabel(c.provider) });
  const text = firstStr(c.text, c.summary, c.message);
  if (text) return text;
  if (c.field && (c.from || c.to)) return `${c.field}: ${str(c.from) || '—'} → ${str(c.to) || 'default'}`;
  return str(c.field);
}

/** Plain-text rendering of a route line: "⇄ code → Sonnet 5 · high · 86%". */
export function routeLineText(route, phase, opts) {
  const p = routeLineParts(route, phase, opts);
  if (p.stateText && !p.targetLabel) return `⇄ ${p.taskClass} · ${p.stateText}`;
  const head = [p.kindLabel, p.targetLabel].filter(Boolean).join(' · ');
  return [`⇄ ${p.taskClass} → ${head}`, ...p.meta].join(' · ');
}

/** Everything the one-line row can cut short (meta, state included): its tooltip. */
export function routeLineTitle(route, phase, opts) {
  const p = routeLineParts(route, phase, opts);
  const tail = [p.kindLabel, p.targetLabel, ...p.meta, p.stateText].filter(Boolean).join(' · ');
  if (!tail) return `⇄ ${p.taskClass}`;
  return `⇄ ${p.taskClass} ${p.kindLabel || p.targetLabel ? '→' : '·'} ${tail}`;
}

// ═══════════════════════════════════════════
// DOM
// ═══════════════════════════════════════════

const ICON_ROUTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h13l-3-3M20 17H7l3 3"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function esc(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function providerIconHtml(provider, hooks) {
  if (!provider) return '';
  try {
    if (typeof hooks.providerIcon === 'function') return hooks.providerIcon(provider) || '';
    return providerMeta(provider).icon || '';
  } catch { return ''; }
}

function providerColor(provider) {
  try { return providerMeta(provider).color || ''; } catch { return ''; }
}

let _lineUid = 0;

/**
 * The compact route line, always one line: the glyph, arrow, kind and mark
 * hold; the rest (model · account · usage, or the state) gives way first,
 * then the class; the title has it all. data-live: "waiting" while it waits
 * for a choice, "working" while a run it dispatched is (setRunning).
 * opts: { phase, t, providerIcon, brainLabel() , onChangeRoutes() }
 * Returns { el, routeId, update(route, phase), setRunning(on) }.
 */
export function createRouteLine(route, opts = {}) {
  const tr = tf(opts.t);
  const node = el('div', 'asst-route-line');
  const detailId = `asst-route-detail-${++_lineUid}`;
  node.innerHTML = `
    <button type="button" class="asst-route-line-head" aria-expanded="false" aria-controls="${detailId}">
      <span class="asst-route-glyph asst-icon" aria-hidden="true">${ICON_ROUTE}</span>
      <span class="asst-route-class"></span>
      <span class="asst-route-arrow" aria-hidden="true">→</span>
      <span class="asst-route-kind"></span>
      <span class="asst-route-icon asst-icon" aria-hidden="true"></span>
      <span class="asst-route-rest"><span class="asst-route-target"></span> <span class="asst-route-meta"></span> <span class="asst-route-state"></span></span>
      <span class="asst-route-chev" aria-hidden="true">&#x203A;</span>
      <span class="asst-route-sweep" aria-hidden="true"></span>
    </button>
    <div class="asst-route-detail" id="${detailId}" hidden></div>`;
  const head = node.querySelector('.asst-route-line-head');
  const detail = node.querySelector('.asst-route-detail');
  let current = { route: obj(route) || {}, phase: opts.phase || 'decided', running: false };

  head.addEventListener('click', () => {
    const open = head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    detail.hidden = !open;
    node.classList.toggle('open', open);
  });

  function render() {
    const brainLabel = typeof opts.brainLabel === 'function' ? opts.brainLabel() : (opts.brainLabel || '');
    const p = routeLineParts(current.route, current.phase, { brainLabel, t: opts.t });
    node.dataset.routeId = str(current.route.routeId);
    node.dataset.phase = current.phase;
    node.classList.toggle('muted', p.muted);
    node.classList.toggle('pending', p.pending);
    const live = p.pending ? 'waiting' : current.running && !p.muted && !p.stateText ? 'working' : '';
    if (live) node.dataset.live = live; else delete node.dataset.live;
    node.querySelector('.asst-route-class').textContent = p.taskClass;
    const arrow = node.querySelector('.asst-route-arrow');
    const kindEl = node.querySelector('.asst-route-kind');
    const iconEl = node.querySelector('.asst-route-icon');
    const targetEl = node.querySelector('.asst-route-target');
    const metaEl = node.querySelector('.asst-route-meta');
    const stateEl = node.querySelector('.asst-route-state');
    arrow.hidden = !p.targetLabel && !p.pending && !p.kindLabel;
    kindEl.textContent = p.kindLabel;
    kindEl.hidden = !p.kindLabel;
    const brand = displayProvider(current.route?.target) || p.provider;
    iconEl.innerHTML = p.targetLabel ? providerIconHtml(brand, opts) : '';
    iconEl.hidden = !iconEl.innerHTML;
    if (p.provider) iconEl.style.color = providerColor(brand); else iconEl.style.color = '';
    targetEl.textContent = p.targetLabel;
    targetEl.hidden = !p.targetLabel;
    metaEl.textContent = p.meta.length ? `· ${p.meta.join(' · ')}` : '';
    metaEl.hidden = !p.meta.length;
    stateEl.textContent = p.stateText;
    stateEl.hidden = !p.stateText;
    node.querySelector('.asst-route-rest').hidden = targetEl.hidden && metaEl.hidden && stateEl.hidden;
    head.setAttribute('aria-label', routeLineText(current.route, current.phase, { brainLabel, t: opts.t }));
    head.title = routeLineTitle(current.route, current.phase, { brainLabel, t: opts.t });

    detail.innerHTML = '';
    const rows = [];
    const splitText = routeSplitText(current.route.plannedSplit, opts.t);
    if (splitText) rows.push(['split', splitText]);
    if (p.reason) rows.push(['reason', p.reason]);
    if (p.decidedText) rows.push(['decided', p.decidedText]);
    if (p.alternatives.length) rows.push(['alternatives', `${tr('assistant.routes.alternatives', 'Also considered')}: ${p.alternatives.join(' · ')}`]);
    if (p.corrections.length) rows.push(['corrections', `${tr('assistant.routes.corrections', 'Adjusted')}: ${p.corrections.join(' · ')}`]);
    for (const [kind, text] of rows) {
      const row = el('div', `asst-route-detail-row asst-route-${kind}`, text);
      detail.appendChild(row);
    }
    if (typeof opts.onChangeRoutes === 'function') {
      const link = el('button', 'asst-link asst-route-change', tr('assistant.routes.change', 'Change routes…'));
      link.type = 'button';
      link.addEventListener('click', () => opts.onChangeRoutes());
      detail.appendChild(link);
    }
  }

  render();
  return {
    el: node,
    get routeId() { return str(current.route.routeId); },
    update(nextRoute, phase) {
      if (nextRoute && typeof nextRoute === 'object') current.route = { ...current.route, ...nextRoute };
      if (phase) current.phase = phase;
      render();
    },
    /** A run this route dispatched is queued or working (the renderer knows from its run cards). */
    setRunning(on) {
      if (current.running === !!on) return;
      current.running = !!on;
      render();
    },
  };
}

/**
 * Toolbar chip for the session's route mode.
 * hooks: { t, getMode() → { mode, effectiveMode, defaultMode }, brainName() → string,
 *          onChange(mode), onOpenEditor(), menuPlacement: 'below' (default),
 *          getWaiting() → number of pending route cards not on screen, onShowWaiting() }
 */
export function createRouteModeControl(hostEl, hooks = {}) {
  const tr = tf(hooks.t);
  const btn = el('button', 'asst-dd asst-route-chip');
  btn.type = 'button';
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="asst-icon" aria-hidden="true">${ICON_ROUTE}</span><span class="asst-dd-label"></span><span class="asst-dd-caret" aria-hidden="true">${ICON_CARET}</span>`;
  btn.hidden = true;
  hostEl.appendChild(btn);

  function effective() {
    const m = hooks.getMode?.() || {};
    return normalizeRouteMode(m.mode) || normalizeRouteMode(m.effectiveMode) || normalizeRouteMode(m.defaultMode) || DEFAULT_ROUTE_MODE;
  }

  // Pending route cards the panel is not showing (a packet that never arrived).
  const waitingBadge = el('span', 'asst-route-waiting');
  waitingBadge.hidden = true;
  btn.insertBefore(waitingBadge, btn.querySelector('.asst-dd-caret'));
  function waiting() {
    const n = Math.floor(Number(hooks.getWaiting?.()) || 0);
    return n > 0 ? n : 0;
  }
  function waitingText(n) {
    return tr('assistant.routes.waiting', '{n} waiting').replace('{n}', String(n));
  }

  function render() {
    const mode = effective();
    const label = routeModeLabel(mode, hooks.t);
    btn.dataset.mode = mode;
    btn.querySelector('.asst-dd-label').textContent = label;
    const n = waiting();
    waitingBadge.hidden = !n;
    waitingBadge.textContent = n ? waitingText(n) : '';
    if (n) btn.dataset.waiting = String(n); else delete btn.dataset.waiting;
    const tip = `${tr('assistant.routes.title', 'Model routing')}: ${label}${n ? ` · ${waitingText(n)}` : ''}`;
    btn.setAttribute('data-tooltip', tip);
    btn.setAttribute('aria-label', tip);
  }

  function open(anchor = btn) {
    const mode = effective();
    const model = hooks.brainName?.() || '';
    const n = waiting();
    return openMenu(anchor, {
      title: tr('assistant.routes.title', 'Model routing'),
      role: 'menu',
      placement: hooks.menuPlacement || 'below',
      width: 300,
      className: 'asst-route-menu',
      items: [
        ...(n ? [
          { id: 'waiting', label: tr('assistant.routes.showWaiting', 'Show the waiting route card'), desc: waitingText(n), onSelect: () => hooks.onShowWaiting?.() },
          { kind: 'separator' },
        ] : []),
        ...ROUTE_MODES.map(id => ({
          kind: 'radio',
          id,
          label: routeModeLabel(id, hooks.t),
          desc: routeModeDescription(id, model, hooks.t, hooks.getMode?.()?.askBelow ?? 0.75),
          selected: id === mode,
          onSelect: () => { if (id !== mode) hooks.onChange?.(id); },
        })),
        { kind: 'separator' },
        { id: 'routes', label: tr('assistant.routes.editor', 'Model routes…'), onSelect: () => hooks.onOpenEditor?.() },
        ...(typeof hooks.onOpenModels === 'function' ? [{ id: 'models', label: tr('assistant.models.menu', 'Models…'), onSelect: () => hooks.onOpenModels() }] : []),
      ],
    });
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isMenuOpen(btn)) { closeMenu(); return; }
    open(btn);
  });
  render();
  return {
    el: btn,
    render,
    open,
    mode: effective,
    setVisible(visible) { btn.hidden = !visible; },
    isVisible: () => !btn.hidden,
    destroy() { btn.remove(); },
  };
}

function fmtCountdown(ms) {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(secs / 60);
  return `${m}:${String(secs % 60).padStart(2, '0')}`;
}

/**
 * Route card. `input` is the normalized control request (from asst-control) or
 * the raw packet. hooks: { t, providerIcon, brainLabel() → string, getBrain() → brain,
 * onRespond(response, n), onCancel(packet, n), onCollapse(routeId, lineHandle),
 * onDone(), shouldFocus() → bool, onChangeRoutes(), scrollEnd() }
 * Returns { el, requestId, routeId, collapsed, focus(), lock(label), settle(phase, route), fail(message), destroy() }.
 */
export function renderRouteCard(container, input, hooks = {}) {
  const n = normalizeRouteRequest(input?.raw || input?.route ? (input.raw || { request: input.route, request_id: input.requestId }) : input);
  if (!n) return null;
  const tr = tf(hooks.t);
  const brainLabel = () => (typeof hooks.brainLabel === 'function' ? hooks.brainLabel() : '') || routeTargetLabel(n.brain) || tr('assistant.routes.theBrainLower', 'the assistant');
  const options = routeOptions(n, { brainLabel: brainLabel(), t: hooks.t });
  // Here / Dispatch: each side has its own list, pick and "other" model; the switch decides which is shown and answered.
  const view = routeCardSides(n, options, { t: hooks.t });
  const state = {
    side: view.initial,
    picks: { direct: view.sides.direct.defaultId, dispatch: view.sides.dispatch.defaultId },
    others: { direct: null, dispatch: null },
    remember: false,
    pending: false,
    resolved: false,
    collapsed: false,
    line: null,
    timer: null,
    grace: null,
    expired: false,
  };

  const card = el('div', 'asst-control asst-route-card active');
  card.dataset.kind = 'route';
  card.dataset.requestId = n.requestId;
  card.dataset.routeId = n.routeId;
  card.setAttribute('role', 'group');
  const heading = tr('assistant.routes.cardTitle', 'Route this request · {taskClass}', { taskClass: routeClassLabel(n.taskClass, n.taskClassLabel, hooks.t) });
  card.setAttribute('aria-label', heading);

  const head = el('div', 'asst-control-head');
  head.innerHTML = `<span class="asst-control-kind"></span><span class="asst-route-countdown" hidden></span><span class="asst-control-status" hidden></span>`;
  head.querySelector('.asst-control-kind').textContent = heading;
  decorateControlHead(head, head.querySelector('.asst-control-kind')); // the still blocked cameo, like every card that waits on you
  card.appendChild(head);
  const countdown = head.querySelector('.asst-route-countdown');
  const status = head.querySelector('.asst-control-status');

  if (n.summary) card.appendChild(el('div', 'asst-route-summary', n.summary));
  const splitText = routeSplitText(n.plannedSplit, hooks.t);
  if (splitText) card.appendChild(el('div', 'asst-route-summary asst-route-split', splitText));
  const reasons = routeReasonLabels(n, hooks.t);
  if (reasons.length) card.appendChild(el('div', 'asst-route-reasons', reasons.join(' · ')));
  // Asked from WhatsApp: on the phone, a yes to one option of this card also allows controlling the Mac.
  // Approved here it approves the route only (the Mac is granted on the phone alone). Said in words, on the card.
  const macOption = n.computer ? options.find(o => o.id === n.computer.optionId && !o.disabled) : null;
  if (macOption) {
    const note = el('div', 'asst-route-reasons', tr('assistant.routes.computerNote', 'Asked from WhatsApp: on the phone, a yes to “{option}” also lets the assistant control this Mac for the task. Approved here, it only decides where the task runs; the phone is then asked about the Mac.', { option: macOption.title }));
    note.dataset.note = 'computer';
    card.appendChild(note);
  }

  if (n.hostAccess) {
    const note = el('div', 'asst-route-reasons', tr('assistant.routes.hostAccess', 'The worker sandbox is off: a worker will run this without a sandbox.'));
    note.dataset.note = 'host-access';
    card.appendChild(note);
  }

  // The switch: Here (this conversation) or Dispatch (a worker). A side that cannot run the task stays
  // in view, marked unavailable, with why (worker-only classes, a blind or hidden model, another account).
  const sidesEl = el('div', 'asst-route-sides');
  sidesEl.setAttribute('role', 'radiogroup');
  sidesEl.setAttribute('aria-label', tr('assistant.routes.side.label', 'Where it runs'));
  const visibleSides = n.needsHost ? ['direct'] : ROUTE_SIDES;
  const sideBtns = {};
  for (const kind of visibleSides) {
    const btn = el('button', 'asst-route-side', kind === 'direct' ? tr('assistant.routes.side.here', 'Here') : tr('assistant.routes.side.dispatch', 'Dispatch'));
    btn.type = 'button';
    btn.dataset.side = kind;
    btn.setAttribute('role', 'radio');
    btn.addEventListener('click', () => setSide(kind));
    sideBtns[kind] = btn;
    sidesEl.appendChild(btn);
  }
  const sideNote = el('div', 'asst-route-side-note');
  sideNote.setAttribute('aria-live', 'polite');
  card.append(sidesEl, sideNote);

  const list = el('div', 'asst-route-options');
  list.setAttribute('role', 'radiogroup');
  list.setAttribute('aria-label', tr('assistant.routes.chooseModel', 'Where should this run?'));
  card.appendChild(list);

  function optionRow(o) {
    const brand = displayProvider(o);
    const row = el('div', 'asst-route-option');
    row.setAttribute('role', 'radio');
    row.dataset.optionId = o.id;
    row.setAttribute('aria-checked', 'false');
    row.setAttribute('aria-disabled', o.disabled ? 'true' : 'false');
    row.tabIndex = -1;
    const kindWord = o.kind && o.kind !== 'direct' ? routeKindWord(o.kind, hooks.t) : '';
    const sub = [kindWord, o.agentRef, routeDisplayAccount(o, hooks.t), o.effort && o.effort !== 'off' && !o.titleEffort ? routeEffortLabel(o.effort, hooks.t) : '', o.price ? priceText(o.price) : '', o.vision ? tr('assistant.brain.vision', 'vision') : '', o.reason].filter(Boolean).join(' · ');
    row.innerHTML = `
      <span class="asst-route-num" aria-hidden="true">${esc(o.number)}</span>
      <span class="asst-route-opt-icon asst-icon" aria-hidden="true"${o.provider ? ` style="color:${esc(providerColor(brand))}"` : ''}>${providerIconHtml(brand, hooks)}</span>
      <span class="asst-route-opt-main">
        <span class="asst-route-opt-title"></span>
        ${sub ? '<span class="asst-route-opt-sub"></span>' : ''}
        ${o.warning || (o.disabled && o.disabledReason) ? '<span class="asst-route-opt-warn"></span>' : ''}
      </span>
      ${o.badgeText ? `<span class="asst-route-badge" data-badge="${esc(o.badge || '')}"></span>` : ''}`;
    row.querySelector('.asst-route-opt-title').textContent = routeTitleLocalized(o, hooks.t);
    if (sub) row.querySelector('.asst-route-opt-sub').textContent = sub;
    const warn = row.querySelector('.asst-route-opt-warn');
    if (warn) warn.textContent = o.accountError ? routeAccountError(o.accountError, hooks.t) : o.disabled && o.disabledReason ? o.disabledReason : o.warning;
    if (o.badgeText) row.querySelector('.asst-route-badge').textContent = o.badgeText;
    row.addEventListener('click', () => { if (!o.disabled) select(o.id, { focus: true }); });
    return row;
  }

  function priceText(price) {
    const a = num(price.input); const b = num(price.output);
    const f = (v) => (v >= 10 ? String(Math.round(v)) : String(Math.round(v * 100) / 100));
    if (a == null && b == null) return '';
    return b != null ? `$${a != null ? f(a) : '?'}/$${f(b)}` : `$${f(a)}`;
  }

  // The shown side's options (numbered from 1), then its "other" model when one was picked.
  const sideOptions = () => view.sides[state.side].options;
  const allOptions = () => (state.others[state.side] ? [...sideOptions(), state.others[state.side]] : sideOptions())
    .filter(o => o.provider !== 'opencode' || !o.model || opencodeModelEnabled(o.model))
    .map((o, i) => o.number === i + 1 ? o : { ...o, number: i + 1 });
  const selected = () => allOptions().find(o => o.id === state.picks[state.side]);
  const selectedId = () => selected()?.id || null;
  const busy = () => state.pending || state.resolved || state.expired;

  function renderOptions() {
    list.innerHTML = '';
    for (const o of allOptions()) list.appendChild(optionRow(o));
    syncSelection();
  }

  function syncSelection() {
    for (const row of list.querySelectorAll('.asst-route-option')) {
      const on = row.dataset.optionId === selectedId();
      row.setAttribute('aria-checked', on ? 'true' : 'false');
      row.classList.toggle('selected', on);
      row.tabIndex = on ? 0 : -1;
    }
    syncFields();
    syncSides();
    runBtn.disabled = busy() || !selectedId();
  }

  /** The switch, its note (why the other side is unavailable, what a worker side still needs, else what the side means) and the Run label. */
  function syncSides() {
    card.dataset.side = state.side;
    for (const kind of visibleSides) {
      const btn = sideBtns[kind];
      const side = view.sides[kind];
      const on = state.side === kind;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-disabled', side.available && !busy() ? 'false' : 'true');
      btn.tabIndex = on ? 0 : -1;
      if (!side.available && side.reason) btn.setAttribute('title', side.reason);
      else btn.removeAttribute('title');
    }
    const current = view.sides[state.side];
    const other = view.sides[state.side === 'direct' ? 'dispatch' : 'direct'];
    sideNote.textContent = !other.available && other.reason ? other.reason
      : current.needsPick && !selectedId() ? current.reason
        : state.side === 'direct' ? tr('assistant.routes.side.hereDesc', 'Runs in this conversation.') : tr('assistant.routes.side.dispatchDesc', 'A worker runs it; the result comes back here.');
    runBtn.textContent = state.side === 'direct' ? tr('assistant.routes.runHere', 'Run here') : tr('assistant.routes.runDispatch', 'Dispatch');
  }

  /** Show the other side (its own pick stays as it was). `focus`: 'switch' (arrow keys on it) or 'option'. */
  function setSide(kind, { focus = null } = {}) {
    if (busy() || !view.sides[kind]?.available) return;
    if (state.side !== kind) {
      state.side = kind;
      error.hidden = true;
      renderOptions();
    }
    if (focus === 'switch') sideBtns[kind].focus();
    else if (focus === 'option') entry.focus();
  }

  function select(id, { focus = false } = {}) {
    if (busy()) return;
    const o = allOptions().find(x => x.id === id);
    if (!o || o.disabled) return;
    state.picks[state.side] = id;
    syncSelection();
    if (focus) list.querySelector(`.asst-route-option[data-option-id="${CSS.escape(id)}"]`)?.focus();
  }

  // Task-local controls; these never edit the routing preference table.
  const fields = el('div', 'asst-route-fields');
  function taskField(className) {
    const button = el('button', `asst-dd ${className}`);
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'menu');
    button.innerHTML = `<span class="asst-dd-label"></span><span class="asst-dd-caret" aria-hidden="true">${ICON_CARET}</span>`;
    return button;
  }
  const effortBtn = taskField('asst-route-effort');
  const accountBtn = taskField('asst-route-account');
  const setFieldLabel = (button, text) => { button.querySelector('.asst-dd-label').textContent = text; button.title = text; };
  function editTarget(patch) {
    if (busy()) return;
    const from = selected();
    if (!from) return;
    // Another effort: the title names the new one in place of the old (never both).
    const titled = Object.hasOwn(patch, 'effort') ? routeRetitled(from, patch.effort) : {};
    state.others[state.side] = { ...from, accountId: from.accountChoice || from.accountId || null, accountChoice: Object.hasOwn(patch, 'accountId') ? patch.accountId : from.accountChoice || null, disabled: false, disabledReason: null, accountError: null, ...patch, ...titled, id: 'other', number: sideOptions().length + 1, badge: null, badgeText: tr('assistant.routes.badge.other', 'Your choice') };
    state.picks[state.side] = 'other';
    renderOptions();
  }
  function syncFields() {
    const target = selected();
    // The router's "Do it here with ‹model›" label reads in the user's language, like the list rows.
    const targetText = !target ? '' : target.kind === 'direct' && /^do it here with\s+/i.test(str(target.label))
      ? tr('assistant.routes.doHere', 'Do it here with {model}', { model: routeHereModelLabel(target) || modelShortName(target.model) || target.id })
      : routeTargetLabel(target);
    setFieldLabel(otherBtn, target ? targetText : tr('assistant.routes.other', 'Other model…'));
    otherBtn.setAttribute('aria-label', tr('assistant.brain.model', 'Model'));
    otherBtn.disabled = busy();
    setFieldLabel(effortBtn, !target?.effort ? tr('assistant.routes.editorEffortAuto', 'Auto')
      : target.effort === ROUTE_EFFORT_OFF ? tr('assistant.routes.editorEffortOff', 'Off') : routeEffortLabel(target.effort, hooks.t, target.effort));
    effortBtn.setAttribute('aria-label', tr('assistant.brain.effort', 'Thinking effort'));
    setFieldLabel(accountBtn, routeDisplayAccount(target, hooks.t) || tr('assistant.routes.account.workersDefault', 'Workers default'));
    accountBtn.setAttribute('aria-label', tr('assistant.brain.account', 'Account profile'));
    effortBtn.disabled = busy() || !target || !routeEffortChoices(target.provider, catalogModelRow(target.provider, target.model)).length;
    // Here runs on this conversation's own account (another one is a worker): only a worker picks one.
    accountBtn.hidden = state.side === 'direct' || !['claude-code', 'codex'].includes(target?.provider);
    accountBtn.disabled = busy();
  }
  effortBtn.addEventListener('click', () => {
    const target = selected();
    if (!target) return;
    const choices = routeEffortChoices(target.provider, catalogModelRow(target.provider, target.model));
    openMenu(effortBtn, { title: tr('assistant.brain.effort', 'Thinking effort'), placement: 'auto', items: [
      { kind: 'radio', label: tr('assistant.routes.editorEffortAuto', 'Auto'), selected: !target.effort, onSelect: () => editTarget({ effort: null }) },
      ...choices.map(e => ({ kind: 'radio', label: e.off ? tr('assistant.routes.editorEffortOff', 'Off') : routeEffortLabel(e.id, hooks.t, e.label), selected: target.effort === e.id, onSelect: () => editTarget({ effort: e.id }) })),
    ] });
  });
  accountBtn.addEventListener('click', async () => {
    const target = selected();
    if (!target) return;
    try {
      const rows = await (target.provider === 'codex' ? fetchCodexAccounts() : fetchClaudeAccounts());
      // The same pick, by what it is: a row is a new object whenever the rows before it are renumbered (a model
      // switched off), and every "Other model…" pick has the id 'other', so the id alone does not tell two apart.
      const current = selected();
      const same = !!current && ['id', 'kind', 'provider', 'model'].every((key) => current[key] === target[key]);
      if (!card.isConnected || state.pending || state.resolved || state.expired || !same) return;
      openMenu(accountBtn, { title: tr('assistant.brain.account', 'Account profile'), placement: 'auto', items: [
        { kind: 'radio', label: tr('assistant.routes.account.workersDefault', 'Workers default'), selected: !(target.accountChoice || target.accountId), onSelect: () => editTarget({ accountId: null, account: null }) },
        { kind: 'radio', label: autoAccountLabel(hooks.t), selected: (target.accountChoice || target.accountId) === 'auto', onSelect: () => editTarget({ accountId: 'auto', account: null }) },
        ...(Array.isArray(rows) ? rows : []).map(a => ({ kind: 'radio', label: accountSummary(a, target.provider === 'codex' ? 'codex' : 'claude'), disabled: a.signedIn === false, selected: (target.accountChoice || target.accountId) === a.id, onSelect: () => editTarget({ accountId: a.id, account: a }) })),
      ] });
    } catch (error) { hooks.onToast?.(error.message); }
  });

  // Model menu, scoped to this task.
  const otherBtn = taskField('asst-route-other');
  otherBtn.type = 'button';
  otherBtn.setAttribute('aria-haspopup', 'menu');
  otherBtn.hidden = !n.other.allowed;
  otherBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isMenuOpen(otherBtn)) { closeMenu(); return; }
    const brain = normalizeBrain(hooks.getBrain?.() || { provider: n.brain.provider || 'claude-code', model: n.brain.model });
    // The menu follows the switch: Here lists this conversation's provider (another model continues it there);
    // Dispatch lists every provider, and its pick is always a worker.
    const here = state.side === 'direct' && !n.dispatchOnly;
    // A worker: the providers the server lists (its CATALOG_PROVIDERS).
    const workerMenu = {
      providers: n.other.providers.length ? n.other.providers.map(p => normalizeProvider(p, p)) : null,
    };
    openModelMenu(otherBtn, {
      brain,
      shouldOpen: () => card.isConnected && !busy(),
      t: hooks.t,
      title: here ? tr('assistant.routes.otherHereTitle', 'Continue here on another model') : tr('assistant.routes.otherTitle', 'Run on another model'),
      placement: 'auto',
      ...(here ? { providers: [brain.provider] } : workerMenu),
      current: selected() ? { provider: selected().provider, model: selected().model } : null,
      onToast: hooks.onToast,
      // Image / video creation: only models that generate the medium (no custom id: its output is unknown).
      ...(n.requires ? { accept: (_p, m) => m?.outputs?.[n.requires] === true, allowCustom: false, emptyLabel: tr('assistant.routes.noCapableModel', 'No model in your catalog can make {medium} yet.', { medium: mediumWords(n.requires, tr) }) } : {}),
      // Design: only models that can see.
      ...(!n.requires && n.visionOnly ? { accept: (_p, m) => m?.vision === true && m?.status !== 'unavailable', allowCustom: false, emptyLabel: tr('assistant.routes.noSeeingModel', 'No model in your catalog can see images yet.') } : {}),
      // Computer use: never a model known to be blind.
      ...(!n.requires && !n.visionOnly && n.needsVision ? { accept: (_p, m) => m?.vision !== false } : {}),
      onSelect: (target) => {
        if (!target?.model || !card.isConnected || busy()) return;
        const previous = selected();
        const kind = here && target.provider === brain.provider ? 'direct' : 'dispatch';
        const side = kind === 'direct' ? 'direct' : 'dispatch';
        state.others[side] = {
          id: 'other', kind, provider: target.provider, model: target.model, effort: null,
          ...(kind === 'dispatch' ? { accountId: previous?.provider === target.provider ? previous.accountChoice || previous.accountId || null : null, account: previous?.provider === target.provider ? previous.account || null : null } : {}),
          label: target.label || '', badge: null, number: view.sides[side].options.length + 1, here: false,
          title: kind === 'direct' ? tr('assistant.routes.doHere', 'Do it here with {model}', { model: target.label || target.model }) : (target.label || target.model),
          badgeText: tr('assistant.routes.badge.other', 'Your choice'),
          vision: target.vision === true, price: target.price || null, reason: '', warning: null, disabled: false,
        };
        state.picks[side] = 'other';
        state.side = side;
        renderOptions();
        list.querySelector('.asst-route-option[data-option-id="other"]')?.focus();
      },
    });
  });
  fields.append(otherBtn, effortBtn, accountBtn);
  card.appendChild(fields);

  // Remember for ‹class› tasks
  let rememberInput = null;
  if (n.remember.available) {
    const label = el('label', 'asst-route-remember');
    rememberInput = document.createElement('input');
    rememberInput.type = 'checkbox';
    rememberInput.addEventListener('change', () => { state.remember = rememberInput.checked; });
    // `remember.label` is the task-class label ("Code"), not a sentence.
    // A key per class carries the whole phrase so the plural noun agrees ("tarefas rápidas"); the generic one is the fallback.
    const rememberClass = n.remember.taskClass || n.taskClass;
    const text = tr(`assistant.routes.rememberForClass.${rememberClass}`, '') || tr('assistant.routes.rememberFor', 'Use this choice for {taskClass} tasks', { taskClass: routeClassLabel(rememberClass, n.remember.label || n.taskClassLabel, hooks.t, { lower: true }) });
    label.append(rememberInput, el('span', null, text));
    if (n.remember.current) label.appendChild(el('span', 'asst-route-remember-current', tr('assistant.routes.rememberCurrent', 'now: {current}', { current: n.remember.current })));
    card.appendChild(label);
  }

  const error = el('div', 'asst-route-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  card.appendChild(error);

  const actions = el('div', 'asst-control-actions');
  const cancelBtn = el('button', 'asst-btn asst-btn-secondary asst-route-cancel', (n.decline.label && n.decline.label !== 'Cancel' ? n.decline.label : tr('common.cancel', 'Cancel')));
  cancelBtn.type = 'button';
  // When the server does not accept a decline, the card can only be answered.
  cancelBtn.hidden = !n.decline.allowed;
  const runBtn = el('button', 'asst-btn asst-btn-primary asst-route-run', tr('assistant.routes.run', 'Run'));
  runBtn.type = 'button';
  const bothSides = view.sides.direct.available && view.sides.dispatch.available;
  const hint = el('span', 'asst-route-keys', bothSides ? tr('assistant.routes.keysSides', '← → Here or Dispatch · 1–9 choose · Enter runs · Esc cancels') : tr('assistant.routes.keys', '1–4 choose · Enter runs · Esc cancels'));
  actions.append(hint, cancelBtn, runBtn);
  card.appendChild(actions);

  function setPending(pending, label = '') {
    state.pending = pending;
    cancelBtn.disabled = pending || state.resolved;
    otherBtn.disabled = pending || state.resolved;
    if (rememberInput) rememberInput.disabled = pending || state.resolved;
    status.textContent = label;
    status.hidden = !label;
    card.classList.toggle('pending', pending);
    syncSelection();
  }

  function chosenRoute() {
    const o = selected() || null;
    return {
      routeId: n.routeId,
      taskClass: n.taskClass,
      taskClassLabel: n.taskClassLabel,
      summary: n.summary,
      confidence: n.confidence,
      decidedBy: 'user',
      optionId: selectedId(),
      remembered: state.remember,
      target: o ? { kind: o.kind || 'direct', provider: o.provider, model: o.model, effort: o.effort, accountId: o.accountId || null, label: (o.kind === 'direct' ? routeHereModelLabel(o) : o.label) || (o.here ? routeTargetLabel(o) : o.title) } : null,
      alternatives: allOptions().filter(x => x.id !== selectedId()).map(x => ({ provider: x.provider, model: x.model, effort: x.effort, label: x.label })),
    };
  }

  function returnFocus() {
    const hadFocus = card.contains(document.activeElement) || document.activeElement === document.body;
    if (hadFocus) { try { hooks.onDone?.(); } catch { /* ignore */ } }
  }

  function collapse(phase, route) {
    if (state.collapsed) { state.line?.update(route, phase); return state.line; }
    clearTimers();
    const hadFocus = card.contains(document.activeElement);
    const line = createRouteLine({ ...chosenRoute(), ...(obj(route) || {}) }, {
      phase, t: hooks.t, providerIcon: hooks.providerIcon, brainLabel, onChangeRoutes: hooks.onChangeRoutes,
    });
    state.line = line;
    state.collapsed = true;
    state.resolved = true;
    // No longer waits: the renderer puts it back from the open card's slot at the transcript's bottom
    // (asst-ask-tail.js) before it becomes the route line in its own place.
    try { card._ask?.onChange?.(); } catch { /* the renderer is gone */ }
    if (card.isConnected) card.replaceWith(line.el);
    try { hooks.onCollapse?.(n.routeId, line); } catch { /* ignore */ }
    if (hadFocus) { try { hooks.onDone?.(); } catch { /* ignore */ } }
    return line;
  }

  function restore() {
    if (!state.collapsed) return;
    if (state.line?.el?.isConnected) state.line.el.replaceWith(card);
    state.collapsed = false;
    state.resolved = false;
    // Open again (ROUTE_INVALID): it waits on the user, so it goes back to the bottom slot.
    try { card._ask?.onChange?.(); } catch { /* the renderer is gone */ }
  }

  function clearTimers() {
    if (state.grace) { clearTimeout(state.grace); state.grace = null; }
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  function submit() {
    if (busy() || !selectedId()) return;
    const response = buildRouteResponse(n, { optionId: selectedId(), target: state.others[state.side], remember: state.remember });
    error.hidden = true;
    setPending(true, tr('assistant.routes.routing', 'Routing…'));
    try { hooks.onRespond?.(response, n); } catch { /* ignore */ }
    // The decided event collapses the card; if it never comes, collapse anyway.
    state.grace = setTimeout(() => { state.grace = null; if (!state.collapsed) collapse('decided', null); }, 1800);
  }

  function cancel() {
    if (state.pending || state.resolved || state.expired) return;
    if (!n.decline.allowed) {
      // Nothing to cancel on the server: leave the card and hand focus back.
      try { hooks.onCancel?.(buildRouteCancel(n, 'user'), n); } catch { /* ignore */ }
      returnFocus();
      return;
    }
    error.hidden = true;
    setPending(true, tr('assistant.routes.cancelling', 'Cancelling…'));
    try { hooks.onRespond?.(buildRouteResponse(n, { decline: true, reason: 'cancelled' }), n); } catch { /* ignore */ }
    state.grace = setTimeout(() => { state.grace = null; if (!state.collapsed) collapse('declined', { target: null }); }, 1800);
  }

  runBtn.addEventListener('click', submit);
  cancelBtn.addEventListener('click', cancel);

  card.addEventListener('keydown', (e) => {
    if (e.target?.tagName === 'INPUT' && e.target.type === 'text') return;
    const all = allOptions();
    if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const o = all[Number(e.key) - 1];
      if (o && !o.disabled) { e.preventDefault(); e.stopPropagation(); select(o.id, { focus: true }); }
      return;
    }
    // ← → switch Here / Dispatch, from the switch itself or from the list.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.ctrlKey && !e.altKey
      && (e.target?.classList?.contains('asst-route-side') || e.target?.classList?.contains('asst-route-option') || e.target === card)) {
      e.preventDefault(); e.stopPropagation();
      setSide(e.key === 'ArrowLeft' ? 'direct' : 'dispatch', { focus: e.target?.classList?.contains('asst-route-side') ? 'switch' : 'option' });
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const enabled = all.filter(o => !o.disabled);
      if (!enabled.length) return;
      e.preventDefault(); e.stopPropagation();
      const idx = Math.max(0, enabled.findIndex(o => o.id === selectedId()));
      const next = enabled[(idx + (e.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length];
      select(next.id, { focus: true });
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      if (e.target?.closest?.('button') && e.target !== runBtn && !e.target.classList.contains('asst-route-option')) return;
      e.preventDefault(); e.stopPropagation();
      submit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      returnFocus();
      return;
    }
    if (e.key === ' ' && e.target?.classList?.contains('asst-route-option')) {
      e.preventDefault(); e.stopPropagation();
      select(e.target.dataset.optionId);
      return;
    }
    e.stopPropagation(); // single-letter global keybinds stay out of the card
  });

  // Countdown to expiresAt
  const expires = n.expiresAt ? new Date(n.expiresAt).getTime() : 0;
  function tick() {
    if (!expires) return;
    const left = expires - Date.now();
    countdown.hidden = false;
    countdown.textContent = fmtCountdown(left);
    countdown.setAttribute('aria-label', tr('assistant.routes.expiresIn', 'Expires in {time}', { time: fmtCountdown(left) }));
    if (left <= 0) {
      state.expired = true;
      clearInterval(state.timer);
      state.timer = null;
      countdown.textContent = tr('assistant.routes.state.expired', 'route expired');
      syncSelection();
      // No answer is coming from the user any more: it goes back to its own place (asst-ask-tail.js).
      try { card._ask?.onChange?.(); } catch { /* the renderer is gone */ }
    }
  }
  if (expires && Number.isFinite(expires)) { tick(); if (!state.expired) state.timer = setInterval(tick, 1000); }

  const stopVisibility = onOpencodeVisibilityChange(() => {
    if (!state.resolved && (options.some(o => o.provider === 'opencode') || state.others[state.side]?.provider === 'opencode')) renderOptions();
  });
  renderOptions();
  // The renderer lifts a card that waits on the user to the transcript's bottom while it is open
  // (asst-ask-tail.js): a route card waits like a follow-ups set or a question does.
  card._ask = { el: card, presenter: null, isOpen: () => !state.collapsed && !state.resolved && !state.expired, onChange: null };
  if (container) container.appendChild(card);
  try { hooks.scrollEnd?.(); } catch { /* ignore */ }

  const entry = {
    el: card,
    requestId: n.requestId,
    routeId: n.routeId,
    model: n,
    get collapsed() { return state.collapsed; },
    get resolved() { return state.resolved; },
    get line() { return state.line; },
    /** Focus the preselected option (the panel calls this when the composer is empty). */
    focus() {
      // A side with nothing listed yet (a worker to pick by model) focuses the switch instead.
      const row = list.querySelector('.asst-route-option[aria-checked="true"]') || list.querySelector('.asst-route-option') || sideBtns[state.side];
      try { row?.focus({ preventScroll: false }); } catch { row?.focus(); }
    },
    focusIfIdle() { if (typeof hooks.shouldFocus !== 'function' || hooks.shouldFocus()) entry.focus(); },
    /** control_cancelled from the server. */
    lock(label) {
      if (state.collapsed) { state.line?.update(null, 'cancelled'); return; }
      status.textContent = label || tr('assistant.routes.state.cancelled', 'cancelled');
      collapse('cancelled', null);
    },
    /** `synabun.route` for this routeId (decided/auto/expired/declined/cancelled). */
    settle(phase, route) {
      if (!TERMINAL_PHASES.has(phase)) return state.line;
      return collapse(phase, route);
    },
    /** ROUTE_INVALID: keep (or re-open) the card with the message. */
    fail(message, code) {
      clearTimers();
      restore();
      setPending(false, '');
      if (n.needsHost && code === 'ROUTE_IS_DIRECT') error.textContent = view.sides.dispatch.reason;
      else if (code === 'ROUTE_NEEDS_SANDBOX_OFF') error.textContent = tr('assistant.routes.sandboxOnAgain', 'The worker sandbox is on again, so a worker cannot run this. Run it here, or turn the sandbox off.');
      else error.textContent = message || tr('assistant.routes.invalid', 'That route is not available. Pick another option.');
      error.hidden = false;
      if (expires) { tick(); if (!state.expired) state.timer = setInterval(tick, 1000); }
      entry.focus();
    },
    destroy() { stopVisibility(); clearTimers(); },
  };
  return entry;
}

// ── Routes editor (draft, modes, task choices) ───────────────────────────────
// Its model lists still come only through asst-route-models.js. The module loads in an idle moment after the page
// is shown or at the first open, whichever comes first (lazy-module.js), so the page does not wait for it at boot.
// A browser keeps a failed module address failed for the life of the page (a server restart can refuse the idle
// load), so a later attempt asks under a new address. A failed load never ran, so there is still one editor.
let routesEditorAttempts = 0;
const routesEditorModule = createLazyModule(() => {
  const attempt = routesEditorAttempts++;
  return attempt ? import(`./asst-routes-editor.js?retry=${attempt}`) : import('./asst-routes-editor.js');
}, { name: 'Routes editor' });
if (typeof document !== 'undefined') registerLaunchPrefetch('assistant-routes-editor', () => routesEditorModule.load(), { order: 16 });

export function openRoutesEditor(hooks = {}) {
  const loaded = routesEditorModule.module;
  if (loaded) return loaded.openRoutesEditor(hooks);
  // Focus can move during the load: the control that opened the editor is the one it gives focus back to.
  const opened = { ...hooks, returnTo: hooks.returnTo ?? globalThis.document?.activeElement };
  return routesEditorModule.load().then(mod => mod.openRoutesEditor(opened), (err) => {
    const text = hooks.t?.('assistant.routes.loadFailed');
    hooks.onToast?.(typeof text === 'string' && text !== 'assistant.routes.loadFailed' ? text : 'Could not load model routes');
    throw err;
  });
}

// ── Models manager (Assistant → Models…) ───────────────────────────────────

const MODEL_SECTIONS = ['claude-code', 'codex', 'opencode', 'antigravity'];
const MODEL_TABS = ['available', 'archived'];
let _modelsManager = null;

/** "N of M on" for one section. */
export function modelsOnText(rows, t = null) {
  const list = arr(rows);
  const on = list.filter(r => !r.hidden).length;
  return tf(t)('assistant.models.countOn', '{on} of {total} on', { on: String(on), total: String(list.length) });
}

/** Archived entries grouped by OpenCode provider prefix: [[prefix, entries], …] sorted by prefix. */
export function groupArchived(entries) {
  const groups = new Map();
  for (const entry of arr(entries)) {
    const key = entry.group || String(entry.id).split('/')[0] || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Every Assistant model, per provider, in two tabs. Available: the models in
 * use, each with an on/off switch; off = hidden from the router, dispatch,
 * the catalog and every Assistant model menu. Archived: every hidden id
 * (context variants are their own rows), with Restore and Restore all; an id
 * no provider lists any more is marked "not listed" and can still be
 * restored. Changes PATCH /api/assistant/hidden-models at once.
 * hooks: { t, tab: 'available'|'archived', providerIcon, getBrain() → brain, onToast(text), onChanged(providers), onClose() }
 */
export async function openModelsManager(hooks = {}) {
  if (_modelsManager) { _modelsManager.close(); }
  const tr = tf(hooks.t);
  const title = tr('assistant.models.title', 'Models');
  const overlay = el('div', 'asst-modal-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', title);
  const modal = el('div', 'asst-modal asst-routes-modal asst-models-modal');
  const uid = `asst-models-${Date.now().toString(36)}`;
  modal.innerHTML = `
    <div class="asst-modal-head"><span class="asst-icon" aria-hidden="true">${ICON_ROUTE}</span><span>${esc(title)}</span><button type="button" class="asst-iconbtn asst-modal-close" aria-label="${esc(tr('common.close', 'Close'))}">${ICON_X}</button></div>
    <div class="asst-models-tabs" role="tablist" aria-label="${esc(title)}">
      <button type="button" class="asst-models-tab" role="tab" id="${uid}-tab-available" data-tab="available" aria-controls="${uid}-panel">${esc(tr('assistant.models.tabAvailable', 'Available'))}</button>
      <button type="button" class="asst-models-tab" role="tab" id="${uid}-tab-archived" data-tab="archived" aria-controls="${uid}-panel">${esc(tr('assistant.models.tabArchived', 'Archived'))} <span class="asst-models-badge" aria-hidden="true">0</span></button>
    </div>
    <div class="asst-modal-body">
      <div class="asst-modal-note asst-models-intro"></div>
      <input type="search" class="asst-dd-input asst-models-filter" placeholder="${esc(tr('assistant.models.filter', 'Filter models…'))}" aria-label="${esc(tr('assistant.models.filter', 'Filter models…'))}">
      <div class="asst-models-sections" role="tabpanel" id="${uid}-panel"><div class="asst-modal-note">${esc(tr('common.loading', 'Loading...'))}</div></div>
    </div>
    <div class="asst-modal-foot"><span class="asst-modal-spacer"></span><button type="button" class="asst-btn asst-btn-primary asst-models-done">${esc(tr('assistant.models.done', 'Done'))}</button></div>`;
  overlay.appendChild(modal);
  const sections = modal.querySelector('.asst-models-sections');
  const filterInput = modal.querySelector('.asst-models-filter');
  const intro = modal.querySelector('.asst-models-intro');
  const tabs = [...modal.querySelectorAll('.asst-models-tab')];
  const badge = modal.querySelector('.asst-models-badge');
  const returnTo = document.activeElement;
  const state = { tab: MODEL_TABS.includes(hooks.tab) ? hooks.tab : 'available', models: null, archived: {}, unknown: {}, error: '', filter: '', busy: new Set(), openGroups: new Set() };
  // A change takes its row out of the list and the next one slides under the pointer: for a moment after
  // that redraw no switch and no Restore button takes a click (a double-click must not change a second model).
  // asst-models-guard.js is loaded with the manager, not with the page; every redraw after a change waits for
  // it before it arms, so no click falls in between.
  let slideGuard = { arm() {}, blocks: () => false };
  const guardLoaded = import('./asst-models-guard.js').then((m) => { slideGuard = m.createSlideGuard(); }).catch(() => {});
  const armSlideGuard = async () => { await guardLoaded; slideGuard.arm(); };

  function close() {
    if (!overlay.isConnected) return;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    _modelsManager = null;
    try { hooks.onClose?.(); } catch { /* ignore */ }
    if (returnTo?.isConnected) { try { returnTo.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    // Tabs: arrow keys (and Home/End) move between Available and Archived.
    const tabIndex = tabs.indexOf(e.target);
    if (tabIndex >= 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (tabIndex + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      selectTab(tabs[next].dataset.tab, { focus: true });
    }
    e.stopPropagation();
  }
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  modal.querySelector('.asst-modal-close').addEventListener('click', close);
  modal.querySelector('.asst-models-done').addEventListener('click', close);
  filterInput.addEventListener('input', () => { state.filter = filterInput.value.trim().toLowerCase(); render(); });
  for (const tab of tabs) tab.addEventListener('click', () => selectTab(tab.dataset.tab));
  document.body.appendChild(overlay);

  function selectTab(name, { focus = false } = {}) {
    state.tab = MODEL_TABS.includes(name) ? name : 'available';
    render();
    if (focus) tabs.find(t => t.dataset.tab === state.tab)?.focus({ preventScroll: true });
  }
  function syncTabs() {
    for (const tab of tabs) {
      const on = tab.dataset.tab === state.tab;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      tab.classList.toggle('is-active', on);
    }
    sections.setAttribute('aria-labelledby', `${uid}-tab-${state.tab}`);
    const total = MODEL_SECTIONS.reduce((sum, p) => sum + arr(state.archived[p]).length, 0);
    badge.textContent = String(total);
    tabs[1].setAttribute('aria-label', `${tr('assistant.models.tabArchived', 'Archived')} (${total})`);
    intro.textContent = state.tab === 'archived'
      ? tr('assistant.models.archivedIntro', 'Switched-off models. Restore one to make it available again.')
      : tr('assistant.models.intro', 'Switched-off models are never used by the router, dispatched agents or the Assistant model menus.');
  }

  function inUse(provider, row) {
    const brain = hooks.getBrain?.() || null;
    if (!brain?.provider || brain.provider !== provider || !brain.model) return false;
    const want = String(brain.model).toLowerCase();
    return want === String(row.id).toLowerCase();
  }
  function matches(row) {
    if (!state.filter) return true;
    return `${row.id} ${row.label || ''} ${row.upstream || ''} ${row.context || ''}`.toLowerCase().includes(state.filter);
  }
  function entryMatches(entry) {
    if (!state.filter) return true;
    return `${entry.id} ${arr(entry.rows).map(r => `${r.id} ${r.label || ''} ${r.context || ''}`).join(' ')}`.toLowerCase().includes(state.filter);
  }

  async function send(provider, change, onError = () => {}, source = 'models-modal') {
    try {
      // `source` is for the server's record of changes only: which control asked.
      const res = await patchHiddenModels({ provider, ...change, source });
      if (provider !== 'opencode' || !res.opencodeVisibility) invalidateModelCatalog();
      try { hooks.onChanged?.(res?.providers || null); } catch { /* ignore */ }
      await load({ keepFocus: true });
      await armSlideGuard();
    } catch (err) {
      onError();
      hooks.onToast?.(`${tr('assistant.models.saveFailed', 'Could not update the model')}: ${err?.message || err}`);
    }
  }

  async function toggle(provider, row, sw) {
    const key = `${provider}:${row.id}`;
    if (state.busy.has(key)) return;
    state.busy.add(key);
    sw.setAttribute('aria-checked', 'false');
    sw.disabled = true;
    await send(provider, { hide: [row.id] }, () => { sw.setAttribute('aria-checked', 'true'); }, 'models-modal:switch');
    state.busy.delete(key);
    sw.disabled = false;
  }

  async function restore(provider, ids, btn) {
    const list = arr(ids).filter(Boolean);
    if (!list.length) return;
    const key = `${provider}:restore:${list.join('\n')}`;
    if (state.busy.has(key)) return;
    state.busy.add(key);
    if (btn) btn.disabled = true;
    await send(provider, { show: list }, () => { if (btn?.isConnected) btn.disabled = false; }, list.length > 1 ? 'models-modal:restore-many' : 'models-modal:restore');
    state.busy.delete(key);
  }

  function rowDesc(row) {
    const price = Array.isArray(row.price) ? fmtModelPrice({ input: row.price[0], output: row.price[1] }) : fmtModelPrice(row.price);
    return [row.id, row.context, row.tier, price, row.vision === true ? tr('assistant.brain.vision', 'vision') : ''].filter(Boolean).join(' · ');
  }

  function modelRow(provider, row) {
    const node = el('div', 'asst-routes-row asst-models-row');
    node.dataset.model = row.id;
    const main = el('div', 'asst-routes-row-main');
    const label = el('div', 'asst-routes-row-label', row.label || row.id);
    if (row.context) label.appendChild(el('span', 'asst-models-ctx', row.context));
    if (inUse(provider, row)) {
      const inUseBadge = el('span', 'asst-routes-source asst-models-inuse', tr('assistant.models.inUse', 'in use by this Assistant'));
      inUseBadge.dataset.source = 'remembered';
      label.appendChild(document.createTextNode(' '));
      label.appendChild(inUseBadge);
    }
    main.appendChild(label);
    main.appendChild(el('div', 'asst-routes-row-desc', rowDesc(row)));
    node.appendChild(main);
    const sw = el('button', 'asst-models-switch');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', 'true');
    sw.setAttribute('aria-label', `${row.label || row.id}${row.context ? ` (${row.context})` : ''}: ${tr('assistant.models.available', 'available')}`);
    sw.innerHTML = '<span class="asst-models-knob" aria-hidden="true"></span>';
    sw.addEventListener('click', () => { if (!slideGuard.blocks()) toggle(provider, row, sw); });
    node.appendChild(sw);
    return node;
  }

  function archivedRow(provider, entry) {
    const node = el('div', 'asst-routes-row asst-models-row asst-models-archived-row');
    node.dataset.model = entry.id;
    const main = el('div', 'asst-routes-row-main');
    const covered = arr(entry.rows);
    const label = el('div', 'asst-routes-row-label', covered.length === 1 ? (covered[0].label || entry.id) : entry.id);
    if (covered.length === 1 && covered[0].context) label.appendChild(el('span', 'asst-models-ctx', covered[0].context));
    if (!entry.listed) {
      const nl = el('span', 'asst-routes-source asst-models-unlisted', tr('assistant.models.notListed', 'not listed'));
      nl.dataset.source = 'unlisted';
      label.appendChild(document.createTextNode(' '));
      label.appendChild(nl);
    }
    main.appendChild(label);
    const desc = covered.length > 1
      ? `${entry.id} · ${tr('assistant.models.covers', 'covers {models}', { models: covered.map(r => `${r.id}${r.context ? ` (${r.context})` : ''}`).join(', ') })}`
      : [entry.id, covered[0]?.id && covered[0].id !== entry.id ? covered[0].id : ''].filter(Boolean).join(' · ');
    main.appendChild(el('div', 'asst-routes-row-desc', desc));
    node.appendChild(main);
    const btn = el('button', 'asst-btn asst-models-restore', tr('assistant.models.restore', 'Restore'));
    btn.type = 'button';
    btn.setAttribute('aria-label', `${tr('assistant.models.restore', 'Restore')} ${entry.id}`);
    btn.addEventListener('click', () => { if (!slideGuard.blocks()) restore(provider, [entry.id], btn); });
    node.appendChild(btn);
    return node;
  }

  function restoreAllButton(provider, entries, text) {
    const btn = el('button', 'asst-btn asst-models-restore-all', text);
    btn.type = 'button';
    btn.addEventListener('click', () => { if (!slideGuard.blocks()) restore(provider, entries.map(e => e.id), btn); });
    return btn;
  }

  function sectionHead(provider, countText) {
    const meta = providerMeta(provider);
    const section = el('section', 'asst-routes-section asst-models-section');
    section.dataset.provider = provider;
    const head = el('div', 'asst-routes-section-title asst-models-head');
    head.appendChild(el('span', null, meta.label || provider));
    head.appendChild(el('span', 'asst-models-count', countText));
    section.appendChild(head);
    return { section, head };
  }

  // An optional provider's section shows once the server lists it (an older server knows no Antigravity).
  const shownSections = () => MODEL_SECTIONS.filter(p => !OPTIONAL_PROVIDERS.includes(p) || Array.isArray(state.models?.[p]) || arr(state.archived?.[p]).length > 0);

  function renderAvailable() {
    for (const provider of shownSections()) {
      const rows = arr(state.models[provider]);
      const { section } = sectionHead(provider, modelsOnText(rows, hooks.t));
      if (provider === 'opencode') section.appendChild(el('div', 'asst-modal-note', tr('assistant.models.opencodeNote', 'Connected OpenCode models only. Settings → OpenCode edits the same list.')));
      const visible = rows.filter(r => !r.hidden && matches(r));
      const list = el('div', 'asst-routes-list');
      for (const row of visible) list.appendChild(modelRow(provider, row));
      if (!visible.length) list.appendChild(el('div', 'asst-modal-note', rows.some(r => !r.hidden) ? tr('assistant.models.noMatch', 'No models match.') : tr('assistant.models.none', 'No models listed.')));
      section.appendChild(list);
      sections.appendChild(section);
    }
  }

  function renderArchived() {
    let any = false;
    for (const provider of shownSections()) {
      const entries = arr(state.archived[provider]);
      if (!entries.length) continue;
      any = true;
      const shown = entries.filter(entryMatches);
      const { section, head } = sectionHead(provider, tr('assistant.models.countArchived', '{count} archived', { count: String(entries.length) }));
      if (shown.length) head.appendChild(restoreAllButton(provider, shown, state.filter ? tr('assistant.models.restoreShown', 'Restore {count} shown', { count: String(shown.length) }) : tr('assistant.models.restoreAll', 'Restore all')));
      const list = el('div', 'asst-routes-list');
      if (provider === 'opencode') {
        // Hundreds of ids: one collapsed group per upstream provider; rows render when opened.
        for (const [group, groupEntries] of groupArchived(shown)) {
          const details = el('details', 'asst-models-group');
          const summary = el('summary', 'asst-models-group-head');
          summary.appendChild(el('span', null, group || '—'));
          summary.appendChild(el('span', 'asst-models-count', String(groupEntries.length)));
          details.appendChild(summary);
          const body = el('div', 'asst-models-group-body');
          details.appendChild(body);
          const fill = () => {
            if (body.childElementCount) return;
            body.appendChild(restoreAllButton(provider, groupEntries, tr('assistant.models.restoreGroup', 'Restore {count} from {group}', { count: String(groupEntries.length), group })));
            for (const entry of groupEntries) body.appendChild(archivedRow(provider, entry));
          };
          if (state.openGroups.has(group) || (state.filter && shown.length <= 60)) { details.open = true; fill(); }
          details.addEventListener('toggle', () => {
            if (details.open) { state.openGroups.add(group); fill(); } else state.openGroups.delete(group);
          });
          list.appendChild(details);
        }
      } else {
        for (const entry of shown) list.appendChild(archivedRow(provider, entry));
      }
      if (!shown.length) list.appendChild(el('div', 'asst-modal-note', tr('assistant.models.noMatch', 'No models match.')));
      section.appendChild(list);
      sections.appendChild(section);
    }
    if (!any) sections.appendChild(el('div', 'asst-modal-note', tr('assistant.models.noneArchived', 'No archived models. Switch one off in Available to archive it.')));
  }

  function render() {
    syncTabs();
    sections.innerHTML = '';
    if (state.error) {
      const banner = el('div', 'asst-routes-error');
      banner.setAttribute('role', 'alert');
      banner.appendChild(el('span', null, state.error));
      sections.appendChild(banner);
    }
    for (const [provider, reason] of Object.entries(state.unknown || {})) {
      if (typeof reason !== 'string' || !reason) continue;
      const note = el('div', 'asst-routes-error asst-models-unreadable');
      note.setAttribute('role', 'status');
      note.dataset.provider = provider;
      note.appendChild(el('span', null, tr('assistant.models.listUnreadable', '{provider}: the list of switched-off models could not be read ({reason}). None of its models is used until it can be read, because SynaBun does not know which ones you switched off. Fix or remove the file, then reopen this window.', { provider: providerLabel(provider), reason })));
      sections.appendChild(note);
    }
    if (!state.models) return;
    if (state.tab === 'archived') renderArchived();
    else renderAvailable();
  }

  async function load({ keepFocus = false } = {}) {
    state.error = '';
    try {
      const data = await fetchManageCatalog();
      state.models = obj(data?.models) || {};
      state.archived = obj(data?.archived) || {};
      // A provider whose list of switched-off models could not be read: none of its models is used (the server says why).
      state.unknown = obj(data?.unknown) || {};
    } catch (err) {
      state.models = null;
      state.error = `${tr('assistant.models.loadFailed', 'Could not load the models')}: ${err?.message || err}`;
    }
    render();
    if (!keepFocus) filterInput.focus({ preventScroll: true });
  }

  // Another window changed the lists: the rows move here too, so the same moment without clicks follows.
  _modelsManager = { close, reload: () => load({ keepFocus: true }).then(armSlideGuard), selectTab };
  syncTabs();
  await load();
  return { el: overlay, close, reload: load, selectTab };
}

/** Reload an open Models manager (another window changed the lists). */
export function refreshModelsManager() {
  if (_modelsManager) _modelsManager.reload().catch?.(() => {});
}
