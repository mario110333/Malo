import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

async function openLibrary(page: Page, active = 0) {
  await page.addInitScript(active => {
    const imported = Array.from({ length: 90 }, (_, i) => ({
      id: 'doc' + i,
      name: (i % 2 === 0 ? 'Note ' : 'Other ') + i + '.md',
      content: '# Document ' + i,
      origin: '本地导入',
      addedAt: i + 1,
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported,
      activeId: 'doc' + active,
      workspace: { folders: [], roots: [], expanded: ['library'], sort: 'import', excludedPaths: [] },
    }));
  }, active);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const trigger = page.locator('#library-trigger');
  if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
  const library = page.locator('#document-library[data-expanded=true]');
  const search = library.getByRole('textbox', { name: '搜索文档' });
  const tree = library.getByRole('tree');
  const row = (id: number) => tree.locator(`[data-row-key="d:doc${id}"]`);
  const top = () => tree.evaluate(node => node.scrollTop);
  await expect(row(0)).toBeVisible();
  return { trigger, library, search, tree, row, top };
}

for (const width of [480, 1280]) test('库搜索仅有空白不打开首篇 ' + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 720 });
  const { search, row, tree } = await openLibrary(page, 3);
  const initial = await tree.getByRole('treeitem').count();
  for (const whitespace of [' ', '   ', '　']) {
    await search.fill(whitespace);
    await expect(tree.getByRole('treeitem')).toHaveCount(initial);
    await search.press('Enter');
    await expect(search).toBeFocused();
    await expect(row(3)).toHaveAttribute('aria-current', 'true');
  }
  await search.fill('Other 1.md');
  await search.press('Enter');
  await expect.poll(async () => (await readLibrary(page)).activeId).toBe('doc1');
});

test('temporary full-text lookup leaves the filtered list and the underlying tree at their own rows', async ({ page }) => {
  // Keep both target rows outside the initial viewport even on a tall display.
  await page.setViewportSize({ width: 1280, height: 720 });
  const { library, row, top, search } = await openLibrary(page);
  await row(43).scrollIntoViewIfNeeded();
  await row(43).focus();
  await expect.poll(top).toBeGreaterThan(0);
  const treeTop = await top();
  await search.fill('Note ');
  await expect.poll(top).toBe(0);
  await row(62).focus();
  await expect.poll(top).toBeGreaterThan(0);
  const filteredTop = await top();
  await library.getByRole('button',{name:/搜资料库正文/}).click();
  const content = page.locator('.library-content-search').getByRole('textbox',{name:'搜索资料库内容'});
  await expect(content).toHaveValue('Note ');
  await content.fill('Document 3');
  await content.press('Escape');
  await expect(content).toBeHidden();
  await expect(search).toHaveValue('Note ');
  await expect.poll(top).toBe(filteredTop);
  await search.press('ArrowDown');
  await expect(row(62)).toBeFocused();
  await library.getByRole('button', { name: '清除搜索' }).click();
  await expect(row(43)).toBeFocused();
  await expect(row(43)).toBeInViewport();
  await expect.poll(top).toBe(treeTop);
});

test('narrow bookmark overlay returns to the filtered position and escape cancels without opening a draft', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 554 });
  const { trigger, library, search, row, top } = await openLibrary(page);
  await search.fill('Note ');
  await row(40).focus();
  await expect.poll(top).toBeGreaterThan(0);
  const filteredTop = await top();
  await library.getByRole('button', { name:'书签与批注', exact:true }).click();
  await expect(library.getByRole('textbox',{name:'搜索书签与批注'})).toBeVisible();
  await expect(search).toBeHidden();
  await library.getByRole('button',{ name:'返回资料库' }).click();
  await expect(search).toHaveValue('Note ');
  await expect.poll(top).toBe(filteredTop);
  await search.press('ArrowDown');
  await expect(row(40)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(library).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect((await readLibrary(page)).activeId).toBe('doc0');
});

