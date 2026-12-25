import type { ReaderDocument } from './documents';
import { documentContextDraft, withoutDocumentDraft } from './document-association';
import {
  validateDraftRecord,
  validateDraftResources,
  draftSnapshots,
  retainedDraftHistory,
  type DraftResource,
  type DraftRecord,
  type DraftSnapshot,
} from './structured-draft-store';
import { libraryResourceIds } from './library-resource-roots';
import { validateFormatSource, FORMAT_SOURCE_MEDIA_TYPES } from './format-source';
import {
  validateTaskSpec,
  validateTaskResult,
  validateRecognitionTask,
  type RecognitionTask,
  type RecognitionTaskSpec,
} from './recognition-task-store';
import {
  validateRecognitionPage,
  validateSourceVersion,
  type SourceVersion,
  type RecognitionPage,
} from './document-intelligence';
import type { OriginalRecognitionOptions } from './original-recognition-backend';
import type { ReaderSnapshot } from './reader-storage';
import { validateStructuredWorkspaceState } from './structured-workspace-state';
import type { LibrarySourceLink } from './library-external-sources';

function keys(value: unknown, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new Error('invalid-library-recognition-fields');
}
function checkedSpec(spec: RecognitionTaskSpec) {
  keys(spec, [
    'materialId',
    'source',
    'pageCount',
    'selectedPages',
    'optionsVersion',
    'engines',
  ]);
  keys(spec.source, ['sourceId', 'byteVersion', 'byteLength']);
  keys(spec.engines, ['ocr', 'digitalText']);
  for (const engine of [spec.engines.ocr, spec.engines.digitalText])
    if (engine) keys(engine, ['id', 'version', 'modelVersion']);
  validateTaskSpec(spec);
  if (spec.selectedPages.length > 128)
    throw new Error('recognition-selection-budget');
}
export function validateLibraryRecognitionOptions(
  options: OriginalRecognitionOptions,
) {
  keys(options, [
    'preferDigitalText',
    'scale',
    'rotation',
    'maxPixels',
    'region',
    'language',
  ]);
  const {
    preferDigitalText = true,
    scale = 2,
    rotation = 0,
    maxPixels = 16_000_000,
    region,
    language,
  } = options;
  if (
    typeof preferDigitalText !== 'boolean' ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    scale > 100 ||
    ![0, 90, 180, 270].includes(rotation) ||
    !Number.isSafeInteger(maxPixels) ||
    maxPixels <= 0 ||
    maxPixels > 64_000_000 ||
    language !== undefined && !['eng','chi_sim','eng+chi_sim'].includes(language)
  )
    throw new Error('invalid-original-recognition-options');
  if (region !== undefined) {
    keys(region, ['x', 'y', 'width', 'height']);
    if (
      ![region.x, region.y, region.width, region.height].every(
        Number.isFinite,
      ) ||
      region.x < 0 ||
      region.y < 0 ||
      region.width <= 0 ||
      region.height <= 0
    )
      throw new Error('invalid-original-recognition-region');
  }
}
function checkedPage(page: RecognitionPage) {
  keys(page, [
    'schema',
    'id',
    'materialId',
    'source',
    'pageIndex',
    'geometry',
    'region',
    'engine',
    'optionsVersion',
    'method',
    'state',
    'rawText',
    'blocks',
    'diagnostics',
  ]);
  keys(page.source, ['sourceId', 'byteVersion', 'byteLength']);
  keys(page.engine, ['id', 'version', 'modelVersion']);
  for (const diagnostic of page.diagnostics ?? [])
    keys(diagnostic, ['code', 'severity', 'blockId']);
  validateRecognitionPage(page);
  if (new Blob([JSON.stringify(page)]).size > 512 * 1024)
    throw new Error('recognition-result-budget');
}
function checkedVersion(version: LibraryRecognitionVersion, archived = false) {
  const { task, candidates, options } = version;
  keys(task, [
    'schema',
    'id',
    'revision',
    'spec',
    'state',
    'runId',
    'pages',
    'createdAt',
    'updatedAt',
  ]);
  checkedSpec(task.spec);
  for (const page of task.pages)
    keys(page, ['pageIndex', 'state', 'attempts', 'resultId', 'errorCode']);
  validateRecognitionTask(task);
  validateLibraryRecognitionOptions(options);
  if (archived && task.state === 'running')
    throw new Error('invalid-library-recognition-history');
  if (options.region && task.spec.selectedPages.length !== 1)
    throw new Error('recognition-region-single-page');
  if (!Array.isArray(candidates) || candidates.length > 128)
    throw new Error('invalid-library-recognition-candidates');
  const candidatePages = new Set<number>();
  for (const page of candidates) {
    checkedPage(page);
    validateTaskResult(task.spec, page);
    if (
      candidatePages.has(page.pageIndex) ||
      JSON.stringify(page.region) !== JSON.stringify(options.region)
    )
      throw new Error('invalid-library-recognition-candidates');
    candidatePages.add(page.pageIndex);
    const checkpoint = task.pages.find(
      (item) => item.pageIndex === page.pageIndex,
    );
    if (
      !checkpoint ||
      checkpoint.resultId !== page.id ||
      checkpoint.state !== page.state
    )
      throw new Error('missing-recognition-checkpoint-result');
  }
  if (
    task.pages.some(
      (page) =>
        page.resultId && !candidates.some((item) => item.id === page.resultId),
    )
  )
    throw new Error('missing-recognition-checkpoint-result');
}
export function libraryRecognitionVersions(
  value: LibraryRecognition,
): LibraryRecognitionVersion[] {
  return [
    ...(value.history ?? []),
    ...(value.task
      ? [
          {
            task: value.task,
            candidates: value.candidates ?? [],
            options: value.options,
          },
        ]
      : []),
  ];
}
export function validateLibraryRecognition(value: LibraryRecognition) {
  keys(value, [
    'schema',
    'spec',
    'options',
    'accepted',
    'task',
    'candidates',
    'history',
  ]);
  checkedSpec(value.spec);
  validateLibraryRecognitionOptions(value.options);
  if (value.options.region && value.spec.selectedPages.length !== 1)
    throw new Error('recognition-region-single-page');
  if (
    value.history !== undefined &&
    (!Array.isArray(value.history) || value.history.length > 7)
  )
    throw new Error('invalid-library-recognition-history');
  if (
    value.candidates !== undefined &&
    (!Array.isArray(value.candidates) || !value.task)
  )
    throw new Error('invalid-library-recognition-candidates');
  if (
    value.task &&
    JSON.stringify(value.task.spec) !== JSON.stringify(value.spec)
  )
    throw new Error('invalid-library-recognition-task');
  const tasks = new Set<string>(),
    candidateIds = new Set<string>();
  for (const version of libraryRecognitionVersions(value)) {
    if (version !== undefined && value.history?.includes(version))
      keys(version, ['task', 'candidates', 'options']);
    checkedVersion(version, value.history?.includes(version));
    const spec = version.task.spec;
    if (
      spec.materialId !== value.spec.materialId ||
      tasks.has(version.task.id)
    )
      throw new Error('invalid-library-recognition-history');
    tasks.add(version.task.id);
    for (const page of version.candidates) {
      if (candidateIds.has(page.id))
        throw new Error('duplicate-recognition-result-id');
      candidateIds.add(page.id);
    }
  }
  value.accepted.forEach(checkedPage);
}
export async function validateLibraryRecognitionVersions(
  documents: ReaderDocument[],
) {
  if (!documents.some((doc) => doc.recognition)) return;
  const { originalRecognitionOptionsVersion } =
    await import('./original-recognition-backend');
  for (const doc of documents)
    if (doc.recognition) {
      const recognition = doc.recognition;
      if (
        (await originalRecognitionOptionsVersion(recognition.options)) !==
        recognition.spec.optionsVersion
      )
        throw new Error('recognition-options-changed');
      for (const version of recognition.history ?? [])
        if (
          (await originalRecognitionOptionsVersion(version.options)) !==
          version.task.spec.optionsVersion
        )
          throw new Error('recognition-options-changed');
    }
}

