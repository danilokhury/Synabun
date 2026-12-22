import { isDeepStrictEqual } from 'node:util';
import {
  FIX_RUNGS, isAssetId, VIDEO_STUDIO_LIMITS_V2,
  type BeatMap, type Edl, type EdlAudioEvent, type EdlChange, type EdlV2, type EdlVideoEvent,
  type ShotSource, type StillMotion, type VideoProject, type VideoProjectV2,
} from '../contracts.js';
import { resolveFinalSize } from '../core/aspect.js';
import { gateApproved } from '../core/gates.js';
import { isObject } from '../core/schema.js';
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

function attempt(project: VideoProject, source: Extract<ShotSource, { kind: 'segment' }>) {
  const clip = project.clips.find(c => c.id === source.clipId);
  const assetId = source.assetId === undefined ? clip?.assetId : source.assetId;
  if (!clip || !isAssetId(assetId) || project.assets[assetId]?.kind !== 'video' ||
      (source.assetId !== undefined && !clip.attempts.includes(assetId))) {
    throw new Error('Missing clip attempt for ' + source.clipId);
  }
  return { assetId, clip, asset: project.assets[assetId] };
}

/** Look up a window when making a selection. A committed v2 cut already has its frame range. */
export function resolveSource(project: VideoProject, source: ShotSource) {
  if (source.kind === 'still') {
    const asset = project.assets[source.assetId];
    if (asset?.kind !== 'image') throw new Error('Missing still ' + source.assetId);
    return { asset, assetId: source.assetId, segment: undefined };
  }
  if (source.kind !== 'segment') throw new Error('Unknown shot source');
  const { assetId, asset, clip } = attempt(project, source);
  const windows = clip.assetId === assetId ? clip.segments : clip.segmentsByAttempt?.[assetId];
  const segment = windows?.find(s => s.id === source.segmentId);
  if (!segment) throw new Error('Missing segment ' + source.segmentId);
  return { asset, assetId, segment };
}

function bounds(project: VideoProject, event: EdlVideoEvent, fps: number) {
  const { asset, assetId, segment } = resolveSource(project, event.source);
  if (segment) {
    const start = event.sourceInFrame ?? Math.round(segment.in * fps);
    const end = Math.min(Math.round(segment.out * fps), Math.round((asset.durationSeconds ?? NaN) * fps));
    if (
      !(segment.in >= 0 && segment.out > segment.in) || !Number.isSafeInteger(start) ||
      start < Math.round(segment.in * fps) || !(start + event.frames <= end)
    ) {
      throw new Error('Source too short or out of range for ' + event.shotId);
    }
    return { assetId, segment, start };
  } else if (event.source.kind === 'still' && event.source.motion) chooseMotion(0, undefined, event.source.motion);
}

