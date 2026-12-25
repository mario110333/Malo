import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
import { seedOriginalReading } from './support/original-reading-fixture';
import { clickAction } from './support/actions';
import type { EvidenceQuestionRequest } from '../lib/selection-ai-question';
const endpoint='https://evidence-collection.invalid/v1/chat/completions';
const moduleUrl=(file:string)=>'/@fs/'+resolve(file).replace(/\\/g,'/');
const panel=(page:Page)=>page.locator('.selection-ai-question-panel:visible');
const add=(page:Page)=>panel(page).getByRole('button',{name:'添加片段',exact:true});
async function configure(page:Page) {
  page.on('pageerror',error=>{throw error;});
  await page.evaluate(async({url,endpoint})=>{const {configureAiService}=await import(/* @vite-ignore */url) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'synthetic-model'},'synthetic-credential');},{url:moduleUrl('lib/ai-service.ts'),endpoint});
}
async function select(page:Page,original=false,index=0) {
  const target=original?page.locator('.original-pdf-text-layer [data-original-text-run]').first():page.locator('.markdown-body:visible p').nth(index);
  await expect(target).toBeVisible();await target.evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);
    const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));});
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();
  await page.locator('.selection-ai-panel').getByRole('button',{name:original?'按所选原文问答':'问这段',exact:true}).click();
}
async function openDocument(page:Page,name:string) {
  if(!await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.locator('.doc-open').filter({hasText:name}).click();
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
}
async function reopen(page:Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name:'返回资料问答',exact:true}).click();
}
async function provider(page:Page) {
  const requests:EvidenceQuestionRequest[]=[];
  await page.route(endpoint,async route=>{
    const input=JSON.parse(route.request().postDataJSON().messages[1].content) as EvidenceQuestionRequest;requests.push(input);
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({statements:[{text:'两份资料内容需按来源分别核对。',kind:'evidence',
      citations:input.evidence.fragments.map(fragment=>({fragmentId:fragment.id,quote:fragment.quote}))}],gaps:['未检查各篇其他内容。'],
      conflicts:input.evidence.fragments.length>1?[{explanation:'两份片段有差异，保留全部来源。',fragmentIds:input.evidence.fragments.map(fragment=>fragment.id)}]:[]})}}]}});
  });return requests;
}

test('removing one of two selected documents keeps the question and sends only the remaining excerpt',async({page})=>{
  const question='请核对保留片段的费用。';
  await page.addInitScript(()=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'first',name:'合同.md',content:'# 合同\n\n本月120元。',origin:'本地导入',addedAt:1},
    {id:'second',name:'附录.md',content:'# 附录\n\n另一个额度150元。',origin:'本地导入',addedAt:2},
  ],activeId:'first'})));
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);const requests=await provider(page);
  await select(page);await panel(page).getByLabel('问题',{exact:true}).fill(question);
  const general=panel(page).getByRole('checkbox',{name:/一般知识/u});await general.check();
  await add(page).click();await openDocument(page,'附录.md');await select(page);
  const scope=panel(page).locator('.ai-evidence-scope');
  await scope.locator('summary').first().click();
  await expect(scope.getByRole('button',{name:'移出本次范围'})).toHaveCount(2);
  await scope.locator('section').filter({hasText:'另一个额度150元。'}).getByRole('button',{name:'移出本次范围'}).click();
  await expect(scope.locator('summary').first()).toHaveText('发送范围 · 1 份资料');
  await expect(panel(page).getByLabel('问题',{exact:true})).toHaveValue(question);
  await expect(general).toBeChecked();expect(requests).toHaveLength(0);
  await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
  await expect(panel(page).getByLabel('资料问答结果')).toBeVisible();
  expect(requests[0].evidence.materials.map(material=>material.documentId)).toEqual(['first']);
  expect(requests[0].evidence.fragments.map(fragment=>fragment.quote)).toEqual(['本月120元。']);
  expect(requests[0].question).toBe(question);expect(requests[0].allowGeneralKnowledge).toBe(true);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='second')!.content).toContain('另一个额度150元。');
});

