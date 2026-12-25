import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import JSZip from 'jszip';
import type { DocxReadingHarness } from './support/docx-reading-harness';

const harnessUrl = '/@fs/' + resolve('tests/support/docx-reading-harness.tsx').replace(/\\/g, '/');
type HarnessWindow = Window & { docxReadingHarness: DocxReadingHarness; docxExecuted?: boolean };
async function fixture(options: { long?: boolean; image?: Uint8Array; rich?: boolean } = {}): Promise<Buffer> {
  const nested = new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('嵌套单元格')] })] })] });
  // Keep docx's real built-in Heading1 without outlineLvl to exercise Word interoperability.
  const children = [new Paragraph({ heading: HeadingLevel.HEADING_1, text: '真实DOCX重排示例' }),
    new Paragraph({ children: [new TextRun('重复 😀 é '), new TextRun({ text: '跨', bold: true }), new TextRun({ text: '节点', italics: true })] }),
    new Paragraph('重复 😀 é 跨节点'),
    new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('表格内容'), nested, new Paragraph('嵌套后')] }), new TableCell({ children: [new Paragraph('编号A-102')] })] })] }),
    new Paragraph('安全文字<script>window.docxExecuted=true</script>')];
  if (options.long) for (let index = 1; index <= 80; index++) children.push(new Paragraph(`第${index}段 ${'正文阅读内容 '.repeat(15)}`));
  if (options.image) children.push(new Paragraph({ children: [new ImageRun({ type: 'png', data: options.image, transformation: { width: 12, height: 8 }, altText: { name: '嵌入图', title: '嵌入图', description: 'DOCX受控图片' } })] }));
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children }] }));
  if (!options.rich) return bytes;
  const zip = await JSZip.loadAsync(bytes), part = zip.file('word/document.xml')!;
  const extra = '<w:p><w:r><w:t>修订：</w:t></w:r><w:del w:id="11" w:author="原作者"><w:r><w:delText>删除内容</w:delText></w:r></w:del><w:ins w:id="12" w:author="新作者"><w:r><w:t>插入内容</w:t></w:r></w:ins></w:p><w:p><m:oMath><m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></w:p>';
  zip.file('word/document.xml', (await part.async('string')).replace('<w:sectPr>', extra + '<w:sectPr>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}
async function validPng(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 12; canvas.height = 8; return canvas.toDataURL('image/png').split(',')[1]; });
  return Buffer.from(base64, 'base64');
}
async function open(page: Page, bytes: Buffer, sourceId = 'docx-source') {
  return page.evaluate(async ({ base64, sourceId }) => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness;
    const value = await h.reading.openDocxReading(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]), { sourceId, name: '示例.docx' });
    h.render(value);
    return { source: value.session.source, chapterId: value.session.content.chapterId, text: value.session.content.text, anchors: value.anchors, codes: value.diagnostics.map(item => item.code), images: value.session.images.size };
  }, { base64: bytes.toString('base64'), sourceId });
}
test.beforeEach(async ({ page }) => {
  await page.route('**/__docx-reading__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>DOCX reading test</title><div id="root" style="height:640px"></div>' }));
  await page.goto('/__docx-reading__');
  await page.evaluate(async url => { const module = await import(/* @vite-ignore */ url) as typeof import('./support/docx-reading-harness'); (window as unknown as HarnessWindow).docxReadingHarness = module.mountDocxReadingHarness(); }, harnessUrl);
});
test.afterEach(async ({ page }) => { await page.evaluate(() => (window as unknown as HarnessWindow).docxReadingHarness?.unmount()); });

