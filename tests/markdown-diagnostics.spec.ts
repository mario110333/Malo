import { test, expect, type Page } from '@playwright/test';
import { diagnoseMarkdown, validateMarkdownPatches, checkMarkdownIncrementally } from '../lib/markdown-diagnostics';
import { applyTextChanges } from '../lib/editor-text';
import { readLibrary } from './support/storage';
import { clickAction, chooseTheme } from './support/actions';
import path from 'node:path';
import fs from 'node:fs/promises';
import { installNativeSourceMock, type MockSourceSaveRequest, type NativeSourceMock } from './support/native-source-mock';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
const sessionPath = '/@fs/' + path.resolve('lib/editor-session.ts').replace(/\\/g, '/');
const folder = path.resolve(process.env.MALO_FORMAT_ARTIFACT_DIR ?? 'output/2026-10-10-markdown-format');

const original = '# 格式检查\r\n\r\n- **推荐方向： **共同可见的内容\n- ** 停止条件：** 普通监督\r\n\r\n`**字面示例 **`\r\n保留尾部  \r\n';
const fixed = original.replace('**推荐方向： **', '**推荐方向：** ').replace('** 停止条件：**', ' **停止条件：**');

test('incremental contexts converge without changing full-check results or losing shifted patches', async () => {
  let source = '# 文档\n\n' + '普通段落\n\n'.repeat(850) + '**尾部问题 **\n\n| a | b |\n| --- | --- |\n| x | y | z |\n';
  let scan = await checkMarkdownIncrementally(source);
  const changed = source.replace('普通段落', '**新问题 **');
  scan = await checkMarkdownIncrementally(changed, scan.cache);
  expect(scan.result.processedLines).toBeLessThan(8);
  expect(scan.result.issues).toEqual((await diagnoseMarkdown(changed)).issues);
  expect(validateMarkdownPatches(changed, scan.result.issues.flatMap(issue => issue.patch ? [issue.patch] : []))).toBe(true);
  const variants = [changed.replace('**新问题 **', '```\n**新问题 **'), changed.replace('**新问题 **', '---\n**新问题 **'), changed.replace('**新问题 **', '$$\n**新问题 **'), changed.replace('| a | b |', '| a | b | c |'), changed.replace('普通段落\n', ''), changed + '\n**末尾新增 **'];
  for (source of variants) {
    const result = await checkMarkdownIncrementally(source, scan.cache);
    expect(result.result.issues).toEqual((await diagnoseMarkdown(source)).issues);
    expect(result.result.partial).toBe((await diagnoseMarkdown(source)).partial);
    scan = result;
  }
});

