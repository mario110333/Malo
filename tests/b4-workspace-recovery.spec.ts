import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import type { NativeDocument } from '../lib/native-file-contract';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

test.use({ viewport: { width: 1536, height: 866 }, actionTimeout: 10000 });
declare global {
  interface Window {
    __b4files: {
      missing: string[]; changed: string[]; commands: string[];
      requests: { operation: string; path?: string; name?: string; content?: string }[];
    };
  }
}
async function seed(page: Page, options: { native?: boolean; draft?: boolean; dark?: boolean } = {}) {
  if (options.native) await installNativeSourceMock(page);
  await page.addInitScript(({ native, draft, dark }) => {
    const imported = ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
      id: String.fromCharCode(97 + i), name: `${name}.md`, content: `# ${name}\n\n## Observation\n\nReading and editing share the same document surface.\n\n${'Paragraph for reading.\n\n'.repeat(25)}`,
      draft: draft && i === 0 ? '# Draft Alpha\n\nPreserved working text.' : undefined,
      origin: '本地导入', addedAt: i + 1,
      ...(native ? { sourceKind: 'local', filePath: `D:\\b4-${name}.md`, fileVersion: 'v1', encoding: 'utf-8' } : {}),
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a', settings: { theme: dark ? 'dark' : 'light', width: 740, zoom: 100, fontSize: 18 } }));
    if (!native) return;
    const listeners = new Set<(event: { data: unknown }) => void>();
    const state: Window['__b4files'] = window.__b4files = { missing: [], changed: [], requests: [], commands: [] };
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({
      emit: data => listeners.forEach(callback => callback({ data })),
      resolveDocument: request => {
        const source = request.operation === 'relink-document' ? imported[1] : imported.find(doc => doc.filePath === request.path);
        if (!source || state.missing.includes(source.filePath!)) return null;
        const changed = state.changed.includes(source.filePath!);
        return { name: source.name, content: changed ? '# Disk Alpha\n\nUpdated on disk.' : source.content, filePath: source.filePath!, assetRoot: 'D:\\', fileVersion: changed ? 'v2' : source.fileVersion!, encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' };
      },
    });
    Object.defineProperty(window, 'chrome', { value: { webview: {
      addEventListener: (_: string, callback: (event: { data: unknown }) => void) => listeners.add(callback),
      removeEventListener: (_: string, callback: (event: { data: unknown }) => void) => listeners.delete(callback),
      postMessage: (message: string) => {
        state.commands.push(message);
        if (sources().handle(message)) return;
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        if (request.operation === 'cancel-request') return;
        state.requests.push(request);
        if (!['stat', 'save', 'save-as'].includes(request.operation)) { queueMicrotask(() => listeners.forEach(callback => callback({ data: { type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'unsupported-fixture-operation' } } }))); return; }
        const source = imported.find(doc => doc.filePath === request.path) ?? imported.find(doc => doc.name === request.name) ?? imported[0];
        const file: NativeDocument = { name: source.name, content: source.content, filePath: source.filePath!, assetRoot: 'D:\\', fileVersion: source.fileVersion!, encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' };
        const changed = state.changed.includes(file.filePath!);
        const exists = !state.missing.includes(file.filePath!);
        let result: unknown = { filePath: request.path, exists, fileVersion: exists ? changed ? 'v2' : file.fileVersion : null };
        if (request.operation === 'save' || request.operation === 'save-as') {
          const saved: NativeDocument = request.operation === 'save-as'
            ? { ...file, name: request.name, content: request.content, filePath: `D:\\saved-${request.name}`, fileVersion: 'saved' }
            : { ...file, content: request.content, fileVersion: 'saved' };
          try { result = sources().savedDocument(request, saved); }
          catch (error) { queueMicrotask(() => listeners.forEach(callback => callback({ data: { type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: error instanceof Error ? error.message : 'source-invalid-request', message: '', recoveryPath: null } } }))); return; }
          Object.assign(source, saved); // Synthetic disk metadata never stores bridge tickets.
        }
        queueMicrotask(() => listeners.forEach(callback => callback({ data: { type: 'file-result', requestId: request.requestId, ok: true, result, error: null } })));
      },
    } }, configurable: true });
  }, options);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.getByRole('tab', { name: 'Alpha.md', selected: true })).toBeVisible();
}

for (const dark of [false, true]) test(`reading and visual editing share the ${dark ? 'dark' : 'light'} document geometry`, async ({ page }) => {
  await seed(page, { dark });
  const reading = await page.locator('.document-panels .reader-scroll article').evaluate(element => {
    const rect = element.getBoundingClientRect(); return { x: rect.x, width: rect.width };
  });
  await page.locator('.main-document-header .document-edit-action').click();
  await expect(page.locator('.ProseMirror')).toBeVisible();
  const editing = await page.locator('.visual-document').evaluate(element => {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    return { x: rect.x, width: rect.width, padding: style.paddingInlineStart, border: style.borderWidth, background: style.backgroundColor };
  });
  expect(editing.x).toBeCloseTo(reading.x, 0);
  expect(editing.width).toBeCloseTo(reading.width, 0);
  expect(editing.padding).toBe('0px'); expect(editing.border).toBe('0px');
  expect(editing.background).toBe('rgba(0, 0, 0, 0)');
  await page.locator('.ProseMirror').press('Control+End');
  await page.keyboard.type('New text survives view changes.');
  await page.locator('.editing-view-tools .source-view-toggle').click();
  await expect(page.locator('.cm-content')).toContainText('New text survives view changes.');
  await page.locator('.main-document-header .document-edit-action').click();
  await expect(page.locator('.document-panels article')).toContainText('New text survives view changes.');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('New text survives view changes.');
});

