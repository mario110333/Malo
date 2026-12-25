import { clickAction } from './support/actions';
import { vitePath } from './support/vite-path';
import { test, expect } from '@playwright/test';
import { createTextAnchor, resolveTextAnchor } from '../lib/annotations';

test('annotation anchors survive inserted paragraphs and reject deleted or ambiguous quotations', () => {
  const quote = '这一段是需要保留的引用文字，它足够长，可以在前后段落被修改后定位。';
  const text = `标题\n\n前文\n${quote}\n后文`;
  const anchor = createTextAnchor(text, text.indexOf(quote), text.indexOf(quote) + quote.length);
  expect(resolveTextAnchor(`新增段落\n${text}`, anchor)).toBe(`新增段落\n${text}`.indexOf(quote));
  expect(resolveTextAnchor(`改写前文\n${quote}\n改写后文`, anchor)).toBe(5);
  expect(resolveTextAnchor(text.replace(quote, ''), anchor)).toBeNull();
  const repeated = '相同前文 引用 相同后文'.repeat(20);
  const at = repeated.indexOf('引用', 80);
  const repeatedAnchor = createTextAnchor(repeated, at, at + 2);
  expect(resolveTextAnchor(repeated, repeatedAnchor)).toBe(at);
  expect(resolveTextAnchor(`插入${repeated}`, repeatedAnchor)).toBeNull();
  expect(resolveTextAnchor('引用', repeatedAnchor)).toBeNull();
});

test('repeated paragraph comments follow a short addition only with unique unchanged neighbours', async ({ page }) => {
  await page.route('**/annotation-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/annotation-test');
  const quote = '值班记录写明，周五在 16:30 完成交接。';
  const result = await page.evaluate(async ({ url, quote }) => {
    const { annotationText, createTextAnchor, resolveAnnotationRange, highlightCoverage, changeHighlight } =
      await import(/* @vite-ignore */ url) as typeof import('../lib/annotations');
    const shared = '早班把积水位置标在了地图上。'.repeat(6);
    const bridge = '长桥第34次交班。' + shared;
    const school = '书院第34次交班。' + shared;
    const paragraphs = [shared, quote, bridge, shared, quote, school];
    const model = (rows: string[], reading = false) => {
      const article = document.createElement('article');
      for (const row of rows) {
        const p = document.createElement('p');
        p.textContent = row;
        article.append(p);
        if (reading) article.append('\n');
      }
      return annotationText(article);
    };
    const markSecond = (rows: string[]) => {
      const source = model(rows, true);
      const start = source.text.lastIndexOf(quote);
      return createTextAnchor(source.text, start, start + quote.length);
    };
    const original = markSecond(paragraphs);
    const locate = (rows: string[], reading = false, anchor = original) => {
      const range = resolveAnnotationRange(model(rows, reading), anchor);
      if (!range) return null;
      const p = range.startContainer.parentElement!;
      return [range.toString(), p.nextElementSibling?.textContent?.slice(0, 2)];
    };
    const added = quote + ' 已核对。';
    const revised = [shared, quote, bridge, shared, added, school];
    const short = markSecond([shared, quote, bridge, shared, quote, '书院']);
    const current = model(revised);
    const copy = (start: number) => createTextAnchor(current.text, start, start + quote.length);
    const first = copy(current.text.indexOf(quote)), second = copy(current.text.lastIndexOf(quote));
    const marks = [{ id: 'mark', documentId: 'doc', anchor: original, color: 'blue', note: '', createdAt: 1 }] as const;
    return {
      coverage: [first, second].map(span => highlightCoverage([...marks], 'doc', span, current).color),
      remaining: [first, second].map(span => changeHighlight([...marks], 'doc', span, null, current).length),
      before: locate(paragraphs),
      editing: locate(revised),
      reading: locate(revised, true),
      changed: locate([shared, quote, bridge, shared, quote.replace('16:30', '16:45'), school]),
      fewer: locate([shared, quote, school]),
      more: locate([...paragraphs, quote]),
      ambiguous: locate([shared, added, school, shared, added, school]),
      competingExact: locate([shared, quote, school, shared, added, school], true),
      newParagraph: locate([shared, quote, bridge, shared, quote, '已核对。', school]),
      differentPrefix: locate([shared, quote, bridge, '另一段', added, school], true),
      longAddition: locate([shared, quote, bridge, shared, quote + '字'.repeat(65), school]),
      merged: locate([shared, quote + ' ' + quote, school]),
      shortContext: locate([shared, quote, bridge, shared, added, '书院'], true, short),
      shortConflict: locate([shared, quote, '书院', shared, added, '书院'], true, short),
    };
  }, { url: vitePath('lib/annotations.ts'), quote });
  const target = [quote, '书院'];
  expect(result).toEqual({
    coverage: [null, 'blue'], remaining: [1, 0],
    before: target, editing: target, reading: target,
    changed: null, fewer: null, more: null, ambiguous: null, competingExact: null,
    newParagraph: null, differentPrefix: null, longAddition: null,
    merged: null, shortContext: null, shortConflict: null,
  });
});

