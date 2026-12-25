import { test, expect } from '@playwright/test';
import path from 'node:path';
const moduleUrl =
  '/@fs/' + path.resolve('lib/reader-storage.ts').replace(/\\/g, '/');

test('batched autosaves commit latest text and explicit closure save prevents a delayed overwrite', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const result = await page.evaluate(async (url) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url);
    const storage = new ReaderStorage();
    const original = await storage.load();
    let writes = 0;
    // oxlint-disable-next-line typescript/unbound-method -- Called via apply with the object store.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'documents') writes++;
      return put.apply(this, args);
    };
    const snapshot = (draft: string) => ({
      ...original,
      imported: [
        {
          id: 'draft',
          name: 'draft.md',
          origin: '本地导入',
          addedAt: 1,
          content: '# Base',
          draft,
        },
      ],
    });
    try {
      await Promise.all([
        storage.schedule(snapshot('a')),
        storage.schedule(snapshot('b')),
        storage.schedule(snapshot('c')),
      ]);
      const batchWrites = writes;
      const afterBatch = await new ReaderStorage().load();
      const delayed = storage.schedule(snapshot('old delayed'));
      await storage.save(snapshot('close snapshot'));
      await delayed;
      await new Promise((resolve) => setTimeout(resolve, 180));
      const afterClose = await new ReaderStorage().load();
      return {
        batchWrites,
        batch: afterBatch.imported[0].draft,
        close: afterClose.imported[0].draft,
      };
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  }, moduleUrl);
  expect(result).toEqual({
    batchWrites: 1,
    batch: 'c',
    close: 'close snapshot',
  });
});

test('all coalesced callers observe transaction failure and a later retry preserves the draft', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const result = await page.evaluate(async (url) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url);
    const storage = new ReaderStorage();
    const original = await storage.load();
    const snapshot = {
      ...original,
      imported: [
        {
          id: 'draft',
          name: 'draft.md',
          origin: '本地导入',
          addedAt: 1,
          content: '',
          draft: 'recover',
        },
      ],
    };
    // oxlint-disable-next-line typescript/unbound-method -- Called via apply with the object store.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'metadata') this.transaction.abort();
      return request;
    };
    let settled;
    try {
      settled = await Promise.allSettled([
        storage.schedule(snapshot),
        storage.schedule(snapshot),
      ]);
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    const afterAbort = await new ReaderStorage().load();
    await storage.save(snapshot);
    return {
      states: settled.map((item) => item.status),
      abortedCount: afterAbort.imported.length,
      recovered: (await new ReaderStorage().load()).imported[0].draft,
    };
  }, moduleUrl);
  expect(result).toEqual({
    states: ['rejected', 'rejected'],
    abortedCount: 0,
    recovered: 'recover',
  });
});
