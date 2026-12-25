import type { SourceVersion } from './document-intelligence';
import type { ReaderDocument } from './documents';
import { validateDocumentAssociation } from './document-association';
import { draftSnapshots } from './structured-draft-store';
import { validatePendingSave } from './pending-save';
import { validatePlainVersionHistory } from './plain-version-history';

export type OutputSourcePath = { ref: string; kind: 'document' | 'original' | 'asset'; path: string };
export type OutputSourceOwner = { ownerId: string; paths: OutputSourcePath[]; unknown: string[] };
export type OutputSourceManifest = { owners: OutputSourceOwner[]; complete: boolean };

export class OutputSourceManifestError extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'OutputSourceManifestError'; }
}

const MAX_OWNERS = 4096, MAX_PATHS = 8192, MAX_UNKNOWN = 8192, MAX_PATH_LENGTH = 32767;
function fail(code: string): never { throw new OutputSourceManifestError('output-source-manifest-' + code); }
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32) return true;
  return false;
}
function identifier(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !hasControl(value);
}
function array<T>(value: readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('invalid-metadata-array');
  return value;
}
function compare(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }

// A bounded logical reference tag, not a byte digest or a physical file ID.
// Every use is checked against its full metadata key before any deduplication.
function tag(value: string): string {
  let first = 2166136261, second = 5381;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

// A locator can be known even when its filesystem is unsupported by the host.
// Keep absolute drive/UNC spelling; never resolve against cwd or grant access.
function locator(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length > MAX_PATH_LENGTH) fail('path-length-limit');
  if (!value || hasControl(value) || /[<>"|?*]/.test(value) || /^[/\\]{2}[?.][/\\]/.test(value)) return false;
  const drive = /^[a-z]:[/\\]/i.test(value);
  const unc = /^[/\\]{2}[^/\\]+[/\\][^/\\]+(?:[/\\]|$)/.test(value);
  if (!drive && !unc || value.slice(drive ? 2 : 0).includes(':')) return false;
  const components = value.replace(/\\/g, '/').slice(drive ? 3 : 2).split('/');
  return !components.some((part, index) => part === '.' || part === '..' ||
    !part && index < components.length - 1 || /[. ]$/.test(part));
}

function sourceKey(value: unknown): { source: SourceVersion; key: string; family: string } {
  if (!object(value) || !identifier(value.sourceId, 200) || typeof value.byteVersion !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.byteVersion) || !Number.isSafeInteger(value.byteLength) || Number(value.byteLength) < 0)
    fail('invalid-source-version');
  const source = { sourceId: value.sourceId, byteVersion: value.byteVersion, byteLength: value.byteLength as number };
  return { source, key: JSON.stringify([source.sourceId, source.byteVersion, source.byteLength]),
    family: JSON.stringify([source.sourceId, source.byteVersion]) };
}

/** Metadata coverage only. This does not certify native admission or file identity. */
export function collectOutputSourceManifest(
  documents: readonly ReaderDocument[],
  options: { assetsByOwner?: ReadonlyMap<string, { paths: readonly string[]; complete: boolean }> } = {},
): OutputSourceManifest {
  if (!Array.isArray(documents as unknown)) fail('invalid-documents');
  if (documents.length > MAX_OWNERS) fail('owner-limit');
  const owners: OutputSourceOwner[] = [], ownerIds = new Set<string>();
  let totalPaths = 0, totalUnknown = 0, totalVersions = 0;
  for (const doc of documents) {
    if (!object(doc) || !identifier(doc.id, 128)) fail('invalid-owner');
    if (ownerIds.has(doc.id)) fail('duplicate-owner');
    ownerIds.add(doc.id);
    const paths = new Map<string, OutputSourcePath>(), unknown = new Set<string>(), fingerprints = new Map<string, string>();
    const versions = new Map<string, string>(), lengths = new Map<string, number>(), linked = new Set<string>(), retained = new Set<string>();
    const addUnknown = (reason: string) => {
      if (!identifier(reason, 256)) fail('invalid-unknown');
      if (unknown.has(reason)) return;
      if (++totalUnknown > MAX_UNKNOWN) fail('unknown-limit');
      unknown.add(reason);
    };
    const reference = (kind: 'original' | 'asset', key: string) => {
      const ref = kind + ':' + tag(key), previous = fingerprints.get(ref);
      if (previous !== undefined && previous !== key) fail('ref-collision');
      fingerprints.set(ref, key);
      return ref;
    };
    const addPath = (ref: string, kind: OutputSourcePath['kind'], path: string) => {
      if (!identifier(ref, 256)) fail('invalid-ref');
      const previous = paths.get(ref);
      if (previous) {
        if (previous.kind !== kind || previous.path !== path) fail('ref-conflict');
        return;
      }
      if (++totalPaths > MAX_PATHS) fail('path-limit');
      paths.set(ref, { ref, kind, path });
    };
    const addSource = (value: unknown): string => {
      const { source, key, family } = sourceKey(value);
      const length = lengths.get(family);
      if (length !== undefined && length !== source.byteLength) fail('source-version-conflict');
      lengths.set(family, source.byteLength);
      if (!versions.has(key)) {
        // Every distinct version must eventually produce a path or an unknown.
        // This derived ceiling bounds metadata allocation before finalization.
        if (++totalVersions > MAX_PATHS + MAX_UNKNOWN) fail('metadata-limit');
        versions.set(key, reference('original', key));
      }
      return key;
    };
    const memoryOnly = doc.sourceKind === 'built-in' || doc.sourceKind === 'untitled' ||
      doc.sourceKind === undefined && doc.origin === '内置';

    if (doc.filePath !== undefined) {
      if (locator(doc.filePath)) addPath('document', 'document', doc.filePath);
      else addUnknown('document-invalid-locator');
    } else if (!doc.structured && doc.assetRoot !== undefined) {
      if (locator(doc.assetRoot) && typeof doc.name === 'string' && doc.name &&
          !hasControl(doc.name) && !/[\\/<>:"|?*]/.test(doc.name) && doc.name !== '.' && doc.name !== '..' && !/[. ]$/.test(doc.name)) {
        const path = doc.assetRoot.replace(/[/\\]+$/, '') + '/' + doc.name;
        if (locator(path)) addPath('document', 'document', path);
        else addUnknown('document-invalid-legacy-locator');
      } else addUnknown('document-invalid-legacy-locator');
    } else if (!doc.structured && !memoryOnly) addUnknown('document-pathless');
    if (doc.missing === true) addUnknown('document-missing');
    // A detached portable copy keeps its exporting path only as provenance.
    // Protect that locator without turning it into a writable association.
    if (doc.sourceKind === 'imported' && locator(doc.importedPath)) addPath('import-origin', 'document', doc.importedPath);
    if (locator(doc.portableSource?.filePath)) addPath('portable-origin', 'document', doc.portableSource.filePath);
    if(doc.pendingSave) {
      validatePendingSave(doc.pendingSave);
      if(locator(doc.pendingSave.targetPath))addPath('pending-save:'+doc.pendingSave.requestId,'document',doc.pendingSave.targetPath);
      else addUnknown('pending-save-invalid-locator');
      addUnknown('pending-save-outcome-unknown');
    }
    validateDocumentAssociation(doc);
    validatePlainVersionHistory(doc);
    for (const version of [...(doc.plainHistory?.entries ?? []), ...(doc.plainHistory?.pending ? [doc.plainHistory.pending] : [])]) {
      if (version.source.filePath) {
        if (locator(version.source.filePath)) addPath('plain-history:' + version.id, 'document', version.source.filePath);
        else addUnknown('plain-history-invalid-locator');
      }
      for (const reason of version.source.unknown) addUnknown('plain-history:' + reason);
      if (version.source.assetRoot) addUnknown('plain-history-assets-unverified');
    }
    const draftSource = doc.association?.draftSource;
    if (draftSource) {
      if (draftSource.filePath) {
        if (locator(draftSource.filePath)) addPath('draft-source:' + draftSource.id, 'document', draftSource.filePath);
        else addUnknown('draft-source-invalid-locator');
      }
      for (const reason of draftSource.unknown) addUnknown('draft-source:' + reason);
    }
    const transfer = doc.association?.transfer;
    if (transfer) {
      for (const [index, path] of transfer.paths.entries()) {
        if (locator(path)) addPath('transfer:' + transfer.id + ':' + index, 'document', path);
        else addUnknown('transfer-invalid-locator');
      }
      for (const reason of transfer.unknown) addUnknown('transfer:' + reason);
    }

    for (const snapshot of draftSnapshots(doc.structured))
      if (snapshot) for (const source of array(snapshot.sources)) retained.add(addSource(source));
    if (doc.formatSource) retained.add(addSource(doc.formatSource.source));
    const recognition = doc.recognition;
    if (recognition) {
      if (!doc.structured) addUnknown('structure-unverified');
      addSource(recognition.spec?.source);
      if (recognition.task) addSource(recognition.task.spec?.source);
      for (const page of array(recognition.accepted)) addSource(page?.source);
      for (const page of array(recognition.candidates)) addSource(page?.source);
      for (const version of array(recognition.history)) {
        addSource(version?.task?.spec?.source);
        for (const page of array(version?.candidates)) addSource(page?.source);
      }
    }
    for (const link of array(doc.sourceLinks)) {
      if (!link || !['linked', 'missing', 'unchecked'].includes(link.status) || link.sourceId !== link.version?.sourceId)
        fail('invalid-source-link');
      const key = addSource(link.version), ref = versions.get(key)!;
      if (link.path !== undefined) {
        if (locator(link.path)) {
          addPath(ref, 'original', link.path);
          if (link.status === 'linked') linked.add(key);
        } else addUnknown('original-invalid-locator:' + ref);
      }
      if (link.status !== 'linked') addUnknown('original-' + link.status + ':' + ref);
      if (link.observedVersion) {
        const observed = addSource(link.observedVersion);
        if (observed !== key) addUnknown('original-observed-mismatch:' + versions.get(observed)!);
      }
    }
    for (const [key, ref] of versions) {
      if (!linked.has(key)) addUnknown('original-locator-unverified:' + ref);
      if (!retained.has(key)) addUnknown('original-source-unretained:' + ref);
    }
    if (doc.structured && !versions.size && !memoryOnly) addUnknown('original-sources-unverified');

    const assets = options.assetsByOwner?.get(doc.id);
    if (!assets || assets.complete !== true) addUnknown('assets-unverified');
    if (assets) {
      if (!Array.isArray(assets.paths) || typeof assets.complete !== 'boolean') fail('invalid-assets');
      for (const path of assets.paths) {
        // No payload or Markdown parse is needed to form a stable asset ref.
        if (typeof path !== 'string') { addUnknown('asset-invalid-locator'); continue; }
        if (path.length > MAX_PATH_LENGTH) fail('path-length-limit');
        const ref = reference('asset', path);
        if (locator(path)) addPath(ref, 'asset', path);
        else addUnknown('asset-invalid-locator:' + ref);
      }
    }
    owners.push({ ownerId: doc.id,
      paths: [...paths.values()].sort((a, b) => compare(a.ref, b.ref) || compare(a.kind, b.kind) || compare(a.path, b.path)),
      unknown: [...unknown].sort(compare) });
  }
  owners.sort((a, b) => compare(a.ownerId, b.ownerId));
  return { owners, complete: totalUnknown === 0 };
}

/** Combine independent roots before admission; equal paths never merge owners. */
export function mergeOutputSourceManifests(manifests: readonly OutputSourceManifest[]): OutputSourceManifest {
  if (!Array.isArray(manifests) || manifests.length > MAX_OWNERS) fail('invalid-manifests');
  const owners: OutputSourceOwner[] = [], ids = new Set<string>();
  let paths = 0, unknown = 0, complete = true;
  const nativeText = (value: unknown, maximum: number): value is string => identifier(value, maximum) &&
    !Array.from(value).some(char => { const code = char.charCodeAt(0); return code >= 127 && code <= 159; });
  for (const manifest of manifests) {
    if (!object(manifest) || !Array.isArray(manifest.owners) || typeof manifest.complete !== 'boolean') fail('invalid-manifest');
    if (owners.length + manifest.owners.length > MAX_OWNERS) fail('owner-limit');
    complete &&= manifest.complete;
    for (const owner of manifest.owners) {
      if (!object(owner) || Object.keys(owner).length !== 3 || !nativeText(owner.ownerId, 128) ||
          !Array.isArray(owner.paths) || !Array.isArray(owner.unknown)) fail('invalid-owner');
      if (ids.has(owner.ownerId)) fail('duplicate-owner');
      ids.add(owner.ownerId);
      if ((paths += owner.paths.length) > MAX_PATHS) fail('path-limit');
      if ((unknown += owner.unknown.length) > MAX_UNKNOWN) fail('unknown-limit');
      const references = new Set<string>(), reasons = new Set<string>();
      const copyPaths: OutputSourcePath[] = owner.paths.map(item => {
        if (!object(item) || Object.keys(item).length !== 3 || !nativeText(item.ref, 256) || typeof item.kind !== 'string' ||
            !['document', 'original', 'asset'].includes(item.kind) || !nativeText(item.path, MAX_PATH_LENGTH) || !locator(item.path)) fail('invalid-path');
        if (references.has(item.ref)) fail('duplicate-ref');
        references.add(item.ref);
        return { ref: item.ref, kind: item.kind as OutputSourcePath['kind'], path: item.path };
      });
      const copyUnknown: string[] = owner.unknown.map(reason => {
        if (!nativeText(reason, 256) || reasons.has(reason)) fail('invalid-unknown');
        reasons.add(reason); return reason;
      });
      if (manifest.complete && copyUnknown.length) fail('invalid-completeness');
      owners.push({ ownerId: owner.ownerId,
        paths: copyPaths.sort((a, b) => compare(a.ref, b.ref) || compare(a.kind, b.kind) || compare(a.path, b.path)),
        unknown: copyUnknown.sort(compare) });
    }
  }
  owners.sort((a, b) => compare(a.ownerId, b.ownerId));
  return { owners, complete: complete && unknown === 0 };
}
