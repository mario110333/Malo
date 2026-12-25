import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import type { DocxInspection } from '../lib/docx-intake';

// Designed for the existing isolated Vite/Playwright harness. This file does not start a server.
const moduleUrl = '/@fs/' + resolve('lib/docx-intake.ts').replace(/\\/g, '/');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const mainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const documentXml = (body: string) => `<w:document xmlns:w="${W}" xmlns:m="${M}" xmlns:r="${R}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}</w:body></w:document>`;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const rel = (id: string, type: string, target: string, external = false) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`;
const rels = (content: string) => `<Relationships xmlns="${REL}">${content}</Relationships>`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=', 'base64');
type FixtureOptions = { body?: string; document?: string; relationships?: string; parts?: Record<string, string | Uint8Array>; mainType?: string; compression?: 'STORE' | 'DEFLATE' };
async function fixture(options: FixtureOptions = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<Types xmlns="${CT}"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${options.mainType ?? mainType}"/></Types>`);
  zip.file('_rels/.rels', rels(rel('main', 'officeDocument', 'word/document.xml')));
  zip.file('word/document.xml', options.document ?? documentXml(options.body ?? paragraph('正文 😀 é')));
  if (options.relationships) zip.file('word/_rels/document.xml.rels', rels(options.relationships));
  for (const [name, data] of Object.entries(options.parts ?? {})) zip.file(name, data);
  return zip.generateAsync({ type: 'nodebuffer', compression: options.compression ?? 'DEFLATE' });
}
type HarnessWindow = Window & { docxIntake: typeof import('../lib/docx-intake') };
test.beforeEach(async ({ page }) => {
  await page.route('**/__docx-intake__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Read-only DOCX intake</title>' }));
  await page.goto('/__docx-intake__');
  await page.evaluate(async moduleUrl => { (window as unknown as HarnessWindow).docxIntake = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/docx-intake'); }, moduleUrl);
});
async function inspect(page: Page, data: Buffer) {
  return page.evaluate(async base64 => {
    const input = Uint8Array.from(atob(base64), char => char.charCodeAt(0)), blob = new Blob([input]);
    const value = await (window as unknown as HarnessWindow).docxIntake.inspectDocx(blob);
    return { ...value, images: await Promise.all(value.images.map(async image => ({ ...image, bytes: [...new Uint8Array(await image.bytes.arrayBuffer())] }))),
      unchanged: [...new Uint8Array(await blob.arrayBuffer())].every((byte, i) => byte === input[i]),
      frozen: Object.isFrozen(value) && Object.isFrozen(value.source) && Object.isFrozen(value.blocks) && Object.isFrozen(value.paragraphs[0]?.inlines) };
  }, data.toString('base64'));
}
async function errorCode(page: Page, data: Buffer) {
  return page.evaluate(async base64 => {
    try { await (window as unknown as HarnessWindow).docxIntake.inspectDocx(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))])); return 'unexpected-success'; }
    catch (error) { const code = (error as { code?: unknown }).code; return typeof code === 'string' ? code : (error as Error).name; }
  }, data.toString('base64'));
}
const codes = (value: Pick<DocxInspection, 'diagnostics'>) => value.diagnostics.map(item => item.code);

