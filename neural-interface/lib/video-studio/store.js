// One index per data home. All mutations that publish state are synchronous while the
// OS-backed writer lock is held; copying and probing large originals run outside it.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, ftruncateSync, fsyncSync, lstatSync, openSync, readdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { ID_PREFIXES, isAssetId, isJobId, isProjectId, VIDEO_STUDIO_LIMITS } from '../../../mcp-server/dist/video-studio/contracts.js';
import { isLedgerLine } from '../../../mcp-server/dist/video-studio/core/ledger.js';
import { normalizeProject, applyPatch, requireRevision } from '../../../mcp-server/dist/video-studio/core/manifest.js';
import { isInside, realPathOf, PathConfineError } from '../path-confine.js';
import { MAX_FILE_BYTES, canonicalInside, entryKind, makeConfinedDir, openConfinedStream, readConfinedFile, removeConfinedEntry, replaceFileAtomic, writeConfinedFile } from '../confined-fs.js';
import { createWriterLock } from '../rulesets/lock.js';
import { ensureExcluded } from '../git-exclude.js';
import { osPath } from '../os-path.js';
import { parseWorktreePath, WORKTREES_DIR } from '../teams/schema.js';

const exec = promisify(execFile);
const idFor = kind => ID_PREFIXES[kind] + randomBytes(8).toString('hex');
export const newJobId = () => idFor('job');

function checkId(id, valid) {
  if (!valid(id)) throw new PathConfineError(400, 'Invalid Video Studio id');
}

// Owned layout entries must retain their exact names, even when a link points elsewhere inside a project.
function child(root, ...parts) {
  const target = join(root, ...parts);
  if (canonicalInside(root, target) !== target) throw new PathConfineError(403, 'Unexpected link in Video Studio folder');
  return target;
}

function json(root, name, fallback) {
  const file = child(root, name);
  if (fallback !== undefined && entryKind(file) === 'absent') return fallback;
  return JSON.parse(readConfinedFile(root, file, { encoding: 'utf8' }));
}

function writeJson(root, name, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  if (bytes.length > MAX_FILE_BYTES) throw new PathConfineError(413, 'Video Studio record exceeds its read limit');
  replaceFileAtomic(child(root, name), bytes);
}

function refuseTeamPath(path) {
  for (let dir = path; dirname(dir) !== dir; dir = dirname(dir)) {
    if (basename(dir) === WORKTREES_DIR && parseWorktreePath(dirname(dir), path)) throw new PathConfineError(403, 'A team worktree cannot house a Video Studio project');
  }
}

