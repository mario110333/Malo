import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { ReaderDocument } from '../lib/documents';
import type { ReaderStorage } from '../lib/reader-storage';

const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const modules = {
  storage: url('lib/reader-storage.ts'), association: url('lib/document-association.ts'),
  backup: url('lib/library-backup.ts'), manifest: url('lib/output-source-manifest.ts'),
};
type Disk = { documents: ReaderDocument[]; metadata: { revision: number; documentOrder: string[] }; backups: unknown[]; backupKeys: IDBValidKey[] };
type Harness = {
  base: string; databases: string[]; legacyKeys: string[]; readers: ReaderStorage[]; events: unknown[];
  storage: typeof import('../lib/reader-storage'); association: typeof import('../lib/document-association');
  backup: typeof import('../lib/library-backup'); manifest: typeof import('../lib/output-source-manifest');
  document: () => ReaderDocument; reader: (suffix?: string) => ReaderStorage; disk: (name?: string) => Promise<Disk>;
};
type HarnessWindow = Window & { associationStorageHarness: Harness };
const pageErrors = new WeakMap<Page, string[]>();
const saveResult = (info: TestInfo, value: unknown) => writeFile(info.outputPath('result.json'), JSON.stringify(value, null, 2));

test.beforeEach(async ({ page }) => {
  const errors: string[] = []; pageErrors.set(page, errors); page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__association_storage__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated association storage</title>' }));
  await page.goto('/__association_storage__');
  await expect(page.locator('main')).toHaveCount(0);
  await page.evaluate(async urls => {
    const storage = await import(/* @vite-ignore */ urls.storage) as typeof import('../lib/reader-storage');
    const association = await import(/* @vite-ignore */ urls.association) as typeof import('../lib/document-association');
    const backup = await import(/* @vite-ignore */ urls.backup) as typeof import('../lib/library-backup');
    const manifest = await import(/* @vite-ignore */ urls.manifest) as typeof import('../lib/output-source-manifest');
    const base = 'malo-library-test-association-' + crypto.randomUUID();
    const harness: Harness = {
      base, databases: [], legacyKeys: [], readers: [], events: [], storage, association, backup, manifest,
      document: () => ({
        id: 'human', name: 'human.md', content: '# B baseline\r\n\r\nSaved original 😀', draft: '# Human draft\r\n\r\nKEEP HUMAN 😀',
        origin: '本地导入', addedAt: 1, sourceKind: 'local', filePath: 'D:\\association-fixture\\B\\human.md', assetRoot: 'D:\\association-fixture\\B', fileVersion: 'b-version',
        association: { schema: 1, generation: 'generation-b', draftSource: { id: 'context-a', generation: 'generation-a', filePath: 'D:\\association-fixture\\A\\human.md', assetRoot: 'D:\\association-fixture\\A', unknown: [] }, transfer: { id: 'operation-ab', fromGeneration: 'generation-a', toGeneration: 'generation-b', paths: ['D:\\association-fixture\\A\\human.md', 'D:\\association-fixture\\B\\human.md'], unknown: [] } },
      }),
      reader(suffix = '') {
        const databaseName = base + suffix, legacyKey = databaseName + '-legacy';
        if (!databaseName.startsWith('malo-library-test-')) throw new Error('test-database-scope');
        if (!harness.databases.includes(databaseName)) { harness.databases.push(databaseName); harness.legacyKeys.push(legacyKey); localStorage.setItem(legacyKey, JSON.stringify({ imported: [] })); }
        const reader = new storage.ReaderStorage({ databaseName, legacyKey }); harness.readers.push(reader); return reader;
      },
      disk(name = base) {
        if (!harness.databases.includes(name)) throw new Error('test-database-scope');
        return new Promise<Disk>((resolve, reject) => {
          const open = indexedDB.open(name);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result, tx = db.transaction(['documents', 'metadata', 'backups'], 'readonly');
            const documents = tx.objectStore('documents').getAll(), metadata = tx.objectStore('metadata').get('state'), backups = tx.objectStore('backups').getAll(), keys = tx.objectStore('backups').getAllKeys();
            tx.oncomplete = () => { db.close(); resolve({ documents: documents.result, metadata: metadata.result, backups: backups.result, backupKeys: keys.result }); };
            tx.onabort = () => { db.close(); reject(tx.error); };
          };
        });
      },
    };
    Object.assign(window, { associationStorageHarness: harness });
  }, modules);
});

