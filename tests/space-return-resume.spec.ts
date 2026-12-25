import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { compareWith } from './support/malo';
import { group } from './support/malo-window';
import {
  installNativeSourceMock,
  type NativeSourceMock,
} from './support/native-source-mock';

type Intent = 'jump' | 'wheel' | 'page';
async function compareImportedPair(page: Page) {
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(2);
  const { imported, activeId } = await readLibrary(page);
  await compareWith(page, imported.find(doc => doc.id !== activeId)!.id);
}

const cases: ['left' | 'right', Intent][] = [
  ['left', 'jump'],
  ['right', 'jump'],
  ['left', 'wheel'],
  ['right', 'page'],
];

for (const [side, intent] of cases) {
  test(`${intent} in the ${side} pane survives the other pane's delayed resume`, async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toHaveAttribute(
      'data-storage-state',
      'saved',
    );
    await page.locator('input[data-open-files]').setInputFiles(
      ['甲', '乙'].map((title) => ({
        name: title + '.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from(
          '# ' + title + '\n\n' + '岸边有一条开满白花的小路。\n\n'.repeat(120),
        ),
      })),
    );
    // The explicit visit lands between the DOM commit and the delayed
    // document resume. The peer has no visit and should still resume at zero.
    await page.evaluate(
      ({ target, intent }) => {
        const pending = new Set(['left', 'right']);
        const observer = new MutationObserver(() => {
          for (const pane of pending) {
            const view = document.querySelector<HTMLElement>(
              '.compare-pane[data-side=' +
                pane +
                '] .compare-scroll:not([data-preview-pending])',
            );
            if (
              !view ||
              !view.clientHeight ||
              view.querySelectorAll('article p').length < 100
            )
              continue;
            pending.delete(pane);
            if (target === pane && intent === 'wheel') {
              view.dispatchEvent(
                new WheelEvent('wheel', { bubbles: true, deltaY: 120 }),
              );
            } else if (target === pane && intent === 'page') {
              view.dispatchEvent(
                new KeyboardEvent('keydown', {
                  bubbles: true,
                  key: 'PageDown',
                }),
              );
            } else if (target === pane) {
              document.dispatchEvent(
                new CustomEvent('malo-reading-navigation-start', {
                  detail: { view },
                }),
              );
            }
            view.scrollTop = 1200;
            view.dataset.initialTop = String(view.scrollTop);
          }
          if (!pending.size) observer.disconnect();
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
        });
      },
      { target: side, intent },
    );
    await compareImportedPair(page);
    const views = page.locator(
      '.compare-pane .compare-scroll[data-initial-top]',
    );
    await expect(views).toHaveCount(2);
    const results = await views.evaluateAll(async (items) => {
      await new Promise((done) => setTimeout(done, 160));
      return items.map((item) => ({
        side: item.closest('.compare-pane')?.getAttribute('data-side'),
        initial: Number(item.getAttribute('data-initial-top')),
        final: item.scrollTop,
      }));
    });
    expect(new Set(results.map((p) => p.side))).toEqual(
      new Set(['left', 'right']),
    );
    for (const p of results) {
      expect(p.initial).toBeGreaterThan(1100);
      expect(
        Math.abs(p.final - (p.side === side ? p.initial : 0)),
      ).toBeLessThanOrEqual(1);
    }
  });
}

test('both panes resume when the previews arrive after the comparison opens', async ({
  page,
}) => {
  // Hold only the preview worker. The documents, saved positions and the
  // actual Markdown preview are all read through the usual application code.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/*markdown-worker*', async (route) => {
    await held;
    await route.continue();
  });
  await page.addInitScript(tabSession => {
    const docs = ['A', 'B'].map((id, i) => ({
      id,
      name: id + '.md',
      origin: '本地导入',
      addedAt: i + 1,
      content:
        '# ' +
        id +
        '\n\n' +
        (
          '河岸' +
          id +
          '。' +
          '沿着小路，窗台上有一盆兰花。'.repeat(12) +
          '\n\n'
        ).repeat(720),
    }));
    const positions = {
      A: { scrollTop: 2520, percent: 2, updatedAt: 1 },
      B: { scrollTop: 1560, percent: 1, updatedAt: 1 },
    };
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        activeId: 'A',
        tabSession,
        imported: docs,
        positions,
        comparison: {
          left: 'A',
          right: 'B',
          focus: 'left',
          ratio: 50,
          sync: false,
          positions,
        },
      }),
    );
  }, { left: group('A'), right: group('B') });
  const views = page.locator('.compare-pane .compare-scroll');
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('.compare-scroll[data-preview-pending]'),
    ).toHaveCount(2);
  } finally {
    release();
  }
  await expect(views.locator('article h1')).toHaveCount(2);
  await expect
    .poll(() =>
      views.evaluateAll((elements) => elements.map((el) => el.scrollTop)),
    )
    .toEqual([2520, 1560]);
});

