import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import { compareWith } from './support/malo';
import { clickAction } from './support/actions';

type LinkFixture = { calls: { action?: string; path?: string; link?: string }[]; dispatched: { action: string; path: string }[]; hold: 'inspect' | 'pick' | ''; pending: (() => void)[]; pickHref: string; cancelPick: boolean; choice: string; failure: string; release: () => void };
declare global { interface Window { localLinkFixture: LinkFixture } }
const text = '# Local source\n\n[Deck](deck.pptx)\n\n[Doc](report.docx)\n\n[Sheet](table.xlsx)\n\n[CSV](numbers.csv)\n\n[Image](picture.png)\n\n[Audio](sound.wav)\n\n[Archive](pack.zip)\n\n[Folder](./folder/)\n\n[Unknown](unknown.data)\n\n[Refuse](program.exe)\n\n[Protocol](shell:AppsFolder)\n\n[Internal](other.md#part)\n\n[Broken one](missing.docx)\n\n[Broken two](missing.docx)\n\n[Encoded](file:///D:/One/%E4%B8%AD%20%23100%25.zip)\n\nUnique retained draft.';
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 12000 });
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => { const values: string[] = []; errors.set(page, values); page.on('pageerror', error => values.push(error.message)); });
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));
async function setup(page: Page, native = true, noSource = false, options: { text?: string; locale?: string; comparison?: boolean; locked?: boolean } = {}) {
  if (native) {
    await installNativeSourceMock(page);
    await page.addInitScript(() => {
      const listeners = new Set<(event: { data: unknown }) => void>(), emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
      const fixture: LinkFixture = { calls: [], dispatched: [], hold: '', pending: [], pickHref: 'file:///D:/One/New%20folder/repaired%25%23%29.docx', cancelPick: false, choice: 'cancelled', failure: '', release: () => { fixture.hold = ''; for (const finish of fixture.pending.splice(0)) finish(); } };
      let sources: NativeSourceMock;
      const source = () => sources ??= window.createNativeSourceMock({ emit, resolveDocument: request => ({ name: 'other.md', content: '# Other\n\n' + 'Other paragraph.\n\n'.repeat(40) + '## Part\n\nLanding text.', filePath: request.path!, assetRoot: request.path!.replace(/[\\/][^\\/]+$/, ''), fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }) });
      const resolve = (path: string | undefined, href: string) => {
        const input = /^[a-z]:[/\\]/i.test(href) ? 'file:///' + href.replace(/\\/g, '/') : href;
        if (!path && !/^file:/i.test(input)) throw new Error('link-source-required');
        const url = new URL(input, path ? 'file:///' + path.replace(/\\/g, '/') : undefined);
        const full = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/i, '$1').replace(/\//g, '\\');
        const folder = href.endsWith('/'), missing = full.includes('missing'), blocked = /\.(exe|lnk|ps1)$/i.test(full);
        return { path: full, fragment: decodeURIComponent(url.hash.slice(1)), ignoredQuery: !!url.search, kind: blocked ? 'blocked' : missing ? 'missing' : folder ? 'folder' : 'file', code: blocked ? 'link-executable-blocked' : missing ? 'not-found' : undefined, association: /unknown\.data$/i.test(full) ? 'none' : 'other', textReadable: /\.(md|markdown|txt)$/i.test(full), parentExists: !full.includes('missing-parent') };
      };
      Object.assign(window, { localLinkFixture: fixture, chrome: { webview: {
        addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
        postMessage: (wire: string) => {
          if (source().handle(wire) || !wire.startsWith('file:')) return;
          const request = JSON.parse(wire.slice(5)); fixture.calls.push(request);
          const reply = (result: unknown) => emit({ type: 'file-result', requestId: request.requestId, ok: true, result });
          const fail = (code: string) => emit({ type: 'file-result', requestId: request.requestId, ok: false, error: { code } });
          if (request.operation === 'link-target') {
            const run = () => {
              try {
                const picking = request.action.startsWith('pick-');
                if (picking && fixture.cancelPick) { fixture.cancelPick = false; reply({ content: '', outcome: 'cancelled' }); return; }
                const href = picking ? fixture.pickHref : request.link, info = resolve(request.path, href);
                if (request.action === 'inspect' || picking || request.action === 'internal') { reply({ content: '', outcome: picking ? 'picked' : request.action === 'internal' ? 'internal' : 'info', info, href }); return; }
                if (info.kind === 'blocked') { fail('link-executable-blocked'); return; }
                if (info.kind === 'missing') { fail('not-found'); return; }
                if (request.action === 'default' && info.association === 'none') { fail('link-no-association'); return; }
                if (fixture.failure) { fail(fixture.failure); return; }
                fixture.dispatched.push({ action: request.action, path: info.path });
                reply({ content: '', outcome: request.action === 'choose' ? fixture.choice : request.action === 'copy' ? 'copied' : 'handed-off', info, href });
              } catch (error) { fail(error instanceof Error ? error.message : 'link-failed'); }
            };
            if (fixture.hold === 'inspect' && request.action === 'inspect' || fixture.hold === 'pick' && request.action.startsWith('pick-')) fixture.pending.push(run); else setTimeout(run, 5);
          } else if (request.operation === 'stat') reply({ filePath: request.path, exists: true, fileVersion: 'v1' });
        },
      } } });
    });
  }
  await page.addInitScript(({ text, noSource, options }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({ activeId: 'a', settings: { locale: options.locale ?? 'zh-CN' }, comparison: options.comparison ? { left: 'a', right: 'b', focus: 'left', ratio: 50, sync: false, positions: {} } : undefined, imported: [
    { id: 'a', name: 'same.md', content: '# Baseline', draft: options.text ?? text, locked: options.locked, filePath: noSource ? undefined : 'D:/One/same.md', assetRoot: noSource ? undefined : 'D:/One', fileVersion: 'v1', fileKind: 'markdown', origin: '本地导入', addedAt: 1 },
    { id: 'b', name: 'same.md', content: '# Other source\n\n[Deck](deck.pptx)', draft: '# Other source\n\n[Deck](deck.pptx)\n\nOther retained draft.', filePath: 'D:/Two/same.md', assetRoot: 'D:/Two', fileVersion: 'v1', fileKind: 'markdown', origin: '本地导入', addedAt: 2 },
  ], workspace: { folders: [], roots: [], expanded: ['library'], sort: 'import' } })), { text, noSource, options });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.getByRole('link', { name: 'Deck', exact: true })).toBeVisible();
}
const dialog = (page: Page) => page.getByRole('dialog', { name: /^链接操作/ });
const close = async (page: Page) => dialog(page).getByRole('button', { name: '关闭', exact: true }).last().click();

