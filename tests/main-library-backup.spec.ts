import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import type { PortableLibraryManifest } from '../lib/portable-library-manifest';
import type { ReaderSnapshot } from '../lib/reader-storage';
import type { ReaderDocument } from '../lib/documents';
import type { DraftResource, DraftSnapshot } from '../lib/structured-draft-store';
import type { LibraryRecognition } from '../lib/library-structured';

const modulePath = '/@fs/' + path.resolve('lib/library-backup.ts').replace(/\\/g, '/');
const storagePath = '/@fs/' + path.resolve('lib/reader-storage.ts').replace(/\\/g, '/');
type FixtureResource = Omit<DraftResource, 'bytes'> & { base64: string };
function binary(id: string, role: DraftResource['role'], bytes: Buffer): FixtureResource {
  return { id, role, mediaType: role === 'original' ? 'application/pdf' : 'image/png',
    byteVersion: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') };
}
function fixture(largeOriginal = false) {
  const original = binary('saved-original', 'original', Buffer.from([0, 255, 10, 13, 128]));
  // More than the old regexp stack failure size, with chunk boundaries and
  // non-text bytes. These are serialization bytes, not a PDF/OCR quality claim.
  const working = binary('working-original', 'original', largeOriginal ? Buffer.alloc(6 * 1024 * 1024 + 2, 171) : Buffer.from([252, 250, 1, 0]));
  const owned = binary('owned-image', 'owned', Buffer.from([137, 80, 78, 71, 0, 255, 12]));
  function draft(resource: FixtureResource, text: string): DraftSnapshot {
    const source = { sourceId: 'source-kept', byteVersion: resource.byteVersion, byteLength: Buffer.from(resource.base64, 'base64').length };
    return { content: { schema: 1, materialId: 'material-1', blocks: [
      { id: 'heading-kept', kind: 'heading', level: 1, text, provenance: 'recognition', review: 'reviewed',
        sources: [{ ...source, pageIndex: 0, geometry: { width: 800, height: 1000, unit: 'image-px', origin: 'top-left', rotation: 0 } }] },
      { id: 'image-kept', kind: 'image', resourceId: owned.id, caption: '稿内图片', provenance: 'manual', review: 'reviewed', sources: [] },
    ] }, sources: [{ ...source, resourceId: resource.id }], resourceIds: [resource.id, owned.id] };
  }
  const saved = draft(original, '已保存 😀');
  const recovery = draft(working, '未保存人工修改 😀');
  const source = { sourceId: recovery.sources[0].sourceId, byteVersion: working.byteVersion, byteLength: recovery.sources[0].byteLength };
  const options = { preferDigitalText: false, scale: 2, rotation: 90 as const, maxPixels: 1_000_000 };
  const optionsVersion = 'original-v1-' + createHash('sha256').update(JSON.stringify([1, false, 2, 90, 1_000_000])).digest('hex');
  const engine = { id: 'fixture-local-ocr', version: '1', modelVersion: 'fixture-1' };
  const recognition: LibraryRecognition = { schema: 1, spec: { materialId: 'material-1', source, pageCount: 1, selectedPages: [0], optionsVersion, engines: { ocr: engine } }, options,
    accepted: [{ schema: 1, id: 'accepted-kept', materialId: 'material-1', source, pageIndex: 0,
      geometry: { width: 800, height: 1000, unit: 'image-px', origin: 'top-left', rotation: 0 }, engine, optionsVersion,
      method: 'ocr', state: 'complete', rawText: '候选诊断保留', blocks: [], diagnostics: [{ code: 'fixture-warning-kept', severity: 'warning' }] }] };
  const document: ReaderDocument = { id: 'material-1', name: '同名结构稿', content: '', origin: '本地导入', addedAt: 1,
    structured: { schema: 1, id: 'draft-kept', materialId: 'material-1', revision: 3, saved, working: recovery, savedAt: 10, updatedAt: 20 }, recognition };
  const snapshot: ReaderSnapshot = { imported: [document], activeId: document.id,
    positions: { [document.id]: { scrollTop: 120, percent: 30, updatedAt: 4 } },
    marks: [{ id: 'bookmark-incoming', documentId: document.id, heading: '章节', note: '书签', scrollTop: 120, percent: 30, createdAt: 3 }],
    annotations: [{ id: 'annotation-incoming', documentId: document.id, kind: 'comment', color: 'yellow', note: '批注', createdAt: 3,
      anchor: { quote: '人工', prefix: '', suffix: '', fingerprint: 'fixture', start: 0, occurrences: 1 } }] };
  return { snapshot, resources: [original, working, owned] };
}

function identityFixture() {
  const input = fixture();
  const doc = input.snapshot.imported[0], recognition = doc.recognition!;
  const savedSource = { ...doc.structured!.saved!.sources[0] };
  const workingSource = { ...recognition.spec.source };
  const page = (id: string, source: typeof workingSource) => ({
    ...structuredClone(recognition.accepted[0]), id, source,
    rawText: '保留识别历史',
    blocks: [{ id: 'result-local-block', kind: 'text' as const, confidence: 0.9,
      range: { start: 0, length: 6, unit: 'utf16' as const },
      location: { ...source, pageIndex: 0, geometry: recognition.accepted[0].geometry } }],
    diagnostics: [{ code: 'retain-block-reference', severity: 'warning' as const, blockId: 'result-local-block' }],
  });
  const currentPage = page('result-current', workingSource);
  const { resourceId: _resourceId, ...previousSource } = savedSource;
  const previousPage = page('result-previous', previousSource);
  const task = (id: string, result: typeof currentPage) => ({
    schema: 1 as const, id, revision: 3, spec: { ...structuredClone(recognition.spec), source: result.source },
    state: 'completed' as const, runId: null,
    pages: [{ pageIndex: 0, state: 'complete' as const, attempts: 1, resultId: result.id, errorCode: null }],
    createdAt: 1, updatedAt: 3,
  });
  recognition.task = task('task-current', currentPage);
  recognition.candidates = [currentPage];
  recognition.history = [{ task: task('task-previous', previousPage), candidates: [previousPage], options: structuredClone(recognition.options) }];
  recognition.accepted = [structuredClone(previousPage), structuredClone(currentPage)];
  doc.structuredView = { schema: 1, materialId: doc.id, mode: 'proofread', source: workingSource,
    sources: [{ source: previousSource, pageIndex: 0, scrollTop: 80 }, { source: workingSource, pageIndex: 0, scrollTop: 150 }],
    selectedBlockId: 'heading-kept', locationIndex: 0,
    selection: { kind: 'text', anchor: { blockId: 'heading-kept', offset: 0 }, head: { blockId: 'heading-kept', offset: 2 } },
    draftScroll: { normal: 100, proofread: 120 }, panel: true, narrowTab: 'original' };
  doc.sourceLinks = [{ sourceId: workingSource.sourceId, name: '原件.pdf', path: 'D:\\资料\\原件.pdf', version: workingSource,
    pageCount: 1, status: 'linked', checkedAt: 7, observedVersion: workingSource }];
  input.snapshot.positions![doc.id].anchor = { block: 0, textIndex: 0, offset: 1, y: 0.5, quote: '人工' };
  input.snapshot.marks![0].sourceLine = 2;
  input.snapshot.annotations![0].replies = [{ id: 'reply-local', text: '保留回复', createdAt: 4 }];
  return input;
}

function expectIndependentGraph(added: ReaderDocument, incoming: ReaderDocument) {
  expect(added.id).not.toBe(incoming.id);
  expect(added.structured).toEqual({ ...incoming.structured!, materialId: added.id,
    saved: { ...incoming.structured!.saved!, content: { ...incoming.structured!.saved!.content, materialId: added.id } },
    working: { ...incoming.structured!.working!, content: { ...incoming.structured!.working!.content, materialId: added.id } } });
  expect(added.structuredView).toEqual({ ...incoming.structuredView!, materialId: added.id });
  expect(added.sourceLinks).toEqual(incoming.sourceLinks!.map(({ checkedAt: _checkedAt, observedVersion: _observedVersion, ...link }) => ({ ...link, status: 'unchecked' })));
  const recognition = added.recognition!, previous = incoming.recognition!;
  expect(recognition.spec).toEqual({ ...previous.spec, materialId: added.id });
  expect(recognition.accepted).toEqual(previous.accepted.map(page => ({ ...page, materialId: added.id })));
  expect(recognition.candidates).toEqual(previous.candidates!.map(page => ({ ...page, materialId: added.id })));
  expect(recognition.task).toEqual({ ...previous.task!, id: recognition.task!.id, spec: { ...previous.task!.spec, materialId: added.id } });
  expect(recognition.task!.id).not.toBe(previous.task!.id);
  expect(recognition.history).toEqual(previous.history!.map((version, index) => ({ ...version,
    task: { ...version.task, id: recognition.history![index].task.id, spec: { ...version.task.spec, materialId: added.id } },
    candidates: version.candidates.map(page => ({ ...page, materialId: added.id })) })));
  for (let index = 0; index < recognition.history!.length; index++)
    expect(recognition.history![index].task.id).not.toBe(previous.history![index].task.id);
  expect(new Set([recognition.task!.id, ...recognition.history!.map(version => version.task.id)]).size).toBe(2);
}

test.beforeEach(async ({ page }) => {
  // A blank same-origin page loads only these modules. No Malo main page,
  // existing database, native bridge or real user profile is opened.
  await page.route('**/__main-library-backup__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Backup contract</title>' }));
  await page.goto('/__main-library-backup__');
});

