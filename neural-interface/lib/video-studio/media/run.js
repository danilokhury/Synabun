import { execFile } from 'node:child_process';

// Only engine-generated concat lists can open further files. Imported single-file media
// must never be selected as a playlist, even if its suffix matches an ordinary asset.
const SINGLE_FILE_FORMATS = [
  'mov',
  'matroska',
  'webm',
  'avi',
  'mpeg',
  'mpegts',
  'ogg',
  'mp3',
  'aac',
  'wav',
  'flac',
  'aiff',
  'amr',
  'ac3',
  'jpeg_pipe',
  'png_pipe',
  'webp_pipe',
  'bmp_pipe',
  'tiff_pipe',
  'gif',
  'apng',
  'avif',
  'heif',
  'jxl_pipe',
  'image2',
].join(',');

// All media processes share this boundary. Binary stdout (PCM, PNG, metadata) is kept separate from progress.
export function runMedia(mediaToolPath, args, {
  kind = 'ffmpeg',
  cwd,
  signal,
  timeoutMs = 15 * 60_000,
  maxBuffer = 16 * 1024 * 1024,
  onProgress,
  sourceFiles = [],
} = {}) {
  signal?.throwIfAborted();
  const flags = kind === 'ffmpeg'
    ? ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-filter_threads', '2', '-filter_complex_threads', '2']
    : kind === 'ffprobe'
    ? ['-hide_banner', '-v', 'error']
    : [];
  if (onProgress && kind === 'ffmpeg') flags.push('-progress', 'pipe:1', '-nostats');
  // ffmpeg's protocol whitelist is an input option and must be repeated before EACH -i.
  const local = kind === 'utility' ? args : args.flatMap((a, i) => {
    if (a !== '-i') return [a];
    const formats = sourceFiles.includes(args[i + 1]) ? ['-format_whitelist', SINGLE_FILE_FORMATS] : [];
    return ['-protocol_whitelist', 'file,pipe', ...formats, '-i'];
  });
  const env = { LC_ALL: 'C', LANG: 'C', AV_LOG_FORCE_NOCOLOR: '1' };
  for (const key of ['SystemRoot', 'WINDIR', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = execFile(mediaToolPath, [...flags, ...local], {
      cwd,
      env,
      signal,
      encoding: 'buffer',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
      maxBuffer,
    }, (error, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error) {
        return reject(Object.assign(
          new Error(
            error.killed
              ? 'Media process timed out'
              : 'Media process failed: ' + (stderr?.toString().slice(-1500) || error.code),
          ),
          { code: error.killed ? 'MEDIA_TIMEOUT' : 'MEDIA_FAILED' },
        ));
      }
      resolve({ stdout, stderr: stderr.toString() });
    });
    let pending = '';
    if (onProgress) {
      child.stdout.on('data', (chunk) => {
        pending += chunk.toString();
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) {
          if (/^out_time_us=\d+/.test(line)) onProgress({ seconds: Number(line.slice(12)) / 1e6 });
        }
      });
    }
  });
}
