import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { seedOriginalReading } from './support/original-reading-fixture';
import { scanPdf, copyRestrictedPdf } from './support/original-source-fixtures.mjs';
import { DEFAULT_AI_TOOLS } from '../lib/ai-tools';

const output = resolve('output/2026-12-02-image-ai');
const completion = { choices:[{message:{role:'assistant',content:'已读取框选像素。'},finish_reason:'stop'}] };
const deepseek = 'https://api.deepseek.com/chat/completions';
const dialog = (page: Page) => page.getByRole('dialog',{name:'图片 AI',exact:true});
async function configure(page: Page, model: string, endpoint=deepseek) {
  await page.evaluate(async ({model, endpoint, url}) => {
    const service = await import(/* @vite-ignore */ url) as typeof import('../lib/ai-service');
    await service.configureAiService({model,endpoint},'image-fixture-no-account');
  }, { model, endpoint, url:'/@fs/'+resolve('lib/ai-service.ts').replace(/\\/g,'/') });
}
async function quickImage(page: Page) {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width=1000; canvas.height=200;
    const ctx=canvas.getContext('2d')!; ctx.fillStyle='white'; ctx.fillRect(0,0,1000,200);
    ctx.fillStyle='black'; ctx.font='bold 50px Arial';ctx.fillText('MALO SAMPLE 123',30,105);
    ctx.fillStyle='red'; ctx.fillRect(500,0,500,200);
    return [...new Uint8Array(await (await new Promise<Blob>(ok=>canvas.toBlob(blob=>ok(blob!)))).arrayBuffer())];
  });
  await page.getByRole('button',{name:'文件',exact:true}).click();
  await page.getByRole('menuitem',{name:'识别图片',exact:true}).click();
  const quick=page.getByRole('dialog',{name:'识别图片',exact:true});
  await quick.getByLabel('选择图片',{exact:true}).setInputFiles({name:'private-source-name.png',mimeType:'image/png',buffer:Buffer.from(bytes)});
  await expect(quick.locator('.original-page-image img')).toBeVisible();
  return quick;
}

test('visible crop, unconfigured return, question and explicit image send use identical pixels',async({page})=>{
  test.setTimeout(100000);
  const requests: {body:string}[]=[];
  await page.route(deepseek,route=>{requests.push({body:route.request().postData()!});return route.fulfill({json:completion});});
  const quick=await quickImage(page);
  await quick.getByRole('checkbox',{name:'只识别框选区域'}).check();
  await expect(quick.getByRole('button',{name:'图片 AI'})).toBeDisabled();
  await quick.getByRole('spinbutton',{name:'宽度 %'}).fill('50');
  await quick.getByRole('spinbutton',{name:'左侧 %'}).fill('50');
  await quick.getByRole('button',{name:'图片 AI'}).click();
  const task=dialog(page);
  await task.getByRole('button',{name:'就此图提问'}).click();
  await task.getByRole('textbox',{name:'你的问题'}).fill('这个区域是什么颜色？');
  await task.getByRole('button',{name:'配置 AI 服务'}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await settings.getByRole('button',{name:'取消',exact:true}).click();
  await expect(task.getByRole('textbox',{name:'你的问题'})).toHaveValue('这个区域是什么颜色？');
  await task.getByRole('button',{name:'配置 AI 服务'}).click();
  await settings.getByLabel('AI API 凭据',{exact:true}).fill('image-fixture-no-account');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  await expect(task.getByRole('button',{name:'发送图片',exact:true})).toBeEnabled();
  expect(requests).toHaveLength(0);
  await task.getByRole('button',{name:'发送图片',exact:true}).click();
  await expect(task.locator('.image-ai-result')).toHaveText('已读取框选像素。');
  expect(requests).toHaveLength(1);
  expect(requests[0].body).not.toContain('private-source-name');expect(requests[0].body).not.toContain('image-fixture-no-account');
  const content=JSON.parse(requests[0].body).messages[1].content;
  expect(content[1].text).toBe('这个区域是什么颜色？');
  const compare=await task.locator('figure img').evaluate(async(el,url)=>{
    const blob=await (await fetch((el as HTMLImageElement).src)).blob();
    const sent=await (await fetch(url)).blob();
    const raster=await createImageBitmap(sent), canvas=document.createElement('canvas');
    canvas.width=raster.width; canvas.height=raster.height;const ctx=canvas.getContext('2d')!;
    ctx.drawImage(raster,0,0);const pixel=[...ctx.getImageData(2,2,1,1).data],width=raster.width,height=raster.height;raster.close();
    const hash=async(b:Blob)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await b.arrayBuffer()))].join(',');
    return {same:await hash(blob)===await hash(sent),pixel,width,height};
  },content[0].image_url.url);
  expect(compare.same).toBe(true);expect(compare.pixel).toEqual([255,0,0,255]); expect(compare.width/compare.height).toBeCloseTo(2.5,1);
  await mkdir(output,{recursive:true});await task.screenshot({path:resolve(output,'quick-crop-question.png')});
});