test('v1 and v2 retain ordinary Markdown, text, path, draft and metadata; legacy structured backups are rejected', async ({ page }) => {
  const legacy: ReaderSnapshot = { imported: [{ id: 'md', name: '旧稿.md', content: '# 原稿\r\n😀', draft: '# 恢复稿', origin: '本地导入', addedAt: 1,
    filePath: 'D:\\资料\\旧稿.md', assetRoot: 'D:\\资料', fileVersion: 'old-version', encoding: 'utf-16le', lineEnding: 'crlf', fileKind: 'markdown', tags: ['旧标签'], favorite: true },
    { id: 'txt', name: 'plain.txt', content: '纯文本\r\n', origin: '本地导入', addedAt: 2, fileKind: 'text' }],
    activeId: 'md', positions: { md: { scrollTop: 100, percent: 10, updatedAt: 5 } } };
  const result = await page.evaluate(async ({ legacy, structured, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const outputs = [];
    const rejected = [];
    for (const version of [1, 2]) {
      const text = JSON.stringify({ format: 'moonreader-library-backup', version, snapshot: legacy });
      outputs.push({ sync: module.readLibraryBackup(text), complete: await module.readCompleteLibraryBackup(text) });
      try { await module.readCompleteLibraryBackup(JSON.stringify({ format: 'moonreader-library-backup', version, snapshot: structured })); rejected.push('unexpected-success'); }
      catch (error) { rejected.push((error as Error).message); }
    }
    return { outputs, rejected };
  }, { legacy, structured: fixture().snapshot, modulePath });
  for (const output of result.outputs) { expect(output.sync).toEqual(legacy); expect(output.complete).toEqual({ snapshot: legacy, resources: [] }); }
  expect(result.rejected).toEqual(['incomplete-structured-backup', 'incomplete-structured-backup']);
});

test('v3 roundtrip retains saved and working originals, owned bytes, accepted diagnostics and the captured draft', async ({ page }) => {
  const input = fixture(true);
  const result = await page.evaluate(async ({ input, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const resources = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))]) }));
    const pending = module.createCompleteLibraryBackup(input.snapshot, resources);
    const heading = input.snapshot.imported[0].structured!.working!.content.blocks[0];
    if (heading.kind === 'heading') heading.text = '晚到修改不可进入备份';
    const text = await pending;
    const restored = await module.readCompleteLibraryBackup(text);
    const restoredBytes = [];
    for (const resource of restored.resources) {
      const bytes = new Uint8Array(await resource.bytes.arrayBuffer());
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      restoredBytes.push({ id: resource.id, byteVersion: resource.byteVersion, hash, size: resource.bytes.size, first: bytes[0], last: bytes.at(-1) });
    }
    let synchronousError = '';
    try { module.readLibraryBackup(text); } catch (error) { synchronousError = (error as Error).message; }
    return { format: JSON.parse(text).format, version: JSON.parse(text).version, snapshot: restored.snapshot, restoredBytes, synchronousError };
  }, { input, modulePath });
  expect(result.format).toBe('moonreader-library-backup'); expect(result.version).toBe(3);
  expect(result.snapshot).toEqual(input.snapshot);
  for (const resource of input.resources) {
    const bytes = Buffer.from(resource.base64, 'base64');
    expect(result.restoredBytes.find(item => item.id === resource.id)).toEqual({ id: resource.id, byteVersion: resource.byteVersion, hash: resource.byteVersion, size: bytes.length, first: bytes[0], last: bytes.at(-1) });
  }
  expect(result.synchronousError).toBe('complete-backup-reader-required');
});

