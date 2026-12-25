import { openEpubPackage, type OpenEpubPackage, type EpubChapter } from './epub-package';
import { checkedReflowImage, type ReflowReadingSession, type ReflowImage } from './html-intake';
import { htmlReadingPosition, parseSafeHtml, HTML_READER_MAX_BYTES, type HtmlReadingPosition } from './html-reader-content';
import { hashBytes } from './structured-draft-store';
import type { SourceVersion } from './document-intelligence';

export const EPUB_READING_PARSER_VERSION = 'epub-reflow-v1';
const MAX_SOURCE_BYTES = 32 * 1024 * 1024, MAX_CHAPTER_IMAGE_BYTES = 32 * 1024 * 1024;
export type EpubChapterReading = ReflowReadingSession & {
  chapter: { id: string; path: string; title: string; spineIndex: number; linear: boolean };
  resourceDiagnostics: { path: string; reason: string }[];
};
export type EpubReadingBook = {
  source: SourceVersion;
  metadata: OpenEpubPackage['metadata'];
  chapters: readonly EpubChapter[];
  navigation: OpenEpubPackage['navigation'];
  /** A newer visible request cancels the previous one. No hidden chapter cache. */
  loadChapter(path: string, options?: { signal?: AbortSignal }): Promise<EpubChapterReading>;
  openTextReader(signal: AbortSignal): Promise<{ read: (index: number) => Promise<string>; dispose: () => void }>;
  cancelChapter(): void;
  dispose(): void;
};

/** The original package is retained once. Only the requested chapter and its
 * approved raster images are decoded; no network, CSS, fonts or prefetch. */
