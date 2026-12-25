import { archivedDocumentAssociation } from './document-association';
import { collectOutputSourceManifest, mergeOutputSourceManifests, type OutputSourceManifest } from './output-source-manifest';
import { createLibraryBackupRootBudget, readLibraryBackupRoots, type RetainedSnapshotValidator } from './library-backup-roots';

export type RetainedBackupSources = OutputSourceManifest & { revision: number; diagnostics: string[] };
export type BackupSourcesProjection = { manifest: OutputSourceManifest; identities: ReadonlyMap<string, string> };
// Logical, bounded owner tags only; full tuples are checked before publication.
function tag(value: string) {
  let first = 2166136261, second = 5381;
  for (let index = 0; index < value.length; index++) { const code = value.charCodeAt(index); first = Math.imul(first ^ code, 16777619); second = Math.imul(second, 33) ^ code; }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}
const owner = (tuple: string) => 'backup-source:' + tag(tuple);
const diagnosticTuple = (scope: string) => JSON.stringify([scope, 'diagnostic']);
function fail(reason: string): never { throw new Error('library-backup-sources-' + reason); }

/** One read transaction's bounded metadata builder. No snapshot/body survives finish(). */
export class LibraryBackupSourceProjection {
  private budget = createLibraryBackupRootBudget({ maxDocuments: 4095 });
  private identities = new Map<string, string>();
  private manifests: OutputSourceManifest[] = [];
  constructor(private scope: string, private previous: ReadonlyMap<string, string> = new Map()) {
    const tuple = diagnosticTuple(scope); this.identities.set(owner(tuple), tuple);
  }
  add(key: unknown, value: unknown, validate: RetainedSnapshotValidator) {
    const roots = readLibraryBackupRoots(key, value, validate, this.budget);
    for (const root of roots) for (const doc of root.snapshot.imported) {
      const tuple = JSON.stringify([this.scope, key, root.branch, doc.id]), ownerId = owner(tuple), prior = this.identities.get(ownerId) ?? this.previous.get(ownerId);
      if (prior !== undefined) { if (prior !== tuple) fail('owner-collision'); if (this.identities.has(ownerId)) fail('duplicate-root'); }
      this.identities.set(ownerId, tuple);
      // Validation happened above. Archive semantics apply only to this small
      // projection wrapper, never to the durable record or the live document.
      this.manifests.push(collectOutputSourceManifest([{ ...archivedDocumentAssociation(doc), id: ownerId }]));
    }
  }
  finish(): BackupSourcesProjection {
    const manifest = mergeOutputSourceManifests(this.manifests);
    // Reserve one independent diagnostic owner and one unknown reason so a
    // later failure can retain every previously known path without truncation.
    if (manifest.owners.length > 4095 || manifest.owners.reduce((sum, entry) => sum + entry.unknown.length, 0) > 8191) fail('diagnostic-reserve-budget');
    return { manifest, identities: new Map(this.identities) };
  }
}

export function incompleteBackupSources(scope: string, known: OutputSourceManifest | undefined): OutputSourceManifest {
  return mergeOutputSourceManifests([known ?? { owners: [], complete: true }, {
    owners: [{ ownerId: owner(diagnosticTuple(scope)), paths: [], unknown: ['retained-backup-sources-unverified'] }], complete: false,
  }]);
}
/** Deeply freeze only the small plain projection; there are no resource Blobs. */
export function freezeRetainedBackupSources(manifest: OutputSourceManifest, revision: number, diagnostics: string[]): RetainedBackupSources {
  const value: RetainedBackupSources = { ...manifest, revision, diagnostics: [...diagnostics] };
  for (const entry of value.owners) { entry.paths.forEach(Object.freeze); Object.freeze(entry.paths); Object.freeze(entry.unknown); Object.freeze(entry); }
  Object.freeze(value.owners); Object.freeze(value.diagnostics); return Object.freeze(value);
}
