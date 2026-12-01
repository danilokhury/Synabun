// The only module that touches the Baileys runtime. It loads the connector
// entry (DATA_HOME/runtime/whatsapp/entry.mjs, installed on demand by
// installer.js) — or fake-baileys.js when SYNABUN_WHATSAPP_FAKE=1 — builds the
// socket config, maps disconnects, and turns WhatsApp messages into plain data.
// host-core.js owns the lifecycle and every decision; nothing here sends.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONN, CONN_WARNINGS, ERR, LIMITS, VOICE_MARKER } from './protocol.js';
import { parseJid, sameAccount } from './identity.js';
import { redactWa } from './redact.js';

/** What connector/entry.mjs must export (the installer's probe checks the same list). */
export const RUNTIME_EXPORTS = Object.freeze([
  'makeWASocket', 'DisconnectReason', 'Browsers', 'BufferJSON', 'initAuthCreds', 'proto', 'jidNormalizedUser', 'jidDecode',
  'downloadMediaMessage', 'normalizeMessageContent', 'getContentType', 'fetchLatestBaileysVersion', 'makeCacheableSignalKeyStore',
]);

const QUOTED_MAX = 1000;
export const DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * WhatsApp Web version checks. One runs only after WhatsApp refused a connection with 405, never on
 * an ordinary connect, and never more often than `retryMs` says (the wait after 0-1, 2, 3 … checks in
 * a row that stored nothing newer; the last entry is the ceiling). A manual Reconnect skips that wait
 * but not `forcedGapMs`. `staleAfter` checks in a row whose source answered with nothing newer mean
 * no version can help: the connector itself needs an update. A record older than `forgetMs` is a past
 * episode and counts for nothing.
 */
export const VERSION_CHECK = Object.freeze({
  fetchTimeoutMs: 8_000,
  retryMs: Object.freeze([30_000, 60_000, 120_000, 300_000, 600_000, 900_000]),
  forcedGapMs: 10_000,
  staleAfter: 2,
  forgetMs: 3_600_000,
  maxBodyBytes: 2 * 1024 * 1024,
});
// The live source: the service worker of WhatsApp Web names the revision the web client runs.
// Measured 2026-11-30 from Node's fetch: a browser User-Agent WITHOUT `sec-fetch-site` is answered
// 400 (an HTML page); the same with `sec-fetch-site: none` (what Baileys' own fetchLatestWaWebVersion
// sends), and a request with no header of ours at all, are answered 200 with the script.
const WA_WEB_SW_URL = 'https://web.whatsapp.com/sw.js';
const WA_WEB_HEADERS = Object.freeze({
  'sec-fetch-site': 'none',
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});
// `"client_revision":1056633114`, also as it stands inside a JSON string (`\"client_revision\":…`).
const CLIENT_REVISION_RE = /\\?"client_revision\\?"\s*:\s*(\d{1,12})(?!\d)/;
// [2, 3000, revision]: the revision has had ten digits for years and only grows; each part is a uint32 on the wire.
const WA_WEB_VERSION_PREFIX = Object.freeze([2, 3000]);
const MIN_REVISION = 1_000_000_000;
const MAX_UINT32 = 0xffffffff;
const META_VERSION = 'wa_version';
const META_CHECKED_AT = 'wa_version_checked_at';
const META_ATTEMPT = 'wa_version_attempt';

function adapterError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

// ── Runtime ──

/**
 * @returns {Promise<{mod:object, fake:boolean, version:string|null, codec:{replacer,reviver}, reviveKey:Function}>}
 */
export async function loadRuntime({ runtimeDir, env = process.env } = {}) {
  let mod;
  let fake = false;
  if (env.SYNABUN_WHATSAPP_FAKE === '1') {
    mod = await import('./fake-baileys.js');
    fake = true;
  } else {
    const entry = runtimeDir ? join(runtimeDir, 'entry.mjs') : '';
    if (!entry || !existsSync(entry)) throw adapterError(ERR.RUNTIME_MISSING, 'the WhatsApp connector is not installed');
    try {
      mod = await import(pathToFileURL(entry).href);
    } catch (err) {
      throw adapterError(ERR.RUNTIME_ERROR, `the WhatsApp connector failed to load: ${redactWa(err?.message || err).slice(0, 200)}`, err);
    }
  }
  const missing = RUNTIME_EXPORTS.filter((name) => mod[name] === undefined);
  if (missing.length) throw adapterError(ERR.RUNTIME_ERROR, `the WhatsApp connector lacks ${missing.join(', ')}`);
  let version = typeof mod.BAILEYS_VERSION === 'string' ? mod.BAILEYS_VERSION : null;
  if (!version && !fake && runtimeDir) {
    try { version = JSON.parse(readFileSync(join(runtimeDir, '.installed.json'), 'utf8')).version || null; } catch {}
  }
  const AppStateSyncKeyData = mod.proto?.Message?.AppStateSyncKeyData;
  return {
    mod,
    fake,
    version: fake ? 'fake' : version,
    codec: { replacer: mod.BufferJSON.replacer, reviver: mod.BufferJSON.reviver },
    reviveKey: (type, value) => (type === 'app-state-sync-key' && value && AppStateSyncKeyData?.fromObject ? AppStateSyncKeyData.fromObject(value) : value),
  };
}

