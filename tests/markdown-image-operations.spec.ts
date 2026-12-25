import { test, expect, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const artifact = resolve(
  process.env.MALO_IMAGE_EVIDENCE || 'output/2026-12-02-markdown-images',
);
async function open(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
}
async function png(page: Page) {
  return Buffer.from(
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 220;
      c.height = 110;
      const g = c.getContext('2d')!;
      g.fillStyle = '#316148';
      g.fillRect(0, 0, 220, 110);
      g.fillStyle = 'white';
      g.font = '20px sans-serif';
      g.fillText('Malo figure 7', 21, 61);
      return [
        ...new Uint8Array(
          await (
            await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!)))
          ).arrayBuffer(),
        ),
      ];
    }),
  );
}
async function stored(page: Page) {
  return page.evaluate(async () => {
    function complete<T>(request: IDBRequest<T>): Promise<T> {
      return new Promise((ok, fail) => {
        request.onsuccess = () => ok(request.result);
        request.onerror = () => fail(request.error);
      });
    }
    const db = await complete(indexedDB.open('moonreader-library'));
    try {
      const tx = db.transaction(['documents', 'resources'], 'readonly');
      const [docs, resources] = await Promise.all([
        complete(tx.objectStore('documents').getAll()) as Promise<
          import('../lib/documents').ReaderDocument[]
        >,
        complete(tx.objectStore('resources').count()),
      ]);
      return {
        docs: docs.map((doc) => ({
          name: doc.name,
          id: doc.id,
          source: doc.draft ?? doc.content,
        })),
        resources,
      };
    } finally {
      db.close();
    }
  });
}
async function importNote(page: Page, source: string) {
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'figure-fixture.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(source),
  });
  if (await page.locator('#document-library[data-expanded=true]').isVisible())
    await page.locator('#library-trigger').click();
}
test('Markdown reading and editing open image AI directly, prevent internal drags, leave the library and bytes unchanged', async ({
  page,
}) => {
  await open(page);
  const bytes = await png(page);
  await page.route('**/figure%207.png', (route) =>
    route.fulfill({ contentType: 'image/png', body: bytes }),
  );
  const note = '可编辑段落\n\n![逐图](<figure 7.png>)';
  await importNote(page, note);
  for (const edit of [false, true]) {
    if (edit)
      await page
        .locator('article.markdown-body')
        .getByText('可编辑段落')
        .click();
    const image = page
      .locator(edit ? '.ProseMirror img' : 'article.markdown-body img')
      .first();
    await expect
      .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBe(220);
    await image.hover();
    const tool = page
      .getByRole('group', { name: '图片工具' })
      .getByRole('button', { name: '图片 AI' });
    await expect(tool).toBeVisible();
    if (!edit) {
      await mkdir(artifact, { recursive: true });
      await page.screenshot({
        path: resolve(artifact, 'markdown-image-ai.png'),
      });
    }
    expect(
      await image.evaluate(
        (el) =>
          !el.dispatchEvent(
            new DragEvent('dragstart', {
              bubbles: true,
              cancelable: true,
              dataTransfer: new DataTransfer(),
            }),
          ),
      ),
    ).toBeTruthy();
    await tool.click();
    const dialog = page.getByRole('dialog', { name: '图片 AI' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  }
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.filter((d) => d.name === 'figure-fixture.md')
          .length,
    )
    .toBe(1);
  const before = await stored(page);
  expect(before.docs.find((d) => d.name === 'figure-fixture.md')?.source).toBe(
    note,
  );
  expect(before.resources).toBe(0);
  await page.reload();
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  expect(await stored(page)).toEqual(before);
});

test('manual replacement of the second broken reference preserves the first use and shared definition, and can be undone', async ({
  page,
}) => {
  await open(page);
  const bytes = await png(page);
  const note =
    '第一处 ![一][共享]\n\n第二处 ![二][共享]\n\n[共享]: lost.png "原图"';
  await page.route('**/lost.png', (route) =>
    route.fulfill({ status: 404, body: '' }),
  );
  await importNote(page, note);
  const second = page.locator('article.markdown-body img').nth(1);
  const repair = second.locator('xpath=following-sibling::*[1]').getByRole('button', { name:'替换图片' });
  await expect(repair).toBeVisible();
  await second.hover();
  await second.focus();
  await expect(page.locator('.markdown-image-tools')).toHaveCount(1);
  await expect(page.locator('.markdown-image-tools').getByRole('button', { name:'替换图片' })).toHaveCount(0);
  const invalidPicker = page.waitForEvent('filechooser');
  await repair.click();
  await (await invalidPicker).setFiles({name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('bad image')});
  await expect(repair.locator('..')).toContainText('图片引用未修改，请重新选择当前图片。');
  const picker = page.waitForEvent('filechooser');
  await repair.click();
  await (
    await picker
  ).setFiles({ name: 'restored.png', mimeType: 'image/png', buffer: bytes });
  await page.getByRole('dialog',{name:'预览替换图片'}).getByRole('button',{name:'确认替换'}).click();  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((d) => d.name === 'figure-fixture.md')
          ?.source,
    )
    .toContain('第二处 ![二](data:image/png;base64,');
  const result = (await stored(page)).docs.find(
    (d) => d.name === 'figure-fixture.md',
  )!.source;
  expect(result).toBe(
    note.replace(
      '![二][共享]',
      '![二](data:image/png;base64,' + bytes.toString('base64') + ' "原图")',
    ),
  );
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  await mkdir(artifact, { recursive: true });
  const saved = resolve(artifact, 'repaired-reference.md');
  await (await download).saveAs(saved);
  expect((await readFile(saved, 'utf8')).replace(/^\uFEFF/, '')).toBe(result);
  await page
    .locator('.image-repair-receipt')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((d) => d.name === 'figure-fixture.md')
          ?.source,
    )
    .toBe(note);
  const fresh = await page
    .context()
    .browser()!
    .newContext({ baseURL: new URL(page.url()).origin });
  const reopened = await fresh.newPage();
  await open(reopened);
  await reopened
    .locator('input[data-open-files]')
    .setInputFiles(saved);
  await expect
    .poll(() =>
      reopened
        .locator('article.markdown-body img')
        .nth(1)
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBe(220);
  await fresh.close();
});

