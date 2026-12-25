import { compareWith } from './support/malo';
import { test, expect } from '@playwright/test';

const title = '# <b>字面</b> & 标题';
const lines = [title, '', '  **星号**  ', '[原样](file:///not-a-link)', '![](asset.png)', '末行', ''];

test('资料库查找按 TXT 原文匹配，Markdown 仍按可见正文匹配', async ({ page }) => {
  await page.addInitScript(() => {
    const imported = ['md', 'txt'].map((id, index) => ({
      id, name: '段落.' + id, content: '**星号**', origin: '本地导入', addedAt: index + 1,
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'md' }));
  });
  await page.goto('/');
  await expect(page.locator('article strong')).toHaveText('星号');
  await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name: '资料库内容', exact: true }).click();
  const dialog = page.locator('.library-content-search');
  const query = dialog.getByRole('textbox', { name: '搜索资料库内容' });
  await query.fill('星号');
  const results = dialog.locator('[data-library-result]');
  await expect(results).toHaveCount(2);
  await query.fill('**星号**');
  await expect(results).toHaveCount(1);
  await results.first().click();
  await expect(page.locator('article p')).toHaveText('**星号**');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
});

for (const worker of [false, true]) {
  test('TXT 只读预览按行保留字面文本且不解析图片、标题和链接 ' + (worker ? '长文' : '短文'), async ({ page }) => {
    const tail = worker ? '追加文字'.repeat(26000) : '';
    const imported = [
      { id: 'literal', name: '字面.TXT', content: lines.join('\r\n') + tail, origin: '本地导入', addedAt: 1 },
      { id: 'md', name: '格式.md', content: '**星号**', origin: '本地导入', addedAt: 2 },
    ];
    await page.addInitScript(imported => localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'literal' })), imported);
    await page.goto('/');
    for (const dual of [false, true]) {
      if (dual) {
        await compareWith(page, 'md');
        await expect(page.locator('.compare-pane[data-side=right] article strong')).toHaveText('星号');
      }
      const article = page.locator(dual ? '.compare-pane[data-side=left] article' : '.document-panels article');
      await expect(article.locator('p').first()).toHaveText(title);
      await expect(article.locator('h1,b,strong,a,img')).toHaveCount(0);
      expect(await article.locator('p').allTextContents()).toEqual([...lines.slice(0, -1), tail]);
      await expect(article.locator('p').nth(2)).toHaveCSS('white-space', 'pre-wrap');
      await expect(article.locator('p').nth(5)).toHaveAttribute('data-source-line', '6');
    }
  });
}