/** Linked = paired and signed by the phone (a pairing code alone already sets creds.me). */
export function isLinkedCreds(creds) {
  return !!(creds?.me?.id && creds?.account);
}

// ── Socket config ──

const OS_LABEL = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** Stable per OS. The phone lists the device by the first element; 'Chrome' keeps a standard web client. */
export function browserTuple(platform = process.platform) {
  return [`SynaBun (${OS_LABEL[platform] || 'Desktop'})`, 'Chrome', '1.0.0'];
}

const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

// Warnings about choices made on purpose, dropped instead of repeated on every
// connect. History sync stays off (shouldSyncHistoryMessage: () => false): the
// owner's own LID↔PN pair is stored at login and a dedicated owner's arrives
// with their first message, so the contact mappings the bootstrap carries are
// not needed — and history sync is the other spoofing path of CVE-2026-48063.
const INTENDED_WARNINGS = [/DISABLING ALL SYNC BY shouldSyncHistoryMsg/];

function formatLogArgs(args) {
  const parts = [];
  for (const a of args) {
    if (typeof a === 'string') parts.push(a);
    else if (a instanceof Error) parts.push(`${a.name}: ${a.message}`);
    else if (a && typeof a === 'object') {
      const err = a.err || a.error || a.trace;
      if (err instanceof Error) parts.push(`${err.name}: ${err.message}`);
      else if (typeof err === 'string') parts.push(err.split('\n')[0]);
      else if (err && typeof err.message === 'string') parts.push(err.message);
    } else if (a !== undefined && a !== null) parts.push(String(a));
  }
  return parts.join(' ').slice(0, 1000);
}

/**
 * Pino-shaped logger Baileys can call: silent below warn; warn and above go
 * through redactWa to `sink(level, message)`. Objects are never dumped — only
 * their error message — because Baileys puts nodes, keys and JIDs in them.
 */
export function createSilentLogger({ sink = () => {}, level = 'warn' } = {}) {
  const min = LEVELS.indexOf(level);
  const make = () => {
    const logger = { level };
    for (const name of LEVELS) {
      const idx = LEVELS.indexOf(name);
      logger[name] = (...args) => {
        if (idx < min || idx < LEVELS.indexOf('warn')) return;
        const text = redactWa(formatLogArgs(args));
        if (text && !INTENDED_WARNINGS.some((re) => re.test(text))) {
          try { sink(idx >= LEVELS.indexOf('error') ? 'error' : 'warn', text); } catch {}
        }
      };
    }
    logger.child = () => make();
    logger.isLevelEnabled = (name) => LEVELS.indexOf(name) >= Math.max(min, LEVELS.indexOf('warn'));
    return logger;
  };
  return make();
}

/**
 * Chats the socket should not even decrypt. Groups, status, broadcasts and
 * newsletters always; in self mode also every chat that is not the account's
 * own PN or LID. Dedicated mode keeps 1:1 DMs so the owner's LID alternate can
 * be matched.
 */
export function shouldIgnoreJid(jid, mode, self = {}) {
  const p = parseJid(jid);
  if (!p) return false;
  if (p.kind === 'group' || p.kind === 'broadcast' || p.kind === 'newsletter') return true;
  if (mode !== 'self') return false;
  if (!self.pn && !self.lid) return false; // not linked yet
  if (p.kind === 'pn' || p.kind === 'lid') return !(sameAccount(jid, self.pn) || sameAccount(jid, self.lid));
  // Hosted accounts, bots and calls are never the owner's own chat.
  return p.kind === 'hosted' || p.kind === 'hosted_lid' || p.kind === 'bot' || p.kind === 'call';
}

/** Sent messages are kept (protobuf, base64) so Baileys can answer retry requests. */
export function encodeSentMessage(mod, message) {
  try {
    if (!message) return null;
    return Buffer.from(mod.proto.Message.encode(message).finish()).toString('base64');
  } catch {
    return null;
  }
}

