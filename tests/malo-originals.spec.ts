import {expect,test,type Page} from '@playwright/test';
import {seedOriginalReading as seed} from './support/original-reading-fixture';
import {readLibrary} from './support/storage';
import type { RecognitionPage, StructuredBlock, SourceLocation } from '../lib/document-intelligence';
import { proofreadingDifferences } from '../lib/proofreading-differences';
import {liveTab, pane} from './support/malo';

const key=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const front=(page:Page)=>page.locator('.malo-proof-slot').getByRole('button',{name:'原件',exact:true});
const paper=(page:Page)=>page.locator('.original-page-image');
test.beforeEach(async({page})=>{
  page.on('pageerror',error=>{throw error;});
  await page.setViewportSize({width:1280,height:830});
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async(text:string)=>sessionStorage.setItem('copied',text),
  }}));
});

test('18-01 从两份未存稿临时看原页，保存和替换不穿透，返回与关闭都恢复双栏', async({page})=>{
  const doc=await seed(page,{pair:true});
  await expect(pane(page,'right')).toContainText('B 未存稿');
  const scrolls=()=>page.locator('.compare-scroll').evaluateAll(nodes=>nodes.map(node=>node.scrollTop));
  await page.locator('.compare-scroll').evaluateAll(nodes=>nodes.forEach((node,i)=>{node.scrollTop=260+i*290;}));
  await expect.poll(scrolls).toEqual([260,550]);
  const library=page.getByRole('treeitem',{name:/旧车站/});
  if(!await library.isVisible()) await page.locator('#library-trigger').click();
  const before=(await readLibrary(page)).imported;
  for (const usingClose of [false,true]) {
    await library.click();
    await expect(paper(page)).toBeVisible();
    await expect(page.locator('.structured-draft-body')).toHaveCount(0);
    await page.keyboard.press('Control+s');
    await page.keyboard.press('Control+h');
    await expect(page.locator('.replacement-preview')).toHaveCount(0);
    await page.keyboard.press('Escape');
    if(usingClose) await page.keyboard.press('Control+w');
    else await key(page,'返回对照').click();
    await expect(liveTab(page,'right')).toContainText('B.md');
    await expect(liveTab(page,'left')).toContainText('A.md');
    await expect(page.locator('.malo-document-menu>button')).toContainText('右栏');
    await expect.poll(scrolls).toEqual([260,550]);
  }
  const after=(await readLibrary(page)).imported;
  for(const prior of before)expect(after.find(item=>item.id===prior.id)?.draft).toBe(prior.draft);
  expect(after.find(row=>row.id===doc.id)?.structured).toEqual(doc.structured);
});

test('19-04 文字层框选、拖动、四角、复制不建稿，换页清框，关联须确认且可撤销',async({page},info)=>{
  const initial=await seed(page,{story:true});
  await front(page).click();
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','ready');
  await key(page,'框选区域').click();
  const side=page.locator('.malo-region-panel');
  await expect(side).toBeVisible();
  await expect(page.locator('.malo-page-edge').getByRole('button',{name:'本地识别'})).toHaveCount(0);
  const box=(await paper(page).boundingBox())!;
  const x=(p:number)=>box.x+p*box.width,y=(p:number)=>box.y+p*box.height;
  await page.mouse.move(x(.025),y(.03));await page.mouse.down();
  await page.mouse.move(x(.94),y(.22),{steps:4});await page.mouse.up();
  await expect(side.locator('blockquote')).toContainText('First page reliable text');
  const corner=page.locator('[data-adjust=se]');
  await corner.dragTo(paper(page),{targetPosition:{x:box.width*.97,y:box.height*.29}});
  await expect.poll(async()=>Number(await side.getByLabel('高度 %').inputValue())).toBeGreaterThan(23);
  await side.getByLabel('宽度 %').fill('91');
  await key(page,'复制文字').click();
  expect(await page.evaluate(()=>sessionStorage.getItem('copied'))).toContain('First page reliable text');
  await page.screenshot({path:info.outputPath('19-01.png')});
  await key(page,'下一页').click();
  await expect(side).toHaveCount(0);
  await expect(key(page,'本地识别')).toBeVisible();
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','ready');
  await key(page,'框选区域').click();
  await expect(key(page,'关联原页区域')).toBeDisabled();
  await key(page,'重置').click();
  await key(page,'关联原页区域').click();
  await page.locator('dialog').getByRole('combobox').selectOption('two');
  await expect(page.locator('dialog [data-back]')).toBeFocused();
  expect((await readLibrary(page)).imported[0].structured).toEqual(initial.structured);
  await key(page,'确认关联').click();
  await expect(page.locator('[data-structured-block=two]')).toHaveAttribute('data-review-focus','true');
  const read=async()=> (await readLibrary(page)).imported[0].structured!.working!.content.blocks[2];
  await expect.poll(async()=>(await read()).sources.length).toBe(2);
  const block=await read();
  expect(block.sources[1]).toMatchObject({pageIndex:1,byteVersion:initial.structured!.saved!.sources[0].byteVersion});
  expect(block.sources[1].polygon).toHaveLength(4);
  await key(page,'撤销').click();
  await expect.poll(read).toEqual(initial.structured!.working!.content.blocks[2]);
});

