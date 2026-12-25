import { test, expect, type Page } from '@playwright/test';
import { openSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
import { compareSwitch, compareWith, documentMenu, focusPane, liveTab } from './support/malo';
import { readLibrary } from './support/storage';
import type { FileBridge } from '../lib/native-files';
import { resolve, win32 } from 'node:path';
import { readFile } from 'node:fs/promises';

type DeferredSaveWindow = SaveUiWindow & {
  chrome: { webview: FileBridge };
  releaseSave?: () => void;
};

async function deferNativeSave(page: Page, operation: 'save' | 'save-as') {
  await page.evaluate(operation => {
    const fixture = window as unknown as DeferredSaveWindow;
    const bridge = fixture.chrome.webview;
    const postMessage = bridge.postMessage;
    bridge.postMessage = message => {
      if (message === 'close-window') {
        fixture.saveRecoveryNative.close();
      } else if (!fixture.releaseSave && message.startsWith('file:') && JSON.parse(message.slice(5)).operation === operation) {
        fixture.releaseSave = () => {
          bridge.postMessage = postMessage;
          postMessage.call(bridge, message);
        };
      } else {
        postMessage.call(bridge, message);
      }
    };
  }, operation);
  return {
    wait: () => expect.poll(() => page.evaluate(() => !!(window as unknown as DeferredSaveWindow).releaseSave)).toBe(true),
    release: () => page.evaluate(() => (window as unknown as DeferredSaveWindow).releaseSave!()),
  };
}

async function switchDocument(page: Page, name: string) {
  if (await page.locator('#document-library[data-expanded=false]').count()) await page.locator('#library-trigger').click();
  await page.locator('#document-library .library-search input').fill(name);
  await page.locator('#document-library .doc-card').getByText(name, { exact: true }).click();
  await expect(liveTab(page)).toContainText(name);
}

test('repeated Save As shortcuts before the first picker responds open one save operation', async ({ page }) => {
  await openSaveRecoveryNative(page, 'normal', true);
  const fileMenu = documentMenu(page);
  const saveAs = page.getByRole('menuitem', { name: '另存为', exact: true });
  await fileMenu.click();
  await expect(saveAs).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(saveAs).toBeHidden();

  const pending = await deferNativeSave(page, 'save-as');
  await page.keyboard.press('Control+Shift+s');
  await pending.wait();
  await page.keyboard.press('Control+Shift+s');
  await page.keyboard.press('Control+Shift+s');
  await pending.release();
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.fileVersion === 'saved-1')).toBe(true);
  await fileMenu.click();
  await expect(saveAs).toBeEnabled();
  const counts = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.filter(request => request.operation === 'save-as').length);
  expect(counts).toBe(1);
});

async function reopenInterruptedSave(page: Page, mode: 'restart-picker' | 'restart-saved' | 'restart-unknown') {
  await openSaveRecoveryNative(page, mode);
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '另存为', exact: true }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('save-interruption'))).not.toBeNull();
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
}

async function queryInterruptedSave(page: Page) {
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
}