test('v3 rejects corrupt, missing, duplicate, extra and mismatched original resources and invalid base64', async ({ page }) => {
  const result = await page.evaluate(async ({ input, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const resources = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))]) }));
    const valid = JSON.parse(await module.createCompleteLibraryBackup(input.snapshot, resources));
    const mutations: Record<string, (backup: typeof valid) => void> = {
      corrupt: backup => { backup.resources[0].base64 = btoa(String.fromCharCode(1, 255, 10, 13, 128)); },
      missing: backup => { backup.resources.shift(); },
      duplicate: backup => { backup.resources.push(backup.resources[0]); },
      extra: backup => { backup.resources.push({ ...backup.resources[0], id: 'orphan' }); },
      size: backup => { backup.resources[0].byteLength++; },
      role: backup => { backup.resources[0].role = 'owned'; },
      version: backup => { backup.resources[0].byteVersion = 'f'.repeat(64); },
      base64: backup => { backup.resources[0].base64 = '!!!!'; },
      noncanonical: backup => { backup.resources[2].base64 = backup.resources[2].base64.slice(0, -4) + 'DB=='; },
      identity: backup => { backup.resources[0].id = ''; },
    };
    const errors: Record<string, string> = {};
    for (const [name, mutate] of Object.entries(mutations)) {
      const changed = structuredClone(valid); mutate(changed);
      try { await module.readCompleteLibraryBackup(JSON.stringify(changed)); errors[name] = 'unexpected-success'; }
      catch (error) { errors[name] = (error as Error).message; }
    }
    return errors;
  }, { input: fixture(), modulePath });
  expect(result).toEqual({ corrupt: 'draft-resource-hash-mismatch', missing: 'missing-draft-resource', duplicate: 'duplicate-draft-resource', extra: 'unreferenced-draft-resource',
    size: 'backup-resource-size-mismatch', role: 'draft-original-mismatch', version: 'draft-original-mismatch', base64: 'invalid-backup-resource-base64', noncanonical: 'invalid-backup-resource-base64', identity: 'invalid-draft-id' });
});

