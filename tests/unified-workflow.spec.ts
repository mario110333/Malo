import { test, expect, type Page, type Locator } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
import { mkdir, writeFile } from 'node:fs/promises';

async function seed(page: Page, locked = false, content = '# One\n\nFirst passage\n\nSecond passage\n\n## Next\n\nLast passage') {
  await page.addInitScript(({locked,content}) => localStorage.setItem('luna-md-reader-v1',JSON.stringify({
    imported:[{id:'a',name:'one.md',content,origin:'本地导入',addedAt:1,locked},
      {id:'b',name:'two.md',content:'# Two\n\nReference passage',origin:'本地导入',addedAt:2,locked:false}],
    activeId:'a',settings:{theme:'dark',followSystemTheme:false},
  })),{locked,content});
  await page.goto('/'); await expect(page.getByRole('heading',{name:'One',exact:true})).toBeVisible();
}
async function dragText(page: Page, paragraph: Locator) {
  const box = await paragraph.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(box.left + 1, box.y); await page.mouse.down();
  await page.mouse.move(box.right - 1, box.y, { steps: 12 }); await page.mouse.up();
}

test('first real drag keeps selection for copy and a correctly anchored comment', async ({page}) => {
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await seed(page); await dragText(page,page.locator('.reader-scroll .markdown-body p').first());
  await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toBe('First passage');
  await expect(page.locator('.ProseMirror,.body-input-buffer')).toHaveCount(0);
  await page.locator('.selection-bubble').getByRole('button',{name:'复制',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('First passage');
  await page.locator('.selection-bubble').getByRole('button',{name:'批注',exact:true}).click();
  await page.getByLabel('批注内容',{exact:true}).fill('首次真实拖选批注');
  await page.getByRole('button',{name:'提交批注',exact:true}).click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.find(item=>item.note==='首次真实拖选批注')?.anchor.quote).toBe('First passage');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toBeUndefined();
});

test('first real drag in the right document supports cold replacement without changing the left', async ({page}) => {
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.continue());});
  await seed(page); await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  const right=page.locator('.compare-pane[data-side=right]');
  await dragText(page,right.locator('.markdown-body p').first());
  await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toBe('Reference passage');
  await expect(page.locator('.ProseMirror,.body-input-buffer')).toHaveCount(0);
  await page.keyboard.type('REPLACED'); await expect(page.locator('.body-input-buffer')).toHaveValue('REPLACED');
  await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  await expect(right.locator('.ProseMirror p').first()).toHaveText('REPLACED');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toBeUndefined();
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(right.locator('.ProseMirror p').first()).toHaveText('Reference passage');
});

test('cold first Markdown shortcut uses the live input rule and restores literal text on undo', async ({page}) => {
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.continue());});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click({position:{x:1,y:8}});
  await page.keyboard.type('# '); await expect(page.locator('.body-input-buffer')).toHaveValue('# ');
  await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  const editor=page.locator('.ProseMirror'); await expect(editor.locator('h1').nth(1)).toHaveText('First passage');
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(editor.locator('p').first()).toHaveText('# First passage');
});

test('first table-cell input preserves natural columns, frame, alignment and expanded reading', async ({page}) => {
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.continue());});
  const content='# One\n\n| Scenario name | Comparison | Main observation |\n| --- | :---: | --- |\n| Alpha | Day / Night | This longer observation keeps the third column wider |\n| Beta | A / B / C | Stable editable table layout |';
  await seed(page,false,content);
  const geometry=async (table:Locator)=>table.evaluate(element=>({
    widths:[...element.querySelectorAll('tr:first-child th')].map(cell=>cell.getBoundingClientRect().width),
    height:element.querySelector('tr')!.getBoundingClientRect().height,
    border:getComputedStyle(element.parentElement!).borderTopWidth,
    align:getComputedStyle(element.querySelector('tr:nth-child(2) > :nth-child(2)')!).textAlign,
  }));
  const before=await geometry(page.locator('.reader-scroll .markdown-body table'));
  await page.locator('.reader-scroll .markdown-body td').first().click({position:{x:5,y:10}}); await page.keyboard.type('Q');
  await expect(page.locator('.body-input-buffer')).toHaveValue('Q');
  await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  const editor=page.locator('.ProseMirror'); await expect(editor.locator('td').first()).toContainText('Q');
  const after=await geometry(editor.locator('table'));
  expect(after.border).toBe(before.border); expect(after.align).toBe('center');
  after.widths.forEach((width,index)=>expect(Math.abs(width-before.widths[index])).toBeLessThan(2));
  expect(Math.abs(after.height-before.height)).toBeLessThan(2);
  const beforeExpand=await editor.innerText(); await editor.getByRole('button',{name:'展开表格',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'展开表格',exact:true}); await expect(expanded).toContainText('Q');
  await expanded.getByRole('button',{name:'关闭',exact:true}).click(); await expect(editor).toBeFocused();
  expect(await editor.innerText()).toBe(beforeExpand);
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toContain(':---:');
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(editor.locator('td').first()).toHaveText('Alpha');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toBeUndefined();
});
async function source(page: Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  await expect(page.locator('.cm-content')).toBeVisible();
}

