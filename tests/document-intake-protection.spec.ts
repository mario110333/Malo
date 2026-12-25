import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import type { ReaderSnapshot, ReaderStorage } from '../lib/reader-storage';
import type { DocumentIntakeController, DocumentIntakeHost, createDocumentIntakeController } from '../lib/document-intake';
import type { PageGeometry, RecognitionPage } from '../lib/document-intelligence';
import type { RecognitionPageRequest } from '../lib/recognition-task-runner';

const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const modules = {
  storage: url('lib/reader-storage.ts'), intake: url('lib/document-intake.ts'),
  fixture: url('tests/support/recognition-task-fixture.ts'), original: url('lib/original-source.ts'),
  backup: url('lib/library-backup.ts'), structured: url('lib/library-structured.ts'),
};
const pdfBytes = await readFile('tests/fixtures/original-source/cropped-rotated-three-pages.pdf');
const pdf = { base64: pdfBytes.toString('base64'), hash: createHash('sha256').update(pdfBytes).digest('hex'), bytes: pdfBytes.length };
const old: ReaderSnapshot = {
  imported: [{ id: 'kept-md', name: '既有.md', content: '# 保存原稿\r\n原文 😀', draft: '# 保留草稿\r\n人工改字 😀', origin: '本地导入', addedAt: 1, sourceKind: 'imported', favorite: true, tags: ['保留标签'] }],
  activeId: 'kept-md',
  annotations: [{ id: 'kept-note', documentId: 'kept-md', color: 'yellow', note: '不被识别任务覆盖', createdAt: 1, kind: 'comment', anchor: { quote: '保留草稿', prefix: '# ', suffix: '\r\n人工改字 😀', start: 2, fingerprint: 'frozen-intake-note', occurrences: 1 } }],
};
type BackendFactory = NonNullable<Parameters<typeof createDocumentIntakeController>[1]['backendFactory']>;
type SourceFactory = NonNullable<Parameters<typeof createDocumentIntakeController>[1]['sourceFactory']>;
type BrowserHarness = {
  databaseName: string; storage: ReaderStorage; host: DocumentIntakeHost;
  read: () => ReaderSnapshot; write: (value: ReaderSnapshot) => Promise<void>;
  create: (factory?: BackendFactory, sourceFactory?:SourceFactory) => DocumentIntakeController;
  png: () => Promise<File>; reopen: () => Promise<ReaderSnapshot>;
  reader: (name: string) => ReaderStorage; shutdown: () => Promise<void>;
  page: (request: RecognitionPageRequest, geometry?: PageGeometry, text?: string) => RecognitionPage;
  backup: typeof import('../lib/library-backup'); original: typeof import('../lib/original-source');
  structured: typeof import('../lib/library-structured');
  persisting: boolean[];
};
type HarnessWindow = Window & { intakeProtection: BrowserHarness };

