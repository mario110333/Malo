import { test, expect, type Page, type Locator } from '@playwright/test';
import { readLibrary } from './support/storage';
import type { NativeDocument } from '../lib/native-file-contract';

const leftSource = '# Left\n\n' + 'Left reference text.\n\n'.repeat(100);
const rightSource = '# Right\n\n' + 'Right reference text.\n\n'.repeat(100);

async function openComparison(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    { name: 'left.md', mimeType: 'text/markdown', buffer: Buffer.from(leftSource) },
    { name: 'right.md', mimeType: 'text/markdown', buffer: Buffer.from(rightSource) },
  ]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.compare-pane[data-side=left] article h1')).toHaveAttribute('aria-label','Left');
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveAttribute('aria-label','Right');
}

async function settleFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function expectSourceArea(pane: Locator) {
  const bounds = await pane.evaluate(element => {
    const pane = element.getBoundingClientRect();
    const scroller = element.querySelector('.cm-scroller')!.getBoundingClientRect();
    return { pane: { top: pane.top, bottom: pane.bottom, left: pane.left, right: pane.right }, source: { top: scroller.top, bottom: scroller.bottom, left: scroller.left, right: scroller.right, height: scroller.height, usableHeight: element.querySelector('.cm-scroller')!.clientHeight } };
  });
  expect(bounds.source.height).toBeGreaterThanOrEqual(64);
  expect(bounds.source.usableHeight).toBeGreaterThanOrEqual(64);
  expect(bounds.source.top).toBeGreaterThanOrEqual(bounds.pane.top);
  expect(bounds.source.bottom).toBeLessThanOrEqual(bounds.pane.bottom);
  expect(bounds.source.left).toBeGreaterThanOrEqual(bounds.pane.left);
  expect(bounds.source.right).toBeLessThanOrEqual(bounds.pane.right);
}

test('shared comparison tools keep a 64px source area, keyboard controls and drafts through narrow preview switches', async({page},testInfo)=> {
 const warnings:string[]=[]; page.on('console',m=>{if(/Measure loop|Viewport failed to stabilize|ResizeObserver loop/.test(m.text()))warnings.push(m.text());});
 page.on('pageerror',e=>warnings.push(e.message));
 await page.setViewportSize({width:1536,height:866}); await openComparison(page);
 const left=page.locator('.compare-pane[data-side=left]'),right=page.locator('.compare-pane[data-side=right]'),commands=page.locator('.workspace-editor-slot .editor-command-row');
 await left.locator('article p').first().click();
 await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeVisible();
 await expect(page.locator('.compare-pane .editor-command-row')).toHaveCount(0);
 await page.getByRole('button',{name:'视图',exact:true}).click();
 await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
 const source=left.getByRole('textbox',{name:'Markdown 源码',exact:true});
 const reference=right.locator('article p').nth(40);
 await reference.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'})); await settleFrames(page);
 const referenceTop=await reference.evaluate(el=>el.getBoundingClientRect().top-el.closest('.compare-scroll')!.getBoundingClientRect().top);
 const expectReference=async()=>{ await expect.poll(()=>reference.evaluate(el=>el.getBoundingClientRect().top-el.closest('.compare-scroll')!.getBoundingClientRect().top)).toBeCloseTo(referenceTop,0); };
 await commands.getByRole('button',{name:'源码预览',exact:true}).click();
 await page.setViewportSize({width:480,height:360}); await settleFrames(page);
 await expectSourceArea(left); await expectReference();
 const divider=page.getByRole('separator',{name:'调整双文档宽度'});await divider.focus();await divider.press('Home');
 for(let i=0;i<15;i++)await divider.press('ArrowLeft');await expect(divider).toHaveAttribute('aria-valuenow','20');
 await expectSourceArea(left);await expectReference();
 for(const button of [page.locator('.document-save-status'),commands.getByRole('button',{name:'返回正文',exact:true}),page.getByRole('button',{name:'文件',exact:true})]) {
  await expect(button).toBeInViewport();
 }
 await source.press('Control+End');await source.press('Enter');await source.pressSequentially('narrow side edit');
 await expect(source).toContainText('narrow side edit');
 await commands.getByRole('button',{name:'加粗',exact:true}).click();await expect(source).toContainText('****');await source.press('Control+z');await expect(source).not.toContainText('****');
 await commands.getByRole('button',{name:'插入',exact:true}).click();await expect(page.getByRole('menu',{name:'插入',exact:true}).getByRole('button',{name:'插入表格',exact:true})).toBeVisible();await page.keyboard.press('Escape');
 await commands.getByRole('button',{name:'源码视图选项',exact:true}).click();
 const options=page.getByRole('menu',{name:'源码视图选项',exact:true}),wrap=options.getByRole('menuitemcheckbox',{name:'自动换行',exact:true});
 await expect(wrap).toHaveAttribute('aria-checked','true');await wrap.click();await expect(source).not.toHaveClass(/cm-lineWrapping/);
 await commands.getByRole('button',{name:'源码视图选项',exact:true}).click();await wrap.click();await expect(source).toHaveClass(/cm-lineWrapping/);
 await commands.getByRole('tab',{name:'源码',exact:true}).focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
 await expect(left.locator('.compare-source-preview')).toContainText('narrow side edit');
 await page.keyboard.press('ArrowLeft');await page.keyboard.press('Enter');await expect(source).toBeVisible();
 await page.setViewportSize({width:1600,height:900});await divider.focus();await divider.press('Home');await expectReference();
 await expect(left.locator('.compare-source-layout')).not.toHaveClass(/is-compact/);
 await commands.getByRole('button',{name:'源码预览',exact:true}).click();await expect(left.locator('.compare-source-preview')).toHaveCount(0);
 await commands.getByRole('button',{name:'返回正文',exact:true}).click();
 await expect(left.locator('.ProseMirror')).toContainText('narrow side edit');
 await expect(right.locator('article h1')).toHaveAttribute('aria-label','Right');
 await expect.poll(async()=>(await readLibrary(page)).imported.find(d=>d.name==='left.md')?.draft).toContain('narrow side edit');
 expect((await readLibrary(page)).imported.find(d=>d.name==='right.md')?.draft).toBeUndefined();
 await testInfo.attach('source-warnings',{body:JSON.stringify(warnings),contentType:'application/json'});expect(warnings).toEqual([]);
});

