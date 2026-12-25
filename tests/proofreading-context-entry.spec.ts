import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { chooseTheme } from './support/actions';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const modules = {
  fixture: url('tests/support/proofreading-context-fixture.ts'),
  storage: url('lib/reader-storage.ts'),
  session: url('lib/structured-library-session.ts'),
  view: url('lib/structured-workspace-state.ts'),
  originalSession: url('lib/original-source-session.ts'),
  backup: url('lib/library-backup.ts'),
};
const output = resolve('output/2026-10-10-proofreading-context');
const errors = new WeakMap<Page, string[]>();
test.use({ actionTimeout: 12000 });
test.beforeAll(async () => {
  await mkdir(output, { recursive: true });
});
test.beforeEach(({ page }) => {
  const list: string[] = [];
  errors.set(page, list);
  page.on('pageerror', (error) => {
    if (list.length < 8) list.push(error.stack ?? error.message);
  });
});
test.afterEach(({ page }) => {
  expect(errors.get(page)).toEqual([]);
});
async function setup(page: Page, malformed = false) {
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const state = {
      messages: [] as string[],
      emit: (data: unknown) =>
        listeners.forEach((listener) => listener({ data } as MessageEvent)),
    };
    Object.assign(window, {
      contextBridge: state,
      chrome: {
        webview: {
          addEventListener: (
            _name: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.add(listener),
          removeEventListener: (
            _name: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.delete(listener),
          postMessage: (message: string) => state.messages.push(message),
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const pdfBytes = Array.from(
    await readFile(
      resolve(
        'tests/fixtures/original-source/cropped-rotated-three-pages.pdf',
      ),
    ),
  );
  await page.evaluate(
    async ({ modules, pdfBytes, malformed }) => {
      const { proofreadingContextFixture } = await import(
          /* @vite-ignore */ modules.fixture
        ),
        { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
      const fixture = await proofreadingContextFixture(pdfBytes, malformed),
        storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(fixture.snapshot, fixture.resources);
      storage.close();
    },
    { modules, pdfBytes, malformed },
  );
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) ===
    'true'
  )
    await page.locator('#library-trigger').click();
  await expect(page.locator('#document-library')).toBeHidden();
}
async function mode(page: Page, name: string) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
async function openDoc(page: Page, id: string) {
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) !==
    'true'
  )
    await page.locator('#library-trigger').click();
  await page.locator(`[data-row-key="d:${id}"]`).click();
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) ===
    'true'
  )
    await page.locator('#library-trigger').click();
  await expect(page.locator('#document-library')).toBeHidden();
}
async function capture(page: Page) {
  return page.evaluate(async (modules) => {
    const { captureStructuredLibraryInput } = await import(
      /* @vite-ignore */ modules.session
    );
    return captureStructuredLibraryInput('material-1');
  }, modules);
}
async function cleanup(page: Page) {
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) !==
    'true'
  )
    await page.locator('#library-trigger').click();
  await page
    .getByRole('button', { name: '更多资料库操作', exact: true })
    .click();
  await page
    .getByRole('menuitem', { name: '清理未引用资源…', exact: true })
    .click();
  await expect(page.locator('.resource-cleanup-summary')).toBeVisible();
  return page.getByRole('dialog', { name: '清理未引用资源', exact: true });
}
async function resourceIds(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open('moonreader-library');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction('resources'),
            all = tx.objectStore('resources').getAllKeys();
          tx.oncomplete = () => {
            db.close();
            resolve(all.result.map(String).sort());
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
        request.onerror = () => reject(request.error);
      }),
  );
}

