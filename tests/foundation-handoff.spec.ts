import { compareWith, documentMenu, replacePane, undoReplacement, changeScale } from './support/malo';
import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

async function openPair(page: Page) {
  await page.addInitScript(() => {
    const imported = ['a', 'b', 'c'].map((id, index) => ({
      id, name: 'README.md', origin: '本地导入', addedAt: index + 1,
      content: '# Heading ' + id + '\n\nText of ' + id + '.',
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a' }));
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await compareWith(page, 'b');
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await expect(left).toHaveAttribute('data-link-document','a');
  await expect(right).toHaveAttribute('data-link-document','b');
  return { left, right, swap: page.getByRole('button', { name: '交换文档', exact: true }) };
}

// Delay a real lazy module on the development server. The next action must
// never redirect its completion to a different draft or lose buffered input.
async function deferEditor(page: Page, editor: 'markdown' | 'visual') {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/components/' + editor + '-editor.tsx*', async route => {
    await gate;
    await route.continue();
  });
  return release;
}

test('a delayed source editor cannot enter the opposite draft during a swap', async ({page}) => {
  const release = await deferEditor(page, 'markdown');
  try {
    const {left, right, swap} = await openPair(page);
    await documentMenu(page).click();
    await page.getByRole('menuitem', {name:'Markdown 源码', exact:true}).click();
    await swap.click();
    release();
    await expect(left).toHaveAttribute('data-link-document','a');
    await expect(left.locator('.cm-content')).toContainText('Heading a');
    await expect(right.locator('article p')).toHaveText('Text of b.');
    await swap.click();
    await expect(right.locator('.cm-content')).toContainText('Heading a');
  } finally { release(); }
});

test('undoing replacement after swap protects buffered input and keeps the new draft', async ({page}) => {
  const release = await deferEditor(page, 'visual');
  try {
    const {left, right, swap} = await openPair(page);
    await replacePane(page,'left','c');
    await expect(left.locator('article p')).toHaveText('Text of c.');
    await swap.click();
    await right.locator('article p').click();
    await expect(page.locator('.body-input-buffer')).toBeFocused();
    await page.keyboard.insertText('缓冲中的字');
    await undoReplacement(page, 'right');
    release();
    await expect(right).toHaveAttribute('data-link-document','c');
    await expect(right.locator('.ProseMirror')).toContainText('缓冲中的字');
    await undoReplacement(page, 'right');
    await expect(right.locator('article p')).toHaveText('Text of a.');
    await expect(left.locator('article p')).toHaveText('Text of b.');
    await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.id === 'c')?.draft).toContain('缓冲中的字');
    await expect(page.locator('.malo-relation [role=menuitem]').filter({hasText:'撤回右栏换入'})).toHaveCount(0);
  } finally { release(); }
});

test('a remaining view keeps its scale and records later changes in the existing snapshot', async ({page}) => {
  const {left, right} = await openPair(page);
  await replacePane(page,'right','a');
  const increase = () => changeScale(right,'放大文档');
  await increase();
  await expect(right.locator('.reading-zoom-reset')).toHaveText('110%');
  await replacePane(page,'left','b');
  await expect(left.locator('article p')).toHaveText('Text of b.');
  await increase();
  await expect(right.locator('.reading-zoom-reset')).toHaveText('120%');
  await expect.poll(async () => (await readLibrary(page)).tabSession?.right?.tabs.find(item => item.id === 'a')?.zoom).toBe(120);
});

test('E05 the visible left draft retains three undo groups while ten other drafts rotate on the right', async ({page}) => {
  const imported = Array.from({length:11}, (_, i) => ({
    id:'doc' + i, name:i + '.md', origin:'本地导入', addedAt:i + 1, content:'Paragraph ' + i + '.',
  }));
  await page.addInitScript(imported => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'doc0' }));
  }, imported);
  await page.goto('/');
  await expect(page.locator('.markdown-body p').first()).toHaveText('Paragraph 0.');
  await compareWith(page, 'doc1');
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  const editor = left.locator('.ProseMirror');
  await left.locator('article p').click();
  await editor.press('Control+End');
  const changes = ['甲','乙','丙'];
  for (const text of changes) {
    // Separate actual input groups by more than the editor's grouping interval.
    if (text !== changes[0]) await page.waitForTimeout(600);
    await page.keyboard.insertText(text);
  }
  await expect(editor).toHaveText('Paragraph 0.甲乙丙');
  for (const doc of imported.slice(1)) {
    await replacePane(page,'right',doc.id);
    await expect(right.locator('article p')).toHaveText(doc.content);
    await right.locator('article p').click();
    const active = right.locator('.ProseMirror');
    await active.press('Control+End');
    await page.keyboard.insertText('右' + doc.id);
    await expect(active).toHaveText(doc.content + '右' + doc.id);
    await expect(page.locator('.ProseMirror')).toHaveCount(1);
  }
  await left.locator('article p').click();
  await expect(editor).toHaveText('Paragraph 0.甲乙丙');
  for (const [index,count] of [2,1,0,1,2,3].entries()) {
    await editor.press(index < 3 ? 'Control+z' : 'Control+y');
    await expect(editor).toHaveText(imported[0].content + changes.slice(0,count).join(''));
  }
  const expected = imported.map((doc,i) => doc.content + (i ? '右' + doc.id : '甲乙丙'));
  const drafts = async () => (await readLibrary(page)).imported.map(d=>d.draft?.trim());
  await expect.poll(drafts).toEqual(expected);
  await page.reload();
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  expect(await drafts()).toEqual(expected);
});
