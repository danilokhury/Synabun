// ── Discover: art, kept locally ──
// The store never shows an image from another site. An item's icon (and its screenshots, where a source has them)
// is read out of the pinned archive at refresh, a publisher's avatar is fetched once from GitHub's avatar host, and
// both are kept in a local cache the art routes serve. An image is what its bytes say it is, never what a manifest
// or an extension says: PNG, JPEG, GIF and WebP by their signatures, with the pixel size read from their headers and
// capped; SVG only when it is nothing but drawing (an allow-list of elements, no script, no event attribute, no
// reference outside itself), and refused otherwise. Whatever is served goes out with a content type that is ours,
// `nosniff`, and a policy that runs no script even when the address is opened as a page.
//
// The file a cache entry lives in is named by SynaBun (an item's id, an owner's name by shape), never by a path a
// manifest gave.

import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalInside, readConfinedFile, replaceFileAtomic } from '../confined-fs.js';

export const ART_LIMITS = Object.freeze({
  iconBytes: 1024 * 1024, iconPixels: 2048,
  screenshotBytes: 4 * 1024 * 1024, screenshotPixels: 4096,
  svgBytes: 256 * 1024,
  screenshots: 6,
});
export const ART_MIME = Object.freeze({ png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' });

const stripBom = (text) => (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);

/** The headers every piece of art is served with. */
export function artHeaders(type) {
  return {
    'Content-Type': ART_MIME[type],
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened as a page of its own runs nothing and loads nothing; an <img> never ran it anyway.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Disposition': `inline; filename="art.${type === 'jpeg' ? 'jpg' : type}"`,
    'Cache-Control': 'private, max-age=3600',
  };
}

// The elements a drawing is made of. Anything else (script, foreignObject, a, animation that can rewrite a link,
// iframe, audio…) makes the file something this cache does not keep.
const SVG_ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'lineargradient',
  'radialgradient', 'stop', 'clippath', 'mask', 'use', 'symbol', 'title', 'desc', 'text', 'tspan', 'pattern', 'filter', 'style',
  'fegaussianblur', 'feoffset', 'feblend', 'fecolormatrix', 'fecomposite', 'feflood', 'femerge', 'femergenode', 'fedropshadow',
  'fecomponenttransfer', 'fefunca', 'fefuncr', 'fefuncg', 'fefuncb', 'femorphology', 'feturbulence', 'fedisplacementmap', 'metadata']);

