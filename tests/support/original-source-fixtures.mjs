import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

function pdf(objects, extra = '') {
  const chunks = [Buffer.from('%PDF-1.7\n%\xFF\xFF\xFF\xFF\n', 'latin1')]; const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    chunks.push(Buffer.from(`${index + 1} 0 obj\n`), Buffer.isBuffer(object) ? object : Buffer.from(object), Buffer.from('\nendobj\n'));
  }
  const xref = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  chunks.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extra} >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(chunks);
}
function stream(data, extra = '') {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return Buffer.concat([Buffer.from(`<< /Length ${bytes.length} ${extra} >>\nstream\n`), bytes, Buffer.from('\nendstream')]);
}
const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
export function originalOutlinePdf() {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R /Names << /Dests << /Names [(to-second) [4 0 R /Fit]] >> >> >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Rotate 90 /Resources << /Font << /F1 5 0 R >> >> /Contents 11 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 18 Tf 20 350 Td (First page reliable text) Tj ET'),
    '<< /Type /Outlines /First 8 0 R /Last 10 0 R /Count 3 >>',
    '<< /Title (Second actual) /Parent 7 0 R /Dest (to-second) /Next 9 0 R >>',
    '<< /Title (First actual) /Parent 7 0 R /Dest [3 0 R /Fit] /Prev 8 0 R /Next 10 0 R >>',
    '<< /Title (External) /Parent 7 0 R /Prev 9 0 R /A << /S /URI /URI (https://example.com/) >> >>',
    stream('BT /F1 18 Tf 20 350 Td (Second rotated page) Tj ET'),
  ]);
}
const md5 = bytes => createHash('md5').update(bytes).digest();
function pad(password) { return Buffer.concat([Buffer.from(password, 'latin1'), padding]).subarray(0, 32); }
function rc4(key, bytes) {
  const state = Array.from({ length: 256 }, (_, index) => index); let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + state[i] + key[i % key.length]) & 255; [state[i], state[j]] = [state[j], state[i]]; }
  const result = Buffer.alloc(bytes.length); let i = 0; j = 0;
  for (let at = 0; at < bytes.length; at++) { i = (i + 1) & 255; j = (j + state[i]) & 255; [state[i], state[j]] = [state[j], state[i]]; result[at] = bytes[at] ^ state[(state[i] + state[j]) & 255]; }
  return result;
}
function passwordPdf() {
  const identifier = md5(Buffer.from('Malo original-source encrypted fixture v1'));
  const owner = rc4(md5(pad('owner-secret')).subarray(0, 5), pad('malo-secret'));
  const permissions = Buffer.alloc(4); permissions.writeInt32LE(-4);
  const key = md5(Buffer.concat([pad('malo-secret'), owner, permissions, identifier])).subarray(0, 5);
  const user = rc4(key, padding); const objectKey = md5(Buffer.concat([key, Buffer.from([4, 0, 0, 0, 0])])).subarray(0, 10);
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>',
    stream(rc4(objectKey, Buffer.from('0 0 1 rg 10 10 50 50 re f'))),
    `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -4 >>`,
  ], `/Encrypt 5 0 R /ID [<${identifier.toString('hex')}> <${identifier.toString('hex')}>]`);
}

