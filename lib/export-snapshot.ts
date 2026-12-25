import type { Annotation } from './annotations';
import type { ReaderDocument } from './documents';
import type { Mark } from './reader-storage';

export type ExportParameters = {
  kind: 'html' | 'pdf' | 'markdown' | 'excerpts' | 'docx' | 'epub';
  paper: 'A4' | 'A5' | 'Letter';
  margin: number;
  landscape: boolean;
  pageNumbers: boolean;
  headerFooter: boolean;
  annotationIds?: string[];
  excerptScope?: true;
  fontSize?: number;
  /** Per-task text only. A new invocation must not inherit a previous destination or footer. */
  fileStem?: string;
  footerText?: string;
  structuredTables?: 'html';
  /** Isolated source-page PDF probe; never an ordinary saved preference. */
  pdfLayout?: 'source-pages';
};

export type ExportContext = {
  taskId: string;
  documentId: string;
  side: 'single' | 'left' | 'right';
  scope: { kind: 'document' } | { kind: 'chapter'; ordinal: number; title: string; level: number }
    | { kind: 'selection'; length: number; definitions?: number } | {kind:'annotations';count:number};
  sourceContent: string;
  sourceLines?: number[];
  containsUnsavedChanges?: boolean;
  sourcePath?: string;
  sourceByteVersion?: string;
  resourceContext?: string;
};

/** Reading position is not an output revision; format bytes/resources are. */
export function exportFormatSourceIdentity(doc: ReaderDocument): string | undefined {
  const source = 'formatSource' in doc ? doc.formatSource : undefined;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const { position: _position, ...identity } = source as Record<string, unknown>;
  return JSON.stringify(identity);
}

export function exportResourceContext(doc: ReaderDocument): string {
  return JSON.stringify({ assetRoot: doc.assetRoot, generation: doc.association?.generation,
    draftSource: doc.draft !== undefined ? doc.association?.draftSource : undefined,
    portableSource: !doc.filePath ? doc.portableSource : undefined,
    formatSource: exportFormatSourceIdentity(doc),
    ...(doc.structured ? { sourceLinks: doc.sourceLinks } : {}) });
}

/** A source fingerprint for one export scene; view-only state is excluded. */
export function exportSourceContent(doc: ReaderDocument): string {
  return doc.structured ? JSON.stringify(doc.structured) : doc.draft ?? doc.content;
}

export type ExportSnapshotInput = {
  doc: ReaderDocument;
  annotations: Annotation[];
  marks: Mark[];
  context: ExportContext;
  parameters: ExportParameters & { ignoreMissing: boolean };
  language: string;
};

export type ExportSnapshotResourceKind = 'image' | 'font' | 'license' | 'diagram';
export type ExportSnapshotResource = Readonly<{
  kind: ExportSnapshotResourceKind;
  source: string;
} & ({
  status: 'captured';
  byteLength: number;
  byteVersion: string;
  mediaType: string;
  bytes: Blob;
} | {
  status: 'missing';
  byteLength: 0;
  byteVersion: null;
  mediaType: null;
})>;

export type ExportSnapshot = Readonly<{
  key: string;
  input: ExportSnapshotInput;
  resources: readonly ExportSnapshotResource[];
  content: string;
  byteVersion: string;
  byteLength: number;
}>;

export type ExportSnapshotLimits = {
  maxResourceBytes?: number;
  maxResources?: number;
};

const CONTRACT_VERSION = 'malo-export-snapshot-v1';
const MAX_RESOURCE_BYTES = 32 * 1024 * 1024;
const MAX_RESOURCES = 1024;
const MAX_CONTENT_CHARACTERS = 48 * 1024 * 1024;
const RESOURCE_KINDS: readonly ExportSnapshotResourceKind[] = ['image', 'font', 'license', 'diagram'];