test('text model preserves question, unknown endpoint requires explicit attempt and distinguishes image rejection',async({page})=>{
  const endpoint='https://private-fixture.invalid/v1/chat/completions'; let sent=0;
  await page.route(endpoint,route=>{sent++;return route.fulfill({status:400,json:{error:{message:'Model does not support image inputs'}}});});
  const quick=await quickImage(page); await configure(page,'deepseek-v4-pro');
  await quick.getByRole('button',{name:'图片 AI'}).click();const task=dialog(page);
  await task.getByRole('button',{name:'就此图提问'}).click();
  await task.getByLabel('你的问题').fill('曲线从哪里开始？');
  await expect(task.getByText('当前模型无法读取图片',{exact:true})).toBeVisible();
  await expect(task.getByRole('button',{name:'发送图片'})).toBeDisabled();
  await configure(page,'deepseek-flash',endpoint);
  await expect(task.getByRole('textbox',{name:'你的问题'})).toHaveValue('曲线从哪里开始？');
  await expect(task.getByText('尚未确认此型号在当前服务能否读取图片。')).toBeVisible();expect(sent).toBe(0);
  await task.getByRole('button',{name:'尝试发送图片'}).click();
  await expect(task.getByText('当前模型无法读取图片',{exact:true})).toBeVisible();expect(sent).toBe(1);
  await task.getByRole('button',{name:'翻译图中文字',exact:true}).click();await expect(task.getByRole('button',{name:'使用离线 OCR'})).toBeVisible();
});

