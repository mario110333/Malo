import { expect, test, type Page } from '@playwright/test';
import {resolve} from 'node:path';
import { readLibrary } from './support/storage';

const collection = (page: Page) => page.locator('.annotation-collection:visible');
const context = (page: Page) => page.locator('.annotation-panel:visible');
async function openAnnotations(page: Page, text = '已提交说明甲') {
  const rows = page.locator('.notes-list .note-row');
  if (!await rows.first().isVisible()) await page.locator('#document-aux-annotations').click();
  await rows.filter({hasText:text}).first().click();
  const thread = page.locator('.thread-card:visible');
  await thread.getByRole('button',{name:'批注操作'}).click();
  await thread.getByRole('button',{name:'本篇批注'}).click();
}
async function showLibrary(page: Page) {
  const back=page.getByRole('button',{name:'返回资料库',exact:true});
  if(await back.isVisible()) await back.click();
  else if(!await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
}
const quote = '合同费用为120元/月。';
async function seed(page: Page) {
  page.on('pageerror', error => { throw error; });
  await page.addInitScript(({ quote }) => {
    if (localStorage.getItem('luna-md-reader-v1')) return;
    const anchor = { quote, prefix: '', suffix: '', start: 0, fingerprint: 'legacy', occurrences: 1 };
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
      { id: 'contract', name: '同名合同.md', displayName: '服务合同甲', content: quote, origin: '本地导入', addedAt: 1, fileVersion: 'disk-v1' },
      { id: 'other', name: '同名合同.md', displayName: '服务合同乙', content: '其他资料', draft: '独立人工稿', origin: '本地导入', addedAt: 2 },
    ], activeId: 'contract', annotations: [
      { id: 'same-id', documentId: 'contract', anchor, note: '已提交说明甲', kind: 'comment', color: 'yellow', createdAt: 1, replies: [{ id: 'r', text: '已提交回复甲', createdAt: 2 }] },
      { id: 'other-id', documentId: 'other', anchor, note: '另一资料说明', kind: 'comment', color: 'yellow', createdAt: 3, resolved: true },
    ] }));
  }, { quote });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await openAnnotations(page);
  await expect(context(page).getByRole('button', { name: '整理已提交批注', exact: true })).toBeVisible();
}
async function selectContract(page: Page) {
  await context(page).getByRole('button', { name: '整理已提交批注', exact: true }).click();
  await collection(page).getByRole('button', { name: '查找已提交批注', exact: true }).click();
  await collection(page).getByRole('checkbox', { name: '选择整理记录 contract same-id', exact: true }).check();
}
const save = (page: Page) => collection(page).getByRole('button', { name: '保存为整理笔记', exact: true });