// One formal intake/storage/backup envelope. The original adapter's larger
// technical read ceiling is not a promise that those files can enter this library.
export const LIBRARY_ORIGINAL_MAX_BYTES = 32 * 1024 * 1024;
export const LIBRARY_RESOURCE_MAX_BYTES = 64 * 1024 * 1024;
export const LIBRARY_METADATA_MAX_BYTES = 8 * 1024 * 1024;
export const LIBRARY_BACKUP_MAX_BYTES = 100 * 1024 * 1024;
export const LIBRARY_RECOGNITION_MAX_VERSIONS = 8;
export type LibraryRecognitionVersion = {
  task: RecognitionTask;
  candidates: RecognitionPage[];
  options: OriginalRecognitionOptions;
};
export type LibraryRecognition = {
  schema: 1;
  spec: RecognitionTaskSpec;
  options: OriginalRecognitionOptions;
  accepted: RecognitionPage[];
  task?: RecognitionTask;
  candidates?: RecognitionPage[];
  history?: LibraryRecognitionVersion[];
};
export function validateCompleteLibraryBackupCapacity(
  snapshot: ReaderSnapshot,
  resources: DraftResource[],
) {
  const metadata = resources.map((resource) => ({
    id: resource.id,
    role: resource.role,
    mediaType: resource.mediaType,
    byteVersion: resource.byteVersion,
    byteLength: resource.bytes.size,
    base64: '',
  }));
  const json = JSON.stringify({
    format: 'moonreader-library-backup',
    version: 3,
    snapshot,
    resources: metadata,
  });
  const encoded = resources.reduce(
    (sum, resource) => sum + Math.ceil(resource.bytes.size / 3) * 4,
    0,
  );
  if (new Blob([json]).size + encoded > LIBRARY_BACKUP_MAX_BYTES)
    throw new Error('library-backup-budget');
}

