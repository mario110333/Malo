import { expect, test, type Page, type Locator } from '@playwright/test';
import { readLibrary } from './support/storage';
import { seedOriginalReading } from './support/original-reading-fixture';
import { coverageControlsPdf } from './support/original-source-fixtures.mjs';

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', {name, exact: true});

async function prepare(page: Page, dialog: Locator, back: string) {
  await button(dialog, '检查本地组件').click();
  const settings = page.getByRole('dialog', {name: '文档增强'});
  const enabled = settings.getByRole('switch', {name: '基础离线 OCR'});
  if (!await enabled.isChecked()) await enabled.check();
  await settings.getByRole('button', {name: /^(准备本地组件|重试准备|重新校验组件)$/}).click();
  await expect(settings).toContainText('本地组件已校验', {timeout: 30000});
  await button(settings, back).click();
  await expect(dialog).toBeVisible();
}

function characterErrors(expected: string, actual: string) {
  const chars = (value: string) => Array.from(value.normalize('NFC').replace(/\s/g, ''));
  const target = chars(expected);
  const row = Array.from({length: target.length + 1}, (_, i) => i);
  for (const next of chars(actual)) {
    let previous = row[0]++;
    for (let j = 1; j < row.length; j++) {
      const cost = previous + Number(next !== target[j-1]);
      previous = row[j];
      row[j] = Math.min(row[j-1] + 1, previous + 1, cost);
    }
  }
  return {errors: row[target.length], total: target.length};
}

test.beforeEach(async ({context, baseURL}) => {
  await context.route(url => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin, async route => {
    await route.abort();
    throw new Error('Unexpected external request: ' + new URL(route.request().url()).host);
  });
});

for (const [language, lines] of [
  ['eng', ['MALO LIBRARY 2026.', 'Read page 12, save 34 notes.', 'Return to the station at 08:30.']],
  ['chi_sim', ['阅读记录2026年。', '原文共有12页，保存34条笔记。', '清晨的列车开往远方。']],
] as const) {
  test('O02 · 离线识图、旋转与清晰样张 ' + language, async ({page}, info) => {
    await page.goto('/');
    await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
    const before = await readLibrary(page);
    const png = await page.evaluate(({language, lines}) => {
      const image = document.createElement('canvas');
      image.width = 300;
      image.height = 1280;
      const ctx = image.getContext('2d')!;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, image.width, image.height);
      ctx.translate(0, image.height);
      ctx.rotate(-Math.PI / 2);
      ctx.font = language === 'eng' ? '52px Arial' : '52px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'black';
      lines.forEach((line, i) => ctx.fillText(line, 48, 83 + i * 84));
      return image.toDataURL().split(',')[1];
    }, {language, lines});
    await button(page, 'Malo').click();
    await page.getByRole('menuitem', {name: '识别图片', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: '识别图片', exact: true});
    await dialog.getByLabel('选择图片', {exact:true}).setInputFiles({
      name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    });
    await expect(dialog.locator('.original-page-image img')).toBeVisible();
    await dialog.getByLabel('OCR语言').selectOption(language);
    await dialog.getByLabel('识别前旋转').selectOption('90');
    await prepare(page, dialog, '返回图片识别');
    await button(dialog, '开始识别').click();
    const result = dialog.getByLabel('图片识别结果');
    await expect(result).toBeVisible({timeout: 30000});
    const actual = await result.inputValue(), expected = lines.join('\n');
    const {errors, total} = characterErrors(expected, actual);
    console.log(JSON.stringify({language, expected, actual, errors, total}));
    await info.attach('sample.png', {body: Buffer.from(png,'base64'), contentType:'image/png'});
    await expect(button(dialog, '继续整理')).toBeEnabled();
    await button(dialog, '关闭').last().click();
    await expect(dialog).toHaveCount(0);
    expect((await readLibrary(page)).imported).toEqual(before.imported);
    expect(errors / total).toBeLessThanOrEqual(0.03);
  });
}

async function readOriginal(page: Page) {
  return page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const request = indexedDB.open('moonreader-library');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('resources');
      const read = tx.objectStore('resources').getAll();
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => {
        db.close();
        const bytes = read.result.find(item => item.role === 'original')?.bytes as Blob | undefined;
        if (!bytes) return reject(new Error('missing-original'));
        bytes.arrayBuffer().then(buffer => resolve([...new Uint8Array(buffer)]), reject);
      };
    };
  }));
}

