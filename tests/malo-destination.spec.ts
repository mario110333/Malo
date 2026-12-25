import { expect, test } from '@playwright/test';
import { group, start } from './support/malo-window';
import { liveTab } from './support/malo';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

const doc={id:'a',name:'旧站口述记录.md',origin:'本地导入',addedAt:1,
  filePath:'D:/记录/旧站口述记录.md',assetRoot:'D:/记录/',fileVersion:'v1',fileKind:'markdown',
  encoding:'utf-8',lineEnding:'lf',content:'# 站台的钟\n\n长长的钟声。',draft:'# 站台的钟\n\n悠长的钟声。'};
const state={activeId:doc.id,imported:[doc],tabSession:{left:group(doc.id)}};

for (const operation of ['save', 'save-as']) test('H010 · 其他键盘布局、组字与重复按键不提交，合法键只提交一次 '+operation, async ({page})=>{
  await start(page,state);
  await page.locator('article p').first().click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  const keys = await page.evaluate(()=>{
    const press = (init: KeyboardEventInit, handled=false)=>{
      const event = new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true,...init});
      if (handled) event.preventDefault();
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return {
      composing:press({isComposing:true}), handled:press({},true), repeat:press({repeat:true}),
      alt:press({altKey:true}), altShift:press({altKey:true,shiftKey:true}),
      altGraph:press({modifierAltGraph:true}), altMeta:press({ctrlKey:false,metaKey:true,altKey:true}),
    };
  });
  const submitted=()=>page.evaluate(()=>{
    const {requests,writes,submitted}=(window as unknown as SaveUiWindow).saveRecoveryNative;
    return {writes,submitted,operations:requests.filter(r=>r.operation==='save'||r.operation==='save-as').map(r=>r.operation)};
  });
  expect.soft(keys).toEqual({composing:false,handled:true,repeat:true,alt:false,altShift:false,altGraph:false,altMeta:false});
  // Opening a menu gives any wrongly queued file command a chance to reach the bridge.
  await page.getByRole('button',{name:'Malo',exact:true}).click();
  await expect(page.getByRole('menuitem',{name:'设置',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await submitted()).toMatchObject({writes:0,operations:[]});
  await expect(liveTab(page).locator('.malo-unsaved')).toBeVisible();
  await page.keyboard.press(operation==='save'?'Control+s':'Control+Shift+s');
  await expect.poll(submitted).toEqual({writes:1,submitted:doc.draft,operations:[operation]});
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(0);
});

test('13-02 · 本机留稿后延迟写回，继续输入，旧回执不清新稿，不转移输入焦点',async({page},info)=>{
  await start(page,state,1060,632);
  const slot=page.locator('.save-control');
  const notice=page.locator('.save-destination');
  const editor=page.locator('.ProseMirror');
  const dot=liveTab(page).locator('.malo-unsaved');
  await slot.hover();
  await expect(notice).toContainText('草稿已保留在本机');
  await expect(notice.locator('small')).toHaveAttribute('title',doc.filePath);
  await notice.getByRole('button',{name:'关闭提示'}).click();
  await expect(notice).toBeHidden();
  await page.locator('article p').first().click();
  await editor.press('Control+End');
  await page.evaluate(()=>{
    const bridge=(window as unknown as {chrome:{webview:{postMessage:(message:string)=>void}}}).chrome.webview;
    const post=bridge.postMessage.bind(bridge);
    bridge.postMessage=message=>{
      if(message.startsWith('file:') && JSON.parse(message.slice(5)).operation==='save'){
        document.documentElement.dataset.holding='true';
        window.addEventListener('test-submit',()=>{bridge.postMessage=post;post(message);},{once:true});
      } else post(message);
    };
  });
  await editor.press('Control+s');
  await expect(page.locator('html')).toHaveAttribute('data-holding','true');
  await expect(notice).toContainText('正在写入原文件');
  await expect(slot.getByRole('button')).toHaveCount(0);
  await editor.press('Home');
  await page.keyboard.insertText('更');
  await expect(editor).toContainText('更悠长');
  await page.evaluate(()=>window.dispatchEvent(new Event('test-submit')));
  await expect(notice).toContainText('刚输入的内容仍需保存');
  await expect(dot).toBeVisible();
  await expect(editor).toBeFocused();
  await page.screenshot({path:info.outputPath('13-02f-newer.png')});
  const sent=()=>page.evaluate(()=>{const {writes,submitted}=(window as unknown as SaveUiWindow).saveRecoveryNative;return {writes,submitted};});
  expect(await sent()).toEqual({writes:1,submitted:doc.draft});
  await expect.poll(async()=>(await readLibrary(page)).imported[0]?.draft).toContain('更悠长');
  await editor.press('Control+s');
  await expect(notice).toContainText('已写回原文件');
  await expect(dot).toHaveCount(0);
  expect(await sent()).toEqual({writes:2,submitted:doc.draft.replace('悠长','更悠长')});
  await expect(slot).toHaveCount(0);
  await page.reload();
  await expect(page.locator('article p').first()).toContainText('更悠长');
  await expect(dot).toHaveCount(0);
});

test('13-02j · 浏览器下载副本只确认请求，原文件和未保存状态保留',async({page})=>{
  await page.addInitScript(s=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(s)),state);
  await page.goto('/');
  const button=page.getByRole('button',{name:/下载 Markdown 副本/});
  await button.hover();
  await expect(page.locator('.save-destination')).toContainText('仅可下载副本');
  const pending=page.waitForEvent('download');
  await button.click();
  const copy=await pending;
  expect(copy.suggestedFilename()).toBe(doc.name);
  const {readFile}=await import('node:fs/promises');
  expect(await readFile(await copy.path(),'utf8')).toBe(doc.draft);
  await expect(page.locator('.save-destination')).toContainText('已请求下载副本');
  await expect(liveTab(page).locator('.malo-unsaved')).toBeVisible();
  expect((await readLibrary(page)).imported[0]).toMatchObject({content:doc.content,draft:doc.draft});
});
