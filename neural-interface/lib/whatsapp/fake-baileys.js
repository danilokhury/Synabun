// Fake Baileys runtime for tests and SYNABUN_WHATSAPP_FAKE=1. Exports the same
// names as connector/entry.mjs, with a socket that implements exactly the
// surface baileys-adapter.js and host-core.js use, plus `fake`: a controller
// that plays the phone side (scan, inbound from the owner or a stranger, text,
// image or voice note, disconnect by reason name, forbidden, crash), closes the socket
// with the errors Baileys 7.0.0-rc14 builds (a stream error, a WebSocket
// error, a connection failure), can make socket construction throw, and
// records every outgoing call so tests can assert who the host talked to.
// It also plays the two places a WhatsApp Web version comes from (webFetch: the
// sw.js of WhatsApp Web; fetchLatestBaileysVersion: Baileys' file on GitHub) and
// a WhatsApp that refuses a version below `minRevision` with 405.
//
// Module state is per process: call fake.reset() between tests.

import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { FALLBACK_CODEC } from './auth-store.js';

export const BAILEYS_VERSION = 'fake';

// Same shape as Baileys' TypeScript numeric enum (408 reverse-maps to timedOut).
export const DisconnectReason = (() => {
  const r = {};
  for (const [name, code] of [
    ['connectionClosed', 428], ['connectionLost', 408], ['connectionReplaced', 440], ['timedOut', 408],
    ['loggedOut', 401], ['badSession', 500], ['restartRequired', 515], ['multideviceMismatch', 411],
    ['forbidden', 403], ['unavailableService', 503],
  ]) {
    r[name] = code;
    r[code] = name;
  }
  return Object.freeze(r);
})();

export const Browsers = Object.freeze({
  ubuntu: (browser) => ['Ubuntu', browser, '22.04.4'],
  macOS: (browser) => ['Mac OS', browser, '14.4.1'],
  baileys: (browser) => ['Baileys', browser, '6.5.0'],
  windows: (browser) => ['Windows', browser, '10.0.22631'],
  appropriate: (browser) => ['Mac OS', browser, '14.4.1'],
});

export const BufferJSON = FALLBACK_CODEC;

export const proto = Object.freeze({
  Message: Object.freeze({
    AppStateSyncKeyData: Object.freeze({ fromObject: (o) => ({ ...o, revivedByProto: true }) }),
    encode: (m) => ({ finish: () => Buffer.from(JSON.stringify(m ?? {})) }),
    decode: (b) => JSON.parse(Buffer.from(b).toString('utf8')),
    fromObject: (o) => o,
  }),
});

export function initAuthCreds() {
  const kp = () => ({ public: randomBytes(32), private: randomBytes(32) });
  return {
    noiseKey: kp(),
    pairingEphemeralKeyPair: kp(),
    signedIdentityKey: kp(),
    signedPreKey: { keyPair: kp(), signature: randomBytes(64), keyId: 1 },
    registrationId: 1 + Math.floor(Math.random() * 16000),
    advSecretKey: randomBytes(32).toString('base64'),
    processedHistoryMessages: [],
    nextPreKeyId: 1,
    firstUnuploadedPreKeyId: 1,
    accountSyncCounter: 0,
    accountSettings: { unarchiveChats: false },
    registered: false,
    pairingCode: undefined,
    lastPropHash: undefined,
    routingInfo: undefined,
  };
}

export function jidDecode(jid) {
  const sepIdx = typeof jid === 'string' ? jid.indexOf('@') : -1;
  if (sepIdx < 0) return undefined;
  const server = jid.slice(sepIdx + 1);
  const userCombined = jid.slice(0, sepIdx);
  const [userAgent, device] = userCombined.split(':');
  const [user, agent] = userAgent.split('_');
  return { server, user, domainType: server === 'lid' ? 1 : agent ? parseInt(agent, 10) : 0, device: device ? +device : undefined };
}

