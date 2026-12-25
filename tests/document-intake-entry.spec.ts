import { test,expect,type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { chooseTheme } from './support/actions';
const output=resolve('output/2026-10-10-document-intake');
const errors=new WeakMap<Page,string[]>();
test.beforeEach(({page})=>{const list:string[]=[];errors.set(page,list);page.on('pageerror',error=>list.push(error.message));});
test.afterEach(({page})=>expect(errors.get(page)).toEqual([]));
test.beforeAll(async()=>{await mkdir(output,{recursive:true});});
async function setup(page:Page){
  await page.addInitScript(()=>{
    const listeners=new Set<(event:MessageEvent)=>void>();
    const state={messages:[] as string[],emit:(data:unknown)=>listeners.forEach(listener=>listener({data} as MessageEvent))};
    Object.assign(window,{intakeBridge:state,chrome:{webview:{addEventListener:(_name:string,fn:(event:MessageEvent)=>void)=>listeners.add(fn),removeEventListener:(_name:string,fn:(event:MessageEvent)=>void)=>listeners.delete(fn),postMessage:(message:string)=>state.messages.push(message)}}});
  });
  await page.route('**/__intake-fixture__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Intake fixture</title>'}));
  await page.goto('/__intake-fixture__');
  const png=await page.evaluate(async()=>{
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'old',name:'旧资料.md',content:'# 旧资料\n原稿保持',draft:'# 旧资料\n旧工作稿',origin:'本地导入',addedAt:1}],activeId:'old'}));
    const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=260;const ctx=canvas.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,1000,260);ctx.fillStyle='black';ctx.font='48px Arial';ctx.fillText('MALO SAFE ORIGINAL 2026',30,85);ctx.fillText('Offline recognition task.',30,165);
    const bytes=await new Promise<Blob>(done=>canvas.toBlob(blob=>done(blob!),'image/png'));return Array.from(new Uint8Array(await bytes.arrayBuffer()));
  });
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');return Buffer.from(png);
}
async function readOriginal(page:Page,file:string|{name:string;mimeType:string;buffer:Buffer}){
  await page.getByRole('button',{name:'文件',exact:true}).click();const choosing=page.waitForEvent('filechooser');await page.getByRole('menuitem',{name:'读入图片或 PDF',exact:true}).click();await (await choosing).setFiles(file);
  await expect(page.getByRole('complementary',{name:'原件识别任务'})).toContainText('原件已保存，尚未识别');await expect(page.locator('.ProseMirror')).toHaveCount(1);await expect(page.locator('.original-page-image img')).toBeVisible();
}
async function componentSettings(page:Page){
  await page.getByRole('complementary',{name:'原件识别任务'}).getByRole('button',{name:'识别原件',exact:true}).click();
  await page.getByRole('dialog',{name:'识别原件',exact:true}).getByRole('button',{name:'检查本地组件',exact:true}).click();
  await expect(page.locator('.settings-window')).toBeVisible();await expect(page.getByRole('region',{name:'文档增强'})).toBeVisible();
}
async function prepareAndReturn(page:Page){
  const section=page.getByRole('region',{name:'文档增强'});await section.getByRole('button',{name:/^(准备本地组件|重试准备)$/}).click();await expect(section).toContainText('本地组件已校验，任务开始时按需加载。',{timeout:60000});await section.getByRole('button',{name:'返回原任务'}).click();
  await expect(page.getByRole('dialog',{name:'识别原件',exact:true})).toBeVisible();
}
async function mode(page:Page,name:string){await page.getByRole('button',{name:'视图',exact:true}).click();await page.getByRole('menuitem',{name,exact:true}).click();}

test('formal PNG intake, missing preparation and explicit retry, real offline OCR, approval, save and reopen preserve existing drafts',async({page})=>{
  test.setTimeout(120000);const png=await setup(page);await readOriginal(page,{name:'实际图片.png',mimeType:'image/png',buffer:png});
  const imported=await readLibrary(page);expect(imported.imported[0].draft).toBe('# 旧资料\n旧工作稿');expect(imported.imported[1].structured!.saved!.content.blocks).toEqual([]);
  await componentSettings(page);await page.route('**/ocr/v7-fast/js/worker.min.js',route=>route.fulfill({status:404,body:'missing'}));
  await page.getByRole('region',{name:'文档增强'}).getByRole('button',{name:'准备本地组件'}).click();await expect(page.getByRole('region',{name:'文档增强'})).toContainText('本地组件文件缺失');expect(page.workers()).toHaveLength(0);
  await page.unroute('**/ocr/v7-fast/js/worker.min.js');await prepareAndReturn(page);await page.getByRole('dialog',{name:'识别原件',exact:true}).getByRole('button',{name:'开始识别'}).click();
  await expect.poll(async()=>(await readLibrary(page)).imported.find(doc=>doc.name==='实际图片.png')?.recognition?.task?.state,{timeout:60000}).toBe('completed');
  await expect.poll(()=>page.workers().length).toBe(0);const candidates=(await readLibrary(page)).imported[1];expect(candidates.structured!.saved!.content.blocks).toEqual([]);expect(candidates.recognition!.candidates![0].rawText).toContain('MALO SAFE ORIGINAL 2026');
  await page.getByRole('button',{name:'生成校订稿',exact:true}).click();await expect(page.locator('.ProseMirror')).toHaveCount(1);await expect(page.locator('.ProseMirror')).toContainText('MALO SAFE ORIGINAL');
  const draft=(await readLibrary(page)).imported[1];expect(draft.structured!.working!.content.blocks.every(block=>block.review==='unreviewed')).toBe(true);expect(draft.recognition!.accepted).toHaveLength(1);
  await page.keyboard.press('Control+s');await expect(page.getByRole('button',{name:'保存校订稿到资料库 · Ctrl+S',exact:true})).toContainText('校订稿已保存');
  const saved=await readLibrary(page);expect(saved.imported[1].structured!.working).toBeNull();expect(saved.imported[0].draft).toBe('# 旧资料\n旧工作稿');
  await page.screenshot({path:resolve(output,'png-proofread-wide.png')});await page.reload();await expect(page.locator('.ProseMirror')).toContainText('MALO SAFE ORIGINAL');expect((await readLibrary(page)).imported[1].recognition!.task!.state).toBe('completed');
});

