import { expect, test, type Locator } from '@playwright/test';
import { changeScale, compareSwitch, compareWith, documentMenu, liveTab, pane, relationMenu, replacePane, tabGroup, undoReplacement, zoomLabel } from './support/malo';
import { group, sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

const tabs = (group:Locator) => group.locator('.malo-tab').evaluateAll(nodes =>
  nodes.map(node=>({ document:node.getAttribute('data-document'), view:node.getAttribute('data-view') })));
const phrase = (id:'a'|'b') => '第 '+(id==='a'?13:39)+' 段，来自 '+id+' 的原句。';
const line = (region:Locator,id:'a'|'b') => region.getByText(phrase(id),{exact:true});
const top = (region:Locator,id:'a'|'b') => line(region,id).evaluate(el=>
  el.getBoundingClientRect().top - el.closest('.compare-scroll')!.getBoundingClientRect().top);

async function park(region:Locator,id:'a'|'b') {
  await line(region,id).evaluate(el=>{
    const reader=el.closest('.compare-scroll')!;
    reader.scrollTop+=el.getBoundingClientRect().top-reader.getBoundingClientRect().top-15;
  });
  await expect.poll(async()=>Math.abs((await top(region,id))-15)).toBeLessThan(4);
}

async function checkReading(region:Locator,id:'a'|'b') {
  await expect(region).toHaveAttribute('data-link-document',id);
  await expect(zoomLabel(region)).toHaveText(id==='a'?'110%':'90%');
  await expect.poll(async()=>Math.abs((await top(region,id))-15)).toBeLessThan(8);
  await expect(line(region,id)).toBeInViewport({ratio:1});
}

test('同稿双栏交换后源码跟随原视图，换入另一栏不抢编辑器', async ({ page }) => {
  const initial = sample();
  initial.imported[0].content = '# 原稿\n\n保留此句。';
  await start(page, {
    ...initial,
    comparison: { left: 'a', right: 'a', focus: 'right', ratio: 50, sync: true, positions: {} },
    tabSession: { left: group('a'), right: group('a') },
  });
  const left = pane(page, 'left'), right = pane(page, 'right');
  await expect(right).toHaveAttribute('data-active', 'true');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const source = right.locator('.cm-content');
  await expect(source).toBeFocused();
  const original = await source.elementHandle();
  await source.press('Control+End');
  await page.keyboard.insertText('同稿补记');
  await expect(left.locator('article')).toContainText('同稿补记');
  await expect(relationMenu(page)).toHaveAccessibleName(/已暂停.*按进度/);
  await page.getByRole('button', { name: '交换文档', exact: true }).click();
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(left.locator('.cm-content')).toContainText('同稿补记');
  await expect(right.locator('article')).toContainText('同稿补记');
  await replacePane(page, 'right', 'b');
  await expect(right.locator('article')).toContainText('文稿 b');
  expect(await left.locator('.cm-content').evaluate((element, before) => element === before, original)).toBe(true);
  await expect(page.locator('.cm-content, .ProseMirror')).toHaveCount(1);
  await expect(relationMenu(page)).toHaveAccessibleName(/已暂停.*按进度/);
  await left.locator('.cm-content').click();
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(left.locator('.ProseMirror')).toContainText('同稿补记');
  await expect(right.locator('article')).not.toContainText('同稿补记');
});

test('栏04–05 · 换右稿、输入立即撤回、交换、退出再恢复，各稿文字、标签、读点与倍率跟随原视图',async({page})=>{
  const initial=sample();
  const imported=initial.imported.map(doc=>({
    ...doc,name:'采录.md',filePath:'D:/采录/'+doc.id+'/采录.md',fileVersion:'v1',fileKind:'markdown',
    draft:['a','b'].includes(doc.id)?doc.content+'\n\n'+doc.id+' 的未存补记':undefined,
  }));
  await start(page,{...initial,imported});
  const [a,b,c]=await tabs(tabGroup(page));
  expect([a.document,b.document,c.document]).toEqual(['a','b','c']);
  expect(new Set([a.view,b.view,c.view]).size).toBe(3);
  const left=pane(page,'left'), right=pane(page,'right');
  const leftGroup=tabGroup(page,'left'), rightGroup=tabGroup(page,'right');
  await compareWith(page,'b');
  await expect(right.locator('article h1')).toContainText('文稿 b');
  expect(await tabs(leftGroup)).toEqual([a,c]);
  expect(await tabs(rightGroup)).toEqual([b]);
  await changeScale(left,'放大文档');
  await changeScale(right,'缩小文档');
  await park(left,'a');
  await park(right,'b');
  await replacePane(page,'right','d');
  await checkReading(left,'a');
  await expect(right.locator('article h1')).toContainText('文稿 d');
  const [,d]=await tabs(rightGroup);
  expect(d.document).toBe('d');
  await right.locator('article p').first().click();
  await expect(right.locator('.ProseMirror')).toBeFocused();
  const inserted='换入后新记';
  await page.keyboard.insertText(inserted);
  await undoReplacement(page,'right');
  await checkReading(right,'b');
  await checkReading(left,'a');
  expect(await tabs(leftGroup)).toEqual([a,c]);
  expect(await tabs(rightGroup)).toEqual([b,d]);
  await expect(rightGroup.locator('[data-document=d] .malo-unsaved')).toBeVisible();
  await page.getByRole('button',{name:'交换文档',exact:true}).click();
  await checkReading(left,'b');
  await checkReading(right,'a');
  await compareSwitch(page).click();
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  expect(await tabs(tabGroup(page))).toEqual([b,d,a,c]);
  await compareSwitch(page).click();
  await page.getByRole('button',{name:/恢复上次对照/}).click();
  await checkReading(left,'b');
  await checkReading(right,'a');
  expect(await tabs(leftGroup)).toEqual([b,d]);
  expect(await tabs(rightGroup)).toEqual([a,c]);
  await expect.poll(async()=>(await readLibrary(page)).imported.find(doc=>doc.id==='d')?.draft).toContain(inserted);
  const saved=await readLibrary(page);
  for(const original of imported) {
    const current=saved.imported.find(doc=>doc.id===original.id)!;
    expect(current.filePath).toBe(original.filePath);
    expect(current.content).toBe(original.content);
    if(original.id!=='d') expect(current.draft).toBe(original.draft);
  }
  await leftGroup.locator('[data-document=d]').getByRole('tab').click();
  await expect(left.locator('article')).toContainText(inserted);
  await checkReading(right,'a');
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.requests.filter(r=>r.operation==='save'))).toEqual([]);
});
