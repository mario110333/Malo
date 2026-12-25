import { test, expect, type Page, type Locator } from '@playwright/test';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';
import { planLibraryOrganization, applyLibraryOrganization } from '../lib/library-organization';
import { emptyWorkspace } from '../lib/library-workspace';
import type { ReaderDocument } from '../lib/documents';
import { installNativeSourceMock, type NativeSourceMock, type HeldSourceRead } from './support/native-source-mock';

test.use({ viewport: { width: 1440, height: 950 } });
const moduleUrl = (name: string) => '/@fs/' + path.resolve(`lib/${name}.ts`).replace(/\\/g, '/');
const menu = (page: Page) => page.locator('#document-library[data-expanded=true]');
const entry = (page: Page, id: string) => menu(page).locator(`[data-row-key="d:${id}"]`);
async function library(page: Page) {
  if (!await menu(page).isVisible()) await page.locator('#library-trigger').click();
}
async function moveFromLibrary(page: Page, id: string, target: string) {
  await entry(page, id).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移到库内文件夹…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '移到库内文件夹', exact: true });
  await dialog.getByRole('combobox', { name: '目标文件夹' }).selectOption(target);
  await dialog.getByRole('button', { name: '确定', exact: true }).click();
}
async function internalTransfer(page: Page, id: string) {
  return page.evaluateHandle(async ({ url, id }) => { const drag = await import(/* @vite-ignore */ url); const transfer = new DataTransfer(); if (!drag.beginDocumentDrag(transfer, [{ kind: 'doc', id }], 'Protocol boundary fixture')) throw new Error('Could not start fixture drag'); return transfer; }, { url: moduleUrl('document-drag'), id });
}
async function dragEntryTo(page: Page, id: string, target: Locator, onStarted?: () => Promise<void>) {
  const source = entry(page, id); await source.scrollIntoViewIfNeeded();
  const from = (await source.boundingBox())!, to = (await target.boundingBox())!;
  const popup = (await menu(page).boundingBox())!, viewport = page.viewportSize()!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
  // Cross the normal gesture threshold before testing an area under the menu.
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 4 });
  await onStarted?.();
  await page.mouse.move(Math.min(viewport.width - 2, popup.x + popup.width + 4), popup.y + popup.height / 2, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.move(to.x + to.width / 2 + 1, to.y + to.height / 2); await page.mouse.up();
}
async function seed(page: Page, locale = 'zh-CN', lazy = false, manyFolders = false, manyDocs = false, sameNames = false) {
  await page.addInitScript(({ locale, lazy, manyFolders, manyDocs, sameNames }) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ activeId: 'a', panels: { left: false }, settings: { locale, followSystemTheme: false, theme: 'light' }, imported: [
      { id: 'a', name: 'Alpha.md', content: '# Original Alpha', draft: '# Alpha\n\nRetained manual draft.', folderId: '' },
      { id: 'b', name: 'Beta.txt', content: '# Beta' },
      { id: 'c', name: 'Gamma.md', content: '# Gamma' },
    ].map((doc, index) => ({ ...doc, origin: '本地导入', addedAt: index + 1, ...(sameNames && doc.id !== 'c' ? { name: 'same.md', filePath: `D:/${doc.id === 'a' ? 'One' : 'Two'}/same.md`, draft: doc.draft?.replace(/\n/g, '\r\n'), fileKind: 'markdown' } : {}) })).concat(lazy ? [1, 2].map(index => ({ id: `late${index}`, name: `late${index}.md`, content: '', filePath: `D:/Late/late${index}.md`, unloaded: true, origin: '本地导入', addedAt: index + 10 })) : [], manyDocs ? Array.from({ length: 35 }, (_, index) => ({ id: `note${index}`, name: `Note ${index}.md`, content: '# Note', origin: '本地导入', addedAt: index + 30 })) : []), workspace: { folders: [{ id: 'f', name: 'Target', parent: '' }, ...(manyFolders ? Array.from({ length: 35 }, (_, index) => ({ id: `folder-${index}`, name: `Folder ${index}`, parent: '' })) : [])], roots: [], expanded: ['library', 'f'], sort: 'import' } }));
  }, { locale, lazy, manyFolders, manyDocs, sameNames });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('article h1')).toHaveAttribute('id', 'alpha');
}

