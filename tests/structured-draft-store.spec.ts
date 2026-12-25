import { createHash } from 'node:crypto';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { structuredSample } from './support/structured-draft-fixture';
import type { DraftResource, DraftSnapshot, PortableDraftArchive } from '../lib/structured-draft-store';

const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const image = Buffer.from(imageBase64, 'base64');
const sample = structuredSample(createHash('sha256').update(image).digest('hex'), image.length);
const modulePath = '/@fs/' + path.resolve('lib/structured-draft-store.ts').replace(/\\/g, '/');
type ResourceFixture = Omit<DraftResource, 'bytes'> & { text: string };
function capacityFixture(materialId: string, prefix: string, originalText: string, ownedText?: string) {
  const original: ResourceFixture = { id: `${prefix}-original`, role: 'original', mediaType: 'application/octet-stream',
    byteVersion: createHash('sha256').update(originalText).digest('hex'), text: originalText };
  const source = { sourceId: `${prefix}-source`, byteVersion: original.byteVersion, byteLength: Buffer.byteLength(originalText) };
  const snapshot: DraftSnapshot = { content: { schema: 1, materialId, blocks: [
    { id: 'paragraph', kind: 'paragraph', text: '人工保留的正文', provenance: 'recognition', review: 'reviewed',
      sources: [{ ...source, pageIndex: 0, geometry: { width: 800, height: 1000, unit: 'image-px', origin: 'top-left', rotation: 0 } }] },
  ] }, sources: [{ ...source, resourceId: original.id }], resourceIds: [original.id] };
  const resources = [original];
  if (ownedText !== undefined) {
    const owned: ResourceFixture = { id: `${prefix}-owned`, role: 'owned', mediaType: 'image/png',
      byteVersion: createHash('sha256').update(ownedText).digest('hex'), text: ownedText };
    resources.push(owned); snapshot.resourceIds.push(owned.id);
    snapshot.content.blocks.push({ id: 'illustration', kind: 'image', resourceId: owned.id, caption: '稿件自有图片',
      provenance: 'manual', sources: [], review: 'reviewed' });
  }
  return { snapshot, resources };
}
test.beforeEach(async ({ page }) => {
  // Exercise real IndexedDB while keeping the existing Malo library unopened.
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
});

