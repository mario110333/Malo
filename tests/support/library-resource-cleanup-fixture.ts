import { ReaderStorage, type ReaderSnapshot } from '../../lib/reader-storage';
import type { ReaderDocument } from '../../lib/documents';
import {
  hashBytes,
  type DraftResource,
  type DraftSnapshot,
} from '../../lib/structured-draft-store';
import { originalRecognitionOptionsVersion } from '../../lib/original-recognition-backend';
import type {
  RecognitionTask,
  RecognitionTaskSpec,
} from '../../lib/recognition-task-store';
import { taskPage } from './recognition-task-fixture';

export async function createResourceCleanupFixture() {
  const databaseName =
    'malo-library-test-resource-cleanup-' + crypto.randomUUID();
  const storage = new ReaderStorage({
    databaseName,
    legacyKey: 'unused-' + databaseName,
  });
  await storage.load();
  const resources: DraftResource[] = await Promise.all(
    [
      'saved-original',
      'working-original',
      'orphan-original',
      'saved-image',
      'working-image',
      'shared-image',
      'orphan-image',
    ].map(async (id) => {
      const bytes = new Blob(['immutable fixture bytes: ' + id]);
      return {
        id,
        role: id.endsWith('original')
          ? ('original' as const)
          : ('owned' as const),
        mediaType: id.endsWith('original') ? 'application/pdf' : 'image/png',
        byteVersion: await hashBytes(bytes),
        bytes,
      };
    }),
  );
  const asset = (id: string) =>
    resources.find((resource) => resource.id === id)!;
  const source = (id: string) => ({
    sourceId: id + '-source',
    byteVersion: asset(id).byteVersion,
    byteLength: asset(id).bytes.size,
    resourceId: id,
  });
  const draft = (
    materialId: string,
    resourceIds: string[],
    originals: string[],
    text: string,
  ): DraftSnapshot => ({
    content: {
      schema: 1,
      materialId,
      blocks: text
        ? [
            {
              id: materialId + '-paragraph',
              kind: 'paragraph',
              text,
              provenance: 'manual',
              sources: [],
              review: 'reviewed',
            },
          ]
        : [],
    },
    resourceIds,
    sources: originals.map(source),
  });
  const document = (
    id: string,
    saved: DraftSnapshot,
    working: DraftSnapshot | null = null,
  ): ReaderDocument => ({
    id,
    name: id,
    content: '',
    origin: '本地导入',
    addedAt: 1,
    structured: {
      schema: 1,
      id: id + '-draft',
      materialId: id,
      revision: 1,
      saved,
      working,
      savedAt: 1,
      updatedAt: 1,
    },
  });
  const saved = draft(
    'human',
    ['saved-original', 'saved-image', 'shared-image'],
    ['saved-original'],
    '人工保存稿 😀',
  );
  const working = draft(
    'human',
    ['saved-original', 'working-original', 'working-image', 'shared-image'],
    ['saved-original', 'working-original'],
    '人工唯一工作稿 😀',
  );
  const human = document('human', saved, working);
  const options = {
    preferDigitalText: false,
    scale: 2,
    rotation: 0 as const,
    maxPixels: 4_000_000,
  };
  const { resourceId: _resourceId, ...version } = source('saved-original');
  const spec: RecognitionTaskSpec = {
    materialId: human.id,
    source: version,
    pageCount: 1,
    selectedPages: [0],
    optionsVersion: await originalRecognitionOptionsVersion(options),
    engines: { ocr: { id: 'fixture', version: '1', modelVersion: 'fixed' } },
  };
  const recognitionVersion = (id: string) => {
    const page = taskPage({
      spec,
      taskId: id,
      pageIndex: 0,
      resultId: id + '-candidate',
    });
    const task: RecognitionTask = {
      schema: 1,
      id,
      revision: 1,
      spec: structuredClone(spec),
      state: 'completed',
      runId: null,
      pages: [
        {
          pageIndex: 0,
          state: 'complete',
          attempts: 1,
          resultId: page.id,
          errorCode: null,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    };
    return { task, candidates: [page], options };
  };
  const current = recognitionVersion('current'),
    history = recognitionVersion('history');
  human.recognition = {
    schema: 1,
    spec,
    options,
    task: current.task,
    candidates: current.candidates,
    history: [history],
    accepted: [structuredClone(history.candidates[0])],
  };
  const shared = document(
    'shared',
    draft('shared', ['shared-image'], [], '共用资源资料'),
  );
  const plain: ReaderDocument = {
    id: 'plain',
    name: '保留.md',
    content: '# 保存\r\n原文 😀',
    draft: '# 未保存\r\n旧草稿 😀',
    origin: '本地导入',
    addedAt: 1,
    filePath: 'D:\\unchanged.md',
    fileVersion: 'old-version',
  };
  const snapshot: ReaderSnapshot = {
    imported: [human, shared, plain],
    activeId: human.id,
    annotations: [
      {
        id: 'note',
        documentId: plain.id,
        color: 'yellow',
        note: '保留批注',
        createdAt: 1,
        anchor: {
          quote: '原文',
          prefix: '',
          suffix: ' 😀',
          start: 6,
          fingerprint: 'fixture',
          occurrences: 1,
        },
      },
    ],
  };
  const orphan = document(
    'removed',
    draft(
      'removed',
      ['orphan-original', 'orphan-image'],
      ['orphan-original'],
      '已移除资料',
    ),
  );
  await storage.saveWithResources(
    { ...snapshot, imported: [...snapshot.imported, orphan] },
    resources,
  );
  await storage.save(snapshot);
  return { databaseName, storage, snapshot, resources, orphan, human, plain };
}

export async function withCleanupDatabase<T>(
  name: string,
  mode: IDBTransactionMode,
  action: (tx: IDBTransaction) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result,
        tx = db.transaction(
          ['documents', 'metadata', 'resources', 'backups'],
          mode,
        );
      let finish: () => T;
      try {
        finish = action(tx);
      } catch (error) {
        tx.abort();
        db.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => {
        db.close();
        resolve(finish());
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('fixture-transaction-aborted'));
      };
      tx.onerror = () => {};
    };
  });
}

export function readCleanupDisk(name: string) {
  return withCleanupDatabase(name, 'readonly', (tx) => {
    const metadata = tx.objectStore('metadata').get('state');
    const documents = tx.objectStore('documents').getAll();
    const resources = tx.objectStore('resources').getAll();
    const backups = tx.objectStore('backups').getAll();
    const backupKeys = tx.objectStore('backups').getAllKeys();
    return () => ({
      metadata: metadata.result as { revision: number; schemaVersion: number },
      documents: documents.result as ReaderDocument[],
      resources: resources.result as DraftResource[],
      backups: backups.result as unknown[],
      backupKeys: backupKeys.result,
    });
  });
}
