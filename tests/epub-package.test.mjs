import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import ts from 'typescript';

// sax is an existing locked transitive dependency. It is used only as a real XML
// parser for the Node test adapter; browser production uses native DOMParser.
const require = createRequire(import.meta.url);
const sax = require('../node_modules/.pnpm/sax@1.6.1/node_modules/sax/lib/sax.js');
const work = fileURLToPath(new URL('../work/', import.meta.url));
mkdirSync(work, { recursive: true });
const temporary = mkdtempSync(path.join(work, 'epub-package-test-'));
const compiled = ts.transpileModule(readFileSync(new URL('../lib/epub-package.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const modulePath = path.join(temporary, 'epub-package.mjs');
writeFileSync(modulePath, compiled);
const { openEpubPackage, createEpub3, createEpub3FromText, EpubPackageError } = await import(pathToFileURL(modulePath));
after(() => {
  const relative = path.relative(work, temporary);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe EPUB test cleanup');
  rmSync(temporary, { recursive: true, force: true });
});

function parseXml(xml) {
  const parser = sax.parser(true, { xmlns: true, strictEntities: true });
  const stack = [];
  let root;
  let count = 0;
  parser.onopentag = tag => {
    if (++count > 50000 || stack.length > 128) throw new Error('XML adapter budget');
    const node = { name: tag.local, namespace: tag.uri, attributes: Object.values(tag.attributes).map(attribute => ({ name: attribute.local, namespace: attribute.uri, value: attribute.value })), children: [], text: '' };
    if (stack.length) stack.at(-1).children.push(node);
    else { if (root) throw new Error('Multiple XML roots'); root = node; }
    stack.push(node);
  };
  parser.onclosetag = () => { stack.pop(); };
  parser.ontext = parser.oncdata = text => { for (const node of stack) node.text += text; };
  parser.onerror = error => { throw error; };
  parser.write(xml).close();
  if (!root || stack.length) throw new Error('Invalid XML document');
  return root;
}
const options = { parseXml };
const decode = bytes => new TextDecoder().decode(bytes);
const xmlns = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"';
const html = body => `<html ${xmlns}><head><title>章</title></head><body>${body}</body></html>`;
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
const content = '<h1 id="heading">第一章</h1><p>正文 <a id="ref" href="#note" epub:type="noteref" role="doc-noteref">1</a></p><aside id="note" epub:type="footnote" role="doc-footnote">脚注 <a href="#ref">返回</a></aside><img src="../images/cover.png" alt="测试封面"/><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi><mo>+</mo><mn>1</mn></math>';
function generatedInput() {
  return { title: '中文 & 标题', author: '测试作者', language: 'zh-Hans', identifier: 'urn:test:malo-epub', modified: new Date('2026-11-13T00:00:00Z'), chapters: [{ id: 'one', title: '第一章', xhtml: html(content) }, { id: 'two', title: '第二章', xhtml: '<p id="end">结束🙂</p>' }], resources: [{ id: 'cover', href: 'images/cover.png', mediaType: 'image/png', data: png, cover: true }] };
}
async function fixture({ version = '3.0', chapter = content, opfEdit = value => value, extra = {}, navigation, streamFiles = false } = {}) {
  const zip = new JSZip();
  const file = (name, data) => zip.file(name, data, { createFolders: false });
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE', createFolders: false });
  file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const navItem = version === '2.0' ? '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : '<item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
  file('OPS/book.opf', opfEdit(`<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:test:fixture</dc:identifier><dc:title>测试书</dc:title><dc:language>zh</dc:language><dc:creator>作者</dc:creator></metadata><manifest><item id="c1" href="chapters/one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="chapters/two.xhtml" media-type="application/xhtml+xml"/><item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>${navItem}</manifest><spine toc="toc"><itemref idref="c2"/><itemref idref="c1" linear="no"/></spine></package>`));
  file('OPS/chapters/one.xhtml', html(chapter));
  file('OPS/chapters/two.xhtml', html('<p>Second chapter</p>'));
  file('OPS/images/cover.png', png);
  if (version === '2.0') file('OPS/toc.ncx', navigation ?? '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="n1" playOrder="1"><navLabel><text>章二</text></navLabel><content src="chapters/two.xhtml"/><navPoint id="n2" playOrder="2"><navLabel><text>子节</text></navLabel><content src="chapters/one.xhtml#heading"/></navPoint></navPoint></navMap></ncx>');
  else file('OPS/nav.xhtml', navigation ?? html('<nav epub:type="toc"><ol><li><a href="chapters/two.xhtml">章二</a><ol><li><a href="chapters/one.xhtml#heading">子节</a></li></ol></li></ol></nav>'));
  for (const [name, data] of Object.entries(extra)) file(name, data);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', streamFiles }));
}
function blob(bytes) { return new Blob([bytes], { type: 'application/epub+zip' }); }
function rejectsCode(promise, ...codes) { return assert.rejects(promise, error => error instanceof EpubPackageError && codes.includes(error.code)); }
function zipRecords(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  let offset = view.getUint32(end + 16, true);
  const result = [];
  for (let count = 0; count < view.getUint16(end + 10, true); count++) {
    const nameSize = view.getUint16(offset + 28, true), extraSize = view.getUint16(offset + 30, true), commentSize = view.getUint16(offset + 32, true);
    const name = decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
    result.push({ name, central: offset, local: view.getUint32(offset + 42, true) });
    offset += 46 + nameSize + extraSize + commentSize;
  }
  return { view, records: result };
}
function mutateName(bytes, from, to) {
  assert.equal(from.length, to.length);
  const { records } = zipRecords(bytes);
  const record = records.find(item => item.name === from);
  assert.ok(record);
  bytes.set(new TextEncoder().encode(to), record.central + 46);
  bytes.set(new TextEncoder().encode(to), record.local + 30);
  return bytes;
}

void test('EPUB3 generation has stored-first mimetype, metadata, navigable chapters, image alt, notes and MathML declaration', async () => {
  const result = await createEpub3(generatedInput(), options);
  assert.equal(result.type, 'application/epub+zip');
  const bytes = new Uint8Array(await result.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(decode(bytes.subarray(30, 38)), 'mimetype');
  assert.equal(view.getUint16(8, true), 0);
  assert.equal(view.getUint16(28, true), 0);
  const zip = await JSZip.loadAsync(bytes);
  assert.equal(await zip.file('mimetype').async('string'), 'application/epub+zip');
  assert.match(await zip.file('EPUB/package.opf').async('string'), /id="one"[^>]*properties="mathml"/);
  assert.match(await zip.file('EPUB/package.opf').async('string'), /dcterms:modified">2026-11-13T00:00:00Z/);
  const opened = await openEpubPackage(result, options);
  assert.deepEqual(opened.metadata, { title: '中文 & 标题', authors: ['测试作者'], language: 'zh-Hans', identifier: 'urn:test:malo-epub', version: '3', coverPath: 'EPUB/images/cover.png' });
  assert.deepEqual(opened.spine.map(item => item.id), ['one', 'two']);
  assert.deepEqual(opened.navigation.map(item => item.title), ['第一章', '第二章']);
  assert.match(decode(await opened.readChapter('one')), /epub:type="footnote"/);
  assert.match(decode(await opened.readChapter('one')), /alt="测试封面"/);
  assert.deepEqual(await opened.readResource('EPUB/images/cover.png'), png);
  assert.deepEqual(opened.resolveReference('EPUB/chapters/one.xhtml', '../images/cover.png'), { path: 'EPUB/images/cover.png', fragment: '' });
  opened.dispose();
  assert.throws(() => opened.readChapter('one'), error => error.code === 'disposed');
});

void test('real EPUB2 NCX and EPUB3 navigation preserve spine order, nonlinear chapters and nested anchors', async () => {
  for (const version of ['2.0', '3.0']) {
    const opened = await openEpubPackage(blob(await fixture({ version })), options);
    assert.deepEqual(opened.spine.map(item => [item.id, item.linear]), [['c2', true], ['c1', false]]);
    assert.equal(opened.metadata.version, version[0]);
    assert.equal(opened.navigation[0].title, '章二');
    assert.equal(opened.navigation[0].children[0].fragment, 'heading');
    assert.match(decode(await opened.readChapter('c1')), /第一章/);
    await rejectsCode(opened.readResource('META-INF/container.xml'), 'invalid-package');
    assert.throws(() => opened.resolveReference('OPS/chapters/one.xhtml', '../../../outside.png'), error => error.code === 'unsafe-path');
    opened.dispose();
  }
});

void test('EPUB3 navigation uses image alt text for a chapter without a text label', async () => {
  const navigation = html(`<nav epub:type="toc"><ol>
    <li><a href="chapters/two.xhtml"><span><img src="images/cover.png" alt="第二章 · 海岸"/></span></a>
      <ol><li><a href="chapters/one.xhtml#heading"><img src="images/cover.png" alt="插图"/>第一章</a></li></ol>
    </li>
  </ol></nav>`);
  const opened = await openEpubPackage(blob(await fixture({ navigation })), options);
  try {
    assert.deepEqual(opened.navigation, [{
      title: '第二章 · 海岸', path: 'OPS/chapters/two.xhtml', fragment: '',
      children: [{ title: '第一章', path: 'OPS/chapters/one.xhtml', fragment: 'heading', children: [] }],
    }]);
  } finally { opened.dispose(); }
});

void test('UTF8 Unicode resource names and matching Info-ZIP Unicode extras round-trip without aliases', async () => {
  const input = generatedInput();
  input.resources[0].href = 'images/封面.png';
  input.chapters[0].xhtml = input.chapters[0].xhtml.replace('../images/cover.png', '../images/%E5%B0%81%E9%9D%A2.png');
  const result = await createEpub3(input, options);
  const opened = await openEpubPackage(result, options);
  assert.deepEqual(await opened.readResource('EPUB/images/封面.png'), png);
  assert.equal(opened.resolveReference('EPUB/chapters/one.xhtml', '../images/%E5%B0%81%E9%9D%A2.png').path, 'EPUB/images/封面.png');
  // A caller cannot change the private chapter routing by editing a public manifest object.
  opened.resources.find(resource => resource.id === 'one').path = 'META-INF/container.xml';
  assert.match(decode(await opened.readChapter('one')), /第一章/);
  opened.dispose();
  const bytes = new Uint8Array(await result.arrayBuffer());
  const { view, records } = zipRecords(bytes);
  const image = records.find(record => record.name.includes('封面'));
  const extra = image.central + 46 + view.getUint16(image.central + 28, true);
  // Preserve the raw safe path but forge the alternate Unicode path value.
  assert.equal(view.getUint16(extra, true), 0x7075);
  bytes[extra + 9] ^= 1;
  await rejectsCode(openEpubPackage(blob(bytes), options), 'unsafe-path');
});

void test('streamed ZIP data descriptors are checked against the central directory', async () => {
  const bytes = await fixture({ streamFiles: true });
  const opened = await openEpubPackage(blob(bytes), options);
  assert.match(decode(await opened.readChapter('c1')), /第一章/);
  opened.dispose();
  const { view, records } = zipRecords(bytes);
  const chapter = records.find(record => record.name.endsWith('one.xhtml'));
  const descriptor = chapter.local + 30 + view.getUint16(chapter.local + 26, true) + view.getUint16(chapter.local + 28, true) + view.getUint32(chapter.central + 20, true);
  bytes[descriptor + 4] ^= 1;
  await rejectsCode(openEpubPackage(blob(bytes), options), 'invalid-zip');
});

void test('plain text escaping and Markdown HTML-disabled output preserve text, headings, table, footnotes and bundled images', async () => {
  const plain = await createEpub3FromText({ title: '文本', language: 'zh', content: '<script>literal</script>\n下一行\n\n第二段🙂', format: 'text' }, options);
  const openedPlain = await openEpubPackage(plain, options);
  assert.match(decode(await openedPlain.readChapter('chapter-1')), /&lt;script&gt;literal&lt;\/script&gt;<br\/>下一行/);
  openedPlain.dispose();
  const md = await createEpub3FromText({ title: 'MD', language: 'zh', format: 'markdown', content: '# 标题\n\n正文[^n]\n\n[^n]: 脚注内容\n\n![一像素](../images/cover.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>', resources: generatedInput().resources }, options);
  const openedMd = await openEpubPackage(md, options);
  const chapter = decode(await openedMd.readChapter('chapter-1'));
  assert.match(chapter, /<h1>标题<\/h1>/);
  assert.match(chapter, /epub:type="noteref" role="doc-noteref"/);
  assert.match(chapter, /epub:type="footnote" role="doc-footnote"/);
  assert.match(chapter, /<table>/);
  assert.match(chapter, /&lt;script&gt;/);
  openedMd.dispose();
});

void test('DRM, encrypted ZIP flags and fixed-layout declarations have explicit errors before chapter reads', async () => {
  await rejectsCode(openEpubPackage(blob(await fixture({ extra: { 'META-INF/encryption.xml': '<encryption/>' } })), options), 'drm');
  const encrypted = await fixture();
  const { view, records } = zipRecords(encrypted);
  const chapter = records.find(record => record.name.endsWith('one.xhtml'));
  view.setUint16(chapter.central + 8, 1, true);
  view.setUint16(chapter.local + 6, 1, true);
  await rejectsCode(openEpubPackage(blob(encrypted), options), 'drm');
  for (const opfEdit of [
    value => value.replace('</metadata>', '<meta property="rendition:layout">pre-paginated</meta></metadata>'),
    value => value.replace('<itemref idref="c2"/>', '<itemref idref="c2" properties="rendition:layout-pre-paginated"/>'),
    value => value.replace('</metadata>', '<meta name="fixed-layout" content="true"/></metadata>'),
  ]) await rejectsCode(openEpubPackage(blob(await fixture({ opfEdit })), options), 'fixed-layout');
});

void test('unsafe raw ZIP names, central duplicates and file/directory collisions are rejected before XML parsing', async () => {
  let parses = 0;
  const noParse = { parseXml() { parses++; throw new Error('Must not parse'); } };
  for (const name of ['../escape.bin', '/absolute.bin', 'a\\escape.bin', 'a//escape.bin', 'a/./escape.bin', 'a/%2e%2e.bin', 'a/colon:x.bin']) {
    await rejectsCode(openEpubPackage(blob(await fixture({ extra: { [name]: 'x' } })), noParse), 'unsafe-path', 'invalid-zip');
  }
  const duplicate = await fixture({ extra: { 'safe-a': 'a', 'safe-b': 'b' } });
  mutateName(duplicate, 'safe-b', 'safe-a');
  await rejectsCode(openEpubPackage(blob(duplicate), noParse), 'invalid-zip');
  await rejectsCode(openEpubPackage(blob(await fixture({ extra: { 'file': 'a', 'file/child': 'b' } })), noParse), 'invalid-zip');
  assert.equal(parses, 0);
});

void test('central/local mismatch, corruption, missing package members and hostile manifest references fail safely', async () => {
  const mismatch = await fixture();
  const { records } = zipRecords(mismatch);
  mismatch[records[1].local + 30] ^= 1;
  await rejectsCode(openEpubPackage(blob(mismatch), options), 'invalid-zip');
  const corrupt = await fixture();
  corrupt[38] ^= 1; // stored mimetype payload, not metadata
  await rejectsCode(openEpubPackage(blob(corrupt), options), 'invalid-zip');
  await rejectsCode(openEpubPackage(blob((await fixture()).subarray(0, 40)), options), 'invalid-zip');
  for (const opfEdit of [
    value => value.replace('href="chapters/one.xhtml"', 'href="https://evil.invalid/chapter.xhtml"'),
    value => value.replace('href="chapters/one.xhtml"', 'href="../../outside.xhtml"'),
    value => value.replace('href="chapters/one.xhtml"', 'href="chapters%2fone.xhtml"'),
    value => value.replace('href="chapters/one.xhtml"', 'href="missing.xhtml"'),
    value => value.replace('idref="c2"', 'idref="unknown"'),
    value => value.replace('properties="nav"', ''),
    value => value.replace('<dc:language>zh</dc:language>', ''),
  ]) await rejectsCode(openEpubPackage(blob(await fixture({ opfEdit })), options), 'unsafe-path', 'invalid-package');
});

void test('input, entry, total, count and XML budgets reject before unbounded expansion', async () => {
  const bytes = await fixture();
  for (const budget of [{ maxArchiveBytes: bytes.length - 1 }, { maxEntries: 3 }, { maxEntryBytes: 128 }, { maxTotalBytes: 100 }, { maxXmlBytes: 64 }])
    await rejectsCode(openEpubPackage(blob(bytes), { ...options, ...budget }), 'limit');
  await rejectsCode(openEpubPackage(blob(bytes), { ...options, maxEntries: -1 }), 'limit');
  const forged = await fixture({ chapter: '<p>' + 'highly compressible '.repeat(100000) + '</p>' });
  const { view, records } = zipRecords(forged);
  const chapter = records.find(record => record.name.endsWith('one.xhtml'));
  view.setUint32(chapter.central + 24, 10, true);
  view.setUint32(chapter.local + 22, 10, true);
  const opened = await openEpubPackage(blob(forged), options);
  await rejectsCode(opened.readChapter('c1'), 'limit', 'invalid-zip');
  opened.dispose();
});

void test('chapters stay raw and lazy; corrupt later chapters do not prevent reading a good current chapter', async () => {
  const bytes = await fixture({ chapter: '<script>untrusted()</script><p onclick="bad()">raw data</p>' });
  const { view, records } = zipRecords(bytes);
  const later = records.find(record => record.name.endsWith('one.xhtml'));
  const payload = later.local + 30 + view.getUint16(later.local + 26, true) + view.getUint16(later.local + 28, true);
  bytes[payload] ^= 0x40;
  const opened = await openEpubPackage(blob(bytes), options);
  assert.match(decode(await opened.readChapter('c2')), /Second chapter/);
  await rejectsCode(opened.readChapter('c1'), 'invalid-zip', 'limit');
  opened.dispose();
  const raw = await openEpubPackage(blob(await fixture({ chapter: '<script>untrusted()</script>' })), options);
  assert.match(decode(await raw.readChapter('c1')), /<script>untrusted\(\)<\/script>/);
  raw.dispose();
});

void test('cancelled reads, mid-inflate cancellation, disposal and pre-aborted generation release their operations', async () => {
  const already = new AbortController(); already.abort();
  await assert.rejects(openEpubPackage(blob(await fixture()), { ...options, signal: already.signal }), { name: 'AbortError' });
  await assert.rejects(createEpub3(generatedInput(), { ...options, signal: already.signal }), { name: 'AbortError' });
  const generationController = new AbortController();
  const input = generatedInput(); input.chapters[0].xhtml = '<p>' + 'large generated body '.repeat(40000) + '</p>';
  const generation = createEpub3(input, { ...options, signal: generationController.signal });
  setImmediate(() => generationController.abort());
  await assert.rejects(generation, { name: 'AbortError' });
  const opened = await openEpubPackage(blob(await fixture({ chapter: 'large text '.repeat(200000) })), options);
  assert.throws(() => opened.readChapter('c1', { signal: already.signal }), { name: 'AbortError' });
  const controller = new AbortController();
  const pending = opened.readChapter('c1', { signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  assert.match(decode(await opened.readChapter('c2')), /Second chapter/);
  const disposed = opened.readChapter('c1');
  setImmediate(() => opened.dispose());
  await assert.rejects(disposed, { name: 'AbortError' });
  opened.dispose();
});

void test('DTD/entities, invalid XML, namespace spoofing and unsupported spine formats are rejected', async () => {
  for (const opfEdit of [
    value => '<!DOCTYPE package [<!ENTITY attack "unsafe">]>' + value,
    value => value.replace('</metadata>', '</wrong>'),
    value => value.replace('http://www.idpf.org/2007/opf', 'urn:spoof'),
    value => value.replace('id="c2" href="chapters/two.xhtml" media-type="application/xhtml+xml"', 'id="c2" href="chapters/two.xhtml" media-type="image/svg+xml"'),
  ]) await rejectsCode(openEpubPackage(blob(await fixture({ opfEdit })), options), 'invalid-package', 'unsupported');
});

void test('generator rejects active/remote XHTML, absent resources/alt, duplicate IDs, invalid XML and oversized output', async () => {
  for (const xhtml of ['<script>alert(1)</script>', '<p onclick="evil()">bad</p>', '<iframe src="https://evil.invalid"/>', '<img src="https://evil.invalid/a.png" alt="x"/>', '<img src="../images/cover.png"/>', '<p style="background:url(https://evil.invalid)">bad</p>', '<a href="missing.xhtml">missing</a>', '<a href="#absent">missing anchor</a>', '<a href="#x" ping="https://evil.invalid">ping</a>', '<img src="../nav.xhtml" alt="not an image"/>', '<p>broken', '<p id="x"/><p id="x"/>']) {
    const input = generatedInput(); input.chapters[0].xhtml = xhtml;
    await rejectsCode(createEpub3(input, options), 'unsafe-content', 'unsafe-path', 'invalid-package');
  }
  const duplicate = generatedInput(); duplicate.chapters[1].id = 'one';
  await rejectsCode(createEpub3(duplicate, options), 'invalid-package');
  const fakeImage = generatedInput(); fakeImage.resources[0].data = new TextEncoder().encode('<script/>');
  await rejectsCode(createEpub3(fakeImage, options), 'invalid-package');
  const pathCollision = generatedInput(); pathCollision.resources[0].href = 'nav.xhtml/cover.png';
  await rejectsCode(createEpub3(pathCollision, options), 'invalid-package');
  await rejectsCode(createEpub3(generatedInput(), { ...options, maxTotalBytes: 128 }), 'limit');
  await rejectsCode(createEpub3(generatedInput(), { ...options, maxEntries: 2 }), 'limit');
  await rejectsCode(createEpub3(generatedInput(), { ...options, maxArchiveBytes: 128 }), 'limit');
  const invalidMetadata = generatedInput(); invalidMetadata.author = String.fromCharCode(0);
  await rejectsCode(createEpub3(invalidMetadata, options), 'invalid-package');
});
