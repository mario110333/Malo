import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const modules = {
  storage: url('lib/reader-storage.ts'),
  fixture: url('tests/support/library-resource-cleanup-fixture.ts'),
  backup: url('lib/library-backup.ts'),
  draft: url('lib/structured-draft-store.ts'),
};

test.beforeEach(async ({ page }) => {
  await page.route('**/__resource-cleanup__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Isolated resource cleanup</title>',
    }),
  );
  await page.goto('/__resource-cleanup__');
});

test('cleanup removes only actual orphan bytes atomically and reopens saved, working, recognition history, shared resources and ordinary drafts intact', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const fixture = await createResourceCleanupFixture(),
      { storage, snapshot, databaseName } = fixture;
    try {
      const before = await readCleanupDisk(databaseName),
        plan = await storage.previewResourceCleanup();
      const removed = await storage.cleanupResources(plan),
        after = await readCleanupDisk(databaseName);
      // A subsequent save proves cleanup updated the live cache/CAS too.
      await storage.save(snapshot);
      const reopen = new ReaderStorage({ databaseName });
      try {
        const loaded = await reopen.load(),
          resources = await reopen.resourcesFor(loaded);
        return {
          plan,
          removed,
          revisionBefore: before.metadata.revision,
          revisionAfter: after.metadata.revision,
          unchanged:
            JSON.stringify(before.documents) ===
            JSON.stringify(after.documents),
          loaded,
          expected: snapshot,
          ids: resources.map((resource: { id: string }) => resource.id),
          diskIds: after.resources.map(
            (resource: { id: string }) => resource.id,
          ),
          backupsUnchanged:
            JSON.stringify(before.backups) === JSON.stringify(after.backups),
        };
      } finally {
        reopen.close();
      }
    } finally {
      storage.close();
    }
  }, modules);
  expect(
    result.plan.resources.map((resource: { id: string }) => resource.id),
  ).toEqual(['orphan-image', 'orphan-original']);
  expect(result.removed).toEqual({
    removedCount: 2,
    removedBytes: result.plan.reclaimableBytes,
  });
  expect(result.plan.totalBytes).toBe(
    result.plan.protectedBytes + result.plan.reclaimableBytes,
  );
  expect(result.revisionAfter).toBe(result.revisionBefore + 1);
  expect(result.unchanged).toBe(true);
  expect(result.backupsUnchanged).toBe(true);
  for (const key of Object.keys(result.expected))
    expect(result.loaded[key]).toEqual(result.expected[key]);
  expect(result.ids.sort()).toEqual([
    'saved-image',
    'saved-original',
    'shared-image',
    'working-image',
    'working-original',
  ]);
  expect(result.diskIds.sort()).toEqual(result.ids.sort());
});

