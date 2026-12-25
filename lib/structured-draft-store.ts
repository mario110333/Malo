import {
  validateSourceVersion, validateStructuredContent,
  type SourceVersion, type StructuredBlock, type StructuredContent,
} from './document-intelligence';

export type DraftSnapshot = {
  content: StructuredContent;
  sources: (SourceVersion & { resourceId: string })[];
  resourceIds: string[];
};
export type DraftRecord = {
  schema: 1; id: string; materialId: string; revision: number;
  saved: DraftSnapshot | null; working: DraftSnapshot | null;
  savedAt: number | null; updatedAt: number;
  history?: DraftHistoryEntry[];
};
export type DraftHistoryEntry = { id: string; revision: number; savedAt: number; snapshot: DraftSnapshot };
export const DRAFT_HISTORY_LIMIT = 8;
export function draftSnapshots(record: DraftRecord | undefined): DraftSnapshot[] {
  return record ? [record.saved, record.working, ...(record.history ?? []).map(entry => entry.snapshot)].filter((snapshot): snapshot is DraftSnapshot => !!snapshot) : [];
}
export function retainedDraftHistory(record: DraftRecord): DraftHistoryEntry[] {
  const history = record.history ?? [];
  if (!record.saved || JSON.stringify(record.saved) === JSON.stringify(record.working) || history.some(entry => JSON.stringify(entry.snapshot) === JSON.stringify(record.saved))) return history;
  return [...history, { id: crypto.randomUUID(), revision: record.revision, savedAt: record.savedAt!, snapshot: structuredClone(record.saved) }].slice(-DRAFT_HISTORY_LIMIT);
}
export type DraftResource = {
  id: string; role: 'original' | 'owned'; mediaType: string;
  byteVersion: string; bytes: Blob;
};
export type PortableDraftArchive = {
  schema: 1 | 2; kind: 'malo-structured-draft-sample'; records: DraftRecord[];
  resources: (Omit<DraftResource, 'bytes'> & { base64: string })[];
};

