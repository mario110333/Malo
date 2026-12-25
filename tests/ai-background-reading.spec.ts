import { expect, test } from '@playwright/test';
import { verifyBackgroundReading } from './support/ai-background-reading';

test('a pending AI reply can be followed from its document without sending the request twice', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved', { timeout: 30000 });
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({
    name: '阅读进度.md', mimeType: 'text/plain', buffer: Buffer.from('# 阅读进度\n\n今天开始阅读新的一章。'),
  });
  await verifyBackgroundReading(page);
});
