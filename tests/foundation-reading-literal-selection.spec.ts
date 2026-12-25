import { test, expect, type Page } from '@playwright/test';
import { compareWith } from './support/malo';
import { readFile } from 'node:fs/promises';

const prefix = '未选前缀';
const suffix = '未选后缀';
const selected = '  **星号** [链接](path) \\ <em>文本</em>\t \n\n\n  \n\t_末行_   ';

async function selectLiteral(page: Page, text: string, paired = false) {
  const before = paired ? '未选\n'.repeat(19) : '';
  const after = paired ? '\n' + '未选'.repeat(51000) : '';
  const content = (before + prefix + text + suffix + after).replaceAll('\n', '\r\n');
  const imported = [
    { id: 'peer', name: '对照.md', content: '**另一篇**', origin: '本地导入', addedAt: 1 },
    { id: 'txt', name: '字面.txt', content, origin: '本地导入', addedAt: 2 },
  ];
  await page.addInitScript(({ imported, paired }) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: paired ? 'peer' : 'txt' }));
    // Only collect the application's proposed clipboard text inside this test page.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    });
  }, { imported, paired });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  if (paired) await compareWith(page,'txt');
  const root = page.locator(paired ? '.compare-pane[data-side=right]' : '.document-panels');
  const article = root.locator('article[data-plain-text]');
  await expect(article).toContainText(prefix);
  await article.evaluate((element, { prefix, suffix }) => {
    const paragraphs = Array.from(element.querySelectorAll('p'));
    const first = paragraphs.find(p => p.textContent?.startsWith(prefix))!;
    const last = paragraphs.find(p => p.textContent?.endsWith(suffix))!;
    first.scrollIntoView({ block: 'center' });
    window.getSelection()!.setBaseAndExtent(
      last.firstChild!, last.textContent!.length - suffix.length, first.firstChild!, prefix.length,
    );
  }, { prefix, suffix });
  const bubble = page.locator('.selection-bubble:visible');
  await expect(bubble).toBeVisible();
  const result = await article.evaluate(node => {
    const data = new DataTransfer();
    const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data });
    node.dispatchEvent(event);
    return { handled: event.defaultPrevented, plain: data.getData('text/plain'), types: [...data.types] };
  });
  expect.soft(result).toEqual({ handled: true, plain: text, types: ['text/plain'] });
  await bubble.getByRole('button', { name: '复制', exact: true }).click();
  expect.soft(await page.evaluate(() => document.body.dataset.copied)).toBe(text);
  return bubble;
}

for (const paired of [false, true]) {
  test('TXT reading selection preserves literal symbols and whitespace through copy and HTML export ' + (paired ? 'across chunks on the right' : 'in single view'), async ({ page }) => {
    const bubble = await selectLiteral(page, selected, paired);
    await bubble.getByRole('button', { name: '更多选区命令', exact:true }).click();
    await bubble.getByRole('menuitem', { name: '导出选区', exact: true }).click();
    await expect(page.locator('.export-document-name')).toContainText('字面-选区.txt');
    await page.getByLabel('导出格式', { exact: true }).selectOption('html');
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
    const html = await readFile(await (await pending).path(), 'utf8');
    const exported = await page.evaluate(html => {
      const article = new DOMParser().parseFromString(html, 'text/html').querySelector('article')!;
      return { text: article.textContent, markup: article.querySelectorAll('em,strong,a').length };
    }, html);
    expect(exported).toEqual({ text: selected, markup: 0 });
  });
}

test('TXT reading fallback copies the selected lines without browser paragraph spacing', async ({ page }) => {
  const bubble = await selectLiteral(page, selected + '\n' + '字'.repeat(5100));
  await expect(bubble).toHaveAttribute('aria-label', '选中文字工具');
});

test('TXT reading selection inside one line preserves both partial endpoints', async ({ page }) => {
  await selectLiteral(page, '  **逐字** [文]  ');
});
