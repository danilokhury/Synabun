// ═══════════════════════════════════════════
// SynaBun — Assistant: saved-route change proposals
// ═══════════════════════════════════════════
//
// The user saves one route per task class (Model routes: provider, model, effort, account), and in route mode "never
// ask" that route is binding. When its model or account has used up its limit the Assistant cannot run the class, and
// the routes editor's save is the owner's page's alone. So the Assistant may PROPOSE a change of one class's saved
// route. The owner can answer on the Assistant panel or in the linked WhatsApp conversation.
//
//   propose   the Assistant's brain (the API proves it by its launch credential): task class, the route it wants
//             (provider / model / effort / account), a one-line reason. Checked at once (checkRoutePreference: the
//             model is listed, switched on and able to do the class; the account exists, is signed in and has usage
//             left); a proposal that fails a check is refused with the reason and no card.
//   the card  a control_request of subtype `route_change` in the proposing session's panel: the class, the route
//             that is saved now, the proposed one, the reason, and the usage left on the proposed account when known.
//             Two actions: approve, or not now.
//   answer    the owner's page via the API, or the authenticated WhatsApp bridge via the runtime.
//   approve   the row is saved through the checks the routes editor's save runs (again: the model may have been
//             switched off since), on the routing file as it is now. An ordinary saved-route change: it stays until
//             the user changes the row again; nothing switches it back when a limit resets.
//   overtaken an open proposal names the saved route it was made against. When that row is changed by anything else
//             (the routes editor, a route card's "remember", another approval), the proposal is closed: a card that
//             is still on screen never overwrites the newer choice. The same is checked again at approval.
//   replaced  a second proposal for the same class takes the open one's place (one open proposal per class).
// Every outcome is told to the proposing brain as a [SynaBun Mailbox] `route_change_decided` event (the way it
// learns of a route decision), said in that conversation as a status line, and written to the record
// (DATA_HOME/data/route-change-proposals.jsonl: who proposed, what, when, the outcome and who decided).
//
// It works in every route mode, "never ask" included: the card is the user's own feature, not the per-task model
// question that mode switches off.
//
// One card, one answer at a time: approve, "not now", a replacing proposal and a closed conversation are queued on the
// card (`serial`), so a "not now" pressed while an approval is being saved waits for it and is then told the card is
// closed, never shown "declined" over a route that was saved. Right before the routing file is written (the saver's
// `beforeCommit`, synchronous with the write) the card is asked again: still open, its conversation still there, not
// cancelled meanwhile; otherwise nothing is written. The routing version the save expects is read together with the
// row check, before anything is awaited: a row changed during the checks is "overtaken", and a version moved by another
// row is tried again on the new version (ROUTE_CHANGE_RETRIES), never a reason to give the user an error.
//
// Open cards survive a restart (`stateFile`, DATA_HOME/data/route-change-proposals-open.json, written on every change):
// restore() takes each back when its conversation is still there and its row is still the one it was made against,
// and closes the others as `cancelled` (recorded, with a [SynaBun Mailbox] event to the proposing brain).

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CATALOG_PROVIDERS, contextLabel, defaultModelRow, findModel, hiddenListUnknown, hiddenListUnknownError, hiddenModelId, providerAllHidden, providerEmpty, rowMakes } from './assistant-catalog.js';
import { PREFERENCE_KINDS, ROUTE_PROVIDERS } from './assistant-config.js';
import { hasRouteAccounts } from './assistant-route-accounts.js';
import { chooseUsageAccount } from './account-usage.js';
import { normalizeEffort } from './effort-levels.js';

export const ROUTE_CHANGE_SUBTYPE = 'route_change';
export const ROUTE_CHANGE_MAILBOX_KIND = 'route_change_decided';
/** How a proposal ends. `approved` is the only one that changes the saved routing. */
export const ROUTE_CHANGE_OUTCOMES = Object.freeze(['approved', 'declined', 'overtaken', 'replaced', 'cancelled', 'refused', 'failed']);
export const ROUTE_CHANGE_REASON_MAX = 240;
export const ROUTE_CHANGE_RECORD_MAX_BYTES = 512 * 1024;
/** How often an approval is tried again when the routing version moved under it for another row's change. */
export const ROUTE_CHANGE_RETRIES = 3;
/** The open cards' file format (route-change-proposals-open.json). */
export const ROUTE_CHANGE_STATE_VERSION = 1;
/** The classes whose model must not be known blind (the router's VISION_CLASSES). */
const SIGHT_CLASSES = new Set(['computer']);
const PROVIDER_NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' };
const MEDIUM_WORDS = { image: 'images', video: 'videos' };

function proposalError(code, message, status = 400, extra = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  Object.assign(error, extra);
  return error;
}
const str = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '');
const arr = (value) => (Array.isArray(value) ? value : []);
export function routeChangeProviderLabel(provider) { return PROVIDER_NAMES[provider] || String(provider || ''); }

/** The same saved route: kind, provider, model, effort and account (labels and bookkeeping aside). */
export function sameSavedRoute(a, b) {
  const blank = (pref) => !pref || typeof pref !== 'object' || !pref.provider;
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  return (a.kind || 'dispatch') === (b.kind || 'dispatch') && String(a.provider) === String(b.provider)
    && String(a.model || '') === String(b.model || '') && String(a.effort || '') === String(b.effort || '')
    && String(a.accountId || '') === String(b.accountId || '');
}

/** "Codex · GPT-6 Sol · high · account Work" for a saved route, "not set" for none. */
export function savedRouteText(view) {
  if (!view?.provider) return 'not set';
  return [view.providerLabel || routeChangeProviderLabel(view.provider), view.label || view.model || 'provider default', view.effort || '', view.accountLabel ? `account ${view.accountLabel}` : ''].filter(Boolean).join(' · ');
}

/**
 * The account a route on `provider` would run under and what is known of its usage:
 * { id, label, usage: { remainingPercent, limited, resetsAt } | null, reason } or null (a provider without accounts,
 * or no account service). `choice`: the route's accountId ('auto', an id, or none: the workers' default).
 */
