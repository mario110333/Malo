import { compareWith, focusPane } from './support/malo';
import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import type { NativeDocument } from '../lib/native-file-contract';
import { readLibrary } from './support/storage';

type ReturnBridge = { activate(): void; writes: number; aiRequests: number; settingsActions: string[] };
type ReturnWindow = Window & { taskReturnBridge: ReturnBridge };
const moduleUrl = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');

test.beforeEach(({ page }) => page.on('pageerror', error => { throw error; }));

test('right whole-document AI returns to its own view when both panes started with one draft', async ({page}) => {
  const before = await setup(page, false);
  await compareWith(page,'left-task',true);
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await expect(right).toHaveAttribute('data-find-document', 'left-task');
  await focusPane(page,'right');
  await right.getByRole('button', {name:'全文 AI', exact:true}).click();
  const panel = page.locator('.selection-ai-panel');
  await panel.getByRole('button', {name:'配置 AI 服务', exact:true}).click();
  await expect(page.locator('.settings-window')).toBeVisible();
  await page.evaluate(() => (window as unknown as ReturnWindow).taskReturnBridge.activate());
  await expect(right).not.toHaveAttribute('data-find-document', 'left-task');
  await page.locator('.settings-window').getByRole('button', {name:'取消', exact:true}).click();
  await expect(right).toHaveAttribute('data-find-document', 'left-task');
  await expect(left).toHaveAttribute('data-find-document', 'left-task');
  await expect(right.getByRole('button', {name:'收起全文 AI', exact:true})).toBeVisible();
  await expect(panel).toBeVisible();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'left-task')?.draft)
    .toBe(before.imported.find(doc => doc.id === 'left-task')?.draft);
  expect(await page.evaluate(() => {
    const bridge = (window as unknown as ReturnWindow).taskReturnBridge;
    return [bridge.writes, bridge.aiRequests];
  })).toEqual([0,0]);
});

async function setup(page: Page, original: boolean, desktop = true) {
  await installNativeSourceMock(page);
  await page.addInitScript(desktop => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const disk: NativeDocument = { name: '外部激活.md', filePath: 'D:/task-return-activated.md', assetRoot: 'D:/', content: '# 外部激活\n\n独立正文。', fileVersion: 'external-v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' };
    const emit = (data: unknown) => queueMicrotask(() => listeners.forEach(listener => listener({ data } as MessageEvent)));
    const source: NativeSourceMock = window.createNativeSourceMock({ emit, resolveDocument: () => disk });
    const state: ReturnBridge = { writes: 0, aiRequests: 0, settingsActions: [], activate: () => emit(source.openDocument(disk)) };
    const bridge = {
      addEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage(message: string) {
        if (message.startsWith('source:')) { source.handle(message); return; }
        if (message.startsWith('update:') || message.startsWith('shell-integration:')) {
          const channel = message.split(':', 1)[0];
          const { operation, requestId } = JSON.parse(message.slice(channel.length + 1));
          state.settingsActions.push(channel + ':' + operation);
          emit({ type: channel + '-result', requestId, error: channel === 'update' ? 'source-not-configured' : 'access-denied' });
          return;
        }
        if (message.startsWith('file:')) {
          const request = JSON.parse(message.slice(5));
          if (['save', 'save-as'].includes(request.operation)) state.writes++;
          emit({ type: 'file-result', requestId: request.requestId, ok: true, result: request.operation === 'stat' ? { filePath: disk.filePath, exists: true, fileVersion: disk.fileVersion } : disk });
        }
        if (message.startsWith('ai:')) {
          const request = JSON.parse(message.slice(3));
          if (request.operation === 'request') state.aiRequests++;
          emit({ type: 'ai-result', requestId: request.requestId, ok: true, result: { configured: false, config: null, credentialStorage: 'windows-protected' } });
        }
      },
    };
    Object.assign(window, { taskReturnBridge: state });
    if (desktop) Object.assign(window, { chrome: { webview: bridge } });
  }, desktop);
  await page.route('**/__task_return_seed__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated task return</title>' }));
  await page.goto('/__task_return_seed__');
  await page.evaluate(async ({ storageUrl, fixtureUrl, original }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const fixture = await (await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/main-library-fixture')).mainLibraryFixture();
    if (!original) fixture.snapshot.imported = [];
    fixture.snapshot.imported.push(
      { id: 'left-task', name: '左侧保留.md', content: '# 左侧\n\n左侧原文。', draft: '# 左侧\n\n左侧人工草稿保留。', origin: '本地导入', addedAt: 2 },
      { id: 'right-task', name: '右侧任务.md', content: '# 右侧\n\n右侧原文。', draft: '# 右侧\n\n右侧人工草稿保留。', origin: '本地导入', addedAt: 3 },
    );
    fixture.snapshot.activeId = original ? 'material-1' : 'left-task';
    const storage = new ReaderStorage(); await storage.load();
    await storage.saveWithResources(fixture.snapshot, original ? fixture.resources : []); storage.close();
  }, { storageUrl: moduleUrl('lib/reader-storage.ts'), fixtureUrl: moduleUrl('tests/support/main-library-fixture.ts'), original });
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  return readLibrary(page);
}

