import { MATERIAL_SEARCH_LIMITS, materialSearchLocations, prepareMaterialSearch } from './bounded-material-search';
import { compileSearchPattern, DEFAULT_MATCH_OPTIONS } from './compact-search';
import type { SourceLocation, SourceVersion } from './document-intelligence';
import type { EpubReadingBook } from './epub-reading';
import type { OriginalSource } from './original-source';
import { uncoveredBody } from './original-page-coverage';

export type RangeSource = { book: EpubReadingBook } | { original: OriginalSource; materialId: string };
export type RangeHit = {
  index: number; from: number; to: number; snippet: string; quote: string;
  location?: SourceLocation; chapterId?: string;
};
type Status = 'searched' | 'partial' | 'empty' | 'failed' | 'limit';
export type RangeResult = {
  source: SourceVersion;
  units: { index: number; status: Status }[];
  requested: number[];
  hits: RangeHit[];
  stop?: 'cancelled' | 'limit' | 'failed';
};

export function parseFindRange(input: string, count: number) {
  const selected = new Set<number>(), max = MATERIAL_SEARCH_LIMITS.pagesPerMaterial;
  if (!Number.isSafeInteger(count) || count <= 0 || input.length > 8192) return null;
  for (const part of input.split(/[,，]/)) {
    const match = /^\s*(\d+)(?:\s*[-—]\s*(\d+))?\s*$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count || end - start >= max) return null;
    for (let i = start; i <= end; i++) {
      selected.add(i - 1);
      if (selected.size > max) return null;
    }
  }
  return [...selected].sort((a, b) => a - b);
}

async function readOriginal(source: OriginalSource, documentId: string, index: number, signal: AbortSignal) {
  if (source.textCopyAllowed === false) throw new Error('original-copy-denied');
  let partial = false;
  const plan = await prepareMaterialSearch([{
    documentId, source: source.source, pageCount: source.pageCount, pages: [index],
    title: source.name.slice(0, 1000) || 'PDF', revision: source.source.byteVersion,
    async readPage(pageIndex) {
      const page = await source.extractTextPage(pageIndex, {
        materialId: documentId, resultId: 'find-page-' + pageIndex, optionsVersion: 'search-current-page-v1', signal,
      });
      partial = !!page && (!!page.region || !!uncoveredBody(page));
      return page;
    },
  }], { signal });
  const target = plan.targets[0];
  if (!target && source.diagnostics(index).some(item => item.code.includes('budget'))) throw new Error('pdf-digital-text-budget');
  if (plan.coverage[0].failedPages.length) throw new Error('pdf-page-failed');
  return {
    text: target?.text ?? '', partial,
    locate: (from: number, to: number) => materialSearchLocations(plan, target.id, { from, to })[0]?.locations[0],
  };
}

/** Sequential, user-initiated literal search. Each unit's text/geometry dies
 * before the next read. Only bounded snippets and exact anchors survive. */
export async function findInRange(
  input: RangeSource, range: string, query: string, signal: AbortSignal,
  progress: (completed: number, total: number) => void,
): Promise<RangeResult> {
  const book = 'book' in input ? input.book : undefined;
  const requested = parseFindRange(range, 'book' in input ? input.book.chapters.length : input.original.pageCount);
  if (!requested || !query.trim() || query.length > 1024) throw new Error('invalid-range-query');
  const result: RangeResult = {
    source: { ...('book' in input ? input.book.source : input.original.source) }, requested, units: [], hits: [],
  };
  const pattern = compileSearchPattern(query, DEFAULT_MATCH_OPTIONS);
  let reader: Awaited<ReturnType<EpubReadingBook['openTextReader']>> | undefined;
  let characters = 0;
  try {
    reader = await book?.openTextReader(signal);
    for (const index of requested) {
      signal.throwIfAborted();
      try {
        const page = 'original' in input ? await readOriginal(input.original, input.materialId, index, signal) : null;
        const text = page ? page.text : await reader!.read(index);
        signal.throwIfAborted();
        characters += text.length;
        if (characters > MATERIAL_SEARCH_LIMITS.totalCharacters) { result.stop = 'limit'; break; }
        if (text.length > MATERIAL_SEARCH_LIMITS.targetCharacters) throw new Error('unit-text-budget');
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text))) {
          if (result.hits.length >= 200) { result.stop = 'limit'; break; }
          const from = match.index, to = from + match[0].length;
          // Copy the excerpt so it cannot retain an entire chapter buffer.
          const snippet = Array.from(text.slice(Math.max(0, from - 30), Math.min(from + 120, to + 50))).join('');
          result.hits.push({ index, from, to, snippet, quote: Array.from(match[0]).join(''),
            location: page?.locate(from, to), chapterId: book?.chapters[index].path });
        }
        if (result.stop) break;
        result.units.push({ index, status: !text.trim() ? 'empty' : page?.partial ? 'partial' : 'searched' });
      } catch (error) {
        signal.throwIfAborted();
        result.units.push({ index, status: error instanceof Error && /budget|limit/.test(error.message) ? 'limit' : 'failed' });
      }
      progress(result.units.length, requested.length);
      if (result.units.length % 4 === 0 && result.units.length < requested.length)
        await new Promise(resolve => setTimeout(resolve, 0));
    }
  } catch { result.stop = signal.aborted ? 'cancelled' : 'failed'; }
  finally { reader?.dispose(); }
  return result;
}
