import { test, expect } from '@playwright/test';

for (const editing of [false, true]) test(`code copy restores its action after success and failure in ${editing ? 'direct editing' : 'reading'}`, async ({ page }) => {
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => {
      if (++calls === 2) throw new DOMException('Denied', 'NotAllowedError');
      Object.assign(window, { copiedCode: value });
    } } });
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'copy.md', mimeType: 'text/plain', buffer: Buffer.from('# 复制\n\n可编辑段落\n\n```js\n  run();\n```'),
  });
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  if (editing) await page.locator('article.markdown-body').getByText('可编辑段落').click();
  const copy = page.getByRole('button', { name: '复制代码', exact: true });
  await page.locator('article pre:visible').first().hover();
  await copy.click(); await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copiedCode: string }).copiedCode)).toMatch(/^  run\(\);\n?$/);
  await expect(copy).toBeVisible();
  await copy.click(); await expect(page.getByRole('button', { name: '复制失败，请手动选择代码', exact: true })).toBeVisible();
  await expect(copy).toBeVisible();
  await copy.press('Enter'); await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
});

test('expanded tables retain native drag selection and copied text in reading and direct editing', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'selection.md', mimeType: 'text/plain', buffer: Buffer.from('# 标题\n\n普通正文\n\n| 列名 | 内容 |\n| --- | --- |\n| 说明 | TABLETEXT |'),
  });
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  for (const editing of [false, true]) {
    if (editing) await page.locator('article.markdown-body').getByText('普通正文').click();
    const opener = page.getByRole('button', { name: '展开表格', exact: true });
    await page.locator('article table:visible').first().hover();
    await opener.click();
    const dialog = page.getByRole('dialog', { name: '展开表格', exact: true });
    const target = dialog.getByText('TABLETEXT', { exact: true });
    const rect = await target.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      const rect = range.getBoundingClientRect(); return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(rect.left + 1, rect.y); await page.mouse.down();
    await page.mouse.move(rect.right - 1, rect.y, { steps: 12 }); await page.mouse.up();
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('TABLETEXT');
    await page.keyboard.press('Control+c');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('TABLETEXT');
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('missing section links dismiss their guidance in both single and paired reading', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles(['left', 'right'].map(side => ({
    name: side + '.md', mimeType: 'text/plain', buffer: Buffer.from('# ' + side + '\n\n[查找小节](#missing-section)'),
  })));
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  const notice = page.getByText('找不到链接指向的段落。', { exact: true });
  await page.getByRole('link', { name: '查找小节' }).click();
  await expect(notice).toBeVisible(); await expect(notice).toBeHidden();
  await page.getByRole('switch', { name: '双文档对照', exact: true }).click();
  await page.locator('.malo-compare-picker button[data-document]').first().click();
  for (const side of ['left', 'right']) {
    await page.locator(`.compare-pane[data-side=${side}]`).getByRole('link', { name: '查找小节' }).click();
    await expect(notice).toBeVisible(); await page.keyboard.press('Escape'); await expect(notice).toBeHidden();
  }
});

test('image viewer fits large images, supports keyboard zoom and restores focus and position', async ({ page }) => {
  await page.route('**/large-test.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="6000" height="4000"><rect width="6000" height="4000" fill="teal"/></svg>' }));
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({ name: 'media.md', mimeType: 'text/markdown', buffer: Buffer.from('# Media\n\n![Large](large-test.svg)\n\n' + 'Paragraph.\n\n'.repeat(80)) });
  const image = page.locator('article img');
  expect(await image.evaluate(img => ({ background: getComputedStyle(img).backgroundColor, border: getComputedStyle(img).borderTopWidth }))).toEqual({ background: 'rgba(0, 0, 0, 0)', border: '0px' });
  await image.focus();
  const position = await page.locator('.reader-scroll').evaluate(el => el.scrollTop);
  const fontSize = await page.locator('article').evaluate(el => getComputedStyle(el).fontSize);
  await image.press('Enter');
  const dialog = page.getByRole('dialog', { name: '图片查看' });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(6000);
  const imageBox = await dialog.locator('img').boundingBox();
  expect(imageBox!.width).toBeLessThan(1440);
  await dialog.getByRole('button', { name: '100%' }).click();
  await expect(dialog.locator('output')).toHaveText('100%');
  await dialog.press('+');
  await expect(dialog.locator('output')).toHaveText('125%');
  await dialog.press('0');
  await expect(dialog.locator('output')).toHaveText('适应窗口');
  await page.setViewportSize({ width: 640, height: 600 });
  await page.screenshot({ path: 'work/media-viewer-narrow.png' });
  expect((await dialog.boundingBox())!.width).toBeLessThan(640);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(image).toBeFocused();
  expect(await page.locator('article').evaluate(el => getComputedStyle(el).fontSize)).toBe(fontSize);
  expect(await page.locator('.reader-scroll').evaluate(el => el.scrollTop)).toBeCloseTo(position, 0);
});