test('reference-style images keep their pixels and AI entry after activating the visual editor', async ({
  page,
}) => {
  await open(page);
  const bytes = await png(page);
  await page.route('**/figure.png', (route) =>
    route.fulfill({ contentType: 'image/png', body: bytes }),
  );
  const note =
    '普通可编辑文字\n\n![显式][图七]\n\n![图七]\n\n[图七]: figure.png "附图七"';
  await importNote(page, note);
  await expect(page.locator('article.markdown-body img')).toHaveCount(2);
  await page
    .locator('article.markdown-body')
    .getByText('普通可编辑文字')
    .click();
  const images = page.locator('.ProseMirror img');
  await expect
    .poll(() =>
      images.evaluateAll((items) =>
        items.map((item) => (item as HTMLImageElement).naturalWidth),
      ),
    )
    .toEqual([220, 220]);
  await images.nth(1).hover();
  await page
    .getByRole('group', { name: '图片工具' })
    .getByRole('button', { name: '图片 AI' })
    .click();
  await expect(page.getByRole('dialog', { name: '图片 AI' })).toBeVisible();
  expect(
    (await stored(page)).docs.find((doc) => doc.name === 'figure-fixture.md')
      ?.source,
  ).toBe(note);
});

test('opening the same standalone PNG twice reuses one original and presents only relevant controls', async ({
  page,
}) => {
  await open(page);
  const bytes = await png(page),
    input = page.locator('input[data-open-files]');
  for (let pass = 0; pass < 2; pass++) {
    await input.setInputFiles({
      name: 'same-figure.png',
      mimeType: 'image/png',
      buffer: bytes,
    });
    await expect(page.locator('.standalone-image-reader img')).toBeVisible();
    await expect(
      page.getByRole('button', { name: '图片 AI', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: '识别原件', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText('原件已保存，尚未识别', { exact: false }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '结构编辑', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '下一页', exact: true }),
    ).toHaveCount(0);
  }
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.filter((d) => d.name === 'same-figure.png')
          .length,
    )
    .toBe(1);
  expect((await stored(page)).resources).toBe(1);
  await mkdir(artifact, { recursive: true });
  await page.screenshot({ path: resolve(artifact, 'standalone-image.png') });
});

