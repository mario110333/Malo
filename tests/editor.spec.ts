import { installNativeSourceMock, type MockSourceSaveRequest, type NativeSourceMock } from './support/native-source-mock';
import type { NativeDocument } from '../lib/native-file-contract';
import { clickAction } from './support/actions';
type EditorWindow = {
  __editor: {
    messages: string[];
    pending: Record<string, string> | null;
    emit: (data: unknown) => void;
  };
};
import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { applyTextChanges } from '../lib/editor-text';

async function setup(page: Page) {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const documents = new Map<string,NativeDocument>();
    const send = (data:unknown) => listeners.forEach(listener=>listener({data} as MessageEvent));
    let mock:NativeSourceMock;
    const source = () => mock ??= window.createNativeSourceMock({
      emit:send,resolveDocument:request=>documents.get(request.path??'')??null,
    });
    const state = {
      messages: [] as string[],
      pending: null as null | ({requestId:string;operation:string} & Omit<MockSourceSaveRequest,'operation'>),
      fail: '',
      emit: (data: unknown) => {
        const event=data as {type?:string; requestId?:string; ok?:boolean; result?:NativeDocument};
        if (event.type==='open-document') {
          const input=data as NativeDocument;
          const doc={...input,assetRoot:input.assetRoot??input.filePath.slice(0,input.filePath.lastIndexOf('\\')+1)};
          documents.set(doc.filePath,doc);
          send(source().openDocument(doc));return;
        }
        const request=state.pending;
        if (event.type==='file-result' && event.ok && event.result && request && request.requestId===event.requestId &&
            (request.operation==='save'||request.operation==='save-as')) {
          documents.set(event.result.filePath,event.result);
          send({...event,result:source().savedDocument({...request,operation:request.operation},event.result)});return;
        }
        send(data);
      },
    };
    Object.assign(window, {
      __editor: state,
      chrome: {
        webview: {
          addEventListener: (
            _name: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.add(listener),
          removeEventListener: (
            _name: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.delete(listener),
          postMessage: (message: string) => {
            state.messages.push(message);
            if (message.startsWith('source:') && source().handle(message)) return;
            if (message.startsWith('file:')) {
              const request = JSON.parse(message.slice(5));
              if(request.operation==='save-ack'){
                send({type:'file-result',requestId:request.requestId,ok:true,error:null,result:{content:'',acknowledged:true}});
                return;
              }
              // This write-dialog mock tracks foreground requests; background checks
              // have their own coverage in window-stability and desktop integration.
              if (!request.background && request.operation !== 'cancel-request') state.pending = request;
            }
          },
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
}
async function open(
  page: Page,
  content = '# Original\r\n\r\n中文',
  version = 'v1',
) {
  await page.evaluate(
    ({ content, version }) => {
      (window as unknown as EditorWindow).__editor.emit({
        type: 'open-document',
        name: 'notes.md',
        filePath: 'D:\\notes.md',
        assetRoot: 'D:\\',
        content,
        fileVersion: version,
        encoding: 'utf-8-bom',
        lineEnding: 'crlf',
        fileKind: 'markdown',
      });
    },
    { content, version },
  );
}
async function finish(page: Page, code?: string) {
  await page.evaluate((code) => {
    const state = (window as unknown as EditorWindow).__editor,
      request = state.pending!;
    const content = code ? '' : request.content;
    const remainder = content.replaceAll('\r\n', '');
    const crlf = content.includes('\r\n'), lf = remainder.includes('\n'), cr = remainder.includes('\r');
    const lineEnding = Number(crlf) + Number(lf) + Number(cr) > 1 ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : cr ? 'cr' : 'none';
    state.emit({
      type: 'file-result',
      requestId: request.requestId,
      ok: !code,
      error: code ? { code, message: '', recoveryPath: null } : null,
      result: code ? null : {
        name: 'notes.md',
        filePath: 'D:\\notes.md',
        assetRoot: 'D:\\',
        content: request.content,
        fileVersion: 'v2',
        encoding: request.encoding ?? 'utf-8',
        lineEnding,
        fileKind: 'markdown',
      },
    });
  }, code);
}

test('raw changes preserve untouched CRLF, CR, LF and non-BMP characters', () => {
  expect(
    applyTextChanges('a\r\nb\rc\nd😀', [{ from: 2, to: 3, text: 'B\nX' }]),
  ).toBe('a\r\nB\r\nX\rc\nd😀');
  expect(applyTextChanges('😀\r\nx', [{ from: 3, to: 4, text: '' }])).toBe(
    '😀\r\n',
  );
});

test('edit, preview, undo, save metadata and retain edits made during save', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  await clickAction(page, '源码预览');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.fill('# Changed\n\n中文');
  await expect(page.locator('.markdown-body h1')).toHaveText('Changed');
  await editor.press('Control+End');
  await editor.press('!');
  await editor.press('Control+z');
  await expect(editor).not.toContainText('!');
  await clickAction(page, '返回阅读');
  await clickAction(page, '源码预览');
  await expect(editor).toContainText('Changed');
  await clickAction(page, '保存');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('# Changed\r\n\r\n中文');
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.pending,
    ),
  ).toMatchObject({
    operation: 'save',
    encoding: 'utf-8-bom',
    expectedVersion: 'v1',
  });
  await editor.fill('# Newer');
  await finish(page);
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toHaveText(
    '# Newer',
  );
  await expect
    .poll(async () => (await readLibrary(page)).imported[0]?.draft)
    .toBe('# Newer');
  expect((await readLibrary(page)).imported[0].content).toBe(
    '# Changed\r\n\r\n中文',
  );
});

test('failed draft storage blocks native closure and removing a draft can be cancelled', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Keep me');
  await clickAction(page, '删除 notes.md');
  await page
    .locator('.library-remove-dialog')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toHaveText(
    '# Keep me',
  );
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- Called with the original object store.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'metadata') this.transaction.abort();
      return request;
    };
  });
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(
    page
      .locator('.unsaved-dialog')
      .getByRole('alert')
      .filter({ hasText: '草稿保存失败' }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.messages,
    ),
  ).not.toContain('close-approved');
});

