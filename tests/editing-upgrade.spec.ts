import { test, expect, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
import {
  parseVisualMarkdown,
  serializeVisualMarkdown,
  visualSchema,
} from '../lib/visual-markdown';
import { EditorState } from 'prosemirror-state';
import { alignTableColumn, insertVisualTable } from '../lib/visual-commands';

async function open(page: Page, source = '# Heading\n\nEditable text\n') {
  await page.goto('/');
  await page
    .locator('input[data-open-files]')
    .setInputFiles({
      name: 'editing.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(source),
    });
  await expect(page.locator('article:visible')).toContainText('Heading');
}

test('empty and aligned tables remain editable after serialization, including escaped pipes', () => {
  let state = EditorState.create({
    doc: visualSchema.nodes.doc.createAndFill()!,
  });
  insertVisualTable(3, 4)(state, (tr) => {
    state = state.apply(tr);
  });
  expect(state.selection.$from.parent.type.name).toBe('paragraph');
  state = state.apply(state.tr.insertText('A | B'));
  alignTableColumn('center')(state, (tr) => {
    state = state.apply(tr);
  });
  const initial = parseVisualMarkdown('');
  const markdown = serializeVisualMarkdown(state.doc, initial);
  expect(markdown).toContain(':---:');
  expect(markdown).toContain('A \\| B');
  const reopened = parseVisualMarkdown(markdown).doc.firstChild!;
  expect(reopened.type.name).toBe('table');
  expect(reopened.childCount).toBe(3);
  expect(reopened.firstChild!.childCount).toBe(4);
  expect(reopened.firstChild!.firstChild!.attrs.align).toBe('center');
  expect(reopened.firstChild!.firstChild!.textContent).toBe('A | B');
  const empty = parseVisualMarkdown('| | |\n|---|---|\n| | |');
  expect(empty.doc.firstChild!.type.name).toBe('table');
});

test('style previews show hierarchy and applying a heading preserves selection and undo', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.locator('p').click();
  await page.getByRole('button', { name: '段落样式', exact: true }).click();
  const sizes = await page
    .locator('.paragraph-style')
    .evaluateAll((items) =>
      items.map((item) => parseFloat(getComputedStyle(item).fontSize)),
    );
  expect(sizes[1]).toBeGreaterThan(sizes[2]);
  expect(sizes[2]).toBeGreaterThan(sizes[3]);
  await page.getByRole('menuitemcheckbox', { name: '标题 3', exact: true }).click();
  await expect(editor.locator('h3')).toHaveText('Editable text');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(editor.locator('p')).toHaveText('Editable text');
});

test('grid table insertion is a single undo and survives source round trip', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '全文编辑');
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await editor.press('Control+End');
  await page.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByRole('button', { name: '插入表格', exact: true }).click();
  await page
    .getByRole('gridcell', { name: '4 列 × 3 行', exact: true })
    .hover();
  await expect(page.locator('.table-picker output')).toContainText(
    '4 列 × 3 行',
  );
  await expect(editor.locator('table')).toHaveCount(0);
  await page
    .getByRole('gridcell', { name: '4 列 × 3 行', exact: true })
    .click();
  await expect(editor.locator('tr')).toHaveCount(3);
  await expect(editor.locator('th')).toHaveCount(4);
  await editor.press('Control+z');
  await expect(editor.locator('table')).toHaveCount(0);
  await editor.press('Control+y');
  await expect(editor.locator('table')).toHaveCount(1);
  await clickAction(page, '源码编辑');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain('| --- | --- | --- | --- |');
  await clickAction(page, '全文编辑');
  await expect(editor.locator('tr')).toHaveCount(3);
});

test('source uses shared styles and keyboard table picker', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+Home');
  await page.getByRole('button', { name: '格式', exact: true }).click();
  await page.getByRole('button', { name: '段落样式', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '标题 4', exact: true }).click();
  await expect(editor).toContainText('#### Heading');
  await editor.press('Control+End');
  await page.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByRole('button', { name: '插入表格', exact: true }).click();
  const grid = page.getByRole('grid');
  await grid.focus();
  await grid.press('ArrowRight');
  await grid.press('ArrowDown');
  await grid.press('Enter');
  await expect(editor).toContainText('| --- | --- | --- |');
});

test('operation hints require hover and do not follow keyboard menu focus', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '全文编辑');
  const styles = page.getByRole('button', { name: '段落样式', exact: true });
  await styles.focus();
  await styles.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByRole('menuitemcheckbox', { name: '标题 2', exact: true }).hover();
  await expect(page.getByRole('tooltip')).toContainText('标题 2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).not.toBeVisible();
});

