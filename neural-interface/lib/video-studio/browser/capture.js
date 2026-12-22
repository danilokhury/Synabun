import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { open, readdir, rename, stat, unlink } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { osPath } from '../../os-path.js';
import { setTimeout as delay } from 'node:timers/promises';
import { VIDEO_STUDIO_LIMITS as limits } from '../../../../mcp-server/dist/video-studio/contracts.js';
import {
  captureChunk,
  installCapture,
  readVideoChunk,
  releaseCapture,
  thumbnail,
} from '../../../../mcp-server/dist/video-studio/surfaces/page-scripts.js';
import { canonicalInside, makeConfinedDir, openConfinedStream } from '../../confined-fs.js';

const digest = (b) => createHash('sha256').update(b).digest('hex');
const unavailable = () =>
  Object.assign(new Error('The surface did not supply a downloadable response.'), { unavailable: true });

async function fileDigest(root, path) {
  const hash = createHash('sha256');
  for await (const chunk of openConfinedStream(root, path)) hash.update(chunk);
  return hash.digest('hex');
}
async function writeAll(fd, bytes) {
  let pos = 0;
  while (pos < bytes.length) {
    const { bytesWritten } = await fd.write(bytes, pos, bytes.length - pos);
    if (!bytesWritten) throw Error('Incomplete write.');
    pos += bytesWritten;
  }
}

async function readChunks(evaluate, p, fd, signal) {
  let total, type, etag, source, fileHash, pos = 0, ended = false;
  const hash = createHash('sha256'), deadline = Date.now() + 1000 * p.waitSeconds;
  do {
    signal?.throwIfAborted();
    const args = { ...p, start: pos };
    const part = await evaluate(p.method === 'fetch-tee' ? captureChunk(args) : readVideoChunk(args));
    if (part.unavailable && pos === 0) throw unavailable();
    if (part.pending) {
      if (Date.now() >= deadline) throw unavailable();
      await delay(200, undefined, { signal });
      continue;
    }
    // A ranged read without an exposed Content-Range has no total: a short chunk or a 416 ends it.
    const open = part.total === null && p.method === 'video-src-range-fetch';
    if (part.end && total === null && pos > 0) break;
    if (
      (!open && (!Number.isSafeInteger(part.total) || part.total < 1 || part.total > p.maxBytes)) ||
      !p.contentTypes.includes(part.type) ||
      (pos &&
        (total !== part.total || type !== part.type || source !== part.source || etag !== part.etag ||
          fileHash !== part.fileHash))
    ) {
      throw Error('Media changed or exceeded its size limit.');
    }
    total = part.total;
    type = part.type;
    etag = part.etag;
    source = part.source;
    fileHash = part.fileHash;
    const size = open ? part.length : Math.min(total - pos, p.chunkSize);
    if (open && (!Number.isSafeInteger(size) || size < 1 || size > p.chunkSize || pos + size > p.maxBytes)) {
      throw Error('Media changed or exceeded its size limit.');
    }
    if (
      part.start !== pos || part.length !== size || typeof part.data !== 'string' ||
      part.data.length !== 4 * Math.ceil(size / 3)
    ) {
      throw Error('Incomplete media chunk.');
    }
    const bytes = Buffer.from(part.data, 'base64');
    if (bytes.length !== size || digest(bytes) !== part.sha256) throw Error('Chunk integrity check failed.');
    await writeAll(fd, bytes);
    hash.update(bytes);
    pos += size;
    if (open && size < p.chunkSize) ended = true;
  } while (total === undefined || (total === null ? !ended : pos < total));
  const sha256 = hash.digest('hex');
  if ((p.method === 'fetch-tee' && sha256 !== fileHash) || (p.expectedSha256 && sha256 !== p.expectedSha256)) {
    throw Error('File integrity check failed.');
  }
  return { bytes: pos, sha256, contentType: type, method: p.method };
}

// A fallback candidate must be new, match the filename, and show the marked result.
// The caller provides the browser's configured download directory. Never guess it.
async function frameThumbnail(file, signal) {
  const path = [...osPath.cached(), process.env.PATH].filter(Boolean).join(delimiter);
  const { stdout } = await promisify(execFile)('ffmpeg', [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    'mov',
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'scale=64:36',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ], {
    encoding: 'buffer',
    env: { PATH: path, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    signal,
    timeout: 10000,
    killSignal: 'SIGKILL',
    maxBuffer: 65536,
    windowsHide: true,
  });
  return stdout;
}

const sameFile = (a, b) => ['dev', 'ino', 'mtimeMs', 'ctimeMs', 'size'].every((k) => a[k] === b[k]);
async function matchingFile(
  { downloadsDir, videoThumbnail = frameThumbnail, signal },
  p,
  evaluate,
  before,
  clicked,
  fd,
) {
  if (!downloadsDir || !p.fileNamePattern) throw unavailable();
  const screen = await evaluate(thumbnail(p));
  if (
    !Array.isArray(screen) || screen.length !== 64 * 36 ||
    !screen.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
  ) throw unavailable();
  const pattern = new RegExp(p.fileNamePattern, 'i'), matches = [];
  const { default: sharp } = await import('sharp');
  for (const name of await readdir(downloadsDir)) {
    signal?.throwIfAborted();
    if (before.has(name) || !pattern.test(name)) continue;
    const file = canonicalInside(downloadsDir, join(downloadsDir, name)), info = await stat(file);
    if (!info.isFile() || info.mtimeMs < clicked - 1 || !info.size || info.size > p.maxBytes) continue;
    let bytes;
    try {
      if (p.media === 'video') {
        bytes = await videoThumbnail(file, signal);
      } else {
        bytes = await openConfinedStream(downloadsDir, file).pipe(
          sharp().resize(64, 36, { fit: 'fill' }).removeAlpha().greyscale().raw(),
        ).toBuffer();
      }
    } catch (e) {
      signal?.throwIfAborted();
      continue;
    }
    if (bytes.length !== screen.length) continue;
    const mse = screen.reduce((sum, x, i) => sum + (x - bytes[i]) ** 2, 0) / screen.length;
    if (mse <= 16 && sameFile(await stat(file), info)) matches.push({ file, info });
  }
  if (matches.length !== 1) throw unavailable();
  const { file, info } = matches[0], size = info.size, hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of openConfinedStream(downloadsDir, file)) {
    signal?.throwIfAborted();
    bytes += chunk.length;
    if (bytes > size) throw unavailable();
    hash.update(chunk);
    await writeAll(fd, chunk);
  }
  const sha256 = hash.digest('hex');
  if (!sameFile(await stat(file), info) || bytes !== size || (p.expectedSha256 && p.expectedSha256 !== sha256)) {
    throw Error('Fallback file integrity check failed.');
  }
  return {
    bytes,
    sha256,
    contentType: p.media === 'video' ? 'video/mp4' : /\.png$/i.test(file) ? 'image/png' : 'image/jpeg',
    method: 'downloads-folder-matched',
  };
}

