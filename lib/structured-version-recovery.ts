import type { ReaderDocument } from './documents';
import { validateStructuredDocument } from './library-structured';
import { validateDraftSnapshot } from './structured-draft-store';
import type { StructuredVersion } from './structured-version-diff';

export function canRecoverStructuredVersion(version: StructuredVersion) {
  return version.key === 'saved' || version.key === 'current' || version.key.startsWith('history:');
}
/** A new library material, with no writable file identity or current annotations. */
export function recoverStructuredVersionCopy(doc: ReaderDocument, version: StructuredVersion, id: string, now: number): ReaderDocument {
  if (!doc.structured || !canRecoverStructuredVersion(version) || version.unavailablePages.length || !id || id === doc.id)
    throw new Error('invalid-version-recovery');
  validateDraftSnapshot(version.snapshot, doc.id);
  const snapshot = structuredClone(version.snapshot);
  snapshot.content.materialId = id;
  const copy: ReaderDocument = {
    id,
    name: `${doc.displayName ?? doc.name}（恢复副本）`,
    content: '',
    origin: '本地导入',
    sourceKind: 'imported',
    addedAt: now,
    folderId: doc.folderId,
    tags: doc.tags && [...doc.tags],
    structured: {
      schema: 1, id: `draft:${id}`, materialId: id, revision: 1,
      saved: snapshot, working: null, savedAt: now, updatedAt: now,
    },
    // Retained bytes are authoritative; copied paths need an explicit recheck.
    sourceLinks: doc.sourceLinks?.filter(link => snapshot.sources.some(source =>
      source.sourceId === link.version.sourceId && source.byteVersion === link.version.byteVersion && source.byteLength === link.version.byteLength,
    )).map(link => ({ sourceId: link.sourceId, name: link.name, version: structuredClone(link.version), pageCount: link.pageCount, status: 'unchecked' })),
  };
  validateStructuredDocument(copy);
  return copy;
}