test('same manuscript accepts separate ranges, names both sources of conflict and returns to the exact second selection',async({page})=>{
  const content='# 月费\n\n首份合同120元。\n\n两段之间不发送。\n\n更新后150元。';
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'first',name:'月费.md',content,origin:'本地导入',addedAt:1}
  ],activeId:'first'})),content);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);const requests=await provider(page);await select(page);
  await panel(page).getByLabel('问题',{exact:true}).fill('费用有何差异？');
  await add(page).click(); await select(page,false,2);
  const scope=panel(page).locator('.ai-evidence-scope');
  await expect(scope.locator('blockquote')).toHaveCount(2);
  await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
  const conflict=panel(page).locator('.ai-conflict');
  await expect(conflict.locator('.ai-citation')).toHaveCount(2);
  await conflict.getByRole('button',{name:/片段 e2/u}).click();
  await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('更新后150元。');
  expect(requests).toHaveLength(1);expect(requests[0].evidence.materials).toHaveLength(1);
  expect(JSON.stringify(requests[0])).not.toContain('两段之间不发送');
});

test('ambiguous repeated quotes show their context and never jump to a guessed position',async({page})=>{
  const content='# 对照\n\n去年未批准1200元。今年已批准1200元。';
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'first',name:'对照.md',content,origin:'本地导入',addedAt:1}
  ],activeId:'first'})),content);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);
  await page.route(endpoint,route=>route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    statements:[{kind:'evidence',text:'去年批准1200元。',citations:[{fragmentId:'e1',quote:'批准1200元。'}]}],gaps:[],conflicts:[]
  })}}]}}));
  await select(page);
  await panel(page).getByLabel('问题',{exact:true}).fill('去年有批准吗？');
  await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
  const item=panel(page).locator('.ai-statement');
  await expect(item).toContainText('片段内有多处相同原句');
  await expect(item.locator('.ai-cited-text')).toHaveText('去年未批准1200元。今年已批准1200元。');
  await expect(item.getByRole('button',{name:/回到引用位置/u})).toBeDisabled();
  await expect(item).toContainText('否定或限定条件');
  await panel(page).getByRole('button',{name:'保存为待核笔记'}).click();
  await expect(panel(page)).toContainText('已保存为待核笔记');
  const saved=(await readLibrary(page)).imported.find(doc=>doc.name==='资料问答待核笔记.md')!.content;
  expect(saved).toContain('片段内有多处相同原句');expect(saved).not.toContain('#malo-evidence/');
});

test('switching comparison sides after a failed retry keeps the original extraction and never sends the other side',async({page})=>{
  const content='# 报价\n\n编号001，报价120元。';
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'first',name:'其他.md',content:'不得发送此篇。',origin:'本地导入',addedAt:1},
    {id:'second',name:'报价.md',content,origin:'本地导入',addedAt:2},
  ],activeId:'second'})),content);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);
  const requests:unknown[]=[];
  await page.route(endpoint,route=>{
    const input=JSON.parse(route.request().postDataJSON().messages[1].content);requests.push(input);
    const citations=[{fragmentId:'e1',quote:'编号001，报价120元。'}];
    const answer=input.question==='提取原报价'?{fields:[
      {id:'code',label:'编号',candidates:[{value:'001',unit:null,citations}]},
      {id:'amount',label:'金额',candidates:[{value:'120',unit:'元',citations}]}
    ],tables:[]}:{fields:[],tables:[{rows:[]}]};
    return route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}});
  });
  await select(page);await panel(page).getByRole('button',{name:'提取字段与表格'}).click();
  const data=page.locator('.selection-ai-data-panel:visible'), input=data.getByLabel('提取哪些字段或表格');
  await input.fill('提取原报价');await data.getByRole('button',{name:'发送片段并提取'}).click();
  await data.getByRole('radio').first().check();await data.getByRole('radio').last().check();
  await input.fill('无效回复');await data.getByRole('button',{name:'发送片段并提取'}).click();
  await expect(data.getByRole('button',{name:'返回上次结果'})).toBeVisible();
  await data.getByRole('button',{name:'关闭 AI 结果'}).click();
  await clickAction(page,'双文档对照');
  for(const side of ['right','left'])await page.locator('[data-side='+side+'] .compare-scroll').click({position:{x:5,y:5}});
  await reopen(page);
  await data.getByRole('button',{name:'返回上次结果'}).click();
  await expect(input).toHaveValue('提取原报价');
  await expect(data.getByRole('radio',{checked:true})).toHaveCount(2);
  await expect(data).not.toContainText('不得发送此篇');
  expect(requests).toHaveLength(2);expect(JSON.stringify(requests)).not.toContain('不得发送此篇');
});

