import { validateSnapshot, type ReaderSnapshot } from './reader-storage';
import { documentPathKey } from './documents';
import { normalizeSettings } from './settings';
import { migrateWorkspace, pathKey } from './library-workspace';
import type { ReaderDocument } from './documents';
import { archivedDocumentAssociation, readOnlyDocumentSource } from './document-association';
import {
  LIBRARY_BACKUP_MAX_BYTES,
  LIBRARY_RESOURCE_MAX_BYTES,
  LIBRARY_ORIGINAL_MAX_BYTES,
  validateLibraryResources,
  validateLibraryRecognitionVersions,
} from './library-structured';
import {
  validateDraftResource,
  draftSnapshots,
  validDraftBase64,
  type DraftResource,
} from './structured-draft-store';
import { requiresLibraryV4, requiresLibraryV5, requiredLibrarySchema } from './library-resource-roots';
import { portableLibraryManifest, validatePortableLibraryManifest, type PortableLibraryManifest } from './portable-library-manifest';

type BackupResource = Omit<DraftResource, 'bytes'> & {
  byteLength: number;
  base64: string;
};
const FORMAT = 'moonreader-library-backup';
const BASE64_CHUNK = 48 * 1024; // Divisible by three; only the final chunk has padding.
const SNAPSHOT_BLOCK = 1024 * 1024;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
// Count without first allocating another 100 MiB UTF-8 buffer. Lone surrogates
// use the same replacement encoding as TextEncoder/JSON UTF-8 output.
function backupBytes(text: string, limit = LIBRARY_BACKUP_MAX_BYTES) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      text.charCodeAt(index + 1) >= 0xdc00 &&
      text.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > limit) throw new Error('library-backup-budget');
  }
  return bytes;
}
function readEnvelope(text: string, bounded = true) {
  if (bounded) backupBytes(text);
  const value: unknown = JSON.parse(text);
  if (
    !object(value) ||
    value.format !== FORMAT ||
    ![1, 2, 3, 4, 5].includes(Number(value.version)) ||
    typeof value.version !== 'number'
  )
    throw new Error('invalid-backup-format');
  return value;
}
function legacySnapshot(value: Record<string, unknown>) {
  const snapshot = validateSnapshot(value.snapshot);
  // Apply the same boundary as complete backups. Extra fields on an imported
  // document would otherwise persist locally and prevent the next export.
  rejectCredentials(snapshot);
  // These formats never carried binary resources. Do not silently restore an
  // apparently valid human draft whose original/image bytes have been lost.
  if (
    snapshot.imported.some(
      (doc) => doc.structured !== undefined || doc.recognition !== undefined || doc.formatSource !== undefined || doc.portableSource !== undefined || doc.pendingSave !== undefined || doc.plainHistory !== undefined,
    )
  )
    throw new Error('incomplete-structured-backup');
  return { ...snapshot, unsubmittedAnnotations:undefined, imported: snapshot.imported.map(archivedDocumentAssociation) };
}
function rejectCredentials(value: unknown) {
  const pending: unknown[] = [value];
  const seen = new WeakSet<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object') continue;
    if (seen.has(item)) continue;
    seen.add(item);
    for (const [key, child] of Object.entries(item)) {
      if (
        /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|credentials?|authorization|password|secret)$/i.test(
          key,
        )
      )
        throw new Error('backup-contains-credentials');
      if (child && typeof child === 'object') pending.push(child);
    }
  }
}
function encodeBase64(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
    const part = bytes.subarray(at, Math.min(bytes.length, at + BASE64_CHUNK));
    // Bounded arguments and strings avoid browser stack limits on real PDFs.
    chunks.push(btoa(String.fromCharCode(...part)));
  }
  return chunks.join('');
}
function decodedLength(base64: string) {
  if (!validDraftBase64(base64))
    throw new Error('invalid-backup-resource-base64');
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.length && btoa(atob(base64.slice(-4))) !== base64.slice(-4))
    throw new Error('invalid-backup-resource-base64');
  return (base64.length / 4) * 3 - padding;
}
function decodeBase64(base64: string, mediaType: string) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const encodedChunk = (BASE64_CHUNK / 3) * 4;
  for (let at = 0; at < base64.length; at += encodedChunk) {
    const decoded = atob(base64.slice(at, at + encodedChunk));
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++)
      bytes[index] = decoded.charCodeAt(index);
    parts.push(bytes);
  }
  return new Blob(parts, { type: mediaType });
}
async function resourceHash(bytes: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

// snapshotSha256Blocks covers the compact JSON snapshot, including drafts,
// history and notes. Bound UTF-8 buffers even for a text-only 100 MiB backup.
// Blocks start at multiples of 1 Mi UTF-16 units; an emoji crossing the cut
// belongs entirely to the preceding block. This detects damage, not authorship.
async function snapshotHashes(text: string) {
  const encoder = new TextEncoder();
  const hashes: string[] = [];
  let start = 0;
  for (let cut = SNAPSHOT_BLOCK; start < text.length; cut += SNAPSHOT_BLOCK) {
    const next = text.charCodeAt(cut);
    const end = next >= 0xdc00 && next <= 0xdfff ? cut + 1 : cut;
    hashes.push(await resourceHash(encoder.encode(text.slice(start, end)).buffer));
    start = end;
  }
  return hashes;
}

export function readLibraryBackup(text: string): ReaderSnapshot {
  // Keep the established v1/v2 synchronous API's ordinary-document behavior.
  // The new complete reader applies the formal serialized-backup envelope.
  const value = readEnvelope(text, false);
  if (value.version === 3 || value.version === 4 || value.version === 5) throw new Error('complete-backup-reader-required');
  return legacySnapshot(value);
}

export async function createCompleteLibraryBackup(
  snapshot: ReaderSnapshot,
  resources: DraftResource[],
  options: { portable?: boolean; createdAt?: number } = {},
): Promise<string> {
  // Capture metadata before the first await. Blob bytes are immutable, while
  // callers may keep editing their current snapshot during hashing/encoding.
  const captured = validateSnapshot(structuredClone({ ...snapshot, unsubmittedAnnotations:undefined, imported: snapshot.imported.map(archivedDocumentAssociation) }));
  const received = resources.map((resource) => ({
    id: resource.id,
    role: resource.role,
    mediaType: resource.mediaType,
    byteVersion: resource.byteVersion,
    bytes: resource.bytes,
  }));
  rejectCredentials(captured);
  received.forEach((resource) =>
    validateDraftResource(resource, LIBRARY_RESOURCE_MAX_BYTES),
  );
  validateLibraryResources(captured.imported, received);
  const manifest = options.portable ? portableLibraryManifest(captured, received, options.createdAt) : undefined;
  const metadata: BackupResource[] = received.map((resource) => ({
    id: resource.id,
    role: resource.role,
    mediaType: resource.mediaType,
    byteVersion: resource.byteVersion,
    byteLength: resource.bytes.size,
    base64: '',
  }));
  const snapshotText = JSON.stringify(captured);
  const envelope = {
    format: FORMAT,
    version: requiredLibrarySchema(captured.imported),
    resources: metadata,
    ...(manifest ? {
      manifest,
      snapshotSha256Blocks: Array<string>(Math.ceil(snapshotText.length / SNAPSHOT_BLOCK)).fill('0'.repeat(64)),
    } : {}),
  };
  const encodedBytes = received.reduce(
    (sum, resource) => sum + Math.ceil(resource.bytes.size / 3) * 4,
    0,
  );
  // Includes all JSON, metadata, Markdown and Base64 overhead before reading
  // any Blob or doing hashes. Over-budget backups never drop their originals.
  // Reuse the same snapshot bytes for budgeting, checksums and the final
  // envelope. The header has no binary contents until all budgets pass.
  const snapshotKey = ',"snapshot":';
  const overhead = backupBytes(JSON.stringify(envelope)) + snapshotKey.length;
  if (overhead + backupBytes(snapshotText) + encodedBytes > LIBRARY_BACKUP_MAX_BYTES)
    throw new Error('library-backup-budget');
  if (manifest) envelope.snapshotSha256Blocks = await snapshotHashes(snapshotText);
  await validateLibraryRecognitionVersions(captured.imported);
  for (let index = 0; index < received.length; index++) {
    const bytes = await received[index].bytes.arrayBuffer();
    if ((await resourceHash(bytes)) !== received[index].byteVersion)
      throw new Error('draft-resource-hash-mismatch');
    metadata[index].base64 = encodeBase64(new Uint8Array(bytes));
  }
  return JSON.stringify(envelope).slice(0, -1) + snapshotKey + snapshotText + '}';
}

export async function readCompleteLibraryBackup(
  text: string,
): Promise<{ snapshot: ReaderSnapshot; resources: DraftResource[]; manifest?: PortableLibraryManifest }> {
  const value = readEnvelope(text);
  if (value.version !== 3 && value.version !== 4 && value.version !== 5)
    return { snapshot: legacySnapshot(value), resources: [] };
  const snapshot = validateSnapshot(value.snapshot);
  if (value.version === 3 && requiresLibraryV4(snapshot.imported)) throw new Error('resource-backup-version-required');
  if (value.version < 5 && requiresLibraryV5(snapshot.imported)) throw new Error('plain-history-version-required');
  rejectCredentials(snapshot);
  if (!Array.isArray(value.resources) || value.resources.length > 1000)
    throw new Error('invalid-backup-resources');
  if (value.snapshotSha256Blocks !== undefined) {
    const blocks = value.snapshotSha256Blocks;
    const serialized = JSON.stringify(value.snapshot);
    if (!Array.isArray(blocks) || blocks.length !== Math.ceil(serialized.length / SNAPSHOT_BLOCK) ||
        blocks.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) ||
        (await snapshotHashes(serialized)).some((hash, index) => hash !== blocks[index]))
      throw new Error('backup-snapshot-hash-mismatch');
  }
  const entries: BackupResource[] = [];
  const ids = new Set<string>();
  let total = 0;
  for (const resource of value.resources) {
    if (
      !object(resource) ||
      typeof resource.base64 !== 'string' ||
      !Number.isSafeInteger(resource.byteLength) ||
      Number(resource.byteLength) < 0 ||
      Object.keys(resource).some(
        (key) =>
          ![
            'id',
            'role',
            'mediaType',
            'byteVersion',
            'byteLength',
            'base64',
          ].includes(key),
      )
    )
      throw new Error('invalid-backup-resource');
    const entry = resource as BackupResource;
    if (ids.has(entry.id)) throw new Error('duplicate-draft-resource');
    ids.add(entry.id);
    const length = decodedLength(entry.base64);
    if (length !== entry.byteLength)
      throw new Error('backup-resource-size-mismatch');
    total += length;
    if (total > LIBRARY_RESOURCE_MAX_BYTES)
      throw new Error('draft-archive-budget');
    if (entry.role === 'original' && length > LIBRARY_ORIGINAL_MAX_BYTES)
      throw new Error('library-original-budget');
    // Metadata validity is checked before allocating its decoded bytes.
    validateDraftResource(
      { ...entry, bytes: new Blob() },
      LIBRARY_RESOURCE_MAX_BYTES,
    );
    entries.push(entry);
  }
  const resources: DraftResource[] = entries.map((entry) => ({
    id: entry.id,
    role: entry.role,
    mediaType: entry.mediaType,
    byteVersion: entry.byteVersion,
    bytes: decodeBase64(entry.base64, entry.mediaType),
  }));
  validateLibraryResources(snapshot.imported, resources);
  if (value.manifest !== undefined) validatePortableLibraryManifest(value.manifest, snapshot, resources);
  await validateLibraryRecognitionVersions(snapshot.imported);
  for (const resource of resources)
    if (
      (await resourceHash(await resource.bytes.arrayBuffer())) !==
      resource.byteVersion
    )
      throw new Error('draft-resource-hash-mismatch');
  // External paths are locators on the exporting machine, not proof that the
  // same file exists here. Preserve the locator but require a new local check.
  const restored = { ...snapshot, unsubmittedAnnotations:undefined, imported: snapshot.imported.map(archivedDocumentAssociation).map(doc => !doc.sourceLinks ? doc : {
    ...doc,
    sourceLinks: doc.sourceLinks.map(link => {
      const { checkedAt: _checkedAt, observedVersion: _observedVersion, ...metadata } = link;
      return { ...metadata, status: 'unchecked' as const };
    }),
  }) };
  return { snapshot: restored, resources, ...(value.manifest ? { manifest: value.manifest as PortableLibraryManifest } : {}) };
}