test('working edits, merged cells, formula and owned bytes reopen; portable backup restores the exact saved and recovery versions', async ({ page }) => {
  const databaseName = `malo-structured-sample-roundtrip-${test.info().workerIndex}`;
  const first = await page.evaluate(async ({ databaseName, sample, imageBase64, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const bytes = new Blob([Uint8Array.from(atob(imageBase64), character => character.charCodeAt(0))], { type: 'image/png' });
    const byteVersion = await module.hashBytes(bytes);
    const resources = ['original-image', 'owned-image'].map(id => ({ id, role: id === 'original-image' ? 'original' as const : 'owned' as const, mediaType: 'image/png', byteVersion, bytes }));
    const store = await module.openStructuredDraftStore(databaseName);
    const pending = store.putWorking('draft-1', 'material-1', 0, sample, resources, 10);
    // Caller changes during asynchronous hashing cannot change the submitted version.
    if (sample.content.blocks[0].kind === 'heading') sample.content.blocks[0].text = 'not submitted';
    const created = await pending;
    const saved = await store.commit('draft-1', created.revision, 20);
    const edited = structuredClone(saved.saved!);
    const table = edited.content.blocks[1];
    if (table.kind !== 'table') throw new Error('fixture-table');
    const paragraph = table.cells[2].blocks[0]; const formula = table.cells[3].blocks[0];
    if (paragraph.kind !== 'paragraph' || formula.kind !== 'formula') throw new Error('fixture-blocks');
    paragraph.text = '校订后的文字 😀'; paragraph.review = 'needs-review';
    formula.latex = '\\frac{9}{b}+x^2'; formula.review = 'needs-review';
    const working = await store.putWorking('draft-1', 'material-1', saved.revision, edited, [], 30);
    store.close();
    return { created, saved, working };
  }, { databaseName, sample, imageBase64, modulePath });
  expect(first.created.saved).toBeNull(); expect(first.created.savedAt).toBeNull();
  expect(first.saved.saved).toEqual(sample); expect(first.saved.working).toBeNull();
  expect(first.working.saved).toEqual(sample); expect(first.working.savedAt).toBe(20);
  await page.reload();
  const result = await page.evaluate(async ({ databaseName, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const store = await module.openStructuredDraftStore(databaseName);
    const reopened = await store.get('draft-1');
    const archive = JSON.parse(JSON.stringify(await store.exportBackup()));
    const target = await module.openStructuredDraftStore(`${databaseName}-restored`);
    await target.restoreBackup(archive);
    const restored = await target.get('draft-1');
    const secondArchive = await target.exportBackup();
    const saved = await target.commit('draft-1', restored!.revision, 40);
    store.close(); target.close();
    return { reopened, restored, archive, secondArchive, saved };
  }, { databaseName, modulePath });
  expect(result.reopened).toEqual(first.working); expect(result.restored).toEqual(first.working);
  expect(result.secondArchive).toEqual(result.archive);
  expect(result.archive.resources).toHaveLength(2);
  expect(result.archive.resources.every((resource: PortableDraftArchive['resources'][number]) => resource.base64 === imageBase64)).toBe(true);
  expect(result.saved.saved).toEqual(first.working.working); expect(result.saved.working).toBeNull();
  expect(result.saved.savedAt).toBe(40);
});

test('revision conflicts, checksum failures and transaction write failure leave the only manual version and original bytes intact', async ({ page }) => {
  const result = await page.evaluate(async ({ sample, imageBase64, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const bytes = new Blob([Uint8Array.from(atob(imageBase64), character => character.charCodeAt(0))]);
    const byteVersion = await module.hashBytes(bytes);
    const resources = ['original-image', 'owned-image'].map(id => ({ id, role: id === 'original-image' ? 'original' as const : 'owned' as const, mediaType: 'image/png', byteVersion, bytes }));
    const first = await module.openStructuredDraftStore('malo-structured-sample-conflicts');
    const second = await module.openStructuredDraftStore('malo-structured-sample-conflicts');
    const created = await first.putWorking('draft-1', 'material-1', 0, sample, resources, 10);
    const saved = await first.commit('draft-1', created.revision, 20);
    const baseline = await first.exportBackup();
    async function errorOf(operation: Promise<unknown>) { try { await operation; return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    const conflict = await errorOf(second.putWorking('draft-1', 'material-1', created.revision, sample, [], 30));
    const corrupt = await errorOf(first.putWorking('draft-1', 'material-1', saved.revision, sample,
      [{ ...resources[0], bytes: new Blob(['corrupt']) }], 30));
    const originalPut = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put')!.value as IDBObjectStore['put'];
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'drafts') throw new DOMException('fixture-quota', 'QuotaExceededError');
      return originalPut.apply(this, args);
    };
    let quota: string;
    const staged = { id: 'quota-staged-resource', role: 'owned' as const, mediaType: 'image/png', byteVersion, bytes };
    const stagedSnapshot = structuredClone(sample); stagedSnapshot.resourceIds.push(staged.id);
    try { quota = await errorOf(first.putWorking('draft-1', 'material-1', saved.revision, stagedSnapshot, [staged], 30)); }
    finally { IDBObjectStore.prototype.put = originalPut; }
    const afterFailure = await first.get('draft-1'); const backupAfterFailure = await first.exportBackup();
    const opening = indexedDB.open('malo-structured-sample-conflicts');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error);
    });
    const resourceCountRequest = database.transaction('resources').objectStore('resources').count();
    const resourceCount = await new Promise<number>((resolve, reject) => {
      resourceCountRequest.onsuccess = () => resolve(resourceCountRequest.result); resourceCountRequest.onerror = () => reject(resourceCountRequest.error);
    });
    database.close();
    const attempts = await Promise.allSettled([
      first.putWorking('draft-1', 'material-1', saved.revision, sample, [], 40),
      second.putWorking('draft-1', 'material-1', saved.revision, sample, [], 41),
    ]);
    const concurrent = attempts.map(result => result.status === 'fulfilled' ? 'saved' : (result.reason as Error).message);
    first.close(); second.close();
    return { conflict, corrupt, quota, saved, baseline, afterFailure, backupAfterFailure, resourceCount, concurrent };
  }, { sample, imageBase64, modulePath });
  expect(result.conflict).toBe('draft-revision-conflict'); expect(result.corrupt).toBe('draft-resource-hash-mismatch');
  expect(result.quota).toBe('fixture-quota'); expect(result.afterFailure).toEqual(result.saved);
  expect(result.backupAfterFailure).toEqual(result.baseline);
  expect(result.resourceCount).toBe(2);
  expect(result.concurrent.sort()).toEqual(['draft-revision-conflict', 'saved']);
});

