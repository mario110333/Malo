import { documentMenu } from './support/malo';
import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { chooseTheme } from './support/actions';
const moduleUrl = (name: string) => '/@fs/' + resolve(name).replace(/\\/g, '/');
const output = resolve(process.env.MALO_TEST_EVIDENCE || 'work/structure-commands');
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(({ page }) =>
  page.on('pageerror', (error) => {
    throw error;
  }),
);
async function setup(page: Page, extra = false) {
  await page.route('**/__structure_entry__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>isolated setup</title>',
    }),
  );
  await page.goto('/__structure_entry__');
  const original = await page.evaluate(
    async ({ fixtureUrl, storageUrl, extra }) => {
      const { mainLibraryFixture } = (await import(
        /* @vite-ignore */ fixtureUrl
      )) as typeof import('./support/main-library-fixture');
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ storageUrl
      )) as typeof import('../lib/reader-storage');
      const fixture = await mainLibraryFixture(),
        doc = fixture.snapshot.imported[0];
      if (extra)
        for (let index = 0; index < 43; index++)
          for (const draft of [
            doc.structured!.saved!,
            doc.structured!.working!,
          ])
            draft.content.blocks.push({
              id: 'manual-' + index,
              kind: 'paragraph',
              text: '保留内容 ' + index,
              provenance: 'manual',
              sources: [],
              review: 'reviewed',
            });
      fixture.snapshot.imported.push({
        id: 'ordinary',
        name: '保留.md',
        content: '# 保存原文',
        draft: '# 唯一人工草稿',
        addedAt: 1,
        origin: '本地导入',
      });
      const storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(fixture.snapshot, fixture.resources);
      storage.close();
      return structuredClone(doc);
    },
    {
      fixtureUrl: moduleUrl('tests/support/main-library-fixture.ts'),
      storageUrl: moduleUrl('lib/reader-storage.ts'),
      extra,
    },
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) ===
    'true'
  )
    await page.locator('#library-trigger').click();
  await mode(page, '编辑校订稿');
  await page.evaluate(() =>
    Object.assign(window, {
      commandEditor: document.querySelector('.ProseMirror'),
    }),
  );
  return original;
}
async function mode(page: Page, name: string) {
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
const cell = (page: Page) =>
  page.locator('.ProseMirror [data-structured-block="cell-a-text"]');
async function menu(page: Page, name: string) {
  await page.getByRole('button', { name: '文字块', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
const tableDialog = (page: Page) =>
  page.getByRole('dialog', { name: '表格结构', exact: true });
const doc = async (page: Page) =>
  (await readLibrary(page)).imported.find((item) => item.id === 'material-1')!;
const current = async (page: Page) => {
  const value = await doc(page);
  return (value.structured!.working ?? value.structured!.saved)!.content;
};
const table = async (page: Page) =>
  (await current(page)).blocks.find((item) => item.kind === 'table')!;
async function sameEditor(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.querySelector('.ProseMirror') ===
        (window as unknown as Window & { commandEditor: Element })
          .commandEditor,
    ),
  ).toBe(true);
}
const undoButton = (page: Page) => page.locator('.proof-edit').getByRole('button', { name: '撤销', exact: true });
async function undo(page: Page) {
  await undoButton(page).click();
}

test('cancelling a table or formula preview keeps the nested paragraph, working copy and undo state intact', async ({ page }) => {
  const initial = await setup(page);
  const panel = page.locator('dialog.structured-conversion');
  await cell(page).click();
  await menu(page, '普通行转表格…');
  await panel.getByRole('textbox').fill('纵向|合并');
  await expect(panel.locator('td')).toHaveText(['纵向', '合并']);
  await panel.locator('footer').getByRole('button', { name: '取消' }).click();
  await expect(panel).toBeHidden();
  await cell(page).click();
  await menu(page, '普通行转公式…');
  await panel.locator('textarea').fill('\\frac{a}{b}');
  await expect(panel.locator('.katex')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await sameEditor(page);
  await expect(cell(page)).toHaveText('纵向合并');
  await expect(undoButton(page)).toBeDisabled();
  await cell(page).click();
  await page.keyboard.press('Control+z');
  await expect(cell(page)).toHaveText('纵向合并');
  expect((await doc(page)).structured).toEqual(initial.structured);
});

test('formal table commands preserve rich payload through merged split, isolated typing undo and saved reopen', async ({
  page,
}) => {
  const initial = await setup(page),
    before = initial.structured!.working!.content;
  await cell(page).click();
  await menu(page, '合并／拆分单元格…');
  await tableDialog(page)
    .getByRole('spinbutton', { name: '结束行', exact: true })
    .fill('2');
  await tableDialog(page)
    .getByRole('spinbutton', { name: '结束列', exact: true })
    .fill('3');
  await tableDialog(page)
    .getByRole('button', { name: '应用并保留撤销' })
    .click();
  await expect(tableDialog(page)).toBeHidden();
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.cells.length : 0;
    })
    .toBe(1);
  const merged = await table(page);
  if (merged.kind !== 'table') throw new Error('table');
  expect(merged.cells[0].blocks.map((item) => item.id)).toEqual([
    'cell-a-text',
    'cell-b-text',
    'cell-c-text',
    'formula',
  ]);
  await cell(page).click();
  await menu(page, '合并／拆分单元格…');
  await tableDialog(page)
    .getByRole('combobox', { name: '结构操作' })
    .selectOption('split-cell');
  await tableDialog(page)
    .getByRole('button', { name: '应用并保留撤销' })
    .click();
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.cells.length : 0;
    })
    .toBe(6);
  const split = await table(page);
  if (split.kind !== 'table') throw new Error('table');
  expect(split.cells[0].blocks).toEqual(merged.cells[0].blocks);
  await undo(page);
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.cells.length : 0;
    })
    .toBe(1);
  await cell(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type('后续输入');
  await expect(cell(page)).toContainText('后续输入');
  await page.keyboard.press('Control+z');
  await expect(cell(page)).not.toContainText('后续输入');
  expect(await table(page)).toEqual(merged);
  await page.keyboard.press('Control+z');
  await expect.poll(() => current(page)).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => table(page)).toEqual(merged);
  await sameEditor(page);
  await page
    .getByRole('button', {
      name: '保存校订稿到资料库 · Ctrl+S',
      exact: true,
    })
    .click();
  await expect
    .poll(async () => !!(await doc(page)).structured!.working)
    .toBe(false);
  const saved = await doc(page);
  expect(saved.recognition).toEqual(initial.recognition);
  expect(saved.structured!.saved!.sources).toEqual(
    initial.structured!.saved!.sources,
  );
  expect(
    (await readLibrary(page)).imported.find((item) => item.id === 'ordinary')!
      .draft,
  ).toBe('# 唯一人工草稿');
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  expect(await table(page)).toEqual(merged);
  await page.screenshot({
    path: resolve(output, 'table-edited-light.png'),
  });
});

