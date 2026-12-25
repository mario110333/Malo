import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { pane } from './support/malo';
import { group } from './support/malo-window';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
test.use({ actionTimeout: 12000 });
const pageErrors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => { const errors: string[] = []; pageErrors.set(page, errors); page.on('pageerror', error => errors.push(error.message)); });
test.afterEach(({ page }) => expect(pageErrors.get(page)).toEqual([]));

async function setup(page: Page, locale = 'zh-CN') {
  await page.addInitScript(locale => {
    // oxlint-disable-next-line typescript/unbound-method -- Retain the native method and call it with the original File receiver.
    const text = File.prototype.arrayBuffer;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(window, { releaseImportText: release });
    File.prototype.arrayBuffer = async function () { if (this.name === 'unreadable.md') throw new Error('fixture read failure'); if (this.name === 'held.md') await gate; return text.call(this); };
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ settings: { locale, followSystemTheme: false, theme: locale === 'zh-CN' ? 'light' : 'dark' }, activeId: 'kept', imported: [{ id: 'kept', name: 'same.md', content: '# same', draft: '# Unique existing draft', origin: '本地导入', addedAt: 1 }], workspace: { folders: [{ id: 'target', name: '目标文件夹', parent: '' }], roots: [], expanded: ['library'], sort: 'import' } }));
  }, locale);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library[data-expanded="false"]').count()) await page.locator('#library-trigger').click();
}
async function details(page: Page) {
  await page.locator('output.library-status').getByRole('button', { name: '查看详情', exact: true }).click();
  return page.getByRole('dialog', { name: '导入结果', exact: true });
}

test('pathless text imports are independent copies; read failure and unsupported input are separate and result actions retain IDs', async ({ page }) => {
  await setup(page);
  await page.locator('input[data-open-files]').setInputFiles([
    { name: 'same.md', mimeType: 'text/markdown', buffer: Buffer.from('# same') },
    { name: 'same.md', mimeType: 'text/markdown', buffer: Buffer.from('# same') },
    { name: 'unreadable.md', mimeType: 'text/markdown', buffer: Buffer.from('cannot read') },
    { name: 'skip.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('unsupported') },
  ]);
  await expect(page.locator('output.library-status')).toContainText('新增 2，已有 0，跳过 1，失败 1');
  const saved = await readLibrary(page);
  expect(saved.imported).toHaveLength(3); expect(new Set(saved.imported.map(doc => doc.id)).size).toBe(3);
  expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique existing draft');
  const dialog = await details(page);
  await expect(dialog.getByRole('region', { name: '新增', exact: true }).getByRole('button', { name: '打开对应资料' })).toHaveCount(2);
  await expect(dialog.getByRole('region', { name: '失败', exact: true })).toContainText('unreadable.md');
  await expect(dialog.getByRole('region', { name: '跳过', exact: true })).toContainText('skip.pptx');
  await dialog.getByRole('region', { name: '新增', exact: true }).getByRole('button', { name: '打开对应资料' }).last().click();
  await expect(page.locator('main')).toHaveAttribute('data-find-document', saved.imported[2].id);
});

test('mixed text and originals report durable prefix, actual failure and unprocessed remainder in the captured folder', async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 80; canvas.getContext('2d')!.fillRect(0, 0, 100, 80);
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
    const data = new DataTransfer();
    for (const file of [new File(['# Text prefix'], 'prefix.md'), new File([png], 'first.png'), new File(['broken image'], 'broken.png'), new File([png], 'later.png')]) data.items.add(file);
    document.querySelector('[data-row-key=target]')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('output.library-status')).toContainText('新增 2，已有 0，跳过 0，失败 1，未处理 1');
  const saved = await readLibrary(page);
  expect(saved.imported.slice(1).map(doc => doc.folderId)).toEqual(['target', 'target']);
  expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique existing draft');
  const dialog = await details(page);
  await expect(dialog.getByRole('region', { name: '失败', exact: true })).toContainText('broken.png');
  await expect(dialog.getByRole('region', { name: '未处理', exact: true })).toContainText('later.png');
  await expect(dialog.getByRole('region', { name: '新增', exact: true })).toContainText('first.png');
});