test('ordinary data and folders use one system route without importing binaries or changing drafts; hover and scripted clicks do not launch', async ({ page }) => {
  await setup(page); const before = (await readLibrary(page)).imported;
  await page.getByRole('link', { name: 'Deck', exact: true }).hover();
  await page.getByRole('link', { name: 'Deck', exact: true }).evaluate(link => (link as HTMLAnchorElement).click());
  expect(await page.evaluate(() => window.localLinkFixture.dispatched)).toEqual([]);
  for (const name of ['Deck', 'Doc', 'Sheet', 'CSV', 'Image', 'Audio', 'Archive', 'Folder', 'Encoded']) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(['Deck', 'Doc', 'Sheet', 'CSV', 'Image', 'Audio', 'Archive', 'Folder', 'Encoded'].indexOf(name) + 1);
  }
  expect((await readLibrary(page)).imported).toEqual(before);
  const dispatches = await page.evaluate(() => window.localLinkFixture.dispatched);
  expect(dispatches.at(-1)?.path).toBe('D:\\One\\中 #100%.zip');
  expect(dispatches.every(item => item.action === 'default')).toBe(true);
});

test('permission and shell launch failures keep distinct recovery without a fallback or document changes', async ({ page }) => {
  await setup(page); const before = (await readLibrary(page)).imported;
  for (const [failure, message] of [['access-denied', '没有权限读取'], ['link-launch-failed', '系统未能启动关联应用']]) {
    await page.evaluate(value => { window.localLinkFixture.failure = value; }, failure);
    await page.getByRole('link', { name: 'Deck', exact: true }).click();
    await expect(dialog(page)).toContainText(message); await close(page);
  }
  expect(await page.evaluate(() => window.localLinkFixture.dispatched)).toEqual([]); expect((await readLibrary(page)).imported).toEqual(before);
});

