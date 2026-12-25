import { documentMenu } from './support/malo';
import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { chooseTheme } from './support/actions';
import { readLibrary } from './support/storage';
const url = (file:string) => '/@fs/' + resolve(file).replace(/\\/g,'/');
test.beforeEach(({page})=>page.on('pageerror',error=>{throw error;}));
async function seed(page: Page, changeCaption=false) {
  await page.route('**/__version-seed__',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Version seed</title>'}));
  await page.goto('/__version-seed__');
  const doc = await page.evaluate(async m=>{
    const {mainLibraryFixture}=await import(/* @vite-ignore */ m.fixture) as typeof import('./support/main-library-fixture');
    const {ReaderStorage}=await import(/* @vite-ignore */ m.storage) as typeof import('../lib/reader-storage');
    const {snapshot,resources}=await mainLibraryFixture(), doc=snapshot.imported[0];
    for(const [draft,text] of [[doc.structured!.saved!,'old first\nstable😀\nold last'],[doc.structured!.working!,'new first\nstable😀\nnew last']] as const) {
      draft.content.blocks[0]={...draft.content.blocks[0],kind:'paragraph',text};
      const image=draft.content.blocks[2];
      if(m.changeCaption && image.kind==='image')image.caption=draft===doc.structured!.saved?'旧图注':'新图注';
    }
    const storage=new ReaderStorage();await storage.load();await storage.saveWithResources(snapshot,resources);storage.close();return doc;
  },{changeCaption,fixture:url('tests/support/main-library-fixture.ts'),storage:url('lib/reader-storage.ts')});
  await page.goto('/');
  await expect(page.locator('.structured-proofreading-workspace')).toBeVisible();
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  return doc;
}
async function open(page: Page) {
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'完整版本差异'}).click();
  return page.getByRole('dialog',{name:'完整版本差异'});
}
test('a failed image preview keeps version captions and records, then recovers on reopening',async({page})=>{
  const original=await seed(page,true),dialog=await open(page);
  const previous=dialog.getByLabel('旧版本',{exact:true});
  await previous.selectOption('current');
  await expect(dialog).toContainText('这两个完整版本没有差异。');
  await expect(dialog.locator('.version-difference-list button')).toHaveCount(0);
  await previous.selectOption('saved');
  await page.evaluate(()=>{
    // Replace only this comparison's image URLs. Keep the library bytes intact.
    const create=URL.createObjectURL.bind(URL);
    // Development effects may revoke temporary URLs before an image is mounted.
    document.addEventListener('error',event=>{
      if(event.target instanceof HTMLImageElement && event.target.closest('.recognition-comparison-dialog')) {
        document.body.dataset.failedPreviews=String(Number(document.body.dataset.failedPreviews ?? 0)+1);
        if(document.body.dataset.failedPreviews==='2') URL.createObjectURL=create;
      }
    },true);
    URL.createObjectURL=blob=>{
      if(!(blob instanceof Blob) || blob.type!=='image/png')return create(blob);
      return create(new Blob(['damaged'],{type:'image/png'}));
    };
  });
  const image=dialog.getByRole('button',{name:/修改 · 图片/});
  await image.click();
  await expect(page.locator('body')).toHaveAttribute('data-failed-previews','2');
  await expect(dialog.getByText('图片资源不可用，关联与差异记录仍保留。',{exact:true})).toHaveCount(2);
  await expect(dialog).toContainText('旧图注');
  await expect(dialog).toContainText('新图注');
  await dialog.getByRole('button',{name:'返回校订稿'}).click();
  await open(page);
  await image.click();
  await expect.poll(()=>dialog.locator('img').evaluateAll(images=>images.filter(el=>el instanceof HTMLImageElement&&el.naturalWidth>0).length)).toBe(2);
  await expect(dialog.getByText('图片资源不可用，关联与差异记录仍保留。',{exact:true})).toHaveCount(0);
  await dialog.getByRole('button',{name:'返回校订稿'}).click();
  expect((await readLibrary(page)).imported[0].structured).toEqual(original.structured);
});
test('actual version menu navigates dispersed text and restores a durable independent copy; write failure retains current manuscript', async ({page})=>{
  const original=await seed(page), dialog=await open(page);
  const textNavigation=dialog.locator('[aria-label="文字变化导航"]');
  await expect(textNavigation.locator('output')).toHaveText('1 / 2');
  await textNavigation.getByRole('button',{name:'下一处文字变化'}).click();
  await expect(textNavigation.locator('output')).toHaveText('2 / 2');
  await expect(dialog.locator('mark[data-change="before"]')).toHaveText('old');
  await dialog.getByRole('button',{name:'下一处变化',exact:true}).click();
  await expect(dialog.locator('[aria-label="差异导航"] output')).toHaveText('2 / 2');
  await page.evaluate(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver retained via apply.
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);if(this.name==='documents'&&args[0]?.id?.startsWith('local-')){this.transaction.abort();IDBObjectStore.prototype.put=put;}return request;};
  });
  await dialog.getByRole('button',{name:'将旧版本恢复为副本'}).click();
  await expect(dialog).toContainText('恢复副本未写入，当前稿和原件仍保留。请重试。');
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await dialog.getByRole('button',{name:'将旧版本恢复为副本'}).click();
  await expect(dialog).toContainText('恢复副本已保存到资料库。');
  const saved=await readLibrary(page), copy=saved.imported.find(doc=>doc.id!==original.id)!;
  expect(saved.activeId).toBe(original.id);
  expect(saved.imported.find(doc=>doc.id===original.id)!.structured).toEqual(original.structured);
  expect(copy.structured!.saved!.content.blocks).toEqual(original.structured!.saved!.content.blocks);
  await dialog.getByRole('button',{name:'返回校订稿'}).click();
  await page.reload();
  expect((await readLibrary(page)).imported.find(doc=>doc.id===copy.id)!.structured).toEqual(copy.structured);
});
test('comparison controls and full text remain reachable in light, dark and a narrow window',async({page},info)=>{
  await seed(page);
  for(const theme of ['明亮','暗色']) {
    await chooseTheme(page,theme);
    const dialog=await open(page);
    await expect(dialog.getByRole('button',{name:'将旧版本恢复为副本'})).toBeVisible();
    await page.screenshot({path:info.outputPath(`comparison-${theme}.png`)});
    await dialog.getByRole('button',{name:'返回校订稿'}).click();
  }
  await page.setViewportSize({width:480,height:360});
  const dialog=await open(page);
  await expect(dialog.getByRole('button',{name:'返回校订稿'})).toBeInViewport();
  await expect(dialog.getByRole('button',{name:'将旧版本恢复为副本'})).toBeInViewport();
  await dialog.getByRole('button',{name:'下一处文字变化'}).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button',{name:'下一处文字变化'})).toBeVisible();
  await page.screenshot({path:info.outputPath('comparison-narrow.png')});
  const preview=dialog.locator('.comparison-preview');
  const old=preview.getByRole('region',{name:'旧版本内容',includeHidden:true});
  const current=preview.getByRole('region',{name:'新版本内容',includeHidden:true});
  const side=preview.getByRole('group',{name:'阅读视图'});
  await expect(old).toBeVisible();
  await expect(current).toBeHidden();
  await side.getByRole('button',{name:'新版本内容'}).click();
  await expect(old).toBeHidden();
  await expect(current).toBeVisible();
  await expect.poll(()=>current.evaluate(pane=>pane.clientWidth/pane.parentElement!.clientWidth)).toBeGreaterThan(.95);
  await side.getByRole('button',{name:'旧版本内容'}).click();
  await expect(old).toBeVisible();
  await expect(current).toBeHidden();
});
