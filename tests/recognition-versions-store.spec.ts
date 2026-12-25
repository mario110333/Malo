import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import type { RecognitionVersionsFixture } from './support/recognition-versions-fixture';
import type { RecognitionPage } from '../lib/document-intelligence';
import type { RecognitionPageRequest } from '../lib/recognition-task-runner';
import type { ReaderSnapshot } from '../lib/reader-storage';

const moduleUrl='/@fs/'+resolve('tests/support/recognition-versions-fixture.ts').replace(/\\/g,'/');
const bytes=await readFile('tests/fixtures/original-source/cropped-rotated-three-pages.pdf');
const pdf={base64:bytes.toString('base64'),hash:createHash('sha256').update(bytes).digest('hex')};
type HarnessWindow=Window&{recognitionVersions:RecognitionVersionsFixture};
test.beforeEach(async({page})=>{
  await page.route('**/__recognition-versions__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Recognition versions storage</title>'}));
  await page.goto('/__recognition-versions__');
  await page.evaluate(async({moduleUrl,base64})=>{
    const {recognitionVersionsFixture}=await import(/* @vite-ignore */ moduleUrl) as typeof import('./support/recognition-versions-fixture');
    (window as unknown as HarnessWindow).recognitionVersions=await recognitionVersionsFixture(base64);
  },{moduleUrl,base64:pdf.base64});
});
test.afterEach(async({page})=>{await page.evaluate(async()=>{await(window as unknown as HarnessWindow).recognitionVersions?.shutdown();});await expect.poll(()=>page.workers().length).toBe(0);});

test('new ranges preserve accepted human work through cancel, resume, v3 backup and material ID remapping',async({page})=>{
  const result=await page.evaluate(async()=>{
    const h=(window as unknown as HarnessWindow).recognitionVersions,id=h.doc().id;
    await h.controller.run(id,[0]);await h.controller.apply(id);const manual=await h.manual(),accepted=structuredClone(h.doc().recognition!.accepted);
    let reached!:()=>void,release:((value:RecognitionPage)=>void)|undefined,lateRequest:RecognitionPageRequest|undefined;
    const started=new Promise<void>(resolve=>{reached=resolve;}),calls:number[]=[];
    const second=h.create(async()=>({processPage:async request=>{
      calls.push(request.pageIndex);if(request.pageIndex===1)return h.page(request,'新范围已完成第二页');
      lateRequest=request;reached();return new Promise<RecognitionPage>(resolve=>{release=resolve;});
    },close:async()=>{if(release&&lateRequest)release(h.page(lateRequest,'取消后的迟到第三页'));}}));
    const operation=second.newVersion(id,[1,2]),outcome=operation.then(()=>'',error=>(error as Error).message);
    await started;await second.cancel();await outcome;const cancelled=structuredClone(h.doc());await h.reopen();
    const resumedCalls:number[]=[],resumed=h.create(async()=>({processPage:async request=>{resumedCalls.push(request.pageIndex);return h.page(request,'恢复后第三页');},close:async()=>{}}));
    const idle=resumed.getSnapshot().activity;await resumed.run(id);const finished=structuredClone(h.doc());
    const resources=await h.storage.resourcesFor(h.read()),text=await h.backup.createCompleteLibraryBackup(h.read(),resources),backup=await h.backup.readCompleteLibraryBackup(text);
    const collision:ReaderSnapshot={imported:[{id,name:'碰撞.md',content:'既有保留',draft:'既有人工稿',origin:'本地导入',addedAt:1}]};
    let index=0;const merged=h.backup.mergeLibraryBackup(collision,backup.snapshot,()=>`version-restored-${++index}`);
    const target=h.reader(h.databaseName+'-restore');await target.load();await target.saveWithResources(merged,backup.resources);target.close();
    const reopened=h.reader(h.databaseName+'-restore'),restored=await reopened.load(),assets=await reopened.resourcesFor(restored);reopened.close();
    return {manual,accepted,cancelled,finished,restored,restoredDoc:restored.imported.find(item=>item.structured)!,calls,resumedCalls,idle,version:JSON.parse(text).version,bytes:[...new Uint8Array(await assets[0].bytes.arrayBuffer())],durable:await h.durable(),old:h.read().imported.find(item=>item.id==='retained-md'),notes:h.read().annotations};
  });
  expect(result.calls).toEqual([1,2]);expect(result.resumedCalls).toEqual([2]);expect(result.idle).toBe('idle');expect(result.version).toBe(3);
  expect(result.cancelled.recognition!.task!.state).toBe('cancelled');expect(result.cancelled.recognition!.candidates!.map(item=>item.rawText)).toEqual(['新范围已完成第二页']);
  expect(result.finished.recognition!.task!.state).toBe('completed');expect(result.finished.recognition!.history).toHaveLength(1);expect(result.finished.recognition!.history![0].task.spec.selectedPages).toEqual([0]);
  for(const value of [result.cancelled,result.finished]){expect(value.structured!.working).toEqual(result.manual);expect(value.recognition!.accepted).toEqual(result.accepted);}
  expect(result.durable.imported.find(item=>item.id===result.finished.id)).toEqual(result.finished);expect(result.restoredDoc.id).not.toBe(result.finished.id);
  expect(result.restoredDoc.structured!.working!.content).toEqual({...result.manual.content,materialId:result.restoredDoc.id});
  for(const version of [result.restoredDoc.recognition!.history![0],{task:result.restoredDoc.recognition!.task!,candidates:result.restoredDoc.recognition!.candidates!}]){expect(version.task.spec.materialId).toBe(result.restoredDoc.id);for(const value of version.candidates)expect(value.materialId).toBe(result.restoredDoc.id);}
  expect(result.restoredDoc.recognition!.accepted[0].materialId).toBe(result.restoredDoc.id);expect(result.old!.draft).toContain('人工草稿');expect(result.notes![0].note).toBe('识别版本不能覆盖');
  expect(createHash('sha256').update(Buffer.from(result.bytes)).digest('hex')).toBe(pdf.hash);
});