function fail(code: string): never { throw new Error(code); }
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function boolean(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail('invalid-export-boolean');
  return value;
}
function limit(value: number | undefined, maximum: number): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) fail('invalid-export-limit');
  return value;
}
function normalizeParameters(parameters: ExportSnapshotInput['parameters']): ExportSnapshotInput['parameters'] {
  if (!record(parameters)) fail('invalid-export-parameters');
  const kind = parameters.kind === undefined ? 'html' : parameters.kind;
  const paper = parameters.paper === undefined ? 'A4' : parameters.paper;
  const sourcePages = parameters.pdfLayout === 'source-pages';
  const margin = parameters.margin === undefined ? sourcePages ? 0 : 18 : parameters.margin;
  if (!['html', 'pdf', 'markdown', 'excerpts', 'docx', 'epub'].includes(kind)) fail('invalid-export-kind');
  if (parameters.pdfLayout !== undefined && !sourcePages || sourcePages && (kind !== 'pdf' || margin !== 0 || parameters.landscape !== false || parameters.pageNumbers !== false || parameters.headerFooter !== false)) fail('invalid-export-pdf-layout');
  if (parameters.fontSize !== undefined && (typeof parameters.fontSize !== 'number' || !Number.isFinite(parameters.fontSize) || parameters.fontSize < 8 || parameters.fontSize > 24)) fail('invalid-export-font-size');
  if (parameters.structuredTables !== undefined && parameters.structuredTables !== 'html') fail('invalid-export-table-mode');
  for (const key of ['fileStem', 'footerText'] as const) {
    const value=parameters[key];
    if (value !== undefined && (typeof value !== 'string' || value.length > (key === 'fileStem' ? 200 : 64) ||
        /[\r\n]/.test(value) || value.includes('\0') || key === 'fileStem' && /[<>:"/\\|?*]/.test(value))) fail('invalid-export-label');
  }
  if (paper !== 'A4' && paper !== 'A5' && paper !== 'Letter') fail('invalid-export-paper');
  if (typeof margin !== 'number' || !Number.isFinite(margin)) fail('invalid-export-margin');
  const annotationIds = parameters.annotationIds;
  if (annotationIds !== undefined && (!Array.isArray(annotationIds) ||
      annotationIds.some(id => typeof id !== 'string' || !id) || new Set(annotationIds).size !== annotationIds.length)) fail('invalid-export-annotation-selection');
  return {
    kind, paper, margin: sourcePages ? 0 : Math.min(40, Math.max(5, margin)),
    landscape: boolean(parameters.landscape, false),
    pageNumbers: boolean(parameters.pageNumbers, true),
    headerFooter: boolean(parameters.headerFooter, false),
    ignoreMissing: boolean(parameters.ignoreMissing, false),
    ...(parameters.excerptScope === true ? { excerptScope: true as const } : {}),
    ...(parameters.fileStem === undefined ? {} : { fileStem: parameters.fileStem }),
    ...(parameters.footerText === undefined ? {} : { footerText: parameters.footerText }),
    ...(annotationIds === undefined ? {} : { annotationIds: [...annotationIds] }),
    ...(parameters.fontSize === undefined ? {} : { fontSize: parameters.fontSize }),
    ...(parameters.structuredTables === undefined ? {} : { structuredTables: parameters.structuredTables }),
    ...(sourcePages ? { pdfLayout: 'source-pages' as const } : {}),
  };
}

/** Reuse layout preferences, never a previous selection or consent to format changes. */
export function reusableExportParameters(value: unknown): ExportParameters | undefined {
  if (!record(value) || value.kind === 'excerpts' || value.excerptScope === true || value.pdfLayout !== undefined) return undefined;
  try {
    const normalized = normalizeParameters({ ...value, annotationIds: undefined, structuredTables: undefined, ignoreMissing: false } as ExportSnapshotInput['parameters']);
    return { kind: normalized.kind, paper: normalized.paper, margin: normalized.margin,
      landscape: normalized.landscape, pageNumbers: normalized.pageNumbers, headerFooter: normalized.headerFooter,
      ...(normalized.fontSize === undefined ? {} : { fontSize: normalized.fontSize }) };
  } catch { return undefined; }
}

// Input types are plain persisted data. Reject values JSON would silently lose
// rather than give two different semantic inputs the same canonical identity.
function freezeInput<T>(value: T, ancestors = new Set<object>()): T {
  if (typeof value === 'number' && !Number.isFinite(value)) fail('invalid-export-number');
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') fail('invalid-export-value');
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.has(value)) fail('cyclic-export-input');
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) fail('invalid-export-object');
  ancestors.add(value);
  for (const item of Object.values(value)) freezeInput(item, ancestors);
  ancestors.delete(value);
  return Object.freeze(value);
}

function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${Array.from(value, item => item === undefined ? 'null' : canonicalJSON(item)).join(',')}]`;
  if (record(value)) {
    return `{${Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonicalJSON(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function sameExportBytes(item:ExportSnapshotResource,bytes:Blob) {
  return item.status==='captured' && item.mediaType===bytes.type && item.byteLength===bytes.size &&
    item.byteVersion===await digest(await bytes.arrayBuffer());
}
function resourceKey(kind: ExportSnapshotResourceKind, source: string): string {
  return JSON.stringify([kind, source]);
}
function validateResource(kind: ExportSnapshotResourceKind, source: string): void {
  if (!RESOURCE_KINDS.includes(kind)) fail('invalid-export-resource-kind');
  if (typeof source !== 'string' || !source) fail('invalid-export-resource-source');
}

/** One explicitly requested export; no library scans, listeners or object URLs. */
export class ExportSnapshotBuilder {
  readonly #input: ExportSnapshotInput;
  readonly #maxResourceBytes: number;
  readonly #maxResources: number;
  readonly #resources = new Map<string, ExportSnapshotResource>();
  readonly #pending = new Map<string, { source: string; count: number }>();
  #resourceBytes = 0;
  #state: 'open' | 'sealing' | 'sealed' | 'disposed' = 'open';
  #tail: Promise<void> = Promise.resolve();
  #captureFailure: unknown;
  #sealContent?: string;
  #sealPromise?: Promise<ExportSnapshot>;

  constructor(input: ExportSnapshotInput, limits: ExportSnapshotLimits = {}) {
    this.#maxResourceBytes = limit(limits.maxResourceBytes, MAX_RESOURCE_BYTES);
    this.#maxResources = limit(limits.maxResources, MAX_RESOURCES);
    if (!record(input) || !record(input.doc) || !record(input.context) ||
        !Array.isArray(input.annotations) || !Array.isArray(input.marks)) fail('invalid-export-input');
    if (typeof input.doc.id !== 'string' || !input.doc.id || input.doc.id !== input.context.documentId) fail('export-document-mismatch');
    const parameters = normalizeParameters(input.parameters);
    let annotations = input.annotations.filter(item => item.documentId === input.doc.id);
    let marks = input.marks.filter(item => item.documentId === input.doc.id);
    if (parameters.kind === 'excerpts' && parameters.annotationIds !== undefined) {
      const ids = parameters.annotationIds;
      const selected = ids.map(id => annotations.filter(item => item.id === id));
      if (!ids.length || selected.some(items => items.length !== 1)) fail('export-annotation-selection-unavailable');
      annotations = selected.map(items => items[0]);
      marks = [];
    }
    // Clone just the requested document and its associations, synchronously
    // before the first resource read or any caller-owned object can change.
    const captured = structuredClone({
      ...input,
      parameters, annotations, marks,
    });
    const context = captured.context;
    if (typeof captured.doc.content !== 'string' ||
        (captured.doc.draft !== undefined && typeof captured.doc.draft !== 'string') ||
        typeof context.taskId !== 'string' || !context.taskId ||
        !['single', 'left', 'right'].includes(context.side) ||
        typeof context.sourceContent !== 'string' ||
        typeof captured.language !== 'string' || !captured.language ||
        (context.sourcePath !== undefined && typeof context.sourcePath !== 'string') ||
        (context.sourceByteVersion !== undefined && typeof context.sourceByteVersion !== 'string')) fail('invalid-export-context');
    const scope = context.scope;
    if (!record(scope) || !['document', 'chapter', 'selection', 'annotations'].includes(scope.kind)) fail('invalid-export-scope');
    if (scope.kind === 'selection' && (!captured.doc.content.trim() || scope.length !== captured.doc.content.length ||
        captured.doc.draft !== undefined || captured.doc.structured || captured.doc.formatSource ||
        parameters.kind === 'excerpts' || parameters.annotationIds !== undefined || marks.length || annotations.length))
      fail('invalid-export-scope');
    if (scope.kind==='annotations' && (!Number.isSafeInteger(scope.count) || scope.count<1 || scope.count>200 ||
        !captured.doc.content.trim() || captured.doc.content!==context.sourceContent || captured.doc.draft!==undefined ||
        captured.doc.structured || captured.doc.formatSource || captured.doc.filePath || captured.doc.assetRoot ||
        parameters.kind==='excerpts' || parameters.annotationIds!==undefined || annotations.length || marks.length))
      fail('invalid-export-scope');
    if (scope.kind === 'chapter' && (!Number.isSafeInteger(scope.ordinal) || scope.ordinal < 0 ||
        typeof scope.title !== 'string' || !Number.isSafeInteger(scope.level) || scope.level < 1 || scope.level > 6)) fail('invalid-export-scope');
    this.#input = freezeInput(captured);
  }

  get input(): ExportSnapshotInput { return this.#input; }

  #assertOpen(): void {
    if (this.#state !== 'open') fail(this.#state === 'disposed' ? 'export-snapshot-disposed' : 'export-snapshot-sealed');
  }
  #assertAlive(): void {
    if (this.#state === 'disposed') fail('export-snapshot-disposed');
  }
  #resourceFailure(code: string): never {
    const error = new Error(code);
    this.#captureFailure ??= error;
    throw error;
  }
  #checkCapacity(key: string): void {
    if (this.#resources.has(key) || this.#pending.has(key)) return;
    const reserved = Array.from(this.#pending.keys()).filter(item => !this.#resources.has(item)).length;
    if (this.#resources.size + reserved >= this.#maxResources) this.#resourceFailure('export-resource-count-limit');
  }
  #sourceResources(source: string): ExportSnapshotResource[] {
    return Array.from(this.#resources.values()).filter(resource => resource.source === source);
  }

  async captureResource(kind: ExportSnapshotResourceKind, source: string, bytes: Blob): Promise<void> {
    this.#assertOpen();
    validateResource(kind, source);
    if (!(bytes instanceof Blob)) fail('invalid-export-resource-bytes');
    const key = resourceKey(kind, source);
    if (this.#sourceResources(source).some(resource => resource.status === 'missing')) this.#resourceFailure('export-resource-conflict');
    this.#checkCapacity(key);
    const pending = this.#pending.get(key);
    this.#pending.set(key, { source, count: (pending?.count ?? 0) + 1 });
    const operation = this.#tail.then(async () => {
      this.#assertAlive();
      const previous = this.#resources.get(key);
      const available = this.#maxResourceBytes - this.#resourceBytes + (previous?.byteLength ?? 0);
      if (bytes.size > available) fail('export-resource-byte-limit');
      const buffer = await bytes.arrayBuffer();
      this.#assertAlive();
      if (!(buffer instanceof ArrayBuffer)) fail('invalid-export-resource-bytes');
      if (buffer.byteLength > available) fail('export-resource-byte-limit');
      // Blob copies these bytes. Neither the caller's Blob subclass nor its
      // returned ArrayBuffer is retained as the immutable published resource.
      const capturedBytes = new Blob([buffer], { type: bytes.type });
      const byteVersion = await digest(await capturedBytes.arrayBuffer());
      this.#assertAlive();
      if (this.#sourceResources(source).some(resource => resource.status !== 'captured' ||
          resource.byteVersion !== byteVersion || resource.byteLength !== capturedBytes.size ||
          resource.mediaType !== capturedBytes.type)) fail('export-resource-conflict');
      if (previous) return;
      this.#resources.set(key, Object.freeze({
        kind, source, status: 'captured', byteLength: capturedBytes.size,
        byteVersion, mediaType: capturedBytes.type, bytes: capturedBytes,
      }));
      this.#resourceBytes += capturedBytes.size;
    });
    this.#tail = operation.then(() => { this.#releasePending(key); }, error => {
      this.#releasePending(key);
      if (this.#state !== 'disposed') this.#captureFailure ??= error instanceof Error ? error : new Error('export-resource-capture-failed');
    });
    return operation;
  }

  #releasePending(key: string): void {
    const pending = this.#pending.get(key);
    if (pending && pending.count > 1) pending.count--;
    else this.#pending.delete(key);
  }

  captureMissing(kind: ExportSnapshotResourceKind, source: string): void {
    this.#assertOpen();
    validateResource(kind, source);
    if (this.#sourceResources(source).some(resource => resource.status === 'captured') ||
        Array.from(this.#pending.values()).some(resource => resource.source === source)) this.#resourceFailure('export-resource-conflict');
    const key = resourceKey(kind, source);
    if (this.#resources.has(key)) return;
    this.#checkCapacity(key);
    this.#resources.set(key, Object.freeze({ kind, source, status: 'missing', byteLength: 0, byteVersion: null, mediaType: null }));
  }

  async seal(content: string): Promise<ExportSnapshot> {
    this.#assertAlive();
    if (this.#sealPromise) {
      if (content !== this.#sealContent) fail('export-snapshot-content-conflict');
      return this.#sealPromise;
    }
    if (typeof content !== 'string') fail('invalid-export-content');
    if (content.length > MAX_CONTENT_CHARACTERS) fail('export-content-limit');
    this.#state = 'sealing';
    this.#sealContent = content;
    this.#sealPromise = (async () => {
      await this.#tail;
      this.#assertAlive();
      if (this.#captureFailure !== undefined) throw this.#captureFailure;
      const payload = new TextEncoder().encode(content);
      const byteVersion = await digest(payload.buffer);
      this.#assertAlive();
      const resources = Object.freeze(Array.from(this.#resources.values()).sort((a, b) =>
        a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
      const identity = canonicalJSON({
        contract: CONTRACT_VERSION,
        input: this.#input,
        payload: { byteVersion, byteLength: payload.byteLength },
        resources: resources.map(({ kind, source, status, byteLength, byteVersion, mediaType }) =>
          ({ kind, source, status, byteLength, byteVersion, mediaType })),
      });
      const key = await digest(new TextEncoder().encode(identity).buffer);
      this.#assertAlive();
      this.#state = 'sealed';
      return Object.freeze({ key, input: this.#input, resources, content, byteVersion, byteLength: payload.byteLength });
    })();
    return this.#sealPromise;
  }

  dispose(): void {
    this.#state = 'disposed';
    // Published snapshots own their frozen resource array; clearing this
    // builder cannot alter their resources. In-flight reads check disposal.
    this.#resources.clear();
    this.#pending.clear();
    this.#resourceBytes = 0;
  }
}