// What the surface or the browser said stays what it said: a page that changed is UI_CHANGED with the target it
// lost (download.menu.item), a browser refusal keeps its code. Only a failure with no code of its own (a capture
// nobody supplied, an integrity check) becomes DOWNLOAD_FAILED, and its detail names the cause.
const ownCode = (e) => typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(e.code) && (e.surface || e.operation);
function downloadError(e, surface) {
  if (ownCode(e)) {
    const detail = e.detail || e.message || e.code;
    return Object.assign(e instanceof Error ? e : new Error(detail), e, { surface: e.surface || surface, detail });
  }
  const cause = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const detail = 'Could not verify the original media file' + (cause ? ': ' + cause : '.');
  return Object.assign(new Error(detail), { code: 'DOWNLOAD_FAILED', detail, surface, cause: e });
}

export async function captureMedia(options, spec, toFile, click) {
  const { evaluate, captureRoot, signal, downloadsDir } = options;
  let fd, part, key;
  try {
    const file = canonicalInside(captureRoot, toFile);
    if (dirname(file) !== canonicalInside(captureRoot, captureRoot, { allowBase: true })) {
      makeConfinedDir(captureRoot, dirname(file));
    }
    const candidate = canonicalInside(
      captureRoot,
      join(dirname(file), '.' + basename(file) + '.' + randomUUID() + '.part'),
    );
    fd = await open(candidate, 'wx', 0o600);
    part = candidate;
    const p = {
      ...spec,
      responseSelector: spec.responseSelector ?? 'model-response',
      selector: spec.selector ?? spec.media,
      chunkSize: Math.min(spec.rangeBytes ?? limits.captureChunkBytes, limits.captureChunkBytes),
      maxBytes: Math.min(spec.maxBytes ?? limits.captureMaxBytes, limits.captureMaxBytes),
      waitSeconds: Math.min(spec.waitSeconds ?? 20, 60),
      key: '__vs_' + randomUUID().replaceAll('-', ''),
    };
    if (
      !Number.isSafeInteger(p.chunkSize) || p.chunkSize < 1 || !Number.isSafeInteger(p.maxBytes) || p.maxBytes < 1 ||
      !Number.isFinite(p.waitSeconds) || p.waitSeconds < 0 || !['fetch-tee', 'video-src-range-fetch'].includes(p.method)
    ) throw Error('Invalid capture specification.');
    const before = downloadsDir ? await readdir(downloadsDir).then((names) => new Set(names), () => null) : null;
    let clicked, result;
    const clickOnce = async () => {
      if (clicked !== undefined) return;
      if (!click) throw unavailable();
      clicked = Date.now();
      await click();
    };
    const install = async () => {
      if (!p.urlPattern) throw unavailable();
      key = p.key;
      await evaluate(installCapture(p));
      await clickOnce();
    };
    try {
      if (p.method === 'fetch-tee') await install();
      result = await readChunks(evaluate, p, fd, signal);
    } catch (e) {
      if (!e.unavailable || !click) throw e;
      if (p.method === 'video-src-range-fetch' && p.srcHost) {
        p.method = 'fetch-tee';
        p.urlPattern = '^https://' + p.srcHost.replace(/[.]/g, '\\.') + '/';
        await install();
        try {
          result = await readChunks(evaluate, p, fd, signal);
        } catch (err) {
          if (!err.unavailable) throw err;
        }
      }
      if (!result) {
        if (!before) throw e;
        await clickOnce();
        result = await matchingFile(options, p, evaluate, before, clicked, fd);
      }
    }
    await fd.sync();
    await fd.close();
    fd = null;
    if ((await stat(part)).size !== result.bytes || await fileDigest(captureRoot, part) !== result.sha256) {
      throw Error('Saved file failed verification.');
    }
    signal?.throwIfAborted();
    canonicalInside(captureRoot, file);
    await rename(part, file);
    part = null;
    return { path: file, ...result };
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw downloadError(e, spec.surface ?? spec.media);
  } finally {
    if (key) await (options.release ?? evaluate)(releaseCapture(key)).catch(() => {});
    if (fd) await fd.close().catch(() => {});
    if (part) await unlink(part).catch(() => {});
  }
}