test('corrupt or incomplete backups never partially restore and populated targets cannot be overwritten', async ({ page }) => {
  const result = await page.evaluate(async ({ sample, imageBase64, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const bytes = new Blob([Uint8Array.from(atob(imageBase64), character => character.charCodeAt(0))]);
    const byteVersion = await module.hashBytes(bytes);
    const resources = ['original-image', 'owned-image'].map(id => ({ id, role: id === 'original-image' ? 'original' as const : 'owned' as const, mediaType: 'image/png', byteVersion, bytes }));
    const source = await module.openStructuredDraftStore('malo-structured-sample-backup-source');
    await source.putWorking('draft-1', 'material-1', 0, sample, resources, 10);
    const archive = await source.exportBackup();
    const target = await module.openStructuredDraftStore('malo-structured-sample-backup-target');
    async function errorOf(value: unknown) { try { await target.restoreBackup(value); return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    const corrupt = structuredClone(archive); corrupt.resources[1].base64 = btoa('altered');
    const badHash = await errorOf(corrupt); const afterBadHash = await target.exportBackup();
    const invalidEncodings = [];
    for (const base64 of ['A', 'AAAA=', 'AA=A', 'AA-_', 'A===', '====', 'áááá', 'AA\n=']) {
      const invalid = structuredClone(archive); invalid.resources[0].base64 = base64;
      invalidEncodings.push(await errorOf(invalid));
    }
    const afterInvalidEncoding = await target.exportBackup();
    const incomplete = structuredClone(archive); incomplete.resources.pop();
    const missing = await errorOf(incomplete); const afterMissing = await target.exportBackup();
    await target.restoreBackup(archive);
    const original = await target.get('draft-1'); const occupied = await errorOf(archive);
    const afterOccupied = await target.get('draft-1');
    source.close(); target.close();
    return { badHash, afterBadHash, invalidEncodings, afterInvalidEncoding, missing, afterMissing, occupied, original, afterOccupied };
  }, { sample, imageBase64, modulePath });
  expect(result.badHash).toBe('draft-resource-hash-mismatch');
  expect(result.afterBadHash.records).toHaveLength(0); expect(result.afterBadHash.resources).toHaveLength(0);
  expect(result.invalidEncodings).toEqual(Array(8).fill('invalid-backup-bytes'));
  expect(result.afterInvalidEncoding.records).toHaveLength(0); expect(result.afterInvalidEncoding.resources).toHaveLength(0);
  expect(result.missing).toBe('missing-draft-resource');
  expect(result.afterMissing.records).toHaveLength(0); expect(result.afterMissing.resources).toHaveLength(0);
  expect(result.occupied).toBe('draft-restore-target-not-empty'); expect(result.afterOccupied).toEqual(result.original);
});

test('partial adoption can retain two byte versions of one original; reused resource identity cannot replace old evidence', async ({ page }) => {
  const result = await page.evaluate(async ({ sample, imageBase64, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const bytes = new Blob([Uint8Array.from(atob(imageBase64), character => character.charCodeAt(0))]);
    const byteVersion = await module.hashBytes(bytes);
    const resources = ['original-image', 'owned-image'].map(id => ({ id, role: id === 'original-image' ? 'original' as const : 'owned' as const, mediaType: 'image/png', byteVersion, bytes }));
    const store = await module.openStructuredDraftStore('malo-structured-sample-source-versions');
    const first = await store.putWorking('draft-1', 'material-1', 0, sample, resources, 10);
    const saved = await store.commit(first.id, first.revision, 20);
    const nextBytes = new Blob([bytes, 'source-version-fixture']);
    const nextVersion = await module.hashBytes(nextBytes);
    let collision: string;
    try {
      await store.putWorking(saved.id, saved.materialId, saved.revision, sample,
        [{ ...resources[0], bytes: nextBytes, byteVersion: nextVersion }], 30);
      collision = 'unexpected-success';
    } catch (error) { collision = (error as Error).message; }
    const adopted = structuredClone(saved.saved!);
    const source = { ...adopted.sources[0], byteVersion: nextVersion, byteLength: nextBytes.size, resourceId: 'original-image-v2' };
    adopted.sources.push(source); adopted.resourceIds.push(source.resourceId);
    const table = adopted.content.blocks[1]; if (table.kind !== 'table') throw new Error('fixture-table');
    const paragraph = table.cells[2].blocks[0]; if (paragraph.kind !== 'paragraph') throw new Error('fixture-block');
    paragraph.text = '采纳新版的这一个单元格'; paragraph.review = 'needs-review';
    paragraph.sources = [{ ...paragraph.sources[0], byteVersion: nextVersion, byteLength: nextBytes.size }];
    const working = await store.putWorking(saved.id, saved.materialId, saved.revision, adopted,
      [{ id: source.resourceId, role: 'original', mediaType: 'image/png', byteVersion: nextVersion, bytes: nextBytes }], 40);
    const archive = await store.exportBackup(); store.close();
    return { collision, saved, working, archive, nextVersion };
  }, { sample, imageBase64, modulePath });
  expect(result.collision).toBe('draft-resource-id-conflict');
  expect(result.working.saved).toEqual(result.saved.saved);
  expect(result.working.working!.sources.map(source => source.byteVersion)).toEqual([sample.sources[0].byteVersion, result.nextVersion]);
  expect(result.archive.resources).toHaveLength(3);
  expect(result.archive.resources.find(resource => resource.id === 'original-image')!.base64).toBe(imageBase64);
});

test('cumulative archive overflow rejects a second draft without changing saved, recovery or original bytes', async ({ page }) => {
  const first = capacityFixture('material-1', 'first', 'a'.repeat(16), 'b'.repeat(4));
  const second = capacityFixture('material-2', 'second', 'c'.repeat(16), 'd'.repeat(4));
  const result = await page.evaluate(async ({ first, second, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const name = 'malo-structured-sample-cumulative-budget';
    let store = await module.openStructuredDraftStore(name, { archiveByteBudget: 32 });
    const created = await store.putWorking('first', 'material-1', 0, first.snapshot,
      first.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 10);
    const saved = await store.commit('first', created.revision, 20);
    const recovery = structuredClone(first.snapshot);
    if (recovery.content.blocks[0].kind === 'paragraph') recovery.content.blocks[0].text = '尚未正式保存的校订';
    const baselineRecord = await store.putWorking('first', 'material-1', saved.revision, recovery, [], 30);
    const baseline = await store.exportBackup();
    let error: string;
    try {
      await store.putWorking('second', 'material-2', 0, second.snapshot,
        second.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 40);
      error = 'unexpected-success';
    } catch (failure) { error = (failure as Error).message; }
    store.close(); store = await module.openStructuredDraftStore(name, { archiveByteBudget: 32 });
    const after = await store.get('first'); const rejected = await store.get('second'); const backup = await store.exportBackup();
    const opening = indexedDB.open(name);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error);
    });
    const request = database.transaction('resources').objectStore('resources').getAll();
    const resources = await new Promise<DraftResource[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const retainedBytes = await Promise.all(resources.map(async resource => ({ id: resource.id, text: await resource.bytes.text() })));
    database.close(); store.close();
    return { error, baselineRecord, baseline, after, rejected, backup, retainedBytes };
  }, { first, second, modulePath });
  expect(result.error).toBe('draft-archive-budget'); expect(result.rejected).toBeUndefined();
  expect(result.after).toEqual(result.baselineRecord); expect(result.backup).toEqual(result.baseline);
  expect(result.retainedBytes.sort((a, b) => a.id.localeCompare(b.id))).toEqual(first.resources.map(({ id, text }) => ({ id, text })));
});

test('concurrent additions from two connections cannot jointly exceed the complete archive budget', async ({ page }) => {
  const first = capacityFixture('material-1', 'first', 'a'.repeat(16), 'b'.repeat(4));
  const second = capacityFixture('material-2', 'second', 'c'.repeat(16), 'd'.repeat(4));
  const result = await page.evaluate(async ({ first, second, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const name = 'malo-structured-sample-concurrent-budget';
    const one = await module.openStructuredDraftStore(name, { archiveByteBudget: 32 });
    const two = await module.openStructuredDraftStore(name, { archiveByteBudget: 32 });
    const attempts = await Promise.allSettled([
      one.putWorking('first', 'material-1', 0, first.snapshot, first.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 10),
      two.putWorking('second', 'material-2', 0, second.snapshot, second.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 20),
    ]);
    const outcomes = attempts.map(attempt => attempt.status === 'fulfilled' ? 'accepted' : (attempt.reason as Error).message);
    const archive = await one.exportBackup(); one.close(); two.close();
    return { outcomes, archive };
  }, { first, second, modulePath });
  expect(result.outcomes.sort()).toEqual(['accepted', 'draft-archive-budget']);
  expect(result.archive.records).toHaveLength(1); expect(result.archive.resources).toHaveLength(2);
  const winner = result.archive.records[0].id === 'first' ? first : second;
  expect(result.archive.records[0].working).toEqual(winner.snapshot);
  expect(result.archive.resources.map(resource => ({ id: resource.id, text: Buffer.from(resource.base64, 'base64').toString() })).sort((a, b) => a.id.localeCompare(b.id)))
    .toEqual(winner.resources.map(({ id, text }) => ({ id, text })));
});

test('shared original and owned resources count once across saved and recovery drafts and restore at the exact archive limit', async ({ page }) => {
  const first = capacityFixture('material-1', 'shared', 'a'.repeat(12), 'b'.repeat(8));
  const second = { ...structuredClone(first), snapshot: { ...structuredClone(first.snapshot),
    content: { ...structuredClone(first.snapshot.content), materialId: 'material-2' } } };
  const result = await page.evaluate(async ({ first, second, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const store = await module.openStructuredDraftStore('malo-structured-sample-shared-budget', { archiveByteBudget: 20 });
    const resources = first.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) }));
    const created = await store.putWorking('first', 'material-1', 0, first.snapshot, resources, 10);
    const saved = await store.commit('first', created.revision, 20);
    await store.putWorking('first', 'material-1', saved.revision, first.snapshot, [], 30);
    await store.putWorking('second', 'material-2', 0, second.snapshot, resources, 40);
    const archive = await store.exportBackup();
    const restored = await module.openStructuredDraftStore('malo-structured-sample-shared-budget-restored', { archiveByteBudget: 20 });
    await restored.restoreBackup(JSON.parse(JSON.stringify(archive)));
    const roundtrip = await restored.exportBackup(); store.close(); restored.close();
    return { archive, roundtrip };
  }, { first, second, modulePath });
  expect(result.archive.records).toHaveLength(2); expect(result.archive.resources).toHaveLength(2);
  expect(result.archive.records[0].saved).toEqual(first.snapshot); expect(result.archive.records[0].working).toEqual(first.snapshot);
  expect(result.archive.records[1].working).toEqual(second.snapshot); expect(result.roundtrip).toEqual(result.archive);
  expect(result.archive.resources.reduce((bytes, resource) => bytes + Buffer.from(resource.base64, 'base64').length, 0)).toBe(20);
});

test('replacing a recovery draft retains saved sources in its budget while releasing superseded recovery references', async ({ page }) => {
  const savedFixture = capacityFixture('material-1', 'saved', 'a'.repeat(12), 'b'.repeat(4));
  const recoveryFixture = capacityFixture('material-1', 'recovery', 'c'.repeat(8), 'd'.repeat(4));
  const overflowFixture = capacityFixture('material-1', 'overflow', 'e'.repeat(12), 'f'.repeat(8));
  const boundaryFixture = capacityFixture('material-1', 'boundary', 'g'.repeat(8), 'h'.repeat(8));
  const result = await page.evaluate(async ({ savedFixture, recoveryFixture, overflowFixture, boundaryFixture, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const store = await module.openStructuredDraftStore('malo-structured-sample-replacement-budget', { archiveByteBudget: 32 });
    const bytes = (fixture: typeof savedFixture) => fixture.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) }));
    const first = await store.putWorking('first', 'material-1', 0, savedFixture.snapshot, bytes(savedFixture), 10);
    const saved = await store.commit('first', first.revision, 20);
    const recovery = await store.putWorking('first', 'material-1', saved.revision, recoveryFixture.snapshot, bytes(recoveryFixture), 30);
    const baseline = await store.exportBackup();
    let error: string;
    try {
      await store.putWorking('first', 'material-1', recovery.revision, overflowFixture.snapshot, bytes(overflowFixture), 40);
      error = 'unexpected-success';
    } catch (failure) { error = (failure as Error).message; }
    const afterFailure = await store.get('first'); const backupAfterFailure = await store.exportBackup();
    const boundary = await store.putWorking('first', 'material-1', recovery.revision, boundaryFixture.snapshot, bytes(boundaryFixture), 50);
    const archive = await store.exportBackup(); store.close();
    return { error, recovery, afterFailure, baseline, backupAfterFailure, boundary, archive };
  }, { savedFixture, recoveryFixture, overflowFixture, boundaryFixture, modulePath });
  expect(result.error).toBe('draft-archive-budget'); expect(result.afterFailure).toEqual(result.recovery);
  expect(result.backupAfterFailure).toEqual(result.baseline); expect(result.boundary.saved).toEqual(savedFixture.snapshot);
  expect(result.boundary.working).toEqual(boundaryFixture.snapshot);
  expect(result.archive.resources.map(resource => resource.id).sort()).toEqual([...savedFixture.resources, ...boundaryFixture.resources].map(resource => resource.id).sort());
  expect(result.archive.resources.find(resource => resource.id === 'saved-original')!.base64).toBe(Buffer.from('a'.repeat(12)).toString('base64'));
});