test.beforeEach(async ({ page }) => {
  await page.route('**/__intake-protection__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated intake protection</title>' }));
  await page.goto('/__intake-protection__');
  await page.evaluate(async modules => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage) as typeof import('../lib/reader-storage');
    const { createDocumentIntakeController } = await import(/* @vite-ignore */ modules.intake) as typeof import('../lib/document-intake');
    const { taskPage } = await import(/* @vite-ignore */ modules.fixture) as typeof import('./support/recognition-task-fixture');
    const backup = await import(/* @vite-ignore */ modules.backup) as typeof import('../lib/library-backup');
    const original = await import(/* @vite-ignore */ modules.original) as typeof import('../lib/original-source');
    const structured = await import(/* @vite-ignore */ modules.structured) as typeof import('../lib/library-structured');
    const databaseName = 'malo-library-test-intake-' + crypto.randomUUID();
    const stores = new Set<ReaderStorage>(), controllers = new Set<DocumentIntakeController>(), persisting: boolean[] = [];
    const reader = (name: string) => { const value = new ReaderStorage({ databaseName: name, legacyKey: 'unused-' + name }); stores.add(value); return value; };
    let storage = reader(databaseName), snapshot = await storage.load();
    const host: DocumentIntakeHost = {
      get storage() { return storage; }, read: () => snapshot,
      publish(doc, kind) { snapshot = { ...snapshot, activeId: kind === 'add' ? doc.id : snapshot.activeId, imported: kind === 'add' ? [...snapshot.imported, doc] : snapshot.imported.map(item => item.id === doc.id ? doc : item) }; },
      onPersisting(value) { persisting.push(value); },
    };
    (window as unknown as HarnessWindow).intakeProtection = {
      databaseName, get storage() { return storage; }, host, reader, persisting,
      read: () => snapshot,
      async write(value) { await storage.save(value); snapshot = value; },
      create(backendFactory,sourceFactory) { const value = createDocumentIntakeController(host, { assetBase: '/ocr/v7-fast/', backendFactory,sourceFactory }); controllers.add(value); return value; },
      async reopen() { storage.close(); storage = reader(databaseName); snapshot = await storage.load(); return snapshot; },
      async png() {
        const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 160;
        const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#222'; context.font = '20px Arial'; context.fillText('Retained original', 12, 50);
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('fixture-png-encode')), 'image/png'));
        return new File([blob], '保留原件.png', { type: 'image/png' });
      },
      page(request, geometry, text) {
        const result = taskPage(request);
        const actualGeometry = geometry ?? { width: 240, height: 160, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const };
        result.geometry = structuredClone(actualGeometry); for (const block of result.blocks) block.location.geometry = structuredClone(actualGeometry);
        if (text !== undefined) { result.rawText = text; result.blocks[0].range!.length = text.length; }
        return result;
      },
      backup, original, structured,
      async shutdown() { try { for (const controller of controllers) { await controller.cancel(); await controller.flush(); } } finally { for (const value of stores) value.close(); } },
    };
  }, modules);
});
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => { await (window as unknown as HarnessWindow).intakeProtection?.shutdown(); });
  await expect.poll(() => page.workers().length).toBe(0);
});

test('legal PNG intake retains exact original bytes and old MD draft/annotations; oversized and corrupt inputs never add a document', async ({ page }) => {
  const result = await page.evaluate(async old => {
    const h = (window as unknown as HarnessWindow).intakeProtection;
    await h.write(old); const controller = h.create(), file = await h.png();
    await controller.importFile(file);
    const imported = h.read().imported.find(doc => doc.structured)!;
    const resources = await h.storage.resourcesFor(h.read());
    const exact = [...new Uint8Array(await resources[0].bytes.arrayBuffer())], expected = [...new Uint8Array(await file.arrayBuffer())];
    const savedBefore = structuredClone(h.read());
    let oversizedReads = 0;
    const oversized = new File([new Uint8Array(32 * 1024 * 1024 + 1)], '太大.png', { type: 'image/png' });
    Object.defineProperties(oversized, {
      arrayBuffer: { value: () => { oversizedReads++; throw new Error('unexpected-oversized-read'); } },
      slice: { value: () => { oversizedReads++; throw new Error('unexpected-oversized-read'); } },
    });
    const errors: string[] = [];
    for (const bad of [oversized, new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], '损坏.png', { type: 'image/png' })]) {
      try { await controller.importFile(bad); errors.push('unexpected-success'); } catch (error) { errors.push((error as Error).message); }
    }
    const afterFailures = structuredClone(h.read()); await controller.cancel(); const loaded = await h.reopen();
    const restored = await h.storage.resourcesFor(loaded);
    return { exact, expected, imported, savedBefore, afterFailures, loaded, oversizedReads, errors, retainedBytes: [...new Uint8Array(await restored[0].bytes.arrayBuffer())], persisting: h.persisting };
  }, old);
  expect(result.exact).toEqual(result.expected); expect(result.retainedBytes).toEqual(result.expected);
  expect(result.oversizedReads).toBe(0); expect(result.errors).toEqual(['library-original-budget', 'original-image-corrupt']);
  expect(result.afterFailures).toEqual(result.savedBefore); expect(result.loaded).toMatchObject(result.savedBefore);
  expect(result.loaded.imported.find(doc => doc.id === old.imported[0].id)).toEqual(old.imported[0]); expect(result.loaded.annotations).toEqual(old.annotations);
  expect(result.imported.structured!.saved!.content.blocks).toEqual([]); expect(result.imported.structured!.working).toBeNull();
  expect(result.imported.recognition!.spec.pageCount).toBe(1); expect(result.imported.recognition!.task).toBeUndefined();
  expect(result.persisting.at(-1)).toBe(false);
});