test('formal row and column insertion deletion preview and span boundaries preserve surviving content and allow cancellation', async ({
  page,
}) => {
  const initial = await setup(page),
    before = initial.structured!.working!.content;
  await cell(page).click();
  await menu(page, '表格行列…');
  await tableDialog(page).getByRole('spinbutton', { name: '行位置' }).fill('2');
  await tableDialog(page)
    .getByRole('button', { name: '应用并保留撤销' })
    .click();
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.rows : 0;
    })
    .toBe(3);
  let value = await table(page);
  if (value.kind !== 'table') throw new Error('table');
  expect(value.cells.find((item) => item.id === 'cell-a')!.rowSpan).toBe(3);
  await cell(page).click();
  await menu(page, '表格行列…');
  await tableDialog(page)
    .getByRole('combobox', { name: '结构操作' })
    .selectOption('delete-row');
  await tableDialog(page).getByRole('spinbutton', { name: '行位置' }).fill('2');
  await expect(tableDialog(page).getByRole('status')).toContainText(
    '将移除的单元格 2',
  );
  await tableDialog(page)
    .getByRole('button', { name: '取消', exact: true })
    .last()
    .click();
  expect((await table(page)).kind).toBe('table');
  await undo(page);
  await expect.poll(() => current(page)).toEqual(before);
  await cell(page).click();
  await menu(page, '表格行列…');
  await tableDialog(page)
    .getByRole('combobox', { name: '结构操作' })
    .selectOption('insert-column');
  await tableDialog(page).getByRole('spinbutton', { name: '列位置' }).fill('3');
  await tableDialog(page)
    .getByRole('button', { name: '应用并保留撤销' })
    .click();
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.columns : 0;
    })
    .toBe(4);
  value = await table(page);
  if (value.kind !== 'table') throw new Error('table');
  expect(value.cells.find((item) => item.id === 'cell-b')!.columnSpan).toBe(3);
  await cell(page).click();
  await menu(page, '表格行列…');
  await tableDialog(page)
    .getByRole('combobox', { name: '结构操作' })
    .selectOption('delete-column');
  await tableDialog(page).getByRole('spinbutton', { name: '列位置' }).fill('3');
  await tableDialog(page)
    .getByRole('button', { name: '确认删除并保留撤销' })
    .click();
  await expect
    .poll(async () => {
      const value = await table(page);
      return value.kind === 'table' ? value.columns : 0;
    })
    .toBe(3);
  value = await table(page);
  if (value.kind !== 'table') throw new Error('table');
  expect(value.cells.find((item) => item.id === 'cell-b')!.blocks).toEqual(
    (before.blocks[1] as typeof value).cells[1].blocks,
  );
  await undo(page);
  await undo(page);
  await expect.poll(() => current(page)).toEqual(before);
  await sameEditor(page);
  await cell(page).click();
  await menu(page, '合并／拆分单元格…');
  await tableDialog(page)
    .getByRole('button', { name: '应用并保留撤销' })
    .click();
  await expect(tableDialog(page).getByRole('alert')).toContainText(
    '稿件保持原样',
  );
  expect(await current(page)).toEqual(before);
});

