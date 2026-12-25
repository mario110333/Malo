import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { compareWith, documentMenu, focusPane, liveTab, pane, tabGroup } from './support/malo';
import { sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';

type Frame = {
  id:string; name:string; slide:string; alpha:string; time:number; duration:number;
  curve:string; destination:string; ink?:string;
};
declare global {
  interface Window {
    motionLog:Frame[];
    motionHold:string[];
    held:Animation[];
    motionHits:{target:string;active:{time:number;duration:number}[];text:string;offset:number}[];
  }
}

// Observe the real Web Animations API. Seeking is used only in the explicit
// frame checks. The other tests leave the production timeline untouched.
async function begin(page:Page, hold:string[] = [], paragraphs?:number) {
  await page.addInitScript(ids=>{
    window.motionLog = [];
    window.held = [];
    window.motionHold = ids;
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')!.value as Element['animate'];
    Element.prototype.animate = function(frames, timing) {
      const a = original.call(this,frames,timing);
      if (!a.id.startsWith('malo-')) return a;
      queueMicrotask(()=>{
        const effect = a.effect as KeyframeEffect;
        const [first,last] = effect.getKeyframes();
        const config = effect.getTiming();
        const ink = first['--malo-layer-ink'];
        window.motionLog.push({id:a.id,name:this.className.toString(),slide:String(first.translate),
          alpha:String(first.opacity),time:Number(a.startTime), duration:Number(config.duration),
          curve:config.easing ?? '', destination:String(last.translate),ink:ink===undefined?undefined:String(ink)});
        if (window.motionHold.includes(a.id)) {
          a.pause(); a.currentTime = 0; window.held.push(a);
        }
      });
      return a;
    };
  },hold);
  const data = sample();
  if(paragraphs)for(const doc of data.imported)doc.content=doc.content.split('\n\n').slice(0,paragraphs+1).join('\n\n');
  data.imported[1].content = data.imported[1].content.replace('第 0 段','## B 的第一章\n\n第 0 段');
  await start(page,data);
  await expect(page.locator('#startup-shell,#root[inert]')).toHaveCount(0);
  await expect(page.locator('article h1')).toContainText('文稿 a');
}

const chosen = (page:Page,id:string)=>tabGroup(page).locator('[data-document="'+id+'"] [role=tab]');
const log = (page:Page,id:string)=>page.evaluate(id=>window.motionLog.filter(e=>e.id===id),id);
const clear = (page:Page)=>page.evaluate(()=>{window.motionLog=[];window.held=[];});
const pageMotion=()=>document.getAnimations().filter(a=>a.id==='malo-page'||a.id==='malo-old-tab').length;

async function observeHandoffs(page:Page, paragraphs?:number) {
  // Capture what is under the pointer before the app interrupts the animation.
  await page.addInitScript(()=>{
    window.motionHits=[];
    document.addEventListener('pointerdown',event=>{
      if(!(event.target instanceof Element))return;
      const paragraph=event.target.closest('.reader-scroll article p');
      const target=paragraph?'text':event.target.closest('.reading-progress-track')?'progress':
        event.target.closest('.malo-tab')?.getAttribute('data-document');
      if(!target)return;
      const point=paragraph && document.caretPositionFromPoint(event.clientX,event.clientY);
      const active=document.getAnimations().filter(a=>a.id==='malo-page')
        .map(a=>({time:Number(a.currentTime),duration:Number(a.effect!.getTiming().duration),state:a.playState}));
      window.motionHits.push({target,active,text:paragraph?.textContent??'',offset:point?.offset??-1});
    },true);
  });
  await begin(page,[],paragraphs);
}

test('质06 · 原速换稿中反向和拖进度，原句与最后一次明确定位均不被旧动效改写',async({page},info)=>{
  await observeHandoffs(page);
  const paragraph=page.locator('article p').nth(22);
  await paragraph.evaluate(el=>el.scrollIntoView({block:'start'}));
  const offset=()=>paragraph.evaluate(el=>el.getBoundingClientRect().top-el.closest('.reader-scroll')!.getBoundingClientRect().top);
  const before=await offset();
  const [a,b]=await Promise.all(['a','b'].map(id=>chosen(page,id).evaluate(el=>{
    const box=el.getBoundingClientRect();return {x:box.left+box.width/3,y:box.top+box.height/2};
  })));
  // Raw clicks avoid Playwright waiting for a moving tab to become stable.
  await page.mouse.click(b.x,b.y);
  await page.mouse.click(a.x,a.y);
  await expect(page.locator('article h1')).toContainText('文稿 a');
  await expect.poll(()=>page.evaluate(pageMotion)).toBe(0);
  expect(Math.abs(await offset()-before)).toBeLessThanOrEqual(2);
  await page.mouse.click(b.x,b.y);
  const track=page.locator('.reading-progress-track:visible');
  const box=(await track.boundingBox())!;
  await page.mouse.move(box.x+box.width*.25,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.64,box.y+box.height/2,{steps:3});
  await page.mouse.up();
  await expect.poll(()=>page.evaluate(pageMotion)).toBe(0);
  await expect.poll(()=>track.evaluate(el=>Number((el as HTMLInputElement).value))).toBeGreaterThan(57);
  await expect(page.locator('article h1')).toContainText('文稿 b');
  const hits=await page.evaluate(()=>window.motionHits);
  await writeFile(info.outputPath('reverse-and-drag.json'),JSON.stringify({hits,entries:await log(page,'malo-page')},null,2));
  for(const target of ['a','progress'])expect(hits.find(hit=>hit.target===target)?.active.some(item=>item.time<item.duration)).toBe(true);
  await page.emulateMedia({reducedMotion:'reduce'});
  await clear(page);
  await page.mouse.click(a.x,a.y);
  await expect(page.locator('article h1')).toContainText('文稿 a');
  expect(Math.abs(await offset()-before)).toBeLessThanOrEqual(2);
  expect(await log(page,'malo-page')).toEqual([]);
});

test('质06 · 原速新栏未落定时点字，首字落在按下的字符旁，只写新栏',async({page},info)=>{
  await observeHandoffs(page,6);
  const left=pane(page,'left'),right=pane(page,'right');
  const cdp=await page.context().newCDPSession(page);
  await page.getByRole('switch',{name:'双文档对照',exact:true}).click();
  const b=await page.locator('.malo-compare-picker button[data-document=b]').boundingBox();
  await page.mouse.click(b!.x+b!.width/2,b!.y+b!.height/2);
  const {x,y}=await page.evaluate(()=>{
    const el=document.querySelector('.compare-pane[data-side=right] article p')!;
    const range=document.createRange();
    range.setStart(el.firstChild!,7);range.setEnd(el.firstChild!,8);
    const rect=range.getBoundingClientRect();
    return {x:rect.left+rect.width*.25,y:rect.top+rect.height/2};
  });
  // Like the single-pane handoff, enqueue the input before the editor can
  // acknowledge the click. Waiting for focus would miss an early lost key.
  await Promise.all([
    cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1}),
    cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1}),
    cdp.send('Input.insertText',{text:'首字'}),
  ]);
  await cdp.detach();
  const hit=await page.evaluate(()=>window.motionHits.find(item=>item.target==='text'));
  await writeFile(info.outputPath('first-click.json'),JSON.stringify({hit,entries:await log(page,'malo-page')},null,2));
  expect(hit?.active.some(a=>a.duration===210 && a.time<a.duration)).toBe(true);
  expect(hit!.offset).toBeGreaterThan(0);
  const expected=hit!.text.slice(0,hit!.offset)+'首字'+hit!.text.slice(hit!.offset);
  await expect(right.locator('.ProseMirror')).toBeFocused();
  await expect(right.locator('.ProseMirror p').first()).toHaveText(expected);
  await expect(left.locator('article p').first()).toHaveText('第 0 段，来自 a 的原句。');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(pageMotion)).toBe(0);
  await expect.poll(async()=> (await readLibrary(page)).imported.find(d=>d.id==='b')?.draft).toContain(expected);
  expect((await readLibrary(page)).imported.find(d=>d.id==='a')?.draft).toBeUndefined();
  await clear(page);
  await focusPane(page,'left');
  await focusPane(page,'right');
  expect(await log(page,'malo-page')).toEqual([]);
  await expect(right.locator('.ProseMirror p').first()).toHaveText(expected);
});
const sampleAt = (page:Page,ms:number)=>page.evaluate(time=>{
  for (const a of window.held) a.currentTime = time;
  const selectors = ['.malo-tab[data-current=true]', '.malo-tab[data-current=true] .malo-tab-switch>span',
    '.reading-stage article h1','.reading-stage article p','.reading-stage .chapter-rail','.reading-stage .malo-edges'];
  const values = selectors.map(css=>{
    const element = document.querySelector(css)!;
    const held = window.held.find(a=>(a.effect as KeyframeEffect).target?.contains(element));
    const target = (held!.effect as KeyframeEffect).target!;
    return {y:element.getBoundingClientRect().y,opacity:Number(getComputedStyle(target).opacity)};
  });
  const article = document.querySelector('.reading-stage article h1')!;
  const reader = article.closest('.reader-scroll')!;
  return {values,top:reader.scrollTop,line:article.getBoundingClientRect().top-reader.getBoundingClientRect().top};
},ms);

