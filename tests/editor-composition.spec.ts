import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock, type MockSourceSaveRequest } from './support/native-source-mock';

type PendingWrite = MockSourceSaveRequest & { requestId: string; content: string };
type ImeBridge = { writes: PendingWrite[]; messages: string[]; emit: (data: unknown) => void };

const original = '# IME table\n\n| Name | Value |\n| --- | --- |\n| Alpha | Beta |\n';

async function openTable(page: Page, activate = true) {
  await installNativeSourceMock(page);
  await page.addInitScript(content => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [{ id: 'ime-table', name: 'ime-table.md', content, origin: '本地导入', addedAt: 1,
        filePath: 'D:\\ime-table.md', assetRoot: 'D:\\', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }],
      activeId: 'ime-table', settings: { followSystemTheme: false },
    }));
    const listeners = new Set<(event: MessageEvent) => void>();
    let sources: NativeSourceMock | undefined;
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    Object.assign(window, { imeNative: {
      writes: [] as PendingWrite[], messages: [] as string[],
      emit,
    }, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage(message: string) {
        (window as unknown as { imeNative: ImeBridge }).imeNative.messages.push(message);
        sources ??= window.createNativeSourceMock({ emit, resolveDocument: () => null });
        if (sources.handle(message)) return;
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        if (request.operation === 'save' || request.operation === 'save-as')
          (window as unknown as { imeNative: { writes: unknown[] } }).imeNative.writes.push(request);
      },
    } } });
  }, original);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  const editor = page.locator('.ProseMirror');
  if (!activate) return editor;
  await page.locator('.reader-scroll:visible .markdown-body td').first().click();
  await expect(editor).toBeVisible();
  await editor.locator('td').first().locator('p').click();
  await page.keyboard.press('End');
  return editor;
}

async function finishSave(page: Page, code?: string) {
  await page.evaluate(code => {
    const state = (window as unknown as { imeNative: ImeBridge }).imeNative;
    const request = state.writes.at(-1)!;
    state.emit({ type: 'file-result', requestId: request.requestId, ok: !code,
      error: code ? { code, message: '', recoveryPath: null } : null,
      result: code ? null : window.__nativeSourceMock!.savedDocument(request, {
        name: 'ime-table.md', filePath: 'D:\\ime-table.md', assetRoot: 'D:\\', content: request.content,
        fileVersion: 'v2', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown',
      }),
    });
  }, code);
}

async function session(page: Page, operation: 'busy'): Promise<string | null>;
async function session(page: Page, operation: 'value' | 'settle'): Promise<string>;
async function session(page: Page, operation: 'value' | 'busy' | 'settle') {
  return page.evaluate(async operation => {
    const url = performance.getEntriesByType('resource').map(entry => entry.name)
      .find(name => name.includes('/lib/editor-session.ts'));
    if (!url) throw new Error('Editor session module unavailable');
    const api = await import(url);
    if (operation === 'value') return api.editorValue('ime-table') as string;
    if (operation === 'busy') return api.editorBusy('ime-table') as string | null;
    return (await api.settleActiveEditorInput())?.snapshot.value as string;
  }, operation);
}

async function hasBodyInput(page: Page) {
  return page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map(entry => entry.name).find(name => name.includes('/lib/editor-session.ts'))!;
    return (await import(url)).hasBodyInput() as boolean;
  });
}

async function dropCompositionEnd(page: Page) {
  await page.locator('.ProseMirror').evaluate(element => {
    element.addEventListener('compositionend', event => event.stopImmediatePropagation(), { capture: true, once: true });
  });
}

test('saving separates adjacent visual input without clearing earlier undo', async ({ page }) => {
  const cell = (await openTable(page)).locator('td').first();
  await page.keyboard.type('1');
  await page.keyboard.press('Control+s');
  const saved = original.replace('| Alpha |', '| Alpha1 |');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes[0]?.content)).toBe(saved);
  await finishSave(page);
  await expect.poll(async () => (await readLibrary(page)).imported[0].content).toBe(saved);
  await page.keyboard.type('2');
  await expect(cell).toHaveText('Alpha12');
  await page.keyboard.press('Control+z');
  await expect(cell).toHaveText('Alpha1');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await page.keyboard.press('Control+z');
  await expect(cell).toHaveText('Alpha');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(original);
  expect((await readLibrary(page)).imported[0].content).toBe(saved);
});