test('library and reader share navigation and one committed organization with undo and retained draft', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await seed(page); const original = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!;
  await library(page); await dragEntryTo(page, 'b', page.locator('.reading-stage article'));
  await expect(page.locator('.reading-stage article')).toContainText('# Beta');
  await expect(page.locator('article h1')).toHaveCount(0);
  await library(page); await page.locator('[data-row-key="d:a"]').dragTo(page.locator('.reading-stage article'));
  await expect(page.locator('article h1')).toHaveAttribute('id', 'alpha');
  await library(page); await dragEntryTo(page, 'a', page.locator('[data-row-key="f"]'));
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('f');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(original.draft);
  await page.locator('.library-status').getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('');
  await page.reload(); await expect(page.locator('article')).toContainText('Retained manual draft.');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe(''); expect(errors).toEqual([]);
});

test('explicit multi-selection freezes visible order; three documents and invalid internal Files never partially open', async ({ page }) => {
  await seed(page); await library(page);
  await entry(page, 'a').click({ modifiers: ['Control'] }); await entry(page, 'b').click({ modifiers: ['Control'] });
  const order = await menu(page).locator('.doc-card[aria-selected="true"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-row-key')!.slice(2)));
  await dragEntryTo(page, 'a', page.locator('.reading-stage article'));
  await expect(page.locator('main')).toHaveAttribute('data-view', 'compare');
  expect(await page.locator('.compare-pane').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.findDocument))).toEqual(order);
  await library(page);
  for (const id of ['a', 'b', 'c']) await entry(page, id).click({ modifiers: ['Control'] });
  await expect(menu(page).locator('.doc-card[aria-selected=true]')).toHaveCount(3);
  await dragEntryTo(page, 'a', page.locator('.compare-pane[data-side="left"] article'));
  expect(await page.locator('.compare-pane').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.findDocument))).toEqual(order);
  const before = (await readLibrary(page)).imported;
  const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('application/x-moonreader-library', ''); data.items.add(new File(['# Never imported'], 'Never.md')); return data; });
  await page.locator('.compare-pane[data-side="right"] article').dispatchEvent('drop', { dataTransfer: transfer });
  expect((await readLibrary(page)).imported).toEqual(before);
  await transfer.dispose();
});

test('organization waits for storage, merges newer live draft and preserves it through undo; failure keeps original location', async ({ page }) => {
  await seed(page); await clickAction(page, '源码编辑');
  const source = page.getByRole('textbox', { name: 'Markdown 源码', exact: true }); await expect(source).toBeVisible();
  await page.evaluate(async url => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url);
    const save = ReaderStorage.prototype.save;
    let release: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(window, { dragStorage: { pending: false, release: () => release(), fail: false } });
    ReaderStorage.prototype.save = async function(snapshot: { imported: { id: string; folderId?: string }[] }) {
      const fixture = (window as unknown as { dragStorage: { pending: boolean; fail: boolean } }).dragStorage;
      if (snapshot.imported.some(doc => doc.id === 'a' && doc.folderId === 'f')) { fixture.pending = true; await gate; if (fixture.fail) throw new DOMException('fixture quota', 'QuotaExceededError'); }
      return save.call(this, snapshot);
    };
  }, moduleUrl('reader-storage'));
  await library(page); await entry(page, 'a').click({ modifiers: ['Control'] });
  await moveFromLibrary(page, 'a', 'f');
  await expect.poll(() => page.evaluate(() => (window as unknown as { dragStorage: { pending: boolean } }).dragStorage.pending)).toBe(true);
  await source.focus(); await source.press('Control+End'); await source.press('End'); await source.pressSequentially(' Newer manual input.');
  await page.evaluate(() => (window as unknown as { dragStorage: { release: () => void } }).dragStorage.release());
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('Newer manual input.');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('f');
  await library(page); await page.locator('.library-status').getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('');
  await expect(source).toContainText('Newer manual input.');
  await page.evaluate(() => { (window as unknown as { dragStorage: { pending: boolean; fail: boolean } }).dragStorage.pending = false; (window as unknown as { dragStorage: { fail: boolean } }).dragStorage.fail = true; });
  await library(page); await moveFromLibrary(page, 'a', 'f');
  await expect(page.locator('.editor-error')).toContainText('存储空间不足');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.folderId).toBe('');
  await expect(source).toContainText('Newer manual input.');
});