test('real local OCR on a text-only model sends only edited OCR text after a second action',async({page})=>{
  test.setTimeout(120000);
  const requests:string[]=[];
  await page.route(deepseek,route=>{requests.push(route.request().postData()!); return route.fulfill({json:completion});});
  const quick=await quickImage(page);
  await quick.getByRole('button',{name:'检查本地组件'}).click();
  const section=page.getByRole('region',{name:'文档增强',exact:true});
  if(!await section.getByRole('switch',{name:'基础离线 OCR',exact:true}).isChecked()) await section.getByRole('switch',{name:'基础离线 OCR',exact:true}).check();
  await section.getByRole('button',{name:'准备本地组件'}).click();
  await expect(section).toContainText('本地组件已校验，任务开始时按需加载。',{timeout:60000});
  await section.getByRole('button',{name:'返回图片识别'}).click();
  await quick.getByRole('button',{name:'图片 AI'}).click(); const task=dialog(page);
  await task.getByRole('button',{name:'配置 AI 服务'}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await settings.getByLabel('选择模型',{exact:true}).selectOption('deepseek-v4-pro');
  await settings.getByLabel('AI API 凭据',{exact:true}).fill('image-fixture-no-account');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  await task.getByRole('button',{name:'翻译图中文字'}).click();await task.getByRole('button',{name:'使用离线 OCR'}).click();
  await expect(task.getByRole('textbox',{name:'核对识别文字'})).toHaveValue(/MALO SAMPLE 123/i,{timeout:60000});expect(requests).toHaveLength(0);
  const reviewedText='R'.repeat(12000);
  const reviewedField=task.getByRole('textbox',{name:'核对识别文字'});
  await reviewedField.fill(reviewedText+'X');
  await expect(task.getByRole('button',{name:'只发送已核对文字'})).toBeDisabled();
  await reviewedField.fill(reviewedText+'\n');
  await task.getByRole('button',{name:'只发送已核对文字'}).click();await expect(task.locator('.image-ai-result')).toBeVisible();
  expect(requests).toHaveLength(1);expect(JSON.parse(requests[0]).messages[1].content).toBe(reviewedText);
  expect(requests[0]).not.toContain('image_url');expect(requests[0]).not.toContain('base64');
  const prompt=DEFAULT_AI_TOOLS.find(tool=>tool.id==='translate')!.prompt;
  expect(JSON.parse(requests[0]).messages[0].content).toContain(prompt);
  await task.getByRole('button',{name:'关闭',exact:true}).click();
  await quick.getByRole('button',{name:'图片 AI'}).click();
  await task.getByRole('button',{name:/^选择模型/}).click();
  await page.getByRole('button',{name:'管理 AI 服务',exact:true}).click();
  await settings.getByLabel('选择模型',{exact:true}).selectOption('deepseek-flash');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  await task.getByRole('button',{name:'翻译图中文字'}).click();
  await task.getByRole('button',{name:'发送图片',exact:true}).click();
  await expect(task.locator('.image-ai-result')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(JSON.parse(requests[1]).messages[1].content).toContainEqual({type:'text',text:prompt});
});

test('PDF original page selection sends the displayed page only and keeps the manuscript',async({page})=>{
  const requests:string[]=[];await page.route(deepseek,route=>{requests.push(route.request().postData()!);return route.fulfill({json:completion});});
  await seedOriginalReading(page); await configure(page,'deepseek-flash');
  const original=page.locator('.original-page-view'), before=await page.locator('.ProseMirror').innerText();
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await original.getByRole('button',{name:'图片 AI'}).click();
  const task=dialog(page); await expect(task.locator('figcaption')).toContainText('原页 2');
  expect(requests).toHaveLength(0);await task.getByRole('button',{name:'提取图中文字'}).click();
  await task.getByRole('button',{name:'发送图片',exact:true}).click();await expect(task.locator('.image-ai-result')).toBeVisible();
  expect(requests).toHaveLength(1);expect(requests[0]).toContain('data:image/png;base64,');expect(requests[0]).not.toContain('application/pdf');
  await task.getByRole('button',{name:'关闭',exact:true}).click();expect(await page.locator('.ProseMirror').innerText()).toBe(before);
});

test('scan-only PDF keeps its original region in the image review',async({page})=>{
  const rgb=Buffer.alloc(300*400*3,255);
  for(let y=0;y<400;y++)for(let x=0;x<150;x++)rgb[(y*300+x)*3+1]=0;
  await seedOriginalReading(page,{pdf:[...scanPdf(rgb,300,400)],pageCount:1});
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','unavailable');
  await page.getByRole('button',{name:'区域重识别'}).click();
  await expect(page.getByRole('button',{name:'图片 AI'})).toBeDisabled();
  await page.getByRole('spinbutton',{name:'宽度 %'}).fill('50');
  await page.getByRole('button',{name:'图片 AI'}).click();await expect(dialog(page).locator('figcaption')).toContainText('原页 1 · 框选区域');
  const pixels=await dialog(page).locator('figure img').evaluate(async(el)=>{
    const b=await createImageBitmap(await (await fetch((el as HTMLImageElement).src)).blob());
    const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;
    const ctx=canvas.getContext('2d')!;ctx.drawImage(b,0,0,1,1);const pixel=[...ctx.getImageData(0,0,1,1).data];b.close();return pixel;
  });
  expect(pixels[0]).toBe(255);expect(pixels[1]).toBeLessThan(10);expect(pixels[2]).toBe(255);
});

test('copy-restricted original stays view-only',async({page})=>{
  await seedOriginalReading(page,{pdf:[...copyRestrictedPdf()],pageCount:1});
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state','copy-denied');
  await expect(page.locator('.original-page-view').getByRole('button',{name:'图片 AI'})).toHaveCount(0);
});

test('document image viewer reads only its selected native relative asset via the existing document bridge',async({page})=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=';
  await page.route('https://moon-file.local/image?**',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}));
  await page.addInitScript(({png})=>{
    const doc={id:'example',name:'sample.md',content:'# Sample\n\n![红图](red.png)',origin:'本地导入',addedAt:1,sourceKind:'local',encoding:'utf-8',fileVersion:'v1',filePath:'D:/fixture/sample.md',assetRoot:'D:/fixture'};
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[doc],activeId:doc.id}));
    const events=new Set<(event:{data:unknown})=>void>();
    const requests:{operation:string;path?:string;link?:string}[]=[];
    Object.assign(window,{imageReadFixture:requests, chrome:{webview:{
      addEventListener:(_:string,fn:(e:{data:unknown})=>void)=>events.add(fn),removeEventListener:(_:string,fn:(e:{data:unknown})=>void)=>events.delete(fn),
      postMessage:(value:string)=>{
        if (!/^(ai|file):/.test(value)) return;
        const msg=JSON.parse(value.slice(value.indexOf(':')+1));
        requests.push({operation:msg.operation,path:msg.path,link:msg.link});
        const result=msg.operation==='read-image'?{content:'',dataUrl:'data:image/png;base64,'+png}
          :msg.operation==='status'?{configured:false,config:null,profiles:[],credentialStorage:'windows-protected'}
          :msg.operation==='stat'?{exists:true,filePath:doc.filePath,fileVersion:doc.fileVersion}:null;
        queueMicrotask(()=>events.forEach(fn=>fn({data:{type:value.startsWith('ai:')?'ai-result':'file-result',ok:!!result,result,requestId:msg.requestId}})));
      }
    }}});
  },{png});
  await page.goto('/'); await page.getByRole('button',{name:'查看图片 红图'}).click();
  const viewer=page.getByRole('dialog',{name:'图片查看',exact:true});
  await viewer.getByRole('button',{name:'图片 AI'}).click();
  await expect(dialog(page).locator('figure img')).toBeVisible();
  await expect(dialog(page).getByRole('button',{name:'配置 AI 服务'})).toBeVisible();
  const reads=await page.evaluate(()=>(window as unknown as {imageReadFixture:{operation:string;path:string;link:string}[]}).imageReadFixture);
  const assets=reads.filter(item=>item.operation==='read-image');
  expect(assets).toHaveLength(1); expect(assets[0].path).toBe('D:/fixture/sample.md');
  expect(new URL(assets[0].link).searchParams.get('path')).toBe('D:/fixture/red.png');
  expect(reads.filter(item=>item.operation==='image')).toHaveLength(0);
});