test('same-backup copies retain marks, annotations, proofreading and recognition references without sharing task locks', async ({ page }) => {
  const incoming = identityFixture().snapshot;
  const current = structuredClone(incoming);
  const currentHeading = current.imported[0].structured!.working!.content.blocks[0];
  if (currentHeading.kind === 'heading') currentHeading.text = '现有未保存内容';
  current.marks![0].note = '原库书签'; current.annotations![0].note = '原库批注';
  current.positions!['material-1'].percent = 80;
  const result = await page.evaluate(async ({ current, incoming, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    let serial = 0;
    const merged = module.mergeLibraryBackup(current, incoming, () => `restored-${++serial}`);
    const copied = merged.imported[1];
    const lockKeys = [current.imported[0].recognition!.task!.id, copied.recognition!.task!.id]
      .map(taskId => `malo-recognition-task:moonreader-library:${taskId}`);
    const locksIndependent = await navigator.locks.request(lockKeys[0], () =>
      navigator.locks.request(lockKeys[1], { ifAvailable: true }, lock => !!lock));
    let collision = '';
    try { module.mergeLibraryBackup(current, incoming, () => 'material-1'); } catch (error) { collision = (error as Error).message; }
    return { merged, current, incoming, collision, locksIndependent };
  }, { current, incoming, modulePath });
  expect(result.current).toEqual(current); expect(result.incoming).toEqual(incoming);
  expect(result.merged.imported).toHaveLength(2); expect(result.merged.imported[0]).toEqual(current.imported[0]);
  const added = result.merged.imported[1];
  expectIndependentGraph(added, incoming.imported[0]);
  expect(result.merged.marks).toEqual([current.marks![0], { ...incoming.marks![0], id: result.merged.marks![1].id, documentId: added.id }]);
  expect(result.merged.marks![1].id).not.toBe(incoming.marks![0].id);
  expect(result.merged.annotations).toEqual([current.annotations![0], { ...incoming.annotations![0], id: result.merged.annotations![1].id, documentId: added.id }]);
  expect(result.merged.annotations![1].id).not.toBe(incoming.annotations![0].id);
  expect(result.merged.positions![added.id]).toEqual(incoming.positions!['material-1']);
  expect(result.merged.positions!['material-1']).toEqual(current.positions!['material-1']);
  expect(result.locksIndependent).toBe(true);
  expect(result.collision).toBe('backup-document-id-collision');
});

test('record collisions on distinct same-name documents copy safely while ordinary identity and repeated merges retain deduplication', async ({ page }) => {
  const result = await page.evaluate(async ({ modulePath }) => {
    const { mergeLibraryBackup } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const doc: ReaderDocument = { id: 'ordinary', name: 'same.md', content: '# 同稿', draft: '# 现有未保存', origin: '本地导入', addedAt: 1 };
    const mark = { id: 'mark', documentId: doc.id, heading: '章节', note: '原书签', scrollTop: 2, percent: 5, createdAt: 1 };
    const annotation = { id: 'annotation', documentId: doc.id, kind: 'comment' as const, color: 'yellow' as const, note: '原批注', createdAt: 1,
      anchor: { quote: '同稿', prefix: '', suffix: '', fingerprint: 'fixture', start: 0, occurrences: 1 } };
    const current: ReaderSnapshot = { imported: [doc], marks: [mark], annotations: [annotation], positions: { ordinary: { scrollTop: 2, percent: 5, updatedAt: 1 } } };
    const incoming = structuredClone(current);
    incoming.imported[0].draft = '# 备份修改'; incoming.marks![0].note = '备份书签'; incoming.annotations![0].note = '备份批注';
    incoming.positions!.ordinary.percent = 30;
    incoming.marks!.push({ ...mark, id: 'non-conflicting' });
    const reused = mergeLibraryBackup(current, incoming, () => { throw new Error('unexpected-allocation'); });
    const repeated = mergeLibraryBackup(reused, incoming, () => { throw new Error('unexpected-allocation'); });
    const distinct = structuredClone(incoming);
    distinct.imported[0].id = 'different'; distinct.imported[0].content = '# 不同资料';
    distinct.marks!.forEach(item => { item.documentId = 'different'; }); distinct.annotations![0].documentId = 'different';
    distinct.positions = { different: incoming.positions!.ordinary };
    let serial = 0;
    const distinctMerged = mergeLibraryBackup(current, distinct, () => `record-${++serial}`);
    const pathCurrent = { ...doc, filePath: 'D:\\资料\\Same.md' };
    const pathIncoming = { ...doc, id: 'other-native-id', name: 'SAME.md', filePath: 'd:/资料/same.md', content: '# 备份磁盘版本' };
    const samePath = mergeLibraryBackup({ imported: [pathCurrent] }, { imported: [pathIncoming] }, () => { throw new Error('unexpected-allocation'); });
    return { current, reused, repeated, distinct, distinctMerged, samePath };
  }, { modulePath });
  expect(result.reused.imported).toEqual(result.current.imported);
  expect(result.reused.positions).toEqual(result.current.positions);
  expect(result.reused.marks).toEqual([...result.current.marks!, { ...result.current.marks![0], id: 'non-conflicting' }]);
  expect(result.reused.annotations).toEqual(result.current.annotations);
  expect(result.repeated).toEqual(result.reused);
  expect(result.distinctMerged.imported).toHaveLength(2);
  expect(result.distinctMerged.imported[0]).toEqual(result.current.imported[0]);
  expect(result.distinctMerged.imported[1].id).toBe('different');
  expect(result.distinctMerged.marks!.filter(item => item.documentId === 'different')).toEqual([
    { ...result.distinct.marks![0], id: 'record-1' }, result.distinct.marks![1],
  ]);
  expect(result.distinctMerged.annotations![1]).toEqual({ ...result.distinct.annotations![0], id: 'record-2' });
  expect(result.samePath.imported).toHaveLength(1);
  expect(result.samePath.imported[0].draft).toBe('# 现有未保存');
});

test('complete-copy restore commits resources atomically, reopens intact and leaves persistence unchanged on allocator or transaction failure', async ({ page }) => {
  const input = identityFixture();
  const result = await page.evaluate(async ({ input, modulePath, storagePath }) => {
    const backup = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const { ReaderStorage } = await import(/* @vite-ignore */ storagePath) as typeof import('../lib/reader-storage');
    const databaseName = 'malo-library-test-f02-copy-identity';
    const storage = new ReaderStorage({ databaseName });
    const resources = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]) }));
    const current = structuredClone(input.snapshot);
    const heading = current.imported[0].structured!.working!.content.blocks[0];
    if (heading.kind === 'heading') heading.text = '原库持续保留的人工稿';
    current.marks![0].note = '原库书签'; current.annotations![0].note = '原库批注';
    current.positions!['material-1'].percent = 80;
    async function rawState() {
      const opened = indexedDB.open(databaseName);
      const db = await new Promise<IDBDatabase>((resolve, reject) => { opened.onsuccess = () => resolve(opened.result); opened.onerror = () => reject(opened.error); });
      try {
        const tx = db.transaction(['documents', 'metadata', 'resources', 'backups']);
        const requests = ['documents', 'metadata', 'resources', 'backups'].map(name => tx.objectStore(name).getAll());
        await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
        const [documents, metadata, assets, backups] = requests.map(request => request.result);
        const bytes = [];
        for (const asset of assets as DraftResource[]) bytes.push({ ...asset, bytes: [...new Uint8Array(await asset.bytes.arrayBuffer())] });
        return { documents, metadata, resources: bytes, backups };
      } finally { db.close(); }
    }
    try {
      await storage.load(); await storage.saveWithResources(current, resources);
      const before = await rawState();
      const text = await backup.createCompleteLibraryBackup(input.snapshot, resources);
      const incoming = await backup.readCompleteLibraryBackup(text);
      const failures: string[] = [];
      const generators = [
        () => '',
        () => 'bookmark-incoming', // Must not steal even a later incoming record.
        () => 'repeated-generated-id',
        (() => { let count = 0; return () => { if (++count === 5) throw new Error('fixture-generator-failed'); return `before-failure-${count}`; }; })(),
      ];
      const failedStates = [];
      for (const createId of generators) {
        try { await storage.saveWithResources(backup.mergeLibraryBackup(current, incoming.snapshot, createId), incoming.resources); failures.push('unexpected-success'); }
        catch (error) { failures.push((error as Error).message); }
        failedStates.push(await rawState());
      }
      let count = 0;
      const merged = backup.mergeLibraryBackup(current, incoming.snapshot, () => `complete-copy-${++count}`);
      // Preserve the original method for restoration; injection applies it with
      // the actual object store as receiver throughout the transaction.
      // oxlint-disable-next-line typescript/unbound-method
      const put = IDBObjectStore.prototype.put;
      let transactionFailure = '';
      let inserted = 0;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        if (this.name === 'documents') inserted++;
        if (this.name === 'metadata') this.transaction.abort();
        return request;
      };
      try { await storage.saveWithResources(merged, incoming.resources); }
      catch (error) { transactionFailure = (error as Error).message; }
      finally { IDBObjectStore.prototype.put = put; }
      const afterAbort = await rawState();
      await storage.saveWithResources(merged, incoming.resources);
      storage.close();
      const reopen = new ReaderStorage({ databaseName });
      try {
        const reopened = await reopen.load(), retained = await reopen.resourcesFor(reopened);
        const reopenedResources = [];
        for (const asset of retained) reopenedResources.push({ id: asset.id, role: asset.role, mediaType: asset.mediaType, byteVersion: asset.byteVersion,
          bytes: [...new Uint8Array(await asset.bytes.arrayBuffer())] });
        const repeated = backup.mergeLibraryBackup(reopened, incoming.snapshot, () => `repeat-copy-${++count}`);
        await reopen.saveWithResources(repeated, incoming.resources);
        reopen.close();
        const finalStorage = new ReaderStorage({ databaseName });
        try { return { current, before, failures, failedStates, transactionFailure, inserted, afterAbort, reopened, reopenedResources, repeated: await finalStorage.load() }; }
        finally { finalStorage.close(); }
      } finally { reopen.close(); }
    } finally { storage.close(); }
  }, { input, modulePath, storagePath });
  expect(result.failures).toEqual(['backup-document-id-collision', 'backup-document-id-collision', 'backup-task-id-collision', 'fixture-generator-failed']);
  for (const failed of result.failedStates) expect(failed).toEqual(result.before);
  expect(result.transactionFailure).toBe('save-aborted');
  expect(result.inserted).toBeGreaterThan(0);
  expect(result.afterAbort).toEqual(result.before);
  expect(result.reopened.imported).toHaveLength(2);
  expect(result.reopened.imported[0]).toEqual(result.current.imported[0]);
  const added = result.reopened.imported[1];
  expectIndependentGraph(added, input.snapshot.imported[0]);
  expect(result.reopened.marks![0]).toEqual(result.current.marks![0]);
  expect(result.reopened.annotations![0]).toEqual(result.current.annotations![0]);
  expect(result.reopened.marks![1]).toEqual({ ...input.snapshot.marks![0], id: result.reopened.marks![1].id, documentId: added.id });
  expect(result.reopened.annotations![1]).toEqual({ ...input.snapshot.annotations![0], id: result.reopened.annotations![1].id, documentId: added.id });
  expect(result.reopened.positions!['material-1']).toEqual(result.current.positions!['material-1']);
  expect(result.reopened.positions![added.id]).toEqual(input.snapshot.positions!['material-1']);
  expect(result.reopenedResources).toEqual(expect.arrayContaining(input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: [...Buffer.from(base64, 'base64')] }))));
  expect(result.reopenedResources).toHaveLength(input.resources.length);
  expect(result.repeated.imported).toHaveLength(3);
  expect(result.repeated.imported.slice(0, 2)).toEqual(result.reopened.imported);
  const second = result.repeated.imported[2];
  expectIndependentGraph(second, input.snapshot.imported[0]);
  expect(result.repeated.marks!.map(item => item.documentId)).toEqual(result.repeated.imported.map(doc => doc.id));
  expect(result.repeated.annotations!.map(item => item.documentId)).toEqual(result.repeated.imported.map(doc => doc.id));
  expect(new Set(result.repeated.marks!.map(item => item.id)).size).toBe(3);
  expect(new Set(result.repeated.annotations!.map(item => item.id)).size).toBe(3);
  expect(new Set(result.repeated.imported.flatMap(doc => [doc.recognition!.task!.id, doc.recognition!.history![0].task.id])).size).toBe(6);
});

