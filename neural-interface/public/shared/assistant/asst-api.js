// ═══════════════════════════════════════════
// SynaBun Assistant — REST client (/api/assistant/*)
// ═══════════════════════════════════════════
// Mirrors api.js's jsonFetch: 403s raise `synabun:forbidden` so the guest
// toast fires, every other failure throws an Error with the server message.

import { acceptOpencodeVisibility } from '../ocp-hidden-models.js';

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    let code = null;
    let field = null;
    let retryable = false;
    try {
      const body = await res.json();
      errMsg = body.error || body.message || errMsg;
      code = body.code || body.reason || null;
      field = body.field || null;
      retryable = body.retryable === true;
    } catch { /* non-JSON body */ }
    const err = new Error(errMsg);
    err.status = res.status;
    err.code = code;
    if (field) err.field = field;
    if (retryable) err.retryable = true;
    if (res.status === 403) {
      err.forbidden = true;
      window.dispatchEvent(new CustomEvent('synabun:forbidden', { detail: errMsg }));
    }
    throw err;
  }
  if (res.status === 204) return {};
  return res.json();
}

function jsonBody(data, method = 'POST') {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data ?? {}),
  };
}

const enc = encodeURIComponent;

// ── A shell command's output (OpenCode brain) ─

/**
 * One page of what a command of this conversation printed. Never throws and raises no guest toast: a page that
 * cannot be read is the terminal block's to say. → { status, data: { output, cursor, size, from } } or { ok: false, status, error }.
 */
export async function readAssistantShellOutput(sessionId, { shellId, cursor, tail, limit } = {}) {
  const query = new URLSearchParams();
  if (Number.isSafeInteger(cursor) && cursor >= 0) query.set('cursor', String(cursor));
  if (Number.isSafeInteger(tail) && tail > 0) query.set('tail', String(tail));
  if (Number.isSafeInteger(limit) && limit > 0) query.set('limit', String(limit));
  const search = query.toString();
  let res;
  try {
    res = await fetch(`/api/assistant/sessions/${enc(sessionId)}/shells/${enc(shellId)}/output${search ? `?${search}` : ''}`, { credentials: 'same-origin' });
  } catch (error) {
    return { ok: false, error: error?.message || 'The output could not be read.' };
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !body?.ok) return { ok: false, status: res.status, error: body?.error || `HTTP ${res.status}` };
  const { ok: _ok, ...data } = body;
  return { status: res.status, data };
}

// ── Background tasks of a Claude brain (the Background tasks view) ─

/** The brain's background shells and watches, rebuilt from its transcript, and its live set. Never throws: null. */
export async function listAssistantBackgroundTasks(sessionId) {
  try {
    const res = await fetch(`/api/assistant/sessions/${enc(sessionId)}/background-tasks`, { credentials: 'same-origin' });
    const body = await res.json().catch(() => null);
    // A server from before this view has no such route (its 404 names no code): its output waits for a restart.
    if (res.status === 404 && !body?.code) return { unsupported: true };
    return res.ok && body?.ok ? body : null;
  } catch { return null; }
}

/** One page of what a background task printed. → { status, data } or { ok: false, status, error }; never throws. */
export async function readAssistantBackgroundOutput(sessionId, { taskId, cursor, tail, limit } = {}) {
  const query = new URLSearchParams();
  if (Number.isSafeInteger(cursor) && cursor >= 0) query.set('cursor', String(cursor));
  if (Number.isSafeInteger(tail) && tail > 0) query.set('tail', String(tail));
  if (Number.isSafeInteger(limit) && limit > 0) query.set('limit', String(limit));
  const search = query.toString();
  let res;
  try {
    res = await fetch(`/api/assistant/sessions/${enc(sessionId)}/background-tasks/${enc(taskId)}/output${search ? `?${search}` : ''}`, { credentials: 'same-origin' });
  } catch (error) {
    return { ok: false, error: error?.message || 'The output could not be read.' };
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !body?.ok) return { ok: false, status: res.status, error: body?.error || `HTTP ${res.status}` };
  const { ok: _ok, ...data } = body;
  return { status: res.status, data };
}

