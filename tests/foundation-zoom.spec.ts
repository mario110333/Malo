import { expect, test, type Locator, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { changeScale, compareWith, replacePane, undoReplacement, zoomLabel as zoom } from './support/malo';

test.use({ viewport: { width: 952, height: 592 }, deviceScaleFactor: 1.5 });

const increase = (pane: Locator) => pane.getByRole('menuitem', { name: '放大文档', exact: true });

async function openTwoViews(page: Page, enlargeRight = true) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('zoom-fixture')) return;
    sessionStorage.setItem('zoom-fixture', '1');
    const imported = ['a', 'b', 'c'].map((id, index) => ({
      id, name: 'README.md', content: 'Text of ' + id, origin: '本地导入', addedAt: index + 1,
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a' }));
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await compareWith(page,'b');
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await expect(right.locator('article p')).toHaveText('Text of b');
  await replacePane(page,'right','a');
  await expect(right.locator('article p')).toHaveText('Text of a');
  if (enlargeRight) await changeScale(right,'放大文档');
  await expect(zoom(right)).toHaveText(enlargeRight ? '110%' : '100%');
  await expect(zoom(left)).toHaveText('100%');
  return { left, right };
}

async function wheel(page: Page, pane: Locator, delta: number) {
  await pane.locator('article p').hover();
  await page.keyboard.down('Control');
  try {
    await page.mouse.wheel(0, delta);
  } finally {
    await page.keyboard.up('Control');
  }
}

test('Ctrl+wheel follows the pointed view across replacement and swap without taking focus', async ({ page }) => {
  const { left, right } = await openTwoViews(page);
  await replacePane(page,'left','b');
  await expect(left.locator('article p')).toHaveText('Text of b');
  await wheel(page, right, -100);
  await expect(zoom(right)).toHaveText('120%');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.2');
  await expect(zoom(left)).toHaveText('100%');
  await expect(left).toHaveAttribute('data-active', 'true');
  await page.getByRole('button', { name: '交换文档', exact: true }).click();
  await expect(left.locator('article p')).toHaveText('Text of a');
  await wheel(page, left, 100);
  await expect(zoom(left)).toHaveText('110%');
  await expect(left.locator('article:visible')).toHaveCSS('zoom', '1.1');
  await expect(zoom(right)).toHaveText('100%');
  await expect(right).toHaveAttribute('data-active', 'true');
});

test('batched zoom on a remaining view persists exactly the displayed value across reload', async ({ page }) => {
  const { left, right } = await openTwoViews(page);
  await replacePane(page,'left','b');
  await expect(left.locator('article p')).toHaveText('Text of b');
  // Both actions arrive before React commits the next render.
  await zoom(right).click();
  await increase(right).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(zoom(right)).toHaveText('130%');
  await expect(zoom(left)).toHaveText('100%');
  // Replacement leaves the first A open in the background. Zoom belongs
  // to each view, so no shared document override should be written.
  await expect.poll(async () => (await readLibrary(page)).tabSession?.right?.tabs[0]).toEqual({id:'a',zoom:130});
  expect((await readLibrary(page)).tabSession?.left.tabs.find(view=>view.id==='a')?.zoom ?? 100).toBe(100);
  expect((await readLibrary(page)).comparison?.zooms?.a).toBeUndefined();
  await page.reload();
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  // Both views now reopen from tabSession. No second toggle.
  await expect(right.locator('article p')).toHaveText('Text of a');
  await expect(zoom(right)).toHaveText('130%');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.3');
  await expect(zoom(left)).toHaveText('100%');
});

test('reset after a queued zoom returns only the requested view to 100%', async ({ page }) => {
  const { left, right } = await openTwoViews(page);
  await replacePane(page,'left','b');
  await expect(left.locator('article p')).toHaveText('Text of b');
  await changeScale(left,'放大文档');
  await expect(zoom(left)).toHaveText('110%');
  await zoom(right).click();
  const reset = await right.getByRole('menuitem',{name:/重置显示大小/}).elementHandle();
  await increase(right).evaluate((button: HTMLButtonElement, reset) => {
    button.click();
    (reset as HTMLButtonElement).click();
  }, reset);
  await expect(zoom(right)).toHaveText('100%');
  await expect(zoom(left)).toHaveText('110%');
  await expect.poll(async () => {
    const tabs = (await readLibrary(page)).tabSession;
    return [tabs?.left.tabs[tabs.left.current], tabs?.right?.tabs[tabs.right.current]];
  }).toEqual([{id:'b',zoom:110},{id:'a',zoom:100}]);
  expect((await readLibrary(page)).comparison?.zooms).toEqual({ b:110 });
});

test('undo replacement restores the original scale and keeps the other view’s changed scale', async ({ page }) => {
  const { left, right } = await openTwoViews(page);
  await replacePane(page,'right','c');
  await expect(right.locator('article p')).toHaveText('Text of c');
  await changeScale(left,'放大文档');
  await changeScale(left,'放大文档');
  await expect(zoom(left)).toHaveText('120%');
  await undoReplacement(page,'right');
  await expect(right.locator('article p')).toHaveText('Text of a');
  await expect(zoom(right)).toHaveText('110%');
  await expect(zoom(left)).toHaveText('120%');
  await page.getByRole('button', { name: '交换文档', exact: true }).click();
  await expect(zoom(left)).toHaveText('110%');
  await expect(zoom(right)).toHaveText('120%');
});

test('zooming a second shared draft does not discard the first draft’s replacement scale', async ({ page }) => {
  const { left, right } = await openTwoViews(page);
  await replacePane(page,'right','c');
  await expect(right.locator('article p')).toHaveText('Text of c');
  await replacePane(page,'left','c');
  await expect(left.locator('article p')).toHaveText('Text of c');
  await changeScale(left,'放大文档');
  await changeScale(left,'放大文档');
  await expect(zoom(left)).toHaveText('120%');
  await expect(zoom(right)).toHaveText('100%');
  await undoReplacement(page,'right');
  await expect(right.locator('article p')).toHaveText('Text of a');
  await expect(zoom(right)).toHaveText('110%');
  await expect(zoom(left)).toHaveText('120%');
});

test('undo retains the original default scale when only the remaining view was zoomed', async ({ page }) => {
  const { left, right } = await openTwoViews(page, false);
  await replacePane(page,'left','c');
  await expect(left.locator('article p')).toHaveText('Text of c');
  await changeScale(right,'放大文档');
  await expect(zoom(right)).toHaveText('110%');
  await undoReplacement(page,'left');
  await expect(left.locator('article p')).toHaveText('Text of a');
  await expect(zoom(left)).toHaveText('100%');
  await expect(zoom(right)).toHaveText('110%');
});