test('04 · 文件名、文题、正文、轨与底栏共享首帧和 176 ms 进度，读点没有 8 px 偏移',async({page})=>{
  await begin(page,['malo-page']);
  await chosen(page,'b').click();
  await expect(page.locator('article h1')).toContainText('文稿 b');
  await expect.poll(()=>log(page,'malo-page')).toHaveLength(2);
  const pair = await log(page,'malo-page');
  expect(pair[0].time).toBe(pair[1].time);
  for(const part of pair) {
    expect(part.duration).toBe(176);
    expect(part.curve).toContain('0.21, 0.55, 0.24, 1');
    expect(part.alpha).toBe('0.8');
  }
  await expect(page.locator('.chapter-rail')).toBeVisible();
  const end = await sampleAt(page,176);
  for(const [ms,delta,opacity] of [[0,8,.8],[44,2.90,.928],[88,.84,.979],[132,.16,.996],[176,0,1]]) {
    const sample = await sampleAt(page,ms);
    expect(Math.abs(sample.line-end.line)).toBeLessThan(.06);
    expect(sample.top).toBe(end.top);
    for(const [i,part] of sample.values.entries()) {
      expect(Math.abs(part.y-end.values[i].y-delta)).toBeLessThan(.06);
      expect(Math.abs(part.opacity-opacity)).toBeLessThan(.005);
    }
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect.poll(()=>page.evaluate(()=>document.getAnimations().filter(a=>a.id.startsWith('malo-')).length)).toBe(0);
  await clear(page);
  await chosen(page,'a').click();
  await expect(page.locator('article h1')).toContainText('文稿 a');
  expect(await log(page,'malo-page')).toHaveLength(0);
});

test('04 · 新侧从外缘出现，保留稿仅补横差，换焦点与交换不动正文',async({page})=>{
  await begin(page);
  await compareWith(page,'b');
  await expect.poll(async()=>(await log(page,'malo-page')).filter(e=>e.duration===210)).toHaveLength(2);
  const parts = await log(page,'malo-page');
  const retained = parts.filter(p=>p.duration===168);
  expect(retained).toHaveLength(1);
  expect(retained[0].alpha).toBe('1');
  expect(Math.abs(parseFloat(retained[0].slide))).toBeLessThanOrEqual(12);
  for(const part of parts.filter(e=>e.duration===210)) {
    expect(part.alpha).toBe('0.48');
    expect(part.slide).toMatch(/^16px/);
  }
  await clear(page);
  await focusPane(page,'right');
  await page.getByRole('button',{name:'交换文档',exact:true}).click();
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','b');
  await expect(pane(page,'left').locator('article h1')).toContainText('文稿 b');
  expect(await log(page,'malo-page')).toHaveLength(0);
});

test('04 · 指针开源码 160 ms，预览只出现一次，关闭即回源码，减少动态直达',async({page})=>{
  await begin(page);
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码'}).click();
  await expect.poll(()=>log(page,'malo-source')).toHaveLength(1);
  const [source] = await log(page,'malo-source');
  const [gutter] = await log(page,'malo-gutter');
  expect(source).toMatchObject({duration:160,alpha:'0.91'});
  expect(source.time).toBe(gutter.time);
  const preview = page.getByRole('button',{name:'源码预览',exact:true});
  await preview.click();
  await expect.poll(()=>log(page,'malo-preview')).toHaveLength(1);
  expect((await log(page,'malo-preview'))[0]).toMatchObject({duration:160,alpha:'0.72'});
  await page.getByRole('button',{name:'关闭预览',exact:true}).click();
  await expect(page.locator('.preview-object-head')).toHaveCount(0);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.getByRole('button',{name:'返回正文',exact:true}).click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  expect(await log(page,'malo-source')).toHaveLength(1);
});

test('04 · 菜单在当前帧反向，标题与命令同进，退出立即释放命中，键盘跳过',async({page})=>{
  await begin(page,['malo-layer','malo-surface','malo-ink']);
  const trigger=documentMenu(page);
  await trigger.click();
  await expect.poll(()=>log(page,'malo-layer')).toHaveLength(1);
  const box=page.locator('.malo-document-menu [popover]');
  const sample=await box.evaluate(el=>{
    const values=window.held.map(a=>{
      a.currentTime=30;
      return (a.effect as KeyframeEffect).getTiming().duration;
    });
    const prior = getComputedStyle(el);
    const offset=prior.translate,alpha=Number(prior.opacity);
    const ink=Number(getComputedStyle(el.firstElementChild!).opacity);
    window.motionHold=[];
    (el as HTMLElement).hidePopover();
    return {offset,alpha,ink,values};
  });
  expect(sample.alpha).toBe(1);
  expect(sample.ink).toBeCloseTo(.86,2);
  expect(sample.values).toEqual([120,120,120]);
  const [,exit] = await log(page,'malo-layer');
  expect(exit.duration).toBe(120);
  expect(exit.slide).toBe(sample.offset);
  await expect(box).toBeHidden();
  await clear(page);
  await trigger.press('ArrowDown');
  await expect(box).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(await log(page,'malo-layer')).toHaveLength(0);
});

test('04 · 方向键连续到新标签，移动仅邻项归位，原稿始终可输入',async({page})=>{
  await begin(page);
  await chosen(page,'a').press('ArrowRight');
  await expect(chosen(page,'b')).toBeFocused();
  await expect(page.locator('article h1')).toContainText('文稿 b');
  expect(await log(page,'malo-page')).toHaveLength(0);
  await clear(page);
  await page.keyboard.press('Shift+ArrowRight');
  await expect(tabGroup(page).getByRole('tab').last()).toContainText('b.md');
  expect(await log(page,'malo-page')).toHaveLength(0);
  for(const effect of await log(page,'malo-reorder')) {
    expect(effect.duration).toBe(145);
    expect(Math.abs(parseFloat(effect.slide))).toBeLessThanOrEqual(38);
  }
  expect((await log(page,'malo-reorder')).length).toBeGreaterThan(0);
  await page.locator('article p').first().click();
  await page.keyboard.type('document-b');
  await expect(page.locator('.ProseMirror')).toContainText('document-b');
});

test('质06 · 末行输入留在可视区域，缩窗不将光标边距传给每一段',async({page})=>{
  for (const split of [false,true]) {
    await start(page,sample(),952,592);
    if(split)await compareWith(page,'d');
    const scope=split?pane(page,'left'):page.locator('.reading-stage');
    await scope.locator('article:visible p').first().click();
    const editor=scope.locator('.ProseMirror:visible');
    await expect(editor).toBeFocused();
    await page.setViewportSize({width:520,height:360});
    await editor.press('Control+End');
    await page.keyboard.insertText('末行试写');
    await expect.poll(()=>editor.evaluate(el=>{
      const view=el.closest<HTMLElement>('.reader-scroll')!;
      const margin=(node:Element)=>parseFloat(getComputedStyle(node).getPropertyValue('--editor-caret-margin'));
      const range=window.getSelection()?.getRangeAt(0);
      if(!range)return false;
      const caret=range.getBoundingClientRect(),box=view.getBoundingClientRect();
      return margin(view)<72 && margin(el.lastElementChild!)===72 &&
        caret.height>0 && caret.top>=box.top && caret.bottom<=box.bottom;
    })).toBe(true);
    await editor.press('Control+z');
    await expect(editor).not.toContainText('末行试写');
  }
});

test('质06 · 阅读进度跟随当前视口，连续滚动不反复查找整篇', async({page})=>{
  await start(page,sample());
  const reader=page.locator('.reading-stage .reader-scroll:visible').first();
  await expect(reader.locator('article h1')).toBeVisible();
  await expect(page.locator('.reading-progress-track:visible')).toBeVisible();
  const counts=await reader.evaluate(async el=>{
    const root=el.closest<HTMLElement>('.reading-stage')!;
    const proto:{querySelectorAll(selector:string):NodeListOf<Element>}=Element.prototype;
    let scans=0;
    Object.defineProperty(root,'querySelectorAll',{configurable:true,value:(selector:string)=>{
      if(selector==='.reader-scroll') scans++;
      return proto.querySelectorAll.call(root,selector);
    }});
    const frame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    try {
      for (const top of [240,540,810,1050]) { el.scrollTop=top; await frame(); await frame(); }
      const track=root.querySelector<HTMLInputElement>('.reading-progress-track')!;
      return {scans,progress:Number(track.value),actual:100*el.scrollTop/(el.scrollHeight-el.clientHeight)};
    } finally { Reflect.deleteProperty(root,'querySelectorAll'); }
  });
  expect(counts.progress).toBeCloseTo(counts.actual,0);
  expect(counts.scans).toBeLessThanOrEqual(1);
  // Multiple key events can arrive before the next scroll frame.
  const track=page.locator('.reading-progress-track:visible');
  await track.focus();
  const expected=await track.evaluate((input:HTMLInputElement)=>{
    const start=Math.round(input.valueAsNumber);
    for(const key of ['ArrowRight','ArrowRight','ArrowLeft','ArrowRight','ArrowRight'])
      input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    return start+3;
  });
  await expect.poll(()=>track.evaluate((el:HTMLInputElement)=>Math.round(el.valueAsNumber))).toBe(expected);
});

test('05-02 · 临时资料库整层反向，立即交还输入，与常驻宽度分开', async({page}) => {
  await start(page,{...sample(),panels:{width:344,left:true}},780,592);
  const trigger=page.locator('#library-trigger');
  const layer=page.locator('.malo-library-layer');
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  const before=await page.locator('.reader-scroll').first().boundingBox();
  const samples=await layer.evaluate(async el=>{
    const toggle=async()=>{
      document.querySelector<HTMLButtonElement>('#library-trigger')!.click();
      await Promise.resolve();
      // Only seek this shell transition. The rows must remain the original nodes.
      const opacity=Number(getComputedStyle(el).opacity);
      const transition=el.getAnimations().find(a=>a instanceof CSSTransition && a.transitionProperty==='opacity');
      if(!transition) throw new Error('missing opacity change '+opacity+' '+el.getAttribute('inert'));
      const timing=transition.effect!.getTiming();
      transition.pause();
      transition.currentTime=Number(timing.duration)*.2;
      const value=Number(getComputedStyle(el).opacity);
      return {opacity,value,duration:Number(timing.duration),curve:timing.easing};
    };
    const tree=el.querySelector('[role=tree]');
    const enter=await toggle();
    const exit=await toggle();
    const inert=el.hasAttribute('inert') && !el.contains(document.elementFromPoint(185,174));
    const reopen=await toggle();
    el.getAnimations().forEach(a=>a.finish());
    return {enter,exit,reopen,inert,same:tree===el.querySelector('[role=tree]')};
  });
  expect(samples.enter.duration).toBe(180);
  expect(samples.exit.duration).toBeLessThanOrEqual(120);
  expect(samples.exit.opacity).toBeCloseTo(samples.enter.value,3);
  expect(samples.reopen.opacity).toBeCloseTo(samples.exit.value,3);
  expect(samples.inert && samples.same).toBe(true);
  await expect(page.getByRole('tree')).toBeVisible();
  await expect(page.locator('.ms-launch')).toHaveCount(1);
  await expect(page.locator('.malo-library-shelf')).toHaveCSS('width','304px');
  await expect(page.locator('.malo-paper')).toHaveAttribute('inert','');
  await expect(page.locator('.malo-brand .malo-wordmark')).toBeVisible();
  expect(await page.evaluate(()=>document.elementFromPoint(185,28)?.closest('.malo-library-layer')!==null)).toBe(true);
  await expect(page.locator('.malo-library-shield')).toHaveCSS('background-color','rgba(25, 44, 43, 0.094)');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(layer).toBeHidden();
  expect(await page.locator('.reader-scroll').first().boundingBox()).toEqual(before);
  const paragraph=page.locator('article p').first();
  const selection=()=>paragraph.evaluate(el=>{
    const s=getSelection()!;
    return {text:s.toString(),anchor:s.anchorOffset,focus:s.focusOffset,matching:s.focusNode===el.firstChild};
  });
  await paragraph.evaluate(el=>getSelection()!.setBaseAndExtent(el.firstChild!,9,el.firstChild!,2));
  const selected=await selection();
  expect(selected.text).toBeTruthy();
  await trigger.click();
  await page.getByRole('textbox',{name:'搜索文档'}).focus();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(await selection()).toEqual(selected);
  await page.emulateMedia({reducedMotion:'reduce'});
  await trigger.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(layer).toBeVisible();
  expect(await layer.evaluate(el=>el.getAnimations().length)).toBe(0);
  await page.locator('.malo-library-shield').click({position:{x:580,y:289}});
  await expect(trigger).toBeFocused();
  await page.setViewportSize({width:1200,height:760});
  await expect(trigger).toHaveAttribute('aria-expanded','true');
  await expect(layer).toHaveCSS('display','contents');
  await expect(page.locator('#document-library')).toHaveCSS('width','344px');
});
