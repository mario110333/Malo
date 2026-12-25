import type { ReaderDocument } from './documents';

export function isStandaloneImage(doc: ReaderDocument | null | undefined) {
  const snapshot = doc?.structured?.working ?? doc?.structured?.saved;
  return (
    !!doc?.recognition &&
    !!snapshot &&
    !snapshot.content.blocks.length &&
    !doc.recognition.accepted.length &&
    !doc.recognition.candidates?.length &&
    !doc.recognition.history?.some((version) => version.candidates.length) &&
    snapshot.sources.length === 1 &&
    doc.recognition.spec.pageCount === 1 &&
    !doc.recognition.spec.engines.digitalText &&
    /\.(png|jpe?g|webp)$/i.test(doc.name)
  );
}
// A retained source is read-only even when it already has a human draft.
// Explicit editing, comparison and save commands belong to that draft.
export function showingOriginal(doc?: ReaderDocument | null) {
  return !!doc?.structured && (doc.structuredView ? doc.structuredView.mode === 'original' :
    !!doc.recognition && !(doc.structured.working ?? doc.structured.saved)?.content.blocks.length);
}
