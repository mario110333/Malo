import type { ReaderDocument } from './documents';
import type { ReaderSnapshot, ReaderStorage } from './reader-storage';
import {
  draftFromRecognition,
  validateRecognitionPage,
  validateSourceRegion,
  type PageGeometry,
  type RecognitionPage,
  type SourceLocation,
  type SourceVersion,
  type StructuredBlock,
} from './document-intelligence';
import {
  LIBRARY_METADATA_MAX_BYTES,
  LIBRARY_ORIGINAL_MAX_BYTES,
  LIBRARY_RECOGNITION_MAX_VERSIONS,
  libraryRecognitionVersions,
  librarySourceVersionKey,
  retainedLibrarySources,
  sameLibrarySourceVersion,
  validateCompleteLibraryBackupCapacity,
  validateLibraryRecognitionOptions,
  validateLibraryRecognitionVersions,
  validateLibraryResources,
  validateStructuredDocument,
  type LibraryRecognition,
} from './library-structured';
import {
  validateTaskResult,
  validateTaskSpec,
  type RecognitionTask,
  type RecognitionTaskSpec,
} from './recognition-task-store';
import { originalRecognitionOptionsVersion, type OriginalRecognitionOptions } from './original-recognition-backend';
import { openOriginalSource } from './original-source';
import type { DraftResource } from './structured-draft-store';

// Only normalized data enters this path. Raw model HTML/code, executable
// adapters, URLs and model loading belong to neither prepare nor accept.
export const COMPLEX_RECOGNITION_ACCEPT = '.json';
export const COMPLEX_RECOGNITION_MAX_BYTES = LIBRARY_METADATA_MAX_BYTES;
export type ComplexRecognitionPackage = {
  schema: 1;
  spec: RecognitionTaskSpec;
  options: OriginalRecognitionOptions;
  pages: RecognitionPage[];
};
export type ComplexRecognitionSummary = {
  selectedPages: number[];
  pages: number;
  tables: number;
  formulas: number;
  textBlocks: number;
  imageBlocks: number;
  diagnostics: number;
  pageOnlySourceBlocks: number;
  hasRegions: boolean;
  serializedBytes: number;
};
export type ComplexRecognitionIntakePlan = {
  documentId: string;
  fileName: string;
  source: SourceVersion;
  pageCount: number;
  engine: RecognitionPage['engine'];
  summary: ComplexRecognitionSummary;
};
export type ComplexRecognitionIntakeHost = {
  storage: ReaderStorage;
  read(): ReaderSnapshot;
  publish(document: ReaderDocument): void;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
};