test('cancelling a pending text read is unprocessed rather than failure and leaves the existing draft alone', async ({ page }) => {
  await setup(page);
  await page.locator('input[data-open-files]').setInputFiles({ name: 'held.md', mimeType: 'text/markdown', buffer: Buffer.from('# held') });
  await page.getByRole('button', { name: '取消读入', exact: true }).click();
  await page.evaluate(() => (window as unknown as { releaseImportText: () => void }).releaseImportText());
  await expect(page.locator('output.library-status')).toContainText('新增 0，已有 0，跳过 0，失败 0，未处理 1');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  const dialog = await details(page);
  await expect(dialog).toContainText('已取消，未处理项没有导入');
  await expect(dialog.getByRole('region', { name: '失败', exact: true })).not.toContainText('held.md');
});

test('a rejected text transaction reports failure without publishing a copy; retry uses a new batch and preserves the old draft', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- Keep the native receiver when injecting one transaction abort.
    const put = IDBObjectStore.prototype.put;
    let failed = false;
    IDBObjectStore.prototype.put = function (...args) {
      const value = args[0];
      if (!failed && this.name === 'documents' && value && typeof value === 'object' && value.name === 'refused.md') { failed = true; throw new DOMException('fixture-write-rejected', 'QuotaExceededError'); }
      return put.apply(this, args);
    };
  });
  const file = { name: 'refused.md', mimeType: 'text/markdown', buffer: Buffer.from('# Retry copy') };
  await page.locator('input[data-open-files]').setInputFiles(file);
  await expect(page.locator('output.library-status')).toContainText('新增 0，已有 0，跳过 0，失败 1');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await page.locator('input[data-open-files]').setInputFiles(file);
  await expect(page.locator('.notice')).toContainText('独立副本');
  await expect(page.locator('output.library-status')).toHaveCount(0);
  const saved = await readLibrary(page);
  expect(saved.imported).toHaveLength(2); expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique existing draft');
});