for (const action of ['lock','source','switch'] as const) test(`cold input settles before ${action}`, async ({page}) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => {held.push(() => route.continue());});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  await expect(page.locator('.body-input-buffer')).toBeFocused(); await page.keyboard.type('PENDING');
  if (action === 'lock') await page.getByRole('button',{name:'锁定文档',exact:true}).click();
  else if (action === 'source') {
    await page.getByRole('button',{name:'视图',exact:true}).click(); await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  } else {
    await page.getByRole('button',{name:'切换文档',exact:true}).click(); await page.locator('#document-library .library-search input').fill('two.md'); await page.locator('#document-library .doc-card').getByText('two.md',{exact:true}).click();
  }
  await expect.poll(() => held.length).toBeGreaterThan(0); await Promise.all(held.map(release => release()));
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toContain('PENDING');
  if (action === 'lock') {await expect(page.locator('.ProseMirror')).toContainText('PENDING'); await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable','false');}
  else if (action === 'source') {await expect(page.locator('.cm-content')).toContainText('PENDING'); await expect(page.locator('.ProseMirror')).toHaveCount(0);}
  else {await expect(page.getByRole('heading',{name:'Two',exact:true})).toBeVisible(); await expect(page.locator('.ProseMirror')).toHaveCount(0);}
});

test('save waits for cold composition and writes the committed input exactly once', async ({page}) => {
  await installSaveRecoveryNative(page, 'normal');
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.continue());});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  const buffer=page.locator('.body-input-buffer'); await expect(buffer).toBeFocused(); await buffer.dispatchEvent('compositionstart'); await buffer.evaluate(element => {
    (element as HTMLTextAreaElement).value = '完整首输入';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: '完整首输入', inputType: 'insertCompositionText', isComposing: true }));
  });
  await page.keyboard.press('Control+s'); await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
  await buffer.dispatchEvent('compositionend',{data:'完整首输入'});
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  const written = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.submitted!);
  expect(written.split('完整首输入')).toHaveLength(2);
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.content).toBe(written);
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toBeUndefined();
});

test('opening search during cold body activation keeps search focus and its query', async ({page}) => {
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.continue());});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click(); await page.keyboard.type('FIRST');
  await page.keyboard.press('Control+f'); const search=page.getByRole('textbox',{name:'搜索本文内容',exact:true}); await search.fill('passage');
  await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  await expect(page.locator('.ProseMirror')).toContainText('FIRST'); await expect(search).toBeFocused(); await expect(search).toHaveValue('passage');
  await page.keyboard.type('X'); await expect(search).toHaveValue('passageX'); await expect(page.locator('.ProseMirror')).not.toContainText('FIRSTX');
});

test('failed cold loading retains first input and blocks switching away from it', async ({page}) => {
  const held: (() => Promise<void>)[]=[];
  await page.route('**/components/visual-editor.tsx*',route=>{held.push(()=>route.abort('failed'));});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  const buffer=page.locator('.body-input-buffer'); await expect(buffer).toBeFocused(); await page.keyboard.type('SAFE INPUT');
  await expect.poll(()=>held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  await expect(buffer).toHaveClass(/is-recovery/); await expect(buffer).toBeFocused(); await expect(buffer).toHaveValue('SAFE INPUT');
  await page.getByRole('button',{name:'切换文档',exact:true}).click(); await page.locator('#document-library .library-search input').fill('two.md'); await page.locator('#document-library .doc-card').getByText('two.md',{exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('输入尚未提交，请完成当前输入后重试。',{timeout:5000});
  await expect(page.getByRole('heading',{name:'One',exact:true})).toBeVisible(); await expect(buffer).toHaveValue('SAFE INPUT');
});

test('cold first pointer buffers immediate typing and preserves the clicked passage', async ({page}) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => {held.push(() => route.continue());});
  await seed(page);
  await page.locator('.reader-scroll .markdown-body p').first().click();
  await page.keyboard.type('FIRST');
  await expect(page.locator('.body-input-buffer')).toBeFocused();
  await expect(page.locator('.body-input-buffer')).toHaveValue('FIRST');
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await Promise.all(held.map(release => release()));
  const editor = page.locator('.ProseMirror'); await expect(editor).toBeVisible();
  await expect(editor.locator('p').first()).toContainText('FIRST');
  await expect.poll(async () => (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toContain('FIRST');
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(editor).not.toContainText('FIRST');
});

test('cold Chinese composition is committed once and survives undo redo', async ({page}) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => {held.push(() => route.continue());});
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  const buffer = page.locator('.body-input-buffer'); await expect(buffer).toBeFocused();
  await buffer.dispatchEvent('compositionstart',{data:''});
  await buffer.evaluate(element => {
    (element as HTMLTextAreaElement).value = '中文首输入';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: '中文首输入', inputType: 'insertCompositionText', isComposing: true }));
  });
  await expect.poll(() => held.length).toBeGreaterThan(0); await Promise.all(held.map(release=>release()));
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await buffer.dispatchEvent('compositionend',{data:'中文首输入'});
  const editor=page.locator('.ProseMirror'); await expect(editor).toContainText('中文首输入');
  expect((await editor.innerText()).split('中文首输入')).toHaveLength(2);
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(editor).not.toContainText('中文首输入');
  await page.getByRole('button',{name:'重做',exact:true}).click(); await expect(editor).toContainText('中文首输入');
});

