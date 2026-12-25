import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';
import { THEMES } from '../lib/themes';
import {
  migrateWorkspace,
  emptyWorkspace,
  validateWorkspace,
  mergeFolderScan,
  applyLibraryRemoval,
  isExcludedPath,
} from '../lib/library-workspace';
import { mergeLibraryBackup } from '../lib/library-backup';
import type { ReaderDocument } from '../lib/documents';
import type { NativeDocument } from '../lib/native-file-contract';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

const docs: ReaderDocument[] = [
  {
    id: 'a',
    name: 'Alpha.md',
    content: '# Alpha',
    origin: '本地导入',
    addedAt: 1,
    favorite: true,
    tags: ['研究'],
  },
  {
    id: 'b',
    name: 'Beta.txt',
    content: '# Beta',
    origin: '本地导入',
    addedAt: 2,
  },
];
async function seed(page: Page, grouped = false) {
  await page.addInitScript(
    ({ docs, grouped }) =>
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({
          imported: docs.map((d) => ({
            ...d,
            group: grouped ? '研究/原文' : undefined,
          })),
          activeId: 'a',
        }),
      ),
    { docs, grouped },
  );
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Alpha');
  await ensureLibrary(page);
}
async function ensureLibrary(page: Page) {
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const panel = page.locator('#document-library');
  if (await panel.getAttribute('data-expanded') !== 'true') await page.locator('#library-trigger').click();
  await expect(panel).toHaveAttribute('data-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
}

const row = (page: Page, name: string) =>
  page
    .locator('.library-row')
    .filter({
      has: page.locator('.library-row-name > span', { hasText: name }),
    });

test('reading drops open one, compare two and focus an already open document', async ({ page }) => {
  await seed(page);
  await row(page, 'Beta.txt').dragTo(page.locator('.reading-stage'));
  await expect(page.locator('article h1')).toHaveText('Beta');
  await expect(page.locator('.library-row.selected')).toHaveCount(0);
  await expect(page.getByText('正在拖动 1 项')).toHaveCount(0);
  await row(page, 'Alpha.md').click();
  await row(page, 'Beta.txt').click({ modifiers: ['Control'] });
  await row(page, 'Alpha.md').dragTo(page.locator('.reading-stage'));
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Alpha');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Beta');
  await expect(page.locator('.library-row.selected')).toHaveCount(0);
  await row(page, 'Alpha.md').dragTo(page.locator('[data-side=right]'));
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Alpha');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Beta');
  await expect(page.locator('[data-side=left]')).toHaveClass(/active/);
});

test('folder drop and cancelled drag leave no dragging message', async ({ page }) => {
  await seed(page, true);
  await row(page, '研究/原文').dragTo(page.locator('.reading-stage'));
  await expect(page.getByText('请拖入一篇或两篇文档。文件夹请放到资料库中。')).toBeVisible();
  await expect(page.locator('article h1')).toHaveText('Alpha');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row(page, '研究/原文').dispatchEvent('dragstart', { dataTransfer: transfer });
  await row(page, '研究/原文').dispatchEvent('dragend', { dataTransfer: transfer });
  await expect(page.getByText(/正在拖动/)).toHaveCount(0);
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
});

test('external reading drops compare two and replace just the chosen side', async ({ page }, info) => {
  await seed(page);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const dropFiles = async (names: string[], selector: string) => {
    const transfer = await page.evaluateHandle(names => {
      const data = new DataTransfer();
      for (const name of names) data.items.add(new File([`# ${name}`], `${name}.md`, { type: 'text/markdown' }));
      return data;
    }, names);
    const target = page.locator(selector);
    await target.dispatchEvent('dragenter', { dataTransfer: transfer });
    await target.dispatchEvent('dragover', { dataTransfer: transfer });
    await expect(page.locator('.malo-drop-marker')).toContainText(names.length + ' 项');
    await target.dispatchEvent('drop', { dataTransfer: transfer });
    await transfer.dispose();
  };
  await dropFiles(['One', 'Two'], '.reading-stage');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('One');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Two');
  await page.locator('[data-side=left] article:visible h1').click();
  await clickAction(page, '全文编辑');
  await page.locator('[data-side=left] .ProseMirror').fill('Keep this draft');
  await dropFiles(['Three'], '.compare-pane[data-side=left]');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Three');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Two');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.name === 'One.md')?.draft).toContain('Keep this draft');
  await dropFiles(['Four'], '.compare-pane[data-side=right]');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Three');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Four');
  const sourceNotice = page.locator('.notice');
  await expect(sourceNotice).toContainText('独立副本');
  await expect(page.locator('.pane-replacement').first()).toBeVisible();
  expect(await sourceNotice.evaluate(el =>
    Array.from(document.querySelectorAll('.pane-replacement')).every(action =>
      el.getBoundingClientRect().bottom <= action.getBoundingClientRect().top))).toBe(true);
  const hover = await page.evaluateHandle(() => {
    const data = new DataTransfer(); data.items.add(new File(['# Hover'], 'Hover.md')); return data;
  });
  const rightPane = page.locator('.compare-pane[data-side=right]');
  await rightPane.dispatchEvent('dragenter', { dataTransfer: hover });
  await rightPane.dispatchEvent('dragover', { dataTransfer: hover });
  await expect(page.locator('.reading-stage')).toHaveAttribute('data-reading-drop', 'right');
  await expect(sourceNotice).toHaveCount(0);
  await expect(page.locator('.compare-pane[data-side=right] .malo-drop-marker')).toHaveText('右栏 · 1 项');
  await expect(page.locator('.compare-pane[data-side=left] .malo-drop-marker')).toHaveCount(0);
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('reading-drop-right.png') });
  await rightPane.dispatchEvent('dragend', { dataTransfer: hover });
  await expect(page.locator('.reading-stage')).toHaveAttribute('data-reading-drop', '');
  await hover.dispose();
  await dropFiles(['Five', 'Six', 'Seven'], '.compare-pane[data-side=left]');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Three');
  await ensureLibrary(page);
  await expect(row(page, 'Seven.md')).toBeVisible();
});

test('native drop batches retain paths, target panes and unsupported feedback', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    const dropped = new Map<string, NativeDocument>();
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({ emit, resolveDocument: request => dropped.get(request.path ?? '') ?? null });
    Object.assign(window, { chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (sources().handle(message)) return;
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        if (request.operation === 'cancel-request') return;
        if (request.operation !== 'stat') { emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'unsupported-fixture-operation' } }); return; }
        setTimeout(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'v1' }, error: null }), 0);
      },
      postMessageWithAdditionalObjects: async (_: string, files: File[]) => {
        const unsupported: string[] = [];
        for (const file of files) {
          if (!file.name.endsWith('.md')) { unsupported.push(file.name); continue; }
          const document: NativeDocument = { name: file.name, content: await file.text(), filePath: `D:\\Drop\\${file.name}`, fileVersion: 'v1', assetRoot: 'D:\\Drop', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' };
          dropped.set(document.filePath, document); emit(sources().openDocument(document));
        }
        emit({ type: 'file-import-result', added: files.length - unsupported.length, unsupported, failed: [] });
      },
    } } });
  });
  await seed(page);
  const drop = async (names: string[], target: string) => {
    const dataTransfer = await page.evaluateHandle(names => {
      const data = new DataTransfer();
      names.forEach(name => data.items.add(new File([`# ${name}`], name)));
      return data;
    }, names);
    await page.locator(target).dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
  };
  await drop(['First.md', 'Second.md'], '.reading-stage');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('First.md');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Second.md');
  await drop(['Third.md', 'Slides.ppt'], '[data-side=right]');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Third.md');
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('First.md');
  await expect(page.locator('.library-status')).toContainText('跳过 1 个文件');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.name === 'Third.md')?.filePath).toBe('D:\\Drop\\Third.md');
});

