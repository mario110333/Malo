import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';

test('Ctrl F and F3 use the global bar in source without loading native CodeMirror search UI', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [{ id: 'search-source', name: 'source.md', content: '# Source\n\nneedle needle\n\n[visible](https://needle.example)', origin: '本地导入', addedAt: 1 }], activeId: 'search-source', settings: { theme: 'light' },
  })));
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Source');
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: '搜索本文内容', exact: true });
  await input.fill('needle');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
  await expect(page.locator('.cm-editor,.ProseMirror')).toHaveCount(0);
  await page.locator('#workspace-find-toggle').click();
  await clickAction(page, '源码编辑');
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true });
  await source.click();
  await source.press('Control+Home');
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  await input.fill('needle');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/3');
  await expect(page.locator('.cm-search,.cm-panel')).toHaveCount(0);
  await source.focus();
  await source.press('F3');
  await expect(page.locator('#workspace-find-count')).toHaveText('2/3');
  await source.press('Shift+F3');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/3');
  await source.press('Control+f');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('needle');
  await expect(page.locator('.compact-find')).toHaveCount(1);
  await expect(page.locator('.cm-search,.cm-panel')).toHaveCount(0);
  await page.locator('#workspace-find-toggle').click();
  await expect(page.locator('.cm-search,.cm-panel')).toHaveCount(0);
  await expect(source).toContainText('needle needle');
  await expect(page.locator('.save-control')).not.toHaveClass(/is-dirty/);
});
