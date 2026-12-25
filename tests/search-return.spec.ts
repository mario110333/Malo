import { test, expect, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';
import { pane } from './support/malo';
import { group, sample, start } from './support/malo-window';
import type { SearchWorkerResponse } from '../lib/compact-search';
import { bodySelectionGesture, gestureMarkdown } from './support/body-selection-gestures';
import type { SaveUiWindow } from './support/save-recovery-native';
test.use({ actionTimeout: 12000 });

async function seed(page: Page) {
  await page.addInitScript(() => {
    const text = (name: string) => `# ${name}\n\n` + Array.from({ length: 90 }, (_, i) => `Paragraph ${i}. needle ${name} unique${i}. ` + 'Reading text. '.repeat(12)).join('\n\n');
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ activeId: 'A', workspace: { folders: [{ id: 'search-folder', name: 'Search folder', parent: '' }], roots: [], expanded: ['library', 'local'], sort: 'import' }, imported: [
      { id: 'A', name: 'Origin.md', content: text('Origin'), origin: '本地导入', addedAt: 1 },
      { id: 'B', name: 'Target.md', content: text('Target'), favorite: true, folderId: 'search-folder', origin: '本地导入', addedAt: 2 },
    ] }));
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
}
async function library(page: Page) {
  await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page.getByRole('button', { name: '资料库内容', exact: true }).click();
  return page.locator('.library-content-search');
}

test('library return keeps query, filters, object, expanded results and scroll; reading return restores origin', async ({ page }) => {
  await seed(page);
  const reader = page.locator('.reader-scroll:visible');
  await reader.evaluate(e => { e.scrollTop = 750; });
  const originTop = await reader.evaluate(e => e.scrollTop);
  const dialog = await library(page);
  await dialog.getByRole('textbox', { name: '搜索资料库内容' }).fill('needle');
  await dialog.getByRole('button', { name: '仅收藏', exact: true }).click();
  await dialog.getByRole('combobox', { name: '文件夹', exact: true }).selectOption('folder:search-folder');
  await dialog.getByRole('combobox', { name: '排序方式' }).selectOption('name');
  await expect(dialog.locator('[data-library-result]')).toHaveCount(40);
  await dialog.getByRole('button', { name: '显示更多结果', exact: true }).click();
  await expect(dialog.locator('[data-library-result]')).toHaveCount(80);
  const hit = dialog.locator('[data-library-result]').nth(65);
  await hit.scrollIntoViewIfNeeded();
  const top = await dialog.locator('.library-find-results').evaluate(e => e.scrollTop);
  expect(top).toBeGreaterThan(1000);
  await hit.click();
  await expect(page.locator('article h1')).toHaveAttribute('aria-label', 'Target');
  await expect.poll(() => reader.evaluate(e => e.scrollTop)).toBeGreaterThan(2000);
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  const hitTop = await reader.evaluate(e => e.scrollTop);
  expect(hitTop).toBeGreaterThan(2000);
  await page.getByRole('button', { name: '返回结果', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: '搜索资料库内容' })).toHaveValue('needle');
  await expect(dialog.getByRole('button', { name: '仅收藏', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('combobox', { name: '排序方式' })).toHaveValue('name');
  await expect(dialog.getByRole('combobox', { name: '文件夹', exact: true })).toHaveValue('folder:search-folder');
  await expect(dialog.locator('[data-library-result]')).toHaveCount(80);
  await expect.poll(() => dialog.locator('.library-find-results').evaluate(e => e.scrollTop)).toBeCloseTo(top, 0);
  await dialog.getByRole('button', { name: '返回本文', exact: true }).click();
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect(page.locator('article h1')).toHaveAttribute('aria-label', 'Origin');
  await expect.poll(() => reader.evaluate(e => e.scrollTop)).toBeCloseTo(originTop, 0);
});

async function doubleClickReadingWord(page: Page, paragraph: Locator) {
  const probe = await paragraph.evaluateHandle(p => {
    const text = p.firstChild!, start = text.textContent!.indexOf('dragstart');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 'dragstart'.length);
    const rect = range.getBoundingClientRect();
    let detail = 0;
    p.addEventListener('dblclick', e => { detail = (e as MouseEvent).detail; }, { once: true });
    return {
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
      read: () => ({ detail, original: p.isConnected, quote: getSelection()?.toString().trim() }),
    };
  });
  const { x, y } = await probe.evaluate(({ x, y }) => ({ x, y }));
  // Playwright's default double click may dispatch both presses in one frame.
  await page.mouse.click(x, y);
  await page.waitForTimeout(100);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await probe.evaluate(p => p.read())).toEqual({ detail: 2, original: true, quote: 'dragstart' });
  await probe.dispose();
}

