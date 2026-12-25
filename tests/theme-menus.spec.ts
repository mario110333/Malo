import { test, expect } from '@playwright/test';

test('document menus and native choices follow paper and dark themes on both sides', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(['One', 'Two', 'Three'].map(name => ({
    name: `${name}.md`, mimeType: 'text/markdown', buffer: Buffer.from(`# ${name}\n\nText.`),
  })));
  await page.getByRole('button', { name: '收起左侧文档库', exact: true }).click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  for (const [theme, scheme] of [['纸张', 'light'], ['深色', 'dark']] as const) {
    await page.getByRole('button', { name: '阅读设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByRole('button', { name: theme, exact: true }).click();
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    for (const side of ['left', 'right']) {
      const pane = page.locator(`[data-side=${side}]`);
      const select = pane.getByRole('combobox');
      await expect(select).toHaveCSS('color-scheme', scheme);
      const colors = await select.evaluate(el => {
        const option = el.querySelector('option:not(:disabled)')!;
        return { option: getComputedStyle(option).backgroundColor, color: getComputedStyle(option).color };
      });
      expect(colors.option).not.toBe('rgba(0, 0, 0, 0)');
      expect(colors.color).not.toBe(colors.option);
      await pane.getByRole('button', { name: '文档操作', exact: true }).click();
      const menu = pane.getByRole('menu', { name: '文档操作', exact: true });
      for (const label of ['书签', '批注', '目录', '导出']) {
        const action = menu.getByRole('button', { name: label, exact: true });
        await expect(action).toContainText(label);
        await expect(action.locator('svg').first()).toBeVisible();
        await expect(action).toHaveCSS('justify-content', 'flex-start');
      }
      await page.screenshot({ path: `work/theme-menu-${scheme}-${side}.png` });
      await page.keyboard.press('Escape');
    }
  }
  const left = page.locator('[data-side=left]');
  const rightValue = await page.locator('[data-side=right] select').inputValue();
  const choices = await left.locator('option:not(:disabled)').evaluateAll(options => options.map(o => (o as HTMLOptionElement).value));
  await left.getByRole('combobox').selectOption(choices[choices.length - 1]);
  await expect(page.locator('[data-side=right] select')).toHaveValue(rightValue);
});