test('20-02 20-03 原件双向定位，订正后已核留在本块，窄窗换页再保存到资料库',async({page},info)=>{
  const initial=await seed(page,{story:true});
  const block=page.locator('[data-structured-block=two]');
  await block.click();
  await expect(block).toHaveAttribute('data-review-focus','true');
  // The paper marker and the next typed character must point at the same block.
  await expect.poll(()=>block.evaluate(el=>el.contains(getSelection()?.anchorNode??null)),{timeout:1600}).toBe(true);
  await expect(page.locator('.original-location-overlay:not(.original-target) polygon')).toBeVisible();
  await page.screenshot({path:info.outputPath('20-02.png')});
  await page.locator('.original-target').nth(2).locator('polygon').click();
  await expect(block).toHaveAttribute('data-review-focus','true');
  await block.evaluate(node=>{
    const text=node.firstChild!;
    const index=text.textContent!.indexOf('侯');
    const selection=getSelection()!;
    selection.setBaseAndExtent(text,index,text,index+1);
  });
  await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('侯');
  await page.keyboard.insertText('候');
  await expect(block).toContainText('候车室');
  await key(page,'标为已核').click();
  await expect(block).toHaveAttribute('data-review-focus','true');
  await expect(block).toHaveAttribute('data-checked','true');
  await page.setViewportSize({width:480,height:630});
  const side=page.locator('.structured-narrow-tabs');
  await side.getByRole('button',{name:'原件'}).click();
  await expect(paper(page)).toBeVisible();
  await side.getByRole('button',{name:'校订稿'}).click();
  await expect(block).toBeVisible();
  await expect(block).toContainText('候车室');
  await page.screenshot({path:info.outputPath('20-03.png')});
  await key(page,'下一待核').click();
  await expect(page.locator('[data-structured-block=three]')).toHaveAttribute('data-review-focus','true');
  await page.setViewportSize({width:1280,height:830});
  await expect(page.locator('[data-structured-block=three]')).toHaveAttribute('data-review-focus','true');
  await page.locator('.proof-draft-edge').getByRole('button',{name:/保存校订稿/}).click();
  await expect.poll(async()=> (await readLibrary(page)).imported[0].structured?.working).toBeNull();
  const result=(await readLibrary(page)).imported[0].structured!.saved!;
  expect(result.content.blocks[2]).toMatchObject({review:'reviewed',text:expect.stringContaining('候车室')});
  expect(result.sources).toEqual(initial.structured!.saved!.sources);
});


test('20-03 查看原页后回到校订稿能从原位置续写',async({page})=>{
  const doc=await seed(page,{story:true});
  const paragraph=page.locator('[data-structured-block="two"]');
  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' 校订');
  const expected=await paragraph.textContent();
  expect(expected).toMatch(/ 校订$/);
  const caret=async()=> (await readLibrary(page)).imported.find(d=>d.id===doc.id)!.structuredView?.selection?.anchor;
  await expect.poll(caret).toEqual({blockId:'two',offset:expected!.length});
  await page.setViewportSize({width:480,height:610});
  await key(page,'查看原页').click();
  await expect(paper(page)).toBeVisible();
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id===doc.id)!.structuredView?.narrowTab).toBe('original');
  expect(await caret()).toEqual({blockId:'two',offset:expected!.length});
  await page.reload();
  await expect(paper(page)).toBeVisible();
  await page.locator('.structured-narrow-tabs').getByRole('button',{name:'校订稿'}).click();
  await expect(paragraph).toBeVisible();
  await page.locator('.ProseMirror').focus();
  await page.keyboard.insertText(' 续写');
  await expect(paragraph).toHaveText(expected+' 续写');
});