async function openRecognitionSettings(page: Page) {
  await page.locator('.malo-proof-slot').getByRole('button', {name:'原件', exact:true}).click();
  await page.getByRole('button', {name:'本地识别', exact:true}).click();
  const task = page.getByRole('dialog', { name: '识别原件', exact: true });
  await task.getByRole('button', { name: '检查本地组件', exact: true }).click();
  await expect(page.getByRole('region', { name: '文档增强', exact: true })).toBeVisible();
  return task;
}

test('recognition settings returns to its fixed original after native activation changes the current document', async ({ page }) => {
  const before = await setup(page, true);
  const task = await openRecognitionSettings(page);
  await page.evaluate(() => (window as unknown as ReturnWindow).taskReturnBridge.activate());
  await expect.poll(async () => (await readLibrary(page)).activeId).not.toBe('material-1');
  await expect(page.locator('.settings-window')).toBeVisible();
  await page.locator('.settings-window').getByRole('button', { name: '返回原任务', exact: true }).click();
  await expect(task).toBeVisible(); await expect(task).toContainText('校订讲义');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-find-document', 'material-1');
  await expect(task.getByLabel('识别页码')).toHaveValue('1');
  const after = await readLibrary(page);
  expect(after.imported.find(doc => doc.id === 'material-1')?.structured?.working?.content).toEqual(before.imported[0].structured?.working?.content);
  expect(after.imported.find(doc => doc.id === 'material-1')?.recognition).toEqual(before.imported[0].recognition);
  expect(after.imported.find(doc => doc.id === 'left-task')?.draft).toBe(before.imported.find(doc => doc.id === 'left-task')?.draft);
  expect(await page.evaluate(() => { const state = (window as unknown as ReturnWindow).taskReturnBridge; return [state.writes, state.aiRequests]; })).toEqual([0, 0]);
  expect(page.workers()).toHaveLength(0);
});

test('15-09 网页端更新不可用，前往后将焦点交给说明而非失效按钮', async ({page}) => {
  await setup(page, true, false);
  await openRecognitionSettings(page);
  const section = page.getByRole('region', {name:'文档增强',exact:true});
  await section.locator('summary').click();
  await section.getByRole('button', {name:'前往软件更新'}).click();
  const update = page.getByRole('region', {name:'软件更新'});
  await expect(update).toBeFocused();
  await expect(update).toContainText('软件更新检查仅在 Windows 桌面版中可用。');
  await expect(update.getByRole('button', {name:'检查更新', exact:true})).toBeDisabled();
});

