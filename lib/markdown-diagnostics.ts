import { renderDocument } from './markdown';
import { collectMarkdownFacts, encodingMarkdownIssue, localMarkdownRules, MARKDOWN_RULE_COVERAGE, resolveMarkdownFacts, type MarkdownFact } from './markdown-diagnostic-rules';

export type MarkdownPatch = { from: number; to: number; before: string; text: string };
export type MarkdownIssue = {
  id: string; rule: 'MDF-01' | 'MDF-02' | 'MDF-03' | 'MDF-04' | 'MDF-05' | 'MDF-06' | 'MDF-07' | 'MDF-08' | 'MDF-09' | 'MDF-10' | 'MDF-11' | 'MDF-12' | 'MDF-13' | 'MDF-14';
  line: number; from: number; to: number; column?: number; reason: string; source: string;
  after?: string; patch?: MarkdownPatch;
  kind?: 'repair' | 'confirm' | 'locate' | 'style';
  choices?: { id: string; label: string; patch: MarkdownPatch; after: string }[];
  reasonParams?: Record<string, string | number>;
};
export type MarkdownDiagnosis = { issues: MarkdownIssue[]; partial: boolean; checkedLines: number; processedLines?: number; dependencyLines?: number; dependencyFacts?: number; coverage?: typeof MARKDOWN_RULE_COVERAGE };
export type MarkdownCheckOptions = { includeStyle?: boolean };
type ScanState = { yaml: boolean; math: string; mathStart: { line: number; from: number; source: string } | null; tableColumns: number; headingLevel: number; prose: boolean; fence: { char: string; length: number; line: number; from: number; source: string } | null };
export type MarkdownCheckCache = { lines: string[]; states: ScanState[]; result: MarkdownDiagnosis; bounded: boolean; localIssues?: MarkdownIssue[]; facts?: MarkdownFact[]; includeStyle?: boolean };
export const FORMAT_RULE_VERSION = 'md-format-v2';
const MAX_CHARS = 200_000, MAX_LINES = 3000, MAX_ISSUES = 100, MAX_LINE = 2000;
const abort = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('检查已取消', 'AbortError'); };

/** Offsets are LF offsets, matching the source editor. Never returns replacement prose. */
export function validateMarkdownPatches(value: string, patches: readonly MarkdownPatch[]) {
  const normalized = value.replace(/\r\n|\r/g, '\n');
  let end = -1;
  if (!patches.length) return false;
  for (const patch of patches) {
    if (!Number.isInteger(patch.from) || !Number.isInteger(patch.to) || patch.from < 0 ||
        patch.from < end || patch.to <= patch.from || patch.to > normalized.length ||
        normalized.slice(patch.from, patch.to) !== patch.before || patch.text === patch.before) return false;
    end = patch.to;
  }
  return true;
}