test('same-page database leases share reference counts, release idempotently, invalidate old plans and allow later cleanup plus complete backup restoration', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const { createCompleteLibraryBackup, readCompleteLibraryBackup } =
      await import(/* @vite-ignore */ modules.backup);
    const fixture = await createResourceCleanupFixture(),
      { storage, snapshot, orphan, databaseName } = fixture;
    const sibling = new ReaderStorage({ databaseName }),
      targetName = 'malo-library-test-cleanup-restore-' + crypto.randomUUID();
    await sibling.load();
    const releaseA = storage.protectResources([
        'orphan-original',
        'orphan-original',
      ]),
      releaseB = sibling.protectResources(['orphan-original', 'orphan-image']);
    try {
      const full = { ...snapshot, imported: [...snapshot.imported, orphan] };
      const backup = await createCompleteLibraryBackup(
        full,
        await storage.resourcesFor(full),
      );
      const protectedPlan = await storage.previewResourceCleanup();
      releaseA();
      releaseA();
      const stillProtected = await storage.previewResourceCleanup();
      releaseB();
      releaseB();
      let stale = '';
      try {
        await storage.cleanupResources(stillProtected);
      } catch (error) {
        stale = (error as Error).message;
      }
      const fresh = await storage.previewResourceCleanup(),
        removed = await storage.cleanupResources(fresh),
        disk = await readCleanupDisk(databaseName);
      const complete = await readCompleteLibraryBackup(backup),
        target = new ReaderStorage({ databaseName: targetName });
      try {
        await target.load();
        await target.saveWithResources(complete.snapshot, complete.resources);
      } finally {
        target.close();
      }
      const reopen = new ReaderStorage({ databaseName: targetName });
      try {
        const restored = await reopen.load(),
          resources = await reopen.resourcesFor(restored);
        return {
          protectedCount: protectedPlan.resources.length,
          stillCount: stillProtected.resources.length,
          stale,
          removed,
          diskCount: disk.resources.length,
          restored,
          expected: full,
          hashes: resources.map(
            (resource: { id: string; byteVersion: string }) => [
              resource.id,
              resource.byteVersion,
            ],
          ),
          expectedHashes: fixture.resources.map(
            (resource: { id: string; byteVersion: string }) => [
              resource.id,
              resource.byteVersion,
            ],
          ),
        };
      } finally {
        reopen.close();
      }
    } finally {
      releaseA();
      releaseB();
      sibling.close();
      storage.close();
    }
  }, modules);
  expect(result.protectedCount).toBe(0);
  expect(result.stillCount).toBe(0);
  expect(result.stale).toBe('resource-cleanup-plan-stale');
  expect(result.removed.removedCount).toBe(2);
  expect(result.diskCount).toBe(5);
  for (const key of Object.keys(result.expected))
    expect(result.restored[key]).toEqual(result.expected[key]);
  expect(result.hashes.sort()).toEqual(result.expectedHashes.sort());
});

test('existing snapshot and raw backups protect their exact resource mappings without deleting backups or advancing an empty cleanup revision', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const {
      createResourceCleanupFixture,
      withCleanupDatabase,
      readCleanupDisk,
    } = await import(/* @vite-ignore */ modules.fixture);
    const fixture = await createResourceCleanupFixture(),
      { storage, orphan, databaseName } = fixture;
    try {
      const original = structuredClone(orphan),
        image = structuredClone(orphan);
      original.structured.saved.resourceIds = ['orphan-original'];
      image.structured.saved.resourceIds = ['orphan-image'];
      image.structured.saved.sources = [];
      await withCleanupDatabase(
        databaseName,
        'readwrite',
        (tx: IDBTransaction) => {
          tx.objectStore('backups').put(
            { snapshot: { imported: [original] }, createdAt: 1 },
            'snapshot-fixture',
          );
          tx.objectStore('backups').put(
            { raw: JSON.stringify({ imported: [image] }), createdAt: 2 },
            'raw-fixture',
          );
          return () => undefined;
        },
      );
      const before = await readCleanupDisk(databaseName),
        plan = await storage.previewResourceCleanup(),
        result = await storage.cleanupResources(plan),
        after = await readCleanupDisk(databaseName);
      return {
        count: plan.resources.length,
        plan,
        result,
        same: JSON.stringify(before) === JSON.stringify(after),
        backupKeys: after.backupKeys,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.count).toBe(0);
  expect(result.plan.protectedBytes).toBe(result.plan.totalBytes);
  expect(result.result).toEqual({ removedCount: 0, removedBytes: 0 });
  expect(result.same).toBe(true);
  expect(result.backupKeys).toEqual(['raw-fixture', 'snapshot-fixture']);
});

