import {expect,test,type Page} from '@playwright/test';
import {resolve} from 'node:path';
import {readLibrary} from './support/storage';
import type {EvidenceQuestionRequest} from '../lib/selection-ai-question';
const endpoint='https://html-evidence.invalid/v1/chat/completions';
const quote='相同报价120元/月😀。';
const html='<!doctype html><html><head><meta charset="utf-8"><title>固定HTML原件</title></head><body><h1>固定HTML原件</h1><p>'+quote+'</p><p>'+quote+'</p><p>不应发送的HTML其余正文</p><script>window.htmlQuestionScriptExecuted=true</script></body></html>';
const moduleUrl=(file:string)=>'/@fs/'+resolve(file).replace(/\\/g,'/');
const panel=(page:Page)=>page.locator('.selection-ai-question-panel:visible');
const working='# 对照稿\n\n说明补充150元/月。\n\n保留的未选人工草稿。';
async function setup(page:Page, locked = false) {
  page.on('pageerror',error=>{throw error;});
  await page.addInitScript(working=>{if(!localStorage.getItem('luna-md-reader-v1'))localStorage.setItem('luna-md-reader-v1',JSON.stringify({
    imported:[{id:'other',name:'对照稿.md',content:'旧稿',draft:working,origin:'本地导入',addedAt:1}],activeId:'other'}));},working);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.getByRole('button',{name:'文件',exact:true}).click();const chooser=page.waitForEvent('filechooser');
  await page.getByRole('menuitem',{name:'读入HTML／DOCX／EPUB',exact:true}).click();await(await chooser).setFiles({name:'固定原件.html',mimeType:'text/html',buffer:Buffer.from(html)});
  await expect(page.locator('.html-reader-body h1')).toHaveText('固定HTML原件');
  if(locked) {
    await page.evaluate(async url=>{
      const {ReaderStorage}=await import(/* @vite-ignore */url) as typeof import('../lib/reader-storage');
      const storage=new ReaderStorage();
      try {
        const snapshot=await storage.load();
        await storage.save({...snapshot,imported:snapshot.imported.map(doc=>doc.formatSource?.kind==='html'?{...doc,locked:true}:doc)});
      } finally { storage.close(); }
    },moduleUrl('lib/reader-storage.ts'));
    await page.reload();await expect(page.locator('.html-reader-body h1')).toHaveText('固定HTML原件');
  }
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.evaluate(async({url,endpoint})=>{const {configureAiService}=await import(/* @vite-ignore */url) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'synthetic-model'},'synthetic-credential');},{url:moduleUrl('lib/ai-service.ts'),endpoint});
  return (await readLibrary(page)).imported.find(doc=>doc.formatSource?.kind==='html')!;
}
async function selectHtml(page:Page) {
  await page.locator('.html-reader-body p').nth(1).evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);const selection=getSelection()!;
    selection.removeAllRanges();selection.addRange(range);element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));});
  await expect(page.getByRole('button',{name:'问这段',exact:true})).toBeVisible();await page.getByRole('button',{name:'问这段',exact:true}).click();
  await expect(panel(page)).toBeVisible();
}
async function provider(page:Page) {
  const requests:EvidenceQuestionRequest[]=[];
  await page.route(endpoint,async route=>{const input=JSON.parse(route.request().postDataJSON().messages[1].content) as EvidenceQuestionRequest;requests.push(input);
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({statements:[{kind:'evidence',text:'按所选片段分别核对报价，未核对其余正文。',
      citations:input.evidence.fragments.map(fragment=>({fragmentId:fragment.id,quote:fragment.quote}))}],gaps:['仅覆盖明确选区。'],conflicts:[]})}}]}});
  });return requests;
}
async function send(page:Page) {
  await panel(page).getByLabel('问题',{exact:true}).fill('本次片段的报价是多少？');await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
  await expect(panel(page).getByLabel('资料问答结果')).toContainText('分别核对报价');
}
async function reopen(page:Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name:'返回资料问答',exact:true}).click();
}
async function openOther(page:Page) {
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.locator('.doc-open').filter({hasText:'对照稿.md'}).click();if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
}

