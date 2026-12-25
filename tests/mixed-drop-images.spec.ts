import { compareSwitch, compareWith, pane } from './support/malo';
import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XnS8AAAAASUVORK5CYII=', 'base64');
const markdown = '# 读图记录\n\n![水位](fig.png)';
async function setup(page:Page, physical:boolean){
  await installNativeSourceMock(page);
  await page.addInitScript(({physical})=>{
    const listeners=new Set<(event:MessageEvent)=>void>();
    const emit=(data:unknown)=>listeners.forEach(fn=>fn(new MessageEvent('message',{data})));
    let native:NativeSourceMock;
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,fn:(e:MessageEvent)=>void)=>listeners.add(fn),
      removeEventListener:(_:string,fn:(e:MessageEvent)=>void)=>listeners.delete(fn),
      postMessage:(message:string)=>(native??=window.createNativeSourceMock({emit,resolveDocument:()=>null})).handle(message),
      postMessageWithAdditionalObjects:(command:string,files:File[])=>{
        if (!command.startsWith('dropped-markdown-sources:')) throw new Error('Unexpected extra import');
        emit({type:'dropped-markdown-sources',requestId:command.split(':')[1],paths:files.map(file=>physical?'D:/drop/河岸/'+file.name:null)});
      },
    }}});
    const imported=['原左','原右'].map((name,i)=>({name:name+'.md',id:'old-'+i,content:'# '+name+'\n\n原始内容',origin:'本地导入',addedAt:i+1}));
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({activeId:'old-0',imported}));
  },{physical});
  await page.route('https://moon-file.local/**',route=>route.fulfill({contentType:'image/png',body:image}));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await compareWith(page,'old-1');
}
async function drop(page:Page){
  await page.evaluate(async({markdown})=>{
    const canvas=document.createElement('canvas');canvas.width=20;canvas.height=20;canvas.getContext('2d')!.fillRect(0,0,20,20);
    const blob=await new Promise<Blob>(resolve=>canvas.toBlob(value=>resolve(value!),'image/png'));
    const data=new DataTransfer();
    data.items.add(new File([markdown],'图文.md',{type:'text/markdown'}));
    data.items.add(new File([blob],'fig.png',{type:'image/png'}));
    document.querySelector('.compare-pane[data-side="right"] article')!.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
  },{markdown});
}
test('a desktop mixed drop keeps the Markdown copy and its rendered image in the receiving pane',async({page})=>{
  await setup(page,true);
  await drop(page);
  await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(4);
  const library=await readLibrary(page), doc=library.imported.find(item=>item.name==='图文.md')!;
  expect(doc.sourceKind).toBe('imported');
  expect(doc.filePath).toBeUndefined();
  expect(doc.fileVersion).toBeUndefined();
  expect(doc.portableSource).toEqual({schema:1,documentId:doc.id,filePath:'D:/drop/河岸/图文.md'});
  expect(library.imported.find(item=>item.name==='fig.png')?.structured?.saved?.resourceIds).toHaveLength(1);
  await expect(pane(page,'left')).toHaveAttribute('data-link-document','old-0');
  await expect(pane(page,'right')).toHaveAttribute('data-link-document',doc.id);
  const preview=page.locator('.compare-pane[data-side=right] img[alt=水位]');
  await expect.poll(()=>preview.evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth>0)).toBe(true);
  expect(decodeURIComponent(await preview.getAttribute('src')??'').replaceAll('\\','/')).toContain('D:/drop/河岸/fig.png');
  // A later duplicate image must still reuse the original and preserve its receiving pane.
  await drop(page);
  await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(5);
  const reopened=await readLibrary(page);
  expect(reopened.imported.filter(item=>item.name==='fig.png')).toHaveLength(1);
  const copies=reopened.imported.filter(item=>item.name==='图文.md');
  expect(new Set(copies.map(item=>item.id)).size).toBe(2);
  await expect(pane(page,'right')).toHaveAttribute('data-link-document',copies[1].id);
});

test('a pathless mixed drop retains independent Markdown and image originals without inventing a directory',async({page})=>{
  await setup(page,false);await drop(page);
  await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(4);
  const library=await readLibrary(page),doc=library.imported.find(item=>item.name==='图文.md')!;
  expect(doc.content).toBe(markdown);
  expect(doc.filePath).toBeUndefined();expect(doc.portableSource).toBeUndefined();
  expect(library.imported.find(item=>item.name==='fig.png')?.structured).toBeDefined();
});

test('mixing HTML with Markdown preserves its physical image root and never stores malformed text', async ({ page }) => {
  await setup(page, true);
  await compareSwitch(page).click();
  const utf16le = [0xff, 0xfe, ...Buffer.from(markdown, 'utf16le')];
  await page.evaluate(utf16le => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(utf16le)], '原目录配图.md', { type: 'text/markdown' }));
    data.items.add(new File([Uint8Array.of(0x82, 0x41)], '未知编码.md', { type: 'text/markdown' }));
    data.items.add(new File(['<!doctype html><h1>只读来源</h1>'], '来源.html', { type: 'text/html' }));
    document.querySelector('article')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, utf16le);
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(4);
  const library = await readLibrary(page);
  const imported = library.imported.find(item => item.name === '原目录配图.md')!;
  expect(imported.content).toBe(markdown);
  expect(imported.filePath).toBeUndefined();
  expect(imported.portableSource?.filePath).toBe('D:/drop/河岸/原目录配图.md');
  expect(library.imported.find(item => item.name === '来源.html')?.formatSource?.kind).toBe('html');
  expect(library.imported.find(item => item.name === '未知编码.md')).toBeUndefined();
  const closeLibrary = page.getByRole('button', { name: '关闭资料库', exact: true });
  if (await closeLibrary.isVisible()) await closeLibrary.click();
  await expect(compareSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('heading', { name: '读图记录', exact: true })).toBeVisible();
  await expect.poll(() => page.locator('article img[alt="水位"]').evaluate((image: HTMLImageElement) => image.complete ? image.naturalWidth : 0)).toBeGreaterThan(0);
});