test('locking persists, protects body and source, and preserves an existing draft', async ({page}) => {
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  const editor=page.locator('.ProseMirror'); await expect(editor).toBeVisible(); await page.keyboard.type('DRAFT');
  await page.getByRole('button',{name:'锁定文档',exact:true}).click(); await expect(editor).toHaveAttribute('contenteditable','false');
  const baseline=await editor.innerText(); await editor.click(); await page.keyboard.type('BLOCKED'); await page.keyboard.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe(baseline); await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
  await source(page); const cm=page.locator('.cm-content'); await expect(cm).toHaveAttribute('contenteditable','false');
  await cm.click(); await page.keyboard.type('BLOCKED'); await expect(cm).not.toContainText('BLOCKED');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.locked).toBe(true);
  await page.reload(); await expect(page.getByRole('button',{name:'解锁文档',exact:true})).toBeVisible();
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toContain('DRAFT');
  await page.getByRole('button',{name:'解锁文档',exact:true}).click(); await page.locator('.reader-scroll .markdown-body p').first().click();
  await expect(page.locator('.ProseMirror')).toHaveAttribute('contenteditable','true');
});

test('dual body switching owns one editor and independent drafts and undo', async ({page}) => {
  await seed(page); await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  const left=page.locator('.compare-pane[data-side=left]'),right=page.locator('.compare-pane[data-side=right]');
  await left.locator('.markdown-body p').first().click(); await expect(left.locator('.ProseMirror')).toBeVisible(); await page.keyboard.type('LEFT');
  await right.locator('.markdown-body p').first().click(); await expect(right.locator('.ProseMirror')).toBeVisible(); await expect(page.locator('.ProseMirror')).toHaveCount(1); await page.keyboard.type('RIGHT');
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(right.locator('.ProseMirror')).not.toContainText('RIGHT');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toContain('LEFT');
  await left.locator('.markdown-body p').first().click(); await expect(left.locator('.ProseMirror')).toContainText('LEFT');
  await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(left.locator('.ProseMirror')).not.toContainText('LEFT');
});

test('local Markdown shortcuts can be undone back to literal input', async ({page}) => {
  await seed(page); await page.locator('.reader-scroll .markdown-body p').first().click();
  const editor=page.locator('.ProseMirror'); await expect(editor).toBeVisible();
  await editor.press('Control+End'); await editor.press('Enter'); await page.keyboard.type('# ');
  await expect(editor.locator('h1').last()).toBeEmpty(); await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(editor.locator('p').last()).toHaveText('# ');
  await page.keyboard.press('Control+End'); await page.keyboard.press('Enter'); await page.keyboard.type('```js'); await page.keyboard.press('Enter');
  await expect(editor.locator('pre')).toHaveCount(1); await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(editor.locator('p').last()).toHaveText('```js');
});

test('standby formatting retains the existing table size picker before editor activation', async ({page}) => {
  await seed(page); await page.getByRole('button',{name:'插入',exact:true}).click();
  await page.getByRole('button',{name:'插入表格',exact:true}).click();
  const grid=page.getByRole('grid',{name:'选择表格行列',exact:true}); await grid.focus(); await grid.press('ArrowDown'); await grid.press('ArrowRight'); await grid.press('ArrowRight'); await grid.press('Enter');
  const editor=page.locator('.ProseMirror'); await expect(editor).toBeFocused(); await expect(editor.locator('tr')).toHaveCount(3); await expect(editor.locator('tr').first().locator('th')).toHaveCount(4);
  await page.keyboard.type('CELL'); await expect(editor.locator('table')).toContainText('CELL'); await page.getByRole('button',{name:'撤销',exact:true}).click(); await expect(editor.locator('table')).not.toContainText('CELL');
});

