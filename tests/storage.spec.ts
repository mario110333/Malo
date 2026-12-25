import { test, expect } from '@playwright/test';
import path from 'node:path';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

const moduleUrl =
  '/@fs/' + path.resolve('lib/reader-storage.ts').replace(/\\/g, '/');

test('native startup document waits for migration and does not replace the restored library', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{
      id: 'old', name: 'old.md', content: '# Old', origin: '本地导入', addedAt: 1,
    }] }));
    const listeners = new Set<(event: MessageEvent) => void>();
    const emit = (data:unknown) => listeners.forEach(listener=>listener({data} as MessageEvent));
    let source: NativeSourceMock | undefined;
    Object.assign(window, { chrome: { webview: {
      addEventListener: (_:string, callback:(event:MessageEvent)=>void) => listeners.add(callback),
      removeEventListener: (_:string, callback:(event:MessageEvent)=>void) => listeners.delete(callback),
      postMessage: (message: string) => {
        source ??= window.createNativeSourceMock({emit,resolveDocument:()=>null});
        if (message.startsWith('source:')) source.handle(message);
        if (message === 'ready') emit(source.openDocument({
          name:'startup.md', content:'# Startup', filePath:'D:\\startup.md', assetRoot:'D:\\',
          fileVersion:'v1', encoding:'utf-8', lineEnding:'none', fileKind:'markdown',
        }));
      },
    } } });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Startup');
  await expect(page.getByRole('tree', { name:'资料库文件' }).getByRole('treeitem')).toHaveCount(2);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const library = await readLibrary(page);
  expect(library.imported.map((doc) => doc.name)).toEqual(['old.md', 'startup.md']);
});

test('migration preserves ordered documents, settings, notes and an exact legacy backup', async ({
  page,
}) => {
  const legacy = JSON.stringify({
    imported: [
      {
        id: 'z',
        name: '文献学习与选题手册.md',
        content: '# Keep',
        origin: '本地导入',
        addedAt: 1,
      },
      {
        id: 'a',
        name: 'two.md',
        content: '# Two',
        origin: '本地导入',
        addedAt: 2,
      },
    ],
    activeId: 'z',
    settings: { locale: 'en', theme: 'dark', fontSize: 22 },
    marks: [
      {
        id: 'm',
        documentId: 'z',
        heading: 'Keep',
        note: 'A note',
        scrollTop: 0,
        percent: 0,
        createdAt: 1,
      },
    ],
    positions: { z: { scrollTop: 0, percent: 0, updatedAt: 1 } },
  });
  await page.addInitScript((raw) => {
    if (!localStorage.getItem('luna-md-reader-v1'))
      localStorage.setItem('luna-md-reader-v1', raw);
  }, legacy);
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Keep');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const saved = await readLibrary(page);
  expect(saved.imported.map((doc) => doc.id)).toEqual(['z', 'a']);
  expect(saved.backup).toBe(legacy);
  expect(saved.settings).toMatchObject({
    locale: 'en',
    theme: 'dark',
    fontSize: 22,
  });
  expect(saved.marks![0].note).toBe('A note');
  expect(
    await page.evaluate(() => localStorage.getItem('luna-md-reader-v1')),
  ).toBe(legacy);
  // Once migrated, a changed legacy key must not resurrect or replace current data.
  await page.evaluate(() =>
    localStorage.setItem('luna-md-reader-v1', '{broken'),
  );
  await page.reload();
  await expect(page.locator('article h1')).toHaveText('Keep');
  expect((await readLibrary(page)).imported.map((doc) => doc.id)).toEqual([
    'z',
    'a',
  ]);
});

