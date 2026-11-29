// ═══════════════════════════════════════════
// SynaBun — the one way SynaBun changes Claude Code's global config (~/.claude.json)
// ═══════════════════════════════════════════
//
// ~/.claude.json is Claude Code's file, not SynaBun's. Besides the MCP servers SynaBun registers there, it holds the
// sign-in's account record (`oauthAccount`), onboarding state, per-project history and the feature flags Claude Code
// caches (`cachedGrowthBookFeatures`). One of those flags decides where Claude Code on Windows keeps the login:
// Claude Code 2.1.288 reads its credentials from the Windows Credential Manager only while
// `cachedGrowthBookFeatures.tengu_windows_credman` is true in this file (a file it cannot parse counts as false), and
// once the Credential Manager holds the login it deletes the plaintext `.credentials.json`. A ~/.claude.json that
// loses that flag, or is half written when a Claude Code process starts, leaves that process signed out.
//
// Claude Code protects its own writes: it takes `<file>.lock` (proper-lockfile: a folder whose time it refreshes
// while it holds it, stale after 10 s), writes a temporary file and renames it into place, and refuses to write a
// copy that lost the sign-in. When the rename fails (on Windows: the file open elsewhere, an antivirus scan) it falls
// back to writing the file in place, so a reader can catch it empty or half written. SynaBun used to read the file,
// take anything it could not parse as `{}`, and write the whole file back without a lock or a rename: one unlucky
// moment and the sign-in record and the Credential Manager flag were gone.
//
// updateClaudeGlobalConfig() is what every SynaBun writer goes through instead:
//   - Claude Code's own lock, waited for (never taken from a holder that keeps it fresh); a stale one is removed as
//     proper-lockfile would;
//   - a file that does not read as a JSON object (empty, half written, not JSON, an array, unreadable) is never
//     written: the change is refused and the file stays exactly as it is;
//   - the change is made on the content read under the lock, and only the keys the change touches differ;
//   - a temporary file beside the real one (a linked config is written through to the file behind the link, the
//     link stays), the file's own mode kept (owner-only for a new one), synced, then renamed into place; if the file
//     changed meanwhile (a writer that takes no lock), the change is made again on what is there now; a rename that
//     keeps failing is a refusal, never an in-place write.
// Synchronous: the session-start hook, the setup repair and the server's routes all run it in line.

import * as nodeFs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

/** proper-lockfile's default `stale`, which Claude Code's lock of ~/.claude.json uses. */
export const CLAUDE_CONFIG_LOCK_STALE_MS = 10_000;
/** How long a writer waits for Claude Code to release its lock before it gives up (the change is refused). */
export const CLAUDE_CONFIG_LOCK_WAIT_MS = 1_500;

// Rename failures worth another try: Windows reports a file open elsewhere (or being scanned) this way.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 6;

