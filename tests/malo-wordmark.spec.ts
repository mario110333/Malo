import {test,expect} from '@playwright/test';
import {start,sample} from './support/malo-window';
import {maloMenu,compareWith} from './support/malo';
import {chooseTheme} from './support/actions';

test('01／04 · H 字标与原图形共用按钮，双栏、明暗、紧凑及还焦',async({page},info)=>{
  await start(page,{...sample(),settings:{theme:'light',followSystemTheme:false}});
  const menu=maloMenu(page);
  const graphic=menu.locator('.malo-wordmark');
  const check=async(width:number,dark=false)=>{
    const geometry=await graphic.evaluate(svg=>{
      const rect=svg.getBoundingClientRect();
      // Rotating a bounding box overestimates the ink bounds of the slanted o.
      const inside=[...svg.querySelectorAll('path')].every(glyph=>{
        const matrix=glyph.getScreenCTM()!;
        const length=glyph.getTotalLength();
        for(let s=0;s<length;s++){
          const {x,y}=glyph.getPointAtLength(s).matrixTransform(matrix);
          if(x<rect.left-.2||x>rect.right+.2||y<rect.top-.2||y>rect.bottom+.2)return false;
        }
        return true;
      });
      return {w:rect.width,h:rect.height,inside,
        rule:getComputedStyle(svg).fillRule,colors:[...svg.querySelectorAll('path')].map(node=>getComputedStyle(node).fill),
        clipped:svg.parentElement!.clientWidth+1<rect.width};
    });
    expect(geometry.w).toBeCloseTo(width,1);
    expect(geometry.h).toBeCloseTo(width*136/310,1);
    expect(geometry.inside).toBe(true);expect(geometry.clipped).toBe(false);
    const fg=dark?'rgb(242, 240, 235)':'rgb(23, 31, 31)';
    expect(geometry.colors).toEqual([fg,fg,dark?'rgb(145, 201, 192)':'rgb(61, 121, 117)',fg]);
    expect(geometry.rule).toBe('evenodd');
    expect(await menu.locator('img').count()).toBe(1);
    await menu.screenshot({path:info.outputPath('H-'+width+(dark?'-D':'-L')+'.png')});
  };
  const close=async()=>{
    await expect(page.getByRole('menuitem',{name:'设置',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded','false');
  };
  await check(48.6);
  await menu.locator('.action-menu-label').click();
  await close();
  await compareWith(page,'d');
  await menu.focus();await menu.press('ArrowDown');await close();
  await chooseTheme(page,'暗色');
  await check(48.6,true);
  await page.locator('#library-trigger').click();
  await expect(graphic).toBeHidden();
  await menu.click();await close();
  await page.locator('#library-trigger').click();
  await expect(graphic).toBeVisible();
  await page.setViewportSize({width:1060,height:745});
  await expect(graphic).toBeVisible();
  await check(42.91,true);
});