test('table preedit remains live while the committed snapshot and persisted draft wait for confirmation', async ({ page }) => {
  const editor = await openTable(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await expect(editor.locator('td').first()).toHaveText('Alphazhongwen');
  expect(await session(page, 'busy')).toBe('composition');
  expect(await session(page, 'value')).toBe(original);
  const cached = await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map(entry => entry.name);
    const url = resources.find(name => name.includes('/lib/editor-session.ts'))!;
    const api = await import(url);
    const markdown = await import(new URL('./visual-markdown.ts', url).href);
    const entry = api.getEditorState('visual', 'ime-table');
    return { value: entry.value, serialized: markdown.serializeVisualMarkdown(entry.state.state.doc, entry.state.initial) };
  });
  expect(cached).toEqual({ value: original, serialized: original });
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await cdp.send('Input.insertText', { text: '中文' });
  await expect(editor.locator('td').first()).toHaveText('Alpha中文');
  const committed = original.replace('| Alpha |', '| Alpha中文 |');
  expect(await session(page, 'settle')).toBe(committed);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(committed);
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: { writes: { content: string }[] } }).imeNative.writes.map(write => write.content))).toEqual([committed]);
  await finishSave(page, 'cancelled');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
});

test('a final non-composing input settles the real table editor when its compositionend listener missed the event', async ({ page }) => {
  const editor = await openTable(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await dropCompositionEnd(page);
  await cdp.send('Input.insertText', { text: '中文' });
  await editor.evaluate(element => element.dispatchEvent(new InputEvent('input', {
    bubbles: true, data: '中文', inputType: 'insertText', isComposing: false,
  })));
  const committed = original.replace('| Alpha |', '| Alpha中文 |');
  expect(await session(page, 'settle')).toBe(committed);
  expect(await session(page, 'busy')).toBeNull();
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(committed);
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: { writes: { content: string }[] } }).imeNative.writes.map(write => write.content))).toEqual([committed]);
  await finishSave(page);
  await expect.poll(async () => (await readLibrary(page)).imported[0].content).toBe(committed);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.emit({ type: 'close-request' }));
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.messages.filter(message => message === 'close-approved').length)).toBe(1);
});

test('a non-composing Escape release settles cancelled table preedit without committing its pinyin', async ({ page }) => {
  const editor = await openTable(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await dropCompositionEnd(page);
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await editor.dispatchEvent('keyup', { key: 'Escape', code: 'Escape', isComposing: false });
  expect(await session(page, 'settle')).toBe(original);
  await expect(editor.locator('td').first()).toHaveText('Alpha');
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
});

test('an older composition completion cannot commit or unlock a newer input group', async ({ page }) => {
  const editor = await openTable(page);
  await editor.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'xin', selectionStart: 3, selectionEnd: 3 });
  await expect(editor.locator('td').first()).toHaveText('Alphaxin');
  expect(await session(page, 'busy')).toBe('composition');
  expect(await session(page, 'value')).toBe(original);
  await cdp.send('Input.insertText', { text: '新' });
  expect(await session(page, 'settle')).toBe(original.replace('| Alpha |', '| Alpha新 |'));
});

test('cold table input uses the same final input fact and saves committed text once after loading', async ({ page }) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => { held.push(() => route.continue()); });
  const editor = await openTable(page, false);
  await page.locator('.reader-scroll:visible .markdown-body td').first().click();
  const buffer = page.locator('.body-input-buffer');
  await expect(buffer).toBeFocused();
  await buffer.dispatchEvent('compositionstart');
  await buffer.evaluate(element => {
    (element as HTMLTextAreaElement).value = 'zhongwen';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'zhongwen', inputType: 'insertCompositionText', isComposing: true }));
  });
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await page.keyboard.press('Control+s');
  expect(await page.evaluate(() => (window as unknown as { imeNative: { writes: unknown[] } }).imeNative.writes.length)).toBe(0);
  await buffer.evaluate(element => {
    (element as HTMLTextAreaElement).value = '中文';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: '中文', inputType: 'insertText', isComposing: false }));
  });
  await Promise.all(held.map(release => release()));
  await expect(editor.locator('td').first()).toContainText('中文');
  const committed = await session(page, 'settle');
  expect(committed.split('中文')).toHaveLength(2);
  expect(committed).not.toContain('zhongwen');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: { writes: { content: string }[] } }).imeNative.writes.map(write => write.content))).toEqual([committed]);
  await finishSave(page, 'cancelled');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha');
});