test.afterEach(async ({ page }, info) => {
  const cleanup = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).associationStorageHarness;
    if (!h) return { skipped: 'setup failed before harness creation' };
    for (const reader of h.readers) reader.close();
    const deleted: string[] = [];
    for (const name of h.databases) {
      if (!name.startsWith(h.base) || !name.startsWith('malo-library-test-')) throw new Error('refuse-test-database-cleanup');
      await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(name); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('test-database-still-open:' + name)); });
      deleted.push(name);
    }
    for (const key of h.legacyKeys) localStorage.removeItem(key);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const databases = await indexedDB.databases(), locks = await navigator.locks.query();
    return { deleted, remaining: databases.filter(db => db.name?.startsWith(h.base)).map(db => db.name), locks: locks.held?.filter(lock => lock.name?.includes(h.base)), legacyRemaining: h.legacyKeys.filter(key => localStorage.getItem(key) !== null), events: h.events };
  });
  await writeFile(info.outputPath('cleanup.json'), JSON.stringify({ ...cleanup, pageErrors: pageErrors.get(page) }, null, 2));
  if ('remaining' in cleanup) { expect(cleanup.remaining).toEqual([]); expect(cleanup.locks).toEqual([]); expect(cleanup.legacyRemaining).toEqual([]); }
  expect(pageErrors.get(page)).toEqual([]);
});

test('save and barrier capture nested association before yielding and detect a second save of the same document object', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).associationStorageHarness, storage = h.reader();
    await storage.load();
    const doc = h.document(), snapshot = { imported: [doc], activeId: doc.id }, firstExpected = structuredClone(doc);
    const saving = storage.save(snapshot);
    doc.association!.transfer!.paths.push('D:\\association-fixture\\after-save-call.md');
    doc.association!.draftSource!.assetRoot = 'D:\\association-fixture\\after-save-call';
    doc.association!.draftSource!.unknown.push('changed-after-admission');
    await saving;
    const first = await h.disk(); h.events.push({ step: 'first-save', first });
    const secondExpected = structuredClone(doc);
    await storage.save(snapshot); // Same doc and snapshot identities; only nested association changed.
    const second = await h.disk(); h.events.push({ step: 'same-object-second-save', second });
    const barrierExpected = structuredClone(doc), barrier = storage.barrier(snapshot);
    doc.association!.transfer!.paths.push('D:\\association-fixture\\after-barrier-call.md');
    doc.association!.draftSource!.filePath = 'D:\\association-fixture\\after-barrier-call.md';
    await barrier;
    const third = await h.disk(); storage.close();
    const reopened = h.reader(), restored = await reopened.load(); reopened.close();
    return { firstExpected, first, secondExpected, second, barrierExpected, third, restored, inputNow: doc };
  });
  await saveResult(info, result);
  expect(result.first.documents).toEqual([result.firstExpected]);
  expect(result.second.documents).toEqual([result.secondExpected]);
  expect(result.third.documents).toEqual([result.barrierExpected]);
  expect(result.second.documents[0].association).not.toEqual(result.first.documents[0].association);
  expect(result.second.metadata.revision).toBe(result.first.metadata.revision + 1);
  expect(result.restored.imported).toEqual([result.barrierExpected]);
  expect(result.restored.imported[0].draft).toBe(result.firstExpected.draft);
  expect(result.inputNow.association).not.toEqual(result.third.documents[0].association);
});

