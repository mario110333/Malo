import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { ReaderDocument } from '../lib/documents';
import type { ReaderStorage } from '../lib/reader-storage';

const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const modules = { storage: url('lib/reader-storage.ts'), roots: url('lib/library-backup-roots.ts'), sources: url('lib/library-backup-sources.ts'), manifest: url('lib/output-source-manifest.ts'), cleanup: url('tests/support/library-resource-cleanup-fixture.ts') };
type BackupRow = { key: IDBValidKey; value: unknown };
type Disk = { documents: ReaderDocument[]; metadata: { revision: number }; backups: unknown[]; keys: IDBValidKey[] };
type Harness = {
  base: string; names: string[]; keys: string[]; readers: ReaderStorage[];
  storage: typeof import('../lib/reader-storage'); roots: typeof import('../lib/library-backup-roots'); sources: typeof import('../lib/library-backup-sources'); manifest: typeof import('../lib/output-source-manifest');
  doc: () => ReaderDocument; reader: (suffix?: string) => ReaderStorage;
  put: (rows: BackupRow[], name?: string) => Promise<void>; disk: (name?: string) => Promise<Disk>;
};
type HarnessWindow = Window & { backupSources: Harness };
const pageErrors = new WeakMap<Page, string[]>();
const saveResult = (info: TestInfo, value: unknown) => writeFile(info.outputPath('result.json'), JSON.stringify(value, null, 2));
test.beforeEach(async ({ page }) => {
  const errors: string[] = []; pageErrors.set(page, errors); page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__backup_sources__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated backup sources</title>' }));
  await page.goto('/__backup_sources__'); await expect(page.locator('main')).toHaveCount(0);
  await page.evaluate(async urls => {
    const storage = await import(/* @vite-ignore */ urls.storage) as typeof import('../lib/reader-storage');
    const roots = await import(/* @vite-ignore */ urls.roots) as typeof import('../lib/library-backup-roots');
    const sources = await import(/* @vite-ignore */ urls.sources) as typeof import('../lib/library-backup-sources');
    const manifest = await import(/* @vite-ignore */ urls.manifest) as typeof import('../lib/output-source-manifest');
    const base = 'malo-library-test-backup-sources-' + crypto.randomUUID();
    const h: Harness = {
      base, names: [], keys: [], readers: [], storage, roots, sources, manifest,
      doc: () => ({ id: 'human', name: 'human.md', content: 'SAVED_SECRET', draft: 'HUMAN_SECRET', origin: '本地导入', addedAt: 1, sourceKind: 'local',
        filePath: 'D:\\backup-fixture\\B\\human.md', assetRoot: 'D:\\backup-fixture\\B',
        association: { schema: 1, generation: 'b', draftSource: { id: 'draft-a', generation: 'a', filePath: 'D:\\backup-fixture\\A\\human.md', assetRoot: 'D:\\backup-fixture\\A', unknown: [] },
          transfer: { id: 'old-transfer', fromGeneration: 'a', toGeneration: 'b', paths: ['D:\\backup-fixture\\transfer-only.md'], unknown: ['old-executable-debt'] } } }),
      reader(suffix = '') {
        const name = base + suffix, key = name + '-legacy';
        if (!h.names.includes(name)) { h.names.push(name); h.keys.push(key); localStorage.setItem(key, JSON.stringify({ imported: [] })); }
        const value = new storage.ReaderStorage({ databaseName: name, legacyKey: key }); h.readers.push(value); return value;
      },
      put(rows, name = base) {
        if (!h.names.includes(name)) throw new Error('unowned-test-database');
        return new Promise<void>((resolve, reject) => {
          const open = indexedDB.open(name); open.onerror = () => reject(open.error);
          open.onsuccess = () => { const db = open.result, tx = db.transaction('backups', 'readwrite'), store = tx.objectStore('backups'); store.clear(); for (const row of rows) store.put(row.value, row.key);
            tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => { db.close(); reject(tx.error); }; };
        });
      },
      disk(name = base) {
        if (!h.names.includes(name)) throw new Error('unowned-test-database');
        return new Promise<Disk>((resolve, reject) => {
          const open = indexedDB.open(name); open.onerror = () => reject(open.error);
          open.onsuccess = () => { const db = open.result, tx = db.transaction(['documents', 'metadata', 'backups'], 'readonly');
            const documents = tx.objectStore('documents').getAll(), metadata = tx.objectStore('metadata').get('state'), backups = tx.objectStore('backups').getAll(), keys = tx.objectStore('backups').getAllKeys();
            tx.oncomplete = () => { db.close(); resolve({ documents: documents.result, metadata: metadata.result, backups: backups.result, keys: keys.result }); }; tx.onabort = () => { db.close(); reject(tx.error); }; };
        });
      },
    };
    Object.assign(window, { backupSources: h });
  }, modules);
});
test.afterEach(async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).backupSources;
    if (!h) return { setupIncomplete: true };
    h.readers.forEach(reader => reader.close());
    const deleted: string[] = [];
    for (const name of h.names) {
      if (!name.startsWith('malo-library-test-')) throw new Error('refuse-database-cleanup');
      await new Promise<void>((resolve, reject) => { const request = indexedDB.deleteDatabase(name); request.onsuccess = () => resolve(); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('test-database-blocked:' + name)); }); deleted.push(name);
    }
    h.keys.forEach(key => localStorage.removeItem(key)); await new Promise<void>(resolve => setTimeout(resolve, 0));
    const databases = await indexedDB.databases(), locks = await navigator.locks.query();
    return { deleted, remaining: databases.filter(row => h.names.includes(row.name ?? '')).map(row => row.name), locks: locks.held?.filter(lock => h.names.some(name => lock.name?.includes(name))), legacyRemaining: h.keys.filter(key => localStorage.getItem(key) !== null) };
  });
  await writeFile(info.outputPath('cleanup.json'), JSON.stringify({ ...result, pageErrors: pageErrors.get(page) }, null, 2));
  if ('remaining' in result) { expect(result.remaining).toEqual([]); expect(result.locks).toEqual([]); expect(result.legacyRemaining).toEqual([]); }
  expect(pageErrors.get(page)).toEqual([]);
});

