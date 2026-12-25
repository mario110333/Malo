import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

test.use({ actionTimeout: 5000 });
const output = resolve('output/2026-11-13-image-quick-task');
type Fixture = { copied: string[]; calls: string[]; failSave: boolean; hold: boolean; cancelled: boolean; failCopy: boolean; messages: string[]; emit(data: unknown): void };
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error.message));
});
test.afterEach(async ({ page }, info) => {
  await info.attach('page-errors', { body: JSON.stringify(errors.get(page)), contentType: 'application/json' });
  expect(errors.get(page)).toEqual([]);
});

async function setup(page: Page, controlled = true) {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{ id: 'old', name: 'old.md', content: '# Old', draft: '# Old\nHuman draft sentinel', origin: '本地导入', addedAt: 1 }], activeId: 'old' }));
    const listeners = new Set<(event: MessageEvent) => void>();
    const fixture: Fixture = { copied: [], calls: [], failSave: false, hold: false, cancelled: false, failCopy: false, messages: [], emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)) };
    let sources: NativeSourceMock | undefined;
    Object.assign(window, { quickFixture: fixture, chrome: { webview: {
      addEventListener: (_name: string, fn: (event: MessageEvent) => void) => listeners.add(fn),
      removeEventListener: (_name: string, fn: (event: MessageEvent) => void) => listeners.delete(fn),
      postMessage: (message: string) => {
        fixture.messages.push(message); sources ??= window.createNativeSourceMock({ emit: data => fixture.emit(data), resolveDocument: () => null });
        sources.handle(message);
      },
    } } });
    // Browser API boundary only: never replace the user's system clipboard.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(text: string) {
      if (fixture.failCopy) throw new Error('copy-denied'); fixture.copied.push(text);
    } } });
    const transaction = Reflect.get(IDBDatabase.prototype, 'transaction') as IDBDatabase['transaction'];
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      const tx: IDBTransaction = Reflect.apply(transaction, this, args);
      const names = typeof args[0] === 'string' ? [args[0]] : Array.from(args[0]);
      if (fixture.failSave && args[1] === 'readwrite' && names.includes('resources') && names.includes('documents')) {
        fixture.failSave = false; queueMicrotask(() => tx.abort());
      }
      return tx;
    };
  });
  if (controlled) await page.route('**/lib/local-ocr-client.ts*', route => route.fulfill({ contentType: 'text/javascript', body: `
    import {LOCAL_OCR_ADAPTER_VERSION,LOCAL_OCR_MODEL_VERSION} from '/@fs/${resolve('lib/local-ocr-package.ts').replace(/\\/g, '/')}';
    export function createLocalOcrClient(options){return {language:options.language??'eng+chi_sim',adapterVersion:LOCAL_OCR_ADAPTER_VERSION,modelVersion:LOCAL_OCR_MODEL_VERSION,
      async prepare(){},async close(){},async recognize(blob,signal){
        window.quickFixture.calls.push(options.language??'eng+chi_sim');
        if(window.quickFixture.hold)await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{window.quickFixture.cancelled=true;reject(signal.reason);},{once:true}));
        signal.throwIfAborted();return {text:'MALO SAFE ORIGINAL 2026',version:'5.1.0-288-g2a9c1',blocks:[{paragraphs:[{lines:[{text:'MALO SAFE ORIGINAL 2026',bbox:{x0:10,y0:10,x1:200,y1:40},confidence:99}]}]}]};
      }};}
  ` }));
  await page.route('**/__quick_fixture__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Image fixture</title>' }));
  await page.goto('/__quick_fixture__');
  const png = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 260;
    const context = canvas.getContext('2d')!; context.fillStyle = 'white'; context.fillRect(0, 0, 1000, 260);
    context.fillStyle = 'black'; context.font = '48px Arial'; context.fillText('MALO SAFE ORIGINAL 2026', 30, 85); context.fillText('Offline recognition task.', 30, 165);
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '识别图片', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '识别图片', exact: true }); await expect(dialog).toBeVisible();
  await dialog.getByLabel('选择图片', { exact: true }).setInputFiles({ name: 'quick.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await expect(dialog.locator('.original-page-image img')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'OCR语言', exact: true }).selectOption('eng');
  await dialog.getByRole('button', { name: '检查本地组件', exact: true }).click();
  const section = page.getByRole('region', { name: '文档增强', exact: true });
  if (!await section.getByRole('switch', { name: '基础离线 OCR', exact: true }).isChecked())
    await section.getByRole('switch', { name: '基础离线 OCR', exact: true }).check();
  await section.getByRole('button', { name: '准备本地组件', exact: true }).click();
  await expect(section).toContainText('本地组件已校验，任务开始时按需加载。', { timeout: 60000 });
  await section.getByRole('button', { name: '返回图片识别', exact: true }).click();
  await expect(dialog).toBeVisible(); await expect(dialog.getByRole('combobox', { name: 'OCR语言', exact: true })).toHaveValue('eng');
  return { dialog, png };
}

async function recognize(page: Page) {
  const dialog = page.getByRole('dialog', { name: '识别图片', exact: true });
  await dialog.getByRole('button', { name: '开始识别', exact: true }).click();
  await expect(dialog.getByLabel('图片识别结果', { exact: true })).toHaveValue(/MALO SAFE ORIGINAL/, { timeout: 60000 });
  await expect(dialog.getByRole('button', { name: '继续整理', exact: true })).toBeEnabled();
}

async function originalBytes(page: Page) {
  return page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const request = indexedDB.open('moonreader-library'); request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('resources'), read = tx.objectStore('resources').getAll();
      tx.oncomplete = () => { db.close(); const original = read.result.find(resource => resource.role === 'original');
        if (!original) { reject(new Error('missing-original')); return; }
        original.bytes.arrayBuffer().then((buffer: ArrayBuffer) => resolve(Array.from(new Uint8Array(buffer))), reject);
      }; tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

test('controlled formal short task copies without importing, retains a failed durable handoff, retries and saves human edits across reopen', async ({ page }) => {
  const { dialog, png } = await setup(page); await recognize(page);
  await mkdir(output, { recursive: true }); await page.screenshot({ path: resolve(output, 'image-quick-wide.png') });
  await dialog.getByRole('button', { name: '检查本地组件', exact: true }).click();
  const settings = page.locator('.settings-window');
  await settings.getByRole('button', { name: '外观', exact: true }).click();
  await settings.getByRole('button', { name: '墨青', exact: true }).click();
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.setViewportSize({ width: 480, height: 360 }); await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'OCR语言', exact: true })).toHaveValue('eng');
  for (const button of await dialog.locator('.task-dialog-actions button').all()) {
    const box = await button.boundingBox(); expect(box).not.toBeNull(); expect(box!.y).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height).toBeLessThanOrEqual(360);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
  await page.screenshot({ path: resolve(output, 'image-quick-ink-480.png') });
  await dialog.getByLabel('图片识别结果', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(output, 'image-quick-ink-480-result.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator('.ProseMirror')).toHaveCount(0); expect((await readLibrary(page)).imported).toHaveLength(1);
  await expect(dialog.getByRole('button', { name: '读取剪贴板图片', exact: true })).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { quickFixture: Fixture }).quickFixture.failCopy = true; });
  await dialog.getByRole('button', { name: '复制结果', exact: true }).click();
  await expect(dialog).toContainText('复制未完成，可在结果框内选择文字复制。');
  await page.evaluate(() => { (window as unknown as { quickFixture: Fixture }).quickFixture.failCopy = false; });
  await dialog.getByRole('button', { name: '复制结果', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.copied)).toEqual(['MALO SAFE ORIGINAL 2026']);
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await page.evaluate(() => { (window as unknown as { quickFixture: Fixture }).quickFixture.failSave = true; });
  await dialog.getByRole('button', { name: '继续整理', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('未能保存到资料库');
  await expect(dialog.locator('.original-page-image img')).toBeVisible();
  await expect(dialog.getByLabel('图片识别结果', { exact: true })).toHaveValue('MALO SAFE ORIGINAL 2026');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await dialog.getByRole('button', { name: '继续整理', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(page.locator('.ProseMirror')).toContainText('MALO SAFE ORIGINAL');
  let library = await readLibrary(page); const doc = library.imported.find(doc => doc.name === 'quick.png')!;
  expect(doc.recognition?.accepted).toHaveLength(1); expect(doc.recognition?.options.language).toBe('eng');
  expect(doc.structured?.working).toBeNull(); expect(await originalBytes(page)).toEqual(png);
  expect(library.imported.find(doc => doc.id === 'old')?.draft).toBe('# Old\nHuman draft sentinel');
  await page.locator('.ProseMirror').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(' HUMAN EDIT');
  await page.getByRole('button', { name: '保存校订稿到资料库 · Ctrl+S', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(item => item.id === doc.id)?.structured?.working).toBeNull();
  await page.reload(); await expect(page.locator('.ProseMirror')).toContainText('HUMAN EDIT');
  expect(await originalBytes(page)).toEqual(png); library = await readLibrary(page);
  expect(library.imported).toHaveLength(2); expect(library.imported.find(item => item.id === doc.id)?.recognition?.task?.state).toBe('completed');
  await mkdir(output, { recursive: true }); await page.screenshot({ path: resolve(output, 'image-quick-saved-reopened.png') });
  const savedContent = library.imported.find(item => item.id === doc.id)!.structured!.saved!.content;
  const oldIdentity = doc.recognition!.spec.optionsVersion;
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '识别原件', exact: true }).click();
  const request = page.getByRole('dialog', { name: '识别原件', exact: true });
  await expect(request.getByRole('combobox', { name: 'OCR语言', exact: true })).toHaveValue('eng');
  await expect(request.getByRole('combobox', { name: 'OCR语言', exact: true })).toBeDisabled();
  await request.getByRole('combobox', { name: '任务方式', exact: true }).selectOption('new');
  await request.getByRole('combobox', { name: 'OCR语言', exact: true }).selectOption('chi_sim');
  await request.getByRole('combobox', { name: '识别前旋转', exact: true }).selectOption('90');
  await request.getByRole('button', { name: '开始新识别', exact: true }).click();
  // Reload deliberately resets the session-only prepared flag. The formal
  // task must retain its fixed request across the shared preparation screen.
  const preparation = page.getByRole('region', { name: '文档增强', exact: true });
  await preparation.getByRole('button', { name: '准备本地组件', exact: true }).click();
  await expect(preparation).toContainText('本地组件已校验，任务开始时按需加载。');
  await preparation.getByRole('button', { name: '返回原任务', exact: true }).click();
  await expect(request.getByRole('combobox', { name: 'OCR语言', exact: true })).toHaveValue('chi_sim');
  await expect(request.getByRole('combobox', { name: '识别前旋转', exact: true })).toHaveValue('90');
  await request.getByRole('button', { name: '开始新识别', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(item => item.id === doc.id)?.recognition?.spec.optionsVersion).not.toBe(oldIdentity);
  await expect.poll(async () => (await readLibrary(page)).imported.find(item => item.id === doc.id)?.recognition?.task?.state).toBe('completed');
  const updated = (await readLibrary(page)).imported.find(item => item.id === doc.id)!;
  expect(updated.recognition!.options).toMatchObject({ language: 'chi_sim', rotation: 90 });
  expect(updated.recognition!.spec.optionsVersion).not.toBe(oldIdentity);
  expect(updated.structured!.saved!.content).toEqual(savedContent); expect(updated.structured!.working).toBeNull();
  expect(await originalBytes(page)).toEqual(png);
});

test('controlled short-task region and rotation remain fixed; cancel on native close releases pending work without importing', async ({ page }) => {
  const { dialog } = await setup(page);
  await recognize(page);
  await dialog.getByRole('combobox', { name: '识别前旋转', exact: true }).selectOption('90');
  await dialog.getByLabel('只识别框选区域', { exact: true }).check();
  await dialog.getByLabel('左侧 %', { exact: true }).fill('10');
  await dialog.getByLabel('顶部 %', { exact: true }).fill('10');
  await dialog.getByLabel('宽度 %', { exact: true }).fill('80');
  await dialog.getByLabel('高度 %', { exact: true }).fill('80');
  await page.evaluate(() => { (window as unknown as { quickFixture: Fixture }).quickFixture.hold = true; });
  await dialog.getByRole('button', { name: '开始识别', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.calls)).toEqual(['eng', 'eng']);
  await page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.emit({ type: 'close-request' }));
  await expect.poll(() => page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.cancelled)).toBe(true);
  // The old Markdown draft still requires its ordinary close decision.
  await expect(page.getByRole('dialog', { name: '保存修改？', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.original-page-image img')).toBeVisible();
  await expect(dialog.getByLabel('图片识别结果', { exact: true })).toHaveValue('MALO SAFE ORIGINAL 2026');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  expect((await readLibrary(page)).imported[0].draft).toBe('# Old\nHuman draft sentinel');
  await expect(dialog.getByLabel('左侧 %', { exact: true })).toHaveValue('10');
  await expect(dialog.getByLabel('宽度 %', { exact: true })).toHaveValue('80');
  await page.evaluate(() => { (window as unknown as { quickFixture: Fixture }).quickFixture.failSave = true; });
  await page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.emit({ type: 'close-request' }));
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(page.locator('.editor-error')).toContainText('草稿保存失败，请勿关闭窗口。');
  expect(await page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.messages.filter(message => message === 'close-approved'))).toEqual([]);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toBeVisible(); await expect(dialog.locator('.original-page-image img')).toBeVisible();
  await expect(dialog.getByLabel('图片识别结果', { exact: true })).toHaveValue('MALO SAFE ORIGINAL 2026');
  await page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.emit({ type: 'close-request' }));
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { quickFixture: Fixture }).quickFixture.messages.filter(message => message === 'close-approved').length)).toBe(1);
  await expect(dialog).toHaveCount(0);
});

test('real offline image short task recognizes through the formal entry and durably reopens exact original bytes', async ({ page }) => {
  test.setTimeout(120000);
  const { dialog, png } = await setup(page, false); await recognize(page);
  expect((await readLibrary(page)).imported).toHaveLength(1); await expect.poll(() => page.workers().length).toBe(0);
  await dialog.getByRole('button', { name: '继续整理', exact: true }).click();
  await expect(dialog).toHaveCount(0); await expect(page.locator('.ProseMirror')).toContainText('MALO SAFE ORIGINAL');
  expect(await originalBytes(page)).toEqual(png); const before = await readLibrary(page);
  await page.reload(); await expect(page.locator('.ProseMirror')).toContainText('MALO SAFE ORIGINAL');
  const after = await readLibrary(page); expect(after.imported.map(doc => ({ id: doc.id, recognition: doc.recognition, structured: doc.structured }))).toEqual(before.imported.map(doc => ({ id: doc.id, recognition: doc.recognition, structured: doc.structured })));
  expect(await originalBytes(page)).toEqual(png); await expect.poll(() => page.workers().length).toBe(0);
});