test('native locator result restores the preview immediately and adopting or undoing changes only the selected reference', async ({
  page,
}) => {
  const note = '![甲](lost.png)\n\n![乙](lost.png)';
  await page.addInitScript((note) => {
    const doc = {
      id: 'repair-figure',
      name: 'repair.md',
      content: note,
      origin: '本地导入',
      addedAt: 1,
      sourceKind: 'local',
      encoding: 'utf-8',
      fileVersion: 'v1',
      filePath: 'D:/fixture/repair.md',
      assetRoot: 'D:/fixture',
    };
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({ imported: [doc], activeId: doc.id }),
    );
    const events = new Set<(e: { data: unknown }) => void>(),
      requests: string[] = [];
    Object.assign(window, {
      imageRepairCalls: requests,
      chrome: {
        webview: {
          addEventListener: (_: string, fn: (e: { data: unknown }) => void) =>
            events.add(fn),
          removeEventListener: (
            _: string,
            fn: (e: { data: unknown }) => void,
          ) => events.delete(fn),
          postMessage: (value: string) => {
            if (!value.startsWith('file:')) return;
            const msg = JSON.parse(value.slice(5));
            requests.push(msg.operation);
            if (msg.operation === 'insert-image')
              Object.assign(window, { imageRepairBytes: msg.imageBase64 });
            const result =
              msg.operation === 'locate-image' &&
              msg.path === doc.filePath &&
              msg.link === 'lost.png'
                ? { relativePath: 'moved.assets/found.png' }
                : msg.operation === 'insert-image' &&
                    msg.path === doc.filePath &&
                    typeof msg.imageBase64 === 'string'
                  ? {
                      relativePath: 'moved.assets/replacement.png',
                      filePath: 'D:/fixture/moved.assets/replacement.png',
                    }
                  : msg.operation === 'stat'
                    ? {
                        exists: true,
                        filePath: doc.filePath,
                        fileVersion: doc.fileVersion,
                      }
                    : msg.operation === 'confirm-image'
                      ? { content: '' }
                      : null;
            queueMicrotask(() =>
              events.forEach((fn) =>
                fn({
                  data: {
                    type: 'file-result',
                    requestId: msg.requestId,
                    ok: !!result,
                    result,
                  },
                }),
              ),
            );
          },
        },
      },
    });
  }, note);
  await page.route('https://moon-file.local/image?**', (route) => {
    if (
      new URL(route.request().url()).searchParams
        .get('path')
        ?.endsWith('/moved.assets/found.png')
    )
      return route.fulfill({
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ioAAAAASUVORK5CYII=',
          'base64',
        ),
      });
    return route.fulfill({ status: 404, body: '' });
  });
  await open(page);
  const images = page.locator('article.markdown-body img');
  await expect
    .poll(() =>
      images.evaluateAll((imgs) =>
        imgs.map((img) => (img as HTMLImageElement).naturalWidth),
      ),
    )
    .toEqual([1, 1]);
  expect(
    (await stored(page)).docs.find((doc) => doc.id === 'repair-figure')?.source,
  ).toBe(note);
  await images.nth(1).focus();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '替换图片' }).click();
  // The native importer recognizes this 24-byte PNG header; no decoder can
  // display it. A repair must not write an orphan asset or change Markdown.
  const truncated = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', 'base64');
  await (
    await picker
  ).setFiles({
    name: 'truncated.png',
    mimeType: 'image/png',
    buffer: truncated,
  });
  await expect(
    page.getByText('图片引用未修改，请重新选择当前图片。'),
  ).toBeVisible();
  expect(
    (await stored(page)).docs.find((doc) => doc.id === 'repair-figure')?.source,
  ).toBe(note);
  await page.getByRole('button', { name: '采用已找回的图片' }).click();
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((doc) => doc.id === 'repair-figure')
          ?.source,
    )
    .toBe('![甲](lost.png)\n\n![乙](moved.assets/found.png)');
  await page
    .locator('.image-repair-receipt')
    .getByRole('button', { name: '撤销', exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((doc) => doc.id === 'repair-figure')
          ?.source,
    )
    .toBe(note);
  const calls = await page.evaluate(
    () =>
      (window as unknown as { imageRepairCalls: string[] }).imageRepairCalls,
  );
  expect(calls).toContain('locate-image');
  expect(calls).not.toContain('insert-image');
  expect(calls).not.toContain('save');
  await images.nth(1).focus();
  const valid = await png(page),
    nextPicker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '替换图片' }).click();
  await (
    await nextPicker
  ).setFiles({ name: 'valid.png', mimeType: 'image/png', buffer: valid });
  await page.getByRole('dialog',{name:'预览替换图片'}).getByRole('button',{name:'确认替换'}).click();  await expect
    .poll(
      async () =>
        (await stored(page)).docs.find((doc) => doc.id === 'repair-figure')
          ?.source,
    )
    .toBe('![甲](lost.png)\n\n![乙](moved.assets/replacement.png)');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { imageRepairBytes: string }).imageRepairBytes,
    ),
  ).toBe(valid.toString('base64'));
});

