/** Decode only unambiguous plain text. The native open picker handles legacy encodings. */
export function decodeDocumentFileText(buffer: ArrayBuffer): string | null {
  const bytes = new Uint8Array(buffer);
  const [first, second, third, fourth] = bytes;
  if (first === 0xff && second === 0xfe && third === 0 && fourth === 0 ||
      first === 0 && second === 0 && third === 0xfe && fourth === 0xff) return null;
  const encoding = first === 0xff && second === 0xfe ? 'utf-16le'
    : first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}
