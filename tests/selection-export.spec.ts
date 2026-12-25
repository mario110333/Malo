import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import type { FileBridge } from '../lib/native-files';
import MarkdownIt from 'markdown-it';
import { markdownExtensions } from '../lib/markdown-extensions';
import { readLibrary } from './support/storage';
import { installExportFiles, type FixtureWindow } from './support/export-files';
import { group } from './support/malo-window';
import { focusPane } from './support/malo';
import { clickAction } from './support/actions';
import { noteCitationLink } from '../lib/selection-ai-note-citation';
import { excerptReferences } from '../lib/excerpt-references';
import { freezeSelection, selectedDocument, selectionExpired } from '../lib/selection-export';

const sample = '批准 **1200** 元。';
const source = ['# 右稿', '内部意见', sample, '![私人](private.png)', sample, '不得外传'].join('\n\n');

test('repair cannot widen a stale selection or jump to a different occurrence', () => {
  const doc = { id:'r', name:'笔记.md', origin:'本地导入' as const, addedAt:1, content:'旧稿', draft:source, fileVersion:'v1' };
  const frozen = freezeSelection(doc, source, 'right', sample);
  expect(frozen.sourceLines).toEqual([]);
  const second = { value: sample, from: source.lastIndexOf(sample) };
  expect(freezeSelection(doc, source.replaceAll('\n','\r\n'), 'right', second).sourceLines).toEqual([9]);
  expect(() => freezeSelection(doc, source, 'right', { ...second, from: second.from - 1 })).toThrow(selectionExpired);
  expect(freezeSelection(doc, source, 'right', '![私人](private.png)').sourceLines).toEqual([7]);
  const target = selectedDocument(doc, source, 'right', frozen, '选区');
  expect(target.content).toBe(sample);
  expect(target).not.toHaveProperty('draft');
  expect(() => selectedDocument(doc, source, 'left', frozen, '选区')).toThrow(selectionExpired);
  expect(() => selectedDocument(doc, source + '改', 'right', frozen, '选区')).toThrow(selectionExpired);
  for (const changed of [{id:'l'}, {fileVersion:'v2'}, {assetRoot:'D:\\另一个目录'}])
    expect(() => selectedDocument({...doc,...changed}, source, 'right', frozen, '选区')).toThrow(selectionExpired);
});

const referenced = '交付 [费用][a] 与说明[^n]';
const referenceText = [referenced, '内部意见', '[a]: https://sample.test', '[private]: https://sample.test "私人"',
  '[^n]: 仅公开 [费用][a]', '[^private]: 不得外传'].join('\n\n');

test('selection definitions follow labels, exclude equal destinations and retain source lines', () => {
  const scope = excerptReferences(referenceText, referenced, 1, 1);
  expect(scope.definitions).toBe(2);
  expect(scope.value).toBe([referenced, '[a]: https://sample.test', '[^n]: 仅公开 [费用][a]\n'].join('\n\n'));
  expect(scope.sourceLines[2]).toBe(5);
  expect(scope.sourceLines[4]).toBe(9);
  expect(excerptReferences('~~~\n'+referenceText+'\n~~~', referenced, 2, 2).definitions).toBe(0);
  expect(excerptReferences(referenceText, '交付 [费用][a]', 1, 1).definitions).toBe(1);
});

function exactExcerpt(source:string, body:string, from=source.replace(/\r\n?/g,'\n').indexOf(body)) {
  const first=source.replace(/\r\n?/g,'\n').slice(0,from).split('\n').length;
  return excerptReferences(source,body,first,first+body.split('\n').length-1,undefined,from);
}

test('exact selection treats the next definition as outside at column zero and rejects clipped destinations',()=>{
  const link='[公开][u]', definition='[u]: https://sample.test/private/path';
  for(const newline of ['\n','\r\n']){
    const source=['前言',link,'',definition].join(newline);
    const boundary=exactExcerpt(source,link+'\n\n');
    expect(boundary.definitions).toBe(1);
    expect(boundary.value).toContain(definition);
    expect(boundary.sourceLines.at(-1)).toBe(4);
    expect(exactExcerpt(source,link+'\n\n'+definition).definitions).toBe(0);
    expect(()=>exactExcerpt(source,link+'\n\n[u]: https://sample.test')).toThrow('选区截断了引用');
    expect(()=>exactExcerpt(definition+'\n\n'+link,'private/path\n\n'+link)).toThrow('选区截断了引用');
  }
});

