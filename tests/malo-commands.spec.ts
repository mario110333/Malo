import { test,expect,type Page } from '@playwright/test';
import { start,sample,group } from './support/malo-window';
import { documentMenu,liveTab,maloMenu } from './support/malo';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

async function openChooser(page:Page) {
  const wait = page.waitForEvent('filechooser');
  await page.keyboard.press('Control+o');
  const target = (await wait).element();
  expect((await target.getAttribute('accept'))?.split(',')).toEqual(expect.arrayContaining([
    '.md','.markdown','.txt','.pdf','.png','.jpg','.jpeg','.webp','.html','.htm','.docx','.epub',
  ]));
  await target.setInputFiles([]);
  await target.dispatchEvent('cancel');
}

test('窗01 空窗不虚构文档，打开取消、输入法与新建互不干扰', async ({page})=>{
  // Install Playwright's chooser interception before the first keyboard event and keep it active across the second.
  page.on('filechooser',()=>{});
  await start(page,{activeId:'',imported:[],tabSession:null});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const area=page.locator('.malo-blank');
  await expect(area.getByRole('button',{name:'打开文件'})).toBeVisible();
  await expect(area.getByRole('button',{name:'新建文档'})).toBeVisible();
  await expect(page.locator('.malo-tab')).toHaveCount(0);
  await openChooser(page);
  await expect(area).toBeVisible();
  expect(await page.evaluate(()=>['n','o'].map(key=>window.dispatchEvent(new KeyboardEvent('keydown',{
    key,ctrlKey:true,isComposing:true,cancelable:true,
  }))))).toEqual([true,true]);
  await expect(page.locator('.malo-tab')).toHaveCount(0);
  await page.keyboard.press('Control+n');
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(0);
  await page.keyboard.insertText('第一段录音');
  await expect(editor).toContainText('第一段录音');
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(1);
  await openChooser(page);
  await expect(editor).toContainText('第一段录音');
  await expect(page.locator('.malo-tab')).toHaveCount(1);
  const stored=await readLibrary(page);
  expect(stored.imported).toHaveLength(1);
  expect(stored.imported[0]).toMatchObject({sourceKind:'untitled',draft:'第一段录音'});
});

const visualChunk=/\/(?:components\/visual-editor\.tsx|assets\/visual-editor-[\w-]+\.js)(?:\?.*)?$/;
async function holdVisualEditor(page: Page) {
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(visualChunk,async route=>{
    await gate;
    await route.continue();
  });
  return release;
}

test('03-04 · 空窗新建时编辑器仍在加载，首字只进入新稿一次',async({page})=>{
  const release=await holdVisualEditor(page);
  await start(page,{activeId:'',imported:[],tabSession:null});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  try{
    await page.keyboard.press('Control+n');
    await page.keyboard.press('x');
    await page.keyboard.insertText('首字');
    await expect(page.locator('.loading-indicator')).toContainText('正在准备正文编辑');
  } finally { release(); }
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('x首字');
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(1);
  await expect.poll(async()=>(await readLibrary(page)).imported.map(doc=>doc.draft)).toEqual(['x首字']);
});

test('03-04 · 模拟组字跨过新稿加载，只交接确认的文字',async({page})=>{
  const release=await holdVisualEditor(page);
  await start(page,{activeId:'',imported:[],tabSession:null});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const buffer=page.locator('.body-input-buffer:focus');
  try {
    await page.keyboard.press('Control+n');
    await buffer.dispatchEvent('compositionstart');
    await buffer.evaluate(node=>{
      (node as HTMLTextAreaElement).value='shou';
      node.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'shou',inputType:'insertCompositionText'}));
    });
    await expect(page.locator('.loading-indicator')).toContainText('正在准备正文编辑');
    const loaded=page.waitForResponse(visualChunk);
    release();
    await (await loaded).finished();
  } finally { release(); }
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  expect((await readLibrary(page)).imported[0].draft).toBeFalsy();
  await buffer.evaluate(node=>{
    (node as HTMLTextAreaElement).value='首';
    node.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'首'}));
    node.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:false,data:'首',inputType:'insertText'}));
  });
  await expect(page.locator('.ProseMirror:visible')).toHaveText('首');
  await expect.poll(async()=>(await readLibrary(page)).imported.map(doc=>doc.draft)).toEqual(['首']);
});

