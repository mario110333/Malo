import type { FileMetadata, ReaderDocument } from './documents';
import type { NativeSaveIdentity } from './native-file-contract';
import { DRAFT_HISTORY_LIMIT } from './structured-draft-store';
import { readOnlyDocumentSource } from './document-association';

export type PlainVersionSource = FileMetadata & {
  documentId: string; name: string; filePath?: string; assetRoot?: string; generation?: string; unknown: string[];
};
export type PlainVersion = {
  id: string; retainedAt: number; content: string; source: PlainVersionSource;
};
export type PlainHistoryReceipt = {
  identity: NativeSaveIdentity; submittedDigest: string; beforeDigest: string; sourceKey: string;
};
export type PreparedPlainVersion = PlainVersion & PlainHistoryReceipt;
export type PlainVersionHistory = {
  schema: 1; entries: PlainVersion[]; pending?: PreparedPlainVersion; lastCommit?: PlainHistoryReceipt;
};
export type PlainSaveHistoryEvent = {
  phase: 'prepare' | 'commit' | 'not-committed';
  original: { identity: NativeSaveIdentity; target: ReaderDocument; submittedDigest: string };
  document?: ReaderDocument;
};

/** Rebuild only the original preimage, never substitute the current working text. */
export function interruptedHistoryEvent(doc: ReaderDocument): PlainSaveHistoryEvent['original'] | undefined {
  const pending = doc.plainHistory?.pending;
  if (!pending || pending.identity.ownerId !== doc.id || pending.source.documentId !== doc.id) return;
  const {name,filePath,assetRoot,fileVersion,encoding,lineEnding,fileKind,generation} = pending.source;
  return {identity:pending.identity,submittedDigest:pending.submittedDigest,target:{
    id:doc.id,name,content:pending.content,addedAt:doc.addedAt,origin:'本地导入',sourceKind:filePath?'local':'imported',
    filePath,assetRoot,fileVersion,encoding,lineEnding,fileKind,association:generation?{schema:1,generation}:undefined,
  }};
}
export function recoverPlainWorkingCopy(doc: ReaderDocument, id: string, now: number): ReaderDocument {
  if (!doc.plainHistory?.pending && !doc.pendingSave || doc.structured || doc.formatSource || doc.unloaded || id === doc.id || !id)
    throw new Error('invalid-working-copy');
  const name = doc.name.replace(/(\.(?:md|markdown|txt))?$/i, '（工作稿副本）$1');
  return {id,name,addedAt:now,origin:'本地导入',sourceKind:'imported',content:doc.draft??doc.content,
    folderId:doc.folderId,tags:doc.tags && [...doc.tags],documentDate:doc.documentDate,encoding:doc.encoding,
    fileKind:doc.fileKind,lineEnding:doc.lineEnding,portableSource:readOnlyDocumentSource(doc)};
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function text(value: unknown, maximum = 128): value is string {
  if (typeof value !== 'string' || !value || value.length > maximum) return false;
  for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32 || value.charCodeAt(index) === 127) return false;
  return true;
}
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function fail(reason = 'invalid-plain-history'): never { throw new Error(reason); }
function fields(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).some(key => !names.includes(key))) fail();
}
function validateReceipt(value: Record<string, unknown>) {
  fields(value.identity, ['originalRequestId', 'hostSessionId', 'frontendEpoch', 'ownerId']);
  if (!['originalRequestId', 'hostSessionId', 'frontendEpoch', 'ownerId'].every(key => text(value.identity && Reflect.get(value.identity, key))) ||
      !digest(value.submittedDigest) || !digest(value.beforeDigest) || typeof value.sourceKey !== 'string' || value.sourceKey.length > 150_000) fail();
}
function validateVersion(value: unknown, pending = false): asserts value is PlainVersion | PreparedPlainVersion {
  fields(value, ['id', 'retainedAt', 'content', 'source', ...(pending ? ['identity', 'submittedDigest', 'beforeDigest', 'sourceKey'] : [])]);
  if (!text(value.id) || !Number.isFinite(value.retainedAt) || Number(value.retainedAt) < 0 || typeof value.content !== 'string') fail();
  const source = value.source;
  fields(source, ['documentId', 'name', 'filePath', 'assetRoot', 'fileVersion', 'encoding', 'lineEnding', 'fileKind', 'generation', 'unknown']);
  if (!text(source.documentId, 200) || !text(source.name, 1000) ||
      ['filePath', 'assetRoot', 'fileVersion'].some(key => source[key] !== undefined && !text(source[key], 32767)) ||
      source.generation !== undefined && !text(source.generation) ||
      source.encoding !== undefined && (typeof source.encoding !== 'string' || !['utf-8', 'utf-8-bom', 'utf-16le', 'utf-16be', 'utf-16le-no-bom', 'utf-16be-no-bom', 'gb18030'].includes(source.encoding)) ||
      source.lineEnding !== undefined && (typeof source.lineEnding !== 'string' || !['crlf', 'lf', 'cr', 'mixed', 'none'].includes(source.lineEnding)) ||
      source.fileKind !== undefined && (typeof source.fileKind !== 'string' || !['markdown', 'text'].includes(source.fileKind)) ||
      !Array.isArray(source.unknown) || source.unknown.length > 3 || new Set(source.unknown).size !== source.unknown.length ||
      source.unknown.some(reason => typeof reason !== 'string' || !['source-path-unknown', 'source-version-unknown', 'source-generation-unknown'].includes(reason)) ||
      !source.filePath && !source.unknown.includes('source-path-unknown') ||
      !source.fileVersion && !source.unknown.includes('source-version-unknown') ||
      !source.generation && !source.unknown.includes('source-generation-unknown')) fail();
  if (pending) {
    validateReceipt(value);
    if (value.id !== Reflect.get(value.identity as object, 'originalRequestId') || value.sourceKey !== JSON.stringify(source)) fail();
  }
}
export function validatePlainVersionHistory(doc: ReaderDocument) {
  const value: unknown = doc.plainHistory;
  if (value === undefined) return;
  fields(value, ['schema', 'entries', 'pending', 'lastCommit']);
  if (doc.structured || doc.formatSource || value.schema !== 1 || !Array.isArray(value.entries) || value.entries.length > DRAFT_HISTORY_LIMIT) fail();
  const ids = new Set<string>();
  for (const entry of value.entries) { validateVersion(entry); if (ids.has(entry.id)) fail(); ids.add(entry.id); }
  if (value.pending !== undefined) { validateVersion(value.pending, true); if (ids.has(value.pending.id)) fail(); }
  if (value.lastCommit !== undefined) {
    fields(value.lastCommit, ['identity', 'submittedDigest', 'beforeDigest', 'sourceKey']); validateReceipt(value.lastCommit);
  }
}
// A detached document can have only a read-only image locator. Resolve it
// independently of a later Save As destination or a separate draft's root.
function portableVersionSource(doc: ReaderDocument) {
  if (doc.portableSource) return readOnlyDocumentSource({ ...doc, filePath: undefined, draft: undefined });
}
function versionSource(doc: ReaderDocument): PlainVersionSource {
  const { filePath, fileVersion, encoding, lineEnding, fileKind } = doc;
  const assetRoot = filePath ? doc.assetRoot : portableVersionSource(doc)?.assetRoot ?? doc.assetRoot;
  const generation = doc.association?.generation;
  return { documentId: doc.id, name: doc.name,
    ...(filePath ? { filePath } : {}), ...(assetRoot ? { assetRoot } : {}), ...(fileVersion ? { fileVersion } : {}),
    ...(encoding ? { encoding } : {}), ...(lineEnding ? { lineEnding } : {}), ...(fileKind ? { fileKind } : {}), ...(generation ? { generation } : {}),
    unknown: [...(!filePath ? ['source-path-unknown'] : []), ...(!fileVersion ? ['source-version-unknown'] : []), ...(!generation ? ['source-generation-unknown'] : [])] };
}
const sameRequest = (left: NativeSaveIdentity, right: NativeSaveIdentity) =>
  ['originalRequestId', 'hostSessionId', 'frontendEpoch', 'ownerId'].every(key => left[key as keyof NativeSaveIdentity] === right[key as keyof NativeSaveIdentity]);
