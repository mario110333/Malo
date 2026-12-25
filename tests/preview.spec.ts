import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';

test('15-01 live typography sample preserves math, inline marks and the actual manuscript location', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'preview.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# 开篇\n\n' +
        '前面的内容。\n\n'.repeat(30) +
        '## 预览目标\n\n这是**加粗文字**和公式 $x^2 + y^2 = z^2$。\n\n![图片](/examples/reading-diagram.svg)\n\n' +
        '日本語の文章と 한국어 문장. English text.\n\n'.repeat(20),
    ),
  });
  await expect(page.locator('article h2')).toHaveAccessibleName('预览目标');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100); // Initial document-position restoration finishes before scrolling.
  await page.locator('.reader-scroll').evaluate((el) => {
    const h = document.querySelector('article h2')!;
    el.scrollTop +=
      h.getBoundingClientRect().top - el.getBoundingClientRect().top;
  });
  await page.waitForTimeout(150);
  await clickAction(page,'阅读设置');
  const preview = page.locator('.font-preview .markdown-body');
  await expect(preview).toContainText('站台的钟');
  await expect(preview).toContainText('Field Notes');
  await expect(preview).toContainText('135');
  await expect(page.locator('article strong').first()).toHaveText('加粗文字');
  await expect(page.locator('article .katex').first()).toBeAttached();
  await expect(preview.locator('img, [id], a')).toHaveCount(0);
  const snapshot = await preview.innerHTML();
  await page.getByRole('combobox',{name:'正文字体'}).selectOption('sans');
  await expect(preview).toHaveCSS('font-family', /Noto Sans/);
  await page.getByRole('combobox',{name:'字重'}).selectOption('900');
  await expect(preview).toHaveCSS('font-weight', '900');
  await page.getByRole('slider', { name: '字号', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(preview).toHaveCSS('font-size', '24px');
  await expect(preview).toHaveCSS('line-height','46.8px');
  expect(await preview.innerHTML()).toBe(snapshot);
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect.poll(()=>page.locator('.reader-scroll').evaluate(el=>Math.abs(el.querySelector('h2')!.getBoundingClientRect().top-el.getBoundingClientRect().top))).toBeLessThan(4);
  await page.locator('.reader-scroll').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.waitForTimeout(150);
  await clickAction(page,'阅读设置');
  await expect(preview).toContainText('站台的钟');
  await expect(
    page.getByRole('slider', { name: '文档缩放', exact: true }),
  ).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath('font-preview.png')});
});

test('layout peek holds throughout dragging and numeric editing, then smoothly restores', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'peek.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 阅读\n\n' + '这是用于检查排版的正文。'.repeat(500)),
  });
  await expect(page.locator('article h1')).toBeVisible();
  await clickAction(page,'阅读设置');
  const dialog=page.locator('dialog.settings-window');
  const slider = page.getByRole('slider', { name: '字号', exact: true });
  const box = (await dialog.locator('[data-layout=fontSize] [data-slot=slider-thumb]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1400);
  await expect(dialog).toHaveClass(/is-peeking/);
  await expect(page.locator('[data-layout=fontSize]')).toHaveCSS(
    'opacity',
    '1',
  );
  await expect(page.locator('.font-settings-grid')).toHaveCSS('opacity', '0');
  expect(
    await dialog.evaluate(
      (el) => getComputedStyle(el, '::backdrop').backdropFilter,
    ),
  ).toBe('none');
  await expect(page.locator('.reader-scroll')).toHaveCSS('filter','none');
  await page.screenshot({path:test.info().outputPath('layout-peek.png')});
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/, { timeout: 500 });
  await expect(page.locator('.font-settings-grid')).toHaveCSS('opacity', '1', {
    timeout: 700,
  });
  const input = page.getByRole('spinbutton', { name: '行距数值' });
  await input.fill('1.94');
  await page.waitForTimeout(1300);
  await expect(dialog).toHaveClass(/is-peeking/);
  await input.press('Enter');
  await expect(
    page.getByRole('slider', { name: '行距', exact: true }),
  ).toHaveValue('195');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await slider.focus();
  await slider.press('End');
  await expect(dialog).toHaveClass(/is-peeking/);
  await expect(dialog).not.toHaveClass(/is-peeking/);
});

test('empty library provides localized font sample without fading an empty reader', async ({
  page,
}) => {
  await page.goto('/');
  await clickAction(page,'阅读设置');
  await expect(page.locator('.font-preview')).toContainText('站台的钟');
  await expect(
    page.locator('.font-preview > strong, .font-preview > .setting-help'),
  ).toHaveCount(0);
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByLabel('界面语言').selectOption('en');
  await page.getByRole('button', { name: 'Typography', exact: true }).click();
  await expect(page.locator('.font-preview')).toContainText(
    'Field Notes',
  );
  await page.getByRole('slider', { name: 'Font size', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('dialog')).not.toHaveClass(/is-peeking/);
});