for (const intent of ['wheel', 'page'] as const) {
  test(`a new single document keeps the reader's first ${intent} scroll`, async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toHaveAttribute(
      'data-storage-state',
      'saved',
    );
    // Simulate the browser's default movement in the same commit. Its first
    // scroll must survive delayed initialization of the newly opened document.
    await page.evaluate((input) => {
      const observer = new MutationObserver(() => {
        const view = document
          .querySelector('article.markdown-body p')
          ?.closest<HTMLElement>('.reader-scroll');
        if (
          !view?.clientHeight ||
          view.querySelector('article p')?.textContent !==
            '山坡上有一条小路。' ||
          view.querySelectorAll('article p').length < 80
        )
          return;
        observer.disconnect();
        if (input === 'wheel') {
          view.dispatchEvent(
            new WheelEvent('wheel', { bubbles: true, deltaY: 180 }),
          );
        } else {
          view.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' }),
          );
        }
        view.scrollTop = 180;
        view.dataset.firstMovement = String(view.scrollTop);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, intent);
    await page.locator('input[data-open-files]').setInputFiles({
      name: '快读.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 快读\n\n' + '山坡上有一条小路。\n\n'.repeat(100)),
    });
    const view = page.locator('.reader-scroll[data-first-movement]');
    await expect(view).toHaveCount(1);
    const measured = await view.evaluate(async (el) => {
      await new Promise((resolve) => setTimeout(resolve, 170));
      return [Number(el.dataset.firstMovement), el.scrollTop];
    });
    expect(measured).toEqual([180, 180]);
  });
}

for (const side of ['left', 'right'] as const) {
  test(
    'the ' + side + ' pane keeps a jump made while its height changes',
    async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('main')).toHaveAttribute(
        'data-storage-state',
        'saved',
      );
      const files = ['One.md', 'Two.md'].map((name) => ({
        name,
        mimeType: 'text/markdown',
        buffer: Buffer.from(
          '# ' +
            name +
            '\n\n' +
            Array.from(
              { length: 140 },
              (_, i) =>
                'Paragraph ' +
                i +
                '. ' +
                'Distinct reading content with useful context. '.repeat(4),
            ).join('\n\n'),
        ),
      }));
      await page
        .locator('input[data-open-files]')
        .setInputFiles(files);
      await compareImportedPair(page);
      const pane = page.locator('.compare-pane[data-side=' + side + ']');
      const view = pane.locator('.compare-scroll');
      await expect(view.locator('article p')).toHaveCount(140);
      const id = await pane.getAttribute('data-find-document');
      expect(id).toBeTruthy();
      const saved = async () =>
        (await readLibrary(page)).positions?.[id!]?.scrollTop ?? -1;
      const peer = page.locator(
        '.compare-pane:not([data-side=' + side + ']) .compare-scroll',
      );
      await view.hover();
      await page.mouse.wheel(0, 1);
      await view.evaluate((el) => {
        el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.2;
      });
      await expect.poll(saved).toBeGreaterThan(1000);
      const initial = await saved();
      const otherTop = await peer.evaluate((el) => el.scrollTop);
      const result = await view.evaluate(async (node) => {
        const positions: number[] = [node.scrollTop];
        const collect = () => {
          positions.push(node.scrollTop);
        };
        node.addEventListener('scroll', collect);
        const height = node.clientHeight, width = node.clientWidth;
        // The compare row uses horizontal flex. Turning flex off also changes
        // line wrapping, so isolate the vertical reflow being tested here.
        node.style.maxHeight = height - 60 + 'px';
        await new Promise(requestAnimationFrame);
        node.scrollTop = (node.scrollHeight - node.clientHeight) * 0.65;
        const destination = node.scrollTop;
        await new Promise((resolve) => setTimeout(resolve, 350));
        node.removeEventListener('scroll', collect);
        return { destination, actual: node.scrollTop, positions, height, width,
          resizedHeight: node.clientHeight, resizedWidth: node.clientWidth };
      });
      expect(result.resizedHeight).toBe(result.height - 60);
      expect(result.resizedWidth).toBe(result.width);
      expect(result.destination).toBeGreaterThan(initial + 500);
      expect(
        Math.abs(result.actual - result.destination),
        JSON.stringify(result.positions),
      ).toBeLessThanOrEqual(1);
      await expect
        .poll(async () => Math.abs((await saved()) - result.destination))
        .toBeLessThan(4);
      // A second resize must not resurrect a stale anchor from the first one.
      const end = await view.evaluate(async (node) => {
        node.style.removeProperty('max-height');
        await new Promise((resolve) => setTimeout(resolve, 350));
        return { top: node.scrollTop, width: node.clientWidth, height: node.clientHeight };
      });
      expect(end.width).toBe(result.width);
      expect(end.height).toBe(result.height);
      expect(Math.abs(end.top - result.destination)).toBeLessThanOrEqual(1);
      expect(await peer.evaluate((el) => el.scrollTop)).toBe(otherTop);
    },
  );
}