export function decodeSentMessage(mod, text) {
  try {
    return text ? mod.proto.Message.decode(Buffer.from(text, 'base64')) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build and open one socket.
 * @param {object} o
 * @param {object} o.runtime      loadRuntime() result
 * @param {object} o.store        auth-store (keys, sent)
 * @param {object} o.creds        the creds object (shared with the socket, mutated by it)
 * @param {'self'|'dedicated'} o.mode
 * @param {'qr'|'code'|null} o.method   linking method (code keeps each QR ref alive longer)
 * @param {object} o.logger       createSilentLogger()
 * @param {number[]|null} o.version  cached WA Web version, or null for the runtime default
 * @param {() => {pn:string|null, lid:string|null}} o.getSelfJids
 * @param {(node:object) => void} o.onStanza   raw <message> stanza tap
 */
export function createWaSocket({ runtime, store, creds, mode, method = null, logger, version = null, getSelfJids, onStanza, platform = process.platform }) {
  const mod = runtime.mod;
  const config = {
    auth: { creds, keys: mod.makeCacheableSignalKeyStore(store.keys, logger) },
    browser: browserTuple(platform),
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    emitOwnEvents: false,
    printQRInTerminal: false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => shouldIgnoreJid(jid, mode, getSelfJids?.() || {}),
    getMessage: async (key) => decodeSentMessage(mod, key?.id ? store.sent.get(key.id) : null),
  };
  if (Array.isArray(version) && version.length === 3 && version.every(Number.isInteger)) config.version = version;
  if (method === 'code') config.qrTimeout = 60_000;
  const sock = mod.makeWASocket(config);
  // The upserted message loses which device sent it and which stanza carried
  // it; the raw stanza has both. Listeners run in registration order inside one
  // synchronous emit, so this record exists long before the upsert.
  if (onStanza && sock?.ws?.on) sock.ws.on('CB:message', (node) => { try { onStanza(node); } catch {} });
  return sock;
}

// ── WhatsApp Web version ──

/** A version WhatsApp could be told: three integers, [major, minor, revision], the revision in its ten-digit range. */
export function saneVersion(v) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isSafeInteger)) return false;
  const [major, minor, revision] = v;
  return major >= 1 && major <= 99 && minor >= 0 && minor <= 99_999 && revision >= MIN_REVISION && revision <= MAX_UINT32;
}

/** Order of two versions, part by part: below 0 when `a` is the older one. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** The revision in the text of WhatsApp Web's service worker, or null. Page text is data: one number is read from it. */
export function parseClientRevision(text) {
  const match = typeof text === 'string' ? CLIENT_REVISION_RE.exec(text) : null;
  if (!match) return null;
  const revision = Number(match[1]);
  return Number.isSafeInteger(revision) ? revision : null;
}

/** The cached WA Web version, if any (host-core decides when to refresh it). A stored value that is not sane counts as none. */
export function cachedVersion(store) {
  let v = null;
  try { v = store?.meta?.get(META_VERSION); } catch { v = null; }
  return saneVersion(v?.version) ? [...v.version] : null;
}

function sourceError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** At most `limit` bytes of a response body as text; a longer one is refused, not cut. */
async function boundedText(response, limit) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > limit) throw sourceError('too_large', 'the answer is too large');
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (text.length > limit) throw sourceError('too_large', 'the answer is too large');
    return text;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      try { await reader.cancel(); } catch {}
      throw sourceError('too_large', 'the answer is too large');
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const SOURCE_VERDICTS = new Set(['no_revision', 'bad_revision', 'too_large']);

/**
 * The revision WhatsApp Web runs right now, from its service worker: [2, 3000, revision].
 * One GET with the headers Baileys' own helper sends; when that is answered with an HTTP error, one
 * more with no header of ours (a network error or a timeout is not asked twice). No cookie, no
 * account, nothing of the session. Throws an error with a `code`: timeout, network, http_<status>,
 * no_revision, bad_revision or too_large.
 */
export async function fetchWaWebVersion({ fetchImpl = globalThis.fetch, timeoutMs = VERSION_CHECK.fetchTimeoutMs, maxBytes = VERSION_CHECK.maxBodyBytes } = {}) {
  if (typeof fetchImpl !== 'function') throw sourceError('network', 'no fetch in this runtime');
  let lastError = null;
  for (const headers of [WA_WEB_HEADERS, null]) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const response = await fetchImpl(WA_WEB_SW_URL, { method: 'GET', signal: controller.signal, ...(headers ? { headers: { ...headers } } : {}) });
      if (!response?.ok) {
        try { await response?.body?.cancel?.(); } catch {}
        lastError = sourceError(`http_${Number(response?.status) || 0}`, `sw.js answered ${Number(response?.status) || 'nothing'}`);
        continue; // the other header set, once
      }
      const revision = parseClientRevision(await boundedText(response, maxBytes));
      if (revision === null) throw sourceError('no_revision', 'sw.js names no client revision');
      const version = [...WA_WEB_VERSION_PREFIX, revision];
      if (!saneVersion(version)) throw sourceError('bad_revision', 'sw.js names a revision out of range');
      return version;
    } catch (err) {
      if (SOURCE_VERDICTS.has(err?.code)) throw err;
      throw sourceError(timedOut ? 'timeout' : 'network', timedOut ? 'sw.js did not answer in time' : 'sw.js could not be reached');
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || sourceError('network', 'sw.js could not be reached');
}

/**
 * The version of Baileys' development branch (its fetchLatestBaileysVersion reads a file on GitHub).
 * On any failure that helper RETURNS the version it was built with, marked `isLatest: false`: that is
 * no answer, and is refused here. It takes no abort signal, so the wait is bounded from outside.
 */