test('library restore confirmation publishes the full same-backup copy only after its real storage commit and survives reload', async ({ page }) => {
  const input = identityFixture();
  const seeded = await page.evaluate(async ({ input, modulePath, storagePath }) => {
    const backup = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const { ReaderStorage } = await import(/* @vite-ignore */ storagePath) as typeof import('../lib/reader-storage');
    const resources = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]) }));
    const current = structuredClone(input.snapshot);
    current.imported.push({ id: 'readable-active', name: '继续阅读.md', content: '# 继续阅读', origin: '本地导入', addedAt: 2 });
    current.activeId = 'readable-active';
    const storage = new ReaderStorage();
    try {
      await storage.load(); await storage.saveWithResources(current, resources);
      return { original: current.imported[0], text: await backup.createCompleteLibraryBackup(input.snapshot, resources) };
    } finally { storage.close(); }
  }, { input, modulePath, storagePath });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library').getAttribute('data-expanded') !== 'true') await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '更多资料库操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '备份与恢复…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '备份与恢复', exact: true });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: '从备份恢复', exact: true }).click();
  await (await chooser).setFiles({ name: 'same-backup.json', mimeType: 'application/json', buffer: Buffer.from(seeded.text) });
  await page.getByRole('dialog', { name: '恢复备份', exact: true }).getByRole('button', { name: '继续', exact: true }).click();
  const read = () => page.evaluate(async ({ storagePath }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storagePath) as typeof import('../lib/reader-storage');
    const storage = new ReaderStorage();
    try {
      const snapshot = await storage.load(), resources = await storage.resourcesFor(snapshot);
      return { snapshot, resources: resources.map(asset => ({ id: asset.id, byteVersion: asset.byteVersion, size: asset.bytes.size })) };
    } finally { storage.close(); }
  }, { storagePath });
  await expect.poll(async () => (await read()).snapshot.imported.length).toBe(3);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const restored = await read();
  expect(restored.snapshot.imported[0]).toEqual(seeded.original);
  const added = restored.snapshot.imported.find(doc => doc.structured && doc.id !== seeded.original.id)!;
  expectIndependentGraph(added, input.snapshot.imported[0]);
  expect(restored.snapshot.marks!.find(item => item.documentId === seeded.original.id)).toEqual(input.snapshot.marks![0]);
  expect(restored.snapshot.annotations!.find(item => item.documentId === seeded.original.id)).toEqual(input.snapshot.annotations![0]);
  expect(restored.snapshot.marks!.find(item => item.documentId === added.id)).toEqual({ ...input.snapshot.marks![0], id: expect.any(String), documentId: added.id });
  expect(restored.snapshot.annotations!.find(item => item.documentId === added.id)).toEqual({ ...input.snapshot.annotations![0], id: expect.any(String), documentId: added.id });
  expect(restored.resources).toEqual(expect.arrayContaining(input.resources.map(asset => ({ id: asset.id, byteVersion: asset.byteVersion, size: Buffer.from(asset.base64, 'base64').length }))));
  expect(restored.resources).toHaveLength(input.resources.length);
});

