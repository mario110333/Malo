import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';
import { normalizeSettings } from '../lib/settings';
import { validAnnotationColor } from '../lib/annotations';

test('legacy palettes and invalid color settings normalize safely', () => {
  expect(normalizeSettings({}).annotationColors).toEqual([]);
  expect(validAnnotationColor('#123abc')).toBe(true);
  expect(validAnnotationColor('red;}body{display:none}')).toBe(false);
  expect(validAnnotationColor('orange')).toBe(true);
});

test('six named dot colors, custom palette persistence, removal and dark carets', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[type=file]').setInputFiles({
    name: 'colors.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# Colors\n\nSelect this paragraph for a custom color.',
    ),
  });
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await expect(page.locator('.base-color-list .color-dot')).toHaveCount(6);
  await page.getByLabel('颜色名称', { exact: true }).fill('海盐蓝');
  await page.getByLabel('自定义颜色', { exact: true }).fill('#78a6d2');
  await page.getByRole('button', { name: '添加颜色', exact: true }).click();
  await page.getByRole('button', { name: '曜黑', exact: true }).click();
  await expect(page.getByLabel('颜色名称', { exact: true })).toHaveCSS(
    'caret-color',
    'rgb(183, 201, 192)',
  );
  await page.getByRole('dialog').press('Escape');
  await page.locator('.reader-scroll article p').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page
    .getByRole('toolbar', { name: '添加高亮' })
    .getByRole('button', { name: '选择高亮颜色', exact: true })
    .click();
  const colors = page.getByRole('menuitemradio');
  await expect(colors).toHaveCount(7);
  await expect(colors.first()).toHaveCSS('color', 'rgb(231, 233, 237)');
  const boxes = await colors.evaluateAll((elements) =>
    elements.map((element) => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y };
    }),
  );
  expect(boxes.every((box) => box.x === boxes[0].x)).toBe(true);
  expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
  await page
    .getByRole('menuitemradio', { name: '海盐蓝', exact: true })
    .click();
  await page.getByRole('button', { name: '高亮选中文字', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => CSS.highlights.get('moon-custom-78a6d2')?.size),
    )
    .toBe(1);

  await expect
    .poll(async () => (await readLibrary(page)).annotations?.[0]?.color)
    .toBe('#78a6d2');
  await page.reload();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([{ name: '海盐蓝', value: '#78a6d2' }]);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page
    .getByRole('button', { name: '删除颜色 海盐蓝', exact: true })
    .click();
  await page.getByRole('dialog').press('Escape');
  await expect
    .poll(() =>
      page.evaluate(() => CSS.highlights.get('moon-custom-78a6d2')?.size),
    )
    .toBe(1);
  await page.locator('.reader-scroll .markdown-body p').first().click();
  await expect(page.getByRole('textbox', { name: '可视化文档编辑' })).toHaveCSS(
    'caret-color',
    'rgb(183, 201, 192)',
  );
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).focus();
  await expect(page.locator('.cm-cursor').first()).toHaveCSS(
    'border-left-color',
    'rgb(183, 201, 192)',
  );
  await page.screenshot({ path: 'work/visual-upgrade-dark.png' });
});
