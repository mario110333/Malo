import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportExcerpts } from '../lib/document-export';
import { createTextAnchor } from '../lib/annotations';

test('portable HTML embeds fonts, images, math and diagrams and renders offline to PDF', async ({
  page,
  browser,
}) => {
  const source =
    '# 导出验收 Export\n\n这是一份包含中文、公式和图表的导出样本。\n\n$$\\int_0^1 x^2 dx = \\frac{1}{3}$$\n\n| 项目 | 说明 |\n|---|---|\n| 表格 | 跨环境查看 |\n\n```js\nfunction example() {\n  return 42;\n}\n```\n\n```mermaid\nflowchart LR\n A[开始] --> B[完成]\n```\n\n![图片](https://example.test/export.svg)\n\n' +
    '分页检查：中文段落需要保持清晰，表格和图表不应被裁剪。\n\n'.repeat(45);
  await page.route('https://example.test/export.svg', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      headers: { 'access-control-allow-origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="70"><rect width="300" height="70" fill="#168779"/></svg>',
    }),
  );
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page
    .locator('input[type=file][accept=".md,.markdown,.txt"]')
    .setInputFiles({
      name: '导出验收.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(source),
    });
  await clickAction(page, '导出');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  const download = await downloading;
  await fs.mkdir('work/export-qa', { recursive: true });
  const htmlPath = path.resolve('work/export-qa/portable.html');
  await download.saveAs(htmlPath);
  const content = await fs.readFile(htmlPath, 'utf8');
  expect(content).toContain('data:font/woff2;base64,');
  expect(content).toContain('data:image/svg+xml;base64,');
  expect(content).toContain("default-src 'none'");
  expect(content).not.toContain('src="https://example.test');
  const context = await browser.newContext({ offline: true });
  try {
    const exported = await context.newPage();
    await exported.goto(pathToFileURL(htmlPath).href);
    await exported.evaluate(() => document.fonts.ready);
    await expect(exported.locator('h1')).toHaveText('导出验收 Export');
    await expect(exported.locator('.katex')).toBeVisible();
    await expect(exported.locator('td').first()).toHaveCSS(
      'border-top-style',
      'solid',
    );
    await expect(exported.locator('.katex-mathml')).toHaveCSS(
      'position',
      'absolute',
    );
    await expect(exported.locator('figure svg')).toBeVisible();
    expect(
      await exported.evaluate(() =>
        document.fonts.check('16px "Noto Serif SC Variable"', '中文'),
      ),
    ).toBe(true);
    await exported.screenshot({
      path: 'work/export-qa/portable.png',
      fullPage: true,
    });
    await fs.mkdir('output/pdf', { recursive: true });
    await exported.pdf({
      path: 'output/pdf/browser-export.pdf',
      printBackground: true,
      preferCSSPageSize: true,
    });
  } finally {
    await context.close();
  }
});

test('browser PDF explains desktop requirement without opening a print fallback', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    window.print = () => { document.documentElement.dataset.printRequested = 'yes'; };
  });
  await page.goto('/');
  await expect(page.locator('#root:not([inert])')).toHaveCount(1);
  await page
    .locator('input[data-open-files]')
    .setInputFiles({
      name: 'export.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Export\n\nA local document.'),
    });
  await expect(page.locator('article h1')).toHaveAccessibleName('Export');
  await clickAction(page, '导出');
  const dialog = page.getByRole('dialog', {name:'导出文档'});
  const format = dialog.getByLabel('导出格式', {exact:true});
  await expect(format).toHaveValue('html');
  await expect(format.locator('option[value="pdf"]')).toHaveCount(0);
  await expect(dialog.getByText('请使用桌面版导出 PDF')).toBeVisible();
  await expect(dialog.getByRole('button', {name:/导出 PDF|分页预览/})).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-print-requested','yes');
  expect(context.pages()).toHaveLength(1);
  await expect(page.getByRole('button', { name: /打印/ })).toHaveCount(0);
});

