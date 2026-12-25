import { clickAction } from './support/actions';
import { test, expect, type Page } from '@playwright/test';
import { parseVisualMarkdown, serializeVisualMarkdown } from '../lib/visual-markdown';
import { readLibrary } from './support/storage';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';

test('visual conversion preserves untouched source and special syntax when another block changes', () => {
  const source = '---\r\ntitle: Example\r\n---\r\n\r\n# Heading\r\n\r\nEditable text\r\n\r\n$$x^2$$\r\n\r\n```mermaid\r\ngraph LR\r\nA-->B\r\n```\r\n\r\nFootnote[^1]\r\n\r\n[^1]: original note\r\n';
  const initial = parseVisualMarkdown(source);
  expect(serializeVisualMarkdown(initial.doc, initial)).toBe(source);
  const changed = initial.doc.content.content.map(node => node.type.name === 'heading' ? node.type.create(node.attrs, initial.doc.type.schema.text('Updated')) : node);
  const result = serializeVisualMarkdown(initial.doc.type.create(null, changed), initial);
  expect(result).toBe(source.replace('# Heading', '# Updated'));
});

test('同段改字保留中文链接和图片的原始写法，主动换地址仍然生效', () => {
  const encoded = encodeURIComponent('清单') + '.md';
  const source = '每次先录。[素材清单](清单.md "索引")、[同址](' + encoded + ')、![图](../图/站台.png)和[章](#站台的钟)。\r\n';
  const initial = parseVisualMarkdown(source);
  const paragraph = initial.doc.firstChild!;
  const children = paragraph.content.content;
  const schema = initial.doc.type.schema;
  const changed = (replace: boolean) => {
    const content = children.map(node => {
      const link = node.marks.find(mark => mark.type === schema.marks.link);
      if (!link || node.text !== '素材清单') return node;
      expect(link.attrs.href).toBe(encoded);
      return replace ? node.mark([link.type.create({ ...link.attrs, href:'new.md' })]) : node;
    });
    const edited = paragraph.type.create(paragraph.attrs, [schema.text('真机校对'), ...content]);
    return serializeVisualMarkdown(initial.doc.type.create(null, edited), initial);
  };
  expect(changed(false)).toBe('真机校对'+source);
  expect(changed(true)).toBe('真机校对'+source.replace('(清单.md', '(new.md'));
});

test('table cells retain text and serialize edits to Markdown', () => {
  const source = '| Name | Value |\n| --- | --- |\n| Alpha | **Bold** |\n';
  const initial = parseVisualMarkdown(source);
  expect(initial.doc.firstChild?.type.name).toBe('table');
  expect(initial.doc.textContent).toBe('NameValueAlphaBold');
  expect(serializeVisualMarkdown(initial.doc, initial)).toBe(source);
});

test('document switching keeps independent visual undo histories', async ({ page }) => {
  await open(page, '# First\n\nFirst paragraph.');
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.locator('p').click(); await editor.press('End'); await editor.press('!');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second\n\nSecond paragraph.') });
  await clickAction(page, '全文编辑');
  await expect(editor.locator('h1')).toHaveText('Second');
  await editor.locator('p').click(); await editor.press('End'); await editor.press('?');
  await page.getByRole('button', { name: '切换文档', exact: true }).click();
  await page.locator('#document-library .library-search input').fill('visual-test.md');
  await page.locator('#document-library .doc-card').getByText('visual-test.md', { exact: true }).click();
  await clickAction(page, '全文编辑');
  await expect(editor.locator('p')).toHaveText('First paragraph.!');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('p')).toHaveText('First paragraph.');
  await page.getByRole('button', { name: '切换文档', exact: true }).click();
  await page.locator('#document-library .library-search input').fill('second.md');
  await page.locator('#document-library .doc-card').getByText('second.md', { exact: true }).click();
  await clickAction(page, '全文编辑');
  await expect(editor.locator('p')).toHaveText('Second paragraph.?');
});