/** Why an SVG is not kept, or null when it is only a drawing. */
export function svgProblem(bytes) {
  if (bytes.length > ART_LIMITS.svgBytes) return 'too large';
  if (bytes.includes(0)) return 'not text';
  let text;
  try { text = stripBom(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return 'not UTF-8'; }
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) return 'a document type or an entity';
  if (/<!\[CDATA\[/i.test(text)) return 'a CDATA section';
  const body = text.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*<\?xml[^>]*\?>/i, '');
  if (/<!--|<\?/.test(body)) return 'a comment or an instruction that does not close';
  if (!/^\s*<svg[\s>]/i.test(body)) return 'not an svg element';
  for (const m of body.matchAll(/<\/?\s*([A-Za-z][\w:.-]*)/g)) {
    if (!SVG_ELEMENTS.has(m[1].toLowerCase())) return `the element <${m[1].slice(0, 40)}>`;
  }
  if (/[\s"'/]on[a-z]+\s*=/i.test(body)) return 'an event attribute';
  if (/javascript:|vbscript:|data:(?!image\/(?:png|jpeg|gif|webp);base64,)/i.test(body)) return 'a script or data address';
  if (/&#|&[a-z]+;/i.test(body.replace(/&(?:amp|lt|gt|quot|apos);/g, ''))) return 'a character reference';
  // A reference stays inside the file: #id, or an embedded raster image.
  for (const m of body.matchAll(/(?:xlink:href|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!(value.startsWith('#') || /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]*$/.test(value))) return 'a reference outside the file';
  }
  if (/url\(\s*(?!["']?#)/i.test(body)) return 'a url() outside the file';
  if (/@import|expression\s*\(|behavior\s*:|-moz-binding/i.test(body)) return 'a style that loads or runs something';
  if (/attributeName\s*=\s*["']?[^"'>\s]*href/i.test(body)) return 'an animated link';
  return null;
}

function pngSize(b) {
  if (b.length < 33 || b.readUInt32BE(12) !== 0x49484452) return null;   // IHDR first
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
function gifSize(b) { return b.length < 13 ? null : { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }; }
function jpegSize(b) {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xFF) return null;
    const marker = b[at + 1];
    if (marker === 0xFF) { at += 1; continue; }
    if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) { at += 2; continue; }
    const length = b.readUInt16BE(at + 2);
    if (length < 2) return null;
    // A start-of-frame marker carries the size (all but the tables and the arithmetic conditioning marker).
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) return { height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) };
    at += 2 + length;
  }
  return null;
}
function webpSize(b) {
  if (b.length < 30) return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return (b[23] === 0x9D && b[24] === 0x01 && b[25] === 0x2A) ? { width: b.readUInt16LE(26) & 0x3FFF, height: b.readUInt16LE(28) & 0x3FFF } : null;
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2F) return null;
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3FFF), height: 1 + ((bits >>> 14) & 0x3FFF) };
  }
  return null;
}

/**
 * What an image is, by its bytes.
 * @param {Buffer} bytes
 * @param {'icon'|'screenshot'|'avatar'} [use]
 * @returns {{ ok: true, type: string, width: number|null, height: number|null } | { ok: false, reason: string }}
 */
export function inspectArt(bytes, use = 'icon') {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return { ok: false, reason: 'empty' };
  const maxBytes = use === 'screenshot' ? ART_LIMITS.screenshotBytes : ART_LIMITS.iconBytes;
  const maxPixels = use === 'screenshot' ? ART_LIMITS.screenshotPixels : ART_LIMITS.iconPixels;
  if (bytes.length > maxBytes) return { ok: false, reason: 'too large' };
  let type = null;
  let size = null;
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) { type = 'png'; size = pngSize(bytes); }
  else if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) { type = 'jpeg'; size = jpegSize(bytes); }
  else if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) { type = 'gif'; size = gifSize(bytes); }
  else if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') { type = 'webp'; size = webpSize(bytes); }
  if (type) {
    if (!size || !size.width || !size.height) return { ok: false, reason: 'its size cannot be read' };
    if (size.width > maxPixels || size.height > maxPixels) return { ok: false, reason: 'too many pixels' };
    return { ok: true, type, width: size.width, height: size.height };
  }
  // Not a raster image: an SVG, or nothing this cache keeps. A screenshot is never an SVG.
  const head = bytes.toString('latin1', 0, Math.min(bytes.length, 512));
  if (use !== 'screenshot' && /<svg[\s>]/i.test(head)) {
    const why = svgProblem(bytes);
    return why ? { ok: false, reason: `svg: ${why}` } : { ok: true, type: 'svg', width: null, height: null };
  }
  return { ok: false, reason: 'not an image this store shows' };
}

const HEX64 = /^[a-f0-9]{64}$/;
const OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

/**
 * The local cache of art: `<dir>/items/<item id>.<slot>` and `<dir>/avatars/<owner>`. A stored file is checked when
 * it is put and again when it is read (a file changed on disk is served as what it is now, or not at all).
 * `<dir>/remote/<sha256 of an address>.<use>` keeps a picture that was fetched from an address (the Codex plugin
 * catalog's `logoUrl`): fetched the first time its art route is asked (lib/skills/discover-art-lazy.js), served from
 * here from then on, and fetched again once it is old.
 * @param {{ dir: string }} o
 */