test('schedule captures admission metadata and barrier commits the queued old transfer before S2 without resurrecting it after reopen', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).associationStorageHarness, storage = h.reader();
    await storage.load();
    const doc = h.document(), s1Expected = structuredClone(doc), committed: ReaderDocument[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- Restored in finally and called with the actual store through apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.transaction.db.name === h.base && this.name === 'documents') { const row = structuredClone(args[0]) as ReaderDocument; this.transaction.addEventListener('complete', () => committed.push(row)); }
      return request;
    };
    try {
      const scheduled = storage.schedule({ imported: [doc], activeId: doc.id });
      doc.association!.transfer!.paths.push('D:\\association-fixture\\after-schedule-call.md');
      doc.association!.draftSource!.assetRoot = 'D:\\association-fixture\\after-schedule-call';
      const final = h.association.finishDocumentAssociation({ ...structuredClone(s1Expected), draft: '# S2 human draft 😀' }, 'operation-ab', 'generation-b');
      const s2Expected = structuredClone(final), barrier = storage.barrier({ imported: [final], activeId: final.id });
      final.association!.draftSource!.assetRoot = 'D:\\association-fixture\\after-S2-admission';
      await Promise.all([scheduled, barrier]);
      await new Promise<void>(resolve => setTimeout(resolve, 180)); // Past the original 120ms scheduled deadline.
      const disk = await h.disk(); h.events.push({ committed, disk }); storage.close();
      const reopened = h.reader(), restored = await reopened.load(); reopened.close();
      return { s1Expected, s2Expected, committed, disk, restored };
    } finally { IDBObjectStore.prototype.put = put; }
  });
  await saveResult(info, result);
  expect(result.committed).toEqual([result.s1Expected, result.s2Expected]);
  expect(result.disk.documents).toEqual([result.s2Expected]);
  expect(result.restored.imported).toEqual([result.s2Expected]);
  expect(result.restored.imported[0].association?.transfer).toBeUndefined();
  expect(result.restored.imported[0].association?.draftSource).toEqual(result.s1Expected.association!.draftSource);
  expect(result.restored.imported[0].draft).toBe('# S2 human draft 😀');
});

test('invalid metadata and an actual IDB transaction abort preserve the durable association, draft, metadata and recovery rows', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).associationStorageHarness, storage = h.reader();
    await storage.load(); const doc = h.document(); await storage.save({ imported: [doc], activeId: doc.id });
    const before = await h.disk(), errors: string[] = [], invalidStates: Disk[] = [];
    for (const invalid of [
      { ...structuredClone(doc), association: { ...structuredClone(doc.association!), generation: 'not a valid generation' } },
      { ...structuredClone(doc), draft: undefined },
      { ...structuredClone(doc), association: { ...structuredClone(doc.association!), transfer: { ...structuredClone(doc.association!.transfer!), toGeneration: 'different-generation' } } },
    ]) {
      try { await storage.barrier({ imported: [invalid], activeId: invalid.id }); errors.push('unexpected-success'); }
      catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
      invalidStates.push(await h.disk());
    }
    const candidate = h.association.finishDocumentAssociation({ ...structuredClone(doc), draft: '# SHOULD NOT COMMIT' }, 'operation-ab', 'generation-b');
    // oxlint-disable-next-line typescript/unbound-method -- Restored in finally and called with the actual store through apply.
    const put = IDBObjectStore.prototype.put;
    let aborted = 0;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.transaction.db.name === h.base && this.name === 'metadata') { aborted++; this.transaction.abort(); }
      return request;
    };
    try { await storage.barrier({ imported: [candidate], activeId: candidate.id }); errors.push('unexpected-success'); }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    finally { IDBObjectStore.prototype.put = put; }
    const afterAbort = await h.disk(); h.events.push({ before, errors, aborted, afterAbort }); storage.close();
    const reopened = h.reader(), restored = await reopened.load(); reopened.close();
    return { before, errors, invalidStates, aborted, afterAbort, restored };
  });
  await saveResult(info, result);
  expect(result.errors.slice(0, 3)).toEqual(Array(3).fill('invalid-document-association'));
  expect(result.errors[3]).not.toBe('unexpected-success'); expect(result.errors[3]).toMatch(/abort/i);
  expect(result.aborted).toBe(1);
  for (const disk of result.invalidStates) expect(disk).toEqual(result.before);
  expect(result.afterAbort).toEqual(result.before);
  expect(result.restored.imported).toEqual(result.before.documents);
  expect(result.restored.imported[0].draft).toContain('KEEP HUMAN');
});

