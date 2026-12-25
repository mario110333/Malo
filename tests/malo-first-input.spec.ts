import {test,expect} from '@playwright/test';
import {group,start} from './support/malo-window';
import {readLibrary} from './support/storage';
import {compareWith, pane} from './support/malo';
import type {SaveUiWindow} from './support/save-recovery-native';

// Same million UTF-16 units as final.input.spec.ts and final.mount.spec.ts.
const content = '同一段落\n\n' + ('保留原文，不省略标记。'.repeat(15)+'\n\n').repeat(7000).slice(0,999991) + '末句。';
const other = '另一份读稿' + '\n\n今天到站的列车。'.repeat(45);
const imported = [content,other].map((value,i)=>({
  id:i?'b':'a', name:i?'对照.md':'底稿.md', origin:'本地导入', addedAt:i+1, content:value,
  filePath:i?'D:/Review/对照.md':'D:/Review/底稿.md', assetRoot:'D:/Review/',
  fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf',
}));
type RecordInput = {
  down:number; motion:number|null; duration:number; first:number; visible:number; frame:number;
  tasks:[number,number][]; input:string[]; ends:string[]; focus:string[]; scroll:number;
};
type MeasuredWindow = Window & { firstInput:RecordInput };

test('editing a long mixed manuscript preserves paragraph boundaries and source spelling', async ({page}) => {
  const paragraphs = Array.from({length: 1200}, (_, i) => '第 ' + i + ' 段，' + '留意句末。'.repeat(20));
  const manuscript = [
    '首段', '## 记录', '行内 **标记** 和 &amp; 实体。', '第一行  \r\n第二行',
    ...paragraphs, '尾段', '==保留原样==', '结束。',
  ].join('\r\n\r\n');
  await start(page, {
    activeId: 'a', imported: [{...imported[0], content: manuscript, lineEnding: 'crlf'}],
    tabSession: {left: group('a')},
  });
  await page.locator('article.markdown-body p').first().click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await expect(editor.locator('h2')).toHaveText('记录');
  await expect(editor.locator('strong')).toHaveText('标记');
  await expect(editor.locator('p').nth(1)).toHaveText('行内 标记 和 & 实体。');
  await expect(editor.locator('p').nth(2).locator('br')).toHaveCount(1);
  await expect(editor.locator('p').nth(3 + paragraphs.length - 1)).toHaveText(paragraphs.at(-1)!);
  await expect(editor.locator('.preserved-markdown')).toHaveCount(1);
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('补记');
  const draft = () => readLibrary(page).then(state => state.imported[0].draft ?? state.imported[0].content);
  await expect.poll(draft).toBe(manuscript + '补记');
  await page.keyboard.press('Control+z');
  await expect.poll(draft).toBe(manuscript);
});

