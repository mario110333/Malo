import {test,expect,type Page} from '@playwright/test';
import {changeHighlight,createTextAnchor,highlightCoverage,type Annotation} from '../lib/annotations';
import {readLibrary} from './support/storage';
async function setup(page:Page){await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');await page.locator('input[data-open-files]').setInputFiles(['A','B','C','D'].map(name=>({name:name+'.md',mimeType:'text/plain',buffer:Buffer.from('# '+name+'\n\nSelected words for testing.\n\n'+'Long paragraph for scrolling.\n\n'.repeat(200))})));}
async function choose(page:Page,selector:string){await page.locator(selector).first().evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const s=getSelection()!;s.removeAllRanges();s.addRange(r);});}
const highlights=async(page:Page)=>(await readLibrary(page)).annotations?.filter(a=>a.kind!=='comment')??[];
test('offscreen selection keeps an open comment draft',async({page})=>{
 await setup(page);await choose(page,'.document-panels article p');await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();await page.locator('.selection-bubble').getByRole('button',{name:'批注',exact:true}).click();await page.getByRole('textbox',{name:'批注内容'}).fill('Keep this draft');await page.locator('.document-panels article p').first().evaluate(el=>el.closest('.reader-scroll')!.scrollTop=1500);await expect(page.locator('.selection-bubble')).toBeHidden();await expect(page.getByRole('textbox',{name:'批注内容'})).toHaveValue('Keep this draft');await page.getByRole('button',{name:'提交批注',exact:true}).click();await expect.poll(async()=>(await readLibrary(page)).annotations?.some(a=>a.note==='Keep this draft')).toBe(true);
});
test('undo with progress linking preserves the other pane',async({page})=>{
 await setup(page);
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.getByRole('button', {name:'按进度联动',exact:true}).click();
 const left=page.locator('[data-side=left]'),right=page.locator('[data-side=right]');
 const l=left.locator('.compare-scroll'),r=right.locator('.compare-scroll');
 await left.locator('select').first().selectOption({label:'C.md'});
 await expect(left.locator('article h1')).toHaveAttribute('aria-label','C');
 await r.hover();await page.mouse.wheel(0,1200);
 await expect.poll(()=>l.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
 const before=await r.evaluate(el=>el.scrollTop);
 await left.getByRole('button',{name:'撤销上次替换',exact:true}).click();
 await expect(left.locator('article h1')).toHaveAttribute('aria-label','A');
 await expect.poll(()=>l.evaluate(el=>el.scrollTop)).toBeLessThan(10);
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(Math.abs(await r.evaluate(el=>el.scrollTop)-before)).toBeLessThan(10);
});
test('both pane records remain independent and focus pauses the notice',async({page})=>{
 await setup(page);await page.clock.install();await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.doc-open[title="C.md"]').click();await page.locator('[data-side=right] article p').first().click();await page.locator('.doc-open[title="D.md"]').click();const undo=page.locator('[data-side=left] .pane-replacement button');await undo.focus();await page.clock.runFor(16000);await expect(undo).toBeVisible();await expect(page.locator('[data-side=right] .pane-replacement')).toHaveCount(0);await undo.click();await expect(page.locator('[data-side=left] h1')).toHaveText('A');await page.locator('[data-side=right]').getByRole('button',{name:'文档操作',exact:true}).click();await page.getByRole('button',{name:'撤销上次替换',exact:true}).click();await expect(page.locator('[data-side=right] h1')).toHaveText('B');
});
test('replacement notice and bubble fit narrow panes in both themes',async({page})=>{
 await page.setViewportSize({width:900,height:900});await setup(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.doc-open[title="C.md"]').click();await page.getByRole('button',{name:'收起左侧文档库'}).click();for(const dark of [false,true]){await page.evaluate(dark=>document.querySelector('.reader-shell')!.classList.toggle('theme-dark',dark),dark);await choose(page,'[data-side=left] article p');await expect(page.locator('.selection-bubble')).toBeVisible();const pane=await page.locator('[data-side=left] .reader-scroll').boundingBox(),bubble=await page.locator('.selection-bubble').boundingBox();expect(bubble!.x).toBeGreaterThanOrEqual(pane!.x);expect(bubble!.x+bubble!.width).toBeLessThanOrEqual(pane!.x+pane!.width);await page.screenshot({path:`work/highlight-narrow-${dark}.png`});}
});
test('coverage combines adjacent highlights and no-op operations preserve identity',()=>{
 const text='abcdef',model={text,segments:[]},anchor=createTextAnchor(text,0,6);const items:Annotation[]=[0,3].map(start=>({id:String(start),documentId:'d',anchor:createTextAnchor(text,start,start+3),color:'yellow',kind:'highlight',createdAt:1,note:''}));
 expect(highlightCoverage(items,'d',anchor,model)).toEqual({any:true,color:'yellow'});expect(changeHighlight(items,'d',anchor,'yellow',model)).toHaveLength(0);expect(changeHighlight(items,'d',anchor,'yellow',model,'set')).toBe(items);
 const empty:Annotation[]=[];expect(changeHighlight(empty,'d',anchor,null,model)).toBe(empty);
 const mixed=[items[0],{...items[1],color:'green' as const}];expect(changeHighlight(mixed,'d',anchor,'yellow',model)).toHaveLength(1);
});
for(const mode of ['read','compare','visual','source'])test(`selection bubble hides outside its pane and returns ${mode}`,async({page})=>{
 await setup(page);let paragraph='.document-panels article p';
 if(mode==='compare'){await page.getByRole('button',{name:'双文档对照',exact:true}).click();paragraph='[data-side=right] article p';}
 if(mode==='visual'||mode==='source'){await page.locator('.topbar').getByRole('button',{name:'编辑',exact:true}).click();await page.getByRole('button',{name:mode==='visual'?'全文编辑':'源码编辑',exact:true}).click();if(mode==='source')await page.getByRole('button',{name:'源码预览',exact:true}).click();if(mode==='visual')paragraph='.ProseMirror p';}
 await choose(page,paragraph);const bubble=page.locator('.selection-bubble');await expect(bubble).toBeVisible();
 await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();await expect.poll(()=>highlights(page)).toHaveLength(1);
 await page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();await expect(page.locator('.annotation-color-menu')).toBeVisible();
 await page.locator(paragraph).first().evaluate(el=>{el.closest('.reader-scroll')!.scrollTop=1500;});await expect(bubble).toBeHidden();await expect(page.locator('.annotation-color-menu')).toHaveCount(0);
 await page.locator(paragraph).first().evaluate(el=>{el.closest('.reader-scroll')!.scrollTop=0;});await expect(bubble).toBeVisible();
 await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();await expect.poll(()=>highlights(page)).toHaveLength(0);
 await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();await expect.poll(()=>highlights(page)).toHaveLength(1);
});
test('clear is disabled without highlights, recolor undo restores the last operation',async({page})=>{
  await setup(page);
  await choose(page,'.document-panels article p');
  const open = () => page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();
  const clear = page.getByRole('menuitem',{name:'清除高亮',exact:true});
  await open();
  await expect(clear).toBeDisabled();
  await expect(page.getByRole('menuitem',{name:/撤销|恢复/})).toHaveCount(0);
  await open();
  await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();
  await expect.poll(()=>highlights(page)).toHaveLength(1);
  const initial=await highlights(page);
  expect(initial[0].anchor.source).toMatch(/^body-v1:/);
  await open();
  await page.getByRole('menuitemradio',{name:'绿色',exact:true}).click();
  await expect.poll(async()=>(await highlights(page))[0]?.color).toBe('green');
  await open();
  const undo = page.getByRole('menuitem',{name:'撤销改色',exact:true});
  await undo.click();
  await expect.poll(()=>highlights(page)).toEqual(initial);
  await open();
  await expect(undo).toHaveCount(0);
  await clear.click();
  await expect.poll(()=>highlights(page)).toHaveLength(0);
  await open();
  await expect(clear).toBeDisabled();
  await page.getByRole('menuitem',{name:'恢复高亮',exact:true}).click();
  await expect.poll(()=>highlights(page)).toEqual(initial);
  await open();
  await expect(clear).toBeEnabled();
});
test('pane replacement undo survives reading and preserves the other side',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('[data-side=right] article p').first().click();await page.locator('.doc-open[title="C.md"]').click();
 await expect(page.locator('[data-side=right] .pane-replacement')).toBeVisible();await page.locator('[data-side=left] .reader-scroll').evaluate(el=>el.scrollTop=1200);await expect.poll(()=>page.locator('[data-side=left] .reader-scroll').evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
 await page.locator('[data-side=right] .pane-replacement button').click();await expect(page.locator('[data-side=right] h1')).toHaveText('B');expect(await page.locator('[data-side=left] .reader-scroll').evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
});
test('replacement notice pauses on hover and expires into the pane menu',async({page})=>{
 await setup(page);await page.clock.install();await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.doc-open[title="C.md"]').click();const notice=page.locator('.pane-replacement');await notice.hover();await page.clock.runFor(16000);await expect(notice).toBeVisible();await page.mouse.move(10,100);await page.clock.runFor(16000);await expect(notice).toHaveCount(0);await page.locator('[data-side=left]').getByRole('button',{name:'文档操作',exact:true}).click();await page.getByRole('button',{name:'撤销上次替换',exact:true}).click();await expect(page.locator('[data-side=left] h1')).toHaveText('A');
});
