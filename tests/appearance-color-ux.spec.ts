import { expect, test, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

async function openAppearance(page: Page) {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await clickAction(page, '阅读设置');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '外观', exact: true }).click();
  return dialog;
}

test('settings categories keep one frame and reachable close action, resetting page scroll at wide and narrow sizes', async ({
  page,
}) => {
  await openAppearance(page);
  const dialog = page.getByRole('dialog');
  for (const size of [
    { width: 1440, height: 1000 },
    { width: 480, height: 360 },
  ]) {
    await page.setViewportSize(size);
    let baseline: unknown;
    for (const label of ['排版', '外观', '通用', '关于Malo', '外观']) {
      await dialog.getByRole('button', { name: label, exact: true }).click();
      const geometry = await dialog.evaluate((el) => {
        const rect = (selector: string) => {
          const node = el.querySelector(selector)!;
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            font: style.fontSize,
          };
        };
        const panel = el.querySelector('.settings-page')!;
        const box = el.getBoundingClientRect();
        return {
          frame: { x: box.x, y: box.y, width: box.width, height: box.height },
          rail: rect('.settings-nav'),
          title: rect('.settings-window-head h3'),
          close: rect('.settings-window-head button'),
          scrollTop: panel.scrollTop,
          fits: panel.scrollWidth <= panel.clientWidth + 1,
        };
      });
      expect(geometry.scrollTop).toBe(0);
      expect(geometry.fits).toBe(true);
      const shared = {
        frame: geometry.frame,
        rail: geometry.rail,
        close: geometry.close,
        title: {
          y: geometry.title.y,
          height: geometry.title.height,
          font: geometry.title.font,
        },
      };
      if (!baseline) baseline = shared;
      else expect(shared).toEqual(baseline);
      await dialog.locator('.settings-page').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const close = dialog.getByRole('button', {
        name: '关闭设置',
        exact: true,
      });
      await expect(close).toBeInViewport();
      expect(
        await close.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return (
            document
              .elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
              ?.closest('button') === el
          );
        }),
      ).toBe(true);
    }
  }
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(dialog).not.toBeVisible();
});

test('custom color form rejects invalid and duplicate HEX, supports real edit and cancellation, and persists names', async ({
  page,
}) => {
  const dialog = await openAppearance(page);
  const colors = dialog.getByRole('region', { name: '批注配色', exact: true });
  const name = colors.getByLabel('颜色名称', { exact: true });
  const hex = colors.getByLabel('颜色值', { exact: true });
  const add = colors.getByRole('button', { name: '添加颜色', exact: true });
  await expect(
    colors.getByRole('button', { name: '修改', exact: true }),
  ).toHaveCount(0);
  await expect(add).toBeDisabled();
  await name.fill('海盐蓝');
  await hex.fill('#gg1234');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(add).toBeDisabled();
  await hex.fill('#78A6D2');
  await expect(hex).toHaveAttribute('aria-invalid', 'false');
  await add.click();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([{ name: '海盐蓝', value: '#78a6d2' }]);
  await name.fill('重复蓝');
  await hex.fill('#78a6d2');
  await expect(add).toBeDisabled();
  await colors.getByRole('button', { name: '修改', exact: true }).click();
  await expect(name).toHaveValue('海盐蓝');
  await expect(hex).toHaveValue('#78a6d2');
  await name.fill('未保存名称');
  await hex.fill('#112233');
  await colors.getByRole('button', { name: '取消', exact: true }).click();
  await expect(add).toBeVisible();
  expect((await readLibrary(page)).settings?.annotationColors).toEqual([
    { name: '海盐蓝', value: '#78a6d2' },
  ]);
  await colors.getByRole('button', { name: '修改', exact: true }).click();
  const longName = '海盐蓝'.repeat(10);
  await name.fill(longName);
  await colors.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([{ name: longName, value: '#78a6d2' }]);
  await page.setViewportSize({ width: 480, height: 640 });
  const row = colors.locator('.custom-color-row');
  await row.scrollIntoViewIfNeeded();
  await expect(row.locator('span[title]')).toHaveAttribute('title', longName);
  const layout = await row.evaluate((el) => {
    const label = el.querySelector('span[title]')!;
    const labelBox = label.getBoundingClientRect();
    const hexBox = el.querySelector('code')!.getBoundingClientRect();
    const [edit, remove] = [...el.querySelectorAll('button')].map((node) =>
      node.getBoundingClientRect(),
    );
    return {
      nameWidth: labelBox.width,
      truncated:
        label.scrollWidth > label.clientWidth &&
        getComputedStyle(label).textOverflow === 'ellipsis',
      nameAboveActions: labelBox.bottom <= hexBox.top,
      alignedActions:
        Math.abs(edit.y + edit.height / 2 - (remove.y + remove.height / 2)) <=
          1 &&
        Math.abs(hexBox.y + hexBox.height / 2 - (edit.y + edit.height / 2)) <=
          1,
      orderedActions: hexBox.right <= edit.left && edit.right <= remove.left,
      fits: el.scrollWidth <= el.clientWidth + 1,
    };
  });
  expect(layout.nameWidth).toBeGreaterThan(120);
  expect(layout).toMatchObject({
    truncated: true,
    nameAboveActions: true,
    alignedActions: true,
    orderedActions: true,
    fits: true,
  });
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.reload();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([{ name: longName, value: '#78a6d2' }]);
});

test('custom color limit prevents adding but permits editing and deletion', async ({
  page,
}) => {
  const palette = Array.from({ length: 24 }, (_, index) => ({
    name: `颜色${index + 1}`,
    value: `#${(index + 1).toString(16).padStart(6, '0')}`,
  }));
  await page.addInitScript((annotationColors) => {
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({ settings: { annotationColors } }),
    );
  }, palette);
  const dialog = await openAppearance(page);
  const colors = dialog.getByRole('region', { name: '批注配色', exact: true });
  await colors.getByLabel('颜色名称', { exact: true }).fill('超额颜色');
  await colors.getByLabel('颜色值', { exact: true }).fill('#abcdef');
  await expect(
    colors.getByRole('button', { name: '添加颜色', exact: true }),
  ).toBeDisabled();
  await colors
    .locator('.custom-color-row')
    .first()
    .getByRole('button', { name: '修改', exact: true })
    .click();
  await colors.getByLabel('颜色值', { exact: true }).fill('#abcdef');
  await colors.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).settings?.annotationColors?.[0]?.value,
    )
    .toBe('#abcdef');
  await colors
    .getByRole('button', { name: '删除颜色 颜色1', exact: true })
    .click();
  await colors.getByLabel('颜色名称', { exact: true }).fill('替补颜色');
  await colors.getByLabel('颜色值', { exact: true }).fill('#112233');
  await colors.getByRole('button', { name: '添加颜色', exact: true }).click();
  await expect
    .poll(
      async () => (await readLibrary(page)).settings?.annotationColors?.length,
    )
    .toBe(24);
});
