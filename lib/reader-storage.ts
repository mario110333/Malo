import { SPLIT_MIN, SPLIT_MAX } from './layout-limits';
import type { ReaderDocument } from './documents';
import { isDocumentDate } from './document-date';
import { captureDocumentAssociation, validateDocumentAssociation } from './document-association';
import type { Settings } from './settings';
import type { StoredReadingAnchor } from './reading-anchor';
import type { UnsubmittedAnnotation } from './annotation-workspace';
import { validAnnotationColor, type Annotation } from './annotations';
import type { ComparisonState } from './comparison';
import type { TabSession } from './workspace-session';
import { validateWorkspace, type LibraryWorkspace } from './library-workspace';
import { validateStructuredDocument, validateLibraryResources, validateLibraryRecognitionVersions, validateCompleteLibraryBackupCapacity, LIBRARY_RESOURCE_MAX_BYTES } from './library-structured';
import { checkedDraftResource, type DraftResource } from './structured-draft-store';
import { libraryResourceIds, requiredLibrarySchema, requiresLibraryV5 } from './library-resource-roots';
import { validatePlainVersionHistory } from './plain-version-history';
import { reusableExportParameters, type ExportParameters } from './export-snapshot';
import { validatePendingSave } from './pending-save';
import { inspectResourceCleanup, invalidateResourceCleanupPlans, protectLibraryResources, resourceLeases, type ResourceCleanupPlan, type ResourceCleanupState } from './library-resource-cleanup';
import { protectResourceCleanupPage, withResourceCleanupCoordination } from './library-resource-coordination';
import { LibraryBackupSourceProjection, freezeRetainedBackupSources, incompleteBackupSources, type BackupSourcesProjection, type RetainedBackupSources } from './library-backup-sources';
export type { ResourceCleanupPlan } from './library-resource-cleanup';
export type { RetainedBackupSources } from './library-backup-sources';