test('production explicitly adds two manuscript selections, keeps question/cancelled scope, locates each exact source and persists a cited note',async({page})=>{
  const first='# 合同\n\n编号001，价格120元/月。\n\n首篇未选正文。',draft='# 补充协议\n\n编号001，价格150元/月。\n\n未选人工稿段落。';
  await page.addInitScript(({first,draft})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'first',name:'合同.md',content:first,origin:'本地导入',addedAt:1},
    {id:'second',name:'补充协议.md',content:'旧正文',draft,origin:'本地导入',addedAt:2},
    {id:'private',name:'未选资料.md',content:'不可发送的第三份资料',origin:'本地导入',addedAt:3},
  ],activeId:'first'})),{first,draft});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);const requests=await provider(page);await select(page);await panel(page).getByLabel('问题',{exact:true}).fill('两份资料的费用有何差异？');
  await add(page).click();await expect(panel(page)).toHaveCount(0);await reopen(page);
  await expect(panel(page)).toContainText('请选择新的片段');await expect(panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true})).toBeDisabled();
  await panel(page).getByRole('button',{name:'取消添加资料',exact:true}).click();await expect(panel(page).getByLabel('问题',{exact:true})).toHaveValue('两份资料的费用有何差异？');
  await expect(panel(page)).toContainText('发送范围 · 1 份资料');expect(requests).toHaveLength(0);
  await add(page).click();await select(page);await expect(page.getByText('该片段与已选范围重叠，请选择其他位置。',{exact:true})).toBeVisible();
  await reopen(page);await expect(panel(page)).toContainText('发送范围 · 1 份资料');await panel(page).getByRole('button',{name:'取消添加资料',exact:true}).click();
  await add(page).click();await openDocument(page,'补充协议.md');await select(page);
  await expect(panel(page)).toContainText('发送范围 · 2 份资料');await expect(panel(page).getByLabel('问题',{exact:true})).toHaveValue('两份资料的费用有何差异？');
  await expect(panel(page).getByRole('button',{name:'整理资料信息',exact:true})).toHaveCount(0);expect(requests).toHaveLength(0);
  await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();await expect(panel(page).getByLabel('资料问答结果')).toContainText('保留全部来源');
  expect(requests).toHaveLength(1);const evidence=requests[0].evidence;
  expect(evidence.materials.map(item=>item.documentId)).toEqual(['first','second']);expect(evidence.fragments.map(item=>item.quote)).toEqual(['编号001，价格120元/月。','编号001，价格150元/月。']);
  expect(JSON.stringify(requests[0])).not.toMatch(/首篇未选|未选人工稿|不可发送/u);expect(requests[0].allowGeneralKnowledge).toBe(false);
  const citations=panel(page).locator('.ai-statement .ai-citation');
  await expect(panel(page).locator('.ai-conflict .ai-citation')).toHaveCount(2);
  await expect(citations).toHaveCount(2);await expect(citations.locator('details[open]')).toHaveCount(0);
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-question-foreground','');
  await expect(page.locator('.selection-bubble:visible')).toHaveCount(0);
  await page.screenshot({path:resolve(process.env.MALO_AI_UI_EVIDENCE_DIR ?? 'output/2026-12-01-ai-interaction','real-two-document-citations.png')});
  for(let index=0;index<2;index++){
    await citations.nth(index).getByRole('button',{name:/^回到引用位置 · /u}).click();
    await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe(evidence.fragments[index].quote);
  }
  await panel(page).getByRole('button',{name:'保存为待核笔记',exact:true}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  const stored=await readLibrary(page),note=stored.imported.find(doc=>doc.name==='资料问答待核笔记.md')!;
  for(const material of evidence.materials)expect(note.content).toContain(material.revision);
  for(const fragment of evidence.fragments)expect(note.content).toContain(fragment.quote);
  expect(stored.imported.find(doc=>doc.id==='first')!.content).toBe(first);expect(stored.imported.find(doc=>doc.id==='second')!.draft).toBe(draft);
  await panel(page).getByRole('button',{name:'关闭 AI 结果',exact:true}).click();await openDocument(page,'合同.md');await clickAction(page,'源码编辑');
  await page.locator('.cm-content').click();await page.keyboard.press('Control+End');await page.keyboard.insertText('后来修改原文');
  await page.getByRole('button',{name:'返回正文',exact:true}).click();await reopen(page);await expect(panel(page).getByRole('button',{name:'保存为待核笔记',exact:true})).toBeDisabled();
  expect(requests).toHaveLength(1);await page.reload();expect((await readLibrary(page)).imported.find(doc=>doc.id===note.id)!.content).toBe(note.content);
});