/** Freeze both the attempt and the absolute first frame while the selected window is known. */
function pin(event: EdlVideoEvent, project: VideoProject, fps: number) {
  if (event.source.kind !== 'segment') return;
  const selected = bounds(project, event, fps);
  if (!selected) throw new Error('Expected a segment');
  event.source = { ...event.source, assetId: selected.assetId };
  event.sourceInFrame = selected.start;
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

export interface EditMeta {
  by?: EdlChange['by'];
  createdAt?: string;
  summary?: string;
}

export interface BuildOptions extends EditMeta {
  previous?: Edl | null;
  reset?: boolean;
}

function record(edl: Edl, parent: number | null, meta: EditMeta, change: Omit<EdlChange, 'by'>) {
  edl.parent = parent;
  edl.revision = (parent ?? 0) + 1;
  edl.createdAt = meta.createdAt ?? edl.createdAt;
  edl.change = { ...change, by: meta.by ?? 'agent', summary: meta.summary ?? change.summary };
}

export function buildEdl(project: VideoProjectV2, map: BeatMap, options?: BuildOptions): EdlV2;
export function buildEdl(project: VideoProject, map: BeatMap, options?: BuildOptions): Edl;
export function buildEdl(project: VideoProject, map: BeatMap, options: BuildOptions = {}): Edl {
  const { previous } = options;
  if (previous && previous.projectId !== project.id) throw new Error('EDL belongs to a different project');
  if (previous?.change && previous.change.rung !== 'build' && options.reset !== true) {
    throw Object.assign(new Error('The edit has changes. Set reset to true to rebuild it.'), {
      code: 'EDIT_HAS_CHANGES', status: 409,
    });
  }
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
      try {
        const selected = bounds(project, event, fps);
        if (!selected || !(selected.segment.approved ?? gateApproved(project, 'clips')) || shot.status === 'fallback') {
          throw new Error('No approved segment or fallback for ' + shot.id);
        }
        if (project.schemaVersion === 2) event.source = { ...event.source, assetId: selected.assetId };
        event.sourceInFrame = selected.start;
      } catch (err) {
        if (!shot.fallback) throw err;
        event.source = shot.fallback;
        delete event.sourceInFrame;
      }
    }
    return event;
  });
  const totalFrames = at(cursor + (project.endCard?.beats ?? 0));
  const { musicAssetId, narrationAssetId } = project.audio;
  const edl: Edl = {
    schema: 'synabun.video-studio.edl',
    schemaVersion: project.schemaVersion ?? 1,
    projectId: project.id,
    revision: 1,
    createdAt: project.updatedAt,
    width,
    height,
    fps,
    totalFrames,
    endCard: structuredClone(project.endCard),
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
  if (project.schemaVersion === 2) {
    edl.tracks.caption = [];
    record(edl, previous?.revision ?? null, options, {
      rung: 'build', shotIds: video.map(e => e.shotId), summary: previous ? 'Rebuilt the edit' : 'Built the edit',
    });
  }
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

function checkRevision(edl: Edl, project: VideoProject): asserts edl is EdlV2 {
  const { revision, parent, change, tracks } = edl;
  if (edl.schema !== 'synabun.video-studio.edl' || edl.projectId !== project.id || edl.schemaVersion !== 2 ||
      !Number.isSafeInteger(revision) || revision < 1 || parent !== (revision === 1 ? null : revision - 1) ||
      typeof edl.createdAt !== 'string' || !Number.isFinite(Date.parse(edl.createdAt))) {
    throw new Error('Invalid EDL revision');
  }
  if (change !== undefined && (
    !isObject(change) || ![...FIX_RUNGS, 'build', 'restore'].includes(change.rung) ||
    !['owner', 'agent'].includes(change.by) || typeof change.summary !== 'string' || !change.summary.trim() ||
    !Array.isArray(change.shotIds) || change.shotIds.some(id => typeof id !== 'string' || !id) ||
    (change.rung === 'restore'
      ? change.from === undefined || !Number.isSafeInteger(change.from) || change.from < 1 || change.from >= revision
      : change.from !== undefined)
  )) throw new Error('Invalid EDL change');
  if (!Array.isArray(tracks.caption) || tracks.caption.length ||
      tracks.overlay.some(o => o.kind !== 'text')) throw new Error('Invalid v2 overlay or caption track');
  for (const e of tracks.video) {
    if (typeof e.shotId !== 'string' || !e.shotId || typeof e.id !== 'string' || !e.id) throw new Error('Invalid shot id');
    if (!isAssetId(e.source.assetId)) throw new Error('Missing asset pin for ' + e.shotId);
    if (e.source.kind === 'segment') {
      const { asset } = attempt(project, e.source);
      const start = e.sourceInFrame;
      if (typeof e.source.segmentId !== 'string' || !e.source.segmentId ||
          start === undefined || !Number.isSafeInteger(start) || start < 0 || 'motion' in e.source ||
          !(start + e.frames <= Math.round((asset.durationSeconds ?? NaN) * edl.fps))) {
        throw new Error('Invalid segment trim for ' + e.shotId);
      }
    } else if (e.source.kind !== 'still' || e.sourceInFrame !== undefined || project.assets[e.source.assetId]?.kind !== 'image' ||
               'clipId' in e.source || 'segmentId' in e.source) throw new Error('Invalid still source');
    if ('repairs' in e) throw new Error('Unsupported shot repairs');
    if (e.grade !== undefined && (!isObject(e.grade) || Object.entries(e.grade).some(([key, value]) =>
      !['exposure', 'contrast', 'saturation', 'warmth'].includes(key) ||
      typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1
    ))) throw new Error('Invalid shot grade for ' + e.shotId);
  }
}

/** No grid lookup on history reads. Validate the full timeline before publishing or rendering. */
export function migrateEdl(edl: Edl, project: VideoProject): EdlV2 {
  const next = structuredClone(edl);
  if (next.schemaVersion === 1) {
    next.schemaVersion = 2;
    next.parent = next.revision === 1 ? null : next.revision - 1;
    next.tracks.caption = [];
    for (const overlay of next.tracks.overlay) overlay.kind = 'text';
    // v1 resolved neighbouring presets at render time. Save that result once.
    next.tracks.video = resolveMotions(next.tracks.video);
    for (const e of next.tracks.video) {
      if (e.source.kind === 'segment') {
        delete e.source.assetId;
        // Older archived edits can name windows no longer listed. An explicit trim
        // needs only the migration-day pick, while an implicit one needs that window.
        if (e.sourceInFrame === undefined) pin(e, project, next.fps);
        else e.source.assetId = attempt(project, e.source).assetId;
      } else delete e.sourceInFrame;
    }
  } else if (next.schemaVersion !== 2) {
    throw new Error('Unsupported EDL schemaVersion ' + String(next.schemaVersion));
  }
  checkRevision(next, project);
  return next;
}

export function validateEdl(edl: Edl, project: VideoProject, map: BeatMap): void {
  const { fps, totalFrames, tracks } = edl;
  if (edl.schemaVersion === 2) checkRevision(edl, project);
  if (
    edl.schema !== 'synabun.video-studio.edl' || edl.projectId !== project.id || ![1, 2].includes(edl.schemaVersion) ||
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
  for (const [index, e] of tracks.video.entries()) {
    inside(e);
    if (ids.has(e.shotId)) throw new Error('Duplicate shot ' + e.shotId);
    ids.add(e.shotId);
    if (cursor !== e.startFrame) throw new Error('Video gap or overlap at ' + e.id);
    cursor += e.frames;
    if (!grid.has(cursor)) throw new Error('Cut off beat at ' + e.id);
    // A later analysis can replace the library's segments. checkRevision already
    // checked the frozen [sourceInFrame, sourceInFrame + frames) against the asset.
    if (edl.schemaVersion === 1 || e.source.kind === 'still') bounds(project, e, fps);
    if (e.transitionOut && e.transitionOut.kind !== 'cut') {
      if (
        !['fade', 'fadeblack'].includes(e.transitionOut.kind) || !Number.isSafeInteger(e.transitionOut.frames) ||
        e.transitionOut.frames < 1 || e.transitionOut.frames > e.frames || cursor >= totalFrames ||
        e.transitionOut.frames > (tracks.video[index + 1]?.frames ?? totalFrames - cursor)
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

function requireEdlRevision(edl: Edl, expectedRevision: number) {
  if (edl.revision !== expectedRevision) {
    throw Object.assign(new Error('EDL revision conflict'), { code: 'revision_conflict', status: 409 });
  }
}

function changedShots(before: Edl, after: Edl) {
  const old = new Map(before.tracks.video.map(e => [e.shotId, e]));
  const ids = [];
  for (const e of after.tracks.video) {
    if (!isDeepStrictEqual(old.get(e.shotId), e)) ids.push(e.shotId);
    old.delete(e.shotId);
  }
  return ids.concat([...old.keys()]);
}

/** Replace the named tracks in one revision. Reorders, swaps and retimes are supplied as frame events. */
export type EdlPatch = { tracks?: Partial<Edl['tracks']>; totalFrames?: number; endCard?: Edl['endCard'] };
export function patchEdl(
  edl: Edl,
  patch: EdlPatch,
  project: VideoProject,
  map: BeatMap,
  expectedRevision: number,
  meta: EditMeta = {},
): Edl {
  requireEdlRevision(edl, expectedRevision);
  const next: Edl = structuredClone({
    ...edl,
    totalFrames: patch.totalFrames ?? edl.totalFrames,
    endCard: patch.endCard === undefined ? edl.endCard : patch.endCard,
    tracks: { ...edl.tracks, ...patch.tracks },
    revision: edl.revision + 1,
  });
  if (next.schemaVersion === 2) {
    if (patch.tracks?.video) {
      const previous = new Map(edl.tracks.video.map(e => [e.shotId, e]));
      for (const [i, event] of next.tracks.video.entries()) {
        const old = previous.get(event.shotId);
        if (!old || old.sourceInFrame !== event.sourceInFrame || old.frames !== event.frames ||
            !isDeepStrictEqual(old.source, event.source)) pin(event, project, next.fps);
        if (event.source.kind === 'still') event.source.motion ??= chooseMotion(i);
      }
    }
    if (patch.tracks?.overlay) for (const overlay of next.tracks.overlay) overlay.kind ??= 'text';
    next.createdAt = project.updatedAt;
    record(next, edl.revision, meta, {
      rung: 'edit', shotIds: changedShots(edl, next), summary: 'Updated the edit tracks',
    });
  } else if (patch.tracks?.video) next.tracks.video = resolveMotions(next.tracks.video);
  validateEdl(next, project, map);
  return next;
}

export interface ShotPatch {
  source?: ShotSource;
  sourceInFrame?: number;
  motion?: StillMotion;
  transitionOut?: EdlVideoEvent['transitionOut'] | null;
  grade?: EdlVideoEvent['grade'] | null;
}

function checkShotPatch(patch: unknown) {
  const fields = ['source', 'sourceInFrame', 'motion', 'transitionOut', 'grade'];
  if (!isObject(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !fields.includes(k)) ||
      ('source' in patch && !isObject(patch.source)) || ('motion' in patch && !isObject(patch.motion)) ||
      ('transitionOut' in patch && patch.transitionOut !== null && !isObject(patch.transitionOut))) {
    throw new Error('Invalid shot patch');
  }
}

/** One fixed timeline slot. Never resolve neighbours' motions again on a targeted change. */
export function patchShot(
  edl: Edl, shotId: string, patch: ShotPatch, project: VideoProject, map: BeatMap,
  expectedRevision: number, meta: EditMeta = {},
): EdlV2 {
  requireEdlRevision(edl, expectedRevision);
  checkShotPatch(patch);
  const next = migrateEdl(edl, project);
  const index = next.tracks.video.findIndex(e => e.shotId === shotId);
  if (index < 0) throw new Error('Unknown shot ' + shotId);
  const event: EdlVideoEvent = next.tracks.video[index];
  if (patch.source !== undefined) {
    event.source = structuredClone(patch.source);
    delete event.sourceInFrame;
    pin(event, project, next.fps);
    if (event.source.kind === 'still') event.source.motion ??= chooseMotion(index);
  }
  if (patch.sourceInFrame !== undefined) {
    if (event.source.kind !== 'segment') throw new Error('Only a segment has a source frame');
    event.sourceInFrame = patch.sourceInFrame;
    bounds(project, event, next.fps);
  }
  if (patch.motion !== undefined) {
    if (event.source.kind !== 'still') throw new Error('Only a still has motion');
    event.source.motion = chooseMotion(index, undefined, patch.motion);
  }
  if (patch.transitionOut === null) delete event.transitionOut;
  else if (patch.transitionOut !== undefined) event.transitionOut = structuredClone(patch.transitionOut);
  if (patch.grade === null) delete event.grade;
  else if (patch.grade !== undefined) event.grade = structuredClone(patch.grade);
  next.createdAt = project.updatedAt;
  record(next, edl.revision, meta, { rung: 'edit', shotIds: [shotId], summary: 'Updated shot ' + shotId });
  validateEdl(next, project, map);
  return next;
}

/** Append the earlier picture to the current line of history, without rebuilding any track. */
export function restoreEdl(
  current: Edl, target: Edl, project: VideoProject, map: BeatMap, expectedRevision: number, meta: EditMeta = {},
): EdlV2 {
  requireEdlRevision(current, expectedRevision);
  if (current.projectId !== project.id || target.revision > current.revision) throw new Error('Invalid restore target');
  const next = migrateEdl(target, project);
  next.createdAt = project.updatedAt;
  record(next, current.revision, meta, {
    rung: 'restore', from: target.revision, shotIds: changedShots(current, next),
    summary: 'Restored revision ' + target.revision,
  });
  validateEdl(next, project, map);
  return next;
}

export function versionRevision(project: VideoProjectV2, versionId: string): number {
  const version = project.versions.find(v => v.id === versionId);
  if (!version) throw Object.assign(new Error('Unknown version ' + versionId), { code: 'VERSION_NOT_FOUND', status: 404 });
  return version.edlRevision;
}

/** Count the new head in the last 200. Named revisions and published renders survive indefinitely. */
export function canPruneEdlRevision(project: VideoProjectV2, revision: number, head: number): boolean {
  return Number.isSafeInteger(revision) && revision > 0 && Number.isSafeInteger(head) &&
    revision <= head - VIDEO_STUDIO_LIMITS_V2.edlHistory &&
    !project.versions.some(v => v.edlRevision === revision) && !project.renders.some(r => r.edlRevision === revision);
}