test('an exact selection distinguishes repeated links, escaped labels, images and code in one paragraph',()=>{
  const link='[资料][u]';
  const line='前文 '+link+'，示例 ' + '`'+link+'`'+'，下文 '+link;
  const text=line+'\n\n[u]: /visible\n\n[private]: /hidden';
  for(const index of [line.indexOf(link),line.lastIndexOf(link)]) {
    expect(exactExcerpt(text,link,index).value).toBe(link+'\n\n[u]: /visible\n');
  }
  expect(()=>exactExcerpt(text,link,line.indexOf('`')+1)).toThrow('选区截断了引用');
  expect(()=>exactExcerpt(text,'[u]')).toThrow('选区截断了引用');
  expect(()=>exactExcerpt(text,'[资料]')).toThrow('选区截断了引用');
  const escaped='原文 [u] 与 \\[u]\n\n[u]: /hidden';
  expect(()=>exactExcerpt(escaped,'[u]',escaped.indexOf('\\')+1)).toThrow('选区截断了引用');
  expect(exactExcerpt('图 ![图][img]\n\n[img]: figure.png','![图][img]').definitions).toBe(1);
});

test('a table cell and a multi-line quote retain their real labels in exact selections and chapters',()=>{
  for(const body of ['> [引][u]\n> [引2][u]', '| 引用 | 二 |\n| --- | --- |\n| [引][u] | [引][u] |']){
    const text=body+'\n\n[u]: https://sample.test\n\n[private]: /hidden';
    for(const result of [exactExcerpt(text,body),excerptReferences(text,body,1,body.split('\n').length)]) {
      expect(result.definitions).toBe(1);
      expect(result.value).toContain('[u]: https://sample.test');
      expect(result.value).not.toContain('/hidden');
    }
  }
});

test('an empty footnote marker line and a nested reference survive selection and chapter delivery',()=>{
  const text='费用[^n]\n\n[^n]:\n    查看 [依据][u]\n\n[u]: /law\n\n私人文字';
  const parser=new MarkdownIt();
  markdownExtensions(parser,value=>value);
  for(const result of [exactExcerpt(text,'费用[^n]'),excerptReferences(text,'费用[^n]\n\n',1,2)]) {
    expect(result.definitions).toBe(2);
    expect(result.value).toContain('[^n]:\n    查看 [依据][u]');
    expect(result.value).not.toContain('私人文字');
    expect(result.sourceLines[result.value.split('\n').indexOf('[^n]:')]).toBe(3);
    const rendered=parser.render(result.value);
    expect(rendered).toContain('class="footnote-ref"');
    expect(rendered).toContain('href="/law"');
    expect(rendered).not.toContain('<pre>');
  }
});

test('a clipped destination is refused before a download and a corrected selection requires review',async({page})=>{
  const link='[公开][u]，说明[^n]';
  const original=[link,'[^n]:\n    查看 [公开][u]','[u]: https://sample.test/path'].join('\n\n');
  await open(page,original);
  await clickAction(page,'源码编辑');
  const editor=page.locator('.cm-content:visible');
  await editor.click();await editor.press('Control+Home');
  await editor.press('Control+Shift+End');await editor.press('Shift+ArrowLeft');
  let downloads=0;page.on('download',()=>downloads++);
  await clickAction(page,'导出选区');
  await expect(page.getByText(/选区截断了引用/u).first()).toBeVisible();
  await expect(page.locator('.export-dialog')).toHaveCount(0);
  expect(downloads).toBe(0);
  await editor.press('Control+Home');await editor.press('Shift+End');
  await clickAction(page,'导出选区');
  const preview=page.locator('.export-selection-review');
  await expect(preview).toContainText('[^n]:');
  await expect(preview).toContainText('https://sample.test/path');
  await preview.getByRole('checkbox').check();
  expect(await markdown(page)).toBe(exactExcerpt(original,link).value.trim());
  expect(downloads).toBe(1);
});

