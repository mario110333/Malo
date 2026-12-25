import { resolve } from 'node:path';
import { test,expect,type Page } from '@playwright/test';
import { createTextAnchor } from '../lib/annotations';
import { sample,start,group } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';
import { liveTab } from './support/malo';

const close = (page:Page) => page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.close());
const approvals = (page:Page) => page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.approvals);
const writes = (page:Page) => page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.requests.filter(item=>item.operation==='save' || item.operation==='save-as').map(item=>item.path));
const guard = (page:Page)=>page.locator('.unsaved-dialog');
const twins=()=>['A','B'].map(id=>({
  id, name:'README.md',content:'原文 '+id,draft:'修改 '+id,origin:'本地导入',addedAt:1,
  filePath:'D:/'+id+'/README.md',assetRoot:'D:/'+id+'/',encoding:'utf-8',fileKind:'markdown',lineEnding:'lf',fileVersion:'v1',
}));

test('14-03 两份同名稿第一份已写，第二份拒写，取消再继续只处理第二份',async({page},info)=>{
  const imported=twins();
  await start(page,{activeId:'A',imported,tabSession:{left:group('A'),right:group('B')},
    comparison:{left:'A',right:'B',focus:'left',ratio:50,sync:false,positions:{}}});
  await page.evaluate(()=>{(window as unknown as SaveUiWindow).saveRecoveryNative.mode='close-denied';});
  const modal=guard(page);
  await close(page);
  await expect(modal.getByRole('heading',{level:2})).toHaveText('关闭窗口前，处理 2 份未保存的文稿');
  await expect(modal.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  for (const doc of imported) await expect(modal).toContainText(doc.filePath);
  await modal.getByRole('button',{name:'全部保存并关闭'}).click();
  await expect(modal.getByRole('button',{name:'继续保存并关闭'})).toBeEnabled();
  await expect(modal.locator('.close-save-progress')).toContainText('已保存 1/2');
  await expect(modal.getByRole('combobox')).toHaveCount(1);
  await expect(modal.getByRole('combobox')).toHaveAccessibleName(/B\/README.md/);
  expect(await writes(page)).toEqual(imported.map(doc=>doc.filePath));
  expect(await approvals(page)).toBe(0);
  await page.screenshot({path:info.outputPath('14-03-stop.png')});
  await modal.getByRole('button',{name:'取消',exact:true}).click();
  await expect(modal).toHaveCount(0);
  await close(page);
  await expect(modal).toContainText('右栏');
  await expect(modal).not.toContainText('左栏');
  await expect(modal.getByRole('button',{name:'回到编辑'})).toBeFocused();
  await page.screenshot({path:info.outputPath('14-01-right.png')});
  await modal.getByRole('button',{name:'保留本机稿并关闭'}).click();
  await expect.poll(()=>approvals(page)).toBe(1);
  expect(await writes(page)).toEqual(imported.map(doc=>doc.filePath));
  expect((await readLibrary(page)).imported.map(doc=>[doc.content,doc.draft])).toEqual([['修改 A',undefined],['原文 B','修改 B']]);
});

test('14-02 同稿两视图只一项，隐藏稿和未关联稿分别保留或放弃，窄窗按钮可达',async({page},info)=>{
  const imported=[...twins(),{...sample().imported[2],sourceKind:'untitled',draft:'本机新稿',content:''}];
  await start(page,{activeId:'A',imported,tabSession:{left:group('A','B'),right:group('A','c')},
    comparison:{left:'A',right:'A',focus:'right',ratio:60,sync:false,positions:{}}},480,360);
  await close(page);
  const modal=guard(page), selects=modal.getByRole('combobox');
  await expect(selects).toHaveCount(3);
  await expect(modal).toContainText('两栏');
  await modal.getByRole('combobox',{name:/B\/README/}).selectOption('discard');
  await modal.getByRole('combobox',{name:/c.md/}).selectOption('keep');
  const action=modal.getByRole('button',{ name:'按所选方式关闭' });
  await expect(action).toBeInViewport({ratio:1});
  await expect(modal.getByRole('button',{name:'取消',exact:true})).toBeInViewport({ratio:1});
  await page.screenshot({path:info.outputPath('14-02-small.png')});
  await action.click();
  await expect.poll(()=>approvals(page)).toBe(1);
  expect(await writes(page)).toEqual(['D:/A/README.md']);
  expect((await readLibrary(page)).imported.map(doc=>[doc.content,doc.draft])).toEqual([['修改 A',undefined],['原文 B',undefined],['','本机新稿']]);
});

test('14-02 非当前稿未发回复须列明，确认保留后重启可继续，不进入已提交批注或备份',async({page})=>{
  const state=sample(), reply='只在本机保留的回信';
  const text='来自 a 的原句';
  const annotation={id:'thread',documentId:'a',anchor:createTextAnchor(text,0,text.length),
    kind:'comment',color:'yellow',note:'留意鸟鸣',createdAt:1};
  await start(page,{...state,annotations:[annotation],panels:{right:true,context:'annotations'}});
  const field = page.getByRole('textbox',{name:'回复批注'});
  await field.fill(reply);
  await page.getByRole('tab',{name:/b\.md/}).click();
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  await close(page);
  const modal=guard(page);
  await expect(modal).toContainText('未提交的批注与回复');
  await expect(modal).toContainText('a.md');
  await expect(modal).toContainText(reply);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  expect(await approvals(page)).toBe(0);
  await close(page);
  await modal.getByRole('button',{name:'确认关闭'}).click();
  await expect.poll(()=>approvals(page)).toBe(1);
  const before=await readLibrary(page);
  expect(before.unsubmittedAnnotations).toMatchObject([{annotationId:'thread',reply}]);
  expect(before.annotations).toMatchObject([annotation]);
  expect(JSON.stringify(before.annotations)).not.toContain(reply);
  const backup=await page.evaluate(async base=>{
    const moduleName=base+'/library-backup.ts', storeName=base+'/reader-storage.ts';
    const {ReaderStorage}=await import(/* @vite-ignore */storeName) as typeof import('../lib/reader-storage');
    const {createCompleteLibraryBackup}=await import(/* @vite-ignore */moduleName) as typeof import('../lib/library-backup');
    const storage=new ReaderStorage();
    try {return await createCompleteLibraryBackup(await storage.load(),[],{portable:true});} finally {storage.close();}
  },'/@fs/'+resolve('lib').replaceAll('\\','/'));
  expect(backup).not.toContain(reply);
  await page.reload();
  await page.getByRole('tab',{name:/a\.md/}).click();
  if (!await field.isVisible()) {
    await page.getByRole('button',{name:'书签与批注'}).click();
    await page.getByRole('button',{name:'查看批注'}).click();
  }
  await expect(field).toHaveValue(reply);
  await page.getByRole('button',{name:'提交回复'}).click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.[0].replies?.[0]?.text).toBe(reply);
  expect((await readLibrary(page)).unsubmittedAnnotations).toBeUndefined();
  expect((await readLibrary(page)).imported.some(doc=>doc.draft!==undefined)).toBe(false);
});