for (const [gesture, locked] of [['drag',false],['double-click',false],['double-click',true]] as const) {
  test('查01 · 右栏选词借用查找，退出仍保存左稿，明确进入才交接 · '+gesture+(locked?' · 锁定':''),async({page})=>{
    const state=sample();
    const imported=state.imported.slice(0,2).map(doc=>({...doc,name:'README.md',
      filePath:'D:/Review/'+doc.id+'/README.md',assetRoot:'D:/Review/'+doc.id+'/',
      fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf',
      locked:locked && doc.id==='b',content:doc.id==='b'?gestureMarkdown:doc.content}));
    await start(page,{...state,imported,comparison:{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}},
      tabSession:{left:group('a'),right:group('b')}});
    const left=pane(page,'left'),right=pane(page,'right');
    await left.locator('article p').first().click();
    await expect(left.locator('.ProseMirror')).toBeFocused();
    await page.keyboard.insertText('仅左稿修改');
    if (gesture==='drag') expect((await bodySelectionGesture(page,right,gesture)).quote.trim()).toBe('dragstart');
    else await doubleClickReadingWord(page, right.locator('article p').first());
    await expect(left).toHaveAttribute('data-active','true');
    await expect(left).toHaveAttribute('data-editing','true');
    await page.keyboard.press('Control+f');
    const field=page.getByRole('textbox',{name:'搜索本文内容'});
    await expect(field).toBeFocused();
    expect((await field.inputValue()).trim()).toBe('dragstart');
    await expect(page.locator('#workspace-find-scope')).toContainText('右栏');
    await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
    await expect(left).toHaveAttribute('data-active','true');
    await page.keyboard.press('Escape');
    await expect(field).toBeHidden();
    const entry=right.locator('[data-find-side=right]');
    await expect(entry).toBeFocused();
    await expect(left).toHaveAttribute('data-active','true');
    await page.keyboard.press('Control+s');
    const saved=()=>page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.requests
      .filter(r=>r.operation==='save'||r.operation==='save-as').map(r=>r.path));
    await expect.poll(saved).toEqual([imported[0].filePath]);
    await expect.poll(async()=>(await readLibrary(page)).imported.find(doc=>doc.id==='a')?.content).toContain('仅左稿修改');
    expect((await readLibrary(page)).imported.find(doc=>doc.id==='b')?.content).toBe(gestureMarkdown);
    if (locked) {
      await right.locator('article p').last().click();
      await expect(right).toHaveAttribute('data-active','true');
      await expect(right).toHaveAttribute('data-editing','false');
      return;
    }
    if (gesture==='drag') {
      await right.locator('article p').last().click();
      await page.keyboard.press('Control+s');
      await expect.poll(saved).toEqual([imported[0].filePath,imported[1].filePath]);
    } else {
      await page.getByRole('separator',{name:'调整双文档宽度'}).press('Tab');
      await expect(page.locator('.body-input-buffer[data-document-id=b]')).toBeFocused();
      await expect(right).toHaveAttribute('data-active','true');
      await page.keyboard.press('x');
    }
    await expect(right.locator('.ProseMirror')).toBeFocused();
    await expect(right).toHaveAttribute('data-active','true');
    await expect(left).toHaveAttribute('data-editing','false');
    if (gesture==='double-click') expect(await saved()).toEqual([imported[0].filePath]);
  });
}