/** The owner's Stop of one background task (the SDK's stopTask). → { ok, error }; never throws. */
export async function stopAssistantBackgroundTask(sessionId, taskId) {
  try {
    const res = await fetch(`/api/assistant/sessions/${enc(sessionId)}/background-tasks/${enc(taskId)}/stop`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-SynaBun-UI': '1' }, body: '{}' });
    const body = await res.json().catch(() => null);
    return res.ok && body?.ok ? { ok: true } : { ok: false, error: body?.error || `HTTP ${res.status}` };
  } catch (error) { return { ok: false, error: error?.message || String(error) }; }
}

// ── Catalog ──────────────────────────────────

/** How long a menu waits for the catalog (its build asks every provider) before it falls back to the providers' own lists. */
export const CATALOG_TIMEOUT_MS = 30_000;

export async function fetchAssistantCatalog({ force = false, timeoutMs = CATALOG_TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  try { return await jsonFetch(`/api/assistant/catalog${force ? '?refresh=1' : ''}`, { signal: ctrl.signal }); }
  finally { clearTimeout(timer); }
}

// ── Hidden models (Assistant → Models) ───────

/** → { ok, providers: { 'claude-code': [], codex: [], opencode: [], antigravity: [] } } */
export function getHiddenModelLists() {
  return jsonFetch('/api/assistant/hidden-models');
}

/** PATCH { provider?, hide?: [], show?: [] } → { ok, providers, changed, applied }. 400 MODEL_UNKNOWN / MODEL_AMBIGUOUS throw with err.code. */
export async function patchHiddenModels(body) {
  const result = await jsonFetch('/api/assistant/hidden-models', jsonBody(body, 'PATCH'));
  if (result.opencodeVisibility) acceptOpencodeVisibility(result);
  return result;
}

/** Every catalog row, hidden ones included, with hidden: true|false (the Models manager). */
export function fetchManageCatalog({ force = false } = {}) {
  return jsonFetch(`/api/assistant/catalog?view=manage${force ? '&refresh=1' : ''}`);
}

// ── Routing (model routes) ───────────────────

/** → { ok, version, routing:{ defaultMode, askBelow, waitSeconds, preferences, ladders, catalogFilter }, taskClasses, modes } */
export function getRouting() {
  return jsonFetch('/api/assistant/routing');
}

/** PUT a partial routing object; `preferences: { key: null }` deletes. 409 VERSION_CONFLICT / 400 ROUTING_INVALID throw with err.code. */
export function putRouting(patch, version) {
  return jsonFetch('/api/assistant/routing', jsonBody({ version, routing: patch || {} }, 'PUT'));
}

// ── Budget (one saved per-session amount) ─────────────────────

/** → { ok, version, budget, defaults, bounds, session|null, pricing, enforcement } */
export function getBudget(sessionId = null) {
  return jsonFetch(`/api/assistant/budget${sessionId ? `?sessionId=${enc(sessionId)}` : ''}`);
}

/** PUT the caps (USD). 409 VERSION_CONFLICT / 400 BUDGET_INVALID (err.field) throw with err.code. */
export function putBudget(budget, version, sessionId = null) {
  return jsonFetch('/api/assistant/budget', jsonBody({ version, budget: budget || {}, sessionId }, 'PUT'));
}

/**
 * The user's answer to a saved-route change the Assistant proposed (its card in the panel): 'approve' saves the row,
 * 'later' leaves it. The server takes this from the owner's page only (never over the panel's socket).
 * → { ok, status: 'approved' | 'declined', proposal }; throws with `code` (ROUTE_CHANGE_OVERTAKEN, ROUTE_CHANGE_NOT_OPEN,
 * ROUTE_CHANGE_BUSY, MODEL_DISABLED, …) when nothing was changed.
 */
export function answerRouteChange(proposalId, decision) {
  return jsonFetch(`/api/assistant/route-changes/${encodeURIComponent(proposalId)}/answer`, jsonBody({ decision }));
}

export function deleteRoutingPreference(key) {
  return jsonFetch(`/api/assistant/routing/preferences/${enc(key)}`, { method: 'DELETE' });
}

/** Start the escalated child run of a failed/blocked run (optional explicit target). */
export function escalateAssistantRun(runId, target) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}/escalate`, jsonBody(target ? { target } : {}));
}

// ── Desktop (computer use) ───────────────────

/** How long the status check may take before it counts as failed (the tray must never spin forever). */
export const DESKTOP_STATUS_TIMEOUT_MS = 10_000;

export async function getDesktopStatus({ timeoutMs = DESKTOP_STATUS_TIMEOUT_MS } = {}) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await jsonFetch('/api/desktop/status', ctrl ? { signal: ctrl.signal } : {});
  } catch (err) {
    if (ctrl?.signal.aborted) throw Object.assign(new Error('The status check timed out'), { code: 'TIMEOUT', timedOut: true });
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** step: 'start'|'recheck'|'install_toolchain'|'request_screen'|'request_accessibility'|'open_settings' (+ { pane }). */
export function desktopSetup(step, extra = {}) {
  return jsonFetch('/api/desktop/setup', jsonBody({ ...(extra || {}), step }));
}

/** body: { scope:'all'|'session'|'run', assistantSessionId?, runId? } */
export function stopDesktop(body = { scope: 'all' }) {
  return jsonFetch('/api/desktop/stop', jsonBody(body || { scope: 'all' }));
}

export function resumeDesktop() {
  return jsonFetch('/api/desktop/resume', jsonBody({}));
}

export async function fetchProjects() {
  const data = await jsonFetch('/api/projects');
  return Array.isArray(data?.projects) ? data.projects : [];
}

// ── Sessions ─────────────────────────────────

/**
 * `fallback`: a model disabled in Assistant → Models starts on its enabled stand-in (session.fallback says which) instead of a 400.
 * `draft`: the server keeps it in memory, out of every list, until its first prompt stores it; closed or left unused, it is gone.
 */
export function createAssistantSession({ brain, label, fallback = false, draft = false } = {}) {
  return jsonFetch('/api/assistant/sessions', jsonBody({ brain, label, fallback: fallback === true || undefined, draft: draft === true || undefined }));
}

export async function listAssistantSessions() {
  const data = await jsonFetch('/api/assistant/sessions');
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

export function getAssistantSession(id) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}`);
}

