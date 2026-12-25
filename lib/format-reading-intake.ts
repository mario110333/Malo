import { createHtmlIntake, reopenHtml, type HtmlReaderSession, type SelectedHtmlResource } from './html-intake';
import { formatReadingKind } from './format-reading-file';
import { validateFormatSource, FORMAT_SOURCE_MEDIA_TYPES, type FormatSource, type PackageFormatSource } from './format-source';
import { LIBRARY_ORIGINAL_MAX_BYTES } from './library-structured';
import type { DraftResource } from './structured-draft-store';
import type { DocxReading } from './docx-reading';
import type { EpubReadingBook } from './epub-reading';

export type FormatReadingIntake = { formatSource: FormatSource; content: string; title: string; resources: DraftResource[] };
export type StoredFormatReading = { kind: 'html'; session: HtmlReaderSession } | { kind: 'docx'; reading: DocxReading } | { kind: 'epub'; book: EpubReadingBook };

/** Shared explicit File intake. The original remains the only resource root
 * for package formats; no hidden editor, extracted resource graph or index. */
export async function createFormatReadingIntake(bytes: Blob, options: {
  sourceId: string; resourceId: string; name: string; selectedResources?: SelectedHtmlResource[]; signal?: AbortSignal;
}): Promise<FormatReadingIntake> {
  options.signal?.throwIfAborted();
  const kind = formatReadingKind(options.name);
  if (!kind || !(bytes instanceof Blob) || !bytes.size || bytes.size > LIBRARY_ORIGINAL_MAX_BYTES) throw new Error('invalid-format-reading-file');
  if (kind === 'html') return createHtmlIntake(bytes, options);
  if (options.selectedResources?.length) throw new Error('package-resources-must-stay-in-original');
  let content = '', title = options.name, source: PackageFormatSource['source'], parserVersion: string;
  if (kind === 'docx') {
    const module = await import('./docx-reading');
    const reading = await module.openDocxReading(bytes, options);
    source = { ...reading.session.source, resourceId: options.resourceId }; content = reading.session.content.text;
    parserVersion = module.DOCX_READING_PARSER_VERSION;
  } else {
    const module = await import('./epub-reading');
    const book = await module.openEpubReading(bytes, options);
    try {
      // Multi-chapter books validate the selected chapter on demand. A damaged
      // chapter stays skippable without reading the rest of the book on import.
      const first = book.chapters.find(chapter => chapter.linear) ?? book.chapters[0];
      if (!first) throw new Error('epub-reading-chapter-missing');
      if (book.chapters.length === 1) await book.loadChapter(first.path, { signal: options.signal });
      source = { ...book.source, resourceId: options.resourceId }; title = book.metadata.title || options.name;
      parserVersion = module.EPUB_READING_PARSER_VERSION;
    } finally { book.dispose(); }
  }
  options.signal?.throwIfAborted();
  const formatSource: PackageFormatSource = { schema: 1, kind, source, parserVersion, resources: [] };
  validateFormatSource(formatSource);
  return { formatSource, content, title, resources: [{ id: options.resourceId, role: 'original', mediaType: FORMAT_SOURCE_MEDIA_TYPES[kind], byteVersion: source.byteVersion, bytes }] };
}

/** Reopen only the exact retained original. Parser-specific code verifies its
 * own raw-byte hash; a mismatch is rejected before publishing the reader. */
export async function reopenFormatReading(source: unknown, resources: DraftResource[], options: { name?: string; signal?: AbortSignal } = {}): Promise<StoredFormatReading> {
  options.signal?.throwIfAborted(); validateFormatSource(source);
  if (source.kind === 'html') return { kind: 'html', session: await reopenHtml(source, resources, options) };
  const original = resources.find(resource => resource.id === source.source.resourceId);
  if (!original || !(original.bytes instanceof Blob) || original.role !== 'original' || original.mediaType !== FORMAT_SOURCE_MEDIA_TYPES[source.kind] || original.byteVersion !== source.source.byteVersion || original.bytes.size !== source.source.byteLength || original.bytes.size > LIBRARY_ORIGINAL_MAX_BYTES) throw new Error('format-original-changed');
  if (source.kind === 'docx') {
    const module = await import('./docx-reading');
    if (source.parserVersion !== module.DOCX_READING_PARSER_VERSION) throw new Error('format-parser-version-mismatch');
    const reading = await module.openDocxReading(original.bytes, { ...options, sourceId: source.source.sourceId });
    if (reading.session.source.byteVersion !== source.source.byteVersion) throw new Error('format-original-changed');
    options.signal?.throwIfAborted(); return { kind: 'docx', reading };
  }
  const module = await import('./epub-reading');
  if (source.parserVersion !== module.EPUB_READING_PARSER_VERSION) throw new Error('format-parser-version-mismatch');
  const book = await module.openEpubReading(original.bytes, { ...options, sourceId: source.source.sourceId });
  try {
    if (book.source.byteVersion !== source.source.byteVersion) throw new Error('format-original-changed');
    options.signal?.throwIfAborted(); return { kind: 'epub', book };
  } catch (error) { book.dispose(); throw error; }
}