test('organization undo rejects deleted parents and newly cyclic folders while preserving newer text', () => {
  const workspace = { ...emptyWorkspace(), folders: [{ id: 'old', name: 'Old', parent: '' }, { id: 'next', name: 'Next', parent: '' }] };
  const doc: ReaderDocument = { id: 'a', name: 'a.md', content: 'original', draft: 'manual', folderId: 'old', origin: '本地导入', addedAt: 1 };
  const change = planLibraryOrganization([doc], workspace, [{ kind: 'doc', id: 'a' }], 'next');
  const moved = applyLibraryOrganization([doc], workspace, change);
  expect(() => applyLibraryOrganization(moved.documents, { ...moved.workspace, folders: moved.workspace.folders.filter(folder => folder.id !== 'old') }, change, true)).toThrow('原文件夹已变化');
  expect(applyLibraryOrganization([{ ...moved.documents[0], draft: 'newer' }], moved.workspace, change, true).documents[0].draft).toBe('newer');
  const folders = { ...workspace, folders: [...workspace.folders, { id: 'moving', name: 'Moving', parent: 'old' }] };
  const folderChange = planLibraryOrganization([], folders, [{ kind: 'folder', id: 'moving' }], 'next');
  const after = applyLibraryOrganization([], folders, folderChange);
  const cyclic = { ...after.workspace, folders: after.workspace.folders.map(folder => folder.id === 'old' ? { ...folder, parent: 'moving' } : folder) };
  expect(() => applyLibraryOrganization([], cyclic, folderChange, true)).toThrow('原文件夹已变化');
});

test('a failed batch read and a superseded late read never publish a partial comparison', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: { data: unknown }) => void>(), held: HeldSourceRead[] = [];
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    let mock: NativeSourceMock;
    Object.assign(window, { heldDragReads: held, chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        mock ??= window.createNativeSourceMock({ emit, resolveDocument: request => ({ name: request.path!.split('/').at(-1)!, content: '# Loaded target', filePath: request.path!, assetRoot: 'D:/Late', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }), hold: request => request.path?.startsWith('D:/Late/') ?? false, onHold: read => held.push(read) });
        if (mock.handle(wire) || !wire.startsWith('file:')) return;
        const request = JSON.parse(wire.slice(5));
        if (request.operation === 'stat') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'v1' } }));
      },
    } } });
  });
  await seed(page, 'zh-CN', true); const before = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft;
  await library(page); await entry(page, 'late1').click({ modifiers: ['Control'] }); await entry(page, 'late2').click({ modifiers: ['Control'] });
  await dragEntryTo(page, 'late1', page.locator('.reading-stage article'));
  await expect.poll(() => page.evaluate(() => (window as unknown as { heldDragReads: HeldSourceRead[] }).heldDragReads.length)).toBe(2);
  await page.evaluate(() => { const reads = (window as unknown as { heldDragReads: HeldSourceRead[] }).heldDragReads; reads.find(read => read.request.path?.endsWith('late1.md'))!.complete(); reads.find(read => read.request.path?.endsWith('late2.md'))!.fail('not-found'); });
  await expect(page.locator('.editor-error')).toBeVisible(); await expect(page.locator('main')).toHaveAttribute('data-view', 'single'); await expect(page.locator('article')).toContainText('Retained manual draft.');
  await library(page); await menu(page).getByRole('textbox').fill('late2');
  await dragEntryTo(page, 'late2', page.locator('.reading-stage article'));
  await expect.poll(() => page.evaluate(() => (window as unknown as { heldDragReads: HeldSourceRead[] }).heldDragReads.length)).toBe(3);
  await library(page); await menu(page).getByRole('textbox').fill('Gamma'); await entry(page, 'c').click();
  await expect(page.locator('article h1')).toHaveAttribute('id', 'gamma');
  await page.evaluate(() => (window as unknown as { heldDragReads: HeldSourceRead[] }).heldDragReads[2].complete(undefined, { allowLateSuccess: true }));
  await expect(page.locator('article h1')).toHaveAttribute('id', 'gamma'); expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
});