test('complete archives strip transfer on export and import while unloaded merges adopt semantic draft context and ignored incoming adds no source', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).associationStorageHarness, doc = h.document(), fixed = structuredClone(doc);
    const exporting = h.backup.createCompleteLibraryBackup({ imported: [doc], activeId: doc.id }, []);
    doc.association!.draftSource!.assetRoot = 'D:\\association-fixture\\after-export-admission';
    const text = await exporting, exported = JSON.parse(text), decoded = await h.backup.readCompleteLibraryBackup(text);
    const foreign = JSON.stringify({ format: 'moonreader-library-backup', version: 3, snapshot: { imported: [fixed] }, resources: [] });
    const imported = await h.backup.readCompleteLibraryBackup(foreign);
    const existing = { ...structuredClone(fixed), id: 'kept-owner', unloaded: true, content: '', draft: undefined, association: { schema: 1 as const, generation: 'placeholder-generation' } };
    let nextId = 0;
    const merged = h.backup.mergeLibraryBackup({ imported: [existing] }, imported.snapshot, () => 'allocated-' + ++nextId);
    const local = { ...structuredClone(fixed), content: '# Local baseline', draft: '# Local human stays', association: { schema: 1 as const, generation: 'local-generation', draftSource: { id: 'context-c', generation: 'generation-c', filePath: 'D:\\association-fixture\\C\\human.md', assetRoot: 'D:\\association-fixture\\C', unknown: [] } } };
    const localExpected = structuredClone(local), ignored = h.backup.mergeLibraryBackup({ imported: [local] }, imported.snapshot, () => 'ignored-' + ++nextId);
    const ignoredManifest = h.manifest.collectOutputSourceManifest(ignored.imported);
    const target = h.reader('-backup'); await target.load(); await target.saveWithResources(merged, imported.resources); target.close();
    const reopened = h.reader('-backup'), restored = await reopened.load(); reopened.close();
    return { fixed, exported, decoded: decoded.snapshot, imported: imported.snapshot, existing, merged, localExpected, ignored, ignoredManifest, restored, inputNow: doc };
  });
  await saveResult(info, result);
  expect(result.exported.version).toBe(3);
  for (const archived of [result.exported.snapshot, result.decoded, result.imported]) {
    expect(archived.imported[0].association.transfer).toBeUndefined();
    expect(archived.imported[0].association.draftSource).toEqual(result.fixed.association!.draftSource);
    expect(archived.imported[0].draft).toBe(result.fixed.draft);
  }
  expect(result.fixed.association!.transfer).toBeDefined();
  expect(result.inputNow.association!.draftSource!.assetRoot).not.toBe(result.fixed.association!.draftSource!.assetRoot);
  expect(result.merged.imported).toHaveLength(1);
  expect(result.merged.imported[0]).toMatchObject({ id: 'kept-owner', unloaded: false, content: result.fixed.content, draft: result.fixed.draft, association: { generation: 'generation-b', draftSource: result.fixed.association!.draftSource } });
  expect(result.merged.imported[0].association?.transfer).toBeUndefined();
  expect(result.existing.unloaded).toBe(true); expect(result.existing.association.generation).toBe('placeholder-generation');
  expect(result.restored.imported).toEqual(result.merged.imported);
  expect(result.ignored.imported).toEqual([result.localExpected]);
  const paths = result.ignoredManifest.owners.flatMap(owner => owner.paths.map(path => path.path));
  expect(paths).toContain(result.localExpected.filePath); expect(paths).toContain(result.localExpected.association.draftSource.filePath);
  expect(paths).not.toContain(result.fixed.association!.draftSource!.filePath);
});