for (const outcome of ['confirm', 'cancel', 'first Process key'] as const) test(`cold module becoming ready during browser preedit preserves input ownership through ${outcome}`, async ({ page }) => {
  const held: (() => Promise<void>)[] = [];
  let moduleUrl = '';
  await page.route('**/components/visual-editor.tsx*', route => { moduleUrl = route.request().url(); held.push(() => route.continue()); });
  const editor = await openTable(page, false);
  const cdp = await page.context().newCDPSession(page);
  if (outcome === 'first Process key') {
    await page.getByRole('textbox', { name: '正文', exact: true }).focus();
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Process', code: 'Unidentified', windowsVirtualKeyCode: 229 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Process', code: 'Unidentified', windowsVirtualKeyCode: 229 });
  } else await page.locator('.reader-scroll:visible .markdown-body td').first().click();
  const buffer = page.locator('.body-input-buffer');
  await expect(buffer).toBeFocused();
  await cdp.send('Input.imeSetComposition', { text: 'z', selectionStart: 1, selectionEnd: 1 });
  await expect(buffer).toHaveValue('z');
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await Promise.all(held.map(release => release()));
  // Wait for actual evaluation, not a sleep or a response that might still
  // leave prepare() pending. The browser composition is still on the buffer.
  await page.evaluate(async url => { await import(/* @vite-ignore */ url); }, moduleUrl);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await expect(buffer).toHaveValue('zhong');
  await expect(buffer).toBeFocused();
  await expect(editor).toHaveCount(0);
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  expect(await page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes.length)).toBe(0);
  if (outcome !== 'cancel') await cdp.send('Input.insertText', { text: '中文' });
  else { await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }); await page.keyboard.press('Escape'); }
  await expect(buffer).toHaveCount(0);
  if (outcome !== 'first Process key') await expect(editor.locator('td').first()).toHaveText(outcome !== 'cancel' ? 'Alpha中文' : 'Alpha');
  else await expect(editor).toContainText('中文');
  let expected = outcome === 'first Process key' ? await session(page, 'settle') : outcome !== 'cancel' ? original.replace('| Alpha |', '| Alpha中文 |') : original;
  expect(expected).not.toContain('zhong');
  expect(await session(page, 'settle')).toBe(expected);
  expect(await session(page, 'busy')).toBeNull();
  if (outcome === 'cancel') {
    await editor.locator('td').first().locator('p').click(); await page.keyboard.press('End'); await page.keyboard.type('!');
    expected = original.replace('| Alpha |', '| Alpha! |');
  }
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes.map(write => write.content))).toEqual([expected]);
  await finishSave(page, 'cancelled');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
});

test('a newer composing input cancels an older end callback even when its compositionstart was missed', async ({ page }) => {
  const editor = await openTable(page);
  await editor.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    element.querySelector('td p')!.textContent += 'xin';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'xin', inputType: 'insertCompositionText', isComposing: true }));
  });
  await expect(editor.locator('td').first()).toHaveText('Alphaxin');
  expect(await session(page, 'busy')).toBe('composition');
  expect(await session(page, 'value')).toBe(original);
  await editor.evaluate(element => {
    element.querySelector('td p')!.textContent = 'Alpha新';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: '新', inputType: 'insertText', isComposing: false }));
  });
  expect(await session(page, 'settle')).toBe(original.replace('| Alpha |', '| Alpha新 |'));
});

test('failed saving and cancelling close preserve committed table input and history before keeping the draft', async ({ page }) => {
  const editor = await openTable(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await cdp.send('Input.insertText', { text: '中文' });
  const committed = original.replace('| Alpha |', '| Alpha中文 |');
  expect(await session(page, 'settle')).toBe(committed);
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes.length)).toBe(1);
  await finishSave(page, 'access-denied');
  await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeEnabled();
  expect((await readLibrary(page)).imported[0]).toMatchObject({ content: original, draft: committed });
  await page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.emit({ type: 'close-request' }));
  await expect(page.getByRole('dialog', { name: '保存修改？', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha中文');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(editor.locator('td').first()).toHaveText('Alpha中文');
  await page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.emit({ type: 'close-request' }));
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.messages.filter(message => message === 'close-approved').length)).toBe(1);
  expect((await readLibrary(page)).imported[0]).toMatchObject({ content: original, draft: committed });
});