test('visual links and image selection serialize to Markdown', async ({ page }) => {
  await page.route('**/test-image.png', route => route.fulfill({ path: 'public/branding/app-48.png' }));
  await open(page, '# Links\n\nExample text');
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.locator('p').click(); await editor.press('Home'); await editor.press('Shift+End');
  await page.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByRole('menuitem', { name: '插入链接', exact: true }).click();
  await page.getByLabel('地址', { exact: true }).fill('https://example.com');
  await page.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com');
  await editor.press('End'); await editor.press('Enter');
  await page.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByRole('menuitem', { name: '插入图片', exact: true }).click();
  await page.getByLabel('地址', { exact: true }).fill('test-image.png');
  await page.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('![](test-image.png)');
  await editor.locator('img[src]').click();
  await expect(editor.locator('[data-image-shell]:has(img[src])')).toHaveClass(/ProseMirror-selectednode/);
  await page.getByRole('button', { name: '删除所选图片', exact: true }).click();
  await expect(editor.locator('img[src]')).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('[Example text](https://example.com)');
});

async function open(page: Page, content: string) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'visual-test.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await expect(page.locator('.reader-scroll:not([hidden]) h1')).toBeVisible();
}

test('save completion during Chinese composition never splits a single undo', async ({ page }) => {
  await installSaveRecoveryNative(page, 'normal');
  await page.addInitScript(() => {
    const imported = [{ id: 'composition', name: 'composition.md', origin: '本地导入', addedAt: 1,
      content: '# Original\r\n', filePath: 'D:/composition.md', assetRoot: 'D:/', fileVersion: 'v1',
      encoding: 'utf-8', lineEnding: 'crlf', fileKind: 'markdown' }];
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'composition' }));
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.evaluate(() => {
    const bridge = (window as unknown as SaveUiWindow).saveRecoveryNative;
    bridge.beforeReply = () => new Promise<void>(resolve => {
      window.addEventListener('release-save', () => resolve(), { once: true });
    });
  });
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.locator('h1').click(); await editor.press('End'); await editor.press('!');
  await editor.press('Control+s');
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as SaveUiWindow).saveRecoveryNative.submitted)).toBe('# Original!\r\n');
  await editor.locator('h1').click(); await editor.press('Home');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  await expect(editor).toContainText('zhongwen');
  await page.evaluate(() => window.dispatchEvent(new Event('release-save')));
  await expect.poll(async () => (await readLibrary(page)).imported[0].content).toBe('# Original!\r\n');
  await cdp.send('Input.insertText', { text: '中文输入' });
  await expect(editor).toContainText('中文输入Original!');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('h1')).toHaveText('Original!');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('h1')).toHaveText('Original');
});

test('same-page editing, formatting, undo, mode switch and persisted draft', async ({ page }) => {
  const source = '# Document\r\n\r\nEditable text\r\n\r\n$$x^2$$\r\n';
  await open(page, source);
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await expect(editor.locator('h1')).toHaveText('Document');
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await editor.locator('p').first().click(); await editor.press('End'); await editor.press('!');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(source.replace('Editable text', 'Editable text!'));
  await editor.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await editor.press('Control+y');
  await clickAction(page, '返回阅读');
  await expect(page.locator('.reader-scroll:not([hidden])')).toContainText('Editable text!');
  await clickAction(page, '全文编辑');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await editor.locator('p').first().click(); await editor.press('Home'); await editor.press('Shift+End');
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('Editable text');
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(editor.locator('strong').first()).toContainText('Editable');
  await page.reload();
  await expect.poll(async () => (await readLibrary(page)).imported[0]?.draft).toContain('**Editable text**');
});

test('visual table editing and special block dialog preserve other content', async ({ page }) => {
  await open(page, '# Table\n\n| Name | Value |\n| --- | --- |\n| Alpha | Beta |\n\n$$x^2$$\n');
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.locator('td').first().click(); await editor.press('End'); await editor.press('!');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('| Alpha! | Beta |');
  await editor.locator('.preserved-markdown').hover();
  await page.getByRole('button', { name: '修改此内容', exact: true }).click();
  await page.getByRole('textbox', { name: '此内容的 Markdown' }).fill('$$y^2$$\n');
  await page.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('$$y^2$$');
  await clickAction(page, '返回阅读');
  await expect(page.locator('.reader-scroll:not([hidden]) .katex')).toBeVisible();
});
