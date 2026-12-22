// ═══════════════════════════════════════════
// SynaBun — a brain's read of a tool output its own CLI saved to a file
// ═══════════════════════════════════════════
//
// A CLI that cuts a long tool output short in the model's context saves the whole output to a file of its own and
// tells the model to read it there. The route gate lets that read through before a turn is routed: the file holds
// the output of a tool the model already ran, and an unrouted turn runs only the always-allowed ones (recall,
// agent_list, agent_read …). Exactly the CLI's own file counts, never a link to another one.
//
//   Claude Code   <projects>/<project>/<session>/tool-results/<name>.txt|json, beside <session>.jsonl, the
//                 transcript its hook input names (claudeSpilledResultRead, the Claude brain's PreToolUse gate hook)
//   Antigravity   <home>/antigravity-cli/brain/<conversation>/.system_generated/steps/<n>/output.txt
//                 (lib/antigravity/home.js antigravitySpilledOutputRead)

import nodeFs from 'node:fs';
import nodePath, { basename, dirname, isAbsolute } from 'node:path';

const CLAUDE_RESULT_NAME = '[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}\\.(?:txt|json)';
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Whether `file` lies under the CLI's own folder `anchor` at a path (relative to it) that `relRe` accepts, as a
 * regular file with one name (no hard link) and with no symbolic link anywhere between `anchor` and it: its real
 * path is that same relative path under the anchor's real path. Every folder level `relRe` names is checked that way,
 * so put the anchor above them (a linked folder at the anchor itself would vouch for itself).
 */
export function ownSpilledFile(file, anchor, relRe) {
  return ownFileUnder(file, anchor, relRe);
}