test('lost restart lookup keeps the preimage, frees other saves and ignores the late ticket', async ({ page }) => {
  await reopenInterruptedSave(page, 'restart-saved');
  const original = (await readLibrary(page)).imported[0];
  expect(original.plainHistory?.pending?.content).toBe('# Original');
  await page.evaluate(() => {
    const host = window as unknown as DeferredSaveWindow;
    host.saveRecoveryNative.beforeRestartReply = () => new Promise<void>(release => {
      host.releaseSave = release;
      delete host.saveRecoveryNative.beforeRestartReply;
    });
  });
  await queryInterruptedSave(page);
  const control = page.locator('.save-control[data-document="save-one"]');
  await expect(control).toHaveAttribute('data-status', 'busy');
  const status = control.locator('.document-save-status');
  await expect(status).toHaveText('核对中');
  await expect(status).toHaveAccessibleName('正在核对保存结果');
  await expect(page.locator('.save-destination')).toContainText('不会重复写入文件');
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  const waiting = page.getByRole('dialog', { name: '正在核对保存结果' });
  await expect(waiting).toContainText('取消关闭后仍会继续核对');
  await waiting.getByRole('button', { name: '取消关闭' }).click();
  await expect(waiting).toHaveCount(0);
  await expect(status).toHaveText('核对中');
  await expect(control).toHaveAttribute('data-error-code', 'save-receipt-unavailable', { timeout: 15000 });
  await expect(page.locator('.editor-error')).toContainText('查询上次保存结果超时');
  await page.evaluate(() => (window as unknown as DeferredSaveWindow).releaseSave!());
  await switchDocument(page, 'two.md');
  await page.locator('.document-save-status').click();
  await expect.poll(async () => (await readLibrary(page)).imported[1].content).toBe('# Other draft');
  const [kept] = (await readLibrary(page)).imported;
  expect(kept.draft).toBe(original.draft);
  expect(kept.content).toBe(original.content);
  expect(kept.plainHistory).toEqual(original.plainHistory);
  const requests = () => page.evaluate(() => {
    const { requests, restartTokens } = (window as unknown as SaveUiWindow).saveRecoveryNative;
    // Background reads of the same path also settle their own independent tickets.
    return requests.flatMap(request => {
      if (request.ownerId !== 'save-one') return [];
      if (request.operation === 'settle' && request.token && restartTokens?.includes(request.token))
        return ['settle-' + restartTokens.indexOf(request.token)];
      return ['save', 'save-as', 'save-restart-status'].includes(request.operation) ? [request.operation] : [];
    });
  });
  expect(await requests()).toEqual(['save-restart-status']);
  await switchDocument(page, 'one.md');
  await queryInterruptedSave(page);
  await expect.poll(async () => (await readLibrary(page)).imported[0].plainHistory?.pending).toBeUndefined();
  const [saved] = (await readLibrary(page)).imported;
  expect(saved).toMatchObject({ content: original.draft, fileVersion: 'restored-exact' });
  expect(saved.plainHistory?.entries.map(item => item.content)).toEqual(['# Original']);
  await expect.poll(requests).toEqual(['save-restart-status', 'save-restart-status', 'settle-1', 'save-restart-status']);
});

for (const mode of ['restart-picker','restart-saved','restart-unknown'] as const) {
  test(`reopened main window resolves ${mode} without repeating the original file write`,async({page})=>{
    await reopenInterruptedSave(page, mode);
    await queryInterruptedSave(page);
    if (mode==='restart-unknown') {
      await page.getByRole('dialog',{name:'核对上次保存'}).getByRole('button',{name:'创建当前工作稿副本'}).click();
      await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(3);
      const [original,,copy]=(await readLibrary(page)).imported;
      expect(original.plainHistory?.pending?.content).toBe('# Original');
      expect(original.draft).toBe('# Human draft 中文');
      expect(copy.content).toBe(original.draft); expect(copy.filePath).toBeUndefined();expect(copy.plainHistory).toBeUndefined();
    } else {
      await expect.poll(async()=>(await readLibrary(page)).imported[0].plainHistory?.pending).toBeUndefined();
      const doc=(await readLibrary(page)).imported[0];
      if (mode==='restart-saved') {
        expect(doc).toMatchObject({content:'# Human draft 中文',fileVersion:'restored-exact'});
        expect(doc.plainHistory?.entries.map(item=>item.content)).toEqual(['# Original']);
      } else {
        expect(doc.draft).toBe('# Human draft 中文');expect(doc.plainHistory?.entries).toEqual([]);
      }
    }
    expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
    if (mode==='restart-picker') {
      await page.locator('.document-save-status').click();
      await expect.poll(async()=>(await readLibrary(page)).imported[0].fileVersion).toBe('saved-1');
    }
  });
}