for (const reversed of [false,true]) test(`20-03 校订稿重新聚焦立即恢复${reversed?'反向':'正向'}选区，点击他处重新定位`,async({page})=>{
  const doc=await seed(page,{story:true});
  const paragraph=page.locator('[data-structured-block="two"]');
  const editor=page.locator('.ProseMirror');
  const text=(await paragraph.textContent())!;
  await paragraph.click({position:{x:2,y:8}});
  await expect.poll(()=>paragraph.evaluate(el=>{
    const sel=getSelection();
    return sel&&el.contains(sel.anchorNode)?sel.anchorOffset:null;
  })).toBe(0);
  if(reversed){
    for(let i=0;i<3;i++)await page.keyboard.press('ArrowRight');
  }
  for(let i=0;i<3;i++)await page.keyboard.press(reversed?'Shift+ArrowLeft':'Shift+ArrowRight');
  const offsets=reversed?[3,0]:[0,3];
  await expect.poll(async()=>{
    const selection=(await readLibrary(page)).imported.find(d=>d.id===doc.id)!.structuredView?.selection;
    return selection && [selection.anchor.offset,selection.head.offset];
  }).toEqual(offsets);
  await page.reload();
  await expect(paragraph).toBeVisible();
  // Read the native selection synchronously, before delayed focus reconciliation.
  expect(await editor.evaluate(element=>{
    (element as HTMLElement).focus();
    const selected=getSelection()!;
    return [selected.anchorOffset,selected.focusOffset,selected.toString()];
  })).toEqual([...offsets,text.slice(0,3)]);
  await page.keyboard.insertText('替换');
  await expect(paragraph).toHaveText('替换'+text.slice(3));
  const other=page.locator('[data-structured-block="one"]');
  const previous=(await other.textContent())!;
  await editor.blur();
  await other.click({position:{x:2,y:8}});
  await page.keyboard.insertText('新');
  await expect(other).toHaveText('新'+previous);
  await expect(paragraph).toHaveText('替换'+text.slice(3));
});

test('20-02 20-07 校订稿保存事务中止后保留旧版和工作稿，明确重试只提交一次',async({page})=>{
  const initial=await seed(page,{story:true});
  const current=async()=>(await readLibrary(page)).imported.find(doc=>doc.id===initial.id)!;
  const block=page.locator('[data-structured-block=two]');
  await block.click();
  await expect(block).toHaveAttribute('data-review-focus','true');
  await page.keyboard.insertText('听录补记');
  await expect(block).toContainText('听录补记');
  await key(page,'标为已核').click();
  await expect.poll(async()=>(await current()).structured!.working!.content.blocks[2]).toMatchObject({
    review:'reviewed', text:expect.stringContaining('听录补记'),
  });
  const before=(await current()).structured!;
  await page.evaluate(id=>{
    // Only reject the transaction publishing this confirmed draft, never its retained working copy.
    const put=Reflect.get(IDBObjectStore.prototype,'put') as IDBObjectStore['put'];
    IDBObjectStore.prototype.put=function(...args) {
      const request=Reflect.apply(put,this,args) as IDBRequest<IDBValidKey>;
      if (this.name==='documents' && args[0]?.id===id && args[0]?.structured?.working===null) {
        IDBObjectStore.prototype.put=put;
        this.transaction.abort();
      }
      return request;
    };
  },initial.id);
  await page.locator('.proof-draft-edge').getByRole('button',{name:/保存校订稿/}).click();
  await key(page,'查看保存问题').click({timeout:2800});
  await expect(page.locator('.save-error-detail')).toContainText('工作稿已保留 · 尚未保存校订稿');
  expect((await current()).structured).toEqual(before);
  await expect(block).toContainText('听录补记');
  await expect(key(page,'重试保存')).toBeVisible({timeout:1200});
  await key(page,'重试保存').click();
  await expect.poll(async()=>(await current()).structured!.working).toBeNull();
  await page.reload();
  await expect(block).toContainText('听录补记');
  const reopened=await current();
  expect(reopened.structured!.saved).toEqual(before.working);
  expect(reopened.structured!.history?.map(entry=>entry.snapshot)).toEqual([before.saved]);
  expect(reopened.recognition).toEqual(initial.recognition);
});

