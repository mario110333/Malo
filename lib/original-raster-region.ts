import { validateSourceRegion, type SourceRegion } from './document-intelligence';
import { originalAbort, originalCanvasBlob, originalInverse, type OriginalRasterPage } from './original-source-primitives';

// Crop a bounded rendered page without changing the source geometry. Pixel
// rounding may include less than one neighbouring pixel at each region edge.
// Rendering still obeys the original source's full-page pixel budget.
export async function cropOriginalRaster(raster: OriginalRasterPage, region: SourceRegion, signal: AbortSignal): Promise<OriginalRasterPage> {
  originalAbort(signal); validateSourceRegion(region, raster.geometry);
  const inverse = originalInverse(raster.imageToSource);
  const [a, b, c, d, e, f] = inverse;
  const corners = [[region.x, region.y], [region.x + region.width, region.y],
    [region.x + region.width, region.y + region.height], [region.x, region.y + region.height]];
  const points = corners.map(([x, y]) => ({ x: a * x + c * y + e, y: b * x + d * y + f }));
  const left = Math.max(0, Math.floor(Math.min(...points.map(point => point.x))));
  const top = Math.max(0, Math.floor(Math.min(...points.map(point => point.y))));
  const right = Math.min(raster.width, Math.ceil(Math.max(...points.map(point => point.x))));
  const bottom = Math.min(raster.height, Math.ceil(Math.max(...points.map(point => point.y))));
  if (right <= left || bottom <= top) throw new Error('empty-original-raster-region');
  const bitmap = await createImageBitmap(raster.blob);
  const canvas = document.createElement('canvas');
  try {
    originalAbort(signal);
    if (bitmap.width !== raster.width || bitmap.height !== raster.height) throw new Error('original-raster-size-mismatch');
    canvas.width = right - left; canvas.height = bottom - top;
    const context = canvas.getContext('2d'); if (!context) throw new Error('original-canvas-unavailable');
    context.drawImage(bitmap, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    const blob = await originalCanvasBlob(canvas); originalAbort(signal);
    const [sa, sb, sc, sd, se, sf] = raster.imageToSource;
    return { ...raster, blob, width: canvas.width, height: canvas.height,
      imageToSource: [sa, sb, sc, sd, se + sa * left + sc * top, sf + sb * left + sd * top] };
  } finally { bitmap.close(); canvas.width = 0; canvas.height = 0; }
}
