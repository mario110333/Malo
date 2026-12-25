import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type HeldSourceRead, type NativeSourceMock } from './support/native-source-mock';

test.use({ viewport: { width: 1800, height: 950 } });
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => { const list: string[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error.message)); });
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));
const row = (page: Page, id: string) => page.locator(`[data-row-key="d:${id}"]`);

async function seed(page: Page, many = false, locale = 'zh-CN', lazy = false) {
  await page.addInitScript(({ many, locale, lazy }) => {
    const base = [
      { id: 'a', name: 'Alpha.md', content: '# Alpha', draft: '# Alpha retained draft', filePath: 'D:/Original/Alpha.md', assetRoot: 'D:/Original', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown', tags: ['original tag'], folderId: 'old' },
      { id: 'b', name: 'Beta.md', content: '# Beta', draft: '# Beta retained draft', filePath: 'D:/Original/Beta.md', assetRoot: 'D:/Original', fileVersion: 'v1' },
      { id: 'c', name: 'Gamma.md', content: '# Gamma' },
    ].map((doc, index) => ({ ...doc, origin: '本地导入', addedAt: index + 1 }));
    const extra = many ? Array.from({ length: 32 }, (_, index) => ({ id: `note${index}`, name: `Note ${index.toString().padStart(2, '0')}.md`, content: `# Note ${index}`, filePath: `D:/OverflowSource/${index}.md`, origin: '本地导入', addedAt: index + 10, lastOpened: index + 10 })) : [];
    const pending = lazy ? [1, 2].map(index => ({ id: `late${index}`, name: `late${index}.md`, content: '', filePath: `D:/Late/late${index}.md`, unloaded: true, origin: '本地导入', addedAt: index + 20 })) : [];
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [...base, ...extra, ...pending], activeId: 'a', comparison: { left: 'a', right: 'b', focus: 'right', ratio: 50, sync: false, positions: {} }, settings: { locale, followSystemTheme: false, theme: locale === 'en' ? 'dark' : 'light' }, workspace: { folders: [{ id: 'old', name: '原分类', parent: '' }, { id: 'target', name: '目标分类', parent: '' }], roots: [], expanded: ['library', 'old', 'target', 'local'], sort: 'import' } }));
  }, { many, locale, lazy });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
}
async function library(page: Page) { if (!await page.locator('#document-library[data-expanded="true"]').isVisible()) await page.locator('#library-trigger').click(); }
async function comparison(page: Page) { await page.getByRole('button', { name: '双文档对照', exact: true }).click(); await expect(page.locator('.compare-pane[data-side="right"] article')).toContainText('Beta retained draft'); }

test('library display name and folder move keep disk metadata, drafts and identities; cancel and undo persist', async ({ page }) => {
  await seed(page); await library(page);
  const before = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!;
  await row(page, 'a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改库内显示名', exact: true }).click();
  const rename = page.getByRole('textbox', { name: '修改库内显示名', exact: true });
  await rename.fill('Cancelled display name'); await rename.press('Escape');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.displayName).toBeUndefined();
  await row(page, 'a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改库内显示名', exact: true }).click();
  await rename.fill('Library alias'); await rename.press('Enter');
  await row(page, 'a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移到库内文件夹…', exact: true }).click();
  const move = page.getByRole('dialog', { name: '移到库内文件夹', exact: true });
  await expect(move).toContainText('不移动磁盘文件');
  await move.getByRole('combobox', { name: '目标文件夹' }).selectOption('target');
  await move.getByRole('button', { name: '取消', exact: true }).click();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('old');
  await row(page, 'a').click({ button: 'right' }); await page.getByRole('menuitem', { name: '移到库内文件夹…', exact: true }).click();
  await move.getByRole('combobox', { name: '目标文件夹' }).selectOption('target'); await move.getByRole('button', { name: '确定', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('target');
  const changed = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!;
  expect({ ...changed, displayName: before.displayName, folderId: before.folderId, libraryHidden: before.libraryHidden }).toEqual(before);
  expect(changed.libraryHidden).toBe(false);
  await page.locator('output.library-status').getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('old');
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')).toEqual({ ...before, displayName: 'Library alias' });
});

