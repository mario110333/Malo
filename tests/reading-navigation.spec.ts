import { expect, test } from '@playwright/test';
import {writeFile} from 'node:fs/promises';

test('grouped comparison search reaches a distant result and yields to a new user scroll', async ({ page }) => {
  const content = '# Navigation sample\n\n' + Array.from(
    { length: 1500 },
    (_, i) => (i === 905 ? '## Distant heading\n\n' : '') + `Paragraph ${i}. ` + 'Text for resize and reflow. 中文阅读位置。'.repeat(5),
  ).join('\n\n');
  await page.addInitScript((source) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      activeId: 'A',
      imported: ['A', 'B'].map(id => ({ id, name: `${id}.md`, content: source, origin: '本地导入', addedAt: 1 })),
    }));
  }, content);
  await page.goto('/');
  if (process.env.R2_REFERENCE_STYLE) await page.addStyleTag({ content: '.markdown-body.long-document > :is(h1,h2,h3,h4,h5,h6){content-visibility:visible;contain-intrinsic-size:none;margin-inline:0;padding-inline:0}' });
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const pane = page.locator('[data-side=left]');
  const view = pane.locator('.compare-scroll');
  await expect(view.locator('.reading-chunk').first()).toBeAttached();
  expect(await view.locator('.reading-chunk').first().evaluate(e => getComputedStyle(e).containIntrinsicSize)).toBe('auto 3000px');
  await page.keyboard.press('Control+f');
  const find = page.locator('.compact-find');
  const search = find.getByRole('textbox', { name: '搜索本文内容', exact: true });
  await search.fill('Paragraph 200.');
  await expect(find.locator('#workspace-find-count')).toHaveText('1/1');
  await find.getByRole('button', { name: '下一个结果', exact: true }).click();
  const target = view.locator('article p').filter({ hasText: /^Paragraph 200\./ });
  await expect.poll(() => target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const viewport = element.closest('.compare-scroll')!.getBoundingClientRect();
    return Math.max(viewport.top + 40 - box.top, box.bottom - viewport.bottom + 40);
  })).toBeLessThanOrEqual(0);
  // The current workspace search places the exact matched text at 35% of the
  // reading viewport; the legacy pane search centered the entire paragraph.
  const distanceFromReadingFocus = () => view.evaluate((element) => {
    const selected = CSS.highlights.get('workspace-find-A-current');
    const range = selected && [...selected][0];
    if (!(range instanceof Range) || range.toString() !== 'Paragraph 200.') return Infinity;
    const box = range.getBoundingClientRect();
    const viewport = element.getBoundingClientRect();
    return Math.abs(box.top - viewport.top - viewport.height * 0.35);
  });
  await expect.poll(distanceFromReadingFocus).toBeLessThan(4);
  const focusOffset = await distanceFromReadingFocus();
  console.log(`Exact search result reading-focus offset: ${focusOffset.toFixed(1)}px`);

  await search.fill('Paragraph 1200.');
  await expect(find.locator('#workspace-find-count')).toHaveText('1/1');
  await find.getByRole('button', { name: '下一个结果', exact: true }).evaluate(button => {
    (button as HTMLElement).click();
    const reader = document.querySelector<HTMLElement>('[data-side=left] .compare-scroll')!;
    reader.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    reader.scrollTop = 50;
  });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))));
  expect(await view.evaluate(element => element.scrollTop)).toBeCloseTo(50, 0);
  expect(await page.locator('[data-side=right] .compare-scroll').evaluate(element => element.scrollTop)).toBe(0);
  await find.getByRole('button', { name: '关闭查找', exact: true }).click();
  await pane.locator('#compare-progress-outline-left').click();
  const outline = page.locator('#compare-floating-left .toc-list');
  if (process.env.R2_PREPARE_PREVIOUS) await view.locator('article h2').evaluate(element => element.previousElementSibling?.lastElementChild?.getBoundingClientRect());
  if (process.env.R2_NAV_PROBE) await outline.getByRole('button', {name:'Distant heading',exact:true}).evaluate(button=>{
    button.addEventListener('click',()=>{
      const view=document.querySelector<HTMLElement>('[data-side=left] .compare-scroll')!,target=view.querySelector<HTMLElement>('h2')!;
      const probe:{frames:unknown[];writes:unknown[];events:unknown[]}=(window as unknown as {r2LargeProbe:unknown}).r2LargeProbe={frames:[],writes:[],events:[]};
      const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop')!;
      Object.defineProperty(view,'scrollTop',{get(){return descriptor.get!.call(this)},set(value){probe.writes.push({t:performance.now(),value,stack:new Error().stack});descriptor.set!.call(this,value)}});
      for(const name of ['wheel','pointerdown','keydown','touchstart','scroll'])document.addEventListener(name,e=>probe.events.push({t:performance.now(),name,target:(e.target as Element)?.className}),{capture:true});
      const observer=new ResizeObserver(entries=>probe.events.push({t:performance.now(),name:'article-resize',height:entries[0].contentRect.height}));observer.observe(view.querySelector('article')!);
      let remaining=24;const tick=()=>{const r=view.getBoundingClientRect(),h=target.getBoundingClientRect();probe.frames.push({t:performance.now(),top:view.scrollTop,height:view.scrollHeight,view:{top:r.top,height:r.height},target:{top:h.top,height:h.height},margin:getComputedStyle(target).scrollMarginTop,previous:target.previousElementSibling?.getBoundingClientRect().height});if(--remaining)requestAnimationFrame(tick);else observer.disconnect()};requestAnimationFrame(tick);
    },{once:true,capture:true});
  });
  await outline.getByRole('button', { name: 'Distant heading', exact: true }).click();
  if (process.env.R2_NAV_PROBE) {
    await page.evaluate(()=>new Promise(resolve=>{let n=26;const tick=()=>{if(--n)requestAnimationFrame(tick);else resolve(null)};requestAnimationFrame(tick)}));
    await writeFile(`output/2026-10-16-window-fluidity-r2/${process.env.R2_PROBE_OUTPUT||'navigation-large-group-probe.json'}`,JSON.stringify(await page.evaluate(()=>(window as unknown as {r2LargeProbe:unknown}).r2LargeProbe),null,2));
  }
  const heading = view.locator('article h2');
  await expect(heading).toBeInViewport();
  await expect.poll(() => heading.evaluate(async element => {
    const distance=()=>Math.abs(element.getBoundingClientRect().top-element.closest('.compare-scroll')!.getBoundingClientRect().top-38);
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    const first=distance();
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    return Math.max(first,distance());
  })).toBeLessThan(4);
  await expect(outline.locator('[aria-current=location]')).toHaveText('Distant heading');
});
