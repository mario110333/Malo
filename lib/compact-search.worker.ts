import {
  compileSearchPattern, plainTextLines, searchPreparedTarget, unicodeWordBoundaries, SEARCH_SCAN_BUDGET_MS, SEARCH_TIMED_OUT,
  type PreparedSearchText, type SearchTarget, type SearchWorkerRequest, type SearchWorkerResponse, type TargetSearchResult,
} from './compact-search';
import { markdownSearchText } from './markdown-search-text';

const MAX_CACHE_TARGETS = 128;
const MAX_CACHE_CHARACTERS = 8_000_000;
type CachedTarget = { target: SearchTarget; prepared: PreparedSearchText; error?: string; size: number };
const cache = new Map<string, CachedTarget>();

function pruneCache() {
  let size = [...cache.values()].reduce((total, entry) => total + entry.size, 0);
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_CACHE_TARGETS && size <= MAX_CACHE_CHARACTERS) break;
    cache.delete(key); size -= entry.size;
  }
}

self.onmessage = (event: MessageEvent<SearchWorkerRequest>) => {
  const request = event.data;
  const deadline = performance.now() + (request.budgetMs ?? SEARCH_SCAN_BUDGET_MS);
  const results: TargetSearchResult[] = [];
  let error: string | null = null;
  try {
    compileSearchPattern(request.query, request.options);
    for (const key of request.remove) cache.delete(key);
    for (const target of request.updates) {
      if (performance.now() > deadline) throw new Error(SEARCH_TIMED_OUT);
      const previous = cache.get(target.id);
      // A version/identity update does not reparse an unchanged source.
      if (previous && previous.target.text === target.text && !!previous.target.markdown === !!target.markdown) {
        previous.target = target;
        continue;
      }
      let prepared: PreparedSearchText = { text: target.text, lines: plainTextLines(target.text) }, preparationError: string | undefined;
      try { if (target.markdown) prepared = markdownSearchText(target.text); }
      catch (failure) { preparationError = `正文索引失败：${failure instanceof Error ? failure.message : String(failure)}`; }
      cache.delete(target.id);
      cache.set(target.id, { target, prepared, error: preparationError, size: target.text.length + prepared.text.length });
    }
    for (const key of request.targets) {
      if (performance.now() > deadline) throw new Error(SEARCH_TIMED_OUT);
      const entry = cache.get(key);
      if (!entry) throw new Error('搜索目标尚未读取，请重试');
      cache.delete(key); cache.set(key, entry);
      if (request.options.wholeWord && !entry.error && !entry.prepared.words) entry.prepared.words = unicodeWordBoundaries(entry.prepared.text);
      const result = entry.error
        ? { id: entry.target.id, documentId: entry.target.documentId, object: entry.target.object, text: '', matches: [], total: 0, error: entry.error }
        : searchPreparedTarget(entry.target, entry.prepared, request.query, request.options, deadline);
      results.push(result);
      error ??= result.error ?? null;
      if (result.error === SEARCH_TIMED_OUT) throw new Error(SEARCH_TIMED_OUT);
    }
  } catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
  pruneCache();
  self.postMessage({ id: request.id, results, error, cacheKeys: [...cache.keys()] } satisfies SearchWorkerResponse);
};
