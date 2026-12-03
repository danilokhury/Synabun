// ── Discover: reading a repository archive ──
// GitHub serves a repository at one commit as a ZIP whose comment is that commit's full id, with every file under
// one folder (`<repo>-<commit>/`). This reads such an archive as a list of paths and reads single files out of it,
// bounded: nothing is unpacked to disk, no file is inflated past the limit the caller names, every file read is
// checked against the size and checksum the archive states for it, and a link is never followed (a link's entry is
// listed as a link and refused by whoever stages a folder that holds one).
//
// The archive is untrusted input: a name that climbs out, is absolute, or repeats is listed as `unsafe` and read by
// nobody.
//
// A plugin archive of the Antigravity marketplaces (lib/skills/discover-antigravity.js) is another shape: no top
// folder, no commit (its pin is the SHA-256 of the archive itself, checked by the caller before this reads it).
// `openFlatArchive` reads that shape with the same reader and the same rules, plus a limit on what the archive says
// it unpacks to.

import { crc32, inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';

export const ARCHIVE_LIMITS = Object.freeze({ maxEntries: 20000, maxPathChars: 1024 });

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const COMMIT_RE = /^[a-f0-9]{40}$/;
/** Text without the byte-order mark some editors put first. */
export const stripBom = (text) => (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);

function pathProblem(rel) {
  if (!rel || rel.length > ARCHIVE_LIMITS.maxPathChars) return true;
  if (rel.includes('\0') || rel.includes('\\') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return true;
  return rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..');
}

/**
 * @param {Buffer} bytes the archive
 * @returns {{ commit: string, sha256: string, bytes: number, files: Map<string, object>, list: object[], dirs: Set<string>,
 *   has: (path: string) => boolean, under: (prefix: string) => object[], read: (path: string, maxBytes: number) => Buffer,
 *   readText: (path: string, maxBytes: number) => string|null }}
 *   `files`: path → { path, size, crc, executable, link, unsafe }
 * @throws 413 catalog_incomplete when it is not a complete archive of one commit
 */
export function openArchive(bytes) { return readArchive(bytes, { flat: false, maxEntries: ARCHIVE_LIMITS.maxEntries, maxUnpackedBytes: Infinity }); }

/**
 * An archive whose files are at its top: no folder around them and no commit. The same object as openArchive gives
 * (with `commit: null`), under the limits the caller names.
 * @param {Buffer} bytes
 * @param {{ maxEntries?: number, maxUnpackedBytes?: number }} [o] how many entries it may list, and how many bytes
 *   its files may say they unpack to together (refused before anything is inflated)
 * @throws 413 catalog_incomplete (not a readable archive), 413 source_limit (past a limit)
 */
export function openFlatArchive(bytes, { maxEntries = ARCHIVE_LIMITS.maxEntries, maxUnpackedBytes = Infinity } = {}) {
  return readArchive(bytes, { flat: true, maxEntries, maxUnpackedBytes });
}

function readArchive(bytes, { flat, maxEntries, maxUnpackedBytes }) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 22) fail(413, 'catalog_incomplete', 'The complete upstream archive could not be read.');
  let zip;
  let entries;
  try { zip = new AdmZip(bytes); entries = zip.getEntries(); } catch { fail(413, 'catalog_incomplete', 'The complete upstream archive could not be read.'); }
  const commit = flat ? null : String(zip.getZipComment() || '').trim();
  if (!flat && !COMMIT_RE.test(commit)) fail(413, 'catalog_incomplete', 'The upstream archive does not say which commit it is.');
  if (!entries.length) fail(413, 'catalog_incomplete', 'The complete upstream archive could not be read.');
  if (entries.length > maxEntries) fail(413, flat ? 'source_limit' : 'catalog_incomplete', flat ? 'The archive lists more files than its limit.' : 'The complete upstream archive could not be read.');

  // One top folder, the same for every entry (a flat archive has none: its names are the paths).
  const first = flat ? null : String(entries[0].entryName).split('/')[0];
  let unpacked = 0;
  const files = new Map();
  const dirs = new Set();
  const raw = new Map();
  for (const entry of entries) {
    const name = String(entry.entryName);
    const slash = flat ? -1 : name.indexOf('/');
    if (!flat && (slash < 0 || name.slice(0, slash) !== first)) fail(413, 'catalog_incomplete', 'The upstream archive is not one repository folder.');
    const rel = name.slice(slash + 1).replace(/\/$/, '');
    if (!rel) continue;
    if (!entry.isDirectory) {
      unpacked += entry.header.size >>> 0;
      if (unpacked > maxUnpackedBytes) fail(413, 'source_limit', 'The archive unpacks to more than its limit.');
    }
    if (entry.isDirectory) { if (!pathProblem(rel)) dirs.add(rel); continue; }
    const mode = entry.header.attr >>> 16;
    const type = mode & 0o170000;
    const link = type === 0o120000;
    const unsafe = pathProblem(rel) || files.has(rel) || (type !== 0 && type !== 0o100000 && !link);
    if (files.has(rel)) { files.get(rel).unsafe = true; continue; }
    files.set(rel, { path: rel, size: entry.header.size >>> 0, crc: entry.header.crc >>> 0, executable: !link && (mode & 0o111) !== 0, link, unsafe });
    raw.set(rel, entry);
    let parent = rel;
    while (parent.includes('/')) { parent = parent.slice(0, parent.lastIndexOf('/')); if (dirs.has(parent)) break; dirs.add(parent); }
  }
  const list = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  function read(path, maxBytes) {
    const meta = files.get(path);
    const entry = raw.get(path);
    if (!meta || !entry || meta.unsafe || meta.link) fail(422, 'unsafe_source', 'The source has no such regular file.');
    if (meta.size > maxBytes) fail(413, 'source_limit', 'A file of the source is larger than its limit.');
    let out;
    try {
      const packed = entry.getCompressedData();
      if (entry.header.method === 0) out = Buffer.from(packed);
      else if (entry.header.method === 8) out = inflateRawSync(packed, { maxOutputLength: Math.max(1, maxBytes) });
      else fail(422, 'unsafe_source', 'The source uses a compression this reader does not read.');
    } catch (err) {
      if (err?.code === 'unsafe_source' || err?.code === 'source_limit') throw err;
      if (err?.code === 'ERR_BUFFER_TOO_LARGE') fail(413, 'source_limit', 'A file of the source is larger than its limit.');
      fail(409, 'source_changed', 'A file of the upstream archive does not read back.');
    }
    if (out.length !== meta.size || (crc32(out) >>> 0) !== meta.crc) fail(409, 'source_changed', 'A file of the upstream archive does not match its checksum.');
    return out;
  }
  /** A file as UTF-8 text, or null when it is missing, too large, a link or not text. */
  function readText(path, maxBytes) {
    const meta = files.get(path);
    if (!meta || meta.unsafe || meta.link || meta.size > maxBytes) return null;
    let out;
    try { out = read(path, maxBytes); } catch { return null; }
    if (out.includes(0)) return null;
    try { return stripBom(new TextDecoder('utf-8', { fatal: true }).decode(out)); } catch { return null; }
  }
  const under = (prefix) => {
    const p = prefix ? `${prefix.replace(/\/$/, '')}/` : '';
    return p ? list.filter((f) => f.path.startsWith(p)) : list;
  };
  return {
    commit, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, files, list, dirs,
    has: (path) => files.has(path) && !files.get(path).unsafe && !files.get(path).link,
    under, read, readText,
  };
}

/**
 * What a folder of an archive holds, as one value that changes when any of its files does: its paths, sizes,
 * checksums and executable bits (read from the archive's own list, so nothing is inflated to compute it).
 */
export function folderMark(files, prefix) {
  const cut = prefix ? prefix.length + 1 : 0;
  const hash = createHash('sha256');
  for (const f of files) hash.update(`${f.path.slice(cut)}\0${f.size}\0${f.crc}\0${f.executable ? 'x' : '-'}\0${f.link ? 'l' : '-'}\n`);
  return hash.digest('hex');
}