test('keyboard Tab reaches a light composable buffer before its first ordinary key without starting an editor', async ({ page }) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => { held.push(() => route.continue()); });
  const editor = await openTable(page, false), article = page.getByRole('textbox', { name: '正文', exact: true });
  await article.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  const buffer = page.locator('.body-input-buffer');
  await expect(buffer).toBeFocused({ timeout: 1500 });
  await expect(editor).toHaveCount(0);
  expect(await hasBodyInput(page)).toBe(false);
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await page.keyboard.type('FAST');
  await expect(buffer).toHaveValue('FAST');
  await expect.poll(() => held.length).toBeGreaterThan(0); await Promise.all(held.map(release => release()));
  await expect(editor).toContainText('FAST');
  const value = await session(page, 'settle');
  expect(value.split('FAST')).toHaveLength(2);
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes.map(write => write.content))).toEqual([value]);
  await finishSave(page, 'cancelled');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
});

test('idle keyboard focus keeps Tab order and clean save/close without starting an editor', async ({ page }) => {
  const editor = await openTable(page, false), article = page.getByRole('textbox', { name: '正文', exact: true });
  const buffer = page.locator('.body-input-buffer');
  await article.focus(); await expect(buffer).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(buffer).toHaveCount(0); await expect(article).not.toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(buffer).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(buffer).toHaveCount(0); await expect(article).not.toBeFocused();
  await page.keyboard.press('Tab'); await expect(buffer).toBeFocused();
  await page.keyboard.press('Control+s');
  await expect(buffer).toBeFocused();
  expect(await hasBodyInput(page)).toBe(false);
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.writes.map(write => write.content))).toEqual([original]);
  await finishSave(page);
  await expect.poll(async () => (await readLibrary(page)).imported[0].fileVersion).toBe('v2');
  await expect(page.getByRole('button', { name: '锁定文档', exact: true })).toBeEnabled();
  await page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.emit({ type: 'close-request' }));
  await expect.poll(() => page.evaluate(() => (window as unknown as { imeNative: ImeBridge }).imeNative.messages.filter(message => message === 'close-approved').length)).toBe(1);
  await expect(editor).toHaveCount(0);
  expect((await readLibrary(page)).imported[0]).toMatchObject({ content: original });
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  expect(await hasBodyInput(page)).toBe(false);
});

test('keyboard empty composition cancellation releases its input before the editor module finishes loading', async ({ page }) => {
  const held: (() => Promise<void>)[] = [];
  await page.route('**/components/visual-editor.tsx*', route => { held.push(() => route.continue()); });
  const editor = await openTable(page, false), article = page.getByRole('textbox', { name: '正文', exact: true });
  await article.focus();
  const buffer = page.locator('.body-input-buffer'); await expect(buffer).toBeFocused();
  const before = await buffer.elementHandle();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await expect(buffer).toHaveValue('zhong');
  expect(await buffer.evaluate((element, before) => element === before, before)).toBe(true);
  await expect.poll(() => held.length).toBeGreaterThan(0);
  expect(await hasBodyInput(page)).toBe(true); await expect(editor).toHaveCount(0);
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await page.keyboard.press('Escape');
  await expect(buffer).toHaveValue('');
  await expect.poll(() => hasBodyInput(page), { timeout: 1500 }).toBe(false);
  await expect(buffer).toBeFocused(); await expect(buffer).toHaveValue('');
  await expect(editor).toHaveCount(0); expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await Promise.all(held.map(release => release()));
  await expect(editor).toHaveCount(0);
  await page.keyboard.type('NEXT');
  await expect(editor).toContainText('NEXT');
  expect((await session(page, 'settle')).split('NEXT')).toHaveLength(2);
  expect(await hasBodyInput(page)).toBe(false);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
});