export function scanPdf(rgb, width, height) {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>`,
    stream(`q ${width} 0 0 ${height} 0 0 cm /Im Do Q`),
    stream(deflateSync(Buffer.from(rgb)), `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`),
  ]);
}

/** Same crop on every page. The final sheet is stored sideways, so PDF.js
 * displays its Chinese columns upright and the electronic page number at right. */
export function coverageControlsPdf(layered, columns) {
  const jpeg = base64 => stream(Buffer.from(base64, 'base64'),
    '/Type /XObject /Subtype /Image /Width 800 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode');
  const page = (contents, rotation = 0) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 660] /CropBox [24 30 424 630] /Rotate ${rotation} /Resources << /Font << /F1 8 0 R >> /XObject << /Logo 9 0 R /Scan 10 0 R /Two 11 0 R >> >> /Contents ${contents} 0 R >>`;
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] /Count 5 >>',
    page(12), page(13), page(14), page(15), page(16, 90),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(Buffer.from([15, 120, 140]), '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8'),
    jpeg(layered), jpeg(columns),
    stream('BT /F1 22 Tf 132 345 Td (Brief note) Tj ET'),
    stream(''),
    stream('BT /F1 16 Tf 44 584 Td (Page 3) Tj ET q 92 0 0 110 160 310 cm /Logo Do Q'),
    stream('q 400 0 0 600 24 30 cm /Scan Do Q BT /F1 22 Tf 3 Tr 84 330 Td (Invoice 2026) Tj ET'),
    stream('q 400 0 0 600 24 30 cm /Two Do Q BT /F1 16 Tf 46 584 Td (Page 5) Tj ET'),
  ]);
}
export function copyRestrictedPdf() {
  const identifier = md5(Buffer.from('Malo copy restriction fixture'));
  const owner = rc4(md5(pad('owner-secret')).subarray(0, 5), pad(''));
  const permissions = Buffer.alloc(4); permissions.writeInt32LE(-20);
  const key = md5(Buffer.concat([pad(''), owner, permissions, identifier])).subarray(0, 5);
  const user = rc4(key, padding), objectKey = md5(Buffer.concat([key, Buffer.from([4, 0, 0, 0, 0])])).subarray(0, 10);
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    stream(rc4(objectKey, Buffer.from('BT /F1 18 Tf 20 350 Td (Copy restricted text) Tj ET'))),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -20 >>`,
  ], `/Encrypt 6 0 R /ID [<${identifier.toString('hex')}> <${identifier.toString('hex')}>]`);
}
export function cmapPdf() {
  return pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
    stream('BT /F1 20 Tf 30 100 Td <414243> Tj ET'),
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /MS-Gothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /MS-Gothic /Flags 4 /FontBBox [-200 -200 1200 1000] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
  ]);
}
export async function createOriginalSourceFixtures(directory) {
  await mkdir(directory, { recursive: true });
  const digital = 'BT /F1 14 Tf 40 155 Td (Original digital text) Tj 0 -30 Td (Second line) Tj ET\n1 0 0 rg 30 40 10 10 re f\n0 0 1 rg 250 180 10 10 re f';
  const scan = Buffer.alloc(80 * 60 * 3, 255);
  for (let y = 12; y < 48; y++) for (let x = 12; x < 68; x++) if ((x + y) % 9 < 3) {
    const at = (y * 80 + x) * 3; scan[at] = 20; scan[at + 1] = 80; scan[at + 2] = 140;
  }
  const twoPages = pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 240] /CropBox [20 30 280 210] /Rotate 90 /UserUnit 2 /Resources << /Font << /F1 6 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources << /XObject << /Im 9 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources << >> >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', stream(digital), stream('q 160 0 0 120 0 0 cm /Im Do Q'),
    stream(deflateSync(scan), '/Type /XObject /Subtype /Image /Width 80 /Height 60 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode'),
  ]);
  const columns = pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 12 Tf 20 150 Td (Left one) Tj 0 -30 Td (Left two) Tj 220 30 Td (Right one) Tj 0 -30 Td (Right two) Tj ET'),
  ]);
  // The ToUnicode mapping deliberately contains a surrogate pair, ensuring
  // browser extraction retains engine UTF-16 rather than codepoint offsets.
  const unicode = pdf([
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>',
    stream('BT /F1 20 Tf 30 100 Td (ABC) Tj ET'),
    stream('/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Malo) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Malo-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n3 beginbfchar\n<41> <7532>\n<42> <D83DDE00>\n<43> <4E59>\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend'),
  ]);
  const files = { 'cropped-rotated-three-pages.pdf': twoPages, 'columns.pdf': columns, 'unicode.pdf': unicode, 'password.pdf': passwordPdf(), 'corrupt.pdf': Buffer.from('%PDF-1.7\nnot a valid PDF') };
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(directory, name), bytes);
  return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { bytes: [...bytes], sha256: createHash('sha256').update(bytes).digest('hex') }]));
}