test('20-07 另一窗口推进资料库版本后不把冲突当作可重试写入',async({page})=>{
  const initial=await seed(page,{story:true});
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  // Only the isolated test database participates. Advance the durable revision from a second connection.
  await page.evaluate(()=>new Promise<void>((resolve,reject)=>{
    const open=indexedDB.open('moonreader-library');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('metadata','readwrite');
      const metadata=tx.objectStore('metadata'), read=metadata.get('state');
      read.onsuccess=()=>metadata.put({...read.result,revision:read.result.revision+1},'state');
      tx.oncomplete=()=>{db.close();resolve();};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  }));
  await page.locator('.proof-draft-edge').getByRole('button',{name:/保存校订稿/}).click();
  await key(page,'查看保存问题').click({timeout:2800});
  await expect(page.locator('.save-error-detail')).toContainText('资料库已被其他 Malo 窗口更新');
  await expect(key(page,'重试保存')).toHaveCount(0);
  expect((await readLibrary(page)).imported[0].structured).toEqual(initial.structured);
});

test('19-04 19-06 旋转原页选区的识别预览只指向本页，取消后不创建任务',async({page})=>{
  const initial=await seed(page,{story:true});
  await front(page).click();
  await key(page,'下一页').click();
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','ready');
  await key(page,'框选区域').click();
  const side=page.locator('.malo-region-panel');
  await expect(side).toContainText('第 2 页');
  await key(page,'重置').click();
  await side.getByLabel('宽度 %').fill('20');
  await side.getByLabel('左侧 %').fill('80');
  await side.getByLabel('高度 %').fill('80');
  await expect(side.locator('blockquote')).toContainText('Second rotated page');
  await key(page,'本地识别').click();
  const dialog=page.getByRole('dialog',{name:'识别原件',exact:true});
  const field=dialog.getByLabel('识别页码');
  await expect(field).toHaveValue('2');
  await expect(field).toBeDisabled();
  // The visible 20% × 80% box maps onto 240 × 80 points on this rotated 300 × 400 PDF.
  const range=dialog.locator('.malo-recognition-range');
  await expect(range).toContainText('选定区域 · 本次识别 1 页');
  await expect(range).toContainText('宽 240 · 高 80');
  await dialog.getByLabel('识别前旋转').selectOption('180');
  await expect(range).toContainText('宽 240 · 高 80');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(side.locator('blockquote')).toContainText('Second rotated page');
  await key(page,'上一页').click();
  await key(page,'框选区域').click();
  await expect(key(page,'本地识别')).toBeDisabled();
  const stored=(await readLibrary(page)).imported[0];
  expect(stored.recognition).toEqual(initial.recognition);
  expect(stored.structured).toEqual(initial.structured);
});

test('19-05 临时图片在检查组件后原物返回，关闭不发送、不入库',async({page})=>{
  const forbidden:string[]=[];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:|localhost:)/,route=>{
    forbidden.push(route.request().url());
    return route.abort();
  });
  page.on('download',()=>forbidden.push('download'));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const before=await readLibrary(page);
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=120;canvas.height=90;
    canvas.getContext('2d')!.fillText('SAMPLE',5,40);
    return canvas.toDataURL().split(',')[1];
  });
  await key(page,'Malo').click();
  await page.getByRole('menuitem',{name:'识别图片',exact:true}).click();
  const quick=page.getByRole('dialog',{name:'识别图片',exact:true});
  await quick.getByLabel('选择图片',{exact:true}).setInputFiles({name:'临时图.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
  await expect(quick.locator('.original-page-image img')).toBeVisible();
  await quick.getByLabel('识别前旋转').selectOption('90');
  await quick.getByRole('button',{name:'检查本地组件'}).click();
  await key(page,'返回图片识别').click();
  await expect(quick.locator('.image-quick-name')).toHaveText('临时图.png');
  await expect(quick.getByLabel('识别前旋转')).toHaveValue('90');
  await expect(quick.getByRole('button',{name:'继续整理'})).toBeDisabled();
  await quick.getByRole('button',{name:'关闭',exact:true}).last().click();
  await expect(quick).toHaveCount(0);
  expect((await readLibrary(page)).imported).toEqual(before.imported);
  expect(forbidden).toEqual([]);
});