test('new offline annotation notes reopen at the selected second occurrence, return to the note and retain the quote after the annotation is removed',async({page})=>{
  const urls={storage:'/@fs/'+resolve('lib/reader-storage.ts').replaceAll('\\','/'),anchors:'/@fs/'+resolve('lib/annotations.ts').replaceAll('\\','/')};
  await seed(page);
  await page.evaluate(async({urls,quote})=>{
    const {ReaderStorage}=await import(/* @vite-ignore */urls.storage) as typeof import('../lib/reader-storage');
    const storage=new ReaderStorage(), snapshot=await storage.load();
    try{await storage.save({...snapshot,imported:snapshot.imported.map(doc=>doc.id==='contract'?{...doc,content:quote+'\n\n'+quote}:doc)});}
    finally{storage.close();}
  },{urls,quote});
  await page.reload();await expect(page.locator('.markdown-body:visible p')).toHaveCount(2);
  await page.locator('.markdown-body:visible').evaluate(async(article,{urls,quote})=>{
    if(!(article instanceof HTMLElement))throw new Error('missing-markdown-article');
    const {ReaderStorage}=await import(/* @vite-ignore */urls.storage) as typeof import('../lib/reader-storage');
    const {annotationText,anchorFromSelection}=await import(/* @vite-ignore */urls.anchors) as typeof import('../lib/annotations');
    const range=document.createRange();range.selectNodeContents(article.querySelectorAll('p')[1]);
    const anchor=anchorFromSelection(article,range,annotationText(article));if(anchor?.quote!==quote)throw new Error('invalid-second-paragraph');
    const storage=new ReaderStorage(), snapshot=await storage.load();
    try{await storage.save({...snapshot,annotations:snapshot.annotations?.map(annotation=>annotation.documentId==='contract'?{...annotation,anchor}:annotation)});}
    finally{storage.close();}
  },{urls,quote});
  await page.reload();await expect(page.locator('.markdown-body:visible p')).toHaveCount(2);
  if(!await context(page).getByRole('button',{name:'整理已提交批注',exact:true}).isVisible())await openAnnotations(page);
  await selectContract(page);await page.context().setOffline(true);
  await save(page).click();await expect(collection(page)).toContainText('已创建整理笔记');
  const note=(await readLibrary(page)).imported.find(doc=>doc.name==='批注整理笔记.md')!;
  expect(note.content).toContain('#malo-evidence/');expect(note.content).not.toContain('另一资料说明');
  await page.context().setOffline(false);
  await showLibrary(page);
  await page.locator('[data-row-key="d:'+note.id+'"]').click();
  await expect.poll(async()=>(await readLibrary(page)).activeId).toBe(note.id);
  await page.reload();
  const reference=page.getByRole('link',{name:'回到引用位置',exact:true});
  await reference.click();
  await expect.poll(()=>page.evaluate(()=>getSelection()?.anchorNode?.parentElement?.closest('p')===document.querySelectorAll('.markdown-body p')[1]
    &&!!getSelection()?.toString())).toBe(true);
  await page.getByRole('button',{name:'返回跳转前阅读处',exact:true}).click();await expect(reference).toBeVisible();
  await page.evaluate(async url=>{
    const {ReaderStorage}=await import(/* @vite-ignore */url) as typeof import('../lib/reader-storage');
    const storage=new ReaderStorage();
    try{const snapshot=await storage.load();await storage.save({...snapshot,annotations:snapshot.annotations?.filter(item=>item.documentId!=='contract')});}
    finally{storage.close();}
  },urls.storage);
  await page.reload();await reference.click();await expect(page.getByText('原位置无法可靠定位，原句仍保留。',{exact:true})).toBeVisible();
  expect((await readLibrary(page)).activeId).toBe(note.id);await expect(page.locator('.markdown-body:visible')).toContainText(quote);
});

async function changeSubmittedStatusDuringNoteWrite(page: Page, action: string) {
  await page.evaluate(action => {
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'documents' && args[0]?.name === '批注整理笔记.md') {
        IDBObjectStore.prototype.put = put;
        const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.annotation-panel .comment-actions button')).find(item => item.textContent?.trim() === action);
        if (!button) throw new Error('missing-real-annotation-action');
        button.click();
        Object.assign(window, { annotationChangedDuringWrite: true });
      }
      return request;
    };
  }, action);
}

test('production submitted-annotation collection saves only its explicit selection after a real transaction failure and reopens the note', async ({ page }) => {
  await seed(page);
  await context(page).getByRole('button', { name: '编辑批注', exact: true }).click();
  await context(page).getByRole('textbox', { name: '编辑批注', exact: true }).fill('未提交编辑不得混入');
  await context(page).getByRole('textbox', { name: '回复批注', exact: true }).fill('未提交回复不得混入');
  await selectContract(page);
  await expect(collection(page).locator('.annotation-card')).toHaveCount(1);
  await expect(save(page)).toBeVisible();
  await expect(collection(page)).toContainText('服务合同甲');
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'documents' && args[0]?.name === '批注整理笔记.md') { IDBObjectStore.prototype.put = put; this.transaction.abort(); }
      return request;
    };
  });
  await save(page).click(); await expect(collection(page)).toContainText('保存未完成，所选记录与结果仍保留');
  await expect(collection(page).getByRole('checkbox', { name: '选择整理记录 contract same-id', exact: true })).toBeChecked();
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await save(page).click(); await expect(collection(page)).toContainText('已创建整理笔记');
  const stored = await readLibrary(page), note = stored.imported.find(doc => doc.name === '批注整理笔记.md')!;
  expect(note.content).toContain(quote); expect(note.content).toContain('服务合同甲');
  expect(note.content).toContain('已提交说明甲'); expect(note.content).toContain('已提交回复甲');
  expect(note.content).toContain('来源版本未知'); expect(note.content).toContain('原记录未标明人工或AI来源');
  expect(note.content).toContain('当前资料版本（不代表批注原版本）：disk-v1');
  expect(note.content).not.toContain('另一资料说明'); expect(note.content).not.toContain('未提交');
  expect(note.filePath).toBeUndefined(); expect(stored.activeId).toBe('contract');
  expect(stored.imported.find(doc => doc.id === 'contract')!.content).toBe(quote);
  expect(stored.imported.find(doc => doc.id === 'other')!.draft).toBe('独立人工稿');
  expect(stored.annotations).toHaveLength(2);
  await context(page).getByRole('button', { name: '返回本篇批注', exact: true }).click();
  await expect(context(page).getByRole('textbox', { name: '编辑批注', exact: true })).toHaveValue('未提交编辑不得混入');
  await expect(context(page).getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('未提交回复不得混入');
  await page.reload();
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === note.id)!.content).toBe(note.content);
  await showLibrary(page);
  await page.locator('[data-row-key="d:'+note.id+'"]').click();
  await expect(page.locator('.markdown-body:visible')).toContainText('已提交回复甲');
});

