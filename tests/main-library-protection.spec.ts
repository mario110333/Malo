import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import type { ReaderSnapshot } from '../lib/reader-storage';
const url = (file:string) => '/@fs/'+resolve(file).replace(/\\/g,'/');
const modules = { storage:url('lib/reader-storage.ts'),fixture:url('tests/support/main-library-fixture.ts'),backup:url('lib/library-backup.ts'),draft:url('lib/structured-draft-store.ts') };
test.beforeEach(async ({ page }) => {
  await page.route('**/__library-protection__',route => route.fulfill({ contentType:'text/html',body:'<!doctype html><title>Isolated library</title>' }));
  await page.goto('/__library-protection__');
});

test('schema 2 migration retains every old row and field, exact pre-migration snapshot and untouched legacy bytes', async ({ page }) => {
  const old:ReaderSnapshot = { imported:[{ id:'old',name:'旧稿.txt',content:'旧内容\r\n😀',draft:'唯一未保存稿',origin:'本地导入',addedAt:1,filePath:'D:\\old.txt',encoding:'utf-8',lineEnding:'crlf',fileKind:'text',favorite:true,tags:['原标签'] }],activeId:'old',positions:{old:{scrollTop:30,percent:4,updatedAt:1}},marks:[{id:'mark',documentId:'old',heading:'旧',note:'笔记',scrollTop:0,percent:0,createdAt:1}],panels:{left:true,context:'bookmarks'} };
  const result = await page.evaluate(async ({ modules,old }) => {
    const name = 'malo-library-test-migration'; localStorage.setItem('test-legacy-untouched','exact raw');
    await new Promise<void>((resolve,reject) => { const open=indexedDB.open(name,1); open.onupgradeneeded=()=>{open.result.createObjectStore('documents',{keyPath:'id'});open.result.createObjectStore('metadata');open.result.createObjectStore('backups');};open.onsuccess=()=>{const db=open.result,tx=db.transaction(['documents','metadata'],'readwrite'); old.imported.forEach(doc=>tx.objectStore('documents').put(doc));const { imported,...rest }=old;tx.objectStore('metadata').put({...rest,schemaVersion:2,revision:7,documentOrder:imported.map(doc=>doc.id)},'state');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);}; });
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage); const storage=new ReaderStorage({databaseName:name,legacyKey:'test-legacy-untouched'});
    const loaded=await storage.load(); storage.close();
    const raw = await new Promise<{schema:number;backup:ReaderSnapshot;count:number}>((resolve,reject)=>{const open=indexedDB.open(name);open.onsuccess=()=>{const db=open.result,tx=db.transaction(['metadata','backups','documents']);const meta=tx.objectStore('metadata').get('state'),backup=tx.objectStore('backups').get('pre-structured-schema-3'),count=tx.objectStore('documents').count();tx.oncomplete=()=>{db.close();resolve({schema:meta.result.schemaVersion,backup:backup.result.snapshot,count:count.result});};tx.onabort=()=>reject(tx.error);};});
    const reopened=new ReaderStorage({databaseName:name,legacyKey:'test-legacy-untouched'}); const again=await reopened.load();reopened.close();return { loaded,again,raw,legacy:localStorage.getItem('test-legacy-untouched') };
  },{modules,old});
  expect(result.raw.schema).toBe(3); expect(result.raw.count).toBe(1); expect(result.legacy).toBe('exact raw');
  for (const snapshot of [result.loaded,result.again,result.raw.backup]) for (const key of Object.keys(old) as (keyof ReaderSnapshot)[]) expect(snapshot[key]).toEqual(old[key]);
});

