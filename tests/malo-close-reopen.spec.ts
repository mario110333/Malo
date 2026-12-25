import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { documentMenu, liveTab, pane } from './support/malo';
import { start, group, sample } from './support/malo-window';
import type { SaveUiWindow } from './support/save-recovery-native';
import { readLibrary } from './support/storage';

for (const resumeReading of [true, false]) {
  test('T05 · 旧库同名双稿与书签独立恢复，续读' + (resumeReading ? '开' : '关'), async ({ page }) => {
    const imported = sample().imported.slice(0, 2).map(doc => ({
      ...doc, name: '校订.md', draft: doc.content + '\n\n' + doc.id + ' 的未保存行',
    }));
    const mark = { id: 'keep', documentId: 'b', heading: '文稿 b', note: '仅乙',
      scrollTop: 600, percent: 20, createdAt: 1 };
    const positions = { a: { scrollTop: 300, percent: 10, updatedAt: 1 },
      b: { scrollTop: 600, percent: 20, updatedAt: 1 } };
    await start(page, {
      imported, activeId: 'b', settings: { resumeReading }, marks: [mark],
      tabSession: { left: group('a'), right: group('b') },
      comparison: { left: 'a', right: 'b', focus: 'right', ratio: 42, sync: false, positions },
    });
    for (const phase of ['migration', 'reopen']) {
      if (phase === 'reopen') {
        await page.reload();
        await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
      }
      for (const [side, id] of [['left', 'a'], ['right', 'b']] as const) {
        const region = pane(page, side);
        await expect(region).toHaveAttribute('data-link-document', id);
        await expect(region.locator('article')).toContainText(id + ' 的未保存行');
        const top = () => region.locator('.compare-scroll').evaluate(node => node.scrollTop);
        await expect.poll(top).toBe(resumeReading ? positions[id].scrollTop : 0);
      }
      await expect(pane(page, 'right')).toHaveAttribute('data-active', 'true');
      const snapshot = await readLibrary(page);
      expect(snapshot.comparison).toMatchObject({ left: 'a', right: 'b', focus: 'right', ratio: 42 });
      expect(snapshot.marks).toEqual([mark]);
      expect(snapshot.imported.map(d => [d.id, d.draft])).toEqual(imported.map(d => [d.id, d.draft]));
      expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
    }
  });
}

test('窗07 稿07 · 关同稿右视图，批量保存失败后再关窗，重开保留选择并恢复旧稿副本', async ({page}, info) => {
  const docs = await Promise.all(['甲','乙','丙'].map(async (id,index) => {
    const filePath = info.outputPath(id,'README.md').replaceAll('\\','/');
    const content = '原始记录' + id;
    await mkdir(dirname(filePath),{recursive:true});
    await writeFile(filePath,content,{flag:'wx'});
    return {id,name:'README.md',content,draft:'校对记录'+id,origin:'本地导入',addedAt:index+1,filePath,
      assetRoot:filePath.slice(0,filePath.lastIndexOf('/')+1),fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf'};
  }));
  const [a,b,c] = docs;
  const writes: string[] = [];
  await page.exposeFunction('writeFirst',async (path:string,content:string)=>{
    if (path.replaceAll('\\','/') !== a.filePath || writes.length) throw new Error('Unexpected write');
    await writeFile(a.filePath,content);
    writes.push(path);
  });
  await start(page,{activeId:a.id,imported:docs,tabSession:{left:group(a.id,b.id,c.id),right:group(a.id)},
    comparison:{left:a.id,right:a.id,focus:'right',ratio:50,sync:false,positions:{}}});
  await page.evaluate(()=>{
    const host = window as unknown as SaveUiWindow & {writeFirst:(path:string,content:string)=>Promise<void>};
    host.saveRecoveryNative.beforeReply = host.writeFirst;
    host.saveRecoveryNative.mode = 'close-denied';
  });
  const close = () => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  const approvals = () => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals);
  const attempts = () => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests
    .filter(request => request.operation==='save' || request.operation==='save-as').map(request=>request.path));
  const dialog = page.locator('.unsaved-dialog');
  const choices = dialog.getByRole('combobox');
  const choice = (path:string) => dialog.getByRole('combobox',{name:'关闭方式 · '+path,exact:true});
  const current = (id:string) => readLibrary(page).then(data=>data.imported.find(doc=>doc.id===id));
  await expect(liveTab(page,'left')).toHaveAttribute('data-document',a.id);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document',a.id);
  await liveTab(page,'right').hover();
  await liveTab(page,'right').locator('.malo-tab-close').click();
  await expect(liveTab(page)).toHaveAttribute('data-document',a.id);
  await expect(liveTab(page).locator('.malo-unsaved')).toBeVisible();
  await expect(page.locator('.malo-close-tab, .unsaved-dialog')).toHaveCount(0);
  await close();
  await expect(choices).toHaveCount(3);
  await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await choice(b.filePath).selectOption('discard');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await approvals()).toBe(0);
  expect(await attempts()).toEqual([]);
  expect((await current(b.id))?.draft).toBe(b.draft);

  await close();
  await expect(choice(b.filePath)).toHaveValue('save');
  await dialog.getByRole('button',{name:'全部保存并关闭'}).click();
  await expect(dialog.locator('.close-save-progress')).toContainText('已保存 1/3');
  await expect(choices).toHaveCount(2);
  await expect(choice(a.filePath)).toHaveCount(0);
  expect(await attempts()).toEqual([a.filePath,b.filePath]);
  expect(await approvals()).toBe(0);
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(0);
  await close();
  await expect(choices).toHaveCount(2);
  await choice(b.filePath).selectOption('keep');
  await choice(c.filePath).selectOption('discard');
  await dialog.getByRole('button',{name:'按所选方式关闭'}).click();
  await expect.poll(approvals).toBe(1);
  expect(await attempts()).toEqual([a.filePath,b.filePath]);

  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  await expect(liveTab(page)).toHaveAttribute('data-document',a.id);
  await expect(page.locator('article')).toContainText(a.draft);
  const restored = (await readLibrary(page)).imported;
  expect(restored.map(doc=>[doc.id,doc.filePath,doc.content,doc.draft])).toEqual([
    [a.id,a.filePath,a.draft,undefined],[b.id,b.filePath,b.content,b.draft],[c.id,c.filePath,c.content,undefined],
  ]);
  expect(restored[0].plainHistory?.entries).toHaveLength(1);
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'文稿历史',exact:true}).click();
  const history = page.getByRole('dialog',{name:'文稿历史'});
  await history.getByRole('button',{name:'恢复为新副本'}).click();
  await expect(history).toContainText('恢复副本已保存到资料库');
  await history.getByRole('button',{name:'返回当前稿'}).click();
  const reopened = (await readLibrary(page)).imported;
  expect(reopened).toHaveLength(4);
  expect(reopened[3].content).toBe(a.content);
  expect(reopened[3].filePath).toBeUndefined();
  expect(reopened[0].content).toBe(a.draft);
  expect(await attempts()).toEqual([]);
  expect(writes).toEqual([a.filePath]);
  for (const doc of docs) expect(await readFile(doc.filePath)).toEqual(Buffer.from(doc === a ? doc.draft : doc.content));
});
