import { validateRecognitionPage, validateSourceVersion, type RecognitionPage, type SourceVersion, type SourceRegion, type SourceLocation } from './document-intelligence';
import type { SearchMatch, SearchTarget } from './compact-search';
import { captureEvidence, type EvidenceMaterial, type EvidenceInput, type EvidenceSnapshot } from './selection-ai-evidence';

export const MATERIAL_SEARCH_LIMITS = { materials: 8, pagesPerMaterial: 1024, totalCharacters: 4_000_000, targetCharacters: 2_000_000, targets: 128 } as const;
export type MaterialSearchScope = {
  documentId: string; title: string; revision: string; source: SourceVersion; pageCount: number;
  /** Explicit selection; omitted pages are never loaded or described as searched. */
  pages: number[];
  readPage: (pageIndex: number, signal?: AbortSignal) => Promise<RecognitionPage | null>;
};
export type MaterialSearchCoverage = EvidenceMaterial & {
  documentId: string; source: SourceVersion; pageCount: number;
  selectedPages: number[]; completePages: number[]; partialPages: number[]; missingPages: number[]; failedPages: number[];
  /** Complete means the selected extraction text, not visual/semantic OCR accuracy. */
  textScopeComplete: boolean;
};
export type MaterialSearchPage = {
  pageIndex: number; resultId: string; from: number; to: number; rawText: string;
  region?: SourceRegion; optionsVersion: string; engine: RecognitionPage['engine'];
  ranges: { start: number; end: number; location: SourceLocation }[];
};
export type MaterialSearchPlan = {
  targets: SearchTarget[];
  coverage: MaterialSearchCoverage[];
  locations: Map<string, { source: SourceVersion; pages: MaterialSearchPage[] }>;
};
const sameSource = (a: SourceVersion, b: SourceVersion) => a.sourceId === b.sourceId && a.byteVersion === b.byteVersion && a.byteLength === b.byteLength;

/** Prepare only an explicit, bounded selection. The caller owns the existing
 * CompactSearchClient (Worker cancellation/watchdog); this is not another index. */
export async function prepareMaterialSearch(scopes: MaterialSearchScope[], options: { signal?: AbortSignal; yieldTask?: () => Promise<void> } = {}): Promise<MaterialSearchPlan> {
  options.signal?.throwIfAborted();
  if (!scopes.length || scopes.length > MATERIAL_SEARCH_LIMITS.materials || new Set(scopes.map(scope => scope.documentId)).size !== scopes.length) throw new Error('material-search-scope-budget');
  const plan: MaterialSearchPlan = { targets: [], coverage: [], locations: new Map() };
  let characters = 0, processed = 0;
  for (const scope of scopes) {
    validateSourceVersion(scope.source);
    if (!scope.documentId || scope.documentId.length > 200 || !scope.title || scope.title.length > 1000 || !scope.revision || scope.revision.length > 256 || !Number.isSafeInteger(scope.pageCount) || scope.pageCount < 1 || !scope.pages.length || scope.pages.length > MATERIAL_SEARCH_LIMITS.pagesPerMaterial || new Set(scope.pages).size !== scope.pages.length || scope.pages.some(page => !Number.isSafeInteger(page) || page < 0 || page >= scope.pageCount)) throw new Error('invalid-material-search-selection');
    const selected = [...scope.pages].sort((a, b) => a - b);
    const examined: string[] = [], omitted: string[] = [];
    const coverage: MaterialSearchCoverage = { documentId: scope.documentId, title: scope.title, revision: scope.revision, representation: 'original-text', source: { ...scope.source }, coverage: { method: 'retrieval', totalUnits: scope.pageCount, examinedUnitIds: examined, omitted }, pageCount: scope.pageCount, selectedPages: selected, completePages: [], partialPages: [], missingPages: [], failedPages: [], textScopeComplete: false };
    plan.coverage.push(coverage);
    let target: SearchTarget | undefined, spans: MaterialSearchPage[] = [], previousPage = -2;
    for (const pageIndex of selected) {
      options.signal?.throwIfAborted();
      const page = await scope.readPage(pageIndex, options.signal);
      options.signal?.throwIfAborted();
      if (page) {
        validateSourceVersion(page.source);
        if (!sameSource(page.source, scope.source) || page.materialId !== scope.documentId || page.pageIndex !== pageIndex) throw new Error('material-search-source-changed');
        validateRecognitionPage(page);
      }
      if (!page || page.state === 'unprocessed') { coverage.missingPages.push(pageIndex); target = undefined; previousPage = -2; }
      else if (page.state === 'failed') { coverage.failedPages.push(pageIndex); target = undefined; previousPage = -2; }
      else {
        if (examined.includes(page.id)) throw new Error('material-search-duplicate-unit');
        examined.push(page.id);
        (page.region ? coverage.partialPages : coverage.completePages).push(pageIndex);
        if (!target || page.region || pageIndex !== previousPage + 1) {
          if (plan.targets.length >= MATERIAL_SEARCH_LIMITS.targets) throw new Error('material-search-fragment-budget');
          const id = `material-search:${JSON.stringify([scope.documentId, scope.source.byteVersion, plan.targets.length])}`;
          target = { id, documentId: scope.documentId, object: 'original', text: '', version: scope.source.byteVersion, markdown: false, chapters: [] };
          spans = []; plan.targets.push(target); plan.locations.set(id, { source: { ...scope.source }, pages: spans });
        }
        const prefix = target.text ? '\n' : '';
        characters += page.rawText.length + prefix.length;
        if (characters > MATERIAL_SEARCH_LIMITS.totalCharacters) throw new Error('material-search-text-budget');
        if (target.text.length + prefix.length + page.rawText.length > MATERIAL_SEARCH_LIMITS.targetCharacters) throw new Error('material-search-target-budget');
        const from = target.text.length + prefix.length;
        target.text += prefix + page.rawText;
        target.chapters!.push({ from, title: `${scope.title} · 第${pageIndex + 1}页${page.region ? '（区域）' : ''}` });
        spans.push({ pageIndex, resultId: page.id, from, to: from + page.rawText.length, rawText: page.rawText, ...(page.region ? { region: { ...page.region } } : {}), optionsVersion: page.optionsVersion, engine: { ...page.engine }, ranges: page.blocks.flatMap(block => block.range ? [{ start: block.range.start, end: block.range.start + block.range.length, location: structuredClone(block.location) }] : []) });
        previousPage = pageIndex;
        if (page.region) { target = undefined; previousPage = -2; }
      }
      if (++processed % 8 === 0) { await (options.yieldTask?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0))); options.signal?.throwIfAborted(); }
    }
    coverage.textScopeComplete = !coverage.partialPages.length && !coverage.missingPages.length && !coverage.failedPages.length;
    if (selected.length < scope.pageCount) omitted.push(`仅检索所选范围，另有${scope.pageCount - selected.length}页未选择。`);
    if (coverage.partialPages.length) omitted.push(`${coverage.partialPages.length}个所选页仅有区域文字，未覆盖整页。`);
    if (coverage.missingPages.length) omitted.push(`${coverage.missingPages.length}个所选页尚无文字结果。`);
    if (coverage.failedPages.length) omitted.push(`${coverage.failedPages.length}个所选页文字提取失败。`);
  }
  return plan;
}