type NativeImportFixture = {
  emit: (data: unknown) => void;
  retryRequests: string[];
  start: (id: string, items: { path: string; kind?: 'file' | 'folder' }[]) => void;
  open: (id: string, index: number, path: string, content?: string) => void;
  finish: (id: string, statuses: string[]) => void;
};
async function nativeSetup(page: Page, holdComparison = false) {
  await installNativeSourceMock(page);
  await page.addInitScript(({others, ...session}) => {
    const listeners = new Set<(event: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    const document = (path: string, content = '# same') => ({ name: path.split('/').at(-1)!, content, filePath: path, assetRoot: path.slice(0, path.lastIndexOf('/')), fileVersion: 'v1', encoding: 'utf-8' as const, lineEnding: 'none' as const, fileKind: 'markdown' as const });
    let sources: NativeSourceMock;
    const source = () => sources ??= window.createNativeSourceMock({ emit, schedule: deliver => setTimeout(deliver, 10), resolveDocument: request => document(request.path ?? 'D:/old/same.md') });
    const fixture: NativeImportFixture = {
      emit, retryRequests: [],
      start: (id, items) => emit({ type: 'file-import-start', batchId: id, items: items.map((item, index) => ({ key: String(index), name: item.path.split('/').at(-1), path: item.path, kind: item.kind ?? 'file' })) }),
      open: (id, index, path, content) => emit({ ...source().openDocument(document(path, content)), importBatchId: id, importIndex: index }),
      finish: (id, statuses) => emit({ type: 'file-import-result', batchId: id, items: statuses.map((status, index) => ({ key: String(index), status })) }),
    };
    Object.assign(window, { importNativeFixture: fixture, chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        if (wire.startsWith('retry-import:')) { fixture.retryRequests.push(wire); return; }
        if (source().handle(wire) || !wire.startsWith('file:')) return;
        const request = JSON.parse(wire.slice(5));
        if (request.operation === 'cancel-request') return;
        const skipped = request.path === 'D:/Partial' ? ['D:/Partial/denied'] :
          request.path === 'D:/Many' ? Array.from({length: 62}, (_, i) => 'D:/Many/denied-' + i) : [];
        const result = request.operation === 'scan-folder' ? { root: request.path, documents: [], skipped, hidden: 0, complete: !skipped.length } : request.operation === 'stat' ? { filePath: request.path, exists: true, fileVersion: 'v1' } : { content: '' };
        setTimeout(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result }), 10);
      },
    } } });
    const kept = { ...document('D:/old/same.md'), id: 'kept', folderId: 'old-folder', draft: '# Unique native draft', origin: '本地导入', addedAt: 1 };
    if (session.comparison) Object.assign(window, { __maloNativeStartup: { host: true, pending: true, locale: 'zh-CN', theme: 'light' } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      activeId: 'kept', ...session, imported: [kept, ...others],
      workspace: { folders: [{ id: 'old-folder', name: '原归类', parent: '' }], roots: [], expanded: ['library', 'old-folder'], sort: 'import' },
    }));
  }, holdComparison ? {
    tabSession: { left: group('kept'), right: group('prior') },
    comparison: { left: 'kept', right: 'prior', focus: 'left', ratio: 50, sync: false, positions: {} },
    others: [
      { id: 'prior', name: 'prior.md', content: '# Previous', origin: '本地导入', addedAt: 2 },
      { id: 'copy', name: 'entry.md', displayName: '校对副本', content: '# Independent text', origin: '本地导入', addedAt: 3 },
    ],
  } : {others: []});
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (!holdComparison && await page.locator('#document-library[data-expanded="false"]').count()) await page.locator('#library-trigger').click();
}
declare global { interface Window { importNativeFixture: NativeImportFixture } }

test('03-07 · 启动前松手不补投，跨交接投右栏只读一次，同名副本按库内目标打开', async ({page}) => {
  await nativeSetup(page, true);
  const left = pane(page, 'left'), right = pane(page, 'right');
  await expect(right).toHaveAttribute('data-link-document', 'prior');
  const drag = await right.evaluateHandle(el => {
    const { webview } = (window as unknown as {chrome:{webview:object}}).chrome;
    const calls: string[][] = [];
    Object.assign(webview, {postMessageWithAdditionalObjects:(verb:string, files:File[])=>{
      if (verb !== 'drop-files') throw Error(verb);
      calls.push(files.map(file => file.name));
      const batch = window.importNativeFixture, id = 'drop-' + calls.length, path = 'D:/incoming/' + files[0].name;
      batch.start(id, [{ path }]);
      batch.open(id, 0, path, '# Incoming text');
      batch.finish(id, ['delivered']);
    }});
    // Hold the pointer fixed. Hit-test each event, including the two drops,
    // so the fixture cannot send input directly to an inert reader.
    const box = el.getBoundingClientRect();
    const clientX = box.x + box.width / 2, clientY = box.y + box.height / 2;
    let dataTransfer: DataTransfer;
    return { calls, send(type: string, name?: string) {
      if (name) {
        dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['# Incoming text'], name));
      }
      const hit = document.elementFromPoint(clientX, clientY)!;
      const target = hit.closest('#startup-shell') ? 'startup' : hit.closest<HTMLElement>('.compare-pane')?.dataset.side;
      hit.dispatchEvent(new DragEvent(type, { clientX, clientY, dataTransfer, bubbles: true, cancelable: true }));
      return target;
    }};
  });
  expect(await drag.evaluate(d => [
    d.send('dragenter', 'early.md'), d.send('dragover'), d.send('drop'),
    d.send('dragenter', 'entry.md'), d.send('dragover'),
  ])).toEqual(Array(5).fill('startup'));
  await page.evaluate(() => window.importNativeFixture.emit({ type:'startup-native-ready' }));
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  expect(await drag.evaluate(d => d.send('dragover'))).toBe('right');
  await expect(page.locator('.malo-drop-marker')).toHaveText('右栏 · 1 项');
  expect(await drag.evaluate(d => d.calls)).toEqual([]);
  expect((await readLibrary(page)).imported.map(doc => doc.id)).toEqual(['kept', 'prior', 'copy']);
  expect(await drag.evaluate(d => d.send('drop'))).toBe('right');
  await expect(right.locator('article:visible h1')).toHaveText('Incoming text');
  const imported = (await readLibrary(page)).imported;
  expect(imported).toHaveLength(4);
  const original = imported.find(doc => doc.filePath === 'D:/incoming/entry.md')!;
  expect(original.id).not.toBe('copy');
  await expect(right).toHaveAttribute('data-link-document', original.id);
  await expect(left).toHaveAttribute('data-link-document', 'kept');
  await expect(page.locator('.malo-drop-marker, .notice, output.library-status')).toHaveCount(0);

  if (await page.locator('#document-library[data-expanded="false"]').count()) await page.locator('#library-trigger').click();
  const copy = page.locator('[data-row-key="d:copy"]');
  await expect(copy).toContainText('校对副本');
  await copy.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '属性', exact: true }).click();
  await expect(page.locator('.library-task-dialog dd')).toHaveText([
    '校对副本', 'Independent text', 'entry.md', /尚未关联电脑上的原文件/, '独立副本',
  ]);
  await page.keyboard.press('Escape');
  await copy.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^替换右篇：entry\.md · incoming/ }).click();
  await expect(right).toHaveAttribute('data-link-document', 'copy');
  await expect(right.locator('article:visible h1')).toHaveText('Independent text');
  await expect(left).toHaveAttribute('data-link-document', 'kept');
  const saved = await readLibrary(page);
  expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique native draft');
  expect(saved.imported).toHaveLength(4);
  expect(await drag.evaluate(d => d.calls)).toEqual([['entry.md']]);
  await drag.dispose();
});

