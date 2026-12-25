import { expect, test } from '@playwright/test';

test('whole document guards paragraph adoption, translated sections and measurement meaning', async ({
  page,
}) => {
  const north = '北站每日 09:00 检查消防水泵，并记录压力。';
  const south = '南站每日 17:00 检查排水泵，并记录流量。';
  const table = '| 项目 | 金额 |\n| --- | --- |\n| 实付 | 5 万元 |';
  const source = ['# 各站规定', north, south, table].join('\n\n');
  let result = '',
    calls = 0;
  await page.route('https://api.deepseek.com/chat/completions', (route) => {
    calls++;
    return route.fulfill({
      json: {
        choices: [
          {
            message: { role: 'assistant', content: result },
            finish_reason: 'stop',
          },
        ],
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: '各站规定.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(source),
  });
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '全文 AI', exact: true }).click();
  const workspace = page.locator('.ai-document-sidebar[open]');
  await workspace.getByRole('button', { name: '配置 AI 服务' }).click();
  const settings = page.getByRole('dialog', { name: 'AI 服务', exact: true });
  await settings.getByLabel('AI API 凭据').fill('local-document-fixture');
  await settings.getByRole('button', { name: '保存并返回' }).click();
  async function submit(label: string, answer: string) {
    result = answer;
    await workspace.getByRole('button', { name: label+'全文', exact: true }).click();
  }
  await submit(
    '重写',
    [
      '# 各站规定',
      south.replace('检查', '核查'),
      north.replace('检查', '核查'),
      table,
    ].join('\n\n'),
  );
  await workspace.getByRole('button', { name: '对照修改' }).click();
  const review = page.getByRole('dialog', { name: '对照修改', exact: true });
  await expect(review.locator('[data-side=left] [data-current-change]')).toContainText('北站');
  await expect(review.locator('[data-side=right] [data-current-change]')).toContainText('北站');
  await expect(review.getByRole('button', { name: '采纳此处' })).toBeEnabled();
  await review.getByRole('button', { name: '下一处' }).click();
  await expect(review.locator('[data-side=right] [data-current-change]')).toContainText('南站');
  await expect(review.getByRole('button', { name: '采纳此处' })).toBeEnabled();
  await review.getByRole('button', { name: '返回 AI' }).click();

  const translatedTable =
    '| Item | Amount |\n| --- | --- |\n| Paid | CNY 50,000 |';
  await submit(
    '翻译',
    '# Stations\n\nInspect the north station.\n\n' + translatedTable,
  );
  await expect(
    workspace.getByRole('button', { name: '复制已收到的文字' }),
  ).toBeVisible();
  await expect(
    workspace.getByRole('button', { name: '保存为独立副本' }),
  ).toHaveCount(0);
  await submit('润色', source.replace('5 万元', '5 元'));
  await expect(
    workspace.getByRole('button', { name: '复制已收到的文字' }),
  ).toBeVisible();
  await expect(
    workspace.getByRole('button', { name: '保存为独立副本' }),
  ).toHaveCount(0);
  await submit(
    '翻译',
    'Stations\n========\n\nInspect the fire pump at 09:00.\n\nInspect the drainage pump at 17:00.\n\n' +
      translatedTable,
  );
  await expect(
    workspace.getByRole('button', { name: '保存为独立副本' }),
  ).toBeEnabled();
  expect(calls).toBe(4);
});