test('查01 · 对侧空点击后移回左稿不中断编辑，再点入右稿组字只落一次', async ({ page }) => {
  const state = sample();
  await start(page, { ...state, comparison: { left: 'a', right: 'b', focus: 'left', ratio: 50, sync: false, positions: {} },
    tabSession: { left: group('a'), right: group('b') } });
  const left = pane(page, 'left'), right = pane(page, 'right');
  await left.locator('article p').first().click();
  const editor = left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('仅左稿修改');
  const point = await right.locator('article p').first().evaluate(p => {
    const r = document.createRange();
    r.setStart(p.firstChild!, 4);
    r.collapse(true);
    const box = r.getBoundingClientRect();
    return { x: box.x, y: box.y + box.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  const caret = await page.evaluate(() => {
    const target = document.activeElement as HTMLElement;
    const box = target.getBoundingClientRect(), style = getComputedStyle(target);
    return { id: target.dataset.documentId, x: box.x, y: box.y + box.height / 2, height: box.height,
      visible: Number(style.opacity) === 1 && Number(style.zIndex) > 0 && style.backgroundColor !== 'rgba(0, 0, 0, 0)' };
  });
  expect(caret).toMatchObject({ id: 'b', visible: true });
  expect(caret.height).toBeGreaterThan(8);
  expect(Math.hypot(caret.x - point.x, caret.y - point.y)).toBeLessThan(8);
  await editor.locator('p').first().click();
  await expect(page.locator('.body-input-buffer[data-document-id=b]')).toHaveCount(0);
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(editor).toBeFocused();
  const first = editor.locator('p').first();
  const before = await first.innerText();
  await page.keyboard.press('End');
  await page.keyboard.insertText('继续修改');
  await expect(first).toHaveText(before + '继续修改');
  const cdp = await page.context().newCDPSession(page);
  const original = await right.locator('article p').first().innerText();
  await page.mouse.click(point.x, point.y);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await expect(right).toHaveAttribute('data-active', 'true');
  await expect(page.locator('.body-input-buffer[data-document-id=b]')).toHaveValue('zhong');
  await cdp.send('Input.insertText', { text: '中' });
  await expect(right.locator('.ProseMirror p').first()).toHaveText(original.slice(0, 4) + '中' + original.slice(4));
  await expect(left.locator('article p').first()).toHaveText(before + '继续修改');
});

test('查03 · 左稿未存，右栏选词跨库打开第三稿，分别返回结果和原句', async ({page}) => {
  const state=sample();
  const [a,b,c]=state.imported;
  b.content=b.content.replace('第 25 段','原稿第 25 段 河岸风声');
  c.content=c.content.replaceAll('来自 c','河岸风声 来自 c');
  await start(page,{...state,imported:[a,b,{...c,favorite:true}],
    comparison:{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}},
    tabSession:{left:group('a'),right:group('b')}});
  const left=pane(page,'left'), right=pane(page,'right');
  const editor=left.locator('.ProseMirror');
  await left.locator('article p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText('左稿未存');
  await expect(editor).toContainText('左稿未存');
  const draft=await editor.innerText();
  const original=right.locator('article p').filter({hasText:'原稿第 25 段'});
  await original.evaluate(el=>el.scrollIntoView({block:'center'}));
  const top=()=>right.locator('.compare-scroll').evaluate(el=>el.scrollTop);
  const origin=await top();
  expect(origin).toBeGreaterThan(300);
  // Start with a selection in the non-editing pane. Its own find button borrows the keyboard.
  await original.evaluate(el=>{
    const text=el.firstChild!, from=text.textContent!.indexOf('河岸风声');
    getSelection()!.setBaseAndExtent(text,from+4,text,from);
  });
  await expect(left).toHaveAttribute('data-active','true');
  await right.locator('[data-find-side=right]').click();
  const local=page.getByRole('textbox',{name:'搜索本文内容'});
  await expect(local).toHaveValue('河岸风声');
  await expect(page.locator('#workspace-find-scope')).toContainText('右栏');
  await expect(left).toHaveAttribute('data-active','true');
  await expect(left).toHaveAttribute('data-editing','true');
  await page.locator('#workspace-find-scope').click();
  await page.getByRole('button',{name:'资料库内容',exact:true}).click();
  const dialog=page.locator('.library-content-search');
  const field=dialog.getByRole('textbox',{name:'搜索资料库内容'});
  const favorite=dialog.getByRole('button',{name:'仅收藏'});
  await expect(field).toHaveValue('河岸风声');
  await favorite.click();
  const results=dialog.locator('[data-library-result]');
  await expect(results).toHaveCount(40);
  const hit=results.nth(19);
  await hit.scrollIntoViewIfNeeded();
  const listTop=()=>dialog.locator('.library-find-results').evaluate(el=>el.scrollTop);
  const before=await listTop();
  expect(before).toBeGreaterThan(0);
  await hit.click();
  await expect(right).toHaveAttribute('data-find-document','c');
  await expect(page.locator('#workspace-find-count')).toHaveText('20/64');
  await expect(right.locator('article p').filter({hasText:'第 19 段，河岸风声 来自 c'})).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(local).toBeHidden();
  await page.getByRole('button',{name:'返回结果',exact:true}).click();
  await expect(field).toHaveValue('河岸风声');
  await expect(favorite).toHaveAttribute('aria-pressed','true');
  await expect(hit).toBeFocused();
  await expect.poll(listTop).toBeCloseTo(before,0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button',{name:'回到查找前',exact:true}).click();
  await expect(right).toHaveAttribute('data-find-document','b');
  await expect(original).toBeInViewport();
  await expect.poll(top).toBeCloseTo(origin,0);
  await expect(left).toHaveAttribute('data-find-document','a');
  await expect(left).toHaveAttribute('data-editing','true');
  expect(await editor.innerText()).toBe(draft);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='a')?.draft).toContain('左稿未存');
});

test('查02 · 右栏跨库换词，旧查询晚到不能换掉新结果或改动回程',async({page})=>{
  await page.addInitScript(()=>{
    const ids:number[]=[];
    window.Worker=class extends Worker {
      constructor(url:string | URL,options?:WorkerOptions) {
        super(url,options);
        if (!String(url).includes('compact-search.worker')) return;
        this.addEventListener('message',(event:MessageEvent<SearchWorkerResponse>)=>{
          ids.push(event.data.id);
          if(ids.length!==1) return;
          // Hold the real reply and its original callback, even if the worker is terminated.
          const deliver=this.onmessage!.bind(this);
          event.stopImmediatePropagation();
          Object.assign(window,{deliverOldFind:()=>{
            deliver(event);
            return {ids,old:event.data.results.filter(item=>item.total).map(item=>item.documentId)};
          }});
        },{capture:true});
      }
    };
  });
  const state=sample();
  await start(page,{...state,comparison:{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}},
    tabSession:{left:group('a'),right:group('b')}});
  const right=pane(page,'right');
  await right.locator('[data-find-side=right]').click();
  await page.locator('#workspace-find-scope').click();
  await page.getByRole('button',{name:'资料库内容',exact:true}).click();
  const field=page.getByRole('textbox',{name:'搜索资料库内容'});
  await field.fill('来自 b 的原句');
  await page.waitForFunction(()=>'deliverOldFind' in window);
  const query='第 36 段，来自 c';
  await field.fill(query);
  const hit=page.locator('[data-library-result]');
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText(query);
  const {ids,old}=await page.evaluate(()=>(window as unknown as {
    deliverOldFind:()=>{ids:number[];old:string[]};
  }).deliverOldFind());
  expect(old).toEqual(['b']);
  expect(ids[1]).toBeGreaterThan(ids[0]);
  await expect(field).toHaveValue(query);
  await page.keyboard.press('ArrowDown');
  await expect(hit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(right).toHaveAttribute('data-find-document','c');
  await expect(right.locator('article p').filter({hasText:query})).toBeInViewport();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'返回结果',exact:true}).click();
  await expect(field).toHaveValue(query);
  await expect(hit).toBeFocused();
  await expect(hit).toContainText(query);
  await expect(pane(page,'left')).toHaveAttribute('data-find-document','a');
});

