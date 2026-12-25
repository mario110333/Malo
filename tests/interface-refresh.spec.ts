import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';

test('narrow comparison extremes keep save and edit reachable with aligned headers and sidebars', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: 'left.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Left\n\nReadable text.'),
    },
    {
      name: 'right.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Right\n\nOther text.'),
    },
  ]);
  const leftToggle = page.getByRole('button', {
    name: '收起左侧文档库',
    exact: true,
  });
  const rightToggle = page.getByRole('button', { name: /^(收起|展开)右侧栏$/ });
  expect((await leftToggle.boundingBox())!.y).toBe(
    (await rightToggle.boundingBox())!.y,
  );
  await leftToggle.click();
  await clickAction(page, '双文档对照');
  await page.setViewportSize({ width: 480, height: 360 });
  const divider = page.getByRole('separator', { name: '调整双文档宽度' });
  for (const ratio of [20, 80]) {
    const area = (await page.locator('.comparison-columns').boundingBox())!,
      box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      ratio === 20 ? area.x + 1 : area.x + area.width - 1,
      box.y + box.height / 2,
      { steps: 3 },
    );
    await page.mouse.up();
    await expect(divider).toHaveAttribute('aria-valuenow', String(ratio));
    for (const side of ['left', 'right']) {
      const pane = page.locator(`[data-side=${side}]`),
        bounds = (await pane.boundingBox())!;
      for (const item of [
        pane.locator('.document-save-status'),
        pane.getByRole('button', {
          name: side === 'left' ? '编辑左侧文档' : '编辑右侧文档',
        }),
      ]) {
        const rect = (await item.boundingBox())!;
        expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
        expect(rect.x + rect.width).toBeLessThanOrEqual(
          bounds.x + bounds.width,
        );
      }
    }
    const heights = await page
      .locator('.compare-pane .document-header')
      .evaluateAll((nodes) => nodes.map((node) => node.clientHeight));
    expect(heights[0]).toBe(heights[1]);
  }
  await page.screenshot({ path: 'work/interface-refresh/extreme-light.png' });
  await page.keyboard.press('d');
  await page.screenshot({ path: 'work/interface-refresh/extreme-dark.png' });
  await expect(
    page.getByRole('button', { name: /^(收起|展开)右侧栏$/ }),
  ).toHaveCount(0);
  await page
    .locator('[data-side=right]')
    .getByRole('button', { name: '编辑右侧文档' })
    .click();
  await expect(
    page
      .locator('[data-side=right]')
      .getByRole('button', { name: '返回阅读', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'work/interface-refresh/extreme-edit.png' });
});

test('export and close dialogs fit a small viewport and only reveal resource recovery after failure', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .locator('input[type=file][accept=".md,.markdown,.txt"]')
    .setInputFiles({
      name: 'dialog.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Dialog\n\nText'),
    });
  await page.setViewportSize({ width: 480, height: 360 });
  await clickAction(page, '导出');
  await expect(page.locator('.missing-resources')).toHaveCount(0);
  await page.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  const dialog = page.getByRole('dialog');
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(360);
  await expect(dialog.locator('[data-dialog-close]')).toBeFocused();
  await page.screenshot({ path: 'work/interface-refresh/export-final.png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