test('region versions and forced same-profile recognition keep distinct candidates and reject invalid regions before mutation',async({page})=>{
  const result=await page.evaluate(async()=>{
    const h=(window as unknown as HarnessWindow).recognitionVersions,id=h.doc().id;await h.controller.run(id,[0]);await h.controller.apply(id);const beforeHuman=structuredClone(h.doc().structured),accepted=structuredClone(h.doc().recognition!.accepted);
    const geometry=h.geometries[1],region={x:10,y:10,width:geometry.width/2,height:geometry.height/2},options={region,preferDigitalText:false};
    await h.controller.newVersion(id,[1],options);const first=structuredClone(h.doc().recognition!);await h.controller.newVersion(id,[1],options);const repeated=structuredClone(h.doc().recognition!);
    await h.writeDoc({...h.doc(),recognition:{...h.doc().recognition!,accepted:[...accepted,...first.candidates!,...repeated.candidates!]}});
    const before=structuredClone(h.doc()),errors:string[]=[];
    for(const [pages,settings]of [[ [0,1],options ],[ [1],{region:{...region,x:geometry.width}} ]] as const){try{await h.controller.newVersion(id,[...pages],settings);}catch(error){errors.push((error as Error).message);}}
    return {first,repeated,before,after:structuredClone(h.doc()),errors,beforeHuman,accepted,durable:await h.durable()};
  });
  expect(result.errors).toEqual(['recognition-region-single-page','source-region-outside-page']);expect(result.after).toEqual(result.before);
  expect(result.after.structured).toEqual(result.beforeHuman);expect(result.after.recognition!.accepted).toEqual([...result.accepted,...result.first.candidates!,...result.repeated.candidates!]);
  expect(result.repeated.history).toHaveLength(2);expect(result.first.candidates![0].region).toEqual(result.repeated.candidates![0].region);
  expect(result.first.candidates![0].optionsVersion).toBe(result.repeated.candidates![0].optionsVersion);expect(result.first.candidates![0].id).not.toBe(result.repeated.candidates![0].id);
  expect(result.repeated.history![1].candidates).toEqual(result.first.candidates);expect(result.repeated.candidates![0].method).toBe('ocr');expect(result.durable.imported.find(item=>item.id===result.after.id)).toEqual(result.after);
});

test('active and late runs cannot replace a new task or reuse a historical candidate',async({page})=>{
  const result=await page.evaluate(async()=>{
    const h=(window as unknown as HarnessWindow).recognitionVersions,id=h.doc().id;
    let reached!:()=>void,release:((value:RecognitionPage)=>void)|undefined,request:RecognitionPageRequest|undefined;
    const started=new Promise<void>(resolve=>{reached=resolve;});
    const running=h.create(async()=>({processPage:async value=>{request=value;reached();return new Promise<RecognitionPage>(resolve=>{release=resolve;});},close:async()=>{if(release&&request)release(h.page(request,'旧运行迟到'));}}));
    const operation=running.run(id,[0]),outcome=operation.then(()=>'',error=>(error as Error).message);await started;
    const before=structuredClone(h.doc());let busy='';try{await h.controller.newVersion(id,[1]);}catch(error){busy=(error as Error).message;}
    const afterBusy=structuredClone(h.doc());await running.cancel();await outcome;
    const oldTask=structuredClone(h.doc().recognition!.task!);const store=h.store();
    await h.controller.newVersion(id,[0]);const newer=structuredClone(h.doc());let late='';
    try{await store.checkpoint(oldTask.id,oldTask.revision,'old-owner',h.page(request!,'伪迟到'),Date.now());}catch(error){late=(error as Error).message;}
    await running.cancel();
    return {busy,before,afterBusy,late,newer,after:structuredClone(h.doc())};
  });
  expect(result.busy).toBe('recognition-engine-busy');expect(result.afterBusy).toEqual(result.before);expect(result.late).toBe('missing-recognition-task');expect(result.after).toEqual(result.newer);
  expect(result.newer.recognition!.history![0].task.state).toBe('cancelled');expect(result.newer.recognition!.history![0].candidates).toEqual([]);expect(result.newer.recognition!.candidates![0].rawText).not.toContain('迟到');
});

