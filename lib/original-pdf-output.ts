import type { ExportSnapshot } from './export-snapshot';
import type { SearchableOriginalPdfManifest } from './searchable-original-pdf';
import { requestNativeFile, type FileBridge } from './native-files';

export type OriginalPdfValidationSnapshot = Readonly<{
  snapshot: ExportSnapshot;
  manifest: SearchableOriginalPdfManifest;
}>;

/** Same native PDF request and close observer; this does not grant product availability. */
export async function submitOriginalPdfValidation(bridge: FileBridge, fixed: OriginalPdfValidationSnapshot,
  occupiedPaths: () => string[], current: () => boolean,
  options: { isolatedValidation: boolean; previewOnly?: boolean; signal?: AbortSignal }) {
  if (options.isolatedValidation !== true) throw new Error('original-pdf-validation-only');
  options.signal?.throwIfAborted();
  if (!current()) throw new Error('export-source-stale');
  const { snapshot, manifest } = fixed, parameters = snapshot.input.parameters;
  if (parameters.kind !== 'pdf' || parameters.pdfLayout !== 'source-pages' || parameters.margin !== 0 || parameters.landscape ||
      parameters.pageNumbers || parameters.headerFooter || snapshot.input.context.scope.kind !== 'document' ||
      manifest.materialId !== snapshot.input.doc.id || manifest.pageCount < 1 || manifest.pages.length !== manifest.pageCount ||
      manifest.pages.some((page, index) => page.pageIndex !== index || !Number.isFinite(page.widthPt) || !Number.isFinite(page.heightPt) || page.widthPt <= 0 || page.heightPt <= 0))
    throw new Error('original-pdf-snapshot-mismatch');
  const first = manifest.pages[0];
  // Native also checks an isolated profile+web directory before opening a picker.
  // Do not pass a cancellation signal after native accepts a write/preview.
  return requestNativeFile(bridge, {
    operation: options.previewOnly ? 'preview-pdf' : 'export-pdf', content: snapshot.content,
    name: snapshot.input.doc.name, path: snapshot.input.context.sourcePath,
    occupiedPaths: options.previewOnly ? undefined : [...new Set([...occupiedPaths(), ...(snapshot.input.doc.sourceLinks ?? []).flatMap(link => link.path ? [link.path] : [])])],
    pdfLayout: 'source-pages', sourcePageWidthPt: first.widthPt, sourcePageHeightPt: first.heightPt,
    margin: 0, landscape: false,
  });
}
