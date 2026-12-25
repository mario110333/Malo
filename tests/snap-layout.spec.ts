import {test,expect} from '@playwright/test';
import {compareWith,maloMenu} from './support/malo';

type Region={visible:boolean;x:number;y:number;width:number;height:number;scale:number;surface?:string};
type Host=Window & {regions:Region[];messages:string[];releaseStartup:()=>void};
test.describe('22-01 · normal window at 150%', () => {
  test.use({viewport:{width:952,height:592},deviceScaleFactor:1.5});
  test('empty caption keeps drag, eight resize edges and all three buttons disjoint',async({page})=>{
    await page.addInitScript(()=>{
      localStorage.setItem('luna-md-reader-v1',JSON.stringify({settings:{theme:'dark',followSystemTheme:false},imported:[],activeId:'',tabSession:null}));
      const listeners=new Set<(e:MessageEvent)=>void>(),host=window as unknown as Host;
      host.messages=[];host.regions=[];
      host.releaseStartup=()=>listeners.forEach(f=>f({data:{type:'startup-native-ready'}} as MessageEvent));
      Object.assign(window,{__maloNativeStartup:{host:true,pending:true,theme:'dark',locale:'zh-CN'}});
      Object.assign(window,{chrome:{webview:{
        addEventListener:(_:string,f:(e:MessageEvent)=>void)=>listeners.add(f),
        removeEventListener:(_:string,f:(e:MessageEvent)=>void)=>listeners.delete(f),
        postMessage:(m:string)=>{
          if(m.startsWith('caption-region:'))host.regions.push(JSON.parse(m.slice(15)));
          else host.messages.push(m);
          if(m==='window-state')queueMicrotask(()=>listeners.forEach(f=>f({data:{type:'window-state',resizeBorder:6}} as MessageEvent)));
        }
      }}});
    });
    await page.goto('/');
    const currentRegion=()=>page.evaluate(()=>(window as unknown as Host).regions.at(-1)?.visible);
    await expect.poll(currentRegion).toBe(false);
    await expect(page.locator('.malo-resize-grips')).toBeHidden();
    await page.evaluate(()=>(window as unknown as Host).releaseStartup());
    await expect.poll(currentRegion).toBe(true);
    const blank=page.locator('.malo-blank');
    await expect(blank).toBeVisible();
    const buttons=page.locator('.window-controls button');
    const overlaps=()=>buttons.evaluateAll(items=>{
      const drag=[...document.querySelectorAll('.malo-titlebar .malo-grab')];
      const grips=[...document.querySelectorAll('.malo-resize-grips > span')].map(e=>e.getBoundingClientRect());
      return [...items,...drag].filter(item=>{
        const b=item.getBoundingClientRect();
        const other=item.matches('button') ? [...grips,...drag.map(e=>e.getBoundingClientRect())] : grips;
        return other.some(r=>Math.min(r.right,b.right)>Math.max(r.left,b.left) && Math.min(r.bottom,b.bottom)>Math.max(r.top,b.top));
      }).map(b=>b.getAttribute('aria-label') ?? b.getAttribute('class'));
    });
    expect(await overlaps()).toEqual([]);
    await expect(page.locator('main.reader-shell')).toHaveCSS('border-top-left-radius','0px');
    const grips=page.locator('.malo-resize-grips > span');
    await expect(grips).toHaveCount(8);
    await expect(grips.first()).toHaveCSS('width','4px');
    for(const grip of await grips.all()) await grip.click({timeout:2500});
    expect(await page.evaluate(()=>(window as unknown as Host).messages.filter(m=>m.startsWith('resize-window:'))))
      .toEqual([13,12,14,10,11,16,15,17].map(id=>'resize-window:'+id));
    for(const button of await buttons.all()) {
      await button.hover();
      await expect(button).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await button.click();
    }
    expect(await page.evaluate(()=>(window as unknown as Host).messages.filter(m=>m.endsWith('-window'))))
      .toEqual(['minimize-window','maximize-window','close-window']);
    await blank.getByRole('button',{name:'新建文档'}).click();
    await expect(page.locator('.malo-tab')).toHaveCount(1);
    expect(await overlaps()).toEqual([]);
    await page.keyboard.press('Control+w');
    await expect(blank).toBeVisible();
    expect(await overlaps()).toEqual([]);
  });
});

