import { expect, test, type Page } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { translateAiSettings } from '../lib/ai-settings-i18n';
import { messages, translate } from '../lib/i18n';
import { searchErrorLabel } from '../lib/search-error-label';
import { exportProblem, quickViewReason } from '../lib/document-diagnostic-labels';
import { compileSearchPattern, DEFAULT_MATCH_OPTIONS } from '../lib/compact-search';

async function openEnglish(page: Page) {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    settings: { locale: 'en' },
    imported: [{ id: 'sample', name: 'Field notes.md', content: '# Notes\n\n原文 stays unchanged.', origin: '本地导入', addedAt: 1 }],
    activeId: 'sample',
  })));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

test('English AI scope explains excluded content without translating the quoted text', async ({ page }) => {
  await openEnglish(page);
  const search = page.getByRole('button', { name: 'AI search', exact: true });
  if (!(await search.isVisible())) await page.locator('.library-toggle:visible').first().click();
  await search.click();
  const picker = page.locator('.malo-evidence-picker');
  await picker.getByLabel(/Field notes\.md/).check();
  await picker.getByLabel(/Start(ing)? line|First row/i).fill('3');
  await picker.getByRole('button', { name: 'Preview before sending' }).click();
  const scope = page.locator('.malo-question .ai-evidence-scope');
  await expect(scope.locator('blockquote')).toHaveText('原文 stays unchanged.');
  await expect(scope.locator('section > p')).toContainText([/Only selected lines/]);
  await expect(scope.locator('section > p').last()).not.toContainText(/[\p{Script=Han}：]/u);
  await expect(scope.locator('label')).toContainText('Line 3');
  await scope.locator('summary').first().click();
  await expect(scope.locator('blockquote')).toBeHidden();
  await scope.locator('summary').first().click();
  await expect(scope.locator('blockquote')).toHaveText('原文 stays unchanged.');
});

test('English labels and message placeholders are complete', () => {
  const fields = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort().join('|');
  const bad = Object.entries(messages).filter(([key, [english]]) =>
    !english.trim() || /[\p{Script=Han}：，。；]/u.test(english) || fields(key) !== fields(english));
  expect(bad).toEqual([]);
  for (const key of ['批注整理笔记.md', '字段提取核对笔记.md', '原件AI辅助待核笔记.md', '资料问答待核笔记.md']) {
    expect(translate('en', key)).toMatch(/^[A-Za-z &]+\.md$/);
    expect(translate('zh-CN', key)).toBe(key);
  }
  expect(translate('en', '需核对')).toBe('Needs review');
  expect(translate('en', '章节')).toBe('Chapters');
  expect(translate('en', '章节 {name}', {name:'7'})).toBe('Chapter 7');
});