for (const survivor of ['documents','resources','backups','metadata']) {
  test('T03 · 缺失库索引时不以旧缓存重建或覆盖 '+survivor,async({page})=>{
    await page.route('**/seed-library',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
    await page.goto('/seed-library');
    const doc={id:'same',name:'稿件.md',origin:'本地导入',addedAt:1,content:'# 原稿',draft:'唯一的当前草稿'};
    const legacy=JSON.stringify({activeId:doc.id,imported:[{...doc,draft:'过期缓存'}]});
    const read=async(seed:boolean)=>page.evaluate(({seed,survivor,doc,legacy})=>new Promise((resolve,reject)=>{
      const req=indexedDB.open('moonreader-library',2);
      req.onupgradeneeded=()=>{
        for (const store of ['documents','resources','backups','metadata'])
          req.result.createObjectStore(store,['documents','resources'].includes(store)?{keyPath:'id'}:undefined);
      };
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{
        const db=req.result,stores=Array.from(db.objectStoreNames);
        const tx=db.transaction(stores,seed?'readwrite':'readonly');
        if(seed){
          localStorage.setItem('luna-md-reader-v1',legacy);
          const store=tx.objectStore(survivor);
          if(survivor==='documents')store.add(doc);
          else if(survivor==='resources')store.add({id:'photo',bytes:new Uint8Array([1,2,3])});
          else store.add({raw:'唯一保留记录'},survivor==='backups'?'legacy-v1':'other');
        }
        const requests=stores.map(s=>tx.objectStore(s).getAll());
        tx.onabort=()=>{db.close();reject(tx.error);};
        tx.oncomplete=()=>{db.close();resolve({stores:requests.map(r=>r.result),legacy:localStorage.getItem('luna-md-reader-v1')});};
      };
    }),{seed,survivor,doc,legacy});
    const before=await read(true);
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('原数据已保留');
    expect(await read(false)).toEqual(before);
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await expect(page.getByRole('alert')).toContainText('原数据已保留');
    expect(await read(false)).toEqual(before);
  });
}

test('invalid legacy data blocks initialization without overwriting the original', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('luna-md-reader-v1', '{broken'),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('原数据已保留');
  await expect(
    page.getByRole('button', { name: '重试', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('luna-md-reader-v1')),
  ).toBe('{broken');
  expect(
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.open('moonreader-library');
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('metadata');
            const state = tx.objectStore('metadata').get('state');
            tx.oncomplete = () => {
              db.close();
              resolve(state.result ?? null);
            };
          };
        }),
    ),
  ).toBeNull();
});

test('aborted writes roll back documents and metadata; stale windows cannot overwrite', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const results = await page.evaluate(async (url) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url);
    const first = new ReaderStorage();
    const second = new ReaderStorage();
    const original = await first.load();
    await second.load();
    const imported = [
      {
        id: 'new',
        name: 'new.md',
        content: '# New',
        origin: '本地导入',
        addedAt: 1,
      },
    ];
    // oxlint-disable-next-line typescript/unbound-method -- Called with the original object store via apply.
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = originalPut.apply(this, args);
      if (this.name === 'metadata') this.transaction.abort();
      return request;
    };
    let aborted = false;
    try {
      await first.save({ ...original, imported });
    } catch {
      aborted = true;
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    const afterAbort = await new ReaderStorage().load();
    await first.save({ ...original, imported });
    let conflict = false;
    try {
      await second.save({ ...original, imported: [] });
    } catch {
      conflict = true;
    }
    const afterConflict = await new ReaderStorage().load();
    return {
      aborted,
      afterAbort: afterAbort.imported.length,
      conflict,
      finalIds: afterConflict.imported.map((doc: { id: string }) => doc.id),
    };
  }, moduleUrl);
  expect(results).toEqual({
    aborted: true,
    afterAbort: 0,
    conflict: true,
    finalIds: ['new'],
  });
});

test('large content persists without localStorage and metadata updates do not rewrite documents', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const result = await page.evaluate(async (url) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url);
    const store = new ReaderStorage();
    const state = await store.load();
    const content = '中文 large document\n'.repeat(350000);
    const imported = [
      {
        id: 'large',
        name: 'large.md',
        content,
        origin: '本地导入',
        addedAt: 1,
      },
    ];
    await store.save({ ...state, imported });
    let documentWrites = 0;
    // oxlint-disable-next-line typescript/unbound-method -- Called with the original object store via apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'documents') documentWrites++;
      return put.apply(this, args);
    };
    try {
      await store.save({ ...state, imported, activeId: 'large' });
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    const reopened = await new ReaderStorage().load();
    return {
      documentWrites,
      exact: reopened.imported[0].content === content,
      legacy: localStorage.getItem('luna-md-reader-v1'),
    };
  }, moduleUrl);
  expect(result).toEqual({ documentWrites: 0, exact: true, legacy: null });
});