export function getAssistantSessionUsage(id) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}/usage?task=current`);
}

export function patchAssistantSession(id, patch) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}`, jsonBody(patch, 'PATCH'));
}

export function getChatSummary(id) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}/summary`);
}

/** The owner's corrections to the chat's summary; `revision`: of the ones that were shown (409 SUMMARY_CHANGED). */
export function correctChatSummary(id, corrections, revision) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}/summary`, jsonBody({ corrections, revision }, 'PUT'));
}

export function closeAssistantSession(id) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}/close`, jsonBody({}));
}

/** Remove for good (Sessions menu): its running turn and workers stop, then the record and transcript go → { removed, stoppedRuns }. */
export function removeAssistantSession(id) {
  return jsonFetch(`/api/assistant/sessions/${enc(id)}`, { method: 'DELETE' });
}

// ── Attachments ──────────────────────────────

/**
 * Stream one file to the server's attachments folder (XHR: fetch reports no
 * upload progress). Resolves { path, name, size, mime } — `path` is absolute.
 * onProgress(0…1) while it sends; aborting `signal` cancels it.
 */
export function uploadAssistantAttachment(file, { sessionId = null, onProgress = null, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    const fail = (message, extra = {}) => reject(Object.assign(new Error(message), extra));
    if (signal?.aborted) { fail('Upload cancelled', { code: 'ABORTED' }); return; }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/assistant/attachments${sessionId ? `?assistantSessionId=${enc(sessionId)}` : ''}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Synabun-Filename', enc(file?.name || 'attachment'));
    if (file?.type) xhr.setRequestHeader('X-Synabun-Mime', file.type);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      const body = xhr.response && typeof xhr.response === 'object' ? xhr.response : {};
      if (xhr.status >= 200 && xhr.status < 300 && body.attachment?.path) { resolve(body.attachment); return; }
      if (xhr.status === 403) window.dispatchEvent(new CustomEvent('synabun:forbidden', { detail: body.error || 'Forbidden' }));
      fail(body.error || body.message || `HTTP ${xhr.status}`, { status: xhr.status, code: body.code || null, forbidden: xhr.status === 403 });
    };
    xhr.onerror = () => fail('Upload failed', { code: 'NETWORK' });
    xhr.onabort = () => fail('Upload cancelled', { code: 'ABORTED' });
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

// ── Runs ─────────────────────────────────────

export function dispatchAssistantRun(spec) {
  return jsonFetch('/api/assistant/dispatch', jsonBody(spec));
}

export async function listAssistantRuns({ assistantSessionId, active = false, status = null, limit = null } = {}) {
  const params = new URLSearchParams();
  if (assistantSessionId) params.set('assistantSessionId', assistantSessionId);
  if (active) params.set('active', '1');
  if (status) params.set('status', status);
  if (limit) params.set('limit', String(limit));
  const qs = params.toString();
  const data = await jsonFetch(`/api/assistant/runs${qs ? `?${qs}` : ''}`);
  return Array.isArray(data?.runs) ? data.runs : [];
}

export function getAssistantRun(runId) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}`);
}

export function getAssistantRunResult(runId) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}/result`);
}

export function sendAssistantRun(runId, text, { origin = 'user' } = {}) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}/send`, jsonBody({ text, origin }));
}

