import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import { test, expect, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

type CloseBridge = { messages: string[]; request?: { requestId: string }; emit: (data: unknown) => void };
const bridgeState = (page: Page) => page.evaluate(() => (window as unknown as { closeBridge: CloseBridge }).closeBridge.messages);
async function setup(page: Page) {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    let sources: NativeSourceMock | undefined;
    const state: CloseBridge = { messages: [], emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)) };
    Object.assign(window, { closeBridge: state, chrome: { webview: {
      addEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.delete(fn),
      postMessage: (message: string) => {
        state.messages.push(message);
        sources ??= window.createNativeSourceMock({ emit: state.emit, resolveDocument: () => null });
        if (sources.handle(message)) return;
        if (message.startsWith('file:')) { const request = JSON.parse(message.slice(5)); if (request.operation === 'export-markdown') state.request = request; }
      },
    } } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{ id: 'human', name: 'human.md', content: '# Human\n\nKeep my text.', origin: '本地导入', addedAt: 1 }], activeId: 'human' }));
  });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { closeBridge: CloseBridge }).closeBridge.request)).toBe(true);
}
const emit = (page: Page, type: string) => page.evaluate(type => (window as unknown as { closeBridge: CloseBridge }).closeBridge.emit({ type }), type);
async function finish(page: Page, failure = false) {
  await page.evaluate(failure => { const state = (window as unknown as { closeBridge: CloseBridge }).closeBridge;
    state.emit({ type: 'file-result', requestId: state.request!.requestId, ok: !failure,
      ...(failure ? { error: { code: 'export-conflict', outputOutcome: 'unknown', outputPath: 'D:/target.md', recoveryPath: 'D:/retained.md' } } : { result: { content: '', filePath: 'D:/target.md' } }) });
  }, failure);
}

test('formal export close waits for the observed write result, persists its source, and native rejection permits one later close', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); await setup(page);
  const before = (await readLibrary(page)).imported;
  await emit(page, 'close-request'); await emit(page, 'close-request');
  expect((await bridgeState(page)).filter(message => message === 'close-approved')).toEqual([]);
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await finish(page);
  await expect.poll(async () => (await bridgeState(page)).filter(message => message === 'close-approved').length).toBe(1);
  expect((await readLibrary(page)).imported).toEqual(before);
  await emit(page, 'native-close-blocked');
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(page.locator('.editor-error')).toContainText('导出任务仍未确认，窗口已保留。请处理系统输出窗口后再次关闭。');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.editor-error')).toBeVisible();
  await emit(page, 'close-request');
  await expect.poll(async () => (await bridgeState(page)).filter(message => message === 'close-approved').length).toBe(2);
  await emit(page, 'close-request'); expect((await bridgeState(page)).filter(message => message === 'close-approved')).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('formal export failure during close retains both paths and allows a new explicit close without rewriting', async ({ page }) => {
  await setup(page); await emit(page, 'close-request'); await finish(page, true);
  await expect(page.locator('main')).not.toHaveAttribute('inert', '');
  await expect(page.locator('.export-dialog output')).toContainText('无法确认');
  await expect(page.locator('.export-destination')).toHaveCount(2);
  expect((await bridgeState(page)).filter(message => message === 'close-approved')).toHaveLength(0);
  await expect(page.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await page.getByRole('button',{name:'已核对目标与副本，允许再次导出'}).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await emit(page, 'close-request');
  await expect.poll(async () => (await bridgeState(page)).filter(message => message === 'close-approved').length).toBe(1);
  const messages = await bridgeState(page);
  expect(messages.filter(message => message.startsWith('file:') && JSON.parse(message.slice(5)).operation === 'export-markdown')).toHaveLength(1);
  expect((await readLibrary(page)).imported[0].content).toBe('# Human\n\nKeep my text.');
});
