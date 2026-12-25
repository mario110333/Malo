import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readLibrary } from './support/storage';
import { chooseTheme } from './support/actions';
import { pane } from './support/malo';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const output = resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-10-11-external-sources');
type Original = {
  name: string;
  filePath: string;
  byteVersion: string;
  byteLength: number;
  mediaType: string;
  base64: string;
};
type Bridge = {
  files: Record<string, Original>;
  pickPath: string;
  cancelPick: boolean;
  pauseReads: boolean;
  messages: string[];
};
type Harness = Window & {
  sourceBridge: Bridge;
  originalEditor: Element | null;
};
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(({ page }) =>
  page.on('pageerror', (error) => {
    throw error;
  }),
);
async function setup(page: Page, paired = false) {
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const state: Bridge = {
      files: JSON.parse(sessionStorage.getItem('source-files') ?? '{}'),
      pickPath: 'C:\\Sources\\original.png',
      cancelPick: false,
      pauseReads: false,
      messages: [],
    };
    const emit = (data: unknown) =>
      listeners.forEach((listener) => listener({ data } as MessageEvent));
    Object.assign(window, {
      sourceBridge: state,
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
          postMessage: (message: string) => {
            state.messages.push(message);
            if (!message.startsWith('file:')) return;
            const request = JSON.parse(message.slice(5)) as {
              operation: string;
              requestId: string;
              path?: string;
              expectedVersion?: string;
            };
            if (request.operation === 'cancel-request') return;
            if (state.pauseReads && request.operation === 'original-stat')
              return;
            queueMicrotask(() => {
              const file =
                state.files[
                  request.operation === 'original-pick'
                    ? state.pickPath
                    : (request.path ?? '')
                ];
              const fail = (code: string) =>
                emit({
                  type: 'file-result',
                  requestId: request.requestId,
                  ok: false,
                  error: { code },
                });
              if (request.operation === 'original-pick' && state.cancelPick)
                return fail('cancelled');
              if (request.operation === 'original-stat')
                return emit({
                  type: 'file-result',
                  requestId: request.requestId,
                  ok: true,
                  result: {
                    filePath: request.path,
                    exists: !!file,
                    byteVersion: file?.byteVersion ?? null,
                    byteLength: file?.byteLength ?? null,
                  },
                });
              if (!file) return fail('not-opened');
              if (
                request.expectedVersion &&
                request.expectedVersion !== file.byteVersion
              )
                return fail('changed');
              emit({
                type: 'file-result',
                requestId: request.requestId,
                ok: true,
                result: file,
              });
            });
          },
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const payload = await page.evaluate(
    async (modules) => {
      const { externalSourceStoreFixture } = await import(
          /* @vite-ignore */ modules.fixture
        ),
        { ReaderStorage } = await import(/* @vite-ignore */ modules.storage);
      const fixture = await externalSourceStoreFixture();
      const snapshot = structuredClone(fixture.read()),
        doc = snapshot.imported[0],
        original = await fixture.originalFile(),
        newer = await fixture.image('new bytes');
      doc.sourceLinks = [
        {
          sourceId: 'source-1',
          name: 'original.png',
          path: 'C:\\Sources\\original.png',
          version: structuredClone(doc.recognition!.spec.source),
          pageCount: 1,
          status: 'linked',
        },
      ];
      const resources = await fixture.storage.resourcesFor(snapshot);
      const encode = async (file: File, path: string): Promise<Original> => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        )
          .map((value) => value.toString(16).padStart(2, '0'))
          .join('');
        return {
          name: 'original.png',
          filePath: path,
          byteVersion: hash,
          byteLength: bytes.length,
          mediaType: 'image/png',
          base64: btoa(binary),
        };
      };
      const files = {
        old: await encode(original, 'C:\\Sources\\original.png'),
        newer: await encode(newer, 'C:\\Sources\\original.png'),
      };
      sessionStorage.setItem(
        'source-files',
        JSON.stringify({ 'C:\\Sources\\original.png': files.old }),
      );
      for (const draft of [doc.structured!.saved!, doc.structured!.working!]) {
        for (let index = 0; index < 25; index++)
          draft.content.blocks.push({
            id: `manual-${index}`,
            kind: 'paragraph',
            text: `${draft === doc.structured!.saved ? '旧' : '新'}段落 ${index}`,
            sources: [],
            provenance: 'manual',
            review: 'reviewed',
          });
        draft.content.blocks.push({
          id: 'top-formula',
          kind: 'formula',
          latex: draft === doc.structured!.saved ? 'x^2' : 'x^3',
          display: true,
          sources: [],
          provenance: 'manual',
          review: 'reviewed',
        });
      }
      if (modules.paired) {
        snapshot.imported.push(...['A','B'].map(id => ({
          id, name:'同名稿.md', addedAt:2, origin:'本地导入' as const, content:'原文 ' + id,
          draft:'# ' + id + ' 未存稿\n\n' + Array.from({length:75},(_,i)=>id+' 段落 '+i).join('\n\n'),
        })));
        snapshot.activeId='B';
        snapshot.tabSession={left:{tabs:[{id:'A'}],current:0},right:{tabs:[{id:'B'}],current:0}};
        snapshot.comparison={left:'A',right:'B',focus:'right',ratio:56,sync:false,positions:{}};
      }
      const storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(snapshot, resources);
      storage.close();
      await fixture.shutdown();
      return { files, doc };
    },
    {
      fixture: url('tests/support/external-source-store-fixture.ts'),
      storage: url('lib/reader-storage.ts'),
      paired,
    },
  );
  await page.reload();
  if (paired) {
    await expect(pane(page,'right')).toContainText('B 未存稿');
    return payload;
  }
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(page.locator('.malo-document-menu')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as Harness).originalEditor =
      document.querySelector('.ProseMirror');
  });
  return payload;
}
async function source(page: Page) {
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name: '检查／重新关联来源' }).click();
  return page.getByRole('dialog', { name: '来源与版本', exact: true });
}
async function mode(page: Page, name: string) {
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
test('18-01 18-07 临时核对失联来源，取消同名不同内容的重联后回到两份未存稿', async ({ page }) => {
  await page.setViewportSize({width:1280,height:830});
  const {files,doc} = await setup(page,true);
  const otherPath='C:\\Elsewhere\\original.png';
  expect(files.newer.byteVersion).not.toBe(files.old.byteVersion);
  await page.evaluate(({oldPath, other})=>{
    const bridge=(window as unknown as Harness).sourceBridge;
    delete bridge.files[oldPath];
    bridge.pickPath=other.filePath;
    bridge.files[other.filePath]=other;
    bridge.cancelPick=true;
  }, {oldPath:files.old.filePath,other:{...files.newer,filePath:otherPath}});
  const positions=()=>page.locator('.compare-scroll').evaluateAll(nodes=>nodes.map(node=>node.scrollTop));
  await page.locator('.compare-scroll').evaluateAll(nodes=>nodes.forEach((node,i)=>{node.scrollTop=270+i*310;}));
  await expect.poll(positions).toEqual([270,580]);
  const before=(await readLibrary(page)).imported;
  const row=page.getByRole('treeitem',{name:/校订讲义/});
  if (!await row.isVisible()) await page.locator('#library-trigger').click();
  // The menu and the return action exist before the lazy original workspace can take commands.
  const modulePath=/\/(?:components\/structured-library-workspace\.tsx|structured-library-workspace-[\w-]+\.js)(?:\?|$)/;
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(modulePath,async route=>{await gate;await route.continue();});
  const back=page.getByRole('button',{name:'返回对照',exact:true});
  const command=page.getByRole('menuitem',{name:'检查／重新关联来源'});
  const joined=page.getByRole('menuitem',{name:/^(查看原件|阅读校订稿|编辑校订稿|原件与稿校对|检查／重新关联来源|完整版本差异|比较识别结果|导入复杂识别结果…?)$/});
  try {
    await Promise.all([page.waitForRequest(modulePath,{timeout:3500}),row.click()]);
    await expect(back).toBeEnabled();
    await page.locator('.malo-document-menu > button').click();
    await expect(command).toBeDisabled({timeout:1000});
    await expect(joined).toHaveCount(8);
    await expect(joined.and(page.locator('[aria-disabled=true]'))).toHaveCount(8);
    await expect(page.locator('.malo-document-menu')).toContainText('正在准备校订资料');
  } finally {release();}
  await expect(command).toBeEnabled();
  await expect(joined.and(page.locator('[aria-disabled=true]'))).toHaveCount(0);
  await command.click();
  const dialog=page.getByRole('dialog',{name:'来源与版本',exact:true});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button',{name:'检查来源更新'}).click();
  await expect(dialog).toContainText('磁盘原件失联，库内副本仍可校对');
  await expect(dialog).toContainText(files.old.filePath);
  const pick=dialog.getByRole('button',{name:'选择／重新关联原件'});
  await pick.click();
  await expect(pick).toBeEnabled();
  const retain=dialog.getByRole('button',{name:'保留为新原件版本'});
  await expect(retain).toHaveCount(0);
  await page.evaluate(()=>{(window as unknown as Harness).sourceBridge.cancelPick=false;});
  await pick.click();
  await expect(retain).toBeEnabled();
  await expect(dialog).toContainText(files.newer.byteVersion);
  await dialog.getByRole('button',{name:'返回校订稿'}).click();
  await back.click();
  await expect(pane(page,'left')).toHaveAttribute('data-link-document','A');
  await expect(pane(page,'right')).toHaveAttribute('data-link-document','B');
  await expect(page.locator('.malo-document-menu > button')).toContainText('右栏');
  await expect.poll(positions).toEqual([270,580]);
  const after=(await readLibrary(page)).imported;
  for (const id of ['A','B']) {
    const prior=before.find(item=>item.id===id)!;
    expect(after.find(item=>item.id===id)).toMatchObject({content:prior.content,draft:prior.draft});
  }
  const retained=after.find(item=>item.id===doc.id)!;
  expect(retained.structured).toEqual(doc.structured);
  expect(retained.sourceLinks![0]).toMatchObject({status:'missing',path:files.old.filePath,version:doc.sourceLinks![0].version});
  const requests=await page.evaluate(()=>(window as unknown as Harness).sourceBridge.messages
    .filter(m=>m.startsWith('file:')).map(m=>JSON.parse(m.slice(5)).operation as string));
  expect(requests).toEqual(['original-stat','original-pick','original-pick']);
});
test('saved-only retained originals remain visible, readable and included in full comparison without changing the working manuscript', async ({
  page,
}) => {
  const { doc } = await setup(page);
  await page.evaluate(async (storageUrl) => {
    const { ReaderStorage } = (await import(
      /* @vite-ignore */ storageUrl
    )) as typeof import('../lib/reader-storage');
    const storage = new ReaderStorage();
    const snapshot = (await storage.load())!,
      current = snapshot.imported[0];
    current.structured!.working!.sources =
      current.structured!.working!.sources.filter(
        (source) => source.sourceId !== 'source-other',
      );
    current.structured!.working!.resourceIds =
      current.structured!.working!.resourceIds.filter(
        (id) => id !== 'other-original',
      );
    await storage.save(snapshot);
    storage.close();
  }, url('lib/reader-storage.ts'));
  await page.reload();
  await expect(
    page.locator('select[aria-label="原件来源"] option'),
  ).toHaveCount(2);
  await page.locator('select[aria-label="原件来源"]').selectOption('1');
  await expect(page.locator('.original-page-image img').first()).toBeVisible();
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name: '完整版本差异' }).click();
  const dialog = page.getByRole('dialog', { name: '完整版本差异' });
  await dialog
    .getByRole('combobox', { name: '旧版本', exact: true })
    .selectOption(
      `original:${JSON.stringify(['source-other', doc.structured!.saved!.sources[1].byteVersion, doc.structured!.saved!.sources[1].byteLength, 'other-original'])}`,
    );
  await dialog.getByRole('button', { name: '下一组差异' }).click();
  await expect(dialog).toContainText('来源／记录变化');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  const saved = (await readLibrary(page)).imported[0];
  expect(saved.structured!.working!.sources).toHaveLength(1);
  expect(saved.structured!.saved!.sources).toHaveLength(2);
  expect(saved.structured!.working!.content).toEqual(
    doc.structured!.working!.content,
  );
  expect(saved.recognition!.accepted).toEqual(doc.recognition!.accepted);
});
test('a real multi-page PDF update verifies page count and retains the image original, source positions and manual manuscript', async ({
  page,
}) => {
  const { doc } = await setup(page),
    bytes = await readFile(
      resolve(
        'tests/fixtures/original-source/cropped-rotated-three-pages.pdf',
      ),
    );
  const file: Original = {
    name: 'updated.pdf',
    filePath: 'C:\\Sources\\updated.pdf',
    byteVersion: createHash('sha256').update(bytes).digest('hex'),
    byteLength: bytes.length,
    mediaType: 'application/pdf',
    base64: bytes.toString('base64'),
  };
  await page.evaluate((file) => {
    const bridge = (window as unknown as Harness).sourceBridge;
    bridge.files[file.filePath] = file;
    bridge.pickPath = file.filePath;
  }, file);
  const dialog = await source(page);
  await dialog.getByRole('button', { name: '选择／重新关联原件' }).click();
  await expect(
    dialog.getByRole('button', { name: '保留为新原件版本' }),
  ).toBeEnabled();
  await expect(dialog).toContainText('3 页');
  await dialog.getByRole('button', { name: '保留为新原件版本' }).click();
  await expect(dialog).toContainText('新原件版本已保留，旧原件和人工稿保持。');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await page.locator('select[aria-label="原件来源"]').selectOption('2');
  const pageNumber = page.getByRole('spinbutton', { name: '原件页码', exact: true });
  await expect(pageNumber).toHaveValue('1');
  await expect(pageNumber).toHaveAttribute('max', '3');
  await expect(page.locator('.original-page-image img').first()).toBeVisible();
  const saved = (await readLibrary(page)).imported[0];
  expect(saved.structured!.working!.content).toEqual(
    doc.structured!.working!.content,
  );
  expect(saved.structured!.saved!.content).toEqual(
    doc.structured!.saved!.content,
  );
  expect(saved.recognition!.spec.pageCount).toBe(3);
  expect(saved.recognition!.spec.source.byteVersion).toBe(file.byteVersion);
  expect(saved.recognition!.accepted).toEqual(doc.recognition!.accepted);
  expect(
    await page.evaluate(
      () =>
        document.querySelector('.ProseMirror') ===
        (window as unknown as Harness).originalEditor,
    ),
  ).toBe(true);
});
test('complete image previews release their URLs and long text parts preserve emoji and the final character', async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(async (storageUrl) => {
    const { ReaderStorage } = (await import(
      /* @vite-ignore */ storageUrl
    )) as typeof import('../lib/reader-storage');
    const storage = new ReaderStorage();
    const snapshot = (await storage.load())!,
      doc = snapshot.imported[0];
    for (const draft of [doc.structured!.saved!, doc.structured!.working!]) {
      const image = draft.content.blocks.find(
        (block) => block.kind === 'image',
      )!;
      if (image.kind === 'image')
        image.caption =
          draft === doc.structured!.saved ? '旧图说明' : '新图说明';
      draft.content.blocks.push({
        id: 'long-text',
        kind: 'paragraph',
        text:
          'a'.repeat(19999) +
          '😀' +
          'b'.repeat(20000) +
          (draft === doc.structured!.saved ? '旧末尾' : '新末尾'),
        sources: [],
        provenance: 'manual',
        review: 'reviewed',
      });
    }
    await storage.save(snapshot);
    storage.close();
  }, url('lib/reader-storage.ts'));
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await page.evaluate(() => {
    const owned = new Set<string>(),
      create = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL);
    Object.assign(window, { diffUrls: owned });
    URL.createObjectURL = (blob) => {
      const value = create(blob);
      owned.add(value);
      return value;
    };
    URL.revokeObjectURL = (value) => {
      owned.delete(value);
      revoke(value);
    };
  });
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name: '完整版本差异' }).click();
  const dialog = page.getByRole('dialog', { name: '完整版本差异' });
  await dialog.getByRole('button', { name: /修改 · 图片/ }).click();
  await expect(dialog.locator('img')).toHaveCount(2);
  await expect
    .poll(() =>
      dialog
        .locator('img')
        .evaluateAll((images) =>
          images.every((image) => (image as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true);
  await dialog.getByRole('button', { name: '下一组差异' }).click();
  await dialog.getByRole('button', { name: /修改 · 段落 30 → 30/ }).click();
  const showNew = dialog.getByRole('button', { name: '新版本内容', exact: true });
  if (await showNew.isVisible()) await showNew.click();
  const after = dialog
    .getByRole('region', { name: '新版本内容' })
    .getByRole('region', { name: '文字内容' });
  await dialog.getByRole('region', { name: '新版本内容' }).locator('summary').filter({hasText:'完整文字'}).click();
  await after.getByRole('button', { name: '下一部分' }).click();
  await expect(after.locator('pre')).toContainText('😀');
  await after.getByRole('button', { name: '下一部分' }).click();
  await expect(after.locator('pre')).toContainText('新末尾');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  expect(
    await page.evaluate(
      () => (window as Window & { diffUrls?: Set<string> }).diffUrls?.size,
    ),
  ).toBe(0);
});
test('formal native update retains all human content and old versions without remounting the editor or auto recognition', async ({
  page,
}) => {
  const { files, doc } = await setup(page);
  let dialog = await source(page);
  await dialog.getByRole('button', { name: '检查来源更新' }).click();
  await expect(dialog).toContainText('来源未变化。');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await page.evaluate((file) => {
    (window as unknown as Harness).sourceBridge.files[file.filePath] = file;
  }, files.newer);
  dialog = await source(page);
  await dialog.getByRole('button', { name: '检查来源更新' }).click();
  await expect(
    dialog.getByRole('button', { name: '保留为新原件版本' }),
  ).toBeEnabled();
  await page.screenshot({
    path: resolve(output, 'source-update-porcelain.png'),
  });
  expect(
    (await readLibrary(page)).imported[0].structured!.working!.content,
  ).toEqual(doc.structured!.working!.content);
  await dialog.getByRole('button', { name: '保留为新原件版本' }).click();
  await expect(dialog).toContainText('新原件版本已保留，旧原件和人工稿保持。');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await expect(
    page.locator('select[aria-label="原件来源"] option'),
  ).toHaveCount(doc.structured!.working!.sources.length + 1);
  const saved = (await readLibrary(page)).imported[0];
  expect(saved.structured!.saved!.content).toEqual(
    doc.structured!.saved!.content,
  );
  expect(saved.structured!.working!.content).toEqual(
    doc.structured!.working!.content,
  );
  expect(saved.recognition!.accepted).toEqual(doc.recognition!.accepted);
  expect(saved.recognition!.history).toHaveLength(1);
  expect(saved.recognition!.task).toBeUndefined();
  expect(saved.recognition!.spec.source.byteVersion).toBe(
    files.newer.byteVersion,
  );
  expect(
    await page.evaluate(
      () =>
        document.querySelector('.ProseMirror') ===
        (window as unknown as Harness).originalEditor,
    ),
  ).toBe(true);
  await page.locator('select[aria-label="原件来源"]').selectOption('2');
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.reload();
  await expect(
    page.locator('select[aria-label="原件来源"] option'),
  ).toHaveCount(doc.structured!.working!.sources.length + 1);
  expect(
    (await readLibrary(page)).imported[0].structured!.working!.content,
  ).toEqual(doc.structured!.working!.content);
});
test('changed-again rejection, missing-file relink, picker cancellation and background cancellation protect the draft', async ({
  page,
}) => {
  const { files, doc } = await setup(page);
  await page.evaluate((file) => {
    (window as unknown as Harness).sourceBridge.files[file.filePath] = file;
  }, files.newer);
  const dialog = await source(page);
  await dialog.getByRole('button', { name: '检查来源更新' }).click();
  await expect(
    dialog.getByRole('button', { name: '保留为新原件版本' }),
  ).toBeEnabled();
  await page.evaluate((file) => {
    (window as unknown as Harness).sourceBridge.files[file.filePath] = file;
  }, files.old);
  await dialog.getByRole('button', { name: '保留为新原件版本' }).click();
  await expect(dialog).toContainText('检查后磁盘原件又有变化');
  await page.evaluate(() => {
    delete (window as unknown as Harness).sourceBridge.files[
      'C:\\Sources\\original.png'
    ];
  });
  await dialog.getByRole('button', { name: '检查来源更新' }).click();
  await expect(dialog).toContainText('磁盘原件失联');
  expect((await readLibrary(page)).imported[0].sourceLinks![0].status).toBe(
    'missing',
  );
  await page.evaluate(() => {
    (window as unknown as Harness).sourceBridge.cancelPick = true;
  });
  await dialog.getByRole('button', { name: '选择／重新关联原件' }).click();
  await expect(
    dialog.getByRole('button', { name: '检查来源更新' }),
  ).toBeEnabled();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.evaluate((file) => {
    const bridge = (window as unknown as Harness).sourceBridge;
    bridge.cancelPick = false;
    bridge.pickPath = 'C:\\Moved\\renamed.png';
    bridge.files[bridge.pickPath] = {
      ...file,
      name: 'renamed.png',
      filePath: bridge.pickPath,
    };
  }, files.old);
  await dialog.getByRole('button', { name: '选择／重新关联原件' }).click();
  await expect(
    dialog.getByRole('button', { name: '确认重新关联' }),
  ).toBeEnabled();
  await dialog.getByRole('button', { name: '确认重新关联' }).click();
  await expect(dialog).toContainText('原件已重新关联，人工稿和原页关联保持。');
  const saved = (await readLibrary(page)).imported[0];
  expect(saved.sourceLinks![0].path).toBe('C:\\Moved\\renamed.png');
  expect(saved.structured!.working!.content).toEqual(
    doc.structured!.working!.content,
  );
  expect(saved.structured!.working!.sources).toHaveLength(
    doc.structured!.working!.sources.length,
  );
  await page.evaluate(() => {
    (window as unknown as Harness).sourceBridge.pauseReads = true;
  });
  await dialog.getByRole('button', { name: '检查来源更新' }).click();
  await dialog.getByRole('button', { name: '取消准备' }).click();
  await expect(dialog).toBeHidden();
  expect(
    await page.evaluate(() =>
      (window as unknown as Harness).sourceBridge.messages.some((message) =>
        message.includes('cancel-request'),
      ),
    ),
  ).toBe(true);
});
test('all difference pages, merged table, formula and raw diagnostic records remain accessible in wide and narrow modes', async ({
  page,
}) => {
  await setup(page);
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name: '完整版本差异' }).click();
  const dialog = page.getByRole('dialog', { name: '完整版本差异' });
  await expect(dialog.locator('table td[rowspan="2"]').first()).toBeVisible();
  await expect(dialog.locator('table td[colspan="2"]').first()).toBeVisible();
  await page.screenshot({ path: resolve(output, 'full-diff-porcelain.png') });
  await dialog.getByRole('button', { name: '下一组差异' }).click();
  await expect(
    dialog.getByRole('button', { name: /修改 · 公式/ }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: /修改 · 公式/ }).click();
  await expect(dialog.locator('.katex')).toHaveCount(2);
  await dialog
    .getByRole('combobox', { name: '旧版本', exact: true })
    .selectOption('accepted');
  await expect(dialog).toContainText('部分页无法转换为可编辑对象');
  const raw = dialog.getByRole('button', { name: /完整识别页与诊断/ });
  while (!(await raw.count()))
    await dialog.getByRole('button', { name: '下一组差异' }).click();
  await raw.scrollIntoViewIfNeeded();
  await raw.click();
  await expect(dialog).toContainText('fixture-preserved-warning');
  await expect(dialog).toContainText('人工校对前');
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await chooseTheme(page, '暗色');
  await page.setViewportSize({ width: 480, height: 360 });
  const sources = await source(page);
  await expect(
    sources.getByRole('button', { name: '返回校订稿' }),
  ).toBeInViewport();
  await page.screenshot({ path: resolve(output, 'source-narrow-ink.png') });
  await sources.getByRole('button', { name: '返回校订稿' }).click();
  await mode(page, '编辑校订稿');
  await page.locator('.malo-document-menu > button').click();
  await page.getByRole('menuitem', { name: '完整版本差异' }).click();
  await expect(
    dialog.getByRole('button', { name: '返回校订稿' }),
  ).toBeInViewport();
  await page.screenshot({ path: resolve(output, 'full-diff-narrow-ink.png') });
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
});
test('locked and read-mode source dialogs expose read-only inspection; browser file selection is approved explicitly', async ({
  page,
}) => {
  const { files } = await setup(page);
  await mode(page, '阅读校订稿');
  let dialog = await source(page);
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await mode(page, '锁定文档');
  dialog = await source(page);
  await expect(
    dialog.getByRole('button', { name: '选择／重新关联原件' }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole('button', { name: '检查来源更新' }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await page.locator('.malo-document-menu > button').click();
  await expect(page.getByRole('menuitem', { name: '锁定文档', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].locked)
    .toBe(false);
  await page.evaluate(() => {
    sessionStorage.setItem('source-browser', '1');
  });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('source-browser'))
      Object.defineProperty(window, 'chrome', {
        value: undefined,
        configurable: true,
      });
  });
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  dialog = await source(page);
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'new.png',
    mimeType: 'image/png',
    buffer: Buffer.from(files.newer.base64, 'base64'),
  });
  await expect(
    dialog.getByRole('button', { name: '保留为新原件版本' }),
  ).toBeEnabled();
  const before = (await readLibrary(page)).imported[0];
  await dialog.getByRole('button', { name: '返回校订稿' }).click();
  expect((await readLibrary(page)).imported[0].structured).toEqual(
    before.structured,
  );
});