test('editor fits a narrow desktop and retains source while switching modes', async ({
  page,
}) => {
  await setup(page);
  await open(
    page,
    '# 编辑体验\n\n这是一段 **Markdown**。\n\n- 中文输入\n- 分栏预览',
  );
  await page.setViewportSize({ width: 960, height: 640 });
  await clickAction(page, '源码编辑');
  await clickAction(page, '源码预览');
  await expect(
    page.getByRole('textbox', { name: 'Markdown 源码' }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: 'work/editor-narrow.png' });
});

test('draft survives reopen, conflict, cancelled save-as and reload', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Draft');
  await open(page, '# External', 'external');
  await page.keyboard.press('Control+s');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as EditorWindow).__editor.pending?.expectedVersion,
      ),
    )
    .toBe('v1');
  await finish(page, 'conflict');
  await expect(page.getByRole('alert')).toContainText('conflict');
  await clickAction(page, '另存为');
  await finish(page, 'cancelled');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0]?.draft)
    .toBe('# Draft');
  await page.reload();
  await expect(page.locator('.markdown-body h1')).toHaveText('Draft');
  expect((await readLibrary(page)).imported[0].fileVersion).toBe('v1');
});

test('new Markdown persists and native close waits for draft storage', async ({
  page,
}) => {
  await setup(page);
  await clickAction(page, '新建 Markdown');
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# New');
  await page.keyboard.press('Control+s');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('save-as');
  await finish(page, 'cancelled');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page
    .locator('.unsaved-dialog')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.messages,
    ),
  ).not.toContain('close-approved');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.messages,
      ),
    )
    .toContain('close-approved');
  expect((await readLibrary(page)).imported[0].draft).toBe('# New');
});