export function sameLibrarySourceVersion(left: SourceVersion, right: SourceVersion) {
  return left.sourceId === right.sourceId && left.byteVersion === right.byteVersion && left.byteLength === right.byteLength;
}
export function librarySourceVersionKey(source: SourceVersion) {
  return JSON.stringify([source.sourceId, source.byteVersion, source.byteLength]);
}
export function retainedLibrarySources(doc: ReaderDocument): (SourceVersion & { resourceId: string })[] {
  const sources = new Map<string, SourceVersion & { resourceId: string }>();
  for (const snapshot of draftSnapshots(doc.structured))
    for (const source of snapshot?.sources ?? []) {
      const key = JSON.stringify([source.sourceId, source.byteVersion]);
      const previous = sources.get(key);
      if (previous && previous.byteLength !== source.byteLength)
        throw new Error('library-source-registry-conflict');
      sources.set(key, source);
    }
  return [...sources.values()];
}
export function validateLibrarySourcePath(path: string) {
  if (typeof path !== 'string' || !path || path.length > 32767 || path.split('').some(character => character.charCodeAt(0) < 32) ||
      !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i.test(path) ||
      path.split(/[\\/]/).some(part => part === '.' || part === '..'))
    throw new Error('invalid-library-source-path');
}
export function validateLibrarySourceLinks(doc: ReaderDocument) {
  const sources = retainedLibrarySources(doc);
  if (doc.sourceLinks === undefined) return;
  if (!Array.isArray(doc.sourceLinks) || doc.sourceLinks.length > 1000)
    throw new Error('invalid-library-source-links');
  const ids = new Set<string>();
  for (const link of doc.sourceLinks as LibrarySourceLink[]) {
    keys(link, ['sourceId', 'name', 'path', 'version', 'pageCount', 'status', 'checkedAt', 'observedVersion']);
    keys(link.version, ['sourceId', 'byteVersion', 'byteLength']);
    validateSourceVersion(link.version);
    if (typeof link.sourceId !== 'string' || link.sourceId !== link.version.sourceId || ids.has(link.sourceId) ||
        typeof link.name !== 'string' || !link.name || link.name.length > 1000 ||
        !Number.isSafeInteger(link.pageCount) || link.pageCount < 1 ||
        !['linked', 'missing', 'unchecked'].includes(link.status) ||
        !sources.some(source => sameLibrarySourceVersion(source, link.version)))
      throw new Error('invalid-library-source-link');
    ids.add(link.sourceId);
    if (link.path !== undefined) validateLibrarySourcePath(link.path);
    if (link.checkedAt !== undefined && (typeof link.checkedAt !== 'number' || !Number.isFinite(link.checkedAt) || link.checkedAt < 0))
      throw new Error('invalid-library-source-check-time');
    if (link.status === 'missing' && link.observedVersion !== undefined)
      throw new Error('invalid-library-source-observation');
    if (link.observedVersion !== undefined) {
      keys(link.observedVersion, ['sourceId', 'byteVersion', 'byteLength']);
      validateSourceVersion(link.observedVersion);
      if (link.observedVersion.sourceId !== link.sourceId)
        throw new Error('invalid-library-source-observation');
    }
    const specs = [doc.recognition?.spec, ...(doc.recognition?.history ?? []).map(item => item.task.spec)];
    if (specs.some(spec => spec && sameLibrarySourceVersion(spec.source, link.version) && spec.pageCount !== link.pageCount))
      throw new Error('recognition-source-page-count-conflict');
  }
}

