import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
const moduleUrl=(name:string)=>'/@fs/'+resolve('lib/'+name+'.ts').replace(/\\/gu,'/');
const endpoint='https://api.deepseek.com/chat/completions';

async function openDocumentWorkspace(page:Page,model:string) {
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const workspace=page.locator('.ai-document-sidebar[open]');
  await workspace.getByRole('button',{name:'配置 AI 服务'}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await settings.getByLabel('选择模型',{exact:true}).selectOption(model);
  await settings.getByLabel('AI API 凭据').fill('fixture-only');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  return workspace;
}

test('Markdown figure destinations are local, references round-trip and generated image links stay out of drafts',async({page})=>{
  await page.goto('/');
  const result=await page.evaluate(async url=>{
    const {captureDocumentImages}=await import(/* @vite-ignore */ url) as typeof import('../lib/ai-document-images');
    const source=['# Chart','> See Figure 1: [![trend][fig]](private/large.png)','',
      '| Chart | Opaque |','| --- | --- |','| ![trend](private/small.png) | ![logo](https://example.invalid/flag.jpg) |','',
      '[fig]: <private/graph one.png> "large"','','`![example](demo)`',''].join('\r\n');
    const cap=captureDocumentImages(source,{markdown:true,assetRoot:'C:/docs',documentPath:'C:/docs/private.md'});
    const table='| X | Y |\n|---|---|\n| a \\| b ![scan](dir/table.png) | ref |';
    const escaped=captureDocumentImages(table,{markdown:true,assetRoot:'D:/',documentPath:'D:/sample.md'});
    const htmlSource='保留原始标记 <img src="D:/old/private.png">。';
    const htmlCapture=captureDocumentImages(htmlSource,{markdown:true});
    const unknown=(src:string)=>{try{cap.restore(src);return false;}catch{return true;}};
    return {plain:cap.text,rows:cap.images.map(img=>[img.line,img.kind,img.related]),same:source===cap.restore(cap.text),
      missingDefinition:cap.restore(cap.text.replace(/⟦malo-ref-\d+⟧/gu,'')), html:unknown('<img src="https://example.invalid">'),
      code:cap.restore('`<img src="sample">`'),link:unknown('![new](https://example.invalid/a.jpg)'),
      late:unknown('![new][fig]\n\n'+cap.text),twice:unknown(cap.text+'⟦img-1⟧'),partial:cap.restore('![new](https://example.invalid/a.jpg) ⟦img-',true),
      wired:cap.matches(cap.text),lost:cap.matches('⟦img-2⟧'),swapped:cap.matches('⟦img-2⟧ ⟦img-1⟧ ⟦img-3⟧',true),
      preview:cap.localPreview('private/small.png'),external:cap.localPreview('https://example.invalid/flag.jpg')??null,
      esc:escaped.restore(escaped.text)===table,escKind:escaped.images[0].kind,htmlRoundtrip:htmlCapture.restore(htmlCapture.text)===htmlSource,
      privateHtml:htmlCapture.text.includes('private.png')};
  },moduleUrl('ai-document-images'));
  expect(result.rows).toEqual([[2,'local',true],[6,'local',true],[6,'external',false]]);
  expect(result.plain).not.toMatch(/private\/|graph one|flag\.jpg|example.invalid/);
  expect(result.same).toBe(true);expect(result.missingDefinition).toContain('[fig]: <private/graph one.png>');
  expect([result.link,result.late,result.html,result.twice,result.wired,result.swapped]).toEqual(Array(6).fill(true));
  expect(result.lost).toBe(false);expect(result.partial).not.toContain('![');expect(result.code).toContain('<img src="sample">');
  expect(result.preview).toContain('moon-file.local');expect(result.external).toBe(null);
  expect(result.esc).toBe(true);expect(result.escKind).toBe('local');expect(result.htmlRoundtrip).toBe(true);expect(result.privateHtml).toBe(false);
});

test('tool intent and model binding control image / OCR scope; unreadable and capacity-limited defaults are reported',async({page})=>{
  await page.goto('/');
  const state=await page.evaluate(async ({url,endpoint})=>{
    const {documentFigureMode,prepareDocumentImages,imageServiceIdentity,captureDocumentImages}=await import(/* @vite-ignore */ url) as typeof import('../lib/ai-document-images');
    const cfg={endpoint,model:'deepseek-flash'},textModel={...cfg,model:'deepseek-v4-pro'},unknown={...cfg,endpoint:'https://fixture.invalid/v1/chat/completions'};
    const cap=captureDocumentImages(Array.from({length:12},(_,index)=>'图 '+(index+1)+' ![扫描结果](data:image/png;base64,YWJjZA==)').join('\n\n'),{markdown:true});
    const called:string[]=[];
    const capture={...cap,pixels:async(id:string)=>{called.push(id);if(id==='img-1')throw new Error();return new Blob(['fixture']);}};
    const signal=new AbortController().signal;
    const result=await prepareDocumentImages(capture,'summarize',cfg,{},signal);
    const big={...cap,pixels:async(id:string)=>new Blob([new Uint8Array(id==='img-1'?4*1024*1024:3*1024*1024)])};
    const bytes=await prepareDocumentImages(big,'summarize',cfg,{},signal);
    let error='';try{await prepareDocumentImages(capture,'summarize',cfg,{'img-1':{mode:'image'}},signal);}catch(cause){error=String(cause);}
    const fallback=await prepareDocumentImages(capture,'summarize',textModel,{'img-2':{mode:'ocr',text:'edited value'}},signal);
    const mode=(a:'custom:case'|'polish',prompt:string)=>documentFigureMode(cap.images[0],a,cfg,undefined,prompt);
    return {ids:result.images.map(x=>x.id),coverage:result.coverage,notes:result.notes.map(n=>n.text),called,error,large:bytes.coverage,
      fallback:fallback.notes[1].text,fallbackCount:fallback.images.length,
      intent:[mode('custom:case','仅统一标点'),mode('custom:case','核对图文并说明差异'),mode('polish','')],
      unknown:[documentFigureMode(cap.images[0],'summarize',unknown),documentFigureMode(cap.images[0],'summarize',unknown,{mode:'image',service:imageServiceIdentity(unknown)}),
        documentFigureMode(cap.images[0],'summarize',{...unknown,model:'replaced'},{mode:'image',service:imageServiceIdentity(unknown)})]};
  },{url:moduleUrl('ai-document-images'),endpoint});
  expect(state.ids).toEqual(['img-2','img-3','img-4','img-5','img-6','img-7','img-8','img-9']);
  expect(state.coverage[0]).toContain('图片未就绪');expect(state.coverage[9]).toContain('超过 8 张');
  expect(state.notes[9]).toContain('未附图片');expect(state.error).toMatch(/img-1.*图片未就绪/);
  expect(state.large[0]).toContain('超过 3 MiB');expect(state.large[3]).toContain('超过 6 MiB');
  expect(state.fallbackCount).toBe(0);expect(state.fallback).toContain('edited value');
  expect(state.intent).toEqual(['omit','image','omit']);expect(state.unknown).toEqual(['omit','image','omit']);
});

test('the real whole-document entry reviews pixels locally and sends just one explicitly scoped generation',async({page})=>{
  const sent:string[]=[];let outside=0;
  await page.route('https://example.invalid/**',route=>{outside++;return route.abort();});
  await page.route(endpoint,route=>{sent.push(route.request().postData()!);return route.fulfill({json:{choices:[{message:{role:'assistant',content:'看到了本次附图。'},finish_reason:'stop'}]}});});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=80;c.height=50;const ctx=c.getContext('2d')!;ctx.fillStyle='red';ctx.fillRect(0,0,80,50);return c.toDataURL();});
  const source='河岸曲线如图。\n\n![水位曲线]('+png+')\n\n![外部图](https://example.invalid/secret.png)\n\n![logo]('+png+')';
  await page.locator('input[data-open-files]').setInputFiles({name:'sample.md',mimeType:'text/markdown',buffer:Buffer.from(source)});
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  const workspace=await openDocumentWorkspace(page,'deepseek-flash');
  const scope=workspace.locator('.document-image-scope');await expect(scope).toContainText('本次仅发送文字');
  expect(outside).toBe(0);
  await scope.locator(':scope > summary').click();const row=scope.locator('li').first();await row.locator('summary').click();
  await row.getByRole('button',{name:'查看原图'}).click();await expect(row.locator('img')).toBeVisible();
  await row.getByRole('combobox').selectOption('omit');await expect(scope).toContainText('本次仅发送文字');
  await row.getByRole('combobox').selectOption('image');await expect(scope).toContainText('本次附图 1 / 3');
  await row.getByLabel('发送说明').check();
  expect(sent).toHaveLength(0);await workspace.getByRole('button',{name:'概括全文',exact:true}).click();
  expect(sent).toHaveLength(0);await workspace.getByRole('button',{name:'按此图片范围继续'}).click();
  await expect(workspace.locator('.ai-result')).toContainText('看到了本次附图。');expect(sent).toHaveLength(1);
  const content=JSON.parse(sent[0]).messages[1].content;
  expect(content[0].text).toContain('⟦img-1⟧');expect(content[0].text).toContain('水位曲线');expect(content[0].text).not.toMatch(/base64|example.invalid|secret.png|外部图|logo/);
  expect(content.filter((p:{type:string})=>p.type==='image_url')).toHaveLength(1);
  expect(outside).toBe(0);expect(sent[0]).not.toContain('secret.png');
});

