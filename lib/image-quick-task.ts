import { draftFromRecognition, type RecognitionPage } from './document-intelligence';
import { createLibraryRecognitionStore } from './library-recognition-store';
import { LIBRARY_ORIGINAL_MAX_BYTES, validateLibraryRecognition, validateLibraryRecognitionOptions, type LibraryRecognition } from './library-structured';
import { createOriginalRecognitionBackend, originalRecognitionOptionsVersion, type OriginalRecognitionOptions } from './original-recognition-backend';
import { createLocalOcrClient } from './local-ocr-client';
import { basicRecognitionEngines } from './local-ocr-package';
import { openOriginalSource, type OriginalSource } from './original-source';
import { RecognitionBackendCleanupError, runRecognitionTask, type RecognitionBackend } from './recognition-task-runner';
import type { RecognitionTaskSpec } from './recognition-task-store';
import type { DraftResource, DraftSnapshot } from './structured-draft-store';

export type ImageQuickTaskHandoff = {
  name: string;
  snapshot: DraftSnapshot;
  resources: DraftResource[];
  recognition: LibraryRecognition;
};
export type ImageQuickTaskSnapshot = Readonly<{
  phase: 'empty' | 'opening' | 'preview' | 'running' | 'stopping' | 'cancelled' | 'result' | 'continuing' | 'closing' | 'error' | 'closed';
  materialId: string | null;
  name: string;
  source: OriginalSource | null;
  result: RecognitionPage | null;
  resultOptions: OriginalRecognitionOptions | null;
  error: string;
  blocked: boolean;
  continued: boolean;
}>;
type Input = { materialId: string; name: string; source: OriginalSource; resource: DraftResource };
type Completed = { recognition: LibraryRecognition; page: RecognitionPage; options: OriginalRecognitionOptions };
const diagnostic = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9-]{0,99}$/.test(message) ? message : 'image-short-task-failed';
};

/** The dialog owns the image bitmap. A run borrows it without taking ownership
 * of the preview. Closing this lease prevents any late backend use; closing
 * the dialog releases the actual source after its owned run has settled.
 */
function borrowImage(source: OriginalSource): OriginalSource {
  let released = false;
  const check = () => { if (released) throw new Error('original-source-disposed'); };
  return {
    source: { ...source.source }, kind: 'image', mediaType: source.mediaType, name: source.name, pageCount: 1,
    geometry(index) { check(); return source.geometry(index); },
    renderPage(index, options) { check(); return source.renderPage(index, options); },
    extractTextPage(index, options) { check(); return source.extractTextPage(index, options); },
    diagnostics(index) { check(); return source.diagnostics(index); },
    async dispose() { released = true; },
  };
}

/** One temporary image, one completed result. The existing task store is hosted
 * in memory: no IndexedDB, library entry, external file write or second runner.
 */
