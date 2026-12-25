import {test,expect,type Page} from '@playwright/test';
import {createTextAnchor} from '../lib/annotations';
import {readLibrary} from './support/storage';
const quote='A sufficiently long passage for an annotation and its reply.';
async function seed(page:Page){
 const source='# A\n\n'+quote+'\n\n'+('More reading text.\n\n'.repeat(30));
 const anchor=createTextAnchor(source,source.indexOf(quote),source.indexOf(quote)+quote.length);
 await page.addInitScript(({source,anchor})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'a.md',content:source,origin:'本地导入',addedAt:1},{id:'b',name:'b.md',content:'# B\n\nOther document.',origin:'本地导入',addedAt:2}],activeId:'a',annotations:[{id:'note',documentId:'a',kind:'comment',anchor,color:'yellow',note:'Original note',createdAt:1}]})),{source,anchor});
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
}
test('blank click dismisses wide utilities; internal clicks, dragging and a nested menu do not dismiss them',async({page})=>{
 await seed(page);await page.locator('#library-trigger').click();const library=page.locator('#document-library');await expect(library).toBeVisible();
 await library.locator('.panel-head strong').click();await expect(library).toBeVisible();
 await page.mouse.move(650,260);await page.mouse.down();await page.mouse.move(650,340,{steps:4});await page.mouse.up();await expect(library).toBeVisible();
 await page.getByRole('button',{name:'文件',exact:true}).click();await page.mouse.click(650,260);await expect(page.locator('[popover]:popover-open')).toHaveCount(0);await expect(library).toBeVisible();
 await page.mouse.click(650,260);await expect(library).not.toBeVisible();await page.locator('#document-aux-bookmarks').click();await expect(page.locator('#reading-context')).toBeVisible();await page.mouse.click(650,260);await expect(page.locator('#reading-context')).not.toBeVisible();
});
test('outside closing preserves unsubmitted replies and comment edits in single and comparison views',async({page})=>{
 await seed(page);await page.locator('#document-aux-annotations').click();const single=page.locator('#reading-context');await single.getByRole('textbox',{name:'回复批注',exact:true}).fill('Unsubmitted single reply');
 await page.mouse.click(650,300);await expect(single).not.toBeVisible();await page.locator('#document-aux-annotations').click();await expect(single.getByRole('textbox',{name:'回复批注',exact:true})).toHaveValue('Unsubmitted single reply');await single.getByRole('button',{name:'关闭批注',exact:true}).click();
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('#compare-aux-left-annotations').click();const panel=page.locator('#compare-floating-left');
 await panel.getByRole('textbox',{name:'回复批注',exact:true}).fill('Unsubmitted comparison reply');await panel.getByRole('button',{name:'编辑批注',exact:true}).click();await panel.getByRole('textbox',{name:'编辑批注',exact:true}).fill('Unsubmitted edit');
 await page.mouse.click(120,270);await expect(panel).not.toBeVisible();await page.locator('#compare-aux-left-annotations').click();await expect(panel.getByRole('textbox',{name:'回复批注',exact:true})).toHaveValue('Unsubmitted comparison reply');await expect(panel.getByRole('textbox',{name:'编辑批注',exact:true})).toHaveValue('Unsubmitted edit');
 expect((await readLibrary(page)).annotations![0].note).toBe('Original note');await panel.getByRole('button',{name:'取消',exact:true}).click();await panel.getByRole('button',{name:'提交回复',exact:true}).click();await expect.poll(async()=>(await readLibrary(page)).annotations![0].replies?.[0].text).toBe('Unsubmitted comparison reply');
 await page.mouse.click(120,270);await page.locator('#compare-aux-right-annotations').click();await expect(page.locator('#compare-floating-right .annotation-card')).toHaveCount(0);
});
test('narrow anchored utility keeps internal clicks and closes from page blank space',async({page})=>{
 await page.setViewportSize({width:480,height:360});await seed(page);await page.locator('#compact-tools-trigger').click();await page.locator('#compact-document-tools-panel').getByRole('button',{name:'资料库',exact:true}).click();const panel=page.locator('#document-library');await expect(panel).toBeVisible();await expect(panel).toHaveAttribute('data-modal','false');
 await panel.locator('.panel-head strong').click();await expect(panel).toBeVisible();await page.mouse.click(5,140);await expect(panel).not.toBeVisible();
 await page.locator('#document-aux-bookmarks').click();await expect(page.locator('#reading-context')).toBeVisible();await page.mouse.click(5,140);await expect(page.locator('#reading-context')).not.toBeVisible();
});