test('save-all closes only after native success and discard clears only the draft', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# Save before close');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page.getByRole('button', { name: '保存并关闭', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('# Save before close');
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.messages,
    ),
  ).not.toContain('close-approved');
  await finish(page);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.messages,
      ),
    )
    .toContain('close-approved');
  expect((await readLibrary(page)).imported[0]).toMatchObject({
    content: '# Save before close',
    draft: undefined,
  });
  await page.reload();
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# Discard this');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.messages,
      ),
    )
    .toContain('close-approved');
  expect((await readLibrary(page)).imported[0]).toMatchObject({
    content: '# Save before close',
    draft: undefined,
  });
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.pending,
    ),
  ).toBeNull();
});

test('cancelled save-as leaves the close dialog usable and draft intact', async ({
  page,
}, testInfo) => {
  await setup(page);
  await clickAction(page, '新建 Markdown');
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# Untitled draft');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  await page.getByRole('button', { name: '保存并关闭', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('save-as');
  await finish(page, 'cancelled');
  await expect(
    page.getByRole('button', { name: '保留草稿', exact: true }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.messages,
    ),
  ).not.toContain('close-approved');
  await page.screenshot({ path: testInfo.outputPath('unsaved-dialog.png') });
  await page
    .locator('.unsaved-dialog')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toHaveText(
    '# Untitled draft',
  );
});

test('document switches retain independent undo and selection; disk reload resets history', async ({
  page,
}) => {
  await setup(page);
  await open(page, '# A\r\nfirst\rlast');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+End');
  await editor.press('!');
  await editor.press('Shift+ArrowLeft');
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe('!');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'open-document',
      name: 'second.md',
      filePath: 'D:\\second.md',
      content: '# B',
      fileVersion: 'b1',
      encoding: 'utf-8',
      fileKind: 'markdown',
    }),
  );
  await expect(editor).toHaveText('# B');
  await editor.press('Control+End');
  await editor.press('?');
  await page.locator('.doc-open[title="notes.md"]').click();
  await expect(editor).toContainText('last!');
  await editor.focus();
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe('!');
  await editor.press('Control+z');
  await expect(editor).not.toContainText('!');
  await clickAction(page, '保存');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('# A\r\nfirst\rlast');
  await finish(page);
  await page.locator('.doc-open[title="second.md"]').click();
  await expect(editor).toHaveText('# B?');
  await editor.focus();
  await editor.press('Control+z');
  await expect(editor).toHaveText('# B');
  await open(page, '# Disk replacement', 'v3');
  await expect(editor).toHaveText('# Disk replacement');
  await editor.focus();
  await editor.press('Control+z');
  await expect(editor).toHaveText('# Disk replacement');
});

