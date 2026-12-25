import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { seedOriginalReading } from './support/original-reading-fixture';
import { readLibrary } from './support/storage';
const output=process.env.MALO_AI_UI_EVIDENCE_DIR??'output/2026-11-13-selection-ai-evidence';
const endpoint = 'https://csv-output.invalid/v1/chat/completions';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const data = (page: Page) => page.locator('.selection-ai-data-panel:visible');
const exportCsv = (page: Page) => data(page).getByRole('button', { name: '下载已核对 CSV', exact: true });

// Independent CSV reader: delimiters/newlines inside quoted fields remain data.
function csvRows(content: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = '', quoted = false;
  for (let at = 1; at < content.length; at++) {
    const char = content[at];
    if (char === '"') {
      if (quoted && content[at + 1] === '"') { field += '"'; at++; } else quoted = !quoted;
    } else if (!quoted && char === ',') { row.push(field); field = ''; }
    else if (!quoted && char === '\r' && content[at + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; at++; }
    else field += char;
  }
  expect(quoted).toBe(false); expect(field).toBe(''); expect(row).toEqual([]); return rows;
}
async function service(page: Page) {
  await page.evaluate(async ({ url, endpoint }) => {
    const { configureAiService } = await import(/* @vite-ignore */ url) as typeof import('../lib/ai-service');
    await configureAiService({ endpoint, model: 'synthetic-model' }, 'synthetic-credential');
  }, { url: url('lib/ai-service.ts'), endpoint });
}
async function selectText(page: Page, original: boolean) {
  const target = original ? page.locator('.original-pdf-text-layer [data-original-text-run]').first() : page.locator('.markdown-body:visible p').first();
  await expect(target).toBeVisible();
  await target.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  await page.getByRole('button', { name:'选区 AI', exact: true }).click();
  await page.locator('.selection-ai-panel').getByRole('button',{name:original?'按所选原文问答':'问这段', exact: true }).click();
  await page.locator('.selection-ai-question-panel').getByRole('button', { name: '提取字段与表格', exact: true }).click();
  const quote = await data(page).locator('.ai-content > details blockquote').first().textContent(); expect(quote).not.toBeNull(); return quote!;
}
const choose = (page: Page, name: string) => data(page).locator('.ai-data-card').filter({ has: page.getByRole('heading', { name, exact: true }) }).getByRole('radio').check();

test('production reviewed CSV downloads real UTF8 Chinese rows with exact quotes/newlines, formula protection and unselected fields excluded', async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  const source = '# CSV样板\n\n编号001，单价120元/月，备注="甲,乙"\n第二行；公式=SUM(A1)。\n\n未选正文不得发送。';
  await page.addInitScript(source => localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
    { id: 'csv-source', name: '中文样板.md', content: source, origin: '本地导入', addedAt: 1 },
    { id: 'other', name: '另一资料.md', content: '未选资料', draft: '独立人工稿', origin: '本地导入', addedAt: 2 },
  ], activeId: 'csv-source' })), source);
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await service(page); const quote = await selectText(page, false), memo = quote.slice(quote.indexOf('"'), quote.indexOf('；公式'));
  expect(memo).toMatch(/^"甲,乙"\s+第二行$/u);
  await page.route(endpoint, async route => {
    const input = JSON.parse(route.request().postDataJSON().messages[1].content); expect(input.evidence.fragments).toHaveLength(1); expect(input.evidence.fragments[0].quote).toBe(quote);
    const candidate = (value: string | null) => value === null ? { value: null, unit: null, citations: [], missingReason: '未提供日期\n请核对原件' } : { value, unit: null, citations: [{ fragmentId: 'e1', quote }] };
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ fields: [
      { id: 'id', label: '编号', candidates: [candidate('001')] }, { id: 'memo', label: '备注', candidates: [candidate(memo)] },
      { id: 'formula', label: '公式', candidates: [candidate('=SUM(A1)')] }, { id: 'date', label: '日期', candidates: [candidate(null)] },
      { id: 'unselected', label: '不应输出的字段', candidates: [candidate('120')] },
    ], tables: [] }) } }] } });
  });
  await data(page).getByLabel('提取哪些字段或表格', { exact: true }).fill('提取编号、备注、公式和日期');
  await data(page).getByRole('button', { name: '发送片段并提取', exact: true }).click();
  await expect(exportCsv(page)).toBeDisabled();
  for (const name of ['编号', '备注', '公式', '日期']) await choose(page, name);
  const pending = page.waitForEvent('download'); await exportCsv(page).click(); const download = await pending;
  expect(download.suggestedFilename()).toBe('已核对提取结果.csv');
  const path = resolve(output,'reviewed-fields.csv'); await download.saveAs(path);
  const bytes = await readFile(path); expect([...bytes.subarray(0, 3)]).toEqual([239, 187, 191]);
  const rows = csvRows(bytes.toString('utf8'));
  expect(rows[0]).toEqual(['字段或合并表头', '行ID', '上下文', '实际范围', '值', '单位', '选择状态', '出处', '原句']);
  expect(rows.every(row => row.length === 9)).toBe(true);
  expect(rows.find(row => row[0] === '编号')![4]).toBe('001'); expect(rows.find(row => row[0] === '备注')![4]).toBe(memo);
  expect(rows.find(row => row[0] === '公式')![4]).toBe("'=SUM(A1)"); expect(rows.find(row => row[0] === '日期')![6]).toBe('已人工选择；缺项：未提供日期\n请核对原件');
  expect(rows.some(row => row[0] === '不应输出的字段')).toBe(false);
  expect(rows.find(row => row[0] === '编号')![7]).toContain('中文样板.md'); expect(rows.find(row => row[0] === '编号')![8]).toBe(quote);
  await expect(data(page)).toContainText('已交给浏览器下载');
  const stored = await readLibrary(page); expect(stored.imported).toHaveLength(2); expect(stored.imported[0].content).toBe(source); expect(stored.imported[1].draft).toBe('独立人工稿');
});