test('migration abort and unreadable legacy never initialize an empty replacement or remove the old draft', async ({ page }) => {
  const result=await page.evaluate(async ({storage:module})=>{
    const name='malo-library-test-aborted-migration';
    await new Promise<void>(resolve=>{const open=indexedDB.open(name,1);open.onupgradeneeded=()=>{open.result.createObjectStore('documents',{keyPath:'id'});open.result.createObjectStore('metadata');open.result.createObjectStore('backups');};open.onsuccess=()=>{const db=open.result,tx=db.transaction(['documents','metadata'],'readwrite');tx.objectStore('documents').put({id:'old',name:'old.md',content:'original',draft:'keep me',origin:'本地导入',addedAt:1});tx.objectStore('metadata').put({schemaVersion:2,revision:1,documentOrder:['old']},'state');tx.oncomplete=()=>{db.close();resolve();};};});
    const {ReaderStorage}=await import(/* @vite-ignore */ module);
    // oxlint-disable-next-line typescript/unbound-method -- Native store receiver is retained via apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='metadata')this.transaction.abort();return request;};
    const failed=new ReaderStorage({databaseName:name});let rejected=false;try{await failed.load();}catch{rejected=true;}finally{IDBObjectStore.prototype.put=put;failed.close();}
    const previous=await new Promise<{version:number;draft:string;backup:unknown}>(resolve=>{const open=indexedDB.open(name);open.onsuccess=()=>{const db=open.result,tx=db.transaction(['metadata','documents','backups']);const meta=tx.objectStore('metadata').get('state'),doc=tx.objectStore('documents').get('old'),backup=tx.objectStore('backups').get('pre-structured-schema-3');tx.oncomplete=()=>{db.close();resolve({version:meta.result.schemaVersion,draft:doc.result.draft,backup:backup.result??null});};};});
    const retry=new ReaderStorage({databaseName:name});await retry.load();retry.close();
    localStorage.setItem('bad-library','{bad');const bad=new ReaderStorage({databaseName:'malo-library-test-bad',legacyKey:'bad-library'});let badRejected=false;try{await bad.load();}catch{badRejected=true;}finally{bad.close();}
    return{rejected,previous,badRejected,badRaw:localStorage.getItem('bad-library')};
  },modules);
  expect(result).toEqual({rejected:true,previous:{version:2,draft:'keep me',backup:null},badRejected:true,badRaw:'{bad'});
});

test('structural rows and original bytes commit atomically, preserve failures and reopen; stale windows and immutable collisions cannot overwrite', async ({ page })=>{
  const result=await page.evaluate(async modules=>{
    const { ReaderStorage }=await import(/* @vite-ignore */ modules.storage); const { mainLibraryFixture }=await import(/* @vite-ignore */ modules.fixture);
    const {snapshot,resources}=await mainLibraryFixture();const options={databaseName:'malo-library-test-atomic'};const storage=new ReaderStorage(options);await storage.load();
    // oxlint-disable-next-line typescript/unbound-method -- Preserve native receiver.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='metadata')this.transaction.abort();return request;};
    let failed=false;try{await storage.saveWithResources(snapshot,resources);}catch{failed=true;}finally{IDBObjectStore.prototype.put=put;}
    const empty=new ReaderStorage(options);const rolled=await empty.load();empty.close();
    await storage.saveWithResources(snapshot,resources);
    const stale=new ReaderStorage(options);await stale.load();
    const errors:string[]=[];for(const incoming of [[],[{...resources[0],byteVersion:'b'.repeat(64)}]]) {try{await storage.saveWithResources(incoming.length?snapshot:{...snapshot,imported:[{...snapshot.imported[0],structured:{...snapshot.imported[0].structured,working:{...snapshot.imported[0].structured.working,resourceIds:['missing']}}}]},incoming);}catch(error){errors.push((error as Error).message);}}
    const changed=structuredClone(snapshot);changed.imported[0].structured.working.content.blocks[0].text='captured save';const pending=storage.save(changed);changed.imported[0].structured.working.content.blocks[0].text='late mutation';await pending;
    let conflict=false;try{await stale.save(snapshot);}catch{conflict=true;}stale.close();storage.close();
    const reopen=new ReaderStorage(options),loaded=await reopen.load(),assets=await reopen.resourcesFor(loaded);reopen.close();
    return{failed,rolled:rolled.imported.length,errors,conflict,loaded,assets:assets.map((asset:{id:string;bytes:Blob;byteVersion:string})=>({id:asset.id,size:asset.bytes.size,hash:asset.byteVersion}))};
  },modules);
  expect(result.failed).toBe(true);expect(result.rolled).toBe(0);expect(result.conflict).toBe(true);expect(result.errors).toEqual(['invalid-draft-source','immutable-library-resource-conflict']);
  expect(result.loaded.imported[0].structured!.working!.content.blocks[0]).toMatchObject({text:'captured save'});expect(result.loaded.imported[0].recognition!.accepted[0].diagnostics[0].code).toBe('fixture-preserved-warning');expect(result.assets).toHaveLength(2);
});

