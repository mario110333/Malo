import { expect, test } from '@playwright/test';
import MarkdownIt from 'markdown-it';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {clickAction} from './support/actions';
import {readLibrary} from './support/storage';
import { portableNoteMarkdown } from '../lib/portable-note';
import { noteCitationLink } from '../lib/selection-ai-note-citation';
import { captureEvidence } from '../lib/selection-ai-evidence';
import { createEvidenceQuestion, evidenceAnswerMarkdown, parseEvidenceAnswer } from '../lib/selection-ai-question';
import { createExtractionSnapshot, buildReviewedExtraction, extractionFieldKey } from '../lib/selection-ai-extraction';

const quote='本月未批准1200元。';
const source={ documentId:'local-782a1e95-118d-445d-8c98-4ac6eeddbe3c', revision:'sha256:'+'3'.repeat(64), representation:'manuscript' as const };
const fragment={location:{unitId:'rendered-body'},start:32,quote};
const annotation={id:'e0201f20-a17a-4a72-92d2-b0df71e198a1',fingerprint:'108:883188595'};
const link=noteCitationLink(source,fragment,quote,annotation);
const record=['# 摘录与已提交批注','查询范围：资料库已提交批注。仅导出下方明确选择的记录。','实际检查 2 条；匹配 2 条；返回 2 条。',
  '## 预算复核.md','出处：预算复核.md · 来源版本未知','资料ID：'+source.documentId+'；批注ID：'+annotation.id,
  '来源状态：来源版本或位置未核实','批注状态：未解决','### 原句','> '+quote,'### 批注文字（原记录未标明人工或AI来源）','以第二次复核为准',
  '## 返回批注原文','- 预算复核.md · '+quote+' · '+link].join('\r\n\r\n');

test('legacy collected annotations export a readable location without a dead local link or private identities',()=>{
  const output=portableNoteMarkdown(record);
  expect(output).toContain('预算复核.md');expect(output).toContain('以第二次复核为准');
  expect(output).toContain('第 33 个字符附近');expect(output).toContain('## 批注出处');
  expect(output).not.toMatch(/资料ID|批注ID|malo-evidence|回到引用位置|返回批注原文/u);
  expect(output.split('\r\n')).toHaveLength(record.split('\r\n').length);
  expect(new MarkdownIt().render(output)).not.toContain('<a ');
  expect(record).toContain(link);
  expect(portableNoteMarkdown(output)).toBe(output);
});

test('user code, arbitrary links, footnotes, repeated quotations and unrelated ID text survive the export copy',()=>{
  const custom=['## 我的例子','[保留链接](#脚注)','[回到引用位置](#user-link)','资料ID：我的文字；批注ID：原文',
    '脚注[^1]','[^1]: 读者注','> '+quote,'    '+link,'~~~md\n> '+quote+'\n\n'+link+'\n~~~'].join('\n\n');
  expect(portableNoteMarkdown(custom)).toBe(custom);
  expect(portableNoteMarkdown(record+'\n\n'+custom).endsWith(custom)).toBe(true);
  const missing=record.slice(0,record.indexOf('## 返回批注原文')).replace('来源版本或位置未核实','来源缺失，保留原句');
  expect(portableNoteMarkdown(missing)).toContain('来源缺失，保留原句');
  expect(portableNoteMarkdown(missing)).not.toContain('批注ID');
});

test('chapter and partial selections hide only generated identities, including missing-source titles',()=>{
  const missing=record.slice(0,record.indexOf('## 返回批注原文')).replaceAll('预算复核.md','资料 '+source.documentId+'（标题未知）')
    .replace('来源版本或位置未核实','来源缺失，保留原句');
  expect(portableNoteMarkdown(missing)).toContain('资料标题未知');
  expect(portableNoteMarkdown(missing)).not.toContain(source.documentId);
  const from=record.indexOf('## 预算复核.md');
  const chapter=record.slice(from,record.indexOf('## 返回批注原文'));
  const sourceLine=record.slice(0,from).split('\n').length;
  const output=portableNoteMarkdown(chapter,record,chapter.split('\n').map((_,i)=>sourceLine+i));
  expect(output).toContain(quote);expect(output).not.toContain('资料ID');expect(output).not.toContain('批注出处');
  const partial=source.documentId.slice(8,22);
  expect(portableNoteMarkdown(partial,record)).toBe('（内部标识已省略）');
  expect(portableNoteMarkdown(link.slice(0,42),record)).toBe('（内部标识已省略）');
  expect(portableNoteMarkdown(quote,record)).toBe(quote);
  const userCode='~~~\n'+link+'\n~~~';
  expect(portableNoteMarkdown(userCode,record+'\r\n\r\n'+userCode)).toBe(userCode);
});

test('repeated internal IDs and rendered selections are cleaned without altering ordinary prose or code',()=>{
  const multiple=record+'\r\n\r\n'+record;
  const partial=source.documentId.slice(8,22);
  expect(portableNoteMarkdown(partial,multiple,[])).toBe('（内部标识已省略）');
  expect(portableNoteMarkdown(quote,multiple,[])).toBe(quote);
  const id='资料ID：'+source.documentId+'；批注ID：'+annotation.id;
  const excerpt=['出处：预算复核.md · 来源版本未知',id,'来源状态：来源版本或位置未核实','## 返回批注原文','- 预算复核.md · '+quote+' · 回到引用位置'].join('\n\n\n\n');
  const exported=portableNoteMarkdown(excerpt,record,[]);
  expect(exported).not.toMatch(/资料ID|批注ID|回到引用位置|返回批注原文|local-782/u);
  expect(exported).toContain(quote);expect(exported).not.toContain('以第二次复核为准');
  const fenced='~~~md\n'+id+'\n~~~';
  expect(portableNoteMarkdown(fenced,record+'\r\n\r\n'+fenced,[])).toBe(fenced);
  const prose='我的正文提到回到引用位置';
  expect(portableNoteMarkdown(prose,record+'\r\n\r\n'+prose,[])).toBe(prose);
});

