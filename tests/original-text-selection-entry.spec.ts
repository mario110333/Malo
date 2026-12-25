import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { seedOriginalReading } from './support/original-reading-fixture';
import {
  copyRestrictedPdf,
  scanPdf,
} from './support/original-source-fixtures.mjs';
import { readLibrary } from './support/storage';
import { chooseTheme, clickAction } from './support/actions';
import type { AiSelectionTarget } from '../lib/ai-selection';

const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const output = resolve('output/2026-11-13-original-selection');
declare global {
  interface Window {
    originalSelectionStats: {
      pdfWorkers: number;
      pdfTerminated: number;
      reads: number[];
    };
    originalSelectionTarget: AiSelectionTarget | null;
  }
}
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.addInitScript(() => {
    const stats = { pdfWorkers: 0, pdfTerminated: 0, reads: [] as number[] };
    Object.assign(window, { originalSelectionStats: stats });
    const NativeWorker = window.Worker,
      originals = new WeakSet<Worker>();
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name === 'malo-original-pdf') {
          originals.add(this);
          stats.pdfWorkers++;
        }
      }
      postMessage(...args: unknown[]) {
        const message = args[0] as {
          action?: string;
          data?: { pageIndex?: number };
        };
        if (originals.has(this) && message?.action === 'GetTextContent')
          stats.reads.push(message.data?.pageIndex ?? -1);
        // oxlint-disable-next-line typescript/unbound-method -- Reflect.apply preserves the native receiver.
        Reflect.apply(NativeWorker.prototype.postMessage, this, args);
      }
      terminate() {
        if (originals.has(this)) {
          originals.delete(this);
          stats.pdfTerminated++;
        }
        super.terminate();
      }
    };
  });
});
const text = (page: Page) =>
  page.locator('.original-pdf-text-layer [data-original-text-run]').first();
const stats = (page: Page) =>
  page.evaluate(() => window.originalSelectionStats);
async function selectWord(page: Page) {
  await expect(text(page)).toBeVisible();
  await text(page).dblclick();
  const selected = await page.evaluate(() => getSelection()?.toString() ?? '');
  expect(selected.trim()).not.toBe('');
  return selected;
}
async function screenshotAi(page: Page) {
  const panel = page.locator('.selection-ai-panel');
  await panel.evaluate(async (root) => {
    await Promise.allSettled(
      root
        .getAnimations({ subtree: true })
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    );
  });
  await expect(panel).toHaveCSS('opacity', '1');
  await page.screenshot({ path: resolve(output, 'original-selection-ai.png') });
}