test('06-04/05/07 · 共用图片在保留稿中仅由未存版本引用，取消、恢复、移除和清理重试均保留原图', async ({page,browser,baseURL},info) => {
  const images = await page.evaluate(() => ['#16796f','#924811'].map(color => {
    const canvas = document.createElement('canvas');
    canvas.width = 12; canvas.height = 8;
    const context = canvas.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0,0,12,8);
    return canvas.toDataURL().split(',')[1];
  }));
  const resources = images.map((value,i) => binary(i ? 'unique' : 'shared','owned',Buffer.from(value,'base64')));
  const draft = (materialId:string, text:string, resourceIds:string[]):DraftSnapshot => ({
    content:{ schema:1, materialId, blocks:[
      { id:materialId+'-text', kind:'paragraph', text, provenance:'manual', review:'reviewed', sources:[] },
      ...resourceIds.map(id => ({
        id:materialId+'-'+id, kind:'image' as const, resourceId:id, caption:id,
        provenance:'manual' as const, review:'reviewed' as const, sources:[],
      })),
    ] },
    sources:[], resourceIds,
  });
  const documents:ReaderDocument[] = ['keep','remove'].map((id,i) => ({
    id, name:i ? '待移除稿' : '未存稿', content:'', origin:'本地导入', addedAt:i+1,
    structured:{ schema:1, id:id+'-draft', materialId:id, revision:1, savedAt:1, updatedAt:2,
      saved:i ? draft(id,'另一份稿',['shared','unique']) : draft(id,'保存稿',[]),
      working:i ? null : draft(id,'保留这行未存文字',['shared']),
    },
  }));
  await page.evaluate(async ({storagePath,documents,resources}) => {
    const {ReaderStorage} = await import(/* @vite-ignore */ storagePath) as typeof import('../lib/reader-storage');
    const storage = new ReaderStorage();
    try {
      await storage.load();
      await storage.saveWithResources({imported:documents,activeId:'keep'},resources.map(({base64,...r})=>({
        ...r, bytes:new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:r.mediaType}),
      })));
    } finally { storage.close(); }
  }, {storagePath,documents,resources});

  const diskPath = '/@fs/' + path.resolve('tests/support/library-resource-cleanup-fixture.ts').replace(/\\/g,'/');
  const disk = (target:Page) => target.evaluate(async modulePath => {
    const {readCleanupDisk} = await import(/* @vite-ignore */ modulePath) as typeof import('./support/library-resource-cleanup-fixture');
    const stored = await readCleanupDisk('moonreader-library');
    return {
      docs:stored.documents.map(doc=>({id:doc.id,structured:doc.structured})),
      resources:await Promise.all(stored.resources.map(async item=>({
        id:item.id,base64:btoa(String.fromCharCode(...new Uint8Array(await item.bytes.arrayBuffer()))),
      }))),
    };
  },diskPath);
  const ready = async (target:Page) => {
    await expect(target.locator('main')).toHaveAttribute('data-storage-state','saved');
    await expect(target.locator('#startup-shell')).toHaveCount(0);
    if (await target.locator('#document-library[data-expanded=false]').count()) await target.locator('#library-trigger').click();
  };
  const menu = async (target:Page, name:string) => {
    await target.getByRole('button',{name:'更多资料库操作'}).click();
    await target.getByRole('menuitem',{name,exact:true}).click();
  };
  const remove = async (target:Page,id:string) => {
    await target.locator('[data-row-key="d:'+id+'"]').click({button:'right'});
    await target.getByRole('menuitem',{name:'从资料库移除',exact:true}).click();
    return target.locator('.library-remove-dialog');
  };
  const readable = async (target:Page) => {
    const editor = target.locator('.structured-proofreading-workspace');
    await expect(editor).toContainText('保留这行未存文字');
    await expect(editor.locator('img[alt=shared]')).toHaveJSProperty('naturalWidth',12);
  };
  await page.goto('/');
  await ready(page);
  await readable(page);
  const initial = await disk(page);
  const cancelled = await remove(page,'keep');
  await expect(cancelled.getByRole('button',{name:'放弃草稿并移除'})).toBeVisible();
  const cancel = cancelled.getByRole('button',{name:'取消',exact:true});
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(cancelled).toBeHidden();
  expect(await disk(page)).toEqual(initial);

  await menu(page,'备份与恢复…');
  await page.getByRole('dialog',{name:'备份与恢复',exact:true}).getByRole('button',{name:'创建备份'}).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('dialog',{name:'创建便携资料包'}).getByRole('button',{name:'创建备份'}).click();
  const file = info.outputPath('pair.json');
  await (await pending).saveAs(file);
  const archive = JSON.parse(await readFile(file,'utf8')) as {manifest:PortableLibraryManifest;resources:FixtureResource[]};
  expect(archive.manifest.materials).toMatchObject([
    {id:'keep',working:true,resources:['shared']},{id:'remove',working:false,resources:['shared','unique']},
  ]);
  expect(archive.manifest.resources).toHaveLength(2);
  expect(archive.resources.map(({id,base64})=>({id,base64}))).toEqual(initial.resources);

  const target = await browser.newPage({baseURL});
  try {
    await target.goto('/');
    await ready(target);
    expect(await disk(target)).toEqual({docs:[],resources:[]});
    await menu(target,'备份与恢复…');
    const chooser = target.waitForEvent('filechooser');
    await target.getByRole('dialog',{name:'备份与恢复',exact:true}).getByRole('button',{name:'从备份恢复'}).click();
    await (await chooser).setFiles(file);
    await target.getByRole('dialog',{name:'恢复备份',exact:true}).getByRole('button',{name:'继续'}).click();
    await expect.poll(() => disk(target)).toEqual(initial);
    await target.getByRole('dialog',{name:'备份与恢复',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
    await target.locator('[data-row-key="d:keep"]').click();
    await readable(target);
    const removal = await remove(target,'remove');
    await removal.getByRole('button',{name:'确认移除',exact:true}).click();
    await expect(removal).toBeHidden();
    const remaining = {docs:initial.docs.filter(doc=>doc.id==='keep'),resources:initial.resources};
    expect(await disk(target)).toEqual(remaining);
    // End the undo lease before asking which image really became unreferenced.
    await target.reload();
    await ready(target);
    await readable(target);
    await menu(target,'清理未引用资源…');
    const cleanup = target.getByRole('dialog',{name:'清理未引用资源',exact:true});
    const confirm = cleanup.getByRole('button',{name:'清理 1 项',exact:true});
    await expect(confirm).toBeEnabled();
    await target.evaluate(() => {
      // oxlint-disable-next-line typescript/unbound-method -- Preserve the native receiver on the intercepted operation.
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function(key) {
        const request = remove.call(this,key);
        if (this.transaction.db.name==='moonreader-library' && this.name==='resources' && key==='unique') {
          IDBObjectStore.prototype.delete = remove;
          this.transaction.abort();
        }
        return request;
      };
    });
    await confirm.click();
    await expect(cleanup.getByRole('alert')).toContainText('资源清理未完成。请点“重新检查”，核对清单后重试。');
    expect(await disk(target)).toEqual(remaining);
    await cleanup.getByRole('button',{name:'重新检查'}).click();
    await confirm.click();
    await expect(cleanup).toContainText('已清理 1 项');
    await cleanup.getByRole('button',{name:'完成'}).click();
    await target.reload();
    await ready(target);
    await readable(target);
    expect(await disk(target)).toEqual({...remaining,resources:initial.resources.filter(r=>r.id==='shared')});
    expect(await disk(page)).toEqual(initial);
  } finally { await target.close(); }
});

