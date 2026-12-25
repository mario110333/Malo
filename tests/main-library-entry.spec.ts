import { test,expect,type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir,readFile } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { chooseTheme } from './support/actions';
const moduleUrl=(file:string)=>'/@fs/'+resolve(file).replace(/\\/g,'/');
const modules={fixture:moduleUrl('tests/support/main-library-fixture.ts'),backup:moduleUrl('lib/library-backup.ts'),storage:moduleUrl('lib/reader-storage.ts')};
const output=resolve('output/2026-10-10-main-library-protection');
const browserErrors=new WeakMap<Page,string[]>();
test.beforeEach(({page})=>{const errors:string[]=[];browserErrors.set(page,errors);page.on('pageerror',error=>{if(errors.length<10)errors.push(error.message);});});
test.afterEach(({page})=>{expect(browserErrors.get(page)??[]).toEqual([]);});
type TestBridge={messages:string[];emit:(data:unknown)=>void;restorePut?:()=>void};
async function setup(page:Page,firstOnly=false){
  await page.addInitScript(()=>{
    const listeners=new Set<(event:MessageEvent)=>void>();const state={messages:[] as string[],emit:(data:unknown)=>listeners.forEach(listener=>listener({data} as MessageEvent))};
    Object.assign(window,{libraryBridge:state,chrome:{webview:{addEventListener:(_name:string,listener:(event:MessageEvent)=>void)=>listeners.add(listener),removeEventListener:(_name:string,listener:(event:MessageEvent)=>void)=>listeners.delete(listener),postMessage:(message:string)=>state.messages.push(message)}}});
  });
  await page.route('**/__library-package__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Package fixture</title>'}));await page.goto('/__library-package__');
  const text=await page.evaluate(async ({modules,firstOnly})=>{const {mainLibraryFixture}=await import(/* @vite-ignore */ modules.fixture);const {createCompleteLibraryBackup}=await import(/* @vite-ignore */ modules.backup);const {snapshot,resources}=await mainLibraryFixture();if(firstOnly){snapshot.imported[0].structured.saved=null;snapshot.imported[0].structured.savedAt=null;}localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'old',name:'旧资料.md',content:'# 旧资料\n原稿保持',origin:'本地导入',addedAt:1}],activeId:'old'}));return createCompleteLibraryBackup(snapshot,resources);},{modules,firstOnly});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.getByRole('button',{name:'文件',exact:true}).click();const chooser=page.waitForEvent('filechooser');await page.getByRole('menuitem',{name:'导入校订资料包',exact:true}).click();await (await chooser).setFiles({name:'完整校订资料.json',mimeType:'application/json',buffer:Buffer.from(text)});
  await page.getByRole('dialog').getByRole('button',{name:'继续',exact:true}).click();await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(2);
  await page.locator('#library-trigger').click();await page.locator('[data-row-key="d:material-1"]').click();
  await expect(page.locator('.structured-proofreading-workspace')).toBeVisible();await expect(page.locator('.ProseMirror')).toHaveCount(1);
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  return text;
}
async function mode(page:Page,name:string){await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name,exact:true}).click();await expect.poll(()=>page.evaluate(()=>[...document.querySelectorAll('.action-menu-popup')].every(node=>getComputedStyle(node).display==='none'))).toBe(true);}
async function type(page:Page,text:string){await mode(page,'编辑校订稿');const cell=page.locator('[data-structured-block="cell-c-text"]');await cell.click();await page.keyboard.press('End');await page.keyboard.insertText(text);await expect(cell).toContainText(text);await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');}
async function emitClose(page:Page){await page.evaluate(()=>{(window as unknown as {libraryBridge:TestBridge}).libraryBridge.emit({type:'close-request'});});}
async function messages(page:Page){return page.evaluate(()=> (window as unknown as {libraryBridge:TestBridge}).libraryBridge.messages);}
async function failWrites(page:Page){await page.evaluate(()=>{
  // oxlint-disable-next-line typescript/unbound-method -- Retain native store receiver for injected quota failure.
  const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='metadata')throw new DOMException('Injected quota','QuotaExceededError');return put.apply(this,args);};
  (window as unknown as {libraryBridge:TestBridge}).libraryBridge.restorePut=()=>{IDBObjectStore.prototype.put=put;};
});}
async function restoreWrites(page:Page){await page.evaluate(()=> (window as unknown as {libraryBridge:TestBridge}).libraryBridge.restorePut?.());}
test.beforeAll(async()=>{await mkdir(output,{recursive:true});});