test('Save As carries the loaded original version and relative image across folders without retained editors', async ({page}) => {
  await openSaveRecoveryNative(page, 'associated-copy');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '另存为', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported[0].filePath).toBe('D:/elsewhere/copy.md');
  const request = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.find(item => item.operation === 'save-as'));
  expect(request).toMatchObject({ path: 'D:/one.md', expectedVersion: 'v1', imagePaths: ['figures/plot.png'], allowRootChange: true });
  expect(request?.readOnlyAssetSource).toBeUndefined();
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  const reopened = (await readLibrary(page)).imported[0];
  expect(reopened.assetRoot).toBe('D:/elsewhere/');
  expect(reopened.content).toContain('![local](figures/plot.png)');
  expect(reopened.draft).toBeUndefined();
  const image = page.locator('article img[data-markdown-image="figures/plot.png"]').first();
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1);
  expect(decodeURIComponent((await image.getAttribute('src'))!)).toContain('D:/elsewhere/figures/plot.png');
});

test('Save As refuses a new folder with retained image undo and keeps the editor usable', async ({page}) => {
  await openSaveRecoveryNative(page, 'associated-copy');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('AFTER');
  await page.keyboard.press('Control+Shift+s');
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.find(item => item.operation === 'save-as')?.allowRootChange)).toBe(false);
  await page.getByRole('button', {name:'查看保存问题', exact:true}).click();
  const detail = page.locator('.save-error-detail');
  await expect(detail.getByText(/撤销记录仍需使用原图片目录/)).toBeVisible();
  await expect(detail.getByRole('button', {name:'另存为', exact:true})).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  await detail.getByRole('button',{name:'返回编辑'}).click();
  await editor.click();
  await page.keyboard.press('Control+z');
  await expect(editor).not.toContainText('AFTER');
  await page.keyboard.press('Control+y');
  await expect(editor).toContainText('AFTER');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('AFTER');
  expect((await readLibrary(page)).imported[0].filePath).toBe('D:/one.md');
});

test('a copy restored from the File menu saves as a different file with only the original read-only image context', async ({ page }) => {
  await page.route('https://example.invalid/**', route => route.abort());
  await openSaveRecoveryNative(page, 'detached-copy');
  await page.locator('.document-save-status').click();
  await expect.poll(async () => (await readLibrary(page)).imported[0].plainHistory?.entries.length).toBe(1);
  const before = (await readLibrary(page)).imported;
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name:'文稿历史', exact:true}).click();
  const history = page.getByRole('dialog', {name:'文稿历史'});
  await history.getByRole('button', {name:'恢复为新副本'}).click();
  await expect(history).toContainText('恢复副本已保存到资料库。');
  await history.getByRole('button', {name:'返回当前稿'}).click();
  const copy = (await readLibrary(page)).imported[2];
  expect(copy.filePath).toBeUndefined();
  await switchDocument(page, copy.name);
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name:'另存为', exact:true}).click();
  await expect.poll(async () => (await readLibrary(page)).imported[2].filePath).toBe('D:/elsewhere/copy.md');
  const request = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.find(item => item.operation === 'save-as'));
  expect(request).toMatchObject({readOnlyAssetSource:'D:/one.md',imagePaths:['figures/plot.png'],allowRootChange:true});
  expect(request?.path).toBeUndefined();
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const after = (await readLibrary(page)).imported;
  expect(after[0].content).toBe(before[0].content);
  expect(after[0].plainHistory).toEqual(before[0].plainHistory);
  expect(after[1].draft).toBe(before[1].draft);
  expect(after[2]).toMatchObject({content:copy.content,filePath:'D:/elsewhere/copy.md',assetRoot:'D:/elsewhere/'});
});

