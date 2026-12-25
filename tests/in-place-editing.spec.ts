import {test,expect,type Page} from '@playwright/test';
import {clickAction} from './support/actions';
import {readLibrary} from './support/storage';
async function setup(page:Page) {
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles(['One','Two'].map(name=>({name:name+'.md',mimeType:'text/plain',buffer:Buffer.from('# '+name+'\n\n'+Array.from({length:90},(_,i)=>`Paragraph ${i} of ${name}, distinct text for viewport continuity.`).join('\n\n'))})));
 await expect.poll(async()=>{const data=await readLibrary(page);return data.imported?.some(d=>d.name==='One.md' && data.positions?.[d.id]);}).toBe(true);
}
test('single reader keeps the last viewed paragraph when exiting editing',async({page})=>{
 await setup(page);const target=page.locator('.reader-scroll:not([hidden]) article p').nth(20);
 await target.evaluate(e=>e.scrollIntoView({block:'center'}));await target.evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
 const before=(await target.boundingBox())!.y;
 expect(before).toBeGreaterThan(80);expect(before).toBeLessThan(950);expect(await page.locator('.reader-scroll:not([hidden])').evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
 await page.getByRole('button',{name:'编辑选中文字',exact:true}).click();const editor=page.locator('.visual-scroll .ProseMirror');await expect(editor).toBeVisible();
 await expect.poll(async()=>Math.abs((await editor.locator('p').nth(20).boundingBox())!.y-before)).toBeLessThan(25);
 const later=editor.locator('p').nth(45);await later.evaluate(e=>e.scrollIntoView({block:'center'}));const y=(await later.boundingBox())!.y;
 await page.getByRole('button',{name:'返回阅读',exact:true}).click();
 await expect.poll(async()=>Math.abs((await page.locator('.reader-scroll:not([hidden]) article p').nth(45).boundingBox())!.y-y)).toBeLessThan(25);
});
test('comparison edits one pane in place and preserves the other pane on exit',async({page})=>{
 await setup(page);
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.getByRole('button', {name:'按进度联动',exact:true}).click();
 const left=page.locator('[data-side=left]'),right=page.locator('[data-side=right]');
 const l=left.locator('.compare-scroll'),r=right.locator('.compare-scroll');
 const target=left.locator('article p').nth(15);
 await target.evaluate(e=>e.scrollIntoView({block:'center'}));
 await target.click();
 await expect(left.locator('.ProseMirror')).toBeVisible();
 await expect(right.locator('.ProseMirror')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'编辑期间暂停联动',exact:true})).toHaveAttribute('aria-pressed','true');
 const other=await r.evaluate(e=>e.scrollTop);
 const later=left.locator('.ProseMirror p').nth(40);
 await later.evaluate(e=>e.scrollIntoView({block:'center'}));
 const y=(await later.boundingBox())!.y;
 // Activating the other body releases the first editor without closing the comparison.
 await right.locator('article p').nth(15).click();
 await expect(right.locator('.ProseMirror')).toBeVisible();
 await expect.poll(async()=>Math.abs((await left.locator('article:visible p').nth(40).boundingBox())!.y-y)).toBeLessThan(1);
 await expect.poll(()=>r.evaluate(e=>e.scrollTop)).toBeCloseTo(other,0);
 await l.hover();await page.mouse.wheel(0,350);
 await expect(page.getByRole('button',{name:'按进度联动',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect.poll(()=>r.evaluate(e=>e.scrollTop)).not.toBe(other);
});
test('preview selection marks source without a redundant locate command',async({page})=>{
 await setup(page);await clickAction(page,'源码预览');const target=page.locator('.reader-scroll:not([hidden]) article p').nth(12);await target.evaluate(e=>{e.scrollIntoView({block:'center'});const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);e.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));});
 await expect(page.getByRole('button',{name:'定位到源码',exact:true})).toHaveCount(0);
 await expect(page.locator('.cm-preview-selection').first()).toBeVisible();
 await expect(page.locator('.document-panels')).toHaveClass(/mode-split/);
 expect(await page.evaluate(()=>getSelection()?.toString())).toBeTruthy();
});

