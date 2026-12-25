import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';

test.use({ actionTimeout: 10000 });
test('backup confirmation cancels safely, rejects invalid input and merges without replacing current drafts or preferences', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [{ id: 'a', name: 'Alpha.md', content: '# Alpha', draft: '# Working Alpha', origin: '本地导入', addedAt: 1 }],
    activeId: 'a', settings: { theme: 'light', width: 740 },
  })));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library').getAttribute('data-expanded') !== 'true') await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '更多资料库操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '备份与恢复…', exact: true }).click();
  const backup = page.getByRole('dialog', { name: '备份与恢复', exact: true });
  await expect(backup).toBeVisible();
  const restore = async (text: string) => {
    const chooser = page.waitForEvent('filechooser');
    await backup.getByRole('button', { name: '从备份恢复', exact: true }).click();
    await (await chooser).setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  };
  await restore('invalid backup');
  await expect(page.locator('.editor-error')).toContainText('备份读取失败');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  const incoming = JSON.stringify({ format: 'moonreader-library-backup', version: 2, snapshot: {
    imported: [{ id: 'a', name: 'Alpha.md', content: '# Incoming Alpha', origin: '本地导入', addedAt: 2 }],
    activeId: 'a', settings: { theme: 'dark', width: 900 },
  } });
  await restore(incoming);
  const confirmation = page.getByRole('dialog', { name: '恢复备份', exact: true });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).not.toBeVisible();
  await expect(backup).toBeVisible();
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await restore(incoming);
  await confirmation.getByRole('button', { name: '继续', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(2);
  const library = await readLibrary(page);
  expect(library.imported.find(doc => doc.id === 'a')?.draft).toBe('# Working Alpha');
  expect(library.imported.find(doc => doc.content === '# Incoming Alpha')?.id).not.toBe('a');
  expect(library.settings?.theme).toBe('light');
  expect(library.settings?.width).toBe(740);
});