test('real backup keys and both branches produce stable independent metadata owners after transaction completion without reading resource stores', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).backupSources, reader = h.reader(); await reader.load();
    const a = h.doc(), b = { ...h.doc(), id: 'second', association: undefined, filePath: 'D:\\backup-fixture\\second.md' };
    await h.put([
      { key: 'snapshot+metadata', value: { snapshot: { imported: [a] }, metadata: { schemaVersion: 3, revision: 7, documentOrder: [a.id] }, createdAt: 1 } },
      { key: 'raw', value: { raw: JSON.stringify({ imported: [a] }), createdAt: 2 } },
      { key: 'both', value: { snapshot: { imported: [a] }, raw: JSON.stringify({ imported: [b] }), createdAt: 3 } },
    ]);
    const before = await h.disk(), events: string[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- Restored in finally, invoked with the actual database.
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) { const names = typeof stores === 'string' ? [stores] : Array.from(stores); const tx = transaction.call(this, stores, mode, options);
      if (this.name === h.base) { events.push('transaction:' + names.join(',')); tx.addEventListener('complete', () => events.push('complete')); } return tx; };
    let first, cached;
    try { first = await reader.readRetainedBackupSources(); events.push('published'); cached = await reader.readRetainedBackupSources(); }
    finally { IDBDatabase.prototype.transaction = transaction; }
    let collision = ''; try { h.manifest.mergeOutputSourceManifests([first, { owners: [{ ownerId: first.owners[0].ownerId, paths: [], unknown: [] }], complete: true }]); } catch (error) { collision = (error as Error).message; }
    return { first, sameCache: first === cached, frozen: Object.isFrozen(first) && Object.isFrozen(first.owners) && first.owners.every(owner => Object.isFrozen(owner) && Object.isFrozen(owner.paths) && owner.paths.every(Object.isFrozen)), events, before, after: await h.disk(), collision };
  });
  await saveResult(info, result);
  expect(result.first.diagnostics).toEqual([]); expect(result.first.owners).toHaveLength(4);
  expect(new Set(result.first.owners.map(owner => owner.ownerId)).size).toBe(4);
  expect(result.first.owners.every(owner => owner.ownerId.length <= 128)).toBe(true);
  expect(result.first.owners.flatMap(owner => owner.paths).some(path => path.path.endsWith('A\\human.md'))).toBe(true);
  expect(result.first.owners.flatMap(owner => owner.paths).some(path => path.path.includes('transfer-only'))).toBe(false);
  expect(result.first.owners.flatMap(owner => owner.unknown).some(reason => reason.includes('old-executable-debt'))).toBe(false);
  expect(JSON.stringify(result.first)).not.toContain('SECRET'); expect(result.first.complete).toBe(false);
  expect(result.sameCache).toBe(true); expect(result.frozen).toBe(true);
  expect(result.events).toEqual(['transaction:backups', 'complete', 'published']); expect(result.after).toEqual(result.before);
  expect(result.collision).toContain('duplicate-owner');
});