test('whole original batch close waits committed write and disposal, preserves the prefix and never opens the next file',async({page})=>{
  const result=await page.evaluate(async old=>{
    const h=(window as unknown as HarnessWindow).intakeProtection;
    await h.write({...old,workspace:{folders:[{id:'accepted-folder',name:'接收时文件夹',parent:''}],roots:[],expanded:['library'],sort:'import'}});
    const file=await h.png(),second=new File([file],'第二份.png',{type:'image/png'});
    const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
    const commit=deferred(),entered=deferred(),release=deferred(),releasing=deferred();
    let writes=0,opens=0,disposed=0,cancelled=false;
    const save=h.storage.saveWithResources.bind(h.storage);
    h.storage.saveWithResources=async(...args)=>{writes++;entered.resolve();await commit.promise;return save(...args);};
    const controller=h.create(undefined,async(...args)=>{
      opens++;const source=await h.original.openOriginalSource(...args);
      return {...source,dispose:async()=>{releasing.resolve();await release.promise;await source.dispose();disposed++;}};
    });
    const running=controller.importBatch([file,second],'accepted-folder');
    const outcome=running.then(()=>'',error=>(error as Error).name);
    let lease:ReturnType<typeof controller.beginClose>|undefined;
    try{
      await entered.promise;lease=controller.beginClose();const sameLease=lease===controller.beginClose();
      const cancellation=controller.cancel().then(()=>{cancelled=true;});
      const blocked=await controller.importBatch([second]).then(()=>'',error=>(error as Error).message);
      const blockedWrite=await controller.exclusive(async()=>{}).then(()=>'',error=>(error as Error).message);
      await Promise.resolve();const beforeCommit={cancelled,writes,opens,count:h.read().imported.length};
      commit.resolve();await releasing.promise;const duringRelease={cancelled,committed:[...controller.getSnapshot().committedIds!],count:h.read().imported.length};
      release.resolve();await cancellation;const error=await outcome;
      await lease.exclusive(()=>h.storage.barrier(h.read()));await controller.flush();
      h.storage.saveWithResources=save;const loaded=await h.reopen(),resources=await h.storage.resourcesFor(loaded);
      const exact=[...new Uint8Array(await resources[0].bytes.arrayBuffer())],expected=[...new Uint8Array(await file.arrayBuffer())];
      lease.release();const staleLease=await lease.exclusive(async()=>{}).then(()=>'',error=>(error as Error).message);
      return {sameLease,blocked,blockedWrite,beforeCommit,duringRelease,error,writes,opens,disposed,loaded,exact,expected,staleLease,closing:controller.isClosing()};
    }finally{commit.resolve();release.resolve();h.storage.saveWithResources=save;lease?.release();await outcome;}
  },old);
  expect(result.sameLease).toBe(true);expect(result.blocked).toBe('document-close-in-progress');expect(result.blockedWrite).toBe('document-close-in-progress');
  expect(result.beforeCommit).toEqual({cancelled:false,writes:1,opens:1,count:1});expect(result.duringRelease.cancelled).toBe(false);expect(result.duringRelease.count).toBe(2);expect(result.duringRelease.committed).toHaveLength(1);
  expect(result.error).toBe('AbortError');expect(result.writes).toBe(1);expect(result.opens).toBe(1);expect(result.disposed).toBe(1);
  expect(result.loaded.imported[0]).toEqual(old.imported[0]);expect(result.loaded.annotations).toEqual(old.annotations);expect(result.loaded.imported[1].folderId).toBe('accepted-folder');expect(result.loaded.imported[1].id).toBe(result.duringRelease.committed[0]);expect(result.exact).toEqual(result.expected);
  expect(result.closing).toBe(false);expect(result.staleLease).toBe('document-close-in-progress');
});