test('source preview layout changes invalidate an accepted but delayed drop before navigation', async ({ page }) => {
  await seed(page); await clickAction(page, '源码编辑');
  if (await page.getByRole('button', { name: '源码预览', exact: true }).getAttribute('aria-pressed') !== 'true') await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.evaluate(async url => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url); const save = ReaderStorage.prototype.save;
    let release: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let released = false;
    Object.assign(window, { dragViewGate: { pending: false, release: () => { released = true; release(); } } });
    ReaderStorage.prototype.save = async function(snapshot: unknown) { if (!released) { (window as unknown as { dragViewGate: { pending: boolean } }).dragViewGate.pending = true; await gate; } return save.call(this, snapshot); };
  }, moduleUrl('reader-storage'));
  await library(page); await dragEntryTo(page, 'b', page.locator('.cm-content'));
  await expect.poll(() => page.evaluate(() => (window as unknown as { dragViewGate: { pending: boolean } }).dragViewGate.pending)).toBe(true);
  await page.getByRole('button', { name: '源码视图选项', exact: true }).click(); await page.getByRole('combobox', { name: '对照排列', exact: true }).selectOption('rows'); await page.keyboard.press('Escape');
  await expect(page.locator('.document-panels')).toHaveClass(/source-stacked/);
  await page.evaluate(() => (window as unknown as { dragViewGate: { release: () => void } }).dragViewGate.release());
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('.cm-content')).toContainText('Retained manual draft.'); expect((await readLibrary(page)).activeId).toBe('a');
});

test('real browser gestures retain cancelled query and selection, open the closed library on hover and release edge scrolling', async ({ page }) => {
  await seed(page, 'zh-CN', false, true); await library(page); await menu(page).getByRole('textbox').fill('Beta'); await entry(page, 'b').click({ modifiers: ['Control'] });
  const before = (await readLibrary(page)).imported.find(doc => doc.id === 'b');
  let box = (await entry(page, 'b').boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + 45, box.y + box.height / 2 + 10, { steps: 4 }); await page.keyboard.press('Escape'); await page.mouse.up();
  await library(page); await expect(menu(page).getByRole('textbox')).toHaveValue('Beta'); await expect(entry(page, 'b')).toHaveAttribute('aria-selected', 'true');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'b')).toEqual(before);
  await menu(page).getByRole('button',{name:'清除搜索'}).click();
  await page.locator('#library-trigger').click();
  await expect(menu(page)).toHaveCount(0);
  box = (await page.locator('.malo-tab[data-current=true] .malo-tab-switch').boundingBox())!; const trigger = (await page.locator('#library-trigger').boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + 45, box.y + box.height / 2 + 10, { steps: 4 }); await page.mouse.move(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2, { steps: 6 });
  await expect(menu(page)).toBeVisible();
  const tree = page.locator('.library-tree');
  await expect.poll(() => tree.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0); const edge = (await tree.boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height - 5, { steps: 5 }); await page.mouse.move(edge.x + edge.width / 2 + 1, edge.y + edge.height - 5);
  await expect.poll(() => tree.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape'); await page.mouse.up();
  const stopped = await tree.evaluate(node => node.scrollTop);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await tree.evaluate(node => node.scrollTop)).toBe(stopped); expect((await readLibrary(page)).imported.find(doc => doc.id === 'b')).toEqual(before);
});