test('changed draft rejects an obsolete reading anchor without losing edits or adding undo steps', async ({ page }) => {
  await seed(page);
  await page.locator('.reader-scroll:visible').evaluate(e => { e.scrollTop = 750; });
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill('unique80');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await clickAction(page, '源码编辑');
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true });
  const changed = '# Changed\n\nEntirely new working draft.';
  await source.fill(changed);
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect(page.locator('.compact-find')).toContainText('阅读位置已变化，无法恢复原锚点');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'A')?.draft).toBe(changed);
  await clickAction(page, '源码编辑');
  expect((await source.locator('.cm-line').allTextContents()).join('\n')).toBe(changed);
  await source.focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => { const doc = (await readLibrary(page)).imported.find(doc => doc.id === 'A')!; return (doc.draft ?? doc.content).includes('unique80'); }).toBe(true);
});

test('closing find stays at hit; explicit reading return keeps content and storage history', async ({ page }) => {
  await seed(page);
  const reader = page.locator('.reader-scroll:visible');
  await reader.evaluate(e => { e.scrollTop = 540; });
  const top = await reader.evaluate(e => e.scrollTop);
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill('unique80');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  expect(await reader.evaluate(e => e.scrollTop)).toBeGreaterThan(2000);
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect.poll(() => reader.evaluate(e => e.scrollTop)).toBeCloseTo(top, 0);
  await expect(page.locator('article')).toContainText('unique80');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
});