test('library creates one folder per dialog, even on simultaneous confirms', async ({ page }) => {
  await seed(page);
  for (const name of ['甲', '乙']) {
    await page.getByRole('button', { name: '新建或添加' }).click();
    await page.getByRole('menuitem', { name: '新建库内文件夹', exact: true }).click();
    await page.getByLabel('文件夹名称').fill(name);
    await page.getByRole('button', { name: '创建', exact: true }).evaluate(button => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect.poll(async () => (await readLibrary(page)).workspace?.folders.filter(f => f.name === name).length).toBe(1);
  }
});

type FolderFixture = {
  calls: { operation: string; path?: string; restoreToken?: string }[];
  open: () => void;
  resume?: () => void;
};
type FolderWindow = Window & { folderFixture: FolderFixture };

async function seedPathClaim(page: Page, when: string) {
  await installNativeSourceMock(page);
  await page.addInitScript(when => {
    const removed = when === 'undo';
    const a = removed ? 'D:/B/sub/leaf/Same.md' : 'D:/A/sub/leaf/Same.md';
    const b: NativeDocument = { name: 'same.md', content: '# B', filePath: 'd:\\b\\SUB\\Leaf\\same.md', fileKind: 'markdown', fileVersion: 'b1', encoding: 'utf-8', lineEnding: 'none', assetRoot: 'd:\\b\\SUB\\Leaf' };
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [
        { id: 'read', name: 'Reader.md', content: '# Reading', origin: '本地导入', addedAt: 1 },
        { id: 'a', name: 'Same.md', content: '# A', draft: removed ? undefined : 'A draft', origin: '本地导入', addedAt: 2, filePath: a, fileVersion: 'a1', assetRoot: a.slice(0, a.lastIndexOf('/')), fileKind: 'markdown', encoding: 'utf-8', lineEnding: 'none' },
      ],
      activeId: 'read',
      workspace: { folders: [], roots: removed ? [] : [{ id: 'old', path: 'D:/A' }], excludedPaths: ['D:/A/skip.md'], expanded: ['library', 'local', 'old'], sort: 'import' },
    }));
    const listeners = new Set<(event: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach(f => f({ data }));
    const sources = window.createNativeSourceMock({ emit, resolveDocument: request => request.path === b.filePath ? b : null });
    const fixture: FolderFixture = { calls: [], open: () => emit(sources.openDocument(b)) };
    Object.assign(window, { folderFixture: fixture, chrome: { webview: {
      addEventListener: (_: string, f: (event: { data: unknown }) => void) => listeners.add(f),
      removeEventListener: (_: string, f: (event: { data: unknown }) => void) => listeners.delete(f),
      postMessage(message: string) {
        if (sources.handle(message) || !message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        const { operation, path, requestId } = request;
        fixture.calls.push(request);
        const result = operation === 'stat' ? { filePath: path, exists: true, fileVersion: path === a ? 'a1' : 'b1' }
          : operation === 'scan-folder' ? { root: path, documents: [{ name: 'Same.md', filePath: a }], hidden: 0, complete: true, skipped: [] }
          : operation === 'pick-folder' ? { content: '', root: 'D:/B' }
          : operation === 'disconnect-folder' ? { content: '', restoreToken: 'token-' + path } : { content: '' };
        const failed = operation === 'restore-folder' && when === 'restore-fails';
        const reply = () => queueMicrotask(() => emit({ type: 'file-result', requestId, ok: !failed, result: failed ? null : result, error: failed ? { code: 'not-opened' } : null }));
        if (when === 'pick-folder' ? operation === 'pick-folder' : operation === 'disconnect-folder' && path === 'D:/A') fixture.resume = reply;
        else reply();
      },
    } } });
  }, when);
  await page.goto('/');
  await ensureLibrary(page);
}

test('removal undo protects the new owner of a reopened path', async ({ page }) => {
  await seedPathClaim(page, 'undo');
  await page.locator('[data-row-key="d:a"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除', exact: true }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.map(d => d.id)).toEqual(['read']);
  await page.evaluate(() => (window as unknown as FolderWindow).folderFixture.open());
  await expect.poll(async () => (await readLibrary(page)).imported.some(d => d.content === '# B')).toBe(true);
  const before = await readLibrary(page);
  const status = page.locator('output.library-status');
  await status.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(status).toContainText('撤销失败');
  await expect(page.locator('body')).toContainText('原文件已由其他文档使用');
  const identity = (docs: ReaderDocument[]) => docs.map(d => [d.id, d.filePath, d.content, d.draft]);
  expect(identity((await readLibrary(page)).imported)).toEqual(identity(before.imported));
});

for (const when of ['pick-folder', 'disconnect-folder', 'restore-fails']) {
  test('relocate refuses paths claimed by another document during ' + when, async ({ page }) => {
    await seedPathClaim(page, when);
    await page.locator('[data-row-key="old"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重新定位…', exact: true }).click();
    await page.waitForFunction(() => !!(window as unknown as FolderWindow).folderFixture.resume);
    await page.evaluate(() => (window as unknown as FolderWindow).folderFixture.open());
    await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.content === '# B')?.filePath).toBe('d:\\b\\SUB\\Leaf\\same.md');
    await page.evaluate(() => (window as unknown as FolderWindow).folderFixture.resume!());
    const calls = () => page.evaluate(() => (window as unknown as FolderWindow).folderFixture.calls);
    await expect.poll(calls).toContainEqual(expect.objectContaining({ operation: 'disconnect-folder', path: 'D:/B' }));
    if (when === 'pick-folder') expect(await calls()).not.toContainEqual(expect.objectContaining({ operation: 'disconnect-folder', path: 'D:/A' }));
    else expect(await calls()).toContainEqual(expect.objectContaining({ operation: 'restore-folder', path: 'D:/A', restoreToken: 'token-D:/A' }));
    expect(await calls()).not.toContainEqual(expect.objectContaining({ operation: 'scan-folder', path: 'D:/B' }));
    if (when === 'restore-fails') await expect.poll(async () => (await readLibrary(page)).workspace?.roots[0].accessLost).toBe(true);
    else await expect(page.locator('output.library-status')).toContainText('已关联其他文档');
    const after = await readLibrary(page);
    expect(after.workspace?.roots.map(r => r.path)).toEqual(['D:/A']);
    expect(after.workspace?.excludedPaths).toEqual(['D:/A/skip.md']);
    expect(after.imported.find(d => d.id === 'a')).toMatchObject({ filePath: 'D:/A/sub/leaf/Same.md', content: '# A', draft: 'A draft' });
    expect(after.imported.find(d => d.content === '# B')?.filePath).toBe('d:\\b\\SUB\\Leaf\\same.md');
  });
}