for (const locale of ['zh-CN', 'zh-TW', 'en']) test(`480x360 ${locale} keyboard alternatives open the selected document on the explicit side`, async ({ page }) => {
  await seed(page, locale); await page.setViewportSize({ width: 480, height: 360 }); await library(page); await entry(page, 'b').click({ modifiers: ['Control'] });
  await entry(page, 'b').press('Shift+F10');
  const label = locale === 'en' ? 'Open on the right' : locale === 'zh-TW' ? '在右側開啟' : '在右侧打开';
  // The narrow rail owns a full-viewport backdrop. Measure the drawer and its content separately.
  const drawer = menu(page).locator('.malo-library-shelf');
  await expect(drawer).toBeInViewport({ ratio: 1 });
  expect(await drawer.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(menu(page).locator('.malo-library-shield')).toBeInViewport({ ratio: 1 });
  const command = page.getByRole('menuitem', { name: label, exact: true }); await command.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.compare-pane[data-side="right"]')).toHaveAttribute('data-find-document', 'b');
  await expect(page.locator('.compare-pane[data-side="left"]')).toHaveAttribute('data-find-document', 'a');
});

test('the source list scrolls at its edge before leaving and restores its cancelled query, scroll and explicit selection', async ({ page }) => {
  await seed(page, 'zh-CN', false, false, true); await library(page); await menu(page).getByRole('textbox').fill('Note');
  await expect(menu(page).locator('.doc-card')).toHaveCount(35);
  const results = menu(page).getByRole('tree');
  await entry(page, 'note0').click({ modifiers: ['Control'] });
  const from = (await entry(page, 'note0').boundingBox())!, popup = (await results.boundingBox())!;
  await page.mouse.move(from.x + 30, from.y + from.height / 2); await page.mouse.down(); await page.mouse.move(from.x + 45, from.y + from.height / 2 + 10, { steps: 4 });
  await page.mouse.move(popup.x + popup.width / 2, popup.y + popup.height - 4, { steps: 6 }); await page.mouse.move(popup.x + popup.width / 2 + 1, popup.y + popup.height - 4);
  await expect.poll(() => results.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape'); await page.mouse.up(); await library(page);
  await expect(menu(page).getByRole('textbox')).toHaveValue('Note'); await expect(entry(page, 'note0')).toHaveAttribute('aria-selected', 'true');
  expect(await results.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect((await readLibrary(page)).activeId).toBe('a'); expect((await readLibrary(page)).imported.find(doc => doc.id === 'note0')?.lastOpened).toBeUndefined();
});

test('supplement: same-name document drop into source whitespace navigates and retains the CRLF dirty source', async ({ page }, testInfo) => {
  await seed(page, 'zh-CN', false, false, false, true); await clickAction(page, '源码编辑');
  const source = page.locator('.cm-content'); await source.focus(); await source.press('Control+End'); await page.keyboard.insertText('Additional retained source input.');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved'); const before = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft;
  await page.evaluate(() => { const drops: unknown[] = []; Object.assign(window, { sourceDropTrace: drops }); window.addEventListener('drop', event => { const data = (event as DragEvent).dataTransfer; if (data?.types.includes('application/x-moonreader-library')) drops.push({ trusted: event.isTrusted, target: (event.target as HTMLElement).className, payload: data.getData('application/x-moonreader-library') }); }, true); });
  await library(page); await dragEntryTo(page, 'b', source);
  const observation = await page.evaluate(async ({ editorUrl }) => { const editor = await import(/* @vite-ignore */ editorUrl); return { drops: (window as unknown as { sourceDropTrace: unknown[] }).sourceDropTrace, activeEditor: editor.activeEditorDocument(), busy: editor.editorBusy('a'), view: document.querySelector('main')?.getAttribute('data-view'), panels: document.querySelector('.document-panels')?.className, error: document.querySelector('.editor-error')?.textContent }; }, { editorUrl: moduleUrl('editor-session') });
  await writeFile(testInfo.outputPath('source-drop-observation.json'), JSON.stringify(observation, null, 2));
  await testInfo.attach('source-drop-observation', { path: testInfo.outputPath('source-drop-observation.json'), contentType: 'application/json' });
  expect(observation.drops).toHaveLength(1);
  await expect(page.locator('article:visible h1')).toHaveAttribute('id', 'beta');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(before);
  expect((await readLibrary(page)).activeId).toBe('b');
});

test('supplement: body text selection moves as text while document identity drag navigates instead of inserting', async ({ page }, testInfo) => {
  await seed(page); await clickAction(page, '全文编辑'); const editor = page.locator('.ProseMirror');
  await editor.fill('Drag this text then keep the tail.'); await expect(editor).toContainText('Drag this text then keep the tail.');
  await page.evaluate(() => { const trace: unknown[] = []; Object.assign(window, { bodyTextDragTrace: trace }); for (const type of ['dragstart', 'drop']) window.addEventListener(type, event => { const data = (event as DragEvent).dataTransfer; trace.push({ type, trusted: event.isTrusted, types: data ? [...data.types] : [], text: data?.getData('text/plain') }); }, true); });
  const points = await editor.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT); let node = walker.nextNode(); while (node && !node.textContent?.startsWith('Drag this text')) node = walker.nextNode(); if (!node) throw new Error('Text node missing');
    const selected = document.createRange(); selected.setStart(node, 0); selected.setEnd(node, 4); const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(selected);
    const from = selected.getBoundingClientRect(); const end = document.createRange(); end.setStart(node, node.textContent!.length); end.collapse(true); const to = end.getBoundingClientRect();
    return { from: { x: from.x + from.width / 2, y: from.y + from.height / 2 }, to: { x: to.x + 1, y: to.y + to.height / 2 } };
  });
  await page.mouse.move(points.from.x, points.from.y); await page.mouse.down(); await page.mouse.move(points.from.x + 12, points.from.y + 8, { steps: 4 }); await page.mouse.move(points.to.x, points.to.y, { steps: 8 }); await page.mouse.move(points.to.x + 1, points.to.y); await page.mouse.up();
  await expect.poll(() => editor.textContent()).toMatch(/^\s*this text then keep the tail\.Drag\s*$/);
  const trace = await page.evaluate(() => (window as unknown as { bodyTextDragTrace: { type: string; trusted: boolean; types: string[] }[] }).bodyTextDragTrace);
  await testInfo.attach('body-text-drag-trace', { body: JSON.stringify(trace, null, 2), contentType: 'application/json' });
  expect(trace.some(event => event.type === 'drop' && event.trusted && event.types.includes('text/plain') && !event.types.includes('application/x-moonreader-library'))).toBe(true);
  await expect(page.locator('main')).toHaveAttribute('data-find-document', 'a');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved'); const moved = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!.draft;
  await library(page); await dragEntryTo(page, 'b', editor);
  await expect(page.locator('article:visible h1')).toHaveAttribute('id', 'beta'); expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(moved);
});