test('source and preview reach both ends, display a viewport range, and retain source zoom', async ({
  page,
}) => {
  await open(
    page,
    '# Heading\n\n' +
      Array.from(
        { length: 120 },
        (_, i) =>
          `## Part ${i}\n\n${('Long paragraph ' + i + ' 中文 ').repeat(40)}\n\n`,
      ).join(''),
  );
  await clickAction(page, '源码预览');
  const source = page.locator('.cm-scroller'),
    reader = page.locator('.reader-scroll:visible');
  await expect(page.locator('.cm-preview-viewport').first()).toBeVisible();
  await expect(page.locator('.source-viewport-track')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '同步滚动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await source.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() =>
      reader.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThan(3);
  await reader.hover();
  await page.mouse.wheel(0, -100000);
  await expect
    .poll(() => source.evaluate((element) => element.scrollTop))
    .toBeLessThan(3);
  await page.getByRole('button', { name: '放大源码显示', exact: true }).click();
  await expect(source).toHaveCSS('font-size', '15.4px');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.focus();
  await editor.press('Control+=');
  await expect(source).toHaveCSS('font-size', '16.8px');
  await expect.poll(async () => (await readLibrary(page)).settings?.sourceZoom).toBe(120);
  await page.screenshot({ path: 'work/resize-cleanup/source-without-track.png' });
  await page.reload();
  await clickAction(page, '源码编辑');
  await expect(source).toHaveCSS('font-size', '16.8px');
});

test('selection reveals source independently of scroll sync and preserves preview selection', async ({
  page,
}) => {
  await open(
    page,
    '# Heading\n\n' +
      Array.from(
        { length: 100 },
        (_, i) => `Paragraph ${i} **unique words**.\n\n`,
      ).join(''),
  );
  await clickAction(page, '源码预览');
  const source = page.locator('.cm-scroller');
  await page.getByRole('button', { name: '同步滚动', exact: true }).click();
  await source.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    page.getByRole('button', { name: '同步滚动', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  const paragraph = page.locator('.reader-scroll:visible article p').first();
  await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await expect
    .poll(() => source.evaluate((element) => element.scrollTop))
    .toBeLessThan(100);
  await expect(page.locator('.cm-preview-selection').first()).toBeVisible();
  expect(
    await page.evaluate(() => window.getSelection()?.toString()),
  ).toContain('Paragraph 0');
});

test('source preview stacks in a narrow workspace without horizontal overflow', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '源码预览');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(page.locator('.document-panels')).toHaveClass(/source-stacked/);
  const editor = await page.locator('.editor-host').boundingBox(),
    preview = await page.locator('.reader-scroll:visible').boundingBox();
  expect(editor && preview && preview.y > editor.y).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test('export uses format-specific controls and a Markdown snapshot without clearing the draft', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '源码编辑');
  await page
    .getByRole('textbox', { name: 'Markdown 源码' })
    .fill('# Heading\n\nDraft to export');
  await clickAction(page, '导出');
  await expect(page.getByLabel('纸张', { exact: true })).toHaveCount(0);
  await page.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await expect(page.getByLabel('纸张', { exact: true })).toBeVisible();
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const download = page.waitForEvent('download');
  await page
    .getByRole('button', { name: '导出 Markdown', exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe('editing.md');
  expect((await readLibrary(page)).imported[0].draft).toContain(
    'Draft to export',
  );
});

test('right document output keeps its own target and leaves both sources unchanged', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[data-open-files]').setInputFiles([
    {
      name: 'left.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Left\n\nLeft content'),
    },
    {
      name: 'right.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Right\n\nRight content'),
    },
  ]);
  await clickAction(page, '双文档对照');
  const right = page.locator('[data-side=right]');
  const expected = await right.locator('article').innerText();
  await right.getByRole('button', { name: '文档操作', exact: true }).click();
  await right.getByRole('button', { name: '导出', exact: true }).click();
  await expect(page.locator('.export-dialog strong')).toContainText('右侧');
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const download = page.waitForEvent('download');
  await page
    .getByRole('button', { name: '导出 Markdown', exact: true })
    .click();
  const result = await download;
  const stream = await result.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString()).toContain(
    expected.includes('Right') ? 'Right content' : 'Left content',
  );
  expect(
    (await readLibrary(page)).imported.every((doc) => doc.draft === undefined),
  ).toBe(true);
});

test('source selection reveals preview comfortably with sync off and automatic reveal can be disabled', async ({
  page,
}) => {
  await open(
    page,
    '# Heading\n\n' +
      Array.from(
        { length: 100 },
        (_, i) => `Paragraph ${i} unique words.\n\n`,
      ).join(''),
  );
  await clickAction(page, '源码预览');
  const reader = page.locator('.reader-scroll:visible'),
    editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await page.getByRole('button', { name: '同步滚动', exact: true }).click();
  await reader.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await editor.focus();
  await editor.press('Control+Home');
  for (let i = 0; i < 22; i++) await editor.press('ArrowDown');
  await editor.press('Home');
  await editor.press('Control+Shift+ArrowRight');
  await page.keyboard.press('Shift');
  await expect
    .poll(() => reader.evaluate((element) => element.scrollTop))
    .toBeLessThan(1000);
  const box = await reader.boundingBox(),
    target = await reader.locator('p').nth(10).boundingBox();
  expect(target!.y - box!.y).toBeGreaterThan(box!.height * 0.15);
  expect(target!.y - box!.y).toBeLessThan(box!.height * 0.65);
  await page.getByRole('button', { name: '源码视图选项', exact: true }).click();
  await page.getByRole('button', { name: '选区自动定位', exact: true }).click();
  await reader.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.getByRole('button', { name: '源码视图选项', exact: true }).click();
  await expect(page.getByRole('button', { name: '定位对应位置', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('缩放作用范围')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const before = await reader.evaluate(element => element.scrollTop);
  await editor.focus();
  await editor.press('ArrowRight');
  await editor.press('Control+Shift+ArrowRight');
  await page.keyboard.press('Shift');
  await page.waitForTimeout(150);
  expect(await reader.evaluate(element => element.scrollTop)).toBe(before);
});

test('large source edits appear on returning to reading and reopening preview', async ({ page }) => {
  await open(page, '# Heading\n\n' + 'Large document paragraph.\n\n'.repeat(7000));
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.press('Control+Home');
  await editor.press('Shift+End');
  await page.keyboard.type('# Updated');
  await clickAction(page, '返回阅读');
  await expect(page.locator('article:visible h1')).toHaveText('Updated');
  await clickAction(page, '源码编辑');
  await editor.press('Control+Home');
  await editor.press('Shift+End');
  await page.keyboard.type('# Preview latest');
  await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect(page.locator('article:visible h1')).toHaveText('Preview latest');
});