test('new document references and another-window CAS invalidate previews and preserve every resource', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const fixture = await createResourceCleanupFixture(),
      { storage, snapshot, orphan, databaseName } = fixture;
    try {
      const first = await storage.previewResourceCleanup();
      await storage.save({
        ...snapshot,
        imported: [...snapshot.imported, orphan],
      });
      let referenceError = '';
      try {
        await storage.cleanupResources(first);
      } catch (error) {
        referenceError = (error as Error).message;
      }
      await storage.save(snapshot);
      const second = await storage.previewResourceCleanup(),
        sibling = new ReaderStorage({ databaseName });
      try {
        await sibling.load();
        await sibling.save({ ...snapshot, activeId: 'plain' });
      } finally {
        sibling.close();
      }
      let conflict = '';
      try {
        await storage.cleanupResources(second);
      } catch (error) {
        conflict = (error as Error).message;
      }
      let saveConflict = '';
      try {
        await storage.save(snapshot);
      } catch (error) {
        saveConflict = (error as Error).message;
      }
      const disk = await readCleanupDisk(databaseName);
      return {
        referenceError,
        conflict,
        saveConflict,
        count: disk.resources.length,
        active: disk.metadata.activeId,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result).toEqual({
    referenceError: 'resource-cleanup-plan-stale',
    conflict: 'resource-cleanup-plan-stale',
    saveConflict: 'library-changed-in-another-window',
    count: 7,
    active: 'plain',
  });
});

test('scheduled persistence and failed write intent invalidate confirmation, and a new backup without a revision change rejects the old preview', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const {
      createResourceCleanupFixture,
      withCleanupDatabase,
      readCleanupDisk,
    } = await import(/* @vite-ignore */ modules.fixture);
    const fixture = await createResourceCleanupFixture(),
      { storage, snapshot, orphan, databaseName } = fixture;
    try {
      const plan = await storage.previewResourceCleanup();
      const scheduled = storage.schedule({
        ...snapshot,
        imported: [...snapshot.imported, orphan],
      });
      let scheduledError = '';
      try {
        await storage.cleanupResources(plan);
      } catch (error) {
        scheduledError = (error as Error).message;
      }
      await scheduled;
      const scheduledDisk = await readCleanupDisk(databaseName);
      await storage.save(snapshot);
      const failedPlan = await storage.previewResourceCleanup(),
        invalid = structuredClone({
          ...snapshot,
          imported: [...snapshot.imported, orphan],
        });
      invalid.imported[
        invalid.imported.length - 1
      ].structured.saved.resourceIds.push('missing-unsaved-resource');
      const failedScheduled = storage.schedule(invalid).then(
        () => '',
        (error: Error) => error.message,
      );
      let failedWriteError = '';
      try {
        await storage.cleanupResources(failedPlan);
      } catch (error) {
        failedWriteError = (error as Error).message;
      }
      const scheduledFailure = await failedScheduled;
      const next = await storage.previewResourceCleanup();
      await withCleanupDatabase(
        databaseName,
        'readwrite',
        (tx: IDBTransaction) => {
          tx.objectStore('backups').put(
            { snapshot: { imported: [orphan] }, createdAt: 1 },
            'new-backup',
          );
          return () => undefined;
        },
      );
      let backupError = '';
      try {
        await storage.cleanupResources(next);
      } catch (error) {
        backupError = (error as Error).message;
      }
      const disk = await readCleanupDisk(databaseName);
      return {
        scheduledError,
        scheduledDocs: scheduledDisk.documents.map(
          (doc: { id: string }) => doc.id,
        ),
        failedWriteError,
        scheduledFailure,
        backupError,
        count: disk.resources.length,
        revision: disk.metadata.revision,
        previewRevision: next.revision,
        backupCount: disk.backups.length,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.scheduledError).toBe('resource-cleanup-plan-stale');
  expect(result.scheduledDocs).toContain('removed');
  expect(result.failedWriteError).toBe('resource-cleanup-plan-stale');
  expect(result.scheduledFailure).toBe('missing-draft-resource');
  expect(result.backupError).toBe('resource-cleanup-plan-stale');
  expect(result.count).toBe(7);
  expect(result.backupCount).toBe(1);
  expect(result.revision).toBe(result.previewRevision);
});

