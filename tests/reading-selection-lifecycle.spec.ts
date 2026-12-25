import { test, expect, type Page, type Locator } from '@playwright/test';

async function openDocuments(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page
    .locator('input[type=file][accept=".md,.markdown,.txt"]')
    .setInputFiles(
      ['第一篇', '第二篇'].map((name) => ({
        name: name + '.md',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          '# ' + name + '\n\n首段包含苹果和梨子。\n\n次段包含葡萄和桃子。\n',
        ),
      })),
    );
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
}

async function dragWord(page: Page, paragraph: Locator, word: string) {
  await paragraph.scrollIntoViewIfNeeded();
  const endpoints = await paragraph.evaluate((el, word) => {
    const node = el.firstChild!,
      from = node.textContent!.indexOf(word);
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, from + word.length);
    const rect = range.getBoundingClientRect();
    return {
      from: rect.left + 1,
      to: rect.right - 1,
      y: rect.top + rect.height / 2,
    };
  }, word);
  await page.mouse.move(endpoints.from, endpoints.y);
  await page.mouse.down();
  await page.mouse.move(endpoints.to, endpoints.y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe(word);
}

test('a fresh selection in the document shows its toolbar after returning from comparison', async ({
  page,
}) => {
  await openDocuments(page);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.compare-pane')).toHaveCount(2);
  await page.getByRole('button', { name: '单文档视图', exact: true }).click();
  await expect(page.locator('.compare-pane')).toHaveCount(0);
  await dragWord(
    page,
    page.locator('article.markdown-body:visible p').first(),
    '苹果',
  );
  await expect(
    page
      .locator('.selection-bubble:visible')
      .getByRole('button', { name: '选区 AI' }),
  ).toBeVisible({ timeout: 1800 });
});

test('selecting a new passage from the body while the previous AI workspace is open shows tools for that passage', async ({
  page,
}) => {
  await openDocuments(page);
  const paragraphs = page.locator('article.markdown-body:visible p');
  await dragWord(page, paragraphs.first(), '苹果');
  const bubble = page.locator('.selection-bubble:visible');
  await bubble.getByRole('button', { name: '选区 AI' }).click();
  await expect(page.locator('.ai-workspace-panel[open]')).toBeVisible();
  await dragWord(page, paragraphs.nth(1), '葡萄');
  await expect(bubble.getByRole('button', { name: '选区 AI' })).toBeVisible({
    timeout: 1800,
  });
  await bubble.getByRole('button', { name: '选区 AI' }).click();
  const workspace = page.locator('.ai-workspace-panel[open]');
  await workspace.locator('.ai-input-preview summary').click();
  await expect(workspace.locator('.ai-input-preview .ai-markdown')).toHaveText(
    '葡萄',
  );
});
