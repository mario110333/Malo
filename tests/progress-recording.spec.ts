import { test, expect, type Page, type Locator } from '@playwright/test';
import { clickAction } from './support/actions';
import { compareWith, pane as comparisonPane } from './support/malo';
import { readLibrary } from './support/storage';
const text = (name: string, count = 140) =>
  '# ' +
  name +
  '\n\n' +
  Array.from(
    { length: count },
    (_, i) =>
      `Paragraph ${i} ${name}. ` +
      'Distinct reading content with useful context. '.repeat(4),
  ).join('\n\n');
async function open(page: Page, count = 140) {
  await page.goto('/');
  await page.locator('[data-open-files]').setInputFiles(
    ['One', 'Two'].map((name) => ({
      name: name + '.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(text(name, count)),
    })),
  );
  await expect(
    page.locator('.reader-scroll:visible article h1'),
  ).toHaveAccessibleName('One');
}
async function stored(page: Page, name: string) {
  const data = await readLibrary(page);
  const doc = data.imported.find((d) => d.name === name)!;
  return (
    data.comparison?.positions[doc.id] ?? data.positions?.[doc.id] ?? { scrollTop: -1, percent: -1, updatedAt: 0 }
  );
}
async function scroll(page: Page, view: Locator, ratio: number) {
  await view.hover();
  await page.mouse.wheel(0, 1);
  await view.evaluate((node, ratio) => {
    node.scrollTop = (node.scrollHeight - node.clientHeight) * ratio;
  }, ratio);
  const top = await view.evaluate((node) => node.scrollTop);
  expect(top).toBeGreaterThan(200);
  return top;
}
test('single visual editing records new progress and preserves draft and position across return and reload', async ({
  page,
}) => {
  await open(page);
  await page.locator('.reader-scroll:visible article p').first().click();
  const view = page.locator('.visual-scroll'),
    editor = view.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  const top = await scroll(page, view, 0.55);
  await expect
    .poll(async () => Math.abs((await stored(page, 'One.md'))?.scrollTop - top))
    .toBeLessThan(4);
  await editor.locator('p').nth(85).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Kept draft.');
  const next = await scroll(page, view, 0.7);
  await expect
    .poll(async () =>
      Math.abs((await stored(page, 'One.md'))?.scrollTop - next),
    )
    .toBeLessThan(4);
  // Opening a different document exits the inline editor in Malo 3.
  const peer = page.locator('.malo-library .doc-open').filter({ hasText: 'Two.md' });
  if (!(await peer.isVisible())) await page.locator('#library-trigger').click();
  await peer.click();
  await expect(page.locator('.reader-scroll:visible article h1')).toHaveAccessibleName('Two');
  await page.getByRole('tab', { name: /^One\.md/ }).click();
  await expect(editor).toBeHidden();
  const read = page.locator('.reader-scroll:visible:not(.visual-scroll)');
  await expect
    .poll(() => read.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(200);
  await expect
    .poll(async () =>
      Math.abs(
        (await stored(page, 'One.md'))?.scrollTop -
          (await read.evaluate((e) => e.scrollTop)),
      ),
    )
    .toBeLessThan(4);
  const saved = await stored(page, 'One.md');
  await page.reload();
  await expect
    .poll(() => read.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(200);
  await expect
    .poll(async () =>
      Math.abs((await stored(page, 'One.md'))!.percent - saved!.percent),
    )
    .toBeLessThan(4);
  expect(
    (await readLibrary(page)).imported.find((d) => d.name === 'One.md')?.draft,
  ).toContain('Kept draft.');
});
test('comparison progress resumes after geometry changes without further input and persists both sides', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '双文档对照');
  for (const side of ['left', 'right']) {
    const pane = page.locator(`[data-side=${side}]`),
      view = pane.locator('.compare-scroll');
    const name = await pane.locator('select option:checked').textContent();
    await scroll(page, view, 0.2);
    await expect
      .poll(async () => (await stored(page, name!))?.percent)
      .toBeGreaterThan(0);
    // A layout change followed by a programmatic search/anchor scroll has no wheel event to cancel the resize guard.
    await view.evaluate(async (node) => {
      node.style.height = node.clientHeight - 60 + 'px';
      node.style.flex = 'none';
      await new Promise(requestAnimationFrame);
      node.scrollTop = (node.scrollHeight - node.clientHeight) * 0.65;
    });
    const top = await view.evaluate((e) => e.scrollTop);
    await expect
      .poll(async () => Math.abs((await stored(page, name!))?.scrollTop - top))
      .toBeLessThan(4);
  }
  const before = (await readLibrary(page)).positions!;
  await page.reload();
  await clickAction(page, '双文档对照');
  await expect
    .poll(() =>
      page
        .locator('[data-side=left] .compare-scroll')
        .evaluate((e) => e.scrollTop),
    )
    .toBeGreaterThan(200);
  await expect
    .poll(async () => {
      const data = await readLibrary(page);
      return data.imported.every(
        (doc) =>
          Math.abs(data.positions![doc.id].percent - before[doc.id].percent) <
          4,
      );
    })
    .toBe(true);
});
test('large comparison visual edit continues recording during preview changes and after returning to reading', async ({
  page,
}) => {
  await open(page, 720);
  const { imported } = await readLibrary(page);
  await compareWith(page, imported.find(d => d.name === 'Two.md')!.id);
  const pane = comparisonPane(page, 'left'),
    view = pane.locator('.compare-scroll');
  const name = 'One.md';
  await expect(pane.locator('article h1')).toHaveAccessibleName('One');
  await pane.locator('article p').first().click();
  const editor = pane.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  await editor.locator('p').first().click();
  await page.keyboard.insertText('Large draft ');
  const top = await scroll(page, view, 0.6);
  await expect
    .poll(async () => Math.abs((await stored(page, name)).scrollTop - top))
    .toBeLessThan(4);
  // Hand the sole inline editor to the other side, leaving the original in reading mode.
  const other = comparisonPane(page, 'right');
  await other.locator('article p').first().click();
  await expect(other.locator('.ProseMirror')).toBeFocused();
  await expect(editor).toBeHidden();
  await scroll(page, view, 0.8);

  await expect
    .poll(async () =>
      Math.abs(
        (await stored(page, name)).scrollTop -
          (await view.evaluate((e) => e.scrollTop)),
      ),
    )
    .toBeLessThan(4);
  expect(
    (await readLibrary(page)).imported.find((d) => d.name === name)?.draft,
  ).toContain('Large draft');
  const timings = await view.evaluate(async (node) => {
    const times: number[] = [];
    for (let i = 0; i < 12; i++) {
      await new Promise(requestAnimationFrame);
      const start = performance.now();
      node.scrollTop += 10;
      node.dispatchEvent(new Event('scroll'));
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b);
  });
  console.log('long document scroll handler p95 ms', timings[11]);
  expect(timings[11]).toBeLessThan(100);
  const before = await stored(page, name);
  await page.reload();
  await expect(pane.locator('article h1')).toHaveAccessibleName('One');
  await expect
    .poll(() =>
      page
        .locator('[data-side=left] .compare-scroll')
        .evaluate((e) => e.scrollTop),
    )
    .toBeGreaterThan(200);
  await expect
    .poll(async () =>
      Math.abs((await stored(page, name)).percent - before.percent),
    )
    .toBeLessThan(4);
});