export function jidNormalizedUser(jid) {
  const result = jidDecode(jid);
  if (!result) return '';
  const { user, server } = result;
  return `${user || ''}@${server === 'c.us' ? 's.whatsapp.net' : server}`;
}

export function normalizeMessageContent(content) {
  if (!content) return undefined;
  for (let i = 0; i < 5; i++) {
    const inner = content?.ephemeralMessage || content?.viewOnceMessage || content?.documentWithCaptionMessage
      || content?.viewOnceMessageV2 || content?.viewOnceMessageV2Extension || content?.editedMessage
      || content?.associatedChildMessage || content?.groupStatusMessage || content?.groupStatusMessageV2;
    if (!inner) break;
    content = inner.message;
  }
  return content;
}

export function getContentType(content) {
  if (!content) return undefined;
  return Object.keys(content).find((k) => (k === 'conversation' || k.includes('Message')) && k !== 'senderKeyDistributionMessage');
}

export async function downloadMediaMessage(message, _type, _options, ctx) {
  const content = normalizeMessageContent(message?.message);
  const media = content?.imageMessage || content?.audioMessage;
  if (!media) throw new Error('not a media message');
  state.downloads += 1;
  // A download that never answers (the adapter's 30 s timeout).
  if (media.fakeHang) return new Promise(() => {});
  if (media.fakeFail) {
    if (ctx?.reuploadRequest) await ctx.reuploadRequest(message);
    throw Object.assign(new Error('fake download failed'), { status: 404 });
  }
  return Buffer.from(media.fakeData || []);
}

// What a socket names when its config carries no version (Baileys' own default).
export const DEFAULT_VERSION = Object.freeze([2, 3000, 1027934701]);

/** Baileys rc14: on any failure it RETURNS its built-in version with isLatest false; it never throws. */
export async function fetchLatestBaileysVersion() {
  state.versionFetches += 1;
  if (state.latestHang) return new Promise(() => {});
  if (state.latestFail) return { version: [...DEFAULT_VERSION], isLatest: false, error: new Error('fake fetch failure') };
  return { version: [...state.latestVersion], isLatest: true };
}

/**
 * fetch() for https://web.whatsapp.com/sw.js, scripted: `webRevision` is the revision the script names,
 * `webBody` replaces the whole text, `webStatus` the HTTP status (a number, or a list: one per request),
 * `webFail` is 'network' (the request rejects) or 'hang' (it never answers until it is aborted),
 * `webDelayMs` holds every answer back that long.
 * While `webStrict` is on, a browser User-Agent without sec-fetch-site is answered 400, as WhatsApp Web does.
 */
async function webFetch(url, init = {}) {
  state.webFetches += 1;
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = String(v);
  state.webRequests.push({ url: String(url), method: init.method || 'GET', headers });
  if (state.webDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.webDelayMs));
  if (state.webFail === 'network') throw new TypeError('fetch failed');
  if (state.webFail === 'hang') {
    return new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })), { once: true });
    });
  }
  const scripted = Array.isArray(state.webStatus) ? state.webStatus.shift() ?? 200 : state.webStatus;
  const status = state.webStrict && headers['user-agent'] && !headers['sec-fetch-site'] ? 400 : scripted;
  if (status !== 200) return new Response('<html>refused</html>', { status, headers: { 'content-type': 'text/html' } });
  // The revision sits inside a JSON string of the real script: its quotes are escaped.
  const body = state.webBody ?? `"use strict";self.__swData=JSON.parse(/*BTDS*/"{\\"dynamic_data\\":{\\"SiteData\\":{\\"client_revision\\":${state.webRevision},\\"push_phase\\":\\"C3\\"}}}");`;
  return new Response(body, { status: 200, headers: { 'content-type': 'application/x-javascript; charset=utf-8' } });
}

export function makeCacheableSignalKeyStore(store) {
  return {
    get: async (type, ids) => store.get(type, ids),
    set: async (data) => store.set(data),
    clear: async () => store.clear?.(),
  };
}

