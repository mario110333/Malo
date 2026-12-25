import type { renderDocument } from './markdown';

export type MarkdownPreviewResult = ReturnType<typeof renderDocument>;
export type MarkdownPreviewIdentity = {
  documentId: string;
  source: string;
  assetRoot?: string;
  selectionMap: boolean;
  plainText?: boolean;
  readingChunks: boolean;
};

export const PREVIEW_CACHE_MAX_ENTRIES = 6;
export const PREVIEW_CACHE_MAX_BYTES = 24 * 1024 * 1024;

type Entry = MarkdownPreviewIdentity & {
  result: MarkdownPreviewResult;
  bytes: number;
};

function samePreview(entry: MarkdownPreviewIdentity, key: MarkdownPreviewIdentity) {
  return entry.documentId === key.documentId &&
    entry.assetRoot === key.assetRoot &&
    entry.selectionMap === key.selectionMap &&
    !!entry.plainText === !!key.plainText &&
    entry.readingChunks === key.readingChunks &&
    entry.source === key.source;
}

// Count UTF-16 text plus conservative metadata allowances. The cache never
// serializes or hashes full documents just to look them up. This is a retained
// payload budget, not a promise about engine-specific heap/DOM representation.
function retainedBytes(key: MarkdownPreviewIdentity, result: MarkdownPreviewResult) {
  let characters = key.documentId.length + key.source.length +
    (key.assetRoot?.length ?? 0) + result.html.length;
  for (const item of result.toc) characters += item.id.length + item.title.length;
  for (const path of result.imagePaths) characters += path.length;
  return characters * 2 + 128 + result.toc.length * 64 + result.imagePaths.length * 16;
}

export function createMarkdownPreviewCache(
  maxBytes = PREVIEW_CACHE_MAX_BYTES,
  maxEntries = PREVIEW_CACHE_MAX_ENTRIES,
) {
  const entries: Entry[] = [];
  let bytes = 0;
  let revision = 0;
  let retainedDocumentIds: Set<string> | undefined;
  const remove = (index: number) => {
    bytes -= entries[index].bytes;
    entries.splice(index, 1);
  };
  return {
    get revision() { return revision; },
    get(key: MarkdownPreviewIdentity): MarkdownPreviewResult | undefined {
      const index = entries.findIndex(entry => samePreview(entry, key));
      if (index < 0) return undefined;
      const [entry] = entries.splice(index, 1);
      entries.push(entry);
      return entry.result;
    },
    // Only completed successful renders are stored. A job started before a
    // library prune may still finish, but cannot repopulate deleted previews.
    set(key: MarkdownPreviewIdentity, result: MarkdownPreviewResult, expectedRevision = revision) {
      if (expectedRevision !== revision || (retainedDocumentIds && !retainedDocumentIds.has(key.documentId))) return;
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry.documentId === key.documentId &&
          (entry.source !== key.source || samePreview(entry, key))) remove(index);
      }
      const nextBytes = retainedBytes(key, result);
      if (nextBytes > maxBytes || maxEntries <= 0) return;
      while (entries.length && (entries.length >= maxEntries || bytes + nextBytes > maxBytes)) remove(0);
      entries.push({ ...key, result, bytes: nextBytes });
      bytes += nextBytes;
    },
    // The caller supplies the IDs still present in the document library.
    prune(documentIds: readonly string[]) {
      const retained = new Set(documentIds);
      // Draft/property edits recreate the caller's ID array. They do not delete
      // documents and must not invalidate legitimate jobs already in flight.
      const removed = retainedDocumentIds
        ? [...retainedDocumentIds].some(id => !retained.has(id))
        : entries.some(entry => !retained.has(entry.documentId));
      if (removed) revision++;
      retainedDocumentIds = retained;
      for (let index = entries.length - 1; index >= 0; index--) {
        if (!retained.has(entries[index].documentId)) remove(index);
      }
    },
  };
}

export const markdownPreviews = createMarkdownPreviewCache();
