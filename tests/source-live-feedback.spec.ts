import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

const ownerId = 'source-live-feedback-human';
const sourcePath = 'D:\\source-live-feedback-fixture\\human.md';
const content = '# 来源原稿\n\nKEEP ORIGINAL SOURCE.';
const draft = '# 人工稿\n\nKEEP HUMAN DRAFT — 不得因检查或错误关闭而改变。';
const errorText = '来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。';
type Wire = { operation: string; requestId: string; protocol?: number; hostSessionId?: string; frontendEpoch?: string; sequence?: number; ownerId?: string; owners?: { paths: unknown[]; unknown: unknown[] }[]; complete?: boolean; path?: string };
type RecordEntry = { index: number; phase: string; channel: string; operation: string; request?: Wire; response?: unknown };
type Fixture = { phase: string; failedOnce: boolean; records: RecordEntry[]; unexpected: string[] };
type FixtureWindow = Window & { sourceLiveFeedback: Fixture };

async function setup(page: Page) {
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const fixture: Fixture = { phase: 'cold-restore', failedOnce: false, records: [], unexpected: [] };
    const state = { protocol: 1, hostSessionId: 'source-live-ui-host', frontendEpoch: 'source-live-bootstrap', acceptedSequence: 0, revision: 0, restored: false, manifestComplete: false, catalogComplete: false, replacementReady: false, ownerCount: 0, pathCount: 0, unknownCount: 0, pendingCount: 0, adoptedCount: 0, gaps: ['remaining-native-routes', 'asset-inventory', 'live-manifest-handoff', 'physical-identity-and-leases'] };
    const emit = (data: unknown) => queueMicrotask(() => listeners.forEach(listener => listener({ data } as MessageEvent)));
    const record = (channel: string, operation: string, request?: Wire, response?: unknown) => fixture.records.push({ index: fixture.records.length + 1, phase: fixture.phase, channel, operation, request, response });
    Object.assign(window, { sourceLiveFeedback: fixture, chrome: { webview: {
      addEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage(message: string) {
        if (message.startsWith('source:')) {
          const request = JSON.parse(message.slice(7)) as Wire;
          const expectedFields: Record<string, string[]> = {
            capabilities: [], 'begin-restore': ['expectedEpoch', 'frontendEpoch'],
            sync: ['frontendEpoch', 'sequence', 'owners', 'complete'], status: ['frontendEpoch'],
            claims: ['frontendEpoch', 'sequence', 'ownerId'],
          };
          const fields = ['protocol', 'requestId', 'operation', ...(request.operation === 'capabilities' ? [] : ['hostSessionId']), ...(expectedFields[request.operation] ?? [])];
          if (!expectedFields[request.operation] || request.protocol !== 1 || Object.keys(request).sort().join() !== fields.sort().join() || request.operation !== 'capabilities' && request.hostSessionId !== state.hostSessionId) fixture.unexpected.push('source shape: ' + JSON.stringify(request));
          let result: unknown;
          let error: { code: string } | null = null;
          if (request.operation === 'capabilities') result = { ...state };
          else if (request.operation === 'begin-restore') {
            state.frontendEpoch = request.frontendEpoch!; state.acceptedSequence = 0; state.restored = false; state.revision++;
            result = { ...state };
          } else if (request.operation === 'sync') {
            if (fixture.phase === 'manual-1' && !fixture.failedOnce) {
              fixture.failedOnce = true; error = { code: 'source-handoff-conflict' }; result = null;
            } else {
              state.acceptedSequence = request.sequence!; state.restored = true; state.revision++; state.manifestComplete = request.complete!;
              state.ownerCount = request.owners!.length; state.pathCount = request.owners!.reduce((sum, owner) => sum + owner.paths.length, 0); state.unknownCount = request.owners!.reduce((sum, owner) => sum + owner.unknown.length, 0);
              result = { ...state };
            }
          } else if (request.operation === 'status') result = { ...state };
          else if (request.operation === 'claims') result = { state: { ...state }, claims: [], remainingCount: 0, blockedCount: 0 };
          else { error = { code: 'source-operation' }; result = null; }
          const response = { type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: state.hostSessionId, ok: error === null, result, error };
          record('source', request.operation, request, response); emit(response); return;
        }
        if (message.startsWith('file:')) {
          const request = JSON.parse(message.slice(5)) as Wire;
          record('file', request.operation, request);
          if (request.operation === 'stat') emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: 'source-live-v1' }, error: null });
          else if (request.operation !== 'cancel-request') fixture.unexpected.push('unexpected file operation: ' + request.operation);
          return;
        }
        record('host', message);
      },
    } } });
  });
  // Seed a real, isolated browser-context IDB before the application starts.
  await page.route('**/__source_live_seed__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>source live seed</title>' }));
  await page.goto('/__source_live_seed__');
  await page.evaluate(async ({ ownerId, sourcePath, content, draft }) => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('moonreader-library', 2);
      open.onupgradeneeded = () => {
        for (const name of ['documents', 'metadata', 'backups', 'resources']) open.result.createObjectStore(name, name === 'documents' || name === 'resources' ? { keyPath: 'id' } : undefined);
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, transaction = db.transaction(['documents', 'metadata'], 'readwrite');
        transaction.objectStore('documents').put({ id: ownerId, name: 'human.md', content, draft, origin: '本地导入', addedAt: 1, sourceKind: 'local', filePath: sourcePath, assetRoot: 'D:\\source-live-feedback-fixture', fileVersion: 'source-live-v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' });
        transaction.objectStore('metadata').put({ schemaVersion: 3, revision: 1, documentOrder: [ownerId], activeId: ownerId, settings: { theme: 'light', width: 740, zoom: 100, fontSize: 18 } }, 'state');
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
  }, { ownerId, sourcePath, content, draft });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('.document-panels article')).toContainText('KEEP HUMAN DRAFT');
  await expect.poll(() => page.evaluate(() => (window as unknown as FixtureWindow).sourceLiveFeedback.records.filter(record => record.channel === 'source').map(record => record.operation))).toEqual(['capabilities', 'begin-restore', 'sync']);
  await expect.poll(() => page.evaluate(() => (window as unknown as FixtureWindow).sourceLiveFeedback.records.filter(record => record.channel === 'file' && record.operation === 'stat').length)).toBeGreaterThan(0);
}