// ── Scripted world ──

const state = {
  sockets: [],
  sent: [],
  presence: [],
  reads: [],
  pairingRequests: [],
  logouts: 0,
  versionFetches: 0,        // fetchLatestBaileysVersion calls (the GitHub source)
  ignoredByJid: 0,
  latestVersion: [2, 3000, 1027934701],
  latestFail: false,        // the GitHub source fails the way Baileys reports it (isLatest: false)
  latestHang: false,        // …or never answers
  webFetches: 0,            // requests for WhatsApp Web's sw.js (the live source)
  webRequests: [],          // their url, method and headers
  webRevision: 1027934701,  // the client_revision that script names
  webBody: null,            // or its whole text
  webStatus: 200,
  webFail: null,            // 'network' | 'hang'
  webDelayMs: 0,
  webStrict: true,
  minRevision: 0,           // WhatsApp refuses (405) a socket whose version is below this revision
  refusedVersions: 0,       // sockets it refused that way
  failNextSend: false,
  failSockets: 0,           // makeWASocket throws this many more times
  socketFailures: 0,
  downloads: 0,             // downloadMediaMessage calls (a refused voice note is never downloaded)
  seq: 0,
  account: { pn: '15550001111', lid: '99887766554433', name: 'Fake Account' },
  people: {
    owner: { pn: '15550003333', lid: '55443322110099' },
    stranger: { pn: '15550002222', lid: '11223344556677' },
  },
};

function boom(statusCode, message = 'fake disconnect', data = undefined) {
  const err = new Error(message);
  err.isBoom = true;
  err.output = { statusCode, payload: { statusCode, message } };
  if (data !== undefined) err.data = data;
  return err;
}

function userOf(jid) {
  return jidDecode(jid)?.user || null;
}