// Names Windows does not open as written: an alternate data stream (a.json:x), a trailing dot or space (dropped when a
// program opens the file, while node looks for the name as written), wildcards and control characters.
const WINDOWS_ODD_NAME = /[:*?"<>|\u0000-\u001f]|[. ]$/;
const gone = (error) => error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
const sameLetters = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** What lies at `path` itself (a link is not followed), or null when nothing does. Any other error is thrown. */
function entryAt(path, fsApi) {
  try { return fsApi.lstatSync(path); } catch (error) { if (gone(error)) return null; throw error; }
}

/** The closest name above `path` that exists by lstat, whatever it is, or null when none does. */
function closestEntry(path, { pathApi, fsApi }) {
  for (let dir = pathApi.dirname(path); ; dir = pathApi.dirname(dir)) {
    if (entryAt(dir, fsApi)) return dir;
    if (pathApi.dirname(dir) === dir) return null;
  }
}

/**
 * `full` as a path under `base`: { path, rel }, or null. Windows reads both without their letter case. Elsewhere a folder
 * of the base written in another case counts only when the disk says it is the same entry (one device and inode, by
 * lstat): so on macOS's usual volume, never on a case-sensitive one.
 */
function pathUnder(full, base, { pathApi, fsApi }) {
  const rel = pathApi.relative(base, full);
  if (rel && rel !== '..' && !rel.startsWith('..' + pathApi.sep) && !pathApi.isAbsolute(rel)) return { path: full, rel };
  if (pathApi.sep === '\\') return null;
  const names = full.split('/');
  const own = base.split('/');
  if (names.length <= own.length) return null;
  for (let i = 1; i < own.length; i += 1) {
    if (names[i] === own[i]) continue;
    if (!sameLetters(names[i], own[i])) return null;
    const [a, b] = [names, own].map((parts) => entryAt(parts.slice(0, i + 1).join('/'), fsApi));
    if (!a?.ino || a.ino !== b?.ino || a.dev !== b.dev) return null;
  }
  const rest = names.slice(own.length).join('/');
  return { path: pathApi.join(base, rest), rel: rest };
}

/** `rel` in the letter case the disk has for it, when that is all that differs; else as written. */
function diskSpelling(path, base, rel, { pathApi, fsApi }) {
  const realOf = fsApi.realpathSync.native || fsApi.realpathSync;
  try {
    const spelled = pathApi.relative(realOf(base), realOf(path));
    return sameLetters(spelled, rel) ? spelled : rel;
  } catch { return rel; }
}

/**
 * The same question for a file the CLI lists in its own folder and the model may ask for before it exists (an MCP
 * tool's schema, lib/antigravity/home.js): `file` lies under `anchor` at a path `relRe` accepts, and what is on disk
 * agrees. A file that is there must be a regular file with one name whose real path is that path under the anchor's
 * real path. With `missing`, a file that is not there passes when its missing parts are truly absent: the closest name
 * above it that exists by lstat is a real folder where the anchor says it is (a dangling link or a file on the way, or
 * as the anchor, is a no). The CLI then answers "no such file" itself.
 *
 * Letter case: Windows compares without it. Elsewhere another case passes only for what the disk itself finds under
 * both spellings, and `relRe` is then asked about the disk's spelling (on Windows too). On Windows a name the system
 * would open as another one (WINDOWS_ODD_NAME) is a no. This is a check of the moment it runs: a file or folder
 * replaced after it, before the CLI opens the path, is not seen. `pathApi` / `fsApi`: node:path and node:fs, or stand-ins
 * (a test asks the Windows question on another system).
 */
export function ownFileUnder(file, anchor, relRe, { missing = false, pathApi = nodePath, fsApi = nodeFs } = {}) {
  if (typeof file !== 'string' || !file || typeof anchor !== 'string' || !anchor) return false;
  const apis = { pathApi, fsApi };
  const windows = pathApi.sep === '\\';
  const same = windows ? sameLetters : (a, b) => a === b;
  const isFolder = (path) => fsApi.lstatSync(path).isDirectory();
  const base = pathApi.resolve(anchor);
  try {
    const under = pathUnder(pathApi.resolve(file), base, apis);
    if (!under) return false;
    const { path, rel } = under;
    if (windows && rel.split('\\').some((name) => WINDOWS_ODD_NAME.test(name))) return false;
    if (!relRe.test(rel) && !relRe.test(diskSpelling(path, base, rel, apis))) return false;
    let realBase;
    try { realBase = fsApi.realpathSync(base); } catch (error) {
      if (!missing || !gone(error)) return false;
      // No anchor, so nothing below it. A dangling link as the anchor, or above it, is the closest entry: no real path.
      const closest = closestEntry(path, apis);
      return closest === null || isFolder(fsApi.realpathSync(closest));
    }
    let real;
    try { real = fsApi.realpathSync(path); } catch (error) {
      // Not there. A dangling link has a name; so has a link or a file on the way.
      if (!missing || !gone(error) || entryAt(path, fsApi)) return false;
      const closest = closestEntry(path, apis);
      const realClosest = fsApi.realpathSync(closest);
      return same(realClosest, pathApi.join(realBase, pathApi.relative(base, closest))) && isFolder(realClosest);
    }
    if (!same(real, pathApi.join(realBase, rel))) return false;
    const stat = fsApi.lstatSync(path);
    return stat.isFile() && stat.nlink === 1;
  } catch { return false; }
}

/**
 * A Claude Code PreToolUse hook input ({ tool_name, tool_input, transcript_path, session_id }) that only reads one
 * of the session's own saved tool results: Read with an absolute file_path in the tool-results folder of the
 * transcript the hook names.
 */
export function claudeSpilledResultRead(input) {
  if (String(input?.tool_name || '') !== 'Read') return false;
  const file = input?.tool_input?.file_path;
  const transcript = input?.transcript_path;
  if (typeof file !== 'string' || !isAbsolute(file) || typeof transcript !== 'string' || !isAbsolute(transcript) || !transcript.endsWith('.jsonl')) return false;
  const session = basename(transcript, '.jsonl');
  if (!SESSION_ID_RE.test(session) || (input.session_id && String(input.session_id) !== session)) return false;
  // Anchored at the transcript's folder: the session folder and tool-results must be real folders too.
  return ownSpilledFile(file, dirname(transcript), new RegExp(`^${session}[\\\\/]tool-results[\\\\/]${CLAUDE_RESULT_NAME}$`));
}
