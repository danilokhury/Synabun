// ═══════════════════════════════════════════
// SynaBun — which file a CLI is right now (docs/cli-update-resilience.md)
// ═══════════════════════════════════════════
// An update of Codex or OpenCode replaces a file SynaBun starts. What tells one program from the next is the file
// itself: where the name on PATH leads (a Homebrew update points the link at a new Caskroom / Cellar folder), its
// size, its times, its inode. Reading that is one realpath and one stat, so it is read again before every start and
// once a minute, never remembered from the server's start.
//
// While an updater works the file may be missing, half written, or locked (Windows: EBUSY / EPERM on a program that
// runs or is being replaced). That is never "the CLI is gone": `settledIdentity` reads again until two reads in a
// row agree, and the caller keeps what it knew until then.
import { watch as fsWatch } from 'node:fs';
import path from 'node:path';
import { binaryFileKey, binaryIdentity } from '../opencode-turn-release.js';

export { binaryFileKey as identityKey, binaryIdentity as readIdentity };

const pause = (ms) => new Promise((done) => { const timer = setTimeout(done, ms); timer.unref?.(); });

/**
 * The identity of `file` once it holds still: read every `gapMs` until two reads in a row give the same file, at
 * most `attempts` reads. → `{ identity, key, stable }`: `identity` null (and `stable` false) when the file never
 * read the same twice (an update still under way, a locked file) or is not there.
 */
export async function settledIdentity(file, { read = binaryIdentity, sleep = pause, attempts = 8, gapMs = 400 } = {}) {
  let last = null;
  let lastKey = null;
  for (let i = 0; i < Math.max(2, attempts); i++) {
    let now = null;
    try { now = read(file); } catch { now = null; }
    const key = binaryFileKey(now);
    if (key && key === lastKey) return { identity: now, key, stable: true };
    last = now;
    lastKey = key;
    await sleep(gapMs);
  }
  return { identity: null, key: null, stable: false, seen: last };
}

/**
 * Tell `onChange` when the folder a CLI's name lives in, or the folder its real file lives in, changes: what an
 * update does (a link pointed elsewhere, a file replaced, a version folder removed). Folders are watched, never the
 * file (a replaced file is another inode, and a watch on the old one says nothing). Where the platform gives the
 * changed name, only this CLI's own names count; where it gives none, every change counts and the caller's stat
 * decides. A folder that cannot be watched (a network drive, too many watches on Linux, a platform without
 * `fs.watch`) is skipped: the once-a-minute look covers it. → `{ close(), folders }`.
 */
export function watchBinary({ file = null, realpath = null } = {}, onChange, { watch = fsWatch, pathImpl = path, log = () => {} } = {}) {
  const folders = new Map(); // folder → the names that count there
  const add = (target) => {
    if (!target || typeof target !== 'string') return;
    const folder = pathImpl.dirname(target);
    if (!folder || folder === target) return;
    const names = folders.get(folder) || new Set();
    names.add(pathImpl.basename(target).toLowerCase());
    folders.set(folder, names);
  };
  add(file);
  add(realpath);
  const watchers = [];
  for (const [folder, names] of folders) {
    try {
      const watcher = watch(folder, { persistent: false }, (_event, changed) => {
        // No name (some platforms, some events): it may be this CLI's file.
        if (changed && !names.has(String(changed).toLowerCase())) return;
        try { onChange(folder); } catch { /* the listener's failure is its own */ }
      });
      // A watched folder that is removed (the old version's folder after a Homebrew update) ends its watch.
      watcher.on?.('error', () => { try { watcher.close(); } catch { /* closed */ } });
      watcher.unref?.();
      watchers.push(watcher);
    } catch (error) {
      log(`cannot watch ${folder} (${error?.code || error?.message || error}): the once-a-minute look covers it`);
    }
  }
  return {
    folders: [...folders.keys()],
    watching: watchers.length,
    close() { for (const watcher of watchers.splice(0)) { try { watcher.close(); } catch { /* closed */ } } },
  };
}