test('supplement: structured original, draft and review surfaces reject implicit document replacement', async ({ page }) => {
  await page.route('**/__drag-structured__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Structured drag fixture</title>' })); await page.goto('/__drag-structured__');
  await page.evaluate(async ({ fixtureUrl, storageUrl }) => {
    const { mainLibraryFixture } = await import(/* @vite-ignore */ fixtureUrl); const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl); const { snapshot, resources } = await mainLibraryFixture();
    const storage = new ReaderStorage(); await storage.load(); await storage.saveWithResources({ ...snapshot, imported: [...snapshot.imported, { id: 'b', name: 'Beta.md', content: '# Beta', origin: '本地导入', addedAt: 2 }], workspace: { folders: [], roots: [], expanded: ['library'], sort: 'import' }, settings: { locale: 'zh-CN', followSystemTheme: false, theme: 'light' }, panels: { left: false } }, resources); storage.close();
  }, { fixtureUrl: '/@fs/' + path.resolve('tests/support/main-library-fixture.ts').replace(/\\/g, '/'), storageUrl: moduleUrl('reader-storage') });
  await page.goto('/'); await expect(page.locator('.structured-proofreading-workspace')).toBeVisible(); await expect(page.locator('.original-page-image img')).toBeVisible(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.getByRole('button', { name: '待核列表', exact: true }).click(); await expect(page.locator('.structured-review-list')).toBeVisible(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const before = (await readLibrary(page)).imported.find(doc => doc.id === 'material-1')!;
  for (const selector of ['.structured-original-pane', '.structured-draft-body', '.structured-review-list']) { await library(page); await dragEntryTo(page, 'b', page.locator(selector)); await expect(page.locator('.structured-proofreading-workspace')).toBeVisible(); expect((await readLibrary(page)).activeId).toBe('material-1'); }
  const after = (await readLibrary(page)).imported.find(doc => doc.id === 'material-1')!;
  expect(after.structured).toEqual(before.structured); expect(after.recognition).toEqual(before.recognition);
  await expect(page.locator('[data-structured-block="cell-c-text"]')).toContainText('未保存人工稿');
});