const sameReceipt = (left: PlainHistoryReceipt, right: PlainHistoryReceipt) => sameRequest(left.identity, right.identity) &&
  left.submittedDigest === right.submittedDigest && left.beforeDigest === right.beforeDigest && left.sourceKey === right.sourceKey;
const sameContext = (left: PlainVersionSource, right: PlainVersionSource) =>
  ['filePath', 'assetRoot', 'encoding', 'lineEnding', 'fileKind'].every(key => left[key as keyof PlainVersionSource] === right[key as keyof PlainVersionSource]);
async function contentDigest(content: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Called inside the existing save/receipt exclusive operation, never an autosave observer. */
export async function applyPlainSaveHistoryEvent(doc: ReaderDocument, event: PlainSaveHistoryEvent, now = Date.now()): Promise<ReaderDocument> {
  validatePlainVersionHistory(doc);
  const { target, identity, submittedDigest } = event.original;
  if (doc.id !== target.id || target.structured || target.formatSource || target.unloaded || !Number.isFinite(now) || now < 0) fail('plain-history-target-changed');
  // The first saved file establishes a baseline; examples and untitled drafts have no prior formal version.
  if (target.origin !== '本地导入' || target.sourceKind === 'built-in' || target.sourceKind === 'untitled') return doc;
  const source = versionSource(target), beforeDigest = await contentDigest(target.content);
  const receipt: PlainHistoryReceipt = { identity: structuredClone(identity), submittedDigest, beforeDigest, sourceKey: JSON.stringify(source) };
  validateReceipt(receipt as unknown as Record<string, unknown>);
  const history = doc.plainHistory ?? { schema: 1, entries: [] }, pending = history.pending;
  if (history.lastCommit && sameRequest(history.lastCommit.identity, identity)) {
    if (!sameReceipt(history.lastCommit, receipt)) fail('plain-history-request-conflict');
    if (event.phase === 'not-committed') fail('plain-history-commit-conflict');
    return doc;
  }
  if (event.phase === 'prepare') {
    if (pending) { if (sameReceipt(pending, receipt)) return doc; fail('plain-history-save-pending'); }
    if (doc.content !== target.content || JSON.stringify(versionSource(doc)) !== receipt.sourceKey) fail('plain-history-target-changed');
    const next: ReaderDocument = { ...doc, plainHistory: { ...history, pending: {
      ...receipt, id: identity.originalRequestId, retainedAt: now, content: target.content, source,
    } } };
    validatePlainVersionHistory(next); return next;
  }
  if (!pending) { if (event.phase === 'not-committed') return doc; fail('plain-history-preimage-missing'); }
  if (!sameReceipt(pending, receipt)) fail('plain-history-request-conflict');
  const unresolved = doc.pendingSave;
  if (unresolved && unresolved.requestId === identity.originalRequestId && unresolved.hostSessionId === identity.hostSessionId &&
      unresolved.frontendEpoch === identity.frontendEpoch && unresolved.ownerId === identity.ownerId && unresolved.submittedDigest === submittedDigest) {
    const {pendingSave: _resolved,...resolved} = doc;
    doc = resolved;
  }
  const { pending: _pending, ...retained } = history;
  if (event.phase === 'not-committed') return { ...doc, plainHistory: retained };
  if (event.phase !== 'commit' || !event.document || event.document.id !== doc.id || doc.content !== event.document.content ||
      doc.filePath !== event.document.filePath || doc.fileVersion !== event.document.fileVersion || doc.association?.transfer) fail('plain-history-target-changed');
  const entry: PlainVersion = { id: pending.id, retainedAt: pending.retainedAt, content: pending.content, source: pending.source };
  const changed = entry.content !== doc.content || !sameContext(entry.source, versionSource(doc));
  const entries = changed ? [...retained.entries.filter(previous => previous.content !== entry.content || !sameContext(previous.source, entry.source)), entry].slice(-DRAFT_HISTORY_LIMIT) : retained.entries;
  return { ...doc, plainHistory: { ...retained, entries, lastCommit: receipt } };
}

/** The caller commits source + copy together before publishing; it never changes the active document. */
export function recoverPlainVersionCopy(doc: ReaderDocument, versionId: string, id: string, now: number): { source: ReaderDocument; copy: ReaderDocument } {
  validatePlainVersionHistory(doc);
  const pending = doc.plainHistory?.pending, isPending = !!pending && versionId === `pending:${pending.id}`;
  const version = isPending ? pending : doc.plainHistory?.entries.find(entry => entry.id === versionId);
  if (!version || !text(id, 200) || id === doc.id || !Number.isFinite(now) || now < 0) fail('plain-history-version-missing');
  const suffix = isPending ? '（未确认保存前副本）' : '（恢复副本）';
  const name = /\.(md|markdown|txt)$/i.test(version.source.name) ? version.source.name.replace(/(\.(?:md|markdown|txt))$/i, suffix + '$1') : version.source.name + suffix;
  const { encoding, lineEnding, fileKind, assetRoot, filePath, fileVersion } = version.source;
  const portable = !filePath && assetRoot ? portableVersionSource(doc) : undefined;
  const retainedSource = portable && portable.assetRoot === assetRoot
    ? portable
    : { schema: 1 as const, documentId: version.source.documentId, ...(filePath ? {filePath} : {}),
        ...(assetRoot ? {assetRoot} : {}), ...(fileVersion ? {fileVersion} : {}) };
  const copy: ReaderDocument = { id, name, content: version.content, origin: '本地导入', sourceKind: 'imported', addedAt: now,
    ...(encoding ? { encoding } : {}), ...(lineEnding ? { lineEnding } : {}), ...(fileKind ? { fileKind } : {}), ...(assetRoot ? { assetRoot } : {}),
    ...(filePath ? { importedPath: filePath } : {}), folderId: doc.folderId, tags: doc.tags && [...doc.tags],
    portableSource: { ...retainedSource } };
  // Only the original receipt may commit or discard its prepared preimage.
  return { source: doc, copy };
}
