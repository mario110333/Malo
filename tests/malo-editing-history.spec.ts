import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { start, group } from './support/malo-window';
import { readLibrary } from './support/storage';

const mixed = '**Metro** 地铁';
const plain = 'Metro 地铁';
const bold = '**Metro 地铁**';
const table = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |';
const body = (target: string) => ['# 站台', mixed, '第一段不动。', target, '结尾不动。'].join('\n\n');
const original = body(mixed);

async function open(page: Page) {
  const imported = ['a', 'b'].map((id, i) => ({
    id, name: '车站.md', content: original, addedAt: i + 1, origin: '本地导入',
    locked: id === 'b', filePath: 'D:/Review/' + id + '/车站.md',
  }));
  await start(page, { activeId: 'a', tabSession: { left: group('a', 'b') }, imported });
}

async function saved(page: Page) {
  const docs = (await readLibrary(page)).imported;
  return docs.map(d => [d.id, d.content === original, d.draft ?? d.content]);
}
const state = (target: string) => [['a', true, body(target)], ['b', true, original]];

test('mixed backward selection, table and cancelled link keep independent undo boundaries', async ({ page }) => {
  await open(page);
  const editor = page.locator('.ProseMirror');
  const tools = page.locator('.visual-format-toolbar');
  const toggle = tools.locator('[aria-label="加粗"]');
  const insert = tools.getByRole('button', { name: '插入', exact: true });
  const selection = () => page.evaluate(() => {
    const selected = getSelection()!;
    return { text: selected.toString(), direction: selected.direction };
  });
  const reverse = { text: plain, direction: 'backward' };
  const second = page.locator('article.markdown-body p').filter({ hasText: plain }).nth(1);
  await second.scrollIntoViewIfNeeded();
  const { left, right, y } = await second.evaluate(p => {
    const span = document.createRange();
    span.selectNodeContents(p);
    const box = span.getBoundingClientRect();
    return { left: box.left + 1, right: box.right - 1, y: box.top + box.height / 2 };
  });
  await page.mouse.move(right, y);
  await page.mouse.down();
  await page.mouse.move(left, y, { steps: 8 });
  await page.mouse.up();
  expect(await selection()).toEqual(reverse);
  await expect(toggle).toHaveAttribute('aria-pressed', 'mixed');
  await expect(editor).toHaveCount(0);
  await toggle.click();
  await expect(editor).toBeFocused();
  await expect.poll(() => saved(page)).toEqual(state(plain));
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await selection()).toEqual(reverse);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => saved(page)).toEqual(state(bold));
  expect(await selection()).toEqual(reverse);

  await insert.click();
  await page.getByRole('button', { name: '插入表格', exact: true }).click();
  const grid = page.getByRole('grid', { name: '选择表格行列' });
  await grid.press('ArrowRight');
  await expect(page.locator('.table-picker output')).toContainText('3 列 × 2 行');
  await expect(editor.locator('table')).toHaveCount(0);
  await grid.press('Enter');
  await expect(editor.locator('tr')).toHaveCount(2);
  await expect(editor.locator('th')).toHaveCount(3);
  await expect.poll(() => saved(page)).toEqual(state(table));
  await insert.click();
  await page.getByRole('menuitem', { name: '插入链接', exact: true }).click();
  const frame = page.getByRole('dialog', { name: '插入链接' });
  await frame.getByRole('textbox', { name: '显示文字' }).fill('不应写入');
  await frame.getByRole('button', { name: '取消' }).click();
  await expect(editor).toBeFocused();
  expect(await saved(page)).toEqual(state(table));

  for (const [key, expected] of [
    ['Control+z', bold], ['Control+z', plain], ['Control+z', mixed],
    ['Control+y', plain], ['Control+y', bold], ['Control+y', table],
  ]) {
    await page.keyboard.press(key);
    await expect.poll(() => saved(page)).toEqual(state(expected));
    if (expected !== table) expect(await selection()).toEqual(reverse);
  }
});

test('composition and a locked namesake never accept pending format, insertion or undo commands', async ({ page }) => {
  await open(page);
  await page.locator('article.markdown-body p').last().click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.press('Control+End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  const blocked = (id: string) => page.evaluate(async id => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/editor-session.ts'))!.name;
    const session = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    const busy = session.editorBusy(id);
    const commands = ['bold', 'insert-table:2:3', 'undo'].map(name => session.runEditorCommand(id, name));
    return { busy, commands };
  }, id);
  expect(await blocked('a')).toEqual({ busy: 'composition', commands: [false, false, false] });
  expect(await saved(page)).toEqual(state(mixed));
  await cdp.send('Input.insertText', { text: '中' });
  await cdp.detach();
  const committed = [['a', true, original + '中'], ['b', true, original]];
  await expect.poll(() => saved(page)).toEqual(committed);
  await page.locator('.malo-tab[data-document=b] .malo-tab-switch').click();
  await expect(page.getByRole('button', { name: '解锁文档', exact: true })).toBeVisible();
  await page.locator('article.markdown-body p').last().click();
  await page.keyboard.press('Control+z');
  expect((await blocked('b')).commands).toEqual([false, false, false]);
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  expect(await saved(page)).toEqual(committed);
});

test('repeated whole paragraphs at both document edges require the same text and owner', async ({ page }) => {
  await page.route('**/selection-edges', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/selection-edges');
  const cases = await page.evaluate(async ({ url, phrase }) => {
    const { annotationText, createTextAnchor, rememberReadingSelection, resolveReadingSelection } =
      await import(/* @vite-ignore */ url) as typeof import('../lib/annotations');
    const article = document.createElement('article');
    for (const text of [phrase, phrase]) {
      const p = document.createElement('p');
      p.textContent = text;
      article.append(p);
    }
    const editor = annotationText(article);
    return ['', '\n\n'].flatMap(ending => {
      const source = phrase + '\n\n\n' + phrase + ending;
      return [0, source.lastIndexOf(phrase)].map(offset => {
        const anchor = createTextAnchor(source, offset, offset + phrase.length);
        const before = JSON.stringify(anchor);
        rememberReadingSelection(anchor, 'a', source, true);
        const live = resolveReadingSelection(editor, anchor, 'a');
        return {
          index: editor.segments.findIndex(segment => segment.node === live?.range.startContainer),
          backward: live?.backward,
          wrongDoc: resolveReadingSelection(editor, anchor, 'b') === null,
          changed: resolveReadingSelection({ ...editor, text: editor.text + '改' }, anchor, 'a') === null,
          unchanged: JSON.stringify(anchor) === before,
        };
      });
    });
  }, { url: '/@fs/' + resolve('lib/annotations.ts').replace(/\\/g, '/'), phrase: plain });
  expect(cases).toEqual([0, 1, 0, 1].map(index => ({
    index, backward: true, wrongDoc: true, changed: true, unchanged: true,
  })));
});