export function routeAccountUsage({ provider, accountId = null, accounts = {}, workerDefault = 'default' } = {}) {
  if (!hasRouteAccounts(provider) || !Object.hasOwn(accounts || {}, provider)) return null;
  const rows = arr(accounts[provider]);
  const choice = accountId || workerDefault || 'default';
  const { row, reason } = chooseUsageAccount(rows, choice, workerDefault || 'default');
  if (!row) return { id: choice, label: choice, usage: null, reason: reason || null, missing: true };
  const usage = row.usage && (row.usage.remainingPercent != null || row.usage.limited != null)
    ? { remainingPercent: row.usage.remainingPercent ?? null, limited: row.usage.limited ?? null, resetsAt: row.usage.resetsAt || null }
    : null;
  return { id: row.id, label: row.label || row.id, mode: row.mode || null, signedIn: row.signedIn ?? null, usage, reason: reason || null, chosenFrom: choice };
}

/**
 * One saved route checked the way a proposal needs it (pure; `catalog` is a catalog value, lib/assistant-catalog.js):
 * the class exists and takes a saved route, the provider is one a route can name, the model is listed, switched on in
 * the Models list, available and able to do the class (image / video output, sight), the effort is one the model
 * takes (corrected, reported), and the account exists, is signed in and is not out of usage.
 * → { preference, corrections, row, account } or throws { code, message, status } with:
 *   ROUTE_CHANGE_CLASS_INVALID · ROUTE_CHANGE_PROVIDER_INVALID · CATALOG_UNAVAILABLE · MODEL_REQUIRED · MODEL_DISABLED ·
 *   MODEL_UNKNOWN · MODEL_UNAVAILABLE · MODEL_CANNOT_SEE · MODEL_CANNOT_MAKE · ROUTE_CHANGE_KIND_INVALID ·
 *   ACCOUNT_NOT_FOUND · ACCOUNT_SIGNED_OUT · ACCOUNT_LIMITED
 */
export function checkRoutePreference({ taskClass, target = {}, catalog = null, taskClasses = {}, accounts = {}, workerDefaults = {}, brain = {} } = {}) {
  const key = str(taskClass, 40);
  const meta = taskClasses?.[key] || null;
  if (!meta || key === 'chat') {
    const known = Object.keys(taskClasses || {}).filter((id) => id !== 'chat');
    throw proposalError('ROUTE_CHANGE_CLASS_INVALID', key === 'chat'
      ? 'Chat has no saved route to change: it is answered by this conversation\'s own model.'
      : `Unknown task class "${key}". Use one of: ${known.join(', ')}.`, 400, { taskClasses: known });
  }
  const provider = str(target.provider, 40).toLowerCase();
  if (!ROUTE_PROVIDERS.includes(provider)) throw proposalError('ROUTE_CHANGE_PROVIDER_INVALID', `provider must be one of ${ROUTE_PROVIDERS.join(', ')}.`, 400);
  const label = routeChangeProviderLabel(provider);
  if (!catalog || !catalog.models) throw proposalError('CATALOG_UNAVAILABLE', 'The model catalog is unavailable right now, so the proposed route cannot be checked. Try again shortly.', 503, { retryable: true });
  let kind = PREFERENCE_KINDS.includes(target.kind) ? target.kind : 'dispatch';
  if (meta.dispatchOnly) kind = 'dispatch';
  // "Here" is this conversation's own provider; on another one it would be a worker whatever it says.
  if (kind === 'direct' && brain?.provider && provider !== brain.provider) kind = 'dispatch';
  const model = str(target.model, 200) || null;
  if (!model) throw proposalError('MODEL_REQUIRED', `Name the model to save for ${meta.label} (an id of agent_catalog, provider "${provider}").`, 400);
  // The provider's list of switched-off models cannot be read: none of its models can be told to be on.
  const unknownList = hiddenListUnknown(catalog, provider);
  if (unknownList) {
    const why = hiddenListUnknownError(label, unknownList);
    throw proposalError(why.code, why.message, why.status, { retryable: true, provider });
  }
  const hidden = hiddenModelId(catalog, provider, model);
  if (hidden) throw proposalError('MODEL_DISABLED', `${label} model "${hidden}" is switched off in the Assistant's Models list, so it cannot be a saved route. Propose a model that is on.`, 409, { provider, model: hidden });
  if (providerEmpty(catalog, provider) || providerAllHidden(catalog, provider)) {
    throw proposalError('MODEL_DISABLED', `No ${label} model is available: ${providerEmpty(catalog, provider) ? 'nothing is connected' : 'every one is switched off in the Models list'}. Propose another provider.`, 409, { provider });
  }
  const hit = findModel(catalog, provider, model);
  if (!hit || !hit.row) {
    const why = hit?.match === 'unverified' ? `${label}'s model list is unavailable right now, so "${model}" cannot be checked`
      : hit?.match === 'unlisted' ? `"${model}" is not in ${label}'s model list` : `${label} lists no model "${model}"`;
    throw proposalError('MODEL_UNKNOWN', `${why}. Propose a model agent_catalog lists for provider "${provider}".`, hit?.match === 'unverified' ? 503 : 400, { provider, model });
  }
  const row = hit.row;
  const name = row.label || row.id;
  if (row.status === 'unavailable') throw proposalError('MODEL_UNAVAILABLE', `${name} is not available right now. Propose another model.`, 409, { provider, model: row.id });
  if (meta.requires && !rowMakes(row, meta.requires)) {
    throw proposalError('MODEL_CANNOT_MAKE', `${name} can't generate ${MEDIUM_WORDS[meta.requires] || meta.requires}; ${meta.label} needs a model that does.`, 409, { provider, model: row.id, requires: meta.requires });
  }
  if (meta.vision === true && row.vision !== true) {
    throw proposalError('MODEL_CANNOT_SEE', `${name} ${row.vision === false ? "can't see images" : "isn't known to see images"}; ${meta.label} needs a model that can.`, 409, { provider, model: row.id });
  }
  if (SIGHT_CLASSES.has(key) && row.vision === false) {
    throw proposalError('MODEL_CANNOT_SEE', `${name} can't see images; ${meta.label} needs a model that can.`, 409, { provider, model: row.id });
  }
  const corrections = [];
  let effort = str(target.effort, 40) || null;
  if (effort) {
    const checked = normalizeEffort({ provider, model: row.id, effort, catalog });
    if (checked.corrected) corrections.push({ field: 'effort', from: checked.corrected.from, to: checked.corrected.to, reason: 'effort_unsupported' });
    effort = checked.effort || null;
  }
  const preference = { kind, provider, model: row.id, effort, label: name, by: 'assistant' };
  let account = null;
  const wanted = str(target.accountId ?? target.account_id, 64) || null;
  if (hasRouteAccounts(provider)) {
    if (wanted && !/^[a-z0-9-]{1,64}$/.test(wanted)) throw proposalError('ACCOUNT_NOT_FOUND', `"${wanted}" is not an account id. Use an id agent_catalog lists under accounts, or "auto".`, 400);
    const workerDefault = str(workerDefaults?.[provider], 64) || 'default';
    // The account the route would run under: the one it names, else the workers' default (Settings → Automations).
    // "auto" is chosen when a task is routed; "default" is the provider's own sign-in, which every host has.
    const pinned = wanted ? wanted !== 'auto' : true;
    const effective = wanted && wanted !== 'auto' ? wanted : wanted === 'auto' ? 'auto' : workerDefault;
    const rows = Object.hasOwn(accounts || {}, provider) && Array.isArray(accounts[provider]) ? accounts[provider] : null;
    if (!rows || (!rows.length && effective === 'default')) {
      // Nothing was read of this provider's accounts (no account service, or the read failed): a named account cannot
      // be checked, and is not saved unchecked. Retryable: the next read may answer.
      if (pinned && effective !== 'default') {
        throw proposalError('ACCOUNT_UNVERIFIED', `${label} account "${effective}"${wanted ? '' : ' (the workers\' default)'} cannot be checked right now: its accounts could not be read. Try again shortly.`, 503, { retryable: true, provider, accountId: effective });
      }
    } else {
      account = routeAccountUsage({ provider, accountId: wanted, accounts, workerDefault });
      const named = pinned ? rows.find((a) => a.id === effective) || null : null;
      if (pinned && !named) {
        throw proposalError('ACCOUNT_NOT_FOUND', wanted
          ? `${label} has no account "${wanted}". Use an id agent_catalog lists under accounts, or "auto".`
          : `The workers' default ${label} account "${effective}" no longer exists. Name an account agent_catalog lists under accounts, or "auto".`, wanted ? 400 : 409, { provider, accountId: effective });
      }
      if (named && named.signedIn === false) throw proposalError('ACCOUNT_SIGNED_OUT', `${label} account ${named.label || named.id}${wanted ? '' : ' (the workers\' default)'} is signed out. Propose an account that is signed in.`, 409, { provider, accountId: effective });
      if (wanted === 'auto' && account?.missing) throw proposalError('ACCOUNT_NOT_FOUND', `"auto" needs a signed-in ${label} subscription account, and there is none.`, 409, { provider });
      // Out of usage itself: nothing would be gained by saving it. (An account the route names is limited when it is;
      // "auto" and the workers' default are limited only when every subscription account is: the route falls back.)
      const own = wanted && wanted !== 'auto' ? named : null;
      const limited = own ? own.usage?.limited === true : account?.reason === 'accounts_all_limited' || account?.usage?.limited === true;
      if (limited) {
        const until = (own ? own.usage?.resetsAt : account?.usage?.resetsAt) || null;
        throw proposalError('ACCOUNT_LIMITED', `${label} ${own ? `account ${own.label || own.id} is` : 'has no account that is not'} out of usage${until ? ` until ${until}` : ''}. Propose a route that has usage left.`, 409, { provider, accountId: wanted || null, resetsAt: until });
      }
    }
    if (wanted) preference.accountId = wanted;
  }
  return { preference, corrections, row, account };
}