test('portable collision copy previews and saves relative images from the read-only source after restart',async({page})=>{
  await page.route('https://example.invalid/**',route=>route.abort());
  await openSaveRecoveryNative(page,'detached-copy');
  await page.goto('/__save_recovery_seed__');
  await page.evaluate(async base=>{
    const {ReaderStorage}=await import(/* @vite-ignore */ base+'/reader-storage.ts') as typeof import('../lib/reader-storage');
    const archive=await import(/* @vite-ignore */ base+'/library-backup.ts') as typeof import('../lib/library-backup');
    const store=new ReaderStorage(), current=await store.load();
    const original={...current.imported[0],content:'Archived\n\n![figure](figures/plot.png)',draft:undefined};
    const {snapshot}=await archive.readCompleteLibraryBackup(await archive.createCompleteLibraryBackup({imported:[original]},[],{portable:true}));
    const merged=archive.mergeLibraryBackup(current,snapshot,()=>crypto.randomUUID(),{portable:true});
    const id=merged.imported.at(-1)!.id;
    await store.save({...merged,activeId:id,tabSession:{left:{tabs:[{id}],current:0}}});store.close();
  },'/@fs/'+resolve('lib').replaceAll('\\','/'));
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const figure=page.locator('.reader-content img[alt="figure"], .markdown-body img[alt="figure"]').first();
  const src=new URL((await figure.getAttribute('src'))!);
  expect(src.host).toBe('moon-file.local');expect(win32.normalize(src.searchParams.get('path')!)).toBe('D:\\figures\\plot.png');
  await expect.poll(()=>figure.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(1);
  await documentMenu(page).click();await page.getByRole('menuitem',{name:'另存为',exact:true}).click();
  await expect.poll(async()=>(await readLibrary(page)).imported.at(-1)?.filePath).toBe('D:/elsewhere/copy.md');
  expect((await readLibrary(page)).imported[0].draft).toBe('# Human draft 中文');
  const call=await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.requests.find(r=>r.operation==='save-as'));
  expect(call).toMatchObject({readOnlyAssetSource:'D:/one.md',allowRootChange:true,imagePaths:['figures/plot.png']});
  expect(call?.path).toBeUndefined();
  // Restore the first preimage after the portable copy adopted a new writable root.
  // A copy must keep reading images beside the original, never beside the new file.
  await expect.poll(async () => (await readLibrary(page)).imported.at(-1)?.plainHistory?.entries.length).toBe(1);
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name:'文稿历史', exact:true}).click();
  const history = page.getByRole('dialog', { name: '文稿历史' });
  await history.getByRole('button', {name:'恢复为新副本'}).click();
  await expect(history).toContainText('恢复副本已保存到资料库。');
  await history.getByRole('button', {name:'返回当前稿'}).click();
  const after = (await readLibrary(page)).imported;
  const restored = after.at(-1)!;
  expect(restored.portableSource).toMatchObject({filePath:'D:/one.md', assetRoot:'D:/'});
  expect(restored.filePath).toBeUndefined();
  expect(after[0].draft).toBe('# Human draft 中文');
  expect(after.at(-2)?.filePath).toBe('D:/elsewhere/copy.md');
  await switchDocument(page, restored.name);
  await expect.poll(async () => win32.normalize(new URL((await figure.getAttribute('src'))!).searchParams.get('path')!)).toBe('D:\\figures\\plot.png');
  await expect.poll(() => figure.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
});

for (const [index,side] of (['left','right'] as const).entries()) test(`the ${side} source editor starts a fresh undo group after saving`,async({page})=>{
  await openSaveRecoveryNative(page,'normal',true);
  if (await compareSwitch(page).getAttribute('aria-checked')!=='true') await compareWith(page,'save-two');
    const pane=page.locator('.compare-pane[data-side="'+side+'"]');
    await focusPane(page,side);
    await documentMenu(page).click();
    await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
    const editor=pane.locator('.cm-content');
    await editor.click();await page.keyboard.press('Control+End');
    const before=(await readLibrary(page)).imported[index].draft!;
    const now=Date.now();
    // Hold only the two input transaction times inside CodeMirror's 500 ms group.
    // Actual IDB saves may take longer on a loaded CI runner.
    const typeAt=async(text:string,time:number)=>{
      await page.evaluate(time=>{Object.assign(window,{saveFixtureClock:Date.now});Date.now=()=>time;},time);
      try { await page.keyboard.type(text); } finally {
        await page.evaluate(()=>{Date.now=(window as unknown as {saveFixtureClock:typeof Date.now}).saveFixtureClock;});
      }
    };
    await typeAt('A',now);await page.keyboard.press('Control+s');
    await expect.poll(async()=>(await readLibrary(page)).imported[index].content).toBe(before+'A');
    await typeAt('B',now+190);await page.keyboard.press('Control+z');
    await expect.poll(async()=>{const doc=(await readLibrary(page)).imported[index];return doc.draft??doc.content;}).toBe(before+'A');
});

