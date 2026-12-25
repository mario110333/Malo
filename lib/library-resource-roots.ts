import type { ReaderDocument } from './documents';
import { draftSnapshots } from './structured-draft-store';
export function libraryResourceIds(documents: readonly ReaderDocument[]) {
  return [...new Set(documents.flatMap(doc => [
    ...draftSnapshots(doc.structured).flatMap(snapshot => snapshot.resourceIds),
    ...(doc.formatSource ? [doc.formatSource.source.resourceId, ...doc.formatSource.resources.map(resource => resource.resourceId)] : []),
  ]))];
}
export function requiresLibraryV4(documents: readonly ReaderDocument[]) {
  return documents.some(doc => !!doc.formatSource || !!doc.structured?.history?.length || !!doc.portableSource || !!doc.pendingSave || !!doc.plainHistory);
}
export function requiresLibraryV5(documents: readonly ReaderDocument[]) { return documents.some(doc => doc.plainHistory !== undefined); }
export function requiredLibrarySchema(documents: readonly ReaderDocument[]): 3 | 4 | 5 {
  return requiresLibraryV5(documents) ? 5 : requiresLibraryV4(documents) ? 4 : 3;
}