/** A saved route as the card and the brain read it. `pref` null: the row is not set. */
export function describeSavedRoute(pref, { catalog = null, accounts = {} } = {}) {
  if (!pref || typeof pref !== 'object' || !pref.provider) return null;
  let row = null;
  try { row = pref.model ? findModel(catalog, pref.provider, pref.model)?.row || null : defaultModelRow(catalog, pref.provider); } catch { row = null; }
  const account = pref.accountId && pref.accountId !== 'auto' ? arr(accounts?.[pref.provider]).find((a) => a.id === pref.accountId) || null : null;
  const view = {
    kind: pref.kind || 'dispatch', provider: pref.provider, providerLabel: routeChangeProviderLabel(pref.provider),
    model: pref.model || null, label: row?.label || pref.label || pref.model || null, effort: pref.effort || null,
    accountId: pref.accountId || null, accountLabel: pref.accountId === 'auto' ? 'auto' : account?.label || pref.accountId || null,
    context: row ? contextLabel(row) || null : null,
    // Switched off since it was saved (the Models list): the card says so.
    disabled: !!(pref.model && hiddenModelId(catalog, pref.provider, pref.model)),
  };
  view.text = savedRouteText(view);
  return view;
}

/**
 * The record of proposals: one JSON line per event of a proposal's life. `record(entry)` never throws.
 *   { at, id, event: 'proposed' | <an outcome>, taskClass, sessionId, proposedBy: { kind: 'assistant', sessionId, brain },
 *     from: <saved route or null>, to: <saved route>, reason, decidedBy?: 'user' | 'system', detail?, routingVersion? }
 * `recent(limit)` reads the newest lines back, newest first. `file` null: nothing is written (the lines reach `log`).
 */
export function createRouteChangeRecord({ file = null, now = Date.now, log = () => {}, maxBytes = ROUTE_CHANGE_RECORD_MAX_BYTES } = {}) {
  function record(entry = {}) {
    try {
      const line = { at: new Date(now()).toISOString(), ...entry };
      try { log('route-change', `${line.event || 'event'} ${line.id || ''} ${line.taskClass || ''}: ${savedRouteText(line.from)} → ${savedRouteText(line.to)}${line.detail ? ` (${line.detail})` : ''}`); } catch { /* nothing to say it to */ }
      if (!file) return line;
      const text = `${JSON.stringify(line)}\n`;
      mkdirSync(dirname(file), { recursive: true });
      try { if (statSync(file).size + text.length > maxBytes) renameSync(file, `${file}.1`); } catch { /* no record yet, or it could not be rotated */ }
      appendFileSync(file, text, 'utf8');
      return line;
    } catch (error) {
      try { log('route-change:record-unwritten', error?.message || String(error)); } catch { /* nothing to say it to */ }
      return null;
    }
  }
  function recent(limit = 100) {
    if (!file) return [];
    const max = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 100)));
    const out = [];
    for (const path of [file, `${file}.1`]) {
      if (out.length >= max) break;
      let raw = '';
      try { raw = readFileSync(path, 'utf8'); } catch { continue; }
      const lines = raw.split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0 && out.length < max; i -= 1) {
        try { out.push(JSON.parse(lines[i])); } catch { /* a line cut short by a stop */ }
      }
    }
    return out;
  }
  return { record, recent, file };
}

