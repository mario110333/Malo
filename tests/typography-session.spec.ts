import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

test('typography trial restores only its opening values and a new opening keeps the last trial', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    settings: { font: 'serif', fontSize: 21, fontWeight: 550, lineHeight: 180, width: 820, zoom: 125, theme: 'paper', followSystemTheme: false },
    imported: [{ id: 'trial', name: 'trial.md', content: '# Trial\n\nKeep my text.', origin: '本地导入', addedAt: 1 }], activeId: 'trial',
  })));
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveAttribute('aria-label', 'Trial');
  await clickAction(page, '阅读设置');
  const dialog = page.locator('.settings-window');
  const restore = dialog.getByRole('button', { name: '还原本次调整', exact: true });
  await expect(restore).toBeDisabled();
  await dialog.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  await expect(dialog.getByRole('spinbutton', { name: '字号数值' })).toHaveValue('18');
  await dialog.getByRole('button', { name: '外观', exact: true }).click();
  await dialog.getByRole('button', { name: '墨青', exact: true }).click();
  await dialog.getByRole('button', { name: '排版', exact: true }).click();
  await restore.click();
  await expect(dialog.getByRole('spinbutton', { name: '字号数值' })).toHaveValue('21');
  await expect(dialog.getByRole('spinbutton', { name: '行距数值' })).toHaveValue('1.80');
  await expect(dialog.getByRole('spinbutton', { name: '版心数值' })).toHaveValue('820');
  await expect(dialog.getByRole('button', { name: '有衬线', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('slider', { name: '字体粗细', exact: true })).toHaveAttribute('aria-valuenow', '550');
  await expect(restore).toBeDisabled();
  await dialog.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await clickAction(page, '阅读设置');
  await expect(restore).toBeDisabled();
  await dialog.getByRole('button', { name: '有衬线', exact: true }).click();
  await restore.click();
  await expect(dialog.getByRole('button', { name: '无衬线', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).settings).toMatchObject({ font: 'sans', fontSize: 18, fontWeight: 400, lineHeight: 195, width: 740, zoom: 125, theme: 'ink' });
  await page.reload();
  await expect(page.locator('article h1')).toHaveAttribute('aria-label', 'Trial');
});

test('restore typography actions stay reachable in four themes at a narrow reduced-motion window', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await clickAction(page, '阅读设置');
  const dialog = page.locator('.settings-window');
  for (const theme of ['素白', '曜黑', '纸杏', '墨青']) {
    await dialog.getByRole('button', { name: '外观', exact: true }).click();
    await dialog.getByRole('button', { name: theme, exact: true }).click();
    await dialog.getByRole('button', { name: '排版', exact: true }).click();
    await dialog.getByRole('button', { name: '有衬线', exact: true }).click();
    const restore = dialog.getByRole('button', { name: '还原本次调整', exact: true });
    await restore.scrollIntoViewIfNeeded();
    await restore.focus();
    await expect(restore).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(restore).toBeDisabled();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: `output/2026-11-13-n-save-settings/typography-${theme}.png` });
  }
});