test('browser internal fallback uses exact loaded path and fragment rather than a same-name guess', async ({ page }) => {
  await setup(page, false, false, { text: '# Local\n\n[Deck](deck.pptx)\n\n[Loaded](../Two/same.md#other-source)' });
  await page.getByRole('link', { name: 'Loaded', exact: true }).click();
  await expect(page.locator('article h1')).toHaveAttribute('aria-label', 'Other source');
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Loaded', exact: true })).toBeVisible();
  expect((await readLibrary(page)).imported).toHaveLength(2);
});

test('same-name comparison sources resolve from their own directories; internal targets reuse identity, land at fragment and retain return', async ({ page }) => {
  await setup(page, true, false, { comparison: true });
  const before = (await readLibrary(page)).imported;
  await compareWith(page,'b');
  const left = page.locator('.compare-pane[data-side=left]'), right = page.locator('.compare-pane[data-side=right]');
  await left.getByRole('link', { name: 'Deck', exact: true }).click();
  await right.getByRole('link', { name: 'Deck', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.map(item => item.path))).toEqual(['D:\\One\\deck.pptx', 'D:\\Two\\deck.pptx']);
  await left.getByRole('link', { name: 'Internal', exact: true }).click();
  await expect(left.locator('article h1')).toHaveAttribute('aria-label', 'Other');
  await expect.poll(() => left.locator('.compare-scroll').evaluate(node => node.scrollTop)).toBeGreaterThan(500);
  await expect(right.locator('article')).toContainText('Other retained draft.');
  const accepted = (await readLibrary(page)).imported;
  expect(accepted.filter(doc => /other\.md$/i.test(doc.filePath ?? ''))).toHaveLength(1);
  const targetId = accepted.find(doc => /other\.md$/i.test(doc.filePath ?? ''))!.id;
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await expect(left.locator('article')).toContainText('Unique retained draft.');
  await left.getByRole('link', { name: 'Internal', exact: true }).click();
  await expect(left.locator('article h1')).toHaveAttribute('aria-label', 'Other');
  expect((await readLibrary(page)).imported.filter(doc => /other\.md$/i.test(doc.filePath ?? '')).map(doc => doc.id)).toEqual([targetId]);
  for (const original of before) expect((await readLibrary(page)).imported.find(doc => doc.id === original.id)?.draft).toBe(original.draft);
});

test('pending duplicate clicks dispatch once and a late inspection cannot launch after navigation', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { window.localLinkFixture.hold = 'inspect'; });
  await page.getByRole('link', { name: 'Deck', exact: true }).dblclick();
  expect(await page.evaluate(() => window.localLinkFixture.pending.length)).toBe(1);
  await page.evaluate(() => window.localLinkFixture.release());
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(1);
  await page.evaluate(() => { window.localLinkFixture.hold = 'inspect'; });
  await page.getByRole('link', { name: 'Sheet', exact: true }).click();
  if (await page.locator('#library-trigger').getAttribute('aria-expanded') !== 'true') await page.locator('#library-trigger').click();
  await page.locator('[data-row-key="d:b"] .doc-open').click();
  await expect(page.locator('article')).toContainText('Other retained draft.');
  await page.evaluate(() => window.localLinkFixture.release());
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.pending.length)).toBe(0);
  expect(await page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(1);
  await expect(dialog(page)).toHaveCount(0);
});