test('backup-only commits invalidate the independent cache, queue before reads, and explicit refresh plus reopen discovers external writes', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).backupSources, reader = h.reader(); await reader.load();
    const initial = await reader.readRetainedBackupSources(), diskBefore = await h.disk();
    const doc = h.doc(), expected = structuredClone(doc), snapshot = { imported: [doc] };
    const writing = reader.backupBeforeWorkspaceMigration(snapshot); doc.filePath = 'D:\\mutated-after-admission.md';
    const queued = reader.readRetainedBackupSources(); await writing; const afterWrite = await queued, diskAfter = await h.disk();
    await reader.save({ imported: [expected] }); const afterOrdinarySave = await reader.readRetainedBackupSources();
    const external = { ...h.doc(), id: 'external', association: undefined, filePath: 'D:\\external-backup.md' };
    await h.put([...diskAfter.backups.map((value, index) => ({ key: diskAfter.keys[index], value })), { key: 'external-only', value: { raw: JSON.stringify({ imported: [external] }), createdAt: 4 } }]);
    const stale = await reader.readRetainedBackupSources(), revisionBeforeRefresh = (await h.disk()).metadata.revision;
    const refreshed = await reader.readRetainedBackupSources({ refresh: true }), revisionAfterRefresh = (await h.disk()).metadata.revision;
    reader.close(); const reopened = h.reader(), reloaded = await reopened.load(), recovered = await reopened.readRetainedBackupSources();
    return { initial, afterWrite, diskBefore, diskAfter, afterOrdinarySave, reusedAfterOrdinarySave: afterOrdinarySave === afterWrite, externalNotAutomatic: stale === afterOrdinarySave, refreshed, revisionBeforeRefresh, revisionAfterRefresh, recovered, reloaded, expected };
  });
  await saveResult(info, result);
  expect(result.initial.owners).toEqual([]); expect(result.initial.complete).toBe(true);
  expect(result.afterWrite.owners).toHaveLength(1); expect(result.afterWrite.revision).toBeGreaterThan(result.initial.revision);
  expect(result.diskAfter.metadata.revision).toBe(result.diskBefore.metadata.revision);
  expect(JSON.stringify(result.afterWrite)).not.toContain('mutated-after-admission');
  expect(result.reusedAfterOrdinarySave).toBe(true); expect(result.externalNotAutomatic).toBe(true);
  expect(result.refreshed.owners).toHaveLength(2); expect(result.refreshed.revision).toBeGreaterThan(result.afterWrite.revision);
  expect(result.revisionAfterRefresh).toBe(result.revisionBeforeRefresh);
  expect(result.recovered.owners).toEqual(result.refreshed.owners); expect(result.reloaded.imported).toEqual([result.expected]);
});

test('bad envelopes never become an empty library and retain known paths while explicit empty legacy forms recover', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).backupSources, reader = h.reader(); await reader.load(); const doc = h.doc(); await reader.save({ imported: [doc] });
    await h.put([{ key: 'known', value: { snapshot: { imported: [doc] }, createdAt: 1 } }]); const known = await reader.readRetainedBackupSources();
    const durable = (await h.disk()).documents, cases = [
      { key: 'bad', value: { raw: '{broken', createdAt: 1 } },
      { key: 'bad', value: { snapshot: { schemaVersion: 3, revision: 1, documentOrder: ['lost'] }, createdAt: 1 } },
      { key: 'bad', value: { snapshot: { imported: [], unknownFormat: true }, createdAt: 1 } },
      { key: 'bad', value: { snapshot: { imported: [doc] }, metadata: { schemaVersion: 3, revision: 1, documentOrder: [] }, createdAt: 1 } },
      { key: 'bad', value: { snapshot: { imported: [doc] }, raw: '{bad-second-branch', createdAt: 1 } },
      { key: 'bad', value: { snapshot: { imported: [doc] }, createdAt: -1 } },
      { key: 17, value: { raw: '{}', createdAt: 1 } },
    ];
    const failures = [];
    for (const row of cases) { await h.put([row]); const before = await h.disk(), source = await reader.readRetainedBackupSources({ refresh: true }); failures.push({ source, unchanged: JSON.stringify(before) === JSON.stringify(await h.disk()) }); }
    const cold = h.reader('-cold'); await cold.load(); await h.put([cases[0]], h.base + '-cold'); const withoutCache = await cold.readRetainedBackupSources();
    const recovered = [];
    for (const value of [{ raw: '{}', createdAt: 1 }, { snapshot: { imported: [] }, createdAt: 1 }, { raw: JSON.stringify({ settings: { theme: 'light' } }), createdAt: 1 }]) { await h.put([{ key: 'empty', value }]); recovered.push(await reader.readRetainedBackupSources({ refresh: true })); }
    return { known, failures, withoutCache, recovered, durable, after: (await h.disk()).documents };
  });
  await saveResult(info, result);
  for (const item of result.failures) { expect(item.source.complete).toBe(false); expect(item.source.diagnostics).toHaveLength(1); expect(item.unchanged).toBe(true); expect(item.source.owners).toHaveLength(2); expect(item.source.owners.find(owner => owner.ownerId === result.known.owners[0].ownerId)).toEqual(result.known.owners[0]); }
  expect(result.withoutCache.complete).toBe(false); expect(result.withoutCache.owners).toHaveLength(1); expect(result.withoutCache.owners[0].unknown).toEqual(['retained-backup-sources-unverified']);
  for (const item of result.recovered) { expect(item.owners).toEqual([]); expect(item.complete).toBe(true); expect(item.diagnostics).toEqual([]); }
  expect(result.after).toEqual(result.durable);
});

