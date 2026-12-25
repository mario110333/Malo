import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';
const endpoint='https://evidence.invalid/v1/chat/completions';
const quote='合同编号 A-001，费用为120元/月，日期2026-11-13。';
const source=`# 合同\r\n\r\n${quote}\r\n\r\n${quote}\r\n`;
const panel=(page:Page)=>page.locator('.selection-ai-question-panel');
const data=(page:Page)=>page.locator('.selection-ai-data-panel:visible');
const moduleUrl=(file:string)=>'/@fs/'+resolve(file).replace(/\\/g,'/');
async function seed(page:Page, configured = true) {
  page.on('pageerror',error=>{throw error;});
  await page.addInitScript(({source})=>{if(!localStorage.getItem('luna-md-reader-v1'))localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'contract',name:'合同.md',content:source,origin:'本地导入',addedAt:1,tags:['原标签'],filePath:'D:/original/合同.md',fileVersion:'disk-v1'},
    {id:'other',name:'另一份.md',content:'# Other',draft:'独立人工稿',origin:'本地导入',addedAt:2},
  ],activeId:'contract'}));},{source});
  await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  if(configured)await page.evaluate(async ({url,endpoint})=>{const {configureAiService}=await import(/* @vite-ignore */url) as typeof import('../lib/ai-service');await configureAiService({endpoint,model:'synthetic-model'},'synthetic-credential');},{url:moduleUrl('lib/ai-service.ts'),endpoint});
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
}
async function prepare(page:Page) {
  await page.locator('.markdown-body:visible p').last().evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));});
  const trigger=page.getByRole('button',{name:'选区 AI',exact:true}),anchorId=await trigger.getAttribute('id');
  await trigger.click();await page.locator('.ai-workspace-panel').getByRole('button',{name:'问这段',exact:true}).click();await expect(panel(page)).toBeVisible();
  await expect(page.locator('.selection-bubble:visible')).toHaveCount(0);
  expect(await page.evaluate(id=>{const anchor=id&&document.getElementById(id);return !!anchor&&anchor.getBoundingClientRect().width>0;},anchorId)).toBe(true);
}
test('first-time evidence setup keeps the originating task, question and scope until an explicit send',async({page})=>{
  await seed(page,false);
  const submitted:string[]=[];
  await page.route(endpoint,async route=>{
    const input=JSON.parse(route.request().postDataJSON().messages[1].content);
    submitted.push(input.question);
    expect(input.evidence.fragments.map((f:{quote:string})=>f.quote)).toEqual([quote]);
    const citations=[{fragmentId:'e1',quote}];
    const response=input.question==='提取合同月费'
      ? {fields:[{id:'fee',label:'月费',candidates:[{value:'120',unit:'元/月',citations}]}],tables:[]}
      : {statements:[{text:'每月120元。',kind:'evidence',citations}],gaps:[],conflicts:[]};
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]}});
  });
  await prepare(page);
  const missing='配置后即可使用，当前内容尚未发送。';
  const task=panel(page), settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  const q=task.getByLabel('问题',{exact:true});
  await q.fill('合同月费是多少？');
  await expect(task.getByRole('button',{name:'配置 AI 服务',exact:true})).toHaveCount(1);
  await expect(task.getByRole('button',{name:'发送所示片段与问题',exact:true})).toHaveCount(0);
  await expect(task.getByText(missing,{exact:true})).toBeVisible();
  await expect(task.locator('h2 .ai-mark')).toHaveAttribute('aria-hidden','true');
  await page.setViewportSize({width:480,height:640});
  await expect(task.getByRole('button',{name:'配置 AI 服务',exact:true})).toBeInViewport({ratio:1});
  await page.screenshot({path:resolve('output/2026-12-01-ai-interaction/question-unconfigured.png')});
  await task.getByRole('button',{name:'配置 AI 服务',exact:true}).click();
  await expect(settings).toBeVisible();await settings.getByRole('button',{name:'取消',exact:true}).last().click();
  await expect(q).toHaveValue('合同月费是多少？');await expect(task.getByText(missing,{exact:true})).toBeVisible();
  await task.getByRole('button',{name:'整理资料信息',exact:true}).click();
  const active=data(page);
  const meta=active.getByLabel('元数据建议要求',{exact:true});
  await meta.fill('仅建议资料标题');
  await active.getByRole('button',{name:'配置 AI 服务',exact:true}).click();
  await expect(settings).toBeVisible();await page.keyboard.press('Escape');
  await expect(meta).toHaveValue('仅建议资料标题');
  await expect(active.getByRole('button',{name:'获取元数据建议',exact:true})).toHaveCount(0);
  await active.getByRole('button',{name:'返回资料问答',exact:true}).click();
  await task.getByRole('button',{name:'提取字段与表格',exact:true}).click();
  const extraction=active.getByLabel('提取哪些字段或表格',{exact:true});
  await extraction.fill('提取合同月费');
  const scope=active.locator('.ai-evidence-scope');
  await scope.locator('summary').first().click();await expect(scope.locator('blockquote')).toHaveText(quote);
  await expect(active.locator('h2 .ai-mark')).toHaveCount(1);
  await expect(active.getByText(missing,{exact:true})).toBeVisible();
  await active.getByRole('button',{name:'配置 AI 服务',exact:true}).click();
  await settings.getByRole('button',{name:/^服务提供方 ·/}).click();
  await settings.getByRole('button',{name:'自定义兼容服务',exact:true}).click();
  await settings.getByLabel('AI 服务地址',{exact:true}).fill(endpoint);
  await settings.getByLabel('AI 模型',{exact:true}).fill('synthetic-model');
  await settings.getByLabel('AI API 凭据',{exact:true}).fill('test-key');
  await settings.getByRole('button',{name:'保存并返回',exact:true}).click();
  await expect(settings).not.toBeVisible();await expect(extraction).toHaveValue('提取合同月费');
  await expect(scope.locator('blockquote')).toBeVisible();
  await expect(active.getByText(missing,{exact:true})).toHaveCount(0);
  await expect(active.getByRole('button',{name:'配置 AI 服务',exact:true})).toHaveCount(0);
  const send=active.getByRole('button',{name:'发送片段并提取',exact:true});
  await expect(send).toBeEnabled();expect(submitted).toHaveLength(0);await send.click();
  await expect(active.getByRole('heading',{name:'月费',exact:true})).toBeVisible();
  await active.getByRole('button',{name:'返回资料问答',exact:true}).click();
  await expect(q).toHaveValue('合同月费是多少？');await expect(task.getByText(missing,{exact:true})).toHaveCount(0);
  await task.getByRole('button',{name:'发送所示片段与问题',exact:true}).click();await expect(task.getByLabel('资料问答结果')).toContainText('每月120元。');
  expect(submitted).toEqual(['提取合同月费','合同月费是多少？']);
});
test('a failed local configuration read offers inspection and never enables an evidence request',async({page})=>{
  await seed(page,false);
  await page.evaluate(()=>{
    const log:string[]=[];
    const bridge={addEventListener(){},removeEventListener(){},postMessage(packet:string){
      if(packet.startsWith('ai:')){log.push(JSON.parse(packet.slice(3)).operation);throw new Error('synthetic-status-failure');}
    }};
    const host=(window as Window&{chrome?:object}).chrome;
    if(!host)throw new Error('missing-test-browser-host');
    Object.defineProperty(host,'webview',{configurable:true,value:bridge});
    Object.assign(window,{localStatusOperations:log});
  });
  await prepare(page);
  await expect(panel(page).getByText('无法读取 AI 配置',{exact:true})).toBeVisible();
  await expect(panel(page).getByRole('button',{name:'检查 AI 配置',exact:true})).toBeEnabled();
  await expect(panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true})).toHaveCount(0);
  await panel(page).getByRole('button',{name:'提取字段与表格',exact:true}).click();
  await expect(data(page).getByText('无法读取 AI 配置',{exact:true})).toBeVisible();
  await expect(data(page).getByRole('button',{name:'检查 AI 配置',exact:true})).toHaveCount(1);
  const operations=await page.evaluate(()=>(window as Window&{localStatusOperations?:string[]}).localStatusOperations);
  expect(operations?.length).toBeGreaterThanOrEqual(2);
  expect(operations?.every(operation=>operation==='status')).toBe(true);
});
async function answer(page:Page) {
  const requests:unknown[]=[];
  await page.route(endpoint,async route=>{const body=route.request().postDataJSON(),input=JSON.parse(body.messages[1].content);requests.push(input);
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({statements:[{text:'本次合同费用120元/月，仍需人工核对。',kind:'evidence',citations:[{fragmentId:'e1',quote}]}],gaps:['未覆盖其他条款。'],conflicts:[]})}}]}});
  });
  await panel(page).getByLabel('问题',{exact:true}).fill('每月费用是多少？');await panel(page).getByRole('button',{name:'发送所示片段与问题'}).click();
  await expect(panel(page).getByLabel('资料问答结果')).toContainText('120元/月');return requests;
}
async function reopenQuestion(page:Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name:'返回资料问答',exact:true}).click();await expect(panel(page)).toBeVisible();
}
async function abortNextNote(page:Page) {
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.name==='资料问答待核笔记.md'){IDBObjectStore.prototype.put=put;this.transaction.abort();}return request;};
  });
}

