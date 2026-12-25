import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import type { NativeDocument } from '../lib/native-file-contract';
import { clickAction } from './support/actions';

type Engine = 'visual' | 'source';
const content = '# Insert recovery\r\n\r\nSelected words remain safe.\r\n';
const dialog = (page: Page) => page.locator('.editor-insert-dialog');
const editor = (page: Page, engine: Engine) => page.locator(engine === 'visual' ? '.ProseMirror' : '.cm-content');

async function open(page: Page, engine: Engine, value = content) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles({ name: 'insert-recovery.md', mimeType: 'text/markdown', buffer: Buffer.from(value) });
  await clickAction(page, '全文编辑');
  if (engine === 'source') await clickAction(page, '源码编辑');
  await expect(editor(page, engine)).toBeVisible();
}
async function insert(page: Page, label: string) {
  await page.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  expect(await dialog(page).evaluate(element => element.matches(':modal'))).toBe(true);
}
async function draft(page: Page) { return (await readLibrary(page)).imported[0].draft; }

for (const engine of ['visual', 'source'] as const) {
  test(`${engine} insert link keeps focus, cancelled selection, invalid input and one undo`, async ({ page }) => {
    await open(page, engine);
    const input = editor(page, engine);
    await input.click(); await input.press('Control+End');
    if (engine === 'source') await input.press('ArrowUp');
    await input.press('Home');
    for (let index = 0; index < 'Selected'.length; index++) await input.press('Shift+ArrowRight');
    await insert(page, '插入链接');
    const frame = dialog(page);
    await expect(page.getByRole('dialog', { name: '插入链接', exact: true })).toBeVisible();
    await expect(frame.getByRole('textbox', { name: engine === 'visual' ? '地址' : '显示文字', exact: true })).toBeFocused();
    await expect(frame.getByRole('textbox', { name: '显示文字', exact: true })).toHaveValue('Selected');
    await frame.getByRole('textbox', { name: '地址', exact: true }).fill('javascript:bad');
    await frame.getByRole('button', { name: '应用修改', exact: true }).click();
    await expect(frame.getByRole('alert')).toContainText('请输入有效');
    expect(await draft(page)).toBeUndefined();
    await page.keyboard.press('Escape');
    await expect(frame).toHaveCount(0); await expect(input).toBeFocused();

    await insert(page, '插入链接');
    await expect(frame.getByRole('textbox', { name: '显示文字', exact: true })).toHaveValue('Selected');
    await frame.getByRole('textbox', { name: '显示文字', exact: true }).fill('Selected');
    await frame.getByRole('textbox', { name: '地址', exact: true }).fill('https://example.com/notes');
    await frame.getByRole('button', { name: '应用修改', exact: true }).click();
    await expect(frame).toHaveCount(0); await expect(input).toBeFocused();
    await expect.poll(() => draft(page)).toContain('https://example.com/notes');
    await input.press('Control+z');
    await expect.poll(() => draft(page)).toBeUndefined();
    await input.press('Control+y');
    await expect.poll(() => draft(page)).toContain('https://example.com/notes');
  });

  test(`${engine} code task keeps title, initial focus and accessible narrow footer with one undo`, async ({ page }) => {
    await open(page, engine);
    const input = editor(page, engine);
    await input.click(); await input.press('Control+End');
    await insert(page, '插入代码块');
    const frame = dialog(page);
    await expect(page.getByRole('dialog', { name: '插入代码块', exact: true })).toBeVisible();
    await expect(frame.getByRole('textbox', { name: '代码内容', exact: true })).toBeFocused();
    await frame.getByRole('textbox', { name: '代码语言', exact: true }).fill('text');
    await frame.getByRole('textbox', { name: '代码内容', exact: true }).fill('one\ntwo');
    await page.setViewportSize({ width: 480, height: 360 });
    const box = (await frame.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(480);
    expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(360);
    await expect(frame.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
    await expect(frame.getByRole('button', { name: '应用修改', exact: true })).toBeInViewport();
    await frame.getByRole('button', { name: '应用修改', exact: true }).click();
    await expect.poll(() => draft(page)).toContain('```text');
    await input.press('Control+z'); await expect.poll(() => draft(page)).toBeUndefined();
  });
}

for (const engine of ['visual','source'] as const) {
  test('08-05 '+engine+' · 在已有围栏内改代码语言与内容，原样撤销，外链图预览没有请求',async({page})=>{
    const original='# 代码\r\n\r\n```js\r\nconsole.log(42)\r\n```\r\n\r\n后段正文。';
    await open(page,engine,original);
    const field=editor(page,engine);
    await field.locator(engine==='visual'?'pre>code':'.cm-line').filter({hasText:'console.log'}).click({position:{x:16,y:8}});
    await insert(page,'插入代码块');
    const form=dialog(page);
    await expect(form).toHaveAccessibleName('编辑代码块');
    await expect(form.getByLabel('代码语言')).toHaveValue('js');
    await expect(form.getByLabel('代码内容')).toHaveValue('console.log(42)');
    await form.getByLabel('代码语言').fill('py`');
    await form.getByRole('button',{name:'应用修改'}).click();
    await expect(form.getByRole('alert')).toBeVisible();
    await form.getByLabel('代码语言').fill('python');
    await form.getByLabel('代码内容').fill('print(135)');
    await form.getByRole('button',{name:'应用修改'}).click();
    await expect.poll(()=>draft(page)).toBe(original.replace('js','python').replace('console.log(42)','print(135)'));
    await field.press('Control+z');
    await expect.poll(()=>draft(page)).toBeUndefined();
    let requests=0;
    await page.route('https://example.invalid/**',route=>{requests++;return route.abort();});
    await field.press('Control+End');
    await insert(page,'插入图片');
    await form.getByLabel('地址',{exact:true}).fill('https://example.invalid/picture.png');
    await expect(form.getByText('外链图片未读取')).toBeVisible();
    await expect(form.locator('.insert-image-preview img')).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(requests).toBe(0);
    expect(await draft(page)).toBeUndefined();
  });
}

test('08-04 · 源码链接只改当前地址，保留题注与同名链接',async({page})=>{
  const original='# 字典\n\n[字段](<book one.md> "旧版") 与 [字段](<book one.md> "旧版")';
  await open(page,'source',original);
  const field=editor(page,'source');
  await field.press('Control+End');
  for(let i=0;i<9;i++)await field.press('ArrowLeft');
  await insert(page,'插入链接');
  const form=dialog(page);
  await expect(form).toHaveAccessibleName('编辑链接');
  await expect(form.getByLabel('显示文字')).toHaveValue('字段');
  await expect(form.getByLabel('地址')).toHaveValue('book one.md');
  await form.getByLabel('地址').fill('book two.md');
  await form.getByRole('button',{name:'应用修改'}).click();
  await expect.poll(()=>draft(page)).toBe(original.replace(/one(?=\.md> "旧版"\)$)/,'two'));
  await field.press('Control+z');
  await expect.poll(()=>draft(page)).toBeUndefined();
});

test('special content task keeps original content on close and undo restores its exact Markdown', async ({ page }) => {
  const value = '# Special\r\n\r\n$$x^2$$\r\n\r\nUntouched tail.\r\n';
  await open(page, 'visual', value);
  const modify = page.getByRole('button', { name: '修改此内容', exact: true });
  await page.locator('.preserved-markdown').hover();
  await modify.click();
  const frame = dialog(page);
  await expect(page.getByRole('dialog', { name: '修改此内容', exact: true })).toBeVisible();
  await expect(frame.getByRole('textbox', { name: '此内容的 Markdown', exact: true })).toBeFocused();
  await frame.getByRole('textbox', { name: '此内容的 Markdown', exact: true }).fill('$$cancelled$$');
  await frame.getByRole('button', { name: '关闭', exact: true }).click();
  expect(await draft(page)).toBeUndefined();
  await page.locator('.preserved-markdown').hover();
  await modify.click();
  await frame.getByRole('textbox', { name: '此内容的 Markdown', exact: true }).fill('$$y^2$$\r\n');
  await frame.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect.poll(() => draft(page)).toContain('$$y^2$$');
  await editor(page, 'visual').press('Control+z'); await expect.poll(() => draft(page)).toBeUndefined();
  expect((await readLibrary(page)).imported[0].content).toBe(value);
});

test('source multiline selection remains intact after cancelling the shared insertion task', async ({ page }) => {
  await open(page, 'source');
  const input = editor(page, 'source');
  await input.click(); await input.press('Control+a');
  await insert(page, '插入链接');
  const frame = dialog(page);
  await expect(frame.getByRole('textbox', { name: '显示文字', exact: true })).toHaveValue(content.replace(/\r\n/g, '\n'));
  await frame.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(input).toBeFocused(); expect(await draft(page)).toBeUndefined();
  await insert(page, '插入链接');
  await expect(frame.getByRole('textbox', { name: '显示文字', exact: true })).toHaveValue(content.replace(/\r\n/g, '\n'));
  await frame.getByRole('button', { name: '取消', exact: true }).click();
  expect((await readLibrary(page)).imported[0].content).toBe(content);
});

for (const engine of ['visual', 'source'] as const) {
  test(`${engine} local image preview waits safely without replacing the draft`, async ({ page }) => {
    await installNativeSourceMock(page);
    await page.addInitScript(() => {
      const listeners = new Set<(event: MessageEvent) => void>();
      const emit = (data: unknown) => listeners.forEach(fn => fn({ data } as MessageEvent));
      let mock: NativeSourceMock;
      const sources = () => mock ??= window.createNativeSourceMock({ emit, resolveDocument: () => null });
      const state = { pending: null as Record<string, string> | null, emit: (data: NativeDocument & { type: string }) => emit(data.type === 'open-document' ? sources().openDocument(data) : data) };
      Object.assign(window, { insertNative: state, chrome: { webview: {
        addEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: (event: MessageEvent) => void) => listeners.delete(fn),
        postMessage: (message: string) => {
          if (sources().handle(message) || !message.startsWith('file:')) return;
          const request = JSON.parse(message.slice(5));
          if (request.operation === 'insert-image') state.pending = request;
          if (request.operation === 'stat') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'v1' }, error: null }));
        },
      } } });
    });
    await page.goto('/');
    await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
    await page.evaluate(value => (window as unknown as { insertNative: { emit: (data: unknown) => void } }).insertNative.emit({ type: 'open-document', name: 'insert-image.md', content: value, filePath: 'D:\\insert-image.md', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'crlf', fileKind: 'markdown' }), content);
    await clickAction(page, '全文编辑');
    if (engine === 'source') await clickAction(page, '源码编辑');
    await insert(page, '插入图片');
    const frame = dialog(page);
    await frame.getByRole('textbox', { name: '替代文字', exact: true }).fill('Moon');
    await frame.getByRole('button', { name: '选择本地图片', exact: true }).click();
    await expect(frame.getByRole('button', { name: '应用修改', exact: true })).toBeDisabled();
    expect(await draft(page)).toBeUndefined();
    if (engine === 'source') {
      // Source tasks already allow cancellation while their generation token
      // makes late native completion harmless. Preserve that existing behavior.
      await frame.getByRole('button', { name: '取消', exact: true }).click();
      await expect(frame).toHaveCount(0);
    } else {
      await page.keyboard.press('Escape'); await expect(frame).toBeVisible();
    }
    await page.evaluate(() => {
      const state = (window as unknown as { insertNative: { pending: Record<string, string>; emit: (data: unknown) => void } }).insertNative;
      state.emit({ type: 'file-result', requestId: state.pending.requestId, ok: true, result: { relativePath: 'assets/moon.png', filePath: 'D:\\assets\\moon.png' }, error: null });
    });
    if (engine === 'source') {
      await insert(page, '插入图片');
      await expect(frame.getByRole('textbox', { name: '地址', exact: true })).toHaveValue('');
      await frame.getByRole('button', { name: '关闭', exact: true }).click();
      expect(await draft(page)).toBeUndefined();
    } else {
      await expect(frame.getByRole('textbox', { name: '地址', exact: true })).toHaveValue('assets/moon.png');
      expect(await draft(page)).toBeUndefined();
      await frame.getByRole('button', { name: '应用修改', exact: true }).click();
      await expect.poll(() => draft(page)).toContain('![Moon](assets/moon.png)');
      await editor(page, engine).press('Control+z'); await expect.poll(() => draft(page)).toBeUndefined();
    }
  });
}
