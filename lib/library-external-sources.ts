import type { ReaderDocument } from './documents';
import {
  validateSourceVersion,
  type SourceVersion,
} from './document-intelligence';
import type { ReaderSnapshot, ReaderStorage } from './reader-storage';
import { draftSnapshots, type DraftResource, type DraftSnapshot } from './structured-draft-store';
import {
  LIBRARY_ORIGINAL_MAX_BYTES,
  LIBRARY_RECOGNITION_MAX_VERSIONS,
  librarySourceVersionKey,
  retainedLibrarySources,
  sameLibrarySourceVersion,
  validateLibrarySourcePath,
  validateStructuredDocument,
} from './library-structured';
export { retainedLibrarySources } from './library-structured';

// A path is an optional, read-only local locator. It never makes a retained
// original writable and is never used as the logical source's identity.
export type LibrarySourceLink = {
  sourceId: string;
  name: string;
  path?: string;
  version: SourceVersion;
  pageCount: number;
  status: 'linked' | 'missing' | 'unchecked';
  checkedAt?: number;
  observedVersion?: SourceVersion;
};
export type LibrarySourceSummary = Omit<LibrarySourceLink, 'pageCount'> & {
  pageCount?: number;
};
export type ExternalSourcePlan = {
  documentId: string;
  sourceId: string;
  name: string;
  path?: string;
  source: SourceVersion;
  pageCount: number;
  sameVersion: boolean;
  previousVersion: SourceVersion;
  previousPageCount?: number;
};
export type ExternalSourceObservation = {
  status: 'linked' | 'missing';
  observedVersion?: SourceVersion;
  expectedLink?: LibrarySourceSummary;
};
export type LibraryExternalSourceHost = {
  storage: ReaderStorage;
  read(): ReaderSnapshot;
  publish(document: ReaderDocument): void;
  exclusive<T>(work: () => Promise<T>): Promise<T>;
};

export function librarySourceLinks(
  doc: ReaderDocument,
): LibrarySourceSummary[] {
  const latest = new Map<string, SourceVersion>();
  for (const source of retainedLibrarySources(doc))
    latest.set(source.sourceId, source);
  const specs = [
    doc.recognition?.spec,
    ...(doc.recognition?.history ?? []).map((item) => item.task.spec),
  ];
  return [...latest].map(([sourceId, last]) => {
    const link = doc.sourceLinks?.find((item) => item.sourceId === sourceId);
    if (link) return structuredClone(link);
    const current = doc.recognition?.spec.source;
    const version = current?.sourceId === sourceId ? current : last;
    const pageCount = specs.find(
      (spec) => spec && sameLibrarySourceVersion(spec.source, version),
    )?.pageCount;
    return {
      sourceId,
      name: doc.name,
      version: {
        sourceId,
        byteVersion: version.byteVersion,
        byteLength: version.byteLength,
      },
      pageCount,
      status: 'unchecked',
    };
  });
}

function sourceFingerprint(doc: ReaderDocument) {
  // Edits may create/remove a working snapshot or owned assets. Only original
  // identity, recognition and link changes invalidate a prepared byte choice.
  return JSON.stringify([
    doc.structured?.id,
    [
      ...new Set(
        draftSnapshots(doc.structured).flatMap(
          (snapshot) =>
            snapshot?.sources.map((source) =>
              JSON.stringify([
                librarySourceVersionKey(source),
                source.resourceId,
              ]),
            ) ?? [],
        ),
      ),
    ].sort((left, right) => left.localeCompare(right)),
    doc.recognition,
    doc.sourceLinks,
  ]);
}
function sourceDocument(host: LibraryExternalSourceHost, id: string) {
  const doc = host.read().imported.find((item) => item.id === id);
  if (!doc?.structured || doc.origin !== '本地导入')
    throw new Error('external-source-target-changed');
  validateStructuredDocument(doc);
  if (doc.locked) throw new Error('external-source-target-locked');
  if (doc.recognition?.task?.state === 'running')
    throw new Error('recognition-engine-busy');
  return doc;
}
function sourceLink(doc: ReaderDocument, sourceId: string) {
  const link = librarySourceLinks(doc).find(
    (item) => item.sourceId === sourceId,
  );
  if (!link) throw new Error('external-source-target-changed');
  return link;
}
function importedWith(snapshot: ReaderSnapshot, doc: ReaderDocument) {
  return {
    ...snapshot,
    imported: snapshot.imported
      .filter((item) => item.origin === '本地导入')
      .map((item) => (item.id === doc.id ? doc : item)),
  };
}
function sameVersionValue(source: SourceVersion) {
  return {
    sourceId: source.sourceId,
    byteVersion: source.byteVersion,
    byteLength: source.byteLength,
  };
}

