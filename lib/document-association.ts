import type { OpenDocument, ReaderDocument } from './documents';

export type DocumentSourceContext = {
  id: string;
  generation: string;
  filePath?: string;
  assetRoot?: string;
  unknown: string[];
};
export type DocumentAssociation = {
  schema: 1;
  generation: string;
  draftSource?: DocumentSourceContext;
  transfer?: { id: string; fromGeneration: string; toGeneration: string; paths: string[]; unknown: string[] };
};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(value) && !hasControl(value);
function hasControl(value: string) { for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32 || value.charCodeAt(index) === 127) return true; return false; }
const path = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 32767 && !hasControl(value);
function fields(value: Record<string, unknown>, names: string[]) { return Object.keys(value).every(key => names.includes(key)); }
function reasons(value: unknown): value is string[] { return Array.isArray(value) && value.length <= 16 && value.every(id) && new Set(value).size === value.length; }
function fail(): never { throw new Error('invalid-document-association'); }

/** Optional on legacy rows. No generation or prior source is inferred from text. */
export function validateDocumentAssociation(doc: Pick<ReaderDocument, 'association' | 'draft' | 'structured'>): void {
  const value: unknown = doc.association;
  if (value === undefined) return;
  if (doc.structured || !object(value) || !fields(value, ['schema', 'generation', 'draftSource', 'transfer']) || value.schema !== 1 || !id(value.generation)) fail();
  if (value.draftSource !== undefined) {
    const source = value.draftSource;
    if (doc.draft === undefined || !object(source) || !fields(source, ['id', 'generation', 'filePath', 'assetRoot', 'unknown']) ||
        !id(source.id) || !id(source.generation) || !reasons(source.unknown) ||
        source.filePath !== undefined && !path(source.filePath) || source.assetRoot !== undefined && !path(source.assetRoot)) fail();
    if (source.filePath === undefined && !(source.unknown as string[]).includes('source-path-unknown')) fail();
  }
  if (value.transfer !== undefined) {
    const transfer = value.transfer;
    if (!object(transfer) || !fields(transfer, ['id', 'fromGeneration', 'toGeneration', 'paths', 'unknown']) || !id(transfer.id) ||
        !id(transfer.fromGeneration) || transfer.toGeneration !== value.generation || transfer.fromGeneration === transfer.toGeneration ||
        !reasons(transfer.unknown) || !Array.isArray(transfer.paths) || transfer.paths.length > 128 || !transfer.paths.every(path) ||
        new Set(transfer.paths.map(value => value.replaceAll('\\', '/').toLowerCase())).size !== transfer.paths.length) fail();
  }
}
export function associationGeneration(doc: ReaderDocument): string | undefined { return doc.association?.generation; }
export function sameAssociation(left: ReaderDocument, right: ReaderDocument): boolean {
  return left.id === right.id && associationGeneration(left) === associationGeneration(right) && left.filePath === right.filePath && left.fileVersion === right.fileVersion;
}
export function captureDocumentAssociation(doc: ReaderDocument): ReaderDocument {
  return doc.association ? { ...doc, association: structuredClone(doc.association) } : doc;
}
export function ensureDocumentAssociation(doc: ReaderDocument, generation: string): ReaderDocument {
  if (doc.association) { validateDocumentAssociation(doc); return doc; }
  const next = { ...doc, association: { schema: 1 as const, generation } };
  validateDocumentAssociation(next); return next;
}
export function documentAssetRoot(doc: ReaderDocument): string | undefined {
  const source = (doc.draft !== undefined && doc.association?.draftSource) || (!doc.filePath && doc.portableSource) || doc;
  if (source.assetRoot) return source.assetRoot;
  // Older records can carry the document's absolute path without a separate image root.
  const file = source.filePath;
  if (!file || !/^(?:[a-z]:[/\\]|[/\\]{2}[^/\\])/i.test(file)) return undefined;
  return file.slice(0, Math.max(file.lastIndexOf('/'),file.lastIndexOf('\\')) + 1);
}
/** A locator for reading assets is never a writable document association. */
export function readOnlyDocumentSource(doc: ReaderDocument): NonNullable<ReaderDocument['portableSource']> {
  const draft = doc.draft !== undefined ? doc.association?.draftSource : undefined;
  if (!draft && !doc.filePath && doc.portableSource) return { ...doc.portableSource, assetRoot: documentAssetRoot(doc) };
  const filePath = draft ? draft.filePath : doc.filePath;
  const assetRoot = documentAssetRoot(doc);
  return { schema: 1, documentId: doc.id, ...(filePath ? {filePath} : {}), ...(assetRoot ? {assetRoot} : {}),
    ...(!draft && doc.fileVersion ? {fileVersion:doc.fileVersion} : {}) };
}
export function documentContextDraft(doc: ReaderDocument): boolean {
  const source = doc.association?.draftSource;
  return doc.draft !== undefined && !!source && (source.assetRoot !== doc.assetRoot || source.filePath !== doc.filePath);
}
export function withDocumentDraft(doc: ReaderDocument, value: string): ReaderDocument {
  const draft = value === doc.content && !documentContextDraft(doc) ? undefined : value;
  if (draft !== undefined || !doc.association?.draftSource) return { ...doc, draft };
  const { draftSource: _source, ...association } = doc.association;
  return { ...doc, draft: undefined, association };
}
export function withoutDocumentDraft(doc: ReaderDocument): ReaderDocument {
  if (!doc.association) return { ...doc, draft: undefined };
  const { draftSource: _source, ...association } = doc.association;
  return { ...doc, draft: undefined, association };
}

