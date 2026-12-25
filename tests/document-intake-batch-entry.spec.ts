import { test,expect,type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

type Bridge={messages:string[];pendingText:boolean;releaseText:()=>void;emit:(data:unknown)=>void};
type BatchWindow=Window&{batchBridge:Bridge};
async function setup(page:Page){
  await installNativeSourceMock(page);
  await page.addInitScript(()=>{
    const listeners=new Set<(event:MessageEvent)=>void>();let release!:()=>void;
    const gate=new Promise<void>(done=>{release=done;});
    const state:Bridge={messages:[],pendingText:false,releaseText:release,emit:data=>listeners.forEach(listener=>listener({data} as MessageEvent))};
    // oxlint-disable-next-line typescript/unbound-method -- Original File receiver is retained with call.
    const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=async function(){if(this.name==='held.md'){state.pendingText=true;await gate;}return read.call(this);};
    let source:NativeSourceMock;
    const post=(message:string)=>{state.messages.push(message);(source??=window.createNativeSourceMock({emit:state.emit,resolveDocument:()=>null})).handle(message);};
    Object.assign(window,{batchBridge:state,chrome:{webview:{addEventListener:(_name:string,fn:(event:MessageEvent)=>void)=>listeners.add(fn),removeEventListener:(_name:string,fn:(event:MessageEvent)=>void)=>listeners.delete(fn),postMessage:post}}});
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'kept',name:'既有.md',content:'# 保存原稿',draft:'# 人工工作稿',origin:'本地导入',addedAt:1}],activeId:'kept',workspace:{folders:[{id:'target',name:'目标文件夹',parent:''}],roots:[],expanded:['library'],sort:'import'}}));
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const library = page.locator('#library-trigger');
  if (await library.getAttribute('aria-expanded') === 'false') await library.click();
  await expect(page.locator('[data-row-key="target"]')).toBeVisible();
}
async function drop(page:Page,held=false){
  await page.evaluate(async held=>{
    const canvas=document.createElement('canvas');canvas.width=100;canvas.height=80;canvas.getContext('2d')!.fillRect(0,0,100,80);
    const blob=await new Promise<Blob>(done=>canvas.toBlob(blob=>done(blob!),'image/png'));
    const data=new DataTransfer();data.items.add(new File(['# 混合文本\n已接收'],held?'held.md':'mixed.md',{type:'text/markdown'}));
    data.items.add(new File([blob],'第一份.png',{type:'image/png'}));data.items.add(new File([blob],'第二份.png',{type:'image/png'}));
    document.querySelector('[data-row-key="target"]')!.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
  },held);
}
const messages=(page:Page)=>page.evaluate(()=>(window as unknown as BatchWindow).batchBridge.messages.filter(x=>x==='close-approved'));

test('mixed intake close seals before pending text resolves, rejects native late ingress, and cancel close permits a new batch',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await setup(page);await drop(page,true);
  await expect.poll(()=>page.evaluate(()=>(window as unknown as BatchWindow).batchBridge.pendingText)).toBe(true);
  await page.evaluate(()=>{const b=(window as unknown as BatchWindow).batchBridge;b.emit({type:'close-request'});b.emit({type:'close-request'});b.emit({type:'open-document',name:'不得接收.md',content:'late'});});
  expect(await messages(page)).toEqual([]);expect((await readLibrary(page)).imported.map(x=>x.id)).toEqual(['kept']);
  await page.evaluate(()=>(window as unknown as BatchWindow).batchBridge.releaseText());
  await expect(page.locator('.unsaved-dialog')).toBeVisible();expect((await readLibrary(page)).imported.map(x=>x.id)).toEqual(['kept']);
  await page.locator('.unsaved-dialog').getByRole('button',{name:'回到编辑',exact:true}).click();
  await page.locator('input[data-open-files]').setInputFiles({name:'下一批.md',mimeType:'text/markdown',buffer:Buffer.from('# 新批次')});
  await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(2);const saved=await readLibrary(page);expect(saved.imported[0].draft).toBe('# 人工工作稿');expect(saved.imported.some(x=>x.structured)).toBe(false);expect(saved.imported.some(x=>x.name==='不得接收.md')).toBe(false);expect(await messages(page)).toEqual([]);expect(errors).toEqual([]);
});

test('mixed text and two originals retain the receiving folder and durable prefix; repeated close and barrier retry approve exactly once',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await setup(page);await drop(page);
  await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(4);
  const intake=await readLibrary(page);
  expect(intake.imported.slice(1).map(x=>x.folderId)).toEqual(['target','target','target']);
  expect(intake.imported[0].draft).toBe('# 人工工作稿');
  // Batch intake focuses the first successful file. Explicitly open the
  // second image before checking that closing preserves its proofread view.
  await expect(page.getByRole('tab',{name:'mixed.md'})).toHaveAttribute('aria-selected','true');
  await page.locator('[data-row-key="target"]').press('ArrowRight');
  const image = intake.imported.at(-1)!;
  expect(image.name).toBe('第二份.png');
  await page.locator('[data-row-key="d:'+image.id+'"]').click();
  await expect(page.locator('.original-page-image')).toBeVisible();
  await expect.poll(async()=>(await readLibrary(page)).activeId).toBe(image.id);
  const saved=await readLibrary(page);
  await page.evaluate(()=>{const b=(window as unknown as BatchWindow).batchBridge;b.emit({type:'close-request'});b.emit({type:'close-request'});});await expect(page.locator('.unsaved-dialog')).toBeVisible();
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Inject failure without changing the native receiver.
    const put=IDBObjectStore.prototype.put;Object.assign(window,{restoreBatchPut:()=>{IDBObjectStore.prototype.put=put;}});
    IDBObjectStore.prototype.put=function(...args){if(this.name==='metadata')throw new DOMException('fixture-quota','QuotaExceededError');return put.apply(this,args);};
  });
  const keep = page.locator('.unsaved-dialog').getByRole('button',{name:'保留本机稿并关闭',exact:true});
  await keep.click();await expect(page.locator('.unsaved-dialog [role="alert"]')).toBeVisible();expect(await messages(page)).toEqual([]);expect((await readLibrary(page)).imported).toEqual(saved.imported);
  await page.evaluate(()=>(window as unknown as {restoreBatchPut:()=>void}).restoreBatchPut());
  await keep.click();await expect.poll(()=>messages(page)).toHaveLength(1);
  await page.evaluate(()=>(window as unknown as BatchWindow).batchBridge.emit({type:'close-request'}));expect(await messages(page)).toHaveLength(1);
  const final=await readLibrary(page);
  // Closing captures the current proofread view, which may not yet have reached
  // the earlier import-count snapshot. All material/draft/source fields stay exact.
  expect(final.imported.map(doc=>({...doc,structuredView:undefined}))).toEqual(saved.imported.map(doc=>({...doc,structuredView:undefined})));
  expect(final.imported.at(-1)!.structuredView!.materialId).toBe(final.imported.at(-1)!.id);expect(errors).toEqual([]);
});
