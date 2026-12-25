import { expect, test, type Page } from '@playwright/test';
import { start, sample } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

const folders = (n:number) => ({
  folders:Array.from({length:n},(_,i)=>({id:'f'+i,name:'目录 '+i,parent:''})),
  expanded:['library','f0','f1'], roots:[], excludedPaths:[], sort:'import',
});
const row = (page:Page,key:string)=>page.locator('[data-row-key="'+key+'"]');
const file = (page:Page)=>page.evaluateHandle(()=>{
  const data=new DataTransfer();
  data.items.add(new File(['# 导入稿\n\n正文。'],'导入稿.md',{type:'text/markdown'}));
  return data;
});

test('05-01 · 空窗拖入、定向导入和关闭末稿均不把文件夹当成当前文稿',async({page})=>{
  await start(page,{activeId:'',imported:[],workspace:folders(3)});
  const target=row(page,'f1');
  const active=page.locator('.library-row.active');
  await expect(page.locator('.folder-row')).toHaveCount(3);
  expect.soft(await active.count()).toBe(0);
  const dataTransfer=await file(page);
  await target.dispatchEvent('dragenter',{dataTransfer});
  await expect(target).toHaveClass(/drop-target/);
  expect.soft(await active.count()).toBe(0);
  await target.dispatchEvent('drop',{dataTransfer});
  await dataTransfer.dispose();
  await expect(page.locator('.malo-tab')).toHaveCount(1);
  await expect(active).toHaveCount(1);
  await expect(active).toHaveAttribute('aria-current','true');
  await expect(active).toContainText('导入稿.md');
  await expect(page.locator('.library-row:is(.selected,.drop-target)')).toHaveCount(0);
  await expect.poll(async()=>(await readLibrary(page)).imported[0]?.folderId).toBe('f1');
  await page.locator('.malo-tab-close').click();
  await expect(page.locator('.malo-blank')).toBeVisible();
  await expect(active).toHaveCount(0);
  await row(page,'f0').press('Space');
  await expect(row(page,'f0')).toHaveAttribute('aria-selected','true');
  await expect(page.locator('.folder-row[aria-current]')).toHaveCount(0);
  await expect(active).toHaveCount(0);
});

test('05-01 · 移过相邻目录后旧行离开不清除新目标，文件行和取消不保留旧轮廓',async({page})=>{
  await start(page,{...sample(),workspace:folders(3)});
  const a=row(page,'f0'), b=row(page,'f1'), doc=row(page,'d:a');
  const dataTransfer=await file(page);
  await a.dispatchEvent('dragenter',{dataTransfer});
  await expect(a).toHaveClass(/drop-target/);
  await b.dispatchEvent('dragenter',{dataTransfer});
  await a.dispatchEvent('dragleave',{dataTransfer,relatedTarget:await b.elementHandle(),clientX:54,clientY:210});
  expect.soft(await b.evaluate(el=>el.classList.contains('drop-target'))).toBe(true);
  await a.dispatchEvent('dragenter',{dataTransfer});
  await doc.dispatchEvent('dragenter',{dataTransfer});
  expect.soft(await page.locator('.library-row.drop-target').count()).toBe(0);
  await b.dispatchEvent('dragenter',{dataTransfer});
  await expect(b).toHaveClass(/drop-target/);
  await b.dispatchEvent('dragleave',{dataTransfer,relatedTarget:null});
  await expect(page.locator('.library-row.drop-target')).toHaveCount(0);
  await expect(doc).toHaveClass(/active/);
  await dataTransfer.dispose();
});

test('05-01 · 外部拖入资料库后停止边缘自动滚动',async({page})=>{
  await start(page,{activeId:'',imported:[],workspace:folders(50)});
  const dataTransfer=await file(page);
  const tree=page.locator('.library-tree');
  const steps=await tree.evaluate(async (node,dataTransfer)=>{
    const bounds=node.getBoundingClientRect();
    const clientX=bounds.left+50,clientY=bounds.bottom-12;
    const target=document.elementFromPoint(clientX,clientY)?.closest('.folder-row');
    if(!target)throw new Error('missing visible folder');
    for(const type of ['dragenter','dragover','drop'])
      target.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true,clientX,clientY}));
    const top:number[]=[];
    for(let i=0;i<5;i++){
      await new Promise<void>(done=>requestAnimationFrame(()=>done()));
      top.push(node.scrollTop);
    }
    return top;
  },dataTransfer);
  await dataTransfer.dispose();
  expect(steps).toEqual([0,0,0,0,0]);
});