test('modified candidate bytes, newly added orphans and caller-tampered plans cannot broaden or reuse confirmation', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const {
      createResourceCleanupFixture,
      withCleanupDatabase,
      readCleanupDisk,
    } = await import(/* @vite-ignore */ modules.fixture);
    const { hashBytes } = await import(/* @vite-ignore */ modules.draft);
    const fixture = await createResourceCleanupFixture(),
      { storage, databaseName } = fixture;
    try {
      const plan = await storage.previewResourceCleanup(),
        changed = structuredClone(plan);
      changed.resources.push({
        id: 'saved-original',
        byteVersion: fixture.resources[0].byteVersion,
        byteLength: fixture.resources[0].bytes.size,
      });
      const errors: string[] = [];
      try {
        await storage.cleanupResources(changed);
      } catch (error) {
        errors.push((error as Error).message);
      }
      const bytes = new Blob(['replacement orphan bytes']),
        byteVersion = await hashBytes(bytes);
      await withCleanupDatabase(
        databaseName,
        'readwrite',
        (tx: IDBTransaction) => {
          tx.objectStore('resources').put({
            id: 'orphan-image',
            role: 'owned',
            mediaType: 'image/png',
            bytes,
            byteVersion,
          });
          return () => undefined;
        },
      );
      try {
        await storage.cleanupResources(plan);
      } catch (error) {
        errors.push((error as Error).message);
      }
      const next = await storage.previewResourceCleanup();
      await withCleanupDatabase(
        databaseName,
        'readwrite',
        (tx: IDBTransaction) => {
          tx.objectStore('resources').put({
            id: 'new-orphan',
            role: 'owned',
            mediaType: 'image/png',
            bytes,
            byteVersion,
          });
          return () => undefined;
        },
      );
      try {
        await storage.cleanupResources(next);
      } catch (error) {
        errors.push((error as Error).message);
      }
      const disk = await readCleanupDisk(databaseName);
      return {
        errors,
        count: disk.resources.length,
        revision: disk.metadata.revision,
        originalRevision: plan.revision,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.errors).toEqual([
    'resource-cleanup-plan-stale',
    'resource-cleanup-plan-stale',
    'resource-cleanup-plan-stale',
  ]);
  expect(result.count).toBe(8);
  expect(result.revision).toBe(result.originalRevision);
});

test('transaction abort after deletion requests leaves all bytes and revision intact and the unchanged plan can safely retry', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const fixture = await createResourceCleanupFixture(),
      { storage, databaseName } = fixture;
    try {
      const plan = await storage.previewResourceCleanup(),
        before = await readCleanupDisk(databaseName);
      // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained with apply.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        if (
          this.name === 'metadata' &&
          this.transaction.db.name === databaseName
        )
          this.transaction.abort();
        return request;
      };
      let failed = false;
      try {
        await storage.cleanupResources(plan);
      } catch {
        failed = true;
      } finally {
        IDBObjectStore.prototype.put = put;
      }
      const rolled = await readCleanupDisk(databaseName),
        retry = await storage.cleanupResources(plan),
        final = await readCleanupDisk(databaseName);
      return {
        failed,
        unchanged: JSON.stringify(before) === JSON.stringify(rolled),
        countBefore: before.resources.length,
        countRolled: rolled.resources.length,
        retry,
        finalCount: final.resources.length,
        finalRevision: final.metadata.revision,
        priorRevision: before.metadata.revision,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.failed).toBe(true);
  expect(result.unchanged).toBe(true);
  expect(result.countRolled).toBe(result.countBefore);
  expect(result.retry.removedCount).toBe(2);
  expect(result.finalCount).toBe(5);
  expect(result.finalRevision).toBe(result.priorRevision + 1);
});

test('a lease acquired during the deletion transaction aborts that transaction, and releasing it permits a fresh preview', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const fixture = await createResourceCleanupFixture(),
      { storage, databaseName } = fixture;
    let release: (() => void) | undefined;
    try {
      const plan = await storage.previewResourceCleanup(),
        before = await readCleanupDisk(databaseName);
      // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained with call.
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        const request = remove.call(this, key);
        if (
          this.name === 'resources' &&
          this.transaction.db.name === databaseName &&
          !release
        )
          release = storage.protectResources(['orphan-original']);
        return request;
      };
      let error = '';
      try {
        await storage.cleanupResources(plan);
      } catch (failure) {
        error = (failure as Error).message;
      } finally {
        IDBObjectStore.prototype.delete = remove;
      }
      const rolled = await readCleanupDisk(databaseName),
        protectedPlan = await storage.previewResourceCleanup();
      release?.();
      const fresh = await storage.previewResourceCleanup(),
        removed = await storage.cleanupResources(fresh);
      return {
        error,
        unchanged: JSON.stringify(before) === JSON.stringify(rolled),
        protectedIds: protectedPlan.resources.map(
          (resource: { id: string }) => resource.id,
        ),
        removed,
      };
    } finally {
      release?.();
      storage.close();
    }
  }, modules);
  expect(result.error).toBe('resource-cleanup-plan-stale');
  expect(result.unchanged).toBe(true);
  expect(result.protectedIds).toEqual(['orphan-image']);
  expect(result.removed.removedCount).toBe(2);
});