for(const theme of ['light','dark'])for(const comparison of [false,true])test('snap-sized reader and caption region '+theme+' '+comparison,async({page},info)=>{
  await page.addInitScript(theme=>{
    localStorage.setItem('luna-md-reader-v1',JSON.stringify({settings:{theme,followSystemTheme:false},
      imported:['A','B'].map(id=>({id,name:id+'.md',content:'# '+id+'\n\n'+('Readable paragraph for snapped reading.\n\n').repeat(40),origin:'本地导入',addedAt:1})),activeId:'A'}));
    const listeners=new Set<(e:MessageEvent)=>void>();
    let fullscreen=false;
    const host=window as unknown as Host;
    host.regions=[];host.messages=[];
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,f:(e:MessageEvent)=>void)=>listeners.add(f),
      removeEventListener:(_:string,f:(e:MessageEvent)=>void)=>listeners.delete(f),
      postMessage:(m:string)=>{
        if(m.startsWith('caption-region:'))host.regions.push(JSON.parse(m.slice(15)));
        else host.messages.push(m);
        if(m==='toggle-fullscreen')fullscreen=!fullscreen;
        if(m==='exit-fullscreen')fullscreen=false;
        if(['window-state','toggle-fullscreen','exit-fullscreen'].includes(m))queueMicrotask(()=>listeners.forEach(f=>
          f({data:{type:'window-state',maximized:false,fullscreen,resizeBorder:6}} as MessageEvent)));
      },
    }}});
  },theme);
  await page.goto('/');await expect(page.locator('article h1')).toHaveAccessibleName('A');
  const controls=page.locator('.window-controls');
  const title=page.locator('.malo-titlebar');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await expect(page.locator('.malo-resize-grips')).toBeVisible();
  await page.keyboard.press('F11');
  await expect(title).toHaveAttribute('data-fullscreen');
  await expect(page.locator('.malo-resize-grips')).toBeHidden();
  await expect(controls.getByRole('button',{name:'还原窗口'})).toBeVisible();
  if(comparison)await compareWith(page,'B');
  await maloMenu(page).click();
  await expect(page.getByRole('menuitem',{name:/退出全屏/})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(maloMenu(page)).toBeFocused();
  await expect(title).toHaveAttribute('data-fullscreen');
  await page.keyboard.press('Escape');
  await expect(title).not.toHaveAttribute('data-fullscreen');
  expect(await page.evaluate(()=>(window as unknown as Host).messages.filter(m=>m.includes('fullscreen'))))
    .toEqual(['toggle-fullscreen','exit-fullscreen']);
  const close=controls.getByRole('button',{name:'关闭窗口',exact:true});
  const max=controls.getByRole('button',{name:'最大化窗口',exact:true});
  for(const size of [{width:952,height:592},{width:640,height:480},{width:470,height:360}]){
    await page.setViewportSize(size);
    await expect(max).toBeInViewport();await expect(close).toBeInViewport();
    await expect.poll(()=>page.evaluate(()=>{
      const a=(window as unknown as Host).regions.at(-1);
      const b=document.querySelector('.window-controls button:nth-child(2)')!.getBoundingClientRect();
      return a?.visible&&(['x','y','width','height'] as const).every(k=>Math.abs(a[k]-b[k])<1);
    })).toBe(true);
    expect(await controls.locator('button').evaluateAll(items=>items.every(item=>{
      const r=item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
        [...document.querySelectorAll('.malo-tab[data-current=true]')].every(tab=>{
          const b=tab.getBoundingClientRect();
          return b.right<=r.x+1||b.top>=r.bottom-1;
        });
    }))).toBe(true);
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await expect.poll(()=>page.evaluate(()=>{
      const latest=(window as unknown as Host).regions.at(-1);
      if (!latest?.surface) return false;
      const {x,y,width,height,scale}=latest;
      const w=Math.ceil((x+width)*scale)-Math.floor(x*scale);
      const h=Math.ceil((y+height)*scale)-Math.floor(y*scale);
      const bytes=atob(latest.surface);
      if(bytes.length!==4*w*h)return false;
      const shades=new Set<number>();
      for(let i=0;i<bytes.length;i+=4)shades.add(bytes.charCodeAt(i));
      return shades.size>3;
    })).toBe(true);
    await page.screenshot({path:info.outputPath('snap-'+theme+'-'+comparison+'-'+size.width+'.png')});
  }
  await max.click();await close.click();
  expect(await page.evaluate(()=>(window as unknown as Host).messages.filter(m=>['maximize-window','close-window'].includes(m))))
    .toEqual(['maximize-window','close-window']);
});
