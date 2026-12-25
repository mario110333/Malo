import { expect, test } from '@playwright/test';
import { maloMenu } from './support/malo';
import { sample } from './support/malo-window';

type Cutout = {visible:boolean; x:number; y:number; width:number; height:number; scale:number; surface?:string};
type Host = Window & {frame:{commands:string[]; caption?:Cutout; sizing:(active:boolean)=>void}};
test.use({viewport:{width:1120,height:680},deviceScaleFactor:1.25});

test('22-01 · 125% 最大化再还原，原生剪裁不吃拖边或相邻操作，跨窄窗不打开侧栏', async ({page}) => {
  await page.addInitScript(data => {
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({...data,panels:{left:true,width:264},settings:{theme:'dark',followSystemTheme:false}}));
    const events = new Set<(event:MessageEvent)=>void>();
    let maximized=false;
    const frame: Host['frame'] = {
      commands:[],
      sizing:sizing=>events.forEach(cb=>cb({data:{type:'window-state',maximized,fullscreen:false,sizing,resizeBorder:6}} as MessageEvent)),
    };
    Object.assign(window,{frame,chrome:{webview:{
      addEventListener:(_:string,fn:(event:MessageEvent)=>void)=>events.add(fn),
      removeEventListener:(_:string,fn:(event:MessageEvent)=>void)=>events.delete(fn),
      postMessage:(message:string)=>{
        if (message.startsWith('caption-region:')) {frame.caption=JSON.parse(message.slice(15));return;}
        if (message.endsWith('-window') || message.startsWith('resize-window:')) frame.commands.push(message);
        if (message === 'maximize-window') maximized = !maximized;
        if (message === 'window-state' || message === 'maximize-window') queueMicrotask(()=>frame.sizing(false));
      },
    }}});
  },sample());
  await page.goto('/');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const max = page.getByRole('button',{name:'最大化窗口',exact:true});
  const restore = page.getByRole('button',{name:'还原窗口',exact:true});
  const grips = page.locator('.malo-resize-grips');
  const controls = page.locator('.window-controls');
  const library = page.locator('#document-library');
  const menu = maloMenu(page);
  const check = async (border:number) => {
    await expect.poll(() => controls.evaluate(el=>{
      const c=(window as unknown as Host).frame.caption;
      const b=el.querySelectorAll('button')[1].getBoundingClientRect();
      return c?.visible && c.scale===devicePixelRatio && c.x===b.x && c.y===b.y && c.width===b.width && c.height===b.height && !!c.surface;
    })).toBe(true);
    const bounds = await controls.evaluate(el=>{
      const c=(window as unknown as Host).frame.caption!;
      // SnapCaption.UpdateSnapCaption uses outward rounding in device pixels.
      const left=Math.floor(c.x*c.scale),top=Math.floor(c.y*c.scale);
      const width=Math.ceil((c.x+c.width)*c.scale)-left, height=Math.ceil((c.y+c.height)*c.scale)-top;
      const buttons=[...el.querySelectorAll('button')];
      const row=buttons[1].getBoundingClientRect();
      const hit=(x:number,y:number)=>document.elementFromPoint(x,y)?.closest('button');
      const gaps=[];
      for (const [idx,button] of buttons.entries()) {
        const r=button.getBoundingClientRect();
        for (const x of [r.left+1,r.x+r.width/2,r.right-1]) {
          if (hit(x,row.y+row.height/2)!==button) gaps.push([idx,x]);
        }
      }
      return {top,scale:c.scale,bytes:atob(c.surface!).length,pixels:width*height,gaps,
        rightGap:Math.round((innerWidth-buttons[2].getBoundingClientRect().right)*c.scale)};
    });
    expect(bounds.scale).toBe(1.25);
    expect(bounds.bytes).toBe(4*bounds.pixels);
    expect(bounds.gaps).toEqual([]);
    expect(bounds.rightGap).toBe(border);
    expect(bounds.top).toBe(border);
  };
  await expect(menu.locator('.malo-wordmark')).toBeVisible();
  await check(6);
  await max.click();
  await expect(restore).toBeVisible();
  await page.setViewportSize({width:1440,height:860});
  await expect(grips).toBeHidden();
  await check(0);
  await restore.click();
  await expect(max).toBeVisible();
  await page.setViewportSize({width:1120,height:680});
  await expect(grips).toBeVisible();
  await check(6);
  await menu.click();
  await expect(page.getByRole('menuitem',{name:'设置',exact:true})).toBeVisible();
  await expect(grips).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await page.locator('#library-trigger').click();
  await expect(library).toHaveAttribute('data-expanded','false');
  await expect(menu.locator('.malo-wordmark')).toBeHidden();
  await grips.locator('span').nth(1).click();
  await grips.locator('span').nth(4).click();
  await page.evaluate(()=>(window as unknown as Host).frame.sizing(true));
  await page.setViewportSize({width:920,height:680});
  await expect(library).toHaveAttribute('data-transient','true');
  await expect(library).toHaveAttribute('data-expanded','false');
  await page.setViewportSize({width:1120,height:680});
  await page.evaluate(()=>(window as unknown as Host).frame.sizing(false));
  await expect(library).toHaveAttribute('data-expanded','false');
  await check(6);
  expect(await page.evaluate(()=>(window as unknown as Host).frame.commands))
    .toEqual(['maximize-window','maximize-window','resize-window:12','resize-window:11']);
});