test('native drop marks only the target and opens a single file without a redundant receipt', async ({ page }) => {
  await nativeSetup(page);
  // The packaged startup surface intentionally intercepts drops until the reader
  // is interactive. Storage can finish before that surface releases its guard.
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const dataTransfer = await page.evaluateHandle(() => {
    const { webview } = (window as unknown as {chrome:{webview:object}}).chrome;
    const receipts: string[] = [];
    const observer = new MutationObserver(() => {
      const receipt = document.querySelector('.notice, output.library-status');
      if (receipt) receipts.push(receipt.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true });
    Object.assign(window, { receipts });
    Object.assign(webview, {postMessageWithAdditionalObjects:(verb:string,files:File[])=>{
      if (verb !== 'drop-files') throw Error(verb);
      const b = window.importNativeFixture, path = 'D:/' + files[0].name;
      b.start('single', [{ path }]);
      b.open('single', 0, path, '# Imported text');
      b.finish('single', ['delivered']);
    }});
    const data = new DataTransfer();
    data.items.add(new File(['# Imported text'], 'single.md'));
    return data;
  });
  const reader = page.locator('.reading-stage');
  await reader.dispatchEvent('dragenter', { dataTransfer });
  await reader.dispatchEvent('dragover', { dataTransfer });
  const marker = reader.locator('.malo-drop-marker');
  await expect(marker).toBeVisible();
  await expect(marker).toContainText('阅读区');
  await expect(marker).toHaveCSS('pointer-events', 'none');
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await reader.dispatchEvent('drop', { dataTransfer });
  await expect(reader.locator('article:visible h1')).toHaveText('Imported text');
  await expect(marker).toHaveCount(0);
  await expect(page.locator('.notice, output.library-status, dialog[open]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { receipts: string[] }).receipts)).toEqual([]);
  await dataTransfer.dispose();
});

test('collapsed library keeps a failed drop visible and recoverable without covering the document controls', async ({page}) => {
  await setup(page);
  await page.locator('#library-trigger').click();
  await expect(page.locator('#document-library')).toHaveAttribute('data-expanded', 'false');
  await page.locator('.reading-stage').evaluate(reader => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['failed'], 'unreadable.md'));
    for (const type of ['dragenter', 'dragover', 'drop']) reader.dispatchEvent(new DragEvent(type, {dataTransfer, cancelable:true, bubbles:true}));
  });
  const notice = page.locator('.notice');
  await expect(notice).toContainText('失败 1');
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(notice).toHaveCSS('pointer-events', 'none');
  expect(await notice.evaluate(el => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width/2, y = r.top + r.height/2;
    el.style.pointerEvents = 'auto';
    const top = document.elementFromPoint(x,y);
    el.style.removeProperty('pointer-events');
    return top === el;
  })).toBe(true);
  await page.getByRole('button', { name: /返回导入结果/ }).first().click();
  const dialog = page.getByRole('dialog', { name:'导入结果', exact:true });
  await expect(dialog).toContainText('unreadable.md');
  await expect(dialog.getByRole('button', {name:'仅重试失败项'})).toBeInViewport();
});

