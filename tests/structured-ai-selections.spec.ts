import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

const sample = [
  '# 数据', '', 'Outside paragraph.', '',
  '| 项目 | 测量 | 私有列 |','| --- | --- | --- |',
  '| 甲样 | 12.5 mg | 隔壁一 |','| 乙样 |  | 隔壁二 |','| 丙样 | 41 kg | 隔壁三 |','',
  '```python','first = 0','    selected = 1','last = 2','```','',
  '$$','A = \\frac{x}{2}','$$','',
  '```mermaid','flowchart TD',' A --> B',' B --> C','```','',
  '> 1. First ordered','>    - Nested value','> 2. Second ordered','', 'Final paragraph.',''
].join('\n');
const panelSelector='.selection-ai-panel[open]';
async function openFile(page:Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await page.locator('input[data-open-files]').setInputFiles({name:'结构选区.md',mimeType:'text/plain',buffer:Buffer.from(sample)});
  if(await page.locator('#document-library[data-expanded=true]').isVisible())await page.locator('#library-trigger').click();
  await expect(page.locator('article.markdown-body:visible table')).toBeVisible();
}
async function preview(page:Page){
  const details=page.locator(panelSelector+' .ai-input-preview');
  if(!(await details.evaluate(el=>(el as HTMLDetailsElement).open)))await details.locator('summary').click();
  return details;
}
test('从正文与展开表格选取片段、可选表头和明确整表',async({page})=>{
  await openFile(page);
  const read=page.locator('article.markdown-body:visible');
  const panel=page.locator(panelSelector);
  const cell=read.getByRole('cell',{name:'12.5 mg'});
  await cell.evaluate(td=>{const r=document.createRange();r.setStart(td.firstChild!,0);r.setEnd(td.firstChild!,4);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
  await page.locator('.selection-bubble:visible').getByRole('button',{name:'选区 AI'}).click();
  await expect(panel).toContainText('格内文字');
  let details=await preview(page);
  await expect(details).toContainText('12.5');
  await expect(details).not.toContainText('mg');
  await panel.getByLabel('列标题（表头）').check();
  await panel.getByLabel('行标题（第一列）').check();
  await expect(details).toContainText('甲样');
  await expect(details).toContainText('测量');
  await expect(details).not.toContainText('隔壁');
  await panel.getByLabel('关闭 AI 结果').click();
  await read.getByRole('button',{name:'展开表格'}).click();
  const modal=page.getByRole('dialog',{name:'展开表格'});
  const more = modal.getByRole('button',{name:'表格更多操作'});
  await more.click();
  await expect(modal.getByRole('menuitem',{name:'表格选区 AI'})).toBeDisabled();
  await page.keyboard.press('Escape');
  await modal.getByRole('cell',{name:'41 kg'}).evaluate(td=>{const r=document.createRange();r.setStart(td.firstChild!,3);r.setEnd(td.firstChild!,5);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
  await more.click();
  await modal.getByRole('menuitem',{name:'表格选区 AI'}).click();
  await expect(modal).toHaveCount(0);
  details=await preview(page);await expect(details).toContainText('kg');
  await expect(details).not.toContainText('41');
  await panel.getByLabel('关闭 AI 结果').click();
  await read.getByRole('button',{name:'展开表格'}).click();
  await more.click();
  await modal.getByRole('menuitem',{name:'整表 AI'}).click();
  await expect(panel).toContainText('整张表格');
  details=await preview(page);await expect(details.getByRole('row')).toHaveCount(4);
  await expect(details.getByRole('row').nth(2).getByRole('cell').nth(1)).toBeEmpty();
  await expect(details).toContainText('隔壁三');
  expect((await readLibrary(page)).imported.find(d=>d.name==='结构选区.md')?.content).toBe(sample);
});
test('正文的代码行、公式原文、Mermaid 源码',async({page})=>{
  await openFile(page);
  const read=page.locator('article.markdown-body:visible'),panel=page.locator(panelSelector);
  await read.locator('pre code.language-python').evaluate(code=>{
    const s=code.textContent!,a=s.indexOf('    selected'),b=a+'    selected = 1'.length,r=document.createRange();
    const walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT);
    let at=0;while(walker.nextNode()){
      const text=walker.currentNode,len=text.textContent!.length;
      if(at<=a&&a<at+len)r.setStart(text,a-at);
      if(at<b&&b<=at+len){r.setEnd(text,b-at);break;}
      at+=len;
    }
    getSelection()!.removeAllRanges();getSelection()!.addRange(r);
  });
  await page.locator('.selection-bubble:visible').getByRole('button',{name:'选区 AI'}).click();
  let details=await preview(page);
  await expect(panel).toContainText('所选行 2–2');
  await expect(details.locator('pre code')).toHaveText('    selected = 1\n',{useInnerText:false});
  await expect(details).not.toContainText('first =');
  await panel.getByLabel('关闭 AI 结果').click();
  await read.locator('.reader-math-object').hover();
  await read.locator('.reader-math-object').click();
  await page.getByRole('dialog',{name:'公式源文'}).getByRole('button',{name:'AI 解释'}).click();
  details=await preview(page);await expect(details).toContainText('frac');
  await panel.getByLabel('关闭 AI 结果').click();
  await read.locator('.mermaid-source summary').hover();
  await read.getByLabel('图表更多操作').click();
  await page.getByRole('menuitem',{name:'AI 解释'}).click();
  details=await preview(page);await expect(details).toContainText('B --> C');
  await expect(details).not.toContainText('Final paragraph');
});

test('可编辑正文跨格拖选保留实际矩形和空格，隐藏写回',async({page})=>{
  await openFile(page);
  const endpoint='https://structured-ai.invalid/v1/chat/completions',sent:string[]=[];
  await page.route(endpoint,route=>{
    const payload=route.request().postDataJSON() as {messages:{role:string;content:string}[]};
    sent.push(payload.messages.filter(m=>m.role==='user').map(m=>m.content).join('\n'));
    return route.fulfill({json:{choices:[{message:{content:'所选三行含两项数值和一项空值。'},finish_reason:'stop'}]}});
  });
  await page.evaluate(async({url,endpoint})=>{
    const {configureAiService}=await import(/* @vite-ignore */ url);
    await configureAiService({endpoint,model:'test-model'},'synthetic-test-only');
  },{url:'/@fs/'+resolve('lib/ai-service.ts').replaceAll('\\','/'),endpoint});
  await page.getByText('Outside paragraph.',{exact:true}).click();
  const editor=page.locator('.ProseMirror:visible');
  const a=editor.getByRole('cell',{name:'12.5 mg'}),b=editor.getByRole('cell',{name:'41 kg'});
  await a.scrollIntoViewIfNeeded();
  const first=await a.boundingBox(),last=await b.boundingBox();
  await page.mouse.move(first!.x+10,first!.y+first!.height/2);
  await page.mouse.down();
  await page.mouse.move(last!.x+12,last!.y+last!.height/2,{steps:10});
  await page.mouse.up();
  await expect(editor.locator('.selectedCell')).toHaveCount(3);
  await page.locator('.selection-bubble:visible').getByRole('button',{name:'选区 AI'}).click();
  const panel=page.locator(panelSelector);
  await expect(panel).toContainText('所选单元格');
  const details=await preview(page);
  await expect(details.getByRole('row')).toHaveCount(4);
  await expect(details.getByRole('row').nth(2).getByRole('cell')).toBeEmpty();
  await expect(details).not.toContainText('隔壁');
  await expect(panel.getByRole('button',{name:'重写',exact:true})).toHaveCount(0);
  await panel.getByLabel('列标题（表头）').check();
  await expect(details).toContainText('测量');
  await expect(details).not.toContainText('甲样');
  await panel.getByRole('button',{name:'说明表格内容',exact:true}).click();
  if(process.env.MALO_STRUCTURED_AI_EVIDENCE){
    const directory=resolve(process.env.MALO_STRUCTURED_AI_EVIDENCE);
    await mkdir(directory,{recursive:true});
    await page.screenshot({path:resolve(directory,'table-selection.png')});
  }
  expect(sent).toEqual([]);
  await panel.getByRole('button',{name:/^发送选区/}).click();
  await expect.poll(()=>sent.length).toBe(1);
  for(const included of ['12.5 mg','41 kg','测量'])expect(sent[0]).toContain(included);
  for(const excluded of ['甲样','隔壁','Outside paragraph','私有列'])expect(sent[0]).not.toContain(excluded);
  await expect(panel).toContainText('所选三行含两项数值和一项空值。');
  expect((await readLibrary(page)).imported.find(d=>d.name==='结构选区.md')?.draft).toBeUndefined();
});

test('引用内的有序列表和子列表按原层级预览',async({page})=>{
  await openFile(page);
  const read=page.locator('article.markdown-body:visible');
  await read.locator('blockquote').scrollIntoViewIfNeeded();
  await read.locator('blockquote').evaluate(quote=>{
    const first=quote.querySelector('li')!.firstChild!,last=quote.querySelector('ol>li:last-child')!.firstChild!;
    const r=document.createRange();r.setStart(first,0);r.setEnd(last,last.textContent!.length);getSelection()!.removeAllRanges();getSelection()!.addRange(r);
  });
  await page.locator('.selection-bubble:visible').getByRole('button',{name:'选区 AI'}).click();
  const details=await preview(page);
  await expect(details.locator('blockquote ol>li')).toHaveCount(2);
  await expect(details.locator('blockquote li>ul>li')).toHaveText('Nested value');
  await expect(details).not.toContainText('Final paragraph');
});

test('当前视觉编辑器单段事务校验完整版本，落到一段并能撤销',async({page})=>{
  await openFile(page);
  await page.getByText('Outside paragraph.',{exact:true}).click();
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeVisible();
  const id=await editor.evaluate(el=>el.closest<HTMLElement>('[data-link-document]')!.dataset.linkDocument!);
  const result=await page.evaluate(async({id,source,moduleUrl})=>{
    const api=await import(/* @vite-ignore */ moduleUrl);
    const at=source.indexOf('Outside paragraph.'),to=at+'Outside paragraph.'.length;
    const stale=api.applyAiEditorParagraph(id,source+'stale',at,to,'Changed text.');
    const complex=api.applyAiEditorParagraph(id,source,at,to,'| one | two |\n| --- | --- |');
    const accepted=api.applyAiEditorParagraph(id,source,at,to,'Changed text.');
    return {stale,complex,accepted};
  },{id,source:sample,moduleUrl:'/@fs/'+resolve('lib/editor-session.ts').replaceAll('\\','/')});
  expect(result).toEqual({stale:false,complex:false,accepted:true});
  await expect(editor).toContainText('Changed text.');
  const current=async()=>{const doc=(await readLibrary(page)).imported.find(d=>d.id===id);return doc?.draft??doc?.content;};
  await expect.poll(current).toBe(sample.replace('Outside paragraph.','Changed text.'));
  expect((await readLibrary(page)).imported.find(d=>d.id===id)?.content).toBe(sample);
  await editor.press('Control+z');
  await expect.poll(current).toBe(sample);
});

test('对照左右的整表操作只捕获各自文件',async({page})=>{
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await page.locator('input[data-open-files]').setInputFiles(['apple','orange'].map(name=>({
    name:name+'.md',mimeType:'text/plain',buffer:Buffer.from('| Fruit |\n| --- |\n| '+name+' |\n')
  })));
  if(await page.locator('#document-library[data-expanded=true]').isVisible())await page.locator('#library-trigger').click();
  await page.getByRole('switch',{name:'双文档对照',exact:true}).click();
  await page.locator('.malo-compare-picker [data-document]').first().click();
  for(const side of ['left','right']){
    const pane=page.locator('.compare-pane[data-side='+side+']'),panel=page.locator(panelSelector);
    const table=pane.locator('article.markdown-body:visible table');
    const fruit=await table.getByRole('cell').innerText();
    await pane.locator('article.markdown-body:visible').getByRole('button',{name:'表格更多操作'}).click();
    await page.getByRole('menuitem',{name:'AI 解释'}).click();
    await expect(panel).toContainText(side==='left'?'左侧':'右侧');
    const details=await preview(page);
    await expect(details).toContainText(fruit);
    await expect(details).not.toContainText(fruit==='apple'?'orange':'apple');
    await panel.getByLabel('关闭 AI 结果').click();
  }
});