test('synchronous batch registration covers handoff, queue cancellation skips commit, and old cancellation cannot clear a reentrant newer batch',async({page})=>{
  const result=await page.evaluate(async old=>{
    const h=(window as unknown as HarnessWindow).intakeProtection;await h.write(old);
    const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
    const file=await h.png(),handoff=deferred(),next=deferred();const controller=h.create();
    const first=controller.importBatch([file],'',{prepare:async()=>{await handoff.promise;return true;}});
    const synchronousActivity=controller.getSnapshot().activity;
    const firstOutcome=first.then(()=>'',error=>(error as Error).name);let newer:Promise<void>|undefined,restart=true;
    const stop=controller.subscribe(()=>{if(restart&&controller.getSnapshot().activity==='idle'){restart=false;newer=controller.importBatch([file],'',{prepare:async()=>{await next.promise;return false;}});}});
    const cancellation=controller.cancel();handoff.resolve();await cancellation;await firstOutcome;
    const newActivity=controller.getSnapshot().activity;stop();next.resolve();await newer;
    const queue=deferred(),waiting=controller.exclusive(()=>queue.promise);
    let reached!:()=>void;const atQueue=new Promise<void>(done=>{reached=done;});const unsubscribe=controller.subscribe(()=>{if(controller.getSnapshot().activity==='saving-original')reached();});
    let writes=0;const save=h.storage.saveWithResources.bind(h.storage);h.storage.saveWithResources=async(...args)=>{writes++;return save(...args);};
    const queued=controller.importBatch([file]),queuedOutcome=queued.then(()=>'',error=>(error as Error).name);
    try{await atQueue;const cancelled=controller.cancel();queue.resolve();await waiting;await cancelled;const error=await queuedOutcome;await h.reopen();return {synchronousActivity,newActivity,firstError:await firstOutcome,queuedError:error,writes,loaded:h.read(),idle:controller.getSnapshot().activity};}
    finally{queue.resolve();unsubscribe();h.storage.saveWithResources=save;await queuedOutcome;}
  },old);
  expect(result.synchronousActivity).toBe('importing');expect(result.newActivity).toBe('importing');expect(result.firstError).toBe('AbortError');expect(result.queuedError).toBe('AbortError');expect(result.writes).toBe(0);expect(result.loaded.imported).toEqual(old.imported);expect(result.loaded.annotations).toEqual(old.annotations);expect(result.idle).toBe('idle');
});

test('cancelling during second decode disposes its late opened source and never opens the third file',async({page})=>{
  const result=await page.evaluate(async old=>{
    const h=(window as unknown as HarnessWindow).intakeProtection;await h.write(old);const first=await h.png();
    let entered!:()=>void,release!:()=>void;const decoding=new Promise<void>(done=>{entered=done;}),gate=new Promise<void>(done=>{release=done;});
    let opened=0,disposed=0;
    const controller=h.create(undefined,async(...args)=>{const source=await h.original.openOriginalSource(...args),n=++opened;if(n===2){entered();await gate;}return {...source,dispose:async()=>{await source.dispose();disposed++;}};});
    const outcome=controller.importBatch([first,new File([first],'第二份.png',{type:'image/png'}),new File([first],'第三份.png',{type:'image/png'})]).then(()=>'',error=>(error as Error).name);
    try{await decoding;let finished=false;const cancellation=controller.cancel().then(()=>{finished=true;});await Promise.resolve();const beforeRelease=finished;release();await cancellation;const error=await outcome,committed=controller.getSnapshot().committedIds;const loaded=await h.reopen();return {beforeRelease,error,opened,disposed,committed,loaded,resources:(await h.storage.resourcesFor(loaded)).length};}
    finally{release();await outcome;}
  },old);
  expect(result.beforeRelease).toBe(false);expect(result.error).toBe('AbortError');expect(result.opened).toBe(2);expect(result.disposed).toBe(2);expect(result.committed).toHaveLength(1);expect(result.resources).toBe(1);expect(result.loaded.imported).toHaveLength(2);expect(result.loaded.imported[0]).toEqual(old.imported[0]);expect(result.loaded.annotations).toEqual(old.annotations);
});

