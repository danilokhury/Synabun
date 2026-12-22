// The edit owns the picture. The manifest carries a beat-based view for the
// storyboard and gate cards, plus planning metadata that never enters the EDL.
import { randomBytes } from 'node:crypto';
import { beatFrame } from '../../../mcp-server/dist/video-studio/edit/edl.js';

export function editMirrors(project, edit, grid) {
  const planned = new Map(project.shots.map(shot => [shot.id, shot]));
  // Track patches can contain frame-based overlays with no beat fields.
  // Snap only the manifest view. Rendering always uses the saved frames.
  function beat(frame) {
    if (!grid?.beats?.length) return Math.round(frame * edit.beatMap.bpm / (60 * edit.fps));
    let lo = 0, hi = grid.beats.length - 1;
    if (frame > beatFrame(grid, hi, edit.fps)) {
      return hi + Math.round((frame - beatFrame(grid, hi, edit.fps)) * grid.bpm / (60 * edit.fps));
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (beatFrame(grid, mid, edit.fps) < frame) lo = mid + 1;
      else hi = mid;
    }
    return lo && frame - beatFrame(grid, lo - 1, edit.fps) < beatFrame(grid, lo, edit.fps) - frame ? lo - 1 : lo;
  }
  function timing(event) {
    const startBeat = beat(event.startFrame);
    return { startBeat, beats: Math.max(1, beat(event.startFrame + event.frames) - startBeat) };
  }
  const shots = edit.tracks.video.map(event => {
    const { shotId: id, source } = event;
    const prior = planned.get(id);
    const sceneId = prior?.sceneId ?? (source.kind === 'segment'
      ? project.clips.find(c => c.id === source.clipId)?.sceneId
      : project.scenes.find(s => s.frameAssetId === source.assetId || s.candidates.includes(source.assetId) ||
          s.coverage.some(c => c.assetId === source.assetId))?.id);
    if (!sceneId) throw new Error('No scene for ' + id);
    const fallback = prior?.fallback;
    const status = source.kind === 'still' && fallback?.assetId === source.assetId ? 'fallback' : 'ready';
    return { id, sceneId, ...timing(event), source, status, ...(fallback && { fallback }) };
  });
  const overlays = edit.tracks.overlay.map(event => ({
    id: event.overlayId, kind: 'text', text: event.text, style: event.style, position: event.position, ...timing(event),
  }));
  return { shots, overlays, endCard: edit.endCard ?? null, editRevision: edit.revision };
}

export function editVersion(project, edlRevision, label, createdAt, renderId, gate) {
  const names = new Set(project.versions.map(v => v.label.trim().toLowerCase()));
  if (!renderId && names.has(label.toLowerCase())) {
    throw Object.assign(new Error('Version name already in use'), { status: 409 });
  }
  // A user label must never prevent an approval or the publication of a final.
  let unique = label;
  for (let i = 2; names.has(unique.toLowerCase()); i++) unique = label + ' (' + i + ')';
  return {
    id: 'ver_' + randomBytes(8).toString('hex'), label: unique, edlRevision, createdAt,
    ...(renderId && { renderId }),
    ...(gate && { approved: { at: gate.decidedAt, by: gate.decidedBy } }),
  };
}