test('A03 native retry preserves the original folder and cannot replace a newer draft', async ({page}) => {
  await nativeSetup(page);
  const receipt='abcd'.repeat(8);
  await page.evaluate(id=>{
    const {webview} = (window as unknown as {chrome:{webview:object}}).chrome;
    Object.assign(webview, {postMessageWithAdditionalObjects:(verb:string,files:File[])=>{
      if (verb !== 'drop-files') throw Error(verb);
      const b=window.importNativeFixture;
      b.start(id, files.map(file=>({path:'D:/'+file.name})));
      b.finish(id,['failed']);
    }});
  },receipt);
  await page.locator('[data-row-key="old-folder"]').click({button:'right'});
  const choice=page.waitForEvent('filechooser');
  await page.getByRole('menuitem',{name:'导入文件到此处',exact:true}).click();
  await (await choice).setFiles({name:'retry.md',mimeType:'text/markdown',buffer:Buffer.from('# recovered')});
  await expect(page.locator('output.library-status')).toContainText('失败 1');
  await page.keyboard.press('Control+n');
  const editor=page.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('keep newer draft');
  const dialog=await details(page);
  const button=dialog.getByRole('button',{name:'仅重试失败项'});
  await button.click();
  // Cancelling the native confirmation produces no new batch or dismissal.
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(()=>window.importNativeFixture.retryRequests)).toEqual(['retry-import:'+receipt]);
  await page.evaluate(retryOf=>{
    const b=window.importNativeFixture;
    const batchId='1234'.repeat(8);
    b.emit({type:'file-import-start',batchId,retryOf,items:[{key:'0',kind:'file',path:'D:/retry.md',name:'retry.md'}]});
    b.open(batchId,0,'D:/retry.md','# recovered');
    b.finish(batchId,['delivered']);
  },receipt);
  await expect(dialog).toBeHidden();
  await expect(page.locator('output.library-status')).toContainText('新增 1');
  await expect.poll(async()=> (await readLibrary(page)).imported.find(doc=>doc.filePath==='D:/retry.md')?.folderId).toBe('old-folder');
  await expect(editor).toHaveText('keep newer draft');
  const saved=await readLibrary(page);
  expect(saved.imported.find(doc=>doc.id===saved.activeId)?.draft).toContain('keep newer draft');
  expect(saved.imported.find(doc=>doc.id==='kept')?.draft).toBe('# Unique native draft');
});

test('A03 native delivery without a retry receipt never offers to replay it', async ({page})=>{
  await nativeSetup(page);
  await page.evaluate(()=>{
    const b=window.importNativeFixture,id='dead'.repeat(8);
    b.start(id,[{path:'D:/rejected.md'}]);
    b.emit({type:'file-import-result',batchId:id,items:[{key:'0',status:'delivered'}]});
  });
  const dialog=await details(page);
  await expect(dialog).toContainText('接纳结果尚未确认');
  await expect(dialog.getByRole('button',{name:'仅重试失败项'})).toHaveCount(0);
  expect((await readLibrary(page)).imported).toHaveLength(1);
});

