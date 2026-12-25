import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';

test('recovery entry closes settings and requests native copy recovery', async ({ page }) => {
  await page.addInitScript(() => {
    const messages: string[] = [];
    Object.assign(window, { __recoveryMessages: messages, chrome: { webview: {
      postMessage: (message: string) => messages.push(message),
      addEventListener: () => {}, removeEventListener: () => {},
    } } });
  });
  await page.goto('/');
  await clickAction(page, '阅读设置');
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByRole('button', { name: '选择副本', exact: true }).click();
  await expect(page.locator('.settings-window')).not.toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __recoveryMessages: string[] }).__recoveryMessages)).toContain('recover-file-copy');
});

test('browser mode does not offer native recovery', async ({ page }) => {
  await page.goto('/');
  await clickAction(page, '阅读设置');
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await expect(page.getByRole('button', { name: '选择副本', exact: true })).toHaveCount(0);
});
