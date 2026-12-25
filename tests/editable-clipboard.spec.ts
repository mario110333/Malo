import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

const source =
  '# 记录\n\n在此粘贴。\n\n| 名目 | 数字 |\n|---|---|\n| 北站 | 12 |\n| 南站 | 30 |';
async function open(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[data-open-files]').setInputFiles({
    name: '表格.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(source),
  });
  if (await page.locator('#document-library[data-expanded=true]').isVisible())
    await page.locator('#library-trigger').click();
}

test('external HTML table pastes as editable cells in one undo and plain text remains plain', async ({
  page,
}) => {
  await open(page);
  await page.locator('article.markdown-body').getByText('在此粘贴。').click();
  const editor = page.locator('.ProseMirror:visible');
  await editor.locator('p').first().click();
  await editor.press('End');
  await editor.press('Enter');
  async function paste(plain: string, html?: string) {
    await editor.evaluate(
      (dom, input) => {
        const data = new DataTransfer();
        data.setData('text/plain', input.plain);
        if (input.html) data.setData('text/html', input.html);
        dom.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { plain, html },
    );
  }
  await paste(
    '区域\t读数\n西站\t15',
    '<table><tr><th>区域</th><th>读数</th></tr><tr><td><b>西站</b></td><td>15</td></tr></table>',
  );
  await expect(editor.locator('table')).toHaveCount(2);
  await expect(
    editor.locator('table').first().locator('td').first(),
  ).toContainText('西站');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain('| 区域 | 读数 |');
  await editor.press('Control+z');
  await expect(editor.locator('table')).toHaveCount(1);
  await paste('普通文字');
  await expect(editor).toContainText('普通文字');
  await expect(editor.locator('table')).toHaveCount(1);
});

async function controlledClipboard(page: Page) {
  await page.addInitScript(() => {
    const data = new DataTransfer();
    Object.defineProperty(window, 'readerTestClipboard', { value: data });
    const clipboard = {
      write: async (items: ClipboardItem[]) => {
        data.clearData();
        for (const item of items)
          for (const type of item.types)
            data.setData(type, await (await item.getType(type)).text());
      },
      writeText: async (text: string) => {
        data.clearData();
        data.setData('text/plain', text);
      },
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: clipboard,
      configurable: true,
    });
    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.ctrlKey || !['c', 'v'].includes(e.key.toLowerCase())) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const copy = e.key.toLowerCase() === 'c';
        if (copy) data.clearData();
        const selection = window.getSelection(),
          node = copy ? selection?.anchorNode : null;
        const target =
          (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement) ??
          document.activeElement;
        const used = !target?.dispatchEvent(
          new ClipboardEvent(copy ? 'copy' : 'paste', {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
        if (copy && !used)
          data.setData('text/plain', selection?.toString() ?? '');
      },
      true,
    );
  });
}

test('reading and expanded tables round-trip with Ctrl+C/V while a selection inside one cell stays text', async ({
  page,
}) => {
  await controlledClipboard(page);
  await open(page);
  const article = page.locator('article.markdown-body'),
    table = article.locator('table');
  await table.evaluate((el) => {
    const range = document.createRange();
    range.selectNode(el);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.press('Control+c');
  const clip = (type: string) =>
    page.evaluate(
      (type) =>
        (
          window as unknown as { readerTestClipboard: DataTransfer }
        ).readerTestClipboard.getData(type),
      type,
    );
  expect(await clip('text/html')).toContain('<table>');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await table.hover();
  await page.getByRole('button', { name: '展开表格', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '展开表格', exact: true });
  await dialog.getByRole('button', { name: '复制整表' }).click();
  await expect.poll(() => clip('text/plain')).toContain('北站\t12');
  await dialog.locator('table').evaluate((el) => {
    const table = el as HTMLTableElement;
    const a = table.rows[1].cells[1].firstChild!,
      b = table.rows[2].cells[0].firstChild!,
      r = document.createRange();
    r.setStart(a, 0);
    r.setEnd(b, b.textContent!.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.press('Control+c');
  expect(await clip('text/plain')).toBe('\t12\n南站\t');
  await page.keyboard.press('Escape');
  await article.getByText('在此粘贴。').click();
  const editor = page.locator('.ProseMirror:visible');
  await editor.locator('p').first().click();
  await editor.press('End');
  await editor.press('Enter');
  await editor.press('Control+v');
  await expect(editor.locator('table')).toHaveCount(2);
  await expect(
    editor.locator('table').first().locator('tr').first().locator('th').nth(1),
  ).toHaveText('12');
  await editor.press('Control+z');
  await expect(editor.locator('table')).toHaveCount(1);
  await editor
    .locator('td')
    .first()
    .evaluate((el) => {
      const a = el.querySelector('p')?.firstChild ?? el.firstChild!,
        r = document.createRange();
      r.setStart(a, 0);
      r.setEnd(a, 1);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    });
  await page.keyboard.press('Control+c');
  expect(await clip('text/plain')).toBe('北');
  expect(await clip('text/html')).toBe('');
});

test('pasted code preserves fence language and math preserves editable TeX', async ({
  page,
}) => {
  await open(page);
  await page.locator('article.markdown-body').getByText('在此粘贴。').click();
  const editor = page.locator('.ProseMirror:visible'),
    paragraph = editor.getByText('在此粘贴。', { exact: true });
  await paragraph.click();
  await editor.press('End');
  const paste = (plain: string, html: string) =>
    editor.evaluate(
      (dom, input) => {
        const data = new DataTransfer();
        data.setData('text/plain', input.plain);
        data.setData('text/html', input.html);
        dom.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { plain, html },
    );
  await paste('a+b', '<span data-malo-tex="inline">a+b</span>');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain('在此粘贴。$a+b$');
  await editor.press('Control+z');
  await paragraph.click();
  await editor.press('End');
  await editor.press('Enter');
  await paste(
    'const n = 2;',
    '<pre><code class="language-js">const n = 2;</code></pre>',
  );
  await expect(editor.locator('pre code')).toHaveText('const n = 2;');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain(String.fromCharCode(96).repeat(3) + 'js\nconst n = 2;');
  await editor.press('Control+z');
  await expect(editor.locator('pre')).toHaveCount(0);
});

test('visual rectangle selection copies cells and pasting at a cell updates the grid in one undo', async ({
  page,
}) => {
  await controlledClipboard(page);
  await open(page);
  await page.locator('article.markdown-body').getByText('在此粘贴。').click();
  const editor = page.locator('.ProseMirror:visible'),
    table = editor.locator('table');
  await table.locator('tr').nth(1).locator('td').first().click();
  await table
    .locator('tr')
    .nth(2)
    .locator('td')
    .first()
    .click({ modifiers: ['Shift'] });
  await expect(table.locator('.selectedCell')).toHaveCount(2);
  await page.keyboard.press('Control+c');
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { readerTestClipboard: DataTransfer }
      ).readerTestClipboard.getData('text/plain'),
    ),
  ).toBe('北站\n南站');
  await table.locator('tr').nth(1).locator('td').nth(1).click();
  await page.keyboard.press('Control+v');
  await expect(table.locator('td')).toHaveText([
    '北站',
    '北站',
    '南站',
    '南站',
  ]);
  await page.keyboard.press('Control+z');
  await expect(table.locator('td')).toHaveText(['北站', '12', '南站', '30']);
});
