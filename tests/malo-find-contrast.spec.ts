import { test, expect } from '@playwright/test';
import { sample, start } from './support/malo-window';
import { documentMenu } from './support/malo';

function contrast(foreground:string, background:string) {
  const luminance = (color:string) => {
    const [r,g,b] = color.match(/\d+/g)!.map(channel=>{
      const s=Number(channel)/255;
      return s<=.04045 ? s/12.92 : ((s+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  };
  const a=luminance(foreground), b=luminance(background);
  return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}

for (const theme of ['dark','light']) {
  test('find results remain legible in '+theme+' prose, links and source',async({page},info)=>{
    const data=sample();
    data.imported[0].content='# 夜班\n\n[钟声](#夜班)从塔楼传来。\n\n第二次钟声。';
    await start(page,{...data,settings:{theme,followSystemTheme:false}},980,655);
    await expect(page.locator('main.reader-shell')).toHaveClass(new RegExp('theme-'+theme));
    const query=page.getByRole('textbox',{name:'搜索本文内容'});
    await expect(page.locator('#startup-shell')).toHaveCount(0);
    await expect(page.locator('article p a').first()).toBeVisible();
    await page.keyboard.press('Control+f');
    await query.fill('钟声');
    await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
    await expect.poll(()=>page.evaluate(()=>[...CSS.highlights.keys()].some(k=>k.endsWith('-current')))).toBe(true);
    const colors=await page.locator('article p a, article p:last-child').evaluateAll(nodes=>{
      const keys=[...CSS.highlights.keys()].filter(k=>k.startsWith('workspace-find-'));
      return nodes.flatMap(node=>keys.map(key=>{
        const style=getComputedStyle(node,'::highlight('+CSS.escape(key)+')');
        return [style.color,style.backgroundColor];
      }));
    });
    expect(colors.length).toBeGreaterThanOrEqual(4);
    await page.screenshot({path:info.outputPath('matches.png')});
    await query.press('Escape');
    await documentMenu(page).click();
    await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
    await page.locator('.cm-content').press('Control+f');
    await query.fill('钟声');
    const spans=page.locator('.cm-workspace-find');
    await expect(spans).toHaveCount(2);
    colors.push(...await spans.evaluateAll(nodes=>nodes.map(el=>[
      getComputedStyle(el.querySelector('*') ?? el).color,getComputedStyle(el).backgroundColor,
    ])));
    for(const [ink,base] of colors) {
      expect(base).toMatch(/^rgb\(/);
      expect.soft(contrast(ink,base),ink+' on '+base).toBeGreaterThanOrEqual(4.5);
    }
  });
}