test('actual PDF selection copies exact source text, feeds read-only AI and expires on page change without another read for zoom or find', async ({
  page,
}) => {
  const original = await seedOriginalReading(page);
  await expect(page.locator('.original-page-view')).toHaveAttribute(
    'data-original-text-state',
    'ready',
  );
  const selected = await selectWord(page);
  const copied = await text(page).evaluate((element) => {
    const data = new DataTransfer(),
      event = new ClipboardEvent('copy', {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
    element.dispatchEvent(event);
    return {
      text: data.getData('text/plain'),
      html: data.getData('text/html'),
      prevented: event.defaultPrevented,
    };
  });
  expect(copied).toEqual({ text: selected, html: '', prevented: true });
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  const panel = page.locator('.selection-ai-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('blockquote')).toHaveText(selected);
  await expect(panel).toContainText('原件文字');
  await screenshotAi(page);
  await panel
    .getByRole('button', { name: '关闭 AI 结果', exact: true })
    .click();
  await selectWord(page);
  const target = await page.evaluate(async (moduleUrl) => {
    const { captureAiSelection } = (await import(
      /* @vite-ignore */ moduleUrl
    )) as typeof import('../lib/ai-selection');
    const target = captureAiSelection('material-1');
    window.originalSelectionTarget = target;
    return (
      target && {
        text: target.text,
        origin: target.origin,
        replace: !!target.replace,
        insert: !!target.insert,
        saveNote: !!target.saveNote,
      }
    );
  }, url('lib/ai-selection.ts'));
  expect(target).toEqual({
    text: selected,
    origin: '原件文字',
    replace: false,
    insert: false,
    saveNote: false,
  });
  const before = await stats(page);
  expect(before.pdfWorkers).toBe(1);
  expect(before.reads.filter((index) => index === 0)).toHaveLength(1);
  await page
    .getByRole('combobox', { name: '原件倍率', exact: true })
    .selectOption('200');
  await page
    .getByRole('combobox', { name: '原件倍率', exact: true })
    .selectOption('width');
  await expect(page.locator('.original-pdf-text-layer')).toHaveCount(1);
  expect((await stats(page)).reads).toEqual(before.reads);
  await page
    .getByRole('spinbutton', { name: '原件页码', exact: true })
    .fill('2');
  await page
    .getByRole('spinbutton', { name: '原件页码', exact: true })
    .press('Enter');
  await expect(text(page)).toHaveText('Second rotated page');
  await selectWord(page);
  expect(
    await page.evaluate(() => window.originalSelectionTarget?.reason()),
  ).toBe('原件版本或视图已变化，结果已保留，请从原页重新选择。');
  expect(
    await page.evaluate(
      () => window.originalSelectionTarget?.scope?.childElementCount,
    ),
  ).toBe(0);
  await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page
    .locator('#workspace-find-scope-menu')
    .getByRole('button', { name: '原件（当前页）', exact: true })
    .click();
  await page
    .getByRole('textbox', { name: '搜索本文内容', exact: true })
    .fill('Second');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await expect.poll(async () => (await stats(page)).reads).toEqual([0, 1]);
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  expect(
    (await readLibrary(page)).imported.find((doc) => doc.id === original.id)!
      .structured,
  ).toEqual(original.structured);
  await page.keyboard.press('Escape');
  await page.screenshot({
    path: resolve(output, 'original-selection-rotated.png'),
  });
});

test('unreliable scan remains readable without a selectable layer or OCR task', async ({
  page,
}) => {
  const scan = scanPdf(Buffer.alloc(300 * 400 * 3, 255), 300, 400);
  const original = await seedOriginalReading(page, {
    pdf: [...scan],
    pageCount: 1,
  });
  await expect(page.locator('.original-page-view')).toHaveAttribute(
    'data-original-text-state',
    'unavailable',
  );
  await expect(page.locator('.original-pdf-text-layer')).toHaveCount(0);
  await expect(
    page.getByText('当前页没有可靠可选文字；可查找校订稿。', {
      exact: true,
    }),
  ).toBeVisible();
  expect((await stats(page)).pdfWorkers).toBe(1);
  expect((await readLibrary(page)).imported[0].recognition).toEqual(
    original.recognition,
  );
});

test('restricted-copy PDF remains readable without opening a selectable text stream', async ({
  page,
}) => {
  await seedOriginalReading(page, {
    pdf: [...copyRestrictedPdf()],
    pageCount: 1,
  });
  await expect(page.locator('.original-page-view')).toHaveAttribute(
    'data-original-text-state',
    'copy-denied',
  );
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await expect(page.locator('.original-pdf-text-layer')).toHaveCount(0);
  expect((await stats(page)).reads).toHaveLength(0);
});

test('original selection stays over the unchanged PDF pixels in four themes and a narrow original tab', async ({
  page,
}) => {
  await seedOriginalReading(page);
  for (const [name, key] of [
    ['素白', 'light'],
    ['曜黑', 'dark'],
    ['纸杏', 'paper'],
    ['墨青', 'ink'],
  ] as const) {
    await page.setViewportSize({
      width: name === '素白' ? 1200 : 480,
      height: name === '素白' ? 800 : 360,
    });
    await chooseTheme(page, name);
    await expect(page.locator('.settings-window')).toBeHidden();
    if (name !== '素白')
      await page.getByRole('button', { name: '原件', exact: true }).click();
    await page
      .getByRole('combobox', { name: '原件倍率', exact: true })
      .selectOption('100');
    const quote = await selectWord(page);
    expect('First page reliable text').toContain(quote);
    await expect(text(page)).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    const alpha = await text(page).evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = getComputedStyle(
        element,
        '::selection',
      ).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    });
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(255);
    await page.screenshot({ path: resolve(output, `selection-${key}.png`) });
    if (name === '素白') {
      await page.getByRole('button', { name: '选区 AI', exact: true }).click();
      await screenshotAi(page);
      await page
        .locator('.selection-ai-panel')
        .getByRole('button', { name: '关闭 AI 结果', exact: true })
        .click();
    }
    expect((await stats(page)).reads).toEqual([0]);
  }
});

test('leaving the original releases its text layer and sole PDF worker', async ({
  page,
}) => {
  await seedOriginalReading(page);
  await expect(page.locator('.original-page-view')).toHaveAttribute(
    'data-original-text-state',
    'ready',
  );
  expect((await stats(page)).pdfWorkers).toBe(1);
  await clickAction(page, '新建 Markdown');
  await expect(page.locator('.original-page-view')).toHaveCount(0);
  await expect(page.locator('.original-pdf-text-layer')).toHaveCount(0);
  await expect.poll(async () => (await stats(page)).pdfTerminated).toBe(1);
});