test('resource and metadata ceilings reject before hashing; queued close barrier commits after old autosave and metadata-only writes retain text optimization',async({page})=>{
  const result=await page.evaluate(async modules=>{
    const {ReaderStorage}=await import(/* @vite-ignore */ modules.storage);const {mainLibraryFixture}=await import(/* @vite-ignore */ modules.fixture);const {snapshot,resources}=await mainLibraryFixture();const storage=new ReaderStorage({databaseName:'malo-library-test-budget'});await storage.load();await storage.saveWithResources(snapshot,resources);
    const received={...resources[0],bytes:new Blob([new Uint8Array(32*1024*1024+1)])};let budget='';try{await storage.saveWithResources({...snapshot,imported:[{...snapshot.imported[0],structured:{...snapshot.imported[0].structured,working:{...snapshot.imported[0].structured.working,sources:[{...snapshot.imported[0].structured.working.sources[0],resourceId:'too-large'}],resourceIds:['too-large','owned-image']}}}]},[{...received,id:'too-large'}]);}catch(error){budget=(error as Error).message;}
    const md={id:'text',name:'text.md',content:'# saved',origin:'本地导入',addedAt:1};const old={imported:[md]};const queued=storage.schedule({...old,imported:[{...md,draft:'older'}]});await storage.barrier({...old,imported:[{...md,draft:'closing'}]});await queued;
    const reopen=new ReaderStorage({databaseName:'malo-library-test-budget'});const final=await reopen.load();storage.close();reopen.close();return {budget,final:final.imported[0].draft};
  },modules);
  expect(result).toEqual({budget:'library-original-budget',final:'closing'});
});

test('32 MiB originals and 64 MiB retained resources complete save, backup and empty-target restore; one extra byte and orphan growth are blocked',async({page})=>{
  test.setTimeout(120000);
  const result=await page.evaluate(async modules=>{
    const {ReaderStorage}=await import(/* @vite-ignore */ modules.storage);const {hashBytes}=await import(/* @vite-ignore */ modules.draft);const {createCompleteLibraryBackup,readCompleteLibraryBackup}=await import(/* @vite-ignore */ modules.backup);
    // Synthetic immutable bytes test the storage/serialization envelope, not
    // PDF decoding or recognition quality. Each ID counts towards capacity.
    const bytes=new Blob([new Uint8Array(32*1024*1024)]),byteVersion=await hashBytes(bytes);
    const resources=['cap-a','cap-b'].map(id=>({id,role:'original',mediaType:'application/pdf',byteVersion,bytes}));
    const draft={content:{schema:1,materialId:'cap-doc',blocks:[]},sources:resources.map(resource=>({sourceId:resource.id,byteVersion,byteLength:bytes.size,resourceId:resource.id})),resourceIds:resources.map(resource=>resource.id)};
    const snapshot={imported:[{id:'cap-doc',name:'容量边界资料',content:'',origin:'本地导入',addedAt:1,structured:{schema:1,id:'cap-draft',materialId:'cap-doc',revision:1,saved:draft,working:null,savedAt:1,updatedAt:1}}]};
    const store=new ReaderStorage({databaseName:'malo-library-test-cap-64'});await store.load();await store.saveWithResources(snapshot,resources);
    const text=await createCompleteLibraryBackup(snapshot,await store.resourcesFor(snapshot));const complete=await readCompleteLibraryBackup(text);
    const target=new ReaderStorage({databaseName:'malo-library-test-cap-restore'});await target.load();await target.saveWithResources(complete.snapshot,complete.resources);target.close();
    const reopen=new ReaderStorage({databaseName:'malo-library-test-cap-restore'}),loaded=await reopen.load(),restored=await reopen.resourcesFor(loaded);reopen.close();
    const extra={id:'cap-extra',role:'owned',mediaType:'image/png',byteVersion:'a'.repeat(64),bytes:new Blob(['x'])};const next=structuredClone(snapshot);next.imported[0].structured.saved.resourceIds.push(extra.id);
    let exceeded='';try{await store.saveWithResources(next,[extra]);}catch(error){exceeded=(error as Error).message;}
    await store.save({imported:[]});let orphan='';try{await store.saveWithResources(next,[extra]);}catch(error){orphan=(error as Error).message;}
    const oldOriginals=resources.map(resource=>resource.byteVersion);store.close();return {exceeded,orphan,size:new Blob([text]).size,sizes:restored.map((resource:{bytes:Blob})=>resource.bytes.size),hashes:restored.map((resource:{byteVersion:string})=>resource.byteVersion),oldOriginals};
  },modules);
  expect(result.exceeded).toBe('library-resource-budget');expect(result.orphan).toBe('library-resource-budget');expect(result.size).toBeLessThanOrEqual(100*1024*1024);expect(result.sizes).toEqual([32*1024*1024,32*1024*1024]);expect(result.hashes).toEqual(result.oldOriginals);
});