/** Message ids without long digit runs, so tests can grep events for phone numbers. */
function randomLetters(n) {
  return [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
}

function makeSocket(config) {
  const ev = new EventEmitter();
  const ws = new EventEmitter();
  ev.setMaxListeners(50);
  ws.setMaxListeners(50);
  const creds = config.auth.creds;
  let closed = false;
  let qrCount = 0;

  const sock = {
    type: 'md',
    ws,
    ev,
    config,
    authState: { creds, keys: config.auth.keys },
    get user() { return creds.me; },
    get closed() { return closed; },
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid) => {
          const user = userOf(lid);
          const who = [state.account, ...Object.values(state.people)].find((p) => p.lid === user);
          return who ? `${who.pn}@s.whatsapp.net` : null;
        },
        getLIDForPN: async (pn) => {
          const user = userOf(pn);
          const who = [state.account, ...Object.values(state.people)].find((p) => p.pn === user);
          return who ? `${who.lid}@lid` : null;
        },
      },
    },
    sendMessage: async (jid, content, options) => {
      if (closed) throw boom(428, 'Connection Closed');
      if (state.failNextSend) {
        state.failNextSend = false;
        throw new Error('fake send failure');
      }
      const id = `FAKEOUT${++state.seq}`;
      // A file (whatsapp_send_file): what Baileys would upload, recorded by size and hash, never the bytes.
      const media = ['document', 'image', 'video', 'audio'].find((key) => content && Buffer.isBuffer(content[key])) || null;
      state.sent.push({
        jid,
        kind: content?.react ? 'react' : content?.text !== undefined ? 'text' : media || 'other',
        text: content?.text,
        react: content?.react ? { text: content.react.text, keyId: content.react.key?.id, keyJid: content.react.key?.remoteJid } : undefined,
        linkPreview: content?.linkPreview,
        quotedId: options?.quoted?.key?.id ?? null,
        ...(media ? {
          file: {
            bytes: content[media].length,
            sha256: createHash('sha256').update(content[media]).digest('hex'),
            mimetype: content.mimetype ?? null,
            fileName: content.fileName ?? null,
            caption: content.caption ?? null,
            ptt: content.ptt ?? null,
            keys: Object.keys(content).sort(),
            jpegThumbnail: Object.hasOwn(content, 'jpegThumbnail') ? content.jpegThumbnail : 'absent',
          },
        } : {}),
        at: Date.now(),
      });
      const message = content?.react ? { reactionMessage: content.react }
        : media ? { [`${media}Message`]: { mimetype: content.mimetype ?? null, fileLength: content[media].length, ...(content.fileName ? { fileName: content.fileName } : {}), ...(content.caption ? { caption: content.caption } : {}) } }
          : { extendedTextMessage: { text: content?.text ?? '' } };
      return { key: { remoteJid: jid, fromMe: true, id }, message, messageTimestamp: Math.floor(Date.now() / 1000) };
    },
    requestPairingCode: async (phone) => {
      state.pairingRequests.push(phone);
      creds.pairingCode = 'FAKE2345';
      creds.me = { id: `${phone}@s.whatsapp.net`, name: '~' };
      ev.emit('creds.update', creds);
      return creds.pairingCode;
    },
    logout: async () => {
      state.logouts += 1;
      sock.end(boom(401, 'Intentional Logout'));
    },
    end: (error) => {
      if (closed) return;
      closed = true;
      setImmediate(() => {
        ev.emit('connection.update', { connection: 'close', lastDisconnect: { error, date: new Date() } });
        ev.removeAllListeners();
        ws.removeAllListeners();
      });
    },
    sendPresenceUpdate: async (type, jid) => {
      state.presence.push({ type, jid });
    },
    readMessages: async (keys) => {
      for (const k of keys) state.reads.push({ id: k.id, jid: k.remoteJid });
    },
    updateMediaMessage: async (m) => m,
    emitQr() {
      if (closed) return;
      qrCount += 1;
      const b64 = () => randomBytes(32).toString('base64');
      ev.emit('connection.update', { qr: `https://wa.me/settings/linked_devices#2@FAKEref${qrCount}${randomBytes(12).toString('base64')},${b64()},${b64()},${b64()},1` });
    },
  };

  process.nextTick(() => {
    if (closed) return;
    ev.emit('connection.update', { connection: 'connecting', receivedPendingNotifications: false, qr: undefined });
    // An outdated WhatsApp Web version: the server answers the login with <failure reason="405">.
    const revision = Array.isArray(config.version) ? config.version[2] : DEFAULT_VERSION[2];
    if (state.minRevision && revision < state.minRevision) {
      state.refusedVersions += 1;
      setImmediate(() => sock.end(boom(405, 'Connection Failure', { reason: '405' })));
      return;
    }
    if (creds.me?.id && creds.account) {
      setImmediate(() => {
        if (closed) return;
        ev.emit('creds.update', { me: { ...creds.me } });
        ev.emit('connection.update', { connection: 'open' });
      });
    } else {
      setImmediate(() => sock.emitQr());
    }
  });
  return sock;
}

export function makeWASocket(config) {
  if (state.failSockets > 0) {
    state.failSockets -= 1;
    state.socketFailures += 1;
    throw new Error('fake socket construction failure');
  }
  const sock = makeSocket(config);
  state.sockets.push(sock);
  return sock;
}

function current() {
  const sock = state.sockets[state.sockets.length - 1];
  if (!sock || sock.closed) throw new Error('no open fake socket');
  return sock;
}