test('unknown or damaged backups and missing current or backup resource references fail closed without any cleanup writes', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const {
      createResourceCleanupFixture,
      withCleanupDatabase,
      readCleanupDisk,
    } = await import(/* @vite-ignore */ modules.fixture);
    const fixture = await createResourceCleanupFixture(),
      { storage, orphan, databaseName } = fixture;
    try {
      const broken = structuredClone(orphan);
      broken.structured.saved.resourceIds.push('missing-backup-resource');
      const errors: string[] = [],
        unchanged: boolean[] = [];
      for (const backup of [
        { unsupported: true },
        { raw: '{broken', createdAt: 1 },
        { snapshot: { imported: [broken] }, createdAt: 1 },
      ]) {
        await withCleanupDatabase(
          databaseName,
          'readwrite',
          (tx: IDBTransaction) => {
            tx.objectStore('backups').put(backup, 'bad-backup');
            return () => undefined;
          },
        );
        const before = await readCleanupDisk(databaseName);
        try {
          await storage.previewResourceCleanup();
        } catch (error) {
          errors.push((error as Error).message);
        }
        unchanged.push(
          JSON.stringify(before) ===
            JSON.stringify(await readCleanupDisk(databaseName)),
        );
      }
      await withCleanupDatabase(
        databaseName,
        'readwrite',
        (tx: IDBTransaction) => {
          tx.objectStore('backups').delete('bad-backup');
          tx.objectStore('resources').delete('saved-original');
          return () => undefined;
        },
      );
      const before = await readCleanupDisk(databaseName);
      try {
        await storage.previewResourceCleanup();
      } catch (error) {
        errors.push((error as Error).message);
      }
      unchanged.push(
        JSON.stringify(before) ===
          JSON.stringify(await readCleanupDisk(databaseName)),
      );
      return { errors, unchanged };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.errors).toEqual([
    'resource-cleanup-unsafe-backup',
    'resource-cleanup-unsafe-backup',
    'resource-cleanup-unsafe-backup',
    'missing-draft-resource',
  ]);
  expect(result.unchanged).toEqual([true, true, true, true]);
});

test('a migrated ordinary schema-2 library with exact legacy raw backup offers no resource cleanup and preserves its old data', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const { readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const databaseName =
      'malo-library-test-cleanup-legacy-' + crypto.randomUUID();
    const old = {
        imported: [
          {
            id: 'old',
            name: 'old.md',
            content: '# old\r\n😀',
            draft: '# unique draft 😀',
            origin: '本地导入',
            addedAt: 1,
          },
        ],
        activeId: 'old',
      },
      raw = JSON.stringify(old);
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(databaseName, 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore('documents', { keyPath: 'id' });
        db.createObjectStore('metadata');
        db.createObjectStore('backups');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result,
          tx = db.transaction(
            ['documents', 'metadata', 'backups'],
            'readwrite',
          );
        tx.objectStore('documents').put(old.imported[0]);
        tx.objectStore('metadata').put(
          {
            schemaVersion: 2,
            revision: 7,
            activeId: old.activeId,
            documentOrder: ['old'],
          },
          'state',
        );
        tx.objectStore('backups').put({ raw, createdAt: 1 }, 'legacy-v1');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
    const storage = new ReaderStorage({ databaseName });
    try {
      const loaded = await storage.load(),
        before = await readCleanupDisk(databaseName),
        plan = await storage.previewResourceCleanup(),
        removed = await storage.cleanupResources(plan),
        after = await readCleanupDisk(databaseName);
      return {
        loaded,
        old,
        raw,
        removed,
        count: plan.resources.length,
        unchanged: JSON.stringify(before) === JSON.stringify(after),
        schema: after.metadata.schemaVersion,
        revision: after.metadata.revision,
        backups: after.backups,
        keys: after.backupKeys,
      };
    } finally {
      storage.close();
    }
  }, modules);
  expect(result.loaded.imported).toEqual(result.old.imported);
  expect(result.loaded.activeId).toBe('old');
  expect(result.count).toBe(0);
  expect(result.removed).toEqual({ removedCount: 0, removedBytes: 0 });
  expect(result.unchanged).toBe(true);
  expect(result.schema).toBe(3);
  expect(result.revision).toBe(7);
  expect(result.keys).toEqual(['legacy-v1', 'pre-structured-schema-3']);
  expect(result.backups[0]).toMatchObject({ raw: result.raw });
});

