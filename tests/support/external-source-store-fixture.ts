import { ReaderStorage, type ReaderSnapshot } from '../../lib/reader-storage';
import { createLibraryExternalSourceController } from '../../lib/library-external-sources';
import {
  hashBytes,
  type DraftResource,
} from '../../lib/structured-draft-store';
import { mainLibraryFixture } from './main-library-fixture';
import type { ReaderDocument } from '../../lib/documents';
import * as backup from '../../lib/library-backup';
import { createLibraryRecognitionStore } from '../../lib/library-recognition-store';
import { retainedLibrarySources } from '../../lib/library-structured';

export async function externalSourceStoreFixture() {
  const databaseName =
    'malo-library-test-external-source-' + crypto.randomUUID();
  const stores = new Set<ReaderStorage>();
  const reader = (name = databaseName) => {
    const value = new ReaderStorage({
      databaseName: name,
      legacyKey: 'unused-' + name,
    });
    stores.add(value);
    return value;
  };
  const storage = reader();
  await storage.load();
  const fixture = await mainLibraryFixture();
  let snapshot: ReaderSnapshot = {
    ...fixture.snapshot,
    imported: [
      ...fixture.snapshot.imported,
      {
        id: 'ordinary',
        name: '保留.md',
        content: '# 旧稿',
        draft: '唯一人工草稿',
        addedAt: 1,
        origin: '本地导入',
      },
    ],
  };
  const doc = () => snapshot.imported.find((item) => item.structured)!;
  const recognition = doc().recognition!,
    accepted = structuredClone(recognition.accepted[0]);
  recognition.task = {
    schema: 1,
    id: 'first-recognition',
    revision: 4,
    spec: structuredClone(recognition.spec),
    state: 'completed',
    runId: null,
    pages: [
      {
        pageIndex: 0,
        state: 'complete',
        attempts: 1,
        resultId: accepted.id,
        errorCode: null,
      },
    ],
    createdAt: 1,
    updatedAt: 2,
  };
  recognition.candidates = [accepted];
  doc().structuredView = {
    schema: 1,
    materialId: doc().id,
    mode: 'proofread',
    source: structuredClone(recognition.spec.source),
    sources: [
      {
        source: structuredClone(recognition.spec.source),
        pageIndex: 0,
        scrollTop: 120,
      },
    ],
    selectedBlockId: 'title',
    locationIndex: 0,
    selection: {
      kind: 'text',
      anchor: { blockId: 'title', offset: 1 },
      head: { blockId: 'title', offset: 4 },
    },
    draftScroll: { normal: 80, proofread: 240 },
    panel: false,
    narrowTab: 'draft',
  };
  const image = async (label: string): Promise<File> => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 500;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 400, 500);
    context.fillStyle = '#222';
    context.font = '22px Arial';
    context.fillText(label, 20, 80);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((value) => resolve(value!), 'image/png'),
    );
    return new File([blob], '相同文件名.png', { type: 'image/png' });
  };
  const otherFile = await image('Independent logical source');
  const otherResource: DraftResource = {
    id: 'other-original',
    role: 'original',
    mediaType: 'image/png',
    byteVersion: await hashBytes(otherFile),
    bytes: otherFile,
  };
  for (const draft of [doc().structured!.saved, doc().structured!.working])
    if (draft) {
      draft.sources.push({
        sourceId: 'source-other',
        byteVersion: otherResource.byteVersion,
        byteLength: otherFile.size,
        resourceId: otherResource.id,
      });
      draft.resourceIds.push(otherResource.id);
    }
  await storage.saveWithResources(snapshot, [
    ...fixture.resources,
    otherResource,
  ]);
  let pending: Promise<void> = Promise.resolve();
  const exclusive = <T>(work: () => Promise<T>) => {
    const value = pending.then(work);
    pending = value.then(
      () => {},
      () => {},
    );
    return value;
  };
  let publishes = 0;
  const publish = (value: ReaderDocument) => {
    publishes++;
    snapshot = {
      ...snapshot,
      imported: snapshot.imported.map((item) =>
        item.id === value.id ? value : item,
      ),
    };
  };
  const controller = createLibraryExternalSourceController({
    storage,
    read: () => snapshot,
    publish,
    exclusive,
  });
  const writeDoc = async (value: ReaderDocument) => {
    const next = {
      ...snapshot,
      imported: snapshot.imported.map((item) =>
        item.id === value.id ? value : item,
      ),
    };
    await storage.save(next);
    snapshot = next;
  };
  const write = async (
    value: ReaderSnapshot,
    resources: DraftResource[] = [],
  ) => {
    await storage.saveWithResources(value, resources);
    snapshot = value;
  };
  const originalFile = () =>
    new File([fixture.resources[0].bytes], '重新找到.png', {
      type: 'image/png',
    });
  const store = () =>
    createLibraryRecognitionStore(
      {
        read: () => doc().recognition!,
        retainedSources: () => retainedLibrarySources(doc()),
        commit: async (change) => {
          const next = {
            ...doc(),
            recognition: change(structuredClone(doc().recognition!)),
          };
          await writeDoc(next);
          return next.recognition!;
        },
      },
      doc().id,
    );
  return {
    databaseName,
    storage,
    reader,
    controller,
    image,
    originalFile,
    otherFile,
    doc,
    writeDoc,
    write,
    exclusive,
    store,
    backup,
    read: () => snapshot,
    publishes: () => publishes,
    async durable() {
      const target = reader();
      try {
        return await target.load();
      } finally {
        target.close();
      }
    },
    async raw() {
      return new Promise<{
        version: number;
        metadata: unknown;
        documents: ReaderDocument[];
        resources: { id: string; hash: string; size: number }[];
      }>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction(['metadata', 'documents', 'resources']);
          const metadata = tx.objectStore('metadata').get('state'),
            documents = tx.objectStore('documents').getAll(),
            resources = tx.objectStore('resources').getAll();
          tx.oncomplete = () => {
            db.close();
            resolve({
              version: db.version,
              metadata: metadata.result,
              documents: documents.result,
              resources: resources.result.map((resource: DraftResource) => ({
                id: resource.id,
                hash: resource.byteVersion,
                size: resource.bytes.size,
              })),
            });
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
        request.onerror = () => reject(request.error);
      });
    },
    async shutdown() {
      await pending;
      for (const value of stores) value.close();
    },
  };
}
export type ExternalSourceStoreFixture = Awaited<
  ReturnType<typeof externalSourceStoreFixture>
>;
