import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

test.use({ viewport: { width: 760, height: 800 }, actionTimeout: 10000 });

const row = (page: Page, key: string) => page.locator(`[data-row-key="${key}"]`);
async function seed(page: Page, draft = false) {
  await page.addInitScript(({ draft }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'a', name: 'Alpha.md', content: '# Alpha', origin: '本地导入', addedAt: 1, draft: draft ? '# Draft Alpha' : undefined },
      { id: 'b', name: 'Beta.md', content: '# Beta', origin: '本地导入', addedAt: 2 },
      { id: 'c', name: 'Gamma.md', content: '# Gamma', origin: '本地导入', addedAt: 3 },
    ],
    activeId: 'a',
    workspace: { folders: [{ id: 'folder', name: '目标', parent: '' }], roots: [], expanded: ['library', 'local'], sort: 'import', excludedPaths: [] },
  })), { draft });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (!await row(page, 'd:b').isVisible()) await page.locator('#library-trigger').click();
  await expect(row(page, 'd:b')).toBeVisible();
  await expect(page.locator('#document-library')).toHaveAttribute('data-overlay', 'true');
}
async function saved(page: Page) {
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  return readLibrary(page);
}
async function selectWithoutOpening(page: Page, key: string) {
  // Library document clicks open reading and dismiss a narrow modal library.
  // Direction keys select a tree row while retaining the organizing context.
  await row(page, key).focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, key)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#document-library')).toBeVisible();
}

test('B4 library shell permits rename, cut, paste, undo and remove cancellation', async ({ page }) => {
  await seed(page);
  await selectWithoutOpening(page, 'd:b');
  await row(page, 'd:b').press('F2');
  await page.getByRole('textbox', { name: '修改库内显示名', exact: true }).fill('Beta renamed');
  await page.getByRole('textbox', { name: '修改库内显示名', exact: true }).press('Enter');
  await expect(row(page, 'd:b')).toContainText('Beta renamed');
  await expect(row(page, 'd:b')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(row(page, 'd:b')).toContainText('Beta.md');
  await page.keyboard.press('Control+x');
  await expect(row(page, 'd:b')).toHaveClass(/\bcut\b/);
  await row(page, 'folder').click();
  await page.keyboard.press('Control+v');
  await expect.poll(async () => (await saved(page)).imported.find(doc => doc.id === 'b')?.folderId).toBe('folder');
  await expect(row(page, 'd:b')).not.toHaveClass(/\bcut\b/);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await saved(page)).imported.find(doc => doc.id === 'b')?.folderId ?? '').toBe('');
  await selectWithoutOpening(page, 'd:b');
  await page.keyboard.press('Delete');
  const remove = page.locator('.library-remove-dialog');
  await expect(remove).toBeVisible();
  await expect(remove.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await expect(remove).toContainText('电脑上的文件保持不变');
  await remove.getByRole('button', { name: '取消', exact: true }).click();
  await expect(row(page, 'd:b')).toBeFocused();
  expect((await saved(page)).imported.map(doc => doc.id).sort()).toEqual(['a', 'b', 'c']);
});

test('B4 menu commands return to the source row and task input owns editing keys', async ({ page }) => {
  await seed(page);
  const beta = row(page, 'd:b');
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '收藏文档', exact: true }).click();
  await expect(beta).toBeFocused();
  expect((await saved(page)).imported.find(doc => doc.id === 'b')?.favorite).toBe(true);
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Escape');
  await expect(beta).toBeFocused();
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '属性', exact: true }).click();
  const properties = page.getByRole('dialog', { name: '属性', exact: true });
  await expect(properties).toBeVisible();
  const tags = properties.getByRole('textbox');
  await tags.fill('临时标签');
  await tags.press('Control+a');
  await tags.press('Control+x');
  await tags.press('Control+v');
  await tags.press('Control+z');
  await tags.press('Delete');
  await tags.press('F2');
  await expect(properties).toBeVisible();
  await expect(page.getByRole('textbox', { name: '修改库内显示名', exact: true })).toHaveCount(0);
  await expect(page.locator('.library-remove-dialog')).toHaveCount(0);
  await expect(beta).not.toHaveClass(/\bcut\b/);
  expect((await saved(page)).imported.find(doc => doc.id === 'b')?.favorite).toBe(true);
  await properties.locator('header button').click();
  await expect(beta).toBeFocused();
  await beta.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改库内显示名', exact: true }).click();
  await page.getByRole('textbox', { name: '修改库内显示名', exact: true }).press('Escape');
  await expect(beta).toBeFocused();
  const search = page.getByRole('textbox', { name: '搜索文档', exact: true });
  await search.fill('Beta');
  await search.press('F2');
  await search.press('Delete');
  await expect(search).toBeFocused();
  await expect(page.getByRole('textbox', { name: '修改库内显示名', exact: true })).toHaveCount(0);
  await expect(page.locator('.library-remove-dialog')).toHaveCount(0);
});

