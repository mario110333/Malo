import { clickAction } from './support/actions';
import { expect, test } from '@playwright/test';
import { readLibrary } from './support/storage';

test('B4 settings keep each layout label, value and slider together at wide and narrow sizes', async ({
  page,
}) => {
  await page.goto('/');
  await clickAction(page, '阅读设置');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const geometry = await dialog.evaluate((element) => {
    const rail = element
      .querySelector('.settings-nav')!
      .getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height, rail: rail.width };
  });
  expect(geometry.width).toBe(930);
  expect(geometry.height).toBe(653);
  expect(geometry.rail).toBe(192);
  for (const [key, label] of [
    ['fontSize', '字号'],
    ['lineHeight', '行距'],
    ['width', '版心'],
  ] as const) {
    const group = dialog.locator(`[data-layout=${key}]`);
    await expect(group.locator('.layout-control-head label')).toHaveText(label);
    await expect(group.getByRole('spinbutton')).toBeVisible();
    await expect(group.getByRole('slider', { name: label })).toBeVisible();
    expect(
      await group.evaluate((element) => {
        const header = element
          .querySelector('.layout-control-head')!
          .getBoundingClientRect();
        const slider = element
          .querySelector('[data-slot=slider]')!
          .getBoundingClientRect();
        return (
          slider.top >= header.bottom &&
          slider.left >= element.getBoundingClientRect().left
        );
      }),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(dialog).toBeVisible();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await dialog.getByRole('button', { name: '通用', exact: true }).click();
  await expect(dialog.getByLabel('界面语言', { exact: true })).toBeVisible();
  const toolbarSwitch = dialog.getByRole('checkbox', {
    name: '选择文字后显示悬浮工具栏',
  });
  await expect(toolbarSwitch).toBeChecked();
  expect(
    await toolbarSwitch.evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return width === 31 && height === 18;
    }),
  ).toBe(true);
  await toolbarSwitch.focus();
  await toolbarSwitch.press('Space');
  await expect(toolbarSwitch).not.toBeChecked();
  await toolbarSwitch.press('Space');
  await expect(toolbarSwitch).toBeChecked();
  await dialog.getByRole('button', { name: '关于Malo', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: '检查更新', exact: true }),
  ).toBeVisible();
});

test('editing a custom color keeps old annotations and moves the active choice', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[type=file]').setInputFiles({
    name: 'b4-color.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# B4\n\nColor edit preserves this highlight.'),
  });
  await clickAction(page, '阅读设置');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await expect(
    page.getByRole('button', { name: '素白', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: '曜黑', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: '批注配色' })).toBeVisible();
  await page.getByLabel('颜色名称', { exact: true }).fill('晨雾蓝');
  await page.getByLabel('自定义颜色', { exact: true }).fill('#b9c9f2');
  await page.getByRole('button', { name: '添加颜色', exact: true }).click();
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
  await page
    .getByRole('menuitemradio', { name: '晨雾蓝', exact: true })
    .click();
  await page.getByRole('button', { name: '高亮选中文字', exact: true }).click();
  await expect
    .poll(async () => (await readLibrary(page)).annotations?.[0]?.color)
    .toBe('#b9c9f2');

  await clickAction(page, '阅读设置');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page
    .locator('.custom-color-row')
    .filter({ hasText: '晨雾蓝' })
    .getByRole('button', { name: '修改', exact: true })
    .click();
  await page.getByLabel('颜色名称', { exact: true }).fill('雾青');
  await page.getByLabel('自定义颜色', { exact: true }).fill('#82a9be');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([{ name: '雾青', value: '#82a9be' }]);
  await expect
    .poll(async () => (await readLibrary(page)).settings?.highlightColor)
    .toBe('#82a9be');
  expect((await readLibrary(page)).annotations?.[0]?.color).toBe('#b9c9f2');
  await page
    .getByRole('button', { name: '删除颜色 雾青', exact: true })
    .click();
  await expect
    .poll(async () => (await readLibrary(page)).settings?.annotationColors)
    .toEqual([]);
  await expect
    .poll(async () => (await readLibrary(page)).settings?.highlightColor)
    .toBe('yellow');
  expect((await readLibrary(page)).annotations?.[0]?.color).toBe('#b9c9f2');
});