test('readonly transaction abort cannot publish candidate roots and hard document and UTF8 budgets never truncate a candidate', async ({ page }, info) => {
  const result = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).backupSources, reader = h.reader(); await reader.load(); const doc = h.doc();
    await h.put([{ key: 'known', value: { snapshot: { imported: [doc] }, createdAt: 1 } }]); const known = await reader.readRetainedBackupSources();
    const replacement = { ...doc, id: 'new', association: undefined, filePath: 'D:\\candidate-not-committed-to-cache.md' };
    await h.put([{ key: 'new', value: { snapshot: { imported: [replacement] }, createdAt: 1 } }]);
    // oxlint-disable-next-line typescript/unbound-method -- Restored in finally and invoked with the actual object store.
    const openCursor = IDBObjectStore.prototype.openCursor;
    IDBObjectStore.prototype.openCursor = function (...args) { const request = openCursor.apply(this, args); const tx = this.transaction;
      if (tx.db.name === h.base && this.name === 'backups') request.addEventListener('success', () => { if (!request.result) tx.abort(); }); return request; };
    let aborted;
    try { aborted = await reader.readRetainedBackupSources({ refresh: true }); } finally { IDBObjectStore.prototype.openCursor = openCursor; }
    const valid = await reader.readRetainedBackupSources({ refresh: true });
    const tooMany = Array.from({ length: 4096 }, (_, index) => ({ id: 'doc-' + index, name: 'empty.md', content: '', origin: '本地导入', addedAt: 1, sourceKind: 'local', filePath: 'D:\\budget\\' + index + '.md' }));
    await h.put([{ key: 'over-budget', value: { snapshot: { imported: tooMany }, createdAt: 1 } }]); const overBudget = await reader.readRetainedBackupSources({ refresh: true });
    const raw = JSON.stringify({ imported: [], settings: { note: 'UTF8 😀 汉字' } }), bytes = new TextEncoder().encode(raw).length;
    const exactBudget = h.roots.createLibraryBackupRootBudget({ maxBytes: bytes }); h.roots.readLibraryBackupRoots('', { raw, createdAt: 0 }, h.storage.validateSnapshot, exactBudget);
    const budgetErrors = [];
    for (const run of [() => h.roots.readLibraryBackupRoots('', { raw, createdAt: 0 }, h.storage.validateSnapshot, h.roots.createLibraryBackupRootBudget({ maxBytes: bytes - 1 })),
      () => h.roots.createLibraryBackupRootBudget({ maxBytes: 100 * 1024 * 1024 + 1 })]) { try { run(); budgetErrors.push('unexpected-success'); } catch (error) { budgetErrors.push((error as Error).message); } }
    return { known, aborted, valid, overBudget, bytes, countedBytes: exactBudget.bytes, budgetErrors };
  });
  await saveResult(info, result);
  expect(result.aborted.complete).toBe(false); expect(result.aborted.owners.find(owner => owner.ownerId === result.known.owners[0].ownerId)).toEqual(result.known.owners[0]); expect(JSON.stringify(result.aborted)).not.toContain('candidate-not-committed-to-cache');
  expect(result.valid.diagnostics).toEqual([]); expect(JSON.stringify(result.valid)).toContain('candidate-not-committed-to-cache');
  expect(result.overBudget.complete).toBe(false); expect(result.overBudget.diagnostics.join(' ')).toContain('document-budget'); expect(result.overBudget.owners.find(owner => owner.ownerId === result.valid.owners[0].ownerId)).toEqual(result.valid.owners[0]); expect(result.overBudget.owners).toHaveLength(2);
  expect(result.countedBytes).toBe(result.bytes); expect(result.budgetErrors).toEqual(['library-backup-roots-byte-budget', 'library-backup-roots-invalid-budget']);
});