test('Literal Chinese UI keys resolve to English, including conditional labels', async () => {
  const ts = await import('typescript');
  const missing: string[] = [];
  for (const dir of ['app', 'components', 'hooks', 'lib', 'desktop']) {
    for (const name of readdirSync(dir, {recursive: true, encoding: 'utf8'})) {
      if (!/\.tsx?$/.test(name) || name.endsWith('i18n.ts')) continue;
      const file = join(dir, name);
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
      function check(node: import('typescript').Expression) {
        if (ts.isConditionalExpression(node)) {
          check(node.whenTrue);
          check(node.whenFalse);
        } else if (ts.isStringLiteralLike(node) && /\p{Script=Han}/u.test(node.text)) {
          if (!Object.hasOwn(messages, node.text) && !translateAiSettings('en', node.text)) {
            const {line} = source.getLineAndCharacterOfPosition(node.getStart(source));
            missing.push(`${file}:${line + 1} ${node.text}`);
          }
        }
      }
      function visit(node: import('typescript').Node) {
        if (ts.isCallExpression(node)) {
          const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
          if (ts.isIdentifier(callee)) {
            const index = ['t','tr'].includes(callee.text) ? 0 : ['translate','translateAiSettings'].includes(callee.text) ? 1 : -1;
            if (node.arguments[index]) check(node.arguments[index]);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  expect(missing).toEqual([]);
});

test('English errors preserve expressions, document paths and equations', () => {
  const t = (text: string) => translate('en', text);
  let error = '';
  try { compileSearchPattern('[示例', { ...DEFAULT_MATCH_OPTIONS, regexp: true }); }
  catch (failure) { error = (failure as Error).message; }
  expect(searchErrorLabel(error, t)).toMatch(/^Invalid regular expression: .*示例/);
  expect(searchErrorLabel('正则搜索限 2,000,000 个字符；请缩小搜索范围', t)).toContain('2,000,000 characters');
  expect(quickViewReason('快速版式图片尺寸无效（word/图片.png）。', t)).toBe('Invalid image dimensions · word/图片.png');
  const issue = Object.assign(new Error(), { name: 'DocxFormulaError', formula: '原文 + x', reason: '不支持的矩阵行', line: 9 });
  expect(exportProblem(issue, t)).toMatch(/^Line 9 .*Unsupported matrix row.*原文 \+ x$/);
});

test('English settings fit narrow windows, including offline OCR and language changes', async ({page}) => {
  await page.setViewportSize({ width: 480, height: 560 });
  await openEnglish(page);
  await page.locator('.malo-brand .action-menu > button').click();
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click();
  const dialog = page.locator('.settings-window');
  const choose = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
  await expect(dialog.locator('.font-preview')).toContainText('The Station Clock');
  for (const name of ['Typography','Appearance','General','AI service','Document tools','About Malo']) {
    await choose(name);
    const visible = await dialog.innerText();
    expect(visible.replace('Malo · 马洛','').replace('简体中文','').replace('繁體中文','')).not.toMatch(/\p{Script=Han}/u);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  }
  await choose('Document tools');
  const ocr = dialog.getByLabel('Basic offline OCR', {exact:true});
  await expect(ocr).toBeVisible();
  await ocr.uncheck();
  await expect(dialog).toContainText('Offline OCR is off');
  await expect(dialog.getByRole('button', {name:'Set up offline OCR'})).toBeDisabled();
  await choose('General');
  await dialog.getByLabel('Interface language').selectOption('zh-TW');
  await dialog.getByLabel('介面語言').selectOption('zh-CN');
  await dialog.getByLabel('界面语言').selectOption('en');
  await choose('Close settings');
  await expect(page.locator('.markdown-body:visible').first()).toContainText('原文 stays unchanged.');
});

test('English document controls keep their labels visible', async ({page}) => {
  await page.setViewportSize({ width:1280, height:820 });
  await openEnglish(page);
  const fits = async (selector: string) => {
    const element = page.locator(selector).first();
    await expect(element).toBeVisible();
    await expect.poll(() => element.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  };
  await fits('.ai-document-trigger');
  await page.locator('.ai-document-trigger').click();
  await expect(page.locator('.ai-document-trigger')).toHaveAttribute('aria-expanded','true');
  await fits('.ai-document-trigger');
  await page.locator('.ai-document-trigger').click();
  await page.keyboard.press('Control+f');
  await fits('.find-scope > span');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width:360, height:610 });
  await fits('.malo-document-menu .action-menu-label');
});

test('HTML import localizes the reader and diagnostics but preserves the source language', async ({ page }) => {
  await openEnglish(page);
  await page.locator('[data-open-files]').setInputFiles({
    name: 'Example.html', mimeType: 'text/html',
    buffer: Buffer.from('<meta charset="utf-8"><style>p{color:red}</style><h1>原文标题</h1><p>中文原稿</p>'),
  });
  const reader = page.locator('.html-reader');
  await expect(reader).toHaveAccessibleName('Read-only HTML');
  await expect(reader.locator('.html-reader-body')).toContainText('中文原稿');
  await reader.locator('.html-reader-notice summary').click();
  await expect(reader.locator('.html-reader-notice')).toContainText('Original styles removed');
  await expect(reader.locator('.html-reader-notice')).not.toContainText(/\p{Script=Han}/u);
});