test('a reference outside the source selection needs visible review before export', async ({ page },info) => {
  await open(page, referenceText, '0', 'dark');
  await clickAction(page, '源码编辑');
  const editor = page.locator('.cm-content:visible');
  await editor.click();
  await editor.press('Control+Home');
  await editor.press('Shift+End');
  await clickAction(page, '导出选区');
  const preview = page.locator('.export-selection-review');
  await expect(preview).toContainText('仅公开');
  await expect(preview).not.toContainText('私人');
  await page.getByLabel('导出格式', {exact: true}).selectOption('markdown');
  await expect(page.getByRole('button',{name:'导出 Markdown',exact:true})).toBeDisabled();
  const approval=preview.getByRole('checkbox');
  await expect(approval).not.toBeChecked();
  await preview.screenshot({path:info.outputPath('reference-consent.png'),animations:'disabled'});
  const appearance=()=>approval.evaluate(el=>({
    track:getComputedStyle(el).backgroundColor,
    thumb:getComputedStyle(el,'::after').backgroundColor,
  }));
  const off=await appearance();
  await approval.check();
  await approval.evaluate(el=>Promise.allSettled(el.getAnimations({subtree:true}).map(a=>a.finished)));
  const on=await appearance();
  const luminance=(css:string)=>{
    const [r,g,b]=css.match(/\d+/g)!.map(value=>{
      const v=Number(value)/255;
      return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  };
  for(const {thumb,track} of [off,on]) {
    const a=luminance(thumb),b=luminance(track);
    expect((Math.max(a,b)+.05)/(Math.min(a,b)+.05),thumb+' on '+track).toBeGreaterThanOrEqual(3);
  }
  expect(await markdown(page)).toBe(excerptReferences(referenceText, referenced, 1, 1).value.trim());
});

async function open(page: Page, text: string, activeId = '0', theme = 'light', draft?: string) {
  const tabSession = activeId==='1'?{left:group('1'),right:group('0')}:undefined;
  await page.addInitScript(({ text, sample, activeId, tabSession, theme, draft }) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [text, '# 左稿\n\n' + sample].map((content, i) => ({
        id: String(i), name: 'report.md', content, addedAt: i + 1, origin: '本地导入',
        ...(i === 0 && draft ? { draft } : {}),
      })), activeId, tabSession, ...(activeId==='1'?{comparison:{left:'1',right:'0',focus:'left',ratio:50,sync:false,positions:{}}}:{}), settings: {followSystemTheme: false, theme},
    }));
  }, { text, sample, activeId, tabSession, theme, draft });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
}