test('switching editable sides retains independent drafts and undo while the divider stays fixed',async({page})=>{
 await setup(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const left=page.locator('[data-side=left]'),right=page.locator('[data-side=right]'),divider=page.getByRole('separator',{name:'调整双文档宽度'});
 await divider.focus();await page.keyboard.press('ArrowRight');const ratio=await divider.getAttribute('aria-valuenow');
 await left.locator('article p').first().click();await clickAction(page,'全文编辑');
 await left.locator('.ProseMirror p').first().click();await page.keyboard.press('Home');await page.keyboard.insertText('LEFT_EDIT ');
 await right.locator('article p').first().click();await clickAction(page,'全文编辑');
 await expect(left.locator('.ProseMirror')).toBeHidden();await expect(right.locator('.ProseMirror')).toBeVisible();
 await right.locator('.ProseMirror p').first().click();await page.keyboard.press('Home');await page.keyboard.insertText('RIGHT_EDIT ');
 await expect.poll(async()=>{const d=await readLibrary(page);return d.imported.filter(x=>x.draft?.includes('_EDIT')).length;}).toBe(2);
 await right.locator('header').getByRole('button',{name:'返回阅读',exact:true}).click();
 await left.locator('article:visible p').first().click();await clickAction(page,'全文编辑');
 await left.locator('.ProseMirror p').first().click();await page.keyboard.press('Control+z');
 await expect(left.locator('.ProseMirror')).not.toContainText('LEFT_EDIT');await expect(right.locator('article:visible')).toContainText('RIGHT_EDIT');
 await expect(divider).toHaveAttribute('aria-valuenow',ratio!);
});
for(const side of ['left','right'] as const) test(`comparison ${side} exit keeps text fixed after code and table reading tools mount`,async({page})=>{
 await setup(page);
 if(side==='right'){await page.getByRole('button',{name:'放大文档',exact:true}).click();await page.getByRole('button',{name:'放大文档',exact:true}).click();}
 const text='# Mixed layout\n\n'+Array.from({length:70},(_,i)=>`Paragraph ${i} of mixed layout, a unique visible reference.\n\n${i%5===0?'~~~js\nconst value = 42;\n~~~\n\n| A | B |\n|---|---|\n| cell | content |\n\n':''}`).join('');
 await page.locator('input[type=file]').setInputFiles({name:'mixed.md',mimeType:'text/plain',buffer:Buffer.from(text)});
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 if(side==='right')await page.locator('[data-side=left]').getByRole('combobox').selectOption({label:'Two.md'});
 const left=page.locator(`[data-side=${side}]`);await left.getByRole('combobox').selectOption({label:'mixed.md'});
 await left.locator('article p').first().click();await clickAction(page,'全文编辑');
 const target=left.locator('.ProseMirror p').filter({hasText:'Paragraph 40 of mixed layout'});await target.evaluate(e=>e.scrollIntoView({block:'center'}));
 const y=(await target.boundingBox())!.y;
 await left.locator('header').getByRole('button',{name:'返回阅读',exact:true}).click();
 await expect(left.locator('[data-reader-tool="复制代码"]').first()).toBeAttached();
 const drift=await left.locator('article:visible p').filter({hasText:'Paragraph 40 of mixed layout'}).evaluate(async(e,y)=>{
   let max=0;for(let i=0;i<20;i++){await new Promise(requestAnimationFrame);max=Math.max(max,Math.abs(e.getBoundingClientRect().top-y));}return max;
 },y);
 expect(drift).toBeLessThan(2);
});
test('comparison exit holds the passage through delayed image replacement and releases on scroll',async({page})=>{
 let delay=false, release!:()=>void;
 const loaded=new Promise<void>(resolve=>{release=resolve;});
 try {
 await page.route('https://fixture.invalid/position.svg*',async route=>{
   if(delay)await loaded;
   await route.fulfill({contentType:'image/svg+xml',headers:{'cache-control':'no-store'},body:`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${delay?600:400}"><rect width="320" height="600" fill="teal"/></svg>`});
 });
 await setup(page);
 const text='# Image layout\n\n![layout image](https://fixture.invalid/position.svg)\n\n'+Array.from({length:80},(_,i)=>`Image paragraph ${i}, unique content used for stable positioning.\n\n`).join('');
 await page.locator('input[type=file]').setInputFiles({name:'image.md',mimeType:'text/plain',buffer:Buffer.from(text)});
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const pane=page.locator('[data-side=left]');await pane.getByRole('combobox').selectOption({label:'image.md'});
 await expect.poll(()=>pane.locator('article img').evaluate((e:HTMLImageElement)=>e.naturalHeight)).toBe(400);
 await pane.locator('article h1').click();await clickAction(page,'全文编辑');
 await expect.poll(()=>pane.locator('.ProseMirror img[src]').evaluate((e:HTMLImageElement)=>e.naturalHeight)).toBe(400);
 const target=pane.locator('.ProseMirror p').filter({hasText:'Image paragraph 40,'});
 await target.evaluate(e=>e.scrollIntoView({block:'center'}));const y=(await target.boundingBox())!.y;
 delay=true;await pane.locator('header').getByRole('button',{name:'返回阅读',exact:true}).click();
 const nextImage=page.waitForRequest('https://fixture.invalid/position.svg?late=1');
 await pane.locator('article:visible img').evaluate((e:HTMLImageElement)=>{e.src+='?late=1';});
 await nextImage;await expect.poll(()=>pane.locator('article:visible img').evaluate((e:HTMLImageElement)=>e.complete)).toBe(false);
 release();await expect.poll(()=>pane.locator('article:visible img').evaluate((e:HTMLImageElement)=>e.naturalHeight)).toBe(600);
 const reading=pane.locator('article:visible p').filter({hasText:'Image paragraph 40,'});
 await expect.poll(async()=>Math.abs((await reading.boundingBox())!.y-y)).toBeLessThan(2);
 await pane.locator('.compare-scroll').hover();await page.mouse.wheel(0,300);
 await expect.poll(async()=>Math.abs((await reading.boundingBox())!.y-y)).toBeGreaterThan(100);
 } finally { release(); }
});
test('repeated paragraphs retain their occurrence when exiting comparison editing',async({page})=>{
 await setup(page);await page.locator('input[type=file]').setInputFiles({name:'repeat.md',mimeType:'text/plain',buffer:Buffer.from('# Repeated\n\n'+('Repeated paragraph, identical content on purpose.\n\n'.repeat(100)))});
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const pane=page.locator('[data-side=left]');await pane.getByRole('combobox').selectOption({label:'repeat.md'});await pane.locator('article h1').click();await clickAction(page,'全文编辑');
 const target=pane.locator('.ProseMirror p').nth(60);await target.evaluate(e=>e.scrollIntoView({block:'center'}));const y=(await target.boundingBox())!.y;
 await pane.locator('header').getByRole('button',{name:'返回阅读',exact:true}).click();
 await expect.poll(async()=>Math.abs((await pane.locator('article:visible p').nth(60).boundingBox())!.y-y)).toBeLessThan(2);
});
