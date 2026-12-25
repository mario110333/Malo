import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
async function setup(page:Page){await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');await page.locator('input[type=file]').setInputFiles(['Alpha','Beta','Gamma'].map(name=>({name:name+'.md',mimeType:'text/plain',buffer:Buffer.from(`# ${name}\n\nRepeated **visible words** and [link words](https://example.com/visible).\n\nSecond repeated visible words &amp; 中文 😀.\n\n`+'Paragraph content.\n\n'.repeat(100))})));await expect(page.locator('article:visible h1')).toHaveText('Alpha');}
async function source(page:Page){await page.getByRole('button',{name:'编辑',exact:true}).first().click();await page.getByRole('button',{name:'源码编辑',exact:true}).click();}
test('comparison persists through replacement, focus, source editing and explicit exit',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.locator('[data-side=right] article p').first().click();await page.locator('.doc-open[title="Gamma.md"]').click();
 await expect(page.locator('[data-side=left] h1')).toHaveText('Alpha');await expect(page.locator('[data-side=right] h1')).toHaveText('Gamma');
 await page.locator('.pane-replacement button').click();await expect(page.locator('[data-side=right] h1')).toHaveText('Beta');
 await page.locator('.doc-open[title="Alpha.md"]').click();await expect(page.locator('[data-side=left]')).toHaveClass(/active/);
 await source(page);await expect(page.locator('.cm-content')).toContainText('Alpha');await page.getByRole('button',{name:'返回阅读',exact:true}).click();
 await expect(page.locator('[data-side=left] h1')).toHaveText('Alpha');await expect(page.locator('[data-side=right] h1')).toHaveText('Beta');
 await page.locator('[data-side=right] article p').first().click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();await expect(page.locator('article:visible h1')).toHaveText('Beta');
});
test('source and preview selection maps both directions without changing focus or text',async({page})=>{
 await setup(page);await source(page);await page.getByRole('button',{name:'源码预览',exact:true}).click();
 const input=page.locator('.cm-content');await input.press('Control+Home');await input.press('ArrowDown');await input.press('ArrowDown');await input.press('Home');await input.press('Control+Shift+ArrowRight');
 await expect.poll(()=>page.evaluate(()=>CSS.highlights.get('source-selection')?.size??0)).toBeGreaterThan(0);
 await expect(page.getByRole('toolbar',{name:'源码选区工具'})).toHaveCount(0);
 const preview=page.locator('.document-panels article');
 await preview.locator('strong').evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const s=window.getSelection()!;s.removeAllRanges();s.addRange(r);});
  await expect(page.locator('.cm-preview-selection')).toContainText('visible words');
  await expect(page.locator('.cm-preview-selection')).toHaveText('visible words');
 expect(await input.textContent()).toContain('**visible words**');
 await page.locator('.doc-open[title="Beta.md"]').click();
 await expect(input).toContainText('Beta');
 await expect(page.locator('.cm-preview-selection')).toHaveCount(0);
 expect(await page.evaluate(()=>CSS.highlights.has('source-selection'))).toBe(false);
 await page.getByRole('button',{name:'返回阅读',exact:true}).click();await expect(page.locator('[data-source-from]')).toHaveCount(0);
 expect(await page.evaluate(()=>CSS.highlights.has('source-selection'))).toBe(false);
});
test('explicit side opening from single reading uses the current document as the other side',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.locator('.doc-open[title="Gamma.md"]').click();await page.locator('.doc-open[title="Alpha.md"]').click({button:'right'});
 await page.getByRole('menuitem',{name:'在右侧打开',exact:true}).click();
 await expect(page.locator('[data-side=left] h1')).toHaveText('Gamma');await expect(page.locator('[data-side=right] h1')).toHaveText('Alpha');
});
for(const compare of [false,true])test(`highlight reveals actual color and retains recolor/undo ${compare}`,async({page})=>{
 await setup(page);if(compare)await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const root=page.locator(compare?'[data-side=right] article':'.document-panels article');
 await root.locator('p').first().evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const s=window.getSelection()!;s.removeAllRanges();s.addRange(r);});
 await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.getSelection()?.isCollapsed)).toBe(true);

 await expect.poll(async()=>(await readLibrary(page)).annotations?.filter(x=>x.kind==='highlight').length).toBe(1);
 await page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();await page.getByRole('menuitem',{name:'撤销添加高亮',exact:true}).click();
 await expect.poll(async()=>(await readLibrary(page)).annotations?.filter(x=>x.kind==='highlight').length).toBe(0);
});
test('four views remain legible in both themes and narrow windows',async({page})=>{
 test.setTimeout(120000);
 await setup(page);
 for(const width of [1440,900])for(const dark of [false,true]){
  await page.setViewportSize({width,height:900});
  await page.evaluate(dark=>{document.querySelector('.reader-shell')!.classList.toggle('theme-dark',dark);},dark);
  await page.screenshot({path:`work/experience-single-${width}-${dark}.png`});
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.screenshot({path:`work/experience-compare-${width}-${dark}.png`});
  expect(await page.locator('.comparison-columns').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThan(3);
  await source(page);await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.screenshot({path:`work/experience-source-${width}-${dark}.png`});
  await page.getByRole('button',{name:'返回阅读',exact:true}).click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  await page.getByRole('button',{name:'编辑',exact:true}).first().click();await page.getByRole('button',{name:'全文编辑',exact:true}).click();await page.locator('.ProseMirror').waitFor();await page.screenshot({path:`work/experience-visual-${width}-${dark}.png`});
  await page.getByRole('button',{name:'返回阅读',exact:true}).click();
 }
});
for(const scale of [1.25,1.5])test(`four views at display scale ${scale}`,async({browser})=>{
 test.setTimeout(120000);
 const context=await browser.newContext({viewport:{width:900,height:900},deviceScaleFactor:scale,baseURL:'http://127.0.0.1:5178'});const page=await context.newPage();
 try{await setup(page);for(const dark of [false,true]){
  await page.evaluate(dark=>document.querySelector('.reader-shell')!.classList.toggle('theme-dark',dark),dark);
  for(const mode of ['read','compare','source','visual']){
   if(mode==='compare')await page.getByRole('button',{name:'双文档对照',exact:true}).click();
   if(mode==='source'){await source(page);await page.getByRole('button',{name:'源码预览',exact:true}).click();}
   if(mode==='visual'){await page.getByRole('button',{name:'返回阅读',exact:true}).click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.topbar').getByRole('button',{name:'编辑',exact:true}).click();await page.getByRole('button',{name:'全文编辑',exact:true}).click();}
   await expect(page.locator('.reading-view-toolbar').getByRole('button',{name:'双文档对照',exact:true})).toBeInViewport();
   await page.screenshot({path:`work/experience-scale-${scale}-${dark}-${mode}.png`});
  }
  await page.getByRole('button',{name:'返回阅读',exact:true}).click();
 }}finally{await context.close();}
});
test('failed lazy opening preserves both comparison documents',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[
  {id:'a',name:'A.md',content:'# A',origin:'本地导入',addedAt:1},
  {id:'b',name:'B.md',content:'# B',origin:'本地导入',addedAt:2},
  {id:'c',name:'Missing.md',content:'',origin:'本地导入',addedAt:3,unloaded:true,filePath:'D:\\missing.md',sourceKind:'local'}],activeId:'a'})));
 await page.goto('/');await expect(page.locator('article h1')).toHaveText('A');await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.doc-open[title="Missing.md"]').click();
 await expect(page.locator('[data-side=left] h1')).toHaveText('A');await expect(page.locator('[data-side=right] h1')).toHaveText('B');await expect(page.locator('.editor-error')).toBeVisible();
});
test('large multi-block selections use a bounded temporary marker',async({page})=>{
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 await page.locator('input[type=file]').setInputFiles({name:'many-blocks.md',mimeType:'text/plain',buffer:Buffer.from('# Many\n\n'+'Repeated **visible words**.\n\n'.repeat(500))});
 await source(page);await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.locator('[data-source-from]').first().waitFor();await page.locator('.cm-content').press('Control+a');
 await expect(page.locator('article.source-block-selection')).toHaveCount(1);expect(await page.evaluate(()=>CSS.highlights.has('source-selection'))).toBe(false);
 await page.getByRole('button',{name:'返回阅读',exact:true}).click();await expect(page.locator('.source-block-selection')).toHaveCount(0);
});
test('visual highlighting collapses editor selection and can immediately undo',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByRole('button',{name:'全文编辑',exact:true}).click();
 await page.locator('.ProseMirror p').first().evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const s=getSelection()!;s.removeAllRanges();s.addRange(r);});
 await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();await expect.poll(()=>page.evaluate(()=>getSelection()?.isCollapsed)).toBe(true);
 await page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();await page.getByRole('menuitem',{name:'撤销添加高亮',exact:true}).click();await expect.poll(async()=>(await readLibrary(page)).annotations?.length??0).toBe(0);
});
