export type MatchOptions = { caseSensitive: boolean; wholeWord: boolean; regexp: boolean };
export const DEFAULT_MATCH_OPTIONS: MatchOptions = { caseSensitive: false, wholeWord: false, regexp: false };
export type SearchTarget = {
  id: string;
  documentId: string;
  object: 'body' | 'source' | 'original' | 'filename';
  text: string;
  version?: string;
  markdown?: boolean;
  chapters?: { from: number; title: string }[];
};
export type SearchMatch = {
  from: number;
  to: number;
  line: number;
  snippet: string;
  /** For regular expressions, index zero is the entire match. */
  captures?: string[];
  groups?: Record<string, string>;
};
export type TargetSearchResult = {
  id: string;
  documentId: string;
  object: SearchTarget['object'];
  text: string;
  matches: SearchMatch[];
  total: number;
  chapters?: { from: number; title: string }[];
  error?: string;
};
export type SearchTextLine = { from: number; line: number };
export type PreparedSearchText = { text: string; lines?: SearchTextLine[]; chapters?: { from: number; title: string }[]; words?: { starts: Set<number>; ends: Set<number> } };
export type SearchEngineState = { results: TargetSearchResult[]; pending: boolean; error: string | null };
export const SEARCH_DEBOUNCE_MS = 120;
export const SEARCH_SCAN_BUDGET_MS = 1500;
export const SEARCH_WATCHDOG_MS = 5000;
export const MAX_REGEXP_QUERY_LENGTH = 2048;
export const MAX_REGEXP_TEXT_LENGTH = 2_000_000;
export const SEARCH_CANCELLED = '搜索已取消';
export const SEARCH_TIMED_OUT = '搜索耗时过长，已停止；请缩短查询或简化正则表达式';

export type SearchWorkerRequest = {
  id: number;
  updates: SearchTarget[];
  remove: string[];
  targets: string[];
  query: string;
  options: MatchOptions;
  budgetMs?: number;
};
export type SearchWorkerResponse = {
  id: number;
  results: TargetSearchResult[];
  error: string | null;
  cacheKeys: string[];
};

let wordSegmenter: Intl.Segmenter | undefined;

/** Unicode word boundaries shared by source, body and library searches.
 * Hyphens are separators according to Intl.Segmenter, not English-only words.
 */
export function unicodeWordBoundaries(text: string) {
  if (typeof Intl.Segmenter !== 'function') throw new Error('当前运行环境不支持 Unicode 全词匹配');
  wordSegmenter ??= new Intl.Segmenter('und', { granularity: 'word' });
  const starts = new Set<number>(), ends = new Set<number>();
  for (const segment of wordSegmenter.segment(text)) {
    if (!segment.isWordLike) continue;
    starts.add(segment.index);
    ends.add(segment.index + segment.segment.length);
  }
  return { starts, ends };
}

export function compileSearchPattern(query: string, options: MatchOptions): RegExp {
  if (options.regexp && query.length > MAX_REGEXP_QUERY_LENGTH)
    throw new Error(`正则表达式不能超过 ${MAX_REGEXP_QUERY_LENGTH} 个字符`);
  const source = options.regexp ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = `${options.regexp ? 'gm' : 'g'}${options.caseSensitive ? '' : 'i'}u`;
  try { return new RegExp(source, flags); }
  catch (error) { throw new Error(`正则表达式无效：${error instanceof Error ? error.message : String(error)}`); }
}

function advanceCodePoint(text: string, offset: number) {
  const point = text.codePointAt(offset);
  return offset + (point !== undefined && point > 0xffff ? 2 : 1);
}

export function searchLineAt(lines: SearchTextLine[], offset: number) {
  let lower = 0, upper = lines.length;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    if (lines[middle].from <= offset) lower = middle + 1;
    else upper = middle;
  }
  return lines[Math.max(0, lower - 1)]?.line ?? 1;
}