test('active visual and source editors keep normal clicks, drag and composing input inert; explicit keyboard commands follow', async ({ page }) => {
  await setup(page); await clickAction(page, '全文编辑');
  const visual = page.getByRole('textbox', { name: '可视化文档编辑' }), link = visual.getByRole('link', { name: 'Deck', exact: true });
  await link.click();
  const bounds = (await link.boundingBox())!;
  await page.keyboard.down('Control'); await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Control');
  expect(await page.evaluate(() => window.localLinkFixture.dispatched)).toEqual([]);
  await visual.dispatchEvent('compositionstart', { data: '中' });
  await link.click({ modifiers: ['Control'] });
  expect(await page.evaluate(() => window.localLinkFixture.dispatched)).toEqual([]);
  await visual.dispatchEvent('compositionend', { data: '' }); await visual.press('ArrowRight');
  await link.click(); await visual.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(1);
  await link.click(); await visual.press('Shift+F10');
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await dialog(page).getByRole('button', { name: '更新此处链接', exact: true }).click();
  await expect(link).toHaveAttribute('href', 'file:///D:/One/New%20folder/repaired%25%23%29.docx');
  await visual.focus(); await visual.press('Control+z'); await expect(link).toHaveAttribute('href', 'deck.pptx');
  await expect(visual.getByRole('link', { name: 'Encoded', exact: true })).toBeVisible();
  await clickAction(page, '源码编辑');
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true });
  await source.locator('.cm-line').filter({ hasText: '[Deck]' }).click(); await source.press('Home'); await source.press('ArrowRight');
  await source.press('Shift+F10'); await expect(dialog(page)).toBeVisible(); await close(page);
  await source.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(2);
});

for (const mode of ['source', 'visual'] as const) test(`${mode} insertion chooses a local reference without import and undoes once; late picker after close is ignored`, async ({ page }) => {
  await setup(page); const before = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft;
  await clickAction(page, mode === 'source' ? '源码编辑' : '全文编辑');
  const editor = page.getByRole('textbox', { name: mode === 'source' ? 'Markdown 源码' : '可视化文档编辑', exact: true });
  await editor.focus(); await editor.press('Control+End');
  const insert = async () => { await page.getByRole('button', { name: '插入', exact: true }).click(); await page.getByRole('menuitem', { name: '插入链接', exact: true }).click(); };
  await insert();
  const form = page.getByRole('dialog', { name: '插入链接', exact: true });
  await page.evaluate(() => { window.localLinkFixture.hold = 'pick'; });
  await form.getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await form.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(() => window.localLinkFixture.release());
  await expect(form).toHaveCount(0); expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
  await insert();
  if (mode === 'source') await page.evaluate(() => { window.localLinkFixture.pickHref = 'folder/'; });
  await form.getByRole('button', { name: mode === 'source' ? '选择本机文件夹…' : '选择本机文件…', exact: true }).click();
  const address = mode === 'source' ? 'folder/' : 'file:///D:/One/New%20folder/repaired%25%23%29.docx';
  await expect(form.getByRole('textbox', { name: '地址', exact: true })).toHaveValue(address);
  await form.getByRole('textbox', { name: '显示文字', exact: true }).fill('Chosen reference');
  await form.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain(address);
  expect((await readLibrary(page)).imported).toHaveLength(2); expect(await page.evaluate(() => window.localLinkFixture.dispatched)).toEqual([]);
  await editor.focus(); await editor.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
});

test('reference repair updates only the chosen use and keeps its shared definition and exact undo', async ({ page }) => {
  const initial = '# Local\n\n[Deck](deck.pptx)\n\n[First][r]\n\n[Second][r]\n\n[r]: missing.docx "Shared"';
  await setup(page, true, false, { text: initial });
  await page.getByRole('link', { name: 'Second', exact: true }).click({ button: 'right' });
  await dialog(page).getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await dialog(page).getByRole('button', { name: '更新此处链接', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  const draft = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft!;
  expect(draft).toContain('[First][r]'); expect(draft).toContain('[Second](<file:///D:/One/New%20folder/repaired%25%23%29.docx>)'); expect(draft).toContain('[r]: missing.docx "Shared"');
  await page.getByRole('textbox', { name: 'Markdown 源码', exact: true }).press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(initial);
});

test('locked and source-less documents do not guess a source or silently repair; browser has an explicit local limitation', async ({ page, context }) => {
  await setup(page, true, true, { locked: true });
  await page.getByRole('link', { name: 'Deck', exact: true }).click();
  await expect(dialog(page)).toContainText('无法确定所属资料的本机位置');
  await dialog(page).getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: '更新此处链接', exact: true })).toBeDisabled();
  await dialog(page).getByRole('button', { name: '仅本次打开', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(1);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.locked).toBe(true);
  const browser = await context.newPage(); await setup(browser, false);
  await browser.getByRole('link', { name: 'Deck', exact: true }).click();
  await expect(dialog(browser)).toContainText('浏览器预览不能调用本机应用');
  await expect(dialog(browser).getByRole('button', { name: '打开方式…', exact: true })).toHaveCount(0);
  await expect(dialog(browser).getByRole('button', { name: '复制链接地址', exact: true })).toBeVisible(); await browser.close();
});

