import {test,expect} from '@playwright/test';
import {clickAction} from './support/actions';
import {readLibrary} from './support/storage';
import {compareWith} from './support/malo';
test('Ctrl+Home just after visual focus keeps the first insertion at the start of a short document', async ({page}) => {
  const content = '另一段落\n\n同一段落';
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({
    name: '短文.md', mimeType: 'text/markdown', buffer: Buffer.from(content),
  });
  const first = page.locator('article.markdown-body:visible p').first();
  await expect(first).toHaveText('另一段落');
  await first.click();
  const editor = page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(() => getSelection()?.anchorOffset)).toBeGreaterThan(0);
  await editor.press('Control+Home');
  // Let the editor observe the native selectionchange before sending text.
  await editor.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.keyboard.type('abc');
  await expect(editor.locator('p').first()).toHaveText('abc另一段落');
  await expect.poll(async () => (await readLibrary(page)).imported[0]?.draft).toBe('abc' + content);
  await editor.press('Control+z');
  await expect(editor.locator('p').first()).toHaveText('另一段落');
  const selection = () => editor.evaluate(() => {
    const s = getSelection()!;
    return [s.anchorOffset, s.focusOffset, s.toString().replace(/\s/g, '')];
  });
  await editor.press('Control+End');
  await editor.press('Control+Shift+Home');
  expect(await selection()).toEqual([4, 0, '另一段落同一段落']);
  await editor.press('Control+Home');
  await editor.press('Control+Shift+End');
  expect(await selection()).toEqual([0, 4, '另一段落同一段落']);
});
for(const comparison of [false,true])test(`cold ${comparison?'comparison':'single'} edit keeps the reader visible until ready and preserves the passage`,async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 await page.route('**/components/visual-editor.tsx*',async route=>{await gate;await route.continue();});
 try {
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 const text='# Cold start\n\n'+Array.from({length:90},(_,i)=>`Paragraph ${i}, unique cold start reference.\n\n${i%5===0?'~~~js\nconst x=1;\n~~~\n\n':''}`).join('');
 await page.locator('input[data-open-files]').setInputFiles([{name:'cold.md',mimeType:'text/plain',buffer:Buffer.from(text)},{name:'other.md',mimeType:'text/plain',buffer:Buffer.from('# Other\n\nOther document.')}]);
 await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(2);
 if(comparison)await compareWith(page,(await readLibrary(page)).imported.find(doc=>doc.name==='other.md')!.id);
 const root=page.locator(comparison?'[data-side=left]':'.document-panels');
 const target=root.locator('article:visible p').filter({hasText:'Paragraph 40,'});
 await target.evaluate(e=>e.scrollIntoView({block:'center'}));const y=(await target.boundingBox())!.y;
 await target.click();
 await expect(target).toBeVisible();
 await expect(page.getByText('正在加载编辑器…',{exact:true})).toHaveCount(0);
 release();await expect(root.locator('.ProseMirror')).toBeVisible();
 const drift=await root.locator('.ProseMirror p').filter({hasText:'Paragraph 40,'}).evaluate(async(e,y)=>{let drift=0;for(let i=0;i<20;i++){await new Promise(requestAnimationFrame);drift=Math.max(drift,Math.abs(e.getBoundingClientRect().top-y));}return drift;},y);
 expect(drift).toBeLessThan(2);
 } finally {release();}
});
test('cold source editing preserves reading during loading and ignores an obsolete request',async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 await page.route('**/components/markdown-editor.tsx*',async route=>{await gate;await route.continue();});
 try{
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 await page.locator('input[data-open-files]').setInputFiles([{name:'first.md',mimeType:'text/plain',buffer:Buffer.from('# First\n\nFirst text.')},{name:'second.md',mimeType:'text/plain',buffer:Buffer.from('# Second\n\nSecond text.')}]);
 await expect(page.locator('article:visible h1')).toHaveAttribute('aria-label','First');
 await clickAction(page,'源码编辑');await expect(page.locator('article:visible h1')).toHaveAttribute('aria-label','First');
 await page.locator('#library-trigger').click();await page.locator('.doc-open').filter({hasText:'second.md'}).click();release();
 await expect(page.locator('article:visible h1')).toHaveAttribute('aria-label','Second');
 await expect(page.locator('.cm-editor')).toHaveCount(0);
 await clickAction(page,'源码编辑');await expect(page.locator('.cm-content')).toContainText('Second');
 }finally{release();}
});
test('idle preparation fetches both editors without mounting hidden editor DOM',async({page})=>{
 const imports=new Set<string>();
 page.on('request',request=>{if(/components\/(visual|markdown)-editor.tsx/.test(request.url()))imports.add(request.url().split('?')[0]);});
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 await expect.poll(()=>imports.size).toBe(2);
 await expect(page.locator('.ProseMirror,.cm-editor')).toHaveCount(0);
});