test('format tools and localized replacement preserve source through undo', async ({
  page,
}) => {
  await setup(page);
  await open(page, 'alpha\r\nbeta\rgamma');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  const toolbar = page.getByRole('toolbar', { name: '编辑工具' });
  await editor.press('Control+Home');
  await editor.press('Control+Shift+ArrowRight');
  await toolbar.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(editor).toContainText('**alpha**');
  await toolbar.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor).not.toContainText('**');
  await editor.press('Control+a');
  await toolbar
    .getByRole('button', { name: '插入', exact: true })
    .click();
  await toolbar.getByRole('button', { name: '无序列表', exact: true }).click();
  await expect(editor).toContainText('- alpha');
  await expect(editor).toContainText('- gamma');
  await toolbar.getByRole('button', { name: '撤销', exact: true }).click();
  await toolbar.getByRole('button', { name: '查找替换', exact: true }).click();
  await page.getByRole('textbox', { name: '查找', exact: true }).fill('beta');
  await page.getByRole('textbox', { name: '替换', exact: true }).fill('中文');
  await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await page.getByRole('dialog',{name:'确认替换源码'}).getByRole('button',{name:/确认替换/}).click();
  await expect(editor).toContainText('中文');
  await clickAction(page, '保存');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('alpha\r\n中文\rgamma');
  await finish(page);
  await page.setViewportSize({ width: 960, height: 640 });
  await page.screenshot({ path: 'work/editor-tools.png' });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test('editor language changes retain history and translate the search panel', async ({
  page,
}) => {
  await setup(page);
  await open(page, 'original');
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('edited');
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByLabel('界面语言').selectOption('en');
  await page
    .getByRole('button', { name: 'Close settings', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Find and replace', exact: true })
    .click();
  await expect(
    page.getByRole('textbox', { name: 'Find', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('toolbar', { name: 'Editing tools' })
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  await expect(
    page.getByRole('textbox', { name: 'Markdown source' }),
  ).toHaveText('original');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByLabel('Interface language').selectOption('zh-TW');
  await page.getByRole('button', { name: '關閉設定', exact: true }).click();
  await page.getByRole('button', { name: '尋找與取代', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: '尋找', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('toolbar', { name: '編輯工具' })
    .getByRole('button', { name: '重做', exact: true })
    .click();
  await expect(
    page.getByRole('textbox', { name: 'Markdown 原始碼' }),
  ).toHaveText('edited');
});

test('composition updates commit Chinese text without resetting selection or losing source', async ({
  page,
}) => {
  await setup(page);
  await open(page, '# IME\r\n<unknown>');
  await clickAction(page, '源码预览');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', {
    text: 'zhong',
    selectionStart: 5,
    selectionEnd: 5,
  });
  await cdp.send('Input.imeSetComposition', {
    text: '中文',
    selectionStart: 2,
    selectionEnd: 2,
  });
  await cdp.send('Input.insertText', { text: '中文' });
  await expect(editor).toContainText('<unknown>中文');
  await clickAction(page, '保存');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('# IME\r\n<unknown>中文');
  await finish(page);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor).toContainText('<unknown>');
  await expect(editor).not.toContainText('zhong');
  await expect(editor).not.toContainText('中文');
  await cdp.detach();
});

test('pasted image insertion tracks edits made while waiting and undo preserves those edits', async ({
  page,
}) => {
  await setup(page);
  await open(page, 'ABC');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+End');
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['image'], 'paste.png', { type: 'image/png' }));
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('insert-image');
  await editor.press('Control+Home');
  await editor.press('X');
  await page.evaluate(() => {
    const state = (window as unknown as EditorWindow).__editor;
    state.emit({
      type: 'file-result',
      requestId: state.pending!.requestId,
      ok: true,
      result: { relativePath: 'notes.assets/test.png', filePath: 'D:\\notes.assets\\test.png' }, error: null,
    });
  });
  await expect(editor).toHaveText('XABC![图片](<notes.assets/test.png>)');
  await page
    .getByRole('toolbar', { name: '编辑工具' })
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect(editor).toHaveText('XABC');
});

test('new document pasted image saves its location first and inserts into the original document after switching', async ({
  page,
}) => {
  await setup(page);
  await clickAction(page, '新建 Markdown');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.fill('# New');
  await editor.press('Control+End');
  const id = (await readLibrary(page)).imported[0].id;
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['image'], 'paste.png', { type: 'image/png' }));
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('save-as');
  await finish(page);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('insert-image');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'open-document',
      name: 'other.md',
      filePath: 'D:\\other.md',
      content: '# Other',
      fileVersion: 'other1',
      encoding: 'utf-8',
    }),
  );
  await expect(editor).toHaveText('# Other');
  await page.evaluate(() => {
    const state = (window as unknown as EditorWindow).__editor;
    state.emit({
      type: 'file-result',
      requestId: state.pending!.requestId,
      ok: true,
      result: { relativePath: 'notes.assets/photo.png', filePath: 'D:\\notes.assets\\photo.png' }, error: null,
    });
  });
  await expect(editor).toHaveText('# Other');
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find((doc) => doc.id === id)?.draft,
    )
    .toBe('# New![图片](<notes.assets/photo.png>)');
  await page.locator('.doc-open[title="notes.md"]').click();
  await expect(editor).toContainText('photo.png');
});

