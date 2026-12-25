import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

const a = 'D:/甲/资料', b = 'D:/乙/资料', moved = 'D:/新位置/资料';
type Request = { requestId: string; operation: string; path?: string };
declare global {
  interface Window {
    __folderRecovery: {
      calls: Request[]; codes: Record<string, string | undefined>; skipped: Record<string, string[]>;
      files: Record<string, string[]>; holdScan?: string; pending: Request[]; pick: string; pickCode?: string;
      finish: () => void;
    };
  }
}

type PairedFolders = { a: string; b: string; contents: string[] };

async function fixture(page: Page, nested = false, locale = 'zh-CN', pair?: PairedFolders) {
  await installNativeSourceMock(page);
  await page.addInitScript(({ a, b, moved, nested, locale, contents }) => {
    const docs = contents ? [a,b].map((root,i) => ({
      id: i ? 'beta' : 'alpha', name:'同名.md', filePath:root + '/同名.md', assetRoot:root,
      content:contents[i], draft:i ? '# 乙人工稿' : '# 甲人工稿', folderId:i ? 'to' : 'from',
      fileVersion:'v1', origin:'本地导入', addedAt:i+1,
    })) : [
      { id: 'alpha', name: 'Alpha.md', filePath: a + '/Alpha.md', content: '# 甲正文', draft: '# 甲人工稿', assetRoot: a, fileVersion: 'v1', origin: '本地导入', addedAt: 1 },
      { id: 'beta', name: 'Beta.md', filePath: b + '/Beta.md', content: '# 乙正文', draft: '# 乙人工稿', assetRoot: b, fileVersion: 'v1', origin: '本地导入', addedAt: 2 },
      ...(nested ? [{ id: 'nested-doc', name: 'Shared.md', filePath: a + '/子目录/Shared.md', content: '# 共享正文', draft: '# 共享人工稿', assetRoot: a + '/子目录', fileVersion: 'v1', origin: '本地导入', addedAt: 3 }] : []),
    ];
    const folders = contents ? [{id:'from',name:'待整理',parent:''},{id:'to',name:'归档',parent:''}] : [];
    const tabSession = contents ? {left:{tabs:[{id:'alpha'},{id:'beta'}],current:0}} : undefined;
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: docs, activeId: 'alpha', tabSession, settings: { locale }, workspace: {
      folders, roots: [{ id: 'root-a', path: a }, { id: 'root-b', path: b }, ...(nested ? [{ id: 'root-nested', path: a + '/子目录' }] : [])],
      expanded: ['library', 'local', 'root-a', 'root-b', 'root-nested', ...folders.map(f=>f.id)], sort: 'import',
      excludedPaths: [a + '/隐藏.md', b + '/隐藏.md', ...(nested ? [a + '/子目录/排除.md'] : [])],
    } }));
    const listeners = new Set<(event: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    const control = window.__folderRecovery = {
      calls: [] as Request[], codes: { [a]: 'not-found' } as Record<string, string | undefined>, skipped: { [b]: [b + '/未能读取'] },
      files: { [a]: ['Alpha.md', '隐藏.md', ...(nested ? ['子目录/Shared.md', '子目录/排除.md'] : [])], [b]: ['Beta.md', '隐藏.md'], [moved]: ['Alpha.md', '隐藏.md', ...(nested ? ['子目录/Shared.md', '子目录/排除.md'] : [])], [a + '/子目录']: ['Shared.md', '排除.md'] },
      pending: [] as Request[], pick: moved, finish: () => {},
    } as Window['__folderRecovery'];
    if (contents) {
      control.codes = {};
      control.skipped = {};
      control.files = { [a]: ['同名.md'], [b]: ['同名.md'] };
    }
    const respond = (request: Request) => {
      const code = request.operation === 'pick-folder' ? control.pickCode : request.operation === 'scan-folder' ? control.codes[request.path!] : undefined;
      const result = request.operation === 'scan-folder' ? { root: request.path, documents: (control.files[request.path!] ?? []).map(name => ({ name: name.split('/').at(-1), filePath: request.path + '/' + name })), skipped: control.skipped[request.path!] ?? [], hidden: 2, complete: !control.skipped[request.path!]?.length }
        : request.operation === 'pick-folder' ? { root: control.pick, content: '' }
        : request.operation === 'disconnect-folder' ? { content: '', restoreToken: 'fixture-token' }
        : request.operation === 'stat' ? { filePath: request.path, exists: true, fileVersion: 'v1' } : { content: '' };
      emit({ type: 'file-result', requestId: request.requestId, ok: !code, result: code ? null : result, error: code ? { code, message: '', recoveryPath: null } : null });
    };
    control.finish = () => { for (const request of control.pending.splice(0)) respond(request); };
    let sourceMock: NativeSourceMock;
    const sources = () => sourceMock ??= window.createNativeSourceMock({ emit, schedule: deliver => setTimeout(deliver, 5), resolveDocument: request => {
      const doc = docs.find(doc => doc.filePath === request.path);
      return doc ? { name: doc.name, content: doc.content, filePath: doc.filePath, assetRoot: doc.assetRoot, fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' } : null;
    } });
    Object.assign(window, { chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        if (contents && wire.startsWith('source:')) {
          const request = JSON.parse(wire.slice(7)) as Request;
          if (request.path || request.operation === 'read-document' || request.operation === 'relink-document') control.calls.push(request);
        }
        if (sources().handle(wire) || !wire.startsWith('file:')) return;
        const request = JSON.parse(wire.slice(5)) as Request; control.calls.push(request);
        if (request.operation === 'cancel-request') return;
        if (request.operation === 'scan-folder' && request.path === control.holdScan) { control.pending.push(request); return; }
        if (request.operation === 'cancel-scan') {
          for (const pending of control.pending.filter(pending => pending.path === request.path)) emit({ type: 'file-result', requestId: pending.requestId, ok: false, result: null, error: { code: 'cancelled', message: '', recoveryPath: null } });
          control.pending = control.pending.filter(pending => pending.path !== request.path);
        }
        setTimeout(() => respond(request), 10);
      },
    } } });
  }, { a:pair?.a ?? a, b:pair?.b ?? b, moved, nested, locale, contents:pair?.contents });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (!await page.locator('[data-row-key="root-a"]').isVisible()) await page.locator('#library-trigger').click();
  if (pair) {
    await expect.poll(async () => (await readLibrary(page)).imported.map(doc=>doc.missing)).toEqual([false,false]);
    return;
  }
  await expect(page.locator('[data-row-key="root-a"] .library-folder-error')).toBeVisible();
  await expect(page.locator('[data-row-key="root-b"] .library-folder-error')).toBeVisible();
}
const issue = (page: Page, id: string) => page.locator(`[data-row-key="${id}"] .library-folder-error`);
const dialog = (page: Page) => page.getByRole('dialog', { name: '文件夹状态', exact: true });
const close = (page: Page) => dialog(page).getByRole('button', { name: '关闭', exact: true }).last().click();

