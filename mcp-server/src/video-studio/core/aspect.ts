import type { Edl, ProjectSettings } from '../contracts.js';

export interface FrameSize {
  width: number;
  height: number;
}

export interface AspectSizes {
  proxy: FrameSize;
  final: FrameSize;
  '4k': FrameSize;
}

const ASPECT_PATTERN = /^([1-9]\d?):([1-9]\d?)$/;
const SHEET_CELL_AREA = 240 * 135;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Parse a `W:H` aspect string (1..99 per side) into positive integer components, or null if invalid. */
export function parseAspect(aspect: unknown): FrameSize | null {
  if (typeof aspect !== 'string') return null;
  const match = ASPECT_PATTERN.exec(aspect);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Pure render dimensions for an aspect ratio:
 * - 16:9 -> proxy 960x540, final 1920x1080, 4k 3840x2160
 * - 9:16 -> proxy 540x960, final 1080x1920, 4k 2160x3840
 * - 1:1  -> proxy 540x540, final 1080x1080, 4k 2160x2160
 * - 3:4  -> proxy 720x960, final 1440x1920, 4k 2880x3840
 * - 4:3  -> proxy 960x720, final 1920x1440, 4k 3840x2880
 * Square uses 1080x1080 final; non-square puts 960 on the proxy long edge with an even short edge,
 * final = 2x proxy (1920 long edge), 4k = 4x proxy (3840 long edge).
 */
export function sizesForAspect(aspect: string): AspectSizes {
  const ratio = parseAspect(aspect);
  if (!ratio) throw new Error('Invalid aspect ratio: ' + String(aspect));
  if (ratio.width === ratio.height) {
    return {
      proxy: { width: 540, height: 540 },
      final: { width: 1080, height: 1080 },
      '4k': { width: 2160, height: 2160 },
    };
  }
  const landscape = ratio.width > ratio.height;
  const long = landscape ? ratio.width : ratio.height;
  const short = landscape ? ratio.height : ratio.width;
  const proxyShort = even(960 * short / long);
  const proxy: FrameSize = landscape ? { width: 960, height: proxyShort } : { width: proxyShort, height: 960 };
  const final: FrameSize = { width: proxy.width * 2, height: proxy.height * 2 };
  const uhd: FrameSize = { width: final.width * 2, height: final.height * 2 };
  return { proxy, final, '4k': uhd };
}

export function sameSize(a: Partial<FrameSize> | null | undefined, b: FrameSize): boolean {
  return a?.width === b.width && a?.height === b.height;
}

export function isValidFrameSize(size: Partial<FrameSize> | null | undefined): size is FrameSize {
  return !!size &&
    Number.isInteger(size.width) && size.width! >= 2 && size.width! <= 8192 && size.width! % 2 === 0 &&
    Number.isInteger(size.height) && size.height! >= 2 && size.height! <= 8192 && size.height! % 2 === 0;
}

/** True when `size` is a valid even frame size whose orientation and ratio match `aspect` (within even-pixel rounding). */
export function sizeMatchesAspect(size: Partial<FrameSize> | null | undefined, aspect: string): boolean {
  if (!isValidFrameSize(size)) return false;
  const ratio = parseAspect(aspect);
  if (!ratio) return false;
  const defaults = sizesForAspect(aspect);
  if (sameSize(size, defaults.proxy) || sameSize(size, defaults.final) || sameSize(size, defaults['4k'])) {
    return true;
  }
  if (Math.sign(size.width - size.height) !== Math.sign(ratio.width - ratio.height)) return false;
  const expectedWidth = size.height * ratio.width / ratio.height;
  const expectedHeight = size.width * ratio.height / ratio.width;
  return Math.min(Math.abs(size.width - expectedWidth), Math.abs(size.height - expectedHeight)) <= 2;
}

/** Effective 1080p final size for a project, correcting legacy landscape defaults on non-16:9 projects. */
export function resolveFinalSize(settings: Pick<ProjectSettings, 'final'> & { aspect?: string }): FrameSize {
  if (!settings.aspect) return settings.final;
  const defaults = sizesForAspect(settings.aspect);
  if (!isValidFrameSize(settings.final)) return settings.final;
  return sizeMatchesAspect(settings.final, settings.aspect) ? settings.final : defaults.final;
}

/** Effective render size for proxy, 1080p final, or 4k final, honoring aspect-matched custom sizes and correcting legacy mismatches. */
export function resolveRenderSize(
  settings: Pick<ProjectSettings, 'proxy' | 'final'> & { aspect?: string },
  edl: Pick<Edl, 'width' | 'height'> | null | undefined,
  options: { kind: 'proxy' | 'final'; size?: '1080p' | '4k' },
): FrameSize {
  const aspect = settings.aspect;
  if (!aspect) {
    if (options.kind === 'proxy') return settings.proxy;
    if (options.size === '4k') return { width: 3840, height: 2160 };
    return edl && typeof edl.width === 'number' && typeof edl.height === 'number'
      ? { width: edl.width, height: edl.height }
      : settings.final;
  }
  const defaults = sizesForAspect(aspect);
  if (options.kind === 'proxy') {
    if (!isValidFrameSize(settings.proxy)) return settings.proxy;
    return sizeMatchesAspect(settings.proxy, aspect) ? settings.proxy : defaults.proxy;
  }
  if (options.size === '4k') return defaults['4k'];
  if (edl && typeof edl.width === 'number' && typeof edl.height === 'number') {
    const edlSize = { width: edl.width, height: edl.height };
    if (!isValidFrameSize(edlSize)) return edlSize;
    if (sizeMatchesAspect(edlSize, aspect)) return edlSize;
  }
  return resolveFinalSize(settings);
}

/** Contact-sheet cell size matching `aspect` at the same thumbnail area as 240x135 (16:9). */
export function sheetCellSize(aspect?: string): FrameSize {
  if (!aspect) return { width: 240, height: 135 };
  const ratio = parseAspect(aspect);
  if (!ratio) throw new Error('Invalid aspect ratio: ' + String(aspect));
  const width = Math.max(24, Math.round(Math.sqrt(SHEET_CELL_AREA * ratio.width / ratio.height)));
  const height = Math.max(24, Math.round(Math.sqrt(SHEET_CELL_AREA * ratio.height / ratio.width)));
  return { width, height };
}