/**
 * The proposals of one server.
 *   configStore   lib/assistant-config.js (routing(), version(), patchRouting(), workers(), onChange())
 *   catalog       lib/assistant-catalog.js ({ full(), peek() })
 *   taskClasses   the router's TASK_CLASS_META
 *   accounts      () → { 'claude-code': [rows with usage], codex: [...] } read now (account-usage.js list())
 *   refreshAccounts  async () → void: read the quotas again before a check (optional)
 *   getSession    (id) → { brain, remote, channel } | null (the runtime's routerSession)
 *   sinks         { sendCard(sessionId, packet), cancelCard(sessionId, requestId, reason), resolved(sessionId, requestId, outcome),
 *                   mailbox(sessionId, item), statusLine(sessionId, text) }
 *   save          async ({ taskClass, preference, expectedVersion }) → { version, preference, corrections }: the routes
 *                 editor's save for one row (lib/assistant-api.js saveRoutePreference); throws what that save throws
 *   record        createRouteChangeRecord()
 *   stateFile     where the open cards are kept across a restart (null: in memory only). The cards in it are taken back
 *                 by restore(), which the server calls once its sessions are loaded.
 * `save` gets `beforeCommit`: a function the saver calls synchronously right before it writes the routing file; it
 * throws when the card may no longer be applied (lib/assistant-routing-save.js).
 * What every window hears is the save itself (`assistant:routing-changed`, sent by `save`): the routes editor and the
 * panels refresh on it. The card and its outcome travel on the proposing session's own sockets.
 */