test('the question hides the selection tools without losing the trigger and Escape returns to reading',async({page})=>{
  await seed(page);await prepare(page);
  await panel(page).getByLabel('问题',{exact:true}).focus();await page.keyboard.press('Escape');
  await expect(panel(page)).not.toBeVisible();
  await expect(page.locator('main')).not.toHaveAttribute('data-question-foreground','');
  expect(await panel(page).evaluate(el=>el.contains(document.activeElement))).toBe(false);
  const paragraph=page.locator('.markdown-body:visible p').last();
  await expect(paragraph).toHaveText(quote);
  await paragraph.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);getSelection()!.removeAllRanges();getSelection()!.addRange(r);document.dispatchEvent(new Event('selectionchange'));});
  await expect(page.getByRole('button',{name:'选区 AI',exact:true})).toBeVisible();
});

test('actual reading selection asks only its fixed fragment, locates the second duplicate and saves a durable cited note after failed-write retry',async({page})=>{
  await seed(page);await prepare(page);const requests=await answer(page);
  expect(requests).toHaveLength(1);const request=requests[0] as {evidence:{materials:{revision:string;coverage:{method:string;omitted:string[]}}[];fragments:{start:number;quote:string}[]}};
  expect(request.evidence.materials[0].revision).toMatch(/^sha256:[a-f0-9]{64}$/);expect(request.evidence.materials[0].coverage.method).toBe('selection');expect(request.evidence.materials[0].coverage.omitted).toHaveLength(1);
  expect(request.evidence.fragments).toHaveLength(1);expect(request.evidence.fragments[0].quote).toBe(quote);expect(request.evidence.fragments[0].start).toBeGreaterThan(quote.length);
  await panel(page).getByRole('button',{name:'回到引用位置'}).click();
  await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe(quote);
  expect(await page.evaluate(()=>getSelection()?.anchorNode?.parentElement?.closest('p')===document.querySelector('.markdown-body p:last-of-type'))).toBe(true);
  await abortNextNote(page);await panel(page).getByRole('button',{name:'保存为待核笔记'}).click();await expect(panel(page)).toContainText('保存未完成，结果仍保留');
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await panel(page).getByRole('button',{name:'保存为待核笔记'}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  const stored=await readLibrary(page),note=stored.imported.find(doc=>doc.name==='资料问答待核笔记.md')!;
  expect(note.content).toContain(quote);expect(note.content).toContain(request.evidence.materials[0].revision);expect(note.content).toContain('AI结果，待核');expect(note.filePath).toBeUndefined();
  expect(stored.imported.find(doc=>doc.id==='contract')!.content).toBe(source);expect(stored.imported.find(doc=>doc.id==='other')!.draft).toBe('独立人工稿');expect(stored.activeId).toBe('contract');
  await panel(page).getByRole('button',{name:'关闭 AI 结果'}).click();await reopenQuestion(page);await expect(panel(page).getByLabel('资料问答结果')).toContainText('120元/月');expect(requests).toHaveLength(1);
  await panel(page).getByRole('button',{name:'关闭 AI 结果'}).click();await clickAction(page,'源码编辑');await page.locator('.cm-content').click();await page.keyboard.press('Control+End');await page.keyboard.insertText('Late human source change');
  await page.getByRole('button',{name:'返回正文',exact:true}).click();await reopenQuestion(page);await expect(panel(page).getByRole('button',{name:'保存为待核笔记'})).toBeDisabled();
  await page.reload();const reopened=await readLibrary(page);expect(reopened.imported.find(doc=>doc.id===note.id)!.content).toBe(note.content);expect(reopened.imported.find(doc=>doc.id==='contract')!.draft).toContain('Late human source change');
});

test('a late bookmark on another material aborts the whole captured note transaction and retains the unrelated change before explicit retry',async({page})=>{
  await seed(page);await prepare(page);await answer(page);await panel(page).getByRole('button',{name:'关闭 AI 结果'}).click();
  await page.locator('#library-trigger').click();await page.locator('.doc-open').filter({hasText:'另一份.md'}).click();
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.locator('#document-aux-bookmarks').click();await expect(page.getByRole('button',{name:'添加书签',exact:true})).toBeVisible();await reopenQuestion(page);
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.name==='资料问答待核笔记.md'){
      IDBObjectStore.prototype.put=put;const button=Array.from(document.querySelectorAll<HTMLButtonElement>('.context-panel button')).find(item=>item.textContent==='添加书签');
      if(!button)throw new Error('missing-real-bookmark-action');button.click();Object.assign(window,{lateLibraryBookmark:true});
    }return request;};
  });
  await panel(page).getByRole('button',{name:'保存为待核笔记'}).click();await expect(panel(page)).toContainText('保存未完成，结果仍保留');
  expect(await page.evaluate(()=>(window as unknown as {lateLibraryBookmark:boolean}).lateLibraryBookmark)).toBe(true);
  await expect.poll(async()=>(await readLibrary(page)).marks?.some(mark=>mark.documentId==='other')).toBe(true);
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await panel(page).getByRole('button',{name:'保存为待核笔记'}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  await page.reload();const stored=await readLibrary(page);expect(stored.marks?.some(mark=>mark.documentId==='other')).toBe(true);expect(stored.imported.find(doc=>doc.id==='other')!.draft).toBe('独立人工稿');expect(stored.imported).toHaveLength(3);
});