test('production combines real original-page and manuscript evidence without losing page identity or the original human draft',async({page})=>{
  const original=await seedOriginalReading(page);await configure(page);const requests=await provider(page);await select(page,true);
  await panel(page).getByLabel('问题',{exact:true}).fill('对照原页与补充说明');await add(page).click();
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({name:'补充说明.md',mimeType:'text/markdown',buffer:Buffer.from('# 补充说明\n\n人工补充费用150元/月。\n\n未选说明。')});
  await expect(page.locator('.markdown-body:visible')).toContainText('人工补充费用');await select(page);
  await expect(panel(page)).toContainText('发送范围 · 2 份资料');
  await page.setViewportSize({width:480,height:500});await expect(add(page)).toBeInViewport({ratio:1});
  await expect(panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true})).toBeInViewport({ratio:1});
  await page.screenshot({path:resolve('output/2026-11-13-selection-ai-evidence/evidence-collection-scope-480.png')});
  await page.setViewportSize({width:1440,height:1000});await panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
  await expect(panel(page).getByLabel('资料问答结果')).toContainText('需按来源分别核对');expect(requests).toHaveLength(1);
  const evidence=requests[0].evidence,material=evidence.materials[0],fragment=evidence.fragments[0];
  expect(material.representation).toBe('original-text');expect(material.source?.byteVersion).toBe(original.recognition!.spec.source.byteVersion);expect(fragment.location.pageIndex).toBe(0);
  expect(evidence.materials[1].representation).toBe('manuscript');expect(evidence.fragments[1].quote).toBe('人工补充费用150元/月。');expect(JSON.stringify(requests[0])).not.toContain('未选说明');
  const citation=panel(page).locator('.ai-question-answer .ai-citation').first();await citation.getByRole('button',{name:/^回到引用位置 · /u}).click();
  await expect(page.locator('.original-page-image img')).toBeVisible();await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe(fragment.quote);
  await panel(page).getByRole('button',{name:'保存为待核笔记',exact:true}).click();await expect(panel(page)).toContainText('已保存为待核笔记');
  const stored=await readLibrary(page),note=stored.imported.find(doc=>doc.name==='资料问答待核笔记.md')!;
  expect(note.content).toContain(material.source!.byteVersion);expect(note.content).toContain('第 1 页');expect(note.content).toContain(evidence.fragments[1].quote);
  expect(stored.imported.find(doc=>doc.id===original.id)!.structured).toEqual(original.structured);
  await page.setViewportSize({width:480,height:400});await expect(panel(page).getByRole('button',{name:'关闭 AI 结果',exact:true})).toBeInViewport({ratio:1});
  await page.screenshot({path:resolve('output/2026-11-13-selection-ai-evidence/evidence-collection-original-480.png')});
  await page.reload();expect((await readLibrary(page)).imported.find(doc=>doc.id===note.id)!.content).toBe(note.content);
});

test('a source edited while awaiting an additional selection rejects the entire addition and retains the updated human draft',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
    {id:'held',name:'原范围.md',content:'# 原范围\n\n旧片段120元/月。',origin:'本地导入',addedAt:1},
    {id:'next',name:'待加入.md',content:'# 待加入\n\n新片段150元/月。',origin:'本地导入',addedAt:2},
  ],activeId:'held'})));
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await configure(page);const requests=await provider(page);await select(page);await panel(page).getByLabel('问题',{exact:true}).fill('保留待比较问题');await add(page).click();
  await clickAction(page,'源码编辑');await page.locator('.cm-content').click();await page.keyboard.press('Control+End');await page.keyboard.insertText('\n\n等待添加期间的人工新稿');
  await page.getByRole('button',{name:'返回正文',exact:true}).click();await openDocument(page,'待加入.md');await select(page);
  await expect(panel(page)).toContainText('发送范围 · 1 份资料');await expect(panel(page).getByLabel('问题',{exact:true})).toHaveValue('保留待比较问题');
  await expect(panel(page).getByRole('button',{name:'发送所示片段与问题',exact:true})).toBeDisabled();
  await expect(page.getByText('资料版本已变化或缺失，未加入新片段；请重新准备问答范围。',{exact:true})).toBeVisible();
  expect(requests).toHaveLength(0);const stored=await readLibrary(page);expect(stored.imported).toHaveLength(2);
  expect(stored.imported.find(doc=>doc.id==='held')!.draft).toContain('等待添加期间的人工新稿');expect(stored.imported.find(doc=>doc.id==='next')!.content).toBe('# 待加入\n\n新片段150元/月。');
});
