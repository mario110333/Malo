import type { OriginalSource } from './original-source';
import { RecognitionBackendCleanupError, RecognitionBackendUnavailableError, type RecognitionBackend } from './recognition-task-runner';
import { adaptTesseractPage, type TesseractTextResult } from './tesseract-result';
import { validateRecognitionPage, validateSourceRegion, type SourceRegion } from './document-intelligence';
import { cropOriginalRaster } from './original-raster-region';
import { localOcrLanguages, LocalOcrPreparationError, type LocalOcrLanguage } from './local-ocr-package';

export type OriginalRecognitionOptions = {
  preferDigitalText?: boolean; scale?: number; rotation?: 0 | 90 | 180 | 270; maxPixels?: number;
  region?: SourceRegion;
  language?: LocalOcrLanguage;
};
export type LocalOcrClient = {
  adapterVersion: string; modelVersion: string;
  language?: LocalOcrLanguage;
  // Implementations prepare a local worker/model on this first call, not when
  // opening a PDF with a usable digital text layer. No network fallback.
  recognize(blob: Blob, signal: AbortSignal): Promise<TesseractTextResult>;
  close(): Promise<void>;
};
function normalized(options: OriginalRecognitionOptions) {
  const result = { preferDigitalText: options.preferDigitalText ?? true, scale: options.scale ?? 2,
    rotation: options.rotation ?? 0, maxPixels: options.maxPixels ?? 16_000_000,
    region: options.region === undefined ? undefined : { ...options.region }, language: options.language ?? 'eng+chi_sim' };
  localOcrLanguages(result.language);
  if (typeof result.preferDigitalText !== 'boolean' || !Number.isFinite(result.scale) || result.scale <= 0 || result.scale > 100 ||
      ![0, 90, 180, 270].includes(result.rotation) || !Number.isSafeInteger(result.maxPixels) || result.maxPixels <= 0 || result.maxPixels > 64_000_000) throw new Error('invalid-original-recognition-options');
  if (result.region && (!['x', 'y', 'width', 'height'].every(key => Number.isFinite(result.region![key as keyof SourceRegion])) ||
      result.region.x < 0 || result.region.y < 0 || result.region.width <= 0 || result.region.height <= 0)) throw new Error('invalid-original-recognition-region');
  return result;
}
// Every effective preprocessing/text-path choice participates in durable cache
// identity. The pinned engine/model versions are separate fields in the task.
export async function originalRecognitionOptionsVersion(options: OriginalRecognitionOptions = {}) {
  const value = normalized(options);
  // Preserve existing whole-page cache identities exactly. Region runs use a
  // separate version that includes the rectangle and effective OCR-only path.
  const previous = value.region ? [2, false, value.scale, value.rotation, value.maxPixels,
    value.region.x, value.region.y, value.region.width, value.region.height] :
    [1, value.preferDigitalText, value.scale, value.rotation, value.maxPixels];
  const identity = value.language === 'eng+chi_sim' ? previous : [3, value.language, ...previous];
  const bytes = new TextEncoder().encode(JSON.stringify(identity));
  return 'original-v1-' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// One run owns this opened source and lazy local OCR client. The caller reopens
// original immutable bytes for a later run; this does not touch the human draft.
export function createOriginalRecognitionBackend(original: OriginalSource, ocr: LocalOcrClient | (() => LocalOcrClient), options: OriginalRecognitionOptions = {}): RecognitionBackend {
  const settings = normalized(options); const optionsVersion = originalRecognitionOptionsVersion(settings);
  const lifetime = new AbortController(); let closing: Promise<void> | undefined;
  // A failed local client is terminal (including initialization/timeouts). Keep
  // successful pages on one worker; release a failed client before constructing
  // its replacement for a later page. Never retry the failed page implicitly.
  let client = typeof ocr === 'function' ? undefined : ocr;
  let clientClosing: Promise<void> | undefined, cleanupFailed = false;
  function releaseClient() {
    if (clientClosing) return clientClosing;
    const current = client;
    if (!current) return Promise.resolve();
    clientClosing = Promise.resolve().then(() => current.close()).then(() => {
      client = undefined; clientClosing = undefined;
    }, () => { cleanupFailed = true; throw new RecognitionBackendCleanupError(); });
    return clientClosing;
  }
  return {
    async processPage(request, signal) {
      if (closing) throw new Error('original-recognition-backend-closed');
      if (cleanupFailed) throw new RecognitionBackendCleanupError();
      const combined = AbortSignal.any([signal, lifetime.signal]); combined.throwIfAborted();
      const { spec, pageIndex, resultId } = request;
      if (spec.source.sourceId !== original.source.sourceId || spec.source.byteVersion !== original.source.byteVersion ||
          spec.source.byteLength !== original.source.byteLength || spec.pageCount !== original.pageCount) throw new Error('recognition-source-changed');
      if (spec.optionsVersion !== await optionsVersion) throw new Error('recognition-options-changed');
      combined.throwIfAborted();
      if (settings.region) { validateSourceRegion(settings.region, await original.geometry(pageIndex)); combined.throwIfAborted(); }
      if (settings.preferDigitalText && !settings.region && spec.engines.digitalText) {
        const page = await original.extractTextPage(pageIndex, { materialId: spec.materialId, resultId, optionsVersion: spec.optionsVersion, signal: combined });
        combined.throwIfAborted();
        if (page) return page;
      }
      const whole = await original.renderPage(pageIndex, { scale: settings.scale, rotation: settings.rotation, maxPixels: settings.maxPixels, signal: combined });
      const raster = settings.region ? await cropOriginalRaster(whole, settings.region, combined) : whole;
      combined.throwIfAborted();
      if (!client) {
        if (typeof ocr !== 'function') throw new Error('local-ocr-client-closed');
        client = ocr();
      }
      const active = client;
      if ((active.language ?? 'eng+chi_sim') !== settings.language) throw new RecognitionBackendUnavailableError('recognition-options-changed');
      let raw: TesseractTextResult;
      try { raw = await active.recognize(raster.blob, combined); }
      catch (error) {
        await releaseClient();
        // A missing/corrupt shared package or failed initialization cannot be
        // repaired by reading another page. Leave the remaining range pending.
        if (error instanceof LocalOcrPreparationError || error instanceof Error && /^local-ocr-(?:package-|loading-|initializing-)/.test(error.message)) {
          throw new RecognitionBackendUnavailableError(error.message);
        }
        throw error;
      }
      combined.throwIfAborted();
      const page = adaptTesseractPage(raw, { id: resultId, materialId: spec.materialId, source: original.source, pageIndex,
        geometry: raster.geometry, adapterVersion: active.adapterVersion, modelVersion: active.modelVersion, optionsVersion: spec.optionsVersion,
        raster: { width: raster.width, height: raster.height, imageToSource: raster.imageToSource } });
      page.diagnostics.push(...original.diagnostics(pageIndex));
      if (settings.region) {
        page.region = { ...settings.region };
        page.diagnostics.push({ code: 'recognition-partial-page-region', severity: 'info' });
        validateRecognitionPage(page);
      }
      return page;
    },
    close() {
      closing ??= (async () => {
        lifetime.abort();
        const results = await Promise.allSettled([releaseClient(), Promise.resolve().then(() => original.dispose())]);
        const failed = results.find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      })();
      return closing;
    },
  };
}
