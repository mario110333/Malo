import { expect, test, type Page } from '@playwright/test';
import { EditorState, type Transaction } from '@codemirror/state';
import { history, isolateHistory, redo, undo } from '@codemirror/commands';
import { preserveSource, rawSource, setHandoffSource } from '../lib/editor-history';
import { visualSourceBlockAtLine, visualSourceBlocks } from '../lib/editing-viewport';
import { mapVisualTextSelection, parseVisualMarkdown } from '../lib/visual-markdown';
import {
  cancelEditorSwitch,
  createEditorSwitchTicket,
  failEditorSwitch,
  getEditorHistorySeed,
  getEditorState,
  markEditorReady,
  pendingSwitchSelection,
  pruneEditorSessions,
  registerEditorSession,
  saveEditorState,
  seedEditorHistory,
  settleEditorInput,
  waitForEditorSwitch,
} from '../lib/editor-session';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';

async function openSessionDocument(page: Page, source: string) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({
    name: 'b4-session.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(source),
  });
  await expect.poll(async () => (await readLibrary(page)).imported?.find(doc => doc.name === 'b4-session.md')?.content).toBe(source);
  await expect(page.getByRole('button', { name: '切换文档', exact: true })).toContainText('b4-session.md');
}

const toggleSourceView = async (page: Page) => clickAction(page, await page.locator('.cm-content').isVisible() ? '全文编辑' : '源码编辑');

test('switching editors keeps the caret and selected words on the second matching line', async ({ page }) => {
  const sentence = '值班记录写明，周五在 16:30 完成交接。';
  const source = ['# 手记', sentence, '## 返程', sentence].join('\r\n\r\n');
  await openSessionDocument(page, source);
  const second = page.locator('article:visible p').nth(1);
  await second.click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.press('End');
  await toggleSourceView(page);
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  const lines = page.locator('.cm-line');
  await expect(lines.first()).toHaveText('# 手记');
  await expect(lines.nth(2)).toHaveText(sentence);
  await expect(lines.nth(6)).toHaveText(sentence + '****');
  await page.keyboard.press('Control+z');
  await expect(lines.nth(6)).toHaveText(sentence);
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+ArrowLeft');
  await toggleSourceView(page);
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('。');
  await page.keyboard.insertText('！');
  await expect(second).toHaveText(sentence.slice(0, -1) + '！');
  await page.keyboard.press('Control+z');
  await expect(second).toHaveText(sentence);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await toggleSourceView(page);
  await expect(page.locator('.cm-content')).toBeFocused();
  await page.keyboard.insertText('新');
  await expect(lines.nth(6)).toHaveText('新' + sentence.slice(1));
  await expect(lines.nth(2)).toHaveText(sentence);
  await page.keyboard.press('Control+z');
  await expect(lines.nth(6)).toHaveText(sentence);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toBeUndefined();
});

test('source labels and long names stay above scrolling line numbers in single, compact and comparison views', async ({ page }) => {
  await page.setViewportSize({ width: 952, height: 592 });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const name = '沿岸巡检工作手册及交接清单（值班、登记、特别事项和负责人签字）'.repeat(4) + '.md';
  const source = Array.from({ length: 680 }, (_, i) => `第 ${i + 1} 行`).join('\n');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    { name, mimeType: 'text/markdown', buffer: Buffer.from(source) },
    { name: '参考.md', mimeType: 'text/markdown', buffer: Buffer.from('另一份记录') },
  ]);
  await expect(page.locator('article:visible')).toContainText('第 586 行');
  const check = async () => {
    const head = page.locator('.source-object-head:visible');
    await expect(head).toBeVisible();
    await expect(head.locator('span')).toHaveText(name);
    const scroll = page.locator('.cm-scroller:visible');
    await expect(scroll).toBeVisible();
    await scroll.evaluate(e => { e.scrollTop = e.scrollHeight * 0.85; });
    await expect.poll(() => head.evaluate(header => {
      const file = header.querySelector('span')!;
      const scroller = header.parentElement!.querySelector('.cm-scroller')!;
      const rect = header.getBoundingClientRect(), body = scroller.getBoundingClientRect();
      const label = file.getBoundingClientRect();
      const first = [...scroller.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find(element => {
        const row = element.getBoundingClientRect();
        return getComputedStyle(element).visibility === 'visible' && row.top >= body.top && row.bottom <= body.bottom;
      });
      if (!first || Number(first.textContent) <= 1) return false;
      const row = first.getBoundingClientRect();
      return rect.bottom <= body.top + 0.5 && label.top >= rect.top && label.bottom <= rect.bottom &&
        label.right <= rect.right && getComputedStyle(file).textOverflow === 'ellipsis' &&
        first.contains(document.elementFromPoint(row.right - 8, row.top + row.height / 2));
    })).toBe(true);
  };
  await toggleSourceView(page);
  await check();
  const preview = page.getByRole('button', { name: '源码预览', exact: true });
  await preview.click();
  await page.setViewportSize({ width: 480, height: 360 });
  const tabs = page.locator('.source-compact-tabs');
  await expect(tabs).toBeVisible();
  await check();
  const tabBottom = await tabs.evaluate(e => e.getBoundingClientRect().bottom);
  expect(await page.locator('.source-object-head:visible').evaluate(e => e.getBoundingClientRect().top)).toBeGreaterThanOrEqual(tabBottom);
  await tabs.getByRole('tab', { name: '预览', exact: true }).click();
  await expect(page.locator('.reader-scroll:visible')).toContainText('第 586 行');
  await expect.poll(() => page.locator('.preview-object-head:visible').evaluate((head, top) => {
    const rect = head.getBoundingClientRect();
    return top <= rect.top && rect.bottom <= head.nextElementSibling!.getBoundingClientRect().top;
  }, tabBottom)).toBe(true);
  await tabs.getByRole('tab', { name: '源码', exact: true }).click();
  await preview.click();
  await toggleSourceView(page);
  await page.setViewportSize({ width: 1220, height: 710 });
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('[data-side=right] article')).toContainText('另一份记录');
  await toggleSourceView(page);
  await check();
});

