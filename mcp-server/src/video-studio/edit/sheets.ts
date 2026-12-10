import type { AssetId, Segment } from '../contracts.js';
export { sheetCellSize } from '../core/aspect.js';

export interface SheetFrame {
  assetId: AssetId;
  seconds?: number;
  segmentId?: string;
}
function rowLabel(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}
export function sheetLayout(rows: SheetFrame[][], cellWidth = 240, cellHeight = 135) {
  const labelHeight = 26;
  if (
    !rows.length || rows.some((r) => !r.length) ||
    ![cellWidth, cellHeight].every((v) => Number.isSafeInteger(v) && v > 0)
  ) throw new Error('Empty or invalid sheet');
  const width = Math.max(...rows.map((r) => r.length)) * cellWidth, height = rows.length * (cellHeight + labelHeight);
  if (width * height > 64_000_000) throw new Error('Sheet exceeds 64 megapixels');
  const cells = rows.flatMap((row, i) =>
    row.map((frame, j) => ({
      ...frame,
      label: rowLabel(i) + (j + 1),
      x: j * cellWidth,
      y: i * (cellHeight + labelHeight),
    }))
  );
  return { width, height, cellWidth, cellHeight, labelHeight, cells };
}
export function filmstripFrames(assetId: AssetId, duration: number, segments: Segment[] = [], count = 8): SheetFrame[] {
  if (!(Number.isFinite(duration) && duration > 0 && Number.isInteger(count) && count > 0 && count <= 64)) {
    throw new Error('Invalid filmstrip');
  }
  return Array.from({ length: count }, (_, i) => {
    const seconds = (i + 0.5) * duration / count;
    return { assetId, seconds, segmentId: segments.find((s) => s.in <= seconds && seconds < s.out)?.id };
  });
}