test('reading order is complete, paged and undoable across proofread read edit and a narrow themed window', async ({
  page,
}) => {
  const initial = await setup(page, true),
    before = initial.structured!.working!.content;
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await menu(page, '阅读顺序…');
  const dialog = page.getByRole('dialog', { name: '阅读顺序', exact: true });
  await expect(dialog.getByRole('listitem')).toHaveCount(20);
  await dialog.getByRole('button', { name: '下一组' }).click();
  await dialog.getByRole('button', { name: '下一组' }).click();
  await expect(dialog).toContainText('保留内容 42');
  await dialog.getByRole('spinbutton', { name: '移动后位置' }).fill('46');
  await dialog.getByRole('button', { name: '应用并保留撤销' }).click();
  await expect
    .poll(async () => (await current(page)).blocks.at(-1)?.id)
    .toBe('title');
  const moved = await current(page);
  expect(moved.blocks.find((item) => item.id === 'title')).toEqual({
    ...before.blocks[0],
    review: 'needs-review',
  });
  expect(moved.blocks.filter((item) => item.id !== 'title')).toEqual(
    before.blocks.slice(1),
  );
  await mode(page, '阅读校订稿');
  await expect(page.locator('.ProseMirror')).toHaveAttribute(
    'contenteditable',
    'false',
  );
  await page.getByRole('button', { name: '文字块' }).click();
  await expect(
    page.getByRole('menuitem', { name: '阅读顺序…' }),
  ).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await mode(page, '原件与稿校对');
  await page.setViewportSize({ width: 480, height: 360 });
  await chooseTheme(page, '暗色');
  await page.getByRole('button', { name: '校订稿', exact: true }).click();
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await menu(page, '阅读顺序…');
  await expect(
    dialog.getByRole('button', { name: '取消', exact: true }).last(),
  ).toBeInViewport();
  await expect(
    dialog.getByRole('button', { name: '应用并保留撤销' }),
  ).toBeInViewport();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: resolve(output, 'reading-order-narrow-dark.png'),
  });
  await dialog
    .getByRole('button', { name: '取消', exact: true })
    .last()
    .click();
  await undo(page);
  await expect.poll(() => current(page)).toEqual(before);
  // The view remounts once for chapter scope when entering proofreading, while history and content remain in the same session.
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
});

