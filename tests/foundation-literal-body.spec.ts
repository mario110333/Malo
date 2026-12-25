import { compareWith, documentMenu } from './support/malo';
import { expect, test, type Page } from '@playwright/test';
import { installSaveRecoveryNative, type SaveMode, type SaveUiWindow } from './support/save-recovery-native';
import { readLibrary } from './support/storage';

const original = '# 标题\r\n\r\n**保留星号**\n<> & `code`\t  \r普通字';

async function open(page: Page, both = false, mode: SaveMode = 'normal', content = original, fileKind = 'text') {
  await installSaveRecoveryNative(page, mode);
  const name = fileKind === 'text' ? 'literal.txt' : 'literal.md';
  const imported = [
    { id: 'txt', name, content, origin: '本地导入', addedAt: 1,
      filePath: 'D:/' + name, assetRoot: 'D:/', fileVersion: 'v1',
      fileKind, encoding: 'utf-8', lineEnding: 'mixed' },
    { id: 'peer', name: 'other.md', content: '# Other\n\nPeer', origin: '本地导入', addedAt: 2 },
  ];
  await page.addInitScript(imported => {
    if (!localStorage.getItem('literal-test-seeded')) {
      localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'txt' }));
      localStorage.setItem('literal-test-seeded', 'yes');
    }
  }, imported);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (both) await compareWith(page, 'peer');
  const root = both ? page.locator('.compare-pane[data-side=left]') : page.locator('.document-panels');
  await root.locator('article:visible p').last().click();
  const editor = root.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  return editor;
}

for (const both of [false, true]) {
  test('TXT 正文保留符号和空行，保存载荷与工作稿逐字符一致 ' + (both ? '双栏' : '单篇'), async ({ page }) => {
    const editor = await open(page, both);
    const lines = original.split(/\r\n?|\n/);
    await expect.poll(() => editor.locator('p').allTextContents()).toEqual(lines);
    await editor.press('Control+End');
    const suffix = ' **abc** \\# [跳转](./local) <em>原文</em>';
    await page.keyboard.insertText(suffix);
    await editor.press('Control+z');
    await expect.poll(() => editor.locator('p').allTextContents()).toEqual(lines);
    await editor.press('Control+y');
    await editor.press('Control+s');
    await expect.poll(async () => (await readLibrary(page)).imported[0].fileVersion).toBe('saved-1');
    const expected = original + suffix;
    expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.submitted)).toBe(expected);
    expect((await readLibrary(page)).imported[0].content).toBe(expected);
    await page.reload();
    await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
    expect((await readLibrary(page)).imported[0].content).toBe(expected);
  });
}