test('another active same-origin page retains removal undo resources; closing that page permits a fresh cleanup in the remaining page', async ({
  page,
  context,
}) => {
  const databaseName = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const fixture = await createResourceCleanupFixture(),
      undo = {
        ...fixture.snapshot,
        imported: [...fixture.snapshot.imported, fixture.orphan],
      };
    await fixture.storage.save(undo);
    const release = fixture.storage.protectResources(
      fixture.orphan.structured.saved.resourceIds,
    );
    await fixture.storage.save(fixture.snapshot);
    // Closing one same-page instance must not release the page's other holder.
    const sibling = new ReaderStorage({ databaseName: fixture.databaseName });
    await sibling.load();
    sibling.close();
    Reflect.set(window, '__cleanupWindowA', { ...fixture, undo, release });
    return fixture.databaseName as string;
  }, modules);
  const other = await context.newPage();
  await other.route('**/__resource-cleanup__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Second cleanup window</title>',
    }),
  );
  await other.goto('/__resource-cleanup__');
  try {
    const blocked = await other.evaluate(
      async ({ modules, databaseName }) => {
        const { ReaderStorage } = await import(
          /* @vite-ignore */ modules.storage
        );
        const { readCleanupDisk } = await import(
          /* @vite-ignore */ modules.fixture
        );
        const storage = new ReaderStorage({ databaseName });
        await storage.load();
        Reflect.set(window, '__cleanupWindowB', storage);
        const before = await readCleanupDisk(databaseName),
          plan = await storage.previewResourceCleanup();
        let error = '';
        try {
          await storage.cleanupResources(plan);
        } catch (failure) {
          error = (failure as Error).message;
        }
        const after = await readCleanupDisk(databaseName);
        return {
          error,
          candidateCount: plan.resources.length,
          unchanged: JSON.stringify(before) === JSON.stringify(after),
          ids: after.resources.map((resource: { id: string }) => resource.id),
        };
      },
      { modules, databaseName },
    );
    expect(blocked.error).toBe('resource-cleanup-another-window');
    expect(blocked.candidateCount).toBe(2);
    expect(blocked.unchanged).toBe(true);
    expect(blocked.ids).toContain('orphan-original');
    expect(blocked.ids).toContain('orphan-image');
    const simultaneous = await Promise.all([
      page.evaluate(async () => {
        const fixture = Reflect.get(window, '__cleanupWindowA');
        const plan = await fixture.storage.previewResourceCleanup();
        try {
          await fixture.storage.cleanupResources(plan);
          return '';
        } catch (error) {
          return (error as Error).message;
        }
      }),
      other.evaluate(async () => {
        const storage = Reflect.get(window, '__cleanupWindowB');
        const plan = await storage.previewResourceCleanup();
        try {
          await storage.cleanupResources(plan);
          return '';
        } catch (error) {
          return (error as Error).message;
        }
      }),
    ]);
    expect(simultaneous).toEqual([
      'resource-cleanup-another-window',
      'resource-cleanup-another-window',
    ]);
    const undo = await page.evaluate(async (modules) => {
      const { readCleanupDisk } = await import(
        /* @vite-ignore */ modules.fixture
      );
      const fixture = Reflect.get(window, '__cleanupWindowA');
      await fixture.storage.save(fixture.undo);
      const restored = await readCleanupDisk(fixture.databaseName),
        resources = await fixture.storage.resourcesFor(fixture.undo);
      await fixture.storage.save(fixture.snapshot);
      fixture.release();
      fixture.storage.close();
      return {
        restoredIds: restored.documents.map((doc: { id: string }) => doc.id),
        count: resources.length,
      };
    }, modules);
    expect(undo.restoredIds).toContain('removed');
    expect(undo.count).toBe(7);
    await page.close();
    const cleaned = await other.evaluate(
      async ({ modules, databaseName }) => {
        const { ReaderStorage } = await import(
          /* @vite-ignore */ modules.storage
        );
        const { readCleanupDisk } = await import(
          /* @vite-ignore */ modules.fixture
        );
        Reflect.get(window, '__cleanupWindowB').close();
        const storage = new ReaderStorage({ databaseName });
        try {
          await storage.load();
          const plan = await storage.previewResourceCleanup(),
            removed = await storage.cleanupResources(plan),
            disk = await readCleanupDisk(databaseName);
          return {
            removed,
            count: disk.resources.length,
            preserved: disk.documents.map((doc: { id: string }) => doc.id),
          };
        } finally {
          storage.close();
        }
      },
      { modules, databaseName },
    );
    expect(cleaned.removed.removedCount).toBe(2);
    expect(cleaned.count).toBe(5);
    expect(cleaned.preserved).toEqual(['human', 'plain', 'shared']);
  } finally {
    if (!page.isClosed())
      await page.evaluate(() => {
        const fixture = Reflect.get(window, '__cleanupWindowA');
        fixture?.release();
        fixture?.storage.close();
      });
    if (!other.isClosed()) {
      await other.evaluate(() =>
        Reflect.get(window, '__cleanupWindowB')?.close(),
      );
      await other.close();
    }
  }
});