test('formal text split and merge preserve cell sources, use natural Enter and isolate undo in narrow proofreading', async ({
  page,
}) => {
  const initial = await setup(page),
    before = initial.structured!.working!.content;
  const beforeTable = before.blocks.find((item) => item.kind === 'table')!;
  if (beforeTable.kind !== 'table') throw new Error('table');
  const original = beforeTable.cells.find((item) => item.id === 'cell-a')!
    .blocks[0];
  if (!('text' in original)) throw new Error('text');
  await cell(page).click();
  await menu(page, '拆分文字块…');
  const dialog = page.getByRole('dialog', { name: '文字块结构', exact: true });
  const chooser = dialog.getByRole('textbox', { name: '点选拆分位置' });
  const clickPosition = await chooser.evaluate((element) => {
    const style = getComputedStyle(element),
      canvas = document.createElement('canvas'),
      context = canvas.getContext('2d')!;
    context.font = style.font;
    return {
      x:
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.borderLeftWidth) +
        context.measureText('纵向').width,
      y:
        Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.fontSize) / 2,
    };
  });
  await chooser.click({ position: clickPosition });
  await expect
    .poll(() =>
      chooser.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart,
      ),
    )
    .toBe(2);
  await chooser.focus();
  await page.keyboard.press('Home');
  await expect
    .poll(() =>
      chooser.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart,
      ),
    )
    .toBe(0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(() =>
      chooser.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart,
      ),
    )
    .toBe(2);
  await expect(dialog).toContainText('光标处');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(
    dialog.getByRole('button', { name: '应用并保留撤销' }),
  ).toBeInViewport();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: resolve(output, 'text-split-narrow-light.png'),
  });
  await dialog.getByRole('button', { name: '应用并保留撤销' }).click();
  const cellBlocks = async () => {
    const value = await table(page);
    if (value.kind !== 'table') throw new Error('table');
    return value.cells.find((item) => item.id === 'cell-a')!.blocks;
  };
  await expect.poll(async () => (await cellBlocks()).length).toBe(2);
  const split = await current(page),
    blocks = await cellBlocks();
  expect(blocks[0]).toMatchObject({
    ...original,
    text: original.text.slice(0, 2),
    review: 'needs-review',
  });
  expect(blocks[1]).toMatchObject({
    kind: 'paragraph',
    text: original.text.slice(2),
    sources: original.sources,
    provenance: 'manual',
  });
  await cell(page).click();
  await menu(page, '合并相邻文字块…');
  await expect(dialog).toContainText('换行分隔');
  await dialog.getByRole('button', { name: '应用并保留撤销' }).click();
  await expect.poll(async () => (await cellBlocks()).length).toBe(1);
  expect((await cellBlocks())[0]).toMatchObject({
    id: original.id,
    text: original.text.slice(0, 2) + '\n' + original.text.slice(2),
    sources: original.sources,
  });
  await undo(page);
  await expect.poll(() => current(page)).toEqual(split);
  await undo(page);
  await expect.poll(() => current(page)).toEqual(before);
  await cell(page).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cellBlocks()).length).toBe(2);
  const entered = await current(page);
  await page.keyboard.type('X');
  await page.keyboard.press('Control+z');
  await expect.poll(() => current(page)).toEqual(entered);
  await page.keyboard.press('Control+z');
  await expect.poll(() => current(page)).toEqual(before);
  await sameEditor(page);
  await mode(page, '原件与稿校对');
  await page.getByRole('button', { name: '校订稿', exact: true }).click();
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await menu(page, '拆分文字块…');
  const heading = before.blocks[0];
  if (!('text' in heading)) throw new Error('heading');
  await chooser.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await expect
    .poll(() =>
      chooser.evaluate(
        (element) => (element as HTMLTextAreaElement).selectionStart,
      ),
    )
    .toBe(heading.text.length - 2);
  await expect(
    dialog.locator('.structured-command-text-preview pre').nth(1),
  ).toHaveText(heading.text.slice(-2));
  await dialog
    .locator('.task-dialog-body')
    .evaluate((element) => (element.scrollTop = element.scrollHeight));
  await page.screenshot({
    path: resolve(output, 'text-split-preview-narrow-light.png'),
  });
  await dialog
    .getByRole('button', { name: '取消', exact: true })
    .last()
    .click();
  await mode(page, '阅读校订稿');
  await page.getByRole('button', { name: '文字块', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: '拆分文字块…' }),
  ).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  expect(await current(page)).toEqual(before);
  expect(
    (await readLibrary(page)).imported.find((item) => item.id === 'ordinary')!
      .draft,
  ).toBe('# 唯一人工草稿');
});

