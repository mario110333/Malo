import { test, expect } from '@playwright/test';

test('07 B · native entrance overlaps a fast workspace and never repeats on a slow start or recovery', async ({page}) => {
  await page.route('**/main.tsx*', route => route.fulfill({ contentType:'text/javascript', body:'' }));
  await page.clock.install();
  await page.addInitScript(() => {
    const messages: string[] = [];
    Object.assign(window, {
      __messages: messages,
      __maloNativeStartup: { host:true, theme:'dark', nativeEntrance:true, get originMs(){return Date.now();}, progress:.42 },
      chrome: {webview: {postMessage: (message:string) => messages.push(message), addEventListener(){}, removeEventListener(){}}},
    });
    window.addEventListener('malo-startup-released', () => {
      if (!document.getElementById('root')!.inert) messages.push('usable');
    });
  });
  const probe = (action:'prepare'|'complete'|'release'|'read') => page.evaluate(action => {
    const w = window as unknown as {
      __messages:string[];
      __maloStartup:{stage:(stage:string)=>void;complete:()=>void;release:()=>void};
    };
    if (action === 'prepare') {
      w.__maloStartup.stage('library');
      w.__maloStartup.stage('document');
    } else if (action !== 'read') w.__maloStartup[action]();
    return {messages:w.__messages, covered:!!document.querySelector('#startup-shell[data-native-cover]'),
      exit:!!document.getElementById('startup-exit'), inert:document.getElementById('root')!.inert};
  }, action);
  const stages = ['startup-library','startup-document'];
  for (const mode of ['fast','slow','recover','reduce']) {
    await page.emulateMedia({reducedMotion:mode === 'reduce' ? 'reduce' : 'no-preference'});
    await page.goto('/');
    await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())));
    await page.clock.runFor(80);
    if (mode === 'reduce') {
      expect(await probe('complete')).toEqual({messages:['startup-shell-ready','startup-complete','usable'], covered:false, inert:false, exit:false});
      continue;
    }
    expect(await probe('prepare')).toEqual({messages:stages, covered:true, inert:true, exit:false});
    if (mode === 'recover') {
      await probe('release');
      await page.clock.fastForward(1200);
      expect(await probe('read')).toEqual({messages:[...stages,'startup-shell-ready'], covered:false, inert:false, exit:false});
      continue;
    }
    if (mode === 'fast') expect(await probe('complete')).toMatchObject({covered:true,inert:true,exit:false});
    await page.clock.fastForward(1030);
    if (mode === 'slow') {
      expect(await probe('read')).toEqual({messages:[...stages,'startup-shell-ready'], covered:false, inert:true, exit:false});
      await probe('complete');
    }
    expect(await probe('read')).toEqual({messages:[...stages,...(mode === 'slow' ? ['startup-shell-ready'] : []),'startup-complete','usable'],
      covered:false, inert:false, exit:true});
  }
});

test('native handoff waits for logo decoding, preserves progress, and ignores completion after release', async ({ page }) => {
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.addInitScript(() => {
    let resolveLogo!: () => void;
    const decoded = new Promise<void>(resolve => { resolveLogo = resolve; });
    HTMLImageElement.prototype.decode = () => decoded;
    Object.assign(window, {
      __releaseLogo: resolveLogo,
      __startupMessages: [],
      __maloNativeStartup: { host: true, theme: 'light', locale: 'zh-CN', pending: true, progress: .16 },
      chrome: { webview: { postMessage(message: string) {
        (window as unknown as { __startupMessages: string[] }).__startupMessages.push(message);
      }, addEventListener() {}, removeEventListener() {} } },
    });
  });
  for (const completeEarly of [false, true]) {
    await page.goto('/');
    const before = await page.evaluate((completeEarly) => {
      const state = window as unknown as {
        __maloStartup: { stage: (stage: string) => void; complete: () => void };
        __startupMessages: string[];
      };
      state.__maloStartup.stage('library');
      const scale = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.startup-fill')!).transform).a;
      if (completeEarly) state.__maloStartup.complete();
      return { scale, messages: state.__startupMessages };
    }, completeEarly);
    expect(before.scale).toBeCloseTo(.16, 2);
    expect(before.messages).not.toContain('startup-shell-ready');
    await page.evaluate(async () => {
      (window as unknown as { __releaseLogo: () => void }).__releaseLogo();
      for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
    });
    const messages = await page.evaluate(() => (window as unknown as { __startupMessages: string[] }).__startupMessages);
    if (completeEarly) {
      expect(messages).toEqual(['startup-complete']);
      await expect(page.locator('#startup-shell,#startup-exit')).toHaveCount(0);
    } else {
      expect(messages).toEqual(['startup-shell-ready']);
      await expect.poll(() => page.locator('.startup-fill').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a)).toBeCloseTo(.68, 2);
    }
  }
});

