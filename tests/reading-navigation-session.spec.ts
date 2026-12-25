import {test,expect} from '@playwright/test';
const moduleUrl=`/@fs/${process.cwd().replaceAll('\\','/')}/lib/reading-navigation.ts`;

test.beforeEach(async({page})=>{
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
});

test('deferred navigation confirms late and height-neutral layout changes before success',async({page})=>{
  const result=await page.evaluate(async moduleUrl=>{
    const {settleReadingNavigation}=await import(moduleUrl);
    const NativeObserver=window.ResizeObserver;
    let liveObservers=0;
    window.ResizeObserver=class extends NativeObserver {
      active=false;
      observe(target:Element,options?:ResizeObserverOptions){if(!this.active){this.active=true;liveObservers++}super.observe(target,options)}
      disconnect(){if(this.active){this.active=false;liveObservers--}super.disconnect()}
    };
    const view=document.createElement('div');
    view.style.cssText='position:fixed;left:400px;top:200px;width:400px;height:280px;overflow:auto;overflow-anchor:none;z-index:9999';
    view.innerHTML='<article class="markdown-body long-document"><div id="nav-upper" style="height:300px"></div><h2>Session target</h2><div id="nav-lower" style="height:1000px"></div></article>';
    document.body.append(view);
    // Exercise navigation in an already painted view. The new long-document
    // fixture loads a different set of fonts from the initial empty shelf.
    view.getBoundingClientRect();
    await document.fonts.ready;
    await new Promise<number>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const article=view.firstElementChild!,upper=view.querySelector<HTMLElement>('#nav-upper')!,lower=view.querySelector<HTMLElement>('#nav-lower')!,target=view.querySelector('h2')!;
    const frames=(count:number)=>new Promise<void>(resolve=>{const tick=()=>{if(--count)requestAnimationFrame(tick);else resolve()};requestAnimationFrame(tick)});
    let stop:(()=>void)|undefined,calls=0,writes=0,finishCount=0,balancedBefore=0,balancedAfter=0;
    const started=performance.now();
    try{
      const completed=await new Promise<boolean>(resolve=>{
        stop=settleReadingNavigation(view,target,()=>{
          calls++;
          const delta=target.getBoundingClientRect().top-view.getBoundingClientRect().top-38;
          if(Math.abs(delta)>.5){writes++;view.scrollTop+=delta}
          if(calls===2)requestAnimationFrame(()=>{upper.style.height='420px'});
          if(calls===4)requestAnimationFrame(()=>{
            balancedBefore=article.getBoundingClientRect().height;
            upper.style.height='500px';lower.style.height='920px';
            balancedAfter=article.getBoundingClientRect().height;
          });
        },{onFinish:(completed:boolean)=>{finishCount++;resolve(completed)}});
      });
      const elapsed=performance.now()-started,finishedCalls=calls;
      const distance=()=>Math.abs(target.getBoundingClientRect().top-view.getBoundingClientRect().top-38);
      const first=distance();await frames(8);
      return {completed,elapsed,calls,writes,finishCount,balancedBefore,balancedAfter,first,last:distance(),noLateWork:calls===finishedCalls,liveObservers};
    }finally{stop?.();view.remove();window.ResizeObserver=NativeObserver}
  },moduleUrl);
  console.log(JSON.stringify({navigationSession:result}));
  expect(result.completed).toBe(true);
  expect(result.elapsed).toBeLessThan(250);
  expect(result.finishCount).toBe(1);
  expect(result.writes).toBeGreaterThanOrEqual(3);
  expect(result.balancedBefore).toBeGreaterThan(0);
  expect(result.balancedAfter).toBeCloseTo(result.balancedBefore,1);
  expect(Math.max(result.first,result.last)).toBeLessThan(4);
  expect(result.noLateWork).toBe(true);
  expect(result.liveObservers).toBe(0);
});

