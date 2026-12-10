import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { replaceFileAtomic } from '../../confined-fs.js';
import { filmstripFrames, sheetCellSize, sheetLayout } from '../../../../mcp-server/dist/video-studio/edit/sheets.js';
import { original, projectOutput } from './paths.js';
import { mediaTools, requireMedia } from './tools.js';
import { renderText, resolveFont } from './text.js';
import { runMedia } from './run.js';

export { filmstripFrames };
export async function makeSheet({ project, projectDir, rows, number, signal }) {
  if (number !== undefined && !(Number.isSafeInteger(number) && number > 0)) throw new Error('Invalid sheet number');
  const cellSize = sheetCellSize(project?.settings?.aspect);
  const layout = sheetLayout(rows, cellSize.width, cellSize.height), layers = [];
  const { width, height, cellWidth, cellHeight, labelHeight, cells } = layout;
  const tools = await mediaTools(), font = await resolveFont(project.styleBible.styleGuide?.font);
  requireMedia(tools, ['scale'], ['png']);
  for (const cell of cells) {
    signal?.throwIfAborted();
    const asset = project.assets[cell.assetId], path = original(projectDir, project, cell.assetId);
    if (!['image', 'video'].includes(asset.kind)) throw new Error('Sheet cell requires an image or video');
    const seconds = cell.seconds ?? 0;
    if (!Number.isFinite(seconds) || seconds < 0 || (asset.kind === 'video' && seconds >= asset.durationSeconds)) {
      throw new Error('Invalid sheet frame time');
    }
    const args = [
      ...(asset.kind === 'video' ? ['-ss', String(seconds)] : []),
      '-i',
      path,
      '-frames:v',
      '1',
      '-vf',
      `scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease`,
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ];
    const { stdout } = await runMedia(tools.ffmpeg, args, { signal, sourceFiles: [path] });
    const picture = await sharp(stdout).resize(cellWidth, cellHeight, { fit: 'contain', background: '#050505' }).png()
      .toBuffer();
    layers.push({ input: picture, left: cell.x, top: cell.y });
    const text = cell.label + (cell.seconds == null ? '' : '   ' + seconds.toFixed(2) + ' s') +
      (cell.segmentId ? '   ' + cell.segmentId : '');
    const label = await renderText({
      text,
      family: font.family,
      fontSize: 14,
      width: cellWidth,
      height: labelHeight,
      maxWidth: cellWidth - 12,
      bold: false,
      color: cell.segmentId ? '#ffd700' : '#ffffffe6',
      align: 'left',
      x: 6,
      y: labelHeight / 2,
    }, font);
    layers.push({ input: label, left: cell.x, top: cell.y + cellHeight });
  }
  const name = 'sheet-' + (number ?? randomUUID()) + '.png';
  const out = projectOutput(projectDir, 'sheets', name);
  const buffer = await sharp({ create: { width, height, channels: 3, background: '#1c1c1e' } }).composite(layers).png()
    .toBuffer();
  signal?.throwIfAborted();
  replaceFileAtomic(out, buffer);
  return { file: 'sheets/' + name, cells, width, height };
}
