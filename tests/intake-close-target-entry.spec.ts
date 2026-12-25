import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

type CloseBridge = { messages: string[]; emit: (data: unknown) => void };
const emitClose = (page: Page) => page.evaluate(() => (window as unknown as { closeTargetBridge: CloseBridge }).closeTargetBridge.emit({ type: 'close-request' }));
const approvals = (page: Page) => page.evaluate(() => (window as unknown as { closeTargetBridge: CloseBridge }).closeTargetBridge.messages.filter(message => message === 'close-approved'));

for (const known of [true, false]) test(`production close error fixes the ${known ? 'known' : 'unknown'} intake target before cancellation and keeps retry/cancel available`, async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const bridge: CloseBridge = { messages: [], emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)) };
    let source: NativeSourceMock | undefined;
    Object.assign(window, { closeTargetBridge: bridge, chrome: { webview: { addEventListener: (_name: string, fn: (event: MessageEvent) => void) => listeners.add(fn), removeEventListener: (_name: string, fn: (event: MessageEvent) => void) => listeners.delete(fn), postMessage: (message: string) => {
      bridge.messages.push(message);
      source ??= window.createNativeSourceMock({ emit: bridge.emit, resolveDocument: () => null });
      source.handle(message);
    } } } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
      { id: 'task-target', name: '固定任务资料.md', content: '# 任务原稿', origin: '本地导入', addedAt: 1 },
      { id: 'other', name: '当前另一资料.md', content: '# 另一原稿', draft: '# 独立人工稿', origin: '本地导入', addedAt: 2 },
    ], activeId: 'other' }));
  });
  // Inject a failure at the public intake-controller boundary. The production
  // page, close hook, recovery actions and IndexedDB remain real; OCR is not rerun.
  await page.route('**/lib/document-intake.ts', async route => {
    const response = await route.fetch(), body = await response.text();
    await route.fulfill({ response, body: body + `\nconst actualCreateIntake = createDocumentIntakeController;
createDocumentIntakeController = (...args) => {
  const actual = actualCreateIntake(...args), idle = actual.getSnapshot();
  let state = { ...idle, activity: 'recognizing', documentId: ${known ? "'task-target'" : 'null'} }, failed = false;
  return { ...actual, getSnapshot: () => state, cancel: async () => {
    state = { ...idle, documentId: 'other' };
    if (!failed) { failed = true; throw new Error('recognition-checkpoint-save-failed'); }
    return actual.cancel();
  } };
};\n` });
  });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await emitClose(page);
  const error = page.locator('.editor-error[role="alert"]');
  await expect(error).toContainText(known ? '固定任务资料.md' : '未能确认资料身份');
  await expect(error).not.toContainText('task-target');
  await expect(error).not.toContainText('当前另一资料.md');
  await expect(error).toContainText('重试关闭');
  expect(await approvals(page)).toEqual([]);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'other')!.draft).toBe('# 独立人工稿');
  await emitClose(page); await expect(page.locator('.unsaved-dialog')).toBeVisible();
  await page.getByRole('button', { name: '回到编辑', exact: true }).click();
  await expect(page.locator('.unsaved-dialog')).not.toBeVisible(); expect(await approvals(page)).toEqual([]);
  await emitClose(page); await page.getByRole('button', { name: '保留本机稿并关闭', exact: true }).click();
  await expect.poll(() => approvals(page)).toEqual(['close-approved']);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'other')!.draft).toBe('# 独立人工稿');
});