test('comparison history restores each active side to a separate copy and keeps the paired documents', async ({page}) => {
  await openSaveRecoveryNative(page,'normal',true);
  if (await compareSwitch(page).getAttribute('aria-checked')!=='true') await compareWith(page,'save-two');
  const original = (await readLibrary(page)).imported;
  for (const [index,side] of (['left','right'] as const).entries()) {
    await focusPane(page,side);
    const file = documentMenu(page);
    await file.click();
    await expect(page.locator('.malo-document-identity')).toContainText(original[index].name);
    await page.getByRole('menuitem',{name:'保存',exact:true}).click();
    await expect.poll(async () => (await readLibrary(page)).imported[index].plainHistory?.entries.length).toBe(1);
    if (side === 'right') await page.setViewportSize({width:480,height:360});
    await file.click();
    await page.getByRole('menuitem',{name:'文稿历史',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'文稿历史'});
    await expect(dialog).toContainText(original[index].name + ' · ' + (side === 'left' ? '左侧' : '右侧'));
    await dialog.getByRole('button',{name:'恢复为新副本',exact:true}).click();
    await expect(dialog).toContainText('恢复副本已保存到资料库。');
    await dialog.getByRole('button',{name:'返回当前稿',exact:true}).click();
    const snapshot = await readLibrary(page);
    expect(snapshot.comparison).toMatchObject({left:'save-one',right:'save-two',focus:side});
    expect(snapshot.imported[2 + index].content).toBe(original[index].content);
    expect(snapshot.imported[2 + index].filePath).toBeUndefined();
  }
});

async function recoverNonCommit(page: Page, operation: 'save' | 'save-as', mode: 'lost-denied' | 'lost-cancel') {
  await openSaveRecoveryNative(page, mode);
  if (operation === 'save-as') {
    await documentMenu(page).click();
    await page.getByRole('menuitem', { name: '另存为', exact: true }).click();
  } else {
    await page.locator('.document-save-status').click();
  }
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests
    .some(item => item.operation === 'save-ack'))).toBe(true);
  const [doc] = (await readLibrary(page)).imported;
  expect(doc).toMatchObject({ filePath: 'D:/one.md', fileVersion: 'v1', content: '# Original', draft: '# Human draft 中文' });
  expect(doc.plainHistory?.pending).toBeUndefined();
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
}

for (const operation of ['save-as', 'save'] as const) {
  test(`recovered ${operation} denial preserves the original choice of destination`, async ({ page }) => {
    await recoverNonCommit(page, operation, 'lost-denied');
    await expect(page.locator('.save-control')).toHaveAttribute('data-error-code', 'access-denied');
    await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
    const detail = page.locator('.save-error-detail');
    const saveAs = detail.getByRole('button', { name: '另存为', exact: true });
    const retry = detail.getByRole('button', { name: '重试保存', exact: true });
    await expect(saveAs).toBeEnabled();
    await expect(retry).toHaveCount(operation === 'save' ? 1 : 0);
    await (operation === 'save' ? retry : saveAs).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests
      .filter(item => ['save', 'save-as'].includes(item.operation)).map(item => item.operation))).toEqual([operation, operation]);
  });
}