/** Explicit exact hits become A's shared frozen evidence; limits are enforced
 * there, with rejection rather than silently turning truncation into coverage. */
export function materialSearchEvidence(plan: MaterialSearchPlan, hits: { targetId: string; match: Pick<SearchMatch, 'from' | 'to'> }[]): EvidenceSnapshot {
  const inputs: EvidenceInput[] = plan.coverage.map(material => ({ documentId: material.documentId, title: material.title, revision: material.revision, representation: material.representation, source: material.source, coverage: material.coverage, excerpts: [] }));
  for (const hit of hits) {
    const target = plan.targets.find(item => item.id === hit.targetId);
    if (!target) throw new Error('invalid-material-search-target');
    const input = inputs.find(item => item.documentId === target.documentId)!;
    const excerpts = input.excerpts as { location: { unitId: string; pageIndex: number }; text: string; start: number; end: number }[];
    const pages = plan.locations.get(hit.targetId)!.pages;
    for (const location of materialSearchLocations(plan, hit.targetId, hit.match)) {
      const page = pages.find(item => item.resultId === location.resultId)!;
      if (location.quote.trim()) excerpts.push({ location: { unitId: location.resultId, pageIndex: location.pageIndex }, text: page.rawText, start: location.from, end: location.to });
    }
  }
  return captureEvidence(inputs);
}

/** Map an exact match back to each actual extraction page. Missing text/geometry
 * is never filled by a guessed page number or a fabricated bounding box. */
export function materialSearchLocations(plan: MaterialSearchPlan, targetId: string, match: Pick<SearchMatch, 'from' | 'to'>): {
  source: SourceVersion; pageIndex: number; resultId: string; from: number; to: number; quote: string;
  region?: SourceRegion; locations: SourceLocation[]; optionsVersion: string; engine: RecognitionPage['engine'];
}[] {
  const target = plan.targets.find(item => item.id === targetId), location = plan.locations.get(targetId);
  if (!target || !location || target.version !== location.source.byteVersion || !Number.isSafeInteger(match.from) || !Number.isSafeInteger(match.to) || match.from < 0 || match.to < match.from || match.to > target.text.length) throw new Error('invalid-material-search-match');
  return location.pages.flatMap(page => {
    const from = Math.max(match.from, page.from) - page.from, to = Math.min(match.to, page.to) - page.from;
    if (to <= from) return [];
    if (target.text.slice(page.from, page.to) !== page.rawText) throw new Error('material-search-text-changed');
    return [{ source: { ...location.source }, pageIndex: page.pageIndex, resultId: page.resultId, from, to, quote: page.rawText.slice(from, to), ...(page.region ? { region: { ...page.region } } : {}), locations: page.ranges.filter(range => range.end > from && range.start < to).map(range => structuredClone(range.location)), optionsVersion: page.optionsVersion, engine: { ...page.engine } }];
  });
}
