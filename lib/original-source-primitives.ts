import type { PageGeometry, RecognitionPage, SourceVersion } from './document-intelligence';
import type { OriginalOutline } from './original-outline';
import type { OriginalSelectableText } from './original-selectable-text';

export type OriginalTransform = [number, number, number, number, number, number];
export type OriginalRasterPage = {
  blob: Blob;
  width: number;
  height: number;
  pageIndex: number;
  geometry: PageGeometry;
  // Rendered pixels -> crop-local original units, including viewport rotation.
  imageToSource: OriginalTransform;
};
export type OriginalRenderOptions = {
  scale?: number;
  rotation?: 0 | 90 | 180 | 270;
  maxPixels?: number;
  signal?: AbortSignal;
};
export type OriginalTextOptions = {
  materialId: string;
  resultId: string;
  optionsVersion: string;
  signal?: AbortSignal;
};
export type OriginalSourceDiagnostic = { code: string; severity: 'info' | 'warning' | 'error' };
export type OriginalSource = {
  source: SourceVersion;
  kind: 'image' | 'pdf';
  mediaType?: 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf';
  name: string;
  pageCount: number;
  geometry(pageIndex: number): Promise<PageGeometry>;
  renderPage(pageIndex: number, options?: OriginalRenderOptions): Promise<OriginalRasterPage>;
  extractTextPage(pageIndex: number, options: OriginalTextOptions): Promise<RecognitionPage | null>;
  diagnostics(pageIndex: number): OriginalSourceDiagnostic[];
  outline?(signal?: AbortSignal): Promise<OriginalOutline>;
  textCopyAllowed?: boolean;
  selectableTextPage?(pageIndex: number, host: HTMLElement, options: OriginalTextOptions & { label: string }): Promise<OriginalSelectableText | null>;
  dispose(): Promise<void>;
};

export const ORIGINAL_MAX_PIXELS = 16_000_000;
export const MAX_DECODE_PIXELS = 64_000_000;

export function originalAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Original operation cancelled', 'AbortError');
}
export function originalPageIndex(index: number, count: number) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new Error('original-page-out-of-range');
}
export function originalRenderSize(width: number, height: number, options: OriginalRenderOptions) {
  const scale = options.scale ?? 1;
  const rotation = options.rotation ?? 0;
  const maxPixels = options.maxPixels ?? ORIGINAL_MAX_PIXELS;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 100 || ![0, 90, 180, 270].includes(rotation) ||
      !Number.isSafeInteger(maxPixels) || maxPixels <= 0 || maxPixels > MAX_DECODE_PIXELS) throw new Error('invalid-original-render-options');
  const outputWidth = Math.ceil(width * scale);
  const outputHeight = Math.ceil(height * scale);
  if (!Number.isSafeInteger(outputWidth) || !Number.isSafeInteger(outputHeight) || outputWidth > 32767 || outputHeight > 32767 ||
      outputWidth * outputHeight > maxPixels) throw new Error('original-render-pixel-budget');
  return { width: outputWidth, height: outputHeight, scale, rotation };
}
export function originalCanvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('original-raster-encoding-failed')), 'image/png'));
}
export function originalInverse(matrix: readonly number[]): OriginalTransform {
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * d - b * c;
  if (matrix.length !== 6 || !matrix.every(Number.isFinite) || !Number.isFinite(determinant) || determinant === 0) throw new Error('invalid-original-transform');
  return [d / determinant, -b / determinant, -c / determinant, a / determinant, (c * f - d * e) / determinant, (b * e - a * f) / determinant];
}