test('code copy preserves indentation; tables expand and failed images retry', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } }));
  let requests = 0;
  await page.route('**/retry-test.svg', route => { requests++; return requests === 1 ? route.abort() : route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>' }); });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({ name: 'tools.md', mimeType: 'text/markdown', buffer: Buffer.from('# Tools\n\n```js\nfunction test() {\n\treturn 42;\n}\n```\n\n| A | B |\n|---|---|\n| [Link](other.md) | Value |\n\n![Retry](retry-test.svg)') });
  await page.locator('article pre:visible').first().hover();
  await page.getByRole('button', { name: '复制代码', exact: true }).click();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('function test() {\n\treturn 42;\n}\n');
  await page.locator('article table:visible').first().hover();
  await page.getByRole('button', { name: '展开表格', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '展开表格' });
  await expect(dialog.locator('td').last()).toHaveText('Value');
  await expect(dialog.locator('a')).toHaveCount(0);
  await dialog.press('Escape');
  await expect(page.locator('.image-failure-actions')).toContainText('图片未能加载');
  await page.getByRole('button', { name: '重试图片' }).click();
  await expect.poll(() => page.locator('article img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(20);
  await expect(page.getByRole('button', { name: '重试图片' })).toHaveCount(0);
  await expect(page.locator('.document-resource-notice')).toHaveCount(0);
});

test('image resource notices are isolated across documents and comparison panes', async ({ page }) => {
  let ready = false;
  await page.route('**/missing.svg', route => ready
    ? route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>' })
    : route.abort());
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'broken', name: 'broken.md', content: '# Broken\n\n![Missing](missing.svg)\n\n![Second](missing.svg)', origin: '本地导入', addedAt: 1 },
      { id: 'healthy', name: 'healthy.md', content: '# Healthy\n\nNo missing resources.', origin: '本地导入', addedAt: 2 },
    ], activeId: 'broken', settings: { theme: 'dark', followSystemTheme: false },
  })));
  await page.goto('/');
  const notice = page.locator('.document-resource-notice');
  await expect(notice).toContainText('文档中有图片未能加载 (2)');
  await page.setViewportSize({ width: 480, height: 760 });
  expect(await notice.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth)).toBe(true);
  if (!await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  await page.locator('#document-library .library-search input').fill('healthy.md');
  await page.locator('#document-library .doc-card').getByText('healthy.md', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Healthy', exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('switch', { name: '双文档对照', exact: true }).click();
  await page.locator('.malo-compare-picker button[data-document=broken]').click();
  await expect(page.getByRole('heading', { name: 'Broken', exact: true })).toBeVisible();
  await expect(notice).toHaveCount(1);
  const owner = notice.locator('xpath=ancestor::*[contains(@class,"compare-pane")]').first();
  await expect(owner.getByRole('heading', { name: 'Broken', exact: true })).toBeVisible();
  ready = true;
  await notice.getByRole('button', { name: '重试所有未加载图片', exact: true }).click();
  await expect(notice).toHaveCount(0);
});

test('editable image failures clear on removal and return on undo without changing the draft', async ({ page }) => {
  await page.route('**/missing.svg', route => route.abort());
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({ name: 'broken.md', mimeType: 'text/markdown', buffer: Buffer.from('# Broken\n\nClick this passage to edit.\n\n![Missing](missing.svg)') });
  await expect(page.locator('.image-failure-actions')).toContainText('图片未能加载');
  await page.locator('.reader-scroll article p').first().click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  await expect(editor.locator('.image-failure-actions')).toHaveCount(1);
  await editor.locator('img[alt="Missing"]').hover();
  await expect(page.locator('.markdown-image-tools')).toHaveCount(1);
  await expect(page.getByRole('button', { name:'替换图片', exact:true })).toHaveCount(1);
  await editor.locator('img[alt="Missing"]').click();
  await page.keyboard.press('Backspace');
  await expect(editor.locator('img[alt="Missing"]')).toHaveCount(0);
  await expect(editor.locator('.image-failure-actions')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(editor.locator('img[alt="Missing"]')).toHaveCount(1);
  await expect(editor.locator('.image-failure-actions')).toContainText('图片未能加载');
});