test('extracts exact-source paragraphs, inherited headings, nested tables, OMML and separate note/comment stories', async ({ page }) => {
  const data = await fixture({
    body: '<w:p><w:pPr><w:pStyle w:val="Chapter"/></w:pPr><w:r><w:t>标题 😀 é</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>' + paragraph('外层') +
      '<w:tbl><w:tr><w:tc>' + paragraph('内层') + '</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>' +
      '<w:p><w:r><w:t>公式：</w:t></w:r><m:oMathPara><m:oMath><m:f><m:num><m:r><m:t>α</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></m:oMathPara><w:r><w:footnoteReference w:id="7"/><w:commentReference w:id="3"/></w:r></w:p>',
    relationships: rel('styles', 'styles', 'styles.xml') + rel('footnotes', 'footnotes', 'footnotes.xml') + rel('comments', 'comments', 'comments.xml'),
    parts: {
      'word/styles.xml': `<w:styles xmlns:w="${W}"><w:style w:styleId="Base"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style><w:style w:styleId="Chapter"><w:basedOn w:val="Base"/></w:style></w:styles>`,
      'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="-1" w:type="separator"/> <w:footnote w:id="7">${paragraph('脚注独立')}</w:footnote></w:footnotes>`,
      'word/comments.xml': `<w:comments xmlns:w="${W}"><w:comment w:id="3" w:author="原作者" w:date="2026-11-13T00:00:00Z">${paragraph('批注独立')}</w:comment></w:comments>`,
    },
  });
  const result = await inspect(page, data);
  expect(result.source).toEqual({ byteLength: data.length, byteVersion: createHash('sha256').update(data).digest('hex') });
  expect(result.readOnly).toBe(true); expect(result.frozen).toBe(true); expect(result.unchanged).toBe(true);
  expect(result.text).toBe('标题 😀 é\n外层\n内层\n公式：α2'); expect(result.textUnit).toBe('utf16');
  expect(result.headings).toMatchObject([{ headingLevel: 2, text: '标题 😀 é' }]);
  for (const item of result.paragraphs) expect(result.text.slice(item.range.start, item.range.start + item.range.length)).toBe(item.text);
  const table = result.blocks[1]; expect(table.kind).toBe('table');
  if (table.kind !== 'table') throw new Error('fixture-table');
  expect(table.rows[0].cells[0]).toMatchObject({ gridSpan: 2, verticalMerge: 'restart' }); expect(table.rows[0].cells[0].blocks[1].kind).toBe('table');
  expect(result.formulas).toMatchObject([{ text: 'α2', display: true }]); expect(result.formulas[0].omml).toContain('m:f');
  expect(result.stories.filter(story => story.kind !== 'main')).toMatchObject([{ kind: 'footnote', referenceId: '7', text: '脚注独立' }, { kind: 'comment', referenceId: '3', author: '原作者', text: '批注独立' }]);
  expect(result.text).not.toContain('独立');
});

test('preserves inserted, deleted, moved and property revision markers without accepting changes', async ({ page }) => {
  const data = await fixture({ body: '<w:p><w:r><w:t>原</w:t></w:r><w:del w:id="1" w:author="A"><w:r><w:delText>删除</w:delText></w:r></w:del><w:ins w:id="2"><w:r><w:t>新增</w:t></w:r></w:ins><w:moveFrom w:id="3"><w:r><w:t>移出</w:t></w:r></w:moveFrom><w:moveTo w:id="4"><w:r><w:t>移入</w:t></w:r></w:moveTo><w:r><w:rPr><w:rPrChange w:id="5"/></w:rPr><w:t>改样式</w:t></w:r></w:p>' });
  const result = await inspect(page, data);
  expect(result.text).toBe('原删除新增移出移入改样式'); expect(result.textPolicy).toBe('all-revision-runs');
  expect(result.paragraphs[0].inlines.filter(item => item.revisions.length).map(item => item.revisions[0].kind)).toEqual(['del', 'ins', 'moveFrom', 'moveTo', 'rPrChange']);
  expect(codes(result)).toContain('revisions-preserved');
});

test('recognizes exact Word built-in paragraph style IDs while ordinary names and explicit body level do not become headings', async ({ page }) => {
  const styled = (id: string, text: string, outline?: number) => `<w:p><w:pPr><w:pStyle w:val="${id}"/>${outline === undefined ? '' : `<w:outlineLvl w:val="${outline}"/>`}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = Array.from({ length: 9 }, (_, index) => styled('Heading' + (index + 1), '内建标题' + (index + 1), index === 4 ? 9 : undefined)).join('') +
    styled('PretendHeading', '同名普通样式') + styled('Inherited', '继承显式级别') + styled('Body', '显式正文9') +
    styled('OutlineBase', '段落直接正文9', 9) + styled('CustomBuiltinBase', '不扩大内建继承例外') + styled('CycleA', '循环样式');
  const definitions = Array.from({ length: 9 }, (_, index) => `<w:style w:type="paragraph" w:styleId="Heading${index + 1}"><w:name w:val="Heading ${index + 1}"/></w:style>`).join('');
  const result = await inspect(page, await fixture({ body, relationships: rel('styles', 'styles', 'styles.xml'), parts: {
    'word/styles.xml': `<w:styles xmlns:w="${W}">${definitions}<w:style w:type="paragraph" w:styleId="PretendHeading"><w:name w:val="Heading1"/><w:rPr><w:sz w:val="80"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="OutlineBase"><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Inherited"><w:basedOn w:val="OutlineBase"/></w:style><w:style w:type="paragraph" w:styleId="Body"><w:basedOn w:val="OutlineBase"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="CustomBuiltinBase"><w:basedOn w:val="Heading1"/></w:style><w:style w:type="paragraph" w:styleId="CycleA"><w:basedOn w:val="CycleB"/></w:style><w:style w:type="paragraph" w:styleId="CycleB"><w:basedOn w:val="CycleA"/></w:style></w:styles>`,
  } }));
  expect(result.paragraphs.slice(0, 9).map(item => item.headingLevel)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(result.paragraphs.slice(9).map(item => item.headingLevel ?? null)).toEqual([null, 3, null, null, null, null]);
  expect(codes(result)).toContain('word-built-in-heading');
});