export async function openEpubReading(bytes: Blob, options: { sourceId: string; signal?: AbortSignal }): Promise<EpubReadingBook> {
  options.signal?.throwIfAborted();
  if (!(bytes instanceof Blob) || !bytes.size || bytes.size > MAX_SOURCE_BYTES || !options.sourceId || options.sourceId.length > 200) throw new Error('invalid-epub-reading-source');
  const byteVersion = await hashBytes(bytes); options.signal?.throwIfAborted();
  const source: SourceVersion = Object.freeze({ sourceId: options.sourceId, byteVersion, byteLength: bytes.size });
  const opened = await openEpubPackage(bytes, { signal: options.signal, maxArchiveBytes: MAX_SOURCE_BYTES });
  const resources = new Map(opened.resources.map(resource => [resource.path, resource]));
  const titles = new Map<string, string>();
  const pending = [...opened.navigation];
  for (let index = 0; index < pending.length; index++) { const item = pending[index]; if (!titles.has(item.path)) titles.set(item.path, item.title); pending.push(...item.children); }
  let disposed = false, active: AbortController | undefined, generation = 0;
  const lifetime = new AbortController();
  const cancelChapter = () => { generation++; active?.abort(); active = undefined; };
  const dispose = () => { if (disposed) return; disposed = true; lifetime.abort(); cancelChapter(); opened.dispose(); options.signal?.removeEventListener('abort', dispose); };
  const check = () => { options.signal?.throwIfAborted(); if (disposed) throw new Error('epub-reading-disposed'); };
  options.signal?.addEventListener('abort', dispose, { once: true });
  if (options.signal?.aborted) { dispose(); options.signal.throwIfAborted(); }
  const parse = (reader: OpenEpubPackage, path: string, raw: Uint8Array, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (raw.byteLength > HTML_READER_MAX_BYTES) throw new Error('epub-reading-chapter-budget');
    const resolve = (reference: string) => reader.resolveReference(path, reference);
    return parseSafeHtml(new TextDecoder('utf-8', { fatal: true }).decode(raw), {
      chapterId: path, signal,
      resolveResource(reference) { const target = resolve(reference); return resources.has(target.path) ? target.path : null; },
      resolveLink(reference) { const target = resolve(reference); return resources.get(target.path)?.mediaType === 'application/xhtml+xml' ? { chapterId: target.path, fragment: target.fragment } : null; },
    });
  };
  return {
    source, metadata: opened.metadata, chapters: opened.spine, navigation: opened.navigation, cancelChapter, dispose,
    async openTextReader(operation) {
      check();
      const signal = AbortSignal.any([lifetime.signal, operation]);
      const reader = await openEpubPackage(bytes, { signal, maxArchiveBytes: MAX_SOURCE_BYTES });
      if (signal.aborted) { reader.dispose(); signal.throwIfAborted(); }
      return {
        dispose: () => reader.dispose(),
        async read(index) {
          signal.throwIfAborted();
          const chapter = reader.spine[index];
          if (!chapter || chapter.path !== opened.spine[index]?.path) throw new Error('epub-reading-chapter-missing');
          if (chapter.size > HTML_READER_MAX_BYTES) throw new Error('epub-reading-chapter-budget');
          return parse(reader, chapter.path, await reader.readChapter(chapter.id, { signal }), signal).text;
        },
      };
    },
    async loadChapter(path, loadOptions = {}) {
      check(); loadOptions.signal?.throwIfAborted(); cancelChapter();
      const ownGeneration = generation, controller = new AbortController(); active = controller;
      const abort = () => controller.abort(loadOptions.signal?.reason);
      loadOptions.signal?.addEventListener('abort', abort, { once: true });
      const assertCurrent = () => { check(); controller.signal.throwIfAborted(); if (ownGeneration !== generation) throw new DOMException('EPUB chapter superseded', 'AbortError'); };
      try {
        const resource = resources.get(path);
        if (!resource || resource.mediaType !== 'application/xhtml+xml') throw new Error('epub-reading-chapter-missing');
        if (resource.size > HTML_READER_MAX_BYTES) throw new Error('epub-reading-chapter-budget');
        const spineIndex = opened.spine.findIndex(chapter => chapter.path === path), chapter = opened.spine[spineIndex];
        const raw = chapter ? await opened.readChapter(chapter.id, { signal: controller.signal }) : await opened.readResource(path, { signal: controller.signal });
        assertCurrent();
        const content = parse(opened, path, raw, controller.signal);
        if (!content.language && /^[a-z\d-]{1,35}$/i.test(opened.metadata.language)) content.language = opened.metadata.language;
        const images = new Map<string, ReflowImage>(), loaded = new Map<string, ReflowImage>();
        const resourceDiagnostics: EpubChapterReading['resourceDiagnostics'] = [];
        let imageBytes = 0;
        for (const reference of content.resources) {
          assertCurrent();
          const imagePath = reference.path, manifest = imagePath ? resources.get(imagePath) : undefined;
          if (!imagePath || !manifest || !['image/png', 'image/jpeg', 'image/webp'].includes(manifest.mediaType)) {
            resourceDiagnostics.push({ path: reference.original.slice(0, 200), reason: '图片不在受支持的包内PNG/JPEG/WebP资源中。' }); continue;
          }
          let image = loaded.get(imagePath);
          if (!image) {
            if (manifest.size > 16 * 1024 * 1024 || imageBytes + manifest.size > MAX_CHAPTER_IMAGE_BYTES) throw new Error('epub-reading-image-budget');
            try {
              const data = await opened.readResource(imagePath, { signal: controller.signal }); assertCurrent();
              if (imageBytes + data.byteLength > MAX_CHAPTER_IMAGE_BYTES) throw new Error('epub-reading-image-budget');
              const checked = await checkedReflowImage(new Blob([new Uint8Array(data)], { type: manifest.mediaType }), controller.signal); assertCurrent();
              if (checked.mediaType !== manifest.mediaType) throw new Error('epub-image-media-type-mismatch');
              image = { bytes: checked.bytes, width: checked.width, height: checked.height };
              loaded.set(imagePath, image); imageBytes += data.byteLength;
            } catch (error) {
              assertCurrent();
              if (error instanceof Error && error.message === 'epub-reading-image-budget') throw error;
              resourceDiagnostics.push({ path: imagePath, reason: '图片校验或解码失败，保留替代文字。' }); continue;
            }
          }
          images.set(reference.key, image);
        }
        assertCurrent();
        return { source, content, images, resourceDiagnostics, chapter: { id: resource.id, path, title: titles.get(path) || content.title || (spineIndex < 0 ? '补充内容' : `第${spineIndex + 1}章`), spineIndex, linear: chapter?.linear ?? false } };
      } finally { loadOptions.signal?.removeEventListener('abort', abort); if (active === controller) active = undefined; }
    },
  };
}

export function epubFragmentPosition(session: EpubChapterReading, fragment: string): HtmlReadingPosition | null {
  if (!fragment) return htmlReadingPosition(session.content, session.source.byteVersion, 0);
  const anchor = session.content.anchors.find(item => item.id === fragment);
  return anchor ? htmlReadingPosition(session.content, session.source.byteVersion, anchor.from) : null;
}
