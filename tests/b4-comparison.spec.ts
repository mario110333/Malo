import { test, expect } from '@playwright/test';

async function openSource(page: import('@playwright/test').Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
}

async function openComparison(page: import('@playwright/test').Page) {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    { name: 'left.md', mimeType: 'text/markdown', buffer: Buffer.from('# Left\n\n' + 'Left reference text.\n\n'.repeat(100)) },
    { name: 'right.md', mimeType: 'text/markdown', buffer: Buffer.from('# Right\n\n' + 'Right reference text.\n\n'.repeat(100)) },
  ]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.compare-pane[data-side=left] article h1')).toHaveAttribute('aria-label','Left');
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveAttribute('aria-label','Right');
}

test('source stays inside the edited comparison pane and returns to body editing', async ({page}) => {
  await openComparison(page);
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await openSource(page);
  await expect(left.getByRole('textbox', {name:'Markdown 源码'})).toBeVisible();
  await expect(right.locator('article h1')).toHaveAttribute('aria-label','Right');
  await expect(page.locator('.comparison-reader .ProseMirror')).toHaveCount(0);
  await page.locator('.workspace-editor-slot').getByRole('button', {name:'源码预览'}).click();
  await expect(left.locator('.compare-source-preview article h1')).toHaveAttribute('aria-label','Left');
  await expect(right.locator('.compare-source-preview')).toHaveCount(0);
  await page.locator('.workspace-editor-slot').getByRole('button', {name:'源码预览'}).click();
  await expect(left.locator('.compare-source-preview')).toHaveCount(0);
  await page.locator('.workspace-editor-slot').getByRole('button', {name:'返回正文', exact:true}).click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await expect(left.locator('.markdown-editor')).toHaveCount(0);
  await expect(right.locator('article h1')).toHaveAttribute('aria-label','Right');
  await openSource(page);
  const sourceScroll = left.locator('.cm-scroller');
  await sourceScroll.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight; });
  await expect.poll(() => sourceScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', {name:'返回正文',exact:true}).click();
  await expect.poll(() => left.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async () => Number((await left.locator('.reading-progress-value > output').textContent())?.replace('%',''))).toBeGreaterThan(0);
});

test('narrow 20 percent pane keeps document actions and scoped panel reachable', async ({page}) => {
  await openComparison(page);
  const wideLeft = page.locator('.compare-pane[data-side=left]');
  const identity = (await wideLeft.locator('.document-identity').boundingBox())!;
  const actions = (await wideLeft.locator('.document-actions').boundingBox())!;
  expect(Math.abs(identity.y - actions.y)).toBeLessThan(8);
  await expect(page.locator('output.notice')).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath('comparison-wide-light.png'),animations:'disabled'});
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('.reader-shell')).toHaveClass(/theme-dark/);
  await page.screenshot({path:test.info().outputPath('comparison-wide-dark.png'),animations:'disabled'});
  await page.emulateMedia({colorScheme:'light'});
  const status = wideLeft.locator('.compare-status-bar');
  await expect(status.getByRole('slider', {name:'阅读进度'})).toBeVisible();
  await status.getByRole('slider', {name:'阅读进度'}).focus();
  await status.getByRole('slider', {name:'阅读进度'}).press('End');
  await expect.poll(() => wideLeft.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await wideLeft.locator('article p').first().click();
  await page.locator('#workspace-find-trigger').click();
  const wideSearch = page.locator('.compact-find');
  await wideSearch.getByRole('textbox',{name:'搜索本文内容'}).fill('Left reference');
  await expect(wideSearch.locator('#workspace-find-count')).toHaveText('1/100');
  await wideSearch.locator('#workspace-find-count').click();
  await expect(page.locator('#workspace-find-results-menu section > button').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await wideSearch.getByRole('button',{name:'关闭查找'}).click();
  await page.locator('#workspace-find-trigger').click();
  await expect(wideSearch.getByRole('textbox',{name:'搜索本文内容'})).toHaveValue('Left reference');
  await wideSearch.getByRole('button',{name:'关闭查找'}).click();
  await page.setViewportSize({width:480,height:360});
  const divider = page.getByRole('separator', {name:'调整双文档宽度'});
  await divider.focus();
  await divider.press('Home');
  for (let i=0;i<15;i++) await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow','20');
  await page.screenshot({path:test.info().outputPath('comparison-narrow-light.png'),animations:'disabled'});
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('.reader-shell')).toHaveClass(/theme-dark/);
  await page.screenshot({path:test.info().outputPath('comparison-narrow-dark.png'),animations:'disabled'});
  await page.emulateMedia({colorScheme:'light'});
  const left = page.locator('.compare-pane[data-side=left]');
  const bounds = (await left.boundingBox())!;
  const box = (await left.locator('select').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(bounds.x-1);
  expect(box.x+box.width).toBeLessThanOrEqual(bounds.x+bounds.width+1);
  await expect(page.locator('.document-save-status')).toBeInViewport();
  await expect(page.locator('.title-document-access')).toContainText('left.md');
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveAttribute('aria-label','Right');
  await left.locator('#compare-aux-left-bookmarks').click();
  const panel=page.locator('#compare-floating-left');
  await expect(panel).toBeVisible(); await expect(panel).toContainText('left.md');
  await expect(panel.getByRole('tab')).toHaveCount(0);
  await panel.getByRole('button',{name:'添加书签'}).click();
  await expect(panel.locator('.bookmark-card')).toHaveCount(1);
  await panel.getByRole('button',{name:'关闭',exact:true}).click();
  await expect(page.locator('.compare-pane[data-side=right] article h1')).toHaveAttribute('aria-label','Right');
});