test('A03 native delivery opens just the first accepted document and retains the rest without a fake visit', async ({page}) => {
  await nativeSetup(page);
  await page.evaluate(() => {
    const batch = window.importNativeFixture;
    batch.start('first-target', [{ path:'D:/skip.xyz' }, { path:'D:/a/same.md' }, { path:'D:/b/same.md' }]);
    batch.open('first-target', 1, 'D:/a/same.md', '# accepted first');
    batch.open('first-target', 2, 'D:/b/same.md', '# accepted second');
    batch.finish('first-target', ['skipped','delivered','delivered']);
  });
  await expect(page.locator('.markdown-body h1')).toHaveText('accepted first');
  await expect(page.locator('output.library-status')).toContainText('新增 2');
  const data = await readLibrary(page);
  expect(data.imported.find(item=>item.filePath==='D:/b/same.md')?.lastOpened).toBeUndefined();
  expect(data.imported.find(item=>item.id==='kept')?.draft).toBe('# Unique native draft');
  expect(data.imported.find(item=>item.filePath==='D:/a/same.md')?.id).toBe(data.activeId);
});

test('A05 a late native open after an explicit new document is recorded without stealing the caret, draft or target', async ({page}) => {
  await nativeSetup(page);
  await page.evaluate(() => window.importNativeFixture.start('queued', [{ path:'D:/old.md' }]));
  await page.keyboard.press('Control+n');
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('新稿开头');
  const id = await page.locator('main').getAttribute('data-find-document');
  await page.evaluate(() => {
    window.importNativeFixture.open('queued',0,'D:/old.md');
    window.importNativeFixture.finish('queued',['delivered']);
  });
  await expect(page.locator('output.library-status')).toContainText('新增 1');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('和结尾');
  await expect(editor).toHaveText('新稿开头和结尾');
  await expect.poll(async () => (await readLibrary(page)).imported.find(item=>item.id===id)?.draft).toBe('新稿开头和结尾');
  await expect(page.locator('main')).toHaveAttribute('data-find-document',id!);
  expect((await readLibrary(page)).imported.find(item=>item.filePath==='D:/old.md')?.lastOpened).toBeUndefined();
});

test('native batch uses adopted path identities, separates folders and preserves the existing draft and classification', async ({ page }) => {
  await nativeSetup(page);
  await page.evaluate(() => {
    const b = window.importNativeFixture;
    b.start('native-one', [{ path: 'D:/old/same.md' }, { path: 'D:/other/same.md' }, { path: 'D:/skip.pptx' }, { path: 'D:/missing.md' }, { path: 'D:/cancelled.md' }, { path: 'D:/Folder', kind: 'folder' }, { path: 'D:/Partial', kind: 'folder' }]);
    b.open('native-one', 0, 'D:/old/same.md', '# new disk revision');
    b.open('native-one', 1, 'D:/other/same.md');
    b.emit({ type: 'workspace-folder', root: 'D:/Folder', importBatchId: 'native-one', importIndex: 5 });
    b.emit({ type: 'workspace-folder', root: 'D:/Partial', importBatchId: 'native-one', importIndex: 6 });
    b.finish('native-one', ['delivered', 'delivered', 'skipped', 'failed', 'cancelled', 'delivered', 'delivered']);
  });
  await expect(page.locator('output.library-status')).toContainText('新增 1，已有 1，跳过 1，失败 1，未处理 1');
  await expect(page.locator('output.library-status')).toContainText('文件夹新增 2');
  await expect(page.locator('output.library-status')).toContainText('1 个文件夹有扫描提示');
  const saved = await readLibrary(page), kept = saved.imported.find(doc => doc.id === 'kept')!;
  expect(kept.draft).toBe('# Unique native draft'); expect(kept.content).toBe('# same'); expect(kept.folderId).toBe('old-folder');
  expect(saved.imported).toHaveLength(2); expect(saved.imported[1].filePath).toBe('D:/other/same.md');
  const dialog = await details(page);
  await expect(dialog).toContainText('部分位置读取失败');
  await expect(dialog).toContainText('D:/Partial/denied');
  await expect(dialog.getByRole('region', { name: '已有', exact: true })).toContainText('D:/old/same.md');
  await dialog.getByRole('region', { name: '已有', exact: true }).getByRole('button', { name: '打开对应资料' }).click();
  await expect(page.locator('main')).toHaveAttribute('data-find-document', 'kept');
});