export function validateStructuredDocument(doc: ReaderDocument) {
  if (doc.formatSource) {
    validateFormatSource(doc.formatSource);
    if (doc.structured || doc.recognition || doc.draft !== undefined || doc.unloaded) throw new Error('invalid-format-library-document');
  }
  if (doc.structured === undefined) {
    if (doc.recognition !== undefined || doc.structuredView !== undefined || doc.sourceLinks !== undefined)
      throw new Error('recognition-without-structured-draft');
    return;
  }
  validateDraftRecord(doc.structured);
  validateLibrarySourceLinks(doc);
  if (doc.structuredView !== undefined)
    validateStructuredWorkspaceState(doc.structuredView, doc.id);
  if (
    doc.structured.materialId !== doc.id ||
    doc.content !== '' ||
    doc.draft !== undefined ||
    doc.filePath !== undefined ||
    doc.assetRoot !== undefined ||
    doc.unloaded
  )
    throw new Error('invalid-structured-library-document');
  if (doc.recognition !== undefined) {
    const value = doc.recognition;
    if (
      !value ||
      value.schema !== 1 ||
      !value.options ||
      !Array.isArray(value.accepted)
    )
      throw new Error('invalid-library-recognition');
    validateLibraryRecognition(value);
    validateTaskSpec(value.spec);
    if (value.spec.materialId !== doc.id || value.accepted.length > 256)
      throw new Error('invalid-library-recognition');
    const sources = retainedLibrarySources(doc);
    const retained = (source: SourceVersion) => sources.some(item => sameLibrarySourceVersion(item, source));
    const versions = libraryRecognitionVersions(value);
    const specs = [value.spec, ...versions.map(version => version.task.spec)];
    const counts = new Map<string, number>();
    for (const spec of specs) {
      if (!retained(spec.source)) throw new Error('recognition-source-not-retained');
      const key = librarySourceVersionKey(spec.source);
      if (counts.has(key) && counts.get(key) !== spec.pageCount)
        throw new Error('recognition-source-page-count-conflict');
      counts.set(key, spec.pageCount);
    }
    const pages = new Set<string>(),
      ids = new Set<string>();
    for (const page of value.accepted) {
      // Accepted pages can belong to an older scope/profile. Their own origin
      // stays valid when another task is created; never validate against the
      // newest selectedPages/optionsVersion or rewrite the human content.
      if (
        page.materialId !== doc.id ||
        !retained(page.source) ||
        (counts.has(librarySourceVersionKey(page.source)) && page.pageIndex >= counts.get(librarySourceVersionKey(page.source))!) ||
        !['complete', 'blank'].includes(page.state)
      )
        throw new Error('recognition-source-not-retained');
      const version = versions.find((item) =>
        item.candidates.some((candidate) => candidate.id === page.id),
      );
      const candidate = version?.candidates.find((item) => item.id === page.id);
      if (candidate && JSON.stringify(candidate) !== JSON.stringify(page))
        throw new Error('recognition-cache-conflict');
      const identity = JSON.stringify([
        version?.task.id ?? [
          page.source,
          page.optionsVersion,
          page.engine,
          page.method,
        ],
        page.pageIndex,
      ]);
      if (ids.has(page.id) || pages.has(identity))
        throw new Error('duplicate-accepted-recognition-page');
      ids.add(page.id);
      pages.add(identity);
    }
  }
}
export function structuredRecords(documents: ReaderDocument[]): DraftRecord[] {
  return documents.flatMap((doc) => (doc.structured ? [doc.structured] : []));
}
export function validateLibraryResources(
  documents: ReaderDocument[],
  resources: DraftResource[],
) {
  documents.forEach(validateStructuredDocument);
  for (const resource of resources)
    if (
      resource.role === 'original' &&
      resource.bytes.size > LIBRARY_ORIGINAL_MAX_BYTES
    )
      throw new Error('library-original-budget');
  const records = structuredRecords(documents);
  const structuredIds = new Set(records.flatMap(record => draftSnapshots(record).flatMap(snapshot => snapshot.resourceIds)));
  validateDraftResources(
    records,
    resources.filter(resource => structuredIds.has(resource.id)),
    LIBRARY_RESOURCE_MAX_BYTES,
  );
  const needed = new Set(libraryResourceIds(documents)), byId = new Map(resources.map(resource => [resource.id, resource]));
  if (byId.size !== resources.length || resources.length > 1000 || resources.reduce((sum, resource) => sum + resource.bytes.size, 0) > LIBRARY_RESOURCE_MAX_BYTES) throw new Error('library-resource-budget');
  if ([...needed].some(id => !byId.has(id))) throw new Error('missing-draft-resource');
  if (resources.some(resource => !needed.has(resource.id))) throw new Error('unreferenced-draft-resource');
  for (const doc of documents) if (doc.formatSource) {
    const source = doc.formatSource.source, original = byId.get(source.resourceId)!;
    if (original.role !== 'original' || original.byteVersion !== source.byteVersion || original.bytes.size !== source.byteLength || original.mediaType !== FORMAT_SOURCE_MEDIA_TYPES[doc.formatSource.kind]) throw new Error('draft-original-mismatch');
    for (const reference of doc.formatSource.resources) {
      const resource = byId.get(reference.resourceId)!;
      if (resource.role !== 'owned' || resource.byteVersion !== reference.byteVersion || resource.mediaType !== reference.mediaType) throw new Error('draft-resource-hash-mismatch');
    }
  }
  if (
    new TextEncoder().encode(
      JSON.stringify(documents.filter((doc) => doc.structured || doc.formatSource)),
    ).byteLength > LIBRARY_METADATA_MAX_BYTES
  )
    throw new Error('library-structured-metadata-budget');
}
export function documentHasDraft(doc: ReaderDocument) {
  return doc.structured
    ? !!doc.structured.working
    : doc.draft !== undefined && (doc.draft !== doc.content || documentContextDraft(doc));
}
export function discardDocumentDraft(doc: ReaderDocument): ReaderDocument {
  if (!doc.structured)
    return doc.draft === undefined ? doc : withoutDocumentDraft(doc);
  if (!doc.structured.working) return doc;
  if (!doc.structured.saved)
    throw new Error('structured-draft-has-no-saved-baseline');
  return {
    ...doc,
    structured: {
      ...doc.structured,
      working: null,
      revision: doc.structured.revision + 1,
    },
  };
}
export function commitDocumentDraft(
  doc: ReaderDocument,
  now: number,
): ReaderDocument {
  if (!doc.structured?.working) return doc;
  return {
    ...doc,
    structured: {
      ...doc.structured,
      history: retainedDraftHistory(doc.structured),
      saved: doc.structured.working,
      working: null,
      savedAt: now,
      updatedAt: now,
      revision: doc.structured.revision + 1,
    },
  };
}
export function withStructuredWorking(
  doc: ReaderDocument,
  snapshot: DraftSnapshot,
  now: number,
): ReaderDocument {
  if (!doc.structured || snapshot.content.materialId !== doc.id)
    throw new Error('structured-library-target-changed');
  return {
    ...doc,
    structured: {
      ...doc.structured,
      working: structuredClone(snapshot),
      updatedAt: now,
      revision: doc.structured.revision + 1,
    },
  };
}
