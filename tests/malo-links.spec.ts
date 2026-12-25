import { test,expect,type Page } from '@playwright/test';
import { compareWith, pane, focusPane } from './support/malo';
import { readLibrary } from './support/storage';

test('G06 · 右稿与左稿同名且章节歧义，文件按路径命中，只打开整篇并可返回',async({page})=>{
  await page.addInitScript(()=>{
    const imported = [
      ['left','甲','# 发起稿\n\n[核对原文](../乙/README.md#note-2)'],
      ['right','乙','# 右稿\n\n'+'正文。\n\n'.repeat(70)+'## Note\n\n## Note\n\n## Note'],
    ].map(([id,folder,content],index)=>({
      id,name:'README.md',filePath:'D:/Local/'+folder+'/README.md',assetRoot:'D:/Local',
      content,origin:'本地导入',addedAt:index+1,
    }));
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({activeId:'left',imported}));
  });
  await page.goto('/');
  const from=page.getByRole('link',{name:'核对原文'});
  await from.click();
  await expect(page.getByText('有多个可能的章节，已打开文档。',{exact:true})).toBeVisible();
  await expect(page.locator('article h1',{hasText:'右稿'})).toBeInViewport();
  await expect(page.locator('article h2').first()).not.toBeInViewport();
  await page.getByRole('button',{name:'后退',exact:true}).click();
  await expect(from).toBeInViewport();
  expect((await readLibrary(page)).imported).toHaveLength(2);
});

async function source(page:Page){
  await page.setViewportSize({width:1344,height:804});
  await page.addInitScript(()=>{
    const notes=[
      ['a','A.md','# 发起稿\n\n[查证这一句](B.md#target)\n\n[另一份资料](C.md)\n\n'+'左侧正文。\n\n'.repeat(104)],
      ['b','B.md','# 对照稿\n\n'+'右侧正文。\n\n'.repeat(58)+'## Target\n\n这里是确切引文。\n\n'+'其余段落。\n\n'.repeat(20)],
      ['c','C.md','# 第三篇\n\n附件内容。'],
    ];
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({activeId:'a',
      imported:notes.map(([id,name,content],i)=>({id,name,filePath:'D:/Local/'+name,assetRoot:'D:/Local',
        content:id==='b'?'# 磁盘旧稿':content,draft:id==='b'?content:undefined,lastOpened:i+10,origin:'本地导入',addedAt:i+1}))}));
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
}
test('G03 · 悬停和键盘预览当前草稿、可移入、不记访问，明确对照才分栏',async({page},info)=>{
  await source(page);
  const link=page.getByRole('link',{name:'查证这一句'});
  const card=page.locator('.ms-peek');
  const before=(await readLibrary(page)).imported.map(doc=>doc.lastOpened);
  await page.getByRole('link',{name:'另一份资料'}).hover();
  await link.hover();
  await expect(card).toContainText('当前草稿');
  await expect(card).toContainText('这里是确切引文');
  await expect(card).not.toContainText('磁盘旧稿');
  await card.hover();
  const from=(await link.boundingBox())!,to=(await card.boundingBox())!;
  expect(to.y>=from.y+from.height||to.y+to.height<=from.y).toBe(true);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(page.getByRole('button',{name:'后退',exact:true})).toBeDisabled();
  expect((await readLibrary(page)).imported.map(doc=>doc.lastOpened)).toEqual(before);
  await link.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(card).toBeVisible();
  await page.screenshot({path:info.outputPath('07-04.png')});
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button',{name:'在旁边对照'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pane(page,'left')).toHaveAttribute('data-link-document','a');
  await expect(pane(page,'right')).toHaveAttribute('data-link-document','b');
  await expect(pane(page,'right').locator('article h2')).toBeInViewport();
});

test('读05 · 无剪贴板接口时允许手动选取原始链接',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await source(page);
  await page.getByRole('link',{name:'查证这一句'}).click({button:'right'});
  const dialog=page.getByRole('dialog',{name:/^链接操作/});
  await dialog.getByRole('button',{name:'复制链接地址'}).click();
  await expect(dialog).toContainText('无法自动复制，请选择并复制下方地址。');
  await dialog.locator('summary').click();
  await expect(dialog.locator('details input')).toHaveValue('B.md#target');
  expect((await readLibrary(page)).activeId).toBe('a');
});

test('G04 · 借对侧核对指定章节，一步返回原栏及两边读点，不多开 B',async({page})=>{
  await source(page);
  await compareWith(page,'b');
  await focusPane(page,'left');
  const left=pane(page,'left'),right=pane(page,'right');
  const view=right.locator('.compare-scroll');
  const from=left.getByRole('link',{name:'查证这一句'});
  await view.evaluate(node=>node.scrollTop=365);
  const y=(await from.boundingBox())!.y;
  await from.click();
  await expect(right.locator('article h2')).toBeInViewport();
  await expect(right).toHaveAttribute('data-active','true');
  await expect(page.locator('.malo-tab-switch')).toHaveCount(2);
  await left.locator('.compare-scroll').evaluate(node=>node.scrollTop=495);
  await page.getByRole('button',{name:'后退',exact:true}).click();
  await expect(left).toHaveAttribute('data-active','true');
  await expect.poll(async()=>Math.abs((await from.boundingBox())!.y-y)).toBeLessThanOrEqual(2);
  await expect.poll(async()=>Math.abs((await view.evaluate(node=>node.scrollTop))-365)).toBeLessThanOrEqual(2);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='b')?.draft).toContain('这里是确切引文');
});

test('G04 · 历史目标已在对侧，借位不改本栏轨迹，返回仍可接着读',async({page})=>{
  await source(page);
  await page.getByRole('link',{name:'查证这一句'}).click();
  await expect(page.locator('article h2')).toBeInViewport();
  await compareWith(page,'a');
  await focusPane(page,'left');
  const left=pane(page,'left'),right=pane(page,'right'),back=page.getByRole('button',{name:'后退',exact:true});
  await expect(left).toHaveAttribute('data-link-document','b');
  const view=right.locator('.compare-scroll');
  await view.evaluate(n=>n.scrollTop=475);
  await back.click();
  await expect(right).toHaveAttribute('data-active','true');
  await expect(right.getByRole('link',{name:'查证这一句'})).toBeInViewport();
  await expect.poll(()=>page.evaluate(()=>[...CSS.highlights.get('malo-reading-origin')??[]].filter(range=>range instanceof Range).map(range=>[
    range.toString(), range.startContainer.parentElement?.closest<HTMLElement>('.compare-pane')?.dataset.side,
  ]))).toEqual([['查证这一句','right']]);
  await view.evaluate(n=>n.scrollTop+=60);
  await expect.poll(()=>page.evaluate(()=>CSS.highlights.has('malo-reading-origin'))).toBe(false);
  await back.click();
  await expect(left).toHaveAttribute('data-active','true');
  await expect.poll(async()=>Math.abs((await view.evaluate(n=>n.scrollTop))-475)).toBeLessThanOrEqual(2);
  await expect(page.locator('.malo-tab-switch')).toHaveCount(2);
});