async function fetchBaileysVersion({ mod, timeoutMs }) {
  if (typeof mod?.fetchLatestBaileysVersion !== 'function') throw sourceError('network', 'the connector has no version helper');
  let res;
  try {
    res = await withTimeout(Promise.resolve().then(() => mod.fetchLatestBaileysVersion()), timeoutMs, 'version lookup');
  } catch (err) {
    throw sourceError(/timed out$/.test(String(err?.message)) ? 'timeout' : 'network', 'the Baileys version file could not be read');
  }
  if (res?.isLatest !== true) throw sourceError('network', 'the Baileys version file could not be read');
  if (!saneVersion(res.version)) throw sourceError('bad_revision', 'the Baileys version file names no usable version');
  return [...res.version];
}

function readAttempt(store, t) {
  let a = null;
  try { a = store.meta.get(META_ATTEMPT); } catch { a = null; }
  if (!a || typeof a !== 'object' || !Number.isFinite(a.at)) return null;
  // Written by a clock that was ahead, or long ago (an earlier episode): it holds nothing back.
  if (a.at > t || t - a.at > VERSION_CHECK.forgetMs) return null;
  const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
  return { at: a.at, streak: count(a.streak), unchanged: count(a.unchanged), status: typeof a.status === 'string' ? a.status : null };
}

function retryWaitMs(streak) {
  const ladder = VERSION_CHECK.retryMs;
  return ladder[Math.min(Math.max(streak - 1, 0), ladder.length - 1)];
}

/**
 * Where the version checks of the current 405 episode stand (read only; nothing is fetched):
 *   retryInMs  how long until refreshVersion() would ask a source again (0: now)
 *   streak     checks in a row that stored nothing newer
 *   stale      `staleAfter` or more of them were answered with nothing newer: the connector needs an update
 */
export function versionCheckState(store, now = () => Date.now()) {
  const t = now();
  const a = store ? readAttempt(store, t) : null;
  if (!a) return { retryInMs: 0, streak: 0, stale: false, lastStatus: null };
  return { retryInMs: Math.max(0, a.at + retryWaitMs(a.streak) - t), streak: a.streak, stale: a.unchanged >= VERSION_CHECK.staleAfter, lastStatus: a.status };
}

/** The 405 episode is over (the connection stayed up): the next one starts with a check at once. */
export function forgetVersionChecks(store) {
  try { if (store?.meta?.get(META_ATTEMPT) != null) store.meta.delete(META_ATTEMPT); } catch {}
}

const versionChecksInFlight = new WeakMap(); // store → the check under way (two callers share one request)

/**
 * After a 405: look for a newer WhatsApp Web version. The live revision first (sw.js), Baileys' own
 * helper only when that source failed. A version is stored only when it is sane and NEWER than the one
 * in use (the cached one, else the runtime's own when it is known): an equal one is no update, a lower
 * or malformed one is never stored. `wa_version_checked_at` is written after a source answered, never
 * before the request and never for a failure. Checks that stored nothing wait retryMs before the next
 * (see VERSION_CHECK); `force` (a manual Reconnect) skips that wait, down to forcedGapMs. Never throws.
 * @returns {Promise<{status:'updated'|'unchanged'|'failed'|'held', version:number[]|null, source:'web'|'baileys'|null,
 *   reason:string|null, retryInMs:number, stale:boolean}>}
 *   updated: a newer version is stored (connect with it now); unchanged: a source answered, nothing newer;
 *   failed: no source answered; held: asked too soon, nothing was requested. `version` is the one to connect with.
 */
export function refreshVersion({ runtime, store, now = () => Date.now(), force = false, fetchImpl, timeoutMs = VERSION_CHECK.fetchTimeoutMs } = {}) {
  if (!store || typeof store !== 'object' || !store.meta) return Promise.resolve({ status: 'failed', version: null, source: null, reason: 'store', retryInMs: VERSION_CHECK.retryMs[0], stale: false });
  const running = versionChecksInFlight.get(store);
  if (running) return running;
  const check = runVersionCheck({ runtime, store, now, force, fetchImpl, timeoutMs })
    .catch(() => {
      const state = versionCheckState(store, now);
      return { status: 'failed', version: cachedVersion(store), source: null, reason: 'internal', retryInMs: state.retryInMs, stale: state.stale };
    })
    .finally(() => { if (versionChecksInFlight.get(store) === check) versionChecksInFlight.delete(store); });
  versionChecksInFlight.set(store, check);
  return check;
}