function remapStructuredDocument(
  doc: ReaderDocument,
  id: string,
  taskId: (id: string, copied: boolean) => string,
): ReaderDocument {
  const copy = structuredClone(doc);
  if (copy.sourceLinks) copy.sourceLinks = copy.sourceLinks.map(link => {
    const { checkedAt: _checkedAt, observedVersion: _observedVersion, ...metadata } = link;
    return { ...metadata, status: 'unchecked' };
  });
  if (!copy.structured) return { ...copy, id };
  copy.id = id;
  copy.structured!.materialId = id;
  if (copy.structuredView) copy.structuredView.materialId = id;
  for (const snapshot of draftSnapshots(copy.structured))
    if (snapshot) snapshot.content.materialId = id;
  if (copy.recognition) {
    copy.recognition.spec.materialId = id;
    for (const page of copy.recognition.accepted) page.materialId = id;
    if (copy.recognition.task) {
      copy.recognition.task.id = taskId(copy.recognition.task.id, doc.id !== id);
      copy.recognition.task.spec.materialId = id;
    }
    for (const page of copy.recognition.candidates ?? []) page.materialId = id;
    for (const version of copy.recognition.history ?? []) {
      version.task.id = taskId(version.task.id, doc.id !== id);
      version.task.spec.materialId = id;
      for (const page of version.candidates) page.materialId = id;
    }
  }
  return copy;
}