test('cross-paragraph highlight colors survive transfer to two panes',async({page},info)=>{
  const rows=imported.map((doc,i)=>({...doc, content:(i?'右':'左')+'栏车站**口述**记录\n\n工作人员的回忆。'}));
  await start(page,{activeId:'a',imported:rows,tabSession:{left:group('a','b')}});
  const mark=async(side:'single'|'right',color:string)=>{
    const root=side==='single'?page.locator('article.markdown-body'):pane(page,side).locator('article.markdown-body');
    await root.locator('p').last().evaluate(last=>{
      const first=last.closest('article')!.querySelector('p')!;
      window.getSelection()!.setBaseAndExtent(first.firstChild!,1,last.firstChild!,4);
    });
    const tools=page.locator('.selection-bubble:popover-open');
    await tools.getByRole('button',{name:'选择高亮颜色'}).click();
    await tools.getByRole('menuitemradio',{name:color}).click();
    await expect(tools.getByRole('button',{name:'取消高亮'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tools).toHaveCount(0);
    await page.evaluate(()=>window.getSelection()?.removeAllRanges());
  };
  const colors=()=>page.evaluate(()=>{
    const result:string[]=[];
    CSS.highlights.forEach((marks,key)=>marks.forEach(range=>{
      if(!(range instanceof Range))return;
      const parent=range.startContainer.parentElement!;
      const side=parent.closest('.compare-pane')?.getAttribute('data-side')??'single';
      const values = [parent,parent.querySelector('strong')!,range.endContainer.parentElement!].map(el=>{
        const css=getComputedStyle(el,'::highlight('+key+')');
        return css.backgroundColor+'/'+css.color;
      });
      result.push([side,range.toString().replace(/\s/g,''),...new Set(values)].join('|'));
    }));
    return result.sort();
  });
  await mark('single','黄色');
  const yellow='栏车站口述记录工作人员|rgb(246, 211, 101)/rgb(0, 0, 0)';
  const blue='栏车站口述记录工作人员|rgb(145, 197, 248)/rgb(0, 0, 0)';
  await expect.poll(colors).toEqual(['single|'+yellow]);
  await page.screenshot({path:info.outputPath('single.png')});
  await compareWith(page,'b');
  await mark('right','蓝色');
  await expect.poll(colors).toEqual(['left|'+yellow,'right|'+blue]);
  await page.screenshot({path:info.outputPath('paired.png')});
  expect((await readLibrary(page)).imported.every(doc=>doc.draft===undefined)).toBe(true);
});

for (const mode of ['entering','settled','composition'] as const) {
  test('million first input ' + mode,async({page})=>{
    const text = mode==='composition'?'中文':'x';
    const expected = content.slice(0,2) + text + content.slice(2);
    expect(content).toHaveLength(1_000_000);
    await page.addInitScript(text=>{
      const log:RecordInput = {down:0,motion:null,duration:0,first:0,visible:0,frame:0,tasks:[],input:[],ends:[],focus:[],scroll:0};
      (window as unknown as MeasuredWindow).firstInput = log;
      new PerformanceObserver(list=>{
        for (const task of list.getEntries()) log.tasks.push([task.startTime,task.duration]);
      }).observe({type:'longtask'});
      window.addEventListener('pointerdown',event=>{
        const article = (event.target as Element).closest('article.markdown-body');
        if (!article || log.down) return;
        log.down=performance.now();
        const animation = article.closest('.reading-stage')?.getAnimations().find(a=>a.id==='malo-page');
        if (animation) {
          log.motion=Number(animation.currentTime);
          log.duration=Number(animation.effect?.getTiming().duration);
        }
        const visible = ()=>{
          const node = document.querySelector('.ProseMirror p')?.firstChild;
          if (node?.nodeType===3 && node.textContent==='同一'+text+'段落') {
            const range=document.createRange();
            range.setStart(node,2); range.setEnd(node,2+text.length);
            const r=range.getBoundingClientRect();
            if (r.width && r.height && node.parentElement?.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) {
              log.visible=performance.now();
              log.scroll=node.parentElement.closest('.reader-scroll')!.scrollTop;
              requestAnimationFrame(()=>{log.frame=performance.now();});
              return;
            }
          }
          if(performance.now()-log.down<6000) requestAnimationFrame(visible);
        };
        requestAnimationFrame(visible);
      },true);
      window.addEventListener('focusin',event=>{
        if(log.down && !log.frame) log.focus.push((event.target as Element).className);
      },true);
      window.addEventListener('compositionend',event=>log.ends.push(event.data),true);
      window.addEventListener('beforeinput',event=>{
        if(log.down && !log.frame) {
          log.first ||= performance.now();
          log.input.push((event.target as Element).className+':'+(event as InputEvent).inputType);
        }
      },true);
    },text);
    await start(page,{activeId:'b',imported,tabSession:{left:group('b','a')}},1440,900);
    const first = page.locator('article.markdown-body p').first();
    await expect(first).toHaveText('另一份读稿');
    const position=await first.evaluate(p=>{
      const view=p.closest('.reader-scroll')!;
      view.scrollTop=315;
      return view.scrollTop;
    });
    expect(position).toBeGreaterThan(0);
    await expect.poll(async()=>(await readLibrary(page)).positions?.b?.scrollTop).toBe(position);
    const cdp=await page.context().newCDPSession(page);
    await page.locator('.malo-tab[data-document=a] .malo-tab-switch').click();
    const point = await page.evaluate(async settled=>{
      for (let i=0;i<300;i++) {
        await new Promise(requestAnimationFrame);
        const p = document.querySelector('article.markdown-body p');
        if(!p || p.firstChild?.textContent!=='同一段落') continue;
        if(settled && document.getAnimations().some(a=>a.id==='malo-page'))continue;
        const r=document.createRange();
        r.setStart(p.firstChild,2); r.setEnd(p.firstChild,3);
        const box=r.getBoundingClientRect(), x=box.x+box.width*.2, y=box.y+box.height/2;
        if(p.contains(document.elementFromPoint(x,y)))return {x,y,editors:document.querySelectorAll('.ProseMirror,.cm-editor').length};
      }
      throw new Error('No hittable first line');
    },mode==='settled');
    // Submit the key with the click on one ordered CDP channel. Waiting for
    // the click acknowledgement could let a synchronous editor mount finish.
    const {x,y}=point;
    await Promise.all([
      cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1}),
      cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1}),
      ...(mode==='composition' ? [
        cdp.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5}),
        cdp.send('Input.insertText',{text}),
      ] : [
        cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:text,code:'KeyX',text,windowsVirtualKeyCode:88}),
        cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:text,code:'KeyX',windowsVirtualKeyCode:88}),
      ]),
    ]);
    await page.waitForFunction(()=>(window as unknown as MeasuredWindow).firstInput.frame>0,null,{timeout:7000});
    await cdp.detach();
    const result=await page.evaluate(()=>({
      ... (window as unknown as MeasuredWindow).firstInput,
      paragraph:document.querySelector('.ProseMirror p')?.textContent,
    }));
    const longest = Math.max(0,...result.tasks.filter(([at,duration])=>at+duration>result.down && at<result.frame).map(([,duration])=>duration));
    console.log('FIRST',JSON.stringify({mode,...result,clickToVisible:result.visible-result.down,clickToFrame:result.frame-result.down,longest}));
    expect(result.first).toBeGreaterThanOrEqual(result.down);
    expect(result.ends).toEqual(mode==='composition'?[text]:[]);
    expect(point.editors).toBe(0);
    if(mode==='settled') expect(result.motion).toBeNull();
    else {
      expect(result.duration).toBe(176);
      expect(result.motion).toBeLessThan(176);
    }
    expect(result.scroll).toBe(0);
    const state=async()=>{
      const snapshot=await readLibrary(page);
      const a=snapshot.imported.find(doc=>doc.id==='a')!,b=snapshot.imported.find(doc=>doc.id==='b')!;
      return {active:snapshot.activeId, original:a.content===content, exact:a.draft===expected, saved:a.content===expected, restored:(a.draft??a.content)===content,
        other:b.content===other && b.draft===undefined, position:snapshot.positions?.b?.scrollTop??0};
    };
    await expect.poll(state).toMatchObject({active:'a',original:true,exact:true,other:true,position});
    await page.keyboard.press('Control+z');
    await expect.poll(state).toMatchObject({restored:true,other:true,position});
    await page.keyboard.press('Control+y');
    await expect.poll(state).toMatchObject({exact:true});
    await page.keyboard.press('Control+s');
    await expect.poll(()=>page.evaluate(expected=>{
      const bridge=(window as unknown as SaveUiWindow).saveRecoveryNative;
      return [bridge.writes,bridge.submitted===expected,bridge.requests.find(r=>r.operation==='save')?.path];
    },expected)).toEqual([1,true,imported[0].filePath]);
    await expect.poll(state).toMatchObject({active:'a',saved:true,other:true,position});
  });
}

