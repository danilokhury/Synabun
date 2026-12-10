import type { BeatMap } from '../contracts.js';
import { fft } from './fft.js';

export const SAMPLE_RATE = 22050;
const SIZE = 1024, HOP = 512, STEP = HOP / SAMPLE_RATE;
const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));

export function fixedGrid(bpm: number, offset = 0, durationSeconds = 120): BeatMap {
  if (
    !(bpm > 0 && bpm <= 1000 && offset >= 0 && durationSeconds >= 0) ||
    ![bpm, offset, durationSeconds].every(Number.isFinite)
  ) throw new RangeError('Invalid beat grid');
  const count = Math.max(0, Math.floor((durationSeconds - offset) * bpm / 60 + 1e-9) + 1);
  if (count > 1_000_000) throw new RangeError('Beat grid exceeds one million beats');
  const beats = Array.from({ length: count }, (_, i) => offset + i * 60 / bpm);
  return {
    bpm,
    offset,
    beats,
    source: 'fixed-grid',
    confidence: 0,
    durationSeconds,
    downbeats: beats.filter((_, i) => i % 4 === 0),
  };
}

function spectrum(pcm: Float32Array) {
  const real = new Float64Array(SIZE), imag = new Float64Array(SIZE), previous = new Float64Array(SIZE / 2);
  const flux = new Float64Array(Math.floor(pcm.length / HOP)), energy = new Float64Array(flux.length);
  for (let frame = 0; frame < flux.length; frame++) {
    const start = frame * HOP - SIZE / 2;
    for (let i = 0; i < SIZE; i++) {
      real[i] = (pcm[start + i] || 0) * hann[i];
      energy[frame] += real[i] ** 2 / SIZE;
    }
    imag.fill(0);
    fft(real, imag);
    for (let k = 0; k < previous.length; k++) {
      const magnitude = Math.log1p(Math.hypot(real[k], imag[k]));
      flux[frame] += Math.max(0, magnitude - previous[k]);
      previous[k] = magnitude;
    }
  }
  return { flux, energy };
}

function tempo(flux: Float64Array) {
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  // Smooth across the hop boundary: a beat halfway between frames otherwise loses
  // correlation against its double-period harmonic at an almost integer lag.
  const centered = flux.map((x, i) => (2 * x + (flux[i - 1] ?? x) + (flux[i + 1] ?? x)) / 4 - mean);
  const low = Math.floor(60 / (180 * STEP)), high = Math.ceil(60 / (60 * STEP));
  const correlations = Array.from({ length: high + 1 }, (_, lag) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = lag; i < centered.length; i++) {
      const x = centered[i], y = centered[i - lag];
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    return xy / (Math.sqrt(xx * yy) || 1);
  });
  const peaks = correlations.map((score, lag) => ({ score, lag })).filter(({ score, lag }) =>
    lag >= low && score > correlations[lag - 1] && score >= (correlations[lag + 1] ?? -1)
  );
  // A regular click also correlates at twice its period. Prefer its first strong peak.
  const strongest = Math.max(0, ...peaks.map((p) => p.score));
  return peaks.find((p) => p.score >= strongest * 0.82) ?? { lag: 0, score: 0 };
}

function onsetTime(pcm: Float32Array, frame: number) {
  // Resolve the attack inside the hop using short-time energy growth.
  const start = Math.max(0, frame * HOP - HOP), end = Math.min(pcm.length, frame * HOP + HOP);
  let best = -Infinity, sample = start, last = 0;
  for (let i = start; i < end; i += 32) {
    let energy = 0;
    for (let j = i; j < Math.min(i + 32, pcm.length); j++) energy += pcm[j] ** 2;
    if (energy - last > best) {
      best = energy - last;
      sample = i;
    }
    last = energy;
  }
  return sample / SAMPLE_RATE;
}

function track(flux: Float64Array, lag: number) {
  const max = flux.reduce((a, b) => Math.max(a, b), 0);
  const peaks: number[] = [], scores: number[] = [], back: number[] = [];
  let best = 0;
  for (let i = 0; i < flux.length; i++) {
    if (flux[i] < max * 0.035 || flux[i] < (flux[i - 1] || 0) || flux[i] <= (flux[i + 1] || 0)) continue;
    const strength = Math.sqrt(flux[i] / max);
    let score = strength, parent = -1;
    for (let j = peaks.length - 1; j >= 0; j--) {
      const steps = (i - peaks[j]) / lag;
      if (steps > 2.35) break;
      if (steps < 0.6) continue;
      const count = Math.round(steps);
      const cost = 8 * Math.log(steps / count) ** 2 + (count - 1) * 0.4;
      if (scores[j] + strength - cost > score) {
        score = scores[j] + strength - cost;
        parent = j;
      }
    }
    peaks.push(i);
    scores.push(score);
    back.push(parent);
    if (score > scores[best]) best = scores.length - 1;
  }
  const path: number[] = [];
  for (let j = peaks.length ? best : -1; j >= 0; j = back[j]) path.push(peaks[j]);
  return path.reverse();
}

export function analyzeBeats(
  pcm: Float32Array,
  options: { bpm?: number; offset?: number; fallbackBpm?: number } = {},
): BeatMap {
  const durationSeconds = pcm.length / SAMPLE_RATE;
  const fallback = () => fixedGrid(options.bpm ?? options.fallbackBpm ?? 100, options.offset ?? 0, durationSeconds);
  if (options.bpm !== undefined || durationSeconds < 2) return fallback();
  const { flux, energy } = spectrum(pcm);
  const { lag, score } = tempo(flux);
  if (score < 0.32) return fallback();
  const path = track(flux, lag);
  if (path.length < 4) return fallback();
  const times = path.map((frame) => onsetTime(pcm, frame));
  const beats = [times[0]], accents = [flux[path[0]]];
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] > lag * STEP * 1.5) {
      beats.push((times[i] + times[i - 1]) / 2);
      accents.push(0);
    }
    beats.push(times[i]);
    accents.push(flux[path[i]]);
  }
  const bpm = Math.min(180, Math.max(60, 60 * (beats.length - 1) / (beats.at(-1)! - beats[0])));
  const strengths = [0, 0, 0, 0];
  accents.forEach((v, i) => {
    strengths[i % 4] += v / Math.ceil((accents.length - i % 4) / 4);
  });
  const phase = strengths.indexOf(Math.max(...strengths));
  const sections: NonNullable<BeatMap['sections']> = [];
  for (let i = 0; i < beats.length; i += 8) {
    const start = i ? beats[i] : 0, end = beats[i + 8] ?? durationSeconds;
    const block = energy.subarray(Math.floor(start / STEP), Math.ceil(end / STEP));
    const rms = Math.sqrt(block.reduce((a, b) => a + b, 0) / (block.length || 1));
    const last = sections.at(-1);
    if (last && Math.abs(rms - last.energy) <= 0.22 * Math.max(last.energy, rms)) {
      last.energy = (last.energy * (last.end - last.start) + rms * (end - start)) / (end - last.start);
      last.end = end;
    } else sections.push({ start, end, energy: rms });
  }
  return {
    source: 'analyzed',
    bpm,
    offset: beats[0],
    beats,
    confidence: Math.min(1, score),
    downbeats: beats.filter((_, i) => i % 4 === phase),
    sections,
    durationSeconds,
  };
}
