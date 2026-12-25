import { test, expect, type Page, type Locator } from '@playwright/test';
import { clickAction } from './support/actions';

async function open(page: Page) {
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .setInputFiles(
      ['One', 'Two'].map((name) => ({
        name: name + '.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from(
          '# ' + name + '\n\n' + (name + ' paragraph.\n\n').repeat(100),
        ),
      })),
    );
  await expect(page.locator('article:visible').first()).toContainText('One');
}
async function zoom(page: Page, target: Locator) {
  await target.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
}
async function peek(page: Page, screenshot = false) {
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  const field = page.getByRole('spinbutton', { name: '字号数值' });
  await field.fill('19');
  await field.fill('20');
  await expect(page.locator('.settings-window')).toHaveClass(/is-peeking/);
  await expect(page.locator('.settings-window')).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  if (screenshot)
    await page.screenshot({ path: 'work/mode-adaptation-settings-peek.png' });
  await field.press('Enter');
  await expect(page.locator('.settings-window')).not.toHaveClass(/is-peeking/);
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
}

test('settings peek works in visual, source, source preview and both document modes', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '全文编辑');
  await peek(page);
  await expect(page.locator('.visual-document:visible')).toHaveCSS(
    'font-size',
    '20px',
  );
  await clickAction(page, '源码编辑');
  await peek(page);
  await clickAction(page, '源码预览');
  await peek(page);
  await page.getByRole('button', { name: '返回阅读', exact: true }).click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await peek(page);
  await page.getByRole('button', { name: '编辑左侧文档', exact: true }).click();
  await peek(page, true);
  await expect(page.locator('[data-side=left] .visual-document')).toHaveCSS(
    'font-size',
    '20px',
  );
});

test('Ctrl wheel scales only the hovered source or preview in columns and rows', async ({
  page,
}) => {
  await open(page);
  await clickAction(page, '源码预览');
  const source = page.locator('.cm-scroller'),
    preview = page.locator('.reader-scroll:visible article');
  await zoom(page, source);
  await expect(source).toHaveCSS('font-size', '15.4px');
  await expect(preview).toHaveCSS('zoom', '1');
  await zoom(page, preview);
  await expect(preview).toHaveCSS('zoom', '1.1');
  await expect(source).toHaveCSS('font-size', '15.4px');
  await page.getByRole('button', { name: '源码视图选项', exact: true }).click();
  await expect(page.getByLabel('缩放作用范围')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: '定位对应位置', exact: true }),
  ).toHaveCount(0);
  await page.getByLabel('对照排列').selectOption('rows');
  await page.keyboard.press('Escape');
  await zoom(page, source);
  await expect(source).toHaveCSS('font-size', '16.8px');
  await expect(preview).toHaveCSS('zoom', '1.1');
});

test('dual reading and editing retain independent zoom and complete table grid in a narrow dark menu', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left]'),
    right = page.locator('[data-side=right]');
  await zoom(page, left.locator('.compare-scroll'));
  await expect(left.locator('article:visible')).toHaveCSS('zoom', '1.1');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1');
  await zoom(page, right.locator('.compare-scroll'));
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.1');
  await page.getByRole('button', { name: '编辑左侧文档', exact: true }).click();
  await zoom(page, left.locator('.compare-scroll'));
  await expect(left.locator('.visual-document')).toHaveCSS('zoom', '1.2');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.1');
  await page.getByRole('button', { name: '收起左侧文档库', exact: true }).click();
  await page.setViewportSize({ width: 850, height: 800 });
  await page.locator('.reader-shell').evaluate((el) => {
    el.classList.add('theme-dark');
  });
  await left.getByRole('button', { name: '编辑工具', exact: true }).click();
  for (const name of [
    '撤销',
    '重做',
    '段落样式',
    '加粗',
    '斜体',
    '插入',
    '插入表格',
  ]) {
    await expect(left.getByRole('button', { name, exact: true })).not.toHaveCSS(
      'font-size',
      '0px',
    );
  }
  await left.getByRole('button', { name: '插入表格', exact: true }).click();
  const unselected = page
    .locator('.table-picker-grid td[aria-selected=false] button')
    .last();
  await expect(unselected).toBeVisible();
  await expect(unselected).toHaveCSS('border-top-width', '1px');
  await expect(unselected).toHaveCSS('height', '22px');
  await page.screenshot({ path: 'work/mode-adaptation-dual-table.png' });
  await page
    .getByRole('gridcell', { name: '3 列 × 2 行', exact: true })
    .click();
  await expect(left.locator('.ProseMirror table tr')).toHaveCount(2);
  await expect(left.locator('.ProseMirror table th')).toHaveCount(3);
  await left.getByRole('button', { name: '返回阅读', exact: true }).click();
  await page.getByRole('button', { name: '放大文档', exact: true }).click();
  await expect(left.locator('article:visible')).toHaveCSS('zoom', '1.3');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.1');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.reload();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(left.locator('article:visible')).toHaveCSS('zoom', '1.3');
  await expect(right.locator('article:visible')).toHaveCSS('zoom', '1.1');
});