export function createRouteChangeProposals({
  configStore, catalog, taskClasses = {}, accounts = () => ({}), refreshAccounts = null, getSession = () => null,
  sinks = {}, save = null, record = createRouteChangeRecord(), now = Date.now,
  randomId = () => randomBytes(16).toString('hex'), log = () => {}, stateFile = null,
} = {}) {
  if (!configStore) throw new Error('createRouteChangeProposals requires configStore');
  if (!catalog) throw new Error('createRouteChangeProposals requires catalog');
  const open = new Map(); // id → proposal
  const call = (name, ...args) => { try { return sinks[name]?.(...args); } catch (error) { log('route-change:sink-error', `${name}: ${error?.message || error}`); return undefined; } };

  // ── one thing at a time, per card and per class ──
  /** Run `task` after everything already queued on the card (approve, "not now", replace, cancel). */
  function serial(proposal, task) {
    const run = (proposal.queue || Promise.resolve()).then(task, task);
    proposal.queue = run.then(() => {}, () => {});
    return run;
  }
  const classQueues = new Map();
  /** Run `task` after every proposal of the class that is being made (two proposals for a class never interleave). */
  function serialClass(key, task) {
    const run = (classQueues.get(key) || Promise.resolve()).then(task, task);
    const tail = run.then(() => {}, () => {});
    classQueues.set(key, tail);
    tail.then(() => { if (classQueues.get(key) === tail) classQueues.delete(key); });
    return run;
  }

  // ── the open cards, across a restart ──
  const PERSISTED = ['id', 'requestId', 'sessionId', 'brain', 'taskClass', 'taskClassLabel', 'saved', 'preference', 'current', 'proposed', 'reason', 'corrections', 'usage', 'routingVersion', 'createdAt'];
  /** The cards a previous run left open, until restore() has decided each (kept in the file meanwhile). */
  let unrestored = readState();
  function readState() {
    if (!stateFile) return [];
    let raw;
    try { raw = readFileSync(stateFile, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') log('route-change:state-unreadable', error?.message || String(error)); return []; }
    try {
      const doc = JSON.parse(raw);
      const items = Array.isArray(doc?.proposals) ? doc.proposals : null;
      if (!items) throw new Error('no proposals list');
      return items.filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.sessionId === 'string' && typeof p.taskClass === 'string');
    } catch (error) {
      // Kept aside, never deleted: a card in it is lost to this run, but nothing is overwritten by a guess.
      try { renameSync(stateFile, `${stateFile}.corrupt-${now()}`); } catch { /* left where it is */ }
      log('route-change:state-unreadable', `${stateFile}: ${error?.message || error}`);
      return [];
    }
  }
  function persist() {
    if (!stateFile) return;
    try {
      const rows = [...unrestored, ...[...open.values()].filter((p) => p.status === 'pending').map((p) => Object.fromEntries(PERSISTED.map((k) => [k, p[k] ?? null])))];
      if (!rows.length) { try { unlinkSync(stateFile); } catch { /* none */ } return; }
      mkdirSync(dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.${now()}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ version: ROUTE_CHANGE_STATE_VERSION, proposals: rows }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, stateFile);
    } catch (error) { log('route-change:state-unwritten', error?.message || String(error)); }
  }

  async function catalogValue() {
    try { return await catalog.full(); } catch { return catalog.peek?.() || null; }
  }
  function liveAccounts() { try { return accounts() || {}; } catch { return {}; } }
  function workerDefaults() {
    let workers = {};
    try { workers = configStore.workers?.() || {}; } catch { workers = {}; }
    return { 'claude-code': workers.claudeAccount || 'default', codex: workers.codexAccount || 'default' };
  }
  function savedPreference(taskClass) {
    try { return configStore.routing()?.preferences?.[taskClass] || null; } catch { return null; }
  }
  function routingVersion() { try { return Number(configStore.version()) || 0; } catch { return 0; } }

  function publicView(p) {
    return {
      proposalId: p.id, requestId: p.requestId, status: p.status, sessionId: p.sessionId, taskClass: p.taskClass, taskClassLabel: p.taskClassLabel,
      current: p.current, proposed: p.proposed, reason: p.reason, usage: p.usage, corrections: p.corrections,
      createdAt: new Date(p.createdAt).toISOString(), ...(p.outcome ? { outcome: p.outcome, decidedAt: new Date(p.decidedAt).toISOString() } : {}),
    };
  }
  function packetOf(p) {
    return {
      type: 'control_request', request_id: p.requestId,
      request: {
        subtype: ROUTE_CHANGE_SUBTYPE, kind: ROUTE_CHANGE_SUBTYPE, provider: 'synabun', proposalId: p.id, sessionId: p.sessionId,
        taskClass: p.taskClass, taskClassLabel: p.taskClassLabel, current: p.current, proposed: p.proposed, reason: p.reason,
        // The proposed route's account and what is known of its usage: null when nothing is known (no guess is shown).
        usage: p.usage, corrections: p.corrections,
        // The HTTP answer path is for the owner's page. WhatsApp uses an in-process capability.
        answerPath: `/api/assistant/route-changes/${encodeURIComponent(p.id)}/answer`,
        createdAt: new Date(p.createdAt).toISOString(),
      },
    };
  }
  function entryOf(p, event, extra = {}) {
    return {
      id: p.id, event, taskClass: p.taskClass, sessionId: p.sessionId,
      proposedBy: { kind: 'assistant', sessionId: p.sessionId, brain: p.brain || null },
      from: p.current, to: p.proposed, reason: p.reason, routingVersion: p.routingVersion, ...extra,
    };
  }
  /** What the proposing brain is told (formatMailbox draws it), and what to do next. */
  function mailboxItem(p, outcome, text) {
    return { kind: ROUTE_CHANGE_MAILBOX_KIND, outcome, proposal: publicView({ ...p, outcome, decidedAt: p.decidedAt || now() }), text };
  }
  function close(p, outcome, { decidedBy = 'system', origin = null, detail = null, mailbox = null, line = null, cancelReason = null } = {}) {
    if (p.status !== 'pending') return;
    p.status = outcome;
    p.outcome = outcome;
    p.decidedAt = now();
    open.delete(p.id);
    persist();
    try { record.record(entryOf(p, outcome, { decidedBy, ...(origin ? { origin } : {}), ...(detail ? { detail } : {}) })); } catch { /* the record is a help */ }
    // The card: answered by the user (every window locks it with the outcome), or closed under it.
    if (cancelReason) call('cancelCard', p.sessionId, p.requestId, cancelReason);
    else call('resolved', p.sessionId, p.requestId, outcome, origin || 'ui');
    if (line) call('statusLine', p.sessionId, line);
    if (mailbox) call('mailbox', p.sessionId, mailboxItem(p, outcome, mailbox));
  }

  /**
   * The Assistant proposes. → { ok: true, status: 'pending', proposal, next } once the card is out; throws a
   * proposalError (the caller answers it as it is) when the proposal is refused.
   */
  async function propose({ sessionId, body = {} } = {}) {
    const session = sessionId ? getSession(String(sessionId)) : null;
    if (!session) throw proposalError('SESSION_NOT_FOUND', `Unknown assistant session ${sessionId}`, 404);
    const taskClass = str(body.task_class ?? body.taskClass, 40).toLowerCase();
    const reason = str(body.reason, ROUTE_CHANGE_REASON_MAX);
    const target = {
      kind: body.kind, provider: body.provider, model: body.model, effort: body.effort,
      accountId: body.account_id ?? body.accountId ?? null,
    };
    const refuse = (error) => {
      try { record.record({ id: null, event: 'refused', taskClass, sessionId: String(sessionId), proposedBy: { kind: 'assistant', sessionId: String(sessionId), brain: session.brain || null }, from: null, to: { provider: str(target.provider, 40) || null, model: str(target.model, 200) || null, effort: str(target.effort, 40) || null, accountId: str(target.accountId, 64) || null }, reason, decidedBy: 'system', detail: `${error.code}: ${error.message}`.slice(0, 300) }); } catch { /* the record is a help */ }
      return error;
    };
    if (!reason) throw refuse(proposalError('REASON_REQUIRED', 'Say why in one line (reason), for example "Codex is limited until 06:01". The user reads it on the card.', 400));
    // Two proposals for one class never interleave, and neither runs beside an answer of that class's open card.
    return serialClass(taskClass || '-', () => proposeNow({ sessionId, session, taskClass, reason, target, refuse }));
  }
  async function proposeNow({ sessionId, session, taskClass, reason, target, refuse }) {
    if (refreshAccounts) { try { await refreshAccounts(); } catch { /* checked on the quotas as last read */ } }
    const cat = await catalogValue();
    const accountRows = liveAccounts();
    let checked;
    try {
      checked = checkRoutePreference({ taskClass, target, catalog: cat, taskClasses, accounts: accountRows, workerDefaults: workerDefaults(), brain: session.brain || {} });
    } catch (error) { throw refuse(error); }
    // An answer of this class's open card that is under way (an approval being saved) ends first: what is saved then
    // is what this proposal is compared with and made against.
    const sameClass = () => [...open.values()].filter((other) => other.taskClass === taskClass);
    await Promise.all(sameClass().map((other) => other.queue || null));
    const saved = savedPreference(taskClass);
    if (sameSavedRoute(saved, checked.preference)) {
      throw refuse(proposalError('ROUTE_CHANGE_SAME', `That is the ${taskClasses[taskClass].label} route that is saved already. Nothing to change.`, 409));
    }
    // One open proposal per class: the newer one takes its place (on the card's own queue: after an answer of it).
    for (const other of sameClass()) {
      await serial(other, () => close(other, 'replaced', { detail: 'a newer proposal for the same task class', cancelReason: 'superseded',
        mailbox: other.sessionId === String(sessionId) ? null : `Your proposal to change the saved ${other.taskClassLabel} route was replaced by a newer proposal for the same class. Nothing was changed by yours.` }));
    }
    // An approval that landed meanwhile changed the row: the proposal is made against the row as it is now.
    const savedNow = savedPreference(taskClass);
    if (!sameSavedRoute(savedNow, saved) && sameSavedRoute(savedNow, checked.preference)) {
      throw refuse(proposalError('ROUTE_CHANGE_SAME', `That is the ${taskClasses[taskClass].label} route that is saved already. Nothing to change.`, 409));
    }
    return makeProposal({ sessionId, session, taskClass, reason, checked, saved: savedNow, cat, accountRows });
  }
  function makeProposal({ sessionId, session, taskClass, reason, checked, saved, cat, accountRows }) {
    const id = `rchg-${randomId()}`;
    const proposed = describeSavedRoute(checked.preference, { catalog: cat, accounts: accountRows });
    const account = checked.account;
    const proposal = {
      id, requestId: id, status: 'pending', sessionId: String(sessionId), brain: session.brain ? { provider: session.brain.provider || null, model: session.brain.model || null } : null,
      taskClass, taskClassLabel: taskClasses[taskClass].label,
      saved: saved ? { ...saved } : null, preference: checked.preference,
      current: describeSavedRoute(saved, { catalog: cat, accounts: accountRows }), proposed,
      reason, corrections: checked.corrections,
      usage: account ? { accountId: account.id, accountLabel: account.label, remainingPercent: account.usage?.remainingPercent ?? null, limited: account.usage?.limited ?? null, resetsAt: account.usage?.resetsAt || null } : null,
      routingVersion: routingVersion(), createdAt: now(),
    };
    open.set(id, proposal);
    persist();
    try { record.record(entryOf(proposal, 'proposed')); } catch { /* the record is a help */ }
    call('sendCard', proposal.sessionId, packetOf(proposal));
    return {
      ok: true, status: 'pending', proposal: publicView(proposal),
      next: `The user sees a card: change the saved ${proposal.taskClassLabel} route from ${savedRouteText(proposal.current)} to ${savedRouteText(proposed)}. Only they can approve it. End your turn now with one short line saying what you proposed and why. Their answer arrives as a [SynaBun Mailbox] ${ROUTE_CHANGE_MAILBOX_KIND} event: on "approved" route the waiting task again with agent_route and carry on; on "declined" do not propose it again unless they ask. Do not start the task before it.`,
    };
  }

  function openProposal(id) {
    const proposal = open.get(String(id || ''));
    if (!proposal || proposal.status !== 'pending') throw proposalError('ROUTE_CHANGE_NOT_OPEN', 'That route-change card is no longer open: it was answered, replaced or overtaken by a newer choice. Nothing was changed.', 409);
    return proposal;
  }

  /**
   * The user's answer. `decision`: 'approve' | 'later'. The caller has verified the owner on this surface.
   * `decidedBy` records the actor and `origin` the surface. → { ok, status, proposal, routing? } ; throws when the card is not
   * open, was overtaken, or the save is refused (the card then says why and stays as it was, or is closed).
   */
  async function answer(id, { decision } = {}, { decidedBy = 'user', origin = 'ui' } = {}) {
    const proposal = openProposal(id);
    // On the card's queue: a "not now" pressed while an approval is being saved waits for it, and then finds the card
    // closed (ROUTE_CHANGE_NOT_OPEN) rather than declaring "declined" over a route that was saved.
    return serial(proposal, () => answerNow(id, { decision }, { decidedBy, origin }));
  }
  /** Why the card may not be applied now (asked right before the routing file is written), or null. */
  function commitRefusal(p) {
    if (p.cancelRequested) return { outcome: 'cancelled', reason: p.cancelRequested };
    if (open.get(p.id) !== p || p.status !== 'pending') return { outcome: null, reason: 'closed' };
    let session = null;
    try { session = getSession(p.sessionId); } catch { session = null; }
    if (!session || session.closing) return { outcome: 'cancelled', reason: 'session_closed' };
    return null;
  }
  function assertStillOpen(p) {
    const refusal = commitRefusal(p);
    if (!refusal) return;
    const error = proposalError('ROUTE_CHANGE_NOT_OPEN', 'That route-change card was closed while it was being saved (its conversation ended, or it was replaced). Nothing was changed.', 409, { closed: true });
    error.commitRefused = refusal;
    throw error;
  }
  function overtaken(proposal, detail, origin) {
    const label = proposal.taskClassLabel;
    const nowSaved = describeSavedRoute(savedPreference(proposal.taskClass), { catalog: catalog.peek?.() || null, accounts: liveAccounts() });
    close(proposal, 'overtaken', { detail, origin, cancelReason: 'superseded',
      line: `Route change not applied: the saved ${label} route was changed meanwhile (it is ${savedRouteText(nowSaved)} now).`,
      mailbox: `Your proposal was overtaken: the saved ${label} route was changed after you proposed (it is ${savedRouteText(nowSaved)} now), so nothing was changed by the card. Route the waiting task again with agent_route; propose again only if the route that is saved now cannot run either.` });
    return proposalError('ROUTE_CHANGE_OVERTAKEN', `The saved ${label} route was changed after this card was made, so the card was closed and nothing was overwritten.`, 409, { proposal: publicView(proposal) });
  }
  async function answerNow(id, { decision }, { decidedBy, origin }) {
    const proposal = openProposal(id);
    const want = String(decision || '').toLowerCase();
    const label = proposal.taskClassLabel;
    if (want === 'later' || want === 'decline' || want === 'not_now') {
      close(proposal, 'declined', { decidedBy, origin,
        line: `Route change not applied: the saved ${label} route stays ${savedRouteText(proposal.current)}.`,
        mailbox: `The user answered "not now": the saved ${label} route was NOT changed (it stays ${savedRouteText(proposal.current)}). Do not propose this change again unless they ask. Tell them in one line what cannot run meanwhile and why, or offer to wait for the limit to reset.` });
      return { ok: true, status: 'declined', proposal: publicView(proposal) };
    }
    if (want !== 'approve') throw proposalError('ROUTE_CHANGE_ANSWER_INVALID', 'Answer with decision "approve" or "later".', 400);
    let saved;
    for (let attempt = 1; ; attempt += 1) {
      // The row and the version it is saved at, read together and before anything is awaited: whatever changes during
      // the checks below moves the version, and the save is refused on it (VERSION_CONFLICT), never applied over it.
      const expectedVersion = routingVersion();
      // Overtaken: the row is no longer the one this card was made against.
      if (!sameSavedRoute(savedPreference(proposal.taskClass), proposal.saved)) throw overtaken(proposal, 'the saved route was changed after the proposal was made', origin);
      proposal.applying = true;
      try {
        // Checked again as it is now: the model may have been switched off, or its account run out, since the card was made.
        const cat = await catalogValue();
        assertStillOpen(proposal);
        const checked = checkRoutePreference({
          taskClass: proposal.taskClass, target: proposal.preference, catalog: cat, taskClasses,
          accounts: liveAccounts(), workerDefaults: workerDefaults(), brain: getSession(proposal.sessionId)?.brain || proposal.brain || {},
        });
        const preference = { ...checked.preference, at: new Date(now()).toISOString() };
        if (typeof save !== 'function') throw proposalError('CONFIG_UNAVAILABLE', 'Routing settings are read-only on this server.', 503);
        saved = await save({ taskClass: proposal.taskClass, preference, expectedVersion, beforeCommit: () => assertStillOpen(proposal) });
        proposal.applying = false;
        break;
      } catch (error) {
        proposal.applying = false;
        if (error?.commitRefused) {
          // Closed under the save (its conversation ended, it was cancelled): nothing was written.
          const { outcome, reason } = error.commitRefused;
          if (outcome && proposal.status === 'pending') close(proposal, outcome, { origin, detail: `${reason} (while the approval was being saved; nothing was changed)`, cancelReason: reason });
          throw error;
        }
        if (error?.code === 'VERSION_CONFLICT') {
          // The row itself changed under the approval: the newer choice stands.
          if (!sameSavedRoute(savedPreference(proposal.taskClass), proposal.saved)) throw overtaken(proposal, 'the saved route was changed while the approval was being saved', origin);
          // Another row (or a setting) was saved meanwhile: the same approval, on the version that is saved now.
          if (attempt < ROUTE_CHANGE_RETRIES) continue;
          throw proposalError('ROUTE_CHANGE_BUSY', 'The routing settings kept being saved by something else. Nothing was changed; approve again.', 409, { retryable: true });
        }
        const why = String(error?.message || error).slice(0, 300);
        // A check that may pass on the next look (the catalog, a models list or an account read that failed): the card
        // stays open and says so; the user approves again.
        if (error?.retryable === true && Number(error?.status) === 503) {
          throw proposalError(error.code || 'ROUTE_CHANGE_RETRY', `${why} The card stays open: approve again shortly.`, 503, { retryable: true, proposal: publicView(proposal) });
        }
        close(proposal, 'failed', { decidedBy, origin, detail: `${error?.code || 'error'}: ${why}`, cancelReason: 'failed',
          line: `Route change not applied: ${why}`,
          mailbox: `The user approved, but the change could not be saved: ${why} The saved ${label} route is unchanged (${savedRouteText(proposal.current)}). Propose a route that passes the check, or tell the user.` });
        throw proposalError(error?.code || 'ROUTE_CHANGE_FAILED', why, Number(error?.status) || 409, { proposal: publicView(proposal), closed: true });
      }
    }
    // Its own save is not an overtaking (the config store's change listener runs inside it).
    proposal.saved = saved?.preference || proposal.preference;
    close(proposal, 'approved', { decidedBy, origin,
      line: `Saved route changed: ${label} is now ${savedRouteText(proposal.proposed)} (it was ${savedRouteText(proposal.current)}). It stays until you change it in Model routes.`,
      mailbox: `The user approved: the saved ${label} route is now ${savedRouteText(proposal.proposed)} (it was ${savedRouteText(proposal.current)}). Route the waiting ${label} task again with agent_route now and carry on; the new route applies. It stays saved until the user changes it: nothing switches it back when a limit resets.` });
    return { ok: true, status: 'approved', proposal: publicView(proposal), version: saved?.version ?? routingVersion(), corrections: saved?.corrections || [] };
  }

  /** The routing file changed (any writer): an open proposal whose row is no longer the one it was made against is closed. */
  function onRoutingChanged() {
    for (const proposal of [...open.values()]) {
      if (proposal.status !== 'pending' || proposal.applying) continue;
      if (sameSavedRoute(savedPreference(proposal.taskClass), proposal.saved)) continue;
      const nowSaved = describeSavedRoute(savedPreference(proposal.taskClass), { catalog: catalog.peek?.() || null, accounts: liveAccounts() });
      close(proposal, 'overtaken', { detail: 'the saved route was changed while the card was open', cancelReason: 'superseded',
        mailbox: `Your proposal was overtaken: the user changed the saved ${proposal.taskClassLabel} route themselves (it is ${savedRouteText(nowSaved)} now), so the card was closed. Route the waiting task again with agent_route.` });
    }
  }
  let unsubscribe = null;
  try { unsubscribe = configStore.onChange?.(() => onRoutingChanged()) || null; } catch { unsubscribe = null; }

  function cancelForSession(sessionId, reason = 'session_closed') {
    for (const proposal of [...open.values()]) {
      if (proposal.sessionId !== String(sessionId)) continue;
      if (!proposal.applying) { close(proposal, 'cancelled', { detail: reason, cancelReason: reason }); continue; }
      // An approval is being saved: it is told before it writes (beforeCommit) and writes nothing; had it written
      // already, the card is approved and this closes nothing.
      proposal.cancelRequested = reason;
      serial(proposal, () => close(proposal, 'cancelled', { detail: reason, cancelReason: reason }));
    }
  }

  /**
   * After a restart, once the sessions are loaded: every card the previous run left open is taken back when its
   * conversation is still open and its row is still the one it was made against; otherwise it is closed for good
   * (`overtaken` when the row changed, `cancelled` when the conversation is gone or the class takes no saved route any
   * more), written to the record, and told to the proposing brain when its conversation is still open.
   * → { restored: [ids], closed: [{ id, outcome, why }] }
   */
  function restore() {
    const items = unrestored;
    unrestored = [];
    const out = { restored: [], closed: [] };
    for (const item of items) {
      if (open.has(item.id)) continue;
      const proposal = { ...item, requestId: item.requestId || item.id, status: 'pending', createdAt: Number(item.createdAt) || now(), restored: true };
      let session = null;
      try { session = getSession(proposal.sessionId); } catch { session = null; }
      const live = !!session && !session.closing;
      const meta = taskClasses?.[proposal.taskClass];
      const label = proposal.taskClassLabel || meta?.label || proposal.taskClass;
      let outcome = null;
      let why = null;
      if (!meta || proposal.taskClass === 'chat') { outcome = 'cancelled'; why = 'its task class takes no saved route any more'; }
      else if (!live) { outcome = 'cancelled'; why = 'its conversation was closed'; }
      else if (!sameSavedRoute(savedPreference(proposal.taskClass), proposal.saved)) { outcome = 'overtaken'; why = 'the saved route was changed while SynaBun was stopped'; }
      open.set(proposal.id, proposal);
      if (!outcome) { out.restored.push(proposal.id); continue; }
      const nowSaved = describeSavedRoute(savedPreference(proposal.taskClass), { catalog: catalog.peek?.() || null, accounts: liveAccounts() });
      close(proposal, outcome, { detail: `after a restart: ${why}`, cancelReason: outcome === 'overtaken' ? 'superseded' : 'server_restarted',
        mailbox: live ? (outcome === 'overtaken'
          ? `Your proposal was overtaken: the saved ${label} route was changed while SynaBun was stopped (it is ${savedRouteText(nowSaved)} now), so the card was closed and nothing was changed by it. Route the waiting task again with agent_route.`
          : `Your proposal to change the saved ${label} route was closed when SynaBun restarted (${why}). Nothing was changed by it.`) : null });
      out.closed.push({ id: proposal.id, outcome, why });
    }
    persist();
    if (items.length) log('route-change:restored', `${out.restored.length} open card(s) taken back, ${out.closed.length} closed after the restart`);
    return out;
  }
  function pendingCards(sessionId) { return [...open.values()].filter((p) => p.sessionId === String(sessionId) && p.status === 'pending').map(packetOf); }
  function owns(requestId, sessionId = null) {
    const proposal = open.get(String(requestId || ''));
    return !!proposal && (sessionId === null || proposal.sessionId === String(sessionId));
  }
  function get(id) { const proposal = open.get(String(id || '')); return proposal ? publicView(proposal) : null; }
  function list({ sessionId = null } = {}) { return [...open.values()].filter((p) => !sessionId || p.sessionId === String(sessionId)).map(publicView); }
  /** Stop listening and forget the cards in memory; the state file keeps the open ones for the next start. */
  function shutdown() { if (typeof unsubscribe === 'function') { try { unsubscribe(); } catch { /* gone */ } } open.clear(); }

  return { propose, answer, get, list, pendingCards, owns, cancelForSession, onRoutingChanged, restore, shutdown, record };
}

