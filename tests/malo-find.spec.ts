import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { documentMenu, pane } from './support/malo';
import { group, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';
import { emptyWorkspace, inLibrarySearch, readableFolderPath } from '../lib/library-workspace';
import { librarySearchScope } from '../lib/library-search-scope';
import { structuredSample } from './support/structured-draft-fixture';
import type { ReaderDocument } from '../lib/documents';

for(const interrupt of [false,true])test('I03 · 重排前查找折叠次条，迟图'+(interrupt?'尊重滚轮':'不挤走命中'),async({page})=>{
  const content=['# 开头','同文引句','前文。\n\n'.repeat(60),'![待加载](late-find.svg)',
    '## 第二节','同文引句','后文。\n\n'.repeat(40)].join('\n\n');
  let release!:()=>void;
  const gate=new Promise<void>(done=>{release=done;});
  let requested=false;
  await page.route('**/late-find.svg',async route=>{
    requested=true;
    await gate;
    await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"/>'});
  });
  try {
    await start(page,{activeId:'a',imported:[{id:'a',name:'稿件.md',content,origin:'本地导入',addedAt:1}]});
    const article=page.locator('article.markdown-body:visible'),hit=article.getByText('同文引句',{exact:true}).last();
    await page.getByRole('button',{name:'收起章节 · 第二节'}).click();
    await expect(hit).toBeHidden();
    await page.keyboard.press('Control+f');
    const q=page.getByRole('textbox',{name:'搜索本文内容'}),counter=page.locator('#workspace-find-count');
    await q.fill('同文引句');
    await expect(counter).toHaveText(/[12]\/2/);
    if(await counter.innerText()==='2/2')await q.press('Shift+Enter');
    await expect(counter).toHaveText('1/2');
    await q.press('Enter');
    await expect(counter).toHaveText('2/2');
    await expect(hit).toBeInViewport();
    await page.getByRole('button',{name:'关闭查找'}).click();
    await expect.poll(()=>requested).toBe(true);
    await page.setViewportSize({width:980,height:660});
    await expect(hit).toBeInViewport();
    const view=page.locator('.reader-scroll:visible'),top=()=>view.evaluate(node=>node.scrollTop);
    const before=await top();
    if(interrupt){
      await view.hover();
      await page.mouse.wheel(0,-540);
      await expect.poll(top).toBeLessThan(before-300);
    }
    release();
    await article.locator('img[alt="待加载"]').evaluate(img=>(img as HTMLImageElement).decode());
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))));
    if(interrupt){
      await expect(hit).not.toBeInViewport();
      expect(await top()).toBeLessThan(before-300);
    }else await expect(hit).toBeInViewport({ratio:0.9});
    expect((await readLibrary(page)).imported[0]).toMatchObject({id:'a',content});
    expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  }finally{release();}
});

test('I03 · 展开折叠的命中章节不改变原稿或另一章', async ({ page }) => {
  const content = '# 甲站\n\n隐藏的末班车记录\n\n# 乙站\n\n其他记录';
  await start(page, { activeId: 'a', imported: [
    { id: 'a', name: '车次.md', content, origin: '本地导入', addedAt: 1 },
  ] });
  for (const station of ['甲站', '乙站']) {
    await page.getByRole('button', { name: '收起章节 · ' + station, exact: true }).click();
  }
  const target = page.locator('article').getByText('隐藏的末班车记录');
  await expect(target).toBeHidden();
  await page.keyboard.press('Control+f');
  const query = page.getByRole('textbox', { name: '搜索本文内容', exact: true });
  await query.fill('末班车');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await query.press('Enter');
  await expect(target).toBeVisible();
  await expect(page.getByRole('button', { name: '展开章节 · 乙站', exact: true })).toBeVisible();
  const doc = (await readLibrary(page)).imported[0];
  expect([doc.content, doc.draft]).toEqual([content, undefined]);
});