test('tags stay subtle, remember suggestions and allow selection to clear on empty space', async ({page}) => {
  await seed(page, true);
  await row(page, '研究/原文').click();
  await expect(row(page, 'Alpha.md')).toHaveAttribute('aria-level', '2');
  await row(page, 'Alpha.md').click({button:'right'});
  await page.getByRole('menuitem',{name:'属性',exact:true}).click();
  await expect(page.getByRole('dialog', { name: '属性', exact: true })).toContainText('尚未关联电脑上的原文件');
  await page.getByLabel('标签（逗号分隔）').fill('研究, 待复核');
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(row(page,'Alpha.md').locator('.library-tags')).toHaveText('研究 · 待复核');
  await row(page,'Beta.txt').click({button:'right'});
  await page.getByRole('menuitem',{name:'属性',exact:true}).click();
  await page.locator('.library-tag-choice').getByRole('button',{name:'待复核',exact:true}).click();
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(row(page,'Beta.txt').locator('.library-tags')).toHaveText('待复核');
  const tree = page.locator('.library-tree');
  await tree.dispatchEvent('click');
  await expect(page.locator('.library-row.selected')).toHaveCount(0);
  await page.reload();
  await row(page,'Beta.txt').click({button:'right'});
  await page.getByRole('menuitem',{name:'属性',exact:true}).click();
  await page.getByRole('button',{name:'从历史中删除 待复核',exact:true}).click();
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(row(page,'Alpha.md').locator('.library-tags')).toContainText('待复核');
});

test('unlinked properties offer association and path failures stay actionable without opening properties', async ({page}) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event:{data:unknown})=>void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    const linked: NativeDocument = { name: 'Linked.md', content: '# Disk', filePath: 'D:\\Linked.md', assetRoot: 'D:\\', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' };
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({ emit, resolveDocument: request => request.operation === 'relink-document' || request.path === linked.filePath ? linked : null, schedule: deliver => setTimeout(deliver, 0) });
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,listener:(event:{data:unknown})=>void)=>listeners.add(listener),
      removeEventListener:(_:string,listener:(event:{data:unknown})=>void)=>listeners.delete(listener),
      postMessage:(message:string)=>{
        if(sources().handle(message))return;
        if(!message.startsWith('file:'))return;
        const request=JSON.parse(message.slice(5));
        if(request.operation==='cancel-request')return;
        if(!['stat','show-file','copy-path'].includes(request.operation)){emit({type:'file-result',requestId:request.requestId,ok:false,result:null,error:{code:'unsupported-fixture-operation'}});return;}
        const result=request.operation==='stat'?{filePath:request.path,exists:true,fileVersion:'v1'}:{content:''};
        setTimeout(()=>listeners.forEach(listener=>listener({data:{type:'file-result',requestId:request.requestId,ok:request.operation!=='show-file',result:request.operation==='show-file'?null:result,error:request.operation==='show-file'?{code:'not-opened',message:'',recoveryPath:null}:null}})),0);
      },
    }}});
  });
  await seed(page);
  await row(page,'Alpha.md').click({button:'right'});
  await page.getByRole('menuitem',{name:'属性',exact:true}).click();
  await page.getByRole('dialog', { name: '属性', exact: true }).getByRole('button',{name:'重新关联文件',exact:true}).click();
  await expect(row(page,'Linked.md')).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='a')).toMatchObject({content:'# Disk',draft:'# Alpha',filePath:'D:\\Linked.md'});
  await row(page,'Linked.md').click({button:'right'});
  await page.getByRole('menuitem',{name:'在资源管理器中显示',exact:true}).click();
  await expect(page.getByRole('dialog', { name: '属性', exact: true })).toHaveCount(0);
  await expect(page.locator('.library-status').getByRole('button',{name:'重新关联文件',exact:true})).toBeVisible();
  await row(page,'Linked.md').click({button:'right'});
  await page.getByRole('menuitem',{name:'复制文件路径',exact:true}).click();
  await expect(page.locator('.library-status')).toContainText('路径已复制');
});

async function dropToRoot(page: Page, name: string) {
  const source = row(page, name);
  const tree = page.locator('.library-tree');
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer });
  await tree.dispatchEvent('dragover', { dataTransfer });
  await tree.dispatchEvent('drop', { dataTransfer });
  await source.dispatchEvent('dragend', { dataTransfer });
  await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.name === name)?.folderId).toBe('');
}