test('backup rejects credentials and changed recognition options while retaining accepted diagnostics', async ({ page }) => {
  const result = await page.evaluate(async ({ input, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    const resources = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))]) }));
    const valid = await module.createCompleteLibraryBackup(input.snapshot, resources);
    const changed = structuredClone(input.snapshot); changed.imported[0].recognition!.options.scale = 3;
    const credentials = { ...structuredClone(input.snapshot), credentials: { apiKey: 'must-not-export' } };
    const importedCredentials = JSON.parse(valid); importedCredentials.snapshot.credentials = { accessToken: 'must-not-import' };
    async function errorOf(operation: Promise<unknown>) { try { await operation; return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    return { options: await errorOf(module.createCompleteLibraryBackup(changed, resources)), credentials: await errorOf(module.createCompleteLibraryBackup(credentials, resources)),
      importedCredentials: await errorOf(module.readCompleteLibraryBackup(JSON.stringify(importedCredentials))),
      diagnostics: (await module.readCompleteLibraryBackup(valid)).snapshot.imported[0].recognition!.accepted[0].diagnostics };
  }, { input: fixture(), modulePath });
  expect(result.options).toBe('recognition-options-changed'); expect(result.credentials).toBe('backup-contains-credentials'); expect(result.importedCredentials).toBe('backup-contains-credentials');
  expect(result.diagnostics).toEqual(fixture().snapshot.imported[0].recognition!.accepted[0].diagnostics);
});