test('records layout declarations, floating images and fonts without claiming original pagination', async ({ page }) => {
  const data = await fixture({ body: '<w:p><w:r><w:rPr><w:rFonts w:ascii="Unavailable Font"/></w:rPr><w:t>图：</w:t><w:drawing><wp:anchor><wp:docPr id="1" name="图1" descr="替代文字"/><a:graphic><a:blip r:embed="image"/></a:graphic></wp:anchor></w:drawing></w:r></w:p><w:sectPr><w:cols w:num="2"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr>',
    relationships: rel('image', 'image', 'media/a.png') + rel('header', 'header', 'header1.xml'),
    parts: { 'word/media/a.png': png, 'word/header1.xml': `<w:hdr xmlns:w="${W}">${paragraph('页眉文字')}</w:hdr>` } });
  const result = await inspect(page, data);
  expect(result.images[0].bytes).toEqual([...png]); expect(result.images[0].byteVersion).toBe(createHash('sha256').update(png).digest('hex'));
  expect(result.paragraphs[0].inlines.find(item => item.kind === 'image')).toMatchObject({ alt: '替代文字', floating: true, resourceId: result.images[0].id });
  expect(result.sections).toMatchObject([{ columns: 2, pageWidthTwips: 16838, pageHeightTwips: 11906, landscape: true }]);
  expect(result.fonts).toContain('Unavailable Font'); expect(result.stories.find(story => story.kind === 'header')?.text).toBe('页眉文字');
  expect(codes(result)).toEqual(expect.arrayContaining(['layout-not-rendered', 'font-substitution-unverified']));
  expect(result.support.find(item => item.feature === 'fonts-pagination-original-layout')?.status).toBe('not-rendered');
});

test('never requests external or file relations; blocks unsafe targets, SVG, OLE and macros', async ({ page }) => {
  const requests: string[] = []; page.on('request', request => requests.push(request.url()));
  const image = (id: string) => `<w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r>`;
  const data = await fixture({ body: '<w:p>' + image('remote') + image('local') + image('escape') + image('svg') + '<w:hyperlink r:id="hyper"><w:r><w:t>链接文本</w:t></w:r></w:hyperlink></w:p>',
    relationships: rel('remote', 'image', 'https://docx-intake.invalid/remote.png', true) + rel('local', 'image', 'file:///C:/secret.png', true) +
      rel('escape', 'image', '../../outside.png') + rel('svg', 'image', 'media/active.svg') + rel('hyper', 'hyperlink', 'https://docx-intake.invalid/link', true),
    parts: { 'word/media/active.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>window.docxExecuted=true</script></svg>', 'word/embeddings/object1.bin': 'OLE', 'word/vbaProject.bin': 'MACRO' } });
  const result = await inspect(page, data);
  expect(requests).toEqual([]); expect(result.images).toEqual([]);
  expect(result.relationships.find(item => item.id === 'escape')?.status).toBe('blocked-unsafe');
  expect(result.relationships.filter(item => ['remote', 'local', 'hyper'].includes(item.id)).every(item => item.status === 'blocked-external')).toBe(true);
  expect(result.paragraphs[0].inlines).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'link-start', relationshipId: 'hyper' })]));
  expect(codes(result)).toEqual(expect.arrayContaining(['image-format-blocked', 'active-content-blocked', 'relationship-blocked-external']));
  expect(await page.evaluate(() => (window as Window & { docxExecuted?: boolean }).docxExecuted)).toBeUndefined();
});