async function runVersionCheck({ runtime, store, now, force, fetchImpl, timeoutMs }) {
  const current = cachedVersion(store);
  const before = readAttempt(store, now());
  if (before) {
    const left = before.at + (force ? VERSION_CHECK.forcedGapMs : retryWaitMs(before.streak)) - now();
    if (left > 0) return { status: 'held', version: current, source: null, reason: null, retryInMs: left, stale: before.unchanged >= VERSION_CHECK.staleAfter };
  }
  const mod = runtime?.mod;
  // The fake runtime never reaches the network: its own scripted sw.js answers.
  const webFetch = runtime?.fake ? mod?.fake?.webFetch : fetchImpl;
  const sources = [
    ['web', () => fetchWaWebVersion({ ...(webFetch ? { fetchImpl: webFetch } : {}), timeoutMs })],
    ['baileys', () => fetchBaileysVersion({ mod, timeoutMs })],
  ];
  let found = null;
  let source = null;
  let reason = null;
  for (const [name, read] of sources) {
    try {
      found = await read();
      source = name;
      break;
    } catch (err) {
      reason = reason || `${name}:${typeof err?.code === 'string' ? err.code : 'error'}`;
    }
  }
  const t = now();
  // What the socket uses when nothing is cached, when the runtime says so (an entry that exports its defaults).
  const builtIn = saneVersion(mod?.DEFAULT_CONNECTION_CONFIG?.version) ? mod.DEFAULT_CONNECTION_CONFIG.version : null;
  const inUse = current || builtIn;
  const newer = !!found && (!inUse || compareVersions(found, inUse) > 0);
  const status = newer ? 'updated' : found ? 'unchanged' : 'failed';
  const attempt = {
    at: t,
    streak: newer ? 0 : (before?.streak || 0) + 1,
    unchanged: newer ? 0 : (before?.unchanged || 0) + (found ? 1 : 0),
    status,
  };
  try {
    if (newer) store.meta.set(META_VERSION, { version: found, fetchedAt: t, source });
    if (found) store.meta.set(META_CHECKED_AT, t);
    store.meta.set(META_ATTEMPT, attempt);
  } catch {
    // A store that cannot be written keeps nothing: the caller retries on its own ladder.
    return { status: 'failed', version: current, source: null, reason: 'store', retryInMs: retryWaitMs(attempt.streak), stale: false };
  }
  return {
    status,
    version: newer ? [...found] : current,
    source,
    reason: found ? null : reason,
    retryInMs: retryWaitMs(attempt.streak),
    stale: attempt.unchanged >= VERSION_CHECK.staleAfter,
  };
}

// ── Disconnects ──

export function disconnectCode(err) {
  const c = err?.output?.statusCode ?? err?.statusCode ?? err?.data?.statusCode;
  if (Number.isInteger(c)) return c;
  if (typeof c === 'string' && /^\d{3}$/.test(c)) return Number(c);
  return null;
}

