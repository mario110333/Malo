import type { PageGeometry, SourceVersion } from './document-intelligence';
import {
  MAX_DECODE_PIXELS, originalAbort, originalCanvasBlob, originalInverse, originalPageIndex, originalRenderSize,
  type OriginalSource, type OriginalTransform,
} from './original-source-primitives';
export type {
  OriginalRasterPage, OriginalRenderOptions, OriginalSource, OriginalSourceDiagnostic, OriginalTextOptions, OriginalTransform,
} from './original-source-primitives';

export const ORIGINAL_MAX_BYTES = 128 * 1024 * 1024;
const PNG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function imageHeader(data: Uint8Array, kind: 'image/png' | 'image/jpeg' | 'image/webp') {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let width = 0; let height = 0;
  if (kind === 'image/png') {
    if (data.length < 33 || view.getUint32(8) !== 13 || String.fromCharCode(...data.slice(12, 16)) !== 'IHDR') throw new Error('original-image-corrupt');
    width = view.getUint32(16); height = view.getUint32(20);
    let offset = 8; let ended = false;
    while (offset + 12 <= data.length) {
      const size = view.getUint32(offset);
      const chunk = String.fromCharCode(...data.slice(offset + 4, offset + 8));
      if (chunk === 'acTL') throw new Error('original-animated-image-unsupported');
      if (size > data.length - offset - 12) throw new Error('original-image-corrupt');
      let crc = 0xffffffff;
      for (let at = offset + 4; at < offset + 8 + size; at++) crc = PNG_CRC_TABLE[(crc ^ data[at]) & 255] ^ (crc >>> 8);
      if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(offset + 8 + size)) throw new Error('original-image-corrupt');
      offset += size + 12;
      if (chunk === 'IEND') { ended = size === 0; break; }
    }
    if (!ended || offset !== data.length) throw new Error('original-image-corrupt');
  } else if (kind === 'image/jpeg') {
    if (data[data.length - 2] !== 255 || data[data.length - 1] !== 217) throw new Error('original-image-corrupt');
    let offset = 2;
    while (offset + 4 <= data.length) {
      if (data[offset++] !== 255) throw new Error('original-image-corrupt');
      while (data[offset] === 255) offset++;
      const marker = data[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const size = view.getUint16(offset);
      if (size < 2 || offset + size > data.length) throw new Error('original-image-corrupt');
      if (marker === 0xe1 && String.fromCharCode(...data.slice(offset + 2, offset + 8)) === 'Exif\0\0') {
        const base = offset + 8;
        const little = view.getUint16(base) === 0x4949;
        if (!little && view.getUint16(base) !== 0x4d4d) throw new Error('original-image-corrupt');
        const directory = base + view.getUint32(base + 4, little);
        if (directory + 2 > offset + size) throw new Error('original-image-corrupt');
        const entries = view.getUint16(directory, little);
        if (directory + 2 + entries * 12 > offset + size) throw new Error('original-image-corrupt');
        for (let index = 0; index < entries; index++) {
          const entry = directory + 2 + index * 12;
          if (view.getUint16(entry, little) === 0x0112 && view.getUint16(entry + 8, little) !== 1) throw new Error('original-image-orientation-unsupported');
        }
      }
      if ([0xc0, 0xc1, 0xc2].includes(marker)) { height = view.getUint16(offset + 3); width = view.getUint16(offset + 5); }
      offset += size;
    }
  } else {
    if (view.getUint32(4, true) + 8 !== data.length) throw new Error('original-image-corrupt');
    let offset = 12;
    while (offset + 8 <= data.length) {
      const chunk = String.fromCharCode(...data.slice(offset, offset + 4));
      const size = view.getUint32(offset + 4, true); const start = offset + 8;
      if (start + size > data.length) throw new Error('original-image-corrupt');
      if (chunk === 'ANIM' || chunk === 'ANMF' || (chunk === 'VP8X' && (data[start] & 2))) throw new Error('original-animated-image-unsupported');
      if (chunk === 'VP8X' && size >= 10) {
        width = 1 + data[start + 4] + (data[start + 5] << 8) + (data[start + 6] << 16);
        height = 1 + data[start + 7] + (data[start + 8] << 8) + (data[start + 9] << 16);
      } else if (chunk === 'VP8 ' && size >= 10) { width = view.getUint16(start + 6, true) & 0x3fff; height = view.getUint16(start + 8, true) & 0x3fff; }
      else if (chunk === 'VP8L' && size >= 5 && data[start] === 0x2f) {
        const bits = view.getUint32(start + 1, true); width = (bits & 0x3fff) + 1; height = ((bits >> 14) & 0x3fff) + 1;
      }
      offset = start + size + (size & 1);
    }
  }
  if (!width || !height || width * height > MAX_DECODE_PIXELS) throw new Error('original-image-dimension-budget');
  return { width, height };
}