test('startup uses one continuous, interruptible fill and exits immediately; reduced motion stays static', async ({ page }, info) => {
  // Hold the real HTML shell before React takes ownership of startup.
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.addInitScript(() => Object.assign(window, {
    __maloNativeStartup: { host: true, theme: 'ink', locale: 'zh-CN', pending: true, progress: .16 },
    chrome: { webview: { postMessage() {}, addEventListener() {}, removeEventListener() {} } },
  }));
  await page.goto('/');
  const track = page.locator('.startup-track');
  await expect(track).toBeVisible();
  await expect(track.locator('span')).toHaveCount(1);
  await expect.poll(() => track.locator('span').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a)).toBeCloseTo(.42, 2);
  await expect.poll(() => track.locator('span').evaluate(element => element.getAnimations().filter(animation => animation.playState === 'running').length)).toBe(0);
  const frames = await page.evaluate(async () => {
    const fill = document.querySelector<HTMLElement>('.startup-fill')!;
    const shell = (window as unknown as { __maloStartup: { stage: (stage: string) => void; complete: () => void } }).__maloStartup;
    const scale = () => new DOMMatrixReadOnly(getComputedStyle(fill).transform).a;
    const samples = [{ time: performance.now(), scale: scale() }];
    shell.stage('library');
    for (let index = 0; index < 24; index++) {
      await new Promise(requestAnimationFrame);
      if (index === 5) shell.stage('document');
      samples.push({ time: performance.now(), scale: scale() });
    }
    return samples;
  });
  expect(frames[0].scale).toBeCloseTo(.42, 2);
  expect(frames.some(frame => frame.scale > .42 && frame.scale < .68)).toBe(true);
  expect(frames.some(frame => frame.scale > .68 && frame.scale < .9)).toBe(true);
  for (let index = 1; index < frames.length; index++) expect(frames[index].scale).toBeGreaterThanOrEqual(frames[index - 1].scale - .0001);
  await expect(page.locator('#startup-shell')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.startup-card')).toHaveCSS('background-color', 'rgb(28, 28, 29)');
  await page.screenshot({ path: info.outputPath('startup-dark.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 480, height: 600 });
  await page.reload();
  const fill = track.locator('span');
  expect(await fill.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
  expect(await page.locator('.startup-art').evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
  await page.evaluate(() => (window as unknown as { __maloStartup: { stage: (stage: string) => void } }).__maloStartup.stage('document'));
  expect(await fill.evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a)).toBeCloseTo(.9, 2);
  await page.screenshot({ path: info.outputPath('startup-narrow-reduced.png') });
  const gone = await page.evaluate(() => {
    (window as unknown as { __maloStartup: { complete: () => void } }).__maloStartup.complete();
    return !document.querySelector('#startup-shell,#startup-exit');
  });
  expect(gone).toBe(true);
});

for (const theme of ['light','dark']) {
  test(`07 B · ${theme} first frame keeps native elapsed time, paper and mascot`, async ({page},info) => {
    await page.route('**/main.tsx*',route=>route.fulfill({contentType:'text/javascript',body:''}));
    await page.addInitScript(theme=>Object.assign(window,{
      __maloNativeStartup:{host:true,theme,locale:'zh-CN',pending:true,originMs:Date.now()-2000},
      chrome:{webview:{postMessage(){},addEventListener(){},removeEventListener(){}}},
    }),theme);
    await page.setViewportSize({width:1440,height:925});
    await page.goto('/');
    const art=page.locator('.startup-art');
    await expect(page.locator('.startup-fold')).toHaveAttribute('src',new RegExp('fold-'+theme+'[.]png$'));
    await expect(page.locator('.startup-card')).toHaveCSS('background-color',theme==='dark'?'rgb(28, 28, 29)':'rgb(255, 255, 255)');
    const coords=await page.locator('#startup-shell').evaluate(async shell=>{
      const imgs=Array.from(shell.querySelectorAll('img'));
      await Promise.all(imgs.map(img=>img.decode()));
      const rect=(selector:string)=>shell.querySelector(selector)!.getBoundingClientRect();
      const logo=rect('.startup-logo'), track=rect('.startup-track'),fold=rect('.startup-fold');
      return {x:track.x,y:track.y,mark:logo.x+logo.width/2,top:logo.y+logo.height/2,
        width:fold.width,right:fold.right,bottom:fold.bottom};
    });
    expect(coords.x).toBeCloseTo(224,1);
    expect(coords.y).toBeCloseTo(516,1);
    expect(coords.mark).toBeCloseTo(357,1);
    expect(coords.top).toBeCloseTo(398,1);
    expect(coords.width).toBeCloseTo(480,1);
    expect([coords.right,coords.bottom]).toEqual([1440,925]);
    expect(await art.evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.playState==='running').length)).toBe(0);
    await page.screenshot({path:info.outputPath('07B-'+theme+'.png')});
    await page.setViewportSize({width:480,height:360});
    const track=await page.locator('.startup-track').boundingBox();
    const corner=await art.boundingBox();
    expect(track!.x+track!.width).toBeLessThan(corner!.x+corner!.width*.1);
    await page.screenshot({path:info.outputPath('07B-'+theme+'-compact.png')});
  });
}

test('07 B · fold closes from its current pose over an immediately usable workspace', async ({page}) => {
  await page.route('**/main.tsx*', route => route.fulfill({contentType:'text/javascript',body:''}));
  await page.addInitScript(() => Object.assign(window,{
    __maloNativeStartup:{host:true,theme:'dark',originMs:Date.now()-2000},
    chrome:{webview:{postMessage(message:string) {
      if (message === 'startup-shell-ready') document.documentElement.dataset.presented = 'true';
    }, addEventListener(){},removeEventListener(){}}},
  }));
  for (const fast of [false,true]) {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-presented','true');
    const frame = await page.evaluate(fast => {
      const startup = (window as unknown as {__maloStartup:{stage:(stage:string)=>void; complete:()=>void}}).__maloStartup;
      const root = document.getElementById('root')!;
      const input = document.createElement('input');
      input.style.cssText = 'position:fixed;bottom:0;right:0;width:100px;height:40px';
      root.append(input);
      const shell = document.getElementById('startup-shell')!;
      const art = shell.querySelector('.startup-art')!;
      const fold = art.querySelector('.startup-fold')!;
      const tuck = art.querySelector('.startup-tuck')!;
      startup.stage('document');
      if (fast) {
        // Seek a fresh entrance to a known midpoint independent of machine speed.
        shell.setAttribute('aria-busy','false');
        fold.getAnimations();
        shell.style.setProperty('--boot-offset','0ms');
        shell.setAttribute('aria-busy','true');
        fold.getAnimations()[0].currentTime = 500;
      }
      const width = () => fold.getBoundingClientRect().width;
      const initial = width();
      // Simulate an expensive first reader paint, longer than the entire exit.
      const request = window.requestAnimationFrame;
      let next: FrameRequestCallback;
      window.requestAnimationFrame = callback => { next = callback; return 1; };
      startup.complete();
      const first = width();
      const active = document.querySelector('#startup-exit .startup-art') === art;
      const clear = !root.inert && !document.querySelector('#startup-shell,.startup-logo,.startup-track,#startup-close');
      const hit = document.elementFromPoint(innerWidth-8,innerHeight-8) === input;
      input.focus();
      const turn = art.getAnimations()[0], hide = tuck.getAnimations()[0];
      const duration = turn.effect!.getTiming().duration;
      const start = performance.now() - 500;
      next!(start);
      next!(start+320);
      const afterStall = width();
      for (let n=1; n<=6; n++) next!(start+320+n*16);
      window.requestAnimationFrame = request;
      next!(start+432);
      const mid = width();
      const tucked = turn.currentTime === hide.currentTime && new DOMMatrixReadOnly(getComputedStyle(tuck).transform).f > 0;
      if (fast) {
        turn.pause();
        hide.pause();
        input.addEventListener('keydown', () => { input.dataset.dismissed = String(!art.isConnected); });
      }
      return {initial, first, afterStall, mid, duration, active, clear, hit, tucked, full:art.clientWidth};
    },fast);
    expect(frame).toMatchObject({active:true,clear:true,hit:true,tucked:true,duration:296});
    expect(frame.first).toBeCloseTo(frame.initial,1);
    expect(frame.afterStall).toBeGreaterThan(frame.initial*.9);
    if (fast) expect(frame.initial).toBeLessThan(frame.full);
    expect(frame.mid).toBeGreaterThan(0);
    expect(frame.mid).toBeLessThan(frame.first);
    if (fast) {
      await page.keyboard.type('M');
      await expect(page.locator('input')).toHaveValue('M');
      await expect(page.locator('input')).toHaveAttribute('data-dismissed','true');
    }
    await expect(page.locator('#startup-exit')).toHaveCount(0);
  }
});

test('startup holds pointer, keyboard and drops until the sheet is ready, then releases all three', async ({page}) => {
  await page.route('**/main.tsx*', route => route.fulfill({contentType:'text/javascript',body:''}));
  await page.clock.install();
  await page.addInitScript(() => {
    const messages:string[]=[];
    Object.assign(window,{__messages:messages,__maloNativeStartup:{host:true,theme:'light',pending:true,locale:'en'},
      chrome:{webview:{postMessage:(message:string)=>messages.push(message),addEventListener(){},removeEventListener(){}}}});
  });
  await page.goto('/');
  await page.evaluate(() => {
    const root=document.getElementById('root')!;
    root.innerHTML='<button style="position:fixed;inset:0">Under the sheet</button>';
    for(const type of ['click','keydown','drop']) {
      const target = type === 'click' ? root : window;
      target.addEventListener(type,()=>root.setAttribute('data-'+type,'received'));
    }
  });
  const root=page.locator('#root');
  const tryInput=async()=>{
    await page.mouse.click(560,240);
    await page.keyboard.press('Control+s');
    await page.evaluate(()=>window.dispatchEvent(new Event('drop',{cancelable:true})));
  };
  await tryInput();
  await expect(root).toHaveAttribute('inert','');
  for(const type of ['click','keydown','drop']) expect(await root.getAttribute('data-'+type)).toBeNull();
  await page.clock.fastForward(12001);
  await page.getByRole('button',{name:'Keep waiting'}).click();
  await expect(page.locator('#startup-stop')).toBeHidden();
  await page.clock.fastForward(12001);
  await page.getByRole('button',{name:'Stop and close'}).click();
  expect(await page.evaluate(()=>(window as unknown as {__messages:string[]}).__messages)).toContain('close-window');
  await page.evaluate(()=>(window as unknown as {__maloStartup:{complete:()=>void}}).__maloStartup.complete());
  await expect(page.locator('#startup-exit')).toHaveCount(0);
  await tryInput();
  for(const type of ['click','keydown','drop']) await expect(root).toHaveAttribute('data-'+type,'received');
});

test('a delayed startup layer cannot cover storage recovery before the logo has decoded',async ({page})=>{
  await page.route('**/main.tsx*',route=>route.fulfill({contentType:'text/javascript',body:''}));
  await page.addInitScript(()=>{
    HTMLImageElement.prototype.decode=()=>new Promise<void>(()=>{});
    const messages:string[]=[];
    Object.assign(window,{__messages:messages,__maloNativeStartup:{host:true,theme:'light',pending:true},
      chrome:{webview:{postMessage:(message:string)=>messages.push(message),addEventListener(){},removeEventListener(){}}}});
  });
  await page.goto('/');
  await page.evaluate(()=>(window as unknown as {__maloStartup:{release:()=>void}}).__maloStartup.release());
  expect(await page.evaluate(()=>(window as unknown as {__messages:string[]}).__messages)).toEqual(['startup-shell-ready']);
  await expect(page.locator('#startup-shell,#startup-exit')).toHaveCount(0);
  await expect(page.locator('#root')).not.toHaveAttribute('inert','');
});