test('comparison keyboard focus arms each document without changing the other side', async ({ page }) => {
  await openTable(page, false);
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({ name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('# Other\n\nOther content.\n') });
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left] article'), right = page.locator('[data-side=right] article');
  await expect(left).toContainText('Other'); await expect(right).toContainText('IME table');
  const buffer = page.locator('.body-input-buffer');
  await left.focus(); await expect(buffer).toBeFocused();
  const firstId = await buffer.getAttribute('data-document-id');
  await right.focus(); await expect(buffer).toBeFocused();
  await expect(buffer).toHaveAttribute('data-document-id', 'ime-table');
  expect(firstId).not.toBe('ime-table'); expect(await hasBodyInput(page)).toBe(false);
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await page.keyboard.type('RIGHT');
  await expect(page.locator('[data-side=right] .ProseMirror')).toContainText('RIGHT');
  await expect(page.locator('[data-side=left] .ProseMirror')).toHaveCount(0);
  await expect(left).toContainText('Other content.');
  expect((await session(page, 'settle')).split('RIGHT')).toHaveLength(2);
  const state = await readLibrary(page);
  expect(state.imported.find(doc => doc.id === firstId)?.draft).toBeUndefined();
  expect(state.imported.find(doc => doc.id === 'ime-table')?.draft).toContain('RIGHT');
  await left.focus(); await expect(buffer).toBeFocused();
  await expect(buffer).toHaveAttribute('data-document-id', firstId!);
  await page.keyboard.type('LEFT');
  await expect(page.locator('[data-side=left] .ProseMirror')).toContainText('LEFT');
  await expect(page.locator('[data-side=right] .ProseMirror')).toHaveCount(0);
  await expect(right).toContainText('RIGHT');
  const after = await readLibrary(page);
  expect(after.imported.find(doc => doc.id === firstId)?.draft?.split('LEFT')).toHaveLength(2);
  expect(after.imported.find(doc => doc.id === 'ime-table')?.draft?.split('RIGHT')).toHaveLength(2);
});

test('reading child controls and pointer selection keep their own input behavior', async ({ page }) => {
  const editor = await openTable(page, false), article = page.getByRole('textbox', { name: '正文', exact: true });
  const button = article.getByRole('button', { name: '收起章节 · IME table', exact: true });
  await button.focus(); await page.keyboard.press('Space');
  await expect(article.getByRole('button', { name: '展开章节 · IME table', exact: true })).toBeFocused();
  await page.keyboard.press('Space');
  const bounds = await article.locator('td').first().evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const rect = range.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2); await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('lph');
  await expect(page.locator('.body-input-buffer')).toHaveCount(0); await expect(editor).toHaveCount(0);
  expect(await hasBodyInput(page)).toBe(false); expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await article.locator('td').last().click(); await expect(editor).toBeVisible();
  await editor.locator('td').last().locator('p').click(); await page.keyboard.press('End'); await page.keyboard.type('!');
  expect(await session(page, 'settle')).toBe(original.replace('| Beta |', '| Beta! |'));
});

for (const mode of ['source', 'visual'] as const) {
  test(mode + ' cancels a replacement without losing the selection, draft or undo chain', async ({ page }) => {
    const visual = await openTable(page, mode === 'visual');
    if (mode === 'source') {
      await page.getByRole('button', { name: '视图', exact: true }).first().click();
      await page.getByText('Markdown 源码', { exact: true }).first().click();
    }
    const editor = mode === 'visual' ? visual : page.locator('.cm-content:visible');
    await editor.click();
    await editor.press('Control+Home');
    await editor.press('End');
    await page.keyboard.insertText('!');
    const edited = original.replace('IME table', 'IME table!');
    await expect.poll(() => session(page, 'value')).toBe(edited);
    await editor.press('ArrowLeft');
    for (let i = 0; i < 5; i++) await editor.press('Shift+ArrowLeft');
    const selection = () => page.evaluate(() => {
      const s = getSelection();
      return [s?.toString(), !!s && s.anchorOffset > s.focusOffset];
    });
    await expect.poll(selection).toEqual(['table', true]);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'biao', selectionStart: 4, selectionEnd: 4 });
    await expect(editor).toContainText('IME biao!');
    expect(await session(page, 'busy')).toBe('composition');
    expect(await session(page, 'value')).toBe(edited);
    await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(edited);
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await expect.poll(() => session(page, 'busy')).toBeNull();
    expect(await session(page, 'value')).toBe(edited);
    await expect(editor).toBeFocused();
    await expect.poll(selection).toEqual(['table', true]);
    await cdp.send('Input.imeSetComposition', { text: 'biao', selectionStart: 4, selectionEnd: 4 });
    await cdp.send('Input.insertText', { text: '表格' });
    await expect.poll(() => session(page, 'value')).toBe(edited.replace('table', '表格'));
    await editor.press('Control+z');
    await expect.poll(() => session(page, 'value')).toBe(edited);
    await editor.press('Control+z');
    await expect.poll(() => session(page, 'value')).toBe(original);
    await editor.press('Control+y');
    await expect.poll(() => session(page, 'value')).toBe(edited);
    await editor.press('Control+y');
    await expect.poll(() => session(page, 'value')).toBe(edited.replace('table', '表格'));
  });
}
