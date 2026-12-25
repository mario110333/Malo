import { test, expect, type Page } from '@playwright/test';

async function seed(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        imported: [
          {
            id: 'notice-doc',
            name: '提示验收.md',
            content: '# 提示验收\n\n观察与记录。\n\n## 下一节\n\n继续观察。',
            origin: '本地导入',
            addedAt: 1,
          },
        ],
        activeId: 'notice-doc',
        settings: { theme: 'dark', followSystemTheme: false },
      }),
    ),
  );
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: '提示验收', exact: true }),
  ).toBeVisible();
}
const search = (page: Page) =>
  page.getByRole('textbox', { name: '搜索本文内容', exact: true });
async function sourceFind(page: Page) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Markdown 源码', exact: true })
    .click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.keyboard.press('Control+f');
  await search(page).fill('观察');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
}
async function enableRegexp(page: Page) {
  await page.locator('#workspace-find-options').click();
  await page
    .getByRole('menuitemcheckbox', { name: '正则表达式', exact: true })
    .click();
  await page.locator('#workspace-find-options').click();
}
async function findObject(page: Page, name: '正文' | '源码') {
  await page.locator('#workspace-find-scope').click();
  await page
    .locator('#workspace-find-scope-menu')
    .getByRole('button', { name, exact: true })
    .click();
}

test('source fallback feedback expires without interaction in real time', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await seed(page);
  await sourceFind(page);
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(page.locator('.find-status')).toHaveText(/已切换为正文查找/);
  await page.screenshot({
    path: 'output/b4-search-notice-fix/notice-open.png',
  });
  await expect(page.locator('.find-status')).toHaveCount(0, { timeout: 4500 });
  await expect(search(page)).toHaveValue('观察');
  await page.screenshot({
    path: 'output/b4-search-notice-fix/notice-expired.png',
  });
  expect(errors).toEqual([]);
});

test('temporary search feedback dismisses outside, manually and on session exit without stale reopening', async ({
  page,
}) => {
  await seed(page);
  await sourceFind(page);
  await enableRegexp(page);
  await findObject(page, '正文');
  const notice = page.locator('.find-status');
  await expect(notice).toContainText('正文使用字面查找，源码正则已保留');
  await notice.click({ position: { x: 12, y: 12 } });
  await expect(notice).toBeVisible();
  await page.mouse.click(720, 95);
  await expect(notice).toHaveCount(0);
  await expect(search(page)).toHaveValue('观察');
  await findObject(page, '源码');
  await findObject(page, '正文');
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: '关闭提示', exact: true }).click();
  await expect(notice).toHaveCount(0);
  await findObject(page, '源码');
  await findObject(page, '正文');
  await expect(notice).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notice).toHaveCount(0);
  await expect(search(page)).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(search(page)).toBeVisible();
  await expect(notice).toHaveCount(0);
  await findObject(page, '源码');
  await findObject(page, '正文');
  await expect(notice).toBeVisible();
  await page.locator('#workspace-find-scope').click();
  await page.getByRole('button', { name: '资料库内容', exact: true }).click();
  await expect(page.locator('.library-content-search')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('repeated bookmark feedback renews its lifetime and outside clicks dismiss ordinary feedback', async ({
  page,
}) => {
  await seed(page);
  await page.clock.install();
  await page.locator('#document-aux-bookmarks').click();
  const add = page.getByRole('button', { name: '添加书签', exact: true });
  await add.focus();
  await add.press('Enter');
  const notice = page.locator('output.notice');
  await expect(notice).toContainText('添加书签');
  const message = await notice.textContent();
  await page.clock.runFor(1400);
  await add.press('Enter');
  await expect(notice).toHaveText(message!);
  await page.clock.runFor(900);
  await expect(notice).toBeVisible();
  await page.clock.runFor(1400);
  await expect(notice).toHaveCount(0);
  await add.press('Enter');
  await expect(notice).toBeVisible();
  await page.mouse.click(720, 95);
  await expect(notice).toHaveCount(0);
});

test('actionable search errors and whitespace guidance remain until their cause is resolved', async ({
  page,
}) => {
  await seed(page);
  await sourceFind(page);
  await enableRegexp(page);
  await search(page).fill('[');
  const status = page.locator('.find-status');
  await expect(status).toHaveAttribute('role', 'alert');
  await page.clock.install();
  await page.clock.runFor(5000);
  await page.mouse.click(720, 95);
  await expect(status).toHaveAttribute('role', 'alert');
  await expect(
    status.getByRole('button', { name: '重试', exact: true }),
  ).toBeVisible();
  await search(page).fill('观察');
  await expect(status).toHaveCount(0);
  await findObject(page, '正文');
  await search(page).fill('   ');
  await expect(status).toContainText('仅空白查询请使用源码查找');
  await page.clock.runFor(5000);
  await page.mouse.click(720, 95);
  await expect(status).toContainText('仅空白查询请使用源码查找');
  await search(page).fill('观察');
  await expect(status).toHaveCount(0);
});
