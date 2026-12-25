import { test, expect } from '@playwright/test';
import { clickAction } from './support/actions';

test('export conflict feedback preserves target and recovery actions and requires review after an uncertain or committed outcome', async ({ page }) => {
  await page.addInitScript(() => {
    let cancelLatest: (() => void) | undefined;
    const OriginalController = window.AbortController;
    window.AbortController = class extends OriginalController {
      constructor() { super(); cancelLatest = () => this.abort(); }
    };
    const listeners = new Set<(event: MessageEvent) => void>();
    const calls: { operation: string; path?: string; content?: string }[] = [];
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    const state = { outcome: 'not-committed', calls };
    Object.assign(window, { __exportState: state, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (message === 'ready') {
          emit({ type: 'open-document', name: 'human.md', filePath: 'D:\\human.md', content: '# Human\n\nKeep my text.', fileVersion: 'source-version', encoding: 'utf-8' });
          return;
        }
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5)); calls.push(request);
        if (request.operation.startsWith('export-')) {
          const cancelExport = cancelLatest;
          queueMicrotask(() => {
            // Cancellation after dispatch cannot turn a known write outcome
            // into a "cancelled / unchanged" claim. The transport still waits.
            if (state.outcome === 'unknown') cancelExport?.();
            emit({ type: 'file-result', requestId: request.requestId, ok: false,
              error: { code: 'export-test-failure', outputOutcome: state.outcome,
                outputPath: 'D:\\target.md', recoveryPath: 'D:\\retained.tmp' } });
          });
        }
        if (request.operation === 'show-file') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { content: '' } }));
      },
    } } });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toContainText('Human');
  await clickAction(page, '导出');
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const action = page.getByRole('button', { name: '导出 Markdown', exact: true });
  const notice = page.locator('.export-dialog output');
  for (const outcome of ['not-committed', 'committed-with-recovery', 'committed-unverified', 'unknown']) {
    await page.evaluate(value => { (window as unknown as { __exportState: { outcome: string } }).__exportState.outcome = value; }, outcome);
    await action.click();
    await expect(notice).toContainText(outcome === 'not-committed' ? '本次未覆盖' : outcome === 'unknown' ? '无法确认' : '导出已写入');
    await expect(notice).not.toContainText('可重试；原文件未修改');
    await expect(page.locator('.export-destination')).toHaveCount(2);
    await page.getByRole('button', { name: '目标文件 · 打开所在文件夹', exact: true }).click();
    await page.getByRole('button', { name: '保留副本 · 打开所在文件夹', exact: true }).click();
    const reviewed = page.getByRole('button', { name: '已核对目标与副本，允许再次导出', exact: true });
    if (outcome === 'not-committed') await expect(reviewed).toHaveCount(0);
    else {
      await expect(action).toBeDisabled();
      await page.setViewportSize({ width: 480, height: 360 });
      await reviewed.scrollIntoViewIfNeeded();
      await expect(reviewed).toBeInViewport();
      await reviewed.click();
      await expect(action).toBeEnabled();
      await page.screenshot({ path: `output/2026-10-16-output-contract/${outcome}-narrow.png` });
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
  }
  const calls = await page.evaluate(() => (window as unknown as { __exportState: { calls: { operation: string; path?: string; content?: string }[] } }).__exportState.calls);
  expect(calls.filter(call => call.operation === 'export-markdown')).toHaveLength(4);
  expect(calls.filter(call => call.operation === 'export-markdown').every(call => call.content === '# Human\n\nKeep my text.')).toBe(true);
  expect(calls.filter(call => call.operation === 'show-file').map(call => call.path)).toEqual(Array.from({ length: 4 }, () => ['D:\\target.md', 'D:\\retained.tmp']).flat());
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('article h1')).toContainText('Human');
  await expect(page.locator('article')).toContainText('Keep my text.');
});
