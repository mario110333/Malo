import { test, expect } from '@playwright/test';
import { createTextAnchor } from '../lib/annotations';
import { readLibrary } from './support/storage';

test('cached comparison remounts retain independent reading positions and scoped highlights after reload', async ({ page }) => {
  const sources = ['Left', 'Right'].map(title => `# ${title}\n\n` + Array.from({ length: 80 }, (_, index) => `${title} passage ${index}. ${'Stable reading context. '.repeat(12)}\n\n`).join(''));
  const annotations = sources.map((source, index) => {
    const quote = `${index ? 'Right' : 'Left'} passage 0.`;
    return { id: `annotation-${index}`, documentId: index ? 'b' : 'a', kind: 'highlight', color: index ? '#b3ddc0' : 'yellow', note: '', anchor: createTextAnchor(source, source.indexOf(quote), source.indexOf(quote) + quote.length), createdAt: 1 };
  });
  await page.addInitScript(({ sources, annotations }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: sources.map((content, index) => ({ id: index ? 'b' : 'a', name: index ? 'right.md' : 'left.md', content, origin: '本地导入', addedAt: index + 1, locked: true })),
    activeId: 'a', annotations, settings: { theme: 'light', followSystemTheme: false },
  })), { sources, annotations });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Left');
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('moon-yellow')?.size)).toBe(1);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const views = ['left', 'right'].map(side => page.locator(`.compare-pane[data-side=${side}] .compare-scroll`));
  await expect(views[0].locator('h1')).toHaveText('Left');
  await expect(views[1].locator('h1')).toHaveText('Right');
  await views[0].evaluate(element => { element.scrollTop = 1100; });
  await views[1].evaluate(element => { element.scrollTop = 1500; });
  await expect.poll(async () => (await readLibrary(page)).comparison?.positions.b?.scrollTop).toBe(1500);
  for (let round = 0; round < 2; round++) {
    await page.getByRole('button', { name: '单文档视图', exact: true }).click();
    if (round) await page.reload();
    await expect(page.locator('article:visible h1')).toHaveText('Left');
    await page.getByRole('button', { name: '双文档对照', exact: true }).click();
    await expect.poll(() => views[0].evaluate(element => element.scrollTop)).toBeCloseTo(1100, 0);
    await expect.poll(() => views[1].evaluate(element => element.scrollTop)).toBeCloseTo(1500, 0);
    await expect.poll(() => page.evaluate(() => CSS.highlights.get('cmp-left-yellow')?.size)).toBe(1);
    await expect.poll(() => page.evaluate(() => CSS.highlights.get('cmp-right-custom-b3ddc0')?.size)).toBe(1);
    expect(await page.evaluate(() => CSS.highlights.get('cmp-right-yellow')?.size ?? 0)).toBe(0);
    expect((await readLibrary(page)).imported.every(document => document.draft === undefined)).toBe(true);
  }
});