test('missing or rejected Web Locks refuse cleanup while ordinary loading, saving and reopening remain compatible', async ({
  page,
}) => {
  const result = await page.evaluate(async (modules) => {
    const { createResourceCleanupFixture, readCleanupDisk } = await import(
      /* @vite-ignore */ modules.fixture
    );
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    const results: {
      error: string;
      unchanged: boolean;
      count: number;
      draft: string;
    }[] = [];
    try {
      for (const capability of [
        undefined,
        {
          request: () =>
            Promise.reject(
              new DOMException('Lock access denied', 'SecurityError'),
            ),
        },
      ]) {
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: capability,
        });
        const fixture = await createResourceCleanupFixture(),
          { storage, databaseName, snapshot } = fixture;
        try {
          const before = await readCleanupDisk(databaseName),
            plan = await storage.previewResourceCleanup();
          let error = '';
          try {
            await storage.cleanupResources(plan);
          } catch (failure) {
            error = (failure as Error).message;
          }
          const after = await readCleanupDisk(databaseName);
          await storage.save(snapshot);
          const reopen = new ReaderStorage({ databaseName });
          try {
            const loaded = await reopen.load();
            results.push({
              error,
              unchanged: JSON.stringify(before) === JSON.stringify(after),
              count: after.resources.length,
              draft: loaded.imported.find(
                (doc: { id: string }) => doc.id === 'plain',
              ).draft,
            });
          } finally {
            reopen.close();
          }
        } finally {
          storage.close();
        }
      }
      return results;
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  }, modules);
  expect(result).toEqual([
    {
      error: 'resource-cleanup-coordination-unavailable',
      unchanged: true,
      count: 7,
      draft: '# 未保存\r\n旧草稿 😀',
    },
    {
      error: 'resource-cleanup-coordination-unavailable',
      unchanged: true,
      count: 7,
      draft: '# 未保存\r\n旧草稿 😀',
    },
  ]);
});