test('a single original at the archive limit is accepted and one byte over is rejected atomically', async ({ page }) => {
  const boundary = capacityFixture('material-1', 'boundary', 'a'.repeat(32));
  const overflow = capacityFixture('material-1', 'overflow', 'b'.repeat(33));
  const result = await page.evaluate(async ({ boundary, overflow, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const store = await module.openStructuredDraftStore('malo-structured-sample-single-budget', { archiveByteBudget: 32 });
    const created = await store.putWorking('first', 'material-1', 0, boundary.snapshot,
      boundary.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 10);
    const baseline = await store.exportBackup(); let error: string;
    try {
      await store.putWorking('first', 'material-1', created.revision, overflow.snapshot,
        overflow.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 20);
      error = 'unexpected-success';
    } catch (failure) { error = (failure as Error).message; }
    const after = await store.get('first'); const backup = await store.exportBackup(); store.close();
    return { error, created, after, baseline, backup };
  }, { boundary, overflow, modulePath });
  expect(result.error).toBe('draft-archive-budget'); expect(result.after).toEqual(result.created); expect(result.backup).toEqual(result.baseline);
});

test('archive budgets can only tighten the sample ceiling and apply consistently to put, export and restore', async ({ page }) => {
  const fixture = capacityFixture('material-1', 'small', 'a'.repeat(12), 'b'.repeat(8));
  const result = await page.evaluate(async ({ fixture, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    async function errorOf(operation: Promise<unknown>) { try { await operation; return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    const invalid = await Promise.all([0, -1, 0.5, NaN, Infinity, module.STRUCTURED_DRAFT_SAMPLE_ARCHIVE_MAX_BYTES + 1].map((archiveByteBudget, index) =>
      errorOf(module.openStructuredDraftStore(`malo-structured-sample-invalid-budget-${index}`, { archiveByteBudget }))));
    const name = 'malo-structured-sample-tight-budget';
    const store = await module.openStructuredDraftStore(name, { archiveByteBudget: 20 });
    const created = await store.putWorking('first', 'material-1', 0, fixture.snapshot,
      fixture.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) })), 10);
    const archive = await store.exportBackup();
    const tightened = await module.openStructuredDraftStore(name, { archiveByteBudget: 19 });
    const put = await errorOf(tightened.commit('first', created.revision, 20));
    const exported = await errorOf(tightened.exportBackup());
    const target = await module.openStructuredDraftStore(`${name}-target`, { archiveByteBudget: 19 });
    const restored = await errorOf(target.restoreBackup(archive)); const empty = await target.exportBackup();
    const after = await store.get('first'); const backup = await store.exportBackup();
    store.close(); tightened.close(); target.close();
    return { ceiling: module.STRUCTURED_DRAFT_SAMPLE_ARCHIVE_MAX_BYTES, invalid, put, exported, restored, empty, created, after, archive, backup };
  }, { fixture, modulePath });
  expect(result.ceiling).toBe(32 * 1024 * 1024); expect(result.invalid).toEqual(Array(6).fill('invalid-draft-archive-budget'));
  expect([result.put, result.exported, result.restored]).toEqual(Array(3).fill('draft-archive-budget'));
  expect(result.empty.records).toEqual([]); expect(result.empty.resources).toEqual([]);
  expect(result.after).toEqual(result.created); expect(result.backup).toEqual(result.archive);
});

