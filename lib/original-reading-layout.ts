import type { OriginalRasterPage } from './original-source';
export type OriginalPageSize = 'width' | 'page' | number;

/** CSS sizing only: zoom never changes source bytes or the bounded raster job. */
export function originalPageWidth(
  raster: OriginalRasterPage,
  size: OriginalPageSize,
  viewport: { width: number; height: number },
): number | undefined {
  if (size === 'width') return undefined;
  if (size === 'page')
    return Math.max(
      1,
      Math.min(
        Math.max(1, viewport.width),
        (Math.max(1, viewport.height) * raster.width) / raster.height,
      ),
    );
  if (!Number.isFinite(size) || size < 25 || size > 300) return undefined;
  const geometry = raster.geometry;
  const unscaled =
    (geometry.rotation % 180 ? geometry.height : geometry.width) *
    (geometry.unit === 'pdf-pt' ? 4 / 3 : 1);
  return (unscaled * size) / 100;
}