test('separate outline and auxiliary floaters keep keyboard focus and per-document bookmark data',async({page})=> {
 await openComparison(page);const left=page.locator('.compare-pane[data-side=left]'),right=page.locator('.compare-pane[data-side=right]');
 await left.locator('#compare-progress-outline-left').click();const panel=page.locator('#compare-floating-left');
 await expect(panel).toContainText('本文目录');await expect(panel.getByRole('tab')).toHaveCount(0);
 await panel.getByRole('button',{name:'关闭',exact:true}).focus();await page.keyboard.press('Escape');
 await expect(left.locator('#compare-progress-outline-left')).toBeFocused();
 await left.locator('#compare-aux-left-bookmarks').click();await panel.getByRole('button',{name:'添加书签',exact:true}).click();
 await expect(panel.locator('.bookmark-card')).toHaveCount(1);await panel.getByRole('button',{name:'关闭',exact:true}).click();
 await right.locator('#compare-aux-right-bookmarks').click();await expect(page.locator('#compare-floating-right .bookmark-card')).toHaveCount(0);
 await page.locator('#compare-floating-right').getByRole('button',{name:'关闭',exact:true}).click();
 await left.locator('article h1').click();
 await page.getByRole('button',{name:'单文档视图',exact:true}).click();await page.locator('#document-aux-bookmarks').click();
 await expect(page.locator('#reading-context .bookmark-card')).toHaveCount(1);await expect(page.locator('#reading-context').getByRole('slider')).toHaveCount(0);
});

test('active comparison identity follows explicit focus, never peer scrolling, in both themes and forced colors', async ({ page }) => {
  await openComparison(page);
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await left.locator('article h1').click();
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(left.locator('.compare-active-indicator svg')).toBeVisible();
  await right.locator('article h1').hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => right.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(right.locator('.compare-active-indicator svg')).toHaveCount(0);
  await left.getByRole('combobox', { name: '左侧文档', exact: true }).focus();
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(right.locator('.compare-active-indicator svg')).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await left.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('.reader-shell')).toHaveClass(/theme-dark/);
  await page.screenshot({ path: test.info().outputPath('comparison-active-dark.png'), animations: 'disabled' });
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(left.locator('.compare-active-indicator svg')).toBeVisible();
  await right.getByRole('combobox', { name: '右侧文档', exact: true }).focus();
  await expect(right).toHaveAttribute('data-active', 'true');
  await expect(right.locator('.compare-active-indicator svg')).toBeVisible();
});

type LinkHarness = {
  mode: 'hold' | 'success';
  pending: { requestId: string } | null;
  target: NativeDocument;
  emit: (data: unknown) => void;
};

