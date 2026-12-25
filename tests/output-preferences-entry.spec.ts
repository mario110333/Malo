import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { installNativeSourceMock } from './support/native-source-mock';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
const url=(file:string)=>'/@fs/'+resolve(file).replaceAll('\\','/');
test.beforeEach(({page})=>page.on('pageerror',error=>{throw error;}));
test('main export success persists only safe layout defaults and a reopened task captures the new manuscript',async({page})=>{
  await installNativeSourceMock(page);
  await page.addInitScript(()=>{
    if(!localStorage.getItem('luna-md-reader-v1'))localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'one',name:'one.md',content:'# saved',draft:'# WORKING_FIRST',origin:'本地导入',addedAt:1}],activeId:'one'}));
    const listeners=new Set<(event:MessageEvent)=>void>(),calls:Record<string,unknown>[]=[];
    const emit=(data:unknown)=>listeners.forEach(listener=>listener({data} as MessageEvent));
    let sources:ReturnType<Window['createNativeSourceMock']>|undefined;
    Object.assign(window,{outputPreferenceCalls:calls,chrome:{webview:{
      addEventListener:(_name:string,listener:(event:MessageEvent)=>void)=>listeners.add(listener),
      removeEventListener:(_name:string,listener:(event:MessageEvent)=>void)=>listeners.delete(listener),
      postMessage:(message:string)=>{
        sources??=window.createNativeSourceMock({emit,resolveDocument:()=>null});
        if(sources.handle(message)||!message.startsWith('file:'))return;
        const request=JSON.parse(message.slice(5)) as {operation:string;requestId:string};calls.push(request);
        if(request.operation.startsWith('export-'))queueMicrotask(()=>emit({type:'file-result',requestId:request.requestId,ok:true,result:{content:'',filePath:'C:/synthetic-output/export.md'}}));
      },
    }}});
  });
  await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await clickAction(page,'导出');
  await page.getByLabel('纸张',{exact:true}).selectOption('Letter');
  await page.getByLabel('页边距',{exact:true}).selectOption('custom');
  await page.getByLabel('页边距（毫米）',{exact:true}).fill('23');
  await page.getByLabel('页边距（毫米）',{exact:true}).press('Tab');
  await page.getByLabel('导出格式',{exact:true}).selectOption('markdown');
  await page.getByRole('button',{name:'导出 Markdown',exact:true}).click();
  await expect(page.locator('.export-result')).toContainText('导出完成');
  const state=await readLibrary(page);
  expect(state.lastSuccessfulOutput).toMatchObject({kind:'markdown',paper:'Letter',margin:23});
  expect(Object.keys(state.lastSuccessfulOutput!).every(key=>['kind','paper','margin','landscape','pageNumbers','headerFooter','fontSize'].includes(key))).toBe(true);
  expect(state.imported[0].draft).toBe('# WORKING_FIRST');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.evaluate(async module=>{
    const {ReaderStorage}=await import(/* @vite-ignore */ module) as typeof import('../lib/reader-storage');const storage=new ReaderStorage();const state=(await storage.load())!;
    state.imported[0]={...state.imported[0],draft:'# NEW_WORKING_AFTER_REOPEN'};await storage.save(state);storage.close();
  },url('lib/reader-storage.ts'));
  await page.reload();await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await clickAction(page,'导出');await expect(page.getByLabel('导出格式',{exact:true})).toHaveValue('markdown');
  await page.getByRole('button',{name:'导出 Markdown',exact:true}).click();await expect(page.locator('.export-result')).toContainText('导出完成');
  const calls=await page.evaluate(()=>(window as unknown as {outputPreferenceCalls:{content:string}[]}).outputPreferenceCalls);
  expect(calls.at(-1)!.content).toBe('# NEW_WORKING_AFTER_REOPEN');
});
test('metadata-only preference CAS rejects late tasks and write failure, while queued older snapshots retain defaults and current drafts',async({page})=>{
  await page.route('**/__output-cas__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Output CAS</title>'}));await page.goto('/__output-cas__');
  const result=await page.evaluate(async module=>{
    const {ReaderStorage,validateSnapshot}=await import(/* @vite-ignore */ module) as typeof import('../lib/reader-storage');
    const storage=new ReaderStorage({databaseName:'malo-library-test-output-defaults'});await storage.load();
    const snapshot={imported:[{id:'keep',name:'keep.md',content:'saved',draft:'initial working',origin:'本地导入' as const,addedAt:1}]};await storage.save(snapshot);
    const first={kind:'markdown' as const,paper:'Letter' as const,margin:23,landscape:false,pageNumbers:true,headerFooter:false};
    await storage.rememberSuccessfulOutput(first,()=>true);
    await storage.save({...snapshot,imported:[{...snapshot.imported[0],draft:'newest working'}]});
    let invalid=false;try{validateSnapshot({...snapshot,lastSuccessfulOutput:{...first,annotationIds:['never-persist']}});}catch{invalid=true;}
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver retained using apply.
    const get=IDBObjectStore.prototype.get;let current=true;
    IDBObjectStore.prototype.get=function(...args){const request=get.apply(this,args);if(this.name==='metadata'&&args[0]==='state')current=false;return request;};
    let late='';try{await storage.rememberSuccessfulOutput({...first,margin:5},()=>current);}catch(error){late=(error as Error).message;}finally{IDBObjectStore.prototype.get=get;}
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver retained using apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='metadata'&&args[0]?.lastSuccessfulOutput?.margin===30)this.transaction.abort();return request;};
    let failed=false;try{await storage.rememberSuccessfulOutput({...first,margin:30},()=>true);}catch{failed=true;}finally{IDBObjectStore.prototype.put=put;}
    storage.close();const reopened=new ReaderStorage({databaseName:'malo-library-test-output-defaults'});const state=(await reopened.load())!;reopened.close();return{state,late,failed,invalid};
  },url('lib/reader-storage.ts'));
  expect(result.late).toBe('output-preferences-stale');expect(result.failed).toBe(true);expect(result.invalid).toBe(true);
  expect(result.state.lastSuccessfulOutput).toMatchObject({kind:'markdown',paper:'Letter',margin:23});
  expect(result.state.imported[0].draft).toBe('newest working');
});
