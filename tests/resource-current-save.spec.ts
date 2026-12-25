import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
const url = (file: string) => '/@fs/' + resolve(file).replaceAll('\\', '/');

test('resource intake commits with current inputs and aborts stale read or publication without orphan bytes or lost later drafts', async ({ page }) => {
  await page.route('**/__resource-current__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Resource CAS</title>' }));
  await page.goto('/__resource-current__');
  const result = await page.evaluate(async modules => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage) as typeof import('../lib/reader-storage');
    const { mainLibraryFixture } = await import(/* @vite-ignore */ modules.fixture) as typeof import('./support/main-library-fixture');
    const { snapshot, resources } = await mainLibraryFixture();
    snapshot.imported.push({ id: 'plain', name: 'human.md', content: 'saved', draft: 'initial human draft', origin: '本地导入', addedAt: 1 });
    const name = 'malo-library-test-resource-current-save', storage = new ReaderStorage({ databaseName: name });
    await storage.load(); await storage.saveWithResources(snapshot, resources);
    const image = resources.find(resource => resource.role === 'owned')!;
    const withImage = (source: typeof snapshot, resourceId: string) => {
      const next = structuredClone(source), block = next.imported[0].structured!.working!.content.blocks.find(block => block.kind === 'image');
      if (block?.kind !== 'image') throw new Error('fixture-image-missing');
      const previous = block.resourceId;
      next.imported[0].structured!.working!.resourceIds = next.imported[0].structured!.working!.resourceIds.map(id => id === previous ? resourceId : id);
      block.resourceId = resourceId; return next;
    };
    const accepted = withImage(snapshot, 'accepted-image');
    await storage.saveWithResourcesIfCurrent(accepted, [{ ...image, id: 'accepted-image' }], () => true);
    const errors: string[] = [];
    for (const phase of ['read', 'publish'] as const) {
      let current = true, observed = false;
      // oxlint-disable-next-line typescript/unbound-method -- Applied to the original IDB receiver below.
      const get = IDBObjectStore.prototype.get;
      // oxlint-disable-next-line typescript/unbound-method -- Applied to the original IDB receiver below.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.get = function(...args) {
        const request = get.apply(this, args);
        if (phase === 'read' && this.transaction.db.name === name && this.name === 'metadata' && args[0] === 'state')
          request.addEventListener('success', () => { observed = true; current = false; }, { once: true });
        return request;
      };
      IDBObjectStore.prototype.put = function(...args) {
        const request = put.apply(this, args);
        if (phase === 'publish' && this.transaction.db.name === name && this.name === 'metadata' && args[1] === 'state')
          request.addEventListener('success', () => { observed = true; current = false; }, { once: true });
        return request;
      };
      try { await storage.saveWithResourcesIfCurrent(withImage(accepted, `rejected-${phase}`), [{ ...image, id: `rejected-${phase}` }], () => current); }
      catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
      finally { IDBObjectStore.prototype.get = get; IDBObjectStore.prototype.put = put; }
      if (!observed) throw new Error('fixture-fence-not-reached');
    }
    const latest = structuredClone(accepted);
    latest.imported[1].draft = 'later independent human draft';
    await storage.save(latest); storage.close();
    const reopened = new ReaderStorage({ databaseName: name }), loaded = await reopened.load();
    const retained = await reopened.resourcesFor(loaded);
    const storedIds = await new Promise<string[]>((resolve, reject) => {
      const opening = indexedDB.open(name);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result, tx = db.transaction('resources'), read = tx.objectStore('resources').getAllKeys();
        tx.oncomplete = () => { db.close(); resolve(read.result.map(String).sort()); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    reopened.close();
    return { errors, loaded, expected: latest, retainedIds: retained.map(resource => resource.id).sort(), storedIds };
  }, { storage: url('lib/reader-storage.ts'), fixture: url('tests/support/main-library-fixture.ts') });
  expect(result.errors).toEqual(['library-input-changed', 'library-input-changed']);
  expect(result.loaded.imported).toEqual(result.expected.imported);
  expect(result.storedIds).toEqual(['accepted-image', 'original-image', 'owned-image']);
  expect(result.retainedIds).toEqual(result.storedIds);
});