test('05-07 / 06-02 · 同名稿移动后仅甲根暂失联，刷新保留身份、草稿和原件字节', async ({page}, info) => {
  const roots = ['甲','乙'].map(name => info.outputPath(name,'资料').replaceAll('\\','/'));
  const paths = roots.map(root => root + '/同名.md');
  const bytes = [Buffer.from('# 甲正文\n'), Buffer.from('# 乙正文\n\n尾行')];
  for (const [i,root] of roots.entries()) {
    await fs.mkdir(root,{recursive:true});
    await fs.writeFile(paths[i],bytes[i],{flag:'wx'});
  }
  const contents = await Promise.all(paths.map(file => fs.readFile(file,'utf8')));
  await fixture(page,false,'zh-CN',{a:roots[0],b:roots[1],contents});
  const row = (key:string) => page.locator(`[data-row-key="${key}"]`);
  const alpha = row('d:alpha'), beta = row('d:beta');
  const before = await readLibrary(page);
  const calls = () => page.evaluate(() => window.__folderRecovery.calls.map(({operation,path})=>[operation,path]));
  const start = (await calls()).length;
  await expect(alpha.locator('.library-source')).toHaveText('甲/资料');
  await expect(beta.locator('.library-source')).toHaveText('乙/资料');
  await alpha.press('Space');
  await expect(alpha).toHaveAttribute('aria-selected','true');
  await alpha.dragTo(row('root-b'));
  await expect(alpha).toHaveAttribute('aria-selected','true');
  expect((await readLibrary(page)).imported.map(doc=>doc.folderId)).toEqual(['from','to']);
  await alpha.dragTo(row('to'));
  await page.getByRole('button',{name:'保留同名资料',exact:true}).click();
  await expect.poll(async () => (await readLibrary(page)).imported.map(doc=>doc.folderId)).toEqual(['to','to']);
  await expect(alpha).toHaveAttribute('aria-current','true');
  await expect(page.locator('.malo-tab[data-current=true]')).toHaveAttribute('data-document','alpha');

  await page.evaluate(root => { window.__folderRecovery.codes[root] = 'not-found'; }, roots[0]);
  await row('root-a').click({button:'right'});
  await page.getByRole('menuitem',{name:'刷新',exact:true}).click();
  await issue(page,'root-a').click();
  await expect(dialog(page).locator('.folder-recovery-path')).toHaveText(roots[0]);
  await expect(dialog(page)).toContainText('原文件夹已移动或删除');
  await expect(issue(page,'root-b')).toHaveCount(0);
  await close(page);
  await expect(page.locator('article:visible h1')).toHaveText('甲人工稿');
  await expect(alpha.locator('.doc-open')).toHaveAttribute('title',paths[0]);
  await expect(beta.locator('.doc-open')).toHaveAttribute('title',paths[1]);
  await issue(page,'root-a').click();
  await page.evaluate(root => { window.__folderRecovery.codes[root] = undefined; }, roots[0]);
  await dialog(page).getByRole('button',{name:'刷新',exact:true}).click();
  await expect(dialog(page)).toContainText('此文件夹已恢复');
  await close(page);
  await expect(issue(page,'root-a')).toHaveCount(0);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const after = await readLibrary(page);
  expect(after.workspace?.roots).toEqual(before.workspace?.roots);
  expect(after.workspace?.excludedPaths).toEqual(before.workspace?.excludedPaths);
  expect(after.tabSession).toEqual(before.tabSession);
  expect(after.activeId).toBe('alpha');
  expect(after.imported.map(({id,filePath,folderId,content,draft})=>({id,filePath,folderId,content,draft}))).toEqual([
    {id:'alpha',filePath:paths[0],folderId:'to',content:contents[0],draft:'# 甲人工稿'},
    {id:'beta',filePath:paths[1],folderId:'to',content:contents[1],draft:'# 乙人工稿'},
  ]);
  await expect(page.locator('.malo-tab[data-current=true]')).toHaveAttribute('data-document','alpha');
  await expect(row('d:alpha:root-a')).toHaveCount(1);
  await expect(row('d:beta:root-b')).toHaveCount(1);
  expect((await calls()).slice(start)).toEqual([['scan-folder',roots[0]],['scan-folder',roots[0]]]);
  for (const [i,file] of paths.entries()) expect(await fs.readFile(file)).toEqual(bytes[i]);
});

