import type { ReaderSnapshot } from './reader-storage';
import type { ReaderDocument } from './documents';
import type { SourceVersion } from './document-intelligence';
import { readLibraryBackupRoots, retainedSnapshotFields as snapshotFields, validateRetainedLibrarySnapshot as retainedSnapshot } from './library-backup-roots';
import {
  libraryRecognitionVersions,
  validateLibraryResources,
  LIBRARY_ORIGINAL_MAX_BYTES,
  LIBRARY_RESOURCE_MAX_BYTES,
} from './library-structured';
import {
  draftSnapshots,
  validateDraftResource,
  type DraftResource,
} from './structured-draft-store';
import { libraryResourceIds } from './library-resource-roots';

export type ResourceCleanupPlan = {
  revision: number;
  resources: { id: string; byteVersion: string; byteLength: number }[];
  reclaimableBytes: number;
  protectedBytes: number;
  totalBytes: number;
  token: string;
};
export type ResourceCleanupState = {
  metadata: unknown;
  documents: ReaderDocument[];
  resources: DraftResource[];
  backups: unknown[];
  backupKeys: IDBValidKey[];
};
type ValidateSnapshot = (value: unknown) => ReaderSnapshot;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function fields(value: unknown, allowed: readonly string[]) {
  if (
    !object(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new Error('resource-cleanup-unsafe-state');
}

// This inspection is synchronous so confirmation can run inside the same IDB
// transaction that deletes candidates and advances the library CAS marker.
export function inspectResourceCleanup(
  state: ResourceCleanupState,
  protectedIds: Iterable<string>,
  leaseRevision: number,
  validate: ValidateSnapshot,
) {
  const metadata = state.metadata;
  fields(metadata, snapshotFields);
  if (
    !object(metadata) ||
    ![3, 4, 5].includes(Number(metadata.schemaVersion)) ||
    !Number.isSafeInteger(metadata.revision) ||
    Number(metadata.revision) < 1 ||
    !Array.isArray(metadata.documentOrder)
  )
    throw new Error('resource-cleanup-unsafe-state');
  const rows = new Map(state.documents.map((doc) => [doc.id, doc]));
  if (
    rows.size !== state.documents.length ||
    metadata.documentOrder.length !== rows.size ||
    new Set(metadata.documentOrder).size !== rows.size ||
    metadata.documentOrder.some((id) => typeof id !== 'string' || !rows.has(id))
  )
    throw new Error('invalid-document-order');
  const resources = new Map<string, DraftResource>();
  let totalBytes = 0;
  for (const resource of state.resources) {
    validateDraftResource(resource, LIBRARY_RESOURCE_MAX_BYTES);
    if (resources.has(resource.id)) throw new Error('duplicate-draft-resource');
    if (
      resource.role === 'original' &&
      resource.bytes.size > LIBRARY_ORIGINAL_MAX_BYTES
    )
      throw new Error('library-original-budget');
    resources.set(resource.id, resource);
    totalBytes += resource.bytes.size;
  }
  if (resources.size > 1000 || totalBytes > LIBRARY_RESOURCE_MAX_BYTES)
    throw new Error('library-resource-budget');
  const retained = new Set(protectedIds);
  function retain(snapshot: ReaderSnapshot) {
    const ids = libraryResourceIds(snapshot.imported);
    const needed = ids.map((id) => {
      const resource = resources.get(id);
      if (!resource) throw new Error('missing-draft-resource');
      retained.add(id);
      return resource;
    });
    validateLibraryResources(snapshot.imported, needed);
    for (const doc of snapshot.imported) {
      if (!doc.structured) continue;
      const snapshots = draftSnapshots(doc.structured);
      fields(doc.structured, [
        'schema',
        'id',
        'materialId',
        'revision',
        'saved',
        'working',
        'savedAt',
        'updatedAt',
        'history',
      ]);
      for (const draft of snapshots)
        if (draft) {
          fields(draft, ['content', 'sources', 'resourceIds']);
          for (const source of draft.sources) retained.add(source.resourceId);
        }
      const sources = snapshots.flatMap((draft) => draft?.sources ?? []);
      function retainSource(source: SourceVersion) {
        const matches = sources.filter(
          (item) =>
            item.sourceId === source.sourceId &&
            item.byteVersion === source.byteVersion &&
            item.byteLength === source.byteLength,
        );
        if (!matches.length) throw new Error('recognition-source-not-retained');
        for (const match of matches) {
          const resource = resources.get(match.resourceId);
          if (
            !resource ||
            resource.role !== 'original' ||
            resource.byteVersion !== source.byteVersion ||
            resource.bytes.size !== source.byteLength
          )
            throw new Error('draft-original-mismatch');
          retained.add(match.resourceId);
        }
      }
      if (doc.recognition) {
        retainSource(doc.recognition.spec.source);
        for (const page of doc.recognition.accepted) retainSource(page.source);
        for (const version of libraryRecognitionVersions(doc.recognition)) {
          retainSource(version.task.spec.source);
          for (const page of version.candidates) retainSource(page.source);
        }
      }
    }
  }
  retain(
    retainedSnapshot(
      {
        ...metadata,
        imported: metadata.documentOrder.map((id) => rows.get(id as string)),
      },
      validate,
    ),
  );
  if (state.backups.length !== state.backupKeys.length)
    throw new Error('resource-cleanup-unsafe-backup');
  for (let index = 0; index < state.backups.length; index++) {
    try {
      for (const root of readLibraryBackupRoots(state.backupKeys[index], state.backups[index], validate)) retain(root.snapshot);
    } catch {
      // Missing bytes and unknown/damaged backups both forbid any deletion.
      throw new Error('resource-cleanup-unsafe-backup');
    }
  }
  const candidates = state.resources
    .filter((resource) => !retained.has(resource.id))
    .map((resource) => ({
      id: resource.id,
      byteVersion: resource.byteVersion,
      byteLength: resource.bytes.size,
    }));
  const reclaimableBytes = candidates.reduce(
    (sum, resource) => sum + resource.byteLength,
    0,
  );
  const descriptors = state.resources.map((resource) => ({
    id: resource.id,
    role: resource.role,
    mediaType: resource.mediaType,
    byteVersion: resource.byteVersion,
    byteLength: resource.bytes.size,
  }));
  // Keep the complete source/reference/backup evidence private. A changed
  // backup or source map invalidates the plan even if its candidate IDs match.
  const fingerprint = JSON.stringify([
    metadata,
    state.documents,
    descriptors,
    state.backupKeys,
    state.backups,
    leaseRevision,
  ]);
  return {
    revision: Number(metadata.revision),
    resources: candidates,
    reclaimableBytes,
    protectedBytes: totalBytes - reclaimableBytes,
    totalBytes,
    fingerprint,
  };
}

type ActiveCleanup = { transaction: IDBTransaction; invalidate: () => void };
type ResourceLeases = {
  counts: Map<string, number>;
  revision: number;
  active: Set<ActiveCleanup>;
};
const leasesByDatabase = new Map<string, ResourceLeases>();
export function resourceLeases(databaseName: string): ResourceLeases {
  let leases = leasesByDatabase.get(databaseName);
  if (!leases) {
    leases = { counts: new Map(), revision: 0, active: new Set() };
    leasesByDatabase.set(databaseName, leases);
  }
  return leases;
}
export function invalidateResourceCleanupPlans(databaseName: string) {
  const leases = resourceLeases(databaseName);
  leases.revision++;
  for (const active of leases.active) {
    try {
      active.transaction.abort();
      active.invalidate();
    } catch {
      /* The transaction may already have committed. */
    }
  }
}
export function protectLibraryResources(
  databaseName: string,
  ids: string[],
): () => void {
  if (
    !Array.isArray(ids) ||
    ids.some((id) => typeof id !== 'string' || !id || id.length > 200)
  )
    throw new Error('invalid-draft-id');
  const unique = [...new Set(ids)],
    leases = resourceLeases(databaseName);
  function changed() {
    if (!unique.length) return;
    invalidateResourceCleanupPlans(databaseName);
  }
  unique.forEach((id) =>
    leases.counts.set(id, (leases.counts.get(id) ?? 0) + 1),
  );
  changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const id of unique) {
      const count = leases.counts.get(id) ?? 0;
      if (count > 1) leases.counts.set(id, count - 1);
      else leases.counts.delete(id);
    }
    changed();
  };
}