test('B4 removal uses a visible focus replacement and undo restores the entry', async ({ page }) => {
  await seed(page);
  const preference=(await saved(page)).panels?.left;
  await row(page, 'd:b').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除', exact: true }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(row(page, 'd:b')).toHaveCount(0);
  await expect(row(page, 'd:c')).toBeFocused();
  await expect(row(page, 'd:c')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+z');
  await expect(row(page, 'd:b')).toBeVisible();
  const restored = await saved(page);
  expect(restored.imported.map(doc => doc.id).sort()).toEqual(['a', 'b', 'c']);
  expect(restored.imported.find(doc => doc.id === 'b')?.content).toBe('# Beta');
  await expect(page.locator('.library-row.doc-card')).toHaveText([/Alpha.md/, /Beta.md/, /Gamma.md/]);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  // The narrow library is a temporary overlay in Malo 3. Opening it must
  // preserve the wide-layout preference even across removal and undo.
  await expect(page.locator('#library-trigger')).toHaveAttribute('aria-expanded', 'false');
  expect((await saved(page)).panels?.left).toBe(preference);
  await page.locator('#library-trigger').click();
  await expect(page.locator('#library-trigger')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#document-library')).toBeVisible();
  await expect(row(page, 'd:b')).toBeVisible();
});

test('B4 Delete retains draft confirmation and cancellation preserves its content', async ({ page }) => {
  await seed(page, true);
  await selectWithoutOpening(page, 'd:a');
  await page.keyboard.press('Delete');
  const remove = page.locator('.library-remove-dialog');
  await expect(remove.getByRole('button', { name: '保存后移除', exact: true })).toBeVisible();
  await expect(remove.getByRole('button', { name: '放弃草稿并移除', exact: true })).toBeVisible();
  await expect(remove.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(remove).toHaveCount(0);
  await expect(row(page, 'd:a')).toBeFocused();
  expect((await saved(page)).imported.find(doc => doc.id === 'a')?.draft).toBe('# Draft Alpha');
});

test('library folder and move tasks share the named task shell and keep form submission and persistence', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: '新建或添加', exact: true }).click();
  await page.getByRole('menuitem', { name: '新建库内文件夹', exact: true }).click();
  const folderTask = page.getByRole('dialog', { name: '新建库内文件夹', exact: true });
  const name = folderTask.getByRole('textbox', { name: '文件夹名称', exact: true });
  await expect(name).toBeFocused();
  await name.fill('新的分类');
  await name.press('Enter');
  await expect(folderTask).toHaveCount(0);
  const folder = (await saved(page)).workspace?.folders.find(item => item.name === '新的分类');
  expect(folder).toBeDefined();
  await row(page, 'd:b').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移到库内文件夹…', exact: true }).click();
  const moveTask = page.getByRole('dialog', { name: '移到库内文件夹', exact: true });
  await expect(moveTask.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
  await moveTask.getByRole('combobox').selectOption(folder!.id);
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(moveTask.getByRole('button', { name: '确定', exact: true })).toBeInViewport();
  await moveTask.getByRole('button', { name: '确定', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'b')?.folderId).toBe(folder!.id);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'b')?.folderId).toBe(folder!.id);
});
