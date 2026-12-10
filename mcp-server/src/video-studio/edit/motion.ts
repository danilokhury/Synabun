import { type EdlVideoEvent, MOTION_PRESETS, type MotionPreset, type StillMotion } from '../contracts.js';

export function chooseMotion(index: number, previous?: MotionPreset, wanted?: StillMotion): StillMotion {
  const motion = wanted ?? { preset: MOTION_PRESETS[index % MOTION_PRESETS.length], crop: 'wide', amount: 0.08 };
  if (
    !MOTION_PRESETS.includes(motion.preset) || !['wide', 'punched-in'].includes(motion.crop) ||
    !Number.isFinite(motion.amount) || motion.amount < 0 || motion.amount > 1
  ) throw new Error('Invalid still motion');
  if (previous !== motion.preset) return { ...motion };
  return { ...motion, preset: MOTION_PRESETS[(MOTION_PRESETS.indexOf(previous) + 1) % MOTION_PRESETS.length] };
}

export function resolveMotions(events: EdlVideoEvent[]): EdlVideoEvent[] {
  let previous: MotionPreset | undefined;
  return events.map((event, index) => {
    if (event.source.kind !== 'still') {
      previous = undefined;
      return event;
    }
    const motion = chooseMotion(index, previous, event.source.motion);
    previous = motion.preset;
    return { ...event, source: { ...event.source, motion } };
  });
}

export function motionFilter(motion: StillMotion, frames: number, width: number, height: number, fps: number): string {
  chooseMotion(0, undefined, motion);
  const t = 'on/' + Math.max(1, frames - 1);
  const base = motion.crop === 'punched-in' ? 1.25 : 1;
  let z = String(base), x = '(iw-iw/zoom)/2', y = '(ih-ih/zoom)/2';
  const { preset, amount } = motion;
  if (preset === 'push-in') z += '+' + amount + '*' + t;
  if (preset === 'pull-out') z += '+' + amount + '*(1-' + t + ')';
  if (preset.startsWith('pan') || preset.startsWith('tilt')) {
    z += '+' + amount;
    const forward = preset === 'pan-right' || preset === 'tilt-down';
    const progress = forward ? t : '(1-' + t + ')';
    if (preset.startsWith('pan')) x = '(iw-iw/zoom)*' + progress;
    else y = '(ih-ih/zoom)*' + progress;
  }
  return `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width * 2}:${
    height * 2
  },zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`;
}
