import { test, expect, type Page } from '@playwright/test';
import { compareWith, maloMenu } from './support/malo';
import { readLibrary } from './support/storage';

async function open(page: Page, native = false) {
  await page.addInitScript(({ native }) => {
    const content = '# Stable\n\n' + Array.from({length:100}, (_, i) => `Paragraph ${i}. ` + 'Readable text with wrapping. '.repeat(20)).join('\n\n');
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
      { id:'one', name:'one.md', content, origin:'本地导入', addedAt:1, ...(native ? {filePath:'D:\\one.md',fileVersion:'v1'} : {}) },
      { id:'two', name:'two.md', content:content.replace('# Stable','# Second'), origin:'本地导入', addedAt:2 },
    ], activeId:'one' }));
    if (native) {
      const listeners = new Set<(event: {data:unknown}) => void>();
      const state = { commands:[] as string[], authorized:false };
      Object.assign(window, { __native:state, chrome:{webview:{
        addEventListener: (_:string, f:(event:{data:unknown})=>void) => listeners.add(f),
        removeEventListener: (_:string, f:(event:{data:unknown})=>void) => listeners.delete(f),
        postMessage: (message:string) => {
          state.commands.push(message);
          if (!message.startsWith('file:')) return;
          const request = JSON.parse(message.slice(5));
          setTimeout(() => listeners.forEach(f=>f({data:{type:'file-result',requestId:request.requestId,ok:state.authorized,result:state.authorized?{filePath:request.path,exists:true,fileVersion:'v1'}:null,error:state.authorized?null:{code:'not-opened',message:'',recoveryPath:null}}})), 0);
        },
      }}});
    }
  }, {native});
  await page.goto('/');
  await expect(page.locator('article h1')).toContainText('Stable');
  await expect.poll(async () => (await readLibrary(page)).positions?.one?.scrollTop).toBe(0);
}

for (const comparison of [false,true]) test(`narrow and restore keeps reader geometry (${comparison})`, async ({page}, info) => {
  await open(page);
  if (comparison) await compareWith(page,'two');
  const view = page.locator(comparison ? '[data-side=left] .compare-scroll' : '.document-panels .reader-scroll').first();
  await view.locator('article p').nth(20).scrollIntoViewIfNeeded();
  await expect.poll(async () => (await readLibrary(page)).positions?.one?.percent ?? 0).toBeGreaterThan(0);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const beforeProgress = (await readLibrary(page)).positions?.one?.percent;
  expect(beforeProgress).toBeDefined();
  const beforeY = (await view.locator('article p').nth(20).boundingBox())!.y;
  const height = await view.evaluate(el=>el.scrollHeight);
  for (const width of [630,1440,540,1440]) {
    await page.setViewportSize({width,height:900});
    await expect.poll(()=>page.locator('.reading-stage').evaluate(el=>el.clientWidth)).toBeGreaterThan(300);
    await expect.poll(()=>view.evaluate(el=>Number.parseFloat((el as HTMLElement).style.getPropertyValue('--anchor-space')) || 0)).toBeLessThan(901);
    if (width === 630) {
      // Observe the delayed progress write at the changed width, not just the
      // previous saved state from before resizing.
      await expect.poll(async () => Math.abs(((await readLibrary(page)).positions?.one?.scrollTop ?? 0) - await view.evaluate(el=>el.scrollTop))).toBeLessThan(2);
    }
  }
  expect(await view.evaluate(el=>el.scrollHeight)).toBeLessThan(height*1.3);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  // The viewport is also 100px shorter: rounded pixel-based progress may vary
  // by one point, but the paragraph must remain at the same visible position.
  expect(Math.abs(((await readLibrary(page)).positions?.one?.percent ?? 0) - beforeProgress!)).toBeLessThanOrEqual(1);
  await expect.poll(async () => Math.abs((await view.locator('article p').nth(20).boundingBox())!.y - beforeY)).toBeLessThan(4);
  if (!comparison) {
    await page.setViewportSize({width:630,height:900});
    await expect.poll(async () => Math.abs(((await readLibrary(page)).positions?.one?.scrollTop ?? 0) - await view.evaluate(el=>el.scrollTop))).toBeLessThan(2);
    const narrowedTop = await view.evaluate(el=>el.scrollTop);
    await page.reload();
    await expect.poll(async () => Math.abs(await view.evaluate(el=>el.scrollTop) - narrowedTop)).toBeLessThan(4);
  }
  await view.locator('article h1').scrollIntoViewIfNeeded();
  await expect(view.locator('article h1')).toBeInViewport();
  await page.screenshot({path:info.outputPath(`window-stability-${comparison}.png`)});
});

test('title uses native caption regions and access errors can retry',async({page})=>{
  await open(page,true);
  const notice = page.locator('.external-file-notice');
  await expect(notice).toHaveAttribute('data-error-code','not-opened');
  await expect(notice).toContainText('当前内容和草稿仍保留');
  await expect(notice.getByRole('button',{name:'选择原文件'})).toBeVisible();
  expect(await page.locator('.malo-brand .malo-grab').evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('drag');
  expect(await page.locator('.malo-titlebar button').evaluateAll(elements=>elements.every(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')!=='drag'))).toBe(true);
  await maloMenu(page).dblclick();
  // The second down must never hit “新建文档” in an unpositioned popover.
  await expect(page.locator('.malo-tab')).toHaveCount(1);
  await expect(page.locator('.malo-tab[data-current=true]')).toHaveAttribute('data-document','one');
  const commands = await page.evaluate(()=>(window as unknown as {__native:{commands:string[]}}).__native.commands);
  expect(commands.filter(command=>command==='maximize-window')).toHaveLength(0);
  expect(commands).not.toContain('drag-window');
  if (await maloMenu(page).getAttribute('aria-expanded')==='true') await page.keyboard.press('Escape');
  await notice.getByRole('button',{name:'更多文件操作'}).click();
  const retry=page.getByRole('menuitem',{name:'重试',exact:true});
  // Restore the mock's permission on the explicit retry, never via the poll timer.
  await retry.evaluate(el=>el.addEventListener('click',()=>{
    (window as unknown as {__native:{authorized:boolean}}).__native.authorized=true;
  },{capture:true,once:true}));
  await retry.click();
  await expect(page.locator('.external-file-notice')).toHaveCount(0);
});