test('import results expand only the chosen group or folder details', async ({ page }) => {
  await nativeSetup(page);
  await page.evaluate(() => {
    const b = window.importNativeFixture;
    const files = Array.from({ length: 122 }, (_, i) => ({ path: 'D:/item-' + i + '.pptx' }));
    b.start('large', [{path: 'D:/Many', kind:'folder'}, ...files]);
    b.emit({type:'workspace-folder', root:'D:/Many', importBatchId:'large', importIndex:0});
    b.finish('large', ['delivered', ...files.map((_, i) => i < 61 ? 'skipped' : 'failed')]);
  });
  const dialog = await details(page);
  const skipped = dialog.getByRole('region', { name: '跳过', exact: true });
  const failed = dialog.getByRole('region', { name: '失败', exact: true });
  await expect(skipped.getByRole('listitem')).toHaveCount(60);
  await expect(failed.getByRole('listitem')).toHaveCount(60);
  await skipped.getByRole('button', {name:/^显示更多(?:本组)?结果$/}).click();
  await expect(skipped.getByRole('listitem')).toHaveCount(61);
  await expect(failed.getByRole('listitem')).toHaveCount(60);
  await expect(dialog.getByText('D:/Many/denied-61', {exact:true})).toHaveCount(0);
  await dialog.getByRole('button', {name:'显示更多明细'}).click();
  await expect(dialog.getByText('D:/Many/denied-61', {exact:true})).toBeVisible();
  await expect(failed.getByRole('listitem')).toHaveCount(60);
});

test('late older native result cannot replace the newer batch report or open its document over the current target', async ({ page }) => {
  await nativeSetup(page);
  await page.evaluate(() => {
    const b = window.importNativeFixture;
    b.start('older', [{ path: 'D:/late.md' }]);
    b.start('newer', [{ path: 'D:/latest.pptx' }]);
    b.finish('newer', ['skipped']);
    b.open('older', 0, 'D:/late.md'); b.finish('older', ['delivered']);
  });
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(2);
  const dialog = await details(page);
  await expect(dialog.locator('[data-import-result]')).toHaveAttribute('data-import-result', 'newer');
  await expect(dialog).toContainText('latest.pptx'); await expect(dialog).not.toContainText('late.md');
  await expect(page.locator('main')).toHaveAttribute('data-find-document', 'kept');
});

test('cancelled close retains committed native prefix and rejects the old batch late ingress after resuming', async ({ page }) => {
  await nativeSetup(page);
  await page.evaluate(() => { const b = window.importNativeFixture; b.start('closing', [{ path: 'D:/prefix.md' }, { path: 'D:/late.md' }]); b.open('closing', 0, 'D:/prefix.md'); });
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(2);
  await page.evaluate(() => window.importNativeFixture.emit({ type: 'close-request' }));
  await expect(page.locator('.unsaved-dialog')).toBeVisible();
  await page.locator('.unsaved-dialog').getByRole('button', { name: '回到编辑', exact: true }).click();
  await page.evaluate(() => { const b = window.importNativeFixture; b.open('closing', 1, 'D:/late.md'); b.finish('closing', ['delivered', 'delivered']); });
  await expect(page.locator('output.library-status')).toContainText('新增 1，已有 0，跳过 0，失败 0，未处理 1');
  const saved = await readLibrary(page);
  expect(saved.imported).toHaveLength(2); expect(saved.imported.some(doc => doc.filePath === 'D:/late.md')).toBe(false);
  expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique native draft');
});