test('formal PDF uses digital text without an OCR worker; shared modes, narrow ink layout and Markdown comparison remain usable',async({page})=>{
  test.setTimeout(120000);await setup(page);await readOriginal(page,resolve('tests/fixtures/original-source/unicode.pdf'));await componentSettings(page);await prepareAndReturn(page);
  const created:string[]=[];page.on('worker',worker=>created.push(worker.url()));await page.getByRole('dialog',{name:'识别原件',exact:true}).getByRole('button',{name:'开始识别'}).click();await expect.poll(async()=>(await readLibrary(page)).imported[1].recognition?.task?.state).toBe('completed');
  const result=(await readLibrary(page)).imported[1].recognition!.candidates![0];expect(result.method).toBe('digital-text');expect(created.filter(url=>url.includes('/ocr/'))).toEqual([]);
  await page.getByRole('button',{name:'生成校订稿',exact:true}).click();await expect(page.locator('.ProseMirror')).toContainText(result.rawText.split('\n')[0]);
  for(const name of ['阅读校订稿','编辑校订稿','原件与稿校对']){await mode(page,name);await expect(page.locator('.ProseMirror')).toHaveCount(1);}
  await chooseTheme(page,'墨青');await page.setViewportSize({width:480,height:800});await expect(page.locator('.structured-narrow-tabs')).toBeVisible();await page.getByRole('button',{name:'校订稿',exact:true}).click();await expect(page.locator('.ProseMirror')).toBeVisible();await page.getByRole('button',{name:'原件',exact:true}).click();await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.getByRole('complementary',{name:'原件识别任务'}).getByRole('button',{name:'继续识别',exact:true}).isDisabled().then(disabled=>expect(disabled).toBe(true));
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:resolve(output,'pdf-proofread-480-ink.png')});
  await page.setViewportSize({width:1440,height:1000});await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({name:'第二篇.md',mimeType:'text/markdown',buffer:Buffer.from('# 第二篇\n普通正文')});await page.locator('#library-trigger').click();await page.locator('[data-row-key="d:old"]').click();await expect(page.locator('.structured-proofreading-workspace')).toHaveCount(0);await page.getByRole('button',{name:'双文档对照',exact:true}).click();await expect(page.locator('.comparison-reader')).toBeVisible();expect((await readLibrary(page)).imported[0].draft).toBe('# 旧资料\n旧工作稿');
});

test('native close request cancels an active task before durable approval, preserves original and old draft, and reopen never auto resumes',async({page})=>{
  test.setTimeout(120000);const png=await setup(page);await readOriginal(page,{name:'关闭中图片.png',mimeType:'image/png',buffer:png});await componentSettings(page);await prepareAndReturn(page);
  let release!:()=>void;const held=new Promise<void>(done=>{release=done;});let arrived=false;
  await page.route('**/ocr/v7-fast/js/worker.min.js',async route=>{arrived=true;await held;await route.continue().catch(()=>{});});
  await page.getByRole('dialog',{name:'识别原件',exact:true}).getByRole('button',{name:'开始识别'}).click();await expect.poll(()=>arrived).toBe(true);
  await page.evaluate(()=>{(window as unknown as {intakeBridge:{emit:(data:unknown)=>void}}).intakeBridge.emit({type:'close-request'});});
  await expect(page.locator('.unsaved-dialog')).toBeVisible();release();await page.locator('.unsaved-dialog').getByRole('button',{name:'保留草稿',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {intakeBridge:{messages:string[]}}).intakeBridge.messages.includes('close-approved'))).toBe(true);
  const final=await readLibrary(page);expect(final.imported[0].draft).toBe('# 旧资料\n旧工作稿');expect(final.imported[1].recognition!.task!.state).toBe('cancelled');expect(final.imported[1].recognition!.candidates).toEqual([]);await expect.poll(()=>page.workers().length).toBe(0);
  await page.unroute('**/ocr/v7-fast/js/worker.min.js');await page.reload();await expect(page.getByRole('complementary',{name:'原件识别任务'})).toContainText('识别任务可继续');expect((await readLibrary(page)).imported[1].recognition!.task!.state).toBe('cancelled');expect(page.workers()).toHaveLength(0);
});