test('sorting is a labelled submenu and repeated movement feedback expires', async ({page}) => {
  await seed(page,true);
  await page.getByRole('button',{name:'更多资料库操作'}).click();
  await expect(page.getByRole('menuitemradio', { name: '文件名', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem',{name:'排序方式',exact:true}).click();
  await expect(page.getByRole('menuitemradio', { name: '文件名', exact: true })).toHaveCount(1);
  await page.getByRole('menuitemradio',{name:'文件名',exact:true}).click();
  await row(page,'研究/原文').click();
  await dropToRoot(page, 'Alpha.md');
  await expect(page.locator('.library-status')).toBeVisible();
  await expect(page.locator('.library-status')).toContainText('可撤销上一步操作', { timeout: 9000 });
  await dropToRoot(page, 'Beta.txt');
  await expect(page.locator('.library-status')).toBeVisible();
});

test('migration and backup preserve literal groups and reject directory cycles', () => {
  const input = docs.map((d) => ({ ...d, group: 'a/b' }));
  const migrated = migrateWorkspace(input);
  expect(migrated.workspace.folders).toHaveLength(1);
  expect(migrated.workspace.folders[0].name).toBe('a/b');
  expect(migrateWorkspace(migrated.documents, migrated.workspace)).toEqual(
    migrated,
  );
  expect(() =>
    validateWorkspace(
      {
        ...emptyWorkspace(),
        folders: [
          { id: 'a', name: 'A', parent: 'b' },
          { id: 'b', name: 'B', parent: 'a' },
        ],
      },
      [],
    ),
  ).toThrow('folder-cycle');
  let id = 0;
  const merged = mergeLibraryBackup(
    { imported: [], workspace: emptyWorkspace() },
    { imported: migrated.documents, workspace: migrated.workspace },
    () => `new-${++id}`,
  );
  expect(merged.imported[0].folderId).toBe(merged.workspace!.folders[0].id);
  validateWorkspace(merged.workspace, merged.imported);
  expect(merged.imported[0].tags).toEqual(['研究']);
  const repeated = mergeLibraryBackup(
    merged,
    { imported: migrated.documents, workspace: migrated.workspace },
    () => `new-${++id}`,
  );
  expect(repeated.workspace!.folders).toHaveLength(1);
});

test('folder scan shares identity, keeps drafts and detects external removal only after complete scans', () => {
  const existing = [
    { ...docs[0], filePath: 'D:\\资料\\Alpha.md', draft: '# Draft' },
  ];
  const next = mergeFolderScan(existing, {
    root: 'D:\\资料',
    documents: [
      { name: 'Alpha.md', filePath: 'd:/资料/alpha.md' },
      { name: 'New.md', filePath: 'D:\\资料\\New.md' },
    ],
    skipped: [],
    hidden: 2,
    complete: true,
  });
  expect(next).toHaveLength(2);
  expect(next[0].draft).toBe('# Draft');
  expect(next[0].id).toBe('a');
  expect(next[1].unloaded).toBe(true);
  const missing = mergeFolderScan(next, {
    root: 'D:\\资料',
    documents: [],
    skipped: [],
    hidden: 0,
    complete: true,
  });
  expect(missing[0].missing).toBe(true);
  expect(missing[0].draft).toBe('# Draft');
  const partial = mergeFolderScan(missing, { root: 'D:\\资料', documents: [], skipped: ['D:\\资料\\不可读'], hidden: 0, complete: false });
  expect(partial[0].missing).toBe(true);
  expect(partial[0].draft).toBe('# Draft');
  expect(mergeFolderScan(partial, { root: 'D:\\资料', documents: [{ name: 'Alpha.md', filePath: 'D:\\资料\\Alpha.md' }], skipped: [], hidden: 0, complete: false })[0].missing).toBe(false);
});

test('cleanup only changes selected records and keeps local exclusions stable across scans', () => {
  const workspace = { ...emptyWorkspace(), folders: [
    { id: 'parent', name: 'Parent', parent: '' },
    { id: 'child', name: 'Child', parent: 'parent' },
  ], roots: [{ id: 'root', path: 'D:\\Books' }] };
  const input = [
    { ...docs[0], folderId: 'child' },
    { ...docs[1], folderId: '' },
    { ...docs[1], id: 'local', filePath: 'D:\\Books\\Keep.md', libraryHidden: true },
  ];
  const change = applyLibraryRemoval(input, workspace, {
    documentIds: [], folderIds: ['parent'], rootIds: [], excludedPaths: [],
  });
  expect(change.documents.map(doc => [doc.id, doc.folderId])).toEqual([['a', ''], ['b', ''], ['local', undefined]]);
  expect(change.workspace.folders).toHaveLength(0);
  const hidden = applyLibraryRemoval(change.documents, change.workspace, {
    documentIds: ['local'], folderIds: [], rootIds: [], excludedPaths: ['D:\\Books\\Keep.md'],
  });
  expect(hidden.documents.map(doc => doc.id)).toEqual(['a', 'b']);
  expect(isExcludedPath('d:/books/KEEP.md', hidden.workspace.excludedPaths)).toBe(true);
  const scanned = mergeFolderScan(hidden.documents, {
    root: 'D:\\Books', documents: [{ name: 'Keep.md', filePath: 'D:\\Books\\Keep.md' }],
    skipped: [], hidden: 0, complete: true,
  }, hidden.workspace.excludedPaths);
  expect(scanned.map(doc => doc.id)).toEqual(['a', 'b']);
  validateWorkspace(hidden.workspace, hidden.documents);
});

test('backup merge keeps existing and imported local exclusions without duplicates', () => {
  const merged = mergeLibraryBackup(
    { imported: [], workspace: { ...emptyWorkspace(), excludedPaths: ['D:\\Books\\Hidden.md'] } },
    { imported: [], workspace: { ...emptyWorkspace(), excludedPaths: ['d:/books/hidden.md', 'D:\\Books\\Folder'] } },
    () => crypto.randomUUID(),
  );
  expect(merged.workspace?.excludedPaths).toEqual(['D:\\Books\\Hidden.md', 'D:\\Books\\Folder']);
  validateWorkspace(merged.workspace, merged.imported);
});

test('create, multi-select, move, rename and undo persist without the old form', async ({
  page,
}) => {
  await seed(page);
  await expect(page.getByText('整理与备份', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '新建或添加' }).click();
  await page
    .getByRole('menuitem', { name: '新建库内文件夹', exact: true })
    .click();
  await page.getByLabel('文件夹名称').fill('论文');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await row(page, 'Alpha.md').click();
  await row(page, 'Beta.txt').click({ modifiers: ['Control'] });
  await row(page, 'Beta.txt').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移到库内文件夹…', exact: true }).click();
  await page.getByRole('combobox', { name: /^目标文件夹/ }).selectOption({ label: '论文' });
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).imported.every(d => !!d.folderId)).toBe(true);
  if (await row(page, '论文').getAttribute('aria-expanded') === 'false') await row(page, '论文').click();
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  let saved = await readLibrary(page);
  expect(
    saved.imported.every((d) => d.folderId === saved.workspace!.folders[0].id),
  ).toBe(true);
  await row(page, 'Alpha.md').click();
  await row(page, 'Alpha.md').press('F2');
  await page.getByLabel('修改库内显示名', { exact: true }).fill('新的显示名');
  await page.getByLabel('修改库内显示名', { exact: true }).press('Enter');
  await expect(row(page, '新的显示名')).toBeVisible();
  await page
    .locator('.library-status')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect(row(page, 'Alpha.md')).toBeVisible();
  await page.reload();
  await expect(row(page, '论文')).toBeVisible();
  await expect(row(page, 'Alpha.md')).toBeVisible();
  saved = await readLibrary(page);
  expect(saved.imported[0].name).toBe('Alpha.md');
});

test('drag moves a document and removal can restore metadata with undo', async ({
  page,
}) => {
  await seed(page, true);
  await row(page, '研究/原文').click();
  await dropToRoot(page, 'Alpha.md');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  expect(
    (await readLibrary(page)).imported.find((d) => d.id === 'a')!.folderId,
  ).toBe('');
  await row(page, 'Alpha.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await expect(page.locator('.library-remove-dialog')).toContainText('1 篇文档');
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, 'Alpha.md')).toHaveCount(0);
  await page
    .locator('.library-status')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect(row(page, 'Alpha.md')).toBeVisible();
  expect(
    (await readLibrary(page)).imported.find((d) => d.id === 'a')!.favorite,
  ).toBe(true);
});