test('cross-paragraph highlights and notes persist, relocate after edits, and retain deleted quotations', async ({ page }) => {
  const source = '# Notes\n\nFirst paragraph with a sufficiently long quotation to track reliably.\n\nSecond paragraph with extra words.\n\n```js\nconst untouched = 1;\n```';
  await page.setViewportSize({ width: 1500, height: 840 });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  const panel = page.locator('#reading-context:not([inert]) .annotation-card');
  const showPanel = async () => {
    const trigger = page.locator('#document-aux-annotations');
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    await expect(panel).toBeVisible();
  };
  const replaceSource = async (text: string) => {
    await clickAction(page, '源码编辑');
    const editor = page.locator('.cm-content');
    await editor.press('Control+a');
    await page.keyboard.insertText(text);
    await clickAction(page, '全文编辑');
    await expect(page.locator('.ProseMirror')).toBeVisible();
    await showPanel();
  };
  await page.locator('article:visible p').first().evaluate(first => {
    const last = first.nextElementSibling!;
    const range = document.createRange(); range.setStart(first.firstChild!, 0); range.setEnd(last.firstChild!, 16);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  await page.getByRole('toolbar', { name: '添加高亮' }).getByRole('button', { name: '批注', exact: true }).click();
  await page.getByLabel('批注内容',{exact:true}).fill('保留这条笔记');
  await page.getByRole('button',{name:'提交批注',exact:true}).click();
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('moon-comments')?.size)).toBe(1);
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.reload();
  await showPanel();
  await expect(panel.locator('.comment-thread')).toContainText('保留这条笔记');
  await replaceSource('New introduction.\n\n' + source);
  await expect(panel.locator('.annotation-quote')).toBeEnabled();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('visual-comments')?.size)).toBe(1);
  await replaceSource('# Notes\n\nDeleted original paragraphs.');
  await expect(panel.locator('.annotation-warning')).toContainText('待重新关联');
  await expect(panel.locator('.comment-thread')).toContainText('保留这条笔记');
  await page.locator('.ProseMirror p').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('Deleted original paragraphs.');
  await showPanel();
  await page.getByRole('button', { name: '用当前选区重新关联' }).click();
  await expect(panel.locator('.annotation-warning')).toHaveCount(0);
  await expect(panel.locator('.annotation-quote')).toHaveText('Deleted original paragraphs.');
  await expect(panel.locator('.annotation-quote')).toBeEnabled();
  await page.getByRole('button', { name: '删除批注', exact: true }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(0);
});

test('code selection is excluded from annotations', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({ name: 'code.md', mimeType: 'text/markdown', buffer: Buffer.from('# Code\n\n```js\nconst code = 42;\n```') });
  await page.locator('article code').evaluate(code => { const range = document.createRange(); range.selectNodeContents(code); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); });
  await expect(page.getByRole('toolbar', { name: '添加高亮' })).toHaveCount(0);
});