test('new unreferenced resources are refused and historical orphan bytes are preserved without consuming referenced archive budget', async ({ page }) => {
  const fixture = capacityFixture('material-1', 'original', 'a'.repeat(8));
  const orphan = capacityFixture('material-2', 'orphan', 'b'.repeat(4)).resources[0];
  const result = await page.evaluate(async ({ fixture, orphan, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/structured-draft-store');
    const name = 'malo-structured-sample-orphan-budget';
    let store = await module.openStructuredDraftStore(name, { archiveByteBudget: 12 });
    const originalResources = fixture.resources.map(({ text, ...resource }) => ({ ...resource, bytes: new Blob([text]) }));
    const { text, ...orphanMetadata } = orphan; const orphanResource = { ...orphanMetadata, bytes: new Blob([text]) };
    let rejected: string;
    try { await store.putWorking('first', 'material-1', 0, fixture.snapshot, [...originalResources, orphanResource], 10); rejected = 'unexpected-success'; }
    catch (error) { rejected = (error as Error).message; }
    const empty = await store.exportBackup();
    const created = await store.putWorking('first', 'material-1', 0, fixture.snapshot, originalResources, 20);
    const opening = indexedDB.open(name);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error);
    });
    // Simulate an orphan left by the earlier sample implementation, without a migration.
    const transaction = database.transaction('resources', 'readwrite'); transaction.objectStore('resources').add(orphanResource);
    await new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error); });
    store.close(); store = await module.openStructuredDraftStore(name, { archiveByteBudget: 8 });
    const updated = await store.putWorking('first', 'material-1', created.revision, fixture.snapshot, [], 30);
    const archive = await store.exportBackup();
    const read = database.transaction('resources').objectStore('resources').get(orphan.id);
    const retained = await new Promise<DraftResource>((resolve, reject) => { read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error); });
    const target = await module.openStructuredDraftStore(`${name}-restore`, { archiveByteBudget: 32 });
    const orphanArchive = structuredClone(archive); orphanArchive.resources.push({ ...orphanMetadata, base64: btoa(text) });
    let restoreError: string;
    try { await target.restoreBackup(orphanArchive); restoreError = 'unexpected-success'; } catch (error) { restoreError = (error as Error).message; }
    const restored = await target.exportBackup(); const retainedText = await retained.bytes.text();
    store.close(); target.close(); database.close();
    return { rejected, empty, updated, archive, retainedText, restoreError, restored };
  }, { fixture, orphan, modulePath });
  expect(result.rejected).toBe('unreferenced-draft-resource'); expect(result.empty.records).toEqual([]); expect(result.empty.resources).toEqual([]);
  expect(result.updated.revision).toBe(2); expect(result.archive.resources.map(resource => resource.id)).toEqual(['original-original']);
  expect(result.retainedText).toBe(orphan.text); expect(result.restoreError).toBe('unreferenced-draft-resource');
  expect(result.restored.records).toEqual([]); expect(result.restored.resources).toEqual([]);
});
