import { expect, test, type Page } from '@playwright/test';
import { start } from './support/malo-window';
import { documentMenu } from './support/malo';
import { readLibrary } from './support/storage';
import { parseVisualMarkdown } from '../lib/visual-markdown';

const fence = '```';

async function begin(page: Page, content = '尾文') {
  await start(page, { activeId: 'a', imported: [
    { id: 'a', name: '快捷输入.md', content, origin: '本地导入', addedAt: 1 },
  ] });
  await page.locator('article p').first().click();
  const editor = page.locator('.ProseMirror');
  await editor.press('Control+Home');
  return editor;
}

test('R072 过长编号和七级标题不转换、不截断', async ({page}) => {
  const editor = await begin(page);
  for (const token of ['1234567890.', '12345678901234567890)', '9'.repeat(360) + '.', '#######']) {
    await page.keyboard.insertText(token);
    await editor.press('Space');
    await expect(editor.locator('ol, h6')).toHaveCount(0);
    expect(await editor.innerText()).toBe(token + ' 尾文');
    await editor.press('Control+Shift+Home');
    await editor.press('Delete');
    await expect(editor).toHaveText('尾文');
  }
});

test('R072 围栏行中按回车保留光标右方的文字', async ({page}) => {
  const editor = await begin(page, '尾文');
  for (let i = 0; i < 5; i++) {
    await editor.press('Control+End');
    await editor.press('Enter');
    await page.keyboard.insertText(fence + 'javascript');
    await editor.press('ArrowLeft');
    await editor.press('Enter');
    await expect(editor.locator('pre')).toHaveCount(0);
    await expect(editor.locator('p').last()).toHaveText('t');
  }
});

test('R072 仅有旧式组字键码时不转换围栏', async ({page}) => {
  const editor = await begin(page);
  await editor.press('End');
  await editor.press('Enter');
  await page.keyboard.insertText(fence + 'js');
  await editor.dispatchEvent('keydown', {key: 'Enter', keyCode: 229, bubbles: true, cancelable: true});
  await expect(editor.locator('p')).toHaveText(['尾文', fence + 'js']);
  await expect(editor.locator('pre')).toHaveCount(0);
  await editor.press('Enter');
  await expect(editor.locator('pre')).toHaveCount(1);
  await editor.press('Backspace');
  await expect(editor.locator('p').last()).toHaveText(fence + 'js');
});

test('R072 前有行内图片时空格不能吞掉图片', async ({page}) => {
  const editor = await begin(page, '![替代文字](asset.png)尾文');
  await expect(editor.locator('img')).toHaveCount(1);
  await editor.press('End');
  await editor.press('ArrowLeft');
  await editor.press('ArrowLeft');
  await page.keyboard.insertText('#');
  await expect(editor.locator('img')).toHaveCount(1);
  await editor.press('Space');
  await expect(editor.locator('img')).toHaveCount(1);
  await expect(editor.locator('p')).toContainText('# 尾文');
});

test('R067 组字按键交回输入法，不撤销、不加粗、不拆段', async ({page}) => {
  const editor = await begin(page);
  await page.keyboard.insertText('甲');
  for (const key of ['z', 'b', 'Enter']) {
    const allowed = await editor.evaluate((element, key) => {
      const legacy = { key, ctrlKey: key !== 'Enter', keyCode: 229, bubbles: true, cancelable: true };
      return element.dispatchEvent(new KeyboardEvent('keydown', legacy));
    }, key);
    expect(allowed).toBe(true);
    await expect(editor.locator('p')).toHaveText(['甲尾文']);
  }
  await page.keyboard.insertText('乙');
  await expect(editor).toHaveText('甲乙尾文');
  await expect(editor.locator('strong')).toHaveCount(0);
});

test('R067 R073 源码保留组字，两个重做快捷键指向同一历史', async ({page}) => {
  await begin(page);
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const source = page.locator('.cm-content');
  await source.press('Control+End');
  await page.keyboard.insertText('甲');
  await expect(source).toHaveText('尾文甲');
  for (const key of ['Enter', 'Backspace', 'z', 'b', 'f']) {
    const allowed = await source.evaluate((element, key) => {
      const legacy = { key, ctrlKey: key.length === 1, keyCode: 229, bubbles: true, cancelable: true };
      return element.dispatchEvent(new KeyboardEvent('keydown', legacy));
    }, key);
    expect(allowed).toBe(true);
    await expect(source).toHaveText('尾文甲');
    await expect(source).toBeFocused();
  }
  for (const redoKey of ['Control+Shift+z', 'Control+y']) {
    await source.press('Control+z');
    await expect(source).toHaveText('尾文');
    await source.press(redoKey);
    await expect(source).toHaveText('尾文甲');
  }
});

