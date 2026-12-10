import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { basename, extname, join } from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { findProgram } from './tools.js';
import { runMedia } from './run.js';

const fallback = { family: 'Inter', file: fileURLToPath(new URL('./fonts/Inter.ttf', import.meta.url)) };
const escape = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

export async function resolveFont(family = 'Inter') {
  if (!/^[\p{L}\p{N} ._-]{1,100}$/u.test(family)) throw new Error('Invalid font family');
  const fc = await findProgram('fc-match');
  if (fc) {
    try {
      const { stdout } = await runMedia(fc, ['-f', '%{family}\n%{file}', '--', family], {
        kind: 'utility',
        timeoutMs: 3000,
      });
      const [names, file] = stdout.toString().trim().split('\n');
      if (names.split(',').some((n) => n.toLowerCase() === family.toLowerCase()) && (await stat(file)).isFile()) {
        return { family, file };
      }
    } catch { /* macOS and Windows installations can lack a configured fontconfig */ }
  }
  const dirs = process.platform === 'win32' ? [join(process.env.WINDIR || 'C:\\Windows', 'Fonts')] : [
    join(homedir(), 'Library/Fonts'),
    '/Library/Fonts',
    '/System/Library/Fonts/Supplemental',
    join(homedir(), '.local/share/fonts'),
  ];
  const normalize = (s) => s.toLowerCase().replace(/[\s_-]/g, '');
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const entry = entries.find((f) =>
      f.isFile() && /\.(ttf|otf)$/i.test(f.name) &&
      [normalize(family), normalize(family) + 'regular'].includes(normalize(basename(f.name, extname(f.name))))
    );
    if (entry) return { family, file: join(dir, entry.name) };
  }
  return fallback;
}

async function glyphs(spec, font) {
  const markup = '<span foreground="' + spec.color.slice(0, 7) + '" alpha="' +
    Math.round(65535 * parseInt(spec.color.slice(7, 9) || 'ff', 16) / 255) + '">' + escape(spec.text) + '</span>';
  const fontName = font.family + (spec.bold ? ' Bold ' : ' ') + spec.fontSize;
  try {
    return await sharp({
      text: {
        text: markup,
        font: fontName,
        fontfile: font.file,
        width: spec.maxWidth,
        align: spec.align === 'left' ? 'left' : 'centre',
        wrap: 'word-char',
        rgba: true,
      },
    }).png().toBuffer();
  } catch (primary) {
    const lines = spec.text.split(/\r?\n/);
    const lineHeight = Math.ceil(spec.fontSize * 1.3);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.maxWidth}" height="${
        lineHeight * lines.length
      }"><g font-family="${escape(font.family)}" font-size="${spec.fontSize}" font-weight="${
        spec.bold ? 700 : 400
      }" fill="${spec.color}" text-anchor="${spec.align === 'left' ? 'start' : 'middle'}">` +
      lines.map((line, i) =>
        `<text x="${spec.align === 'left' ? 0 : spec.maxWidth / 2}" y="${spec.fontSize + i * lineHeight}">${
          escape(line)
        }</text>`
      ).join('') + '</g></svg>';
    try {
      return await sharp(Buffer.from(svg)).png().toBuffer();
    } catch (fallbackError) {
      throw new AggregateError([primary, fallbackError], 'Sharp failed to render text through Pango and SVG');
    }
  }
}
export async function renderText(spec, font) {
  font ??= await resolveFont(spec.family);
  const base = sharp({ create: { width: spec.width, height: spec.height, channels: 4, background: '#00000000' } });
  if (!spec.text.trim()) return base.png().toBuffer();
  const buffer = await glyphs(spec, font);
  const { data, info } = await sharp(buffer).resize({
    width: spec.maxWidth,
    height: Math.max(1, Math.floor(spec.height * 0.85)),
    fit: 'inside',
    withoutEnlargement: true,
  }).png().toBuffer({ resolveWithObject: true });
  const x = spec.align === 'left' ? spec.x : spec.x - info.width / 2;
  const left = Math.max(0, Math.min(spec.width - info.width, Math.round(x)));
  const top = Math.max(0, Math.min(spec.height - info.height, Math.round(spec.y - info.height / 2)));
  const shadow = await sharp(data).tint('#000000').linear([0, 0, 0, 0.75], [0, 0, 0, 0]).png().toBuffer();
  return base.composite([{ input: shadow, left, top: Math.min(top + 1, spec.height - info.height) }, {
    input: data,
    left,
    top,
  }]).png().toBuffer();
}