test('B4 export controls and paper schematic remain reachable in both themes and a narrow window', async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    Object.assign(window, { chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (message === 'ready') listeners.forEach(listener => listener({ data: {
          type: 'open-document', name: 'observation.md', filePath: 'D:\\observation.md',
          content: '# Observation\n\nA real paragraph that must stay outside the schematic.', fileVersion: 'v1', encoding: 'utf-8',
        } } as MessageEvent));
      },
    } } });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Observation');
  await clickAction(page, '导出');
  const dialog = page.locator('.export-dialog');
  await expect(page.locator('[popover="auto"]:popover-open')).toHaveCount(0);
  await expect(page.locator('.action-menu-popup').filter({ visible: true })).toHaveCount(0);
  await expect(dialog.getByLabel('导出格式', { exact: true })).toHaveValue('pdf');
  await expect(dialog.getByRole('button', { name: '分页预览', exact: true })).toBeEnabled();
  await expect(dialog.getByLabel('纸张示意，非实际分页')).not.toContainText('A real paragraph');
  await fs.mkdir('work/b4-dialogs', { recursive: true });
  await page.screenshot({ path: 'work/b4-dialogs/export-light.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '文件', exact: true })).toBeFocused();
  await page.keyboard.press('d');
  await clickAction(page, '导出');
  await expect(page.locator('[popover="auto"]:popover-open')).toHaveCount(0);
  await expect(page.locator('.action-menu-popup').filter({ visible: true })).toHaveCount(0);
  await page.screenshot({ path: 'work/b4-dialogs/export-dark.png' });
  await page.setViewportSize({ width: 480, height: 360 });
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(360);
  await dialog.getByText('导出范围').scrollIntoViewIfNeeded();
  await expect(dialog.getByText('导出范围')).toBeVisible();
  await page.screenshot({ path: 'work/b4-dialogs/export-narrow.png' });
  await expect(dialog.getByRole('button', { name: '导出 PDF', exact: true })).toBeVisible();
});

test('missing export image reports failure and excerpts preserve quote and note text', async ({
  page,
}) => {
  await page.route('**/missing-export.png', (route) => route.abort());
  await page.goto('/');
  await page
    .locator('input[type=file][accept=".md,.markdown,.txt"]')
    .setInputFiles({
      name: 'missing.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '# Missing\n\n![Absent](http://127.0.0.1:5178/missing-export.png)',
      ),
    });
  await clickAction(page, '导出');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await expect(page.locator('.export-dialog output')).toContainText(
    '图片无法嵌入',
  );
  const doc = {
    id: 'doc',
    name: 'note.md',
    content: '# Notes',
    origin: '本地导入' as const,
    addedAt: 1,
  };
  const text = exportExcerpts(
    doc,
    [
      {
        id: 'annotation',
        documentId: 'doc',
        anchor: createTextAnchor('第一段\n第二段', 0, 7),
        color: 'yellow',
        note: '我的笔记',
        createdAt: 1,
      },
    ],
    [
      {
        id: 'mark',
        documentId: 'doc',
        heading: '书签位置',
        scrollTop: 0,
        percent: 12,
        note: '书签备注',
        createdAt: 1,
      },
    ],
    (key) => key,
  );
  expect(text).toContain('> 第一段\n> 第二段');
  expect(text).toContain('我的笔记');
  expect(text).toContain('书签备注');
});

test('native export captures newly opened target paths after content preparation', async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const calls: { operation: string; occupiedPaths?: string[] }[] = [];
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    Object.assign(window, {
      __exportCalls: calls,
      __exportEmit: emit,
      chrome: { webview: {
        addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
        postMessage: (message: string) => {
          if (message === 'ready') {
            emit({ type: 'open-document', name: 'first.md', filePath: 'D:\\first.md', content: '# First\n\n![Slow](https://example.test/slow.svg)', fileVersion: 'v1', encoding: 'utf-8' });
            return;
          }
          if (!message.startsWith('file:')) return;
          const request = JSON.parse(message.slice(5));
          calls.push(request);
          if (request.operation.startsWith('export-'))
            queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', filePath: 'D:\\copy.html' }, error: null }));
        },
      } },
    });
  });
  let releaseImage!: () => void;
  let holdImage = false;
  const imageGate = new Promise<void>(resolve => { releaseImage = resolve; });
  await page.route('https://example.test/slow.svg', async route => {
    if (holdImage) await imageGate;
    await route.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4" />' });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('First');
  holdImage = true;
  await clickAction(page, '导出');
  await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await expect(page.locator('.export-dialog output')).toContainText('正在准备');
  await page.evaluate(() => {
    (window as unknown as { __exportEmit: (data: unknown) => void }).__exportEmit({
      type: 'open-document', name: 'second.md', filePath: 'D:\\second.md', content: '# Second', fileVersion: 'v2', encoding: 'utf-8',
    });
  });
  await expect(page.locator('article h1')).toHaveText('Second');
  releaseImage();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __exportCalls: { operation: string; occupiedPaths?: string[] }[] }).__exportCalls.find(call => call.operation === 'export-html')?.occupiedPaths,
  )).toEqual(['D:\\first.md', 'D:\\second.md']);
});