test('real DOCX bytes visibly render headings, nested tables, decoded images and marked revisions with honest formula placeholders', async ({ page }) => {
  const unexpected: string[] = []; page.on('request', request => { if (request.url().includes('/docx-images/')) unexpected.push(request.url()); });
  const bytes = await fixture({ rich: true, image: await validPng(page) }), result = await open(page, bytes);
  await expect(page.getByRole('region', { name: 'DOCX只读阅读' })).toBeVisible();
  await expect(page.locator('.html-reader-body h1')).toHaveText('真实DOCX重排示例');
  await expect(page.locator('.html-reader-body table table')).toContainText('嵌套单元格');
  await expect(page.locator('.html-reader-body del')).toContainText('〔删除〕删除内容');
  await expect(page.locator('.html-reader-body ins')).toContainText('〔插入〕插入内容');
  await expect(page.locator('.html-reader-body')).toContainText('〔原生公式，暂未渲染〕');
  expect(await page.locator('.html-reader-body').locator('math,iframe,script').count()).toBe(0);
  await expect(page.locator('.html-reader-body img')).toHaveAttribute('src', /^blob:/);
  expect(await page.locator('.html-reader-body img').evaluate(async node => { const image = node as HTMLImageElement; await image.decode(); return [image.naturalWidth, image.naturalHeight]; })).toEqual([12, 8]);
  expect(result.source).toEqual({ sourceId: 'docx-source', byteLength: bytes.length, byteVersion: createHash('sha256').update(bytes).digest('hex') });
  expect(result.chapterId).toBe('word/document.xml'); expect(result.codes).toContain('reflow-formula-placeholder'); expect(result.images).toBe(1);
  expect(unexpected).toEqual([]);
  expect(await page.evaluate(() => !!(window as unknown as HarnessWindow).docxExecuted)).toBe(false);
  await expect(page.locator('.html-reader-body')).toContainText('<script>window.docxExecuted=true</script>');
});

test('canonical positions and source anchors distinguish repeated paragraphs, emoji and cross-node selections', async ({ page }) => {
  await open(page, await fixture({ rich: true })); await expect(page.locator('.html-reader-body h1')).toBeVisible();
  const result = await page.evaluate(() => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness, value = h.value!, canonical = value.session.content.text;
    const second = canonical.lastIndexOf('重复'), position = h.reading.docxReadingPosition(value, second);
    const from = canonical.indexOf('😀'), to = canonical.indexOf('节点') + 2;
    const root = document.querySelector<HTMLElement>('.html-reader-body')!, range = h.content.htmlTextRange(root, value.session.content, from, to)!;
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range); root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const selected = h.selected, source = h.sourceSelection;
    const crossFrom = canonical.indexOf('修订：'), crossTo = canonical.indexOf('插入内容') + '插入内容'.length;
    const cross = h.content.htmlTextRange(root, value.session.content, crossFrom, crossTo)!;
    selection.removeAllRanges(); selection.addRange(cross); root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return { position, resolved: h.reading.resolveDocxReadingPosition(value, position), second, selected, source,
      crossNodes: cross.startContainer !== cross.endContainer, crossVisible: cross.toString(), crossExpected: canonical.slice(crossFrom, crossTo), crossSelected: h.selected, crossSource: h.sourceSelection,
      firstPath: h.reading.docxSourceAnchors(value, canonical.indexOf('重复'))![0].paragraphPath,
      secondPath: h.reading.docxSourceAnchors(value, second)![0].paragraphPath,
      invalid: h.reading.docxSourceAnchors(value, from + 1), expected: canonical.slice(from, to) };
  });
  expect(Object.keys(result.position).sort()).toEqual(['byteVersion', 'chapterId', 'quote', 'utf16Offset']);
  expect(result.position.chapterId).toBe('word/document.xml'); expect(result.resolved).toBe(result.second); expect(result.firstPath).not.toBe(result.secondPath);
  expect(result.selected?.quote).toBe(result.expected); expect(result.source).toMatchObject([{ storyPart: 'word/document.xml', textUnit: 'utf16', basis: 'reflow-normalized', quote: result.expected }]); expect(result.invalid).toBeNull();
  expect(result.crossNodes).toBe(true); expect(result.crossVisible).toBe(result.crossExpected); expect(result.crossSelected?.quote).toBe(result.crossExpected);
  expect(result.crossSource).toMatchObject([{ storyPart: 'word/document.xml', basis: 'reflow-normalized', quote: result.crossExpected }]);
});

