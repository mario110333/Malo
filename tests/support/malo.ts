import { expect, type Page, type Locator } from '@playwright/test';

type Side = 'left' | 'right';

export const compareSwitch = (page: Page) => page.getByRole('switch', {name: '双文档对照', exact:true});
export const relationMenu = (page: Page) => page.locator('.malo-link-mode .action-menu > button');
export const documentMenu = (page: Page) => page.locator('.malo-document-menu > button');
export const maloMenu = (page: Page) => page.getByRole('button', {name:'Malo', exact:true});
export const pane = (page: Page, side: Side) => page.locator('.compare-pane[data-side='+side+']');
export const tabGroup = (page: Page, side: Side | 'single' = 'single') => page.locator('.malo-tab-group[data-side='+side+']');
export const liveTab = (page: Page, side: Side | 'single' = 'single') => tabGroup(page,side).locator('[data-current=true]');

export async function chooseComparison(page: Page, id: string, same = false) {
  const dialog = page.locator('.malo-compare-picker');
  await expect(dialog).toBeVisible();
  await dialog.locator(same ? 'button[data-shared="'+id+'"]' : 'button[data-document="'+id+'"]').click();
  await expect(dialog).toHaveCount(0);
}

export async function compareWith(page: Page, id: string, same = false) {
  await expect(compareSwitch(page)).toHaveAttribute('aria-checked','false');
  await compareSwitch(page).click();
  await chooseComparison(page,id,same);
  await expect(pane(page,'right')).toHaveAttribute('data-link-document',id);
}

export async function focusPane(page: Page, side: Side) {
  await liveTab(page,side).getByRole('tab').click();
  await expect(pane(page,side)).toHaveAttribute('data-active','true');
}

export async function replacePane(page: Page, side: Side, id: string) {
  const destination = pane(page,side);
  if (await destination.getAttribute('data-link-document') === id) {
    await focusPane(page,side);
    return;
  }
  const peer = pane(page,side === 'left' ? 'right' : 'left');
  const same = await peer.getAttribute('data-link-document') === id;
  await relationMenu(page).click();
  await page.getByRole('menuitem',{name:'换入文档'}).click();
  await page.getByRole('menuitem', {name:side === 'left' ? /^换入左栏/ : /^换入右栏/}).click();
  await chooseComparison(page,id,same);
  await expect(destination).toHaveAttribute('data-link-document',id);
}

export async function undoReplacement(page: Page, side: Side) {
  await relationMenu(page).click();
  await page.getByRole('menuitem', {name:side === 'left' ? /^撤回左栏换入/ : /^撤回右栏换入/}).click();
}

export const zoomLabel = (pane:Locator) => pane.locator('.reading-zoom-reset:visible, .malo-zoom-menu>button:visible');

export async function changeScale(region: Locator, operation: '放大文档' | '缩小文档' | '重置显示大小') {
  const regular = region.locator('.reading-zoom').getByRole('button',{name:operation,exact:true});
  if (await regular.isVisible()) return regular.click();
  const menu = region.locator('.malo-zoom-menu');
  await menu.getByRole('button',{name:'文档显示大小'}).click();
  await menu.getByRole('menuitem',{name:new RegExp('^'+operation)}).click();
}