test('formal source changes, document return, save, reload and backup preserve the same page, block selection and separate scroll positions', async ({
  page,
}) => {
  await setup(page);
  await mode(page, '原件与稿校对');
  await page.getByLabel('原件来源', { exact: true }).selectOption('1');
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  const paragraph = page.locator('[data-structured-block="pdf-paragraph"]');
  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' 保留人工修订');
  await page.getByRole('button', { name: '查看原页', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  await paragraph.click();
  await page.keyboard.press('End');
  await page.locator('.structured-draft-pane').evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    element.scrollTop = 320;
  });
  await page.locator('.structured-original-pane').evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    element.scrollTop = 70;
  });
  const before = (await capture(page))!.view!;
  expect(before.source!.sourceId).toBe('source-pdf');
  expect(before.selection!.anchor.blockId).toBe('pdf-paragraph');
  expect(before.draftScroll.proofread).toBeGreaterThan(200);
  await mode(page, '阅读校订稿');
  await page.locator('.structured-draft-pane').evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    element.scrollTop = 150;
  });
  await mode(page, '原件与稿校对');
  await expect
    .poll(() =>
      page
        .locator('.structured-draft-pane')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(before.draftScroll.proofread);
  await expect
    .poll(() =>
      page
        .locator('.structured-original-pane')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(
      before.sources.find(
        (item: { source: { sourceId: string }; scrollTop: number }) =>
          item.source.sourceId === 'source-pdf',
      )!.scrollTop,
    );
  await mode(page, '编辑校订稿');
  await expect
    .poll(() =>
      page
        .locator('.structured-draft-pane')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(150);
  await mode(page, '原件与稿校对');
  await page.getByLabel('原件来源', { exact: true }).selectOption('0');
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('1');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 1');
  await page.getByLabel('原件来源', { exact: true }).selectOption('1');
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  await page.getByRole('button', { name: '待核列表', exact: true }).click();
  await openDoc(page, 'old');
  await expect(page.locator('article h1')).toHaveAttribute(
    'aria-label',
    '旧资料',
  );
  await openDoc(page, 'material-1');
  await expect(
    page.locator('.structured-proofreading-workspace'),
  ).toHaveAttribute('data-mode', 'proofread');
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  await expect(page.locator('.structured-review-list')).toBeVisible();
  const returned = (await capture(page))!.view!;
  expect(returned.selection).toEqual(before.selection);
  expect(returned.draftScroll.proofread).toBe(before.draftScroll.proofread);
  await expect
    .poll(() =>
      page
        .locator('.structured-draft-pane')
        .evaluate((element) => element.scrollTop),
    )
    .toBe(before.draftScroll.proofread);
  await page.locator('.ProseMirror').focus();
  await page.keyboard.insertText(' 返回后续写');
  await expect(paragraph).toContainText('保留人工修订 返回后续写');
  await page.keyboard.press('Control+s');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].structured!.working)
    .toBeNull();
  const saved = await readLibrary(page);
  expect(saved.imported[1].content).toBe('# 旧资料\n原稿保持');
  expect(saved.imported[0].structuredView!.source!.sourceId).toBe('source-pdf');
  await page.reload();
  await expect(
    page.locator('.structured-proofreading-workspace'),
  ).toHaveAttribute('data-mode', 'proofread');
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  await expect(paragraph).toContainText('返回后续写');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await page.screenshot({ path: resolve(output, 'restored-wide.png') });
  const restored = await page.evaluate(async (modules) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage),
      {
        createCompleteLibraryBackup,
        readCompleteLibraryBackup,
        mergeLibraryBackup,
      } = await import(/* @vite-ignore */ modules.backup);
    const storage = new ReaderStorage();
    const snapshot = await storage.load(),
      resources = await storage.resourcesFor(snapshot);
    const text = await createCompleteLibraryBackup(snapshot, resources),
      incoming = await readCompleteLibraryBackup(text);
    const merged = mergeLibraryBackup(snapshot, incoming.snapshot, () =>
      crypto.randomUUID(),
    );
    storage.close();
    return {
      same:
        JSON.stringify(incoming.snapshot.imported) ===
        JSON.stringify(snapshot.imported),
      ids: merged.imported
        .filter(
          (doc: { id: string; structured?: unknown }) =>
            doc.id !== 'material-1' && !!doc.structured,
        )
        .map((doc: { id: string; structuredView: { materialId: string } }) => [
          doc.id,
          doc.structuredView.materialId,
        ]),
    };
  }, modules);
  expect(restored.same).toBe(true);
  for (const [id, materialId] of restored.ids) expect(materialId).toBe(id);
});