test('source preview records progress again after a large draft render completes', async ({
  page,
}) => {
  await open(page, 720);
  await clickAction(page, '源码预览');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+End');
  await editor.press('Enter');
  await editor.pressSequentially('Updated source tail');
  const view = page.locator('.mode-split > .reader-scroll');
  await expect(view.locator('article')).toContainText('Updated source tail');
  await scroll(page, view, 0.4);
  await expect
    .poll(async () =>
      Math.abs(
        (await stored(page, 'One.md')).scrollTop -
          (await view.evaluate((e) => e.scrollTop)),
      ),
    )
    .toBeLessThan(4);
  await clickAction(page, '返回阅读');
  const read = page.locator('.document-panels .reader-scroll:not([hidden])');
  await scroll(page, read, 0.6);
  await expect
    .poll(async () =>
      Math.abs(
        (await stored(page, 'One.md')).scrollTop -
          (await read.evaluate((e) => e.scrollTop)),
      ),
    )
    .toBeLessThan(4);
  expect(
    (await readLibrary(page)).imported.find((d) => d.name === 'One.md')?.draft,
  ).toContain('Updated source tail');
  const before = await stored(page, 'One.md');
  await page.reload();
  await expect
    .poll(() =>
      page
        .locator('.document-panels .reader-scroll:not([hidden])')
        .evaluate((e) => e.scrollTop),
    )
    .toBeGreaterThan(200);
  await expect
    .poll(async () =>
      Math.abs((await stored(page, 'One.md')).percent - before.percent),
    )
    .toBeLessThan(4);
});