test('recovered picker cancellation clears the failure and preserves the draft', async ({ page }) => {
  await recoverNonCommit(page, 'save-as', 'lost-cancel');
  await expect(page.getByText('已取消选址', { exact: true })).toBeVisible();
  await expect(page.locator('.save-control')).toHaveAttribute('data-status', 'write');
  await expect(page.getByRole('button', { name: '查看保存问题' })).toHaveCount(0);
});

test('production save queries the original lost receipt, persists content and resumes close without a second write', async ({ page }) => {
  await openSaveRecoveryNative(page, 'lost-reply');
  await page.locator('.document-save-status').click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-error-code', 'invalid-result');
  await page.setViewportSize({ width: 480, height: 360 });
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  const bounds = await page.locator('.save-error-detail > div').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(480);
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click({ timeout: 5000 });
  await expect(page.locator('.save-error-detail')).toHaveCount(0);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-one')).toMatchObject({ content: '# Human draft 中文', fileVersion: 'saved-1', draft: undefined });
  expect(await page.evaluate(() => { const state = (window as unknown as SaveUiWindow).saveRecoveryNative; return [state.writes, state.adoptions]; })).toEqual([1, 1]);
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  await page.getByRole('button', { name: '保留本机稿并关闭', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals)).toBe(1);
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-one')).toMatchObject({ content: '# Human draft 中文', fileVersion: 'saved-1' });
});

test('production continuation after a valid ticket and failed reconcile never repeats save or adoption', async ({ page }) => {
  await openSaveRecoveryNative(page, 'reconcile-failure');
  await page.locator('.document-save-status').click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-error-stage', 'reconcile');
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: /查询本次保存结果|检查文件变更/, exact: true }).last().click({ timeout: 5000 });
  await expect(page.locator('.save-error-detail')).toHaveCount(0);
  const doc = (await readLibrary(page)).imported.find(doc => doc.id === 'save-one')!;
  expect(doc).toMatchObject({ content: '# Human draft 中文', fileVersion: 'saved-1' });
  expect(doc.association?.transfer).toBeUndefined();
  expect(await page.evaluate(() => { const state = (window as unknown as SaveUiWindow).saveRecoveryNative; return [state.writes, state.adoptions]; })).toEqual([1, 1]);
});

test('production association failure resumes its confirmed adoption without replaying that decision', async ({ page }) => {
  await openSaveRecoveryNative(page, 'association-failure');
  await page.locator('.document-save-status').click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-error-stage', 'association');
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect(page.locator('.save-error-detail')).toHaveCount(0);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-one')).toMatchObject({ content: '# Human draft 中文', fileVersion: 'saved-1' });
  expect(await page.evaluate(() => { const state = (window as unknown as SaveUiWindow).saveRecoveryNative; return [state.writes, state.adoptions]; })).toEqual([1, 1]);
});