// Baileys 7.0.0-rc14 (the pinned connector) closes with 500 for more than a
// bad session: 500 is DisconnectReason.badSession, but it is also the code
// getErrorCodeFromStreamError (Utils/generics.js) gives any <stream:error>
// without a code of its own ("Stream Errored (<first child tag>)", the child
// node in `data`), the code getCodeFromWSError gives a WebSocket error it
// cannot place ("WebSocket Error (…)"), and the default of a <failure> without
// a reason ("Connection Failure"). Baileys itself never names a bad session:
// only WhatsApp's own stream-error child tag can, and only that wipes the
// saved credentials. Every other 500 is transport noise and is retried.
const STREAM_ERROR = /^Stream Errored \(/;
const INVALID_SESSION_TAG = /\b(?:bad[-_ ]?session|not[-_ ]?authori[sz]ed|invalid[-_ ]?session)\b/i;

/** WhatsApp said the saved session is invalid: a stream error whose reason tag names it (`<not-authorized/>`). */
export function invalidSessionSignal(err) {
  const message = typeof err?.message === 'string' ? err.message : '';
  if (!STREAM_ERROR.test(message)) return false;
  const tag = typeof err?.data?.tag === 'string' ? err.data.tag : '';
  return INVALID_SESSION_TAG.test(`${message} ${tag}`);
}

/** Which kind of generic 500 this is (the reason a log line and lastDisconnect carry). */
function transportReason(err) {
  const message = typeof err?.message === 'string' ? err.message : '';
  if (STREAM_ERROR.test(message)) return 'stream_error';
  if (/^WebSocket Error \(/.test(message)) return 'websocket_error';
  if (/^Connection Failure\b/.test(message)) return 'connection_failure';
  return 'status_500';
}

/**
 * Map a lastDisconnect error to what the host does next, by DisconnectReason
 * NAME (408 is both connectionLost and timedOut; the enum's reverse map says
 * timedOut). A saved session never gives up on its own: only 401 (logged out)
 * and an explicitly invalid session stop it, and both wipe the credentials.
 * 440 and 403 retry from the longest delay (`delay: 'long'`) and carry a
 * `warning` the service shows (CONN_WARNINGS). While linking (no saved
 * session) anything but 515, 405, 401 and 403 means the QR or code ran out.
 * 405 is WhatsApp refusing the WhatsApp Web version the socket named (Baileys has no name for it):
 * `refresh_version`, which host-core answers with refreshVersion() and a retry that never outruns it.
 * @returns {{action:'reconnect_now'|'refresh_version'|'backoff'|'stop', state:string, wipe:boolean, reason:string, code:number|null,
 *   delay?:'long', warning?:'replaced'|'forbidden'}}
 */
export function classifyDisconnect(err, { linking = false, DisconnectReason = {} } = {}) {
  const code = disconnectCode(err);
  const name = code !== null && typeof DisconnectReason[code] === 'string' ? DisconnectReason[code] : null;
  const out = (action, state, wipe, reason, extra = null) => ({ action, state, wipe, reason, code, ...(extra || {}) });
  // 500: an explicit bad session, or noise (a generic stream / WebSocket / failure error).
  const reason = name === 'badSession' ? (invalidSessionSignal(err) ? 'badSession' : transportReason(err)) : name;
  if (code === 405) return out('refresh_version', linking ? CONN.CONNECTING : CONN.RECONNECTING, false, 'outdated_version');
  if (name === 'restartRequired') return out('reconnect_now', CONN.CONNECTING, false, name);
  if (name === 'loggedOut') return out('stop', CONN.LOGGED_OUT, true, name);
  if (linking) {
    if (name === 'forbidden') return out('stop', CONN.FORBIDDEN, false, name);
    // A timeout or a closed stream means the QR / code ran out: stop instead of looping through fresh QR codes.
    return out('stop', CONN.LINK_EXPIRED, true, reason || 'link_failed');
  }
  if (reason === 'badSession') return out('stop', CONN.LOGGED_OUT, true, reason);
  const warning = CONN_WARNINGS[code];
  if (warning) {
    // Two copies of one session would kick each other every few seconds, and a refused account is not hammered.
    return out('backoff', CONN.RECONNECTING, false, name || `status_${code}`, { delay: 'long', warning });
  }
  // timedOut / connectionLost / connectionClosed / unavailableService / multideviceMismatch /
  // a generic 500 / anything unknown: keep the credentials and try again.
  return out('backoff', CONN.RECONNECTING, false, reason || (code === null ? 'closed' : `status_${code}`));
}

/**
 * Reconnect delays 2/4/8/16/32/64/128/256/300 s, each ±20% and never above
 * 300 s; the ladder starts over after 10 minutes connected (noteStable). It
 * never gives up. `next({ long: true })` (440, 403) goes to the top at once and
 * stays there until that stable connection: after a session another copy took
 * or an account WhatsApp refused, any drop waits the long delay (a refused
 * account may fail in other ways too, and two copies must not trade quick
 * retries), the same 10 minutes that end the warning Settings shows.
 * `next({ atLeastMs })` (a 405 that found no newer version) waits at least
 * that long, and still at most 300 s.
 */
export function createReconnectPolicy({
  rng = Math.random,
  scheduleSec = [2, 4, 8, 16, 32, 64, 128, 256, 300],
  jitter = 0.2,
  maxMs = 300_000,
} = {}) {
  let idx = 0;
  let attempts = 0;
  return {
    /**
     * `atLeastMs` (a 405 with nothing newer to connect with): not before the next version check is
     * allowed, so a version WhatsApp refuses is not offered again and again; still never above maxMs.
     * @returns {{delayMs:number}}
     */
    next({ long = false, atLeastMs = 0 } = {}) {
      if (long) idx = Math.max(idx, scheduleSec.length - 1);
      const base = scheduleSec[Math.min(idx, scheduleSec.length - 1)] * 1000;
      idx += 1;
      attempts += 1;
      const factor = 1 + (rng() * 2 - 1) * jitter;
      const floor = Number.isFinite(atLeastMs) && atLeastMs > 0 ? Math.ceil(atLeastMs) : 0;
      return { delayMs: Math.min(maxMs, Math.max(0, Math.round(base * factor), floor)) };
    },
    /** Connected long enough: start the ladder over. */
    noteStable() { idx = 0; },
    reset() { idx = 0; attempts = 0; },
    /** Retries scheduled since the last reset (an explicit connect). */
    get attempts() { return attempts; },
  };
}

// ── Messages ──

const DROP_TYPES = Object.freeze({
  protocolMessage: 'protocol',
  senderKeyDistributionMessage: 'protocol',
  messageHistoryBundle: 'protocol',
  keepInChatMessage: 'protocol',
  pinInChatMessage: 'protocol',
  encCommentMessage: 'protocol',
  editedMessage: 'edit',
  reactionMessage: 'reaction',
  encReactionMessage: 'reaction',
  pollUpdateMessage: 'poll_update',
  call: 'call',
  bcallMessage: 'call',
  callLogMesssage: 'call',
  scheduledCallCreationMessage: 'call',
  scheduledCallEditMessage: 'call',
  stickerMessage: 'sticker',
  lottieStickerMessage: 'sticker',
  stickerPackMessage: 'sticker',
});

// audioMessage (voice notes and audio files) is kind 'audio': transcribed on this computer (transcription.js).
const UNSUPPORTED = Object.freeze({
  videoMessage: 'video',
  ptvMessage: 'video',
  documentMessage: 'document',
  locationMessage: 'location',
  liveLocationMessage: 'location',
  contactMessage: 'contact',
  contactsArrayMessage: 'contact',
  pollCreationMessage: 'poll',
  pollCreationMessageV2: 'poll',
  pollCreationMessageV3: 'poll',
  pollCreationMessageV4: 'poll',
  pollCreationMessageV5: 'poll',
});

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function captionOf(inner) {
  return inner && typeof inner === 'object' && typeof inner.caption === 'string' ? inner.caption : '';
}

/**
 * Classify the content of one message without downloading anything.
 * @returns {{drop:string} | {type:string, kind:'text'|'image'|'audio'|'unsupported', inner:object|null,
 *   contextInfo:object|null, text:string, unsupportedType:string|null}}
 */
export function describeContent(msg, mod) {
  if (!msg || !msg.key) return { drop: 'malformed' };
  if (msg.messageStubType) return { drop: 'stub' };
  if (!msg.message) return { drop: 'empty' };
  const content = mod.normalizeMessageContent(msg.message);
  if (!content) return { drop: 'empty' };
  const type = mod.getContentType(content);
  if (!type) return { drop: 'empty' };
  if (DROP_TYPES[type]) return { drop: DROP_TYPES[type] };
  const inner = content[type] && typeof content[type] === 'object' ? content[type] : null;
  const contextInfo = inner?.contextInfo && typeof inner.contextInfo === 'object' ? inner.contextInfo : null;
  if (type === 'conversation') {
    return { type, kind: 'text', inner: null, contextInfo: null, text: typeof content.conversation === 'string' ? content.conversation : '', unsupportedType: null };
  }
  if (type === 'extendedTextMessage') {
    return { type, kind: 'text', inner, contextInfo, text: typeof inner?.text === 'string' ? inner.text : '', unsupportedType: null };
  }
  if (type === 'imageMessage') {
    return { type, kind: 'image', inner, contextInfo, text: captionOf(inner), unsupportedType: null };
  }
  if (type === 'audioMessage') {
    return { type, kind: 'audio', inner, contextInfo, text: captionOf(inner), unsupportedType: null };
  }
  return { type, kind: 'unsupported', inner, contextInfo, text: captionOf(inner), unsupportedType: UNSUPPORTED[type] || 'other' };
}

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function quotedText(mod, quoted) {
  const content = mod.normalizeMessageContent(quoted);
  if (!content) return '';
  const type = mod.getContentType(content);
  if (type === 'conversation') return typeof content.conversation === 'string' ? content.conversation : '';
  const inner = type ? content[type] : null;
  if (type === 'extendedTextMessage') return typeof inner?.text === 'string' ? inner.text : '';
  return captionOf(inner);
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const MSG_ID_RE = /^[A-Za-z0-9._:+/=-]{1,128}$/;

/** A size or duration a message declares about itself (a number, a protobuf Long, a string), or null when it says none. */
function declared(value) {
  if (value === null || value === undefined || value === '') return null;
  let n = NaN;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'bigint' || typeof value === 'string') n = Number(value);
  else if (typeof value?.toNumber === 'function') { try { n = value.toNumber(); } catch { n = NaN; } }
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * A voice note or audio file (kind 'audio'), only for a message host-core already accepted:
 * → { transcript, recorded } or { unsupported: { type: 'audio', reason } }. `recorded`: a voice note
 * the sender recorded in WhatsApp (ptt), not an audio file attached to the chat. Nothing is downloaded while
 * transcription is off or cannot run here, or when the message says it is over a limit.
 *   transcriber  transcription.js createTranscriber() (enabled, available(), transcribe())
 *   stale        sent so long ago that the bridge will skip it anyway: not worth transcribing
 */
async function readAudio(msg, { mod, sock, logger, inner, transcriber, stale }) {
  const refuse = (reason) => ({ unsupported: { type: 'audio', reason } });
  if (!transcriber || !transcriber.enabled) return refuse('transcription_disabled');
  let ready = false;
  try { ready = transcriber.available() === true; } catch { ready = false; }
  if (!ready) return refuse('transcription_unavailable');
  if ((declared(inner?.fileLength) ?? 0) > LIMITS.MAX_AUDIO_BYTES) return refuse('too_large');
  if ((declared(inner?.seconds) ?? 0) > LIMITS.MAX_AUDIO_SECONDS) return refuse('too_long');
  if (stale) return refuse('stale');
  let bytes;
  try {
    const buf = await withTimeout(
      mod.downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage }),
      DOWNLOAD_TIMEOUT_MS,
      'audio download',
    );
    bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  } catch {
    return refuse('transcription_failed');
  }
  if (bytes.length > LIMITS.MAX_AUDIO_BYTES) return refuse('too_large');
  if (!bytes.length) return refuse('transcription_failed');
  let result = null;
  try { result = await transcriber.transcribe(bytes); } catch { result = null; }
  if (result?.ok && typeof result.text === 'string' && result.text.trim()) return { transcript: result.text.trim(), recorded: inner?.ptt === true };
  // Turned off while the note waited its turn: said as such, not as a failure.
  return refuse(['too_long', 'too_large', 'transcription_disabled'].includes(result?.reason) ? result.reason : 'transcription_failed');
}

/**
 * Turn an accepted message into the parts of an InboundMessage (never a JID).
 * A transcribed voice note: `text` is VOICE_MARKER + the transcript, then "\n" + the caption when
 * there is one (the transcript first when the text is cut), and `voice: true`; `audioFile: true` when
 * it is an audio file rather than a note recorded in WhatsApp (its words may be anyone's: the bridge
 * treats it like a picture).
 * @returns {Promise<{text:string, images:Array, unsupported:null|{type:string, reason?:string}, forwarded:boolean,
 *   quoted:null|{id:string,text:string,fromBot:boolean}, voice:boolean, audioFile:boolean}>}
 */
export async function extractInbound(msg, { mod, sock, logger, sentIds, described, text, transcriber = null, audioStale = false }) {
  const d = described;
  let body = String(text ?? d.text ?? '').slice(0, LIMITS.MAX_INBOUND_TEXT);
  const ctx = d.contextInfo;
  const forwarded = !!(ctx && (ctx.isForwarded || Number(ctx.forwardingScore) > 0));
  let quoted = null;
  if (ctx?.quotedMessage && typeof ctx.stanzaId === 'string' && MSG_ID_RE.test(ctx.stanzaId)) {
    quoted = {
      id: ctx.stanzaId,
      text: quotedText(mod, ctx.quotedMessage).slice(0, QUOTED_MAX),
      fromBot: !!sentIds?.has?.(ctx.stanzaId),
    };
  }
  const images = [];
  let unsupported = null;
  let voice = false;
  let audioFile = false;
  if (d.kind === 'unsupported') unsupported = { type: d.unsupportedType };
  if (d.kind === 'audio') {
    const audio = await readAudio(msg, { mod, sock, logger, inner: d.inner, transcriber, stale: audioStale });
    if (audio.transcript) {
      const caption = String(text ?? d.text ?? '');
      body = `${VOICE_MARKER} ${audio.transcript}${caption.trim() ? `\n${caption}` : ''}`.slice(0, LIMITS.MAX_INBOUND_TEXT);
      voice = true;
      audioFile = !audio.recorded;
    } else {
      // The same unsupported-audio shape as before, with why; a caption still gets through.
      unsupported = audio.unsupported;
    }
  }
  if (d.kind === 'image') {
    const mime = String(d.inner?.mimetype || '').split(';')[0].trim().toLowerCase();
    const declared = Number(d.inner?.fileLength ?? 0);
    if (!IMAGE_TYPES.has(mime)) unsupported = { type: 'image', reason: 'format' };
    else if (declared > LIMITS.MAX_IMAGE_BYTES) unsupported = { type: 'image', reason: 'too_large' };
    else {
      try {
        const buf = await withTimeout(
          mod.downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock?.updateMediaMessage }),
          DOWNLOAD_TIMEOUT_MS,
          'image download',
        );
        const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
        const sniffed = sniffImage(bytes);
        if (bytes.length > LIMITS.MAX_IMAGE_BYTES) unsupported = { type: 'image', reason: 'too_large' };
        else if (!sniffed) unsupported = { type: 'image', reason: 'format' };
        else images.push({ base64: bytes.toString('base64'), mediaType: sniffed, bytes: bytes.length });
      } catch {
        unsupported = { type: 'image', reason: 'download_failed' };
      }
    }
  }
  return { text: body, images, unsupported, forwarded, quoted, voice, audioFile };
}

