import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

const content = (name: string) => `# ${name}\n\nOpening passage\n\n` +
  ['Alpha', 'Beta', 'Final'].map(title => `## ${title}\n\n${Array.from({ length: 16 }, (_, i) => `${name} ${title} passage ${i}. Reading and writing share this document.\n\n`).join('')}`).join('');
async function open(page: Page, unsetLock = false) {
  await page.addInitScript(({ a, b, unsetLock }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'a', name: 'left.md', content: a, origin: '本地导入', addedAt: 1, locked: false },
      { id: 'b', name: 'right.md', content: b, origin: '本地导入', addedAt: 2, ...(unsetLock ? {} : { locked: false }) },
      { id: 'c', name: 'reference.md', content: '# Reference\n\nLocked reference', origin: '本地导入', addedAt: 3, locked: true },
    ], activeId: 'a', settings: { theme: 'dark', followSystemTheme: false },
  })), { a: content('Left'), b: content('Right'), unsetLock });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Left', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  return { left: page.locator('.compare-pane[data-side=left]'), right: page.locator('.compare-pane[data-side=right]') };
}

for (const side of ['left', 'right'] as const) test(`${side} first activation retains chapters and only actual changes show unsaved`, async ({ page }) => {
  const panes = await open(page), pane = panes[side];
  const chapters = pane.locator('.chapter-rail-sections button');
  await expect(chapters).toHaveCount(3);
  await pane.locator('.markdown-body p').first().click();
  await expect(pane.locator('.ProseMirror')).toBeVisible();
  await expect(chapters).toHaveCount(3);
  await expect(pane.getByText('编辑中', { exact: true })).toHaveCount(0);
  await expect(pane.locator('.compare-document-status')).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === (side === 'left' ? 'a' : 'b'))?.draft).toBeUndefined();
  await page.keyboard.type('CHANGED');
  await expect(pane.locator('.compare-document-status')).toHaveText('未保存');
  await expect(panes[side === 'left' ? 'right' : 'left'].locator('.compare-document-status')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(pane.locator('.compare-document-status')).toHaveCount(0);
  await pane.getByRole('button', { name: '2. Beta', exact: true }).click();
  await expect(pane.locator('.ProseMirror h2').filter({ hasText: 'Beta' })).toBeInViewport();
  await expect(pane.locator('.reading-chapter')).toContainText('Beta');
  if (side === 'left') await page.screenshot({ path: 'output/2026-10-06-dual-outline/editing-chapters.png' });
});

test('edited outline stays current through search, lock and source return', async ({ page }) => {
  const { left } = await open(page);
  await left.locator('.markdown-body p').first().click();
  const editor = left.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  await editor.press('Control+End'); await editor.press('Enter'); await editor.press('Enter');
  await page.keyboard.type('## Added'); await page.keyboard.press('Enter');
  await expect(left.locator('.chapter-rail-sections button')).toHaveCount(4);
  await left.locator('#compare-progress-outline-left').click();
  await expect(page.locator('#compare-floating-left .toc-list').getByRole('button', { name: 'Added', exact: true })).toBeVisible();
  await left.locator('#compare-progress-outline-left').click();
  await page.getByRole('button', { name: '搜索本文内容', exact: true }).click();
  await expect(left.locator('.chapter-rail-sections button')).toHaveCount(4);
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await expect(left.locator('.chapter-rail-sections button')).toHaveCount(4);
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await expect(left.locator('.cm-content')).toContainText('Added');
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(left.locator('.chapter-rail-sections button')).toHaveCount(4);
  await expect(left.locator('.compare-document-status')).toHaveText('未保存');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
});

test('ordinary comparison preserves absent and explicit lock choices after reload', async ({ page }) => {
  const { right } = await open(page, true);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'b')?.locked).toBeUndefined();
  await right.locator('.markdown-body p').first().click();
  await expect(right.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'true');
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const docs = (await readLibrary(page)).imported;
  expect(docs.find(doc => doc.id === 'a')?.locked).toBe(false);
  expect(docs.find(doc => doc.id === 'b')?.locked).toBeUndefined();
  expect(docs.find(doc => doc.id === 'c')?.locked).toBe(true);
  expect(docs.find(doc => doc.id === 'b')?.draft).toBeUndefined();
});

test('explicit reading scroll resumes linking without dropping the active editor or draft', async ({ page }) => {
  const { left, right } = await open(page);
  await page.getByRole('button', { name: '按进度联动', exact: true }).click();
  await expect(page.getByRole('button', { name: '按进度联动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await left.locator('.markdown-body p').first().click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  const rightScroll = right.locator('.compare-scroll'), leftScroll = left.locator('.compare-scroll');
  await rightScroll.hover(); await page.mouse.wheel(0, 700);
  await expect.poll(() => rightScroll.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  const difference = () => Promise.all([leftScroll, rightScroll].map(view => view.evaluate(el => el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)))).then(([a, b]) => Math.abs(a - b));
  await expect.poll(difference).toBeLessThan(0.02);
  await expect(page.getByRole('button', { name: '按进度联动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await left.locator('.ProseMirror p').nth(12).click(); await page.keyboard.type('PAUSED');
  await expect(left.locator('.compare-document-status')).toHaveText('未保存');
  const rightTop = await rightScroll.evaluate(el => el.scrollTop);
  await leftScroll.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(() => rightScroll.evaluate(el => el.scrollTop)).toBe(rightTop);
  await rightScroll.hover(); await page.mouse.wheel(0, 250);
  await expect.poll(difference).toBeLessThan(0.02);
  await expect(left.locator('.ProseMirror')).toContainText('PAUSED');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('PAUSED');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'b')?.draft).toBeUndefined();
});

test('source editing keeps linking paused until body return and a reading gesture', async ({ page }) => {
  const { left, right } = await open(page);
  await page.getByRole('button', { name: '按进度联动', exact: true }).click();
  await expect(page.getByRole('button', { name: '按进度联动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await left.locator('.markdown-body p').first().click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const source = left.locator('.cm-scroller');
  await expect(source).toBeVisible();
  await page.getByRole('button', { name: '联动方式', exact: true }).click();
  await expect(page.getByRole('menuitemradio', { name: '按章节联动', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  const sourceTop = await source.evaluate(el => el.scrollTop);
  const rightScroll = right.locator('.compare-scroll');
  await rightScroll.hover(); await page.mouse.wheel(0, 700);
  await expect.poll(() => rightScroll.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await expect(page.getByRole('button', { name: '编辑期间暂停联动', exact: true })).toBeVisible();
  expect(await source.evaluate(el => el.scrollTop)).toBe(sourceTop);
  // Return uses the currently focused source editor's explicit control.
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await rightScroll.hover(); await page.mouse.wheel(0, 250);
  await expect.poll(() => Promise.all([left.locator('.compare-scroll'), rightScroll].map(view => view.evaluate(el => el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight)))).then(([a, b]) => Math.abs(a - b))).toBeLessThan(0.02);
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBeUndefined();
});