test('reopening the same exact package restores canonical progress; changed source versions refuse the old position', async ({ page }) => {
  const bytes = await fixture({ long: true }); await open(page, bytes); await expect(page.locator('.html-reader-body h1')).toBeVisible();
  const result = await page.evaluate(async base64 => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness, before = h.value!;
    const position = h.reading.docxReadingPosition(before, before.session.content.text.indexOf('第40段'));
    const blob = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]);
    const reopened = await h.reading.openDocxReading(blob, { sourceId: before.session.source.sourceId }); h.render(reopened, position);
    return { position, resolved: h.reading.resolveDocxReadingPosition(reopened, position) };
  }, bytes.toString('base64'));
  expect(result.resolved).toBe(result.position.utf16Offset);
  await expect.poll(() => page.locator('.html-reader').evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  const changed = await fixture({ long: true, rich: true });
  await page.evaluate(async ({ position, base64 }) => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness;
    const changed = await h.reading.openDocxReading(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]), { sourceId: h.value!.session.source.sourceId });
    h.render(changed, position);
  }, { position: result.position, base64: changed.toString('base64') });
  await expect(page.locator('.html-reader-notice')).toContainText(['按段落重排，页码可能变化', '保存的位置与当前内容不符']);
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).docxReadingHarness.mismatches)).toBe(1);
});

test('decoded raster views release their URLs; GIF, corrupt rasters and cancellation never create a successful image view', async ({ page }) => {
  await open(page, await fixture({ image: await validPng(page) })); await expect(page.locator('.html-reader-body img')).toHaveAttribute('src', /^blob:/);
  const release = await page.evaluate(() => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness, url = document.querySelector<HTMLImageElement>('.html-reader-body img')!.src;
    const revoke = URL.revokeObjectURL.bind(URL), revoked: string[] = [];
    URL.revokeObjectURL = value => { revoked.push(value); revoke(value); };
    h.unmount(); URL.revokeObjectURL = revoke; return { url, revoked, children: document.getElementById('root')!.childNodes.length };
  });
  expect(release.revoked).toEqual([release.url]); expect(release.children).toBe(0);
  const gif = await fixture({ image: Buffer.from('GIF89a1234567890') }), corrupt = await fixture({ image: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) });
  const result = await page.evaluate(async values => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness, outcomes = [];
    for (const base64 of values) {
      const value = await h.reading.openDocxReading(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]), { sourceId: 'image-failure' });
      outcomes.push({ images: value.session.images.size, text: value.session.content.text, codes: value.diagnostics.map(item => item.code) });
    }
    const abort = new AbortController(); abort.abort(); let cancelled = '';
    try { await h.reading.openDocxReading(new Blob(), { sourceId: 'cancelled', signal: abort.signal }); } catch (error) { cancelled = (error as Error).name; }
    return { outcomes, cancelled };
  }, [gif.toString('base64'), corrupt.toString('base64')]);
  expect(result.outcomes.every(value => value.images === 0 && value.text.includes('暂不可显示'))).toBe(true);
  expect(result.outcomes[0].codes).toContain('reflow-gif-placeholder'); expect(result.outcomes[1].codes).toContain('reflow-image-unavailable'); expect(result.cancelled).toBe('AbortError');
});

