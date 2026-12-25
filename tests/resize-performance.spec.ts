import { test, expect } from '@playwright/test';
import { renderDocument } from '../lib/markdown';
import { readLibrary } from './support/storage';

test('reading groups preserve paragraph geometry, legacy anchors and annotation text', async ({
  page,
}) => {
  const source =
    '# Groups\n\n' +
    Array.from(
      { length: 45 },
      (_, i) =>
        `Paragraph ${i}. Text with **formatting** and a unique quotation to keep.\n\n` +
        (i % 8 === 3 ? '## Heading\n\n- List item\n- Second item\n\n' : ''),
    ).join('');
  const normal = renderDocument(source).html;
  const grouped = renderDocument(source, undefined, false, true).html;
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.addStyleTag({
    content:
      '.geometry-check {position:fixed;inset:0 auto auto 0;width:600px;height:800px;overflow:auto;z-index:1000;background:var(--paper)} .geometry-check article * {content-visibility:visible!important;contain-intrinsic-size:none!important}',
  });
  const result = await page.evaluate(
    async ({ normal, grouped, moduleBase }) => {
      const anchors = await import(`${moduleBase}/reading-anchor.ts`);
      const annotations = await import(`${moduleBase}/annotations.ts`);
      const preview = await import(`${moduleBase}/preview-lines.ts`);
      const host = document.createElement('div');
      host.className = 'geometry-check';
      document.body.append(host);
      const measurements = [];
      let saved, note, oldText;
      for (const html of [normal, grouped]) {
        host.innerHTML = `<article class="markdown-body long-document">${html}</article>`;
        const article = host.firstElementChild as HTMLElement;
        const paragraphs = [...article.querySelectorAll('p')];
        const model = annotations.annotationText(article);
        if (!saved) {
          const node = paragraphs[25].firstChild!;
          saved = anchors.storeAnchor(host, { node, offset: 5, y: 24 });
          oldText = model.text;
          const quotation = paragraphs[25].textContent!;
          const start = model.text.indexOf(quotation);
          note = annotations.createTextAnchor(
            model.text,
            start,
            start + quotation.length,
          );
        }
        measurements.push({
          positions: paragraphs.map((p) => p.getBoundingClientRect().top),
          height: article.getBoundingClientRect().height,
          text: model.text,
          mappedBlocks: preview
            .previewBlocks(host)
            .map((b: { start: number; end: number }) => [b.start, b.end]),
        });
      }
      const loaded = anchors.loadAnchor(host, saved);
      const stored = anchors.storeAnchor(host, loaded);
      const resolved = annotations.resolveAnnotationRange(
        annotations.annotationText(host.firstElementChild as HTMLElement),
        note,
      );
      const details = {
        measurements,
        saved,
        stored,
        loadedText: loaded?.node.textContent,
        note: note.quote,
        resolved: resolved?.toString(),
        oldText,
      };
      host.remove();
      return details;
    },
    {
      normal,
      grouped,
      moduleBase: `/@fs/${process.cwd().replaceAll('\\', '/')}/lib`,
    },
  );
  expect(result.measurements[1]).toEqual(result.measurements[0]);
  expect(result.stored).toEqual(result.saved);
  expect(result.loadedText).toContain('Paragraph 25.');
  expect(result.resolved).toBe(result.note);
});

for (const comparison of [false, true])
  test(`rapid resize keeps long-document reading position (${comparison})`, async ({
    page,
  }) => {
    await page.addInitScript((comparison) => {
      if (localStorage.getItem('resize-test-seeded')) return;
      const content =
        '# Long resize\n\n' +
        Array.from(
          { length: 500 },
          (_, i) =>
            `Paragraph ${i}. ` +
            'Readable text with wrapping. 中文长文。'.repeat(9),
        ).join('\n\n');
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({
          activeId: 'one',
          settings: { theme: comparison ? 'dark' : 'light' },
          imported: ['one', 'two'].map((id) => ({
            id,
            name: id + '.md',
            content,
            origin: '本地导入',
            addedAt: 1,
          })),
        }),
      );
      localStorage.setItem('resize-test-seeded', 'yes');
    }, comparison);
    await page.goto('/');
    await expect(page.locator('article h1')).toHaveAccessibleName('Long resize');
    await expect
      .poll(async () => (await readLibrary(page)).positions?.one?.scrollTop)
      .toBe(0);
    if (comparison) {
      const previous = (await readLibrary(page)).positions!.one.updatedAt;
      await page
        .getByRole('button', { name: '双文档对照', exact: true })
        .click();
      await expect(page.locator('.compare-pane article h1')).toHaveCount(2);
      await expect
        .poll(
          async () => (await readLibrary(page)).positions?.one?.updatedAt ?? 0,
        )
        .toBeGreaterThan(previous);
    }
    const view = page
      .locator(
        comparison
          ? '[data-side=left] .compare-scroll'
          : '.document-panels .reader-scroll',
      )
      .first();
    await expect(view.locator('.reading-chunk').first()).toBeAttached();
    await expect
      .poll(async () => (await readLibrary(page)).positions?.one?.scrollTop)
      .toBe(0);
    const target = view.locator('article p').nth(160);
    await target.evaluate((el) =>
      el.scrollIntoView({ block: 'center', behavior: 'instant' }),
    );
    await expect
      .poll(async () => (await readLibrary(page)).positions?.one?.percent ?? 0)
      .toBeGreaterThan(0);
    await expect(page.locator('main')).toHaveAttribute(
      'data-storage-state',
      'saved',
    );
    const beforeY = (await target.boundingBox())!.y;
    const cdp = await page.context().newCDPSession(page);
    const requests = [];
    for (let i = 0; i < 30; i++) {
      requests.push(
        cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1440 - Math.round((1 - Math.cos((i * Math.PI) / 7.5)) * 350),
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await Promise.all(requests);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await expect
      .poll(async () => Math.abs((await target.boundingBox())!.y - beforeY))
      .toBeLessThan(4);
    await expect
      .poll(async () =>
        Math.abs(
          ((await readLibrary(page)).positions?.one?.scrollTop ?? 0) -
            (await view.evaluate((el) => el.scrollTop)),
        ),
      )
      .toBeLessThan(2);
    if (!comparison) {
      await page.reload();
      await expect
        .poll(async () => Math.abs((await target.boundingBox())!.y - beforeY))
        .toBeLessThan(4);
    }
    await view
      .locator('article p')
      .last()
      .evaluate((el) =>
        el.scrollIntoView({ block: 'center', behavior: 'instant' }),
      );
    await expect(view.locator('article p').last()).toBeInViewport();
    await view
      .locator('article h1')
      .evaluate((el) =>
        el.scrollIntoView({ block: 'start', behavior: 'instant' }),
      );
    await expect(view.locator('article h1')).toBeInViewport();
    await page.screenshot({ path: `${process.env.MALO_TEST_EVIDENCE ?? 'work/resize-performance'}/reading-${comparison ? 'dark-comparison' : 'light-single'}.png` });
  });