const MAX_RESOURCES = 1000;
const MAX_DRAFTS = 1000;
// A-stage sample: total unique referencedDraftResources original/owned binary bytes in a
// complete archive. Base64/JSON overhead is additional. This is independent of
// read-only original intake and does not establish Malo's future library limit.
export const STRUCTURED_DRAFT_SAMPLE_ARCHIVE_MAX_BYTES = 32 * 1024 * 1024;
export type StructuredDraftStoreOptions = {
  // Smaller limits support resource-constrained samples; callers cannot raise
  // the sample's complete-backup ceiling. Put, export and restore share it.
  archiveByteBudget?: number;
};
function fail(code: string): never { throw new Error(code); }
export function validDraftBase64(value: string) {
  // Repeated four-character regex groups can overflow the browser regexp
  // stack on normal multi-MiB originals. Scan once with constant stack space.
  if (value.length % 4) return false;
  let end = value.length;
  if (value.charCodeAt(end - 1) === 61) end--;
  if (value.charCodeAt(end - 1) === 61) end--;
  for (let at = 0; at < end; at++) {
    const code = value.charCodeAt(at);
    if (!(code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 43 || code === 47)) return false;
  }
  return true;
}
function identifier(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 200) fail('invalid-draft-id');
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function revision(value: unknown, allowZero = false): asserts value is number {
  if (!Number.isSafeInteger(value) || Number(value) < (allowZero ? 0 : 1)) fail('invalid-draft-revision');
}
function timestamp(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail('invalid-draft-time');
}
export function validateDraftSnapshot(value: unknown, materialId: string): asserts value is DraftSnapshot {
  if (!object(value)) fail('invalid-draft-snapshot');
  validateStructuredContent(value.content);
  if (value.content.materialId !== materialId || !Array.isArray(value.sources) || value.sources.length > MAX_RESOURCES ||
      !Array.isArray(value.resourceIds) || value.resourceIds.length > MAX_RESOURCES) fail('invalid-draft-snapshot');
  const resources = new Set<string>();
  for (const resourceId of value.resourceIds) { identifier(resourceId); if (resources.has(resourceId)) fail('duplicate-draft-resource'); resources.add(resourceId); }
  const sources = new Map<string, SourceVersion>();
  const sourceKey = (source: SourceVersion) => JSON.stringify([source.sourceId, source.byteVersion]);
  for (const source of value.sources) {
    validateSourceVersion(source);
    identifier((source as SourceVersion & { resourceId: string }).resourceId);
    if (sources.has(sourceKey(source)) || !resources.has((source as SourceVersion & { resourceId: string }).resourceId)) fail('invalid-draft-source');
    sources.set(sourceKey(source), source);
  }
  function check(blocks: StructuredBlock[]) {
    for (const block of blocks) {
      for (const location of block.sources) {
        const source = sources.get(sourceKey(location));
        if (!source || source.byteVersion !== location.byteVersion || source.byteLength !== location.byteLength) fail('draft-source-mismatch');
      }
      if (block.kind === 'image' && !resources.has(block.resourceId)) fail('missing-draft-image');
      if (block.kind === 'table') block.cells.forEach(cell => check(cell.blocks));
    }
  }
  check(value.content.blocks);
}
export function validateDraftRecord(value: unknown): asserts value is DraftRecord {
  if (!object(value) || value.schema !== 1) fail('invalid-draft-record');
  identifier(value.id); identifier(value.materialId); revision(value.revision); timestamp(value.updatedAt);
  if (value.saved === null && value.working === null) fail('empty-draft-record');
  if (value.saved !== null) validateDraftSnapshot(value.saved, value.materialId);
  if (value.working !== null) validateDraftSnapshot(value.working, value.materialId);
  if (value.saved === null ? value.savedAt !== null : value.savedAt === null) fail('invalid-draft-saved-state');
  if (value.savedAt !== null) timestamp(value.savedAt);
  if (value.history !== undefined) {
    if (!Array.isArray(value.history) || value.history.length > DRAFT_HISTORY_LIMIT) fail('invalid-draft-history');
    const ids = new Set<string>();
    for (const entry of value.history) {
      if (!object(entry) || Object.keys(entry).some(key => !['id', 'revision', 'savedAt', 'snapshot'].includes(key))) fail('invalid-draft-history');
      identifier(entry.id); revision(entry.revision); timestamp(entry.savedAt);
      if (ids.has(entry.id)) fail('invalid-draft-history');
      ids.add(entry.id); validateDraftSnapshot(entry.snapshot, value.materialId);
    }
  }
}
export function validateDraftResource(value: DraftResource, archiveByteBudget: number) {
  identifier(value.id);
  if (!['original', 'owned'].includes(value.role) || typeof value.mediaType !== 'string' || !value.mediaType || value.mediaType.length > 200 ||
      !(value.bytes instanceof Blob) || !/^[a-f0-9]{64}$/.test(value.byteVersion)) fail('invalid-draft-resource');
  if (value.bytes.size > archiveByteBudget) fail('draft-archive-budget');
}
export async function checkedDraftResource(value: DraftResource, archiveByteBudget: number): Promise<DraftResource> {
  validateDraftResource(value, archiveByteBudget);
  const hash = await hashBytes(value.bytes);
  if (hash !== value.byteVersion) fail('draft-resource-hash-mismatch');
  return { id: value.id, role: value.role, mediaType: value.mediaType, byteVersion: value.byteVersion, bytes: value.bytes };
}
export async function hashBytes(bytes: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer());
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export function referencedDraftResources(records: DraftRecord[]) {
  return [...new Set(records.flatMap(record => draftSnapshots(record).flatMap(snapshot => snapshot.resourceIds)))];
}
export function validateDraftResources(records: DraftRecord[], resources: DraftResource[], archiveByteBudget: number) {
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  if (byId.size !== resources.length) fail('duplicate-draft-resource');
  if (records.length > MAX_DRAFTS || resources.length > MAX_RESOURCES ||
      resources.reduce((sum, resource) => sum + resource.bytes.size, 0) > archiveByteBudget) fail('draft-archive-budget');
  const needed = new Set(referencedDraftResources(records));
  for (const resourceId of needed) if (!byId.has(resourceId)) fail('missing-draft-resource');
  for (const resource of resources) if (!needed.has(resource.id)) fail('unreferenced-draft-resource');
  for (const record of records) for (const snapshot of draftSnapshots(record)) {
    for (const source of snapshot?.sources ?? []) {
      const resource = byId.get(source.resourceId)!;
      if (resource.role !== 'original' || resource.byteVersion !== source.byteVersion || resource.bytes.size !== source.byteLength) fail('draft-original-mismatch');
    }
  }
}
function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { operation.onsuccess = () => resolve(operation.result); operation.onerror = () => reject(operation.error); });
}
function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('draft-transaction-aborted'));
    transaction.onerror = () => {}; // The abort event decides the transaction outcome.
  });
}