export function createImageQuickTaskController(dependencies: {
  engines: RecognitionTaskSpec['engines'];
  backend: (source: OriginalSource, options: OriginalRecognitionOptions, signal: AbortSignal) => RecognitionBackend | Promise<RecognitionBackend>;
  sourceFactory?: typeof openOriginalSource;
}) {
  let value: ImageQuickTaskSnapshot = { phase: 'empty', materialId: null, name: '', source: null, result: null, resultOptions: null, error: '', blocked: false, continued: false };
  let input: Input | null = null, completed: Completed | null = null;
  let operation: { abort: AbortController; done: Promise<void> } | null = null;
  let continuation: Promise<void> | null = null, closing: Promise<void> | null = null;
  let closed = false, blockedBackend: RecognitionBackend | null = null;
  const blockedSources = new Set<OriginalSource>(), listeners = new Set<() => void>();
  const report = (patch: Partial<ImageQuickTaskSnapshot>) => {
    value = Object.freeze({ ...value, ...patch, blocked: !!blockedBackend || !!blockedSources.size });
    for (const listener of listeners) { try { listener(); } catch { /* UI observer only. */ } }
  };
  async function releaseSource(source: OriginalSource) {
    try { await source.dispose(); blockedSources.delete(source); }
    catch (error) { blockedSources.add(source); throw error; }
  }
  function start(phase: 'opening' | 'running', work: (signal: AbortSignal) => Promise<void>) {
    if (closed || closing || operation || continuation || blockedBackend || blockedSources.size || value.continued) return Promise.reject(new Error('image-short-task-busy'));
    const owner = { abort: new AbortController(), done: Promise.resolve() };
    operation = owner;
    owner.done = Promise.resolve().then(() => { owner.abort.signal.throwIfAborted(); return work(owner.abort.signal); }).catch(error => {
      if (!closed && !closing) report({ phase: owner.abort.signal.aborted && !blockedBackend && !blockedSources.size ? 'cancelled' : 'error', error: blockedBackend || blockedSources.size ? 'image-short-release-failed' : owner.abort.signal.aborted ? '' : diagnostic(error) });
      throw error;
    }).finally(() => { if (operation === owner) operation = null; });
    report({ phase, error: '' }); // Register ownership before notifying observers.
    return owner.done;
  }
  const api = {
    getSnapshot: () => value,
    subscribe(this: void, listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    isBusy: () => !!operation || !!continuation || !!closing || !!blockedBackend || !!blockedSources.size,
    open(file: File) {
      return start('opening', async signal => {
        if (!file.size || file.size > LIBRARY_ORIGINAL_MAX_BYTES) throw new Error('library-original-budget');
        if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new Error('image-short-source-unsupported');
        const source = await (dependencies.sourceFactory ?? openOriginalSource)(file, { sourceId: crypto.randomUUID(), name: file.name, maxBytes: LIBRARY_ORIGINAL_MAX_BYTES, signal });
        let installed = false;
        try {
          signal.throwIfAborted();
          if (source.kind !== 'image' || !source.mediaType?.startsWith('image/')) throw new Error('image-short-source-unsupported');
          const next: Input = { materialId: crypto.randomUUID(), name: file.name, source, resource: { id: crypto.randomUUID(), role: 'original', mediaType: source.mediaType, byteVersion: source.source.byteVersion, bytes: new Blob([file], { type: source.mediaType }) } };
          if (input) await releaseSource(input.source);
          // Disposal cannot be undone. Finish this validated swap even if a
          // close/cancel arrived during old-source cleanup; its owner then
          // keeps or releases the newly installed preview, never a dead one.
          input = next; completed = null; installed = true;
          report({ phase: 'preview', materialId: next.materialId, name: next.name, source, result: null, resultOptions: null, error: '', continued: false });
        } finally { if (!installed) await releaseSource(source); }
      });
    },
    run(settings: OriginalRecognitionOptions) {
      return start('running', async signal => {
        const current = input;
        if (!current) throw new Error('image-short-source-missing');
        const selected = structuredClone(settings);
        // For simplified Chinese, interpolating an existing raster blurs strokes.
        // Persist the effective scale in the task, but compare the UI's own choices.
        const options = selected.language === 'chi_sim' && selected.scale === undefined
          ? { ...selected, scale: 1 } : selected;
        validateLibraryRecognitionOptions(options);
        const spec: RecognitionTaskSpec = { materialId: current.materialId, source: { ...current.source.source }, pageCount: 1, selectedPages: [0], optionsVersion: await originalRecognitionOptionsVersion(options), engines: structuredClone(dependencies.engines) };
        signal.throwIfAborted();
        let record: LibraryRecognition = { schema: 1, spec, options, accepted: [] };
        const store = createLibraryRecognitionStore({ read: () => record, retainedSources: () => [current.source.source], async commit(change) {
          const next = change(record); validateLibraryRecognition(next); record = next; return structuredClone(next);
        } }, current.materialId);
        const task = await store.create(crypto.randomUUID(), spec, Date.now());
        signal.throwIfAborted();
        const borrowed = borrowImage(current.source);
        let raw: RecognitionBackend;
        try { raw = await dependencies.backend(borrowed, options, signal); }
        catch (error) { await borrowed.dispose(); throw error; }
        const backend: RecognitionBackend = {
          processPage: (request, abort) => raw.processPage(request, abort),
          async close() {
            try { await raw.close(); }
            catch { blockedBackend = raw; throw new RecognitionBackendCleanupError(); }
            finally { await borrowed.dispose(); }
          },
        };
        const finished = await runRecognitionTask({ store, taskId: task.id, source: spec.source, backend, signal });
        signal.throwIfAborted();
        const page = await store.result(task.id, 0);
        if (finished.state !== 'completed' || !page) throw new Error(finished.pages[0]?.errorCode ?? 'image-short-recognition-incomplete');
        if (closed || input !== current) throw new DOMException('image-short-cancelled', 'AbortError');
        completed = { recognition: structuredClone(record), page: structuredClone(page), options };
        report({ phase: 'result', result: completed.page, resultOptions: selected, error: '' });
      });
    },
    async cancel() {
      const owner = operation;
      if (!owner) return;
      owner.abort.abort(); report({ phase: 'stopping' });
      try { await owner.done; } catch (error) { if (blockedBackend || blockedSources.size) throw error; }
      if (!closed && !closing) report({ phase: 'cancelled', error: '' });
    },
    continueToLibrary(accept: (handoff: ImageQuickTaskHandoff) => Promise<void>) {
      if (closed || closing || operation || continuation || blockedBackend || blockedSources.size || !input || !completed || value.continued) return Promise.reject(new Error('image-short-task-busy'));
      const current = input, result = completed;
      const handoff: ImageQuickTaskHandoff = { name: current.name,
        snapshot: { content: draftFromRecognition([result.page]), sources: [{ ...current.source.source, resourceId: current.resource.id }], resourceIds: [current.resource.id] },
        resources: [{ ...current.resource }], recognition: { ...structuredClone(result.recognition), accepted: [structuredClone(result.page)] } };
      const job: Promise<void> = Promise.resolve().then(async () => {
        await accept(handoff);
        report({ continued: true }); // A durable acknowledgement, never a click.
        await releaseSource(current.source);
        input = null; completed = null; closed = true;
        report({ phase: 'closed', source: null, result: null, resultOptions: null });
      }).catch(error => {
        report({ phase: 'error', error: value.continued ? 'image-short-saved-release-pending' : 'image-short-continue-failed' });
        throw error;
      }).finally(() => { if (continuation === job) continuation = null; });
      continuation = job;
      report({ phase: 'continuing', error: '' });
      return job;
    },
    close() {
      if (closed) return Promise.resolve();
      if (closing) return closing;
      const owner = operation, saving = continuation;
      const job: Promise<void> = Promise.resolve().then(async () => {
        if (owner) { try { await owner.done; } catch { /* Ownership checked below. */ } }
        if (saving) await saving; // A failed continuation keeps the preview retryable.
        if (closed) return;
        if (blockedBackend) { await blockedBackend.close(); blockedBackend = null; }
        for (const source of new Set([...blockedSources, ...(input ? [input.source] : [])])) await releaseSource(source);
        input = null; completed = null; closed = true;
        report({ phase: 'closed', source: null, result: null, resultOptions: null, error: '' });
      }).catch(error => { report({ phase: 'error', error: value.continued ? 'image-short-saved-release-pending' : 'image-short-release-failed' }); throw error; })
        .finally(() => { if (closing === job) closing = null; });
      closing = job; owner?.abort.abort(); report({ phase: 'closing' });
      return job;
    },
  };
  return api;
}
export type ImageQuickTaskController = ReturnType<typeof createImageQuickTaskController>;

export function createLocalImageQuickTaskController(assetBase: string): ImageQuickTaskController {
  return createImageQuickTaskController({
    engines: basicRecognitionEngines(false),
    backend: (source, options) => createOriginalRecognitionBackend(source,
      () => createLocalOcrClient({ assetBase, language: options.language }), options),
  });
}