function isUnloadedLocator(doc: ReaderDocument) {
  return !!doc.unloaded && !doc.content && doc.draft === undefined;
}

function detachOnRestore(doc: ReaderDocument) {
  return !doc.structured && !doc.formatSource && !!(doc.filePath || doc.assetRoot) && !isUnloadedLocator(doc);
}

function indexDocuments(documents: ReaderDocument[], keyOf: (doc: ReaderDocument) => string | undefined) {
  const rows = new Map<string, ReaderDocument[]>();
  for (const doc of documents) {
    const key = keyOf(doc);
    if (!key) continue;
    const list = rows.get(key);
    if (list) list.push(doc);
    else rows.set(key, [doc]);
  }
  return rows;
}

function portableMatcher(current: ReaderSnapshot, incoming: ReaderSnapshot, legacy = false) {
  const signatures = new WeakMap<ReaderDocument, string>();
  const folderPath = (snapshot: ReaderSnapshot, id: string | undefined) => {
    const names: string[] = [];
    while (id) {
      const folder = snapshot.workspace?.folders.find(folder => folder.id === id);
      if (!folder) return ['unresolved-folder', id];
      names.unshift(folder.name);
      id = folder.parent;
    }
    return names;
  };
  const payload = (doc: ReaderDocument, snapshot: ReaderSnapshot) => {
    const previous = signatures.get(doc);
    if (previous !== undefined) return previous;
    const record = structuredClone(doc.structured);
    if (record) {
      record.id = '$draft'; record.materialId = '$material';
      for (const snapshot of draftSnapshots(record)) snapshot.content.materialId = '$material';
    }
    const recognition = structuredClone(doc.recognition);
    if (recognition) {
      recognition.spec.materialId = '$material';
      for (const page of [...recognition.accepted, ...(recognition.candidates ?? []), ...(recognition.history ?? []).flatMap(version => version.candidates)]) page.materialId = '$material';
      for (const [index, task] of [recognition.task, ...(recognition.history ?? []).map(version => version.task)].entries()) if (task) { task.id = '$task:' + index; task.spec.materialId = '$material'; }
    }
    // The draft may still refer to the image directory of a previous file.
    // Compare the same read-only locator that a detached copy will retain.
    const source = readOnlyDocumentSource(doc);
    const origin = doc.filePath ?? doc.importedPath;
    const signature = JSON.stringify({
      name: doc.name, displayName: doc.displayName ?? doc.name, tags: doc.tags ?? [],
      favorite: !!doc.favorite, group: doc.group ?? '', locked: !!doc.locked, folder: folderPath(snapshot, doc.folderId),
      documentDate: doc.documentDate, fileKind: doc.fileKind, fileVersion: source.fileVersion,
      encoding: doc.encoding, lineEnding: doc.lineEnding,
      origin: origin && pathKey(origin), unloaded: isUnloadedLocator(doc),
      filePath: source.filePath && pathKey(source.filePath), assetRoot: source.assetRoot && pathKey(source.assetRoot),
      structured: record, recognition, formatSource: doc.formatSource, pendingSave: doc.pendingSave, plainHistory: doc.plainHistory,
      sources: doc.sourceLinks?.map(({sourceId, name, path, version, pageCount}) => ({sourceId, name, path, version, pageCount})),
    });
    signatures.set(doc, signature);
    return signature;
  };
  const recordCache = new Map<ReaderSnapshot, Map<string, string>>();
  const records = (snapshot: ReaderSnapshot, id: string) => {
    let cache = recordCache.get(snapshot);
    if (!cache) {
      const rows = new Map<string, [string[], string[]]>();
      for (const [index, items] of [snapshot.annotations ?? [], snapshot.marks ?? []].entries()) {
        for (const { id: _id, documentId, ...value } of items) {
          const row = rows.get(documentId) ?? [[], []];
          row[index].push(JSON.stringify(value));
          rows.set(documentId, row);
        }
      }
      cache = new Map([...rows].map(([key, values]) => [key, JSON.stringify(values.map(items => items.sort()))]));
      recordCache.set(snapshot, cache);
    }
    return cache.get(id);
  };
  const equivalent = (left: ReaderDocument, right: ReaderDocument) =>
    // Before portable inventories, restoring a structural file created an
    // independent proofreading copy. Only reuse a previously imported copy.
    !(legacy && (right.structured || right.formatSource) && !left.portableSource) &&
    left.content === right.content && left.draft === right.draft &&
    (!!left.libraryHidden === !!right.libraryHidden || (!left.filePath && !left.libraryHidden && detachOnRestore(right))) &&
    payload(left, current) === payload(right, incoming) &&
    records(current, left.id) === records(incoming, right.id);

  // Match each receiving row once. Two archived copies can share a source
  // without sharing a reading position. Reserve exact identities first.
  const byId = new Map(current.imported.map(doc => [doc.id, doc]));
  const exact = new Map<string, ReaderDocument>();
  for (const doc of incoming.imported) {
    const local = byId.get(doc.id);
    if (local && equivalent(local, doc)) exact.set(doc.id, local);
  }
  const used = new Set(exact.keys());
  const bySource = indexDocuments(current.imported, doc => doc.portableSource?.documentId);
  const byPath = indexDocuments(current.imported, documentPathKey);
  return (doc: ReaderDocument, key: string | undefined) => {
    const local = exact.get(doc.id);
    if (local) return local;
    const pathMatches = key ? byPath.get(key) : undefined;
    // The folder scanner may have listed, but never opened, this file on the
    // exporting machine. Its empty placeholder adds no second local owner.
    if (pathMatches && isUnloadedLocator(doc) && doc.libraryHidden && !doc.favorite && !doc.tags?.length &&
        !doc.folderId && !doc.displayName && !doc.documentDate && !doc.locked && !doc.plainHistory &&
        !doc.pendingSave && !incoming.positions?.[doc.id] && !records(incoming, doc.id)) {
      const open = pathMatches.find(other => !other.unloaded && !!other.filePath);
      if (open) return open;
    }
    const alias = readOnlyDocumentSource(doc).documentId;
    const matches = (other: ReaderDocument) => !used.has(other.id) && equivalent(other, doc);
    const found = bySource.get(alias)?.find(matches) ?? pathMatches?.find(matches);
    if (found) used.add(found.id);
    return found;
  };
}