async function setupLinks(page: Page) {
  await page.addInitScript(() => {
    const target: NativeDocument = { name: 'target.md', content: '# Target\n\n' + 'Target paragraph.\n\n'.repeat(180) + '## Landing\n\nLinked fragment.\n', filePath: 'D:\\target.md', assetRoot: 'D:\\', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' };
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
      { id: 'a', name: 'source.md', content: '# Source\n\n[Open target](target.md#landing)', origin: '本地导入', addedAt: 1 },
      { id: 'b', name: 'right.md', content: '# Right', origin: '本地导入', addedAt: 2 },
      { id: 'c', name: target.name, content: '', filePath: target.filePath, sourceKind: 'local', unloaded: true, origin: '本地导入', addedAt: 3 },
      { id: 'd', name: 'alternative.md', content: '# Alternative', origin: '本地导入', addedAt: 4 },
    ], activeId: 'a' }));
    const listeners = new Set<(event: MessageEvent) => void>();
    const state: LinkHarness = { mode: 'hold', pending: null, target, emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)) };
    Object.assign(window, { __comparisonLinks: state, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        if (request.operation === 'read' && state.mode === 'hold') { state.pending = request; return; }
        if (request.operation === 'read') queueMicrotask(() => state.emit({ type: 'file-result', requestId: request.requestId, ok: true, result: state.target, error: null }));
        if (request.operation === 'stat') queueMicrotask(() => state.emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: state.target.fileVersion }, error: null }));
      },
    } } });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Source');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveText('Right');
}

test('failed asynchronous linked document opening cannot leave a delayed fragment navigation', async ({ page }) => {
  await setupLinks(page);
  const left = page.locator('.compare-pane[data-side=left]');
  await left.getByRole('link', { name: 'Open target', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __comparisonLinks: LinkHarness }).__comparisonLinks.pending)).toBe(true);
  await expect(left.locator('article h1')).toHaveText('Source');
  await page.evaluate(() => {
    const state = (window as unknown as { __comparisonLinks: LinkHarness }).__comparisonLinks;
    state.emit({ type: 'file-result', requestId: state.pending!.requestId, ok: false, error: { code: 'read-failed', message: '', recoveryPath: null }, result: null });
    state.pending = null;
    state.mode = 'success';
  });
  await expect(page.getByRole('alert').filter({ hasText: '读取本地文件失败' })).toBeVisible();
  await expect(left.locator('article h1')).toHaveText('Source');
  await left.getByRole('combobox', { name: '左侧文档', exact: true }).selectOption('c');
  await expect(left.locator('article h1')).toHaveText('Target');
  await settleFrames(page);
  expect(await left.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeLessThan(64);
  await expect(left.locator('article h1')).toBeInViewport();
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveText('Right');
});

test('superseded linked opening cannot navigate a document opened later while successful opening reaches the fragment', async ({ page }, testInfo) => {
  const positions: unknown[] = [];
  await setupLinks(page);
  const left = page.locator('.compare-pane[data-side=left]');
  await left.getByRole('link', { name: 'Open target', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __comparisonLinks: LinkHarness }).__comparisonLinks.pending)).toBe(true);
  await left.getByRole('combobox', { name: '左侧文档', exact: true }).selectOption('d');
  await expect(left.locator('article h1')).toHaveText('Alternative');
  await page.evaluate(() => {
    const state = (window as unknown as { __comparisonLinks: LinkHarness }).__comparisonLinks;
    state.emit({ type: 'file-result', requestId: state.pending!.requestId, ok: true, result: state.target, error: null });
    state.pending = null;
    state.mode = 'success';
  });
  await expect(left.locator('article h1')).toHaveText('Alternative');
  await left.getByRole('combobox', { name: '左侧文档', exact: true }).selectOption('c');
  await expect(left.locator('article h1')).toHaveText('Target');
  await settleFrames(page);
  const initialTop = await left.locator('.compare-scroll').evaluate(element => element.scrollTop);
  positions.push({ phase: 'manual-target-after-superseded-link', scrollTop: initialTop });
  expect(initialTop).toBeLessThan(64);
  await left.getByRole('combobox', { name: '左侧文档', exact: true }).selectOption('a');
  await expect(left.locator('article h1')).toHaveText('Source');
  await left.getByRole('link', { name: 'Open target', exact: true }).click();
  await expect(left.locator('article h2')).toBeInViewport();
  positions.push(await left.locator('.compare-scroll').evaluate(element => ({
    phase: 'successful-fragment', scrollTop: element.scrollTop,
    viewport: element.getBoundingClientRect().toJSON(),
    heading: element.querySelector('h2')!.getBoundingClientRect().toJSON(),
  })));
  await testInfo.attach('comparison-fragment-positions', { body: JSON.stringify(positions, null, 2), contentType: 'application/json' });
  await (await import('node:fs/promises')).writeFile('work/b4-recovery/comparison-navigation-result.json', JSON.stringify(positions, null, 2));
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveText('Right');
});
