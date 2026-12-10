import type { BeatMap, Edl, EdlAudioEvent, EdlVideoEvent, ShotSource, VideoProject } from '../contracts.js';
import { resolveFinalSize } from '../core/aspect.js';
import { chooseMotion, resolveMotions } from './motion.js';

export function beatFrame(map: BeatMap, beat: number, fps: number): number {
  if (!Number.isSafeInteger(beat) || beat < 0 || !(map.bpm > 0 && Number.isFinite(map.bpm))) {
    throw new Error('Invalid beat');
  }
  const last = map.beats.length - 1;
  const time = map.beats[beat] ??
    (last >= 0 ? map.beats[last] + (beat - last) * 60 / map.bpm : map.offset + beat * 60 / map.bpm);
  // The edit starts at the music's first beat. Its offset is trimmed on the music track.
  return Math.round((time - map.offset) * fps);
}

export function resolveSource(project: VideoProject, source: ShotSource) {
  if (source.kind === 'still') {
    const asset = project.assets[source.assetId];
    if (asset?.kind !== 'image') throw new Error('Missing still ' + source.assetId);
    return { asset, assetId: source.assetId, segment: undefined };
  }
  if (source.kind !== 'segment') throw new Error('Unknown shot source');
  const clip = project.clips.find((c) => c.id === source.clipId);
  const assetId = clip?.assetId, segment = clip?.segments.find((s) => s.id === source.segmentId);
  if (!assetId || !segment || project.assets[assetId]?.kind !== 'video') {
    throw new Error('Missing segment ' + source.segmentId);
  }
  return { asset: project.assets[assetId], assetId, segment };
}

function bounds(project: VideoProject, event: EdlVideoEvent, fps: number) {
  const { asset, segment } = resolveSource(project, event.source);
  if (segment) {
    const start = event.sourceInFrame ?? Math.round(segment.in * fps);
    const end = Math.min(Math.round(segment.out * fps), Math.round((asset.durationSeconds ?? NaN) * fps));
    if (
      !(segment.in >= 0 && segment.out > segment.in) || !Number.isSafeInteger(start) ||
      start < Math.round(segment.in * fps) || !(start + event.frames <= end)
    ) {
      throw new Error('Source too short or out of range for ' + event.shotId);
    }
  } else if (event.source.kind === 'still' && event.source.motion) chooseMotion(0, undefined, event.source.motion);
}

function audioEvent(
  project: VideoProject,
  assetId: EdlAudioEvent['assetId'],
  total: number,
  offset: number,
  music: boolean,
): EdlAudioEvent {
  const duration = project.assets[assetId]?.durationSeconds ?? 0;
  const frames = Math.min(total, Math.floor((duration - offset) * project.settings.fps + 1e-6));
  if (frames < 1 || (music && frames < total)) throw new Error('Audio source too short: ' + assetId);
  return {
    id: music ? 'music' : 'narration',
    assetId,
    startFrame: 0,
    frames,
    sourceInSeconds: offset,
    fadeInSeconds: music ? 0.3 : 0,
    fadeOutSeconds: music ? 1.5 : 0,
  };
}

export function buildEdl(project: VideoProject, map: BeatMap): Edl {
  const { fps } = project.settings;
  const { width, height } = resolveFinalSize(project.settings);
  const at = (beat: number) => beatFrame(map, beat, fps);
  let cursor = 0;
  const order = new Map(project.scenes.map((s, i) => [s.id, i]));
  const shots = [...project.shots].sort((a, b) =>
    order.get(a.sceneId)! - order.get(b.sceneId)! || a.startBeat - b.startBeat
  );
  const video = shots.map((shot): EdlVideoEvent => {
    if (!order.has(shot.sceneId) || !(shot.beats > 0)) throw new Error('Invalid planned shot ' + shot.id);
    const startFrame = at(cursor);
    cursor += shot.beats;
    const event: EdlVideoEvent = {
      id: shot.id,
      shotId: shot.id,
      source: shot.source,
      startFrame,
      frames: at(cursor) - startFrame,
    };
    if (event.source.kind === 'segment') {
      const source = event.source;
      const clip = project.clips.find((c) => c.id === source.clipId);
      const segment = clip?.segments.find((s) => s.id === source.segmentId);
      const approved = segment?.approved ?? project.gates.some((g) => g.id === 'clips' && g.state === 'approved');
      if (approved && segment && clip?.assetId && shot.status !== 'fallback') {
        event.sourceInFrame = Math.round(segment.in * fps);
        try {
          bounds(project, event, fps);
        } catch (err) {
          if (!shot.fallback) throw err;
          event.source = shot.fallback;
          delete event.sourceInFrame;
        }
      } else if (shot.fallback) event.source = shot.fallback;
      else throw new Error('No approved segment or fallback for ' + shot.id);
    }
    return event;
  });
  const totalFrames = at(cursor + (project.endCard?.beats ?? 0));
  const { musicAssetId, narrationAssetId } = project.audio;
  const edl: Edl = {
    schema: 'synabun.video-studio.edl',
    schemaVersion: 1,
    projectId: project.id,
    revision: 1,
    createdAt: project.updatedAt,
    width,
    height,
    fps,
    totalFrames,
    endCard: project.endCard,
    beatMap: { source: map.source, offset: map.offset, bpm: map.bpm },
    tracks: {
      video: resolveMotions(video),
      overlay: project.overlays.map((o) => ({
        ...o,
        overlayId: o.id,
        startFrame: at(o.startBeat),
        frames: at(o.startBeat + o.beats) - at(o.startBeat),
      })),
      music: musicAssetId ? [audioEvent(project, musicAssetId, totalFrames, map.offset, true)] : [],
      narration: narrationAssetId ? [audioEvent(project, narrationAssetId, totalFrames, 0, false)] : [],
    },
  };
  validateEdl(edl, project, map);
  return edl;
}