function buildContent({ text, image, audio, forwarded, quoted }) {
  const contextInfo = forwarded || quoted
    ? {
      ...(forwarded ? { isForwarded: true, forwardingScore: 1 } : {}),
      ...(quoted ? { stanzaId: quoted.id, quotedMessage: { conversation: quoted.text ?? '' } } : {}),
    }
    : undefined;
  if (audio) {
    // A voice note (ptt, OGG/Opus) or an audio file; `seconds` / `fileLength` are what the message declares
    // (null leaves it out). A caption is not something WhatsApp offers on audio: `text` plays one anyway.
    const data = Buffer.isBuffer(audio.data) ? audio.data : Buffer.from(audio.base64 || '', 'base64');
    return {
      audioMessage: {
        mimetype: audio.mimetype || 'audio/ogg; codecs=opus',
        ptt: audio.ptt !== false,
        ...(audio.seconds === null ? {} : { seconds: audio.seconds ?? 3 }),
        ...(audio.fileLength === null ? {} : { fileLength: audio.fileLength ?? data.length }),
        ...(text ? { caption: text } : {}),
        url: 'https://fake.invalid/media',
        fakeData: data,
        fakeFail: !!audio.fail,
        fakeHang: !!audio.hang,
        ...(contextInfo ? { contextInfo } : {}),
      },
    };
  }
  if (image) {
    const data = Buffer.isBuffer(image.data) ? image.data : Buffer.from(image.base64 || '', 'base64');
    return {
      imageMessage: {
        mimetype: image.mimetype || 'image/jpeg',
        fileLength: image.fileLength ?? data.length,
        caption: text,
        url: 'https://fake.invalid/media',
        fakeData: data,
        fakeFail: !!image.fail,
        ...(contextInfo ? { contextInfo } : {}),
      },
    };
  }
  if (contextInfo) return { extendedTextMessage: { text: text ?? '', contextInfo } };
  return { conversation: text ?? '' };
}