test('the visible DOCX pane keeps narrow reading, table overflow and keyboard details usable in representative light and dark themes', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.evaluate(() => { document.getElementById('root')!.style.height = '300px'; });
  await open(page, await fixture({ rich: true })); await expect(page.locator('.html-reader-body h1')).toBeVisible();
  for (const theme of ['theme-light', 'theme-ink']) {
    const result = await page.evaluate(theme => {
      document.documentElement.className = theme;
      const view = document.querySelector<HTMLElement>('.html-reader')!;
      return { color: getComputedStyle(view).color, background: getComputedStyle(view).backgroundColor, overflow: document.documentElement.scrollWidth > innerWidth, readonly: document.querySelectorAll('[contenteditable="true"],textarea').length };
    }, theme);
    expect(result.color).not.toBe(result.background); expect(result.overflow).toBe(false); expect(result.readonly).toBe(0);
  }
  const summary = page.locator('summary').first(); await summary.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('details').first()).toHaveAttribute('open', '');
  await expect(page.locator('details').first()).toContainText('原始分页、分栏与浮动位置可能变化');
  const geometry = await page.evaluate(() => {
    const notice = document.querySelector<HTMLElement>('.reflow-reader-notices')!, view = document.querySelector<HTMLElement>('.html-reader')!;
    return { notice: notice.getBoundingClientRect().height, limit: Math.min(innerHeight * .4, 220) + 20, scrolls: notice.scrollHeight > notice.clientHeight, readable: view.getBoundingClientRect().height };
  });
  expect(geometry.notice).toBeLessThanOrEqual(geometry.limit); expect(geometry.scrolls).toBe(true); expect(geometry.readable).toBeGreaterThan(80);
  await page.keyboard.press('Tab'); await expect(page.getByRole('region', { name: 'DOCX只读阅读' })).toBeFocused();
  await page.keyboard.press('PageDown'); await expect.poll(() => page.locator('.html-reader').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
});

test('English DOCX labels preserve original authors, selection offsets and positions across languages', async ({ page }) => {
  await page.evaluate(() => { (window as unknown as HarnessWindow).docxReadingHarness.locale = 'en'; });
  const source = await open(page, await fixture({ rich: true }));
  const body = page.locator('.html-reader-body');
  await expect(body.locator('del')).toHaveText('[Deleted]删除内容');
  await expect(body.locator('del')).toHaveAttribute('title', 'Deleted · 原作者');
  await expect(body.locator('ins')).toHaveText('[Inserted]插入内容');
  await expect(body).toContainText('[Equation not displayed]');
  await expect(body.locator('span').filter({ hasText: '[Equation not displayed]' })).toHaveAttribute('title', /Word equation/);
  await expect(page.locator('.reflow-reader-notices')).not.toContainText(/\p{Script=Han}/u);
  const checks = await page.evaluate(() => {
    const h = (window as unknown as HarnessWindow).docxReadingHarness;
    const value = h.value!, { content } = value.session;
    const root = document.querySelector<HTMLElement>('.html-reader-body')!;
    const from = content.text.indexOf('删除内容'), to = content.text.indexOf('插入内容') + 4;
    const pick = (start: number, end: number) => {
      const range = h.content.htmlTextRange(root, content, start, end)!;
      const selection = document.getSelection()!;
      selection.removeAllRanges(); selection.addRange(range);
      root.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
      return { visible: range.toString(), offsets: h.selected, anchor: h.sourceSelection?.[0]?.quote };
    };
    const single = pick(from, from + 4), cross = pick(from, to);
    const position = h.reading.docxReadingPosition(value, from);
    const del = root.querySelector('del')!.firstChild as Text;
    del.appendData('X');
    const invalid = h.content.htmlTextRange(root, content, from, from + 4);
    h.locale = 'zh-CN';
    h.render(value, position, { from, to: from + 4, requestId: 'restore' });
    return { single, cross, from, to, refused: invalid === null, raw: content.text };
  });
  expect(checks.raw).toBe(source.text);
  expect(checks.single).toEqual({visible:'删除内容', offsets:{from:checks.from, to:checks.from + 4, quote:'删除内容'}, anchor:'删除内容'});
  expect(checks.cross.visible).toBe('删除内容[Inserted]插入内容');
  expect(checks.cross.offsets).toEqual({from:checks.from, to:checks.to, quote:'删除内容〔插入〕插入内容'});
  expect(checks.cross.anchor).toBe(checks.cross.offsets?.quote);
  expect(checks.refused).toBe(true);
  await expect(body.locator('del')).toHaveText('〔删除〕删除内容');
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe('删除内容');
});
