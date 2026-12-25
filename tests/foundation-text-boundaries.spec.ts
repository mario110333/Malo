import { installSaveRecoveryNative } from './support/save-recovery-native';
import { documentMenu } from './support/malo';
import { test, expect } from '@playwright/test';
import { mock } from 'node:test';
import { createEditorSwitchTicket, failEditorSwitch, markEditorReady, waitForEditorSwitch } from '../lib/editor-session';
import { readLibrary } from './support/storage';

test('切换前端已按时载入时不误判超时，旧稿、挂载失败仍回退', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = () => waitForEditorSwitch(createEditorSwitchTicket('slow', 'source', 'new'));
    const success = pending();
    mock.timers.tick(2990);
    markEditorReady('source', 'slow', 'new');
    mock.timers.tick(40);
    expect(await success).toBe(true);

    const stale = pending();
    markEditorReady('source', 'slow', 'old');
    mock.timers.tick(3000);
    expect(await stale).toBe(false);

    const failed = pending();
    markEditorReady('source', 'slow', 'new');
    failEditorSwitch('source', 'slow');
    mock.timers.tick(40);
    expect(await failed).toBe(false);
  } finally {
    mock.timers.reset();
  }
});

// The worker threshold is strictly > 100000. Compare content at both sides
// of it and at the large-document target. These are correctness checks.
for (const extension of ['txt', 'md']) {
  for (const length of [99_999, 100_000, 100_001, 1_000_000]) {
    test(extension + ' ' + length + ' 码元在阅读、正文、源码间往返不丢字', async ({ page }) => {
      const first = '**同一段落**';
      const content = first + '\n\n' +
        ('保留原文，不省略标记。'.repeat(15) + '\n\n').repeat(Math.ceil(length / 140)).slice(0, length - first.length - 5) +
        '末句。';
      expect(content.length).toBe(length);
      if (extension === 'txt') await installSaveRecoveryNative(page,'cross-format');
      await page.addInitScript(({ content, extension }) => {
        const imported = [{ id: 'read', name: '底稿.' + extension, filePath:'D:/底稿.'+extension, assetRoot:'D:/', fileVersion:'v1', fileKind:extension==='txt'?'text':'markdown', content, origin: '本地导入', addedAt: 1 }];
        localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'read' }));
      }, { content, extension });
      await page.goto('/');
      const article = page.locator('article.markdown-body');
      const start = article.locator('p').first();
      await expect(start).toHaveText(extension === 'txt' ? first : '同一段落', { timeout: 12000 });
      expect(await article.locator('.reading-chunk').count() > 0).toBe(length > 100_000);
      await expect(page.locator('.ProseMirror,.cm-editor')).toHaveCount(0);
      await start.click();
      const body = page.locator('.ProseMirror');
      await expect(body).toBeFocused({ timeout: 12000 });
      await body.press('Control+End');
      if (length === 100_001) {
        await body.press('Control+Shift+Home');
        expect(await body.evaluate(root => {
          const selection = window.getSelection();
          return selection?.anchorNode === root.lastChild?.lastChild &&
            selection?.anchorOffset === root.lastChild?.textContent?.length &&
            selection?.focusOffset === 0 && !!root.firstChild?.contains(selection?.focusNode);
        })).toBe(true);
        await body.press('Control+End');
        await body.press('Backspace');
        await expect(body.locator('p').last()).toHaveText(/末句$/);
        await expect(body.locator('p').last()).toBeInViewport();
        await body.press('Control+z');
        await expect(body.locator('p').last()).toContainText('末句。');
        await body.press('Control+End');
      }
      await page.keyboard.insertText('新');
      const matches = async (expected: string) => {
        const doc = (await readLibrary(page)).imported[0];
        return (doc.draft ?? doc.content) === expected;
      };
      await expect.poll(() => matches(content + '新'), { timeout: 10000 }).toBe(true);
      async function convert(kind:string) {
        await page.keyboard.press('Control+Shift+s');
        await expect.poll(async () => (await readLibrary(page)).imported[0].fileKind, {timeout:10000}).toBe(kind);
        expect(await matches(content + '新')).toBe(true);
      }
      if (extension === 'txt') {
        await documentMenu(page).click();
        await expect(page.getByRole('menuitem', {name:'Markdown 源码'})).toHaveCount(0);
        await page.keyboard.press('Escape');
        await convert('markdown');
      }
      await documentMenu(page).click();
      await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
      const source = page.locator('.cm-content');
      // A failed focus probe on the outgoing million-unit editor triggers
      // a Playwright ARIA snapshot of every deferred paragraph.
      await source.waitFor({ state: 'attached', timeout: 12000 });
      await expect(source).toBeFocused();
      if (extension === 'txt') await convert('text');
      await source.press('Control+Home');
      await page.keyboard.insertText('前');
      await expect.poll(() => matches('前' + content + '新'), { timeout: 10000 }).toBe(true);
      await source.press('Control+z');
      await expect.poll(() => matches(content + '新')).toBe(true);
      await page.getByRole('button', { name: '返回正文', exact: true }).click();
      await expect(body).toBeVisible({ timeout: 12000 });
      await expect(body.locator('p').last()).toContainText('末句。新');
      expect(await matches(content + '新')).toBe(true);
    });
  }
}
