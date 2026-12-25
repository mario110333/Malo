import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';
const png='__BROWSER_GENERATED_PNG__';
const html='<!doctype html><html><head><meta charset="utf-8"><title>Actual HTML</title></head><body><h1>HTML 标题</h1><script>window.unsafeHtmlExecuted=true</script><iframe src="https://never-load.invalid/frame"></iframe><img alt="retained pixel" src="data:image/png;base64,'+png+'"><img src="https://never-load.invalid/image.png"><p>SearchOnlyNeedle😀</p>'+Array.from({length:120},(_,index)=>`<p id="p${index}">第 ${index} 段，保留原件与续读位置。</p>`).join('')+'</body></html>';
async function importHtml(page:import('@playwright/test').Page,source:string) {
  await page.getByRole('button',{name:'文件',exact:true}).click();const chooser=page.waitForEvent('filechooser');
  await page.getByRole('menuitem',{name:'读入HTML／DOCX／EPUB',exact:true}).click();await(await chooser).setFiles({name:'actual.html',mimeType:'text/html',buffer:Buffer.from(source)});
}
test('formal HTML file intake rolls back failed writes then reads, searches, protects originals and reopens the visible position without leaking URLs',async({page})=>{
  page.on('pageerror',error=>{throw error;});let external=0;await page.route('https://never-load.invalid/**',route=>{external++;return route.abort();});
  await page.addInitScript(()=>{
    if(!localStorage.getItem('luna-md-reader-v1'))localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'keep',name:'keep.md',content:'# Existing',draft:'existing unique working',origin:'本地导入',addedAt:1}],activeId:'keep'}));
    const revoked:string[]=[];const revoke=URL.revokeObjectURL.bind(URL);URL.revokeObjectURL=url=>{revoked.push(url);revoke(url);};Object.assign(window,{htmlRevokedUrls:revoked});
  });
  await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  const source=html.replace(png,await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=2;canvas.getContext('2d')!.fillRect(0,0,2,2);return canvas.toDataURL('image/png').split(',')[1];}));
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver retained using apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.formatSource){this.transaction.abort();IDBObjectStore.prototype.put=put;}return request;};
  });
  await importHtml(page,source);await expect(page.getByRole('alert')).toBeVisible();expect((await readLibrary(page)).imported).toHaveLength(1);
  await importHtml(page,source);const reader=page.getByRole('region',{name:'HTML只读阅读'}).or(page.locator('.html-reader'));
  await expect(page.locator('.html-reader-body h1')).toHaveText('HTML 标题');
  await expect(page.locator('.html-reader-body')).toHaveAttribute('style', /font-size:.*line-height:.*zoom:/);
  const imported=(await readLibrary(page)).imported.find(doc=>doc.formatSource)!;
  expect(imported.draft).toBeUndefined();expect(imported.structured).toBeUndefined();expect(imported.formatSource!.resources).toHaveLength(1);
  expect(external).toBe(0);expect(await page.evaluate(()=>(window as unknown as {unsafeHtmlExecuted?:boolean}).unsafeHtmlExecuted)).toBeUndefined();
  await expect(page.locator('.html-reader-body img[src]')).toHaveCount(1);const imageUrl=await page.locator('.html-reader-body img[src]').getAttribute('src');
  await page.getByRole('button',{name:'视图',exact:true}).click();await expect(page.getByRole('menuitem',{name:'Markdown 源码'})).toBeDisabled();await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');await expect(page.getByRole('alert').filter({hasText:'只读内容不会进入 Markdown 编辑'})).toBeVisible();await expect(page.locator('.cm-content,.ProseMirror')).toHaveCount(0);
  await page.getByRole('button',{name:'搜索本文内容',exact:true}).click();await page.getByRole('textbox',{name:'搜索本文内容',exact:true}).fill('SearchOnlyNeedle');
  await expect(page.getByRole('button',{name:'搜索结果',exact:true})).toContainText('1');await page.getByRole('button',{name:'下一个结果',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('SearchOnlyNeedle');await page.getByRole('button',{name:'关闭查找',exact:true}).click();
  await reader.evaluate(element=>{element.scrollTop=1800;element.dispatchEvent(new Event('scroll'));});
  await expect.poll(async()=>(await readLibrary(page)).imported.find(doc=>doc.id===imported.id)!.formatSource!.position?.utf16Offset??0).toBeGreaterThan(0);
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();await page.locator('.doc-open').filter({hasText:'keep.md'}).click();
  await expect(page.locator('.html-reader')).toHaveCount(0);expect(await page.evaluate(url=>(window as unknown as {htmlRevokedUrls:string[]}).htmlRevokedUrls.includes(url!),imageUrl)).toBe(true);
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();await page.locator('.doc-open').filter({hasText:'actual.html'}).click();
  await expect(page.locator('.html-reader-body h1')).toHaveText('HTML 标题');await expect.poll(()=>page.locator('.html-reader').evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async()=>(await readLibrary(page)).activeId).toBe(imported.id);await page.reload();await expect(page.locator('.html-reader-body h1')).toHaveText('HTML 标题');
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='keep')!.draft).toBe('existing unique working');expect(external).toBe(0);
});


test('restored HTML comparison left never reaches the Markdown comparison consumer',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'keep',name:'keep.md',content:'# Existing',origin:'本地导入',addedAt:1}],activeId:'keep'})));
  await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await importHtml(page,'<!doctype html><h1>HTML comparison original</h1>');
  await expect(page.locator('.html-reader-body h1')).toHaveText('HTML comparison original');
  const doc=(await readLibrary(page)).imported.find(item=>item.formatSource)!;
  await page.goto('about:blank');
  await page.goto('/');await expect(page.locator('.html-reader-body h1')).toHaveText('HTML comparison original');
  await page.evaluate(id=>new Promise<void>((resolve,reject)=>{
    const request=indexedDB.open('moonreader-library');request.onsuccess=()=>{const db=request.result,tx=db.transaction('metadata','readwrite'),store=tx.objectStore('metadata'),get=store.get('state');
      get.onsuccess=()=>store.put({...get.result,activeId:'keep',comparison:{left:id,right:'keep',focus:'left',ratio:50,sync:false,positions:{}}},'state');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  }),doc.id);
  await page.reload();await expect(page.locator('article.markdown-body')).toContainText('Existing');
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  await expect(page.locator('output.notice')).toContainText('双篇对照当前支持 Markdown 和 TXT');
  await expect(page.locator('.comparison-reader,.compare-pane')).toHaveCount(0);await expect(page.locator('.cm-content,.ProseMirror')).toHaveCount(0);
});