export function plainTextLines(text: string): SearchTextLine[] {
  const lines = [{ from: 0, line: 1 }];
  for (let offset = 0; offset < text.length; offset++) {
    if (text[offset] === '\r') {
      if (text[offset + 1] === '\n') offset++;
      lines.push({ from: offset + 1, line: lines.length + 1 });
    } else if (text[offset] === '\n') lines.push({ from: offset + 1, line: lines.length + 1 });
  }
  return lines;
}

/** Offsets always index the original UTF-16 text. No lowercased copies or result cap. */
export function searchPreparedTarget(
  target: SearchTarget,
  prepared: PreparedSearchText,
  query: string,
  options: MatchOptions = DEFAULT_MATCH_OPTIONS,
  deadline = Infinity,
): TargetSearchResult {
  const { text } = prepared;
  const result: TargetSearchResult = { id: target.id, documentId: target.documentId, object: target.object, text, matches: [], total: 0, chapters: prepared.chapters ?? target.chapters };
  if (query === '') return result;
  try {
    if (options.regexp && text.length > MAX_REGEXP_TEXT_LENGTH)
      throw new Error(`正则搜索限 ${MAX_REGEXP_TEXT_LENGTH.toLocaleString('en-US')} 个字符；请缩小搜索范围`);
    const pattern = compileSearchPattern(query, options);
    const words = options.wholeWord ? prepared.words ?? unicodeWordBoundaries(text) : null;
    const lines = prepared.lines ?? plainTextLines(text);
    let match: RegExpExecArray | null, iterations = 0;
    while ((match = pattern.exec(text))) {
      if ((iterations++ & 127) === 0 && performance.now() > deadline) throw new Error(SEARCH_TIMED_OUT);
      const from = match.index, to = from + match[0].length;
      if (!words || (words.starts.has(from) && words.ends.has(to))) {
        result.matches.push({
          from, to, line: searchLineAt(lines, from),
          snippet: text.slice(Math.max(0, from - 45), Math.min(text.length, to + 90)).replace(/[\r\n]+/g, ' '),
          ...(options.regexp ? { captures: Array.from(match, value => value ?? ''), ...(match.groups ? { groups: { ...match.groups } } : {}) } : {}),
        });
      }
      if (match[0] === '') pattern.lastIndex = advanceCodePoint(text, pattern.lastIndex);
    }
    if (performance.now() > deadline) throw new Error(SEARCH_TIMED_OUT);
    result.total = result.matches.length;
  } catch (error) {
    result.matches = [];
    result.total = 0;
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

export function searchTarget(target: SearchTarget, query: string, options: MatchOptions = DEFAULT_MATCH_OPTIONS) {
  return searchPreparedTarget(target, { text: target.text }, query, options);
}

export function unquoteReplacement(replacement: string) {
  return replacement.replace(/\\([nrt\\])/g, (_, character: string) => character === 'n' ? '\n' : character === 'r' ? '\r' : character === 't' ? '\t' : '\\');
}

/** CodeMirror-compatible captures, plus named captures. Unknown captures stay literal.
 * Prefix/suffix substitutions ($` and $') are deliberately literal: the match
 * contract does not carry the complete source. Literal searches use unquoteReplacement.
 */
export function expandReplacement(match: SearchMatch, replacement: string): string {
  return unquoteReplacement(replacement).replace(/\$([$&]|\d+|\{[^}]+\}|<[^>]+>)/g, (literal, token: string) => {
    if (token === '$') return '$';
    if (token === '&') return match.captures?.[0] ?? literal;
    if (/^\d+$/.test(token)) {
      // CodeMirror chooses the longest existing positive capture: $12 becomes
      // capture 1 followed by "2" when only one capture exists. $0 stays literal.
      for (let length = token.length; length > 0; length--) {
        const index = Number(token.slice(0, length));
        if (index > 0 && match.captures && index < match.captures.length)
          return (match.captures[index] ?? '') + token.slice(length);
      }
      return literal;
    }
    const name = token.slice(1, -1);
    return match.groups && Object.hasOwn(match.groups, name) ? match.groups[name] ?? '' : literal;
  });
}

function sameTarget(first: SearchTarget | undefined, second: SearchTarget) {
  return first?.id === second.id && first.documentId === second.documentId && first.object === second.object &&
    first.text === second.text && first.version === second.version && first.markdown === second.markdown;
}

export function sameSearchTargets(first: SearchTarget[], second: SearchTarget[]) {
  return first.length === second.length && first.every((target, index) => sameTarget(target, second[index]));
}

type SearchWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;
export type SearchWorkerFactory = () => SearchWorker;

/** One lazy Worker per consumer. A busy obsolete request is terminated, never queued.
 * Completed workers retain a bounded delta cache. Closing/clearing frees everything.
 */
export class CompactSearchClient {
  private worker: SearchWorker | null = null;
  private sent = new Map<string, SearchTarget>();
  private id = 0;
  private busy = false;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private current: { targets: SearchTarget[]; query: string; options: MatchOptions; publish: (state: SearchEngineState) => void } | null = null;

  constructor(private readonly factory: SearchWorkerFactory = () => new Worker(new URL('./compact-search.worker.ts', import.meta.url), { type: 'module' })) {}

  private releaseWorker() {
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.sent.clear();
    this.busy = false;
  }

  stop() {
    this.id++;
    clearTimeout(this.debounce);
    this.debounce = undefined;
    this.current = null;
    this.releaseWorker();
  }

  cancel() {
    const publish = this.current?.publish;
    this.stop();
    publish?.({ results: [], pending: false, error: SEARCH_CANCELLED });
  }

  search(targets: SearchTarget[], query: string, options: MatchOptions, publish: (state: SearchEngineState) => void, immediate = false) {
    const id = ++this.id;
    clearTimeout(this.debounce);
    this.debounce = undefined;
    // A Worker cannot receive a cancellation message inside RegExp.exec.
    if (this.busy) this.releaseWorker();
    if (query === '') {
      this.stop();
      publish({ results: [], pending: false, error: null });
      return;
    }
    this.current = { targets, query, options: { ...options }, publish };
    publish({ results: [], pending: true, error: null });
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      if (id !== this.id || !this.current) return;
      try {
        this.worker ??= this.factory();
        const instance = this.worker;
        instance.onmessage = (event: MessageEvent<SearchWorkerResponse>) => {
          if (instance !== this.worker || event.data.id !== this.id) return;
          clearTimeout(this.watchdog);
          this.watchdog = undefined;
          this.busy = false;
          const retained = new Set(event.data.cacheKeys);
          for (const key of this.sent.keys()) if (!retained.has(key)) this.sent.delete(key);
          this.current?.publish({ results: event.data.results, pending: false, error: event.data.error });
        };
        const fail = (error: string) => {
          if (instance !== this.worker || id !== this.id) return;
          this.releaseWorker();
          this.current?.publish({ results: [], pending: false, error });
        };
        instance.onerror = () => fail('搜索引擎无法运行，请重试');
        instance.onmessageerror = () => fail('搜索结果无法读取，请重试');
        const selected = new Set(targets.map(target => target.id));
        const remove = [...this.sent.keys()].filter(key => !selected.has(key));
        for (const key of remove) this.sent.delete(key);
        const updates = targets.filter(target => !sameTarget(this.sent.get(target.id), target));
        for (const target of updates) this.sent.set(target.id, target);
        this.busy = true;
        this.watchdog = setTimeout(() => fail(SEARCH_TIMED_OUT), SEARCH_WATCHDOG_MS);
        instance.postMessage({ id, updates, remove, targets: targets.map(target => target.id), query, options, budgetMs: SEARCH_SCAN_BUDGET_MS } satisfies SearchWorkerRequest);
      } catch (error) {
        this.releaseWorker();
        this.current?.publish({ results: [], pending: false, error: error instanceof Error ? error.message : '搜索引擎无法运行，请重试' });
      }
    }, immediate ? 0 : SEARCH_DEBOUNCE_MS);
  }

  retry() {
    const current = this.current;
    if (!current) return;
    this.releaseWorker();
    this.search(current.targets, current.query, current.options, current.publish, true);
  }
}
