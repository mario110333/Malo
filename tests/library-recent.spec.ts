import { test, expect, type Page } from '@playwright/test';

async function seed(page: Page) {
  await page.addInitScript(() => {
    const records = [
      { id: 'first', name: 'README.md', filePath: 'D:/Book/A/README.md', lastOpened: 400 },
      { id: 'next', name: 'README.md', filePath: 'D:/Book/B/README.md', lastOpened: 300 },
      { id: 'old', name: 'README.md', filePath: 'd:\\BOOK\\b\\README.md', lastOpened: 100 },
      { id: 'inbox', name: 'New.md', lastOpened: 999, addedAt: 999 },
      { id: 'never', name: 'Never.md' },
      { id: 'local', name: 'Local.md', filePath: 'D:/private/Local.md', libraryHidden: true, lastOpened: 240 },
      { id: 'excluded', name: 'Secret.md', filePath: 'D:/private/Secret.md', libraryHidden: true, lastOpened: 550 },
      { id: 'gone', name: 'Gone.md', filePath: 'D:/gone/Gone.md', libraryHidden: true, lastOpened: 650 },
      ...Array.from({ length: 60 }, (_, i) => ({ id: 'note' + i, name: 'Note ' + i + '.md' })),
    ];
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: records.map((item, index) => ({
        addedAt: index + 1, content: '# Header ' + item.id, origin: '本地导入', ...item,
      })),
      activeId: 'first',
      workspace: {
        folders: [], roots: [{ path: 'D:/private', id: 'private' }], expanded: ['library'],
        sort: 'name', excludedPaths: ['D:/private/Secret.md'],
      },
    }));
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
}

const title = (page: Page) => page.locator('#document-switcher-trigger');
const panel = (page: Page) => page.locator('#document-library[open]');
const search = (page: Page) => panel(page).locator('.library-search input');

test('title and library share one recent list, include connected files and search all visible sources', async ({ page }) => {
  await seed(page);
  await title(page).press('ArrowDown');
  await expect(search(page)).toBeFocused();
  const rows = panel(page).locator('.library-row.doc-card');
  await expect(rows).toHaveCount(3);
  expect(await rows.evaluateAll(all => all.map(row => row.getAttribute('data-row-key'))))
    .toEqual(['d:first', 'd:next', 'd:local']);
  await expect(rows.locator('.library-source')).toHaveText(['A', 'B', 'private']);
  await search(page).fill('Note ');
  await expect(rows).toHaveCount(60);
  await search(page).fill('New.md');
  await expect(rows).toHaveCount(1);
  await search(page).fill('Secret.md');
  await expect(rows).toHaveCount(0);
  await search(page).fill('Gone.md');
  await expect(rows).toHaveCount(0);
  await search(page).fill('');
  await expect(rows).toHaveCount(3);
  await search(page).press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(title(page)).toBeFocused();
});

test('tree position survives quick lookup, opening an unvisited result updates recent order once', async ({ page }) => {
  await seed(page);
  const sidebar = page.locator('#document-library[data-expanded=true]');
  if (!await sidebar.isVisible()) await page.locator('#library-trigger').click();
  const tree = sidebar.getByRole('tree');
  const lookup = sidebar.getByRole('textbox', {name:'搜索文档'});
  await expect(tree.locator('[data-row-key="d:never"]')).toHaveCount(1);
  await tree.evaluate(node => new Promise<void>(resolve => {
    node.addEventListener('scroll', () => resolve(), {once:true});
    node.scrollTop = 720;
  }));
  await expect.poll(() => tree.evaluate(node => node.scrollTop)).toBe(720);
  await lookup.fill('Never.md');
  await expect(lookup).toBeFocused();
  await expect.poll(() => tree.evaluate(node => node.scrollTop)).toBe(0);
  await sidebar.getByRole('button', {name:'清除搜索'}).click();
  await expect.poll(() => tree.evaluate(node => node.scrollTop)).toBe(720);
  await lookup.fill('Never.md');
  await lookup.press('Enter');
  await expect(page.getByRole('tab',{name:'Never.md',selected:true})).toBeVisible();
  if (await lookup.inputValue()) await sidebar.getByRole('button',{name:'清除搜索'}).click();
  await sidebar.getByRole('button',{name:'更多资料库操作'}).click();
  await page.getByRole('menuitem',{name:'排序方式'}).click();
  await page.getByRole('menuitemradio',{name:'最近阅读'}).click();
  await expect(tree.locator('.doc-card').first()).toHaveAttribute('data-row-key', 'd:never');
  await expect(tree.locator('[data-row-key="d:never"]')).toHaveCount(1);
});

test('keyboard multiselect can open the chosen pair directly, including at 480 px', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await seed(page);
  await title(page).click();
  await search(page).press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(panel(page).locator('[aria-selected=true]')).toHaveCount(2);
  await page.keyboard.press('Shift+F10');
  const command = page.getByRole('menuitem', { name: '对照阅读', exact: true });
  await expect(command).toBeVisible();
  await command.click();
  await expect(page.locator('main')).toHaveAttribute('data-view','compare');
  await expect(page.locator('.compare-pane[data-side=left] article')).toContainText('Header first');
  await expect(page.locator('.compare-pane[data-side=right] article')).toContainText('Header next');
});