test('single document switches views without a background editor or draft rewrite and releases preview mapping', async ({ page }) => {
  const source = '---\r\ntitle: 星\r\n---\r\n\r\n# Header\r\n\r\nPlain text\r\n\r\n<custom untouched>\rLast line\n';
  await openSessionDocument(page, source);
  await clickAction(page, '全文编辑');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  await toggleSourceView(page);
  await expect(page.getByRole('button', { name: '返回正文', exact: true })).toBeVisible();
  await expect(page.locator('.cm-editor')).toHaveCount(1);
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect(page.locator('.document-panels')).toHaveClass(/mode-split/);
  await expect(page.locator('.cm-preview-viewport').first()).toBeAttached();
  await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect(page.locator('.document-panels')).toHaveClass(/mode-edit/);
  await expect(page.locator('.cm-preview-viewport')).toHaveCount(0);
  await toggleSourceView(page);
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  const document = (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md');
  expect(document?.content).toBe(source);
  expect(document?.draft).toBeUndefined();
});

test('returning from a source edit makes the first visual undo and redo restore exact drafts', async ({ page }) => {
  const source = '# Header\r\n\r\nPlain text\r\n\r\n<custom untouched>\r';
  await openSessionDocument(page, source);
  await clickAction(page, '全文编辑');
  const visual = page.locator('.ProseMirror');
  const paragraph = visual.locator('p').filter({ hasText: 'Plain text' });
  await paragraph.click();
  await paragraph.press('End');
  await page.keyboard.insertText(' VISUAL');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toContain('Plain text VISUAL');
  const visualDraft = (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')!.draft!;
  expect(visualDraft).toContain('<custom untouched>\r');
  await toggleSourceView(page);
  await expect(page.locator('.cm-editor')).toHaveCount(1);
  const sourceEditor = page.locator('.cm-content');
  await sourceEditor.click();
  await sourceEditor.press('Control+End');
  await page.keyboard.insertText('\nSOURCE_EDIT');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toContain('SOURCE_EDIT');
  const sourceDraft = (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')!.draft!;
  await toggleSourceView(page);
  await expect(visual).toHaveCount(1);
  await visual.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toBe(visualDraft);
  await visual.press('Control+y');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toBe(sourceDraft);
});

test('unfinished input rejects preparation while the source editor keeps focus and draft', async ({ page }) => {
  const source = '# Header\n\nSafe draft\n';
  await openSessionDocument(page, source);
  await clickAction(page, '全文编辑');
  await toggleSourceView(page);
  const content = page.locator('.cm-content');
  await content.click();
  await content.press('Control+End');
  await page.keyboard.insertText(' unchanged');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toContain('unchanged');
  const document = (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')!;
  const before = document.draft!;
  const result = await page.evaluate(async ({ id, value }) => {
    const resources = performance.getEntriesByType('resource').map(entry => entry.name);
    const preparedPath = resources.find(name => name.includes('/components/prepared-editors.tsx'));
    const sessionPath = resources.find(name => name.includes('/lib/editor-session.ts'));
    if (!preparedPath || !sessionPath) throw new Error('编辑器模块尚未加载');
    const { prepareEditorSwitch } = await import(preparedPath);
    const { registerEditorSession } = await import(sessionPath);
    // An in-progress IME or image transaction reports busy through the same lease.
    const unregister = registerEditorSession('source', id, {
      snapshot: () => ({ value, save: () => {} }),
      busy: () => 'composition',
    });
    try {
      return await prepareEditorSwitch({ documentId: id, documentIds: [id], from: 'source', to: 'visual', value });
    } finally {
      unregister();
    }
  }, { id: document.id, value: before });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toContain('输入尚未提交');
  await expect(page.locator('.cm-editor')).toHaveCount(1);
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  expect((await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft).toBe(before);
});

test('visual and source handoff follows the visible section in both directions', async ({ page }) => {
  const source = Array.from({ length: 60 }, (_, index) => `## Section ${index + 1}\n\nParagraph ${index + 1} with a [link](https://example.com).\n\n`).join('');
  await openSessionDocument(page, source);
  await clickAction(page, '全文编辑');
  const section = page.locator('.visual-editor h2').filter({ hasText: 'Section 40' });
  await section.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await toggleSourceView(page);
  const sourceSection = page.locator('.cm-line').filter({ hasText: 'Section 40' });
  await expect(sourceSection).toBeInViewport();
  await page.locator('.cm-content').click();
  await page.locator('.cm-content').press('Control+End');
  const visibleSection = await page.locator('.cm-scroller').evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const headings = [...element.querySelectorAll<HTMLElement>('.cm-line')];
    const visible = headings.find(line => {
      const box = line.getBoundingClientRect();
      return /Section \d+/.test(line.textContent ?? '') && box.bottom > bounds.top && box.top < bounds.bottom;
    });
    return Number(visible?.textContent?.match(/Section (\d+)/)?.[1] ?? 0);
  });
  expect(visibleSection).toBeGreaterThan(40);
  await toggleSourceView(page);
  const visualScroll = page.locator('.visual-scroll');
  await expect.poll(async () => visualScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('.visual-editor h2').filter({ hasText: `Section ${visibleSection}` })).toBeInViewport();
});

test('visual entry keeps its passage when an image above it finishes loading', async ({ page }) => {
  let releaseImage!: () => void;
  const delayed = new Promise<void>(resolve => { releaseImage = resolve; });
  await page.route('https://b4-image.test/slow.svg', async route => {
    await delayed;
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="gray"/></svg>',
    });
  });
  const source = '# Image position\n\n![delayed](https://b4-image.test/slow.svg)\n\n' +
    Array.from({ length: 45 }, (_, index) => `## Section ${index + 1}\n\nParagraph ${index + 1}.\n\n`).join('');
  await openSessionDocument(page, source);
  const readingTarget = page.locator('.document-panels .reader-scroll h2').filter({ hasText: 'Section 20' });
  await readingTarget.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await readingTarget.click();
  const target = page.locator('.visual-editor h2').filter({ hasText: 'Section 20' });
  await expect(target).toBeInViewport();
  const before = (await target.boundingBox())!.y;
  releaseImage();
  await page.locator('.visual-editor img[alt="delayed"]').evaluate(async image => { await (image as HTMLImageElement).decode(); });
  await expect.poll(async () => Math.abs((await target.boundingBox())!.y - before)).toBeLessThan(10);
  const root = page.locator('.visual-scroll');
  const earlierTop = await root.evaluate(element => element.scrollTop);
  await root.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => root.evaluate(element => element.scrollTop)).toBeGreaterThan(earlierTop + 100);
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect.poll(async () => root.evaluate(element => element.scrollTop)).toBeGreaterThan(earlierTop + 100);
});