test('03-04 · 冷启动输入后立即切稿，首字留在后台新稿',async({page})=>{
  const release=await holdVisualEditor(page);
  const [other]=sample().imported;
  await start(page,{activeId:'',imported:[other],tabSession:null});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  try {
    await page.locator('.malo-empty-actions').getByRole('button',{name:'新建文档'}).click();
    await page.keyboard.insertText('只属新稿');
    await page.locator('[data-row-key="d:a"]').click();
  } finally { release(); }
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  await expect(page.locator('.malo-paper')).toContainText('来自 a 的原句');
  await expect.poll(async()=>(await readLibrary(page)).imported.map(doc=>doc.draft??'')).toEqual(['','只属新稿']);
  const stored=await readLibrary(page);
  expect(stored.imported[0]).toMatchObject({id:'a',content:other.content});
  expect(stored.imported[1].sourceKind).toBe('untitled');
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

test('03-04 · 编辑器已加载时空窗不截字，明确新建才接收',async({page})=>{
  await start(page,{activeId:'',imported:[],tabSession:null});
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await page.keyboard.press('Control+n');
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  await liveTab(page).locator('.malo-tab-close').click();
  await expect(page.locator('.malo-blank')).toBeVisible();
  await page.keyboard.press('z');
  await expect(page.locator('.malo-tab')).toHaveCount(0);
  await page.keyboard.press('Control+n');
  await page.keyboard.insertText('新');
  await expect(editor).toHaveText('新');
  await expect.poll(async()=>(await readLibrary(page)).imported.filter(doc=>doc.draft).map(doc=>doc.draft)).toEqual(['新']);
});

test('03-02 22-05 · 右稿失联，取消打开后左稿焦点、命令和后台未存稿不变',async({page})=>{
  page.on('filechooser',()=>{});
  const [active,hidden]=sample().imported;
  await start(page,{
    activeId:'a',tabSession:{left:group('a'),right:group('gone','b')},
    imported:[{...active,draft:'当前未存稿'},{...hidden,draft:'另一份未存稿'}],
  });
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await expect(page.locator('.editor-error')).toContainText('上次的部分文档无法恢复');
  await expect(page.locator('.malo-paper')).toContainText('当前未存稿');
  const tab=liveTab(page).getByRole('tab');
  const commands=async()=>{
    await documentMenu(page).click();
    const items=page.getByRole('menuitem');
    await expect(items.filter({hasText:'保存'}).first()).toBeEnabled();
    const list=await items.evaluateAll(nodes=>nodes.map(node=>[node.textContent,node.matches(':disabled')]));
    await page.keyboard.press('Escape');
    return list;
  };
  const before=await commands();
  await tab.focus();
  const title=await tab.getAttribute('aria-label');
  await openChooser(page);
  await expect(tab).toBeFocused();
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  expect(await tab.getAttribute('aria-label')).toBe(title);
  expect(await commands()).toEqual(before);
  await expect(page.locator('.malo-tab .malo-unsaved')).toHaveCount(2);
  const stored=await readLibrary(page);
  expect(stored.tabSession?.left.tabs.map(item=>item.id)).toEqual(['a','b']);
  expect(stored.imported.map(doc=>[doc.id,doc.draft])).toEqual([['a','当前未存稿'],['b','另一份未存稿']]);
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

test('T05 启动缺稿保留可选稿，重启仍须明确点选，不借相邻文档',async ({page})=>{
  const state=sample();
  await start(page,{...state,activeId:'gone',tabSession:{left:group('gone','a','b')}});
  const restore=page.locator('.malo-survivors');
  await expect(restore.getByRole('button')).toHaveCount(2);
  await expect(page.locator('.malo-tab')).toHaveCount(0);
  await readLibrary(page);
  await page.reload();
  await expect(restore.getByRole('button')).toHaveCount(2);
  await restore.getByRole('button',{name:/b\.md/}).click();
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  await expect(page.locator('.malo-tab')).toHaveCount(2);
  await expect(page.locator('.malo-paper')).toContainText('来自 b 的原句');
});

test('窗02 文档和应用菜单按真实能力分开，锁定不解锁已有未存修改',async({page})=>{
  const state=sample();
  await start(page,{...state,imported:[{...state.imported[0],draft:'要写入的内容',locked:true,
    filePath:'D:/Isolated/a.md',assetRoot:'D:/Isolated/',fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf'}],
    tabSession:{left:group('a')}});
  await maloMenu(page).click();
  const menu=page.getByRole('menu');
  await expect(menu.getByRole('menuitem',{name:'设置',exact:true})).toBeVisible();
  await expect(menu.getByRole('menuitem',{name:/保存|打印/})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await documentMenu(page).click();
  await expect(menu).toContainText('a.md');
  await expect(page.getByRole('button',{name:'解锁文档'})).toHaveText('已锁定');
  await expect(menu.getByRole('menuitem',{name:'保存',exact:true})).toBeEnabled();
  await expect(menu.getByRole('menuitem',{name:/打印/})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  await expect.poll(()=>page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(1);
  await expect(liveTab(page).locator('.malo-unsaved')).toHaveCount(0);
  await expect.poll(async()=> (await readLibrary(page)).imported[0]?.content).toBe('要写入的内容');
  expect((await readLibrary(page)).imported[0].locked).toBe(true);
  await expect(page.locator('.ProseMirror:visible')).toHaveCount(0);
});

test('文01 空文件可输入，TXT 无 Markdown 菜单，关闭后原窗口仍可新建',async({page})=>{
  await start(page,{activeId:'empty',imported:[{id:'empty',name:'空白.txt',fileKind:'text',content:'',origin:'本地导入',addedAt:1}]});
  await expect(page.locator('.malo-blank')).toHaveCount(0);
  await expect(page.locator('[data-empty-hint]')).toBeVisible();
  await documentMenu(page).click();
  await expect(page.getByRole('menuitem',{name:/检查格式|源码|另存为 Markdown/})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await liveTab(page).locator('.malo-tab-close').click();
  await expect(page.locator('.malo-blank')).toBeVisible();
  await page.locator('.malo-empty-actions').getByRole('button',{name:'新建文档'}).click();
  await expect(page.locator('.ProseMirror:visible')).toBeFocused();
});