test('batch actions operate only on visible matching rows, including after a prior selection', async ({ page }) => {
  const { row, search, tree } = await openLibrary(page);
  await row(1).press('Space');
  await expect(row(1)).toHaveAttribute('aria-selected', 'true');
  await search.fill('Note 2');
  await search.press('ArrowDown');
  await page.keyboard.press('Control+a');
  await expect(tree.locator('[aria-selected=true]')).toHaveCount(6);
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: '全部收藏', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.filter(d => d.favorite).map(d => d.id))
    .toEqual(['doc2', 'doc20', 'doc22', 'doc24', 'doc26', 'doc28']);
  await search.fill('');
  await expect(tree.locator('[aria-selected=true]')).toHaveCount(0);
  await expect(row(1)).toHaveAttribute('aria-selected', 'false');
});

test('05-03 · 排序后清除筛选只恢复原行焦点，不重选或改写正在输入的稿', async ({page}) => {
  const {library, tree, search, row, top} = await openLibrary(page);
  await page.locator('article:visible h1').click();
  const editor = page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('keep06');
  await expect(editor).toContainText('keep06');
  const sort = async (name:string) => {
    await library.getByRole('button',{name:'更多资料库操作'}).click();
    await page.getByRole('menuitem',{name:'排序方式',exact:true}).click();
    await page.getByRole('menuitemradio',{name,exact:true}).click();
  };
  await sort('文件名');
  await expect.poll(async () => (await readLibrary(page)).workspace?.sort).toBe('name');
  await row(43).focus();
  await row(43).press('Space');
  await expect(row(43)).toHaveAttribute('aria-selected','true');
  await expect.poll(top).toBeGreaterThan(0);
  const position = await top();
  await search.fill('Note 2');
  await expect(row(43)).toHaveCount(0);
  await expect(row(2)).toBeVisible();
  await library.getByRole('button',{name:'清除搜索'}).click();
  await expect(row(43)).toBeFocused();
  await expect(row(43)).toBeInViewport();
  await expect.poll(top).toBe(position);
  await expect(row(43)).toHaveAttribute('aria-selected','false');
  await sort('导入顺序');
  await expect.poll(async () => (await readLibrary(page)).workspace?.sort).toBe('import');
  await expect(tree.locator('[aria-selected=true]')).toHaveCount(0);
  await expect(row(0)).toHaveAttribute('aria-current','true');
  await expect(editor).toContainText('keep06');
  const saved = await readLibrary(page);
  expect(saved.activeId).toBe('doc0');
  expect(saved.imported.filter(doc => doc.draft?.includes('keep06')).map(doc => doc.id)).toEqual(['doc0']);
});

test('05-04/05/08 · 搜正文和搜名分开，核对文题与显示名，再指定左侧打开',async({page})=>{
  const {row,search,library}=await openLibrary(page);
  await search.fill('Document 36');
  await expect(row(36)).toHaveCount(0);
  await library.getByRole('button',{name:/搜资料库正文/}).click();
  const panel=page.locator('.library-content-search');
  await expect(panel.getByRole('textbox',{name:'搜索资料库内容'})).toHaveValue('Document 36');
  await expect(panel.locator('[data-library-result]')).toHaveCount(1);
  await expect(panel.locator('.library-coverage')).toContainText('已查正文 90');
  await panel.getByRole('button',{name:'返回本文',exact:true}).click();
  await expect(search).toHaveValue('Document 36');
  await search.fill('Note 36');
  await row(36).click({button:'right'});
  await page.getByRole('menuitem',{name:'属性',exact:true}).click();
  const properties=page.locator('.library-task-dialog');
  await expect(properties).toContainText('文内标题Document 36');
  await expect(properties).toContainText('原文件名Note 36.md');
  await page.keyboard.press('Escape');
  await row(36).click({button:'right'});
  await page.getByRole('menuitem',{name:'在左侧打开',exact:true}).click();
  await expect(page.locator('.compare-pane[data-side=left]')).toHaveAttribute('data-link-document','doc36');
  await expect(page.locator('.compare-pane[data-side=right]')).toHaveAttribute('data-link-document','doc0');
});