test('same actual panel saves only reviewed extraction and applies explicitly selected metadata after durable failure recovery',async({page})=>{
  await seed(page);await prepare(page);
  await page.route(endpoint,route=>{const body=route.request().postDataJSON(),citations=[{fragmentId:'e1',quote}];
    const response=body.messages[0].content.includes('资料元数据建议助手')?{proposals:[{id:'title',field:'displayName',value:'服务合同',citations},{id:'tags',field:'tags',value:['合同'],citations},{id:'date',field:'date',value:'2026-11-13',citations}]}:
      {fields:[{id:'cost',label:'月费用',candidates:[{value:'120',unit:'元/月',citations}]}],tables:[]};
    return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]}});
  });
  await panel(page).getByRole('button',{name:'提取字段与表格'}).click();await data(page).getByLabel('提取哪些字段或表格').fill('提取月费用');await data(page).getByRole('button',{name:'发送片段并提取'}).click();
  await expect(data(page).getByRole('button',{name:'保存已核对笔记'})).toBeDisabled();await data(page).getByRole('radio').check();await data(page).getByRole('button',{name:'保存已核对笔记'}).click();await expect(data(page)).toContainText('已保存核对笔记');
  expect((await readLibrary(page)).imported.find(doc=>doc.name==='字段提取核对笔记.md')!.content).toContain('120 元/月');
  await data(page).getByRole('button',{name:'返回资料问答',exact:true}).click();await panel(page).getByRole('button',{name:'整理资料信息'}).click();await data(page).getByRole('button',{name:'获取元数据建议'}).click();
  const title=data(page).locator('.ai-data-card').filter({has:page.getByRole('heading',{name:'资料显示名',exact:true})});await title.getByRole('checkbox').check();
  await data(page).locator('.ai-data-card').filter({has:page.getByRole('heading',{name:'日期建议'})}).getByRole('checkbox').check();
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.id==='contract'&&args[0]?.displayName==='服务合同'){IDBObjectStore.prototype.put=put;this.transaction.abort();}return request;};
  });
  await data(page).getByRole('button',{name:'采纳所选库字段'}).click();await expect(data(page)).toContainText('采纳未完成，原值与建议仍保留');
  const unchanged=(await readLibrary(page)).imported.find(doc=>doc.id==='contract')!;
  expect(unchanged.displayName).toBeUndefined();expect(unchanged.documentDate).toBeUndefined();
  await data(page).getByRole('button',{name:'采纳所选库字段'}).click();await expect(data(page)).toContainText('已采纳所选库字段');
  await page.reload();const saved=(await readLibrary(page)).imported.find(doc=>doc.id==='contract')!;expect(saved.displayName).toBe('服务合同');expect(saved.tags).toEqual(['原标签']);expect(saved.name).toBe('合同.md');expect(saved.filePath).toBe('D:/original/合同.md');expect(saved.content).toBe(source);
  expect(saved.documentDate).toBe('2026-11-13');expect(saved.addedAt).toBe(1);
});