async function choose(page: Page, menu: string, name: string) {
  await page.getByRole('button', {name: menu, exact: true}).click();
  await page.getByRole('menuitem', {name, exact: true})
    .or(page.getByRole('menuitemcheckbox', {name, exact: true})).click();
}

async function sourceEditor(page: Page) {
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name: 'Markdown 源码', exact: true}).click();
  return page.locator('.cm-content');
}

test('R077 列表互换不嵌套编号，撤销回到原来的列表', async ({page}) => {
  const editor = await begin(page, '前文\n\n- 甲\n- 乙\n\n后文');
  await editor.locator('li').first().click();
  await choose(page, '段落样式', '有序列表');
  await expect(editor.locator('ol li')).toHaveText(['甲', '乙']);
  await expect(editor.locator('ul')).toHaveCount(0);
  await editor.press('Control+z');
  await expect(editor.locator('ul li')).toHaveText(['甲', '乙']);
  const source = await sourceEditor(page);
  await source.press('Control+Home');
  await source.press('ArrowDown');
  await source.press('ArrowDown');
  await source.press('Home');
  await source.press('Shift+ArrowDown');
  await source.press('Shift+End');
  await page.getByRole('button', {name:'格式', exact:true}).click();
  await choose(page, '段落样式', '有序列表');
  await expect(source.locator('.cm-line')).toHaveText(['前文', '', '1. 甲', '2. 乙', '', '后文']);
});

test('R079 源码加粗和斜体与快捷键互相取消', async ({page}) => {
  await begin(page, '选字');
  const source = await sourceEditor(page);
  for (const [name, key, mark] of [['加粗', 'Control+b', '**'], ['斜体', 'Control+i', '*']]) {
    await source.press('Control+End');
    await source.press('Shift+Home');
    await choose(page, '格式', name);
    await expect(source).toHaveText(mark + '选字' + mark);
    await source.press(key);
    await expect(source).toHaveText('选字');
  }
});

test('R079 源码行内代码保留反引号、边界空格和反向选区，再次点击仅取消此处', async ({page}) => {
  await begin(page);
  const source = await sourceEditor(page);
  const cases = [
    ['甲`乙', '`` 甲`乙 ``'],
    ['``中`', '``` ``中` ```'],
    [' 甲 ', '`  甲  `'],
    ['   ', '`   `'],
    ['', '``'],
  ];
  const read = async () => (await readLibrary(page)).imported[0].draft;
  for (const [text, wrapped] of cases) {
    await source.press('Control+a');
    await page.keyboard.insertText('前' + text + '后');
    await source.press('Control+End');
    await source.press('ArrowLeft');
    for (let i = 0; i < text.length; i++) await source.press('Shift+ArrowLeft');
    for (const expected of [wrapped, text]) {
      await choose(page, '格式', '行内代码');
      await expect.poll(read).toBe('前' + expected + '后');
      await expect(source).toBeFocused();
      if (text) {
        const selection = await page.evaluate(() => [getSelection()?.toString(), getSelection()?.direction]);
        expect(selection).toEqual([text, 'backward']);
      }
    }
  }
});

for (const forward of [true, false]) {
  test('R084 快速移动光标再删除仅影响相邻一个保留块 ' + (forward ? 'Delete' : 'Backspace'), async ({page}) => {
    const original = '起\n\n$$x^2$$\n\n$$y^2$$\n\n止';
    const editor = await begin(page, original);
    const blocks = editor.locator('.preserved-markdown');
    await expect(blocks).toHaveCount(2);
    await expect(editor).toBeFocused();
    const raw = async () => {
      const doc = (await readLibrary(page)).imported[0];
      return doc.draft ?? doc.content;
    };
    const expected = original.replace(forward ? '$$x^2$$\n\n' : '$$y^2$$\n\n', '');
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press(forward ? 'Control+Home' : 'Control+End');
      await page.keyboard.press(forward ? 'End' : 'Home');
      await page.keyboard.press(forward ? 'Delete' : 'Backspace');
      await expect(blocks).toHaveCount(1);
      await expect.poll(raw).toBe(expected);
      await page.keyboard.press('Control+z');
      await expect(blocks).toHaveCount(2);
      await expect.poll(raw).toBe(original);
    }
  });
}