test('TXT 输入、回车与多行粘贴不触发 Markdown 语法或吞掉末尾空行', async ({ page }) => {
  const editor = await open(page);
  await editor.press('Control+End');
  await editor.press('Enter');
  await page.keyboard.type('# ');
  await page.keyboard.insertText('正文');
  await editor.press('Control+b');
  const clipboard = '\n**新行**\n\n- 清单\n';
  await editor.evaluate((node, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    data.setData('text/html', '<strong>错误来源</strong>');
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, clipboard);
  await expect(editor.locator('strong, h1, ul, em')).toHaveCount(0);
  await expect.poll(() => editor.locator('p').allTextContents()).toEqual([
    ...original.split(/\r\n?|\n/), '# 正文', '**新行**', '', '- 清单', '',
  ]);
  await editor.press('Control+s');
  await expect.poll(async () => (await readLibrary(page)).imported[0].content).toBe(
    original + '\r\n# 正文' + clipboard.replaceAll('\n', '\r\n'),
  );
});

test('TXT 正文与源码来回只修改实际选中的原文，跨视图撤销重做保留混合换行', async ({ page }) => {
  const editor = await open(page, false, 'cross-format');
  await editor.press('Control+End');
  await page.keyboard.insertText(' **字面**');
  const before = original + ' **字面**';
  await editor.press('Shift+Home');
  await expect(page.getByRole('button', { name: '更多选区命令', exact: true })).toBeVisible();
  await documentMenu(page).click();
  await expect(page.getByRole('menuitem', { name: 'Markdown 源码' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+s');
  const current = async () => (await readLibrary(page)).imported[0];
  await expect.poll(current).toMatchObject({fileKind:'markdown',content:before});
  await editor.press('Control+End');
  await editor.press('Shift+Home');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const source = page.locator('.cm-content');
  await expect(source).toBeFocused();
  await source.press('Control+Shift+s');
  await expect.poll(current).toMatchObject({fileKind:'text',content:before});
  await page.keyboard.insertText('# 源码替换');
  const after = original.replace('普通字', '# 源码替换');
  const draft = async () => { const doc = await current(); return doc.draft ?? doc.content; };
  await expect.poll(draft).toBe(after);
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(editor.locator('p').last()).toHaveText('# 源码替换');
  await editor.press('Control+z');
  await expect.poll(draft).toBe(before);
  await editor.press('Control+y');
  await expect.poll(draft).toBe(after);
});

test('带语法原文跨格式另存后，撤销重做在新格式下按编辑顺序进行，分支切断旧重做', async ({ page }) => {
  const editor = await open(page, false, 'cross-format');
  const current = async () => (await readLibrary(page)).imported[0];
  await editor.press('Control+End');
  await page.keyboard.insertText('A');
  await editor.press('Control+s');
  await expect.poll(current).toMatchObject({ content: original + 'A' });
  await page.keyboard.insertText('B');
  await editor.press('Control+Shift+s');
  await expect.poll(current).toMatchObject({ fileKind: 'markdown', content: original + 'AB' });
  await expect(editor.locator('h1')).toHaveText('标题');
  await editor.press('Control+End');
  await page.keyboard.insertText('C');
  await expect(editor).toContainText('普通字ABC');
  for (const suffix of ['AB', 'A', '']) {
    await editor.press('Control+z');
    await expect(editor.locator('h1')).toHaveText('标题');
    await expect.poll(async () => {
      const doc = await current();
      return doc.draft ?? doc.content;
    }).toBe(original + suffix);
  }
  for (const suffix of ['A', 'AB', 'ABC']) {
    await editor.press('Control+y');
    await expect(editor).toContainText('普通字' + suffix);
  }
  await editor.press('Control+z');
  await editor.press('Control+End');
  await page.keyboard.insertText('D');
  await expect(page.getByRole('button', { name: '重做', exact: true })).toBeDisabled();
  await expect(editor).toContainText('普通字ABD');
});

for (const target of ['start', 'end', 'reverse'] as const) {
  test('跨格式另存后直接输入，保持原文段落的光标或反向选区 ' + target, async ({ page }) => {
    const initial = '**abc**';
    const editor = await open(page, false, 'cross-format', initial, 'markdown');
    await expect(editor.locator('strong')).toHaveText('abc');
    if (target === 'start') await editor.locator('strong').click({ position: { x: 1, y: 5 } });
    else await editor.press('End');
    if (target === 'reverse') {
      await editor.press('Shift+Home');
      await expect(page.getByRole('button', { name: '更多选区命令', exact: true })).toBeVisible();
    } else {
      await expect.poll(() => page.evaluate(() => window.getSelection()?.focusOffset)).toBe(target === 'start' ? 0 : 3);
    }
    await editor.press('Control+Shift+s');
    await expect.poll(async () => (await readLibrary(page)).imported[0].fileKind).toBe('text');
    await expect(editor).toHaveText(initial);
    await expect(editor).toBeFocused();
    if (target === 'reverse') {
      await expect.poll(() => page.evaluate(() => {
        const selected = window.getSelection()!;
        return [selected.toString(), selected.anchorOffset > selected.focusOffset];
      })).toEqual(['abc', true]);
    }
    await page.keyboard.insertText('X');
    const expected = target === 'start' ? 'X**abc**' : target === 'end' ? '**abc**X' : '**X**';
    await expect(editor).toHaveText(expected);
    await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(expected);
  });
}