test('original-page CSV keeps fixed provenance and preserves review after empty results, cancelled preparation and a download error', async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  const original = await seedOriginalReading(page); await service(page); const quote = await selectText(page, true);
  await page.route(endpoint, async route => {
    const input = JSON.parse(route.request().postDataJSON().messages[1].content);
    const fields = input.question === '空结果' ? [] : [{ id: 'original', label: '原页,含"引号"\n第二行', candidates: [{ value: quote, unit: null, citations: [{ fragmentId: 'e1', quote }] }] }];
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ fields, tables: [] }) } }] } });
  });
  let downloads = 0; page.on('download', () => downloads++);
  await data(page).getByLabel('提取哪些字段或表格', { exact: true }).fill('空结果'); await data(page).getByRole('button', { name: '发送片段并提取', exact: true }).click();
  await expect(data(page)).toContainText('本次没有可提取的字段或表格'); await expect(exportCsv(page)).toBeDisabled(); expect(downloads).toBe(0);
  await data(page).getByLabel('提取哪些字段或表格', { exact: true }).fill('提取原句'); await data(page).getByRole('button', { name: '发送片段并提取', exact: true }).click();
  await data(page).getByRole('radio').check();
  let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/lib/selection-ai-file-output.ts', async route => { await gate; await route.continue(); });
  await exportCsv(page).click(); await data(page).getByRole('button', { name: '取消 CSV 准备', exact: true }).click();
  await expect(data(page)).toContainText('已取消 CSV 准备'); await expect(data(page).getByRole('radio')).toBeChecked();
  release(); await page.evaluate(async moduleUrl => { await import(/* @vite-ignore */ moduleUrl); }, url('lib/selection-ai-file-output.ts')); expect(downloads).toBe(0);
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = object => { if (object instanceof Blob && object.type === 'text/csv;charset=utf-8') { URL.createObjectURL = create; throw new Error('injected-csv-download-failure'); } return create(object); };
  });
  await exportCsv(page).click(); await expect(data(page)).toContainText('CSV 下载未开始'); expect(downloads).toBe(0); await expect(data(page).getByRole('radio')).toBeChecked();
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(data(page).locator('.ai-footer output').filter({ hasText: 'CSV 下载未开始' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve(output,'extraction-csv-480.png') });
  const pending = page.waitForEvent('download'); await exportCsv(page).click(); const download = await pending;
  const path = resolve(output,'reviewed-original.csv'); await download.saveAs(path);
  const rows = csvRows((await readFile(path)).toString('utf8')); expect(rows[1][0]).toBe('原页,含"引号"\n第二行');
  expect(rows[1][4]).toBe(quote); expect(rows[1][7]).toContain(original.recognition!.spec.source.byteVersion); expect(rows[1][7]).toContain('第 1 页'); expect(rows[1][8]).toBe(quote);
  expect((await readLibrary(page)).imported[0].structured).toEqual(original.structured);
});