test('R089 表格内粘贴的首尾空白和竖线可回读，撤销保留原表字面量', async ({page}) => {
  const prefix = '前文\r\n\r\n|原表|乙|\r\n|---|---|\r\n|不动|原样|\r\n\r\n';
  const initial = prefix + '|甲|乙|\r\n|---|---|\r\n|旧|**粗体**|\r\n|丙|丁|\r\n\r\n后文';
  const editor = await begin(page, initial);
  const cell = editor.locator('table').last().locator('td').first();
  const raw = async () => {
    const doc = (await readLibrary(page)).imported[0];
    return doc.draft ?? doc.content;
  };
  for (const text of [' 甲 |  乙 ', '   ', '　甲　', '\t甲\t']) {
    await cell.click();
    await editor.press('Home');
    await editor.press('Shift+End');
    await editor.evaluate((node, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value);
      node.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
    }, text);
    await expect.poll(() => cell.textContent()).toBe(text);
    await expect.poll(raw).not.toBe(initial);
    const saved = await raw();
    expect(saved.startsWith(prefix)).toBe(true);
    const cells: string[] = [];
    parseVisualMarkdown(saved).doc.descendants(node => {
      if (node.type.name === 'table_cell') cells.push(node.textContent);
    });
    expect(cells).toEqual(['不动', '原样', text, '粗体', '丙', '丁']);
    expect(saved).toContain('**粗体**');
    await editor.press('Control+z');
    await expect.poll(raw).toBe(initial);
  }
});

test('R087 R088 连续插列、右对齐、删表后逐步撤销', async ({page}) => {
  const editor = await begin(page, '前\n\n|甲|乙|丙|\n|---|---|---|\n|一|二|三|\n\n后');
  await editor.locator('td').first().click();
  await choose(page, '表格工具', '增加列');
  const headings = editor.locator('th');
  await expect(headings).toHaveCount(4);
  const aligned = () => headings.first().evaluate(node => getComputedStyle(node).textAlign);
  const previous = await aligned();
  await choose(page, '表格工具', '列右对齐');
  await expect.poll(aligned).toBe('right');
  await choose(page, '表格工具', '删除表格');
  await expect(headings).toHaveCount(0);
  await editor.press('Control+z');
  await expect(headings).toHaveCount(4);
  await expect.poll(aligned).toBe('right');
  await editor.press('Control+z');
  await expect.poll(aligned).toBe(previous);
  await editor.press('Control+z');
  await expect(headings).toHaveText(['甲', '乙', '丙']);
  await expect(editor.locator(':scope > p')).toHaveText(['前', '后']);
});

for (const gap of ['\n', '\n\n', '\r\n\r\n']) {
  test('R085 连插分隔线可逐次撤销，保留元数据间隔 ' + JSON.stringify(gap), async ({page}) => {
    const eol = gap.startsWith('\r') ? '\r\n' : '\n';
    const initial = ['---', 'title: A', '---'].join(eol) + gap + ['# 首章', '', '正文'].join(eol);
    const editor = await begin(page, initial);
    await expect(editor).toBeFocused();
    await editor.press('Control+End');
    const raw = async () => {
      const doc = (await readLibrary(page)).imported[0];
      return doc.draft ?? doc.content;
    };
    for (const count of [1, 2]) {
      await choose(page, '插入', '插入分隔线');
      await expect(editor.locator('hr')).toHaveCount(count);
      await expect.poll(raw).toBe(initial + (eol + eol + '---').repeat(count));
    }
    await editor.press('Control+z');
    await expect.poll(raw).toBe(initial + eol + eol + '---');
    await editor.press('Control+z');
    await expect.poll(raw).toBe(initial);
    await expect(editor.locator('h1')).toHaveText('首章');
  });
}