test('comparison return restores the searched side and leaves the other reading viewport unchanged', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left] .compare-scroll'), right = page.locator('[data-side=right] .compare-scroll');
  await left.evaluate(e => { e.scrollTop = 430; });
  await right.evaluate(e => { e.scrollTop = 870; });
  await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page.getByRole('button', { name: '右侧文档', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill('unique75');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect.poll(() => right.evaluate(e => e.scrollTop)).toBeGreaterThan(2000);
  expect(await left.evaluate(e => e.scrollTop)).toBeCloseTo(430, 0);
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect.poll(() => right.evaluate(e => e.scrollTop)).toBeCloseTo(870, 0);
  expect(await left.evaluate(e => e.scrollTop)).toBeCloseTo(430, 0);
});

test('source return restores its own viewport without editing or adding undo history', async ({ page }) => {
  await seed(page);
  await clickAction(page, '源码编辑');
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true }), scroller = page.locator('.cm-scroller');
  await scroller.evaluate(e => { e.scrollTop = 680; });
  await source.focus();
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill('unique80');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).focus();
  await scroller.evaluate(e => { e.scrollTop = 680; });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const top = await scroller.evaluate(e => e.scrollTop);
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect.poll(() => scroller.evaluate(e => e.scrollTop)).toBeGreaterThan(2000);
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect.poll(() => scroller.evaluate(e => e.scrollTop)).toBeCloseTo(top, 0);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'A')?.draft).toBeUndefined();
});

async function structured(page: Page, paragraphs = 0) {
  await page.route('**/__search_seed__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated search data</title>' }));
  await page.goto('/__search_seed__');
  const url = (path: string) => '/@fs/' + resolve(path).replace(/\\/g, '/');
  const pdf = Array.from(await readFile('tests/fixtures/original-source/cropped-rotated-three-pages.pdf'));
  await page.evaluate(async ({ fixtureUrl, storageUrl, pdf, paragraphs }) => {
    const { proofreadingContextFixture } = await import(/* @vite-ignore */ fixtureUrl);
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl);
    const fixture = await proofreadingContextFixture(pdf);
    const doc = fixture.snapshot.imported[0];
    doc.structured.working.content.blocks.push({ id: 'literal', kind: 'paragraph', text: 'Only working draft **literal** [square] 😀', provenance: 'manual', sources: [], review: 'needs-review' });
    for (let i = 0; i < paragraphs; i++) doc.structured.working.content.blocks.push({ id: `bulk-${i}`, kind: 'paragraph', text: `needlebulk ${i}. ` + 'Large structured draft reading. '.repeat(10), provenance: 'manual', sources: [], review: 'reviewed' });
    fixture.snapshot.imported.push({ id: 'plain', name: 'Other.md', content: '# Other\n\nordinary text', origin: '本地导入', addedAt: 3 });
    const storage = new ReaderStorage();
    await storage.load();
    await storage.saveWithResources(fixture.snapshot, fixture.resources);
    storage.close();
  }, { fixtureUrl: url('tests/support/proofreading-context-fixture.ts'), storageUrl: url('lib/reader-storage.ts'), pdf, paragraphs });
  await page.goto('/');
  await expect(page.locator('.structured-draft-body .ProseMirror')).toBeVisible();
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
}