test('19-06 开始前核页数、语言、旋转，检查组件再回任务不运行 OCR',async({page},info)=>{
  const doc=await seed(page,{story:true,pageCount:130});
  await front(page).click();
  await key(page,'下一页').click();
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','ready');
  await expect(page.locator('.find-return')).toHaveCount(0);
  await key(page,'本地识别').click();
  const dialog=page.getByRole('dialog',{name:'识别原件',exact:true});
  const field=dialog.getByLabel('识别页码');
  await expect(field).toHaveValue('2');
  await expect(dialog).toContainText('整页 · 本次识别 1 页');
  await field.fill('1-129');
  await expect(dialog).toContainText('最多选择 128 页');
  await expect(key(page,'开始识别')).toBeDisabled();
  await field.fill('1,3-5,5');
  await expect(dialog).toContainText('本次识别 4 页');
  await dialog.getByLabel('OCR语言').selectOption('chi_sim');
  await dialog.getByLabel('识别前旋转').selectOption('90');
  await page.screenshot({path:info.outputPath('19-06.png')});
  await key(page,'检查本地组件').click();
  await expect(page.getByRole('dialog',{name:'文档增强'})).toContainText('文档增强');
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('1,3-5,5');
  await expect(dialog.getByLabel('OCR语言')).toHaveValue('chi_sim');
  await expect(dialog.getByLabel('识别前旋转')).toHaveValue('90');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect((await readLibrary(page)).imported[0].recognition).toEqual(doc.recognition);
});


test('20-02 校订差异只标出同版同页、位置完整且可逐字相对的待核文字',()=>{
  const source={sourceId:'station',byteLength:300,byteVersion:'1'.repeat(64)};
  const geometry:RecognitionPage['geometry']={width:500,height:650,rotation:0,origin:'bottom-left',unit:'pdf-pt'};
  const box=(x:number):SourceLocation=>({...source,pageIndex:1,geometry,polygon:[{x,y:5},{x:420,y:5},{x:420,y:47},{x,y:47}]});
  const rawText='清晨六点，钟声在空荡的候车室里回响。';
  const page:RecognitionPage={schema:1,id:'visible',materialId:'doc',source,pageIndex:1,geometry,
    engine:{id:'test',version:'1',modelVersion:'1'},optionsVersion:'1',state:'complete',method:'digital-text',rawText,
    blocks:[{id:'run',kind:'text',confidence:null,range:{start:0,length:rawText.length,unit:'utf16'},location:box(20)}],diagnostics:[]};
  const block:StructuredBlock={id:'check',kind:'paragraph',text:rawText.replace('候','侯'),review:'unreviewed',provenance:'recognition',sources:[box(10)]};
  expect(proofreadingDifferences(block,page)).toEqual([rawText.indexOf('候')]);
  for(const changed of [
    {...block,review:'reviewed' as const},{...block,text:rawText},{...block,text:block.text+'。'},
    {...block,sources:[box(30)]},{...block,sources:[box(10),box(12)]},
    {...block,sources:[{...box(10),pageIndex:2}]},
    {...block,sources:[{...box(10),byteVersion:'2'.repeat(64)}]},
    {...block,sources:[{...box(10),geometry:{...geometry,width:470}}]},
  ])expect(proofreadingDifferences(changed,page)).toEqual([]);
  expect(proofreadingDifferences(block,{...page,method:'ocr'})).toEqual([]);
  expect(block.text).toContain('侯车室');
});