test('supplement: floating and modal overlays refuse document drops without penetrating to the covered body', async ({ page }) => {
  await seed(page); const before = (await readLibrary(page)).imported;
  await page.locator('#document-aux-bookmarks').click(); await expect(page.locator('#reading-context')).toBeVisible();
  await library(page); await dragEntryTo(page, 'b', page.locator('#reading-context'));
  expect((await readLibrary(page)).activeId).toBe('a'); expect((await readLibrary(page)).imported).toEqual(before);
  if (await page.locator('#reading-context').isVisible()) await page.locator('#reading-context').getByRole('button', { name: '关闭书签', exact: true }).click();
  await page.getByRole('button', { name: '阅读设置', exact: true }).click(); await expect(page.locator('.settings-window')).toBeVisible();
  const transfer = await internalTransfer(page, 'b'); await page.locator('.settings-window').dispatchEvent('drop', { dataTransfer: transfer }); await transfer.dispose();
  expect((await readLibrary(page)).activeId).toBe('a'); expect((await readLibrary(page)).imported).toEqual(before); await expect(page.locator('.settings-window')).toBeVisible();
  const behind = await internalTransfer(page, 'b'); await page.locator('.reading-stage article').dispatchEvent('drop', { dataTransfer: behind }); await behind.dispose();
  expect((await readLibrary(page)).activeId).toBe('a'); await expect(page.locator('.settings-window')).toBeVisible();
});

test('supplement: composition blocks document navigation without ending the composition or losing resumed input', async ({ page }, testInfo) => {
  await seed(page); await clickAction(page, '源码编辑'); const source = page.locator('.cm-content'); await source.focus();
  const before = (await readLibrary(page)).imported;
  await source.dispatchEvent('compositionstart', { data: '中' });
  await expect.poll(() => page.evaluate(async url => { const editor = await import(/* @vite-ignore */ url); return editor.editorBusy('a'); }, moduleUrl('editor-session'))).toBe('composition');
  const transfer = await internalTransfer(page, 'b'); await source.dispatchEvent('drop', { dataTransfer: transfer }); await transfer.dispose();
  expect((await readLibrary(page)).activeId).toBe('a'); expect((await readLibrary(page)).imported).toEqual(before);
  await expect(page.locator('.notice')).toHaveText('当前操作尚未完成，请结束输入或关闭对话框后重试。');
  const observation = await page.evaluate(async url => { const editor = await import(/* @vite-ignore */ url); return { busy: editor.editorBusy('a'), editor: editor.activeEditorDocument(), feedback: document.querySelector('.notice')?.textContent }; }, moduleUrl('editor-session'));
  await testInfo.attach('composition-drop-observation', { body: JSON.stringify(observation, null, 2), contentType: 'application/json' }); expect(observation.busy).toBe('composition');
  await source.dispatchEvent('compositionend', { data: '' }); await source.press('ArrowRight'); await source.press('Control+End'); await page.keyboard.insertText('输入续接');
  await expect(source).toContainText('输入续接'); await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('输入续接');
});

