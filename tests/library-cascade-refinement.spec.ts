import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

async function seed(page: Page, dark = false) {
  await page.addInitScript(({ dark }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'b', name: 'Beta.md', content: '# Beta', origin: '本地导入', addedAt: 1 },
      { id: 'a', name: 'Alpha.md', content: '# Alpha', origin: '本地导入', addedAt: 2 },
    ], activeId: 'b', settings: { theme: dark ? 'dark' : 'light' },
    workspace: { folders: [], roots: [], expanded: ['library', 'local'], sort: 'import', excludedPaths: [] },
  })), { dark });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('#library-trigger').click();
  await expect(page.locator('#document-library')).toBeVisible();
}
const more = (page: Page) => page.getByRole('button', { name: '更多资料库操作', exact: true });
const parent = (page: Page) => page.getByRole('menu', { name: '资料库操作', exact: true });
const sorting = (page: Page) => page.getByRole('menuitem', { name: '排序方式', exact: true });
const child = (page: Page) => page.getByRole('menu', { name: '排序方式', exact: true });

test('library sort cascade retains the parent, pointer path and persistent sorting', async ({ page }) => {
  await seed(page);
  await more(page).click();
  await sorting(page).hover();
  await expect(child(page)).toBeVisible();
  await expect(parent(page).getByRole('menuitem', { name: '备份与恢复…', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: '导入顺序', exact: true })).toHaveAttribute('aria-checked', 'true');
  const rootBox = (await parent(page).boundingBox())!;
  const subBox = (await child(page).boundingBox())!;
  expect(subBox.x).toBeGreaterThanOrEqual(rootBox.x + rootBox.width);
  const alignment = await child(page).locator('.menu-command-label').evaluateAll(labels => labels.map(label => ({ x: label.getBoundingClientRect().left, align: getComputedStyle(label).textAlign })));
  expect(alignment.every(label => label.x === alignment[0].x && label.align === 'left')).toBe(true);
  await page.mouse.move(rootBox.x + rootBox.width + 2, subBox.y + 22);
  await page.getByRole('menuitemradio', { name: '文件名', exact: true }).hover();
  await expect(child(page)).toBeVisible();
  await page.screenshot({ path: 'output/b4-reading-polish/library/cascade-light.png' });
  await page.getByRole('menuitemradio', { name: '文件名', exact: true }).click();
  await expect(parent(page)).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  await expect.poll(async () => (await readLibrary(page)).workspace?.sort).toBe('name');
  await expect(page.locator('.library-row.doc-card')).toHaveText([/Alpha.md/, /Beta.md/]);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('#document-library')).toBeVisible();
  await more(page).click();
  await sorting(page).click();
  await expect(page.getByRole('menuitemradio', { name: '文件名', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(child(page)).toHaveCount(0);
  await expect(parent(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(parent(page)).toHaveCount(0);
});

test('library sort cascade keyboard navigates one level at a time and dismisses outside', async ({ page }) => {
  await seed(page);
  await more(page).click();
  await expect(sorting(page)).toBeFocused();
  await sorting(page).press('ArrowRight');
  await expect(page.getByRole('menuitemradio', { name: '导入顺序', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: '最近阅读', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio', { name: '文件名', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitemradio', { name: '文件名', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(sorting(page)).toBeFocused();
  await expect(child(page)).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(parent(page).getByRole('menuitem', { name: '清空我的资料库…', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(child(page)).toBeVisible();
  await page.locator('.library-search input').click();
  await expect(parent(page)).toHaveCount(0);
  await expect(child(page)).toHaveCount(0);
  await expect(page.locator('.library-search input')).toBeFocused();
  expect((await readLibrary(page)).workspace?.sort).toBe('import');
});

test('library sort cascade flips left within a narrow moon window', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await seed(page, true);
  await more(page).click();
  await sorting(page).click();
  await expect(child(page)).toBeVisible();
  await expect(child(page)).toHaveAttribute('data-side', 'left');
  const rootBox = (await parent(page).boundingBox())!;
  const subBox = (await child(page).boundingBox())!;
  expect(subBox.x + subBox.width).toBeLessThanOrEqual(rootBox.x);
  expect(subBox.x).toBeGreaterThanOrEqual(8);
  expect(subBox.y).toBeGreaterThanOrEqual(8);
  expect(subBox.x + subBox.width).toBeLessThanOrEqual(472);
  expect(subBox.y + subBox.height).toBeLessThanOrEqual(352);
  await page.screenshot({ path: 'output/b4-reading-polish/library/cascade-moon-narrow.png' });
  await page.getByRole('menuitemradio', { name: '最近阅读', exact: true }).click();
  await expect(parent(page)).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).workspace?.sort).toBe('recent');
});
