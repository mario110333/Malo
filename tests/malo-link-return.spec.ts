import { test, expect, type Page } from '@playwright/test';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import { readLibrary } from './support/storage';

type Probe = { actions: string[]; release?: () => void };
declare global { interface Window { linkReturnProbe: Probe } }

const content = '# 采录手记\r\n\r\n磁盘旧稿。\r\n';
const draft = [
  '# 采录手记', '最早提到末班车[^note]。',
  ...Array.from({ length: 35 }, (_, i) => '沿途记录 ' + i),
  '再次确认发车时间[^note]。', '[走访记录](missing.docx)', '[访谈附件](denied.docx)',
  ...Array.from({ length: 35 }, (_, i) => '返程记录 ' + i),
  '[^note]: 末班车已离站。',
].join('\r\n\r\n');

async function setup(page: Page) {
  await installNativeSourceMock(page);
  await page.addInitScript(({ content, draft }) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      activeId: 'a', imported: [{ id: 'a', name: 'A.md', content, draft, filePath: 'D:/Review/A.md',
        assetRoot: 'D:/Review', fileKind: 'markdown', fileVersion: 'v1', origin: '本地导入', addedAt: 1, lastOpened: 10 }],
    }));
    const listeners = new Set<(event: { data: unknown }) => void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data }));
    const probe: Probe = { actions: [] };
    window.linkReturnProbe = probe;
    let sources: NativeSourceMock;
    let picks = 0;
    Object.assign(window, { chrome: { webview: {
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
      postMessage(wire: string) {
        sources ??= window.createNativeSourceMock({ emit, resolveDocument: () => null, onRequest: request => {
          if (['read-document', 'relink-document'].includes(request.operation)) probe.actions.push(request.operation);
        } });
        if (sources.handle(wire) || !wire.startsWith('file:')) return;
        const { requestId, operation, action, path, link } = JSON.parse(wire.slice(5));
        const reply = (result: unknown) => emit({ type: 'file-result', requestId, ok: true, result });
        const deny = () => emit({ type: 'file-result', requestId, ok: false, error: { code: 'access-denied' } });
        if (operation === 'stat' && path === 'D:/Review/A.md') return reply({ filePath: path, fileVersion: 'v1', exists: true });
        probe.actions.push(operation === 'link-target' ? [action, link].filter(Boolean).join(' ') : operation);
        if (operation !== 'link-target' || path !== 'D:/Review/A.md') return deny();
        const info = { fragment: '', ignoredQuery: false, parentExists: true, association: 'other', textReadable: false };
        if (action === 'inspect' && link === 'missing.docx') {
          return reply({ content: '', outcome: 'info', href: link,
            info: { ...info, path: 'D:\\Review\\missing.docx', kind: 'missing', code: 'not-found' } });
        }
        if (action !== 'pick-file') return deny();
        if (++picks === 1) return reply({ content: '', outcome: 'cancelled' });
        probe.release = () => reply({ content: '', outcome: 'picked', href: 'candidate.docx',
          info: { ...info, path: 'D:\\Review\\candidate.docx', kind: 'file' } });
      },
    } } });
  }, { content, draft });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
}

async function expectNoVisit(page: Page) {
  for (const name of ['后退', '前进']) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
}

test('53 · G06 · footnote 回第二处引文，取消重新定位和拒绝访问均不动稿', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await setup(page);
  const before = await readLibrary(page);
  expect(before.imported[0]).toMatchObject({ content, draft, filePath: 'D:/Review/A.md' });
  await expectNoVisit(page);
  const refs = page.locator('article .footnote-ref>a');
  await expect(refs).toHaveCount(2);
  const second = refs.nth(1);
  await second.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(refs.first()).not.toBeInViewport();
  const y = (await second.boundingBox())!.y;
  await second.click();
  const back = page.getByRole('link', { name: '回到引文', exact: true });
  await expect(back).toHaveCount(1);
  await expect(back).toBeInViewport();
  await expect(back).toHaveAttribute('href', '#' + await second.getAttribute('id'));
  await expect(back.locator('[data-symbol=backref]')).toBeVisible();
  expect(await back.evaluate(node => getComputedStyle(node, '::after').content)).toContain('回到引文');
  await page.locator('article .footnote-item').screenshot({ path: info.outputPath('return.png') });
  await back.click();
  await expect(second).toBeFocused();
  await expect(second).toBeInViewport();
  await expect.poll(async () => Math.abs((await second.boundingBox())!.y - y)).toBeLessThan(24);
  await expectNoVisit(page);

  const dialog = page.getByRole('dialog', { name: /^链接操作/ });
  const pick = dialog.getByRole('button', { name: '选择本机文件…', exact: true });
  const close = dialog.getByRole('button', { name: '关闭', exact: true }).last();
  await page.getByRole('link', { name: '走访记录' }).click();
  await expect(dialog).toContainText('missing.docx');
  await expect(dialog.getByRole('alert')).toContainText('不存在或已移动');
  await expect(dialog.getByRole('heading', { name: '重新定位或更换目标' })).toBeVisible();
  await dialog.screenshot({ path: info.outputPath('missing.png') });
  await pick.click();
  await expect(pick).toBeEnabled();
  await expect(dialog).not.toContainText('选定的新链接');
  await expect(dialog).toContainText('missing.docx');

  // The second picker outlives this dialog. Its result must not attach to the next link.
  await pick.click();
  await expect(pick).toBeDisabled();
  await close.click();
  await page.getByRole('link', { name: '访谈附件' }).click();
  await expect(dialog.getByRole('alert')).toContainText('没有权限读取');
  await page.evaluate(async () => {
    window.linkReturnProbe.release!();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(dialog).toContainText('denied.docx');
  await expect(dialog).not.toContainText('candidate.docx');
  await expect(dialog.getByRole('button', { name: '更新此处链接' })).toHaveCount(0);
  await close.click();
  await expect(dialog).toBeHidden();
  await expect(second).toBeInViewport();
  await expectNoVisit(page);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const after = await readLibrary(page);
  expect(after.activeId).toBe(before.activeId);
  expect(after.imported).toEqual(before.imported);
  expect(await page.evaluate(() => window.linkReturnProbe.actions)).toEqual([
    'inspect missing.docx', 'pick-file', 'pick-file', 'inspect denied.docx',
  ]);
  expect(errors).toEqual([]);
});