test('later transaction and disposal failures remain visible after cancellation; retry imports only the uncommitted remainder',async({page})=>{
  const result=await page.evaluate(async old=>{
    const h=(window as unknown as HarnessWindow).intakeProtection;await h.write(old);const file=await h.png(),second=new File([file],'重试第二份.png',{type:'image/png'});
    // oxlint-disable-next-line typescript/unbound-method -- IDB native receiver is retained with apply.
    const put=IDBObjectStore.prototype.put;
    const save=h.storage.saveWithResources.bind(h.storage);let fault=false,writes=0,opened=0,aborts=0;
    let entered!:()=>void,release!:()=>void;const committing=new Promise<void>(done=>{entered=done;}),gate=new Promise<void>(done=>{release=done;});
    IDBObjectStore.prototype.put=function(...args){const req=put.apply(this,args);if(fault&&this.name==='metadata'){aborts++;this.transaction.abort();}return req;};
    h.storage.saveWithResources=async(...args)=>{writes++;fault=writes===2;if(fault){entered();await gate;}return save(...args);};
    const controller=h.create(undefined,async(...args)=>{const n=++opened,source=await h.original.openOriginalSource(...args);return {...source,dispose:async()=>{await source.dispose();if(n===2)throw new Error('test-source-release-failed');}};});
    try{
      const outcome=controller.importBatch([file,second]).then(()=>({name:'',message:'',nested:[] as string[]}),error=>({name:(error as Error).name,message:(error as Error).message,nested:error instanceof AggregateError?error.errors.map(item=>String(item)):[]}));
      await committing;const cancelled=controller.cancel().then(()=>'',error=>(error as Error).message);release();const error=await outcome,cancelError=await cancelled;
      const committed=[...controller.getSnapshot().committedIds!],reported=controller.getSnapshot().error;
      fault=false;IDBObjectStore.prototype.put=put;h.storage.saveWithResources=save;
      const failed=structuredClone(await h.reopen()),failedResources=await h.storage.resourcesFor(failed);
      const retry=h.create();await retry.importBatch([second]);const loaded=await h.reopen(),resources=await h.storage.resourcesFor(loaded);
      return {error,cancelError,committed,reported,aborts,failed,failedResources:failedResources.length,loaded,resources:resources.length};
    }finally{release();fault=false;IDBObjectStore.prototype.put=put;h.storage.saveWithResources=save;}
  },old);
  expect(result.error.name).toBe('AggregateError');expect(result.error.message).toBe('original-intake-and-release-failed');expect(result.cancelError).toBe('original-intake-and-release-failed');expect(result.error.nested).toHaveLength(2);expect(result.error.nested[1]).toContain('test-source-release-failed');expect(result.reported).toBe('original-intake-and-release-failed');expect(result.aborts).toBeGreaterThan(0);
  expect(result.committed).toHaveLength(1);expect(result.failed.imported).toHaveLength(2);expect(result.failedResources).toBe(1);expect(result.loaded.imported).toHaveLength(3);expect(result.resources).toBe(2);expect(result.loaded.imported[1].id).toBe(result.committed[0]);expect(result.loaded.imported[0]).toEqual(old.imported[0]);expect(result.loaded.annotations).toEqual(old.annotations);
});

