import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, lstat, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { canonicalInside, makeConfinedDir, replaceFileAtomic } from '../../confined-fs.js';
import { LOUDNORM, renderGraph } from '../../../../mcp-server/dist/video-studio/edit/render-graph.js';
import { mediaTools, requireMedia } from './tools.js';
import { original, projectOutput } from './paths.js';
import { loudnessStats, probeMedia } from './measure.js';
import { renderText, resolveFont } from './text.js';
import { runMedia } from './run.js';

async function exists(path) {
  try {
    const st = await lstat(path);
    if (!st.isFile() || !st.size) throw new Error('Invalid cached media file');
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}
function measuredFilter(stats) {
  if (stats.input_i === '-inf') return 'anull'; // An intentionally silent mix has no integrated loudness.
  const fields = {
    measured_I: 'input_i',
    measured_TP: 'input_tp',
    measured_LRA: 'input_lra',
    measured_thresh: 'input_thresh',
    offset: 'target_offset',
  };
  return LOUDNORM + Object.entries(fields).map(([out, src]) => {
    const value = Number(stats[src]);
    if (!Number.isFinite(value)) throw new Error('Invalid loudness measurement ' + src);
    return ':' + out + '=' + value;
  }).join('') + ':linear=true';
}

async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function render(
  kind,
  { project, edl, beatMap, projectDir, workDir, number, size = '1080p', signal, onProgress },
) {
  signal?.throwIfAborted();
  if (kind === 'final') {
    const gate = project.gates.find((g) => g.id === 'cut' && g.state === 'approved');
    const proxy = project.renders.find((r) =>
      r.kind === 'proxy' && r.edlRevision === edl.revision &&
      (gate?.answer?.edlRevision !== undefined
        ? gate.answer.edlRevision === edl.revision
        : gate?.answer?.proxyId !== undefined
        ? gate.answer.proxyId === r.id
        : Date.parse(gate?.decidedAt) >= Date.parse(r.createdAt))
    );
    if (!gate || !proxy) {
      throw Object.assign(new Error('Approve a proxy of this edit before rendering the final'), {
        code: 'GATE_OPEN',
        gate: 'cut',
      });
    }
  }
  if (!['1080p', '4k'].includes(size)) throw new Error('Invalid final render size');
  if (number !== undefined && !(Number.isSafeInteger(number) && number > 0)) throw new Error('Invalid render number');
  const tools = await mediaTools(), font = await resolveFont(project.styleBible.styleGuide?.font);
  const silentClips = [];
  if (project.audio.clipAudio === 'under') {
    const ids = new Set();
    for (const { source } of edl.tracks.video) {
      if (source.kind !== 'segment') continue;
      ids.add(edl.schemaVersion === 1 ? project.clips.find(c => c.id === source.clipId)?.assetId : source.assetId);
    }
    for (const id of ids) {
      const probe = await probeMedia(original(projectDir, project, id), { tools, signal });
      if (!probe.streams.some((s) => s.codec_type === 'audio')) silentClips.push(id);
    }
  }
  const fontIdentity = await fileDigest(font.file);
  const styled = {
    ...project,
    styleBible: { ...project.styleBible, styleGuide: { ...project.styleBible.styleGuide, font: font.family } },
  };
  const graph = renderGraph(styled, edl, beatMap, {
    kind,
    size,
    ass: tools.filters.has('ass'),
    binaryIdentity: tools.identity,
    fontIdentity,
    silentClips,
  });
  const stages = new Set(graph.steps.map((s) => s.stage));
  const requirements = {
    conform: ['fps', 'scale', 'crop', 'setsar', 'format'],
    still: ['scale', 'crop', 'zoompan', 'setsar', 'format'],
    transition: ['tpad', 'setpts', 'xfade', 'format'],
    overlay: ['scale', 'loop', 'format', 'fade', 'setpts', 'overlay'],
    ass: ['ass'],
    'end-card': ['color'],
    'audio-event': ['aresample', 'aformat', 'atrim', 'asetpts', 'volume', 'afade', 'adelay', 'apad'],
    duck: ['asplit', 'sidechaincompress', 'amix'],
    mix: ['amix'],
    normalize: ['loudnorm'],
  };
  const needed = new Set([...stages].flatMap((s) => requirements[s] ?? []));
  if (edl.schemaVersion === 2) for (const { grade } of edl.tracks.video) {
    if (grade?.exposure || grade?.contrast || grade?.saturation) needed.add('eq');
    if (grade?.warmth) needed.add('colorbalance');
  }
  if (edl.endCard?.fadeToBlack !== false) needed.add('fade');
  requireMedia(tools, [...needed], ['libx264', ...(stages.has('normalize') ? ['aac', 'pcm_f32le'] : [])]);

  const work = (file) => canonicalInside(workDir, join(workDir, file));
  for (const dir of ['tmp', 'conform', 'segments', 'stills', 'overlays']) makeConfinedDir(workDir, join(workDir, dir));
  if (stages.has('ass')) {
    const dir = makeConfinedDir(workDir, join(workDir, 'overlays/fonts'));
    const path = canonicalInside(dir, join(dir, fontIdentity + extname(font.file)));
    if (!await exists(path)) replaceFileAtomic(path, await readFile(font.file));
  }
  for (const item of graph.artifacts) {
    signal?.throwIfAborted();
    const path = work(item.file);
    if (!await exists(path)) replaceFileAtomic(path, item.png ? await renderText(item.png, font) : item.text);
  }
  for (const [index, step] of graph.steps.entries()) {
    signal?.throwIfAborted();
    const out = work(step.output);
    if (await exists(out)) {
      onProgress?.({ stage: step.stage, index, total: graph.steps.length, cached: true });
      continue;
    }
    const tmp = join(dirname(out), randomUUID() + extname(out));
    try {
      const args = [], sourceFiles = [];
      for (const arg of step.args) {
        if (arg.startsWith('assets/')) {
          const file = original(projectDir, project, basename(arg, extname(arg)));
          sourceFiles.push(file);
          args.push(file);
        } else if (arg === step.output) args.push(tmp);
        else if (arg === '@loudnorm') {
          args.push(measuredFilter(JSON.parse(await readFile(work(step.measurement), 'utf8'))));
        } else if (/^(tmp|conform|segments|stills|overlays)\//.test(arg)) args.push(work(arg));
        else args.push(arg);
      }
      const progress = (seconds) => onProgress?.({ stage: step.stage, index, total: graph.steps.length, ...seconds });
      progress({ seconds: 0 });
      const result = await runMedia(tools.ffmpeg, args, {
        cwd: workDir,
        signal,
        sourceFiles,
        onProgress: onProgress ? progress : undefined,
      });
      if (step.stage === 'measure-loudness') {
        replaceFileAtomic(out, JSON.stringify(loudnessStats(result.stderr)));
      } else {
        // A successful stream copy can still be short (for example, an asset's sound
        // outlasts its picture). Check the actual frames before publishing or caching it.
        if (step.stage === 'segment' || step.output === graph.output) {
          const expected = step.stage === 'segment' ? Number(args[args.indexOf('-frames:v') + 1]) : edl.totalFrames;
          const probe = await probeMedia(tmp, { tools, signal });
          const actual = Number(probe.streams.find((stream) => stream.codec_type === 'video')?.nb_frames ?? 0);
          if (actual !== expected) {
            throw new Error(step.stage + ' has ' + actual + ' video frames; expected ' + expected);
          }
        }
        await rename(tmp, out);
      }
    } finally {
      await rm(tmp, { force: true });
    }
  }
  const source = work(graph.output);
  let n = number ??
    1 + Math.max(0, ...project.renders.filter((r) => r.kind === kind).map((r) => Number(r.id.split('-').at(-1)) || 0));
  let file;
  const temp = projectOutput(projectDir, 'renders', randomUUID() + '.mp4');
  try {
    await copyFile(source, temp);
    // Publish only complete renders. Concurrent callers never overwrite another revision.
    for (;;) {
      signal?.throwIfAborted();
      const name = kind + '-' + n + '.mp4', target = projectOutput(projectDir, 'renders', name);
      try {
        await link(temp, target);
        file = 'renders/' + name;
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        if (number === undefined) {
          n++;
          continue;
        }
        if (
          (await stat(temp)).size !== (await stat(target)).size || await fileDigest(temp) !== await fileDigest(target)
        ) throw new Error('Render number already used');
        file = 'renders/' + name;
        break;
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
  return {
    id: kind + '-' + n,
    kind,
    file,
    edlRevision: edl.revision,
    seconds: edl.totalFrames / edl.fps,
    size: kind === 'proxy' ? 'proxy' : size,
    upscaled: graph.upscaled,
    createdAt: new Date().toISOString(),
  };
}
export const renderProxy = (options) => render('proxy', options);
export const renderFinal = (options) => render('final', options);