test('locked production HTML asks only the second exact reflow selection, returns across documents and preserves original bytes through note retry/reopen',async({page})=>{
  const original=await setup(page,true),requests=await provider(page);
  expect(original.locked).toBe(true);await selectHtml(page);await send(page);expect(requests).toHaveLength(1);
  const evidence=requests[0].evidence,material=evidence.materials[0],fragment=evidence.fragments[0];
  expect(material.source?.byteVersion).toBe(original.formatSource!.source.byteVersion);expect(material.revision).toMatch(/^html-reflow-sha256:[a-f0-9]{64}$/u);
  expect(fragment.location).toEqual({unitId:'html-safe-reflow:html'});expect(fragment.quote).toBe(quote);expect(fragment.start).toBeGreaterThan(quote.length);
  expect(material.coverage.method).toBe('selection');expect(JSON.stringify(requests[0])).not.toMatch(/不应发送|htmlQuestionScriptExecuted|保留的未选/u);
  expect(await page.evaluate(()=>(window as unknown as {htmlQuestionScriptExecuted?:boolean}).htmlQuestionScriptExecuted)).toBeUndefined();
  await panel(page).getByRole('button',{name:'关闭 AI 结果',exact:true}).click();await openOther(page);await reopen(page);
  await page.setViewportSize({width:480,height:500});
  const citation=panel(page).locator('.ai-question-answer .ai-citation').first();await citation.getByRole('button',{name:/^回到引用位置 · /u}).click();
  await expect(page.locator('.html-reader-body h1')).toHaveText('固定HTML原件');await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe(quote);
  expect(await page.evaluate(()=>getSelection()?.anchorNode?.parentElement?.closest('p')===document.querySelectorAll('.html-reader-body p')[1])).toBe(true);
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole('button',{name:'返回资料问答',exact:true}).click();
  await expect(panel(page).getByLabel('资料问答结果')).toContainText('分别核对报价');expect(requests).toHaveLength(1);
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Preserve the native receiver using apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.name==='资料问答待核笔记.md'){
      IDBObjectStore.prototype.put=put;this.transaction.abort();}return request;};
  });
  await panel(page).getByRole('button',{name:'保存为待核笔记',exact:true}).click();await expect(panel(page)).toContainText('保存未完成，结果仍保留');
  await page.setViewportSize({width:480,height:500});await expect(panel(page).getByText('保存未完成，结果仍保留。',{exact:true})).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath('html-question-failure-480.png')});
  expect((await readLibrary(page)).imported).toHaveLength(2);await panel(page).getByRole('button',{name:'保存为待核笔记',exact:true}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  const stored=await readLibrary(page),note=stored.imported.find(doc=>doc.name==='资料问答待核笔记.md')!,source=stored.imported.find(doc=>doc.id===original.id)!;
  expect(note.content).toContain(quote);expect(note.content).toContain(original.formatSource!.source.byteVersion);expect(note.content).toContain('html-safe-reflow:html');
  expect(source.formatSource!.source).toEqual(original.formatSource!.source);expect(source.content).toBe(original.content);expect(source.locked).toBe(true);
  expect(stored.imported.find(doc=>doc.id==='other')!.draft).toBe(working);
  const bytes=await page.evaluate(async({url,id,resourceId})=>{const {ReaderStorage}=await import(/* @vite-ignore */url) as typeof import('../lib/reader-storage');
    const storage=new ReaderStorage();try{const snapshot=await storage.load(),doc=snapshot.imported.find(item=>item.id===id)!;
      const resources=await storage.resourcesFor({imported:[doc]});return await resources.find(item=>item.id===resourceId)!.bytes.text();}finally{storage.close();}
  },{url:moduleUrl('lib/reader-storage.ts'),id:original.id,resourceId:original.formatSource!.source.resourceId});expect(bytes).toBe(html);
  await page.reload();expect((await readLibrary(page)).imported.find(doc=>doc.id===note.id)!.content).toBe(note.content);expect(requests).toHaveLength(1);
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.locator('.doc-open').filter({hasText:note.name}).click();
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.getByRole('link',{name:'回到引用位置',exact:true}).click();
  await expect(page.locator('.html-reader-body h1')).toHaveText('固定HTML原件');
  await expect.poll(()=>page.evaluate(()=>getSelection()?.anchorNode?.parentElement?.closest('p')===document.querySelectorAll('.html-reader-body p')[1])).toBe(true);
  await page.getByRole('button',{name:'返回跳转前阅读处',exact:true}).click();
  await expect(page.locator('.markdown-body:visible')).toContainText('分别核对报价');expect(requests).toHaveLength(1);
});

test('production HTML joins an explicitly selected manuscript then retains results and disables new actions after its source is removed',async({page})=>{
  const original=await setup(page),requests=await provider(page);await selectHtml(page);
  await panel(page).getByLabel('问题',{exact:true}).fill('比较两篇明确片段');await panel(page).getByRole('button',{name:'添加片段',exact:true}).click();await openOther(page);
  await page.locator('.markdown-body:visible p').first().evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);const selection=getSelection()!;
    selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));});
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();await page.locator('.ai-workspace-panel').getByRole('button',{name:'问这段',exact:true}).click();await expect(panel(page)).toContainText('发送范围 · 2 份资料');await send(page);expect(requests).toHaveLength(1);
  expect(requests[0].evidence.materials.map(item=>item.documentId)).toEqual([original.id,'other']);expect(requests[0].evidence.fragments.map(item=>item.quote)).toEqual([quote,'说明补充150元/月。']);
  expect(JSON.stringify(requests[0])).not.toMatch(/不应发送|保留的未选/u);
  await panel(page).getByRole('button',{name:'保存为待核笔记',exact:true}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  const note=(await readLibrary(page)).imported.find(doc=>doc.name==='资料问答待核笔记.md')!;
  await panel(page).getByRole('button',{name:'关闭 AI 结果',exact:true}).click();if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.locator(`[data-row-key="d:${original.id}"]`).click({button:'right'});await page.getByRole('menuitem',{name:'从资料库移除',exact:true}).click();
  await page.getByRole('dialog',{name:'确认移除',exact:true}).getByRole('button',{name:'确认移除',exact:true}).click();
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();await reopen(page);
  await expect(panel(page).getByLabel('资料问答结果')).toContainText('分别核对报价');await expect(panel(page).getByRole('button',{name:'保存为待核笔记',exact:true})).toBeDisabled();
  await expect(panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true})).toHaveCount(0);const citation=panel(page).locator('.ai-question-answer .ai-citation').first();
  await citation.locator('summary').click();await expect(citation.getByRole('button',{name:/^回到引用位置 · /u})).toBeDisabled();expect(requests).toHaveLength(1);
  const stored=await readLibrary(page);expect(stored.imported.some(doc=>doc.id===original.id)).toBe(false);expect(stored.imported.find(doc=>doc.id==='other')!.draft).toBe(working);
  expect(stored.imported.find(doc=>doc.id===note.id)!.content).toBe(note.content);
});