test('returning to a backward reading selection keeps it ready to type and undo', async ({
  page,
}) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(e: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach((fn) => fn({ data }));
    let sources: NativeSourceMock;
    const filePath = 'M:\\estuary\\notes.md';
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        activeId: 'bank',
        imported: [
          {
            id: 'bank',
            name: 'notes.md',
            filePath,
            content: '# Pier\n\nBefore quiet water after.',
            origin: '本地导入',
            sourceKind: 'local',
            fileVersion: '1',
            fileKind: 'markdown',
            addedAt: 1,
          },
        ],
      }),
    );
    Object.defineProperty(window, 'chrome', {
      configurable: true,
      value: {
        webview: {
          addEventListener: (
            _name: string,
            fn: (e: { data: unknown }) => void,
          ) => listeners.add(fn),
          removeEventListener: (
            _name: string,
            fn: (e: { data: unknown }) => void,
          ) => listeners.delete(fn),
          postMessage: (message: string) => {
            if (typeof message !== 'string') return;
            sources ??= window.createNativeSourceMock({
              emit,
              resolveDocument: () => null,
            });
            if (sources.handle(message) || !message.startsWith('file:')) return;
            const { operation, path, requestId } = JSON.parse(message.slice(5));
            const result =
              operation === 'space-list'
                ? {
                    paths: [],
                    roots: [],
                    next: null,
                    limited: false,
                    inaccessible: 0,
                    skipped: 0,
                  }
                : operation === 'stat' && path === filePath
                  ? { filePath, exists: true, fileVersion: '1' }
                  : null;
            if (!result) throw Error('Unexpected request: ' + operation);
            queueMicrotask(() =>
              emit({ type: 'file-result', requestId, ok: true, result }),
            );
          },
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const article = page.locator('.reader-scroll article.markdown-body:visible');
  const line = article.locator('p').first();
  const [start, end, y] = await line.evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, 7);
    range.setEnd(el.firstChild!, 18);
    const r = range.getBoundingClientRect();
    return [r.left + 1, r.right - 1, r.top + r.height / 2];
  });
  await page.mouse.move(end, y);
  await page.mouse.down();
  await page.mouse.move(start, y, { steps: 12 });
  await page.mouse.up();
  const selected = () =>
    page.evaluate(() => {
      const s = getSelection();
      return [s?.toString(), s?.anchorOffset, s?.focusOffset];
    });
  await expect(article).toBeFocused();
  await expect.poll(selected).toEqual(['quiet water', 18, 7]);
  await page.getByRole('button', { name: '文档空间', exact: true }).click();
  await page
    .locator('.ms-world')
    .getByRole('button', { name: '返回阅读', exact: true })
    .click();
  await expect(page.locator('.ms-world')).toBeHidden();
  await expect(article).toBeFocused();
  await expect.poll(selected).toEqual(['quiet water', 18, 7]);
  await expect(
    page.locator('.body-input-buffer,.ProseMirror:visible'),
  ).toHaveCount(0);
  const cdp = await page.context().newCDPSession(page);
  const key = {
    key: 'Process',
    code: 'KeyZ',
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
  };
  await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown' });
  const buffer = page.locator('.body-input-buffer');
  await expect(buffer).toBeFocused();
  await cdp.send('Input.imeSetComposition', {
    text: 'zhan', selectionStart: 4, selectionEnd: 4,
  });
  await expect(buffer).toHaveValue('zhan');
  await cdp.send('Input.imeSetComposition', {
    text: '', selectionStart: 0, selectionEnd: 0,
  });
  await cdp.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  await expect(buffer).toHaveCount(0);
  await expect(article).toBeFocused();
  await expect.poll(selected).toEqual(['quiet water', 18, 7]);
  await page.keyboard.type('ICE');
  const editor = page.locator('.ProseMirror:visible');
  await expect(editor).toContainText('Before ICE after.');
  await editor.press('Control+z');
  await expect(editor).toContainText('Before quiet water after.');
});