// Explicit database name keeps this A-stage slice isolated. Wiring it to Malo's
// library requires a reviewed migration/backup adapter; this module does not open
// or migrate moonreader-library, or authorize reading/writing external files.
export async function openStructuredDraftStore(databaseName: string, options: StructuredDraftStoreOptions = {}) {
  identifier(databaseName);
  if (!databaseName.startsWith('malo-structured-sample-')) fail('draft-store-not-integrated');
  const archiveByteBudget = options.archiveByteBudget === undefined ? STRUCTURED_DRAFT_SAMPLE_ARCHIVE_MAX_BYTES : options.archiveByteBudget;
  if (!Number.isSafeInteger(archiveByteBudget) || archiveByteBudget <= 0 ||
      archiveByteBudget > STRUCTURED_DRAFT_SAMPLE_ARCHIVE_MAX_BYTES) fail('invalid-draft-archive-budget');
  const opening = indexedDB.open(databaseName, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore('drafts', { keyPath: 'id' });
    opening.result.createObjectStore('resources', { keyPath: 'id' });
  };
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    let abandoned = false;
    opening.onsuccess = () => { if (abandoned) opening.result.close(); else resolve(opening.result); };
    opening.onerror = () => reject(opening.error);
    opening.onblocked = () => { abandoned = true; reject(new Error('draft-database-blocked')); };
  });
  database.onversionchange = () => database.close();
  async function mutate(id: string, expectedRevision: number, transform: (current?: DraftRecord) => DraftRecord, supplied: DraftResource[] = []) {
    identifier(id); revision(expectedRevision, true);
    if (supplied.length > MAX_RESOURCES) fail('draft-archive-budget');
    const received = supplied.map(resource => ({ ...resource }));
    received.forEach(resource => validateDraftResource(resource, archiveByteBudget));
    if (new Set(received.map(resource => resource.id)).size !== received.length) fail('duplicate-draft-resource');
    // Do not hash an already impossible batch in parallel. The transaction below
    // is still authoritative for the complete library, including existing bytes.
    if (received.reduce((sum, resource) => sum + resource.bytes.size, 0) > archiveByteBudget) fail('draft-archive-budget');
    const prepared = await Promise.all(received.map(resource => checkedDraftResource(resource, archiveByteBudget)));
    const transaction = database.transaction(['drafts', 'resources'], 'readwrite');
    const done = transactionDone(transaction);
    let next: DraftRecord;
    try {
      const drafts = transaction.objectStore('drafts');
      const resources = transaction.objectStore('resources');
      // Check the complete post-write archive under the same readwrite lock as
      // the record/resource puts, including both saved and recovery references.
      const records = await request<DraftRecord[]>(drafts.getAll());
      records.forEach(validateDraftRecord);
      const current = records.find(record => record.id === id);
      if ((current?.revision ?? 0) !== expectedRevision) fail('draft-revision-conflict');
      next = transform(current);
      validateDraftRecord(next);
      const retained = [...records.filter(record => record.id !== id), next];
      const needed = referencedDraftResources(retained);
      const neededIds = new Set(needed);
      const existing = await Promise.all([...new Set([...needed, ...prepared.map(resource => resource.id)])].map(resourceId => request<DraftResource | undefined>(resources.get(resourceId))));
      const byId = new Map(existing.filter((resource): resource is DraftResource => !!resource).map(resource => [resource.id, resource]));
      for (const resource of prepared) {
        const old = byId.get(resource.id);
        if (old && (old.byteVersion !== resource.byteVersion || old.role !== resource.role || old.mediaType !== resource.mediaType ||
            old.bytes.size !== resource.bytes.size)) fail('draft-resource-id-conflict');
        if (!old && !neededIds.has(resource.id)) fail('unreferenced-draft-resource');
        if (!old) byId.set(resource.id, resource);
      }
      validateDraftResources(retained, needed.map(resourceId => byId.get(resourceId) ?? fail('missing-draft-resource')), archiveByteBudget);
      // Existing resources are immutable evidence. Historical unreferenced
      // resources are left alone; this slice does not perform garbage collection.
      const existingIds = new Set(existing.filter((resource): resource is DraftResource => !!resource).map(resource => resource.id));
      for (const resource of prepared) if (!existingIds.has(resource.id)) resources.put(resource);
      drafts.put(next);
    } catch (error) {
      try { transaction.abort(); } catch { /* Already aborted by IndexedDB. */ }
      await done.catch(() => {});
      throw error;
    }
    await done;
    return structuredClone(next);
  }
  return {
    close: () => database.close(),
    async get(id: string) {
      identifier(id);
      const transaction = database.transaction('drafts', 'readonly'); const done = transactionDone(transaction);
      const value = await request<DraftRecord | undefined>(transaction.objectStore('drafts').get(id));
      await done;
      if (value) validateDraftRecord(value);
      return value;
    },
    async putWorking(id: string, materialId: string, expectedRevision: number, snapshot: DraftSnapshot, resources: DraftResource[], now: number) {
      identifier(materialId); timestamp(now);
      // Capture the caller's snapshot before asynchronous byte verification.
      const captured = structuredClone(snapshot); validateDraftSnapshot(captured, materialId);
      return mutate(id, expectedRevision, current => {
        if (current && current.materialId !== materialId) fail('draft-material-mismatch');
        return { schema: 1, id, materialId, revision: expectedRevision + 1, saved: current?.saved ?? null,
          working: captured, savedAt: current?.savedAt ?? null, updatedAt: now, ...(current?.history ? { history: current.history } : {}) };
      }, resources);
    },
    async commit(id: string, expectedRevision: number, now: number) {
      timestamp(now);
      return mutate(id, expectedRevision, current => {
        if (!current?.working) fail('missing-working-draft');
        return { ...current, revision: expectedRevision + 1, history: retainedDraftHistory(current), saved: current.working, working: null, savedAt: now, updatedAt: now };
      });
    },
    async exportBackup(): Promise<PortableDraftArchive> {
      const transaction = database.transaction(['drafts', 'resources'], 'readonly'); const done = transactionDone(transaction);
      const records = await request<DraftRecord[]>(transaction.objectStore('drafts').getAll());
      records.forEach(validateDraftRecord);
      const resources = await Promise.all(referencedDraftResources(records).map(async id =>
        await request<DraftResource | undefined>(transaction.objectStore('resources').get(id)) ?? fail('missing-draft-resource')));
      await done;
      validateDraftResources(records, resources, archiveByteBudget); await Promise.all(resources.map(resource => checkedDraftResource(resource, archiveByteBudget)));
      return { schema: records.some(record => record.history?.length) ? 2 : 1, kind: 'malo-structured-draft-sample', records, resources: await Promise.all(resources.map(async ({ bytes, ...metadata }) => {
        const array = new Uint8Array(await bytes.arrayBuffer());
        let binary = '';
        for (let at = 0; at < array.length; at += 8192) binary += String.fromCharCode(...array.subarray(at, at + 8192));
        return { ...metadata, base64: btoa(binary) };
      })) };
    },
    async restoreBackup(value: unknown) {
      if (!object(value) || ![1, 2].includes(Number(value.schema)) || value.kind !== 'malo-structured-draft-sample' ||
          !Array.isArray(value.records) || !Array.isArray(value.resources)) fail('invalid-draft-backup');
      if (value.records.length > MAX_DRAFTS || value.resources.length > MAX_RESOURCES) fail('draft-archive-budget');
      const records = structuredClone(value.records) as DraftRecord[]; records.forEach(validateDraftRecord);
      if (value.schema === 1 && records.some(record => record.history?.length)) fail('history-backup-version-required');
      if (new Set(records.map(record => record.id)).size !== records.length) fail('duplicate-backup-draft');
      let byteCount = 0;
      const resources = await Promise.all(value.resources.map(async resource => {
        if (!object(resource) || typeof resource.base64 !== 'string') fail('invalid-backup-bytes');
        if (resource.base64.length > Math.ceil(archiveByteBudget / 3) * 4) fail('draft-archive-budget');
        if (!validDraftBase64(resource.base64)) fail('invalid-backup-bytes');
        const binary = atob(resource.base64); byteCount += binary.length;
        if (byteCount > archiveByteBudget) fail('draft-archive-budget');
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        return checkedDraftResource({ id: resource.id, role: resource.role, mediaType: resource.mediaType, byteVersion: resource.byteVersion, bytes: new Blob([bytes]) } as DraftResource, archiveByteBudget);
      }));
      validateDraftResources(records, resources, archiveByteBudget);
      const transaction = database.transaction(['drafts', 'resources'], 'readwrite'); const done = transactionDone(transaction);
      try {
        const drafts = transaction.objectStore('drafts'); const assets = transaction.objectStore('resources');
        // Restore is deliberately into an empty slice, never last-write-wins.
        const [draftCount, resourceCount] = await Promise.all([request(drafts.count()), request(assets.count())]);
        if (draftCount || resourceCount) fail('draft-restore-target-not-empty');
        records.forEach(record => drafts.add(record)); resources.forEach(resource => assets.add(resource));
      } catch (error) {
        try { transaction.abort(); } catch { /* Already aborted. */ }
        await done.catch(() => {}); throw error;
      }
      await done;
    },
  };
}