test('clear library requires confirmation, persists the chosen scope, and can be undone', async ({ page }) => {
  await seed(page, true);
  await page.getByRole('button', { name: '更多资料库操作' }).click();
  await page.getByRole('menuitem', { name: '清空我的资料库…' }).click();
  const dialog = page.locator('.library-remove-dialog');
  await expect(dialog).toContainText('移除 2 篇文档');
  await expect(dialog).toContainText('移除 1 个库内文件夹');
  await page.screenshot({ path: test.info().outputPath('clear-light.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.setViewportSize({ width: 480, height: 640 });
  await ensureLibrary(page);
  await page.getByRole('button', { name: '更多资料库操作' }).click();
  await page.getByRole('menuitem', { name: '清空我的资料库…' }).click();
  await expect(dialog).toBeVisible();
  await page.evaluate(() => { const shell = document.querySelector('main')!; shell.className = shell.className.replace(/theme-\S+/, 'theme-dark'); });
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(480);
  await expect(dialog.getByRole('button', { name: '取消' })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('clear-dark-narrow.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await ensureLibrary(page);
  expect((await readLibrary(page)).imported).toHaveLength(2);
  await page.getByRole('button', { name: '更多资料库操作' }).click();
  await page.getByRole('menuitem', { name: '清空我的资料库…' }).click();
  await dialog.getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, 'Alpha.md')).toHaveCount(0);
  await expect(row(page, 'Beta.txt')).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(0);
  await page.locator('.library-status').getByRole('button', { name: '撤销' }).click();
  await row(page, '研究/原文').click();
  await expect(row(page, 'Alpha.md')).toBeVisible();
  await expect.poll(async () => (await readLibrary(page)).imported.length).toBe(2);
  await page.reload();
  if (await row(page, '研究/原文').getAttribute('aria-expanded') === 'false') await row(page, '研究/原文').click();
  await expect(row(page, 'Beta.txt')).toBeVisible();
});

test('clear folder contents keeps the folder and leaves other records untouched', async ({ page }) => {
  await seed(page, true);
  await row(page, '研究/原文').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '清空文件夹内容…' }).click();
  const dialog = page.locator('.library-remove-dialog');
  await expect(dialog).toContainText('2 篇文档');
  await dialog.getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, '研究/原文')).toBeVisible();
  await expect(row(page, 'Alpha.md')).toHaveCount(0);
  const stored = await readLibrary(page);
  expect(stored.workspace?.folders).toHaveLength(1);
  expect(stored.imported).toHaveLength(0);
});

test('multi-selection removal leaves documents outside the selection untouched', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'a', name: 'A.md', content: '# A', origin: '本地导入', addedAt: 1 },
      { id: 'b', name: 'B.md', content: '# B', origin: '本地导入', addedAt: 2 },
      { id: 'c', name: 'C.md', content: '# C', origin: '本地导入', addedAt: 3 },
    ], activeId: 'a',
  })));
  await page.goto('/');
  await ensureLibrary(page);
  await row(page, 'A.md').click();
  await row(page, 'B.md').click({ modifiers: ['Control'] });
  await row(page, 'B.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await expect(page.locator('.library-remove-dialog')).toContainText('移除 2 篇文档');
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, 'C.md')).toBeVisible();
  await expect.poll(async () => (await readLibrary(page)).imported.map(doc => doc.id)).toEqual(['c']);
});

test('failed library write leaves the document and reading records intact', async ({ page }) => {
  await seed(page);
  await ensureLibrary(page);
  const before = await readLibrary(page);
  await ensureLibrary(page);
  await row(page, 'Alpha.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(IDBDatabase.prototype, 'transaction')!.value as IDBDatabase['transaction'];
    let failNext = true;
    IDBDatabase.prototype.transaction = function(storeNames, mode, options) {
      if (mode === 'readwrite' && failNext) { failNext = false; throw new Error('blocked-test-write'); }
      return Reflect.apply(original, this, [storeNames, mode, options]);
    };
  });
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(page.locator('.library-remove-dialog').getByRole('alert')).toBeVisible();
  await expect(row(page, 'Alpha.md')).toBeVisible();
  expect((await readLibrary(page)).imported.map(doc => doc.id)).toEqual(before.imported.map(doc => doc.id));
  await page.reload();
  await ensureLibrary(page);
  await expect(row(page, 'Alpha.md')).toBeVisible();
});

test('unsaved draft requires a choice and a cancelled save never removes it', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [{ id: 'draft', name: 'Draft.md', content: '# Saved', draft: '# Unsaved', origin: '本地导入', addedAt: 1 }],
    activeId: 'draft',
  })));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await ensureLibrary(page);
  await row(page, 'Draft.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  const dialog = page.locator('.library-remove-dialog');
  await expect(dialog.getByRole('button', { name: '保存后移除' })).toBeVisible();
  await dialog.getByRole('button', { name: '保存后移除' }).click();
  await expect(row(page, 'Draft.md')).toBeVisible();
  expect((await readLibrary(page)).imported[0].draft).toBe('# Unsaved');
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.reload();
  await ensureLibrary(page);
  await expect(row(page, 'Draft.md')).toBeVisible();
  await ensureLibrary(page);
  await row(page, 'Draft.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await dialog.getByRole('button', { name: '放弃草稿并移除' }).click();
  await expect(row(page, 'Draft.md')).toHaveCount(0);
  await ensureLibrary(page);
  await page.locator('.library-status').getByRole('button', { name: '撤销' }).click();
  await expect(row(page, 'Draft.md')).toBeVisible();
  expect((await readLibrary(page)).imported[0].draft).toBe('# Unsaved');
});

test('undo keeps edits made to a locally retained document after removal', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [{ id: 'linked', name: 'Linked.md', content: '# Saved', draft: '# Earlier draft',
      filePath: 'D:\\Books\\Linked.md', origin: '本地导入', sourceKind: 'local', addedAt: 1 }],
    activeId: 'linked',
    workspace: { folders: [], roots: [{ id: 'root', path: 'D:\\Books' }], expanded: ['library', 'local', 'root'], sort: 'import' },
  })));
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await ensureLibrary(page);
  await page.locator('[data-row-key="d:linked"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '放弃草稿并移除' }).click();
  await expect(page.locator('[data-row-key="d:linked"]')).toHaveCount(0);
  await expect(page.locator('[data-row-key="d:linked:root"]')).toBeVisible();
  await clickAction(page, '全文编辑');
  await page.locator('.ProseMirror').fill('# New draft');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('New draft');
  const revised = (await readLibrary(page)).imported[0].draft;
  await ensureLibrary(page);
  await page.locator('.library-status').getByRole('button', { name: '撤销' }).click();
  await expect(page.locator('[data-row-key="d:linked"]')).toBeVisible();
  expect((await readLibrary(page)).imported[0].draft).toBe(revised);
  await page.reload();
  await ensureLibrary(page);
  expect((await readLibrary(page)).imported[0].draft).toBe(revised);
});

