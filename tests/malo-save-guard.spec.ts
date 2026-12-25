import { test, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { focusPane, liveTab, pane, documentMenu } from './support/malo';
import { start, group } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

test('稿04 · 锁定左稿后保存，回执迟到不解除锁或抹去右稿，拒绝右写时不污染原文件', async ({page},info) => {
  const [left, right] = await Promise.all(['左稿','右稿'].map(async (id,index) => {
    const filePath = info.outputPath(id,'README.md').replaceAll('\\','/');
    const content = '# ' + id + '\n\n原稿。';
    await mkdir(dirname(filePath), {recursive:true});
    await writeFile(filePath,content,{flag:'wx'});
    return {id,name:'README.md',content,origin:'本地导入',addedAt:index + 1,filePath,
      fileKind:'markdown',fileVersion:'v1',encoding:'utf-8',lineEnding:'lf',assetRoot:filePath.slice(0,filePath.lastIndexOf('/')+1)};
  }));
  const writes:string[] = [];
  let release!: () => void;
  const receipt = new Promise<void>(resolve => {release=resolve;});
  await page.exposeFunction('saveLeft', async (path:string,content:string) => {
    if (path.replaceAll('\\','/') !== left.filePath) throw new Error('Unexpected write');
    await writeFile(left.filePath,content);
    writes.push(path);
    await receipt;
  });
  await start(page,{imported:[left,right],activeId:left.id,
    comparison:{left:left.id,right:right.id,focus:'left',ratio:50,sync:false,positions:{}},
    tabSession:{left:group(left.id),right:group(right.id)}});
  await page.evaluate(() => {
    const host = window as unknown as SaveUiWindow & {saveLeft:(path:string,content:string)=>Promise<void>};
    host.saveRecoveryNative.beforeReply = host.saveLeft;
    // The second request simulates denial by the file system before any write.
    host.saveRecoveryNative.mode = 'close-denied';
  });
  const l = pane(page,'left'), r = pane(page,'right');
  const unlock = page.getByRole('button',{name:'解锁文档'});
  const doc = async (id:string) => (await readLibrary(page)).imported.find(d => d.id === id);
  const leftText = left.content + '初改。', rightText = right.content + '新改。';
  await l.locator('article p').first().click();
  await l.locator('.ProseMirror').press('Control+End');
  await page.keyboard.insertText('初改。');
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'锁定文档',exact:true}).click();
  await expect(unlock).toBeVisible();
  await l.locator('article p').first().click();
  await page.keyboard.insertText('不应新增');
  await expect(l.locator('.ProseMirror[contenteditable=true]')).toHaveCount(0);
  await expect(l).not.toContainText('不应新增');
  await expect.poll(() => doc(left.id)).toMatchObject({locked:true,draft:leftText});
  try {
    await page.keyboard.press('Control+s');
    await expect.poll(() => writes).toEqual([left.filePath]);
    await expect(l.locator('.save-control')).toHaveAttribute('data-status','busy');
    await expect(unlock).toBeDisabled();
    await r.locator('article p').first().click();
    await r.locator('.ProseMirror').press('Control+End');
    await page.keyboard.insertText('新改。');
    await expect(liveTab(page,'right').locator('.malo-unsaved')).toBeVisible();
    await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeEnabled();
    await expect(r.locator('.save-control button')).toBeDisabled();
    await page.keyboard.press('Control+s');
    await documentMenu(page).click();
    await expect(page.getByRole('menuitem',{name:'锁定文档',exact:true})).toBeDisabled();
    await page.keyboard.press('Escape');
    await r.locator('.ProseMirror').focus();
    expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  } finally { release(); }
  await expect.poll(() => doc(left.id)).toMatchObject({content:leftText,locked:true});
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toHaveCount(0);
  await expect(r.locator('.ProseMirror')).toBeFocused();
  // Association and history may still be settling after the old dirty indicator disappears.
  await expect(r.locator('.save-control button')).toBeEnabled();
  await page.keyboard.press('Control+s');
  await expect(r.locator('.save-control')).toHaveAttribute('data-error-code','access-denied');
  await expect.poll(() => doc(right.id)).toMatchObject({content:right.content,draft:rightText});
  await expect(liveTab(page,'right').locator('.malo-unsaved')).toBeVisible();
  await focusPane(page,'left');
  await expect(unlock).toBeEnabled();
  await unlock.click();
  await expect.poll(async () => (await doc(left.id))?.locked).toBe(false);
  await expect(l).not.toContainText('不应新增');
  const calls = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests
    .filter(request => request.operation === 'save' || request.operation === 'save-as').map(request => request.path));
  expect(calls).toEqual([left.filePath,right.filePath]);
  expect(writes).toEqual([left.filePath]);
  expect(await readFile(left.filePath)).toEqual(Buffer.from(leftText));
  expect(await readFile(right.filePath)).toEqual(Buffer.from(right.content));
});
