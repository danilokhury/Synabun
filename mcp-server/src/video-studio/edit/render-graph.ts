import { createHash } from 'node:crypto';
import {
  type AssetId,
  type BeatMap,
  type Edl,
  type EdlAudioEvent,
  type EdlOverlayEvent,
  type ShotGrade,
  isAssetId,
  VIDEO_STUDIO_LIMITS,
  type VideoProject,
} from '../contracts.js';
import { isValidFrameSize, resolveRenderSize } from '../core/aspect.js';
import { resolveSource, validateEdl } from './edl.js';
import { chooseMotion, motionFilter, resolveMotions } from './motion.js';
import { assDocument, type TextSpec, textSpec } from './overlays.js';

export interface RenderOptions {
  kind: 'proxy' | 'final';
  size?: '1080p' | '4k';
  ass?: boolean;
  binaryIdentity?: string;
  fontIdentity?: string;
  silentClips?: AssetId[];
}
export interface Invocation {
  stage: string;
  args: string[];
  output: string;
  measurement?: string;
}
export interface Artifact {
  file: string;
  text?: string;
  png?: TextSpec;
}
export interface RenderGraph {
  steps: Invocation[];
  artifacts: Artifact[];
  output: string;
  upscaled: { shotId: string; factor: number }[];
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const intra = [
  '-an',
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-crf',
  '14',
  '-g',
  '1',
  '-pix_fmt',
  'yuv420p',
  '-threads',
  '2',
];
const secs = (value: number) => String(Number(value.toFixed(8)));

// Map the normalized controls to FFmpeg. Limit brightness and colour shifts to
// a quarter of their range. Contrast and saturation are multipliers around 1.
function gradeFilter({ exposure = 0, contrast = 0, saturation = 0, warmth = 0 }: ShotGrade = {}) {
  const filters: string[] = [];
  if (exposure || contrast || saturation) {
    filters.push(`eq=brightness=${exposure / 4}:contrast=${1 + contrast}:saturation=${1 + saturation}`);
  }
  if (warmth) {
    const red = warmth / 4, blue = -red;
    // Shift all tonal ranges and preserve lightness, including black and white.
    filters.push(`colorbalance=rs=${red}:bs=${blue}:rm=${red}:bm=${blue}:rh=${red}:bh=${blue}:pl=1`, 'format=yuv420p');
  }
  return filters.join(',');
}
export const LOUDNORM = `loudnorm=I=${VIDEO_STUDIO_LIMITS.loudnessLufs}:TP=${VIDEO_STUDIO_LIMITS.truePeakDb}:LRA=11`;

export function assetFile(project: VideoProject, assetId: AssetId): string {
  const asset = project.assets[assetId];
  if (
    !isAssetId(assetId) || !asset || !/^assets\/vsa_[0-9a-f]{16}\.[a-zA-Z0-9]{1,8}$/.test(asset.file) ||
    asset.file.split('.')[0] !== 'assets/' + assetId
  ) throw new Error('Invalid media asset path');
  return asset.file;
}

export function renderGraph(project: VideoProject, edl: Edl, map: BeatMap, options: RenderOptions): RenderGraph {
  validateEdl(edl, project, map);
  const { fps, totalFrames, tracks } = edl;
  const proxy = options.kind === 'proxy';
  const { width, height } = resolveRenderSize(project.settings, edl, options);
  if (!isValidFrameSize({ width, height })) {
    throw new Error('Invalid render size');
  }
  const steps: Invocation[] = [], artifacts: Artifact[] = [], upscaled: RenderGraph['upscaled'] = [];
  const known = new Set<string>(), hashes = new Map<string, string>();
  const t = (frames: number) => secs(frames / fps);
  function input(id: AssetId) {
    const file = assetFile(project, id);
    hashes.set(file, project.assets[id].sha256);
    return file;
  }
  function step(stage: string, args: string[], folder = 'tmp', ext = 'mp4', measurement?: string) {
    const key = hash([options.binaryIdentity ?? '', stage, args.map((a) => [a, hashes.get(a)]), measurement]);
    const output = folder + '/' + key + '.' + ext;
    if (!known.has(output)) {
      // Measurements are collected from stderr. Every ordinary output is the last argument.
      steps.push({ stage, args: [...args, stage === 'measure-loudness' ? '-' : output], output, measurement });
      known.add(output);
    }
    return output;
  }
  function artifact(folder: string, ext: string, body: Omit<Artifact, 'file'>) {
    const file = folder + '/' + hash([body, options.fontIdentity]) + '.' + ext;
    if (!known.has(file)) {
      known.add(file);
      artifacts.push({ file, ...body });
    }
    return file;
  }
  const picture: { file: string; frames: number }[] = [];
  const overlays = tracks.overlay.map((e) => textSpec(e, width, height, fps, project.styleBible.styleGuide));
  const clipEvents: EdlAudioEvent[] = [];
  // v2 has already resolved each still. Re-resolving after a shot edit can change its neighbour.
  for (const e of edl.schemaVersion === 2 ? tracks.video : resolveMotions(tracks.video)) {
    // The v2 frame range was checked against the pinned original by validateEdl.
    // Only v1 needs the current segment library to find its input or start frame.
    const legacy = edl.schemaVersion === 1 ? resolveSource(project, e.source) : undefined;
    const assetId = legacy?.assetId ?? e.source.assetId!;
    const asset = project.assets[assetId];
    const file = input(assetId), num = String(e.frames);
    const grade = edl.schemaVersion === 2 ? gradeFilter(e.grade) : '';
    let output: string;
    if (e.source.kind === 'segment') {
      const conform = step('conform', [
        '-i',
        file,
        '-vf',
        `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height},setsar=1,format=yuv420p`,
        ...intra,
      ], 'conform');
      const offset = e.sourceInFrame ?? Math.round(legacy!.segment!.in * fps);
      output = step('segment', [
        '-ss',
        t(offset),
        '-i',
        conform,
        '-map',
        '0:v:0',
        '-frames:v',
        num,
        ...(grade ? ['-vf', grade, ...intra] : ['-an', '-c:v', 'copy']),
      ], 'segments');
      if (project.audio.clipAudio === 'under' && !options.silentClips?.includes(assetId)) {
        clipEvents.push({
          id: e.shotId,
          assetId,
          startFrame: e.startFrame,
          frames: e.frames,
          sourceInSeconds: offset / fps,
          gainDb: -12,
        });
      }
    } else {
      const motion = e.source.kind === 'still' && e.source.motion || chooseMotion(picture.length);
      output = step('still', [
        '-i',
        file,
        '-vf',
        motionFilter(motion, e.frames, width, height, fps) + (grade ? ',' + grade : ''),
        '-frames:v',
        num,
        ...intra,
      ], 'stills');
    }
    const factor = Math.max(width / (asset.width ?? width), height / (asset.height ?? height));
    if (factor > 1) upscaled.push({ shotId: e.shotId, factor });
    picture.push({ file: output, frames: e.frames });
    if (proxy) {
      overlays.push(
        textSpec(
          { ...e, overlayId: e.shotId, text: e.shotId, style: 'caption', position: 'top' },
          width,
          height,
          fps,
          project.styleBible.styleGuide,
          true,
        ),
      );
    }
  }
  const last = tracks.video.at(-1)!;
  const cardStart = last.startFrame + last.frames;
  if (edl.endCard && totalFrames > cardStart) {
    const frames = totalFrames - cardStart;
    const card = step('end-card', [
      '-f',
      'lavfi',
      '-i',
      `color=black:s=${width}x${height}:r=${fps}`,
      '-frames:v',
      String(frames),
      ...intra,
    ]);
    picture.push({ file: card, frames });
    const event: EdlOverlayEvent = {
      id: 'end',
      overlayId: 'end',
      text: edl.endCard.text,
      style: 'end-card',
      position: 'center',
      startFrame: cardStart,
      frames,
    };
    if (event.text) overlays.push(textSpec(event, width, height, fps, project.styleBible.styleGuide));
  }
  // Blend the outgoing last frame into the next shot from its beat. Preserve both shot durations,
  // including adjacent dissolves. Only the overlap is encoded; the remainder is an intra copy.
  const pieces: typeof picture = [];
  picture.forEach((shot, i) => {
    const transition = tracks.video[i - 1]?.transitionOut;
    if (!transition || transition.kind === 'cut') {
      pieces.push(shot);
      return;
    }
    const n = transition.frames, prev = picture[i - 1];
    if (n > shot.frames) throw new Error('Transition exceeds incoming shot');
    const blend = step('transition', [
      '-ss',
      t(prev.frames - 1),
      '-i',
      prev.file,
      '-i',
      shot.file,
      '-filter_complex',
      `[0:v]tpad=stop_mode=clone:stop=${n},setpts=PTS-STARTPTS[a];[a][1:v]xfade=transition=${transition.kind}:duration=${
        t(n)
      }:offset=0,format=yuv420p[v]`,
      '-map',
      '[v]',
      '-frames:v',
      String(n),
      ...intra,
    ]);
    pieces.push({ file: blend, frames: n });
    if (n < shot.frames) {
      pieces.push({
        frames: shot.frames - n,
        file: step('transition-tail', [
          '-ss',
          t(n),
          '-i',
          shot.file,
          '-frames:v',
          String(shot.frames - n),
          '-an',
          '-c:v',
          'copy',
        ]),
      });
    }
  });
  const list = artifact('tmp', 'ffconcat', {
    text: 'ffconcat version 1.0\n' +
      pieces.map((s) => 'file ../' + s.file + '\nduration ' + t(s.frames) + '\n').join(''),
  });
  let pictureFile = step('concat', ['-f', 'concat', '-safe', '0', '-i', list, '-an', '-c:v', 'copy']);
  if (options.ass && overlays.length) {
    const file = artifact('overlays', 'ass', { text: assDocument(overlays, width, height, fps) });
    pictureFile = step('ass', ['-i', pictureFile, '-vf', 'ass=' + file + ':fontsdir=overlays/fonts', ...intra]);
  } else {
    for (let i = 0; i < overlays.length; i += VIDEO_STUDIO_LIMITS.ffmpegMaxInputs - 1) {
      // A same-size clip/still cut can change color range. Reinitializing here discards queued overlays.
      const args = ['-reinit_filter', '0', '-i', pictureFile];
      const filters = ['[0:v]scale=out_range=tv[base]'];
      const group = overlays.slice(i, i + VIDEO_STUDIO_LIMITS.ffmpegMaxInputs - 1);
      group.forEach((spec, j) => {
        const n = j + 1, file = artifact('overlays', 'png', { png: spec });
        // Decode each PNG once. Independent looping image inputs can stall a multi-overlay pass.
        args.push('-framerate', String(fps), '-i', file);
        const repeat = `loop=loop=${spec.frames - 1}:size=1:start=0,setpts=N/(${fps}*TB)`;
        const fade = spec.fadeFrames
          ? `,fade=t=in:s=0:n=${spec.fadeFrames}:alpha=1,fade=t=out:s=${
            spec.frames - spec.fadeFrames
          }:n=${spec.fadeFrames}:alpha=1`
          : '';
        filters.push(
          `[${n}:v]${repeat},format=rgba${fade},setpts=PTS-STARTPTS+${spec.startFrame}/(${fps}*TB)[o${n}]`,
          `[${j ? 'v' + j : 'base'}][o${n}]overlay=0:0:eof_action=pass:enable='between(n,${spec.startFrame},${
            spec.startFrame + spec.frames - 1
          })'[v${n}]`,
        );
      });
      pictureFile = step('overlay', [
        ...args,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[v' + group.length + ']',
        ...intra,
      ]);
    }
  }

  // Materialize each audio edit with sample-accurate placement before reducing groups of <=8 inputs.
  const totalSamples = Math.round(totalFrames / fps * 48000);
  const pcm = ['-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2'];
  function audioTrack(events: EdlAudioEvent[]) {
    return events.map((e) => {
      const length = e.frames / fps, start = Math.round(e.startFrame / fps * 48000);
      const filters = [
        'aresample=48000',
        'aformat=channel_layouts=stereo',
        'atrim=duration=' + secs(length),
        'asetpts=PTS-STARTPTS',
      ];
      if (e.gainDb) filters.push('volume=' + e.gainDb + 'dB');
      if (e.fadeInSeconds) filters.push('afade=t=in:d=' + secs(Math.min(length, e.fadeInSeconds)));
      if (e.fadeOutSeconds) {
        const d = Math.min(length, e.fadeOutSeconds);
        filters.push('afade=t=out:st=' + secs(length - d) + ':d=' + secs(d));
      }
      filters.push('adelay=' + start + 'S:all=1', 'apad=whole_len=' + totalSamples, 'atrim=end_sample=' + totalSamples);
      return step(
        'audio-event',
        [
          '-ss',
          secs(e.sourceInSeconds ?? 0),
          '-i',
          input(e.assetId),
          '-map',
          '0:a:0',
          '-af',
          filters.join(','),
          ...pcm,
        ],
        'tmp',
        'wav',
      );
    });
  }
  function mix(inputs: string[]): string | undefined {
    while (inputs.length > 1) {
      const next: string[] = [];
      for (let i = 0; i < inputs.length; i += VIDEO_STUDIO_LIMITS.ffmpegMaxInputs) {
        const group = inputs.slice(i, i + VIDEO_STUDIO_LIMITS.ffmpegMaxInputs);
        next.push(
          group.length === 1 ? group[0] : step(
            'mix',
            [
              ...group.flatMap((f) => ['-i', f]),
              '-filter_complex',
              'amix=inputs=' + group.length + ':normalize=0',
              ...pcm,
            ],
            'tmp',
            'wav',
          ),
        );
      }
      inputs = next;
    }
    return inputs[0];
  }
  let music = mix(audioTrack(tracks.music));
  const narration = mix(audioTrack(tracks.narration));
  if (music && narration) {
    music = step(
      'duck',
      [
        '-i',
        music,
        '-i',
        narration,
        '-filter_complex',
        '[1:a]asplit[n1][n2];[0:a][n1]sidechaincompress=threshold=0.05:ratio=8:attack=20:release=300[d];[d][n2]amix=inputs=2:normalize=0',
        ...pcm,
      ],
      'tmp',
      'wav',
    );
  }
  const mixFile = mix([music ?? narration, ...audioTrack(clipEvents)].filter((s): s is string => !!s));
  const args = ['-i', pictureFile];
  if (mixFile) {
    const measurement = step(
      'measure-loudness',
      ['-loglevel', 'info', '-i', mixFile, '-af', LOUDNORM + ':print_format=json', '-f', 'null'],
      'tmp',
      'json',
    );
    const normalized = step(
      'normalize',
      ['-i', mixFile, '-af', '@loudnorm', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000'],
      'tmp',
      'm4a',
      measurement,
    );
    args.push('-i', normalized, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'copy');
  }
  if (edl.endCard?.fadeToBlack !== false) {
    const n = Math.min(totalFrames - 1, Math.round(0.8 * fps));
    args.push('-vf', `fade=t=out:s=${totalFrames - 1 - n}:n=${Math.max(1, n)}`);
  }
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    proxy ? 'veryfast' : 'slow',
    '-crf',
    proxy ? '28' : '18',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '2',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-movflags',
    '+faststart',
  );
  const output = step(options.kind, args);
  return { steps, artifacts, output, upscaled };
}