test('library document menu offers one command per single or paired opening destination', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
      id: name, name: name + '.md', content: '# ' + name, origin: '本地导入', addedAt: index + 1,
    })),
    activeId: 'Alpha',
  })));
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Alpha');
  await ensureLibrary(page);
  const menu = page.getByRole('menu', { name: '资料库操作' });
  const item = (name: string | RegExp) => menu.getByRole('menuitem', { name, exact: true });
  await row(page, 'Gamma.md').click({ button: 'right' });
  await expect(item('打开')).toHaveCount(1);
  await expect(item('以单文档打开')).toHaveCount(0);
  await expect(item('加入双文档对照')).toHaveCount(0);
  await expect(item('在左侧打开')).toBeVisible();
  await expect(item('在右侧打开')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();

  const left = page.locator('[data-side=left] article h1');
  const right = page.locator('[data-side=right] article h1');
  await expect(left).toHaveText('Alpha');
  await expect(right).toHaveText('Beta');
  await ensureLibrary(page);
  await row(page, 'Gamma.md').click({ button: 'right' });
  await expect(item(/^打开：替换/)).toHaveCount(0);
  await expect(item(/^替换左篇：Alpha\.md/)).toHaveCount(1);
  await expect(item(/^替换右篇：Beta\.md/)).toHaveCount(1);
  await expect(item('以单文档打开')).toBeVisible();
  await page.screenshot({ path: info.outputPath('library-after.png') });
  await item(/^替换左篇：Alpha\.md/).click();
  await expect(left).toHaveText('Gamma');
  await expect(right).toHaveText('Beta');

  await ensureLibrary(page);
  await row(page, 'Alpha.md').click({ button: 'right' });
  await item(/^替换右篇：Beta\.md/).click();
  await expect(left).toHaveText('Gamma');
  await expect(right).toHaveText('Alpha');
  await ensureLibrary(page);
  await row(page, 'Gamma.md').click({ button: 'right' });
  await expect(item(/^进入左篇：Gamma\.md/)).toHaveCount(1);
  await expect(item(/^替换/)).toHaveCount(0);
  await item(/^进入左篇：Gamma\.md/).press('Enter');
  await expect(page.locator('.title-document-access')).toContainText('Gamma.md');
  await expect(right).toHaveText('Alpha');

  await ensureLibrary(page);
  await row(page, 'Gamma.md').click({ button: 'right' });
  await item('以单文档打开').click();
  await expect(page.getByRole('button', { name: '单文档视图', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('article h1')).toHaveText('Gamma');
});

test('removing a comparison side keeps the other side even when a third document is first', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [
      { id: 'third', name: 'Third.md', content: '# Third', origin: '本地导入', addedAt: 1 },
      { id: 'left', name: 'Left.md', content: '# Left', origin: '本地导入', addedAt: 2 },
      { id: 'right', name: 'Right.md', content: '# Right', origin: '本地导入', addedAt: 3 },
    ],
    activeId: 'left', positions: { left: { scrollTop: 0, percent: 25, updatedAt: 1 } },
  })));
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Left');
  await ensureLibrary(page);
  await row(page, 'Right.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '在右侧打开' }).click();
  await expect(page.locator('[data-side=left] article:visible h1')).toHaveText('Left');
  await expect(page.locator('[data-side=right] article:visible h1')).toHaveText('Right');
  await ensureLibrary(page);
  await row(page, 'Right.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(page.locator('.compare-pane:visible')).toHaveCount(0);
  await expect(page.locator('article:visible h1')).toHaveText('Left');
  const stored = await readLibrary(page);
  expect(stored.imported.map(doc => doc.id)).toEqual(['third', 'left']);
  expect(stored.activeId).toBe('left');
  expect(stored.positions?.left).toBeDefined();
});

test('unsupported and mixed imports report names without blank documents', async ({
  page,
}) => {
  await seed(page);
  await page.locator('input[type=file]').setInputFiles([
    {
      name: '汇报.pptx',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('ppt'),
    },
    { name: '支持.md', mimeType: 'text/plain', buffer: Buffer.from('# 支持') },
  ]);
  await expect(page.locator('.library-status')).toContainText(
    '已添加 1 个文件，跳过 1 个文件',
  );
  await page.getByRole('button', { name: '查看详情' }).click();
  await expect(page.getByRole('dialog', { name: '操作详情', exact: true })).toContainText('汇报.pptx');
  await page.getByRole('dialog', { name: '操作详情', exact: true }).getByRole('button', { name: '关闭', exact: true }).click();
  await expect(row(page, '支持.md')).toBeVisible();
  await expect(row(page, '汇报.pptx')).toHaveCount(0);
});