test('narrow proofread, read/edit modes, lock, composition and damaged-original retry retain a single editor and the human manuscript', async ({
  page,
}) => {
  await setup(page, true);
  await chooseTheme(page, '墨青');
  await mode(page, '原件与稿校对');
  await page.setViewportSize({ width: 480, height: 460 });
  await page.getByRole('button', { name: '原件', exact: true }).click();
  await page.getByLabel('原件来源', { exact: true }).selectOption('2');
  await expect(page.locator('.structured-original-pane')).toContainText(
    '可重试或切换来源',
  );
  await page.getByRole('button', { name: '重试原件', exact: true }).click();
  await expect(page.locator('.structured-original-pane')).toContainText(
    '可重试或切换来源',
  );
  await page.getByRole('button', { name: '校订稿', exact: true }).click();
  await expect(
    page.locator('[data-structured-block="cell-c-text"]'),
  ).toContainText('未保存人工稿');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await page.locator('.ProseMirror').dispatchEvent('compositionstart');
  await mode(page, '阅读校订稿');
  await expect(
    page.locator('.structured-proofreading-workspace'),
  ).toHaveAttribute('data-mode', 'proofread');
  await page.locator('.ProseMirror').dispatchEvent('compositionend');
  await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  await mode(page, '阅读校订稿');
  await expect(page.locator('.ProseMirror')).toHaveAttribute(
    'contenteditable',
    'false',
  );
  await mode(page, '原件与稿校对');
  await page.getByRole('button', { name: '原件', exact: true }).click();
  await page.getByLabel('原件来源', { exact: true }).selectOption('1');
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  await expect(page.locator('.original-page-jump span')).toHaveText('/ 3');
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.screenshot({
    path: resolve(output, 'multi-source-narrow-ink.png'),
  });
  const overflow = await page
    .locator('.structured-original-controls')
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await page.getByRole('button', { name: '校订稿', exact: true }).click();
  await mode(page, '编辑校订稿');
  await expect(page.locator('.ProseMirror')).toHaveAttribute(
    'contenteditable',
    'true',
  );
  // Close is requested immediately after a source/page change, before the 180ms view timer.
  await mode(page, '原件与稿校对');
  await page.getByRole('button', { name: '原件', exact: true }).click();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.evaluate(() => {
    (
      window as unknown as { contextBridge: { emit: (data: unknown) => void } }
    ).contextBridge.emit({ type: 'close-request' });
  });
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { contextBridge: { messages: string[] } })
            .contextBridge.messages,
      ),
    )
    .toContain('close-approved');
  const doc = (await readLibrary(page)).imported[0];
  expect(
    doc.structuredView!.sources.find(
      (source) => source.source.sourceId === 'source-pdf',
    )!.pageIndex,
  ).toBe(2);
  expect(JSON.stringify(doc.structured!.working)).toContain('未保存人工稿');
});

test('cleanup preview cancellation, removal undo lease, released undo and confirmed cleanup protect manual drafts and old Markdown', async ({
  page,
}) => {
  await setup(page);
  await page.keyboard.press('Control+s');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].structured!.working)
    .toBeNull();
  const before = await resourceIds(page);
  let dialog = await cleanup(page);
  await expect(dialog).toContainText('没有可清理资源');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(await resourceIds(page)).toEqual(before);
  const remove = async () => {
    if (
      (await page.locator('#library-trigger').getAttribute('aria-expanded')) !==
      'true'
    )
      await page.locator('#library-trigger').click();
    await page
      .locator('[data-row-key="d:material-1"]')
      .click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: '从资料库移除', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: '确认移除', exact: true })
      .getByRole('button', { name: '确认移除', exact: true })
      .click();
    await expect(page.locator('[data-row-key="d:material-1"]')).toHaveCount(0);
  };
  await remove();
  dialog = await cleanup(page);
  await expect(dialog).toContainText('没有可清理资源');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page
    .locator('.library-status')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect(page.locator('[data-row-key="d:material-1"]')).toBeVisible();
  expect(await resourceIds(page)).toEqual(before);
  await remove();
  await page.locator('[data-row-key="d:old"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改库内显示名', exact: true }).click();
  await page
    .getByRole('textbox', { name: '修改库内显示名', exact: true })
    .fill('旧资料重命名');
  await page
    .getByRole('textbox', { name: '修改库内显示名', exact: true })
    .press('Enter');
  dialog = await cleanup(page);
  await expect(
    dialog.getByRole('button', { name: '清理 3 项', exact: true }),
  ).toBeEnabled();
  await expect(dialog.locator('#resource-cleanup-cancel')).toBeFocused();
  await page.screenshot({ path: resolve(output, 'cleanup-preview.png') });
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(
    dialog.getByRole('button', { name: '清理 3 项', exact: true }),
  ).toBeInViewport();
  await page.screenshot({
    path: resolve(output, 'cleanup-preview-narrow.png'),
  });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(await resourceIds(page)).toEqual(before);
  dialog = await cleanup(page);
  await dialog.getByRole('button', { name: '清理 3 项', exact: true }).click();
  await expect(dialog).toContainText('已清理 3 项');
  expect(await resourceIds(page)).toEqual([]);
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const docs = (await readLibrary(page)).imported;
  expect(docs).toHaveLength(1);
  expect(docs[0].content).toBe('# 旧资料\n原稿保持');
});