/** Form S1 only. A distinct generation is required even for A -> B -> A. */
export function prepareDocumentRelink(doc: ReaderDocument, linked: OpenDocument, generation: string, operationId: string, contextId: string): ReaderDocument {
  validateDocumentAssociation(doc);
  if (!doc.association || doc.association.transfer || !linked.filePath || generation === doc.association.generation) throw new Error('document-association-busy');
  const carry = doc.draft !== undefined || !doc.unloaded && (doc.content !== linked.content || doc.assetRoot !== linked.assetRoot);
  const source = carry ? doc.association.draftSource ?? {
    id: contextId, generation: doc.association.generation, filePath: doc.filePath, assetRoot: doc.assetRoot,
    unknown: doc.filePath ? [] : ['source-path-unknown'],
  } : undefined;
  const paths = [...new Map([doc.filePath, linked.filePath].filter((value): value is string => !!value)
    .map(value => [value.replaceAll('\\', '/').toLowerCase(), value])).values()];
  const next: ReaderDocument = { ...doc, ...linked, unloaded: false, missing: false, sourceKind: 'local',
    draft: carry ? doc.draft ?? doc.content : undefined,
    association: { schema: 1, generation, draftSource: source,
      transfer: { id: operationId, fromGeneration: doc.association.generation, toGeneration: generation, paths, unknown: doc.filePath ? [] : ['source-path-unknown'] } } };
  validateDocumentAssociation(next); return next;
}
/** Only after the corresponding S1 handoff is confirmed; never clear by path. */
export function prepareDocumentSave(doc: ReaderDocument, saved: OpenDocument, generation: string, operationId: string, contextId: string): ReaderDocument {
  const next = prepareDocumentRelink(doc, saved, generation, operationId, contextId);
  return (doc.draft ?? doc.content) === saved.content ? withoutDocumentDraft(next) : next;
}
/** Only after the corresponding S1 handoff is confirmed; never clear by path. */
export function finishDocumentAssociation(doc: ReaderDocument, operationId: string, generation: string): ReaderDocument {
  if (doc.association?.generation !== generation || doc.association.transfer?.id !== operationId) throw new Error('document-association-stale');
  const { transfer: _transfer, ...association } = doc.association;
  return { ...doc, association };
}
/** External archives preserve semantic sources, not an executable local debt. */
export function archivedDocumentAssociation(doc: ReaderDocument): ReaderDocument {
  if (!doc.association?.transfer) return doc;
  const { transfer: _transfer, ...association } = doc.association;
  return { ...doc, association };
}