test('native folder add, lazy open, watcher refresh and explorer commands', async ({
  page,
}) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(e: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach((f) => f({ data }));
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({
      emit, schedule: deliver => setTimeout(deliver, 5),
      onRequest: request => (window as unknown as { __nativeCalls: unknown[] }).__nativeCalls.push(request),
      resolveDocument: request => request.path === 'D:\\资料\\子目录\\研究.md' ? { name: '研究.md', filePath: request.path, assetRoot: 'D:\\资料\\子目录', content: '# 本地研究', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' } : null,
    });
    Object.assign(window, {
      __nativeCalls: [],
      __nativeEmit: emit,
      __failDisconnect: false,
      chrome: {
        webview: {
          addEventListener: (_: string, f: (e: { data: unknown }) => void) =>
            listeners.add(f),
          removeEventListener: (_: string, f: (e: { data: unknown }) => void) =>
            listeners.delete(f),
          postMessage: (message: string) => {
            if (sources().handle(message)) return;
            if (!message.startsWith('file:')) return;
            const request = JSON.parse(message.slice(5));
            (
              window as unknown as { __nativeCalls: unknown[] }
            ).__nativeCalls.push(request);
            if (request.operation === 'cancel-request') return;
            if (!['pick-folder', 'disconnect-folder', 'scan-folder', 'stat', 'restore-folder', 'show-file', 'show-folder', 'copy-path', 'unwatch-folder', 'cancel-scan'].includes(request.operation)) { emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'unsupported-fixture-operation' } }); return; }
            const failDisconnect = request.operation === 'disconnect-folder' &&
              (window as unknown as { __failDisconnect: boolean }).__failDisconnect;
            const result =
              request.operation === 'pick-folder'
                ? { content: '', root: 'D:\\资料' }
                : request.operation === 'disconnect-folder'
                  ? { content: '', restoreToken: 'same-session-root-token' }
                : request.operation === 'scan-folder'
                  ? {
                      root: 'D:\\资料',
                      documents: [
                        {
                          name: '研究.md',
                          filePath: 'D:\\资料\\子目录\\研究.md',
                        },
                      ],
                      skipped: [],
                      hidden: 2,
                      complete: true,
                    }
                  : request.operation === 'stat'
                      ? { filePath: request.path, exists: true, fileVersion: 'v1' }
                      : { content: '' };
            setTimeout(
              () =>
                emit({
                  type: 'file-result',
                  requestId: request.requestId,
                  ok: !failDisconnect,
                  result: failDisconnect ? null : result,
                  error: failDisconnect ? { code: 'io-error', message: '', recoveryPath: null } : null,
                }),
              5,
            );
          },
        },
      },
    });
  });
  await page.goto('/');
  await ensureLibrary(page);
  await page.getByRole('button', { name: '新建或添加' }).click();
  await page.getByRole('menuitem', { name: '添加本地文件夹到工作区…' }).click();
  await expect(row(page, '子目录')).toBeVisible();
  await row(page, '子目录').click();
  await row(page, '研究.md').click();
  await expect(page.locator('article h1')).toHaveText('本地研究');
  await row(page, '研究.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '在资源管理器中显示' }).click();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as {
          __nativeCalls: { operation: string; path: string }[];
        }
      ).__nativeCalls.some(
        (r) =>
          r.operation === 'show-file' && r.path === 'D:\\资料\\子目录\\研究.md',
      ),
    ),
  ).toBe(true);
  await page.evaluate(() =>
    (
      window as unknown as { __nativeEmit: (data: unknown) => void }
    ).__nativeEmit({ type: 'folder-changed', root: 'D:\\资料' }),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __nativeCalls: { operation: string }[] }
          ).__nativeCalls.filter((r) => r.operation === 'scan-folder').length,
      ),
    )
    .toBeGreaterThan(1);
  await row(page, '研究.md').click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: '修改库内显示名', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('menuitem', { name: '从本地文件夹视图隐藏' }).click();
  await expect(page.locator('.library-remove-dialog')).toContainText('隐藏 1 个本地项目');
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, '研究.md')).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __nativeEmit: (data: unknown) => void }).__nativeEmit({ type: 'folder-changed', root: 'D:\\资料' }),
  );
  await expect.poll(async () => (await readLibrary(page)).workspace?.excludedPaths?.length).toBe(1);
  await page.reload();
  await expect(row(page, '研究.md')).toHaveCount(0);
  await page.getByRole('button', { name: '更多资料库操作' }).click();
  await page.getByRole('menuitem', { name: '恢复隐藏的本地项目…' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '恢复' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '完成' }).click();
  await expect(row(page, '子目录')).toBeVisible();
  if (await row(page, '子目录').getAttribute('aria-expanded') === 'false') await row(page, '子目录').click();
  await expect(row(page, '研究.md')).toBeVisible();
  await row(page, '子目录').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从本地文件夹视图隐藏' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(row(page, '子目录')).toHaveCount(0);
  await page.reload();
  await expect(row(page, '子目录')).toHaveCount(0);
  await page.getByRole('button', { name: '更多资料库操作' }).click();
  await page.getByRole('menuitem', { name: '恢复隐藏的本地项目…' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '恢复' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '完成' }).click();
  await expect(row(page, '子目录')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __failDisconnect: boolean }).__failDisconnect = true; });
  const nativeRoot = page.getByRole('treeitem', { name: '资料', exact: true });
  await nativeRoot.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '断开本地文件夹' }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(page.locator('.library-status')).toContainText('断开本地文件夹失败');
  await expect(nativeRoot).toBeVisible();
  expect((await readLibrary(page)).workspace?.roots).toHaveLength(1);
  await page.evaluate(() => { (window as unknown as { __failDisconnect: boolean }).__failDisconnect = false; });
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除' }).click();
  await expect(nativeRoot).toHaveCount(0);
  await page.locator('.library-status').getByRole('button', { name: '撤销' }).click();
  await expect(nativeRoot).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __nativeCalls: { operation: string }[] }).__nativeCalls.some(call => call.operation === 'restore-folder'))).toBe(true);
});

test('menus share theme and scrollbar style in all themes and narrow windows', async ({
  page,
}) => {
  await seed(page);
  for (const theme of THEMES) {
    await page.evaluate((theme) => {
      const shell = document.querySelector('main')!;
      shell.className = shell.className.replace(/theme-\S+/, 'theme-' + theme);
    }, theme);
    await page.setViewportSize({ width: 900, height: 700 });
    await row(page, 'Alpha.md').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: '资料库操作' });
    await expect(menu).toBeVisible();
    expect(
      await menu.evaluate((node) => ({
        scroll: getComputedStyle(node).scrollbarWidth,
        background: getComputedStyle(node).backgroundColor,
      })),
    ).toMatchObject({ scroll: 'thin' });
    const rect = await menu.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(700);
    await page.screenshot({ path: `work/governance/library/screenshots/menu-${theme}.png` });
    await page.keyboard.press('Escape');
  }
});

test('undoing a newly created folder keeps documents subsequently created inside it', async ({
  page,
}) => {
  await seed(page);
  await page.getByRole('button', { name: '新建或添加' }).click();
  await page
    .getByRole('menuitem', { name: '新建库内文件夹', exact: true })
    .click();
  await page.getByLabel('文件夹名称').fill('临时');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await row(page, '临时').click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: '新建 Markdown', exact: true })
    .click();
  await expect(page.locator('.ProseMirror')).toBeVisible();
  await ensureLibrary(page);
  await page
    .locator('.library-status')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect(row(page, '临时')).toHaveCount(0);
  await expect(row(page, 'Untitled.md')).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  expect(
    (await readLibrary(page)).imported.find((d) => d.name === 'Untitled.md')!
      .folderId,
  ).toBe('');
});

test('large local directory stays navigable without loading file bodies', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        imported: [
          {
            id: 'read',
            name: 'Read.md',
            content: '# Reading',
            origin: '本地导入',
            addedAt: 0,
          },
          ...Array.from({ length: 1200 }, (_, i) => ({
            id: `d${i}`,
            name: `file-${i}.md`,
            filePath: `D:\\Large\\file-${i}.md`,
            content: '',
            unloaded: true,
            libraryHidden: true,
            origin: '本地导入',
            addedAt: i + 1,
          })),
        ],
        activeId: 'read',
        workspace: {
          folders: [],
          roots: [{ id: 'root', path: 'D:\\Large' }],
          expanded: ['library', 'local', 'root'],
          sort: 'import',
        },
      }),
    ),
  );
  const start = Date.now();
  await page.goto('/');
  await ensureLibrary(page);
  await expect(page.locator('.library-row.doc-card')).toHaveCount(1201);
  const elapsed = Date.now() - start;
  test
    .info()
    .annotations.push({
      type: '1200-file-tree-ms',
      description: String(elapsed),
    });
  await row(page, 'Read.md').focus();
  await page.keyboard.press('End');
  await expect(row(page, 'file-1199.md')).toBeFocused();
  await expect(page.locator('article h1')).toHaveText('Reading');
  expect(
    (await readLibrary(page)).imported.filter((d) => d.unloaded),
  ).toHaveLength(1200);
  await page.screenshot({ path: 'work/governance/library/screenshots/large.png' });
});

test('dropping onto a local directory rejects disk writes and clears the drag overlay', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    activeId: '', imported: [],
    workspace: { folders: [], roots: [{ id: 'root', path: 'D:/Books' }], expanded: ['library', 'local'], sort: 'import' },
  })));
  await page.goto('/');
  await ensureLibrary(page);
  const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.items.add(new File(['# Example'], 'example.md')); return data; });
  await page.locator('main').dispatchEvent('dragenter', {dataTransfer:transfer});
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await page.locator('[data-row-key=local]').dispatchEvent('drop', {dataTransfer:transfer});
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await expect(page.locator('.library-status')).toContainText('此处暂不支持移动或复制本地文件');
  await expect(row(page,'example.md')).toHaveCount(0);
});