test('I02 · 六份资料逐一对账，隐藏、本地越界与撤权后没有旧目标',()=>{
  const workspace=emptyWorkspace();
  workspace.roots=[{id:'A',path:'D:/Scope'}];
  workspace.excludedPaths=['D:/scope/private'];
  const item=(id:string,extra:Partial<ReaderDocument>={}):ReaderDocument=>({
    id,name:'README.md',addedAt:1,origin:'本地导入',content:'合并',...extra,
  });
  const source={schema:1,id:'x',materialId:'material-1',revision:1,saved:null,working:null,savedAt:null,updatedAt:0} as const;
  const docs=[
    item('live',{draft:'合并新版'}),
    item('loaded',{libraryHidden:true,filePath:'D:/Scope/loaded.md'}),
    item('failed',{libraryHidden:true,filePath:'D:/Scope/failed.md',unloaded:true,missing:true}),
    item('chapters',{formatSource:{schema:1,kind:'epub',source:{resourceId:'a',sourceId:'b',byteVersion:'v',byteLength:5},parserVersion:'v',resources:[]}}),
    item('scan',{structured:source,content:''}),
    item('proof',{structured:{...source,working:structuredSample('v',128)}}),
    item('hidden',{libraryHidden:true,filePath:'D:/Scope/private/file.md'}),
    item('outside',{libraryHidden:true,filePath:'D:/Scope2/file.md'}),
  ];
  const selected=()=>docs.filter(doc=>inLibrarySearch(doc,workspace));
  const summary=librarySearchScope(selected(),'both');
  expect(summary.targets.filter(target=>target.object==='filename')).toHaveLength(6);
  expect(summary.bodyCount).toBe(2);
  expect(summary.partial.map(item=>item.id)).toEqual(['proof']);
  expect(summary.omitted.map(item=>item.reason)).toEqual(['missing','epub','draft']);
  expect(summary.targets.filter(item=>item.object==='body').map(item=>item.documentId)).toEqual(['live','loaded','proof']);
  expect(summary.targets.find(item=>item.id==='live:body')?.text).toBe('合并新版');
  expect(summary.targets.find(item=>item.id==='proof:body')?.text).toContain('纵向合并');
  expect(readableFolderPath('d:/Scope/private/test.md',workspace)).toBe(false);
  workspace.roots[0].accessLost=true;
  expect(readableFolderPath('d:/Scope/loaded.md',workspace)).toBe(false);
  expect(selected().map(doc=>doc.id)).toEqual(['live','chapters','scan','proof']);
});

for (const same of [false, true]) test('I04 · 源码替换预览在交换两栏后须重新确认 · ' + (same ? '同稿双视图' : '同名双稿'), async ({ page }) => {
  const content = '错词错词';
  const imported = ['a','b'].map(id => ({ id, name: '记录.md', origin: '本地导入', content, addedAt: 1 }));
  const left = same ? 'a' : 'b';
  await start(page, { activeId: 'a', imported, comparison: { left, right: 'a', focus: 'right', ratio: 50, sync: false, positions: {} },
    tabSession: { left: group(left), right: group('a') } });
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await pane(page, 'right').locator('.cm-content').press('Control+f');
  await page.getByRole('textbox', { name: '搜索本文内容' }).fill('错词');
  const dialog = page.getByRole('dialog', { name: '确认替换源码' });
  const apply = dialog.getByRole('button', { name: '确认替换 (2)' });
  const preview = async (side: string) => {
    await expect(page.locator('#workspace-find-count')).toHaveText(/\/2$/);
    await page.locator('#workspace-find-replace').click();
    await page.getByRole('textbox', { name: '替换为' }).fill('新词');
    await page.getByRole('button', { name: '全部替换' }).click();
    await expect(dialog).toContainText(side);
    await expect(apply).toBeEnabled();
  };
  const drafts = async () => (await readLibrary(page)).imported.map(doc => [doc.id, doc.draft ?? doc.content]);
  await preview('右栏');
  // Simulate an already queued swap completing independently of pointer modality.
  await page.locator('button[aria-label="交换文档"]').evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator('#workspace-find-scope')).toContainText('左栏');
  await expect(apply).toBeDisabled();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(drafts).toEqual([['a',content],['b',content]]);
  await preview('左栏');
  await apply.click();
  await expect.poll(drafts).toEqual([['a','新词新词'],['b',content]]);
  await pane(page,'left').locator('.cm-content').press('Control+z');
  await expect.poll(drafts).toEqual([['a',content],['b',content]]);
});

test('11-07 · 三处匹配后发生独立修订，旧预览不可写，取消保留原稿和新字',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({
    activeId:'draft',imported:[{id:'draft',name:'校样.md',addedAt:1,origin:'本地导入',content:'钟声\r\n钟声\r\n钟声'}],
  })));
  await page.goto('/');
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  const editor=page.locator('.cm-content');
  await editor.press('Control+f');
  await page.getByRole('textbox',{name:'搜索本文内容'}).fill('钟声');
  await expect(page.locator('#workspace-find-count')).toHaveText(/\/3$/);
  await page.locator('#workspace-find-replace').click();
  await page.getByRole('textbox',{name:'替换为'}).fill('铃声');
  await page.getByRole('button',{name:'全部替换'}).click();
  const review=page.getByRole('dialog',{name:'确认替换源码'});
  const confirm=review.getByRole('button',{name:'确认替换 (3)'});
  await expect(confirm).toBeEnabled();
  await page.evaluate(async url=>(await import(/* @vite-ignore */ url)).changeSource(),'/@fs/'+resolve('tests/support/source-revision.ts').replaceAll('\\','/'));
  await expect(confirm).toBeDisabled();
  await expect(review.getByRole('alert')).toContainText('内容已更新');
  await review.getByRole('button',{name:'取消',exact:true}).click();
  await expect(editor.locator('.cm-line')).toHaveText(['新的编辑','钟声','钟声','钟声']);
});