test('PDF page checkpoints survive cancellation and reopen; late candidates are ignored and explicit continuation runs only unfinished pages', async ({ page }) => {
  const result = await page.evaluate(async ({ pdf, old }) => {
    const h = (window as unknown as HarnessWindow).intakeProtection; await h.write(old);
    const file = new File([Uint8Array.from(atob(pdf.base64), char => char.charCodeAt(0))], '三页冻结原件.pdf', { type: 'application/pdf' });
    const source = await h.original.openOriginalSource(file, { sourceId: 'fixture-geometry', name: file.name });
    let geometry: PageGeometry[];
    try { geometry = await Promise.all([0, 1, 2].map(index => source.geometry(index))); } finally { await source.dispose(); }
    let reached!: () => void; const secondStarted = new Promise<void>(resolve => { reached = resolve; });
    let lateResolve: ((page: RecognitionPage) => void) | undefined, lateRequest: RecognitionPageRequest | undefined, lateWork: Promise<RecognitionPage> | undefined;
    const firstCalls: number[] = [], resumedCalls: number[] = []; let closed = 0;
    const controller = h.create(async () => ({
      async processPage(request) {
        firstCalls.push(request.pageIndex);
        if (request.pageIndex === 0) return h.page(request, geometry[0], '已落盘第一页 😀');
        lateRequest = request; lateWork = new Promise<RecognitionPage>(resolve => { lateResolve = resolve; }); reached(); return lateWork;
      },
      async close() { closed++; if (lateResolve && lateRequest) lateResolve(h.page(lateRequest, geometry[1], '迟到结果不得采纳')); await lateWork; },
    }));
    await controller.importFile(file); const id = h.read().activeId!;
    const running = controller.run(id, [0, 1]); const outcome = running.then(() => 'settled', error => (error as Error).message);
    try {
      await secondStarted;
      const before = structuredClone(h.read().imported.find(doc => doc.id === id)!.recognition!);
      await controller.cancel(); await outcome;
      const cancelled = structuredClone(h.read().imported.find(doc => doc.id === id)!.recognition!);
      await h.reopen(); const reopened = structuredClone(h.read().imported.find(doc => doc.id === id)!.recognition!);
      const resumed = h.create(async () => ({ processPage: async request => { resumedCalls.push(request.pageIndex); return h.page(request, geometry[request.pageIndex], '显式续跑第二页 😀'); }, close: async () => { closed++; } }));
      const idleAfterReopen = { calls: [...resumedCalls], activity: resumed.getSnapshot().activity };
      await resumed.run(id); const finished = h.read().imported.find(doc => doc.id === id)!;
      const durable = h.reader(h.databaseName); const persisted = await durable.load(); durable.close();
      const assets = await h.storage.resourcesFor(persisted);
      return { before, cancelled, reopened, idleAfterReopen, firstCalls, resumedCalls, closed, finished, persisted, exactPdf: [...new Uint8Array(await assets[0].bytes.arrayBuffer())] };
    } finally {
      if (lateResolve && lateRequest) lateResolve(h.page(lateRequest, geometry[1])); await controller.cancel(); await outcome; await lateWork;
    }
  }, { pdf, old });
  expect(result.before.task!.pages.map(item => item.state)).toEqual(['complete', 'running']);
  expect(result.cancelled.task!.state).toBe('cancelled'); expect(result.cancelled.task!.pages.map(item => item.state)).toEqual(['complete', 'pending']);
  expect(result.cancelled.candidates!.map(item => item.rawText)).toEqual(['已落盘第一页 😀']); expect(result.reopened).toEqual(result.cancelled);
  expect(result.idleAfterReopen).toEqual({ calls: [], activity: 'idle' }); expect(result.firstCalls).toEqual([0, 1]); expect(result.resumedCalls).toEqual([1]); expect(result.closed).toBe(2);
  expect(result.finished.recognition!.task!.state).toBe('completed'); expect(result.finished.recognition!.task!.pages.map(item => item.attempts)).toEqual([1, 2]);
  expect(result.finished.recognition!.candidates!.map(item => item.rawText)).toEqual(['已落盘第一页 😀', '显式续跑第二页 😀']);
  expect(result.finished.structured!.working).toBeNull(); expect(result.finished.recognition!.accepted).toEqual([]);
  expect(result.persisted.imported.find(doc => doc.id === 'kept-md')).toEqual(old.imported[0]); expect(result.persisted.annotations).toEqual(old.annotations);
  expect(Buffer.from(result.exactPdf).length).toBe(pdf.bytes); expect(createHash('sha256').update(Buffer.from(result.exactPdf)).digest('hex')).toBe(pdf.hash);
});