function pause(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const codeOf = (error) => (error && typeof error.code === 'string' ? error.code : '');

/**
 * Read the text of a ~/.claude.json: `{ ok: true, data }` for a JSON object (a UTF-8 byte order mark is allowed),
 * else `{ ok: false, reason }` with reason 'empty' | 'unparseable' | 'not-an-object'.
 */
export function parseClaudeGlobalConfig(text) {
  const body = String(text ?? '').replace(/^﻿/, '');
  if (!body.trim()) return { ok: false, reason: 'empty' };
  let value;
  try { value = JSON.parse(body); } catch { return { ok: false, reason: 'unparseable' }; }
  if (!isObject(value)) return { ok: false, reason: 'not-an-object' };
  return { ok: true, data: value };
}

/** `{ state: 'ok', data }`, `{ state: 'missing' }` or `{ state: 'unreadable', reason }` for the file at `path`. */
export function readClaudeGlobalConfig(path, { fs = nodeFs } = {}) {
  let text;
  try { text = fs.readFileSync(path, 'utf8'); } catch (error) {
    if (codeOf(error) === 'ENOENT') return { state: 'missing' };
    return { state: 'unreadable', reason: codeOf(error) || 'read-failed' };
  }
  const parsed = parseClaudeGlobalConfig(text);
  return parsed.ok ? { state: 'ok', data: parsed.data } : { state: 'unreadable', reason: parsed.reason };
}

function statOf(fs, path) {
  try {
    const stat = fs.statSync(path, { bigint: true });
    return { ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, mode: Number(stat.mode) };
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
}
const sameStat = (a, b) => (a === null || b === null ? a === b : a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs);

/** Take `lockPath` the way proper-lockfile does (mkdir). → true when taken, false when somebody keeps holding it. */
function takeLock(fs, lockPath, { waitMs, staleMs, sleep, clock }) {
  const deadline = clock() + waitMs;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    try { fs.mkdirSync(lockPath); return true; } catch (error) {
      if (codeOf(error) !== 'EEXIST') return false;
    }
    let age = 0;
    try { age = Date.now() - fs.statSync(lockPath).mtimeMs; } catch (error) {
      if (codeOf(error) === 'ENOENT') continue; // released meanwhile
      return false;
    }
    // A holder refreshes the lock's time; one this old was left by a process that is gone. Only an empty folder
    // is removed (rmdir), never anything else under that name.
    if (age > staleMs) {
      try { fs.rmdirSync(lockPath); continue; } catch (error) {
        if (codeOf(error) === 'ENOENT') continue;
      }
    }
    if (clock() >= deadline) return false;
    sleep(Math.min(100, 20 * (attempt + 1)));
  }
  return false;
}

function writeTemp(fs, temp, text, mode) {
  const fd = fs.openSync(temp, 'wx', mode);
  try {
    fs.writeSync(fd, text, null, 'utf8');
    try { fs.fchmodSync(fd, mode); } catch { /* a file system without modes */ }
    try { fs.fsyncSync(fd); } catch { /* a file system without fsync */ }
  } finally {
    fs.closeSync(fd);
  }
}

function renameIntoPlace(fs, temp, target, sleep) {
  for (let attempt = 1; ; attempt += 1) {
    try { fs.renameSync(temp, target); return true; } catch (error) {
      if (!RENAME_RETRY_CODES.has(codeOf(error)) || attempt >= RENAME_ATTEMPTS) return false;
      sleep(40 * attempt);
    }
  }
}

/**
 * Change ~/.claude.json (or the global config at `path`) safely. `mutate(data)` gets a copy of the config read
 * under Claude Code's lock and returns the config to write, or null / undefined / false for "nothing to change".
 * `create`: a missing file may be made (owner-only); without it a missing file is left missing.
 * Never throws for the file's state; never writes a file it could not read as a JSON object.
 * → `{ ok: true, changed }` or `{ ok: false, changed: false, reason }`; reason is 'missing' | 'empty' |
 *   'unparseable' | 'not-an-object' | 'locked' | 'changed' | 'busy' | 'dangling-link' | a file-system error code.
 */
export function updateClaudeGlobalConfig(path, mutate, {
  create = false,
  fs = nodeFs,
  lockWaitMs = CLAUDE_CONFIG_LOCK_WAIT_MS,
  staleMs = CLAUDE_CONFIG_LOCK_STALE_MS,
  attempts = 3,
  sleep = pause,
  clock = Date.now,
} = {}) {
  if (typeof path !== 'string' || !path) throw new TypeError('updateClaudeGlobalConfig needs the path of the config');
  if (typeof mutate !== 'function') throw new TypeError('updateClaudeGlobalConfig needs a change function');
  const refused = (reason) => ({ ok: false, changed: false, reason });

  // A linked config (dotfiles, a synced folder) is written through to the file behind the link; the link stays.
  let target = path;
  try {
    if (fs.lstatSync(path).isSymbolicLink()) {
      try { target = fs.realpathSync(path); } catch { return refused('dangling-link'); }
    }
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') return refused(codeOf(error) || 'stat-failed');
  }

  // The lock Claude Code takes for the path it knows the file by.
  const lockPath = `${path}.lock`;
  if (!takeLock(fs, lockPath, { waitMs: lockWaitMs, staleMs, sleep, clock })) return refused('locked');
  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let before;
      try { before = statOf(fs, target); } catch (error) { return refused(codeOf(error) || 'stat-failed'); }
      const read = readClaudeGlobalConfig(target, { fs });
      if (read.state === 'unreadable') return refused(read.reason);
      if (read.state === 'missing' && !create) return refused('missing');
      const base = read.state === 'ok' ? read.data : {};
      const next = mutate(structuredClone(base));
      if (next === null || next === undefined || next === false) return { ok: true, changed: false };
      if (!isObject(next)) throw new TypeError('A change to ~/.claude.json must give back an object');
      const text = JSON.stringify(next, null, 2);
      if (read.state === 'ok' && JSON.stringify(base, null, 2) === text) return { ok: true, changed: false };

      const mode = before ? (before.mode & 0o777) || 0o600 : 0o600;
      const temp = join(dirname(target), `${basename(target)}.synabun-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
      try { writeTemp(fs, temp, text, mode); } catch (error) {
        try { fs.unlinkSync(temp); } catch { /* not made */ }
        return refused(codeOf(error) || 'write-failed');
      }
      // A writer that takes no lock (an older Claude Code, its in-place fallback) wrote meanwhile: start again from
      // what is there now, so nothing it wrote is lost.
      let now;
      try { now = statOf(fs, target); } catch { now = undefined; }
      if (now === undefined || !sameStat(before, now)) {
        try { fs.unlinkSync(temp); } catch { /* gone */ }
        if (attempt < attempts) { sleep(30 * attempt); continue; }
        return refused('changed');
      }
      if (!renameIntoPlace(fs, temp, target, sleep)) {
        try { fs.unlinkSync(temp); } catch { /* gone */ }
        return refused('busy');
      }
      return { ok: true, changed: true };
    }
    return refused('changed');
  } finally {
    try { fs.rmdirSync(lockPath); } catch { /* already gone */ }
  }
}

/** One sentence for a refusal, for a route's answer or a log line. */
export function claudeGlobalConfigRefusal(reason) {
  if (reason === 'missing') return 'Claude Code has no ~/.claude.json yet. Start Claude Code once, then try again.';
  if (reason === 'locked' || reason === 'busy' || reason === 'changed') {
    return 'Claude Code was writing ~/.claude.json, so SynaBun left it unchanged. Try again in a moment.';
  }
  return `~/.claude.json could not be read as Claude Code's configuration (${reason}), so SynaBun left it unchanged. Start Claude Code once so it can repair the file, then try again.`;
}
