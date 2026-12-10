import { Worker } from 'node:worker_threads';
import { selectSegments } from '../../../../mcp-server/dist/video-studio/edit/segments.js';
import { LOUDNORM } from '../../../../mcp-server/dist/video-studio/edit/render-graph.js';
import { runMedia } from './run.js';
import { mediaTools, requireMedia } from './tools.js';
import { original } from './paths.js';

/** Called by the store for its already-confined import, and by the media entry points below. */
export async function probeMedia(path, { tools, signal } = {}) {
  tools ??= await mediaTools();
  const { stdout } = await runMedia(tools.ffprobe, ['-show_streams', '-show_format', '-of', 'json', '-i', path], {
    kind: 'ffprobe',
    signal,
    sourceFiles: [path],
  });
  return JSON.parse(stdout);
}

export async function analyzeMusic(
  { project, projectDir, assetId = project.audio.musicAssetId, bpm, offset, fallbackBpm, signal },
) {
  const path = original(projectDir, project, assetId), tools = await mediaTools();
  const { stdout } = await runMedia(tools.ffmpeg, [
    '-i',
    path,
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    '22050',
    '-f',
    'f32le',
    'pipe:1',
  ], { signal, sourceFiles: [path], maxBuffer: 256 * 1024 * 1024 });
  const pcm = stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./beat-worker.js', import.meta.url), {
      workerData: { pcm, options: { bpm, offset, fallbackBpm } },
      transferList: [pcm],
    });
    const cancel = () => {
      void worker.terminate();
      reject(signal.reason);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      signal?.removeEventListener('abort', cancel);
      if (code) reject(new Error('Beat analysis stopped (' + code + ')'));
    });
  });
}

export async function analyzeClip({ project, projectDir, clipId, bpm = project.audio.bpm ?? 100, beats, signal }) {
  const clip = project.clips.find((c) => c.id === clipId);
  const path = original(projectDir, project, clip?.assetId), tools = await mediaTools();
  requireMedia(tools, ['signalstats', 'scdet', 'blurdetect', 'metadata']);
  const { stdout } = await runMedia(tools.ffmpeg, [
    '-i',
    path,
    '-an',
    '-vf',
    "scale=320:-2,signalstats,scdet,blurdetect,metadata=print:file='pipe\\:1'",
    '-f',
    'null',
    '-',
  ], { signal, sourceFiles: [path] });
  const frames = [];
  for (const block of stdout.toString().split(/(?=frame:\d+)/)) {
    const ts = /pts_time:([\d.e+-]+)/.exec(block);
    if (!ts) continue;
    const value = (key) => Number(block.split(key + '=')[1]?.split('\n')[0]);
    const blur = value('lavfi.blur');
    frames.push({
      seconds: Number(ts[1]),
      motion: Math.min(1, (value('lavfi.signalstats.YDIF') || 0) / 32),
      sharpness: Number.isFinite(blur) ? 1 / (1 + Math.max(0, blur) / 4) : 0,
      cut: Math.min(1, (value('lavfi.scd.score') || 0) / 25),
    });
  }
  if (!frames.length) throw new Error('ffmpeg returned no frame measurements');
  return selectSegments(frames, project.assets[clip.assetId].durationSeconds, bpm, beats);
}

export function loudnessStats(stderr) {
  const match = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!match) throw new Error('Missing loudnorm measurement');
  return JSON.parse(match[0]);
}
export async function measureLoudness(path, { signal, tools } = {}) {
  tools ??= await mediaTools();
  requireMedia(tools, ['loudnorm']);
  const { stderr } = await runMedia(tools.ffmpeg, [
    '-loglevel',
    'info',
    '-i',
    path,
    '-vn',
    '-af',
    LOUDNORM + ':print_format=json',
    '-f',
    'null',
    '-',
  ], { signal, sourceFiles: [path] });
  return loudnessStats(stderr);
}
