import type { ReaderDocument } from './documents';

/** Browser imports and old records can lack metadata; explicit kinds win. */
export function textDocumentFormat(doc: Pick<ReaderDocument, 'name' | 'fileKind'>) {
  return doc.fileKind ?? (/\.txt$/i.test(doc.name) ? 'text' : 'markdown');
}
