import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { dedupePath, osPath, splitPathValue } from '../../os-path.js';
import { runMedia } from './run.js';

const cache = new Map();
export async function findProgram(name) {
  const dirs = dedupePath([
    ...splitPathValue(process.env.PATH),
    ...(await osPath.refresh()).entries,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    ...(process.platform === 'win32' ? ['C:\\ffmpeg\\bin'] : []),
  ]);
  for (const dir of dirs.filter(isAbsolute)) {
    try {
      const file = await realpath(join(dir, name + (process.platform === 'win32' ? '.exe' : '')));
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch { /* try the next tool directory */ }
  }
  return null;
}
export async function mediaTools() {
  const ffmpeg = await findProgram('ffmpeg'), ffprobe = await findProgram('ffprobe');
  const missing = Object.entries({ ffmpeg, ffprobe }).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    throw Object.assign(new Error('FFMPEG_MISSING: ' + missing.join(', ')), { code: 'FFMPEG_MISSING', missing });
  }
  const st = await stat(ffmpeg, { bigint: true });
  const identity = [ffmpeg, st.dev, st.ino, st.size, st.mtimeNs].join('|');
  if (!cache.has(identity)) {
    const names = async (flag, pattern) => {
      const { stdout } = await runMedia(ffmpeg, [flag]);
      return new Set(Array.from(stdout.toString().matchAll(pattern), (m) => m[1]));
    };
    const result = (async () => ({
      filters: await names('-filters', /^\s*[TSC.]{2,3}\s+(\w+)\s+\S+->/gm),
      encoders: await names('-encoders', /^\s*[VAS][A-Z.]{5}\s+(\w+)\s/gm),
    }))();
    cache.set(identity, result);
    result.catch(() => cache.delete(identity));
  }
  return { ffmpeg, ffprobe, identity, ...await cache.get(identity) };
}

export function requireMedia(tools, filters = [], encoders = []) {
  const missing = [...filters.filter((k) => !tools.filters.has(k)), ...encoders.filter((k) => !tools.encoders.has(k))];
  if (missing.length) {
    throw Object.assign(new Error('FFMPEG_LACKS: ' + missing.join(', ')), { code: 'FFMPEG_LACKS', missing });
  }
}
