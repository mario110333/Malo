import type { ReaderSnapshot } from './reader-storage';
import { LIBRARY_BACKUP_MAX_BYTES } from './library-structured';

export type RetainedSnapshotValidator = (value: unknown) => ReaderSnapshot;
export type LibraryBackupRoot = { branch: 'snapshot' | 'raw'; snapshot: ReaderSnapshot };
export class LibraryBackupRootError extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'LibraryBackupRootError'; }
}
export const retainedSnapshotFields = Object.freeze(['workspace', 'imported', 'activeId', 'positions', 'marks', 'annotations', 'unsubmittedAnnotations', 'tabSession', 'comparison', 'settings', 'panels', 'lastSuccessfulOutput', 'schemaVersion', 'revision', 'documentOrder']);
function fail(reason: string): never { throw new LibraryBackupRootError('library-backup-roots-' + reason); }
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function fields(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('unknown-fields');
}
function storageMetadata(value: Record<string, unknown>, documents: ReaderSnapshot['imported']) {
  if (![2, 3, 4, 5].includes(value.schemaVersion as number) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1 ||
      !Array.isArray(value.documentOrder) || JSON.stringify(value.documentOrder) !== JSON.stringify(documents.map(doc => doc.id))) fail('invalid-metadata');
}

/** Explicit known legacy UI fields may omit imported; stored metadata may not. */
export function validateRetainedLibrarySnapshot(value: unknown, validate: RetainedSnapshotValidator): ReaderSnapshot {
  fields(value, retainedSnapshotFields);
  const stored = ['schemaVersion', 'revision', 'documentOrder'].some(key => key in value);
  if ('imported' in value && !Array.isArray(value.imported) || stored && !Array.isArray(value.imported)) fail('missing-documents');
  const snapshot = validate(value);
  if (stored) storageMetadata(value, snapshot.imported);
  return snapshot;
}

export type LibraryBackupRootBudget = { entries: number; documents: number; bytes: number; maxEntries: number; maxDocuments: number; maxBytes: number };
/** Optional limits can only reduce production budgets, for bounded callers/tests. */
export function createLibraryBackupRootBudget(limits: { maxEntries?: number; maxDocuments?: number; maxBytes?: number } = {}): LibraryBackupRootBudget {
  const limited = (value: number | undefined, maximum: number) => {
    if (value === undefined) return maximum;
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) fail('invalid-budget');
    return value;
  };
  return { entries: 0, documents: 0, bytes: 0, maxEntries: limited(limits.maxEntries, 4096), maxDocuments: limited(limits.maxDocuments, 4096), maxBytes: limited(limits.maxBytes, LIBRARY_BACKUP_MAX_BYTES) };
}
// Same UTF-8 accounting as the 100 MiB external backup budget, without a buffer.
function consumeText(text: string, budget: LibraryBackupRootBudget) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) budget.bytes++;
    else if (code < 0x800) budget.bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { budget.bytes += 4; index++; }
    else budget.bytes += 3;
    if (budget.bytes > budget.maxBytes) fail('byte-budget');
  }
}
function snapshotRoot(value: unknown, validate: RetainedSnapshotValidator, budget?: LibraryBackupRootBudget) {
  if (budget && object(value) && Array.isArray(value.imported) && (budget.documents += value.imported.length) > budget.maxDocuments) fail('document-budget');
  return validateRetainedLibrarySnapshot(value, validate);
}

/** Pure envelope validation. It never reads resources, rewrites a backup, or treats damaged data as empty. */
export function readLibraryBackupRoots(key: unknown, value: unknown, validate: RetainedSnapshotValidator, budget?: LibraryBackupRootBudget): LibraryBackupRoot[] {
  if (budget && ++budget.entries > budget.maxEntries) fail('entry-budget');
  if (typeof key !== 'string') fail('invalid-key');
  if (budget) consumeText(key, budget);
  fields(value, ['snapshot', 'metadata', 'raw', 'createdAt']);
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0 || !('snapshot' in value || 'raw' in value)) fail('invalid-envelope');
  const roots: LibraryBackupRoot[] = [];
  if ('snapshot' in value) {
    if (budget) consumeText(JSON.stringify(value.snapshot) ?? fail('invalid-snapshot'), budget);
    const snapshot = snapshotRoot(value.snapshot, validate, budget);
    if ('metadata' in value) {
      fields(value.metadata, retainedSnapshotFields.filter(key => key !== 'imported'));
      if (budget) consumeText(JSON.stringify(value.metadata), budget);
      storageMetadata(value.metadata, snapshot.imported);
      validateRetainedLibrarySnapshot({ ...value.metadata, imported: snapshot.imported }, validate);
    }
    roots.push({ branch: 'snapshot', snapshot });
  } else if ('metadata' in value) fail('metadata-without-snapshot');
  if ('raw' in value) {
    if (typeof value.raw !== 'string') fail('invalid-raw');
    if (budget) consumeText(value.raw, budget); // Source reads bound before JSON.parse; cleanup retains its existing capacity.
    let parsed: unknown;
    try { parsed = JSON.parse(value.raw); } catch { fail('invalid-raw'); }
    roots.push({ branch: 'raw', snapshot: snapshotRoot(parsed, validate, budget) });
  }
  return roots;
}