test('version-bound restoration drops stale references without moving by ordinal; rapid original sessions release real PDF and image handles', async ({
  page,
}) => {
  await setup(page);
  const result = await page.evaluate(async (modules) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage),
      { restoreStructuredWorkspaceState, validateStructuredWorkspaceState } =
        await import(/* @vite-ignore */ modules.view),
      { createOriginalSourceSession } = await import(
        /* @vite-ignore */ modules.originalSession
      );
    const storage = new ReaderStorage(),
      snapshot = await storage.load(),
      doc = snapshot.imported[0],
      draft = doc.structured.working ?? doc.structured.saved,
      resources = await storage.resourcesFor(snapshot);
    storage.close();
    const source = draft.sources[1],
      view = {
        schema: 1,
        materialId: doc.id,
        mode: 'proofread',
        source: {
          sourceId: 'gone',
          byteVersion: source.byteVersion,
          byteLength: source.byteLength,
        },
        sources: [],
        selectedBlockId: 'gone',
        locationIndex: 0,
        selection: {
          kind: 'text',
          anchor: { blockId: 'gone', offset: 0 },
          head: { blockId: 'gone', offset: 0 },
        },
        draftScroll: { normal: 13, proofread: 20 },
        panel: true,
        narrowTab: 'draft',
      };
    const restored = restoreStructuredWorkspaceState(
      view,
      draft.content,
      draft.sources,
      'read',
    );
    let rejected = false;
    try {
      validateStructuredWorkspaceState(
        { ...view, sources: [{ source, pageIndex: -1, scrollTop: 0 }] },
        doc.id,
      );
    } catch {
      rejected = true;
    }
    const ActualWorker = window.Worker,
      workerCounts = { live: 0, peak: 0, created: 0 };
    window.Worker = class extends ActualWorker {
      private counted = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name === 'malo-original-pdf') {
          this.counted = true;
          workerCounts.live++;
          workerCounts.created++;
          workerCounts.peak = Math.max(workerCounts.peak, workerCounts.live);
        }
      }
      override terminate() {
        if (this.counted) {
          workerCounts.live--;
          this.counted = false;
        }
        super.terminate();
      }
    };
    const session = createOriginalSourceSession(),
      bytes = resources.find(
        (resource: { id: string }) => resource.id === source.resourceId,
      ).bytes,
      first = await session.open(bytes, source, 'real PDF'),
      pending = session.open(bytes, source, 'cancelled PDF'),
      last = await session.open(
        resources[0].bytes,
        draft.sources[0],
        'real image',
      );
    await pending.catch(() => null);
    let released = false;
    try {
      await first.geometry(0);
    } catch {
      released = true;
    }
    const lastGeometry = await last.geometry(0);
    const cycles: number[] = [];
    try {
      for (let index = 0; index < 3; index++) {
        const start = performance.now();
        await session.open(bytes, source, 'repeat PDF');
        await session.open(
          resources[0].bytes,
          draft.sources[0],
          'repeat image',
        );
        cycles.push(performance.now() - start);
      }
    } finally {
      await session.close();
      window.Worker = ActualWorker;
    }
    let lastReleased = false;
    try {
      await last.geometry(0);
    } catch {
      lastReleased = true;
    }
    return {
      restored,
      rejected,
      released,
      lastReleased,
      lastGeometry,
      workerCounts,
      cycles,
    };
  }, modules);
  expect(result.restored.source!.sourceId).toBe('source-1');
  expect(result.restored.selectedBlockId).toBe('title');
  expect(result.restored.locationIndex).toBeNull();
  expect(result.restored.selection).toBeNull();
  expect(result.rejected).toBe(true);
  expect(result.released).toBe(true);
  expect(result.lastReleased).toBe(true);
  expect(result.lastGeometry.width).toBe(800);
  expect(result.workerCounts).toEqual({ live: 0, peak: 1, created: 4 });
  await writeFile(
    resolve(output, 'source-lifecycle.json'),
    JSON.stringify(
      {
        date: new Date().toISOString(),
        environment: 'Edge isolated browser; real workers',
        pdfFixture: 'cropped-rotated-three-pages.pdf',
        cyclesMs: result.cycles,
        workers: result.workerCounts,
        scope:
          'three PDF/image switches plus rapid superseded opens; not a heap or native performance benchmark',
      },
      null,
      2,
    ),
  );
});