async function probeOriginal(path, kind) {
  if (kind === 'image') {
    const { width, height } = await sharp(path).metadata();
    if (!width || !height) throw new Error('Image dimensions unavailable');
    return { width, height };
  }
  // Demux local media only. Playlist, concat and network demuxers are outside the import contract.
  const { stdout } = await exec('ffprobe', ['-hide_banner', '-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', 'mov,matroska,webm,avi,mpeg,mpegts,mp3,wav,aac,flac,ogg,aiff',
    '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', '-i', path],
    {
      env: { PATH: [...new Set([...(process.env.PATH ?? '').split(delimiter), ...osPath.cached()])].join(delimiter), ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 1024 * 1024
    });
  const meta = JSON.parse(stdout), stream = meta.streams?.find(s => s.codec_type === kind);
  const durationSeconds = Number(meta.format?.duration);
  if (!stream || !Number.isFinite(durationSeconds) || durationSeconds < 0) throw new Error('Invalid ' + kind + ' metadata');
  return { durationSeconds, ...(kind === 'video' ? { width: stream.width, height: stream.height } : {}) };
}

export function createVideoStudioStore({ dataHome, registeredProjects, importRoots = [], probeMedia = probeOriginal } = {}) {
  if (typeof dataHome !== 'string' || !isAbsolute(dataHome)) throw new Error('An absolute dataHome is required');
  const base = realPathOf(dataHome);
  const studio = makeConfinedDir(base, child(base, 'data', 'video-studio'));
  const work = makeConfinedDir(base, child(base, 'data', 'video-studio-work'));

  function roots() {
    const entries = typeof registeredProjects === 'function' ? registeredProjects() : registeredProjects ?? json(base, 'data/claude-code-projects.json', []);
    if (!Array.isArray(entries)) throw new Error('Invalid registered project list');
    return entries.map(p => typeof p === 'string' ? p : p?.path).filter(p => typeof p === 'string' && isAbsolute(p)).map(path => realPathOf(path));
  }
  function locked(action) {
    const lock = createWriterLock(child(base, 'data', 'video-studio-work', 'video-studio-writer-lock.sqlite'));
    try {
      lock.enter();
      return action();
    } finally { lock.leave(); lock.close(); }
  }
  function index() { return json(child(base, 'data', 'video-studio'), 'index.json', {}); }
  function folder(id) {
    checkId(id, isProjectId);
    const path = index()[id];
    if (typeof path !== 'string') throw new PathConfineError(404, 'Video Studio project not found');
    const root = roots().find(r => join(r, 'video-studio', id) === path);
    if (root) {
      refuseTeamPath(root);
      return child(root, 'video-studio', id);
    }
    if (path === join(studio, id)) return child(base, 'data', 'video-studio', id);
    throw new PathConfineError(403, 'Indexed project folder is outside the registered roots');
  }
  function get(id) {
    const project = normalizeProject(json(folder(id), 'project.json'));
    if (project.id !== id) throw new Error('Indexed manifest id mismatch');
    return project;
  }
  function createWorkFolder(id) {
    const dir = makeConfinedDir(base, child(base, 'data', 'video-studio-work', id));
    for (const name of ['conform', 'stills', 'segments', 'overlays', 'beat', 'tmp']) makeConfinedDir(dir, child(dir, name));
    return dir;
  }
  function workFolder(id) {
    folder(id);
    return createWorkFolder(id);
  }
  function create({ title = '', brief = '', settings = {}, projectPath } = {}) {
    let root;
    if (projectPath !== undefined && projectPath !== null) {
      if (typeof projectPath !== 'string' || !isAbsolute(projectPath) || projectPath.includes('\0')) throw new PathConfineError(400, 'Expected absolute projectPath');
      const real = realPathOf(projectPath);
      refuseTeamPath(real);
      // A matching lexical root must not disappear through a symlink.
      const registered = roots();
      const lexical = registered.find(r => isInside(r, resolve(projectPath), { allowRoot: true }));
      if (lexical) canonicalInside(lexical, projectPath, { allowBase: true });
      root = registered.filter(r => isInside(r, real, { allowRoot: true })).sort((a, b) => b.length - a.length)[0];
    }
    return locked(() => {
      const id = idFor('project');
      const entries = index();
      const dir = root ? child(root, 'video-studio', id) : child(base, 'data', 'video-studio', id);
      const home = root ? { kind: 'project', projectPath: root } : { kind: 'data-home' };
      const project = normalizeProject({ id, title, brief, home, settings });
      const cache = child(work, id);
      if (entryKind(dir) !== 'absent' || entryKind(cache) !== 'absent') throw new Error('Generated project folder already exists');
      const first = root && !Object.values(entries).some(p => dirname(p) === dirname(dir));
      const excluded = first ? ensureExcluded(root, '/video-studio/') : { added: false };
      makeConfinedDir(root ?? base, dir);
      try {
        for (const name of ['assets', 'jobs', 'sheets', 'renders']) makeConfinedDir(dir, child(dir, name));
        writeJson(dir, 'project.json', project);
        writeConfinedFile(dir, child(dir, 'ledger.jsonl'), '', { exclusive: true, mode: 0o600 });
        createWorkFolder(id);
        writeJson(studio, 'index.json', { ...entries, [id]: dir });
      } catch (error) {
        removeConfinedEntry(root ?? base, dir);
        removeConfinedEntry(work, cache);
        throw error;
      }
      return { project, folder: dir, reason: root ? 'registered-project' : projectPath ? 'outside-registered-projects' : 'no-project-path', excluded };
    });
  }
  function patch(id, change, expectedRevision) {
    return locked(() => {
      const before = get(id);
      const after = applyPatch(before, change, expectedRevision);
      if (Object.keys(after.assets).some(key => !Object.hasOwn(before.assets, key))) throw new Error('Add original assets through importAsset');
      writeJson(folder(id), 'project.json', after);
      return after;
    });
  }

  async function importAsset(id, { path, kind, origin, expectedRevision, provenance, contentType } = {}) {
    if (!['image', 'video', 'audio'].includes(kind) || typeof path !== 'string' || !isAbsolute(path)) throw new PathConfineError(400, 'Expected media kind and absolute import path');
    const dir = folder(id), fileExt = extname(path).slice(1).toLowerCase();
    if (!/^[a-z0-9]{1,5}$/.test(fileExt)) throw new PathConfineError(400, 'Invalid media extension');
    const allowed = [...roots(), ...importRoots.map(path => realPathOf(path)), dir, child(work, id)];
    const source = realPathOf(path);
    const from = allowed.find(r => isInside(r, source));
    if (!from) throw new PathConfineError(403, 'Media is outside the import roots');
    const assetId = idFor('asset'), file = 'assets/' + assetId + '.' + fileExt;
    const destination = child(dir, file);
    const handle = await open(destination, 'wx', 0o600);
    let published = false;
    try {
      const opened = await handle.stat();
      const named = lstatSync(child(folder(id), file));
      if (!opened.isFile() || opened.ino !== named.ino || opened.dev !== named.dev) throw new PathConfineError(409, 'Asset destination changed');
      const hash = createHash('sha256');
      let bytes = 0;
      const meter = new Transform({ transform(chunk, _, done) { bytes += chunk.length; hash.update(chunk); done(null, chunk); } });
      await pipeline(openConfinedStream(from, source), meter, handle.createWriteStream());
      const sha256 = hash.digest('hex');
      const meta = await probeMedia(child(dir, file), kind);
      return locked(() => {
        const before = get(id);
        const existing = Object.entries(before.assets).find(([, a]) => a.sha256 === sha256);
        if (existing) {
          if (existing[1].kind !== kind) throw new Error('Asset has a different media kind');
          return { project: before, assetId: existing[0], asset: existing[1] };
        }
        const asset = {
          ...meta, kind, file, bytes, sha256, createdAt: new Date().toISOString(), origin: origin ?? { type: 'imported', originalName: basename(path) },
          ...(contentType ? { contentType } : {}), ...(provenance ? { provenance } : {})
        };
        const project = applyPatch(before, { assets: { [assetId]: asset } }, expectedRevision ?? before.revision);
        writeJson(folder(id), 'project.json', project);
        published = true;
        return { project, assetId, asset };
      });
    } finally {
      await handle.close();
      if (!published) removeConfinedEntry(dir, destination);
    }
  }

  function ledger(id) {
    return locked(() => {
      const dir = folder(id);
      const text = readConfinedFile(dir, child(dir, 'ledger.jsonl'), { encoding: 'utf8', maxBytes: Infinity });
      return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
    });
  }
  function appendLedger(id, line) {
    if (!isLedgerLine(line)) throw new PathConfineError(400, 'Invalid Video Studio ledger line');
    const bytes = Buffer.from(JSON.stringify(line) + '\n');
    return locked(() => {
      const dir = folder(id), path = child(dir, 'ledger.jsonl');
      const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      try {
        const st = fstatSync(fd), now = lstatSync(child(dir, 'ledger.jsonl'));
        if (!st.isFile() || st.nlink !== 1 || st.ino !== now.ino || st.dev !== now.dev) throw new Error('Invalid ledger file');
        try { writeFileSync(fd, bytes); fsyncSync(fd); } catch (err) { ftruncateSync(fd, st.size); throw err; }
      } finally { closeSync(fd); }
      return line;
    });
  }
  function getJob(id, jobId) {
    checkId(jobId, isJobId);
    return json(folder(id), 'jobs/' + jobId + '.json', null);
  }
  function listJobs(id) {
    return readdirSync(child(folder(id), 'jobs')).filter(n => n.endsWith('.json') && isJobId(n.slice(0, -5))).map(n => getJob(id, n.slice(0, -5)));
  }
  function saveJob(id, record) {
    checkId(record?.id, isJobId);
    if (record.projectId !== id) throw new Error('Job belongs to a different project');
    return locked(() => {
      const prior = getJob(id, record.id);
      if (prior && (prior.kind !== record.kind || prior.key !== record.key)) throw new Error('Job identity cannot change');
      if (!prior && record.key) {
        const existing = listJobs(id).find(j => j.key === record.key);
        if (existing) return existing;
      }
      writeJson(folder(id), 'jobs/' + record.id + '.json', record);
      return record;
    });
  }
  function readEdl(id) { return json(folder(id), 'edl.json', null); }
  function writeEdl(id, edl, expectedRevision) {
    if (edl?.projectId !== id) throw new Error('EDL belongs to a different project');
    return locked(() => {
      const dir = folder(id), old = readEdl(id), revision = old?.revision ?? 0;
      requireRevision(revision, expectedRevision);
      const next = { ...edl, revision: revision + 1 };
      if (old) writeJson(dir, 'edl.' + revision + '.json', old);
      writeJson(dir, 'edl.json', next);
      const expired = revision - VIDEO_STUDIO_LIMITS.edlHistory;
      if (expired > 0) removeConfinedEntry(dir, child(dir, 'edl.' + expired + '.json'));
      return next;
    });
  }
  function archive(id) {
    folder(id);
    return removeConfinedEntry(base, child(base, 'data', 'video-studio-work', id));
  }
  function assetPath(id, assetId) {
    checkId(assetId, isAssetId);
    const asset = get(id).assets[assetId];
    if (!asset) throw new PathConfineError(404, 'Unknown asset');
    return child(folder(id), asset.file);
  }
  return {
    create, list: () => Object.keys(index()).map(get), get, patch, folder, workFolder, archive, importAsset, assetPath,
    ledger, appendLedger, getJob, listJobs, saveJob, newJobId, readEdl, writeEdl
  };
}