test('source local image previews before confirmation and cancel leaves text intact', async ({
  page,
}) => {
  await setup(page);
  await open(page, 'ABC');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  for (const confirm of [false, true]) {
    await editor.press('Control+End');
    await page.getByRole('button', { name: '插入', exact: true }).click();
    await page.getByRole('button', { name: '插入图片', exact: true }).click();
    await page
      .getByRole('button', { name: '选择本地图片', exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as EditorWindow).__editor.pending?.operation,
        ),
      )
      .toBe('insert-image');
    await page.evaluate(() => {
      const state = (window as unknown as EditorWindow).__editor;
      state.emit({
        type: 'file-result',
        requestId: state.pending!.requestId,
        ok: true,
        result: { relativePath: 'notes.assets/test.png', filePath: 'D:\\notes.assets\\test.png' }, error: null,
      });
    });
    await expect(page.locator('.insert-image-preview img')).toHaveAttribute(
      'src',
      'notes.assets/test.png',
    );
    await expect(editor).toHaveText('ABC');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: confirm ? '应用修改' : '取消', exact: true })
      .click();
  }
  await expect(editor).toHaveText('ABC![图片](<notes.assets/test.png>)');
  await editor.press('Control+z');
  await expect(editor).toHaveText('ABC');
});

test('clipboard image bytes use the asset bridge and a rejected import retains text', async ({
  page,
}) => {
  await setup(page);
  await open(page, 'Keep');
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.focus();
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array([1, 2, 3])], 'clipboard.png', {
        type: 'image/png',
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.imageBase64,
      ),
    )
    .toBe('AQID');
  await finish(page, 'invalid-image');
  await expect(page.getByRole('alert')).toContainText('图片插入失败');
  await expect(editor).toHaveText('Keep');
});

test('removal offers save, discard and cancel, with a failed save retaining the library draft', async ({
  page,
}) => {
  await setup(page);
  await open(page, '# Original');
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Draft');
  await clickAction(page, '删除 notes.md');
  await page.getByRole('button', { name: '保存后移除', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.operation,
      ),
    )
    .toBe('save');
  await finish(page, 'conflict');
  await expect(page.locator('.library-remove-dialog [role=alert]')).toContainText(
    '原文件已变更',
  );
  expect((await readLibrary(page)).imported[0].draft).toBe('# Draft');
  await page.getByRole('button', { name: '保存后移除', exact: true }).click();
  await finish(page);
  await expect
    .poll(async () => (await readLibrary(page)).imported.length)
    .toBe(0);
  await open(page, '# Another');
  await expect(page.locator('.document-panels article h1')).toHaveText('Another');
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Discard');
  await clickAction(page, '删除 notes.md');
  const count = await page.evaluate(
    () =>
      (window as unknown as EditorWindow).__editor.messages.filter((message) =>
        message.startsWith('file:') && ['save','save-as'].includes(JSON.parse(message.slice(5)).operation),
      ).length,
  );
  await page
    .getByRole('button', { name: '放弃草稿并移除', exact: true })
    .click();
  await expect
    .poll(async () => (await readLibrary(page)).imported.length)
    .toBe(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as EditorWindow).__editor.messages.filter(
          (message) => message.startsWith('file:') && ['save','save-as'].includes(JSON.parse(message.slice(5)).operation),
        ).length,
    ),
  ).toBe(count);
});

test('save status is direct in every mode and preserves newer edits while saving', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  const status = page.locator('.document-save-status');
  await expect(status).toBeVisible();
  await expect(status).toBeDisabled();
  await clickAction(page, '全文编辑');
  await expect(status).toBeVisible();
  await clickAction(page, '源码编辑');
  await expect(status).toBeVisible();
  await clickAction(page, '源码预览');
  await expect(status).toHaveCount(1);
  const source = page.getByRole('textbox', { name: 'Markdown 源码' });
  await source.fill('# Saved snapshot');
  await expect(status).toContainText('未保存');
  await status.click();
  await expect(status).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.content,
      ),
    )
    .toBe('# Saved snapshot');
  await source.fill('# Newer edits');
  await finish(page);
  await expect(status).toContainText('未保存');
  await status.click();
  await finish(page, 'conflict');
  await expect(status).toContainText('保存失败');
  await status.click();
  await finish(page);
  await expect(status).toContainText('已保存');
  await expect(status).toHaveText('保存', { timeout: 4000 });
  await expect(status).toBeDisabled();
  expect((await readLibrary(page)).imported[0].content).toBe('# Newer edits');
});