test('shared envelope validation keeps normal cleanup resource protection and damaged-backup fail-closed behavior', async ({ page }, info) => {
  const result = await page.evaluate(async urls => {
    const h = (window as unknown as HarnessWindow).backupSources;
    const fixtureModule = await import(/* @vite-ignore */ urls.cleanup) as typeof import('./support/library-resource-cleanup-fixture');
    const fixture = await fixtureModule.createResourceCleanupFixture(), { storage, databaseName, orphan } = fixture;
    h.names.push(databaseName); h.readers.push(storage); h.keys.push('unused-' + databaseName);
    await h.put([{ key: 'protected', value: { snapshot: { imported: [orphan] }, metadata: { schemaVersion: 3, revision: 1, documentOrder: [orphan.id] }, raw: JSON.stringify({ imported: [orphan] }), createdAt: 1 } }], databaseName);
    const protectedPlan = await storage.previewResourceCleanup();
    await h.put([{ key: 'bad', value: { raw: JSON.stringify({ schemaVersion: 3, revision: 1, documentOrder: ['missing'] }), createdAt: 1 } }], databaseName);
    const before = await fixtureModule.readCleanupDisk(databaseName); let error = '';
    try { await storage.previewResourceCleanup(); } catch (failure) { error = (failure as Error).message; }
    const after = await fixtureModule.readCleanupDisk(databaseName);
    await h.put([{ key: 'empty', value: { raw: '{}', createdAt: 1 } }], databaseName); const plan = await storage.previewResourceCleanup(), removed = await storage.cleanupResources(plan);
    return { protectedPlan, error, unchanged: JSON.stringify(before) === JSON.stringify(after), plan, removed };
  }, modules);
  await saveResult(info, result);
  expect(result.protectedPlan.resources).toEqual([]); expect(result.error).toBe('resource-cleanup-unsafe-backup'); expect(result.unchanged).toBe(true);
  expect(result.plan.resources.map(resource => resource.id).sort()).toEqual(['orphan-image', 'orphan-original']); expect(result.removed.removedCount).toBe(2);
});

test('shared decoder keeps cleanup capacity independent from bounded source projection', async ({ page }, info) => {
  const result = await page.evaluate(() => {
    const h = (window as unknown as HarnessWindow).backupSources;
    const imported = Array.from({ length: 4097 }, (_, index) => ({ id: 'legacy-' + index, name: 'empty.md', content: '', origin: '本地导入', addedAt: 1 }));
    const envelope = { snapshot: { imported }, createdAt: 1 };
    const decoded = h.roots.readLibraryBackupRoots('large-legacy', envelope, h.storage.validateSnapshot);
    let documentError = '';
    try { new h.sources.LibraryBackupSourceProjection(h.base).add('large-legacy', envelope, h.storage.validateSnapshot); } catch (error) { documentError = (error as Error).message; }
    const raw = JSON.stringify({ imported: [], settings: { note: 'Known old UI data 😀' } });
    const unrestricted = h.roots.readLibraryBackupRoots('legacy', { raw, createdAt: 1 }, h.storage.validateSnapshot);
    let textError = '';
    try { h.roots.readLibraryBackupRoots('legacy', { raw, createdAt: 1 }, h.storage.validateSnapshot, h.roots.createLibraryBackupRootBudget({ maxBytes: 8 })); } catch (error) { textError = (error as Error).message; }
    return { decodedCount: decoded[0].snapshot.imported.length, originalCount: imported.length, documentError, unrestrictedCount: unrestricted.length, textError };
  });
  await saveResult(info, result);
  expect(result.decodedCount).toBe(4097); expect(result.originalCount).toBe(4097); expect(result.documentError).toBe('library-backup-roots-document-budget');
  expect(result.unrestrictedCount).toBe(1); expect(result.textError).toBe('library-backup-roots-byte-budget');
});