// ── what the router tells the brain when a route's accounts are all out of usage ──

const TIER_RANK = { small: 0, medium: 1, large: 2 };

/**
 * The models that could take `taskClass` instead of a route on `limited.provider`: switched on, available, able to do
 * the class, on another provider whose account (when it has accounts) has usage left. Nearest in size to the model
 * that is limited first, at most `perProvider` a provider and `max` in all. Pure.
 * → [{ provider, model, label, tier, accountId, accountLabel, usage: { remainingPercent, resetsAt } | null }]
 */
export function routeChangeAlternatives({ taskClass, limited = {}, catalog = null, taskClasses = {}, accounts = {}, workerDefaults = {}, max = 5, perProvider = 2 } = {}) {
  const meta = taskClasses?.[taskClass] || null;
  if (!meta || !catalog?.models) return [];
  let wantTier = 1;
  try {
    const row = limited.model ? findModel(catalog, limited.provider, limited.model)?.row : defaultModelRow(catalog, limited.provider);
    if (row?.tier in TIER_RANK) wantTier = TIER_RANK[row.tier];
  } catch { /* the middle size */ }
  const price = (row) => { const n = Number(row?.price?.output); return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY; };
  const out = [];
  for (const provider of CATALOG_PROVIDERS) {
    if (provider === limited.provider || !ROUTE_PROVIDERS.includes(provider)) continue;
    let account = null;
    if (hasRouteAccounts(provider) && Object.hasOwn(accounts || {}, provider)) {
      account = routeAccountUsage({ provider, accountId: 'auto', accounts, workerDefault: workerDefaults?.[provider] || 'default' });
      // No subscription with usage left: an API-key account still runs (its usage is not a quota SynaBun reads).
      if (!account || account.missing || account.reason === 'accounts_all_limited' || account.usage?.limited === true) {
        const key = arr(accounts[provider]).find((a) => a.signedIn !== false && a.mode !== 'subscription');
        if (!key) continue;
        account = { id: key.id, label: key.label || key.id, usage: null };
      }
    }
    const rows = arr(catalog.models[provider])
      .filter((row) => row?.id && !hiddenModelId(catalog, provider, row.id) && row.status !== 'unavailable')
      .filter((row) => (!meta.requires || rowMakes(row, meta.requires)) && (meta.vision !== true || row.vision === true) && (!SIGHT_CLASSES.has(taskClass) || row.vision !== false))
      .sort((a, b) => Math.abs((TIER_RANK[a.tier] ?? 1) - wantTier) - Math.abs((TIER_RANK[b.tier] ?? 1) - wantTier) || price(a) - price(b));
    for (const row of rows.slice(0, perProvider)) {
      out.push({
        provider, model: row.id, label: row.label || row.id, tier: row.tier || null,
        accountId: account?.id || null, accountLabel: account?.label || null,
        usage: account?.usage ? { remainingPercent: account.usage.remainingPercent ?? null, resetsAt: account.usage.resetsAt || null } : null,
      });
    }
  }
  return out.slice(0, max);
}