export function createLibraryExternalSourceController(
  host: LibraryExternalSourceHost,
) {
  type Issued = {
    signature: string;
    fingerprint: string;
    resource?: DraftResource;
    optionsVersion: string;
    kind: 'pdf' | 'image';
    signal?: AbortSignal;
    inFlight: boolean;
    used: boolean;
  };
  const issued = new WeakMap<ExternalSourcePlan, Issued>();
  return {
    async prepare(
      documentId: string,
      sourceId: string,
      file: File,
      path?: string,
      signal?: AbortSignal,
    ): Promise<ExternalSourcePlan> {
      signal?.throwIfAborted();
      if (
        !(file instanceof File) ||
        !/\.(pdf|png|jpe?g|webp)$/i.test(file.name)
      )
        throw new Error('original-source-unsupported');
      if (!file.size || file.size > LIBRARY_ORIGINAL_MAX_BYTES)
        throw new Error('library-original-budget');
      if (path !== undefined) validateLibrarySourcePath(path);
      const initial = sourceDocument(host, documentId),
        previous = sourceLink(initial, sourceId),
        fingerprint = sourceFingerprint(initial);
      const { openOriginalSource } = await import('./original-source');
      const opened = await openOriginalSource(file, {
        sourceId,
        name: file.name,
        signal,
        maxBytes: LIBRARY_ORIGINAL_MAX_BYTES,
      });
      try {
        signal?.throwIfAborted();
        const sameVersion = sameLibrarySourceVersion(
          previous.version,
          opened.source,
        );
        const retained = retainedLibrarySources(initial).find((source) =>
          sameLibrarySourceVersion(source, opened.source),
        );
        if (!sameVersion && !retained) {
          if (
            retainedLibrarySources(initial).filter(
              (source) => source.sourceId === sourceId,
            ).length >= LIBRARY_RECOGNITION_MAX_VERSIONS
          )
            throw new Error('library-source-version-budget');
          await host.storage.checkOriginalIntakeCapacity(file.size);
        }
        if (
          !sameVersion &&
          (initial.recognition?.history?.length ?? 0) + 1 >=
            LIBRARY_RECOGNITION_MAX_VERSIONS &&
          initial.recognition?.task
        )
          throw new Error('recognition-version-budget');
        const { originalRecognitionOptionsVersion } =
          await import('./original-recognition-backend');
        const optionsVersion = await originalRecognitionOptionsVersion({});
        const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const mediaType =
          opened.kind === 'pdf'
            ? 'application/pdf'
            : header[0] === 137
              ? 'image/png'
              : header[0] === 255
                ? 'image/jpeg'
                : 'image/webp';
        const resource =
          sameVersion || retained
            ? undefined
            : {
                id: crypto.randomUUID(),
                role: 'original' as const,
                mediaType,
                byteVersion: opened.source.byteVersion,
                bytes: new Blob([file], { type: mediaType }),
              };
        signal?.throwIfAborted();
        const current = sourceDocument(host, documentId);
        if (sourceFingerprint(current) !== fingerprint)
          throw new Error('external-source-plan-stale');
        const plan: ExternalSourcePlan = Object.freeze({
          documentId,
          sourceId,
          name: file.name,
          ...(path !== undefined ? { path } : {}),
          source: Object.freeze(sameVersionValue(opened.source)),
          pageCount: opened.pageCount,
          sameVersion,
          previousVersion: Object.freeze(sameVersionValue(previous.version)),
          previousPageCount: previous.pageCount,
        });
        issued.set(plan, {
          signature: JSON.stringify(plan),
          fingerprint,
          resource,
          optionsVersion,
          kind: opened.kind,
          signal,
          inFlight: false,
          used: false,
        });
        return plan;
      } finally {
        await opened.dispose();
      }
    },
    async accept(
      plan: ExternalSourcePlan,
      signal?: AbortSignal,
    ): Promise<ReaderDocument> {
      const grant = issued.get(plan);
      if (
        !grant ||
        grant.used ||
        grant.inFlight ||
        grant.signature !== JSON.stringify(plan)
      )
        throw new Error('invalid-external-source-plan');
      grant.signal?.throwIfAborted();
      signal?.throwIfAborted();
      const operationSignal =
        grant.signal && signal
          ? AbortSignal.any([grant.signal, signal])
          : (signal ?? grant.signal);
      grant.inFlight = true;
      try {
        return await host.exclusive(async () => {
          operationSignal?.throwIfAborted();
          const current = sourceDocument(host, plan.documentId);
          if (sourceFingerprint(current) !== grant.fingerprint)
            throw new Error('external-source-plan-stale');
          const previous = sourceLink(current, plan.sourceId);
          if (!sameLibrarySourceVersion(previous.version, plan.previousVersion))
            throw new Error('external-source-plan-stale');
          const now = Date.now();
          const link: LibrarySourceLink = {
            sourceId: plan.sourceId,
            name: plan.name,
            ...(plan.path !== undefined ? { path: plan.path } : {}),
            version: sameVersionValue(plan.source),
            pageCount: plan.pageCount,
            status: 'linked',
            checkedAt: now,
            observedVersion: sameVersionValue(plan.source),
          };
          let next: ReaderDocument = {
            ...current,
            sourceLinks: [
              ...(current.sourceLinks ?? []).filter(
                (item) => item.sourceId !== plan.sourceId,
              ),
              link,
            ],
          };
          if (!plan.sameVersion) {
            const recognition = current.recognition;
            if (
              recognition?.task &&
              (recognition.history?.length ?? 0) + 1 >=
                LIBRARY_RECOGNITION_MAX_VERSIONS
            )
              throw new Error('recognition-version-budget');
            const retained = retainedLibrarySources(current);
            const old = retained.find((item) =>
              sameLibrarySourceVersion(item, plan.source),
            );
            if (
              !old &&
              retained.filter((item) => item.sourceId === plan.sourceId)
                .length >= LIBRARY_RECOGNITION_MAX_VERSIONS
            )
              throw new Error('library-source-version-budget');
            if (grant.resource)
              await host.storage.checkOriginalIntakeCapacity(
                grant.resource.bytes.size,
              );
            const descriptor = old ?? {
              ...plan.source,
              resourceId: grant.resource!.id,
            };
            const append = (
              snapshot: DraftSnapshot | null,
            ): DraftSnapshot | null =>
              !snapshot ||
              snapshot.sources.some((item) =>
                sameLibrarySourceVersion(item, descriptor),
              )
                ? snapshot
                : {
                    ...snapshot,
                    sources: [...snapshot.sources, descriptor],
                    resourceIds: snapshot.resourceIds.includes(
                      descriptor.resourceId,
                    )
                      ? snapshot.resourceIds
                      : [...snapshot.resourceIds, descriptor.resourceId],
                  };
            next = {
              ...next,
              structured: {
                ...current.structured!,
                saved: append(current.structured!.saved),
                working: append(current.structured!.working),
                revision: current.structured!.revision + 1,
              },
            };
            if (recognition) {
              const history = structuredClone(recognition.history ?? []);
              if (recognition.task) {
                const task = structuredClone(recognition.task);
                if (task.state === 'ready' || task.state === 'interrupted')
                  task.state = 'cancelled';
                history.push({
                  task,
                  candidates: structuredClone(recognition.candidates ?? []),
                  options: structuredClone(recognition.options),
                });
              }
              const { digitalText: _oldDigitalText, ...engines } =
                recognition.spec.engines;
              next = {
                ...next,
                recognition: {
                  schema: 1,
                  spec: {
                    ...recognition.spec,
                    source: sameVersionValue(plan.source),
                    pageCount: plan.pageCount,
                    selectedPages: [0],
                    optionsVersion: grant.optionsVersion,
                    engines: {
                      ...engines,
                      ...(grant.kind === 'pdf'
                        ? {
                            digitalText: {
                              id: 'pdfjs-digital-text',
                              version: '6.4.299',
                              modelVersion: 'horizontal-single-column-v1',
                            },
                          }
                        : {}),
                    },
                  },
                  options: {},
                  accepted: structuredClone(recognition.accepted),
                  history,
                },
              };
            }
          }
          validateStructuredDocument(next);
          operationSignal?.throwIfAborted();
          await host.storage.saveWithResources(
            importedWith(host.read(), next),
            grant.resource ? [grant.resource] : [],
            operationSignal,
          );
          // The durable transaction is the point of acceptance. Cancellation
          // after its completion cannot turn committed data into a failed plan.
          grant.used = true;
          host.publish(next);
          return next;
        });
      } finally {
        grant.inFlight = false;
      }
    },
    async observe(
      documentId: string,
      sourceId: string,
      observation: ExternalSourceObservation,
      signal?: AbortSignal,
    ): Promise<ReaderDocument> {
      signal?.throwIfAborted();
      if (
        !observation ||
        !['linked', 'missing'].includes(observation.status) ||
        Object.keys(observation).some(
          (key) => !['status', 'observedVersion', 'expectedLink'].includes(key),
        )
      )
        throw new Error('invalid-library-source-observation');
      const captured = structuredClone(observation);
      if (captured.status === 'linked') {
        validateSourceVersion(captured.observedVersion);
        if (
          captured.observedVersion.sourceId !== sourceId ||
          Object.keys(captured.observedVersion).some(
            (key) => !['sourceId', 'byteVersion', 'byteLength'].includes(key),
          )
        )
          throw new Error('invalid-library-source-observation');
      } else if (captured.observedVersion !== undefined)
        throw new Error('invalid-library-source-observation');
      const initial = sourceDocument(host, documentId),
        fingerprint = sourceFingerprint(initial);
      const initialLink = sourceLink(initial, sourceId);
      if (
        captured.expectedLink &&
        JSON.stringify(captured.expectedLink) !== JSON.stringify(initialLink)
      )
        throw new Error('external-source-plan-stale');
      return host.exclusive(async () => {
        signal?.throwIfAborted();
        const current = sourceDocument(host, documentId);
        if (sourceFingerprint(current) !== fingerprint)
          throw new Error('external-source-plan-stale');
        const previous = sourceLink(current, sourceId);
        if (previous.pageCount === undefined)
          throw new Error('external-source-page-count-unchecked');
        const { observedVersion: _oldObservedVersion, ...withoutObservation } =
          previous;
        const link: LibrarySourceLink = {
          ...withoutObservation,
          pageCount: previous.pageCount,
          status: captured.status,
          checkedAt: Date.now(),
          ...(captured.observedVersion
            ? { observedVersion: captured.observedVersion }
            : {}),
        };
        const next = {
          ...current,
          sourceLinks: [
            ...(current.sourceLinks ?? []).filter(
              (item) => item.sourceId !== sourceId,
            ),
            link,
          ],
        };
        validateStructuredDocument(next);
        await host.storage.saveWithResources(
          importedWith(host.read(), next),
          [],
          signal,
        );
        host.publish(next);
        return next;
      });
    },
  };
}
export type LibraryExternalSourceController = ReturnType<
  typeof createLibraryExternalSourceController
>;