test('cross-engine source handoff keeps exact mixed newlines and a first undo boundary', () => {
  const original = '---\r\ntitle: 星\r\n---\r\n\r\n<custom>\rbody\n';
  const changed = '---\r\ntitle: 星\r\n---\r\n\r\n<custom>\rbody edited\n';
  let state = EditorState.create({
    doc: original.replace(/\r\n|\r/g, '\n'),
    extensions: [history(), preserveSource(original)],
  });
  const dispatch = (transaction: Transaction) => { state = transaction.state; };
  const from = state.doc.toString().indexOf('body') + 4;
  dispatch(state.update({
    changes: { from, insert: ' edited' },
    effects: setHandoffSource.of(changed),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.handoff',
  }));
  expect(state.field(rawSource)).toBe(changed);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(original);
  expect(redo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(changed);
});

test('newline-only handoff remains undoable without a document text change', () => {
  let state = EditorState.create({ doc: 'one\ntwo', extensions: [history(), preserveSource('one\r\ntwo')] });
  const dispatch = (transaction: Transaction) => { state = transaction.state; };
  dispatch(state.update({
    effects: setHandoffSource.of('one\ntwo'),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.handoff',
  }));
  expect(state.field(rawSource)).toBe('one\ntwo');
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe('one\r\ntwo');
  expect(redo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe('one\ntwo');
});

test('session cache isolates document identities and clears removed documents', () => {
  pruneEditorSessions(['b4-left', 'b4-right']);
  saveEditorState('source', 'b4-left', 'left', { marker: 'left' });
  saveEditorState('visual', 'b4-right', 'right', { marker: 'right' });
  seedEditorHistory('visual', 'b4-left', 'left', 'before-left');
  expect(getEditorState<{ marker: string }>('source', 'b4-left')?.state.marker).toBe('left');
  expect(getEditorState('visual', 'b4-left')).toBeNull();
  expect(getEditorHistorySeed('visual', 'b4-left', 'left')).toBe('before-left');
  pruneEditorSessions(['b4-right']);
  expect(getEditorState('source', 'b4-left')).toBeNull();
  expect(getEditorHistorySeed('visual', 'b4-left', 'left')).toBeNull();
  expect(getEditorState<{ marker: string }>('visual', 'b4-right')?.state.marker).toBe('right');
});

test('a handoff maps an inline selection by block and excludes Markdown syntax and preserved blocks', () => {
  const raw = '---\r\ntitle: A\r\n---\r\n\r\n# 标题\r\n\r\n先读 **片段**\r\n\r\n先读 **片段**';
  const source = parseVisualMarkdown(raw);
  const offset = raw.replace(/\r\n/g, '\n').lastIndexOf('片段');
  const selection = { anchor: offset + 2, head: offset };
  const body = mapVisualTextSelection(source, source.doc, selection, 'source')!;
  expect(body.head).toBe(source.doc.content.size - 3);
  expect(source.doc.textBetween(body.head, body.anchor)).toBe('片段');
  expect(mapVisualTextSelection(source, source.doc, body, 'visual')).toEqual(selection);
  expect(mapVisualTextSelection(source, source.doc, { anchor: offset - 1, head: offset + 1 }, 'source')).toBeUndefined();
  expect(mapVisualTextSelection(source, source.doc, { anchor: 6, head: 6 }, 'source')).toBeUndefined();
});

test('list handoff maps repeated formatted text by item, keeping links and markup distinct', () => {
  const item = '交班 **16:30**，核对[交接表](#交接表)。';
  const raw = ['# 手记', '', '1. ' + item, '2. 返程', '   - ' + item, '   - ' + item, ''].join('\r\n');
  const source = parseVisualMarkdown(raw);
  const normalized = raw.replace(/\r\n/g, '\n');
  const body: number[] = [];
  source.doc.descendants((node, pos) => {
    if (node.isText && node.text === '16:30') body.push(pos);
  });
  expect(body).toHaveLength(3);
  const start = normalized.lastIndexOf('16:30');
  const time = { anchor: body[2] + 5, head: body[2] };
  const code = { anchor: start + 5, head: start };
  const map = (anchor: number, head: number) => mapVisualTextSelection(source, source.doc, { anchor, head }, 'source');
  expect(mapVisualTextSelection(source, source.doc, time, 'visual')).toEqual(code);
  expect(mapVisualTextSelection(source, source.doc, { anchor: body[2], head: body[2] }, 'visual')).toBeUndefined();
  expect(map(code.anchor, code.head)).toEqual(time);
  expect(map(start + 2, start + 2)).toEqual({ anchor: body[2] + 2, head: body[2] + 2 });
  const label = normalized.lastIndexOf('[交接表]') + 1;
  const link = map(label, label + 3)!;
  expect(source.doc.textBetween(link.anchor, link.head)).toBe('交接表');
  expect(mapVisualTextSelection(source, source.doc, link, 'visual')).toEqual({ anchor: label, head: label + 3 });
  const url = normalized.lastIndexOf('交接表');
  expect(map(url, url + 3)).toBeUndefined();
  expect(map(start - 1, start + 2)).toBeUndefined();
  expect(map(start, label + 3)).toBeUndefined();
  expect(mapVisualTextSelection(source, source.doc, { anchor: body[1], head: body[2] }, 'visual')).toBeUndefined();
  const changed = parseVisualMarkdown(raw.replace('16:30', '17:30'));
  expect(mapVisualTextSelection(source, changed.doc, code, 'source')).toBeUndefined();
  const numbered = parseVisualMarkdown('1. 1\n2. 2\n');
  const marker = { anchor: 0, head: 1 };
  expect(mapVisualTextSelection(numbered, numbered.doc, marker, 'source')).toBeUndefined();
  const digit = mapVisualTextSelection(numbered, numbered.doc, { anchor: 3, head: 4 }, 'visual');
  expect(digit).toBeUndefined();
});

test('list handoff keeps the second bold time selected and returns only the selected minutes', async ({ page }) => {
  const item = '- 交班 **16:30**，核对[交接表](#交接表)。';
  const raw = ['# 手记', '', item, item, '', '## 交接表', ''].join('\r\n');
  await openSessionDocument(page, raw);
  const time = page.locator('article:visible li strong').nth(1);
  await time.click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  const editor = page.locator('.ProseMirror');
  const target = editor.locator('li strong').nth(1);
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 7 });
  await page.mouse.up();
  const selection = () => page.evaluate(() => getSelection()?.toString());
  await expect.poll(selection).toBe('16:30');
  await toggleSourceView(page);
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect.poll(selection).toBe('16:30');
  await page.keyboard.insertText('16:45');
  await expect(page.locator('.cm-line').nth(2)).toHaveText(item);
  await expect(page.locator('.cm-line').nth(3)).toHaveText(item.replace('30', '45'));
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await toggleSourceView(page);
  await expect(editor).toBeFocused();
  await expect.poll(selection).toBe('45');
  await expect(target).toHaveText('16:45');
  await page.keyboard.insertText('55');
  await expect(target).toHaveText('16:55');
  await expect(editor.locator('li strong').first()).toHaveText('16:30');
  await expect(editor.locator('li a').nth(1)).toHaveText('交接表');
  await page.keyboard.press('Control+z');
  await expect(target).toHaveText('16:45');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'b4-session.md')?.draft)
    .toBe(raw.replace('30**，核对[交接表](#交接表)。\r\n\r\n', '45**，核对[交接表](#交接表)。\r\n\r\n'));
});

