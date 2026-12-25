import {expect,test} from '@playwright/test';
import {bodySelectionGesture,gestureMarkdown,gestures,verifyBodySelection} from './support/body-selection-gestures';
import {readLibrary} from './support/storage';

for(const mode of ['cold','editing'] as const)for(const gesture of gestures) {
  if(mode==='editing'&&gesture==='immediate-after-caret')continue;
  test(`${mode}正文选区工具 · ${gesture}`,async({page})=>{
    let release!:()=>void,held=false;
    const mounting=new Promise<void>(resolve=>{release=resolve;});
    if(gesture==='immediate-after-caret')
      await page.route(/\/visual-editor(?:-[\w-]+\.js|\.tsx)(?:\?|$)/,async route=>{held=true;await mounting;await route.continue();});
    await page.goto('/');
    await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
    await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({name:'选字.md',mimeType:'text/plain',buffer:Buffer.from(gestureMarkdown)});
    if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
    const read=page.locator('article.markdown-body:visible');
    if(mode==='editing')await read.getByText('Gamma afterheading final sentence.').click({position:{x:8,y:9}});
    const root=mode==='cold'?read:page.locator('.ProseMirror:visible');
    if(gesture==='immediate-after-caret'){
      try {
        const during=await bodySelectionGesture(page,root,gesture);
        expect(during.quote).toContain(during.wanted);
        expect(held).toBe(true);
      }finally{release();}
      await expect(page.locator('.body-input-buffer')).toHaveCount(0);
      await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toContain('dragstart');
      await expect(page.locator('.selection-bubble:visible')).toHaveCount(1);
    }else {
      await verifyBodySelection(page,root,gesture);
      if(mode==='cold' && gesture==='cross-heading'){
        await page.locator('.selection-bubble:visible').getByRole('button',{name:'高亮选中文字'}).click();
        await expect.poll(async()=>(await readLibrary(page)).annotations?.[0]?.anchor.quote.split(/\s*\n\s*/)).toEqual(['dragstart nearby plainword.','Beta dragend another sentence.','Midheading','Gamma afterheading']);
      }
      if(mode==='cold' && gesture==='inline-code'){
        const bubble=page.locator('.selection-bubble:visible');
        await expect(bubble.getByRole('button',{name:'批注',exact:true})).toHaveCount(0);
        await page.context().grantPermissions(['clipboard-read','clipboard-write']);
        await bubble.getByRole('button',{name:'复制',exact:true}).click();
        await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('before literal done');
        await bubble.getByRole('button',{name:'选区 AI',exact:true}).click();
        const panel=page.locator('.selection-ai-panel[open]');
        await panel.locator('.ai-input-preview summary').click();
        await expect(panel.locator('.ai-input-preview code')).toHaveText('literal');
        await expect(panel.locator('.ai-input-preview')).not.toContainText('Alpha');
      }
    }
  });
}

test('双侧无批注锚点的长选区按实际长度显示只读工具',async({page})=>{
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles(['左侧','右侧'].map(name=>({
    name:name+'.md',mimeType:'text/plain',buffer:Buffer.from('# '+name+'\n\n'+('Range text '.repeat(1250))+'\n'),
  })));
  if(await page.locator('#document-library').isVisible())await page.locator('#library-trigger').click();
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();
  for(const [side,length] of [['left',12000],['right',12001]] as const){
    const pane=page.locator(`[data-side=${side}]`);
    await pane.locator('article.markdown-body p').first().evaluate((p,length)=>{
      const range=document.createRange();range.setStart(p.firstChild!,0);range.setEnd(p.firstChild!,length);
      const sel=getSelection()!;sel.removeAllRanges();sel.addRange(range);
    },length);
    const tools=pane.locator('.selection-bubble:visible');
    await expect(tools.getByRole('button',{name:'复制',exact:true})).toBeVisible();
    await expect(tools.getByRole('button',{name:'选区 AI',exact:true})).toHaveCount(length===12000?1:0);
    await expect(tools.getByRole('button',{name:'批注',exact:true})).toHaveCount(0);
  }
});