test('O03–04 · 正式库混合 PDF 断点、失败页、主动续跑和人工表格公式保护', async ({page, context}) => {
  const [invoice, station] = await page.evaluate(() => {
    const image = document.createElement('canvas');
    image.width = 800; image.height = 1200;
    const ctx = image.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, image.width, image.height);
    ctx.fillStyle = 'black'; ctx.font = '44px Arial';
    ctx.fillText('Invoice 2026', 120, 600);
    const invoice = image.toDataURL('image/jpeg', .98).split(',')[1];
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, image.width, image.height);
    ctx.translate(0, 1200); ctx.rotate(-Math.PI/2);
    ctx.fillStyle = 'black'; ctx.fillText('STATION 2026', 180, 350);
    return [invoice, image.toDataURL('image/jpeg', .98).split(',')[1]];
  });
  const pdf = [...coverageControlsPdf(invoice, station)];
  const doc = await seedOriginalReading(page, {pdf, pageCount:5});
  const dialog = (p: Page) => p.getByRole('dialog', {name: '识别原件', exact:true});
  const recognition = async (p: Page) => (await readLibrary(p)).imported[0].recognition!;
  const open = async (p: Page) => {
    await button(p.locator('.malo-proof-slot'), '原件').click();
    await button(p, '本地识别').click();
    await expect(dialog(p)).toBeVisible();
  };
  await open(page);
  await dialog(page).getByLabel('识别页码').fill('1,4,5');
  await dialog(page).getByLabel('OCR语言').selectOption('eng');
  await prepare(page, dialog(page), '返回原任务');
  await page.evaluate(() => {
    // Fail the second raster encode and delay the third, never replace OCR or storage.
    const encode = Reflect.get(HTMLCanvasElement.prototype, 'toBlob') as HTMLCanvasElement['toBlob'];
    let n = 0;
    HTMLCanvasElement.prototype.toBlob = function(callback, ...args) {
      if (this.width * this.height === 800 * 1200) {
        n++;
        if (n === 2) return callback(null);
        if (n === 3) {
          HTMLCanvasElement.prototype.toBlob = encode;
          encode.call(this, blob => setTimeout(() => callback(blob), 4000), ...args);
          return;
        }
      }
      encode.call(this, callback, ...args);
    };
  });
  await button(dialog(page), '开始识别').click();
  const states = async () => (await recognition(page)).task?.pages.map(item => item.state);
  await expect.poll(states, {timeout: 15000, intervals:[100]}).toEqual(['complete', 'failed', 'running']);
  await button(page, '取消识别').click();
  await expect.poll(async () => (await recognition(page)).task?.state).toBe('cancelled');
  const paused = await recognition(page);
  expect(paused.task!.pages.map(item => item.state)).toEqual(['complete','failed','pending']);
  expect(paused.task!.pages[1].errorCode).toBe('original-raster-encoding-failed');
  expect(paused.candidates![0].rawText).toContain('Brief note');
  console.log('paused', JSON.stringify(paused.task!.pages));
  await page.close();
  const next = await context.newPage();
  const ocrFiles: string[] = [];
  next.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/ocr/v7-fast/')) ocrFiles.push(path);
  });
  await next.goto('/');
  await expect(next.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(next.locator('.original-page-image img')).toBeVisible();
  expect(await recognition(next)).toEqual(paused);
  expect((await readLibrary(next)).imported[0].structured).toEqual(doc.structured);
  expect(ocrFiles).toEqual([]);
  await button(next, '继续识别').click();
  const form = dialog(next);
  await expect(form.getByLabel('识别页码')).toHaveValue('1,4,5');
  await expect(form.getByLabel('OCR语言')).toHaveValue('eng');
  await expect(form.getByLabel('OCR语言')).toBeDisabled();
  await prepare(next, form, '返回原任务');
  await button(form, '继续识别').click();
  await expect.poll(async () => (await recognition(next)).task?.state, {timeout: 30000}).toBe('completed');
  const done = await recognition(next);
  console.log('resumed', JSON.stringify(done.task!.pages), done.candidates!.map(item => item.rawText));
  expect(done.task!.id).toBe(paused.task!.id);
  expect(done.task!.pages.map(item => item.attempts)).toEqual([1,2,2]);
  expect(done.candidates![0]).toEqual(paused.candidates![0]);
  expect(done.candidates!.map(item => item.pageIndex)).toEqual([0,3,4]);
  expect(done.candidates![2].rawText).toContain('STATION 2026');
  expect(ocrFiles).toContain('/ocr/v7-fast/lang/eng.traineddata');
  await button(next, '新范围识别').click();
  await form.getByLabel('识别页码').fill('4');
  await form.getByLabel('识别前旋转').selectOption('180');
  await button(form, '开始新识别').click();
  await expect.poll(async () => (await recognition(next)).history?.length, {timeout: 15000}).toBe(1);
  await expect.poll(async () => (await recognition(next)).task?.state, {timeout: 30000}).toBe('completed');
  const changed = await recognition(next);
  expect(changed.task!.spec.optionsVersion).not.toBe(done.task!.spec.optionsVersion);
  expect(changed.history![0].candidates).toEqual(done.candidates);
  expect(changed.candidates![0].id).not.toBe(done.candidates![1].id);
  expect((await readLibrary(next)).imported[0].structured).toEqual(doc.structured);
  expect(await readOriginal(next)).toEqual(pdf);
  await next.close();
});

