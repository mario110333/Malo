import { test, expect } from '@playwright/test';

test('crossing the compact title breakpoint settles geometry in one frame', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      activeId: 'A', settings: { zoom: 120, theme: 'dark' }, panels: { left: false, right: false },
      imported: [{ id: 'A', name: 'A.md', content: '# Reading\n\n' + ('A short paragraph. 中文阅读。\n\n').repeat(32), origin: '本地导入', addedAt: 1 }],
    }));
  });
  await page.setViewportSize({ width: 1020, height: 900 });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Reading');
  const bookmark = page.getByRole('button', { name: '添加书签', exact: true });
  const expandedFont = await bookmark.evaluate(el => getComputedStyle(el).fontSize);
  for (const width of [980, 1020, 999, 1001]) {
    await page.setViewportSize({ width, height: 900 });
    const state = await bookmark.evaluate(async el => {
      await new Promise(requestAnimationFrame);
      const style = getComputedStyle(el);
      return {
        font: style.fontSize,
        animations: el.getAnimations().filter(a => a instanceof CSSTransition).map(a => (a as CSSTransition).transitionProperty),
      };
    });
    // A responsive layout must not spend 150ms shrinking text through near-zero
    // font sizes and repeatedly moving the native title's hit-test regions.
    expect(state.font).toBe(width <= 1000 ? '0px' : expandedFont);
    expect(state.animations.filter(p => /^(font|padding|margin|width|height|.*gap)/.test(p))).toEqual([]);
    await expect(bookmark).toBeInViewport();
  }
  await page.setViewportSize({ width: 980, height: 900 });
  await bookmark.focus();
  await expect(bookmark).toBeFocused();
  await bookmark.press('Enter');
  await expect(page.getByRole('tab', { name: '书签', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.bookmark-card')).toHaveCount(1);
});
