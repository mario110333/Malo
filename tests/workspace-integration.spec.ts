import { test, expect, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

async function setup(page: Page) {
  await page.goto('/'); await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'first.md', mimeType: 'text/markdown', buffer: Buffer.from('# First\n\nFirst paragraph selected for seamless visual editing.\n\nSecond paragraph continues the selection.\n\n' + 'Reading paragraph.\n\n'.repeat(120)) },
    { name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second\n\nSecond document has its own reading progress.\n\n' + 'Another paragraph.\n\n'.repeat(150)) },
  ]);
}

test('menus toggle closed and library rail stays in place with a single header row', async ({ page }) => {
  await setup(page);
  for (const name of ['文件', '编辑']) {
    const trigger = page.getByRole('button', { name, exact: true });
    await trigger.click(); await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await trigger.click(); await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.focus(); await page.keyboard.press('Enter'); await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape'); await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }
  const before = await page.getByRole('button', { name:'收起左侧文档库', exact:true }).boundingBox();
  await page.getByRole('button', { name:'收起左侧文档库', exact:true }).click();
  const after = await page.getByRole('button', { name:'展开左侧文档库', exact:true }).boundingBox();
  expect(after!.x).toBe(before!.x); expect(after!.y).toBe(before!.y);
  await page.getByRole('button', {name:'双文档对照',exact:true}).click();
  for (const trigger of await page.locator('.compare-pane .action-menu > button').all()) {
    await trigger.click(); await expect(trigger).toHaveAttribute('aria-expanded','true');
    await trigger.click(); await expect(trigger).toHaveAttribute('aria-expanded','false');
  }
  for (const width of [1440,800,600]) {
    await page.setViewportSize({width,height:900});
    await expect.poll(async()=>page.locator('.reading-stage').evaluate(e=>e.getBoundingClientRect().left)).toBeGreaterThanOrEqual(48);
    const boxes = await page.locator('.topbar .header-menus, .topbar .current-title, .topbar .top-actions').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().toJSON()));
    for(let i=0;i<boxes.length;i++) { expect(boxes[i].bottom).toBeLessThanOrEqual(56); if(i) expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i-1].right); }
    await expect(page.getByRole('button',{name:'展开左侧文档库',exact:true})).toBeVisible();
  }
});

test('file and edit menus, splitter drag and pressed scroll buttons', async ({ page }) => {
  await setup(page);
  await expect(page.getByRole('button', { name: '导出', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await expect(page.getByRole('button', { name: '导出', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await clickAction(page, '源码编辑'); await clickAction(page, '源码预览');
  await expect(page.getByRole('button', { name: '同步滚动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const divider = page.getByRole('separator', { name: '调整源码与预览宽度' });
  const rect = (await divider.boundingBox())!;
  await page.mouse.move(rect.x + 4, rect.y + 100); await page.mouse.down(); await page.mouse.move(rect.x + 100, rect.y + 100, { steps: 8 }); await page.mouse.up();
  expect(Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(55);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const compare = page.getByRole('separator', { name: '调整双文档宽度' });
  await compare.focus(); await compare.press('ArrowRight');
  await expect(compare).toHaveAttribute('aria-valuenow', '52');
  await expect(page.locator('.comparison-toolbar input')).toHaveCount(0);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.document-panels')).toHaveClass(/mode-read/);
  await expect(divider).toHaveCount(0);
});

test('reading selection moves into visual editor and annotations survive both modes', async ({ page }) => {
  await setup(page);
  await page.locator('.reader-scroll article p').first().evaluate(first => { const range = document.createRange(); range.setStart(first.firstChild!, 0); range.setEnd(first.nextElementSibling!.firstChild!, 16); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); });
  const bubble = page.getByRole('toolbar', { name: '添加高亮' });
  await expect(bubble).toBeVisible();
  const geometry = await page.evaluate(() => ({ selection: getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON(), bubble: document.querySelector('.selection-bubble')!.getBoundingClientRect().toJSON() }));
  expect(Math.min(Math.abs(geometry.bubble.bottom - geometry.selection.top), Math.abs(geometry.bubble.top - geometry.selection.bottom))).toBeLessThan(25);
  await bubble.getByRole('button', { name: '编辑选中文字', exact: true }).click();
  const editor = page.getByRole('textbox', { name: '可视化文档编辑' });
  await expect(editor).toBeVisible();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain('First paragraph');
  const editingBubble = page.getByRole('toolbar', { name: '选中文字格式' });
  await editingBubble.getByRole('button', { name: '选择高亮颜色', exact: true }).click();
  await editingBubble.getByRole('button', { name: '选择高亮颜色', exact: true }).click();
  await expect(page.getByRole('menu', { name: '选择批注颜色' })).toBeHidden();
  await editingBubble.getByRole('button', { name: '选择高亮颜色', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '紫色', exact: true }).click();
  await editingBubble.getByRole('button', {name:'高亮选中文字',exact:true}).click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('visual-purple')?.size)).toBe(1);
  await page.getByRole('button', { name: '返回阅读', exact: true }).click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('moon-purple')?.size)).toBe(1);
  await expect(page.locator('.annotation-card output')).toHaveCount(0);
});

test('comparison progress persists globally and sidebar toggle does not change', async ({ page }) => {
  await setup(page); await clickAction(page, '全文编辑');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left]');
  await expect(left.locator('.compare-tools output')).toHaveCount(0);
  await left.locator('.compare-scroll').evaluate(element => { element.scrollTop = 1200; });
  await expect.poll(async () => Number((await left.locator('.reading-progress-value > output').innerText()).replace('%', ''))).toBeGreaterThan(0);
  await expect.poll(async () => Object.values((await readLibrary(page)).positions ?? {}).some(position => position.percent > 0)).toBe(true);
  await expect(page.getByRole('button', { name: '对照模式请使用各文档内的侧栏工具', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(page.locator('.document-panels')).toHaveClass(/mode-read/);
  await page.reload(); await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect.poll(() => left.locator('.compare-scroll').evaluate(element => element.scrollTop)).toBeCloseTo(1200, 0);
});

test('collapsed library control stays in left rail and comparison selection has local tools', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: '收起左侧文档库', exact: true }).click();
  const button = page.getByRole('button', { name: '展开左侧文档库', exact: true });
  expect(await button.evaluate(element => !!element.closest('.library-panel'))).toBe(true);
  await expect(button).toBeVisible();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.locator('[data-side=right] article p').first().evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); getSelection()!.removeAllRanges(); getSelection()!.addRange(range); });
  await page.getByRole('toolbar', { name: '选中文字工具' }).getByRole('button', { name: '编辑选中文字', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '可视化文档编辑' }).locator('h1')).toHaveText('Second');
});
