import { MOTION_PRESETS, PLANNER_DEFAULTS as D, type PlannerInput, type PlannedShot } from '../contracts.js';

export function grid(input: PlannerInput) {
  const beatSeconds = 60 / (input.beatMap?.bpm ?? input.bpm ?? NaN);
  const { min, max } = input.settings.shotSeconds;
  const totalBeats = Math.round(input.targetSeconds / beatSeconds);
  const minBeats = Math.max(1, Math.ceil(min / beatSeconds - 1e-9));
  const maxBeats = Math.floor(max / beatSeconds + 1e-9);
  const least = Math.max(input.scenes.length * D.minShotsPerScene, Math.ceil(totalBeats / maxBeats));
  const most = Math.floor(totalBeats / minBeats);
  if (input.scenes.length < D.minScenes || !Number.isFinite(beatSeconds) || beatSeconds <= 0 ||
    !Number.isSafeInteger(totalBeats) || !Number.isFinite(input.fps) || input.fps <= 0 ||
    minBeats > maxBeats || !Number.isFinite(least) || least > most || min <= 0 || max < min) {
    throw new Error('Storyboard, tempo and target must admit at least eight scenes with two whole-beat shots each');
  }
  const count = Math.max(least, Math.min(most, Math.round(totalBeats * beatSeconds / ((min + max) / 2))));
  const short = Math.floor(totalBeats / count);
  const lengths = Array<number>(count).fill(short);
  // Assign longer holds to quieter sections. Break equal-energy ties in spaced order.
  const longCount = totalBeats % count;
  const sections = input.beatMap?.sections ?? [];
  const offset = input.beatMap?.offset ?? input.offset ?? 0;
  const ranked = lengths.map((_, i) => {
    const time = offset + i / count * totalBeats * beatSeconds;
    return { i, energy: sections.find(s => time >= s.start && time < s.end)?.energy ?? 0, phase: (i * longCount) % count };
  }).sort((a, b) => a.energy - b.energy || a.phase - b.phase || a.i - b.i);
  for (const { i } of ranked.slice(0, longCount)) lengths[i]++;
  const beatTimes = input.beatMap?.beats ?? [];
  // The music event starts at the first beat in its source. Offset is source preroll, not picture time.
  const lastBeat = Math.max(0, beatTimes.length - 1);
  const lastTime = beatTimes[lastBeat] ?? offset;
  const frame = (beat: number) => {
    const time = beatTimes[beat] ?? (lastTime + (beat - lastBeat) * beatSeconds);
    return beat === 0 ? 0 : Math.round((time - offset) * input.fps);
  };
  return { beatSeconds, totalBeats, totalFrames: frame(totalBeats), lengths, frame };
}

export function shotLayout(input: PlannerInput, timing: ReturnType<typeof grid>, heroes: string[], clipSeconds: number) {
  const { scenes } = input;
  const slots = scenes.map(() => D.minShotsPerScene as number);
  const weights = scenes.map(s => s.weight ?? 1);
  if (weights.some(w => !Number.isFinite(w) || w <= 0)) throw new Error('Invalid scene weight');
  for (let allocated = slots.length * D.minShotsPerScene; allocated < timing.lengths.length; allocated++) {
    let next = 0;
    for (let i = 1; i < slots.length; i++) if ((slots[i] + 1) / weights[i] < (slots[next] + 1) / weights[next]) next = i;
    slots[next]++;
  }
  const longest = Math.max(...timing.lengths) * timing.beatSeconds;
  const usable = Math.max(0, clipSeconds - D.untrustedHeadSeconds - D.untrustedTailSeconds);
  const segmentCounts = scenes.map((scene, i) => {
    const rank = heroes.indexOf(scene.id);
    if (rank < 0) return 0;
    // Budget for two good segments, plus the third in half the long clips where it fits.
    const hoped = clipSeconds >= 10 && rank % 2 === 0 ? D.hopedSegmentsPerClip : D.plannedSegmentsPerClip;
    return Math.min(hoped, Math.floor(usable / longest), slots[i]);
  });
  // Shift one shot between near-equal scene shares when it lets two odd still counts use paired crops.
  const odd = slots.map((_, i) => i).filter(i => (slots[i] - segmentCounts[i]) % 2 === 1);
  for (let j = 1; j < odd.length; j += 2) {
    let from = odd[j - 1], to = odd[j];
    if (slots[from] - segmentCounts[from] === 1 || slots[from] === D.minShotsPerScene) [from, to] = [to, from];
    if (slots[from] > D.minShotsPerScene && slots[from] > segmentCounts[from]) { slots[from]--; slots[to]++; }
  }
  let startBeat = 0, coverage = 0;
  const shots: Array<PlannedShot & { stillId?: string; fallbackSceneId?: string }> = [];
  for (const [i, scene] of scenes.entries()) {
    const count = slots[i], segments = segmentCounts[i], stills = count - segments;
    const images = Math.max(Math.ceil(stills / D.shotsPerStill), segments === 0 && stills === 2 ? 2 : 0);
    coverage += Math.max(0, images - (heroes.includes(scene.id) ? 0 : 1));
    let used = 0;
    const firstPreset = new Map<number, string>();
    for (let j = 0; j < count; j++) {
      const n = shots.length, beats = timing.lengths[n];
      const startFrame = timing.frame(startBeat);
      const segment = Math.floor((j + 1) * segments / count + 0.5) > Math.floor(j * segments / count + 0.5);
      const slot = images ? used % images : 0;
      const shot: typeof shots[number] = {
        id: 'sh_' + String(n + 1).padStart(3, '0'), sceneId: scene.id, startBeat, beats, startFrame,
        frames: timing.frame(startBeat + beats) - startFrame, kind: segment ? 'segment' : 'still', hasFallback: segment,
      };
      if (!Number.isSafeInteger(shot.frames) || shot.frames < 1) throw new Error('Beat grid must advance in frames');
      if (segment) shot.fallbackSceneId = scene.id;
      else {
        shot.stillId = !heroes.includes(scene.id) && slot === 0 ? scene.id : 'cv_' + i.toString(36) + 'x' + slot.toString(36);
        const previous = shots.at(-1)?.motion?.preset;
        const preset = MOTION_PRESETS.map((_, j) => MOTION_PRESETS[(n + j) % MOTION_PRESETS.length])
          .find(p => p !== previous && p !== firstPreset.get(slot))!;
        shot.motion = { preset, amount: 0.08, crop: used >= images ? 'punched-in' : 'wide' };
        firstPreset.set(slot, preset);
        used++;
      }
      shots.push(shot);
      startBeat += beats;
    }
  }
  return { shots, coverage };
}