test('idle typing and plain paste refresh source and visual suggestions without automatic edits', async ({ page }) => {
  await open(page, 'incremental.md', '# 增量检查\n\n普通正文\n');
  await clickAction(page, '源码编辑');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n**输入问题 **');
  await expect(page.locator('.format-diagnostic-notice')).toContainText('发现疑似格式问题 (1)');
  expect(await draft(page, 'incremental.md')).toContain('**输入问题 **');
  let dialog = await check(page);
  await expect(dialog.locator('.format-review-item')).toHaveCount(1);
  await dialog.locator('.format-review-item').getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.locator('.cm-content').evaluate(node => {
    const data = new DataTransfer(); data.setData('text/plain', '\n**粘贴问题 **');
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('.format-diagnostic-notice')).toContainText('发现疑似格式问题 (2)');
  dialog = await check(page);
  expect(await dialog.locator('.format-review-item').getByRole('checkbox').evaluateAll(inputs => inputs.every(input => !(input as HTMLInputElement).checked))).toBe(true);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await clickAction(page, '返回阅读');
  await clickAction(page, '全文编辑');
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Control+End');
  await page.locator('.ProseMirror').evaluate(node => {
    const data = new DataTransfer(); data.setData('text/plain', '\n**正文粘贴 **');
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  // Direct editor's existing plain-text intent escapes literal stars. Do not reinterpret them.
  await expect.poll(() => draft(page, 'incremental.md')).toContain('\\*\\*正文粘贴 \\*\\*');
  dialog = await check(page);
  await expect(dialog.locator('.format-review-item').filter({ hasText: '正文粘贴' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.reload();
  await expect.poll(() => draft(page, 'incremental.md')).toContain('\\*\\*正文粘贴 \\*\\*');
});

test('unchanged ignored contexts stay quiet and idle checks wait for composition to end', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'EditContext', { value: undefined, configurable: true }));
  await open(page, 'quiet.md', '# 检查\n\n**旧问题 **\n');
  await expect(page.locator('.format-diagnostic-notice')).toBeVisible();
  await page.locator('.format-diagnostic-notice').getByRole('button', { name: '本次忽略', exact: true }).click();
  await clickAction(page, '源码编辑');
  const editor = page.locator('.cm-content'); await editor.click(); await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n**新问题 **');
  await expect(page.locator('.format-diagnostic-notice')).toContainText('发现疑似格式问题 (1)');
  const dialog = await check(page); await expect(dialog.locator('.format-review-item')).toHaveCount(1);
  await expect(dialog.locator('.format-review-item')).toContainText('新问题');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await editor.dispatchEvent('compositionstart');
  await editor.click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('\n**组合中问题 **');
  // Wait past the configured idle delay while composition is deliberately held open.
  await page.waitForTimeout(1100);
  await expect(page.locator('.format-diagnostic-notice')).toHaveCount(0);
  await editor.dispatchEvent('compositionend');
  await expect(page.locator('.format-diagnostic-notice')).toContainText('发现疑似格式问题 (2)');
  expect(await draft(page, 'quiet.md')).toContain('**组合中问题 **');
});

test('bounded format rules offer only local approved emphasis patches and preserve legitimate syntax', async () => {
  const result = await diagnoseMarkdown(original);
  expect(result.partial).toBe(false);
  const patches = result.issues.flatMap(issue => issue.patch ? [issue.patch] : []);
  expect(patches).toHaveLength(2);
  expect(validateMarkdownPatches(original, patches)).toBe(true);
  expect(applyTextChanges(original, patches)).toBe(fixed);
  const legitimate = [
    '**正常中文** and **normal text**', '`**code **`', '    **indented code **',
    '```md\n**fenced code **\n```', '~~~\n**another fence **\n~~~',
    '```' + 'long-language'.repeat(200) + '\n**long fence body **\n```',
    '\\*\\*escaped **', '[**label **](https://example.com/**path **)', '![**image **](asset.png)',
    '$x ** y **$ and \\(a ** b **\\)', '$$\n**math text **\n$$',
    '---\ntitle: **metadata **\n---', '<b>**html text **</b>', '*nested **text ** emphasis*',
    '| x | **cell ** |\n| --- | --- |', 'a ** b ** c', '1. one\n1. two', '> lazy\ncontinuation',
    '```\n#not-heading\n-list\n', '**line  **\ncontinued',
  ];
  for (const source of legitimate) expect((await diagnoseMarkdown(source)).issues.filter(issue => issue.patch), source).toHaveLength(0);
  const diagnostics = await diagnoseMarkdown('#可能标题\n-可能列表\n\n| a | b |\n| --- | --- |\n| 1 | 2 | 不得删除 |\n\n```md\ntext');
  expect(diagnostics.issues.map(issue => issue.rule)).toEqual(['MDF-02', 'MDF-03', 'MDF-06', 'MDF-05']);
  expect(diagnostics.issues.every(issue => !issue.patch)).toBe(true);
  expect((await diagnoseMarkdown('| a | b |\n| --- | --- |\n| x\\|y | z |')).issues).toHaveLength(0);
  expect(validateMarkdownPatches(original, [...patches].reverse())).toBe(false);
  expect(validateMarkdownPatches(original, [{ ...patches[0], before: 'changed' }])).toBe(false);
});

test('large format checks yield, cancel and disclose their actual coverage', async () => {
  const source = ('ordinary paragraph\n').repeat(80_000);
  const controller = new AbortController();
  const pending = diagnoseMarkdown(source, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  const result = await diagnoseMarkdown(source);
  expect(result.partial).toBe(true);
  expect(result.checkedLines).toBeLessThanOrEqual(3000);
  expect(result.issues).toHaveLength(0);
  expect((await diagnoseMarkdown('x'.repeat(2500))).partial).toBe(true);
  const first = await checkMarkdownIncrementally(source);
  const uncovered = await checkMarkdownIncrementally(source + '**未覆盖尾部 **', first.cache);
  expect(uncovered.result.processedLines).toBe(0);
  expect(uncovered.result.partial).toBe(true);
  expect(uncovered.result.issues).toEqual(first.result.issues);
  const capped = await diagnoseMarkdown('**范围问题 **\n'.repeat(101));
  expect(capped.partial).toBe(true); expect(capped.checkedLines).toBe(100); expect(capped.issues).toHaveLength(100);
});

async function open(page: Page, name = 'format-review.md', content = original) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.name === name)).toBe(true);
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
}
async function check(page: Page) {
  await page.getByRole('button', { name: '字符格式', exact: true }).click();
  await page.getByRole('menuitem', { name: '检查格式', exact: true }).click();
  const dialog = page.locator('.format-review-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('正在检查，可关闭取消。')).toHaveCount(0);
  return dialog;
}
async function draft(page: Page, name = 'format-review.md') {
  const doc = (await readLibrary(page)).imported.find(doc => doc.name === name)!;
  return doc.draft ?? doc.content;
}

test('reading and source approval use actual previews, one undo, mixed endings and durable drafts', async ({ page }, testInfo) => {
  await open(page);
  let dialog = await check(page);
  expect(await dialog.locator('.format-review-item').getByRole('checkbox').evaluateAll(inputs => inputs.every(input => !(input as HTMLInputElement).checked))).toBe(true);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(await draft(page)).toBe(original);
  dialog = await check(page);
  await dialog.getByRole('button', { name: '前往源码修复', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '应用所选0处', exact: true })).toBeDisabled();
  const issues = dialog.locator('.format-review-item').filter({ hasText: 'MDF-01' });
  await expect(issues).toHaveCount(2);
  await issues.first().getByRole('button', { name: '查看渲染预览', exact: true }).click();
  await expect(issues.first().locator('.format-render-preview strong')).toHaveText('推荐方向：');
  for (const checkbox of await issues.getByRole('checkbox').all()) await checkbox.check();
  await dialog.getByRole('button', { name: '应用所选2处', exact: true }).click();
  await expect.poll(() => draft(page)).toBe(fixed);
  const downloading = page.waitForEvent('download');
  await page.locator('.format-diagnostic-notice').getByRole('button', { name: '下载副本' }).click();
  const copy = await downloading, copyPath = testInfo.outputPath('downloaded-format.md');
  await copy.saveAs(copyPath);
  expect(await fs.readFile(copyPath, 'utf8')).toBe(fixed);
  await expect(page.locator('.format-diagnostic-notice')).toContainText('尚未保存');
  await page.getByRole('button', { name: '撤销修复', exact: true }).click();
  await expect.poll(() => draft(page)).toBe(original);
  dialog = await check(page);
  await dialog.locator('.format-review-item').filter({ hasText: 'MDF-01' }).first().getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '应用所选1处', exact: true }).click();
  const once = original.replace('**推荐方向： **', '**推荐方向：** ');
  await expect.poll(() => draft(page)).toBe(once);
  await page.reload();
  await expect.poll(() => draft(page)).toBe(once);
});

