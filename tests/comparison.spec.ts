import { test, expect, type Page } from '@playwright/test';
async function open(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    { name: 'one.md', mimeType: 'text/markdown', buffer: Buffer.from('# One\n\nUnique first quotation for a persistent annotation.\n\nFootnote[^one].\n\n[^one]: First footnote.\n\n' + 'One paragraph.\n\n'.repeat(150)) },
    { name: 'two.md', mimeType: 'text/markdown', buffer: Buffer.from('# Two\n\nUnique second quotation for a persistent annotation.\n\nFootnote[^one].\n\n[^one]: Second footnote.\n\n' + 'Two paragraph.\n\n'.repeat(240)) },
  ]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('[data-side=left] article h1')).toHaveAttribute('aria-label', 'One');
  await expect(page.locator('[data-side=right] article h1')).toHaveAttribute('aria-label', 'Two');
}

test('comparison keeps independent positions, links progress optionally, swaps and resumes', async ({ page }) => {
  await open(page);
  const left = page.locator('[data-side=left] .compare-scroll');
  const right = page.locator('[data-side=right] .compare-scroll');
  await left.evaluate(element => { element.scrollTop = 1000; });
  await expect.poll(() => left.evaluate(element => element.scrollTop)).toBe(1000);
  await expect.poll(() => page.locator('[data-side=left] .reading-progress-value > output').textContent()).not.toBe('0%');
  expect(await right.evaluate(element => element.scrollTop)).toBe(0);
  await right.evaluate(element => { element.scrollTop = 1700; });
  await expect.poll(() => page.locator('[data-side=right] .reading-progress-value > output').textContent()).not.toBe('0%');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect.poll(() => left.evaluate(element => element.scrollTop)).toBeCloseTo(1000, 0);
  await expect.poll(() => right.evaluate(element => element.scrollTop)).toBeCloseTo(1700, 0);
  await page.getByRole('button', { name: '按进度联动', exact: true }).click();
  await expect(page.getByRole('button', { name: '按进度联动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await left.evaluate(element => { element.scrollTop = 2300; });
  await expect.poll(async () => Math.abs(await left.evaluate(element => element.scrollTop / (element.scrollHeight - element.clientHeight)) - await right.evaluate(element => element.scrollTop / (element.scrollHeight - element.clientHeight)))).toBeLessThan(0.015);
  await page.getByRole('button', { name: '按进度联动', exact: true }).click();
  await page.getByRole('button', { name: '交换文档', exact: true }).click();
  await expect(page.locator('[data-side=left] article h1')).toHaveAttribute('aria-label', 'Two');
  await page.setViewportSize({ width: 800, height: 700 });
  await expect(page.locator('.workspace')).toHaveClass(/comparing/);
  await expect(page.locator('#document-library')).toBeHidden();
  const bounds = await page.locator('.comparison-columns').evaluate(element => {
    const stage = element.closest('.reading-stage')!.getBoundingClientRect();
    const columns = element.getBoundingClientRect();
    const panes = [...element.querySelectorAll<HTMLElement>('.compare-pane')].map(pane => pane.getBoundingClientRect());
    return {
      stageLeft: stage.left, stageRight: stage.right,
      columnsLeft: columns.left, columnsRight: columns.right,
      left: { left: panes[0].left, right: panes[0].right },
      right: { left: panes[1].left, right: panes[1].right },
    };
  });
  expect(bounds.columnsLeft).toBeGreaterThanOrEqual(bounds.stageLeft - 1);
  expect(bounds.columnsRight).toBeLessThanOrEqual(bounds.stageRight + 1);
  expect(bounds.left.left).toBeGreaterThanOrEqual(bounds.columnsLeft - 1);
  expect(bounds.right.right).toBeLessThanOrEqual(bounds.columnsRight + 1);
  expect(bounds.right.left - bounds.left.right).toBeCloseTo(28, 0);
  await page.screenshot({ path: 'work/comparison-narrow.png' });
  expect(await page.locator('.comparison-columns').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThan(3);
});

test('comparison preserves drafts when returning to editing and restores positions after reload', async ({ page }) => {
  await open(page);
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await left.getByRole('button', { name: '编辑左侧文档' }).click();
  await left.getByRole('button', { name: '源码', exact: true }).click();
  await left.getByRole('textbox', { name: 'Markdown 源码' }).fill('# One\n\n保留未保存的草稿。\n\n' + 'Draft paragraph.\n\n'.repeat(100));
  await expect(right.locator('article h1')).toHaveAttribute('aria-label', 'Two');
  await left.getByRole('button', { name: '返回阅读' }).click();
  await expect(left.locator('article')).toContainText('保留未保存的草稿。');
  await right.locator('article p').first().click();
  await right.getByRole('button', { name: '编辑右侧文档' }).click();
  await right.getByRole('button', { name: '源码', exact: true }).click();
  await expect(right.getByRole('textbox', { name: 'Markdown 源码' })).toContainText('# Two');
  await expect(left.locator('article')).toContainText('保留未保存的草稿。');
  await right.getByRole('button', { name: '返回阅读' }).click();
  await left.getByRole('button', { name: '编辑左侧文档' }).click();
  await left.getByRole('button', { name: '源码', exact: true }).click();
  await left.getByRole('textbox', { name: 'Markdown 源码' }).press('Control+Home');
  await expect(left.getByRole('textbox', { name: 'Markdown 源码' })).toContainText('保留未保存的草稿。');
  await left.getByRole('button', { name: '返回阅读' }).click();
  await left.locator('.compare-scroll').evaluate(element => { element.scrollTop = 900; });
  await expect.poll(() => left.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeCloseTo(900, 0);
  await expect.poll(() => left.locator('.reading-progress-value > output').textContent()).not.toBe('0%');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.reload();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect.poll(() => page.locator('[data-side=left] .compare-scroll').evaluate(element => element.scrollTop)).toBeCloseTo(900, 0);
  await expect(page.locator('[data-side=left] article')).toContainText('保留未保存的草稿。');
});

test('focused pane owns bookmarks, highlights, search and footnote anchors', async ({ page }) => {
  await open(page);
  const right = page.locator('[data-side=right]');
  await right.locator('article p').first().click();
  await right.locator('#compare-aux-right-bookmarks').click();
  const panel = page.locator('#compare-floating-right');
  await panel.getByRole('button', { name: '添加书签' }).click();
  await expect(panel.locator('.bookmark-card')).toHaveCount(1);
  await expect(panel.locator('.bookmark-card')).toContainText('two.md');
  await expect(page.locator('#compare-floating-left')).toBeHidden();
  await panel.getByRole('button', { name: '关闭' }).click();
  await right.locator('article p').first().evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); });
  await right.locator('.compare-selection').getByRole('button', { name: '高亮选中文字', exact: true }).click();
  await right.locator('#compare-aux-right-annotations').click();
  await expect(panel.locator('.annotation-card')).toHaveCount(1);
  expect(await page.evaluate(() => CSS.highlights.get('cmp-left-yellow')?.size ?? 0)).toBe(0);
  expect(await page.evaluate(() => CSS.highlights.get('cmp-right-yellow')?.size)).toBe(1);
  await panel.getByRole('button', { name: '关闭' }).click();
  await right.locator('article p').first().click();
  await page.keyboard.press('Control+f');
  const search = page.locator('.compact-find');
  await search.getByRole('textbox', { name: '搜索本文内容' }).fill('second quotation');
  await expect(search.locator('#workspace-find-count')).toHaveText('1/1');
  await search.getByRole('button', { name: '下一个结果' }).click();
  await expect.poll(() => page.evaluate(() => {
    const id = document.querySelector<HTMLElement>('[data-side=right][data-find-document]')?.dataset.findDocument;
    return id ? CSS.highlights.get(`workspace-find-${id}-current`)?.size : 0;
  })).toBe(1);
  expect(await page.evaluate(() => {
    const id = document.querySelector<HTMLElement>('[data-side=left][data-find-document]')?.dataset.findDocument;
    return id ? CSS.highlights.get(`workspace-find-${id}-current`)?.size ?? 0 : 0;
  })).toBe(0);
  await search.getByRole('button', { name: '关闭查找' }).click();
  await right.locator('.footnote-ref a').click();
  await expect(right.locator('.footnote-backref')).toBeInViewport();
  expect(await page.locator('[data-side=left] .compare-scroll').evaluate(element => element.scrollTop)).toBe(0);
  expect(await page.locator('.comparison-reader [id]').evaluateAll(elements => new Set(elements.map(element => element.id)).size === elements.length)).toBe(true);
});