test('a real metadata transaction abort cannot publish a checkpoint; restored storage persists interruption and retry preserves the human draft', async ({ page }) => {
  const result = await page.evaluate(async old => {
    const h = (window as unknown as HarnessWindow).intakeProtection; await h.write(old);
    const calls: number[] = []; let fault = false, abortedTransactions = 0, closed = 0;
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained by apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { const request = put.apply(this, args); if (fault && this.name === 'metadata') { abortedTransactions++; this.transaction.abort(); } return request; };
    const controller = h.create(async () => ({ processPage: async request => { calls.push(request.pageIndex); fault = true; return h.page(request); }, close: async () => { closed++; } }));
    try {
      await controller.importFile(await h.png()); const id = h.read().activeId!;
      const doc = h.read().imported.find(item => item.id === id)!;
      const human = structuredClone(doc.structured!.saved!);
      human.content.blocks = [{ id: 'human-only', kind: 'paragraph', text: '人工唯一稿 😀', provenance: 'manual', review: 'reviewed', sources: [] }];
      const edited = h.structured.withStructuredWorking(doc, human, Date.now());
      await h.write({ ...h.read(), imported: h.read().imported.map(item => item.id === id ? edited : item) });
      let message = ''; try { await controller.run(id); } catch (error) { message = (error as Error).message; }
      const failed = structuredClone(h.read().imported.find(item => item.id === id)!);
      const failedReader = h.reader(h.databaseName), failedDurable = await failedReader.load(); failedReader.close();
      fault = false; IDBObjectStore.prototype.put = put;
      await controller.cancel(); const interrupted = structuredClone(h.read().imported.find(item => item.id === id)!);
      const interruptedReader = h.reader(h.databaseName), interruptedDurable = await interruptedReader.load(); interruptedReader.close();
      const retry = h.create(async () => ({ processPage: async request => { calls.push(request.pageIndex); return h.page(request, undefined, '重试候选'); }, close: async () => { closed++; } }));
      await retry.run(id); const finished = h.read().imported.find(item => item.id === id)!;
      return { message, abortedTransactions, failed, failedDurable: failedDurable.imported.find(item => item.id === id), interrupted, interruptedDurable: interruptedDurable.imported.find(item => item.id === id), finished, human, calls, closed, old: h.read().imported.find(item => item.id === 'kept-md'), annotations: h.read().annotations };
    } finally { fault = false; IDBObjectStore.prototype.put = put; await controller.cancel(); }
  }, old);
  expect(result.message).not.toBe(''); expect(result.abortedTransactions).toBeGreaterThanOrEqual(2);
  expect(result.failed.recognition!.task!.state).toBe('running'); expect(result.failed.recognition!.candidates).toEqual([]); expect(result.failedDurable).toEqual(result.failed);
  expect(result.interrupted.recognition!.task!.state).toBe('interrupted'); expect(result.interrupted.recognition!.task!.pages[0].state).toBe('pending'); expect(result.interruptedDurable).toEqual(result.interrupted);
  expect(result.finished.recognition!.task!.state).toBe('completed'); expect(result.finished.recognition!.candidates![0].rawText).toBe('重试候选');
  for (const doc of [result.failed, result.interrupted, result.finished]) expect(doc.structured!.working).toEqual(result.human);
  expect(result.finished.recognition!.accepted).toEqual([]); expect(result.calls).toEqual([0, 0]); expect(result.closed).toBe(2);
  expect(result.old).toEqual(old.imported[0]); expect(result.annotations).toEqual(old.annotations);
});