// A visually identical middle paragraph is not enough to prove the write
// landed at the intended offset. Compare every character again after reload.
test.describe('cold caret recovery', () => {
  const paragraphs=content.split('\n\n');
  const sameNameDocs=[content,'参照稿，保持不变。'].map((text,i)=>({
    id:i?'b':'a',name:'底稿.md',origin:'本地导入',addedAt:i+1,content:text,
    filePath:'D:/Review/'+i+'/底稿.md',assetRoot:'D:/Review/'+i+'/',
    fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf',
  }));
  const cases=[
    {tag:'head',index:0,offset:2,insert:'x'},
    {tag:'middle',index:Math.floor(paragraphs.length/2),offset:7,insert:'中文'},
    {tag:'tail',index:paragraphs.length-1,offset:paragraphs.at(-1)!.length-2,insert:'中文'},
  ];

  for (const {tag,index,offset,insert} of cases) test(tag,async({page})=>{
    expect(content.length).toBe(1_000_000);
    const line=paragraphs[index], changed=line.slice(0,offset)+insert+line.slice(offset);
    const at=paragraphs.slice(0,index).reduce((n,p)=>n+p.length+2,0)+offset;
    const result=content.slice(0,at)+insert+content.slice(at);
    const composition=insert==='中文';
    await start(page,{activeId:'a',imported:sameNameDocs,tabSession:{left:group('a','b')}},1440,900);
    const target=page.locator('article.markdown-body:visible p').nth(index);
    await expect(target).toHaveText(line,{timeout:12000});
    await expect(page.locator('#startup-shell,.ProseMirror,.cm-editor')).toHaveCount(0);
    const cdp=await page.context().newCDPSession(page);
    const point=await target.evaluate(async(p,offset)=>{
      await document.fonts.ready;
      const r=document.createRange();
      r.setStart(p.firstChild!,offset);
      r.setEnd(p.firstChild!,offset+1);
      let prior='';
      // Make the real reading chunk measurable before choosing a glyph. The
      // first click itself must still mount the editor and accept the first key.
      for(let n=0;n<120;n++){
        if(n%10===0)p.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(requestAnimationFrame);
        const box=r.getBoundingClientRect();
        const x=box.left+box.width*.2,y=box.top+box.height/2;
        const key=[x,y].join('/');
        if(box.width && box.height && key===prior && p.contains(document.elementFromPoint(x,y))){
          const hit=document.caretPositionFromPoint(x,y);
          if(hit?.offsetNode===p.firstChild&&hit.offset===offset)return {x,y};
        }
        prior=key;
      }
      throw new Error('Could not establish the intended reading glyph before editing');
    },offset);
    const {x,y}=point;
    await page.evaluate(()=>{
      document.addEventListener('compositionend',e=>performance.mark('qa-composition',{detail:e.data}),true);
    });
    try {
      // Queue on a single channel, with no wait between pointer-up and IME.
      await Promise.all([
        cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1}),
        cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1}),
        ...(composition ? [
          cdp.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5}),
          cdp.send('Input.insertText',{text:insert}),
        ] : [
          cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'x',code:'KeyX',text:'x',windowsVirtualKeyCode:88}),
          cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'x',code:'KeyX',windowsVirtualKeyCode:88}),
        ]),
      ]);
    } finally { await cdp.detach(); }
    const editor=page.locator('.ProseMirror:visible');
    await expect(editor).toBeFocused({timeout:12000});
    const row=editor.locator('p').nth(index);
    await expect(row).toHaveText(changed);
    const ends=await page.evaluate(()=>performance.getEntriesByName('qa-composition').map(e=>(e as PerformanceMark).detail));
    expect(ends).toEqual(composition?[insert]:[]);

    // Check the actual selection, its direction and visibility in the original
    // paragraph, including the case where the expected text exists offscreen.
    const selection=()=>row.evaluate(p=>{
      const sel=getSelection();
      if(!sel?.anchorNode||!sel.focusNode||!p.contains(sel.anchorNode)||!p.contains(sel.focusNode))return null;
      const indexOf=(node:Node,offset:number)=>{
        const range=document.createRange();
        range.selectNodeContents(p);range.setEnd(node,offset);
        return range.toString().length;
      };
      const anchor=indexOf(sel.anchorNode,sel.anchorOffset),focus=indexOf(sel.focusNode,sel.focusOffset);
      const glyph=document.createRange();
      glyph.setStart(sel.anchorNode,Math.max(0,sel.anchorOffset-1));
      glyph.setEnd(sel.anchorNode,sel.anchorOffset);
      const box=glyph.getBoundingClientRect();
      const visible=box.width>0 && box.height>0 &&
        p.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
      return {anchor,focus,text:sel.toString(),visible};
    });
    const end=offset+insert.length;
    await expect.poll(selection).toEqual({anchor:end,focus:end,text:'',visible:true});
    for(const _ of insert)await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(selection).toEqual({anchor:end,focus:offset,text:insert,visible:true});
    await page.keyboard.press('ArrowRight');
    const state=async()=>{
      const lib=await readLibrary(page);
      const a=lib.imported.find(d=>d.id==='a'),b=lib.imported.find(d=>d.id==='b');
      return {
        active:lib.activeId,peer:b?.content===sameNameDocs[1].content&&!b.draft,
        source:a?.content===content,exact:(a?.draft??a?.content)===result,
        restored:(a?.draft??a?.content)===content,
        saved:a?.content===result&&!a.draft&&!a.pendingSave&&a.filePath===sameNameDocs[0].filePath,
      };
    };
    const draft={active:'a',peer:true,source:true,exact:true};
    await expect.poll(state,{timeout:10000}).toMatchObject(draft);
    await page.keyboard.press('Control+z');
    await expect.poll(state,{timeout:10000}).toMatchObject({active:'a',peer:true,source:true,restored:true});
    await page.keyboard.press('Control+y');
    await expect.poll(state,{timeout:10000}).toMatchObject(draft);
    await page.keyboard.press('Control+s');
    await expect.poll(()=>page.evaluate(result=>{
      const bridge=(window as unknown as SaveUiWindow).saveRecoveryNative;
      return [bridge.writes,bridge.submitted===result,bridge.requests.find(r=>r.operation==='save')?.path];
    },result),{timeout:10000}).toEqual([1,true,sameNameDocs[0].filePath]);
    const saved={active:'a',peer:true,saved:true};
    await expect.poll(state,{timeout:10000}).toMatchObject(saved);
    await page.reload();
    await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved',{timeout:12000});
    await expect(target).toHaveText(changed,{timeout:12000});
    await expect.poll(state,{timeout:10000}).toMatchObject(saved);
    expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
    console.log('RECOVERY',JSON.stringify({tag,index,at,insert,ends,exact:true,saved:true,reloaded:true}));
  });
});