test('navigation owners survive reentry and release on input, invalidation, hidden page and deadline',async({page})=>{
  const result=await page.evaluate(async moduleUrl=>{
    const {settleReadingNavigation}=await import(moduleUrl);
    const NativeObserver=window.ResizeObserver;
    let liveObservers=0;
    window.ResizeObserver=class extends NativeObserver {
      active=false;
      observe(target:Element,options?:ResizeObserverOptions){if(!this.active){this.active=true;liveObservers++}super.observe(target,options)}
      disconnect(){if(this.active){this.active=false;liveObservers--}super.disconnect()}
    };
    const view=document.createElement('div');
    view.style.cssText='position:fixed;left:400px;top:200px;width:400px;height:280px;overflow:auto;overflow-anchor:none;z-index:9999';
    view.innerHTML='<article class="markdown-body long-document"><div id="nav-upper" style="height:300px"></div><h2>First</h2><div style="height:700px"></div><h3>Second</h3><div style="height:1000px"></div></article>';
    document.body.append(view);
    view.getBoundingClientRect();
    await document.fonts.ready;
    await new Promise<number>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const a=view.querySelector('h2')!,b=view.querySelector('h3')!,upper=view.querySelector<HTMLElement>('#nav-upper')!;
    const frames=(count=6)=>new Promise<void>(resolve=>{const tick=()=>{if(--count)requestAnimationFrame(tick);else resolve()};requestAnimationFrame(tick)});
    const stops:Array<()=>void>=[],outcomes:Record<string,unknown>={};
    const originalAdd=Reflect.get(document,'addEventListener') as typeof document.addEventListener;
    const originalRemove=Reflect.get(document,'removeEventListener') as typeof document.removeEventListener;
    const originalSet=window.setTimeout,originalClear=window.clearTimeout;
    const browserSet=originalSet.bind(window) as unknown as (handler:TimerHandler,delay?:number,...args:unknown[])=>number;
    const listeners=new Map<string,Set<EventListenerOrEventListenerObject>>(),timers=new Set<number>();
    let peakListeners=0,peakTimers=0;
    document.addEventListener=((type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|AddEventListenerOptions)=>{
      if(listener&&new Error().stack?.includes('/lib/reading-navigation.ts')){
        const set=listeners.get(type)??new Set();set.add(listener);listeners.set(type,set);
        peakListeners=Math.max(peakListeners,[...listeners.values()].reduce((n,set)=>n+set.size,0));
      }
      if(listener)originalAdd.call(document,type,listener,options);
    }) as typeof document.addEventListener;
    document.removeEventListener=((type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|EventListenerOptions)=>{
      if(listener){listeners.get(type)?.delete(listener);originalRemove.call(document,type,listener,options)}
    }) as typeof document.removeEventListener;
    window.setTimeout=((handler:TimerHandler,delay?:number,...args:unknown[])=>{
      if(typeof handler!=='function'||!new Error().stack?.includes('/lib/reading-navigation.ts'))return browserSet(handler,delay,...args);
      let id=0;id=browserSet(()=>{timers.delete(id);handler(...args)},delay);timers.add(id);peakTimers=Math.max(peakTimers,timers.size);return id;
    }) as typeof window.setTimeout;
    window.clearTimeout=((id?:number)=>{if(id!==undefined)timers.delete(id);originalClear.call(window,id)}) as typeof window.clearTimeout;
    let writes=0;
    const place=(target:Element)=>{const delta=target.getBoundingClientRect().top-view.getBoundingClientRect().top-40;if(Math.abs(delta)>.5){view.scrollTop+=delta;writes++}};
    try{
      let finishLatest!:(value:boolean)=>void,outerInitials=0;
      const latest=new Promise<boolean>(resolve=>{finishLatest=resolve});
      const first=settleReadingNavigation(view,a,()=>place(a),{onFinish:(ok:boolean)=>{
        outcomes.replaced=ok;
        if(!ok)stops.push(settleReadingNavigation(view,b,()=>place(b),{onFinish:finishLatest}));
      }});
      const superseded=settleReadingNavigation(view,a,()=>place(a),{initial:()=>{outerInitials++;place(a)},onFinish:(ok:boolean)=>{outcomes.superseded=ok}});
      stops.push(first,superseded);first();superseded();
      outcomes.latest=await latest;outcomes.outerInitials=outerInitials;
      outcomes.latestOffset=Math.abs(b.getBoundingClientRect().top-view.getBoundingClientRect().top-40);
      for(const phase of ['initial','place']){
        let finishInner!:(value:boolean)=>void,calls=0;
        const inner=new Promise<boolean>(resolve=>{finishInner=resolve});
        const startInner=()=>stops.push(settleReadingNavigation(view,b,()=>place(b),{onFinish:finishInner}));
        const stop=settleReadingNavigation(view,a,()=>{if(phase==='place'&&++calls===2)startInner();else place(a)},
          {initial:phase==='initial'?startInner:undefined,onFinish:(ok:boolean)=>{outcomes[`${phase}Outer`]=ok}});
        stops.push(stop);outcomes[`${phase}Inner`]=await inner;stop();
      }
      for(const name of ['wheel','pointerdown','keydown','touchstart','beforeinput','compositionstart']){
        let finished:unknown;
        const stop=settleReadingNavigation(view,a,()=>place(a),{onFinish:(ok:boolean)=>{finished=ok}});stops.push(stop);
        const event=name==='keydown'
          ?new KeyboardEvent(name,{key:'Process',isComposing:true,bubbles:true,cancelable:true})
          :name==='beforeinput'
          ?new InputEvent(name,{bubbles:true,cancelable:true,inputType:'insertCompositionText',isComposing:true,data:'字'})
          :name==='compositionstart'
            ?new CompositionEvent(name,{bubbles:true,cancelable:true})
            :new Event(name,{bubbles:true,cancelable:true});
        const unhandled=a.dispatchEvent(event),before=writes;
        // Check the event's own cancellation before explicit cleanup can mask it.
        const interrupted=finished===false;
        await frames();
        outcomes[name]={unhandled,interrupted,finished,noLateWrites:before===writes,observers:liveObservers};
        stop();
      }
      let correctedCalls=0;
      outcomes.afterCorrection=await new Promise<boolean>(resolve=>stops.push(settleReadingNavigation(view,a,()=>{
        place(a);if(++correctedCalls===2)queueMicrotask(()=>document.dispatchEvent(new Event('wheel')));
      },{onFinish:resolve})));
      const correctedWrites=writes;await frames();outcomes.noLateCorrection=correctedWrites===writes;
      let valid=true;
      const invalid=new Promise<boolean>(resolve=>stops.push(settleReadingNavigation(view,a,()=>place(a),{isValid:()=>valid,onFinish:resolve})));
      valid=false;outcomes.invalidRange=await invalid;
      const removed=new Promise<boolean>(resolve=>stops.push(settleReadingNavigation(view,a,()=>place(a),{onFinish:resolve})));
      const parent=a.parentElement!,next=a.nextSibling;a.remove();outcomes.removedTarget=await removed;parent.insertBefore(a,next);
      let hiddenResult:unknown;
      stops.push(settleReadingNavigation(view,a,()=>place(a),{onFinish:(ok:boolean)=>{hiddenResult=ok}}));
      const oldHidden=Object.getOwnPropertyDescriptor(document,'hidden');
      try{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))}
      finally{if(oldHidden)Object.defineProperty(document,'hidden',oldHidden);else Reflect.deleteProperty(document,'hidden')}
      outcomes.hidden=hiddenResult;
      const started=performance.now();let change=false;
      outcomes.deadline=await new Promise<boolean>(resolve=>stops.push(settleReadingNavigation(view,a,()=>{
        place(a);upper.style.height=change?'300px':'420px';change=!change;
      },{onFinish:resolve})));
      outcomes.deadlineMs=performance.now()-started;
      const deadlineWrites=writes;await frames();outcomes.noLateDeadline=deadlineWrites===writes;
      let errorFinished:unknown,errorMessage='';
      try{settleReadingNavigation(view,a,()=>{throw new Error('fixture failure')},{onFinish:(ok:boolean)=>{errorFinished=ok}})}catch(error){errorMessage=(error as Error).message}
      outcomes.throw={finished:errorFinished,message:errorMessage,observers:liveObservers};
      const ordinary=document.createElement('p');ordinary.textContent='Ordinary target';view.append(ordinary);let synchronous=false;
      const ordinaryStop=settleReadingNavigation(view,ordinary,()=>place(ordinary),{onFinish:(ok:boolean)=>{synchronous=ok}});stops.push(ordinaryStop);outcomes.synchronous=synchronous;
      let unmounted:unknown;
      const unmountStop=settleReadingNavigation(view,a,()=>place(a),{onFinish:(ok:boolean)=>{unmounted=ok}});stops.push(unmountStop);
      view.remove();unmountStop();outcomes.unmounted=unmounted;outcomes.liveObservers=liveObservers;
      outcomes.resources={listeners:[...listeners.values()].reduce((n,set)=>n+set.size,0),timers:timers.size,peakListeners,peakTimers};
      return outcomes;
    }finally{for(const stop of stops)stop();view.remove();window.ResizeObserver=NativeObserver;document.addEventListener=originalAdd;document.removeEventListener=originalRemove;window.setTimeout=originalSet;window.clearTimeout=originalClear}
  },moduleUrl);
  console.log(JSON.stringify({navigationOwnership:result}));
  expect(result.replaced).toBe(false);expect(result.superseded).toBe(false);expect(result.latest).toBe(true);expect(result.outerInitials).toBe(0);expect(result.latestOffset).toBeLessThan(4);
  for(const phase of ['initial','place']){expect(result[`${phase}Outer`]).toBe(false);expect(result[`${phase}Inner`]).toBe(true)}
  for(const name of ['wheel','pointerdown','keydown','touchstart','beforeinput','compositionstart'])
    expect(result[name],name).toEqual({unhandled:true,interrupted:true,finished:false,noLateWrites:true,observers:0});
  for(const name of ['afterCorrection','invalidRange','removedTarget','hidden','deadline','unmounted'])expect(result[name]).toBe(false);
  expect(result.noLateCorrection).toBe(true);expect(result.noLateDeadline).toBe(true);
  expect(result.deadlineMs).toBeGreaterThanOrEqual(240);expect(result.deadlineMs).toBeLessThan(1000);
  expect(result.throw).toEqual({finished:false,message:'fixture failure',observers:0});expect(result.liveObservers).toBe(0);
  expect(result.synchronous).toBe(true);
  expect(result.resources).toMatchObject({listeners:0,timers:0});
  expect((result.resources as {peakListeners:number}).peakListeners).toBeGreaterThanOrEqual(7);
  expect((result.resources as {peakTimers:number}).peakTimers).toBeGreaterThan(0);
});
