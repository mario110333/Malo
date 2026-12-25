import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';
import { changeHighlight, createTextAnchor, type Annotation } from '../lib/annotations';
test('clearing legacy highlights preserves notes and independent comment threads',()=>{
  const text='First selected last'; const anchor=createTextAnchor(text,0,text.length);
  const legacy:Annotation={id:'legacy',documentId:'doc',anchor,color:'yellow',note:'Keep my old note',createdAt:1};
  const comment:Annotation={...legacy,id:'comment',kind:'comment',note:'Independent comment'};
  const result=changeHighlight([legacy,comment],'doc',createTextAnchor(text,6,14),null,{text,segments:[]});
  expect(result.filter(item=>item.kind==='highlight').map(item=>item.anchor.quote)).toEqual(['First ',' last']);
  expect(result.filter(item=>item.kind==='comment').map(item=>item.note)).toEqual(['Keep my old note','Independent comment']);
});
async function setup(page:Page) {
  await page.goto('/'); await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await page.locator('input[type=file]').setInputFiles([{name:'selected.md',mimeType:'text/plain',buffer:Buffer.from('# Heading\n\nSelected words for highlights and comments.\n\n## Child\n\n'+ 'Long paragraph.\n\n'.repeat(60)+'### Deep\n\nFinal words.')},{name:'second.md',mimeType:'text/plain',buffer:Buffer.from('# Second\n\nOther words.')}]);
}
async function select(page:Page) { await page.locator('.reader-scroll:not([hidden]) article p').first().evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);}); }
test('selection waits for release; highlight toggle, partial clear and persisted comments',async({page})=>{
  await setup(page);
  const p=page.locator('.reader-scroll:not([hidden]) article p').first(); const box=await p.evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);return r.getBoundingClientRect().toJSON();});
  await page.mouse.move(box.x+2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+140,box.y+box.height/2,{steps:8});
  await expect(page.locator('.selection-bubble')).toHaveCount(0); await page.mouse.up();await expect(page.locator('.selection-bubble')).toBeVisible();
  await select(page);
  await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.length).toBe(1);
  await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.length).toBe(0);
  await select(page);
  await page.getByRole('button',{name:'高亮选中文字',exact:true}).click();
  await p.evaluate(e=>{const r=document.createRange();r.setStart(e.firstChild!,9);r.setEnd(e.firstChild!,14);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
  await page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();await page.getByRole('menuitem',{name:'清除高亮',exact:true}).click();await page.getByRole('button',{name:'选择高亮颜色',exact:true}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.length).toBe(2);
  await select(page); await page.getByRole('button',{name:'批注',exact:true}).click();
  await page.getByRole('textbox',{name:'批注内容',exact:true}).fill('Review this passage');
  await page.getByRole('button',{name:'提交批注',exact:true}).click();
  await expect(page.locator('.comment-thread')).toContainText('Review this passage');
  await page.getByRole('textbox',{name:'回复批注',exact:true}).fill('Reply text');await page.getByRole('button',{name:'提交回复',exact:true}).click();
  await page.getByRole('button',{name:'解决批注',exact:true}).click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.find(a=>a.kind==='comment')?.resolved).toBe(true);
  await page.reload();await page.getByRole('tab',{name:'批注',exact:true}).click();await expect(page.locator('.comment-thread')).toContainText('Reply text');
  await page.getByRole('button',{name:'重新打开批注',exact:true}).click();
  await page.getByRole('button',{name:'删除批注',exact:true}).click();await expect(page.locator('.comment-thread')).toHaveCount(0);
});
test('visual italic, reading shortcut and disabled selection tools',async({page})=>{
  await setup(page);await select(page);await page.getByRole('button',{name:'编辑选中文字',exact:true}).click();
  await page.getByRole('button',{name:'斜体选中文字',exact:true}).click();
  await expect(page.locator('.ProseMirror em')).toHaveCSS('font-style','italic');
  await expect(page.locator('.ProseMirror em')).toHaveCSS('font-synthesis','style');
  await page.getByRole('button',{name:'返回阅读',exact:true}).click();await expect(page.locator('.reader-scroll:not([hidden]) em')).toBeVisible();
  await page.getByRole('button',{name:'阅读设置',exact:true}).click();await page.getByRole('button',{name:'通用',exact:true}).click();
  await page.getByRole('checkbox',{name:'选择文字后显示悬浮工具栏'}).uncheck();
  await page.getByRole('button',{name:'关闭设置',exact:true}).click();await select(page);await expect(page.locator('.selection-bubble')).toHaveCount(0);
  await clickAction(page,'全文编辑');await page.locator('.ProseMirror p').first().evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});await expect(page.locator('.selection-bubble')).toHaveCount(0);
});
test('menus have neutral rows; comparison outline follows nested headings',async({page})=>{
  await setup(page);await page.getByRole('button',{name:'文件',exact:true}).click();
  const row=page.getByRole('button',{name:'导出',exact:true});await expect(row).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await row.hover();await expect(row).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  const pane=page.locator('[data-side=left]');await pane.getByRole('button',{name:'目录',exact:true}).click();
  await expect(pane.locator('.compare-toc .level-2')).toHaveCSS('padding-left','22px');
  await expect(pane.locator('.compare-toc .level-2')).toHaveCSS('border-top-width','0px');
  await pane.locator('.compare-toc .level-3').click();await pane.getByRole('button',{name:'目录',exact:true}).click();
  await expect(pane.locator('.compare-toc [aria-current=location]')).toContainText('Deep');
  await pane.getByRole('button',{name:'目录',exact:true}).click();await clickAction(page,'全文编辑');await expect(pane.locator('.ProseMirror')).toBeVisible();
  await pane.getByRole('button',{name:'目录',exact:true}).click();await pane.locator('.compare-toc .level-2').click();
  await pane.getByRole('button',{name:'目录',exact:true}).click();await expect(pane.locator('.compare-toc [aria-current=location]')).toHaveClass(/level-2/);
});

test('comments can be drafted and cancelled in editing and posted in comparison',async({page})=>{
  await setup(page);await select(page);await page.getByRole('button',{name:'编辑选中文字',exact:true}).click();
  await page.locator('.selection-bubble').getByRole('button',{name:'批注',exact:true}).click();
  await page.getByRole('textbox',{name:'批注内容',exact:true}).fill('Cancelled draft');await page.getByRole('button',{name:'取消',exact:true}).click();
  expect((await readLibrary(page)).annotations??[]).toHaveLength(0);
  await page.locator('.ProseMirror p').first().evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
  await page.locator('.selection-bubble').getByRole('button',{name:'批注',exact:true}).click();await page.getByRole('textbox',{name:'批注内容',exact:true}).fill('Editor note');await page.getByRole('button',{name:'提交批注',exact:true}).click();
  await expect(page.locator('.comment-thread')).toContainText('Editor note');
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();const pane=page.locator('[data-side=right]');
  await pane.locator('article p').first().evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);getSelection()!.removeAllRanges();getSelection()!.addRange(r);});
  await pane.locator('.selection-bubble').getByRole('button',{name:'批注',exact:true}).click();await page.getByRole('textbox',{name:'批注内容',exact:true}).fill('Comparison note');await page.getByRole('button',{name:'提交批注',exact:true}).click();
  await expect(pane.locator('.comment-thread')).toContainText('Comparison note');
  expect((await readLibrary(page)).annotations?.filter(a=>a.kind==='comment')).toHaveLength(2);
});