test('comparison save targets the focused document and collapsed search preserves its query', async ({
  page,
}) => {
  await setup(page);
  await open(page, '# Left\n\nLeft text');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'open-document',
      name: 'right.md',
      filePath: 'D:\\right.md',
      content: '# Right\n\nRight text',
      fileVersion: 'r1',
      encoding: 'utf-8',
      lineEnding: 'lf',
      fileKind: 'markdown',
    }),
  );
  await clickAction(page, '双文档对照');
  await expect(page.locator('.compare-tools')).toHaveCount(0);
  for (const side of ['left', 'right']) {
    const pane = page.locator(`[data-side=${side}]`);
    await pane.locator('.markdown-body p').first().click();
    const editor = pane.getByRole('textbox', { name: '可视化文档编辑' });
    await editor.press('Control+End');
    await editor.press('Enter');
    await editor.pressSequentially('Changed ' + side);
  }
  const before = (await readLibrary(page)).imported;
  for (const side of ['left', 'right']) {
    const pane = page.locator(`[data-side=${side}]`);
    const filename = await pane.getByRole('combobox').locator('option:checked').textContent();
    await pane.locator('.markdown-body').click();
    await page.locator('.document-save-status').click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as EditorWindow).__editor.pending?.name,
        ),
      )
      .toBe(filename);
    await page.evaluate(() => {
      const state = (window as unknown as EditorWindow).__editor,
        request = state.pending!;
      state.emit({
        type: 'file-result',
        requestId: request.requestId,
        ok: true,
        result: {
          name: request.name,
          filePath: request.path,
          assetRoot: 'D:\\',
          content: request.content,
          fileVersion: 'new-' + request.name,
          encoding: 'utf-8',
          lineEnding: 'lf',
          fileKind: 'markdown',
        }, error: null,
      });
    });
    await expect(page.locator('.document-save-status')).toBeDisabled();
    const other = before.find((doc) => doc.name !== filename)!;
    if (side === 'left')
      expect(
        (await readLibrary(page)).imported.find((doc) => doc.id === other.id)
          ?.content,
      ).toBe(other.content);
  }
  const right = page.locator('[data-side=right]');
  await right.locator('.ProseMirror').click();
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '搜索本文内容' }).fill('text');
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await expect(right.locator('.compare-tools')).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(
    page.getByRole('textbox', { name: '搜索本文内容' }),
  ).toHaveValue('text');
});

test('closing multiple drafts stops at the failed file and keeps the remaining changes', async ({
  page,
}) => {
  await setup(page);
  await open(page);
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# First draft');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'open-document',
      name: 'second.md',
      filePath: 'D:\\second.md',
      content: '# Second',
      fileVersion: 's1',
      encoding: 'utf-8',
      lineEnding: 'lf',
      fileKind: 'markdown',
    }),
  );
  await expect(page.getByRole('tab', { name: /second\.md/, selected: true })).toContainText('second.md');
  await expect(page.locator('.document-panels article h1')).toHaveText('Second');
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# Second draft');
  await page.evaluate(() =>
    (window as unknown as EditorWindow).__editor.emit({
      type: 'close-request',
    }),
  );
  const guard=page.locator('.unsaved-dialog');
  await expect(guard.getByRole('heading',{level:2})).toHaveText('关闭窗口前，处理 2 份未保存的文稿');
  await expect(guard.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await page
    .getByRole('button', { name: '全部保存并关闭', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.path,
      ),
    )
    .toBe('D:\\notes.md');
  await finish(page);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as EditorWindow).__editor.pending?.path,
      ),
    )
    .toBe('D:\\second.md');
  await finish(page, 'access-denied');
  await expect(page.locator('.unsaved-dialog')).toBeVisible();
  const docs = (await readLibrary(page)).imported;
  expect(docs.find((doc) => doc.name === 'notes.md')?.content).toBe(
    '# First draft',
  );
  expect(docs.find((doc) => doc.name === 'second.md')?.draft).toBe(
    '# Second draft',
  );
  expect(
    await page.evaluate(
      () => (window as unknown as EditorWindow).__editor.messages,
    ),
  ).not.toContain('close-approved');
});