async function select(target: Locator) {
  await target.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

async function markdown(page: Page) {
  await page.getByLabel('导出格式', {exact: true}).selectOption('markdown');
  const file = page.waitForEvent('download');
  await clickAction(page, '导出 Markdown');
  return (await readFile(await (await file).path(), 'utf8')).trim();
}

test('selection export keeps the active side and the second occurrence without unrelated text, marks or images', async ({page}) => {
  await open(page, source, '1');
  const right = page.locator('[data-side=right] .compare-scroll');
  await focusPane(page,'right');
  await expect(page.locator('[data-side=left] article')).toContainText('批准');
  const line = right.locator('article p').filter({hasText:'批准'});
  await expect(line).toHaveCount(2);
  await select(line.last());
  await clickAction(page, '导出选区');
  await expect(page.locator('.export-document strong')).toContainText('右侧 · 独立副本 / report.md');
  await expect(page.getByLabel('导出范围',{exact:true})).toHaveValue('selection');
  await expect(page.locator('.export-dialog option[value=excerpts]')).toHaveCount(0);
  await page.getByLabel('导出格式', {exact: true}).selectOption('docx');
  expect(await markdown(page)).toBe(sample);
  await page.keyboard.press('Escape');
  await expect(line).toHaveCount(2);
  const saved = (await readLibrary(page)).imported.find(doc => doc.id === '0')!;
  expect(saved.content).toBe(source);
  expect(saved.draft).toBeUndefined();
});

test('21-01／08 · 右侧同名草稿按章和整稿导出，滚动不撤销准备，切换范围不覆盖原稿', async ({ page }) => {
  const chapter = ['## 目标章', '人工改稿', '### 子节', '校对内容'].join('\n\n');
  const draft = ['# 右稿', '未选前言', chapter, '## 末章', '后文\n\n'.repeat(80).trim()].join('\n\n');
  const saved = '# 已存\n\n原来的内容';
  await open(page, saved, '1', 'light', draft);
  await focusPane(page, 'right');
  await clickAction(page, '导出');
  const card = page.locator('.export-document');
  await expect(card).toContainText('右侧 · 独立副本 / report.md');
  await expect(card).toContainText('含未保存修改');
  const scope = page.getByLabel('导出范围', { exact: true });
  await scope.selectOption('chapter');
  await page.getByLabel('选择章节').selectOption('1');
  expect(await markdown(page)).toBe(chapter);
  await expect(card).toHaveAttribute('data-export-state', 'prepared');
  const key = await card.getAttribute('data-export-snapshot');
  expect(key).toBeTruthy();
  const right = page.locator('[data-side=right] .compare-scroll');
  await right.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => right.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(card).toHaveAttribute('data-export-state', 'prepared');
  expect(await markdown(page)).toBe(chapter);
  expect(await card.getAttribute('data-export-snapshot')).toBe(key);
  await scope.selectOption('document');
  await expect(card).toHaveAttribute('data-export-state', 'new');
  expect(await markdown(page)).toBe(draft);
  const docs = (await readLibrary(page)).imported;
  expect(docs.find(doc => doc.id === '0')).toMatchObject({ content: saved, draft });
  expect(docs.find(doc => doc.id === '1')?.content).toBe('# 左稿\n\n' + sample);
});

test('a narrow reading selection remains accessible and a source selection exports literal Markdown', async ({page}) => {
  await open(page, source);
  await page.setViewportSize({width:704,height:580});
  await select(page.locator('article p').filter({hasText:'批准'}).first());
  const bubble = page.locator('.selection-bubble:visible');
  await bubble.getByRole('button',{name:'更多选区命令'}).click();
  await expect(bubble.getByRole('menuitem',{name:'导出选区'})).toBeInViewport();
  await expect.poll(() => bubble.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(65);
  await clickAction(page, '导出选区');
  await expect(page.locator('.selection-bubble:visible')).toHaveCount(0);
  await clickAction(page, '取消');
  await clickAction(page, '源码编辑');
  const editor = page.locator('.cm-content:visible');
  await editor.click();
  await editor.press('Control+Home');
  await editor.press('ArrowDown');
  await editor.press('ArrowDown');
  await editor.press('Home');
  await editor.press('Shift+End');
  await clickAction(page, '导出选区');
  expect(await markdown(page)).toBe('内部意见');
});

test('a literal TXT selection keeps literal syntax in HTML and the same Word preview bytes', async ({page}) => {
  const line = '**字面量** $x$ ![示例](missing.png) <script>code</script>';
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('[data-open-files]').setInputFiles({
    name: '示例.TXT', mimeType:'text/plain', buffer: Buffer.from(line + '\n\n私人部分'),
  });
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  const paragraph = page.locator('.reader-scroll:visible .markdown-body p').filter({hasText:line});
  await expect(paragraph).toBeVisible();
  await select(paragraph);
  await clickAction(page,'导出选区');
  const format = page.getByLabel('导出格式',{exact:true});
  await format.selectOption('html');
  const pending = page.waitForEvent('download');
  await clickAction(page,'导出 HTML');
  const html=await readFile(await (await pending).path(),'utf8');
  expect(html).toContain('**字面量** $x$ ![示例](missing.png) &lt;script&gt;code&lt;/script&gt;');
  expect(html).not.toContain('私人部分');
  await format.selectOption('docx');
  await clickAction(page,'更新预览');
  const frame = page.frameLocator('iframe[title="实际DOCX内容"]');
  await expect(frame.locator('body')).toContainText(line);
  await expect(frame.locator('body')).not.toContainText('私人部分');
  await expect(frame.locator('img,math,script')).toHaveCount(0);
  const hash = await page.locator('[data-docx-hash]').getAttribute('data-docx-hash');
  const word = page.waitForEvent('download');
  await clickAction(page,'导出 Word');
  const bytes=await readFile(await (await word).path());
  expect((await import('node:crypto')).createHash('sha256').update(bytes).digest('hex')).toBe(hash);
});

test('21-05／06 不同目录同名图和中文链接在 HTML 与 DOCX 中逐个对应，EPUB 明示不支持项', async ({page},info) => {
  const root='/@fs/'+resolve('lib').replace(/\\/g,'/');
  const address='https://example.invalid/资料/校对?站=上海&次序=二#出处';
  const external:string[]=[];
  await page.route(/^https?:\/\/(?!localhost:|127\.0\.0\.1:)/,route=>{
    external.push(route.request().url());
    return route.abort();
  });
  // Collect every external request from the converters in a clean same-origin page.
  await page.route('**/__export_resources__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Export resources</title>'}));
  await page.goto('/__export_resources__');
  const result=await page.evaluate(async({root,address})=>{
    await import(/* @vite-ignore */ root+'/../app/page.tsx'); // Include the bundled document fonts.
    const { portableHtml }=await import(/* @vite-ignore */ root+'/document-export.ts') as typeof import('../lib/document-export');
    const { generateDocx }=await import(/* @vite-ignore */ root+'/document-docx.ts') as typeof import('../lib/document-docx');
    const { generateEpub }=await import(/* @vite-ignore */ root+'/document-epub.ts') as typeof import('../lib/document-epub');
    const paths=['北岸/站台.svg','南岸/站台.svg'];
    const images=paths.map((_,i)=>'data:image/svg+xml;base64,'+btoa(
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="'+(i?'blue':'red')+'"/></svg>'));
    const doc={id:'routes',name:'渡口.md',origin:'本地导入' as const,addedAt:1,assetRoot:'D:/稿件',filePath:'D:/稿件/渡口.md',
      content:['# 渡口','[原始资料]('+address+')','![北岸]('+paths[0]+')','![南岸]('+paths[1]+')'].join('\n\n')};
    const listeners=new Set<(event:MessageEvent)=>void>();
    const requests:string[]=[];
    const bridge:FileBridge={
      addEventListener:(_,listener)=>listeners.add(listener),removeEventListener:(_,listener)=>listeners.delete(listener),
      postMessage:message=>{
        const {operation,requestId,path,link}=JSON.parse(message.slice(5));
        const target=new URL(link).searchParams.get('path');
        const index=paths.findIndex(name=>target===doc.assetRoot+'/'+name);
        if(operation!=='read-image'||path!==doc.filePath||index<0)throw new Error('来源不符');
        requests.push(paths[index]);
        const data={type:'file-result',requestId,ok:true,result:{content:'',dataUrl:images[index]}};
        listeners.forEach(receive=>receive(new MessageEvent('message',{data})));
      },
    };
    const options={paper:'A4' as const,margin:20,fontSize:12,ignoreMissing:false};
    const html=await portableHtml(doc,options,s=>s,bridge);
    const word=await generateDocx(doc,options,bridge);
    const epubError=await generateEpub(doc).then(()=>'',error=>String(error));
    const tree=new DOMParser().parseFromString(html,'text/html');
    const embedded=Array.from(tree.querySelectorAll('article img'),img=>img.getAttribute('src'));
    return {html,word:Array.from(new Uint8Array(await word.bytes.arrayBuffer())),epubError,requests,
      href:tree.querySelector('article a')?.getAttribute('href'),ordered:JSON.stringify(embedded)===JSON.stringify(images)};
  },{root,address});
  const bytes=Buffer.from(result.word);
  await writeFile(info.outputPath('ferries.docx'),bytes);
  await writeFile(info.outputPath('ferries.html'),result.html);
  expect(result.requests).toEqual(['北岸/站台.svg','南岸/站台.svg','北岸/站台.svg','南岸/站台.svg']);
  expect(result.ordered).toBe(true);
  expect(result.html).not.toContain('moon-file.local');
  expect(decodeURI(result.href!)).toEqual(address);
  const zip=await JSZip.loadAsync(bytes);
  const xml=await zip.file('word/document.xml')!.async('string');
  const rels=await zip.file('word/_rels/document.xml.rels')!.async('string');
  const targets=await page.evaluate(({xml,rels})=>{
    const parse=(s:string)=>new DOMParser().parseFromString(s,'application/xml');
    const byId=new Map([...parse(rels).getElementsByTagName('Relationship')].map(rel=>[rel.getAttribute('Id'),rel.getAttribute('Target')!]));
    const body=parse(xml);
    return {
      href:byId.get(body.getElementsByTagName('w:hyperlink')[0].getAttribute('r:id')),
      images:[...body.getElementsByTagName('a:blip')].map(img=>byId.get(img.getAttribute('r:embed'))!),
    };
  },{xml,rels});
  expect(decodeURI(targets.href!)).toEqual(address);
  const media=await Promise.all(targets.images.map(name=>zip.file('word/'+name)!.async('base64')));
  const colors=await page.evaluate(async media=>Promise.all(media.map(async encoded=>{
    const image=new Image(); image.src='data:image/png;base64,'+encoded; await image.decode();
    const ctx=document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(image,0,0);
    return [...ctx.getImageData(4,4,1,1).data];
  })),media);
  expect(colors).toEqual([[255,0,0,255],[0,0,255,255]]);
  expect(result.epubError).toContain('不能静默省略');
  expect(external).toEqual([]);
});

test('repair maps only the second selected image and preserves scope in the final offline HTML', async ({page}) => {
  const row='![图](diagram.svg)';
  const value=[row,'私人部分',row].join('\n\n');
  await installExportFiles(page,value);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.evaluate(()=>{(window as unknown as FixtureWindow).snapshotFixture.image='';});
  await clickAction(page,'源码编辑');
  const editor=page.locator('.cm-content:visible');
  await editor.click();
  await editor.press('Control+End');
  await editor.press('Shift+Home');
  await clickAction(page,'导出选区');
  await page.getByLabel('导出格式',{exact:true}).selectOption('html');
  await clickAction(page,'导出 HTML');
  await clickAction(page,'返回修复');
  await expect(page.locator('.export-repair-notice')).toContainText(/第\s*5\s*行/);
  await page.evaluate(()=>{(window as unknown as FixtureWindow).snapshotFixture.image='fixed';});
  await clickAction(page,'返回导出');
  await expect(page.getByLabel('导出范围',{exact:true})).toHaveValue('selection');
  await clickAction(page,'导出 HTML');
  await expect(page.locator('.export-result')).toContainText('导出完成');
  const html=await page.evaluate(()=>(window as unknown as FixtureWindow).snapshotFixture.calls.find(msg=>msg.operation==='export-html')!.content!);
  expect(html).not.toContain('私人部分');
  expect(html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(1);
  const saved=(await readLibrary(page)).imported.find(doc=>doc.id==='human')!;
  expect(saved.draft??saved.content).toBe(value);
});

test('visual selection exports only the marked run from a working draft', async ({ page }) => {
  await open(page, '# 草稿\n\n仅供内部。\n\n金额 **1200** 元。');
  await clickAction(page, '全文编辑');
  const editor = page.locator('.ProseMirror:visible');
  await editor.press('Control+End');
  await page.keyboard.insertText('手改保留');
  await select(editor.locator('strong'));
  await clickAction(page, '导出选区');
  expect(await markdown(page)).toBe('**1200**');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === '0')?.draft).toContain('手改保留');
});

test('a collected note exports human-readable locations and the library keeps its return link', async ({page}) => {
  const quote = '本月未批准1200元。';
  const link = noteCitationLink({documentId:'private-id',representation:'manuscript',revision:'v1'},
    {location:{unitId:'rendered-body'},start:32,quote},quote);
  const record = ['# 摘录与已提交批注','查询范围：资料库已提交批注。','## 预算.md','出处：预算.md',
    '资料ID：private-id；批注ID：private-note','来源状态：来源版本未知','批注状态：未解决',
    '> '+quote, '## 返回批注原文', '- 预算.md · '+quote+' · '+link].join('\n\n');
  await open(page, record);
  await clickAction(page, '导出');
  const exported = await markdown(page);
  expect(exported).toContain('第 33 个字符附近');
  expect(exported).not.toMatch(/private-id|private-note|malo-evidence|回到引用位置/);
  expect((await readLibrary(page)).imported.find(doc => doc.id === '0')!.content).toBe(record);
});


test('21-08 · 收起输出后在源码清掉选区，旧准备不可再写，重新选择不带旧段',async({page})=>{
  await open(page,'# 交稿\n\n先选的段落\n\n实际要送出的片段');
  await clickAction(page,'源码编辑');
  const source=page.locator('.cm-content:visible');
  await source.click();
  await source.press('Control+Home');
  await source.press('Shift+End');
  await clickAction(page,'导出选区');
  await page.getByLabel('导出格式',{exact:true}).selectOption('markdown');
  await page.getByRole('button',{name:'收起导出'}).click();
  await source.press('Control+End');
  await page.locator('.malo-tasks').getByRole('button',{name:/返回导出/}).click();
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state','stale');
  await expect(page.getByRole('button',{name:'导出 Markdown',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await source.press('Control+End');
  await source.press('Shift+Home');
  await clickAction(page,'导出选区');
  expect(await markdown(page)).toBe('实际要送出的片段');
});