test('library menus fit high DPI and keep keyboard focus inside their window', async ({browser, baseURL}) => {
  const context = await browser.newContext({viewport:{width:900,height:700},deviceScaleFactor:1.5,baseURL});
  const page = await context.newPage(); await seed(page);
  await row(page,'Alpha.md').click({button:'right'});
  await page.keyboard.press('End'); await expect(page.getByRole('menuitem',{name:'属性',exact:true})).toBeFocused();
  await page.keyboard.press('Enter'); await expect(page.getByRole('dialog', { name: '属性', exact: true })).toBeVisible();
  expect(await page.locator('.library-task-dialog .task-dialog-body').evaluate(node=>getComputedStyle(node).scrollbarWidth)).toBe('thin');
  await page.screenshot({path:'work/governance/library/screenshots/high-dpi.png'}); await context.close();
});

test('root removal saves before disconnect and failed undo can retry the authorization token', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [{ id: 'root-doc', name: 'Draft.md', content: '# Saved', draft: '# New draft',
        filePath: 'D:\\Undo\\Draft.md', fileVersion: 'v1', assetRoot: 'D:\\Undo',
        encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown', libraryHidden: true,
        origin: '本地导入', sourceKind: 'local', addedAt: 1 }], activeId: 'root-doc',
      workspace: { folders: [], roots: [{ id: 'undo-root', path: 'D:\\Undo' }],
        expanded: ['library', 'local', 'undo-root'], sort: 'import', excludedPaths: [] },
    }));
    const listeners = new Set<(event: { data: unknown }) => void>();
    const calls: { operation: string; restoreToken?: string }[] = [];
    let token = 0;
    const state = { failSave: true, failRestore: true, calls };
    let disk: NativeDocument = { name: 'Draft.md', content: '# Saved', filePath: 'D:\\Undo\\Draft.md', assetRoot: 'D:\\Undo', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' };
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({ emit, resolveDocument: request => request.path === disk.filePath ? disk : null, schedule: deliver => setTimeout(deliver, 0), onRequest: request => calls.push({ operation: request.operation }) });
    Object.assign(window, { __rootUndo: state, chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (sources().handle(message)) return;
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        calls.push(request);
        if (request.operation === 'cancel-request') return;
        if (!['save', 'stat', 'scan-folder', 'disconnect-folder', 'restore-folder', 'unwatch-folder', 'cancel-scan'].includes(request.operation)) { emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'unsupported-fixture-operation' } }); return; }
        const failed = request.operation === 'save' && state.failSave || request.operation === 'restore-folder' && state.failRestore;
        let result: unknown = request.operation === 'save'
          ? { ...disk, content: request.content, fileVersion: 'v2' }
          : request.operation === 'stat' ? { filePath: request.path, exists: true, fileVersion: disk.fileVersion }
          : request.operation === 'scan-folder' ? { root: request.path, documents: [{ name: 'Draft.md', filePath: 'D:\\Undo\\Draft.md' }], skipped: [], hidden: 0, complete: true }
          : request.operation === 'disconnect-folder' ? { content: '', restoreToken: `undo-token-${++token}` }
          : { content: '' };
        if (request.operation === 'save' && !failed) {
          const saved: NativeDocument = { ...disk, content: request.content, fileVersion: 'v2' };
          try { result = sources().savedDocument(request, saved); }
          catch (error) { setTimeout(() => emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: error instanceof Error ? error.message : 'source-invalid-request', message: '', recoveryPath: null } }), 0); return; }
          disk = saved;
        }
        setTimeout(() => listeners.forEach(listener => listener({ data: {
          type: 'file-result', requestId: request.requestId, ok: !failed, result: failed ? null : result,
          error: failed ? { code: 'io-error', outputOutcome: 'not-committed', message: '', recoveryPath: null } : null,
        } })), 0);
      },
    } } });
  });
  await page.goto('/');
  await ensureLibrary(page);
  const root = page.locator('[data-row-key="undo-root"]');
  await root.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '断开本地文件夹' }).click();
  const dialog = page.locator('.library-remove-dialog');
  await dialog.getByRole('button', { name: '保存后移除' }).click();
  await expect(root).toBeVisible();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __rootUndo: { calls: { operation: string }[] } }).__rootUndo.calls.some(call => call.operation === 'disconnect-folder'))).toBe(false);
  expect((await readLibrary(page)).imported[0].draft).toBe('# New draft');
  await page.evaluate(() => { (window as unknown as { __rootUndo: { failSave: boolean } }).__rootUndo.failSave = false; });
  await dialog.getByRole('button', { name: '保存后移除' }).click();
  await expect(root).toHaveCount(0);
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __rootUndo: { calls: { operation: string }[] } }).__rootUndo.calls.some(call => call.operation === 'disconnect-folder'),
  )).toBe(true);
  const operations = await page.evaluate(() => (window as unknown as { __rootUndo: { calls: { operation: string }[] } }).__rootUndo.calls.map(call => call.operation));
  expect(operations.lastIndexOf('save')).toBeLessThan(operations.indexOf('disconnect-folder'));
  const undo = page.locator('.library-status').getByRole('button', { name: '撤销', exact: true });
  await undo.click();
  await expect(page.locator('.library-status')).toContainText('撤销失败，请重试');
  await expect(root).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { __rootUndo: { failRestore: boolean } }).__rootUndo.failRestore = false; });
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(IDBDatabase.prototype, 'transaction')!.value as IDBDatabase['transaction'];
    let failNext = true;
    IDBDatabase.prototype.transaction = function(storeNames, mode, options) {
      if (mode === 'readwrite' && failNext) { failNext = false; throw new Error('blocked-undo-write'); }
      return Reflect.apply(original, this, [storeNames, mode, options]);
    };
  });
  await undo.click();
  await expect(page.locator('.library-status')).toContainText('撤销失败，请重试');
  await expect(root).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __rootUndo: { calls: { operation: string }[] } }).__rootUndo.calls.filter(call => call.operation === 'disconnect-folder').length)).toBe(2);
  await undo.click();
  await expect(root).toBeVisible();
  await expect.poll(async () => (await readLibrary(page)).workspace?.roots?.length).toBe(1);
  expect((await readLibrary(page)).imported[0].content).toBe('# New draft');
  const tokens = await page.evaluate(() => (window as unknown as { __rootUndo: { calls: { operation: string; restoreToken?: string }[] } }).__rootUndo.calls.filter(call => call.operation === 'restore-folder').map(call => call.restoreToken));
  expect(tokens).toEqual(['undo-token-1', 'undo-token-1', 'undo-token-2']);
});