test('lock, stale revisions, composition and wrong-document patches never mutate the source', async ({ page }) => {
  // Exercise CM's DOM-composition fallback. Real Windows EditContext IME remains separate.
  await page.addInitScript(() => Object.defineProperty(window, 'EditContext', { value: undefined, configurable: true }));
  await open(page);
  await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  let dialog = await check(page);
  await expect(dialog.getByText(/文档已锁定，仍可查看建议/)).toBeVisible();
  expect(await dialog.locator('.format-review-item').getByRole('checkbox').evaluateAll(inputs => inputs.every(input => (input as HTMLInputElement).disabled))).toBe(true);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await clickAction(page, '源码编辑');
  dialog = await check(page);
  await dialog.locator('.format-review-item').getByRole('checkbox').first().check();
  const protections = await page.evaluate(async (url) => {
    const session = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    const id = session.activeEditorDocument()!;
    const target = session.captureSourcePatchTarget(id)!;
    const from = target.value.replace(/\r\n|\r/g, '\n').indexOf('**推荐方向： **');
    const patches = [{ from, to: from + '**推荐方向： **'.length, before: '**推荐方向： **', text: '**推荐方向：** ' }];
    return {
      wrongId: session.applySourcePatches({ ...target, documentId: 'unrelated' }, patches),
      oldRevision: session.applySourcePatches({ ...target, revision: target.revision - 1 }, patches),
      wrongText: session.applySourcePatches(target, [{ ...patches[0], before: 'incorrect' }]),
    };
  }, sessionPath);
  expect(protections).toEqual({ wrongId: false, oldRevision: false, wrongText: false });
  // A genuine CM history operation invalidates a captured revision, even while the task is open.
  await page.evaluate(async (url) => {
    const session = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    const target = session.captureSourcePatchTarget(session.activeEditorDocument()!)!;
    const from = target.value.replace(/\r\n|\r/g, '\n').indexOf('**推荐方向： **');
    session.applySourcePatches(target, [{ from, to: from + 10, before: '**推荐方向： **', text: '**推荐方向：** ' }]);
  }, sessionPath);
  await expect(dialog.getByRole('button', { name: '应用所选1处' })).toBeDisabled();
  await expect(dialog.getByText(/内容或编辑会话已变化/)).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => draft(page)).toBe(original);
  // Synthetic browser composition is a contract check, not an actual Windows IME test.
  dialog = await check(page);
  await page.locator('.cm-content').dispatchEvent('compositionstart', { data: '中' });
  await page.evaluate(() => window.dispatchEvent(new Event('malo-editor-commands')));
  await expect(dialog.getByRole('button', { name: '应用所选0处' })).toBeDisabled();
  await expect(dialog.getByText(/请先完成当前输入/)).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.cm-content').dispatchEvent('compositionend', { data: '' });
  expect(await draft(page)).toBe(original);
});