test('new document is ready for immediate typing without an edit action', async ({page}) => {
  await seed(page); await page.getByRole('button',{name:'文件',exact:true}).click();
  await page.getByRole('menuitem',{name:'新建文档',exact:true}).click();
  const editor=page.locator('.ProseMirror'); await expect(editor).toBeFocused(); await page.keyboard.type('NEW DOCUMENT');
  await expect(editor).toContainText('NEW DOCUMENT'); await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.name==='Untitled.md')?.draft).toContain('NEW DOCUMENT');
});

test('large document keeps a single editor and releases the old view during body and source handoffs', async ({page}) => {
  const content='# Large document\n\n'+('A long paragraph for the Malo document lifecycle probe. '.repeat(4)+'\n\n').repeat(5200);
  await page.addInitScript(({content})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'large',name:'large.md',content,origin:'本地导入',addedAt:1}],activeId:'large'})),{content});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const opened=Date.now(); await page.goto('/'); await expect(page.getByRole('heading',{name:'Large document',exact:true})).toBeVisible(); const readableMs=Date.now()-opened;
  expect(await page.locator('.ProseMirror,.cm-editor').count()).toBe(0);
  const started=Date.now(); await page.locator('.reader-scroll .markdown-body p').first().click(); await expect(page.locator('.ProseMirror')).toBeFocused(); const bodyMs=Date.now()-started;
  const sourceTimes:number[]=[],bodyTimes:number[]=[];
  for(let round=0;round<2;round++) {
    const beforeSource=Date.now(); await source(page); sourceTimes.push(Date.now()-beforeSource);
    await expect(page.locator('.ProseMirror')).toHaveCount(0); await expect(page.locator('.cm-editor')).toHaveCount(1);
    const beforeBody=Date.now(); await page.getByRole('button',{name:'返回正文',exact:true}).click(); await expect(page.locator('.ProseMirror')).toBeVisible(); bodyTimes.push(Date.now()-beforeBody);
    await expect(page.locator('.cm-editor')).toHaveCount(0); await expect(page.locator('.ProseMirror')).toHaveCount(1);
  }
  expect(errors).toEqual([]); await expect.poll(async()=> (await readLibrary(page)).imported[0]?.draft).toBeUndefined();
  await mkdir('output/unified-workflow',{recursive:true}); await writeFile('output/unified-workflow/lifecycle-probe.json',JSON.stringify({bytes:Buffer.byteLength(content),readableMs,bodyMs,sourceTimes,bodyTimes,maximumMountedEditors:1,runtime:'headless Edge / Vite development; one representative probe, not a formal comparison'},null,2));
});

test('search preserves format tools and chapter geometry in wide and narrow windows', async ({page}) => {
  await seed(page);
  const geometry = () => page.evaluate(() => ['.reading-view-toolbar','.chapter-rail','.reader-scroll:visible'].slice(0,2).map(selector => {
    const element = document.querySelector(selector)!; const box=element.getBoundingClientRect(),style=getComputedStyle(element);
    return {x:box.x,y:box.y,width:box.width,height:box.height,color:style.color,background:style.backgroundColor};
  }));
  const before=await geometry();
  await page.keyboard.press('Control+f'); await page.getByRole('textbox',{name:'搜索本文内容',exact:true}).fill('passage');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/3');
  expect(await geometry()).toEqual(before); await expect(page.getByRole('button',{name:'段落样式',exact:true})).toBeVisible();
  await page.screenshot({path:'output/unified-workflow/search-wide.png'});
  await page.getByRole('button',{name:'关闭查找',exact:true}).click();
  await page.locator('.reader-scroll .markdown-body p').first().click(); await expect(page.locator('.ProseMirror')).toBeVisible();
  await expect(page.locator('.chapter-rail-sections button')).toHaveCount(1);
  await page.screenshot({path:'output/unified-workflow/body-wide.png'});
  await page.setViewportSize({width:480,height:360}); await expect(page.locator('.reading-view-toolbar')).toHaveAttribute('data-compact','true');
  const narrow=await geometry(); await page.keyboard.press('Control+f'); await page.getByRole('textbox',{name:'搜索本文内容',exact:true}).fill('passage');
  expect(await geometry()).toEqual(narrow); await page.screenshot({path:'output/unified-workflow/search-narrow.png'});
  await page.getByRole('button',{name:'关闭查找',exact:true}).click(); await source(page);
  await expect(page.getByRole('button',{name:'返回正文',exact:true})).toBeVisible();
  await page.screenshot({path:'output/unified-workflow/source-narrow.png'});
  const visibleButtons=await page.locator('.workspace-editor-slot button:visible').evaluateAll(buttons=>buttons.map(button=>{const r=button.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom};}));
  for(let i=0;i<visibleButtons.length;i++) for(let j=i+1;j<visibleButtons.length;j++) {
    const a=visibleButtons[i],b=visibleButtons[j]; expect(a.right<=b.x || b.right<=a.x || a.bottom<=b.y || b.bottom<=a.y).toBe(true);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
});