/** Scripted phone actions. Everything returns JSON-safe data. */
export const fake = {
  get state() { return state; },
  get sockets() { return state.sockets; },
  current,
  /** The fetch the adapter uses for WhatsApp Web's sw.js while this runtime is loaded (never the network). */
  webFetch,
  /**
   * Script the version sources and the version WhatsApp accepts: { webRevision, webBody, webStatus,
   * webFail, webDelayMs, webStrict, latestVersion, latestFail, latestHang, minRevision } (only the keys given change).
   */
  setVersions(args = {}) {
    for (const key of ['webRevision', 'webBody', 'webStatus', 'webFail', 'webDelayMs', 'webStrict', 'latestVersion', 'latestFail', 'latestHang', 'minRevision']) {
      if (Object.hasOwn(args, key)) state[key] = Array.isArray(args[key]) ? [...args[key]] : args[key];
    }
    return { ok: true };
  },
  reset() {
    for (const s of state.sockets) { try { s.end(undefined); } catch {} }
    state.sockets = [];
    state.sent = [];
    state.presence = [];
    state.reads = [];
    state.pairingRequests = [];
    state.logouts = 0;
    state.versionFetches = 0;
    state.latestFail = false;
    state.latestHang = false;
    state.webFetches = 0;
    state.webRequests = [];
    state.webRevision = 1027934701;
    state.webBody = null;
    state.webStatus = 200;
    state.webFail = null;
    state.webDelayMs = 0;
    state.webStrict = true;
    state.minRevision = 0;
    state.refusedVersions = 0;
    state.ignoredByJid = 0;
    state.failNextSend = false;
    state.failSockets = 0;
    state.socketFailures = 0;
    state.downloads = 0;
    state.latestVersion = [2, 3000, 1027934701];
    state.seq = 0;
    state.account = { pn: '15550001111', lid: '99887766554433', name: 'Fake Account' };
    state.people = { owner: { pn: '15550003333', lid: '55443322110099' }, stranger: { pn: '15550002222', lid: '11223344556677' } };
  },
  /** The phone scans the QR (or confirms the pairing code): pair-success, then the server asks for a restart. */
  scan({ pn = state.account.pn, lid = state.account.lid, name = state.account.name } = {}) {
    const sock = current();
    const creds = sock.authState.creds;
    state.account = { pn, lid, name };
    creds.me = { id: `${pn}:12@s.whatsapp.net`, lid: `${lid}:12@lid`, name };
    creds.account = { details: 'ZmFrZQ==', accountSignatureKey: randomBytes(32), accountSignature: randomBytes(64), deviceSignature: randomBytes(64) };
    creds.platform = 'fake';
    sock.ev.emit('creds.update', { me: creds.me, account: creds.account, platform: creds.platform });
    sock.ev.emit('connection.update', { isNewLogin: true, qr: undefined });
    sock.end(boom(DisconnectReason.restartRequired, 'restart required'));
    return { ok: true };
  },
  nextQr() {
    current().emitQr();
    return { ok: true };
  },
  /**
   * One incoming message. from: 'self' (the linked account in its own chat),
   * 'self_other' (the linked account writing to a stranger), 'owner' (the
   * dedicated owner), 'stranger'. device: the sender's device (0 = phone).
   * type 'append' plays WhatsApp delivering what it held while the device was
   * offline: the stanza carries `offline` (unless offline: false) and `at`
   * (epoch ms, default now) is when the phone sent it.
   */
  inbound({
    from = 'self', text, image = null, audio = null, device = 0, type = 'notify', addressing = 'pn', id, forwarded = false, quoted = null,
    requestId, noStanza = false, stanzaFrom, content, stub, at = null, offline = null,
  } = {}) {
    const sock = current();
    const creds = sock.authState.creds;
    const me = { pn: userOf(creds.me?.id), lid: userOf(creds.me?.lid) };
    const people = { self: [me, me, true], self_other: [state.people.stranger, me, true], owner: [state.people.owner, state.people.owner, false], stranger: [state.people.stranger, state.people.stranger, false] };
    const [chat, sender, fromMe] = people[from] || people.self;
    const lid = addressing === 'lid';
    const chatJid = lid ? `${chat.lid}@lid` : `${chat.pn}@s.whatsapp.net`;
    const chatAlt = lid ? `${chat.pn}@s.whatsapp.net` : `${chat.lid}@lid`;
    const senderJid = `${lid ? sender.lid : sender.pn}${device ? `:${device}` : ''}@${lid ? 'lid' : 's.whatsapp.net'}`;
    const msgId = id || `FAKEIN${++state.seq}X${randomLetters(8)}`;
    const ts = Math.floor((Number.isFinite(at) ? at : Date.now()) / 1000);
    const msg = {
      key: { remoteJid: chatJid, remoteJidAlt: fromMe ? undefined : chatAlt, fromMe, id: msgId, addressingMode: lid ? 'lid' : 'pn' },
      messageTimestamp: ts,
      pushName: 'fake',
      message: stub ? undefined : content || buildContent({ text, image, audio, forwarded, quoted }),
      ...(stub ? { messageStubType: 1 } : {}),
    };
    const stanzaSender = stanzaFrom || senderJid;
    if (!noStanza) {
      const attrs = { id: msgId, from: stanzaSender, t: String(ts), type: 'text', addressing_mode: lid ? 'lid' : 'pn' };
      if (offline ?? type === 'append') attrs.offline = '1';
      if (fromMe) attrs.recipient = chatJid;
      else if (lid) attrs.sender_pn = `${sender.pn}@s.whatsapp.net`;
      else attrs.sender_lid = `${sender.lid}@lid`;
      sock.ws.emit('CB:message', { tag: 'message', attrs, content: [] });
    }
    // Baileys drops ignored JIDs (by the stanza's `from`) before decrypting.
    if (sock.config.shouldIgnoreJid?.(stanzaSender)) {
      state.ignoredByJid += 1;
      return { id: msgId, ignored: true };
    }
    const payload = { messages: [msg], type };
    if (requestId) payload.requestId = requestId;
    setImmediate(() => { if (!sock.closed) sock.ev.emit('messages.upsert', payload); });
    return { id: msgId, ignored: false };
  },
  /** Close the socket with a DisconnectReason name (or a numeric status such as 405). */
  disconnect(reason = 'connectionLost') {
    const code = typeof reason === 'number' ? reason : DisconnectReason[reason];
    current().end(boom(code ?? 500, `fake ${reason}`));
    return { ok: true };
  },
  forbidden() {
    return fake.disconnect('forbidden');
  },
  /**
   * A <stream:error> the way Baileys rc14 closes on it (getErrorCodeFromStreamError + the
   * CB:stream:error handler): "Stream Errored (<first child tag>)", the code from the node's
   * own `code` attribute, else 440 for <conflict>, else 500; the child node in `data`.
   */
  streamError({ tag = 'unknown', code = null } = {}) {
    const statusCode = Number(code) || (tag === 'conflict' ? DisconnectReason.connectionReplaced : DisconnectReason.badSession);
    const reason = statusCode === DisconnectReason.restartRequired ? 'restart required' : tag;
    current().end(boom(statusCode, `Stream Errored (${reason})`, { tag, attrs: code ? { code: String(code) } : {} }));
    return { ok: true };
  },
  /** A WebSocket error the way mapWebSocketError wraps it: 500 unless getCodeFromWSError places it. */
  wsError({ message = 'socket hang up', code = 500 } = {}) {
    current().end(boom(Number(code) || 500, `WebSocket Error (${message})`, { message }));
    return { ok: true };
  },
  /** A <failure> node (CB:failure): "Connection Failure", its `reason` attribute or 500. */
  connectionFailure({ reason = null } = {}) {
    current().end(boom(Number(reason) || 500, 'Connection Failure', reason ? { reason: String(reason) } : {}));
    return { ok: true };
  },
  /** The next `n` makeWASocket calls throw (a socket that cannot even be built). */
  failNextSocket(n = 1) {
    state.failSockets = Math.max(0, Number(n) || 0);
    return { ok: true };
  },
  crash() {
    setImmediate(() => { throw new Error('fake runtime crash'); });
    return { ok: true };
  },
  failNextSend() {
    state.failNextSend = true;
    return { ok: true };
  },
  /** JSON-safe view of what the host did (used through the __fake op). */
  snapshot() {
    return {
      sockets: state.sockets.length,
      sent: state.sent.map((s) => ({ ...s })),
      presence: state.presence.map((p) => ({ ...p })),
      reads: state.reads.map((r) => ({ ...r })),
      pairingRequests: [...state.pairingRequests],
      logouts: state.logouts,
      socketFailures: state.socketFailures,
      downloads: state.downloads,
      versionFetches: state.versionFetches,
      webFetches: state.webFetches,
      refusedVersions: state.refusedVersions,
      versions: state.sockets.map((s) => (Array.isArray(s.config.version) ? [...s.config.version] : null)),
      ignoredByJid: state.ignoredByJid,
      account: { ...state.account },
      people: JSON.parse(JSON.stringify(state.people)),
    };
  },
  /** Dispatcher for the host's __fake op. */
  control(action, args = {}) {
    const actions = {
      reset: () => (fake.reset(), { ok: true }),
      scan: () => fake.scan(args),
      nextQr: () => fake.nextQr(),
      inbound: () => fake.inbound(args),
      disconnect: () => fake.disconnect(args.reason),
      forbidden: () => fake.forbidden(),
      streamError: () => fake.streamError(args),
      wsError: () => fake.wsError(args),
      connectionFailure: () => fake.connectionFailure(args),
      failNextSocket: () => fake.failNextSocket(args.n ?? 1),
      crash: () => fake.crash(),
      failNextSend: () => fake.failNextSend(),
      setVersions: () => fake.setVersions(args),
      snapshot: () => fake.snapshot(),
      setPeople: () => {
        if (args.owner) state.people.owner = { ...args.owner };
        if (args.stranger) state.people.stranger = { ...args.stranger };
        if (args.account) state.account = { ...state.account, ...args.account };
        return { ok: true };
      },
    };
    const fn = actions[action];
    if (!fn) throw new Error(`unknown fake action '${action}'`);
    return fn();
  },
};
