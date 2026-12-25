import { compareWith, documentMenu } from './support/malo';
import { expect, test, type Page } from '@playwright/test';
import { installSaveRecoveryNative } from './support/save-recovery-native';
import { readLibrary } from './support/storage';

type Kind = 'text' | 'markdown';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const extension = (kind: Kind) => kind === 'text' ? '.txt' : '.md';

async function open(page: Page, kind: Kind, content: string, paired = false) {
  await installSaveRecoveryNative(page, 'cross-format');
  const name = 'original' + extension(kind);
  const imported = [
    { id: 'start', name, content, origin: '本地导入', addedAt: 1, filePath: 'D:/' + name, assetRoot: 'D:/',
      fileVersion: 'v1', fileKind: kind, encoding: 'utf-8', lineEnding: 'lf' },
    { id: 'peer', name: 'other.md', content: 'Peer line', origin: '本地导入', addedAt: 2 },
  ];
  await page.addInitScript(imported => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'start' }));
  }, imported);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (paired) await compareWith(page,'peer');
  await expect(page.locator('.markdown-body p').first()).toBeVisible();
}

async function enter(page: Page, mode: 'source' | 'body') {
  if (mode === 'source') {
    await documentMenu(page).click();
    await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  } else await page.locator('.markdown-body p').first().click();
  const editor = page.locator(mode === 'source' ? '.cm-content' : '.ProseMirror');
  await editor.press('Control+End');
  return editor;
}

async function saveAs(page: Page, kind: Kind, content: string) {
  await page.keyboard.press('Control+Shift+s');
  const name = 'converted' + extension(kind);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'start'))
    .toMatchObject({ fileKind: kind, name, filePath: 'D:/' + name, content });
  const source = await page.locator('.cm-content').isVisible();
  await expect(source ? button(page,'格式') : button(page,'加粗')).toHaveCount(kind === 'markdown' ? 1 : 0);
  if (source && kind === 'markdown') {
    await button(page,'格式').click();
    await expect(page.getByRole('menuitemcheckbox',{name:'加粗',exact:true})).toBeEnabled();
    await page.keyboard.press('Escape');
  }
}

async function startEditor(page: Page, kind: Kind, content:string, mode:'body'|'source', paired = false) {
  // TXT never offers a Markdown source command. The real path to a running
  // text source session is to save an open Markdown source as TXT.
  const convert = mode === 'source' && kind === 'text';
  await open(page, convert ? 'markdown' : kind, content, paired);
  const editor = await enter(page, mode);
  if (convert) {
    await saveAs(page, 'text', content);
    await editor.press('Control+End');
  }
  return editor;
}

for (const mode of ['source', 'body'] as const) {
  for (const kind of ['text', 'markdown'] as const) {
    test(`${mode} Save As from ${kind} changes shortcuts in the running editor and keeps undo`, async ({ page }) => {
      const editor = await startEditor(page, kind, 'First line', mode);
      await page.keyboard.insertText(' sample');
      const next = kind === 'text' ? 'markdown' : 'text';
      const content = 'First line sample';
      await saveAs(page, next, content);
      await editor.press('Control+End');
      await editor.press('Shift+Home');
      // ProseMirror receives the browser's selectionchange asynchronously.
      if (mode === 'body') await expect(button(page, '更多选区命令')).toBeVisible();
      await editor.press('Control+b');
      if (mode === 'source') await expect(editor).toHaveText(next === 'markdown' ? '**' + content + '**' : content);
      else if (next === 'markdown') await expect(editor.locator('strong')).toHaveText(content);
      else await expect(editor.locator('strong')).toHaveCount(0);
      if (next === 'markdown') await editor.press('Control+z');
      await expect(editor).toHaveText(content);
      await editor.press('Control+z');
      await expect(editor).toHaveText('First line');
      await editor.press('Control+y');
      await expect(editor).toHaveText(content);
    });
  }
  test(`${mode} round trip keeps literal markers through TXT to Markdown and back`, async ({ page }) => {
    const source = '**literal**';
    const editor = await startEditor(page, 'text', source, mode);
    await expect(editor).toHaveText(source);
    await page.keyboard.insertText(' sample');
    await saveAs(page, 'markdown', source + ' sample');
    if (mode === 'body') await expect(editor.locator('strong')).toHaveText('literal');
    await editor.press('Control+End');
    await saveAs(page, 'text', source + ' sample');
    await expect(editor).toHaveText(source + ' sample');
    await expect(editor.locator('strong')).toHaveCount(0);
  });
}

for (const paired of [false, true]) {
  test(`TXT source keeps shared selection tools in ${paired ? 'paired' : 'single'} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 952, height: 592 });
    const editor = await startEditor(page, 'text', 'Plain line', 'source', paired);
    await editor.press('Shift+Home');
    await expect(button(page, '加粗')).toHaveCount(0);
    await expect(button(page, '插入')).toHaveCount(0);
    await expect(button(page, '选区 AI')).toBeVisible();
    await expect(button(page, '导出选区')).toBeVisible();
    if (paired) {
      await button(page, '选区 AI').click();
      const panel = page.locator('.selection-ai-panel');
      await panel.getByRole('button', { name: '翻译', exact: true }).click();
      await panel.locator('.ai-input-preview summary').click();
      await expect(panel.locator('.ai-input-preview')).toContainText('Plain line');
      await expect(panel.locator('.ai-input-preview')).not.toContainText('Peer line');
    } else {
      await button(page, '导出选区').click();
      await expect(page.locator('.export-dialog')).toBeVisible();
    }
  });
}

test('source paste and italic follow format changes and document locking', async ({ page }) => {
  await open(page, 'markdown', 'Prefix');
  const editor = await enter(page, 'source');
  const paste = () => editor.evaluate(node => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Pasted');
    data.setData('text/html', '<strong>Pasted</strong>');
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await saveAs(page, 'text', 'Prefix');
  await editor.press('Control+End');
  await paste();
  await editor.press('Control+a');
  await editor.press('Control+i');
  await expect(editor).toHaveText('PrefixPasted');
  await saveAs(page, 'markdown', 'PrefixPasted');
  await editor.press('Control+a');
  await editor.press('Control+i');
  await expect(editor).toHaveText('*PrefixPasted*');
  await editor.press('Control+End');
  await paste();
  await expect(editor).toHaveText('*PrefixPasted***Pasted**');
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'锁定文档',exact:true}).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await button(page, '格式').click();
  await expect(page.getByRole('menuitemcheckbox',{name:'斜体',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await editor.press('Control+i');
  await paste();
  await expect(editor).toHaveText('*PrefixPasted***Pasted**');
});

test('TXT source leaves a list prefix literal on Enter', async ({ page }) => {
  const editor = await startEditor(page, 'text', 'Plain\n\n- list', 'source');
  await editor.press('Enter');
  await page.keyboard.insertText('next');
  await expect(editor.locator('.cm-line').last()).toHaveText('next');
});
