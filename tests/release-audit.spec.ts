import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
test('source-only edits pause small preview rendering and resume the latest draft', async ({
  page,
}) => {
  await page.route('**/lib/markdown.ts*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      'const imagePaths = new Set()',
      'globalThis.__auditRenderCount = (globalThis.__auditRenderCount || 0) + 1; const imagePaths = new Set()',
    );
    await route.fulfill({ response, body });
  });
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .setInputFiles({
      name: 'paused.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('# Before\n\n' + 'Paragraph words.\n\n'.repeat(100)),
    });
  await expect(page.locator('article:visible h1')).toHaveText('Before');
  const count = () =>
    page.evaluate(() =>
      Number(Reflect.get(globalThis, '__auditRenderCount') ?? 0),
    );
  expect(await count()).toBeGreaterThan(0);
  await clickAction(page, '源码编辑');
  const before = await count();
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+End');
  await editor.press('Enter');
  await editor.pressSequentially('Latest draft content');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain('Latest draft content');
  expect(await count()).toBe(before);
  await clickAction(page, '源码预览');
  await expect(page.locator('article:visible')).toContainText(
    'Latest draft content',
  );
  expect(await count()).toBeGreaterThan(before);
});
