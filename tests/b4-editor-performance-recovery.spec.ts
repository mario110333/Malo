import { expect, test } from '@playwright/test';
import { readLibrary } from './support/storage';

test('large visual blocks keep the distant passage, table edits and undoable persisted draft across source views', async ({ page }) => {
  const chunks = ['# Large editing recovery\r\n\r\n'];
  let bytes = Buffer.byteLength(chunks[0]);
  for (let index = 1; bytes < 1024 * 1024; index++) {
    const label = String(index).padStart(4, '0');
    const chunk = `## Section ${label}\r\n\r\nPassage ${label}: ` +
      '中文正文、段落与可见位置。'.repeat(18) +
      `\r\n\r\n| Key ${label} | Value |\r\n| --- | --- |\r\n| Row ${label} | Original |\r\n\r\n~~~text\r\nCode ${label}\r\n~~~\r\n\r\n`;
    chunks.push(chunk); bytes += Buffer.byteLength(chunk);
  }
  const source = chunks.join('');
  const target = String(Math.floor((chunks.length - 1) * 0.6)).padStart(4, '0');
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles({ name: 'large-recovery.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  const readingHeading = page.locator('.document-panels .reader-scroll h2').filter({ hasText: `Section ${target}` });
  // The first jump reveals a previously skipped reading chunk and replaces its
  // estimated height. Navigate again using its real geometry before testing the
  // handoff; the baseline also leaves this heading offscreen after one jump.
  await readingHeading.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await readingHeading.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await expect(readingHeading).toBeInViewport();
  const before = (await readingHeading.boundingBox())!.y;
  const header = page.locator('.main-document-header');
  await header.getByRole('button', { name: '全文编辑', exact: true }).click();
  const editor = page.locator('.ProseMirror');
  const heading = editor.locator('h2').filter({ hasText: `Section ${target}` });
  await expect(heading).toBeInViewport();
  await expect.poll(async () => Math.abs((await heading.boundingBox())!.y - before)).toBeLessThan(10);
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await expect(page.locator('.cm-editor')).toHaveCount(0);

  const cell = editor.locator('td').filter({ hasText: `Row ${target}` });
  await cell.click(); await editor.press('End'); await page.keyboard.insertText(' edited');
  const changed = source.replace(`Row ${target}`, `Row ${target} edited`);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(changed);
  await editor.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await editor.press('Control+y');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(changed);

  const toggle = page.locator('.editing-view-tools').getByRole('button', { name: '源码视图', exact: true });
  await toggle.click();
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await expect(page.locator('.cm-editor')).toHaveCount(1);
  const sourceRow = page.locator('.cm-line').filter({ hasText: `Row ${target} edited` });
  await sourceRow.click();
  const sourceEditor = page.locator('.cm-content');
  await sourceEditor.press('Home'); await sourceEditor.press('Shift+End');
  await page.keyboard.insertText(`| Row ${target} edited | Updated |`);
  const sourceChanged = changed.replace(`| Row ${target} edited | Original |`, `| Row ${target} edited | Updated |`);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(sourceChanged);
  await toggle.click();
  await expect(editor).toHaveCount(1);
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  await expect(editor.locator('td').filter({ hasText: `Row ${target} edited` })).toBeInViewport();
  await editor.locator('td').filter({ hasText: `Row ${target} edited` }).click();
  await editor.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(changed);
  await editor.press('Control+y');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(sourceChanged);
  await editor.press('Control+z'); await editor.press('Control+z');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBeUndefined();
  await editor.press('Control+y'); await editor.press('Control+y');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(sourceChanged);

  // Explicit navigation must still reveal a block which was never laid out.
  const lastLabel = String(chunks.length - 1).padStart(4, '0');
  const last = editor.locator('pre').filter({ hasText: `Code ${lastLabel}` });
  await last.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await expect(last).toBeInViewport();
  await header.getByRole('button', { name: '返回阅读', exact: true }).click();
  await expect(page.locator('.ProseMirror,.cm-editor')).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toBe(sourceChanged);
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.reload();
  await expect.poll(async () => (await readLibrary(page)).imported.find(item => item.name === 'large-recovery.md')?.draft).toBe(sourceChanged);
});
