import { test, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { focusPane, pane, documentMenu } from './support/malo';
import { group, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

test('workday: cross-document visit, selected repair, delayed save, working copy export and reopen', async ({page}, info) => {
  const faults: string[] = [];
  page.on('pageerror', e => faults.push(e.message));
  const imported = await Promise.all([
    ['记录', '#城市来信\n\n站台传来钟声。\n\n下班前校对。'],
    ['展览', '# 展览笔记\n\n先看这一份。\n\n以下是展览时间。'],
    ['资料', '# 证词\n\n钟楼于傍晚响了三次。'],
  ].map(async ([id, content], index) => {
    const filePath = info.outputPath(id, 'README.md').replaceAll('\\', '/');
    await mkdir(dirname(filePath), {recursive:true});
    await writeFile(filePath, content, {flag:'wx'});
    return {id, content, name:'README.md', addedAt:index+1, origin:'本地导入', filePath,
      assetRoot:filePath.slice(0,filePath.lastIndexOf('/')+1), fileVersion:'v1', fileKind:'markdown', encoding:'utf-8', lineEnding:'lf'};
  }));
  const [left, right, reference] = imported;
  const exportPath = info.outputPath('分享.md').replaceAll('\\', '/');
  const writes: string[] = [];
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  await page.exposeFunction('workdaySave', async (path: string, content: string) => {
    if (path.replaceAll('\\','/') !== left.filePath) throw new Error('Unexpected write target');
    await writeFile(left.filePath, content);
    writes.push(left.id);
    await delay;
  });
  await page.exposeFunction('workdayExport', async (content: string) => {
    await writeFile(exportPath,content,{flag:'wx'});
    return exportPath;
  });
  await start(page, {activeId:right.id,imported,tabSession:{left:group(left.id),right:group(right.id)},
    comparison:{left:left.id,right:right.id,focus:'right',sync:false,ratio:50,positions:{}}},1220,750);
  await page.evaluate(() => {
    const bridge = window as unknown as SaveUiWindow & {
      workdaySave:(path:string,content:string)=>Promise<void>;
      workdayExport:(content:string)=>Promise<string>;
    };
    bridge.saveRecoveryNative.beforeReply = bridge.workdaySave;
    bridge.saveRecoveryNative.exportMarkdown = bridge.workdayExport;
  });
  const l = pane(page,'left'), r = pane(page,'right');
  const doc = async () => (await readLibrary(page)).imported.find(d => d.id===left.id)!;
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await focusPane(page,'right');
  await page.keyboard.press('Control+f');
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button',{name:'资料库内容',exact:true}).click();
  const search = page.locator('.library-content-search');
  await search.getByRole('textbox',{name:'搜索资料库内容'}).fill('傍晚响了三次');
  await search.locator('[data-library-result]').click();
  await expect(r).toHaveAttribute('data-link-document',reference.id);
  await expect(r.locator('article p').filter({hasText:'傍晚响了三次'})).toBeInViewport();
  await button('回到查找前').click();
  await expect(r).toHaveAttribute('data-link-document',right.id);
  await expect(l).toHaveAttribute('data-link-document',left.id);

  await l.getByText('查看建议').click();
  const dialog = l.locator('.format-review-dialog');
  const item = dialog.locator('.format-review-item').filter({hasText:'MDF-02'});
  await item.getByText('按标题补一个空格').click();
  await item.getByRole('checkbox').check();
  await dialog.getByText('应用所选1处').click();
  const saved = left.content.replace('#城','# 城');
  await expect.poll(async () => (await doc()).draft).toBe(saved);
  expect(await readFile(left.filePath,'utf8')).toBe(left.content);
  const editor = l.locator('.cm-content');
  await editor.focus();
  const working = saved + '补记。';
  try {
    await page.keyboard.press('Control+s');
    await expect.poll(() => writes).toEqual([left.id]);
    await editor.press('Control+End');
    await page.keyboard.insertText('补记。');
    await expect(editor).toContainText('补记。');
  } finally { release(); }
  await expect.poll(doc).toMatchObject({content:saved, draft:working});
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'导出',exact:true}).click();
  await page.getByLabel('导出格式',{exact:true}).selectOption('markdown');
  await button('导出 Markdown').click();
  await expect(page.locator('.export-result')).toContainText('导出完成');
  expect(await readFile(exportPath,'utf8')).toBe(working);
  await button('取消').click();
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  await expect(l).toHaveAttribute('data-link-document',left.id);
  await expect(r).toHaveAttribute('data-link-document',right.id);
  await expect(l).toContainText('补记。');
  await expect.poll(doc).toMatchObject({content:saved, draft:working});
  expect(writes).toEqual([left.id]);
  expect(await page.evaluate(()=> (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
  expect(await readFile(left.filePath,'utf8')).toBe(saved);
  for (const other of [right,reference]) expect(await readFile(other.filePath)).toEqual(Buffer.from(other.content));
  expect(faults).toEqual([]);
});