test('original, combined resources, metadata and complete backup budgets reject before any binary read and never omit originals', async ({ page }) => {
  const result = await page.evaluate(async ({ input, modulePath }) => {
    const module = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/library-backup');
    let reads = 0;
    const mib = 1024 * 1024;
    function guarded(size: number) {
      const blob = new Blob([new Uint8Array(size)]);
      blob.arrayBuffer = async () => { reads++; throw new Error('binary-read-not-allowed'); };
      return blob;
    }
    const tiny = input.resources.map(({ base64, ...resource }) => ({ ...resource, bytes: guarded(atob(base64).length) }));
    async function errorOf(snapshot: ReaderSnapshot, resources: DraftResource[]) {
      try { await module.createCompleteLibraryBackup(snapshot, resources); return 'unexpected-success'; } catch (error) { return (error as Error).message; }
    }
    function resourceSized(size: number) {
      const snapshot = structuredClone(input.snapshot);
      delete snapshot.imported[0].recognition;
      const resources = tiny.map(resource => ({ ...resource, bytes: resource.role === 'original' ? guarded(size) : resource.bytes }));
      for (const draft of [snapshot.imported[0].structured!.saved!, snapshot.imported[0].structured!.working!]) {
        draft.sources[0].byteLength = size;
        const location = draft.content.blocks[0].sources[0]; location.byteLength = size;
      }
      return { snapshot, resources };
    }
    const original = resourceSized(32 * mib + 1);
    const combined = resourceSized(32 * mib);
    const metadata = structuredClone(input.snapshot);
    const recognition = metadata.imported[0].recognition!;
    // Each result must satisfy the independent 512 KiB result limit before the
    // aggregate structural metadata budget is the condition under test.
    recognition.spec.pageCount = 20; recognition.spec.selectedPages = Array.from({ length: 20 }, (_, index) => index);
    recognition.accepted = Array.from({ length: 20 }, (_, index) => ({ ...structuredClone(recognition.accepted[0]), id: `accepted-${index}`, pageIndex: index, rawText: 'a'.repeat(450_000) }));
    const envelope = resourceSized(32 * mib);
    for (const draft of [envelope.snapshot.imported[0].structured!.saved!, envelope.snapshot.imported[0].structured!.working!]) {
      draft.resourceIds = draft.resourceIds.filter(id => id !== 'owned-image'); draft.content.blocks = [draft.content.blocks[0]];
    }
    envelope.resources = envelope.resources.filter(resource => resource.role === 'original');
    envelope.snapshot.imported.push({ id: 'ordinary-large', name: 'large.md', content: 'a'.repeat(20 * mib), origin: '本地导入', addedAt: 1 });
    const outcomes = { original: await errorOf(original.snapshot, original.resources), combined: await errorOf(combined.snapshot, combined.resources),
      metadata: await errorOf(metadata, tiny), envelope: await errorOf(envelope.snapshot, envelope.resources) };
    return { outcomes, reads, sourceStillRetained: input.snapshot.imported[0].structured!.saved!.sources[0].resourceId };
  }, { input: fixture(), modulePath });
  expect(result.outcomes).toEqual({ original: 'library-original-budget', combined: 'draft-archive-budget', metadata: 'library-structured-metadata-budget', envelope: 'library-backup-budget' });
  expect(result.reads).toBe(0); expect(result.sourceStillRetained).toBe('saved-original');
});