test('09-05 · 图片替换先预览，取消不改文，按引用删除可撤销，本地识别只进准备页',async({page})=>{
  await open(page);
  const raster = await png(page);
  const href = 'data:image/png;base64,'+raster.toString('base64');
  const text = '第一句\n\n![甲]('+href+')\n\n第二句\n\n![乙]('+href+')';
  await importNote(page,text);
  const content = async()=>(await stored(page)).docs.find(doc=>doc.name==='figure-fixture.md')?.source;
  const image=page.locator('article img[alt="乙"]');
  const tools=page.locator('.markdown-image-tools');
  await image.focus();
  const picker=page.waitForEvent('filechooser');
  await tools.getByRole('button',{name:'替换图片'}).click();
  await (await picker).setFiles({name:'preview.png',mimeType:'image/png',buffer:raster});
  const proposal=page.getByRole('dialog',{name:'预览替换图片'});
  await expect(proposal.locator('img')).toBeVisible();
  await expect(proposal.getByRole('button',{name:'取消'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect.poll(content).toBe(text);
  await image.focus();
  await tools.getByRole('button',{name:'删除图片'}).click();
  await page.getByRole('dialog',{name:'删除图片引用'}).getByRole('button',{name:'删除此处引用'}).click();
  await expect.poll(content).toBe(text.split('![乙]')[0]);
  await page.locator('.image-repair-receipt').getByRole('button',{name:'撤销'}).click();
  await expect.poll(content).toBe(text);
  await image.focus();
  await tools.getByRole('button',{name:'本地识别'}).click();
  const local=page.getByRole('dialog',{name:'识别图片',exact:true});
  await expect(local.locator('.image-quick-preview img')).toBeVisible();
  await expect(local.locator('textarea')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(local).toHaveCount(0);
  expect((await stored(page)).resources).toBe(0);
  await page.locator('article').getByText('第一句').click();
  const original=page.locator('.ProseMirror img[alt="乙"]');
  await original.click();
  await expect(page.locator('.media-viewer[open]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(content).toBe(text);
});