/**
 * The sendMessage content for a file prepared by local-file.js (prepareLocalFile): a document
 * (mimetype + fileName, the caption when there is one), a photo or a video (the caption), or audio
 * (never a caption, never a voice note). `jpegThumbnail: null` keeps Baileys from building a preview,
 * which for a video means running FFmpeg through a shell: SynaBun never decodes the file it sends.
 */
export function fileMessage(file) {
  const caption = typeof file?.caption === 'string' && file.caption ? { caption: file.caption } : {};
  switch (file?.type) {
    case 'image': return { image: file.data, mimetype: file.mimetype, jpegThumbnail: null, ...caption };
    case 'video': return { video: file.data, mimetype: file.mimetype, jpegThumbnail: null, ...caption };
    case 'audio': return { audio: file.data, mimetype: file.mimetype, ptt: false };
    default: return { document: file.data, mimetype: file.mimetype, fileName: file.fileName || 'file', ...caption };
  }
}

/** The minimal message Baileys needs to quote an owner message in a reply. */
export function quotableCopy(msg, d) {
  const text = d?.text || '';
  return {
    key: { remoteJid: msg.key.remoteJid, fromMe: !!msg.key.fromMe, id: msg.key.id, ...(msg.key.participant ? { participant: msg.key.participant } : {}) },
    message: { conversation: text.slice(0, QUOTED_MAX) },
    messageTimestamp: msg.messageTimestamp,
  };
}