test('智07 单图提取只发红图，不带邻句，关闭后蓝图必须重新确认',async({page})=>{
  const url='https://malo-figures.invalid/v1/chat/completions',requests:string[]=[],unexpected:string[]=[];
  await page.route(/^https:/,route=>{unexpected.push(route.request().url());return route.abort();});
  await page.route(url,route=>{
    requests.push(route.request().postData()!);
    return route.fulfill({json:{choices:[{message:{content:'红图提取结果。'},finish_reason:'stop'}]}});
  });
  page.on('pageerror',error=>{throw error});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const [red,blue]=await page.evaluate(async({src,url})=>{
    const {configureAiService}=await import(/* @vite-ignore */src) as typeof import('../lib/ai-service');
    await configureAiService({endpoint:url,model:'figure-model'},'fixture-only');
    return ['red','blue'].map(color=>{
      const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
      const ctx=canvas.getContext('2d')!;ctx.fillStyle=color;ctx.fillRect(0,0,160,90);
      return canvas.toDataURL();
    });
  },{src:moduleUrl('ai-service'),url});
  const source=['# 样图记录','未选的前句','![红色样图]('+red+')','隔壁的私人说明','![蓝色样图]('+blue+')'].join('\n\n');
  await page.locator('input[data-open-files]').setInputFiles({name:'样图.md',mimeType:'text/markdown',buffer:Buffer.from(source)});
  const task=page.getByRole('dialog',{name:'图片 AI',exact:true});
  const close=task.getByRole('button',{name:'关闭',exact:true});
  const image=(name:string)=>page.locator('article.markdown-body:visible img[alt="'+name+'"]');
  async function open(name:string){
    await image(name).hover();
    await page.getByRole('group',{name:'图片工具'}).getByRole('button',{name:'图片 AI'}).click();
    await expect(task.locator('figure img')).toHaveAttribute('alt',new RegExp(name));
  }
  await open('红色样图');
  await task.getByRole('button',{name:'提取图中文字'}).click();
  expect(requests).toHaveLength(0);
  await task.getByRole('button',{name:/发送图片$/}).click();
  await expect.poll(()=>[requests.length,...unexpected]).toEqual([1]);
  await expect(task.locator('.image-ai-result')).toContainText('红图提取结果。');
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toMatch(/未选的前句|隔壁的私人说明|蓝色样图|样图\.md/);
  const parts=JSON.parse(requests[0]).messages[1].content;
  expect(parts).toEqual([
    {type:'image_url',image_url:{url:expect.stringMatching(/^data:image\/png;base64,/) }},
    {type:'text',text:expect.stringContaining('逐字提取图中文字')},
  ]);
  const pixel=await page.evaluate(async data=>{
    const img=new Image();img.src=data;await img.decode();
    const ctx=document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(img,0,0);return Array.from(ctx.getImageData(1,1,1,1).data);
  },parts[0].image_url.url);
  expect(pixel).toEqual([255,0,0,255]);
  await close.click();
  await open('蓝色样图');
  await expect(task.locator('.image-ai-result')).toHaveCount(0);
  await expect(task.getByRole('button',{name:'描述画面'})).toHaveAttribute('aria-pressed','true');
  await task.getByRole('button',{name:'提取图中文字'}).click();
  await expect(task.getByRole('button',{name:/发送图片$/})).toBeEnabled();
  await close.click();
  await expect(task).toBeHidden();
  await expect(image('蓝色样图')).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const {imported}=await readLibrary(page);
  expect(imported).toHaveLength(1);expect(imported[0].content).toBe(source);expect(imported[0].draft).toBeFalsy();
  expect(requests).toHaveLength(1);expect(unexpected).toEqual([]);
});