test('format review preserves visual mode, scoped notices, ignored rules and narrow themed actions', async ({ page }) => {
  await open(page);
  await clickAction(page, '全文编辑');
  let dialog = await check(page);
  await expect(dialog.getByRole('button', { name: '前往源码修复' })).toBeVisible();
  await dialog.getByRole('button', { name: '本篇暂不提示此规则' }).first().click();
  await expect(dialog.locator('.format-review-item')).toHaveCount(0);
  await dialog.getByRole('button', { name: '恢复已忽略提示' }).click();
  await expect(dialog.locator('.format-review-item')).toHaveCount(2);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(await draft(page)).toBe(original);
  await expect(page.locator('.ProseMirror')).toBeVisible();
  await chooseTheme(page, '墨青');
  await page.setViewportSize({ width: 480, height: 360 });
  dialog = await check(page);
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(480);
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: '前往源码修复' })).toBeInViewport();
  await page.screenshot({ path: path.join(folder, 'narrow-ink.png') });
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible();
  await open(page, 'plain.txt', '# Plain\n**leave unchanged **');
  dialog = await check(page);
  await expect(dialog.getByText('TXT 文档不启用 Markdown 语法检查。')).toBeVisible();
  await expect(dialog.locator('.format-review-item')).toHaveCount(0);
  expect(await draft(page, 'plain.txt')).toBe('# Plain\n**leave unchanged **');
});

test('automatic notices and dual-document approvals retain the owning side and reject old sessions', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'left.md', mimeType: 'text/markdown', buffer: Buffer.from('# Left\n\n**左侧内容 **') },
    { name: 'right.md', mimeType: 'text/markdown', buffer: Buffer.from('# Right\n\n**右侧内容 **') },
  ]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const right = page.locator('[data-side=right]');
  await expect(right.locator('.format-diagnostic-notice')).toContainText('right.md');
  await right.locator('.format-diagnostic-notice').getByRole('button', { name: '查看建议' }).click();
  let dialog = page.locator('.format-review-dialog');
  await expect(dialog).toContainText('右侧 · right.md');
  await dialog.getByRole('button', { name: '前往源码修复' }).click();
  await expect(right.locator('.cm-content')).toBeVisible();
  await dialog.locator('.format-review-item').getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '应用所选1处' }).click();
  await expect.poll(() => draft(page, 'right.md')).toBe('# Right\n\n**右侧内容** ');
  expect(await draft(page, 'left.md')).toBe('# Left\n\n**左侧内容 **');
  const captured = await page.evaluate(async url => {
    const session = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    return session.captureSourcePatchTarget(session.activeEditorDocument()!)!;
  }, sessionPath);
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(right.locator('.ProseMirror')).toBeVisible();
  const rejected = await page.evaluate(async ({ url, target }) => {
    const session = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    return session.applySourcePatches(target, [{ from: 0, to: 6, before: '# Right', text: '# Wrong' }]);
  }, { url: sessionPath, target: captured });
  expect(rejected).toBe(false);
  await right.locator('.format-diagnostic-notice').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(right.locator('.format-diagnostic-notice')).toHaveCount(0);
  expect(await draft(page, 'right.md')).toBe('# Right\n\n**右侧内容** ');
  // Switching the owning document never transfers a modal or a source revision.
  await page.locator('[data-side=left] .format-diagnostic-notice').getByRole('button', { name: '查看建议' }).click();
  dialog = page.locator('.format-review-dialog');
  await expect(dialog).toContainText('左侧 · left.md');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
});