const fixture = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).sourceLiveFeedback);
async function manualCheck(page: Page, phase: string) {
  await page.evaluate(value => { (window as unknown as FixtureWindow).sourceLiveFeedback.phase = value; }, phase);
  await clickAction(page, '检查文件变更');
}
async function unchangedDraft(page: Page) {
  const document = (await readLibrary(page)).imported.find(document => document.id === ownerId)!;
  expect({ content: document.content, draft: document.draft, filePath: document.filePath, fileVersion: document.fileVersion }).toEqual({ content, draft, filePath: sourcePath, fileVersion: 'source-live-v1' });
  await expect(page.locator('.document-panels article')).toContainText('KEEP HUMAN DRAFT');
  return document;
}

test('manual source conflict stays visible in a narrow window and the next confirmed manual check clears it without editing the draft', async ({ page }, testInfo) => {
  await setup(page);
  await manualCheck(page, 'manual-1');
  const error = page.locator('.editor-error').filter({ hasText: errorText });
  await expect(error).toBeVisible();
  await expect.poll(async () => (await fixture(page)).records.filter(record => record.channel === 'source').map(record => record.operation)).toEqual(['capabilities', 'begin-restore', 'sync', 'sync', 'status']);
  await unchangedDraft(page);
  await page.screenshot({ path: testInfo.outputPath('conflict-wide.png') });
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(error).toBeInViewport();
  const close = error.getByRole('button', { name: '关闭', exact: true });
  await expect(close).toBeVisible(); await expect(close).toBeEnabled(); await expect(close).toBeInViewport();
  const geometry = await error.evaluate(element => {
    const box = element.getBoundingClientRect(), button = element.querySelector('button')!.getBoundingClientRect();
    return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, buttonRight: button.right, buttonBottom: button.bottom, viewportWidth: innerWidth, viewportHeight: innerHeight, pageWidth: document.documentElement.scrollWidth };
  });
  expect(geometry.x).toBeGreaterThanOrEqual(0); expect(geometry.y).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(480); expect(geometry.bottom).toBeLessThanOrEqual(360);
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth); expect(geometry.pageWidth).toBeLessThanOrEqual(480);
  await page.screenshot({ path: testInfo.outputPath('conflict-480x360.png') });
  // Allow a complete normal file-monitor interval; it must not retry a source mutation.
  await page.waitForTimeout(3200);
  expect((await fixture(page)).records.filter(record => record.channel === 'source').map(record => record.operation)).toEqual(['capabilities', 'begin-restore', 'sync', 'sync', 'status']);
  await expect(error).toBeVisible();
  await manualCheck(page, 'manual-2');
  await expect(error).toHaveCount(0);
  await expect.poll(async () => (await fixture(page)).records.filter(record => record.channel === 'source').map(record => record.operation)).toEqual(['capabilities', 'begin-restore', 'sync', 'sync', 'status', 'sync', 'claims']);
  const finalDocument = await unchangedDraft(page), observed = await fixture(page);
  expect(observed.unexpected).toEqual([]);
  const source = observed.records.filter(record => record.channel === 'source');
  const coldState = (source[2].response as { result: unknown }).result;
  expect((source[3].response as { ok: boolean; result: unknown; error: { code: string } })).toMatchObject({ ok: false, result: null, error: { code: 'source-handoff-conflict' } });
  expect((source[4].response as { result: unknown }).result).toEqual(coldState);
  expect(source.filter(record => record.operation === 'sync').map(record => record.request!.sequence)).toEqual([1, 2, 3]);
  expect(observed.records.filter(record => record.channel === 'file').every(record => ['stat', 'cancel-request'].includes(record.operation))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('confirmed-480x360.png') });
  await writeFile(testInfo.outputPath('evidence.json'), JSON.stringify({ classification: 'protocol simulation / production build UI evidence; not native acceptance', geometry, finalDocument, observed }, null, 2));
});

test('the existing source error close button dismisses the narrow-window notice without source mutations or draft changes', async ({ page }, testInfo) => {
  await setup(page); await page.setViewportSize({ width: 480, height: 360 });
  await manualCheck(page, 'manual-1');
  const error = page.locator('.editor-error').filter({ hasText: errorText });
  await expect(error).toBeVisible();
  await error.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(error).toHaveCount(0);
  const finalDocument = await unchangedDraft(page), observed = await fixture(page);
  expect(observed.records.filter(record => record.channel === 'source').map(record => record.operation)).toEqual(['capabilities', 'begin-restore', 'sync', 'sync', 'status']);
  expect(observed.unexpected).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('dismissed-480x360.png') });
  await writeFile(testInfo.outputPath('evidence.json'), JSON.stringify({ classification: 'protocol simulation / production build UI evidence; not native acceptance', finalDocument, observed }, null, 2));
});