test('a late submitted annotation edit on another material aborts the whole note transaction and survives explicit retry', async ({ page }) => {
  await seed(page);
  await showLibrary(page);
  await page.locator('[data-row-key="d:other"]').click();
  await openAnnotations(page,'另一资料说明');
  await context(page).getByRole('button', { name: '整理已提交批注', exact: true }).click();
  await collection(page).getByRole('combobox', { name: '加入资料到本次范围' }).selectOption('contract');
  await collection(page).getByRole('button', { name: '查找已提交批注', exact: true }).click();
  await expect(collection(page).locator('.annotation-card')).toHaveCount(2);
  await collection(page).getByRole('checkbox', { name: '选择整理记录 contract same-id', exact: true }).check();
  await changeSubmittedStatusDuringNoteWrite(page, '重新打开批注');
  await save(page).click(); await expect(collection(page)).toContainText('保存未完成，所选记录与结果仍保留');
  expect(await page.evaluate(() => (window as unknown as { annotationChangedDuringWrite: boolean }).annotationChangedDuringWrite)).toBe(true);
  await expect.poll(async () => (await readLibrary(page)).annotations?.find(item => item.id === 'other-id')?.resolved).toBe(false);
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await expect(collection(page).getByRole('checkbox', { name: '选择整理记录 contract same-id', exact: true })).toBeChecked();
  await save(page).click(); await expect(collection(page)).toContainText('已创建整理笔记');
  await page.reload();
  const stored = await readLibrary(page);
  expect(stored.imported).toHaveLength(3); expect(stored.annotations?.find(item => item.id === 'other-id')?.resolved).toBe(false);
  expect(stored.imported.find(doc => doc.id === 'other')!.draft).toBe('独立人工稿');
  expect(stored.imported.find(doc => doc.name === '批注整理笔记.md')!.content).not.toContain('另一资料说明');
});

test('a selected submitted record changed during the transaction stays blocked until an explicit fresh query', async ({ page }) => {
  await seed(page); await selectContract(page);
  await changeSubmittedStatusDuringNoteWrite(page, '解决批注');
  await save(page).click(); await expect(collection(page)).toContainText('保存未完成，所选记录与结果仍保留');
  await expect.poll(async () => (await readLibrary(page)).annotations?.find(item => item.id === 'same-id')?.resolved).toBe(true);
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await save(page).click(); await expect(collection(page)).toContainText('保存未完成，所选记录与结果仍保留');
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await collection(page).getByRole('button', { name: '查找已提交批注', exact: true }).click();
  await collection(page).getByRole('checkbox', { name: '选择整理记录 contract same-id', exact: true }).check();
  await save(page).click(); await expect(collection(page)).toContainText('已创建整理笔记');
  await page.reload();
  const stored = await readLibrary(page);
  expect(stored.imported.find(doc => doc.name === '批注整理笔记.md')!.content).toContain('批注状态：已解决');
  expect(stored.annotations?.find(item => item.id === 'same-id')?.resolved).toBe(true);
});