test('production unknown adoption keeps the draft and close guard, offering backup without another adoption', async ({ page }) => {
  await openSaveRecoveryNative(page, 'settle-unknown');
  await page.locator('.document-save-status').click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-error-stage', 'settle');
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await expect(page.getByRole('button', { name: '导出完整恢复备份', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '查询本次保存结果', exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  await expect(page.locator('.editor-error')).toBeVisible();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-one')).toMatchObject({ content: '# Original', draft: '# Human draft 中文' });
  expect(await page.evaluate(() => { const state = (window as unknown as SaveUiWindow).saveRecoveryNative; return [state.writes, state.adoptions, state.approvals]; })).toEqual([1, 1, 0]);
});

test('production terminal unknown requires durable PendingSave and retains target through backup, close and reload', async ({ page }, info) => {
  await openSaveRecoveryNative(page, 'terminal-unknown');
  await page.locator('.document-save-status').click();
  await page.evaluate(() => { (window as unknown as SaveUiWindow).saveRecoveryNative.failPendingBarrier = true; });
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect(page.locator('.editor-error')).toContainText('尚未完成恢复');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-one')?.pendingSave).toBeUndefined();
  await switchDocument(page, 'two.md');
  await page.locator('.document-save-status').click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-error-code', 'source-unconfirmed');
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  await switchDocument(page, 'one.md');
  await page.evaluate(() => { (window as unknown as SaveUiWindow).saveRecoveryNative.failPendingBarrier = false; });
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'save-one')?.pendingSave?.targetPath).toBe('D:/one.md');
  await switchDocument(page, 'two.md');
  await page.evaluate(() => { (window as unknown as SaveUiWindow).saveRecoveryNative.mode = 'normal'; });
  await page.locator('.document-save-status').click();
  await page.getByRole('button',{name:'重试保存',exact:true}).click();
  await expect(page.locator('.save-error-detail')).toHaveCount(0);
  await expect.poll(async()=> (await readLibrary(page)).imported.find(doc=>doc.id==='save-two')?.content).toBe('# Other draft');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-two')?.content).toBe('# Other draft');
  await switchDocument(page, 'one.md');
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await page.getByRole('button', { name: '导出完整恢复备份', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '创建备份', exact: true }).click();
  const download = await downloading, filename = info.outputPath('pending-recovery.json'); await download.saveAs(filename);
  const text = await readFile(filename, 'utf8'); expect(JSON.parse(text).version).toBe(5);
  const restored = await page.evaluate(async ({ text, base }) => {
    const backup = await import(/* @vite-ignore */ base + '/lib/library-backup.ts') as typeof import('../lib/library-backup');
    const { ReaderStorage } = await import(/* @vite-ignore */ base + '/lib/reader-storage.ts') as typeof import('../lib/reader-storage');
    const incoming = await backup.readCompleteLibraryBackup(text), storage = new ReaderStorage({ databaseName: 'malo-library-test-production-pending-copy' });
    await storage.load(); await storage.saveWithResources(incoming.snapshot, incoming.resources); storage.close();
    const reopened = new ReaderStorage({ databaseName: 'malo-library-test-production-pending-copy' }); const saved = await reopened.load(); reopened.close(); return saved;
  }, { text, base: '/@fs/' + resolve('.').replaceAll('\\', '/') });
  expect(restored.imported.find(doc => doc.id === 'save-one')).toMatchObject({ draft: '# Human draft 中文', pendingSave: { targetPath: 'D:/one.md' } });
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals)).toBe(1);
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('.document-save-status')).toHaveAttribute('aria-label', '查看保存问题');
  await page.locator('.document-save-status').click();
  await expect(page.getByRole('button', { name: '导出完整恢复备份', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

test('close waits for an active save and prompts for the remaining draft', async ({ page }) => {
  await openSaveRecoveryNative(page, 'normal');
  const pending = await deferNativeSave(page, 'save');
  await page.locator('.document-save-status').click();
  await pending.wait();
  await page.getByRole('button', { name: '关闭窗口', exact: true }).click();
  await expect(page.getByRole('button', { name: '保留草稿', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals)).toBe(0);
  await pending.release();

  const dialog = page.locator('.unsaved-dialog');
  await expect(dialog.getByRole('button', { name: '保存并关闭', exact: true })).toBeEnabled();
  await expect(dialog).toContainText('two.md');
  await expect(dialog).not.toContainText('one.md');
  const [first, second] = (await readLibrary(page)).imported;
  expect(first).toMatchObject({ content: '# Human draft 中文', fileVersion: 'saved-1' });
  expect(first.draft).toBeUndefined();
  expect(second.draft).toBe('# Other draft');
  expect(await page.evaluate(() => {
    const { writes, approvals } = (window as unknown as SaveUiWindow).saveRecoveryNative;
    return { writes, approvals };
  })).toEqual({ writes: 1, approvals: 0 });
  await dialog.getByRole('button', { name: '回到编辑', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test('a silent native save settles the matching terminal receipt once without a second write', async ({page}) => {
  await openSaveRecoveryNative(page, 'silent-success');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.save-control .document-save-status')).toHaveText('写入中');
  await expect.poll(async () => (await readLibrary(page)).imported[0].fileVersion, { timeout: 10000 }).toBe('saved-1');
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.some(r => r.operation === 'save-ack'))).toBe(true);
  const result = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative);
  expect(result.writes).toBe(1);
  expect(result.adoptions).toBe(1);
  expect(result.requests.some(request => request.operation === 'save-status')).toBe(true);
  expect((await readLibrary(page)).imported[0].content).toBe('# Human draft 中文');
});

test('an invisible selector can be cancelled from the reader without closing or writing', async ({page}) => {
  await openSaveRecoveryNative(page, 'pending-choice');
  await page.keyboard.press('Control+Shift+s');
  const cancel = page.getByRole('button', {name:'取消选择保存位置', exact:true});
  await expect(cancel).toBeEnabled({timeout:10000});
  await page.keyboard.press('Control+Shift+s');
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  await cancel.click();
  await expect(page.locator('.save-control')).toHaveAttribute('data-status','write');
  await expect(page.locator('.save-destination')).toContainText('已取消选址');
  const doc = (await readLibrary(page)).imported[0];
  expect(doc).toMatchObject({filePath:'D:/one.md', fileVersion:'v1', draft:'# Human draft 中文'});
  expect(doc.plainHistory?.pending).toBeUndefined();
  const state = await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative);
  expect([state.writes, state.adoptions, state.approvals]).toEqual([1,0,0]);
});

test('cancelling the second target check in the close dialog keeps only the unsaved draft pending', async ({page}) => {
  await openSaveRecoveryNative(page, 'pending-check');
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  const dialog = page.locator('.unsaved-dialog');
  await expect(dialog.locator('.close-save-progress')).toContainText('正在核对目标文件', {timeout:10000});
  await dialog.getByRole('button', {name:'取消选择保存位置', exact:true}).click();
  await expect(dialog.getByRole('button', {name:'继续保存并关闭', exact:true})).toBeEnabled();
  const [one,two] = (await readLibrary(page)).imported;
  expect(one.draft).toBeUndefined();
  expect(two.draft).toBe('# Other draft');
  expect(two.plainHistory?.pending).toBeUndefined();
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals)).toBe(0);
  await dialog.getByRole('button', {name:'取消', exact:true}).click();
  await expect(dialog).toHaveCount(0);
});

test('production multi-document close retries only the cancelled second file', async ({ page }) => {
  await openSaveRecoveryNative(page, 'close-cancel');
  await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.close());
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  await expect(page.locator('.close-save-progress')).toContainText('2/2 · two.md');
  await expect(page.getByRole('button', { name: '继续保存并关闭', exact: true })).toBeEnabled();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'save-two')?.draft).toBe('# Other draft');
  await page.getByRole('button', { name: '继续保存并关闭', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.requests.filter(request => request.channel === 'file' && request.operation === 'save').map(request => request.ownerId))).toEqual(['save-one', 'save-two', 'save-two']);
});

test('a failed close acknowledgement keeps discarded drafts recoverable and allows a different choice', async ({ page }) => {
  await openSaveRecoveryNative(page, 'normal');
  await page.evaluate(() => {
    const fixture = window as unknown as DeferredSaveWindow;
    const bridge = fixture.chrome.webview;
    const post = bridge.postMessage;
    bridge.postMessage = message => {
      if (message === 'close-approved') {
        bridge.postMessage = post;
        throw new Error('injected-close-transport-failure');
      }
      post.call(bridge, message);
    };
    fixture.saveRecoveryNative.close();
  });
  const dialog = page.locator('.unsaved-dialog');
  await dialog.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('窗口未能关闭');
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual(['# Human draft 中文', '# Other draft']);
  await dialog.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.approvals), { timeout: 2000 }).toBe(1);
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual(['# Human draft 中文', '# Other draft']);
});