test('switch readiness matches document, engine and latest draft', async () => {
  pruneEditorSessions(['b4-ready']);
  const unregister = registerEditorSession('source', 'b4-ready', {
    snapshot: () => ({ value: 'draft', save: () => {} }),
    busy: () => null,
  });
  expect((await settleEditorInput('source', 'b4-ready')).value).toBe('draft');
  const ticket = createEditorSwitchTicket('b4-ready', 'visual', 'draft');
  markEditorReady('visual', 'b4-ready', 'stale');
  markEditorReady('source', 'b4-ready', 'draft');
  markEditorReady('visual', 'b4-ready', 'draft');
  expect(await waitForEditorSwitch(ticket)).toBe(true);
  const range = { anchor: 3, head: 1 };
  const canceled = createEditorSwitchTicket('b4-ready', 'source', 'draft', range);
  expect(pendingSwitchSelection('source', 'b4-ready', 'draft')).toEqual(range);
  expect(pendingSwitchSelection('source', 'b4-right', 'draft')).toBeUndefined();
  expect(pendingSwitchSelection('source', 'b4-ready', 'stale')).toBeUndefined();
  expect(pendingSwitchSelection('visual', 'b4-ready', 'draft')).toBeUndefined();
  cancelEditorSwitch(canceled);
  expect(pendingSwitchSelection('source', 'b4-ready', 'draft')).toBeUndefined();
  expect(await waitForEditorSwitch(canceled)).toBe(false);
  const mountFailed = createEditorSwitchTicket('b4-ready', 'visual', 'draft');
  failEditorSwitch('visual', 'b4-ready');
  expect(await waitForEditorSwitch(mountFailed)).toBe(false);
  unregister();
});

test('visual block positions map Markdown source lines without rendered-text offsets', () => {
  const source = '# Heading\r\n\r\nA [link](https://example.com)\r\n\r\n| x | y |\r\n| - | - |\r\n| 1 | 2 |\r\n\r\n<custom>\rLast\n';
  const document = parseVisualMarkdown(source);
  const blocks = visualSourceBlocks(document);
  expect(blocks.map(block => block.startLine)).toEqual([1, 3, 5, 9]);
  expect(document.doc.childCount).toBe(blocks.length);
  expect(visualSourceBlockAtLine(blocks, 6).block.index).toBe(2);
  expect(visualSourceBlockAtLine(blocks, 9).block.index).toBe(3);
  expect(visualSourceBlockAtLine(blocks, 6).progress).toBeGreaterThan(0);
});