test('I04 · 同名双稿预览绑定右稿修订，仅改勾选项并一次撤销，锁定后只能查找', async ({ page }, info) => {
  const original = '晨间钟声\r\n午后钟声\r\n深夜钟声\r\n';
  const revised = original.replace('晨间', '清晨远处的');
  const selected = revised.replace('的钟声', '的铃声').replace('深夜钟声', '深夜铃声');
  const imported = ['甲卷', '乙卷'].map((folder, i) => ({
    id: i ? 'b' : 'a', name: '校样.md', content: original, origin: '本地导入', addedAt: i + 1,
    locked: !i, filePath: 'D:/Review/' + folder + '/校样.md', fileKind: 'markdown',
    fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'crlf',
  }));
  await start(page, { activeId: 'b', imported, comparison: {left:'a',right:'b',focus:'right',ratio:50,sync:false,positions:{}},
    tabSession: {left:group('a'),right:group('b')} }, 952, 680);
  const right = pane(page, 'right'), editor = right.locator('.cm-content');
  const search = page.getByRole('textbox', {name:'搜索本文内容'});
  const replace = page.locator('#workspace-find-replace');
  const review = page.getByRole('dialog', {name:'确认替换源码'});
  const preview = async () => {
    await expect(page.locator('#workspace-find-scope')).toContainText('右栏 · 源码');
    await expect(page.locator('#workspace-find-count')).toHaveText(/\/3$/);
    await replace.click();
    await page.getByRole('textbox', {name:'替换为'}).fill('铃声');
    await page.getByRole('button', {name:'全部替换'}).click();
    await expect(review.getByRole('checkbox')).toHaveCount(3);
  };
  const source = (revise = false) => page.evaluate(async ({ url, revise }) => {
    const api: typeof import('../lib/editor-session') = await import(/* @vite-ignore */ url);
    const target = api.captureSourcePatchTarget('b');
    if (!target) throw new Error('右侧源码未就绪');
    // An independent edit changes an actual hit line without changing the hit count.
    if (revise && !api.applySourcePatches(target, [{from:0,to:2,before:'晨间',text:'清晨远处的'}]))
      throw new Error('独立修订未写入');
    return api.captureSourcePatchTarget('b')!;
  }, { url: '/@fs/' + resolve('lib/editor-session.ts').replaceAll('\\','/'), revise });
  const drafts = async () => (await readLibrary(page)).imported.map(doc =>
    [doc.id, doc.locked, doc.content, doc.draft, doc.fileVersion]);
  const expected = (text:string, locked=false) =>
    [['a', true, original, undefined, 'v1'], ['b', locked, original, text, 'v1']];

  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  await editor.press('Control+f');
  await search.fill('钟声');
  await preview();
  const summary = review.locator('.task-dialog-body > p').first();
  await expect(summary).toContainText('右栏 · 乙卷 / 校样.md');
  const confirm = review.getByRole('button',{name:'确认替换 (3)'});
  await expect(confirm).toBeEnabled();
  const changed = await source(true);
  expect(changed.value).toBe(revised);
  await expect(confirm).toBeDisabled();
  await expect(review.getByRole('alert')).toContainText('内容已更新');
  const box = (await confirm.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(review).toBeVisible();
  await review.getByRole('button',{name:'取消',exact:true}).click();
  expect(await source()).toEqual(changed);
  await expect.poll(drafts).toEqual(expected(revised));

  await preview();
  await expect(summary).toContainText('右栏 · 乙卷 / 校样.md');
  const entries = review.locator('.replacement-entry');
  await expect(entries.locator('del')).toHaveText(['钟声','钟声','钟声']);
  await expect(entries.locator('ins')).toHaveText(['铃声','铃声','铃声']);
  await expect(entries.first()).toContainText('清晨远处的');
  await entries.nth(1).getByRole('checkbox').uncheck();
  const apply = review.getByRole('button',{name:'确认替换 (2)'});
  await expect(apply).toBeInViewport();
  await page.screenshot({path:info.outputPath('right-source.png')});
  await apply.click();
  await expect(review).toBeHidden();
  expect(await source()).toEqual({...changed, revision:changed.revision+1, value:selected});
  await expect.poll(drafts).toEqual(expected(selected));
  await editor.press('Control+z');
  expect((await source()).value).toBe(revised);
  await expect.poll(drafts).toEqual(expected(revised));
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'锁定文档',exact:true}).click();
  await expect(editor).toHaveAttribute('contenteditable','false');
  await search.fill('午后钟声');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await expect(replace).toBeDisabled();
  await expect.poll(drafts).toEqual(expected(revised, true));
  await page.getByRole('button',{name:'解锁文档'}).click();
  await expect(replace).toBeEnabled();
  await expect.poll(drafts).toEqual(expected(revised));
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});