test('O01–02 · 组件缺失返回原图，恢复组件后真实框选只保留本页选区', async ({page}) => {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const before = await readLibrary(page);
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000; canvas.height = 500;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1000, 500);
    ctx.fillStyle = 'black'; ctx.font = '48px Arial';
    ctx.fillText('FIRST RECORD 2026', 180, 120);
    ctx.fillText('SECOND RECORD 2027', 180, 420);
    return canvas.toDataURL().split(',')[1];
  }), 'base64');
  await button(page, 'Malo').click();
  await page.getByRole('menuitem', {name:'识别图片', exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'识别图片', exact:true});
  await dialog.getByLabel('选择图片', {exact:true}).setInputFiles({name:'records.png',mimeType:'image/png',buffer:png});
  await expect(dialog.locator('.original-page-image img')).toBeVisible();
  await dialog.getByLabel('OCR语言').selectOption('eng');
  const resource = '**/ocr/v7-fast/lang/eng.traineddata';
  await page.route(resource, route => route.fulfill({status:404}));
  await button(dialog, '检查本地组件').click();
  const settings = page.getByRole('dialog', {name:'文档增强'});
  await settings.getByRole('switch', {name:'基础离线 OCR'}).check();
  await button(settings, '准备本地组件').click();
  await expect(settings).toContainText('本地组件文件缺失');
  await button(settings, '返回图片识别').click();
  await expect(dialog.locator('.image-quick-name')).toHaveText('records.png');
  await expect(button(dialog, '开始识别')).toBeDisabled();
  expect((await readLibrary(page)).imported).toEqual(before.imported);
  await page.unroute(resource);
  await prepare(page, dialog, '返回图片识别');
  await dialog.getByLabel('只识别框选区域', {exact:true}).check();
  await dialog.getByLabel('左侧 %').fill('0');
  await dialog.getByLabel('顶部 %').fill('0');
  await dialog.getByLabel('宽度 %').fill('100');
  await dialog.getByLabel('高度 %').fill('50');
  await button(dialog, '开始识别').click();
  await expect(dialog.getByLabel('图片识别结果')).toHaveValue(/FIRST RECORD 2026/, {timeout:15000});
  await button(dialog, '继续整理').click();
  await expect(dialog).toBeHidden();
  // Reload before the editor mounts. The original, result and active tab
  // must already have committed together when the dialog disappears.
  await page.reload();
  await expect(page.locator('.ProseMirror')).toContainText('FIRST RECORD 2026');
  await expect(page.locator('.ProseMirror')).not.toContainText('SECOND RECORD');
  const library = await readLibrary(page);
  const accepted = library.imported.find(item => item.id === library.activeId)!.recognition!.accepted;
  expect(accepted).toHaveLength(1);
  expect(accepted[0]).toMatchObject({pageIndex:0,region:{x:0,y:0}});
  expect(accepted[0].region?.width).toBeCloseTo(1000, 6);
  expect(accepted[0].region?.height).toBeCloseTo(250, 6);
  expect(await readOriginal(page)).toEqual([...png]);
});