for (const locale of ['zh-CN', 'zh-TW', 'en']) test(`keyboard link actions fit 480x360 in ${locale}`, async ({ page }) => {
  await setup(page, true, false, { locale }); await page.setViewportSize({ width: 480, height: 360 });
  if (await page.locator('#library-trigger').getAttribute('aria-expanded') === 'true') await page.locator('#library-trigger').click();
  await page.getByRole('link', { name: 'Unknown', exact: true }).focus(); await page.keyboard.press('Shift+F10');
  const actions = page.locator('.local-link-dialog'); await expect(actions).toBeVisible();
  await expect(actions).toContainText(locale === 'en' ? 'Open with…' : locale === 'zh-TW' ? '開啟方式…' : '打开方式…');
  const geometry = await actions.evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, overflow: node.scrollWidth - node.clientWidth }; });
  expect(geometry.x).toBeGreaterThanOrEqual(0); expect(geometry.y).toBeGreaterThanOrEqual(0); expect(geometry.right).toBeLessThanOrEqual(480); expect(geometry.bottom).toBeLessThanOrEqual(360); expect(geometry.overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `output/2026-10-27-local-links/narrow-${locale}.png` });
  await page.keyboard.press('Escape'); await expect(actions).toHaveCount(0);
});

test('no association offers explicit chooser, cancellation never falls back, and refused targets do not expose launch actions', async ({ page }) => {
  await setup(page); const before = (await readLibrary(page)).imported;
  await page.getByRole('link', { name: 'Unknown', exact: true }).click();
  await expect(dialog(page)).toContainText('没有可用的默认应用');
  await dialog(page).getByRole('button', { name: '打开方式…', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.localLinkFixture.dispatched.map(item => item.action))).toEqual(['choose']);
  await page.getByRole('link', { name: 'Refuse', exact: true }).click();
  await expect(dialog(page)).toContainText('执行类、脚本和快捷方式');
  await expect(dialog(page).getByRole('button', { name: '打开方式…', exact: true })).toHaveCount(0);
  await close(page);
  await page.getByRole('link', { name: 'Protocol', exact: true }).click();
  await expect(dialog(page)).toContainText('协议尚未支持');
  expect((await readLibrary(page)).imported).toEqual(before);
  expect(await page.evaluate(() => window.localLinkFixture.dispatched.length)).toBe(1);
});

test('missing link distinguishes one-time open from one-place repair and exact undo retains the original dirty draft', async ({ page }) => {
  await setup(page); const before = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft;
  await page.getByRole('link', { name: 'Broken two', exact: true }).click({ button: 'right' });
  await expect(dialog(page)).toContainText('不存在或已移动');
  await dialog(page).getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await expect(dialog(page)).toContainText('选定的新链接');
  await dialog(page).getByRole('button', { name: '仅本次打开', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0); expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
  await page.getByRole('link', { name: 'Broken two', exact: true }).click({ button: 'right' });
  await dialog(page).getByRole('button', { name: '选择本机文件…', exact: true }).click();
  await dialog(page).getByRole('button', { name: '更新此处链接', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true }); await expect(source).toBeVisible();
  const repaired = await readLibrary(page);
  expect(repaired.imported.find(doc => doc.id === 'a')?.draft).toContain('[Broken one](missing.docx)');
  expect(repaired.imported.find(doc => doc.id === 'a')?.draft).toContain('[Broken two](<file:///D:/One/New%20folder/repaired%25%23%29.docx>)');
  await source.focus(); await source.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
});