test('metadata abort and backend preflight failure preserve the old task, accepted pages and human draft',async({page})=>{
  const result=await page.evaluate(async()=>{
    const h=(window as unknown as HarnessWindow).recognitionVersions,id=h.doc().id;await h.controller.run(id,[0]);await h.controller.apply(id);await h.manual();const before=structuredClone(h.doc());
    let closed=0,aborted=0;
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained by apply.
    const put=IDBObjectStore.prototype.put;let fault=true;
    IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(fault&&this.name==='metadata'){aborted++;this.transaction.abort();}return request;};
    const controller=h.create(async()=>({processPage:async request=>h.page(request),close:async()=>{closed++;}}));
    let storageError='';
    try{await controller.newVersion(id,[1]);}catch(error){storageError=(error as Error).message;}finally{fault=false;IDBObjectStore.prototype.put=put;}
    const afterAbort=structuredClone(h.doc()),durable=await h.durable();
    const broken=h.create(async()=>{throw new Error('fixture-backend-not-ready');});let backendError='';try{await broken.newVersion(id,[2]);}catch(error){backendError=(error as Error).message;}
    const resourceReader=h.storage.resourcesFor.bind(h.storage);let sourceError='';
    h.storage.resourcesFor=async snapshot=>{
      const values=await resourceReader(snapshot),resource=values.find(item=>item.role==='original')!,bytes=new Uint8Array(await resource.bytes.arrayBuffer());bytes[10]^=1;
      return values.map(item=>item===resource?{...item,bytes:new Blob([bytes],{type:item.mediaType})}:item);
    };
    try{await h.controller.newVersion(id,[1]);}catch(error){sourceError=(error as Error).message;}finally{h.storage.resourcesFor=resourceReader;}
    let scopeError='';try{await h.controller.run(id,[1]);}catch(error){scopeError=(error as Error).message;}
    return {before,afterAbort,after:structuredClone(h.doc()),durable:durable.imported.find(item=>item.id===id),storageError,backendError,sourceError,scopeError,aborted,closed};
  });
  expect(result.storageError).not.toBe('');expect(result.aborted).toBe(1);expect(result.closed).toBe(1);expect(result.backendError).toBe('fixture-backend-not-ready');expect(result.sourceError).toBe('recognition-source-changed');expect(result.scopeError).toBe('recognition-scope-fixed');
  expect(result.afterAbort).toEqual(result.before);expect(result.after).toEqual(result.before);expect(result.durable).toEqual(result.before);
});

test('eight-version budget, historical options hashes and checkpoints are enforced while old v3 without history remains compatible',async({page})=>{
  const result=await page.evaluate(async()=>{
    const h=(window as unknown as HarnessWindow).recognitionVersions,id=h.doc().id;await h.controller.run(id,[0]);
    const legacyText=await h.backup.createCompleteLibraryBackup(h.read(),await h.storage.resourcesFor(h.read()));
    const oldBackup=await h.backup.readCompleteLibraryBackup(legacyText);
    for(let index=1;index<8;index++)await h.controller.newVersion(id,[index%3]);
    const before=structuredClone(h.doc()),errors:string[]=[];
    try{await h.controller.newVersion(id,[0]);}catch(error){errors.push((error as Error).message);}
    for(const mutate of [
      (doc:typeof before)=>{doc.recognition!.history![0].options={scale:3};},
      (doc:typeof before)=>{doc.recognition!.history![0].task.pages[0].resultId='lost-candidate';},
      (doc:typeof before)=>{doc.recognition!.history![0].task.state='running';doc.recognition!.history![0].task.runId='invalid-old-run';},
      (doc:typeof before)=>{Object.assign(doc.recognition!.history![0],{unexpected:'hidden'});},
      (doc:typeof before)=>{const version=doc.recognition!.history![1],id=doc.recognition!.history![0].candidates[0].id;version.candidates[0].id=id;version.task.pages[0].resultId=id;},
    ]){
      const changed=structuredClone(before);mutate(changed);try{await h.writeDoc(changed);errors.push('unexpected-success');}catch(error){errors.push((error as Error).message);}
    }
    const hashBad=JSON.parse(legacyText);hashBad.snapshot.imported.find((doc:{id:string})=>doc.id===id).recognition.options={scale:3};
    try{await h.backup.readCompleteLibraryBackup(JSON.stringify(hashBad));}catch(error){errors.push((error as Error).message);}
    return {before,after:structuredClone(h.doc()),errors,count:h.versions().length,old:oldBackup.snapshot.imported.find(item=>item.id===id),durable:await h.durable()};
  });
  expect(result.count).toBe(8);expect(result.before.recognition!.history).toHaveLength(7);expect(result.after).toEqual(result.before);
  expect(result.errors).toEqual(['recognition-version-budget','recognition-options-changed','missing-recognition-checkpoint-result','invalid-library-recognition-history','invalid-library-recognition-fields','duplicate-recognition-result-id','recognition-options-changed']);
  expect(result.old!.recognition!.history).toBeUndefined();expect(result.old!.recognition!.task!.state).toBe('completed');expect(result.durable.imported.find(item=>item.id===result.before.id)).toEqual(result.before);
});