export function stopAssistantRun(runId, reason) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}/stop`, jsonBody({ reason, action: 'stop' }));
}

/** Remove one finished run from the agents tray (409 RUN_ACTIVE while it still runs). */
export function removeAssistantRun(runId, assistantSessionId) {
  const qs = assistantSessionId ? `?assistantSessionId=${enc(assistantSessionId)}` : '';
  return jsonFetch(`/api/assistant/runs/${enc(runId)}${qs}`, { method: 'DELETE' });
}

/** Remove every finished run of an assistant session → { removed: [runId], skipped: [runId] }. */
export function clearFinishedAssistantRuns(assistantSessionId) {
  return jsonFetch('/api/assistant/runs/clear-finished', jsonBody({ assistantSessionId }));
}

export function focusAssistantRun(runId) {
  return jsonFetch(`/api/assistant/runs/${enc(runId)}/focus`, jsonBody({}));
}

export function killAllAssistantRuns(assistantSessionId) {
  return jsonFetch('/api/assistant/kill-all', jsonBody({ assistantSessionId, action: 'stop' }));
}

// ── Claude accounts ──────────────────────────

export async function listClaudeAccounts() {
  const data = await jsonFetch('/api/assistant/claude/accounts');
  return Array.isArray(data?.accounts) ? data.accounts : [];
}

export function createClaudeAccount(label) {
  return jsonFetch('/api/assistant/claude/accounts', jsonBody({ label }));
}

export function patchClaudeAccount(id, patch) {
  return jsonFetch(`/api/assistant/claude/accounts/${enc(id)}`, jsonBody(patch, 'PATCH'));
}

export function deleteClaudeAccount(id) {
  return jsonFetch(`/api/assistant/claude/accounts/${enc(id)}`, { method: 'DELETE' });
}

export function loginClaudeAccount(id) {
  return jsonFetch(`/api/assistant/claude/accounts/${enc(id)}/login`, jsonBody({}));
}

/** The account a Claude Code worker uses when its dispatch names none ('default' or null = Default). */
export function setClaudeWorkerAccount(accountId) {
  return jsonFetch('/api/assistant/claude/worker-account', jsonBody({ accountId: accountId || null }, 'PUT'));
}

/** Remove one of an account's credentials: 'subscription' (Claude Code's own sign-out) or 'apiKey'. */
export function signOutClaudeAccount(id, credential) {
  return jsonFetch(`/api/claude/accounts/${enc(id)}/auth/logout`, jsonBody({ credential }));
}

// ── Codex accounts ───────────────────────────

export function createCodexAccount(label) {
  return jsonFetch('/api/assistant/codex/accounts', jsonBody({ label }));
}

/** Older callers: create the account and open its ChatGPT sign-in at once. */
export function startCodexAccountAdd(label) {
  return jsonFetch('/api/assistant/codex/accounts/add-start', jsonBody({ label }));
}

export function patchCodexAccount(id, patch) {
  return jsonFetch(`/api/assistant/codex/accounts/${enc(id)}`, jsonBody(patch, 'PATCH'));
}

export function deleteCodexAccount(id) {
  return jsonFetch(`/api/assistant/codex/accounts/${enc(id)}`, { method: 'DELETE' });
}

/** `codex login` under the account's CODEX_HOME, in a SynaBun terminal. */
export function loginCodexAccount(id) {
  return jsonFetch(`/api/assistant/codex/accounts/${enc(id)}/login`, jsonBody({}));
}

/** The account a Codex worker uses when its dispatch names none ('default' or null = Default). */
export function setCodexWorkerAccount(accountId) {
  return jsonFetch('/api/assistant/codex/worker-account', jsonBody({ accountId: accountId || null }, 'PUT'));
}

// ── Admin sandbox (global, every agent SynaBun starts) ──

/** PUT { adminSandbox } → { ok, adminSandbox, providers }. Agents get 403 UI_ONLY. */
export function setAdminSandbox(enabled) {
  return jsonFetch('/api/assistant/admin-sandbox', jsonBody({ adminSandbox: enabled === true }, 'PUT'));
}

// ── Worker sandbox (Protect workers: global, every worker the Assistant starts) ──

/** GET → { ok, mode: 'enforce' | 'warn' | 'off', modes, defaultMode }. */
export function getWorkerGuard() {
  return jsonFetch('/api/assistant/worker-guard');
}

/** PUT { mode } → the same view. Agents get 403 UI_ONLY. */
export function setWorkerGuard(mode) {
  return jsonFetch('/api/assistant/worker-guard', jsonBody({ mode }, 'PUT'));
}

/** Remove one of an account's credentials: 'subscription' (Codex's own sign-out) or 'apiKey'. */
export function signOutCodexAccount(id, credential) {
  return jsonFetch(`/api/codex/accounts/${enc(id)}/auth/logout`, jsonBody({ credential }));
}
