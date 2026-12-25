import { chooseTheme } from './support/actions';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readLibrary } from './support/storage';

const source = Array.from({ length: 100 }, (_, i) => `## Section ${i}\n\nParagraph ${i} with [a link](https://example.com/${i}) and **bold** text.\n`).join('\n');
async function openPreview(page: Page, value = source, comparison = false) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  const file = { name: 'source-end.md', mimeType: 'text/markdown', buffer: Buffer.from(value) };
  await page.locator('input[type=file]').setInputFiles(comparison ? [file, { name: 'reference.md', mimeType: 'text/markdown', buffer: Buffer.from('# Reference\n\n' + 'Reference paragraph\n\n'.repeat(100)) }] : file);
  if (comparison) {
    await page.getByRole('button', { name: '双文档对照', exact: true }).click();
    await page.locator('.compare-pane[data-side=left]').getByRole('button', { name: '编辑左侧文档', exact: true }).click();
  } else await page.locator('.main-document-header').getByRole('button', { name: '全文编辑', exact: true }).click();
  await page.getByRole('button', { name: '源码视图', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect(page.locator('.reader-scroll article.markdown-body h2')).toHaveCount((value.match(/## Section/g) ?? []).length);
}
async function settled(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
}

async function scroll(page: Page, root: Locator, top: number | 'end') {
  await root.evaluate((el, target) => {
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 1 }));
    el.scrollTop = target === 'end' ? el.scrollHeight : target;
  }, top);
  await settled(page);
}
async function end(page: Page, root: Locator) {
  // CodeMirror replaces estimated line heights once its final viewport renders.
  await expect.poll(async () => {
    await scroll(page, root, 'end');
    return root.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  }).toBeLessThanOrEqual(1);
}
async function smoothEndpoint(page: Page, from: Locator, to: Locator) {
  await end(page, from);
  const maximum = await from.evaluate(el => el.scrollHeight - el.clientHeight);
  await scroll(page, from, maximum - 4);
  const before = await to.evaluate(el => el.scrollTop);
  await scroll(page, from, maximum);
  await expect.poll(() => to.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  const after = await to.evaluate(el => el.scrollTop);
  expect(after - before).toBeGreaterThanOrEqual(-1);
  expect(after - before).toBeLessThan(30);
  return { before, after, delta: after - before };
}

for (const comparison of [false, true]) test(`${comparison ? 'comparison' : 'single'} source and preview join endpoints continuously and preserve ownership`, async ({ page }, info) => {
  await openPreview(page, source, comparison);
  const scroller = page.locator('.cm-scroller'), reader = page.locator(comparison ? '.compare-source-preview' : '.reader-scroll:visible');
  const reference = page.locator('.compare-pane[data-side=right] .compare-scroll');
  const referenceTop = comparison ? await reference.evaluate(el => el.scrollTop) : 0;
  const forward = await smoothEndpoint(page, scroller, reader);
  const reverse = await smoothEndpoint(page, reader, scroller);
  await scroll(page, scroller, 1000);
  const owned = await scroller.evaluate(el => el.scrollTop);
  await settled(page);
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(owned);
  await scroll(page, reader, 0);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(1);
  const previewBefore = await reader.evaluate(el => el.scrollTop);
  // A real held pointer plus scrolling represents selection extending offscreen.
  const line = await page.locator('.cm-line').first().boundingBox();
  await page.mouse.move(line!.x + 30, line!.y + 10); await page.mouse.down();
  await scroller.evaluate(el => { el.scrollTop = 250; }); await settled(page);
  expect(await reader.evaluate(el => el.scrollTop)).toBe(previewBefore);
  await page.mouse.up();
  await page.getByRole('button', { name: '源码视图选项', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '同步滚动', exact: true }).click();
  await settled(page);
  const disabledTop = await reader.evaluate(el => el.scrollTop);
  await scroll(page, scroller, 2000);
  expect(await reader.evaluate(el => el.scrollTop)).toBe(disabledTop);
  if (comparison) expect(await reference.evaluate(el => el.scrollTop)).toBe(referenceTop);
  expect((await readLibrary(page)).imported.find(doc => doc.name === 'source-end.md')?.draft).toBeUndefined();
  await info.attach('endpoint-deltas', { body: JSON.stringify({ forward, reverse }), contentType: 'application/json' });
});

test('short CRLF source keeps history and accessible day/moon links', async ({ page }, info) => {
  const original = '# Short\r\n\r\n[**words**](https://example.com/path) plain text.\r\n';
  await openPreview(page, original);
  const content = page.locator('.cm-content');
  const colors = [];
  for (const dark of [false, true]) {
    const shell = page.locator('.reader-shell');
    const currentlyDark = await shell.evaluate(el => el.classList.contains('theme-dark'));
    if (currentlyDark !== dark) {
      await chooseTheme(page, dark ? '曜黑' : '素白');
    }
    await expect(content.locator('.cm-source-url').first()).toBeVisible();
    const contrast = await content.locator('.cm-source-url').first().evaluate(el => {
      const color = getComputedStyle(el).color;
      const background = getComputedStyle(el.closest('.cm-editor')!).backgroundColor;
      const luminance = (rgb: string) => {
        const numbers = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => { const c = value / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
        return numbers[0] * .2126 + numbers[1] * .7152 + numbers[2] * .0722;
      };
      const a = luminance(color), b = luminance(background);
      return { color, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    });
    expect(contrast.ratio).toBeGreaterThanOrEqual(4.5); colors.push({ dark, ...contrast });
    await page.screenshot({ path: `output/b4-reading-polish/source/links-${dark ? 'moon' : 'day'}.png` });
  }
  await content.press('Control+End'); await page.keyboard.insertText(' added');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'source-end.md')?.draft).toBe(original + ' added');
  await content.press('Control+z');
  await expect.poll(async () => { const doc = (await readLibrary(page)).imported.find(doc => doc.name === 'source-end.md')!; return doc.draft ?? doc.content; }).toBe(original);
  await info.attach('link-contrast', { body: JSON.stringify(colors), contentType: 'application/json' });
});

test('chunked long source retains middle block mapping through preview reflow', async ({ page }) => {
  const long = Array.from({ length: 240 }, (_, i) => `## Section ${i}\n\nParagraph ${i} ${'中文 long text '.repeat(55)}\n`).join('\n');
  await openPreview(page, long);
  await scroll(page, page.locator('.cm-scroller'), 3000);
  await page.setViewportSize({ width: 1100, height: 850 });
  await expect.poll(() => page.evaluate(() => {
    const visibleIndex = (root: Element, selector: string) => {
      const top = root.getBoundingClientRect().top + 22;
      const block = [...root.querySelectorAll(selector)].find(el => { const rect = el.getBoundingClientRect(); return rect.top <= top && rect.bottom > top; });
      return Number(block?.textContent?.match(/(?:Section|Paragraph) (\d+)/)?.[1] ?? -1000);
    };
    return Math.abs(visibleIndex(document.querySelector('.cm-scroller')!, '.cm-line') - visibleIndex(document.querySelector('.reader-scroll')!, 'article > [data-source-line], article > .reading-chunk > [data-source-line]'));
  })).toBeLessThanOrEqual(1);
  await smoothEndpoint(page, page.locator('.cm-scroller'), page.locator('.reader-scroll'));
});

test('integrated preview ends at the last rendered content without a blank screen', async ({ browser }, info) => {
  const results = [];
  for (const comparison of [false, true]) {
    const context = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    let phase = 'entry';
    const warnings: { phase: string; text: string }[] = [];
    page.on('console', message => { if (/Measure loop|Viewport failed|ResizeObserver loop/.test(message.text())) warnings.push({ phase, text: message.text() }); });
    const value = comparison ? source : Array.from({ length: 240 }, (_, i) => `## Section ${i}\n\nParagraph ${i} ${'中文 long text '.repeat(55)}\n`).join('\n');
    await openPreview(page, value, comparison);
    const reader = page.locator(comparison ? '.compare-source-preview' : '.reader-scroll:visible');
    const scroller = page.locator('.cm-scroller');
    phase = 'forward';
    const forward = await smoothEndpoint(page, scroller, reader);
    phase = 'reverse';
    const reverse = await smoothEndpoint(page, reader, scroller);
    const endGap = await reader.evaluate(el => {
      const article = el.querySelector('article')!;
      return el.getBoundingClientRect().bottom - article.getBoundingClientRect().bottom;
    });
    expect(endGap).toBeLessThan(110);
    await expect(reader.locator('.reading-end-marker')).toBeVisible();
    await page.screenshot({ path: `output/b4-reading-polish/source/end-${comparison ? 'comparison' : 'single-long'}.png` });
    results.push({ comparison, forward, reverse, endGap, warnings });
    await context.close();
  }
  const context = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await openPreview(page, '# Short\r\n\r\n[words](https://example.com)\r\n');
  await expect.poll(() => page.locator('.reader-scroll').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect.poll(() => page.locator('.cm-scroller').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await context.close();
  await info.attach('integrated-endpoints', { body: JSON.stringify(results), contentType: 'application/json' });
});