export const LEGACY_STORAGE_KEY = 'luna-md-reader-v1';
export const READER_DATABASE = 'moonreader-library';
export type Position = {
  scrollTop: number;
  percent: number;
  updatedAt: number;
  anchor?: StoredReadingAnchor;
};
export type Mark = {
  id: string;
  documentId: string;
  heading: string;
  scrollTop: number;
  percent: number;
  note: string;
  createdAt: number;
  sourceLine?: number;
  anchor?: StoredReadingAnchor;
};
export type ReaderSnapshot = {
  lastSuccessfulOutput?: ExportParameters;
  workspace?: LibraryWorkspace;
  imported: ReaderDocument[];
  activeId?: string;
  positions?: Record<string, Position>;
  marks?: Mark[];
  annotations?: Annotation[];
  unsubmittedAnnotations?: UnsubmittedAnnotation[];
  comparison?: ComparisonState;
  tabSession?: TabSession;
  settings?: Settings;
  panels?: { left?: boolean; width?: number; right?: boolean; context?: 'toc' | 'annotations' | 'bookmarks' | 'search' };
};
/** Publication may rebuild the wrapper/filter array, while every immutable input is unchanged. */
export function sameReaderSnapshotInputs(captured: ReaderSnapshot, current: ReaderSnapshot | null | undefined): boolean {
  if (!current) return false;
  if (captured === current) return true;
  for (const key of new Set([...Object.keys(captured), ...Object.keys(current)])) {
    if (key === 'imported') {
      if (captured.imported.length !== current.imported.length || captured.imported.some((doc, index) => current.imported[index] !== doc)) return false;
    } else if (key === 'panels' && captured.panels && current.panels) {
      // React rebuilds this small value object when a document is published.
      for (const field of new Set([...Object.keys(captured.panels), ...Object.keys(current.panels)]))
        if (Reflect.get(captured.panels, field) !== Reflect.get(current.panels, field)) return false;
    } else if (Reflect.get(captured, key) !== Reflect.get(current, key)) return false;
  }
  return true;
}
type Metadata = Omit<ReaderSnapshot, 'imported'> & {
  schemaVersion: 2 | 3 | 4 | 5;
  revision: number;
  documentOrder: string[];
};

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Check domains in persisted error order. A damaged library must never fall
// through to the empty-library migration or lose fields during validation.
export function validateSnapshot(value: unknown): ReaderSnapshot {
  if (!object(value)) throw new Error('invalid-library');
  validateSuccessfulOutput(value.lastSuccessfulOutput);
  const documents = validateImportedDocuments(value.imported ?? []);
  validateWorkspace(value.workspace, documents);
  validateReaderView(value);
  validatePositions(value.positions);
  validateMarks(value.marks);
  validateComparison(value.comparison);
  validateAnnotations(value.annotations);
  validateTabSession(value.tabSession);
  validateUnsubmittedAnnotations(value.unsubmittedAnnotations);
  return { ...value, imported: documents } as ReaderSnapshot;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validZoom(value: unknown) {
  return finite(value) && value >= 50 && value <= 200;
}

function validateSuccessfulOutput(input: unknown) {
  if (input === undefined) return;
  const safe = reusableExportParameters(input);
  const keys = ['kind', 'paper', 'margin', 'landscape', 'pageNumbers', 'headerFooter', 'fontSize'];
  if (!object(input) || !safe || Object.keys(input).some(key => !keys.includes(key)) ||
      Object.entries(safe).some(([key, field]) => input[key] !== field))
    throw new Error('invalid-successful-output-parameters');
}

function validateImportedDocuments(documents: unknown): ReaderDocument[] {
  if (!Array.isArray(documents)) throw new Error('invalid-documents');
  const ids = new Set<string>();
  for (const doc of documents) {
    if (!object(doc) || typeof doc.id !== 'string' || !doc.id || ids.has(doc.id) ||
        typeof doc.name !== 'string' || typeof doc.content !== 'string' ||
        (doc.draft !== undefined && typeof doc.draft !== 'string') ||
        (doc.origin !== '内置' && doc.origin !== '本地导入') || !finite(doc.addedAt))
      throw new Error('invalid-document');
    ids.add(doc.id);
    validateDocumentMetadata(doc);
    const row = doc as unknown as ReaderDocument;
    validateStructuredDocument(row);
    validatePlainVersionHistory(row);
    validateDocumentAssociation(row);
    if (doc.pendingSave !== undefined) validatePendingSave(doc.pendingSave);
    if (doc.portableSource !== undefined) validatePortableSource(doc.portableSource);
  }
  return documents;
}

function validateDocumentMetadata(doc: Record<string, unknown>) {
  for (const key of ['assetRoot', 'filePath'])
    if (doc[key] !== undefined && typeof doc[key] !== 'string') throw new Error('invalid-path');
  if ((doc.group !== undefined && typeof doc.group !== 'string') ||
      (doc.favorite !== undefined && typeof doc.favorite !== 'boolean') ||
      (doc.importedPath !== undefined && typeof doc.importedPath !== 'string') ||
      (doc.tags !== undefined && (!Array.isArray(doc.tags) || doc.tags.some(tag => typeof tag !== 'string'))))
    throw new Error('invalid-library-labels');
  for (const key of ['folderId', 'displayName'])
    if (doc[key] !== undefined && typeof doc[key] !== 'string') throw new Error('invalid-library-name');
  if (doc.documentDate !== undefined && !isDocumentDate(doc.documentDate)) throw new Error('invalid-document-date');
  if (doc.lastOpened !== undefined && !finite(doc.lastOpened)) throw new Error('invalid-last-opened');
  for (const key of ['libraryHidden', 'unloaded', 'missing', 'locked'])
    if (doc[key] !== undefined && typeof doc[key] !== 'boolean') throw new Error('invalid-library-state');
}

function validatePortableSource(source: unknown) {
  if (!object(source) || source.schema !== 1 || typeof source.documentId !== 'string' ||
      !source.documentId || source.documentId.length > 200 ||
      Object.keys(source).some(key => !['schema', 'documentId', 'filePath', 'assetRoot', 'fileVersion'].includes(key)))
    throw new Error('invalid-portable-source');
  for (const key of ['filePath', 'assetRoot', 'fileVersion']) {
    const field = source[key];
    if (field !== undefined && (typeof field !== 'string' || field.length > 32767))
      throw new Error('invalid-portable-source');
  }
}

function validateReaderView(value: Record<string, unknown>) {
  if (value.activeId !== undefined && typeof value.activeId !== 'string') throw new Error('invalid-active');
  if (value.settings !== undefined && !object(value.settings)) throw new Error('invalid-settings');
  const panels = value.panels;
  if (panels === undefined) return;
  if (!object(panels) || ['left', 'right'].some(key => panels[key] !== undefined && typeof panels[key] !== 'boolean'))
    throw new Error('invalid-panels');
  if (panels.context !== undefined && (typeof panels.context !== 'string' ||
      !['toc', 'annotations', 'bookmarks', 'search'].includes(panels.context)))
    throw new Error('invalid-panel-context');
}

function validReadingAnchor(anchor: unknown) {
  return object(anchor) && ['block', 'textIndex', 'offset'].every(key =>
    Number.isSafeInteger(anchor[key]) && Number(anchor[key]) >= 0) &&
    finite(anchor.y) && typeof anchor.quote === 'string' && anchor.quote.length <= 32;
}

function validatePositions(positions: unknown) {
  if (positions === undefined) return;
  if (!object(positions)) throw new Error('invalid-positions');
  for (const position of Object.values(positions)) {
    if (!object(position) || !finite(position.scrollTop) || !finite(position.percent) || !finite(position.updatedAt))
      throw new Error('invalid-position');
    if (position.anchor !== undefined && !validReadingAnchor(position.anchor))
      throw new Error('invalid-position-anchor');
  }
}

function validateMarks(marks: unknown) {
  if (marks === undefined) return;
  if (!Array.isArray(marks)) throw new Error('invalid-marks');
  for (const mark of marks) {
    if (!object(mark)) throw new Error('invalid-mark');
    if (mark.anchor !== undefined && !validReadingAnchor(mark.anchor)) throw new Error('invalid-mark-anchor');
    if (mark.sourceLine !== undefined && (!Number.isSafeInteger(mark.sourceLine) || Number(mark.sourceLine) < 1))
      throw new Error('invalid-mark-source-line');
    if (['id', 'documentId', 'heading', 'note'].some(key => typeof mark[key] !== 'string') ||
        !finite(mark.scrollTop) || !finite(mark.percent) || !finite(mark.createdAt))
      throw new Error('invalid-mark');
  }
}

function validateComparison(comparison: unknown) {
  if (comparison === undefined) return;
  if (!object(comparison) || typeof comparison.left !== 'string' || typeof comparison.right !== 'string' ||
      (comparison.focus !== 'left' && comparison.focus !== 'right') || !finite(comparison.ratio) ||
      comparison.ratio < SPLIT_MIN || comparison.ratio > SPLIT_MAX ||
      typeof comparison.sync !== 'boolean' || !object(comparison.positions))
    throw new Error('invalid-comparison');
  if (comparison.zooms !== undefined && (!object(comparison.zooms) ||
      Object.values(comparison.zooms).some(zoom => !validZoom(zoom))))
    throw new Error('invalid-comparison-zoom');
  validatePositions(comparison.positions);
  const pair = comparison.paired;
  if (pair === undefined) return;
  if (!object(pair) || typeof pair.id !== 'string' || !object(pair.positions) ||
      Object.keys(pair.positions).some(side => side !== 'left' && side !== 'right'))
    throw new Error('invalid-paired-position');
  validatePositions(pair.positions);
}

function validTextAnchor(anchor: unknown): anchor is Annotation['anchor'] {
  return object(anchor) && typeof anchor.quote === 'string' && anchor.quote.length > 0 && anchor.quote.length <= 5000 &&
    typeof anchor.prefix === 'string' && typeof anchor.suffix === 'string' && typeof anchor.fingerprint === 'string' &&
    Number.isSafeInteger(anchor.start) && Number(anchor.start) >= 0 &&
    Number.isSafeInteger(anchor.occurrences) && Number(anchor.occurrences) >= 1;
}

function validateAnnotations(annotations: unknown) {
  if (annotations === undefined) return;
  if (!Array.isArray(annotations)) throw new Error('invalid-annotations');
  const ids = new Set<string>();
  for (const item of annotations) {
    if (!object(item) || typeof item.id !== 'string' || ids.has(item.id) || typeof item.documentId !== 'string' ||
        typeof item.note !== 'string' || !validAnnotationColor(item.color) || !finite(item.createdAt) || !object(item.anchor))
      throw new Error('invalid-annotation');
    validateAnnotationDetails(item);
    // Retained drafts did not impose the context limit used for posted notes.
    if (!validTextAnchor(item.anchor) || item.anchor.prefix.length > 64 || item.anchor.suffix.length > 64)
      throw new Error('invalid-annotation-anchor');
    ids.add(item.id);
  }
}

function validateAnnotationDetails(item: Record<string, unknown>) {
  if (item.author !== undefined && typeof item.author !== 'string') throw new Error('invalid-annotation-author');
  if (item.noteOrigin !== undefined && item.noteOrigin !== 'human' && item.noteOrigin !== 'ai')
    throw new Error('invalid-note-origin');
  if (item.kind !== undefined && item.kind !== 'highlight' && item.kind !== 'comment')
    throw new Error('invalid-annotation-kind');
  if (item.resolved !== undefined && typeof item.resolved !== 'boolean') throw new Error('invalid-annotation-resolved');
  if (item.replies !== undefined && (!Array.isArray(item.replies) || item.replies.some(reply =>
    !object(reply) || typeof reply.id !== 'string' || typeof reply.text !== 'string' || !finite(reply.createdAt) ||
    (reply.author !== undefined && typeof reply.author !== 'string'))))
    throw new Error('invalid-annotation-replies');
}

function validateUnsubmittedAnnotations(drafts: unknown) {
  if (drafts === undefined) return;
  if (!Array.isArray(drafts)) throw new Error('invalid-unsubmitted-annotations');
  const ids = new Set<string>();
  for (const item of drafts) {
    if (!object(item) || typeof item.documentId !== 'string' || typeof item.annotationId !== 'string' ||
        typeof item.reply !== 'string' || (item.edit !== null && typeof item.edit !== 'string') ||
        ids.has(item.annotationId) || (item.anchor !== undefined && (!validTextAnchor(item.anchor) || item.edit !== null)))
      throw new Error('invalid-unsubmitted-annotations');
    ids.add(item.annotationId);
  }
}

// A saved view may outlive its file. Check the shape here, then let session
// recovery present missing targets explicitly instead of choosing substitutes.
function validateTabSession(tabs: unknown) {
  if (tabs == null) return;
  if (!object(tabs) || !object(tabs.left)) throw new Error('invalid-tab-session');
  for (const group of [tabs.left, tabs.right]) {
    if (group === undefined) continue;
    if (!object(group) || !Array.isArray(group.tabs) || !Number.isSafeInteger(group.current) ||
        Number(group.current) < -1 || Number(group.current) >= group.tabs.length ||
        group.tabs.some(item => !object(item) || typeof item.id !== 'string' || !item.id ||
          (item.zoom !== undefined && !validZoom(item.zoom))))
      throw new Error('invalid-tab-session');
  }
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 2);
    let rejected = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ['documents','metadata','backups','resources']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, name === 'documents' || name === 'resources' ? { keyPath:'id' } : undefined);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      rejected = true;
      reject(new Error('database-blocked'));
    };
    request.onsuccess = () => {
      if (rejected) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

export class ReaderStorage {
  private db?: IDBDatabase;
  private releasePageProtection?: () => void;
  private closed = false;
  private loading?: Promise<ReaderSnapshot>;
  private revision = 0;
  private documents = new Map<string, ReaderDocument>();
  private resources = new Map<string, DraftResource>();
  private structuralRows = new Map<string,string>();
  private associationRows = new Map<string,string>();
  private databaseName: string;
  private legacyKey: string;
  private pending: Promise<void> = Promise.resolve();
  private retainedBackupDirty = true;
  private retainedBackupRevision = 0;
  private retainedBackupCache?: RetainedBackupSources;
  private retainedBackupSignature = '';
  private retainedBackupKnown?: BackupSourcesProjection;
  private cleanupPlan?: { token: string; signature: string; fingerprint: string };
  private scheduled?: {
    snapshot: ReaderSnapshot;
    identities: ReaderDocument[];
    waiters: { resolve: () => void; reject: (error: unknown) => void }[];
    timer: ReturnType<typeof setTimeout>;
  };

  constructor(options: { databaseName?: string; legacyKey?: string } = {}) {
    if (options.databaseName && !options.databaseName.startsWith('malo-library-test-')) throw new Error('invalid-library-test-database');
    this.databaseName = options.databaseName ?? READER_DATABASE;
    this.legacyKey = options.legacyKey ?? LEGACY_STORAGE_KEY;
  }
  close() {
    this.closed = true;
    this.db?.close();
    this.releasePageProtection?.();
    this.releasePageProtection = undefined;
  }

  load(): Promise<ReaderSnapshot> {
    return (this.loading ??= this.loadOnce());
  }

  private async loadOnce(): Promise<ReaderSnapshot> {
    const release = await protectResourceCleanupPage(this.databaseName);
    if (this.closed) { release(); throw new Error('storage-closed'); }
    this.releasePageProtection = release;
    try { return await this.loadDatabaseOnce(); }
    catch (error) { this.db?.close(); release(); this.releasePageProtection = undefined; throw error; }
  }

  private async loadDatabaseOnce(): Promise<ReaderSnapshot> {
    this.db = await openDatabase(this.databaseName);
    const db = this.db;
    const snapshot = await new Promise<ReaderSnapshot>((resolve, reject) => {
      // Migration, backup and its marker commit together. Concurrent windows
      // serialize here, so only one imports the legacy snapshot.
      const stores = ['documents', 'metadata', 'backups', 'resources'];
      const tx = db.transaction(stores, 'readwrite');
      let result: ReaderSnapshot;
      let failure: unknown;
      let backupWritten = false;
      const metadata = tx.objectStore('metadata');
      const request = metadata.get('state');
      request.onsuccess = () => {
        try {
          if (request.result !== undefined) {
            const state = request.result as Metadata;
            if (
              ![2,3,4,5].includes(state.schemaVersion) ||
              !Number.isSafeInteger(state.revision) ||
              state.revision < 1
            )
              throw new Error('unsupported-library-version');
            const documents = tx.objectStore('documents').getAll();
            documents.onsuccess = () => {
              try {
                const rows = new Map<string, ReaderDocument>(
                  documents.result.map((doc: ReaderDocument) => [doc.id, doc]),
                );
                if (
                  !Array.isArray(state.documentOrder) ||
                  new Set(state.documentOrder).size !== rows.size ||
                  state.documentOrder.length !== rows.size ||
                  state.documentOrder.some((id) => !rows.has(id))
                )
                  throw new Error('invalid-document-order');
                result = validateSnapshot({
                  ...state,
                  imported: state.documentOrder.map((id) => rows.get(id)),
                });
                if (state.schemaVersion < 5 && requiresLibraryV5(result.imported)) throw new Error('plain-history-version-required');
                if (state.schemaVersion === 2) {
                  if (result.imported.some(doc => doc.structured || doc.formatSource || doc.portableSource || doc.pendingSave || doc.plainHistory)) throw new Error('unsupported-legacy-structured-library');
                  // The prior snapshot and new marker commit under one lock. A
                  // failed migration leaves every old document and marker intact.
                  tx.objectStore('backups').put({ snapshot:result, metadata:state, createdAt:Date.now() }, 'pre-structured-schema-3');
                  backupWritten = true;
                  metadata.put({ ...state, schemaVersion:3 }, 'state');
                }
                this.revision = state.revision;
              } catch (error) {
                failure = error;
                tx.abort();
              }
            };
          } else {
            // A missing marker can mean a damaged library. Never upsert a stale
            // legacy snapshot over surviving drafts, resources or backups.
            // Read only the first key in each store, under the migration lock.
            let remaining = stores.length;
            for (const name of stores) {
              const probe = tx.objectStore(name).openKeyCursor();
              probe.onsuccess = () => {
                try {
                  if (probe.result) throw new Error('missing-library-state');
                  if (--remaining) return;
                  const raw = localStorage.getItem(this.legacyKey);
                  result = validateSnapshot(raw === null ? {} : JSON.parse(raw));
                  if (result.imported.some(doc => doc.structured || doc.formatSource || doc.portableSource || doc.pendingSave || doc.plainHistory)) throw new Error('unsupported-legacy-structured-library');
                  const { imported, ...rest } = result;
                  for (const doc of imported) tx.objectStore('documents').add(doc);
                  metadata.add({ ...rest, schemaVersion: 3, revision: 1, documentOrder: imported.map(doc => doc.id) }, 'state');
                  if (raw !== null) {
                    tx.objectStore('backups').add({raw,createdAt:Date.now()},'legacy-v1');
                    backupWritten = true;
                  }
                  this.revision = 1;
                } catch (error) {
                  failure = error;
                  tx.abort();
                }
              };
            }
          }
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => { if (backupWritten) this.invalidateRetainedBackupSources(); resolve(result!); };
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error('load-aborted'));
      tx.onerror = () => {
        /* onabort reports the transaction failure */
      };
    });
    const resourceTx = db.transaction('resources','readonly');
    const rows = await new Promise<DraftResource[]>((resolve,reject) => {
      let result: DraftResource[] = []; const request = resourceTx.objectStore('resources').getAll();
      request.onsuccess = () => { result = request.result; };
      resourceTx.oncomplete = () => resolve(result); resourceTx.onabort = () => reject(resourceTx.error);
    });
    if (rows.reduce((sum,resource) => sum+resource.bytes.size,0) > LIBRARY_RESOURCE_MAX_BYTES) throw new Error('library-resource-budget');
    for (const resource of rows) await checkedDraftResource(resource, LIBRARY_RESOURCE_MAX_BYTES);
    this.resources = new Map(rows.map(resource => [resource.id,resource]));
    validateLibraryResources(snapshot.imported, this.references(snapshot));
    await validateLibraryRecognitionVersions(snapshot.imported);
    this.documents = new Map(snapshot.imported.map((doc) => [doc.id, doc]));
    this.structuralRows = new Map(snapshot.imported.filter(doc => doc.structured).map(doc => [doc.id,JSON.stringify(doc)]));
    this.associationRows = new Map(snapshot.imported.filter(doc => doc.association).map(doc => [doc.id,JSON.stringify(doc.association)]));
    return snapshot;
  }

  async backupBeforeWorkspaceMigration(snapshot: ReaderSnapshot) {
    const captured = structuredClone(snapshot);
    return this.enqueueCleanup(() => new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction('backups', 'readwrite'), store = tx.objectStore('backups');
      let written = false;
      const read = store.get('pre-workspace-2.4.3');
      read.onsuccess = () => { if (!read.result) { store.put({ snapshot: captured, createdAt: Date.now() }, 'pre-workspace-2.4.3'); written = true; } };
      tx.oncomplete = () => { if (written) this.invalidateRetainedBackupSources(); resolve(); }; tx.onabort = () => reject(tx.error);
    }));
  }

  private invalidateRetainedBackupSources() { this.retainedBackupDirty = true; this.retainedBackupRevision++; }

  /** Backup-only writes use their own cache revision, not the library CAS marker.
   * Other windows require explicit refresh; this adds no schema or notification. */
  readRetainedBackupSources(options: { refresh?: boolean } = {}): Promise<RetainedBackupSources> {
    const refresh = options.refresh === true;
    return this.enqueueCleanup(async () => {
      if (!refresh && !this.retainedBackupDirty && this.retainedBackupCache) return this.retainedBackupCache;
      let manifest: BackupSourcesProjection['manifest'], diagnostics: string[] = [];
      try {
        const projection = await this.readBackupSourceProjection();
        this.retainedBackupKnown = projection; manifest = projection.manifest;
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'unknown-error';
        diagnostics = ['retained-backup-read-failed:' + detail.slice(0, 180)];
        manifest = incompleteBackupSources(this.databaseName, this.retainedBackupKnown?.manifest);
      }
      const signature = JSON.stringify([manifest, diagnostics]);
      if (signature !== this.retainedBackupSignature) this.retainedBackupRevision++;
      if (this.retainedBackupCache && signature === this.retainedBackupSignature && this.retainedBackupCache.revision === this.retainedBackupRevision) {
        this.retainedBackupDirty = false; return this.retainedBackupCache;
      }
      this.retainedBackupSignature = signature;
      this.retainedBackupCache = freezeRetainedBackupSources(manifest, this.retainedBackupRevision, diagnostics);
      this.retainedBackupDirty = false; return this.retainedBackupCache;
    });
  }

  private readBackupSourceProjection(): Promise<BackupSourcesProjection> {
    return new Promise((resolve, reject) => {
      const builder = new LibraryBackupSourceProjection(this.databaseName, this.retainedBackupKnown?.identities);
      const tx = this.db!.transaction('backups', 'readonly'), request = tx.objectStore('backups').openCursor();
      let result: BackupSourcesProjection | undefined, failure: unknown;
      request.onsuccess = () => {
        try {
          const cursor = request.result;
          if (cursor) { builder.add(cursor.key, cursor.value, validateSnapshot); cursor.continue(); }
          else result = builder.finish();
        } catch (error) { failure = error; tx.abort(); }
      };
      tx.oncomplete = () => { if (result) resolve(result); else reject(new Error('retained-backup-read-incomplete')); };
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('retained-backup-read-aborted'));
      tx.onerror = () => {};
    });
  }

  save(snapshot: ReaderSnapshot): Promise<void> {
    // An explicit save (including native closure) is a barrier: older delayed
    // autosaves must be queued before it, never allowed to overwrite it later.
    this.flushScheduled();
    return this.enqueue(snapshot);
  }

  saveWithResources(snapshot: ReaderSnapshot, resources: DraftResource[], signal?: AbortSignal): Promise<void> {
    this.flushScheduled();
    return this.enqueue(snapshot, resources, signal);
  }
  barrier(snapshot: ReaderSnapshot) { return this.save(snapshot); }

  /** A derived note may publish only while all captured library inputs remain current. */
  saveIfCurrent(snapshot: ReaderSnapshot, current: () => boolean): Promise<void> {
    this.flushScheduled();
    return this.enqueue(snapshot, [], undefined, snapshot.imported, current);
  }

  /** Resource intake shares the same current-input fence and atomic library transaction. */
  saveWithResourcesIfCurrent(snapshot: ReaderSnapshot, resources: DraftResource[], current: () => boolean, signal?: AbortSignal): Promise<void> {
    this.flushScheduled();
    return this.enqueue(snapshot, resources, signal, snapshot.imported, current);
  }

  /** Metadata-only CAS: an export preference must never replay an older body. */
  rememberSuccessfulOutput(parameters: ExportParameters, current: () => boolean): Promise<ExportParameters | undefined> {
    const safe=reusableExportParameters(parameters);
    if(!safe)return Promise.reject(new Error('invalid-successful-output-parameters'));
    return this.enqueueCleanup(async()=>{
      if(!current())return undefined;
      const revision=this.revision+1;
      if(!Number.isSafeInteger(revision))throw new Error('invalid-library-revision');
      await new Promise<void>((resolve,reject)=>{
        const tx=this.db!.transaction('metadata','readwrite'),store=tx.objectStore('metadata'),request=store.get('state');let failure:unknown;
        const abort=(error:unknown)=>{failure=error;try{tx.abort();}catch{/* Already settled. */}};
        request.onsuccess=()=>{
          if(!current()){abort(new Error('output-preferences-stale'));return;}
          if(request.result?.revision!==this.revision||![3,4,5].includes(request.result?.schemaVersion)){abort(new Error('library-changed-in-another-window'));return;}
          const write=store.put({...request.result,lastSuccessfulOutput:safe,revision},'state');
          write.onsuccess=()=>{if(!current())abort(new Error('output-preferences-stale'));};
        };
        tx.oncomplete=()=>resolve();tx.onabort=()=>reject(failure??tx.error??new Error('save-aborted'));tx.onerror=()=>{};
      });
      this.revision=revision;
      return safe;
    });
  }
  async checkOriginalIntakeCapacity(bytes:number) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 32*1024*1024) throw new Error('library-original-budget');
    await this.load(); await this.pending;
    if ([...this.resources.values()].reduce((sum,resource)=>sum+resource.bytes.size,bytes)>LIBRARY_RESOURCE_MAX_BYTES) throw new Error('library-resource-budget');
  }
  async resourcesFor(snapshot: ReaderSnapshot): Promise<DraftResource[]> {
    await this.load(); await this.pending;
    const resources = this.references(snapshot); validateLibraryResources(snapshot.imported,resources); return resources;
  }
  private references(snapshot: ReaderSnapshot, byId = this.resources) {
    return libraryResourceIds(snapshot.imported).map(id => {
      const resource = byId.get(id); if (!resource) throw new Error('missing-draft-resource'); return resource;
    });
  }

  protectResources(ids: string[]): () => void {
    return protectLibraryResources(this.databaseName, ids);
  }

  previewResourceCleanup(): Promise<ResourceCleanupPlan> {
    return this.enqueueCleanup(async () => {
      const inspected = await this.resourceCleanupTransaction('readonly', state => {
        const leases = resourceLeases(this.databaseName);
        const value = inspectResourceCleanup(state, leases.counts.keys(), leases.revision, validateSnapshot);
        if (value.revision !== this.revision) throw new Error('library-changed-in-another-window');
        return value;
      });
      const { fingerprint, ...summary } = inspected;
      const plan: ResourceCleanupPlan = { ...summary, token: crypto.randomUUID() };
      this.cleanupPlan = { token: plan.token, signature: JSON.stringify(plan), fingerprint };
      return plan;
    });
  }

  cleanupResources(plan: ResourceCleanupPlan): Promise<{ removedCount: number; removedBytes: number }> {
    // Capture the confirmed list before waiting behind autosaves. Callers may
    // keep a preview open while editing; changes never expand this list.
    const captured = structuredClone(plan);
    return this.enqueueCleanup(async () => {
      const issued = this.cleanupPlan;
      if (!issued || captured.token !== issued.token || JSON.stringify(captured) !== issued.signature) throw new Error('resource-cleanup-plan-stale');
      const result = await withResourceCleanupCoordination(this.databaseName, () => this.resourceCleanupTransaction('readwrite', (state, tx) => {
        const leases = resourceLeases(this.databaseName);
        let current;
        try { current = inspectResourceCleanup(state, leases.counts.keys(), leases.revision, validateSnapshot); }
        catch { throw new Error('resource-cleanup-plan-stale'); }
        if (current.revision !== this.revision || current.revision !== captured.revision || current.fingerprint !== issued.fingerprint) throw new Error('resource-cleanup-plan-stale');
        if (!captured.resources.length) return { removedCount: 0, removedBytes: 0, revision: current.revision, resources: state.resources };
        const revision = current.revision + 1;
        if (!Number.isSafeInteger(revision)) throw new Error('resource-cleanup-unsafe-state');
        for (const resource of captured.resources) tx.objectStore('resources').delete(resource.id);
        tx.objectStore('metadata').put({ ...(state.metadata as Metadata), revision }, 'state');
        const removed = new Set(captured.resources.map(resource => resource.id));
        return { removedCount: captured.resources.length, removedBytes: captured.reclaimableBytes, revision, resources: state.resources.filter(resource => !removed.has(resource.id)) };
      }));
      // Only an oncomplete outcome may update this window's resource cache/CAS.
      this.revision = result.revision;
      this.resources = new Map(result.resources.map(resource => [resource.id, resource]));
      this.cleanupPlan = undefined;
      return { removedCount: result.removedCount, removedBytes: result.removedBytes };
    });
  }

  private enqueueCleanup<T>(work: () => Promise<T>): Promise<T> {
    this.flushScheduled();
    const operation = this.pending.then(async () => { await this.load(); return work(); });
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }

  private resourceCleanupTransaction<T>(mode: IDBTransactionMode, inspect: (state: ResourceCleanupState, tx: IDBTransaction) => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(['documents', 'metadata', 'resources', 'backups'], mode);
      const leases = resourceLeases(this.databaseName);
      let failure: unknown, result: T;
      const active = { transaction: tx, invalidate: () => { failure = new Error('resource-cleanup-plan-stale'); } };
      if (mode === 'readwrite') leases.active.add(active);
      const state: ResourceCleanupState = { metadata: undefined, documents: [], resources: [], backups: [], backupKeys: [] };
      let remaining = 5;
      const received = () => {
        if (--remaining) return;
        try { result = inspect(state, tx); }
        catch (error) { failure ??= error; try { tx.abort(); } catch { /* A lease may already have aborted it. */ } }
      };
      const metadata = tx.objectStore('metadata').get('state');
      const documents = tx.objectStore('documents').getAll();
      const resources = tx.objectStore('resources').getAll();
      const backups = tx.objectStore('backups').getAll();
      const backupKeys = tx.objectStore('backups').getAllKeys();
      metadata.onsuccess = () => { state.metadata = metadata.result; received(); };
      documents.onsuccess = () => { state.documents = documents.result; received(); };
      resources.onsuccess = () => { state.resources = resources.result; received(); };
      backups.onsuccess = () => { state.backups = backups.result; received(); };
      backupKeys.onsuccess = () => { state.backupKeys = backupKeys.result; received(); };
      tx.oncomplete = () => { leases.active.delete(active); resolve(result); };
      tx.onabort = () => { leases.active.delete(active); reject(failure ?? tx.error ?? new Error('resource-cleanup-aborted')); };
      tx.onerror = () => {};
    });
  }

  schedule(snapshot: ReaderSnapshot): Promise<void> {
    // Even a subsequently failed save may own an unsaved resource reference.
    // Any new write intent invalidates older cleanup approvals in this page.
    invalidateResourceCleanupPlans(this.databaseName);
    const captured = { ...snapshot, imported: snapshot.imported.map(captureDocumentAssociation) };
    return new Promise((resolve, reject) => {
      if (this.scheduled) {
        this.scheduled.snapshot = captured;
        this.scheduled.identities = snapshot.imported;
        this.scheduled.waiters.push({ resolve, reject });
      } else {
        this.scheduled = {
          snapshot: captured,
          identities: snapshot.imported,
          waiters: [{ resolve, reject }],
          timer: setTimeout(() => this.flushScheduled(), 120),
        };
      }
    });
  }

  private flushScheduled() {
    const batch = this.scheduled;
    if (!batch) return;
    this.scheduled = undefined;
    clearTimeout(batch.timer);
    void this.enqueue(batch.snapshot, [], undefined, batch.identities).then(
      () => batch.waiters.forEach((waiter) => waiter.resolve()),
      (error) => batch.waiters.forEach((waiter) => waiter.reject(error)),
    );
  }

  private enqueue(snapshot: ReaderSnapshot, resources: DraftResource[] = [], signal?: AbortSignal, identities = snapshot.imported, current?: () => boolean): Promise<void> {
    // Serialize writes within this window; a revision check protects other windows.
    // Capture only structural payloads, whose nested editor data must not change
    // while hashing. Ordinary immutable text rows retain incremental writes.
    invalidateResourceCleanupPlans(this.databaseName);
    const captured = { ...snapshot, imported:snapshot.imported.map(doc => doc.structured || doc.plainHistory ? structuredClone(doc) : captureDocumentAssociation(doc)) };
    const received = resources.map(resource => ({ ...resource }));
    const operation = this.pending.then(() => this.write(captured, identities, received, signal, current));
    this.pending = operation.catch(() => {});
    return operation;
  }

  private async write(snapshot: ReaderSnapshot, identities: ReaderDocument[], supplied: DraftResource[], signal?: AbortSignal, current?: () => boolean) {
    signal?.throwIfAborted();
    if (!this.db || !this.loading) throw new Error('storage-not-loaded');
    await this.loading;
    if (current && !current()) throw new Error('library-input-changed');
    validateSnapshot(snapshot);
    const resources = new Map(this.resources);
    if (supplied.length > 1000 || new Set(supplied.map(resource => resource.id)).size !== supplied.length) throw new Error('duplicate-draft-resource');
    for (const resource of supplied) {
      const old = resources.get(resource.id);
      if (old && (old.byteVersion !== resource.byteVersion || old.bytes.size !== resource.bytes.size || old.role !== resource.role || old.mediaType !== resource.mediaType)) throw new Error('immutable-library-resource-conflict');
      resources.set(resource.id, resource);
    }
    if (resources.size > 1000 || [...resources.values()].reduce((sum,resource) => sum+resource.bytes.size,0) > LIBRARY_RESOURCE_MAX_BYTES) throw new Error('library-resource-budget');
    validateLibraryResources(snapshot.imported, this.references(snapshot,resources));
    if (snapshot.imported.some(doc => doc.structured || doc.formatSource || doc.plainHistory)) validateCompleteLibraryBackupCapacity(snapshot,this.references(snapshot,resources));
    // Reject extra incoming assets; retained historical assets are deliberately
    // not deleted because undo and recovery may still own them.
    const referenced = new Set(this.references(snapshot,resources).map(resource => resource.id));
    if (supplied.some(resource => !referenced.has(resource.id))) throw new Error('unreferenced-draft-resource');
    for (const resource of supplied) resources.set(resource.id, await checkedDraftResource(resource,LIBRARY_RESOURCE_MAX_BYTES));
    await validateLibraryRecognitionVersions(snapshot.imported);
    signal?.throwIfAborted();
    const { imported, ...rest } = snapshot;
    const next = new Map(identities.map((doc) => [doc.id, doc]));
    const structuralRows = new Map(imported.filter(doc => doc.structured).map(doc => [doc.id,JSON.stringify(doc)]));
    const associationRows = new Map(imported.filter(doc => doc.association).map(doc => [doc.id,JSON.stringify(doc.association)]));
    const revision = this.revision + 1;
    let upgraded = false;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(['documents', 'metadata','resources', 'backups'], 'readwrite');
      let failure: unknown;
      const cancelled = () => {
        failure = signal?.reason ?? new DOMException('Library save cancelled', 'AbortError');
        try { tx.abort(); } catch { /* The completed transaction is durable. */ }
      };
      signal?.addEventListener('abort', cancelled, { once: true });
      const metadata = tx.objectStore('metadata');
      const request = metadata.get('state');
      request.onsuccess = () => {
        try {
          signal?.throwIfAborted();
          if (current && !current()) throw new Error('library-input-changed');
          if (
            request.result?.revision !== this.revision ||
            ![3, 4, 5].includes(request.result?.schemaVersion)
          )
            throw new Error('library-changed-in-another-window');
          const state = request.result as Metadata;
          const schemaVersion = Math.max(state.schemaVersion, requiredLibrarySchema(imported));
          const store = tx.objectStore('documents');
          const write = () => {
          if (current && !current()) throw new Error('library-input-changed');
          for (const id of this.documents.keys())
            if (!next.has(id)) store.delete(id);
          for (const doc of imported)
            if (this.documents.get(doc.id) !== next.get(doc.id) || structuralRows.get(doc.id) !== this.structuralRows.get(doc.id) || associationRows.get(doc.id) !== this.associationRows.get(doc.id)) store.put(doc);
          for (const resource of supplied) if (!this.resources.has(resource.id)) tx.objectStore('resources').put(resources.get(resource.id));
          const written = metadata.put(
            {
              ...rest,
              // Older queued UI snapshots cannot roll back confirmed output
              // preferences. Only rememberSuccessfulOutput changes this field.
              ...(state.lastSuccessfulOutput ? { lastSuccessfulOutput: state.lastSuccessfulOutput } : {}),
              schemaVersion,
              revision,
              documentOrder: imported.map((doc) => doc.id),
            },
            'state',
          );
          if (current) written.onsuccess = () => {
            try { if (!current()) throw new Error('library-input-changed'); }
            catch (error) { failure = error; try { tx.abort(); } catch { /* A committed transaction is already durable. */ } }
          };
          };
          if (state.schemaVersion < schemaVersion) {
            // Read the actual durable preimage under this same CAS write lock.
            // Do not use mutable caller objects or publish a marker early.
            const previous = store.getAll();
            previous.onsuccess = () => {
              try {
                const rows = new Map(previous.result.map((doc: ReaderDocument) => [doc.id, doc]));
                const snapshot = validateSnapshot({ ...state, imported: state.documentOrder.map(id => rows.get(id)) });
                tx.objectStore('backups').put({ snapshot, metadata: state, createdAt: Date.now() }, schemaVersion === 5 ? 'pre-plain-history-schema-5' : 'pre-resource-schema-4');
                upgraded = true;
                write();
              } catch (error) { failure = error; try { tx.abort(); } catch { /* The transaction already aborted. */ } }
            };
          } else write();
        } catch (error) {
          failure = error;
          try { tx.abort(); } catch { /* The transaction already aborted. */ }
        }
      };
      tx.oncomplete = () => { signal?.removeEventListener('abort', cancelled); resolve(); };
      tx.onabort = () => {
        signal?.removeEventListener('abort', cancelled);
        reject(failure ?? tx.error ?? new Error('save-aborted'));
      };
      tx.onerror = () => {};
    });
    this.revision = revision;
    this.documents = next;
    this.resources = resources;
    this.structuralRows = structuralRows;
    this.associationRows = associationRows;
    if (upgraded) this.invalidateRetainedBackupSources();
  }
}