export function createArtCache({ dir }) {
  const itemsDir = join(dir, 'items');
  const avatarsDir = join(dir, 'avatars');
  const remoteDir = join(dir, 'remote');
  const remotePath = (key, use) => (HEX64.test(String(key)) && (use === 'icon' || use === 'screenshot') ? join(remoteDir, `${key}.${use}`) : null);
  const slotOK = (slot) => slot === 'icon' || /^shot[0-5]$/.test(slot);
  const itemPath = (itemId, slot) => {
    if (!HEX64.test(String(itemId)) || !slotOK(slot)) return null;
    return join(itemsDir, `${itemId}.${slot}`);
  };
  const avatarPath = (owner) => {
    const name = String(owner || '').toLowerCase();
    return OWNER_RE.test(name) ? join(avatarsDir, name) : null;
  };
  function put(base, path, bytes, use) {
    const seen = inspectArt(bytes, use);
    if (!seen.ok) return { ok: false, reason: seen.reason };
    mkdirSync(base, { recursive: true, mode: 0o700 });
    replaceFileAtomic(canonicalInside(base, path), bytes, { mode: 0o600 });
    return { ok: true, type: seen.type, width: seen.width, height: seen.height, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  function get(base, path, use) {
    let bytes;
    try { bytes = readConfinedFile(base, path, { maxBytes: use === 'screenshot' ? ART_LIMITS.screenshotBytes : ART_LIMITS.iconBytes }); } catch { return null; }
    const seen = inspectArt(bytes, use);
    return seen.ok ? { bytes, type: seen.type, width: seen.width, height: seen.height } : null;
  }
  return {
    dir,
    putItem(itemId, slot, bytes) { const p = itemPath(itemId, slot); return p ? put(itemsDir, p, bytes, slot === 'icon' ? 'icon' : 'screenshot') : { ok: false, reason: 'not an item' }; },
    getItem(itemId, slot) { const p = itemPath(itemId, slot); return p ? get(itemsDir, p, slot === 'icon' ? 'icon' : 'screenshot') : null; },
    dropSlot(itemId, slot) { const p = itemPath(itemId, slot); if (p) { try { rmSync(p, { force: true }); } catch { /* next refresh */ } } },
    /** A fetched picture, kept under the hash of its address. */
    putRemote(key, bytes, use) { const p = remotePath(key, use); return p ? put(remoteDir, p, bytes, use) : { ok: false, reason: 'not a key' }; },
    /** The kept picture of an address when it is younger than `maxAgeMs`, checked again; else null. */
    getRemote(key, use, { maxAgeMs, now = Date.now() }) {
      const p = remotePath(key, use);
      if (!p) return null;
      try { if (now - statSync(p).mtimeMs > maxAgeMs) return null; } catch { return null; }
      return get(remoteDir, p, use);
    },
    /** Kept pictures nobody asked for in `maxAgeMs` leave. */
    pruneRemote({ maxAgeMs, now = Date.now() }) {
      let names = [];
      try { names = readdirSync(remoteDir); } catch { return 0; }
      let removed = 0;
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.(?:icon|screenshot)$/.test(name)) continue;
        try { if (now - statSync(join(remoteDir, name)).mtimeMs > maxAgeMs) { rmSync(join(remoteDir, name), { force: true }); removed++; } } catch { /* next time */ }
      }
      return removed;
    },
    /**
     * The same, bounded by size too and without holding the thread (a remote catalog's pictures are many small
     * files): what nobody fetched in `maxAgeMs` leaves, then the oldest until the folder is under `maxBytes`.
     * @returns {Promise<{ files: number, bytes: number, removed: number }>}
     */
    async pruneRemoteBounded({ maxAgeMs, maxBytes, now = Date.now() }) {
      let names = [];
      try { names = await readdir(remoteDir); } catch { return { files: 0, bytes: 0, removed: 0 }; }
      const rows = [];
      const wanted = names.filter((name) => /^[a-f0-9]{64}\.(?:icon|screenshot)$/.test(name));
      for (let at = 0; at < wanted.length; at += 64) {
        await Promise.all(wanted.slice(at, at + 64).map(async (name) => { try { const st = await stat(join(remoteDir, name)); rows.push({ name, at: st.mtimeMs, size: st.size }); } catch { /* gone */ } }));
      }
      rows.sort((a, b) => a.at - b.at);
      let bytes = rows.reduce((n, r) => n + r.size, 0);
      let removed = 0;
      for (const row of rows) {
        if (!(now - row.at > maxAgeMs) && !(bytes > maxBytes)) break;
        try { await rm(join(remoteDir, row.name), { force: true }); bytes -= row.size; removed++; } catch { /* next time */ }
      }
      return { files: rows.length - removed, bytes, removed };
    },
    dropItem(itemId) { for (const slot of ['icon', 'shot0', 'shot1', 'shot2', 'shot3', 'shot4', 'shot5']) { const p = itemPath(itemId, slot); if (p) { try { rmSync(p, { force: true }); } catch { /* next refresh */ } } } },
    putAvatar(owner, bytes) { const p = avatarPath(owner); return p ? put(avatarsDir, p, bytes, 'avatar') : { ok: false, reason: 'not an owner' }; },
    getAvatar(owner) { const p = avatarPath(owner); return p ? get(avatarsDir, p, 'avatar') : null; },
  };
}