test('folder errors have scoped details, keyboard access, retry/cancel and preserve drafts', async ({ page }) => {
  await fixture(page);
  const before = await readLibrary(page);
  await issue(page, 'root-b').focus(); await page.keyboard.press('Enter');
  await expect(dialog(page)).toContainText(b + '/未能读取');
  await expect(dialog(page)).not.toContainText('原文件夹已移动');
  await fs.mkdir('output/2026-10-26-folder-recovery', { recursive: true });
  await page.screenshot({ path: 'output/2026-10-26-folder-recovery/partial-wide.png' });
  await close(page); await issue(page, 'root-a').click();
  await expect(dialog(page)).toContainText('原文件夹已移动或删除');
  await expect(dialog(page)).not.toContainText(b + '/未能读取');
  await page.evaluate(a => { window.__folderRecovery.holdScan = a; }, a);
  const callsBefore = await page.evaluate(() => window.__folderRecovery.calls.filter(call => call.operation === 'scan-folder').length);
  await dialog(page).getByRole('button', { name: '刷新', exact: true }).dblclick();
  await expect(dialog(page).getByRole('button', { name: '取消扫描', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__folderRecovery.calls.filter(call => call.operation === 'scan-folder').length)).toBe(callsBefore + 1);
  await dialog(page).getByRole('button', { name: '取消扫描', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: '刷新', exact: true })).toBeEnabled();
  await page.evaluate(a => { window.__folderRecovery.holdScan = undefined; window.__folderRecovery.codes[a] = 'access-denied'; }, a);
  await dialog(page).getByRole('button', { name: '刷新', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('没有权限');
  await page.evaluate(a => { window.__folderRecovery.codes[a] = undefined; }, a);
  await dialog(page).getByRole('button', { name: '刷新', exact: true }).click();
  await expect(dialog(page)).toContainText('此文件夹已恢复');
  await close(page);
  await expect(issue(page, 'root-a')).toHaveCount(0);
  await issue(page, 'root-b').click();
  await expect(dialog(page)).toContainText(b + '/未能读取');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(dialog(page).getByRole('button', { name: '刷新', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'output/2026-10-26-folder-recovery/partial-narrow.png' });
  const after = await readLibrary(page);
  expect(after.imported.map(doc => [doc.id, doc.content, doc.draft, doc.filePath])).toEqual(before.imported.map(doc => [doc.id, doc.content, doc.draft, doc.filePath]));
  expect(after.workspace?.excludedPaths).toEqual(before.workspace?.excludedPaths);
});

test('relocating from the error preserves cancellation, root identity, drafts and exclusions', async ({ page }) => {
  await fixture(page);
  const before = await readLibrary(page);
  await page.evaluate(() => { window.__folderRecovery.pickCode = 'cancelled'; });
  await issue(page, 'root-a').click(); await dialog(page).getByRole('button', { name: '重新定位…', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__folderRecovery.calls.filter(call => call.operation === 'pick-folder').length)).toBe(1);
  expect((await readLibrary(page)).workspace).toEqual(before.workspace);
  await page.evaluate(() => { window.__folderRecovery.pickCode = undefined; });
  await issue(page, 'root-a').click(); await dialog(page).getByRole('button', { name: '重新定位…', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).workspace?.roots.find(root => root.id === 'root-a')?.path).toBe(moved);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const after = await readLibrary(page);
  expect(after.imported.map(doc => [doc.id, doc.content, doc.draft])).toEqual(before.imported.map(doc => [doc.id, doc.content, doc.draft]));
  expect(after.imported.find(doc => doc.id === 'alpha')?.filePath).toBe(moved + '/Alpha.md');
  expect(after.imported.find(doc => doc.id === 'beta')?.filePath).toBe(b + '/Beta.md');
  expect(after.workspace?.excludedPaths).toEqual([moved + '/隐藏.md', b + '/隐藏.md']);
  expect(after.imported.some(doc => doc.name === '隐藏.md')).toBe(false);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'alpha')?.draft).toBe('# 甲人工稿');
});

test('a removed root rejects its late scan result', async ({ page }) => {
  await fixture(page);
  await issue(page, 'root-a').click();
  await page.evaluate(a => { window.__folderRecovery.holdScan = a; }, a);
  await dialog(page).getByRole('button', { name: '刷新', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: '取消扫描', exact: true })).toBeVisible();
  await close(page);
  await page.locator('[data-row-key="root-a"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '断开本地文件夹', exact: true }).click();
  await page.locator('.library-remove-dialog').getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(page.locator('[data-row-key="root-a"]')).toHaveCount(0);
  await page.evaluate(a => { window.__folderRecovery.codes[a] = undefined; window.__folderRecovery.files[a] = ['Late.md']; window.__folderRecovery.finish(); }, a);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const state = await readLibrary(page);
  expect(state.imported.some(doc => doc.name === 'Late.md')).toBe(false);
  expect(state.imported.find(doc => doc.id === 'alpha')?.draft).toBe('# 甲人工稿');
});

test('relocating a parent keeps nested root identities and both exclusion locations', async ({ page }) => {
  await fixture(page, true);
  await issue(page, 'root-a').click(); await dialog(page).getByRole('button', { name: '重新定位…', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).workspace?.roots.find(root => root.id === 'root-a')?.path).toBe(moved);
  const state = await readLibrary(page);
  expect(state.imported.find(doc => doc.id === 'nested-doc')).toMatchObject({ filePath: a + '/子目录/Shared.md', draft: '# 共享人工稿' });
  expect(state.workspace?.roots.find(root => root.id === 'root-nested')?.path).toBe(a + '/子目录');
  expect(state.workspace?.excludedPaths).toEqual([moved + '/隐藏.md', b + '/隐藏.md', a + '/子目录/排除.md', moved + '/子目录/排除.md']);
  expect(state.imported.some(doc => doc.name === '排除.md')).toBe(false);
});

test('folder recovery uses the selected language and keeps narrow actions reachable', async ({ page }) => {
  await fixture(page, false, 'en');
  await issue(page, 'root-b').click();
  const status = page.getByRole('dialog', { name: 'Folder status', exact: true });
  await expect(status).toContainText('Locations that could not be read');
  await expect(status).toContainText('These actions do not move or delete files on disk.');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(status.getByRole('button', { name: 'Refresh', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'output/2026-10-26-folder-recovery/partial-narrow-en.png' });
});
