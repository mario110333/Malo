import { test, expect, type Page } from '@playwright/test';

async function mount(page: Page, collection = false) {
  await page.goto('/test-fixtures/annotation-state.html' + (collection ? '?collection' : ''));
  await expect(page.locator('#records')).toBeAttached();
}

test('R141 deleting a thread keeps its identity across a list reorder', async ({ page }) => {
  await mount(page);
  const cards = page.locator('.annotation-panel [data-annotation-id]');
  const first = page.locator('[data-annotation-id="first"]');
  const before = await page.locator('#records').textContent();
  await first.getByLabel('回复批注', {exact: true}).fill('未提交内容');
  await first.getByRole('button', {name: '删除批注'}).click();
  const dialog = page.locator('.delete-annotation');
  await expect(dialog).toContainText('关联的笔记、回复和未提交输入也会移除');
  // Re-render the parent during the modal without sending a user click through it.
  await page.locator('#reorder').dispatchEvent('click');
  await expect(cards.first()).toHaveAttribute('data-annotation-id', 'second');
  await dialog.getByRole('button', {name: '确认删除批注'}).click();
  await expect(cards).toHaveCount(1);
  const expected = JSON.parse(before!) as { items: { id: string }[] };
  expected.items = expected.items.filter(item => item.id !== 'first').reverse();
  await expect(page.locator('#records')).toHaveText(JSON.stringify(expected));
});

test('R143 selecting same-name documents follows rename and removal while the picker stays open', async ({ page }) => {
  await mount(page);
  const notes = page.locator('.malo-notes');
  const scope = notes.getByLabel('文档范围');
  await scope.selectOption('selected');
  const checks = notes.locator('.note-sources input');
  await checks.first().check();
  await checks.last().check();
  const rows = notes.locator('.note-row');
  await expect(rows).toHaveCount(3);
  await page.locator('#rename').click();
  await expect(notes.locator('.note-sources')).toContainText('乙稿');
  await expect(rows.filter({hasText: '乙稿'})).toHaveCount(1);
  await page.locator('#remove').click();
  await expect(checks).toHaveCount(1);
  await expect(checks.first()).toBeChecked();
  await expect(rows).toHaveCount(2);
  await expect(notes.locator('.notes-filter output')).toHaveText('2 条');
  await expect(scope.locator('option:checked')).toHaveText('所选 · 1');
  await checks.first().uncheck();
  await expect(rows).toHaveCount(0);
  await expect(notes).toContainText('暂无书签与批注');
});

test('R148 evidence states distinguish a verified link, stale quote, unknown version and missing source', async ({ page }) => {
  await mount(page, true);
  const box = page.locator('.annotation-collection');
  await box.getByLabel('批注整理查询范围').selectOption('library');
  await box.getByRole('button', {name: '查找已提交批注'}).click();
  const row = (id: string) => box.locator('.annotation-card').filter({hasText: '说明-' + id});
  await expect(box.getByRole('button', {name: '回到已核实批注'})).toHaveCount(1);
  await expect(row('second')).toContainText('来源已过期，保留原句');
  await expect(row('other')).toContainText('批注来源版本或位置未知');
  await expect(row('absent')).toContainText('来源缺失，保留原句');
  await expect(row('absent').locator('button')).toHaveCount(0);
  await expect(box.locator('blockquote')).toHaveText(Array(4).fill('原稿与旧摘录') as string[]);
  await row('first').locator('summary').click();
  await expect(row('first').locator('details')).toContainText('资料ID：a · 批注ID：first');
  await row('first').getByRole('button', {name: '回到已核实批注'}).click();
  await expect(page.locator('#visited')).toHaveText('a/first');
  await row('second').getByRole('button', {name: '定位原句'}).click();
  await expect(page.locator('#visited')).toHaveText('a/second');
  await expect(box).toContainText('原位置无法可靠定位，原句仍保留。');
});
