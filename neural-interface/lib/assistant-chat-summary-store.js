// ═══════════════════════════════════════════
// SynaBun — Assistant chat summary: its files
// ═══════════════════════════════════════════
//
// Beside the chat's journal, in <data>/assistant/<chat>/, and deleted with that folder:
//   summary.json        the current version, with a checksum of itself
//   summary.prev.json   the version before it (used when the current file is damaged)
//   summary-owner.json  the owner's corrections: written by the owner's page alone, never by an update
//   images/             the last images sent in the chat, so that a new provider session can see them
// Every write is a temporary file and a rename, mode 0600. Nothing here makes the chat's folder: a chat that was
// deleted meanwhile does not come back.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIMITS } from './assistant-chat-summary-core.js';

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_NAME = /^[0-9a-f]{16}\.(png|jpg|webp|gif)$/;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// A new session gets four images at most (LIMITS.images); one prompt may bring more.
const KEPT_IMAGES = 12;

const checksum = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const refusal = (code, message, status) => Object.assign(new Error(message), { code, status });

/** `folderOf(id)`: the chat's folder. `rename`: for a test that stops a write half way. */
export function createSummaryStore(folderOf, { rename = renameSync } = {}) {
  const file = (id, name) => join(folderOf(id), name);

  function write(path, value) {
    const temporary = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, value, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      rename(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }
  function read(id, name) {
    try {
      const kept = JSON.parse(readFileSync(file(id, name), 'utf8'));
      return kept?.summary && kept.checksum === checksum(kept.summary) ? kept.summary : null;
    } catch { return null; }
  }

  function dropOldImages(id, fresh) {
    try {
      const folder = file(id, 'images');
      const old = readdirSync(folder).filter((name) => IMAGE_NAME.test(name) && !fresh.has(name)).map((name) => ({ name, at: lstatSync(join(folder, name)).mtimeMs })).sort((a, b) => b.at - a.at);
      for (const { name } of old.slice(Math.max(0, KEPT_IMAGES - fresh.size))) rmSync(join(folder, name), { force: true });
    } catch { /* the next image tries again */ }
  }

  return {
    /** The versions that can be read, the newest first. */
    versions(id) { return ['summary.json', 'summary.prev.json'].map((name) => read(id, name)).filter(Boolean); },
    /** → whether it was written. The version that was there stays as the previous one, unless it was damaged. */
    save(id, summary) {
      try {
        const current = file(id, 'summary.json');
        if (!existsSync(folderOf(id))) return false;
        if (read(id, 'summary.json')) write(file(id, 'summary.prev.json'), readFileSync(current, 'utf8'));
        write(current, `${JSON.stringify({ checksum: checksum(summary), summary }, null, 1)}\n`);
        return true;
      } catch { return false; }
    },
    corrections(id) {
      try {
        const kept = JSON.parse(readFileSync(file(id, 'summary-owner.json'), 'utf8'));
        if (typeof kept?.text === 'string' && Number.isInteger(kept.revision)) return { text: kept.text, revision: kept.revision, updatedAt: kept.updatedAt || null };
        throw new Error('not corrections');
      } catch (error) { return { text: '', revision: 0, updatedAt: null, ...(error?.code === 'ENOENT' ? {} : { unreadable: true }) }; }
    },
    /** `revision`: the one the page showed; another window's save in between is never overwritten (409). */
    saveCorrections(id, text, { revision, at }) {
      if (typeof text !== 'string' || text.length > LIMITS.correctionsChars) throw refusal('CORRECTIONS_TOO_LONG', `Corrections hold at most ${LIMITS.correctionsChars} characters.`, 400);
      const known = this.corrections(id);
      if (Number(revision) !== known.revision) throw refusal('SUMMARY_CHANGED', 'The corrections changed in another window. Load them again.', 409);
      const path = file(id, 'summary-owner.json');
      if (known.unreadable) { try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* it is replaced */ } }
      const next = { text, revision: known.revision + 1, updatedAt: at };
      write(path, `${JSON.stringify(next, null, 1)}\n`);
      return next;
    },
    /** The images of one prompt → the file names the journal keeps for them (an unusable one is left out). */
    saveImages(id, images) {
      const names = [];
      for (const image of Array.isArray(images) ? images : []) {
        const extension = IMAGE_TYPES[String(image?.mediaType || image?.media_type || '').toLowerCase()];
        const bytes = extension && typeof image.base64 === 'string' ? Buffer.from(image.base64, 'base64') : null;
        if (!bytes?.length || bytes.length > MAX_IMAGE_BYTES) continue;
        const name = `${randomBytes(8).toString('hex')}.${extension}`;
        try {
          mkdirSync(file(id, 'images'), { recursive: true, mode: 0o700 });
          writeFileSync(join(file(id, 'images'), name), bytes, { mode: 0o600, flag: 'wx' });
          names.push(name);
        } catch { /* the prompt goes on without a stored copy */ }
      }
      if (names.length) dropOldImages(id, new Set(names));
      return names;
    },
    hasImage(id, name) {
      if (!IMAGE_NAME.test(String(name ?? ''))) return false;
      try { return lstatSync(join(file(id, 'images'), name)).isFile(); } catch { return false; }
    },
    readImage(id, name) {
      if (!this.hasImage(id, name)) return null;
      const extension = name.split('.').at(-1);
      try { return { base64: readFileSync(join(file(id, 'images'), name)).toString('base64'), mediaType: Object.keys(IMAGE_TYPES).find((type) => IMAGE_TYPES[type] === extension) }; } catch { return null; }
    },
  };
}