async function openImage(blob: Blob, data: Uint8Array, source: SourceVersion, name: string, kind: 'image/png' | 'image/jpeg' | 'image/webp', signal?: AbortSignal): Promise<OriginalSource> {
  let size: { width: number; height: number };
  try { size = imageHeader(data, kind); }
  catch (error) { if (error instanceof RangeError) throw new Error('original-image-corrupt'); throw error; }
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(blob, { imageOrientation: 'none' }); }
  catch { throw new Error('original-image-corrupt'); }
  if (signal?.aborted || bitmap.width !== size.width || bitmap.height !== size.height) {
    bitmap.close(); originalAbort(signal); throw new Error('original-image-orientation-unsupported');
  }
  const geometry: PageGeometry = { ...size, unit: 'image-px', origin: 'top-left', rotation: 0 };
  const lifetime = new AbortController(); let disposed = false;
  const canvases = new Set<HTMLCanvasElement>();
  function check(index: number, operationSignal?: AbortSignal) {
    if (disposed) throw new Error('original-source-disposed');
    originalPageIndex(index, 1); originalAbort(signal); originalAbort(operationSignal); originalAbort(lifetime.signal);
  }
  const abort = () => { void api.dispose(); };
  const api: OriginalSource = {
    source, kind: 'image', mediaType: kind, name, pageCount: 1,
    async geometry(index) { check(index); return { ...geometry }; },
    async renderPage(index, options = {}) {
      check(index, options.signal);
      const rotated = (options.rotation ?? 0) % 180 !== 0;
      const render = originalRenderSize(rotated ? size.height : size.width, rotated ? size.width : size.height, options);
      const { scale, rotation } = render;
      const logicalMatrix: OriginalTransform = rotation === 90 ? [0, scale, -scale, 0, size.height * scale, 0]
        : rotation === 180 ? [-scale, 0, 0, -scale, size.width * scale, size.height * scale]
        : rotation === 270 ? [0, -scale, scale, 0, 0, size.width * scale] : [scale, 0, 0, scale, 0, 0];
      const ratioX = render.width / ((rotated ? size.height : size.width) * scale);
      const ratioY = render.height / ((rotated ? size.width : size.height) * scale);
      const matrix: OriginalTransform = [logicalMatrix[0] * ratioX, logicalMatrix[1] * ratioY, logicalMatrix[2] * ratioX,
        logicalMatrix[3] * ratioY, logicalMatrix[4] * ratioX, logicalMatrix[5] * ratioY];
      const canvas = document.createElement('canvas'); canvases.add(canvas);
      try {
        canvas.width = render.width; canvas.height = render.height;
        const context = canvas.getContext('2d'); if (!context) throw new Error('original-canvas-unavailable');
        context.setTransform(...matrix); context.drawImage(bitmap, 0, 0);
        const raster = await originalCanvasBlob(canvas); check(index, options.signal);
        return { blob: raster, width: render.width, height: render.height, pageIndex: index, geometry: { ...geometry }, imageToSource: originalInverse(matrix) };
      } finally { canvas.width = 0; canvas.height = 0; canvases.delete(canvas); }
    },
    async extractTextPage(index, options) { check(index, options.signal); return null; },
    diagnostics(index) { check(index); return [{ code: 'original-image-requires-ocr', severity: 'info' }]; },
    async dispose() {
      if (disposed) return; disposed = true; lifetime.abort(); signal?.removeEventListener('abort', abort);
      bitmap.close(); for (const canvas of canvases) { canvas.width = 0; canvas.height = 0; } canvases.clear();
    },
  };
  signal?.addEventListener('abort', abort, { once: true });
  return api;
}

export async function openOriginalSource(bytes: Blob, options: { sourceId: string; name: string; signal?: AbortSignal; maxBytes?: number }): Promise<OriginalSource> {
  originalAbort(options.signal);
  if (!(bytes instanceof Blob) || !options.sourceId || options.sourceId.length > 200 || !options.name || options.name.length > 1000) throw new Error('invalid-original-source');
  const maxBytes = options.maxBytes ?? ORIGINAL_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > ORIGINAL_MAX_BYTES) throw new Error('invalid-original-byte-budget');
  if (!bytes.size || bytes.size > maxBytes) throw new Error('original-source-byte-budget');
  const data = new Uint8Array(await bytes.arrayBuffer()); originalAbort(options.signal);
  const ascii = (start: number, length: number) => String.fromCharCode(...data.slice(start, start + length));
  const detected = ascii(0, 5) === '%PDF-' ? 'application/pdf'
    : data.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => data[index] === value) ? 'image/png'
    : data[0] === 255 && data[1] === 216 && data[2] === 255 ? 'image/jpeg'
    : ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' ? 'image/webp' : null;
  if (!detected) throw new Error('original-source-format-unsupported');
  if (bytes.type && bytes.type.toLowerCase() !== detected && bytes.type !== 'application/octet-stream') throw new Error('original-source-mime-mismatch');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data)); originalAbort(options.signal);
  const source = Object.freeze({ sourceId: options.sourceId, byteVersion: [...hash].map(value => value.toString(16).padStart(2, '0')).join(''), byteLength: data.byteLength });
  if (detected === 'application/pdf') {
    const { openPdfSource } = await import('./pdf-source'); originalAbort(options.signal);
    return openPdfSource(data, source, options.name, options.signal);
  }
  return openImage(new Blob([data], { type: detected }), data, source, options.name, detected, options.signal);
}
