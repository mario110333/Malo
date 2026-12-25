import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { focusPane, liveTab, pane } from './support/malo';
import { group, start } from './support/malo-window';
import type { SaveUiWindow } from './support/save-recovery-native';
import { readLibrary } from './support/storage';

test('W026 · 窄屏同名稿的保存回执与另栏位置提示各自留在本栏', async ({page}) => {
  await page.setViewportSize({width:470,height:695});
  const imported = ['a','b'].map((id,index) => ({
    id, name:'README.md', origin:'本地导入', addedAt:index + 1,
    filePath:'D:/mock/'+id+'/README.md', assetRoot:'D:/mock/'+id+'/', fileVersion:'v1',
    fileKind:'markdown', encoding:'utf-8', lineEnding:'lf', content:'# 原稿 '+id+'\n\n落款', draft:'# 草稿 '+id+'\n\n修改 '+id,
  }));
  await start(page, {
    activeId:'a', imported, tabSession:{left:group('a'), right:group('b')},
    comparison:{left:'a',right:'b',focus:'left',sync:false,ratio:50,positions:{}},
  });
  await focusPane(page,'left');
  await pane(page,'left').locator('article p').first().click();
  const editor = pane(page,'left').locator('.ProseMirror');
  await editor.press('Control+s');
  const card = (id:string) => page.locator('.save-destination[data-document='+id+']');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc=>doc.id==='a')?.content).toBe(imported[0].draft);
  await editor.press('Control+End');
  await page.keyboard.insertText('新一版');
  await focusPane(page,'right');
  await pane(page,'right').locator('button.document-save-status').hover();
  for (const doc of imported) await expect(card(doc.id).locator('small')).toHaveAttribute('title',doc.filePath);
  const [left,right] = await Promise.all([card('a').boundingBox(),card('b').boundingBox()]);
  expect(left!.x+left!.width).toBeLessThanOrEqual(right!.x);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='b')?.draft).toBe(imported[1].draft);
});

test('13-02 · 旧回执到达后取消另存，再选择 Markdown，只有左稿改变位置', async ({page}, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const [left, right] = await Promise.all(['记录', '展览'].map(async (id, index) => {
    const filePath = info.outputPath(id, 'README.txt').replaceAll('\\', '/');
    const content = index ? '# 展览\n\n' + '右栏原句。\n\n'.repeat(60) : '# 记录\n\n原稿。';
    await mkdir(dirname(filePath), {recursive:true});
    await writeFile(filePath, content, {flag:'wx'});
    return {id, name:'README.txt', content, addedAt:index + 1, origin:'本地导入', filePath,
      fileVersion:'v1', assetRoot:dirname(filePath).replaceAll('\\', '/')+'/', fileKind:'text', encoding:'utf-8', lineEnding:'lf'};
  }));
  const first = left.content + '第一笔。';
  const latest = first + '回执前续写。';
  // The bridge's chosen path is virtual. Never write to a path supplied by the page.
  // Plain text has no retained Markdown image root, so a different folder is allowed.
  const chosen = 'D:/converted.md';
  const output = info.outputPath('converted.md');
  const writes: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.exposeFunction('writeSample', async (path: string, content: string) => {
    const target = path.replaceAll('\\', '/');
    if (target === left.filePath) await writeFile(left.filePath, content);
    else if (target === chosen) await writeFile(output, content, {flag:'wx'});
    else throw new Error('Unexpected destination');
    writes.push(target);
    if (target === left.filePath) await held;
  });
  await start(page, {
    activeId:left.id, imported:[{...left, draft:first},right],
    tabSession:{left:group(left.id),right:group(right.id)},
    comparison:{left:left.id,right:right.id,focus:'left',sync:false,ratio:50,positions:{}},
  });
  await page.evaluate(() => {
    const host = window as unknown as SaveUiWindow & {writeSample:(path:string,content:string)=>Promise<void>};
    host.saveRecoveryNative.beforeReply = host.writeSample;
    // In this fixture only the second save request gets a cancelled-picker reply.
    host.saveRecoveryNative.mode = 'close-cancel';
  });
  const current = async () => (await readLibrary(page)).imported.find(doc => doc.id === left.id);
  const notice = page.locator('.save-destination[data-document="记录"]');
  const dot = liveTab(page,'left').locator('.malo-unsaved');
  const writer = pane(page,'left');
  const editor = writer.locator('.ProseMirror');
  const other = pane(page,'right').locator('.compare-scroll');
  await writer.locator('article p').first().click();
  await expect(editor).toBeFocused();
  try {
    await editor.press('Control+s');
    await expect.poll(() => writes).toEqual([left.filePath]);
    await editor.press('Control+End');
    await page.keyboard.insertText('回执前续写。');
    await expect(editor).toContainText('回执前续写。');
    await other.hover();
    await page.mouse.wheel(0, 720);
    await expect.poll(() => other.evaluate(el => el.scrollTop)).toBeGreaterThan(240);
    await expect(editor).toBeFocused();
  } finally { release(); }
  await expect(notice).toContainText('刚输入的内容仍需保存');
  await expect(dot).toBeVisible();
  await page.keyboard.press('Control+Shift+s');
  await expect(notice).toContainText('已取消选址');
  await expect(notice.locator('small')).toHaveAttribute('title',left.filePath);
  await expect(dot).toBeVisible();
  await expect.poll(current).toMatchObject({content:first, draft:latest, name:left.name, filePath:left.filePath});
  expect(writes).toEqual([left.filePath]);
  await page.evaluate(() => { (window as unknown as SaveUiWindow).saveRecoveryNative.mode = 'cross-format'; });
  await page.keyboard.press('Control+Shift+s');
  await expect(notice).toContainText('已另存为新文件');
  await expect(notice.locator('small')).toHaveAttribute('title',chosen);
  await expect(dot).toHaveCount(0);
  await expect(liveTab(page,'left')).toContainText('converted.md');
  await expect.poll(current).toMatchObject({content:latest, name:'converted.md', filePath:chosen, fileKind:'markdown'});
  const requests = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests
    .filter(r => r.operation === 'save' || r.operation === 'save-as'));
  expect(requests.map(r => r.operation)).toEqual(['save','save-as','save-as']);
  for (const request of requests) expect(request.occupiedPaths).toContain(right.filePath);
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  await expect(writer).toContainText('回执前续写。');
  await expect(writer.locator('h1')).toHaveAccessibleName('记录');
  await expect(writer.getByText('原稿。第一笔。回执前续写。', {exact:true})).toBeVisible();
  await expect.poll(current).toMatchObject({content:latest, name:'converted.md', filePath:chosen, fileKind:'markdown'});
  expect((await current())?.draft).toBeUndefined();
  const peer = (await readLibrary(page)).imported.find(doc => doc.id === right.id);
  expect(peer).toMatchObject({filePath:right.filePath,content:right.content,name:right.name});
  expect(peer?.draft).toBeUndefined();
  expect(writes).toEqual([left.filePath,chosen]);
  expect(await readFile(left.filePath)).toEqual(Buffer.from(first));
  expect(await readFile(right.filePath)).toEqual(Buffer.from(right.content));
  expect(await readFile(output)).toEqual(Buffer.from(latest));
  expect(errors).toEqual([]);
});