test('formal package entry preserves old Markdown, saves editable structure without file writes and reopens full backup in an empty target',async({page})=>{
  await setup(page);await type(page,' 实际入口校订');await page.keyboard.press('Control+s');
  await expect(page.getByRole('button',{name:'保存校订稿到资料库 · Ctrl+S',exact:true})).toContainText('校订稿已保存');
  const saved=await readLibrary(page);expect(saved.imported[0].content).toBe('# 旧资料\n原稿保持');expect(saved.imported[1].structured!.working).toBeNull();expect(saved.imported[1].structured!.saved!.content.blocks[1]).toMatchObject({kind:'table',cells:expect.arrayContaining([expect.objectContaining({rowSpan:2}),expect.objectContaining({columnSpan:2})])});expect((await messages(page)).filter(message=>message.startsWith('file:'))).toEqual([]);
  await page.reload();await expect(page.locator('[data-structured-block="cell-c-text"]')).toContainText('实际入口校订');
  await page.locator('#library-trigger').click();await page.getByRole('button',{name:'更多资料库操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'备份与恢复…',exact:true}).click();
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'创建备份',exact:true}).click();const downloaded=await download;const text=await readFile((await downloaded.path())!,'utf8');
  const restored=await page.evaluate(async({modules,text})=>{const {readCompleteLibraryBackup}=await import(/* @vite-ignore */ modules.backup);const {ReaderStorage}=await import(/* @vite-ignore */ modules.storage);const incoming=await readCompleteLibraryBackup(text);const storage=new ReaderStorage({databaseName:'malo-library-test-empty-restore'});await storage.load();await storage.saveWithResources(incoming.snapshot,incoming.resources);storage.close();const reopen=new ReaderStorage({databaseName:'malo-library-test-empty-restore'});const snapshot=await reopen.load(),resources=await reopen.resourcesFor(snapshot);reopen.close();return{snapshot,resources:resources.map((item:{id:string;bytes:Blob;byteVersion:string})=>({id:item.id,size:item.bytes.size,hash:item.byteVersion}))};},{modules,text});
  expect(restored.snapshot.imported).toEqual((await readLibrary(page)).imported);expect(restored.resources).toHaveLength(2);expect(restored.snapshot.imported[1].recognition!.accepted[0].diagnostics[0].code).toBe('fixture-preserved-warning');
});

test('keep, discard and save close choices await real library transactions; quota failure and cancel retain the only working draft',async({page})=>{
  await setup(page);await type(page,' 退出保护');await emitClose(page);await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();expect(await messages(page)).not.toContain('close-approved');
  await failWrites(page);await emitClose(page);await page.getByRole('button',{name:'保留草稿',exact:true}).click();await expect(page.locator('.unsaved-dialog')).toContainText('存储空间不足');expect(await messages(page)).not.toContain('close-approved');
  await restoreWrites(page);await page.getByRole('button',{name:'保留草稿',exact:true}).click();await expect.poll(()=>messages(page)).toContain('close-approved');expect((await readLibrary(page)).imported[1].structured!.working).not.toBeNull();
  await page.reload();await expect(page.locator('[data-structured-block="cell-c-text"]')).toContainText('退出保护');await failWrites(page);await emitClose(page);await page.getByRole('button',{name:'放弃修改',exact:true}).click();await expect(page.locator('.unsaved-dialog')).toContainText('存储空间不足');expect((await readLibrary(page)).imported[1].structured!.working).not.toBeNull();expect(await messages(page)).not.toContain('close-approved');
  await restoreWrites(page);await page.getByRole('button',{name:'放弃修改',exact:true}).click();await expect.poll(()=>messages(page)).toContain('close-approved');expect((await readLibrary(page)).imported[1].structured!.working).toBeNull();
  await page.reload();await type(page,' 保存退出');await emitClose(page);await page.getByRole('button',{name:'保存并关闭',exact:true}).click();await expect.poll(()=>messages(page)).toContain('close-approved');const doc=(await readLibrary(page)).imported[1];expect(doc.structured!.working).toBeNull();expect(JSON.stringify(doc.structured!.saved)).toContain('保存退出');
});