async function complexPackage(page: Page) {
  return page.evaluate(
    async ({ fixtureUrl, storageUrl }) => {
      const { contractComplexPage } = (await import(
        /* @vite-ignore */ fixtureUrl
      )) as typeof import('./support/complex-recognition-intake-fixture');
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ storageUrl
      )) as typeof import('../lib/reader-storage');
      const storage = new ReaderStorage();
      const snapshot = await storage.load(),
        doc = snapshot.imported.find((item) => item.id === 'material-1')!,
        recognition = doc.recognition!;
      const page = contractComplexPage(
        doc.id,
        recognition.spec.source,
        {
          width: 800,
          height: 1000,
          unit: 'image-px',
          origin: 'top-left',
          rotation: 0,
        },
        0,
        recognition.spec.optionsVersion,
        recognition.options,
      );
      const spec = { ...recognition.spec, engines: { ocr: page.engine } };
      storage.close();
      return JSON.stringify({
        schema: 1,
        spec,
        options: recognition.options,
        pages: [page],
      });
    },
    {
      fixtureUrl: moduleUrl(
        'tests/support/complex-recognition-intake-fixture.ts',
      ),
      storageUrl: moduleUrl('lib/reader-storage.ts'),
    },
  );
}
async function openComplex(page: Page) {
  await documentMenu(page).click();
  await page
    .getByRole('menuitem', { name: '导入复杂识别结果…', exact: true })
    .click();
  return page.getByRole('dialog', { name: '导入复杂识别结果', exact: true });
}
test('complex results enter through explicit preview and candidate approval, preserve human drafts and undo the chosen table once', async ({
  page,
}) => {
  const initial = await setup(page),
    before = initial.structured!.working!.content,
    payload = await complexPackage(page);
  let dialog = await openComplex(page);
  await dialog.locator('input[type=file]').setInputFiles({
    name: '规范结果.json',
    mimeType: 'application/json',
    buffer: Buffer.from(payload),
  });
  await expect(dialog.getByRole('region', { name: '候选概要' })).toContainText(
    '表格 1 · 公式 2',
  );
  expect((await doc(page)).recognition).toEqual(initial.recognition);
  expect(await current(page)).toEqual(before);
  await dialog
    .getByRole('button', { name: '取消', exact: true })
    .last()
    .click();
  expect((await doc(page)).recognition).toEqual(initial.recognition);
  dialog = await openComplex(page);
  await dialog.locator('input[type=file]').setInputFiles({
    name: '规范结果.json',
    mimeType: 'application/json',
    buffer: Buffer.from(payload),
  });
  await expect(
    dialog.getByRole('button', { name: '确认保留候选' }),
  ).toBeEnabled();
  await page.screenshot({
    path: resolve(output, 'complex-preview-light.png'),
  });
  await dialog.getByRole('button', { name: '确认保留候选' }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await doc(page)).recognition!.candidates?.length)
    .toBe(1);
  const accepted = await doc(page);
  expect(accepted.structured).toEqual(initial.structured);
  expect(accepted.recognition!.accepted).toEqual(initial.recognition!.accepted);
  await sameEditor(page);
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '比较识别结果', exact: true }).click();
  const comparison = page.getByRole('dialog', {
    name: '比较识别结果',
    exact: true,
  });
  await expect(
    comparison.getByRole('combobox', { name: '候选块' }).locator('option'),
  ).toHaveCount(2);
  await comparison
    .getByRole('button', { name: '采纳为新块', exact: true })
    .click();
  await expect(comparison).toBeHidden();
  await expect
    .poll(
      async () =>
        (await current(page)).blocks.filter((item) => item.kind === 'table')
          .length,
    )
    .toBe(2);
  await page.keyboard.press('Control+z');
  await expect.poll(() => current(page)).toEqual(before);
  expect((await doc(page)).recognition).toEqual(accepted.recognition);
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  expect(await current(page)).toEqual(before);
  expect((await doc(page)).recognition).toEqual(accepted.recognition);
});

test('complex input rejects unnormalized data and remains cancellable and readable in narrow themes without editing the draft', async ({
  page,
}) => {
  const initial = await setup(page),
    payload = await complexPackage(page);
  await page.setViewportSize({ width: 480, height: 360 });
  await chooseTheme(page, '暗色');
  const dialog = await openComplex(page);
  await dialog.locator('input[type=file]').setInputFiles({
    name: '原始模型.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"html":"<table onclick=alert(1)></table>"}'),
  });
  await expect(dialog.getByRole('alert')).toContainText('已有资料和人工稿保留');
  await expect(
    dialog.getByRole('button', { name: '确认保留候选' }),
  ).toBeDisabled();
  expect((await doc(page)).structured).toEqual(initial.structured);
  await dialog.locator('input[type=file]').setInputFiles({
    name: '规范结果.json',
    mimeType: 'application/json',
    buffer: Buffer.from(payload),
  });
  await expect(
    dialog.getByRole('button', { name: '确认保留候选' }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole('button', { name: '取消', exact: true }).last(),
  ).toBeInViewport();
  await expect(
    dialog.getByRole('button', { name: '确认保留候选' }),
  ).toBeInViewport();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: resolve(output, 'complex-preview-narrow-dark.png'),
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await doc(page)).recognition).toEqual(initial.recognition);
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '锁定文档', exact: true }).click();
  await documentMenu(page).click();
  await expect(
    page.getByRole('menuitem', { name: '导入复杂识别结果…' }),
  ).toHaveAttribute('aria-disabled', 'true');
});