test('apply protects locked/existing human drafts; a complete v3 backup restores candidates, task provenance and exact originals after material ID remapping', async ({ page }) => {
  const result = await page.evaluate(async old => {
    const h = (window as unknown as HarnessWindow).intakeProtection; await h.write(old);
    const controller = h.create(async () => ({ processPage: async request => h.page(request, undefined, '候选校订文字 😀'), close: async () => {} }));
    await controller.importFile(await h.png()); const id = h.read().activeId!; await controller.run(id);
    const original = (await h.storage.resourcesFor(h.read()))[0], exact = [...new Uint8Array(await original.bytes.arrayBuffer())];
    const errors: string[] = [];
    await h.write({ ...h.read(), imported: h.read().imported.map(doc => doc.id === id ? { ...doc, locked: true } : doc) });
    try { await controller.apply(id); } catch (error) { errors.push((error as Error).message); }
    const locked = structuredClone(h.read().imported.find(doc => doc.id === id)!);
    await h.write({ ...h.read(), imported: h.read().imported.map(doc => doc.id === id ? { ...doc, locked: false } : doc) });
    await controller.apply(id); const applied = structuredClone(h.read().imported.find(doc => doc.id === id)!);
    const manual = structuredClone(applied.structured!.working!);
    const first = manual.content.blocks[0]; if (first.kind !== 'paragraph') throw new Error('fixture-expected-paragraph');
    first.text = '采纳后人工改稿 😀'; first.provenance = 'manual'; first.review = 'reviewed';
    const protectedDoc = h.structured.withStructuredWorking(applied, manual, Date.now());
    await h.write({ ...h.read(), imported: h.read().imported.map(doc => doc.id === id ? protectedDoc : doc), annotations: [...h.read().annotations!, { ...old.annotations![0], id: 'structured-note', documentId: id }] });
    try { await controller.apply(id); } catch (error) { errors.push((error as Error).message); }
    const protectedAfter = h.read().imported.find(doc => doc.id === id)!;
    const text = await h.backup.createCompleteLibraryBackup(h.read(), await h.storage.resourcesFor(h.read()));
    const complete = await h.backup.readCompleteLibraryBackup(text);
    const collision: ReaderSnapshot = { imported: [{ id, name: '冲突ID既有.md', content: '保留冲突资料', draft: '保留冲突草稿', origin: '本地导入', addedAt: 1 }] };
    let sequence = 0; const merged = h.backup.mergeLibraryBackup(collision, complete.snapshot, () => 'remapped-intake-' + ++sequence);
    const targetName = h.databaseName + '-restore', target = h.reader(targetName), empty = await target.load();
    await target.saveWithResources(merged, complete.resources); target.close();
    const reopen = h.reader(targetName), restored = await reopen.load(), assets = await reopen.resourcesFor(restored); reopen.close();
    const restoredDoc = restored.imported.find(doc => doc.structured)!;
    return { errors, locked, applied, manual, protectedAfter, originalId: id, version: JSON.parse(text).version, emptyCount: empty.imported.length, restored, restoredDoc, collision: collision.imported[0], exact, restoredBytes: [...new Uint8Array(await assets[0].bytes.arrayBuffer())] };
  }, old);
  expect(result.errors).toEqual(['recognition-target-locked', 'recognition-human-draft-protected']); expect(result.locked.structured!.working).toBeNull();
  expect(result.applied.structured!.working!.content.blocks[0]).toMatchObject({ text: '候选校订文字 😀', provenance: 'recognition', review: 'unreviewed' });
  expect(result.applied.recognition!.accepted).toEqual(result.applied.recognition!.candidates); expect(result.protectedAfter.structured!.working).toEqual(result.manual);
  expect(result.version).toBe(3); expect(result.emptyCount).toBe(0); expect(result.restoredBytes).toEqual(result.exact);
  expect(result.restored.imported.find(doc => doc.id === result.originalId)).toEqual(result.collision);
  expect(result.restored.imported.find(doc => doc.id === 'kept-md')).toEqual(old.imported[0]);
  const restored = result.restoredDoc; expect(restored.id).not.toBe(result.originalId); expect(restored.structured!.materialId).toBe(restored.id);
  expect(restored.structured!.working!.content).toEqual({ ...result.manual.content, materialId: restored.id });
  expect(restored.structured!.saved!.sources).toEqual(result.applied.structured!.saved!.sources);
  expect(restored.recognition!.spec.source).toEqual(result.applied.recognition!.spec.source);
  expect(restored.recognition!.spec.materialId).toBe(restored.id); expect(restored.recognition!.task!.spec.materialId).toBe(restored.id); expect(restored.recognition!.task!.state).toBe('completed');
  for (const candidate of [...restored.recognition!.candidates!, ...restored.recognition!.accepted]) expect(candidate.materialId).toBe(restored.id);
  expect(restored.recognition!.candidates).toEqual(result.applied.recognition!.candidates!.map(candidate => ({ ...candidate, materialId: restored.id })));
  expect(restored.recognition!.accepted).toEqual(result.applied.recognition!.accepted.map(candidate => ({ ...candidate, materialId: restored.id })));
  expect(restored.recognition!.candidates!.map(item => item.rawText)).toEqual(['候选校订文字 😀']);
  expect(result.restored.annotations!.find(item => item.id === 'structured-note')!.documentId).toBe(restored.id);
});

