import { validateRecognitionPage, type PageGeometry, type RecognitionPage, type SourceVersion } from './document-intelligence';
import {
  ORIGINAL_MAX_PIXELS, originalAbort, originalCanvasBlob, originalInverse, originalPageIndex, originalRenderSize,
  type OriginalSource, type OriginalSourceDiagnostic, type OriginalTextOptions, type OriginalTransform,
} from './original-source-primitives';
import type { DocumentInitParameters, PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask, TextContent, TextItem, TextStyle } from 'pdfjs-dist/types/src/display/api';
import { resolveOriginalOutline } from './original-outline';
import { mountOriginalSelectableText } from './original-selectable-text';

const PDF_VERSION = '6.4.299';
type AssetManifest = { schema: 1; version: string; files: Record<string, { bytes: number; sha256: string }> };
const ASSET_ROOT = new URL('./document-engines/pdfjs/', document.baseURI).href;

async function assets(signal: AbortSignal) {
  const response = await fetch(`${ASSET_ROOT}manifest.json`, { signal, credentials: 'same-origin' });
  if (!response.ok) throw new Error('pdf-local-resource-manifest-missing');
  const manifest: AssetManifest = await response.json();
  if (manifest.schema !== 1 || manifest.version !== PDF_VERSION || !manifest.files || typeof manifest.files !== 'object' ||
      !manifest.files['cmaps/UniGB-UCS2-H.bcmap'] || !manifest.files['standard_fonts/LiberationSans-Regular.ttf']) throw new Error('pdf-local-resource-manifest-invalid');
  async function read(relative: string): Promise<Uint8Array> {
    if (!/^(cmaps|standard_fonts|wasm|iccs)\/[a-zA-Z0-9_.-]+$/.test(relative)) throw new Error('pdf-local-resource-path-invalid');
    const expected = manifest.files[relative];
    if (!expected || !Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 || !/^[a-f0-9]{64}$/.test(expected.sha256)) throw new Error('pdf-local-resource-not-listed');
    const response = await fetch(`${ASSET_ROOT}${relative}`, { signal, credentials: 'same-origin' });
    if (!response.ok) throw new Error(`pdf-local-resource-missing:${relative}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
    if (bytes.byteLength !== expected.bytes || hash !== expected.sha256) throw new Error(`pdf-local-resource-integrity:${relative}`);
    return bytes;
  }
  // ICC and wasm/fallback code can be read directly by the worker, bypassing
  // BinaryDataFactory. Verify those fixed local files before allowing a worker.
  await Promise.all(Object.keys(manifest.files).filter(path => path.startsWith('wasm/') || path.startsWith('iccs/')).filter(path => !path.split('/')[1].startsWith('LICENSE')).map(read));
  return read;
}

function pageGeometry(page: PDFPageProxy): PageGeometry {
  const [left, bottom, right, top] = page.view;
  const width = (right - left) * page.userUnit; const height = (top - bottom) * page.userUnit;
  if (![left, bottom, right, top, page.userUnit, width, height].every(Number.isFinite) || page.userUnit <= 0 ||
      width <= 0 || height <= 0 || width > 1_000_000 || height > 1_000_000 || ![0, 90, 180, 270].includes(page.rotate)) throw new Error('pdf-page-geometry-invalid');
  return { width, height, unit: 'pdf-pt', origin: 'bottom-left', rotation: page.rotate as 0 | 90 | 180 | 270 };
}

function digitalText(items: TextItem[], styles: Record<string, TextStyle>, page: PDFPageProxy, source: SourceVersion, options: OriginalTextOptions): RecognitionPage | string {
  const geometry = pageGeometry(page);
  const result: RecognitionPage = {
    schema: 1, id: options.resultId, materialId: options.materialId, source, pageIndex: page.pageNumber - 1, geometry,
    engine: { id: 'pdfjs-digital-text', version: PDF_VERSION, modelVersion: 'horizontal-single-column-v1' },
    optionsVersion: options.optionsVersion, method: 'digital-text', state: 'complete', rawText: '', blocks: [],
    diagnostics: [{ code: 'pdf-text-engine-item-order', severity: 'info' }, { code: 'pdf-text-boxes-font-metrics', severity: 'info' }],
  };
  let previous: { x: number; y: number; width: number; height: number; eol: boolean } | undefined;
  if (items.length > 10_000) return 'pdf-digital-text-block-budget';
  for (const item of items) {
    if (!item.str.trim()) continue;
    if (item.str.split('').some(character => (character.charCodeAt(0) < 32 && !['\t', '\n', '\r'].includes(character)) || character === '\uFFFD') ||
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(item.str)) return 'pdf-digital-text-encoding-unreliable';
    const [a, b, c, d, e, f] = item.transform;
    if (item.transform.length !== 6 || ![a, b, c, d, e, f, item.width, item.height].every(Number.isFinite) ||
        item.width <= 0 || item.height <= 0 || a <= 0 || d <= 0 || Math.abs(b) > .001 || Math.abs(c) > .001 || item.dir !== 'ltr') return 'pdf-digital-text-direction-unsupported';
    const style = styles[item.fontName];
    if (!style || style.vertical || !Number.isFinite(style.ascent) || !Number.isFinite(style.descent) || style.ascent <= style.descent) return 'pdf-digital-text-font-metrics-unreliable';
    const unit = page.userUnit;
    const x = (e - page.view[0]) * unit; const y = (f - page.view[1]) * unit;
    const width = item.width * unit; const fontHeight = Math.hypot(c, d) * unit;
    const bottom = y + style.descent * fontHeight; const top = y + style.ascent * fontHeight;
    if (x < -.05 || x + width > geometry.width + .05 || bottom < -.05 || top > geometry.height + .05) return 'pdf-digital-text-outside-crop';
    const height = top - bottom;
    if (previous) {
      const tolerance = Math.max(previous.height, height) * .45;
      const sameLine = Math.abs(y - previous.y) <= tolerance;
      if (y > previous.y + tolerance || (sameLine && x < previous.x + previous.width - .5)) return 'pdf-digital-text-order-unreliable';
      if (sameLine && (previous.eol || x - previous.x - previous.width > geometry.width * .12)) return 'pdf-digital-text-columns-unreliable';
      // Each PDF.js item stays intact. Separators are explicit unmapped
      // whitespace; no Unicode normalization or character splitting occurs.
      result.rawText += sameLine ? ' ' : '\n';
    }
    const start = result.rawText.length; result.rawText += item.str;
    if (result.rawText.length > 2_000_000) return 'pdf-digital-text-character-budget';
    result.blocks.push({ id: `run-${result.blocks.length + 1}`, kind: 'text', confidence: null,
      range: { start, length: item.str.length, unit: 'utf16' },
      location: { ...source, pageIndex: result.pageIndex, geometry: { ...geometry }, polygon: [
        { x: Math.max(0, x), y: Math.max(0, bottom) }, { x: Math.min(geometry.width, x + width), y: Math.max(0, bottom) },
        { x: Math.min(geometry.width, x + width), y: Math.min(geometry.height, top) }, { x: Math.max(0, x), y: Math.min(geometry.height, top) },
      ] },
    });
    previous = { x, y, width, height, eol: item.hasEOL };
  }
  if (!result.blocks.length) return 'pdf-no-digital-text';
  validateRecognitionPage(result);
  return result;
}

export async function openPdfSource(data: Uint8Array, source: SourceVersion, name: string, signal?: AbortSignal): Promise<OriginalSource> {
  originalAbort(signal);
  const lifetime = new AbortController();
  const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  let nativeWorker: Worker | undefined;
  let pdfWorker: PDFWorker | undefined;
  let workerError: ((event: ErrorEvent) => void) | undefined;
  let workerFailed = false;
  let loading: PDFDocumentLoadingTask | undefined;
  let documentProxy: PDFDocumentProxy | undefined;
  let assetFailure: Error | undefined;
  let disposed = false; let disposePromise: Promise<void> | undefined;
  const renders = new Set<RenderTask>(); const canvases = new Set<HTMLCanvasElement>();
  const pages = new Set<PDFPageProxy>(); const readers = new Set<ReadableStreamDefaultReader>();
  const diagnostics = new Map<number, OriginalSourceDiagnostic[]>();
  const active = new Set<Promise<unknown>>();
  const textCache = new Map<number, TextContent>();
  const textLayers = new Set<() => void>();
  function available(operationSignal?: AbortSignal) {
    if (disposed) throw new Error('original-source-disposed');
    originalAbort(combined); originalAbort(operationSignal);
    if (assetFailure) throw assetFailure;
  }
  async function track<T>(operation: () => Promise<T>): Promise<T> {
    const pending = operation(); active.add(pending);
    try { return await pending; } finally { active.delete(pending); }
  }
  async function dispose() {
    if (disposePromise) return disposePromise;
    disposed = true; lifetime.abort(); signal?.removeEventListener('abort', abort);
    for (const release of textLayers) release();
    textLayers.clear(); textCache.clear();
    for (const render of renders) render.cancel();
    for (const reader of readers) void reader.cancel(new Error('original-source-disposed')).catch(() => {});
    disposePromise = (async () => {
      // A dead native port cannot answer PDF.js' setup/Terminate handshake.
      // Destroy its public wrapper/port directly instead of awaiting that port.
      try { if (!workerFailed) await loading?.destroy(); } finally {
        if (workerError) nativeWorker?.removeEventListener('error', workerError);
        pdfWorker?.destroy(); nativeWorker?.terminate();
        await Promise.allSettled(active);
        for (const canvas of canvases) { canvas.width = 0; canvas.height = 0; }
        for (const page of pages) page.cleanup();
        renders.clear(); readers.clear(); pages.clear(); canvases.clear(); diagnostics.clear();
        documentProxy = undefined; loading = undefined; nativeWorker = undefined; pdfWorker = undefined;
      }
    })();
    return disposePromise;
  }
  const abort = () => { void dispose(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const read = await assets(combined); available();
    const [pdf, workerAsset] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    available();
    if (pdf.version !== PDF_VERSION) throw new Error('pdf-runtime-version-mismatch');
    const workerUrl = new URL(workerAsset.default, document.baseURI);
    if (workerUrl.origin !== location.origin) throw new Error('pdf-worker-must-be-local');
    nativeWorker = new Worker(workerUrl, { type: 'module', name: 'malo-original-pdf' });
    const workerFailure = new Promise<never>((_resolve, reject) => {
      workerError = () => {
        workerFailed = true;
        assetFailure = new Error('pdf-local-worker-failed'); reject(assetFailure);
        if (documentProxy) void dispose();
      };
      nativeWorker!.addEventListener('error', workerError, { once: true });
    });
    let readyListener: ((event: MessageEvent) => void) | undefined;
    let abortReady: (() => void) | undefined;
    try {
      const ready = new Promise<void>((resolve, reject) => {
        readyListener = event => { if (event.data?.action === 'ready') resolve(); };
        abortReady = () => reject(new DOMException('Original operation cancelled', 'AbortError'));
        nativeWorker!.addEventListener('message', readyListener);
        combined.addEventListener('abort', abortReady, { once: true });
      });
      await Promise.race([ready, workerFailure]); available();
    } finally {
      if (readyListener) nativeWorker.removeEventListener('message', readyListener);
      if (abortReady) combined.removeEventListener('abort', abortReady);
    }
    const worker = pdf.PDFWorker.create({ port: nativeWorker }); pdfWorker = worker;
    class LocalBinaryDataFactory {
      async fetch({ kind, filename }: { kind: string; filename: string }) {
        const directories: Record<string, string> = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };
        try {
          if (!directories[kind]) throw new Error('pdf-local-resource-kind-invalid');
          return await read(`${directories[kind]}/${filename}`);
        } catch (error) { assetFailure = error instanceof Error ? error : new Error('pdf-local-resource-failed'); throw assetFailure; }
      }
    }
    // This read/render path never imports the viewer or pdf.sandbox, and does
    // not ship the separate QuickJS scripting resources.
    const loadOptions: DocumentInitParameters = {
      data, worker, cMapUrl: `${ASSET_ROOT}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${ASSET_ROOT}standard_fonts/`, wasmUrl: `${ASSET_ROOT}wasm/`, iccUrl: `${ASSET_ROOT}iccs/`,
      useWorkerFetch: false, BinaryDataFactory: LocalBinaryDataFactory, useSystemFonts: false,
      stopAtErrors: true, enableXfa: false, disableRange: true, disableStream: true, disableAutoFetch: true,
      maxImageSize: 64_000_000, canvasMaxAreaInBytes: ORIGINAL_MAX_PIXELS * 4,
    };
    loading = pdf.getDocument(loadOptions);
    documentProxy = await Promise.race([loading.promise, workerFailure]); available();
    if (!Number.isSafeInteger(documentProxy.numPages) || documentProxy.numPages <= 0) throw new Error('pdf-page-count-invalid');
    const count = documentProxy.numPages;
    let textCopyAllowed = false;
    try { const permissions = await documentProxy.getPermissions(); available(); textCopyAllowed = permissions === null || permissions.has(pdf.PermissionFlag.COPY); }
    catch { available(); }
    async function pageAt(index: number, operationSignal?: AbortSignal) {
      available(operationSignal); originalPageIndex(index, count);
      const page = await documentProxy!.getPage(index + 1); pages.add(page);
      available(operationSignal); return page;
    }
    async function readTextContent(page: PDFPageProxy, index: number, operationSignal?: AbortSignal): Promise<TextContent | null> {
      available(operationSignal);
      const cached = textCache.get(index);
      if (cached) return cached;
      const combinedSignal = operationSignal ? AbortSignal.any([combined, operationSignal]) : combined;
      const reader = page.streamTextContent({ disableNormalization: true }).getReader(); readers.add(reader);
      // PDF.js requires an Error before marking its stream controller closed.
      // Omitting it leaves late worker chunks enqueueing into a cancelled stream.
      const cancel = () => { void reader.cancel(new Error('original-text-cancelled')).catch(() => {}); };
      combinedSignal.addEventListener('abort', cancel, { once: true });
      try {
        const items: TextItem[] = [], styles: Record<string, TextStyle> = {};
        let characters = 0, lang: string | null = null;
        while (true) {
          available(operationSignal); const chunk = await reader.read(); available(operationSignal);
          if (chunk.done) break;
          const text = chunk.value as TextContent;
          for (const item of text.items) if ('str' in item) { items.push(item); characters += item.str.length; }
          Object.assign(styles, text.styles); lang = text.lang ?? lang;
          if (items.length > 10_000 || characters > 2_000_000 || Object.keys(styles).length > 10_000) {
            await reader.cancel(new Error('pdf-digital-text-budget')); diagnostics.set(index, [{ code: 'pdf-digital-text-budget', severity: 'warning' }]); return null;
          }
        }
        const content = { items, styles, lang };
        textCache.set(index, content);
        while (textCache.size > 2) textCache.delete(textCache.keys().next().value!);
        return content;
      } catch (error) { originalAbort(combinedSignal); throw error; }
      finally { combinedSignal.removeEventListener('abort', cancel); readers.delete(reader); reader.releaseLock(); }
    }
    function reliableText(content: TextContent, page: PDFPageProxy, options: OriginalTextOptions): RecognitionPage | null {
      const result = digitalText(content.items as TextItem[], content.styles, page, source, options), index = page.pageNumber - 1;
      if (typeof result === 'string') { diagnostics.set(index, [{ code: result, severity: result === 'pdf-no-digital-text' ? 'info' : 'warning' }]); return null; }
      diagnostics.set(index, result.diagnostics.map(({ code, severity }) => ({ code, severity })));
      return result;
    }
    const api: OriginalSource = {
      source, kind: 'pdf', mediaType: 'application/pdf', name, pageCount: count, textCopyAllowed,
      outline(operationSignal) {
        return track(async () => {
          available(operationSignal);
          const items = await documentProxy!.getOutline();
          available(operationSignal);
          return resolveOriginalOutline(items, count, async destination => {
            available(operationSignal);
            const target: unknown = typeof destination === 'string' ? await documentProxy!.getDestination(destination) : destination;
            available(operationSignal);
            if (!Array.isArray(target)) return null;
            const ref: unknown = target[0];
            if (typeof ref === 'number') return ref;
            if (!ref || typeof ref !== 'object' || !('num' in ref) || !('gen' in ref) || !Number.isSafeInteger(ref.num) || !Number.isSafeInteger(ref.gen)) return null;
            try {
              const pageIndex = await documentProxy!.getPageIndex({ num: Number(ref.num), gen: Number(ref.gen) });
              available(operationSignal);
              return pageIndex;
            } catch (error) { available(operationSignal); if (error instanceof Error && error.name === 'AbortError') throw error; return null; }
          }, operationSignal);
        });
      },
      geometry(index) { return track(async () => { const page = await pageAt(index); try { return pageGeometry(page); } finally { page.cleanup(); } }); },
      renderPage(index, options = {}) {
        return track(async () => {
          const page = await pageAt(index, options.signal);
          const geometry = pageGeometry(page);
          const rotation = (geometry.rotation + (options.rotation ?? 0)) % 360;
          const rotated = rotation % 180 !== 0;
          const size = originalRenderSize(rotated ? geometry.height : geometry.width, rotated ? geometry.width : geometry.height, options);
          const viewport = page.getViewport({ scale: size.scale, rotation });
          const canvas = document.createElement('canvas'); canvases.add(canvas);
          let render: RenderTask | undefined;
          const cancel = () => render?.cancel();
          const operationSignal = options.signal ? AbortSignal.any([combined, options.signal]) : combined;
          try {
            available(options.signal); canvas.width = size.width; canvas.height = size.height;
            const ratioX = size.width / viewport.width; const ratioY = size.height / viewport.height;
            const transform: OriginalTransform = [ratioX, 0, 0, ratioY, 0, 0];
            render = page.render({ canvas, viewport, transform, annotationMode: pdf.AnnotationMode.DISABLE });
            renders.add(render); operationSignal.addEventListener('abort', cancel, { once: true });
            await render.promise; available(options.signal);
            const blob = await originalCanvasBlob(canvas); available(options.signal);
            const [a, b, c, d, e, f] = viewport.transform;
            const inverse = originalInverse([ratioX * a, ratioY * b, ratioX * c, ratioY * d, ratioX * e, ratioY * f]);
            const unit = page.userUnit;
            const imageToSource: OriginalTransform = [inverse[0] * unit, inverse[1] * unit, inverse[2] * unit, inverse[3] * unit,
              (inverse[4] - page.view[0]) * unit, (inverse[5] - page.view[1]) * unit];
            return { blob, width: size.width, height: size.height, pageIndex: index, geometry, imageToSource };
          } catch (error) { originalAbort(operationSignal); throw error; }
          finally {
            operationSignal.removeEventListener('abort', cancel); if (render) renders.delete(render);
            canvas.width = 0; canvas.height = 0; canvases.delete(canvas); page.cleanup();
          }
        });
      },
      extractTextPage(index, options) {
        return track(async () => {
          const page = await pageAt(index, options.signal);
          try {
            const content = await readTextContent(page, index, options.signal);
            return content ? reliableText(content, page, options) : null;
          } finally { page.cleanup(); }
        });
      },
      selectableTextPage(index, host, options) {
        return track(async () => {
          available(options.signal);
          if (!textCopyAllowed) return null;
          const page = await pageAt(index, options.signal);
          try {
            const content = await readTextContent(page, index, options.signal);
            const result = content && reliableText(content, page, options);
            if (!content || !result) return null;
            const rendered = await mountOriginalSelectableText({ TextLayer: pdf.TextLayer, pdfPage: page, content, page: result, host, label: options.label, signal: options.signal ? AbortSignal.any([combined, options.signal]) : combined });
            const release = () => { rendered.dispose(); textLayers.delete(release); };
            textLayers.add(release);
            return { ...rendered, dispose: release };
          } finally { page.cleanup(); }
        });
      },
      diagnostics(index) { available(); originalPageIndex(index, count); return structuredClone(diagnostics.get(index) ?? []); },
      dispose,
    };
    return api;
  } catch (error) {
    await dispose(); originalAbort(signal);
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('pdf-password-required');
    if (error instanceof Error && error.name === 'InvalidPDFException') throw new Error('pdf-original-corrupt');
    throw error;
  }
}