test('recent lookup searches all sources in one library and pins its comparison side', async ({ page }) => {
  await seed(page, true); await comparison(page);
  await page.locator('.compare-pane[data-side="right"]').dispatchEvent('pointerdown', { button: 0, pointerType: 'mouse' });
  await page.locator('.document-switcher').getByRole('button', { name: '切换文档', exact: true }).click();
  const menu = page.locator('#document-library[open]');
  await expect(menu.getByRole('textbox')).toBeFocused();
  await expect(menu.locator('.doc-card')).toHaveCount(2);
  await menu.getByRole('textbox').fill('OverflowSource');
  await expect(page.getByRole('textbox', { name: '搜索文档', exact: true })).toHaveValue('OverflowSource');
  await expect(page.locator('.library-row.doc-card')).toHaveCount(32);
  await page.locator('.compare-pane[data-side="left"]').dispatchEvent('pointerdown', { button: 0, pointerType: 'mouse' });
  await expect(page.locator('.library-target')).toHaveText('右侧');
  await row(page, 'note0').click();
  await expect(page.locator('.compare-pane[data-side="right"] article')).toContainText('Note 0');
  await expect(page.locator('.compare-pane[data-side="left"] article')).toContainText('Alpha retained draft');
  const saved = await readLibrary(page);
  expect(saved.comparison?.right).toBe('note0'); expect(saved.imported.find(doc => doc.id === 'b')?.draft).toBe('# Beta retained draft');
  await library(page);
  await page.getByRole('textbox', { name: '搜索文档', exact: true }).fill('Alpha');
  await row(page, 'a').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^进入左篇：Alpha.md/ })).toHaveCount(1);
  await page.getByRole('menuitem', { name: /^进入左篇：Alpha.md/ }).click();
  expect((await readLibrary(page)).comparison?.right).toBe('note0');
});

test('explicit comparison replacement keeps its initiation side and a superseded late open cannot replace another document', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>(), held: HeldSourceRead[] = [];
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    let mock: NativeSourceMock;
    Object.assign(window, { heldLibraryOpens: held, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener), removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        mock ??= window.createNativeSourceMock({ emit, resolveDocument: request => ({ name: request.path!.split('/').at(-1)!, content: '# Loaded ' + request.path, filePath: request.path!, assetRoot: 'D:/Late', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }), hold: request => request.path?.startsWith('D:/Late/') ?? false, onHold: read => held.push(read) });
        if (mock.handle(wire) || !wire.startsWith('file:')) return;
        const request = JSON.parse(wire.slice(5));
        if (request.operation === 'stat') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'v1' } }));
      },
    } } });
  });
  await seed(page, false, 'zh-CN', true); await comparison(page); await library(page);
  await row(page, 'late1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^替换右篇：Beta.md/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { heldLibraryOpens: HeldSourceRead[] }).heldLibraryOpens.length)).toBe(1);
  await page.locator('.compare-pane[data-side="left"]').dispatchEvent('pointerdown', { button: 0, pointerType: 'mouse' });
  await page.evaluate(() => (window as unknown as { heldLibraryOpens: HeldSourceRead[] }).heldLibraryOpens[0].complete());
  await expect(page.locator('.compare-pane[data-side="right"] article')).toContainText('Loaded D:/Late/late1.md');
  await row(page, 'late2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^替换右篇：late1.md/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { heldLibraryOpens: HeldSourceRead[] }).heldLibraryOpens.length)).toBe(2);
  await row(page, 'c').click({ button: 'right' }); await page.getByRole('menuitem', { name: /^替换右篇：late1.md/ }).click();
  await expect(page.locator('.compare-pane[data-side="right"] article')).toContainText('Gamma');
  await page.evaluate(() => (window as unknown as { heldLibraryOpens: HeldSourceRead[] }).heldLibraryOpens[1].complete(undefined, { allowLateSuccess: true }));
  await expect(page.locator('.compare-pane[data-side="right"] article')).toContainText('Gamma');
  const saved = await readLibrary(page); expect(saved.comparison?.right).toBe('c'); expect(saved.imported.find(doc => doc.id === 'a')?.draft).toBe('# Alpha retained draft'); expect(saved.imported.find(doc => doc.id === 'b')?.draft).toBe('# Beta retained draft');
});

test('narrow English recent list can search beyond thirty documents without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 700 }); await seed(page, true, 'en');
  await page.locator('.document-switcher').getByRole('button', { name: 'Switch document', exact: true }).click();
  const menu = page.locator('#document-library[open]');
  await expect(menu.getByRole('textbox')).toBeFocused();
  await expect(menu.getByRole('button', {name:'Recently opened'})).toHaveAttribute('aria-pressed','true');
  await menu.getByRole('textbox').fill('OverflowSource');
  expect(await menu.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: test.info().outputPath('recent-narrow-en.png') });
  await expect(page.locator('.library-row.doc-card')).toHaveCount(32);
  await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: 'Compare documents', exact: true }).click();
  await library(page);
  await row(page, 'note0').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^Replace right: Beta.md/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Change library display name', exact: true })).toBeVisible();
  const contextMenu = page.getByRole('menu');
  expect(await contextMenu.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: test.info().outputPath('target-menu-narrow-en.png') });
});