test('rejects traversal and alias paths before JSZip normalization, and rejects declared expansion before inflate', async ({ page }) => {
  for (const name of ['word/../escape.xml', '../escape.xml', 'word\\escape.xml', 'C:/escape.xml', '/escape.xml']) {
    expect(await errorCode(page, await fixture({ parts: { [name]: 'bad' } }))).toBe('docx-unsafe-zip-path');
  }
  const unicode = await fixture({ parts: { 'word/é.xml': 'retained' } });
  for (let at = 0; at <= unicode.length - 46; at++) {
    if (unicode.readUInt32LE(at) !== 0x02014b50) continue;
    const nameLength = unicode.readUInt16LE(at + 28), extraLength = unicode.readUInt16LE(at + 30);
    if (unicode.subarray(at + 46, at + 46 + nameLength).toString() !== 'word/é.xml') continue;
    for (let field = at + 46 + nameLength; field < at + 46 + nameLength + extraLength; field += 4 + unicode.readUInt16LE(field + 2)) {
      if (unicode.readUInt16LE(field) === 0x7075) { Buffer.from('word/à.xml').copy(unicode, field + 9); break; }
    }
    break;
  }
  expect(await errorCode(page, unicode)).toBe('docx-unsafe-zip-path');
  const data = await fixture(), mutated = Buffer.from(data);
  for (let at = 0; at <= mutated.length - 46; at++) {
    if (mutated.readUInt32LE(at) !== 0x02014b50) continue;
    mutated.writeUInt32LE(129 * 1024 * 1024, at + 24); break;
  }
  expect(await errorCode(page, mutated)).toBe('docx-expanded-budget');
});

test('rejects corrupt ZIP content, invalid XML, entity declarations and macro document types', async ({ page }) => {
  const crc = await fixture({ body: paragraph('CRC_SENTINEL'), compression: 'STORE' }), corrupted = Buffer.from(crc);
  corrupted[corrupted.indexOf(Buffer.from('CRC_SENTINEL'))] ^= 1;
  expect(await errorCode(page, corrupted)).toBe('docx-corrupt-part');
  expect(await errorCode(page, await fixture({ document: '<not-closed>' }))).toBe('docx-invalid-xml');
  expect(await errorCode(page, await fixture({ document: '<!DOCTYPE w:document [<!ENTITY stolen SYSTEM "file:///C:/secret">]>' + documentXml(paragraph('&stolen;')) }))).toBe('docx-unsafe-xml');
  expect(await errorCode(page, await fixture({ mainType: 'application/vnd.ms-word.document.macroEnabled.main+xml' }))).toBe('docx-unsupported-document-type');
  expect(await errorCode(page, Buffer.from('not zip'))).toBe('docx-invalid-zip');
});

test('cancellation and source budget avoid reads; cancellation after source read publishes no inspection', async ({ page }) => {
  const data = await fixture();
  const result = await page.evaluate(async base64 => {
    const { inspectDocx, DOCX_INTAKE_LIMITS } = (window as unknown as HarnessWindow).docxIntake;
    const data = Uint8Array.from(atob(base64), char => char.charCodeAt(0)); let reads = 0;
    const aborted = new AbortController(); aborted.abort();
    const pre = new Blob([data]); Object.defineProperty(pre, 'arrayBuffer', { value: () => { reads++; throw new Error('unexpected-read'); } });
    const oversized = new Blob(); Object.defineProperty(oversized, 'size', { value: DOCX_INTAKE_LIMITS.sourceBytes + 1 });
    Object.defineProperty(oversized, 'arrayBuffer', { value: () => { reads++; throw new Error('unexpected-read'); } });
    const late = new AbortController(), after = new Blob([data]);
    Object.defineProperty(after, 'arrayBuffer', { value: async () => { reads++; late.abort(); return data.buffer; } });
    const errors: string[] = [];
    for (const [blob, signal] of [[pre, aborted.signal], [oversized, undefined], [after, late.signal]] as const) {
      try { await inspectDocx(blob, { signal }); errors.push('unexpected-success'); }
      catch (error) { const code = (error as { code?: unknown }).code; errors.push(typeof code === 'string' ? code : (error as Error).name); }
    }
    return { errors, reads };
  }, data.toString('base64'));
  expect(result).toEqual({ errors: ['AbortError', 'docx-source-budget', 'AbortError'], reads: 1 });
});

test('retains textbox/alternate XML without executing fields or duplicating choice and fallback text', async ({ page }) => {
  const data = await fixture({ body: '<w:p xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:r><w:instrText>INCLUDETEXT "https://docx-intake.invalid/private"</w:instrText><w:t>已存域结果</w:t></w:r><w:txbxContent>' + paragraph('文本框') + '</w:txbxContent><mc:AlternateContent><mc:Choice Requires="a">' + paragraph('不能重复') + '</mc:Choice><mc:Fallback>' + paragraph('回退内容') + '</mc:Fallback></mc:AlternateContent></w:p>' });
  const result = await inspect(page, data);
  expect(result.text).toBe('已存域结果文本框回退内容');
  expect(result.paragraphs[0].inlines.filter(item => item.kind === 'retained')).toHaveLength(2);
  expect(codes(result)).toEqual(expect.arrayContaining(['field-result-only', 'retained-txbxContent', 'alternate-content-retained']));
});