test('Escape dismisses the active utility or task without sending fullscreen exit', async ({ page }) => {
  await seed(page, { native: true });
  await page.locator('#library-trigger').click();
  await page.locator('#document-library .library-row').filter({ hasText: 'Alpha.md' }).focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#document-library')).not.toBeVisible();
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出', exact: true }).click();
  await expect(page.locator('.export-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.export-dialog')).not.toBeVisible();
  expect(await page.evaluate(() => window.__b4files.commands.filter(command => command === 'exit-fullscreen'))).toEqual([]);
});

test('both comparison files are monitored and notices keep their document action target', async ({ page }) => {
  await seed(page, { native: true });
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('.compare-pane[data-side=left]'), right = page.locator('.compare-pane[data-side=right]');
  const rightName = await right.getByRole('combobox').inputValue();
  const snapshot = await readLibrary(page), rightDoc = snapshot.imported.find(doc => doc.id === rightName)!;
  await left.locator('article h1').click();
  await page.evaluate(path => { window.__b4files.missing = [path]; window.__b4files.requests = []; window.dispatchEvent(new Event('focus')); }, rightDoc.filePath!);
  await expect(right.locator('.external-file-notice')).toContainText(rightDoc.name);
  await expect(left.locator('.external-file-notice')).toHaveCount(0);
  const paths = await page.evaluate(() => window.__b4files.requests.filter(request => request.operation === 'stat').map(request => request.path));
  expect(paths).toContain(rightDoc.filePath);
  await right.getByRole('button', { name: '另存为', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__b4files.requests.filter(request => request.operation === 'save-as').at(-1)?.name)).toBe(rightDoc.name);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === rightName)?.filePath).toBe(`D:\\saved-${rightDoc.name}`);
  expect((await readLibrary(page)).imported.map(doc => doc.id).sort()).toEqual(['a', 'b', 'c']);
});

test('duplicate relink keeps the missing-file notice and original file identity', async ({ page }) => {
  await seed(page, { native: true });
  await page.evaluate(() => { window.__b4files.missing = ['D:\\b4-Alpha.md']; window.dispatchEvent(new Event('focus')); });
  const notice = page.locator('.external-file-notice'); await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: '选择原文件', exact: true }).click();
  await expect(notice.getByRole('button', { name: '打开已有文档', exact: true })).toBeVisible();
  await expect(notice).toContainText('此路径已关联到已有文档，当前内容和草稿仍保留。');
  await expect(notice).toBeVisible();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.filePath).toBe('D:\\b4-Alpha.md');
});

test('app reload confirmation preserves draft on cancellation and accepts explicit discard', async ({ page }) => {
  await seed(page, { native: true, draft: true });
  await page.evaluate(() => { window.__b4files.changed = ['D:\\b4-Alpha.md']; window.dispatchEvent(new Event('focus')); });
  await expect(page.locator('.external-file-notice')).toBeVisible();
  await page.locator('.external-file-notice').getByRole('button', { name: '查看文件更新', exact: true }).click();
  const diff = page.locator('.file-comparison'); await expect(diff).toBeVisible();
  await diff.getByRole('button', { name: '使用原文件更新', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '重新加载', exact: true });
  await expect(confirm).toContainText('Alpha.md');
  await page.keyboard.press('Escape');
  await expect(confirm).not.toBeVisible(); await expect(diff).toBeVisible();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('Preserved working text.');
  await diff.getByRole('button', { name: '使用原文件更新', exact: true }).click();
  await confirm.getByRole('button', { name: '重新加载', exact: true }).click();
  await expect(diff).not.toBeVisible();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.content).toContain('Disk Alpha');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBeUndefined();
});

test('search and auxiliary tools remain scoped; typography has one settings entry', async ({page}) => {
 await seed(page);
 const search=page.locator('#document-search-trigger'), bookmark=page.locator('#document-aux-bookmarks');
 await search.click(); await expect(search).toHaveAttribute('aria-expanded','true');
 await expect(bookmark).toHaveAttribute('aria-expanded','false');
 await page.getByRole('combobox',{name:'搜索范围',exact:true}).selectOption('all');
 await expect(page.locator('#reading-context .floating-panel-head')).toContainText('整个文档库');
 await search.click(); await expect(page.locator('#reading-context')).not.toBeVisible();
 await bookmark.click(); await expect(bookmark).toHaveAttribute('aria-expanded','true');
 await expect(page.locator('#reading-context')).toContainText('本篇书签');
 await expect(page.locator('#reading-context').getByRole('tab')).toHaveCount(0);
 await expect(page.locator('#reading-context').getByRole('slider')).toHaveCount(0);
 await page.locator('#reading-context').getByRole('button',{name:'关闭书签',exact:true}).click();
 await page.getByRole('button',{name:'阅读设置',exact:true}).click();
 const width=page.locator('.settings-window [data-layout=width]').getByRole('slider');
 await expect(width).toHaveAttribute('aria-valuenow','740');
 await width.focus(); await width.press('ArrowRight');
 await expect.poll(async()=> (await readLibrary(page)).settings?.width).toBe(780);
});

test('wide comparison library allows a real pointer drag into the opposite pane', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.locator('#library-trigger').click();
  await expect(page.locator('#document-library')).toHaveAttribute('data-modal', 'false');
  await page.locator('[data-row-key="d:c"]').dragTo(page.locator('.compare-pane[data-side=right] article h1'));
  await expect(page.locator('.compare-pane[data-side=right] select')).toHaveValue('c');
  await expect(page.locator('.compare-pane[data-side=left] select')).not.toHaveValue('c');
});
