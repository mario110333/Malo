// Two deterministic original pages, including a rotated page with a different
// physical size. This is a geometry/text-layer fixture, never OCR evidence.
export function searchablePdfFixture() {
  const first = 'First page A1024 123.45', second = 'Rotated page B2048 67.89';
  const stream = text => `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 360] /Rotate 90 /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(`BT /F1 14 Tf 20 140 Td (${first}) Tj ET\n0.1 0.5 0.8 rg 20 20 40 30 re f`),
    stream(`BT /F1 14 Tf 20 280 Td (${second}) Tj ET\n0.8 0.3 0.1 rg 20 20 40 30 re f`)];
  const parts = [Buffer.from('%PDF-1.7\n')], offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(parts.reduce((total, part) => total + part.length, 0));
    parts.push(Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`));
  }
  const xref = parts.reduce((total, part) => total + part.length, 0);
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return { bytes: Buffer.concat(parts), expectedText: [first, second], displayedSizesPt: [[300, 200], [360, 240]] };
}
