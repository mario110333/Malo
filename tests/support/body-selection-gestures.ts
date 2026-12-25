import { expect, type Locator, type Page } from '@playwright/test';

export const gestureMarkdown = '# 选字样本\n\nAlpha dragstart nearby plainword.\n\nBeta dragend another sentence.\n\n## Midheading\n\nGamma afterheading final sentence.\n\nDelta before `literal` done.\n';
export const gestures = ['drag', 'cross-paragraph', 'reverse-again', 'cross-heading', 'double-click', 'keyboard', 'inline-code', 'immediate-after-caret'] as const;
export type Gesture = typeof gestures[number];

async function points(root: Locator, word: string) {
  const text = root.locator('p').filter({hasText:word}).first();
  return text.evaluate((p, value) => {
    const walk=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
    for(let n=walk.nextNode();n;n=walk.nextNode()) {
      const index=n.textContent!.indexOf(value);
      if(index<0)continue;
      const r=document.createRange();r.setStart(n,index);r.setEnd(n,index+value.length);
      const b=r.getBoundingClientRect();
      return {start:b.left+1,end:b.right-1,y:b.top+b.height/2};
    }
    throw new Error('Unknown fixture text');
  },word);
}
async function drag(page:Page, from:{x:number;y:number}, to:{x:number;y:number}) {
  await page.mouse.move(from.x,from.y);await page.mouse.down();
  await page.mouse.move(to.x,to.y,{steps:9});await page.mouse.up();
}
export async function bodySelectionGesture(page:Page, root:Locator, gesture:Gesture){
  const a=await points(root,'dragstart'),b=await points(root,'dragend');
  let wanted='dragstart';
  if(gesture==='double-click') {
    await page.mouse.dblclick((a.start+a.end)/2,a.y); 
  }else if(gesture==='cross-paragraph'||gesture==='cross-heading'){
    const end=gesture==='cross-paragraph'?b:await points(root,'afterheading');
    wanted=gesture==='cross-paragraph'?'dragend':'afterheading';
    await drag(page,{x:a.start,y:a.y},{x:end.end,y:end.y});
  }else if(gesture==='inline-code'){
    const start=await points(root,'before'),end=await points(root,'done');
    wanted='literal';await drag(page,{x:start.start,y:start.y},{x:end.end,y:end.y});
  }else if(gesture==='reverse-again'){
    await drag(page,{x:b.start,y:b.y},{x:b.end,y:b.y});
    await drag(page,{x:a.end,y:a.y},{x:a.start,y:a.y});
  }else if(gesture==='keyboard'){
    await drag(page,{x:a.start,y:a.y},{x:a.end,y:a.y});
    await page.keyboard.press('Shift+ArrowRight');
  }else{
    if(gesture==='immediate-after-caret')await page.mouse.click(b.start,b.y);
    await drag(page,{x:a.start,y:a.y},{x:a.end,y:a.y});
  }
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return {wanted, ...await page.evaluate(()=>{
    const sel=getSelection(),popup=[...document.querySelectorAll<HTMLElement>('.selection-bubble')].find(el=>el.matches(':popover-open')&&getComputedStyle(el).visibility==='visible');
    return {quote:sel?.toString()??'',visible:!!popup,tools:popup?[...popup.querySelectorAll('button')].map(el=>el.getAttribute('aria-label')??el.textContent):[],editor:!!document.querySelector('.ProseMirror'),focus:document.activeElement?.className};
  })};
}
export async function verifyBodySelection(page:Page,root:Locator,gesture:Gesture) {
  const result=await bodySelectionGesture(page,root,gesture);
  expect(result.quote,JSON.stringify(result)).toContain(result.wanted);
  expect(result.visible,JSON.stringify(result)).toBe(true);
}