function columns(line: string) {
  // Only diagnose simple, unambiguous rows. Inline code/escaped pipes are preserved.
  if (/[`\\]/.test(line)) return null;
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

/** A bounded, cancellable local check; yields between batches, never scans the library. */
export async function diagnoseMarkdown(value: string, signal?: AbortSignal, options?: MarkdownCheckOptions): Promise<MarkdownDiagnosis> {
  return (await checkMarkdownIncrementally(value, undefined, signal, options)).result;
}

/** Reuse unchanged prefix and suffix only after parser context converges. Cache is bounded. */
export async function checkMarkdownIncrementally(value: string, previous?: MarkdownCheckCache, signal?: AbortSignal, options?: MarkdownCheckOptions): Promise<{ result: MarkdownDiagnosis; cache: MarkdownCheckCache }> {
  abort(signal);
  const includeStyle = Boolean(options?.includeStyle);
  if (previous && (!previous.localIssues || !previous.facts || previous.includeStyle !== includeStyle)) previous = undefined;
  const source = value.replace(/\r\n|\r/g, '\n');
  let prefix = source.slice(0, MAX_CHARS);
  if (prefix.length < source.length) prefix = prefix.slice(0, prefix.lastIndexOf('\n') + 1);
  const lines = prefix.split('\n').slice(0, MAX_LINES), issues: MarkdownIssue[] = [], states: ScanState[] = [], facts: MarkdownFact[] = [];
  const bounded = prefix.length < source.length || prefix.split('\n').length > MAX_LINES;
  if (previous?.bounded && bounded && previous.lines.length <= lines.length && previous.lines.every((line, index) => line === lines[index])) {
    const result = { ...previous.result, processedLines: 0, dependencyLines: 0, dependencyFacts: 0 };
    return { result, cache: { ...previous, result } };
  }
  const oldOffsets = [0]; if (previous) for (const line of previous.lines) oldOffsets.push(oldOffsets.at(-1)! + line.length + 1);
  const offsets = [0]; for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1);
  let start = 0, suffix = lines.length, oldSuffix = previous?.lines.length ?? 0;
  // A partial cache cannot prove context beyond its coverage; use the normal bounded scan.
  if (previous && !previous.result.partial) {
    while (start < Math.min(lines.length, previous.lines.length) && lines[start] === previous.lines[start]) start++;
    while (suffix > start && oldSuffix > start && lines[suffix - 1] === previous.lines[oldSuffix - 1]) { suffix--; oldSuffix--; }
    start = Math.max(0, start - 1); // Tables depend on their preceding header.
  } else previous = undefined;
  let checkedLines = start, processedLines = 0, skipped = false;
  let { yaml, math, mathStart, tableColumns, headingLevel, prose, fence }: ScanState = previous && start > 0 ? previous.states[start - 1] : { yaml: lines[0]?.trim() === '---', math: '', mathStart: null, tableColumns: 0, headingLevel: 0, prose: false, fence: null };
  if (previous) {
    states.push(...previous.states.slice(0, start));
    issues.push(...previous.localIssues!.filter(issue => issue.line <= start));
    facts.push(...previous.facts!.filter(fact => fact.line <= start));
  }
  const shiftState = (state: ScanState, lineDelta: number, offsetDelta: number): ScanState => ({ ...state,
    fence: state.fence && state.fence.line > oldSuffix ? { ...state.fence, line: state.fence.line + lineDelta, from: state.fence.from + offsetDelta } : state.fence,
    mathStart: state.mathStart && state.mathStart.line > oldSuffix ? { ...state.mathStart, line: state.mathStart.line + lineDelta, from: state.mathStart.from + offsetDelta } : state.mathStart });
  const shiftIssue = (issue: MarkdownIssue, lineDelta: number, offsetDelta: number): MarkdownIssue => {
    const from = issue.from + offsetDelta, to = issue.to + offsetDelta;
    return { ...issue, id: `${FORMAT_RULE_VERSION}:${issue.rule}:${from}`, line: issue.line + lineDelta, from, to,
      patch: issue.patch && { ...issue.patch, from: issue.patch.from + offsetDelta, to: issue.patch.to + offsetDelta },
      choices: issue.choices?.map(option => ({ ...option, patch: { ...option.patch, from: option.patch.from + offsetDelta, to: option.patch.to + offsetDelta } })) };
  };
  const add = (issue: Omit<MarkdownIssue, 'id'>) => {
    if (issue.kind === 'style' && !includeStyle) return;
    if (issues.length < MAX_ISSUES) issues.push({ ...issue, column: issue.from - offsets[issue.line - 1], kind: issue.kind ?? (issue.patch ? 'repair' : 'locate'), id: `${FORMAT_RULE_VERSION}:${issue.rule}:${issue.from}` });
    else skipped = true;
  };
  for (let i = start; i < lines.length; i++) {
    if (processedLines % 32 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); abort(signal); }
    const oldIndex = i - suffix + oldSuffix;
    if (previous && i > suffix && oldIndex > 0) {
      const offsetDelta = offsets[i] - oldOffsets[oldIndex];
      const lineDelta = i - oldIndex;
      const oldState = shiftState(previous.states[oldIndex - 1], lineDelta, offsetDelta);
      if (JSON.stringify({ yaml, math, mathStart, tableColumns, headingLevel, prose, fence }) === JSON.stringify(oldState)) {
        states.push(...previous.states.slice(oldIndex).map(state => shiftState(state, lineDelta, offsetDelta)));
        const tail = previous.localIssues!.filter(issue => issue.line > oldIndex).map(issue => shiftIssue(issue, lineDelta, offsetDelta));
        facts.push(...previous.facts!.filter(fact => fact.line > oldIndex).map(fact => ({ ...fact, line: fact.line + lineDelta, from: fact.from + offsetDelta, to: fact.to + offsetDelta })));
        if (tail.length + issues.length > MAX_ISSUES) skipped = true;
        issues.push(...tail.slice(0, MAX_ISSUES - issues.length));
        checkedLines = lines.length;
        ({ yaml, math, mathStart, tableColumns, headingLevel, prose, fence } = states.at(-1)!);
        break;
      }
    }
    const line = lines[i], from = offsets[i];
    // Save the context even on excluded/blank lines; the next line consumes it.
    const scanLine = () => {
    const previousProse = prose; prose = false;
    const encoding = encodingMarkdownIssue(line.slice(0, MAX_LINE), i, from); if (encoding) add(encoding);
    if (yaml) { if (i > 0 && /^(---|\.\.\.)\s*$/.test(line)) yaml = false; return; }
    // Container fences are excluded conservatively; do not guess their closing boundary.
    const boundary = line.match(/^ {0,3}(?:> {0,3})*(?:(?:[-+*]|\d+[.)]) {1,4})?(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (boundary && boundary[1][0] === fence.char && boundary[1].length >= fence.length && !boundary[2].trim()) fence = null;
      return;
    }
    if (boundary) { fence = { char: boundary[1][0], length: boundary[1].length, line: i + 1, from, source: line }; tableColumns = 0; return; }
    if (math) {
      if (line.includes(math)) {
        const formula = lines.slice(mathStart!.line - 1, i + 1).join('\n');
        if (renderDocument(formula).html.includes('class="math-error"')) add({ rule: 'MDF-11', ...mathStart!, to: mathStart!.from + mathStart!.source.length, reason: '当前公式渲染失败；请在公式编辑中核对表达式或不支持的命令。', kind: 'locate' });
        math = ''; mathStart = null;
      }
      return;
    }
    if (/^\s*(?:\$\$|\\\[)/.test(line)) {
      const opening = line.includes('$$') ? '$$' : '\\[';
      const closing = opening === '$$' ? '$$' : '\\]';
      if (!line.slice(line.indexOf(opening) + opening.length).includes(closing)) { math = closing; mathStart = { line: i + 1, from, source: line }; }
      else if (renderDocument(line).html.includes('class="math-error"')) add({ rule: 'MDF-11', line: i + 1, from, to: from + line.length, source: line, reason: '当前公式渲染失败；请在公式编辑中核对表达式或不支持的命令。', kind: 'locate' });
      return;
    }
    if (/^(?: {4}|\t)/.test(line)) { tableColumns = 0; return; }
    if (line.length > MAX_LINE) { skipped = true; tableColumns = 0; return; }
    if (!line.trim()) { tableColumns = 0; return; }
    localMarkdownRules(line, i, from, previousProse ? lines[i - 1] : '', headingLevel).forEach(add);
    const heading = line.match(/^ {0,3}(#{1,6})\s+\S/); if (heading) headingLevel = heading[1].length;
    facts.push(...collectMarkdownFacts(line, i, from)); prose = true;
    const cells = line.includes('|') ? columns(line) : null;
    if (cells && cells.length > 1 && cells.every(cell => /^:?-{3,}:?$/.test(cell))) {
      const header = i > 0 ? columns(lines[i - 1]) : null;
      tableColumns = header && header.length === cells.length && renderDocument(`${lines[i - 1]}\n${line}`).html.includes('<table>') ? cells.length : 0;
      if (header && header.length !== cells.length) add({ rule: 'MDF-06', line: i + 1, from, to: from + line.length, source: line, kind: 'locate', reason: '表头有{header}列，分隔行有{separator}列，当前无法解析成表格；请核对列边界，检查不会删除内容。', reasonParams: { header: header.length, separator: cells.length } });
    } else if (tableColumns && cells) {
      if (cells.length > tableColumns) add({ rule: 'MDF-06', line: i + 1, from, to: from + line.length, source: line, reason: '此行有{columns}列，表头有{header}列；额外内容可能未显示。请核对列边界，检查不会删除内容。', reasonParams: { columns: cells.length, header: tableColumns } });
    } else { tableColumns = 0; }
    // First whitelist: paired ** in plain prose only. Skip links, literal code,
    // escapes, math, HTML, underline/nested emphasis and table rows altogether.
    if (/[`\\$[\]<>_|]/.test(line)) return;
    const pairs = [...line.matchAll(/(?<!\*)\*\*(?!\*)([^*\n]+?)(?<!\*)\*\*(?!\*)/g)];
    const outside = line.replace(/(?<!\*)\*\*(?!\*)([^*\n]+?)(?<!\*)\*\*(?!\*)/g, '').replace(/^ {0,3}\*\s+/, '');
    if (outside.includes('*')) {
      if (/^\s*\*\*[^*]+$/.test(line)) add({ rule: 'MDF-01', line: i + 1, from, to: from + line.length, source: line, kind: 'locate', reason: '强调开始标记没有明确配对；请确认强调范围或字面标记用途，检查不会跨段补写。' });
      return;
    }
    for (const match of pairs) {
      if (issues.length >= MAX_ISSUES) { skipped = true; break; }
      const inner = match[1], trimmed = inner.trim();
      if (inner === trimmed || !trimmed || !/[\p{L}]/u.test(trimmed) || trimmed.length < 2) continue;
      const at = match.index;
      if (at > 0 && !/[\s(（:：,，;；。!?！？—]/u.test(line[at - 1])) continue;
      const leading = inner.slice(0, inner.length - inner.trimStart().length);
      const trailing = inner.slice(inner.trimEnd().length);
      const text = `${leading}**${trimmed}**${trailing}`;
      const after = line.slice(0, at) + text + line.slice(at + match[0].length);
      // Moving inner spaces to EOL must not accidentally create a hard break.
      if (after.endsWith('  ') !== line.endsWith('  ')) continue;
      const beforeHtml = renderDocument(line).html, afterHtml = renderDocument(after).html;
      // Same production renderer as the reader; don't offer a patch that still fails.
      if ((afterHtml.match(/<strong>/g)?.length ?? 0) !== (beforeHtml.match(/<strong>/g)?.length ?? 0) + 1) continue;
      add({ rule: 'MDF-01', line: i + 1, from: from + at, to: from + at + match[0].length, source: line, after,
        reason: '成对加粗标记内侧有空白，当前解析没有加粗。建议把空白移到标记外；请确认这里确实需要加粗。',
        patch: { from: from + at, to: from + at + match[0].length, before: match[0], text } });
    }
    };
    if (issues.length >= MAX_ISSUES) { skipped = true; break; }
    checkedLines = i + 1; processedLines++;
    scanLine(); states.push({ yaml, math, mathStart, tableColumns, headingLevel, prose, fence });
  }
  const localIssues = [...issues];
  let partial = skipped || bounded || checkedLines < lines.length;
  if (fence && !partial) add({ rule: 'MDF-05', line: fence.line, from: fence.from, to: fence.from + fence.source.length, source: fence.source,
    reason: '代码围栏延续到文末，可能超出预期。这在 Markdown 中可以合法使用；请自行确认结束位置。' });
  // Short or alternate fences inside an actually closed block may be literal examples.
  // Offer a candidate only when this entire block still reaches EOF; count this pass.
  if (fence && !partial) {
    for (let i = fence.line; i < checkedLines; i++) {
      if ((i - fence.line) % 32 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); abort(signal); }
      processedLines++;
      const line = lines[i];
      if (!/^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line)) continue;
      const from = offsets[i], text = fence.char.repeat(fence.length);
      add({ rule: 'MDF-05', line: i + 1, from, to: from + line.length, source: line, kind: 'confirm',
        reason: '此围栏与开始标记的类型或长度不匹配，当前仍属于代码；请确认是否在这里结束代码。',
        choices: [{ id: 'fence-close', label: '将此行作为代码结束围栏', after: text, patch: { from, to: from + line.length, before: line, text } }] });
      if (skipped) break;
    }
  }
  if (mathStart && !partial) add({ rule: 'MDF-11', ...mathStart, to: mathStart.from + mathStart.source.length, kind: 'locate', reason: '显示公式定界符延续到文末，当前未解析为完整公式；请确认结束边界。' });
  if (yaml && !partial) add({ rule: 'MDF-12', line: 1, from: 0, to: lines[0].length, source: lines[0], kind: 'locate', reason: '文件头分隔标记没有元数据结束边界；可能是分隔线或未闭合元数据，请确认用途。' });
  let dependencyLines = 0, dependencyFacts = 0;
  if (facts.length) {
    await new Promise<void>(resolve => setTimeout(resolve, 0)); abort(signal);
    dependencyFacts = facts.length;
    dependencyLines = new Set(facts.map(fact => fact.line)).size;
    const resolved = resolveMarkdownFacts(facts, lines.slice(0, checkedLines).join('\n'), !partial);
    dependencyLines += resolved.parsePasses * checkedLines;
    resolved.issues.forEach(add);
    abort(signal);
  }
  partial ||= skipped;
  const result = { issues, partial, checkedLines, processedLines: processedLines + dependencyLines, dependencyLines, dependencyFacts, coverage: MARKDOWN_RULE_COVERAGE };
  return { result, cache: { lines: lines.slice(0, states.length), states, result, bounded, localIssues, facts, includeStyle } };
}