test('native picker cancellation clears the captured folder before a later ordinary open and batch', async ({ page }) => {
  await nativeSetup(page);
  await page.locator('[data-row-key="old-folder"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '导入文件到此处', exact: true }).click();
  await page.evaluate(() => {
    const b = window.importNativeFixture;
    b.emit({ type: 'file-import-cancelled' });
    b.open('', 0, 'D:/external.md');
    b.start('after-cancel', [{ path: 'D:/next.md' }]);
    b.open('after-cancel', 0, 'D:/next.md'); b.finish('after-cancel', ['delivered']);
  });
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(3);
  const saved = await readLibrary(page);
  expect(saved.imported).toHaveLength(3);
  expect(saved.imported.filter(doc => doc.id !== 'kept').map(doc => doc.folderId ?? '')).toEqual(['', '']);
  expect(saved.imported.find(doc => doc.id === 'kept')?.draft).toBe('# Unique native draft');
  // Opening the ordinary picker establishes its own root target even if an earlier
  // folder picker was abandoned without a cancellation event (as in browser file inputs).
  await page.locator('[data-row-key="old-folder"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '导入文件到此处', exact: true }).click();
  await page.getByRole('button', { name: 'Malo', exact: true }).click();
  await page.getByRole('menuitem', { name: '打开文件', exact: true }).click();
  await page.evaluate(() => { const b = window.importNativeFixture; b.start('ordinary-picker', [{ path: 'D:/ordinary.md' }]); b.open('ordinary-picker', 0, 'D:/ordinary.md'); b.finish('ordinary-picker', ['delivered']); });
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(4);
  expect((await readLibrary(page)).imported.find(doc => doc.filePath === 'D:/ordinary.md')?.folderId ?? '').toBe('');
});

test('import result details fit a narrow English and Traditional Chinese window', async ({ page, baseURL },info) => {
  await page.setViewportSize({ width: 480, height: 700 });
  for (const locale of ['en', 'zh-TW']) {
    // A fresh context avoids carrying the previous locale's IndexedDB snapshot.
    const isolated = await page.context().browser()!.newContext({ baseURL, viewport: { width: 480, height: 700 } });
    const visual = await isolated.newPage();
    const errors: string[] = []; visual.on('pageerror', error => errors.push(error.message));
    try {
      await setup(visual, locale);
      await visual.locator('input[data-open-files]').setInputFiles([
        { name: 'A very long synthetic filename for the narrow import result.md', mimeType: 'text/markdown', buffer: Buffer.from('# same') },
        { name: 'unreadable.md', mimeType: 'text/markdown', buffer: Buffer.from('cannot read') },
        { name: 'skip.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('unsupported') },
      ]);
      const output = visual.locator('output.library-status');
      await expect(output).toContainText(locale === 'en' ? '1 added' : '新增 1');
      if (await visual.locator('#document-library[data-expanded=false]').count()) await visual.locator('#library-trigger').click();
      await output.getByRole('button', { name: locale === 'en' ? 'View details' : '查看詳情', exact: true }).click();
      const dialog = visual.getByRole('dialog', { name: locale === 'en' ? 'Import results' : '匯入結果', exact: true });
      await expect(dialog.getByRole('region', { name: locale === 'en' ? 'Added' : '新增', exact: true })).toContainText('long synthetic filename');
      expect(await dialog.locator('.task-dialog-body').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await visual.screenshot({ path: info.outputPath(`results-narrow-${locale}.png`) });
      await expect(dialog.locator('.import-result-details')).toContainText('unreadable.md');
      await expect(dialog.getByRole('region', { name: locale === 'en' ? 'Failed' : '失敗', exact: true })).toContainText('unreadable.md');
      expect(errors).toEqual([]);
    } finally { await isolated.close(); }
  }
});