test('offline OCR on the document itself requires reviewed text and sends it once to a text model',async({page},info)=>{
  test.setTimeout(120000);
  const sent:string[]=[];await page.route(endpoint,route=>{sent.push(route.request().postData()!);return route.fulfill({json:{choices:[{message:{role:'assistant',content:'本次已采用核对词。'},finish_reason:'stop'}]}});});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.getByRole('button',{name:'Malo',exact:true}).click();await page.getByRole('menuitem',{name:'识别图片',exact:true}).click();
  const quick=page.getByRole('dialog',{name:'识别图片',exact:true});await quick.getByRole('button',{name:'检查本地组件'}).click();
  const settings=page.getByRole('region',{name:'文档增强',exact:true}),enabled=settings.getByRole('switch',{name:'基础离线 OCR',exact:true});
  if(!await enabled.isChecked())await enabled.check();
  await settings.getByRole('button',{name:'准备本地组件'}).click();
  await expect(settings).toContainText('本地组件已校验，任务开始时按需加载。',{timeout:60000});
  await settings.getByRole('button',{name:'返回图片识别'}).click();await quick.getByRole('button',{name:'关闭',exact:true}).last().click();
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=700;c.height=150;const ctx=c.getContext('2d')!;
    ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='black';ctx.font='bold 60px Arial';ctx.fillText('MALO RIVER 212',25,95);return c.toDataURL();});
  await page.locator('input[data-open-files]').setInputFiles({name:'sample.md',mimeType:'text/markdown',buffer:Buffer.from('观察记录\n\n![扫描记录]('+png+')')});
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  const workspace=await openDocumentWorkspace(page,'deepseek-v4-pro');
  await workspace.getByRole('button',{name:'概括全文',exact:true}).click();const scope=workspace.locator('.document-image-scope');
  await expect(scope).toHaveAttribute('open','');await expect(scope).toContainText('当前模型无法读取图片');
  const row=scope.locator('li').first();await row.locator('summary').click();await row.getByRole('button',{name:'使用离线 OCR'}).click();
  const review=row.getByRole('textbox',{name:'核对识别文字'});await expect(review).toHaveValue(/MALO RIVER 212/i,{timeout:60000});
  const reviewedText='Reviewed river figure 212'.padEnd(12000,'R');
  await review.fill(reviewedText+'X');
  await expect(row.getByRole('button',{name:'使用核对文字'})).toBeDisabled();
  await review.fill(reviewedText+'\n');await row.getByRole('button',{name:'使用核对文字'}).click();await expect(row.locator('summary')).toContainText('仅含核对文字');
  await workspace.screenshot({path:info.outputPath('document-ocr-reviewed.png')});
  expect(sent).toHaveLength(0);await workspace.getByRole('button',{name:'按此图片范围继续',exact:true}).click();
  await expect(workspace.locator('.ai-result')).toContainText('本次已采用核对词。');expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]).messages[1].content).toContain('Reviewed river figure 212');expect(sent[0]).not.toMatch(/base64|image_url|MALO RIVER 212/);
});