test('right format repair retains its draft on cancel and failure and clears only after the confirmed disk write', async ({ page }, testInfo) => {
  page.on('pageerror', error => { throw error; });
  const left = '# 左侧\n\n**左侧内容 **', right = '# 右侧\n\n**右侧内容 **', repaired = '# 右侧\n\n**右侧内容** ';
  const directory = testInfo.outputPath('files');
  await fs.mkdir(directory, { recursive: true });
  const leftPath = path.join(directory, 'left.md'), rightPath = path.join(directory, 'right.md');
  await Promise.all([fs.writeFile(leftPath, left), fs.writeFile(rightPath, right)]);
  await page.exposeFunction('writeApprovedFile', async (name: string, content: string) => {
    expect(name).toBe('right.md'); await fs.writeFile(rightPath, content); return rightPath;
  });
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const emit = (data: unknown) => queueMicrotask(() => listeners.forEach(listener => listener({ data } as MessageEvent)));
    let mock: NativeSourceMock | undefined, count = 0;
    type Request = MockSourceSaveRequest & { name: string; content: string; requestId: string };
    const writes: Request[] = [];
    Object.assign(window, { formatWrites: writes, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage(message: string) {
        mock ??= window.createNativeSourceMock({ emit, resolveDocument: () => null });
        if (mock.handle(message) || !message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5));
        const reply = (result: unknown, code?: string) => emit({ type: 'file-result', requestId: request.requestId, ok: !code, result,
          error: code ? { code, message: code, outputOutcome: 'not-committed', recoveryPath: null } : null });
        if (request.operation === 'save-ack') { reply({ content: '', acknowledged: true }); return; }
        if (request.operation !== 'save' && request.operation !== 'save-as') return;
        writes.push(request); count++;
        if (count < 3) { reply(null, count === 1 ? 'cancelled' : 'write-failed'); return; }
        const actor = window as unknown as { writeApprovedFile: (name: string, content: string) => Promise<string> };
        void actor.writeApprovedFile(request.name, request.content).then(filePath => {
          const end = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
          reply(mock!.savedDocument(request, { name: request.name, content: request.content, filePath, assetRoot: filePath.slice(0, end + 1),
            fileVersion: 'saved-format-v2', fileKind: 'markdown', encoding: 'utf-8', lineEnding: 'lf' }));
        });
      },
    } } });
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles([leftPath, rightPath]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const pane = page.locator('[data-side=right]'), notice = pane.locator('.format-diagnostic-notice');
  await notice.getByRole('button', { name: '查看建议' }).click();
  const dialog = page.locator('.format-review-dialog');
  await dialog.getByRole('button', { name: '前往源码修复' }).click();
  await dialog.locator('.format-review-item').getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '应用所选1处' }).click();
  await expect(notice).toContainText('右侧 · right.md');
  const save = notice.getByRole('button', { name: '保存修改' });
  if (process.env.MALO_REPAIR_ARTIFACT_DIR) {
    await fs.mkdir(process.env.MALO_REPAIR_ARTIFACT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.MALO_REPAIR_ARTIFACT_DIR, 'right-repair.png') });
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    await save.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { formatWrites: unknown[] }).formatWrites.length)).toBe(attempt);
    await expect(save).toBeEnabled();
    await expect(notice).toContainText('尚未保存');
    expect(await draft(page, 'right.md')).toBe(repaired);
    expect(await fs.readFile(rightPath, 'utf8')).toBe(right);
  }
  await save.click();
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.name === 'right.md')?.content).toBe(repaired);
  expect(await fs.readFile(rightPath, 'utf8')).toBe(repaired);
  expect(await fs.readFile(leftPath, 'utf8')).toBe(left);
  expect(await draft(page, 'left.md')).toBe(left);
  await page.reload(); await expect.poll(() => draft(page, 'right.md')).toBe(repaired);
});

test('first save with unresolved relative image keeps the repaired draft and requests no disk write', async ({ page }) => {
  await installSaveRecoveryNative(page, 'normal');
  const content = '# 图片\n\n![图](figures/plot.png)\n\n**需要修复 **';
  await open(page, 'image.md', content);
  await clickAction(page, '源码编辑');
  const dialog = await check(page);
  await dialog.locator('.format-review-item').getByRole('checkbox').check();
  await dialog.getByRole('button', { name: '应用所选1处' }).click();
  const notice = page.locator('.format-diagnostic-notice');
  await notice.getByRole('button', { name: '保存修改' }).click();
  await expect(page.locator('.save-control')).toContainText('保存失败');
  await expect(notice).toContainText('尚未保存');
  expect(await draft(page, 'image.md')).toBe(content.replace('修复 **', '修复** '));
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});