function keys(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new Error('invalid-complex-recognition-fields');
}
function list(value: unknown, maximum = 10_000): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error('complex-recognition-structure-budget');
}
function sourceKeys(value: unknown) { keys(value, ['sourceId', 'byteVersion', 'byteLength']); }
function geometryKeys(value: unknown) { keys(value, ['width', 'height', 'unit', 'origin', 'rotation']); }
function locationKeys(value: SourceLocation) {
  keys(value, ['sourceId', 'byteVersion', 'byteLength', 'pageIndex', 'geometry', 'polygon']);
  geometryKeys(value.geometry);
  if (value.polygon !== undefined) {
    list(value.polygon, 32);
    value.polygon.forEach(point => keys(point, ['x', 'y']));
  }
}
function strictPage(page: RecognitionPage) {
  keys(page, ['schema', 'id', 'materialId', 'source', 'pageIndex', 'geometry', 'region', 'engine', 'optionsVersion', 'method', 'state', 'rawText', 'blocks', 'diagnostics']);
  sourceKeys(page.source); geometryKeys(page.geometry);
  keys(page.engine, ['id', 'version', 'modelVersion']);
  if (page.region !== undefined) keys(page.region, ['x', 'y', 'width', 'height']);
  list(page.blocks); list(page.diagnostics);
  let count = 0;
  function structure(block: StructuredBlock, depth: number) {
    if (depth > 8 || ++count > 10_000) throw new Error('complex-recognition-structure-budget');
    keys(block, ['id', 'kind', 'provenance', 'sources', 'review', ...(
      block?.kind === 'table' ? ['rows', 'columns', 'cells'] :
      block?.kind === 'formula' ? ['latex', 'display'] :
      block?.kind === 'image' ? ['resourceId', 'caption'] :
      block?.kind === 'heading' ? ['text', 'level'] :
      block?.kind === 'list-item' ? ['text', 'ordered', 'depth'] : ['text'])]);
    list(block.sources, 32); block.sources.forEach(locationKeys);
    if (block.kind === 'table') {
      list(block.cells);
      for (const cell of block.cells) {
        if (++count > 10_000) throw new Error('complex-recognition-structure-budget');
        keys(cell, ['id', 'row', 'column', 'rowSpan', 'columnSpan', 'blocks']);
        list(cell.blocks); cell.blocks.forEach(child => structure(child, depth + 1));
      }
    }
  }
  for (const block of page.blocks) {
    keys(block, ['id', 'kind', 'location', 'range', 'confidence', 'structure']);
    locationKeys(block.location);
    if (block.range !== undefined) keys(block.range, ['start', 'length', 'unit']);
    if (block.structure !== undefined) structure(block.structure, 0);
  }
  page.diagnostics.forEach(diagnostic => keys(diagnostic, ['code', 'severity', 'blockId']));
  validateRecognitionPage(page);
  if (new Blob([JSON.stringify(page)]).size > 512 * 1024) throw new Error('recognition-result-budget');
}
function regionEqual(left: RecognitionPage['region'], right: RecognitionPage['region']) {
  return left === undefined || right === undefined ? left === right :
    (['x', 'y', 'width', 'height'] as const).every(key => left[key] === right[key]);
}
function sameGeometry(left: PageGeometry, right: PageGeometry) {
  return (['width', 'height', 'unit', 'origin', 'rotation'] as const).every(key => left[key] === right[key]);
}
function checkedPackage(value: ComplexRecognitionPackage, documentId: string) {
  keys(value, ['schema', 'spec', 'options', 'pages']);
  if (value.schema !== 1) throw new Error('invalid-complex-recognition-package');
  keys(value.spec, ['materialId', 'source', 'pageCount', 'selectedPages', 'optionsVersion', 'engines']);
  sourceKeys(value.spec.source);
  keys(value.spec.engines, ['ocr', 'digitalText']);
  keys(value.spec.engines.ocr, ['id', 'version', 'modelVersion']);
  if (value.spec.engines.digitalText !== undefined) keys(value.spec.engines.digitalText, ['id', 'version', 'modelVersion']);
  validateTaskSpec(value.spec);
  if (value.spec.materialId !== documentId) throw new Error('complex-recognition-material-mismatch');
  if (value.spec.selectedPages.length > 128) throw new Error('recognition-selection-budget');
  validateLibraryRecognitionOptions(value.options);
  if (value.options.region && value.spec.selectedPages.length !== 1) throw new Error('recognition-region-single-page');
  list(value.pages, 128);
  if (value.pages.length !== value.spec.selectedPages.length) throw new Error('complex-recognition-selection-incomplete');
  const pageIndices = new Set<number>(), ids = new Set<string>();
  for (const page of value.pages) {
    strictPage(page); validateTaskResult(value.spec, page);
    if (ids.has(page.id) || pageIndices.has(page.pageIndex)) throw new Error('duplicate-complex-recognition-page');
    ids.add(page.id); pageIndices.add(page.pageIndex);
    if (!regionEqual(page.region, value.options.region)) throw new Error('complex-recognition-region-mismatch');
  }
  // This also checks mapped raw-text ranges, editable structures and IDs after
  // namespacing. A table/formula label alone cannot become an editable candidate.
  const content = draftFromRecognition(value.pages);
  let complex = false;
  const visit = (block: StructuredBlock) => {
    if (block.kind === 'formula' || block.kind === 'table') complex = true;
    if (block.kind === 'table') block.cells.forEach(cell => cell.blocks.forEach(visit));
  };
  content.blocks.forEach(visit);
  if (!complex) throw new Error('complex-recognition-editable-structure-required');
}
function target(host: ComplexRecognitionIntakeHost, id: string) {
  const doc = host.read().imported.find(item => item.id === id);
  if (!doc?.structured || doc.origin !== '本地导入') throw new Error('complex-recognition-target-changed');
  validateStructuredDocument(doc);
  if (doc.locked) throw new Error('recognition-target-locked');
  if (doc.recognition?.task?.state === 'running') throw new Error('recognition-engine-busy');
  if (doc.recognition && libraryRecognitionVersions(doc.recognition).length >= LIBRARY_RECOGNITION_MAX_VERSIONS)
    throw new Error('recognition-version-budget');
  return doc;
}
function fingerprint(doc: ReaderDocument) {
  const recognition = doc.recognition;
  // Human text, review/accepted choices, owned assets and reading state may
  // change while the preview is open. Acceptance takes their latest values.
  return JSON.stringify([
    doc.structured?.id,
    [...new Set([doc.structured?.saved, doc.structured?.working].flatMap(snapshot => snapshot?.sources.map(source =>
      JSON.stringify([librarySourceVersionKey(source), source.resourceId])) ?? []))].sort(),
    recognition ? [recognition.schema, recognition.spec, recognition.options, recognition.task, recognition.candidates, recognition.history] : null,
    doc.sourceLinks,
  ]);
}
function withCandidate(doc: ReaderDocument, payload: ComplexRecognitionPackage, taskId: string, now: number) {
  const previous = doc.recognition, history = structuredClone(previous?.history ?? []);
  if (previous?.task) {
    const task = structuredClone(previous.task);
    if (task.state === 'ready' || task.state === 'interrupted') task.state = 'cancelled';
    history.push({ task, candidates: structuredClone(previous.candidates ?? []), options: structuredClone(previous.options) });
  }
  const task: RecognitionTask = {
    schema: 1, id: taskId, revision: 1, spec: structuredClone(payload.spec), state: 'completed', runId: null,
    pages: payload.spec.selectedPages.map(pageIndex => {
      const page = payload.pages.find(item => item.pageIndex === pageIndex)!;
      return { pageIndex, state: page.state as 'complete' | 'blank', attempts: 1, resultId: page.id, errorCode: null };
    }), createdAt: now, updatedAt: now,
  };
  const recognition: LibraryRecognition = {
    schema: 1, spec: task.spec, options: structuredClone(payload.options), task,
    candidates: structuredClone(payload.pages), history, accepted: structuredClone(previous?.accepted ?? []),
  };
  const next: ReaderDocument = { ...doc, recognition };
  validateStructuredDocument(next);
  return next;
}
function importedWith(snapshot: ReaderSnapshot, doc: ReaderDocument): ReaderSnapshot {
  return { ...snapshot, imported: snapshot.imported.filter(item => item.origin === '本地导入').map(item => item.id === doc.id ? doc : item) };
}
function checkCapacity(snapshot: ReaderSnapshot, doc: ReaderDocument, resources: DraftResource[]) {
  const next = importedWith(snapshot, doc);
  validateLibraryResources(next.imported, resources);
  validateCompleteLibraryBackupCapacity(next, resources);
}
function checkCandidateAssets(payload: ComplexRecognitionPackage, resources: DraftResource[], doc: ReaderDocument) {
  const retained = new Set([doc.structured!.saved, doc.structured!.working].flatMap(snapshot => snapshot?.resourceIds ?? []));
  const visit = (block: StructuredBlock) => {
    if (block.kind === 'image' && (!retained.has(block.resourceId) || !resources.some(resource => resource.id === block.resourceId && resource.role === 'owned')))
      throw new Error('complex-recognition-image-not-retained');
    if (block.kind === 'table') block.cells.forEach(cell => cell.blocks.forEach(visit));
  };
  payload.pages.forEach(page => page.blocks.forEach(block => { if (block.structure) visit(block.structure); }));
}
function summary(payload: ComplexRecognitionPackage, serializedBytes: number): ComplexRecognitionSummary {
  const result: ComplexRecognitionSummary = { selectedPages: [...payload.spec.selectedPages], pages: payload.pages.length,
    tables: 0, formulas: 0, textBlocks: 0, imageBlocks: 0, diagnostics: 0, pageOnlySourceBlocks: 0,
    hasRegions: payload.options.region !== undefined, serializedBytes };
  const visit = (block: StructuredBlock) => {
    if (block.kind === 'table') { result.tables++; block.cells.forEach(cell => cell.blocks.forEach(visit)); }
    else if (block.kind === 'formula') result.formulas++;
    else if (block.kind === 'image') result.imageBlocks++;
    else result.textBlocks++;
    if (block.sources.some(source => source.polygon === undefined)) result.pageOnlySourceBlocks++;
  };
  for (const page of payload.pages) {
    result.diagnostics += page.diagnostics.length;
    for (const block of page.blocks) if (block.structure) visit(block.structure); else {
      result.textBlocks++; if (!block.location.polygon) result.pageOnlySourceBlocks++;
    }
  }
  return result;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

export function createComplexRecognitionIntake(host: ComplexRecognitionIntakeHost) {
  type Grant = { signature: string; fingerprint: string; payload: ComplexRecognitionPackage; taskId: string; signal?: AbortSignal; used: boolean; inFlight: boolean };
  const issued = new WeakMap<ComplexRecognitionIntakePlan, Grant>();
  return {
    async prepare(documentId: string, file: File, signal?: AbortSignal): Promise<ComplexRecognitionIntakePlan> {
      signal?.throwIfAborted();
      if (!(file instanceof File) || !/\.json$/i.test(file.name)) throw new Error('complex-recognition-file-unsupported');
      if (!file.size || file.size > COMPLEX_RECOGNITION_MAX_BYTES) throw new Error('complex-recognition-package-budget');
      const initial = target(host, documentId), capturedFingerprint = fingerprint(initial);
      let payload: ComplexRecognitionPackage;
      try { payload = JSON.parse(await file.text()) as ComplexRecognitionPackage; }
      catch { throw new Error('invalid-complex-recognition-json'); }
      signal?.throwIfAborted(); checkedPackage(payload, documentId);
      if (await originalRecognitionOptionsVersion(payload.options) !== payload.spec.optionsVersion) throw new Error('recognition-options-changed');
      await validateLibraryRecognitionVersions([initial]);
      signal?.throwIfAborted();
      const registered = retainedLibrarySources(initial).find(source => sameLibrarySourceVersion(source, payload.spec.source));
      if (!registered) throw new Error('recognition-source-not-retained');
      const resources = await host.storage.resourcesFor(host.read()); signal?.throwIfAborted();
      const resource = resources.find(item => item.id === registered.resourceId);
      if (!resource || resource.role !== 'original' || resource.byteVersion !== payload.spec.source.byteVersion || resource.bytes.size !== payload.spec.source.byteLength)
        throw new Error('recognition-source-changed');
      checkCandidateAssets(payload, resources, initial);
      const opened = await openOriginalSource(resource.bytes, { sourceId: registered.sourceId, name: initial.name, signal, maxBytes: LIBRARY_ORIGINAL_MAX_BYTES });
      try {
        if (!sameLibrarySourceVersion(opened.source, payload.spec.source) || opened.pageCount !== payload.spec.pageCount) throw new Error('recognition-source-changed');
        for (const page of payload.pages) {
          signal?.throwIfAborted();
          const geometry = await opened.geometry(page.pageIndex);
          if (!sameGeometry(page.geometry, geometry)) throw new Error('complex-recognition-page-geometry-mismatch');
          if (page.region) validateSourceRegion(page.region, geometry);
        }
        // Independent packages reuse local block IDs; durable candidate IDs are
        // fresh UUIDs, as in the existing task runner. Material/source IDs stay exact.
        payload.pages.forEach(page => { page.id = crypto.randomUUID(); });
        checkedPackage(payload, documentId);
        const current = target(host, documentId);
        if (fingerprint(current) !== capturedFingerprint) throw new Error('complex-recognition-plan-stale');
        const taskId = crypto.randomUUID();
        checkCapacity(host.read(), withCandidate(current, payload, taskId, Date.now()), resources);
        signal?.throwIfAborted();
        const plan: ComplexRecognitionIntakePlan = freeze({ documentId, fileName: file.name, source: structuredClone(payload.spec.source),
          pageCount: opened.pageCount, engine: structuredClone(payload.spec.engines.ocr), summary: summary(payload, file.size) });
        issued.set(plan, { signature: JSON.stringify(plan), fingerprint: capturedFingerprint, payload, taskId, signal, used: false, inFlight: false });
        return plan;
      } finally { await opened.dispose(); }
    },
    async accept(plan: ComplexRecognitionIntakePlan, signal?: AbortSignal): Promise<ReaderDocument> {
      const grant = issued.get(plan);
      if (!grant || grant.used || grant.inFlight || grant.signature !== JSON.stringify(plan)) throw new Error('invalid-complex-recognition-plan');
      const operationSignal = grant.signal && signal ? AbortSignal.any([grant.signal, signal]) : signal ?? grant.signal;
      operationSignal?.throwIfAborted(); grant.inFlight = true;
      try {
        return await host.exclusive(async () => {
          operationSignal?.throwIfAborted();
          const current = target(host, plan.documentId);
          if (fingerprint(current) !== grant.fingerprint) throw new Error('complex-recognition-plan-stale');
          const next = withCandidate(current, grant.payload, grant.taskId, Date.now());
          const snapshot = importedWith(host.read(), next);
          // ReaderStorage validates full capacity/options and its own cross-window
          // CAS, then atomically persists documents + metadata without new resources.
          await host.storage.saveWithResources(snapshot, [], operationSignal);
          grant.used = true;
          host.publish(next);
          return next;
        });
      } finally { grant.inFlight = false; }
    },
  };
}
export type ComplexRecognitionIntake = ReturnType<typeof createComplexRecognitionIntake>;