async function searchObject(page: Page, object: string, query: string) {
  if (!await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).isVisible()) await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name: object, exact: true }).click();
  await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill(query);
}

test('structured working draft searches literal table/formula values and library returns to the exact draft without edits', async ({ page }) => {
  await structured(page);
  const before = await readLibrary(page);
  await searchObject(page, '校订稿', '**literal**');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  const literal = page.locator('[data-structured-block=literal]');
  await expect(literal).toBeInViewport();
  await searchObject(page, '校订稿', '未保存人工稿');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect(page.locator('[data-structured-block=cell-c-text]')).toBeInViewport();
  const dialog = await library(page);
  await dialog.getByRole('textbox', { name: '搜索资料库内容' }).fill('**literal**');
  await expect(dialog.locator('[data-library-result]')).toHaveCount(1);
  await expect(dialog).toContainText('校订资料仅搜索当前稿');
  await dialog.locator('[data-library-result]').click();
  await expect(literal).toBeInViewport();
  const after = await readLibrary(page);
  expect(after.imported.find(d => d.id === 'material-1')?.structured).toEqual(before.imported.find(d => d.id === 'material-1')?.structured);
});

test('original current-page search locates reliable PDF text and reports unsearched/image coverage separately from the draft', async ({ page }) => {
  await structured(page);
  await page.getByRole('combobox', { name: '原件来源', exact: true }).selectOption('1');
  await searchObject(page, '原件（当前页）', 'Original digital text');
  await expect(page.locator('.find-object-coverage')).toContainText('仅搜索当前页可靠文字');
  await expect(page.locator('.find-object-coverage')).toContainText('2 页尚未搜索');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect(page.locator('.original-location-overlay polygon')).toBeVisible();
  await expect(page.locator('.structured-draft-body')).not.toContainText('Original digital text');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.locator('.find-object-coverage')).toContainText('当前页无可靠文字');
  await expect(page.locator('#workspace-find-count')).toHaveText('0/0');
  await page.getByRole('button', { name: '回到查找前', exact: true }).click();
  await expect(page.locator('.find-object-coverage')).toContainText('1/3');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('combobox', { name: '原件来源', exact: true }).selectOption('0');
  await expect(page.locator('.find-object-coverage')).toContainText('当前页无可靠文字');
  await expect(page.locator('#workspace-find-count')).toHaveText('0/0');
  await page.setViewportSize({ width: 480, height: 700 });
  await searchObject(page, '校订稿', '**literal**');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await page.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect(page.locator('[data-structured-block=literal]')).toBeInViewport();
  await expect(page.locator('.structured-proofreading-panes')).toHaveAttribute('data-tab', 'draft');
});

test('large structured search paints the visible tail and clears highlights without mutating the draft', async ({ page }) => {
  await structured(page, 500);
  const before = (await readLibrary(page)).imported[0].structured;
  const started = await page.evaluate(() => performance.now());
  await searchObject(page, '校订稿', 'needlebulk');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/500');
  const elapsed = await page.evaluate(start => performance.now() - start, started);
  const pane = page.locator('.structured-draft-pane');
  await pane.evaluate(e => { e.scrollTop = e.scrollHeight; });
  await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('workspace-find-material-1') ?? [])].some(range => range instanceof Range && range.startContainer.parentElement?.closest('[data-structured-block=bulk-499]')))).toBe(true);
  const visibleRanges = await page.evaluate(() => CSS.highlights.get('workspace-find-material-1')?.size ?? 0);
  expect(visibleRanges).toBeLessThan(512);
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('workspace-find-material-1')?.size ?? 0)).toBe(0);
  expect((await readLibrary(page)).imported[0].structured).toEqual(before);
  await mkdir('output/2026-10-27-search-return', { recursive: true });
  await writeFile('output/2026-10-27-search-return/structured-observation.json', JSON.stringify({ paragraphs: 500, characters: JSON.stringify(before).length, inputToCountMsIncludingUIRouting: elapsed, visibleRanges, closedRanges: 0, draftUnchanged: true, formalPerformanceComparison: false }, null, 2));
});