test('main shell has one save and editor; proofread narrow tabs, themes, lock, composition and Markdown/source boundary stay consistent',async({page})=>{
  await setup(page);await mode(page,'原件与稿校对');await expect(page.locator('.original-page-image img')).toBeVisible();await expect(page.locator('.structured-workspace-head')).toHaveCount(0);await page.screenshot({path:resolve(output,'main-proof-wide.png')});
  expect(await page.locator('.structured-draft-body').evaluate(element=>Number.parseFloat(getComputedStyle(element).fontSize))).toBe((await readLibrary(page)).settings!.fontSize);
  await page.getByRole('button',{name:'视图',exact:true}).click();await expect(page.getByRole('menuitem',{name:'Markdown 源码',exact:true})).toHaveAttribute('aria-disabled','true');await page.keyboard.press('Escape');
  await chooseTheme(page,'墨青');await page.setViewportSize({width:650,height:850});await expect(page.locator('.structured-narrow-tabs')).toBeVisible();await page.getByRole('button',{name:'原件',exact:true}).click();await expect(page.locator('.structured-draft-pane')).toBeHidden();await page.getByRole('button',{name:'校订稿',exact:true}).click();await expect(page.locator('.ProseMirror')).toHaveCount(1);await page.screenshot({path:resolve(output,'main-proof-narrow-ink.png')});
  await page.locator('.ProseMirror').dispatchEvent('compositionstart');await emitClose(page);await expect(page.getByRole('alert').filter({hasText:'请完成当前输入'})).toBeVisible();expect(await messages(page)).not.toContain('close-approved');await page.locator('.ProseMirror').dispatchEvent('compositionend');
  await page.getByRole('button',{name:'锁定文档',exact:true}).click();await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable','false');await page.getByRole('button',{name:'解锁文档',exact:true}).click();
  await page.locator('#library-trigger').click();await page.locator('[data-row-key="d:old"]').click();await expect(page.locator('article h1')).toHaveAttribute('aria-label','旧资料');await expect(page.locator('.structured-proofreading-workspace')).toHaveCount(0);await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();await expect(page.locator('.cm-content')).toContainText('原稿保持');
});

test('first working draft cannot discard its only version, can cancel, keep and commit a saved baseline before closure',async({page})=>{
  await setup(page,true);await emitClose(page);await expect(page.getByRole('button',{name:'放弃修改',exact:true})).toBeDisabled();await expect(page.locator('.unsaved-dialog')).toContainText('尚无已保存稿');await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();expect(await messages(page)).not.toContain('close-approved');
  await emitClose(page);await page.getByRole('button',{name:'保留草稿',exact:true}).click();await expect.poll(()=>messages(page)).toContain('close-approved');expect((await readLibrary(page)).imported[1].structured!.saved).toBeNull();
  await page.reload();await expect(page.locator('.structured-proofreading-workspace')).toBeVisible();await emitClose(page);await page.getByRole('button',{name:'保存并关闭',exact:true}).click();await expect.poll(()=>messages(page)).toContain('close-approved');const draft=(await readLibrary(page)).imported[1].structured!;expect(draft.saved).not.toBeNull();expect(draft.working).toBeNull();
});