test('15-08 缺组件后查看手动更新说明和关联错误，回到原识别任务，不擅自下载、修复或发送', async ({page}, info) => {
  const unexpected: string[] = [];
  page.on('download', () => unexpected.push('download'));
  page.on('worker', () => unexpected.push('worker'));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:|localhost:)/, route => {
    unexpected.push('external');
    return route.abort();
  });
  let checks = 0;
  await page.route('**/ocr/v7-fast/js/worker.min.js', route => {
    checks++;
    return route.fulfill({ status: 404, body: 'missing' });
  });
  const before = await setup(page, true);
  const task = await openRecognitionSettings(page);
  const settings = page.locator('.settings-window[open]');
  const section = settings.getByRole('region', {name:'文档增强',exact:true});
  await expect(section).toContainText('尚未准备本地组件');
  expect(checks).toBe(0);
  await section.getByRole('button', {name:'准备本地组件'}).click();
  await expect(section.getByRole('alert')).toContainText('本地组件文件缺失，请修复软件安装后重试');
  await expect(section.getByRole('button', {name:'重试准备'})).toBeEnabled();
  await section.locator('summary').click();
  await page.screenshot({path:info.outputPath('missing-component.png'),animations:'disabled'});
  await section.getByRole('button', {name:'前往软件更新'}).click();
  const { version, maloChannel } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8'));
  const about = settings.locator('.about-version');
  await expect(about).toContainText('v' + version);
  if (maloChannel === 'development') await expect(about).toContainText('开发版');
  const actions = () => page.evaluate(() => (window as unknown as ReturnWindow).taskReturnBridge.settingsActions);
  const update = settings.getByRole('region', {name:'软件更新'});
  const check = update.getByRole('button', {name:'如何更新', exact:true});
  await expect(check).toBeFocused();
  expect(await actions()).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(update.locator('output')).toHaveText('请在项目发布页核对版本。先保存文稿并退出 Malo，再运行新版安装包。');
  await expect(update.getByRole('button', {name:'打开新版所在文件夹'})).toHaveCount(0);
  await settings.getByRole('button', {name:'通用', exact:true}).click();
  const windows = settings.getByRole('region', {name:'Windows 文件关联'});
  await expect(windows.locator('output')).toHaveText('尚未检查关联。');
  expect(await actions()).toEqual([]);
  await windows.getByRole('button', {name:'检查关联'}).click();
  await expect(windows.locator('output')).toHaveText('无法访问应用登记，请检查权限后重试。');
  await expect(windows.getByRole('button', {name:'修复应用登记'})).toBeDisabled();
  await settings.getByRole('button', {name:'文档增强', exact:true}).click();
  await expect(section.getByRole('alert')).toContainText('本地组件文件缺失');
  await section.getByRole('button', {name:'返回原任务'}).click();
  await expect(task).toContainText('校订讲义');
  await expect(task.getByLabel('识别页码')).toHaveValue('1');
  const after = await readLibrary(page);
  expect(after.activeId).toEqual(before.activeId);
  expect(after.imported[0].structured?.working?.content).toEqual(before.imported[0].structured?.working?.content);
  expect(after.imported[0].recognition).toEqual(before.imported[0].recognition);
  expect(await actions()).toEqual(['shell-integration:check']);
  expect(await page.evaluate(() => {
    const state = (window as unknown as ReturnWindow).taskReturnBridge;
    return [state.writes, state.aiRequests];
  })).toEqual([0,0]);
  expect(checks).toBe(1);
  expect(unexpected).toEqual([]);
});

test('AI settings restores the original right pane and selection after native activation replaces that pane', async ({ page }) => {
  const before = await setup(page, false);
  await compareWith(page,'right-task');
  const right = page.locator('.compare-pane[data-side="right"]');
  await expect(right).toHaveAttribute('data-find-document', 'right-task');
  await focusPane(page,'right');
  await expect(right).toHaveAttribute('data-active', 'true');
  await right.locator('article p').first().evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  const panel = page.locator('.selection-ai-panel');
  await panel.locator('.ai-input-preview summary').click();
  const outgoing = panel.getByRole('textbox', { name: '本次发送的文字' });
  await expect(outgoing).toHaveValue('右侧人工草稿保留。');
  await outgoing.fill('右侧人工草稿');
  await panel.getByRole('button', { name: '配置 AI 服务', exact: true }).click();
  await page.evaluate(() => (window as unknown as ReturnWindow).taskReturnBridge.activate());
  await expect(right).not.toHaveAttribute('data-find-document', 'right-task');
  await page.locator('.settings-window').getByRole('button', { name: '取消', exact: true }).click();
  await expect(right).toHaveAttribute('data-find-document', 'right-task');
  await expect(page.locator('.compare-pane[data-side="left"]')).toHaveAttribute('data-find-document', 'left-task');
  await expect(panel).toBeVisible();
  if (!await panel.locator('.ai-input-preview[open]').count()) await panel.locator('.ai-input-preview summary').click();
  await expect(outgoing).toHaveValue('右侧人工草稿');
  for (const id of ['left-task', 'right-task']) expect((await readLibrary(page)).imported.find(doc => doc.id === id)?.draft).toBe(before.imported.find(doc => doc.id === id)?.draft);
  expect(await page.evaluate(() => { const state = (window as unknown as ReturnWindow).taskReturnBridge; return [state.writes, state.aiRequests]; })).toEqual([0, 0]);
});
