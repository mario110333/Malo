import { expect, test } from '@playwright/test';
import { sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';

test.use({deviceScaleFactor:1.5});

test('23-04 · 收起临时资料库的 Esc 不同时退出全屏',async ({page}) => {
  await start(page,sample(),952,592);
  await page.evaluate(()=>{
    const view=(window as unknown as {chrome:{webview:{postMessage:(message:string)=>void}}}).chrome.webview;
    const send=view.postMessage.bind(view);
    view.postMessage=message=>{
      if (message.includes('fullscreen')) document.body.dataset.windowCommand = message;
      send(message);
    };
  });
  await page.keyboard.press('F11');
  const trigger = page.locator('#library-trigger');
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  expect(await page.locator('body').getAttribute('data-window-command')).toBe('toggle-fullscreen');
  await page.keyboard.press('Escape');
  expect(await page.locator('body').getAttribute('data-window-command')).toBe('exit-fullscreen');
});

test('23-04 · 临时资料库先收 Esc，后台查找保留查询和命中',async ({page}) => {
  await start(page,sample(),952,592);
  const trigger = page.locator('#library-trigger');
  const query = page.locator('#workspace-find-controls input').first();
  const count = page.locator('#workspace-find-count');
  await page.keyboard.press('Control+f');
  await query.fill('原句');
  await expect(count).toHaveText('1/64');
  await trigger.click();
  await expect(page.locator('.compact-find')).toHaveAttribute('inert','');
  const search = page.getByRole('textbox',{name:'搜索文档'});
  await search.focus();
  await page.keyboard.press('Control+f');
  await page.keyboard.press('F3');
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect.soft(await search.evaluate(el=>document.activeElement===el)).toBe(true);
  expect.soft(await count.textContent()).toBe('1/64');
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await expect(query).toHaveValue('原句');
  await expect(page.locator('.compact-find')).not.toHaveAttribute('inert','');
  await expect(count).toHaveText('1/64');
  await page.keyboard.press('F3');
  await expect(count).toHaveText('2/64');
  await page.keyboard.press('Escape');
  await expect(query).toBeHidden();
});

test('05-02 · 跨断点不能出现未打开的临时资料库，收起偏好不变', async ({page}) => {
  await start(page,{panels:{left:true,width:264},imported:[]},1035,592);
  const library = page.locator('#document-library');
  await expect(library).toHaveAttribute('data-expanded','true');
  await page.evaluate(() => {
    const library = document.getElementById('document-library')!;
    const layer = library.querySelector('.malo-library-layer')!;
    const tree = layer.querySelector('.malo-library-tree')!;
    const capture = () => {
      if (library.dataset.transient === 'true' && library.dataset.overlay !== 'true' &&
          (layer.getAnimations().length || tree.getClientRects().length)) {
        library.dataset.unexpectedDrawer = [innerWidth,getComputedStyle(layer).display,tree.clientWidth].join('/');
      }
    };
    new MutationObserver(capture).observe(library,{attributes:true,attributeFilter:['data-transient']});
  });
  for (const width of [1033,1034,1033,1035]) {
    await page.setViewportSize({width,height:592});
    await expect(library).toHaveAttribute('data-expanded',String(width>=1034));
    expect(await library.getAttribute('data-unexpected-drawer')).toBeNull();
  }
  const trigger = page.locator('#library-trigger');
  await trigger.click();
  await page.setViewportSize({width:952,height:592});
  await expect(library).toHaveAttribute('data-transient','true');
  await trigger.click();
  await page.getByRole('textbox',{name:'搜索文档'}).focus();
  await page.setViewportSize({width:1035,height:592});
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await expect(trigger).toBeFocused();
  expect(await library.getAttribute('data-unexpected-drawer')).toBeNull();
});

test('05-02 · 页签悬停跨窄窗断点后，旧计时不能改写手调宽度和收起偏好', async ({page}) => {
  const wide = { width: 1200, height: 670 };
  const state = sample();
  await start(page, {
    ...state, imported: state.imported.map(doc => ({...doc, folderId:'shelf'})),
    workspace:{folders:[{id:'shelf',name:'资料',parent:''}],roots:[],expanded:['library','shelf'],sort:'import'},
  }, wide.width, wide.height);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const library = page.locator('#document-library'), trigger = page.locator('#library-trigger');
  const handle = page.getByRole('separator', {name:'调整资料库宽度'});
  await handle.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow','272');
  await trigger.click();
  await expect.poll(async () => (await readLibrary(page)).panels).toMatchObject({left:false,width:272});
  const tab = page.locator('.malo-tab[data-current=true] .malo-tab-switch');
  const hover = async () => {
    const source = (await tab.boundingBox())!, target = (await trigger.boundingBox())!;
    await page.mouse.move(source.x + 30, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + 45, source.y + source.height / 2 + 10, {steps:4});
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {steps:6});
  };
  await trigger.evaluate(button => button.addEventListener('dragenter',event => {
    if (event.isTrusted && event instanceof DragEvent && event.dataTransfer?.types.includes('application/x-moonreader-library'))
      performance.mark('tab-over-library');
  }, {once:true}));
  try {
    await hover();
    await page.setViewportSize({...wide, width:952});
    await expect(library).toHaveAttribute('data-transient','true');
    const elapsed = await page.evaluate(() => performance.now() - performance.getEntriesByName('tab-over-library')[0]?.startTime);
    expect(elapsed).toBeLessThan(650);
    // The old wide-mode callback must not outlive the actual hover delay.
    await page.waitForTimeout(720);
    await expect(library).toHaveAttribute('data-overlay','false');
  } finally {
    await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  await page.setViewportSize(wide);
  await expect(library).toHaveAttribute('data-transient','false');
  await expect(library).toHaveAttribute('data-expanded','false');
  await expect(page.locator('.library-row.drop-target, .malo-drop-marker')).toHaveCount(0);
  const saved = await readLibrary(page);
  expect(saved.panels).toMatchObject({left:false,width:272});
  expect(saved.activeId).toBe('a');
  // The next uninterrupted hover still opens the library normally.
  try {
    await hover();
    await expect(library).toHaveAttribute('data-expanded','true');
  } finally {
    await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  await expect(handle).toHaveAttribute('aria-valuenow','272');
  await expect(page.locator('[data-row-key="shelf"]')).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('[data-row-key="d:a"]')).toHaveAttribute('aria-current','true');
});

test('05-02 · 宽窗库宽手柄与左侧系统拖边各自只处理自己的手势', async ({page}) => {
  await page.addInitScript(() => {
    const bridge = new EventTarget();
    const requests: string[] = [];
    Object.assign(window, { resizeRequests: requests, chrome: { webview: Object.assign(bridge, {
      postMessage(message:string) {
        if (message.startsWith('resize-window:')) requests.push(message);
        if (message === 'window-state') queueMicrotask(() => bridge.dispatchEvent(
          new MessageEvent('message', {data:{type:'window-state',resizeBorder:6}}),
        ));
      },
    }) } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({imported:[], panels:{left:true,width:264}}));
  });
  await page.goto('/');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const requests = () => page.evaluate(() => (window as Window & {resizeRequests?:string[]}).resizeRequests);
  const handle = page.getByRole('separator',{name:'调整资料库宽度'});
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+32,y,{steps:4});
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-valuenow','296');
  expect(await requests()).toEqual([]);
  await page.mouse.click(2,y);
  expect(await requests()).toEqual(['resize-window:10']);
  await expect(handle).toHaveAttribute('aria-valuenow','296');
});

test('05-02 · 缩放保留书签与批注搜索条件，放宽不抢正文焦点', async ({page}) => {
  await start(page,sample(),1040,592);
  await page.locator('#document-aux-annotations').click();
  const search = page.getByRole('textbox',{name:'搜索书签与批注'});
  await expect(search).toBeFocused();
  await search.fill('原句');
  await page.getByRole('combobox',{name:'文档范围'}).selectOption('all');
  await page.setViewportSize({width:1020,height:592});
  await expect(page.locator('#library-trigger')).toBeFocused();
  const paragraph = page.locator('.reader-scroll article p').first();
  await paragraph.evaluate(p=>{p.tabIndex = -1; p.focus();});
  await page.setViewportSize({width:1040,height:592});
  await expect(search).toHaveValue('原句');
  await expect(page.getByRole('combobox',{name:'文档范围'})).toHaveValue('all');
  await expect(paragraph).toBeFocused();
  await page.setViewportSize({width:1020,height:592});
  await page.locator('#document-aux-annotations').click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('原句');
});

test('05-02 · 离开资料库才清选，鼠标和键盘都不保留旧的多选', async ({page}) => {
  await start(page,sample(),1100,650);
  const row = page.locator('[data-row-key="d:b"]');
  const mark = async () => {
    await row.focus();
    await row.press('Control+a');
    await expect(page.locator('.library-row[aria-selected=true]')).toHaveCount(4);
  };
  await mark();
  await page.locator('.reader-scroll article p').first().click();
  await expect(page.locator('.library-row[aria-selected=true]')).toHaveCount(0);
  await mark();
  await page.locator('.malo-brand .action-menu>button').focus();
  await expect(page.locator('.library-row[aria-selected=true]')).toHaveCount(0);
});
