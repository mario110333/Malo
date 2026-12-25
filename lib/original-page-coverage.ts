import type { RecognitionPage, SourceRegion } from './document-intelligence';
import { recognitionRegionToViewport } from './recognition-region-selection';
import type { OriginalRasterPage } from './original-source';

/** PDF runs are already crop-relative, in unrotated source units. Exclude
 * only the occupied margins, never infer a line of text from page imagery. */
export function uncoveredBody(page: RecognitionPage): SourceRegion | null {
  if (page.method !== 'digital-text' || page.state !== 'complete' || page.region ||
      page.geometry.unit !== 'pdf-pt' || !page.blocks.length || !page.rawText.trim()) return null;
  const { width, height } = page.geometry;
  let x = 0, y = 0, right = width, top = height;
  for (const { location } of page.blocks) {
    const box = location.polygon;
    if (!box?.length) return null;
    const xs = box.map(point => point.x), ys = box.map(point => point.y);
    // A run touching a margin must fit entirely within it. Favour the PDF
    // text baseline for corner labels so a page number never cuts a column.
    if (Math.max(...ys) <= height * .16) y = Math.max(y, Math.max(...ys) + height * .01);
    else if (Math.min(...ys) >= height * .84) top = Math.min(top, Math.min(...ys) - height * .01);
    else if (Math.max(...xs) <= width * .12) x = Math.max(x, Math.max(...xs) + width * .01);
    else if (Math.min(...xs) >= width * .88) right = Math.min(right, Math.min(...xs) - width * .01);
    else return null;
  }
  return { x, y, width: right - x, height: top - y };
}

/** Sample only the existing visible preview, after applying PDF rotation. A
 * blank body needs no OCR prompt. Contrast is evidence of marks, not text. */
export function hasBodyMarks(image: HTMLImageElement, raster: OriginalRasterPage, region: SourceRegion) {
  const rect = recognitionRegionToViewport(raster, region);
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(image, rect.left * raster.width / 100, rect.top * raster.height / 100,
    rect.width * raster.width / 100, rect.height * raster.height / 100, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // Count separate edges within a scanline. One solid decoration can have
  // hundreds of contrasting pixels, but only two boundaries per scanline.
  let patternedRows = 0;
  for (let row = 0; row < canvas.height; row++) {
    let edges = 0, previous = 0, inEdge = false;
    for (let x = 0; x < canvas.width; x++) {
      const i = (row * canvas.width + x) * 4;
      const luminance = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
      const edge = x > 0 && Math.abs(luminance - previous) > 36;
      if (edge && !inEdge) edges++;
      previous = luminance;
      inEdge = edge;
    }
    if (edges >= 6 && ++patternedRows >= 3) return true;
  }
  return false;
}