test('question and extraction notes preserve page identity, source text and version with no library-only controls',()=>{
  const evidence=captureEvidence([{...source,title:'[预算]复核.pdf',coverage:{method:'selection',totalUnits:6,examinedUnitIds:['page-3'],omitted:[]},
    excerpts:[{location:{unitId:'page-3',pageIndex:3},text:quote,start:0,end:quote.length}]}]);
  const citations=[{fragmentId:'e1',quote}];
  const request=createEvidenceQuestion('本月金额？',evidence);
  const answer=parseEvidenceAnswer(JSON.stringify({statements:[{text:quote,kind:'evidence',citations}],conflicts:[],gaps:[]}),request);
  const extracted=createExtractionSnapshot({fields:[{id:'fee',label:'费用',candidates:[{value:'1200',unit:'元',citations}]}],tables:[]},evidence);
  const notes=[evidenceAnswerMarkdown(request.question,answer,()=>source),
    buildReviewedExtraction(extracted,[{key:extractionFieldKey('fee'),candidateIndex:0}],()=>source).markdown];
  for(const note of notes){
    const output=portableNoteMarkdown(note);
    expect(output).toContain('\\[预算\\]复核.pdf');expect(output).toContain('第 4 页');expect(output).toContain('版本 333333333333');
    expect(output).toContain('> '+quote);
    expect(output).not.toMatch(/资料ID|批注ID|malo-evidence|回到引用位置|local-782/u);
    expect(note).toContain('回到引用位置');
  }
});

test('a rendered selection spanning source details and citations omits internal IDs without adding the unselected heading',async({page})=>{
  const content=record.replaceAll('\r\n','\n');
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({
    imported:[{id:'note',name:'笔记.md',content,addedAt:1,origin:'本地导入'}],activeId:'note'
  })),content);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const article=page.locator('article.markdown-body:visible');
  await expect(article).toContainText('批注ID');
  await article.evaluate(node=>{
    const start=Array.from(node.querySelectorAll('p')).find(p=>p.textContent?.startsWith('出处：'))!;
    const end=node.querySelector('li:last-child')!;
    const range=document.createRange();range.setStartBefore(start);range.setEndAfter(end);
    const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await clickAction(page,'导出选区');
  await page.getByLabel('导出格式',{exact:true}).selectOption('markdown');
  const pending=page.waitForEvent('download');
  await clickAction(page,'导出 Markdown');
  const output=await readFile(await (await pending).path(),'utf8');
  expect(output).not.toMatch(/资料ID|批注ID|回到引用位置|返回批注原文|查询范围|local-782/u);
  expect(output).toContain(quote);expect(output).toContain('以第二次复核为准');
  expect((await readLibrary(page)).imported[0].content).toBe(content);
});

test('legacy note leaves the library as an offline HTML page and a Word document with no unusable jumps',async({page,browser})=>{
  const content=record.replaceAll('\r\n','\n');
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({
    imported:[{id:'note',name:'笔记.md',content,addedAt:1,origin:'本地导入'}],activeId:'note'
  })),content);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await expect(page.getByRole('link',{name:'回到引用位置',exact:true})).toHaveCount(1);
  for(const format of ['html','docx']){
    if(!await page.locator('.export-dialog').isVisible())await clickAction(page,'导出');
    await page.getByLabel('导出格式',{exact:true}).selectOption(format);
    if(format==='docx'){
      await clickAction(page,'更新预览');
      await expect(page.frameLocator('iframe[title="实际DOCX内容"]').locator('body')).toContainText('第 33 个字符附近',{timeout:20000});
    }
    const pending=page.waitForEvent('download');
    await clickAction(page,format==='html'?'导出 HTML':'导出 Word');
    const path=test.info().outputPath('legacy-note.'+format);
    await (await pending).saveAs(path);
    const bytes=await readFile(path);
    let text:string;
    if(format==='html'){
      const context=await browser.newContext({offline:true});
      try{
        const portable=await context.newPage();
        await portable.goto(pathToFileURL(path).href);
        await expect(portable.locator('article a')).toHaveCount(0);
        text=await portable.locator('article').innerText();
      }finally{await context.close();}
    } else {
      const require=createRequire(import.meta.url);
      const JSZip=require(require.resolve('jszip',{paths:[dirname(require.resolve('docx'))]}));
      const zip=await JSZip.loadAsync(bytes);
      text=await zip.file('word/document.xml').async('string');
      expect(text).not.toContain('<w:hyperlink');
    }
    expect(text).toContain(quote);expect(text).toContain('第 33 个字符附近');
    expect(text).toContain('以第二次复核为准');expect(text).not.toMatch(/资料ID|批注ID|回到引用位置|malo-evidence/u);
  }
  expect((await readLibrary(page)).imported[0].content).toBe(content);
});