export function mergeLibraryBackup(
  current: ReaderSnapshot,
  incoming: ReaderSnapshot,
  createId: () => string,
  options: { portable?: boolean; legacy?: boolean } = {},
): ReaderSnapshot {
  const base = migrateWorkspace(current.imported, current.workspace);
  const added = migrateWorkspace(incoming.imported, incoming.workspace);
  current = { ...current, imported: base.documents, workspace: base.workspace };
  incoming = {
    ...incoming,
    imported: added.documents,
    workspace: added.workspace,
  };
  const tasks = (snapshot: ReaderSnapshot) => snapshot.imported.flatMap(doc => [
    ...(doc.recognition?.task ? [doc.recognition.task.id] : []),
    ...(doc.recognition?.history ?? []).map(version => version.task.id),
  ]);
  // Reserve incoming identities too: a generator must never steal a later
  // document/record's ID. All allocation stays local until the merge succeeds.
  const reserved = new Set([current, incoming].flatMap(snapshot => [
    ...snapshot.imported.map(doc => doc.id),
    ...(snapshot.workspace?.folders ?? []).map(folder => folder.id),
    ...(snapshot.workspace?.roots ?? []).map(root => root.id),
    ...(snapshot.marks ?? []).map(mark => mark.id),
    ...(snapshot.annotations ?? []).map(annotation => annotation.id),
    ...tasks(snapshot),
  ]));
  const allocate = (kind: string) => {
    const id = createId();
    if (typeof id !== 'string' || !id || id.length > 200 || reserved.has(id))
      throw new Error(`backup-${kind}-id-collision`);
    reserved.add(id);
    return id;
  };
  const taskIds = new Set(tasks(current));
  const remapTaskId = (id: string, copied: boolean) => {
    // Task locks are database + task ID, without a material namespace. A copied
    // material must not inherit the original task's live ownership/lock key.
    const next = copied || taskIds.has(id) ? allocate('task') : id;
    taskIds.add(next);
    return next;
  };
  const excludedPaths = [
    ...(base.workspace.excludedPaths ?? []),
    ...(added.workspace.excludedPaths ?? []),
  ].filter(
    (path, index, all) =>
      all.findIndex((other) => pathKey(other) === pathKey(path)) === index,
  );
  const workspace = {
    ...base.workspace,
    folders: [...base.workspace.folders],
    roots: [...base.workspace.roots],
    excludedPaths,
  };
  const folderIds = new Map<string, string>();
  const mergeFolder = (id: string): string => {
    if (!id) return '';
    const mapped = folderIds.get(id);
    if (mapped) return mapped;
    const folder = added.workspace.folders.find((f) => f.id === id)!;
    const parent = mergeFolder(folder.parent);
    const existing = workspace.folders.find(
      (f) => f.parent === parent && f.name === folder.name,
    );
    const nextId = existing?.id ?? allocate('folder');
    if (!existing) workspace.folders.push({ ...folder, id: nextId, parent });
    folderIds.set(id, nextId);
    return nextId;
  };
  for (const folder of added.workspace.folders) mergeFolder(folder.id);
  for (const root of added.workspace.roots)
    if (!workspace.roots.some((r) => pathKey(r.path) === pathKey(root.path)))
      workspace.roots.push({ ...root, id: allocate('root'), error: undefined });
  const imported = [...current.imported];
  const documentIds = new Set(imported.map(doc => doc.id));
  const matchPortable = options.portable ? portableMatcher(current, incoming, options.legacy) : undefined;
  const mappings = new Map<string, string>();
  const independent = new Set<string>();
  for (const doc of incoming.imported) {
    const key = documentPathKey(doc);
    // Empty Markdown content is an intentional structural-document invariant,
    // never evidence that two retained saved/working drafts are the same.
    const same = matchPortable ? matchPortable(doc, key) : doc.structured || doc.formatSource
      ? undefined
      : key
        ? imported.find(
            (existing) =>
              !existing.structured && !existing.formatSource && documentPathKey(existing) === key,
          )
        : imported.find(
            (existing) =>
              !existing.structured && !existing.formatSource &&
              existing.id === doc.id &&
              existing.name === doc.name &&
              existing.content === doc.content,
          );
    if (same) {
      if (same.unloaded && !doc.unloaded && same.draft === undefined)
        imported[imported.indexOf(same)] = {
          ...doc,
          ...same,
          content: doc.content,
          draft: doc.draft,
          unloaded: false,
          fileVersion: doc.fileVersion,
          encoding: doc.encoding,
          lineEnding: doc.lineEnding,
          association: archivedDocumentAssociation(doc).association,
        };
      mappings.set(doc.id, same.id);
      continue;
    }
    const id = documentIds.has(doc.id) ? allocate('document') : doc.id;
    if (!id || documentIds.has(id)) throw new Error('backup-document-id-collision');
    documentIds.add(id);
    const copied = remapStructuredDocument(doc, id, remapTaskId);
    if (options.portable) copied.portableSource = readOnlyDocumentSource(doc);
    // Even an empty receiving library can have a different file at this path
    // on disk. Only a row already matched above owns a local association.
    // A locator without a stored body still needs its explicit open path.
    if (options.portable && detachOnRestore(doc)) {
      copied.importedPath = doc.filePath ?? doc.importedPath;
      delete copied.filePath; delete copied.assetRoot; delete copied.fileVersion; delete copied.association;
      // A row hidden under a watched directory is unreachable once filePath
      // is gone. A restored body is readable even if its source went missing.
      delete copied.libraryHidden; delete copied.missing; delete copied.unloaded;
      copied.sourceKind = 'imported';
    }
    imported.push({
      ...copied,
      folderId: folderIds.get(doc.folderId ?? ''),
      origin: '本地导入',
    });
    mappings.set(doc.id, id);
    independent.add(doc.id);
  }
  const positions = { ...current.positions };
  for (const [oldId, position] of Object.entries(incoming.positions ?? {})) {
    const id = mappings.get(oldId);
    if (id && !positions[id]) positions[id] = position;
  }
  const mergeRecords = <T extends { id: string; documentId: string }>(
    existing: T[],
    incoming: T[],
    kind: string,
  ) => {
    const result = [...existing],
      ids = new Set(existing.map((item) => item.id));
    for (const item of incoming) {
      const documentId = mappings.get(item.documentId);
      if (!documentId) continue;
      // Portable matches already require an identical set of records, whose
      // IDs may have been reassigned on a previous import. Keep the local IDs.
      if (!independent.has(item.documentId) && (options.portable || ids.has(item.id))) continue;
      const id = ids.has(item.id) ? allocate(kind) : item.id;
      ids.add(id);
      result.push({ ...structuredClone(item), id, documentId });
    }
    return result;
  };
  const settings = normalizeSettings(current.settings),
    incomingColors = normalizeSettings(incoming.settings).annotationColors;
  settings.annotationColors = [
    ...settings.annotationColors,
    ...incomingColors.filter(
      (color) =>
        !settings.annotationColors.some(
          (existing) => existing.value === color.value,
        ),
    ),
  ].slice(0, 24);
  return {
    ...current,
    workspace,
    settings,
    imported,
    positions,
    marks: mergeRecords(current.marks ?? [], incoming.marks ?? [], 'bookmark'),
    annotations: mergeRecords(
      current.annotations ?? [],
      incoming.annotations ?? [],
      'annotation',
    ),
  };
}
