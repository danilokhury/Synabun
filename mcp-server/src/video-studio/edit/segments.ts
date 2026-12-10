import { PLANNER_DEFAULTS, type Segment } from '../contracts.js';

/** Samples in source time; motion, sharpness and scene-change strength in [0,1]. */
export interface FrameMeasure {
  seconds: number;
  motion: number;
  sharpness: number;
  cut: number;
}

export function selectSegments(
  frames: FrameMeasure[],
  duration: number,
  bpm: number,
  beats = Math.max(1, Math.round(2.25 * bpm / 60)),
): Segment[] {
  const length = beats * 60 / bpm;
  if (
    !Number.isFinite(length) || bpm <= 0 || !Number.isInteger(beats) || beats < 1 || length < 1 || length > 3 + 1e-8
  ) {
    throw new RangeError('A segment needs whole beats and one to three seconds');
  }
  const { untrustedHeadSeconds: head, untrustedTailSeconds: tail, hopedSegmentsPerClip: limit } = PLANNER_DEFAULTS;
  const scores = [0], cuts = [0];
  frames.forEach((f, i) => {
    if (
      ![f.seconds, f.motion, f.sharpness, f.cut].every(Number.isFinite) || (i && f.seconds <= frames[i - 1].seconds)
    ) {
      throw new Error('Expected ordered frame measurements');
    }
    scores.push(scores[i] + 0.6 * f.sharpness + 0.4 * f.motion);
    cuts.push(cuts[i] + Number(f.cut >= 0.4));
  });
  let end = 0;
  const windows: Omit<Segment, 'id'>[] = [];
  frames.forEach(({ seconds: start }, i) => {
    if (start < head || start + length > duration - tail + 1e-8) return;
    while (end < frames.length && frames[end].seconds < start + length - 1e-8) end++;
    // A cut at the window's first sample is safe. Crossing one is not.
    if (cuts[end] !== cuts[i + 1]) return;
    windows.push({ in: start, out: start + length, score: (scores[end] - scores[i]) / (end - i) });
  });
  // Best compatible set: a good window in the middle must not crowd out two better neighbours.
  type Choice = { value: number; picks: number[] };
  const dp: Choice[][] = [Array.from({ length: limit + 1 }, () => ({ value: 0, picks: [] }))];
  let compatible = 0;
  windows.forEach((w, i) => {
    while (compatible < i && windows[compatible].out <= w.in + 1e-8) compatible++;
    dp.push(dp[i].map((skip, n) => {
      if (!n) return skip;
      const earlier = dp[compatible][n - 1], value = earlier.value + 1 + w.score!;
      return value > skip.value ? { value, picks: [...earlier.picks, i] } : skip;
    }));
  });
  return dp[windows.length][limit].picks.map((j, i) => ({
    ...windows[j],
    id: 'sg_' + (i + 1),
    reason: 'Continuous window ranked by sharpness and motion',
  }));
}