function gridIndices(map: BeatMap, fps: number, total: number) {
  const grid = new Map<number, number>();
  let previous = -1;
  for (let i = 0;; i++) {
    const frame = beatFrame(map, i, fps);
    if (!Number.isSafeInteger(frame) || frame <= previous) throw new Error('Invalid beat spacing');
    if (frame > total) break;
    grid.set(frame, i);
    previous = frame;
  }
  return grid;
}

export function validateEdl(edl: Edl, project: VideoProject, map: BeatMap): void {
  const { fps, totalFrames, tracks } = edl;
  if (
    edl.schema !== 'synabun.video-studio.edl' || edl.projectId !== project.id || edl.schemaVersion !== 1 ||
    !Number.isFinite(fps) || !(fps > 0 && fps <= 240) ||
    !Number.isSafeInteger(totalFrames) || totalFrames <= 0 || totalFrames > fps * 86400 ||
    ![edl.width, edl.height].every((n) => Number.isInteger(n) && n >= 2 && n <= 8192 && n % 2 === 0)
  ) throw new Error('Invalid EDL dimensions or duration');
  if (edl.beatMap.bpm !== map.bpm || edl.beatMap.offset !== map.offset || edl.beatMap.source !== map.source) {
    throw new Error('EDL grid has changed');
  }
  const grid = gridIndices(map, fps, totalFrames);
  function inside(event: { startFrame: number; frames: number }) {
    if (
      !Number.isSafeInteger(event.startFrame) || event.startFrame < 0 || !Number.isSafeInteger(event.frames) ||
      event.frames < 1 || event.startFrame + event.frames > totalFrames
    ) throw new Error('Event outside timeline');
  }
  let cursor = 0;
  const ids = new Set<string>();
  for (const e of tracks.video) {
    inside(e);
    if (ids.has(e.shotId)) throw new Error('Duplicate shot ' + e.shotId);
    ids.add(e.shotId);
    if (cursor !== e.startFrame) throw new Error('Video gap or overlap at ' + e.id);
    cursor += e.frames;
    if (!grid.has(cursor)) throw new Error('Cut off beat at ' + e.id);
    bounds(project, e, fps);
    if (e.transitionOut && e.transitionOut.kind !== 'cut') {
      if (
        !['fade', 'fadeblack'].includes(e.transitionOut.kind) || !Number.isSafeInteger(e.transitionOut.frames) ||
        e.transitionOut.frames < 1 || e.transitionOut.frames > e.frames || cursor >= totalFrames
      ) throw new Error('Invalid transition');
    }
  }
  if (
    !tracks.video.length || !grid.has(totalFrames) || !grid.has(cursor) || (edl.endCard && !(edl.endCard.beats > 0)) ||
    grid.get(totalFrames)! - grid.get(cursor)! !== (edl.endCard?.beats ?? 0)
  ) throw new Error('Uncovered end of timeline');
  for (const e of tracks.overlay) {
    inside(e);
    if (
      !['title', 'caption', 'lower-third', 'end-card'].includes(e.style) ||
      !['top', 'bottom', 'center', 'lower-third'].includes(e.position)
    ) throw new Error('Invalid overlay style');
  }
  for (const events of [tracks.music, tracks.narration]) {
    let end = 0;
    for (const e of events) {
      inside(e);
      if (e.startFrame < end) throw new Error('Audio events overlap');
      end = e.startFrame + e.frames;
      const asset = project.assets[e.assetId], offset = e.sourceInSeconds ?? 0;
      if (
        asset?.kind !== 'audio' || !(offset >= 0 && offset + e.frames / fps <= (asset.durationSeconds ?? 0) + 1e-6) ||
        !(Number.isFinite(e.gainDb ?? 0) && Number.isFinite(offset)) ||
        ![e.fadeInSeconds ?? 0, e.fadeOutSeconds ?? 0].every((n) => Number.isFinite(n) && n >= 0)
      ) throw new Error('Invalid audio event ' + e.id);
    }
  }
}

/** Replace the named tracks in one revision. Reorders, swaps and retimes are supplied as frame events. */
export type EdlPatch = { tracks?: Partial<Edl['tracks']>; totalFrames?: number; endCard?: Edl['endCard'] };
export function patchEdl(
  edl: Edl,
  patch: EdlPatch,
  project: VideoProject,
  map: BeatMap,
  expectedRevision: number,
): Edl {
  if (edl.revision !== expectedRevision) {
    throw Object.assign(new Error('EDL revision conflict'), { code: 'revision_conflict', status: 409 });
  }
  const next: Edl = structuredClone({
    ...edl,
    totalFrames: patch.totalFrames ?? edl.totalFrames,
    endCard: patch.endCard === undefined ? edl.endCard : patch.endCard,
    tracks: { ...edl.tracks, ...patch.tracks },
    revision: edl.revision + 1,
  });
  if (patch.tracks?.video) next.tracks.video = resolveMotions(next.tracks.video);
  validateEdl(next, project, map);
  return next;
}
