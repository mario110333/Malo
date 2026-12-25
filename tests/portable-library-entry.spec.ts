import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { vitePath as url } from './support/vite-path';
import type { ReaderDocument } from '../lib/documents';
import { resolveTextAnchor } from '../lib/annotations';
import type { ReaderSnapshot } from '../lib/reader-storage';
// Editor handoff legitimately records the current selection; compare every
// content/source field separately from that live navigation state.
const manuscripts=(documents:ReaderDocument[])=>documents.map(({structuredView:_view,...doc})=>doc);
test.beforeEach(({page})=>page.on('pageerror',error=>{throw error;}));
async function seed(page:Page, withMissingImage=false) {
  await page.route('**/__portable-seed__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Portable seed</title>'}));
  await page.goto('/__portable-seed__');
  const text=await page.evaluate(async m=>{
    const {mainLibraryFixture}=await import(/* @vite-ignore */ m.fixture) as typeof import('./support/main-library-fixture');
    const {ReaderStorage}=await import(/* @vite-ignore */ m.storage) as typeof import('../lib/reader-storage');
    const {createCompleteLibraryBackup}=await import(/* @vite-ignore */ m.backup) as typeof import('../lib/library-backup');
    const {recoverStructuredVersionCopy}=await import(/* @vite-ignore */ m.recovery) as typeof import('../lib/structured-version-recovery');
    const {snapshot,resources}=await mainLibraryFixture();
    const current={id:'plain',name:'shared.md',content:'current saved',draft:'current unique working',filePath:'D:/portable/shared.md',fileVersion:'current-version',origin:'本地导入' as const,addedAt:1};
    snapshot.imported.push(current);
    if (m.withMissingImage) snapshot.imported.push({
      id:'second', name:current.name, content:'![外部附件](missing.png)',
      filePath:'D:/another/shared.md',origin:'本地导入',addedAt:2,
    });
    const storage=new ReaderStorage();await storage.load();await storage.saveWithResources(snapshot,resources);storage.close();
    const doc=snapshot.imported[0];
    const copy=recoverStructuredVersionCopy(doc,{key:'saved',label:'saved',snapshot:doc.structured!.saved!,unavailablePages:[]},'package-structure',3);
    for(const draft of [copy.structured!.saved!]) {
      draft.resourceIds=draft.resourceIds.map(id=>'package-'+id);
      draft.sources.forEach(source=>source.resourceId='package-'+source.resourceId);
      for(const block of draft.content.blocks)if(block.kind==='image')block.resourceId='package-'+block.resourceId;
    }
    const incoming={imported:[{...current,content:'package saved',draft:'package unique working',fileVersion:'older-version'},copy],annotations:[{id:'package-note',documentId:'plain',anchor:{quote:'missing quoted text',prefix:'',suffix:'',start:8,fingerprint:'old-version',occurrences:1},color:'yellow' as const,note:'keep pending link',createdAt:2}]};
    return createCompleteLibraryBackup(incoming,resources.map(resource=>({...resource,id:'package-'+resource.id})),{portable:true,createdAt:123});
  },{withMissingImage,fixture:url('tests/support/main-library-fixture.ts'),storage:url('lib/reader-storage.ts'),backup:url('lib/library-backup.ts'),recovery:url('lib/structured-version-recovery.ts')});
  await page.goto('/');await expect(page.locator('.structured-proofreading-workspace')).toBeVisible();
  await expect.poll(async()=>(await readLibrary(page)).imported[0].structuredView?.materialId).toBe('material-1');
  return text;
}
async function selectPackage(page:Page,text:string) {
  const backup=page.getByRole('dialog',{name:'备份与恢复',exact:true});
  if (!await backup.isVisible()) {
    const menu=page.getByRole('button',{name:'更多资料库操作',exact:true});
    if (!await menu.isVisible()) await page.locator('#library-trigger').click();
    await menu.click();
    await page.getByRole('menuitem',{name:'备份与恢复…',exact:true}).click();
  }
  const chooser=page.waitForEvent('filechooser');
  await backup.getByRole('button',{name:'从备份恢复',exact:true}).click();
  await (await chooser).setFiles({name:'portable.json',mimeType:'application/json',buffer:Buffer.from(text)});
}
async function restorePackage(page:Page,text:string) {
  await expect(page.locator('.notice').filter({hasText:'备份已合并'})).toHaveCount(0);
  await selectPackage(page,text);
  const confirm=page.getByRole('dialog',{name:'恢复备份',exact:true});
  await expect(confirm).toContainText('外部图片按本机路径读取');
  await confirm.getByRole('button',{name:'继续',exact:true}).click();
  await expect(page.locator('.notice')).toHaveText('备份已合并');
}
async function storedResources(page:Page) {
  // Enumerate the object store so that a failed commit leaking orphan blobs
  // cannot pass simply because its documents are no longer reachable.
  return page.evaluate(async () => {
    const all=await new Promise<{id:string;bytes:Blob}[]>((resolve,reject)=>{
      const request=indexedDB.open('moonreader-library');
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result;
        const tx=db.transaction('resources','readonly');
        const resources=tx.objectStore('resources').getAll();
        tx.oncomplete=()=>{db.close();resolve(resources.result);};
        tx.onabort=()=>{db.close();reject(tx.error);};
      };
    });
    return Promise.all(all.map(async resource=>({
      id:resource.id,bytes:[...new Uint8Array(await resource.bytes.arrayBuffer())],
    })));
  });
}
test('a confirmed download restores into a second isolated library with matching bytes, same names and a missing external image',async({page,browser,baseURL})=>{
  await seed(page,true);
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.getByRole('button',{name:'更多资料库操作'}).click();
  await page.getByRole('menuitem',{name:'备份与恢复…'}).click();
  const backup=page.getByRole('dialog',{name:'备份与恢复',exact:true});
  let downloads=0;page.on('download',()=>downloads++);
  await backup.getByRole('button',{name:'创建备份',exact:true}).click();
  const preview=page.getByRole('dialog',{name:'创建便携资料包'});
  await expect(preview).toContainText('3 篇资料、2 份库内原件或资源');
  await expect(preview).toContainText('路径文本不代表文件已携带');
  await preview.locator('footer').getByRole('button',{name:'取消',exact:true}).click();
  expect(downloads).toBe(0);
  await backup.getByRole('button',{name:'创建备份',exact:true}).click();
  const completed=page.waitForEvent('download');await preview.getByRole('button',{name:'创建备份',exact:true}).click();
  const download=await completed,path=await download.path();expect(path).not.toBeNull();
  const text=await readFile(path!,'utf8');
  const data=JSON.parse(text) as {manifest:{materials:unknown[];resources:unknown[];omissions:string[]};resources:{id:string;base64:string}[]};
  expect(data.manifest.materials).toHaveLength(3);expect(data.manifest.resources).toHaveLength(2);
  expect(data.manifest.omissions).toContain('external-file-and-markdown-asset-bytes');
  const destination=await browser.newPage({baseURL});
  destination.on('pageerror',error=>{throw error;});
  try {
    await destination.goto('/');
    await expect(destination.getByRole('button',{name:'更多资料库操作',exact:true})).toBeVisible();
    await expect.poll(async()=>(await readLibrary(destination)).imported).toEqual([]);
    await restorePackage(destination,text);
    await destination.reload();
    const restored=await readLibrary(destination);
    expect(restored.imported).toHaveLength(3);
    const sameName=restored.imported.filter(doc=>doc.name==='shared.md');
    expect(sameName).toMatchObject([
      {content:'current saved',draft:'current unique working',portableSource:{filePath:'D:/portable/shared.md'}},
      {content:'![外部附件](missing.png)',portableSource:{filePath:'D:/another/shared.md'}},
    ]);
    for(const doc of sameName) {
      expect(doc.filePath).toBeUndefined();
      expect(doc.fileVersion).toBeUndefined();
    }
    expect(restored.imported[0].structured).toEqual((await readLibrary(page)).imported[0].structured);
    const resources=await storedResources(destination);
    expect(resources).toHaveLength(2);
    for(const {id,bytes} of resources) {
      expect(Buffer.from(bytes)).toEqual(Buffer.from(data.resources.find(entry=>entry.id===id)!.base64,'base64'));
    }
    await restorePackage(destination,text);
    expect(manuscripts((await readLibrary(destination)).imported)).toEqual(manuscripts(restored.imported));
  } finally {await destination.close();}
});
test('a plain text quote and an unlinked comment round-trip through the portable package without adopting a local path',async({page},info)=>{
  // Limited sample adapter in the importing tool. Malo itself receives its
  // ordinary v2 envelope, not arbitrary JSON-LD or a resolvable external URI.
  const source='urn:example:station';
  const original='甲站 早班 乙站 早班 终点';
  const notes=['早班','改道'].map((exact,i)=>({
    type:'Annotation',body:{type:'TextualBody',value:i?'原句已失联':'只标第二处'},
    target:{source,selector:{type:'TextQuoteSelector',exact,prefix:'乙站 ',suffix:' 终点'}},
  }));
  const imported={id:source,name:'站表.txt',filePath:'D:/synthetic/站表.txt',content:original,
    fileKind:'text',origin:'本地导入',addedAt:1};
  const annotations=notes.map(({body,target},i)=>{
    const {exact,prefix,suffix}=target.selector;
    return {id:'note-'+i,documentId:target.source,note:body.value,color:'yellow',kind:'comment',createdAt:2,
      anchor:{quote:exact,prefix,suffix,start:0,fingerprint:'external',occurrences:1}};
  });
  await page.goto('/');
  await expect(page.getByRole('button',{name:'更多资料库操作',exact:true})).toBeVisible();
  await restorePackage(page,JSON.stringify({format:'moonreader-library-backup',version:2,snapshot:{imported:[imported],annotations}}));
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if (!await page.getByRole('button',{name:'更多资料库操作'}).isVisible()) await page.locator('#library-trigger').click();
  await page.getByRole('button',{name:'更多资料库操作'}).click();
  await page.getByRole('menuitem',{name:'备份与恢复…'}).click();
  await page.getByRole('dialog',{name:'备份与恢复',exact:true}).getByRole('button',{name:'创建备份',exact:true}).click();
  const completed=page.waitForEvent('download');
  await page.getByRole('dialog',{name:'创建便携资料包'}).getByRole('button',{name:'创建备份'}).click();
  const file=await (await completed).path();
  const {snapshot}=JSON.parse(await readFile(file!,'utf8')) as {snapshot:ReaderSnapshot};
  const doc=snapshot.imported[0];
  expect(doc.filePath).toBeUndefined();
  expect(doc.content).toBe(original);
  expect(doc.portableSource?.documentId).toBe(source);
  expect(snapshot.annotations!.map(({anchor})=>resolveTextAnchor(doc.content,anchor))).toEqual([original.lastIndexOf('早班'),null]);
  const exported=snapshot.annotations!.map(({note,anchor,documentId})=>({
    type:'Annotation',body:{type:'TextualBody',value:note},
    target:{source:documentId,selector:{type:'TextQuoteSelector',exact:anchor.quote,prefix:anchor.prefix,suffix:anchor.suffix}},
  }));
  expect(exported).toEqual(notes);
  await info.attach('quote-exchange.json',{body:JSON.stringify(exported),contentType:'application/json'});
});
test('portable import failure publishes nothing; retry preserves differing drafts, bytes and pending anchors, repeated import adds no duplicates',async({page})=>{
  const text=await seed(page),before=await readLibrary(page);
  const beforeResources=await storedResources(page);
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver retained via apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='metadata'&&args[0]?.schemaVersion===4){this.transaction.abort();IDBObjectStore.prototype.put=put;}return request;};
  });
  await selectPackage(page,text);
  const confirm=page.getByRole('dialog',{name:'恢复备份',exact:true});
  await expect(confirm).toContainText('2 篇资料、2 份库内原件或资源');
  await confirm.getByRole('button',{name:'继续',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'备份读取失败'})).toBeVisible();
  expect(manuscripts((await readLibrary(page)).imported)).toEqual(manuscripts(before.imported));
  expect(await storedResources(page)).toEqual(beforeResources);
  await restorePackage(page,text);
  const merged=await readLibrary(page),copy=merged.imported.find(doc=>doc.portableSource?.documentId==='plain')!;
  expect(merged.imported).toHaveLength(4);expect(merged.activeId).toBe(before.activeId);
  expect(merged.imported.find(doc=>doc.id==='plain')!.draft).toBe('current unique working');
  expect(copy.draft).toBe('package unique working');expect(copy.filePath).toBeUndefined();
  expect(merged.annotations![0].documentId).toBe(copy.id);expect(merged.annotations![0].anchor.quote).toBe('missing quoted text');
  const resources=await storedResources(page);
  expect(resources.filter(resource=>resource.id.startsWith('package-'))).toHaveLength(2);
  await restorePackage(page,text);
  expect((await readLibrary(page)).imported).toHaveLength(4);expect((await readLibrary(page)).annotations).toHaveLength(1);
  await page.reload();expect((await readLibrary(page)).imported).toHaveLength(4);
});
test('restoring a v2 backup keeps differing same-path drafts and repeats safely through the official menu',async({page})=>{
  await seed(page);
  const before=await readLibrary(page);
  const doc=before.imported.find(doc=>doc.id==='plain')!;
  const legacy=JSON.stringify({format:'moonreader-library-backup',version:2,
    snapshot:{imported:[{...doc, draft:'legacy before transfer'}]},
  });
  await restorePackage(page,legacy);
  const first=await readLibrary(page);
  expect(first.imported).toHaveLength(3);
  expect(first.imported.find(item=>item.id===doc.id)).toEqual(doc);
  const copy=first.imported.find(item=>item.portableSource?.documentId===doc.id)!;
  expect(copy.draft).toBe('legacy before transfer');
  expect(copy.filePath).toBeUndefined();
  await restorePackage(page,legacy);
  await page.reload();
  expect(manuscripts((await readLibrary(page)).imported)).toEqual(manuscripts(first.imported));
});
test('a forged portable inventory is rejected before confirmation without publishing any imported object',async({page})=>{
  const text=await seed(page),value=JSON.parse(text),before=await readLibrary(page);value.manifest.resources=[];
  await selectPackage(page,JSON.stringify(value));
  await expect(page.getByRole('alert').filter({hasText:'备份读取失败'})).toBeVisible();
  await expect(page.getByRole('dialog',{name:'恢复备份',exact:true})).toHaveCount(0);
  expect(manuscripts((await readLibrary(page)).imported)).toEqual(manuscripts(before.imported));
});