test('supplement: navigation storage failure preserves current source, identity and draft and permits later input', async ({ page }) => {
  await seed(page); await clickAction(page, '源码编辑'); const source = page.locator('.cm-content'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await library(page);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const before = (await readLibrary(page)).imported;
  await page.evaluate(async url => {
    const { ReaderStorage } = await import(/* @vite-ignore */ url); const save = ReaderStorage.prototype.save;
    const fixture = { calls: 0, restore: () => { ReaderStorage.prototype.save = save; } }; Object.assign(window, { navigationFailureFixture: fixture });
    ReaderStorage.prototype.save = async function() { fixture.calls++; throw new DOMException('Injected navigation storage failure', 'QuotaExceededError'); };
  }, moduleUrl('reader-storage'));
  await dragEntryTo(page, 'b', source);
  await expect.poll(() => page.evaluate(() => (window as unknown as { navigationFailureFixture: { calls: number } }).navigationFailureFixture.calls)).toBeGreaterThan(0);
  await expect(page.locator('.editor-error')).toBeVisible(); await expect(source).toContainText('Retained manual draft.'); expect((await readLibrary(page)).activeId).toBe('a'); expect((await readLibrary(page)).imported).toEqual(before);
  await page.evaluate(() => (window as unknown as { navigationFailureFixture: { restore: () => void } }).navigationFailureFixture.restore());
  await source.focus(); await source.press('Control+End'); await page.keyboard.insertText(' Resume after failure.');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toContain('Resume after failure.'); expect((await readLibrary(page)).activeId).toBe('a');
});

test('supplement: startup zero-coordinate dragleave clears presentation but keeps identity until the trusted final drop', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await seed(page, 'zh-CN', false, false, false, true); await clickAction(page, '源码编辑'); await library(page);
  await dragEntryTo(page, 'b', page.locator('.cm-content'), async () => {
    await expect.poll(() => page.evaluate(async url => { const drag = await import(/* @vite-ignore */ url); return drag.documentDragItems().length; }, moduleUrl('document-drag'))).toBe(1);
    const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('application/x-moonreader-library', ''); return data; });
    await page.locator('.reading-stage').dispatchEvent('dragleave', { dataTransfer: transfer, clientX: 0, clientY: 0, relatedTarget: null, buttons: 0 }); await transfer.dispose();
    expect(await page.evaluate(async url => { const drag = await import(/* @vite-ignore */ url); return drag.documentDragItems(); }, moduleUrl('document-drag'))).toEqual([{ kind: 'doc', id: 'b' }]);
    expect(await menu(page).evaluate(element => element.matches('[data-expanded=true]'))).toBe(true);
  });
  await expect(page.locator('article:visible h1')).toHaveAttribute('id', 'beta');
  expect(await page.evaluate(async url => { const drag = await import(/* @vite-ignore */ url); return drag.documentDragItems(); }, moduleUrl('document-drag'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('supplement: removing a delayed drop target rejects its late read without navigating or restoring the removed identity', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: { data: unknown }) => void>(), held: HeldSourceRead[] = [];
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    let mock: NativeSourceMock;
    Object.assign(window, { removedTargetReads: held, chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        mock ??= window.createNativeSourceMock({ emit, resolveDocument: request => ({ name: 'late1.md', content: '# Removed late target', filePath: request.path!, assetRoot: 'D:/Late', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }), hold: request => request.path === 'D:/Late/late1.md', onHold: read => held.push(read) });
        if (mock.handle(wire) || !wire.startsWith('file:')) return;
        const request = JSON.parse(wire.slice(5));
        if (request.operation === 'stat') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'v1' } }));
      },
    } } });
  });
  await seed(page, 'zh-CN', true); const original = (await readLibrary(page)).imported.find(doc => doc.id === 'a')!;
  await library(page); await dragEntryTo(page, 'late1', page.locator('.reading-stage article'));
  await expect.poll(() => page.evaluate(() => (window as unknown as { removedTargetReads: HeldSourceRead[] }).removedTargetReads.length)).toBe(1);
  await library(page); await page.locator('[data-row-key="d:late1"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除', exact: true }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(page.locator('[data-row-key="d:late1"]')).toHaveCount(0);
  expect((await readLibrary(page)).imported.some(doc => doc.id === 'late1')).toBe(false);
  await page.evaluate(() => (window as unknown as { removedTargetReads: HeldSourceRead[] }).removedTargetReads[0].complete(undefined, { allowLateSuccess: true }));
  await expect(page.locator('.editor-error')).toBeVisible();
  await expect(page.locator('article h1')).toHaveAttribute('id', 'alpha');
  expect((await readLibrary(page)).activeId).toBe('a');
  expect((await readLibrary(page)).imported.some(doc => doc.id === 'late1')).toBe(false);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(original.draft);
});