async function cancelFileDrag(page: Page, at: 'edge' | 'middle' | 'edge-to-middle') {
  const transfer=await file(page);
  const tree=page.locator('.library-tree');
  const result=await tree.evaluate(async(node,{dataTransfer,at})=>{
    const bounds=node.getBoundingClientRect();
    const clientX=bounds.left+50;
    const middle=bounds.top+bounds.height/2;
    const hover=(clientY:number,previous?:HTMLElement)=>{
      const target=document.elementFromPoint(clientX,clientY)?.closest<HTMLElement>('.folder-row');
      if(!target || target.getAttribute('aria-expanded')!=='false')throw new Error('需要可见的未展开目录');
      const drag={dataTransfer,bubbles:true,cancelable:true,clientX,clientY};
      target.dispatchEvent(new DragEvent('dragenter',drag));
      previous?.dispatchEvent(new DragEvent('dragleave',{...drag,relatedTarget:target}));
      target.dispatchEvent(new DragEvent('dragover',drag));
      return target;
    };
    const frame=()=>new Promise<void>(done=>requestAnimationFrame(()=>done()));
    const startTop=node.scrollTop;
    const startTime=performance.now();
    let target=hover(at==='middle'?middle:bounds.bottom-12);
    await frame();
    await frame();
    if(at==='edge-to-middle'){
      target=hover(middle,target);
      await frame();
      await frame();
    }
    const atCancel=node.scrollTop;
    const outlined=target.classList.contains('drop-target');
    const elapsed=performance.now()-startTime;
    let received=false;
    window.addEventListener('keydown',event=>{received=event.key==='Escape';},{capture:true,once:true});
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    await frame();
    const next=node.scrollTop;
    // Keep the pointer in place beyond the actual 650 ms folder hover timer.
    await new Promise(done=>setTimeout(done,700));
    return {key:target.dataset.rowKey,startTop,atCancel,elapsed,outlined,received,next,after:node.scrollTop,
      expanded:target.getAttribute('aria-expanded'),remaining:node.querySelectorAll('.drop-target').length};
  },{dataTransfer:transfer,at});
  await transfer.dispose();
  expect(result).toMatchObject({outlined:true,received:true});
  if(at==='middle')expect(result.atCancel).toBe(result.startTop);
  else expect(result.atCancel).toBeGreaterThan(result.startTop);
  expect(result.elapsed).toBeLessThan(650);
  expect(result).toMatchObject({next:result.atCancel,after:result.atCancel,expanded:'false',remaining:0});
}

test('03-07 · 外部文件在目录边缘原地取消后停滚、不展开，再次拖入只进新目录',async({page})=>{
  await start(page,{...sample(),workspace:folders(50)});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const selected=row(page,'f0');
  await selected.press('Space');
  const search=page.getByRole('textbox',{name:'搜索文档',exact:true});
  await search.focus();
  await expect(selected).toHaveAttribute('aria-selected','true');
  const before=await readLibrary(page);
  await cancelFileDrag(page,'edge');
  await cancelFileDrag(page,'middle');
  await expect(search).toBeFocused();
  await expect(selected).toHaveAttribute('aria-selected','true');
  const after=await readLibrary(page);
  expect(after.workspace).toEqual(before.workspace);
  expect(after.panels).toEqual(before.panels);
  expect(after.imported).toEqual(before.imported);
  expect(after.activeId).toBe(before.activeId);
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
  const destination=row(page,'f2');
  const dataTransfer=await file(page);
  await expect(destination).toHaveAttribute('aria-expanded','false');
  const box=await destination.boundingBox();
  if(!box)throw new Error('missing second drop target');
  const drag={dataTransfer,clientX:box.x+box.width/2,clientY:box.y+box.height/2};
  await destination.dispatchEvent('dragenter',drag);
  await destination.dispatchEvent('dragover',drag);
  await expect(destination).toHaveClass(/drop-target/);
  await expect(destination).toHaveAttribute('aria-expanded','true');
  await destination.dispatchEvent('drop',drag);
  await dataTransfer.dispose();
  await expect(page.locator('.library-tree .drop-target')).toHaveCount(0);
  await expect.poll(async()=>(await readLibrary(page)).imported.filter(d=>d.name==='导入稿.md').map(d=>d.folderId)).toEqual(['f2']);
  expect(await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true})))).toBe(true);
});

test('03-07 · 窄窗首个 Esc 只取消外拖，下一次才收起临时资料库',async({page})=>{
  await start(page,{...sample(),workspace:folders(50)},480,554);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const trigger=page.locator('#library-trigger');
  await trigger.click();
  const selected=row(page,'f0');
  await selected.press('Space');
  await expect(selected).toBeFocused();
  await cancelFileDrag(page,'edge-to-middle');
  await expect(selected).toBeFocused();
  await expect(selected).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await expect(trigger).toBeFocused();
});

test('03-07 · 外拖离开或窗口失焦后，普通 Esc 仍交给临时资料库',async({page})=>{
  await start(page,{...sample(),workspace:folders(12)},480,554);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const trigger=page.locator('#library-trigger');
  const folder=row(page,'f2');
  for(const end of ['dragleave','blur']){
    await trigger.click();
    const dataTransfer=await file(page);
    await folder.dispatchEvent('dragenter',{dataTransfer});
    await expect(folder).toHaveClass(/drop-target/);
    if(end==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    else await folder.dispatchEvent('dragleave',{dataTransfer,relatedTarget:null,clientX:60,clientY:200});
    await dataTransfer.dispose();
    await expect(folder).not.toHaveClass(/drop-target/);
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded','false');
    await expect(trigger).toBeFocused();
  }
});

test('05-01 · 库内拖放先认领来源再收尾，当前文稿和内容保留',async({page})=>{
  const state=sample();
  await start(page,{...state,workspace:folders(3)});
  const dataTransfer=await page.evaluateHandle(()=>new DataTransfer());
  await row(page,'d:b').dispatchEvent('dragstart',{dataTransfer});
  await row(page,'f0').dispatchEvent('dragenter',{dataTransfer});
  await expect(row(page,'f0')).toHaveClass(/drop-target/);
  await row(page,'f0').dispatchEvent('drop',{dataTransfer});
  await dataTransfer.dispose();
  await expect(page.locator('.library-row.drop-target')).toHaveCount(0);
  await expect(row(page,'d:a')).toHaveAttribute('aria-current','true');
  await expect.poll(async()=>(await readLibrary(page)).imported.find(item=>item.id==='b')?.folderId).toBe('f0');
  expect((await readLibrary(page)).imported.find(item=>item.id==='b')?.content).toBe(state.imported[1].content);
});