/**
 * What a route result says when the route's provider has no account with usage left (the router's account pick
 * answered `accounts_all_limited`: it fell back within the provider already and chose the soonest reset). Pure.
 * `saved`: the target came from the user's saved route for the class (then a route change is what to propose);
 * otherwise the brain picked the provider itself and simply routes again on another one.
 * → null (the accounts are fine) or { canPropose, taskClass, taskClassLabel, limited: { provider, model, resetsAt },
 *      alternatives, text }
 */
export function routeChangeAdvice({ target = null, taskClass = null, saved = false, catalog = null, taskClasses = {}, accounts = {}, workerDefaults = {} } = {}) {
  if (!target?.provider || !taskClass || taskClass === 'chat' || !taskClasses?.[taskClass]) return null;
  const correction = target.accountCorrection || null;
  if (correction?.reason !== 'accounts_all_limited') return null;
  const label = taskClasses[taskClass].label;
  const resetsAt = correction.usage?.resetsAt || target.account?.usage?.resetsAt || null;
  const limited = { provider: target.provider, model: target.model || null, accountId: target.accountId || null, resetsAt };
  const alternatives = routeChangeAlternatives({ taskClass, limited, catalog, taskClasses, accounts, workerDefaults });
  const names = alternatives.map((a) => `${a.provider}/${a.model}${a.usage?.remainingPercent != null ? ` (${a.accountLabel ? `account ${a.accountLabel}, ` : ''}${Math.round(a.usage.remainingPercent)}% left)` : a.accountLabel ? ` (account ${a.accountLabel}, usage unknown)` : ''}`);
  const where = `${routeChangeProviderLabel(target.provider)}${target.model ? ` / ${target.model}` : ''}`;
  const until = resetsAt ? ` (soonest reset ${resetsAt})` : '';
  const lead = `Every ${routeChangeProviderLabel(target.provider)} account is out of usage${until}, so ${saved ? `the saved ${label} route (${where})` : where} cannot run this now.`;
  const text = !alternatives.length
    ? `${lead} No other model that is switched on can do ${label} work with usage left: tell the user that in one line, with the reset time. The route still stands on the account that resets soonest, and a run on it may stop on the limit.`
    : saved
      ? `${lead} Do not tell the user to edit Model routes by hand: propose the change. Call agent_models action "propose_route" with task_class "${taskClass}", one of the alternatives below and a one-line reason; the user approves it on a card and you carry on with the task on the new route. Do not dispatch on the limited route meanwhile. Alternatives that are switched on and can do this class: ${names.join('; ')}.`
      : `${lead} Route this task again with agent_route on another provider. Alternatives that are switched on and can do this class: ${names.join('; ')}.`;
  // `instead`: this text is what to do next (the route's own "dispatch now" would run into the limit).
  return { canPropose: saved && alternatives.length > 0, instead: alternatives.length > 0, taskClass, taskClassLabel: label, limited, alternatives, text };
}
