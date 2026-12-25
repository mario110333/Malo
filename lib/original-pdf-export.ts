import type { ReaderDocument } from './documents';
import type { RecognitionPage, SourceVersion } from './document-intelligence';
import { retainedLibrarySources, sameLibrarySourceVersion, libraryRecognitionVersions } from './library-structured';
import { checkedDraftResource, type DraftResource } from './structured-draft-store';
import { prepareExportFonts, type ExportPreparation } from './document-export';
import { prepareSearchableOriginalPdf } from './searchable-original-pdf';
import { ExportSnapshotBuilder, exportResourceContext, type ExportContext } from './export-snapshot';
import type { OriginalPdfValidationSnapshot } from './original-pdf-output';

export type OriginalPdfSelection = { source: SourceVersion; resourceId: string; pageCount: number; results: RecognitionPage[] };

/** Use the source selected when the export task was opened; never guess a page count. */
export function originalPdfSelection(doc: ReaderDocument): OriginalPdfSelection | undefined {
  const recognition = doc.recognition;
  if (!recognition) return undefined;
  const source = doc.structuredView?.source ?? recognition.spec.source;
  const retained = retainedLibrarySources(doc).find(value => sameLibrarySourceVersion(value, source));
  if (!retained) return undefined;
  const specs = [recognition.spec, ...libraryRecognitionVersions(recognition).map(version => version.task.spec)]
    .filter(spec => sameLibrarySourceVersion(spec.source, source));
  if (!specs.length || specs.some(spec => spec.pageCount !== specs[0].pageCount)) return undefined;
  const results = recognition.accepted.filter(page => sameLibrarySourceVersion(page.source, source));
  if (!results.length) return undefined;
  return structuredClone({ source, resourceId: retained.resourceId, pageCount: specs[0].pageCount, results });
}

/** OCR text is independently versioned from the human draft used by reflowed output. */
export function originalPdfContent(doc: ReaderDocument): string {
  return JSON.stringify(originalPdfSelection(doc) ?? null);
}

/** Prepare original-page HTML for the existing snapshot/native PDF path, not a new writer. */
export async function originalPdfHtml(doc: ReaderDocument, resources: readonly DraftResource[], preparation: ExportPreparation = {}) {
  const fixed = structuredClone(doc), selection = originalPdfSelection(fixed);
  if (!selection) throw new Error('original-pdf-source-or-recognition-unavailable');
  const matches = resources.filter(resource => resource.id === selection.resourceId);
  if (matches.length !== 1 || matches[0].role !== 'original') throw new Error('original-pdf-resource-unavailable');
  const resource = await checkedDraftResource({ ...matches[0] }, 32 * 1024 * 1024);
  preparation.signal?.throwIfAborted();
  if (resource.byteVersion !== selection.source.byteVersion || resource.bytes.size !== selection.source.byteLength) throw new Error('original-pdf-resource-version-mismatch');
  const fonts = await prepareExportFonts(selection.results.map(page => page.rawText).join('\n'), preparation);
  return prepareSearchableOriginalPdf({ name: fixed.name, materialId: fixed.id, source: selection.source,
    pageCount: selection.pageCount, original: new Blob([resource.bytes], { type: resource.mediaType }), results: selection.results }, {
    signal: preparation.signal, fonts,
    onResource: (identity, bytes) => preparation.onResource?.('image', identity, bytes) ?? Promise.resolve(),
  });
}

function freezeManifest<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeManifest(child);
    Object.freeze(value);
  }
  return value;
}

/** Explicit probe only. The normal ExportDialog does not register this mode. */
export async function prepareOriginalPdfValidationSnapshot(input: {
  doc: ReaderDocument; resources: readonly DraftResource[]; context: ExportContext; language: string;
}, options: { isolatedValidation: boolean; signal?: AbortSignal }): Promise<OriginalPdfValidationSnapshot> {
  if (options.isolatedValidation !== true) throw new Error('original-pdf-validation-only');
  if (input.context.scope.kind !== 'document') throw new Error('original-pdf-document-scope-required');
  options.signal?.throwIfAborted();
  const doc = structuredClone(input.doc), selection = originalPdfSelection(doc);
  if (!selection) throw new Error('original-pdf-source-or-recognition-unavailable');
  const sourcePath = doc.sourceLinks?.find(link => sameLibrarySourceVersion(link.version, selection.source))?.path ?? input.context.sourcePath;
  const builder = new ExportSnapshotBuilder({ doc, annotations: [], marks: [], language: input.language,
    context: { ...input.context, sourcePath, sourceContent: originalPdfContent(doc), resourceContext: exportResourceContext(doc), containsUnsavedChanges: false },
    parameters: { kind: 'pdf', pdfLayout: 'source-pages', paper: 'A4', margin: 0, landscape: false, pageNumbers: false, headerFooter: false, ignoreMissing: false } });
  try {
    const prepared = await originalPdfHtml(builder.input.doc, input.resources, { signal: options.signal,
      onResource: (kind, source, bytes) => builder.captureResource(kind, source, bytes) });
    const snapshot = await builder.seal(prepared.html); options.signal?.throwIfAborted();
    return Object.freeze({ snapshot, manifest: freezeManifest(structuredClone(prepared.manifest)) });
  } finally { builder.dispose(); }
}
