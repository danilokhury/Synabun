import type { EdlOverlayEvent, StyleBible } from '../contracts.js';

export interface TextSpec {
  text: string;
  family: string;
  color: string;
  fontSize: number;
  bold: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  maxWidth: number;
  align: 'left' | 'center';
  startFrame: number;
  frames: number;
  fadeFrames: number;
}

export function textSpec(
  e: EdlOverlayEvent,
  width: number,
  height: number,
  fps: number,
  guide?: StyleBible['styleGuide'],
  label = false,
): TextSpec {
  const family = guide?.font || 'Inter';
  const color = guide?.colors?.[e.style === 'lower-third' ? 'accent' : 'text'] ?? guide?.colors?.text ?? '#ffffffe6';
  if (!/^[\p{L}\p{N} ._-]{1,100}$/u.test(family) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) {
    throw new Error('Invalid overlay font or color');
  }
  const left = label || e.position === 'lower-third';
  const ratio = { title: 0.075, 'end-card': 0.07, 'lower-third': 0.048, caption: 0.043 }[e.style];
  const shortEdge = Math.min(width, height);
  return {
    text: e.text,
    width,
    height,
    color,
    family,
    bold: e.style !== 'caption',
    fontSize: Math.max(10, Math.round(shortEdge * (label ? 0.032 : ratio))),
    maxWidth: Math.floor(width * 0.88),
    align: left ? 'left' : 'center',
    x: Math.round(width * (left ? 0.06 : 0.5)),
    y: Math.round(height * ({ top: 0.09, center: 0.5, bottom: 0.89, 'lower-third': 0.76 }[e.position])),
    startFrame: e.startFrame,
    frames: e.frames,
    fadeFrames: label ? 0 : Math.min(Math.floor(e.frames / 3), Math.round(fps * 0.25)),
  };
}

const assTime = (s: number) => {
  const cs = Math.round(s * 100);
  return Math.floor(cs / 360000) + ':' +
    [Math.floor(cs / 6000) % 60, Math.floor(cs / 100) % 60].map((v) => String(v).padStart(2, '0')).join(':') + '.' +
    String(cs % 100).padStart(2, '0');
};
function assColor(color: string) {
  const a = 255 - parseInt(color.slice(7, 9) || 'ff', 16);
  return '&H' + a.toString(16).padStart(2, '0') + color.slice(5, 7) + color.slice(3, 5) + color.slice(1, 3);
}

export function assDocument(specs: TextSpec[], width: number, height: number, fps: number): string {
  const styles = specs.map((s, i) => {
    const marginL = s.align === 'left' ? s.x : Math.max(0, Math.floor((width - s.maxWidth) / 2));
    const marginR = s.align === 'left'
      ? Math.max(0, width - s.x - s.maxWidth)
      : Math.max(0, Math.floor((width - s.maxWidth) / 2));
    return `Style: S${i},${s.family},${s.fontSize},${assColor(s.color)},&H00FFFFFF,&H00000000,&H60000000,${
      s.bold ? -1 : 0
    },0,0,0,100,100,0,0,1,1,1,${s.align === 'left' ? 4 : 5},${marginL},${marginR},0,1`;
  });
  const dialogue = specs.map((s, i) => {
    // Literal braces/backslashes must not introduce ASS overrides or line-break commands.
    const literal = s.text.replaceAll('\\', '\\\u2060').replaceAll('{', '\\{').replaceAll('}', '\\}').replace(
      /\r\n?|\n/g,
      '\\N',
    );
    const ms = Math.round(s.fadeFrames / fps * 1000);
    return `Dialogue: 0,${assTime(s.startFrame / fps)},${
      assTime((s.startFrame + s.frames) / fps)
    },S${i},,0,0,0,,{\\pos(${s.x},${s.y})\\fad(${ms},${ms})}${literal}`;
  });
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: ' + width,
    'PlayResY: ' + height,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...dialogue,
    '',
  ].join('\n');
}
