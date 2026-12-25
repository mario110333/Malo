import type { Page } from '@playwright/test';
import { documentMenu } from './malo';
export async function chooseTheme(page: Page, name: string) {
  await clickAction(page, '阅读设置');
  const dialog = page.locator('.settings-window');
  await dialog.getByRole('button', { name: '外观', exact: true }).click();
  await dialog.getByRole('button', { name, exact: true }).click();
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
}
export async function clickAction(page: Page, label: string) {
  if (label === '阅读设置') {
    await page.locator('.malo-brand .action-menu > button').click();
    await page.getByRole('menuitem',{name:'设置',exact:true}).click();
    return;
  }
  if (label === '源码编辑') {
    if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
    await documentMenu(page).click();
    await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
    return;
  }
  if (label === '全文编辑') {
    if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
    if (await page.locator('.cm-content').isVisible()) await page.getByRole('button',{name:'返回正文',exact:true}).click();
    else if (!await page.locator('.ProseMirror').isVisible()) await page.locator('.reader-scroll:visible .markdown-body').first().locator('h1,p').first().click();
    return;
  }
  if (label === '返回阅读') {
    if (await page.locator('.cm-content').isVisible()) await page.getByRole('button',{name:'返回正文',exact:true}).click();
    return;
  }
  if (label === '新建 Markdown') {
    if (!await page.getByRole('button', { name: '新建或添加', exact: true }).isVisible())
      await page.locator('#library-trigger').click();
    await page.getByRole('button', { name: '新建或添加', exact: true }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    return;
  }
  if (label.startsWith('删除 ')) {
    if (!await page.locator('.doc-open').filter({ hasText: label.slice(3) }).isVisible())
      await page.locator('#library-trigger').click();
    await page
      .locator('.doc-open')
      .filter({ hasText: label.slice(3) })
      .click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: '从资料库移除', exact: true })
      .click();
    return;
  }
  const target = page
    .getByRole('button', { name: label, exact: true }).or(page.getByRole('menuitem', { name: label, exact: true }))
    .filter({ visible: true })
    .first();
  if (!(await target.isVisible().catch(() => false))) {
    if (label === '导出选区') {
      if(await page.locator('.cm-content:visible').count()) await page.getByRole('button',{name:'格式',exact:true}).click();
      else await page.getByRole('button',{name:'更多选区命令',exact:true}).click();
    } else if (['检查文件变更', '保存', '另存为', '导出副本', '导出'].includes(label))
      await documentMenu(page).click();
    else if (label === '源码预览') await clickAction(page, '源码编辑');
    else if (label === '检查更新') {
      await clickAction(page, '阅读设置');
      await page.getByRole('button', { name: '关于Malo', exact: true }).click();
    }
  }
  await target.click();
}
