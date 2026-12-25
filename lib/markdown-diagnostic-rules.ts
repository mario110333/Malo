import { renderDocument } from './markdown';
import { readNoteCitation } from './selection-ai-note-citation';
import MarkdownIt from 'markdown-it';
import { markdownExtensions } from './markdown-extensions';
import type { MarkdownIssue, MarkdownPatch } from './markdown-diagnostics';

export type LocalIssue = Omit<MarkdownIssue, 'id'>;
export type MarkdownFact = { kind: 'definition' | 'footnote-definition' | 'reference' | 'footnote' | 'anchor'; value: string; line: number; from: number; to: number; source: string };
export const MARKDOWN_RULE_COVERAGE = [
  ['MDF-01', '成对强调标记内侧空白与孤立标记', '不跨段猜配对；代码、转义、公式、链接、HTML与嵌套强调不修复'],
  ['MDF-02', '标题标记缺空格与ATX层级跳跃', '不猜标签或加粗句的标题意图；复杂容器层级不推断'],
  ['MDF-03', '列表标记缺空格', '不猜续段缩进或编号意图；合法重复1保留'],
  ['MDF-04', '相邻显式引用层级跳跃', '合法惰性续行保留；不猜引用结束段落'],
  ['MDF-05', '围栏未结束、可疑闭合与未配对行内反引号', '未结束围栏可合法；不猜代码结束位置'],
  ['MDF-06', '简单表格表头／分隔行失配与可能隐藏的额外列', '含转义或行内代码的复杂单元格不推断；不删除额外内容'],
  ['MDF-07', '目标完整且缺右括号的行末链接／图片', '不猜缺失网址／路径；不检查资源是否存在'],
  ['MDF-08', '显式引用／脚注未定义、重复定义与实际内部目标', '截断检查不报目标缺失；不联网或猜测替代目标'],
  ['MDF-09', '普通段落相邻行的软换行提示', '仅风格建议；保留硬换行、空行与列表语义'],
  ['MDF-10', '行首全角标题／列表标记与完整全角链接括号', '不批量转换中文标点、路径、正则或数学'],
  ['MDF-11', '未结束显示公式与当前渲染器公式错误', '货币符号不猜为公式；Mermaid语法由实际图表渲染诊断'],
  ['MDF-12', '文件头疑似未闭合元数据', '不猜元数据值；合法Setext标题与分隔线保留'],
  ['MDF-13', '原始HTML在当前阅读器按文字显示', '不把已支持的任务列表／脚注／数学当错误；导出差异由输出检查负责'],
  ['MDF-14', '异常控制字符、零宽空格、正文BOM与替换字符', '不猜乱码原字符；保留组合文字、双向文字与emoji连接字符'],
].map(([rule, detected, uncovered]) => ({ rule: rule as MarkdownIssue['rule'], detected, uncovered }));

const whole = (rule: MarkdownIssue['rule'], line: string, index: number, from: number, reason: string, kind: MarkdownIssue['kind'] = 'locate'): LocalIssue =>
  ({ rule, line: index + 1, from, to: from + line.length, source: line, reason, kind });
const choice = (id: string, label: string, before: string, after: string, from: number) =>
  ({ id, label, after, patch: { from, to: from + before.length, before, text: after } as MarkdownPatch });
const escaped = (line: string, at: number) => {
  let count = 0; for (let i = at - 1; i >= 0 && line[i] === '\\'; i--) count++;
  return count % 2 === 1;
};

/** Mask only valid inline code. Broken delimiters remain visible for MDF-05. */
export function proseMask(line: string) {
  const chars = line.split(''), runs = [...line.matchAll(/`+/g)];
  for (let i = 0; i < runs.length; i++) {
    if (escaped(line, runs[i].index!)) continue;
    const closing = runs.findIndex((run, next) => next > i && run[0].length === runs[i][0].length);
    if (closing < 0) continue;
    chars.fill(' ', runs[i].index!, runs[closing].index! + runs[closing][0].length); i = closing;
  }
  const codeMasked = chars.join('');
  return codeMasked.replace(/\\\([^\n]*?\\\)|(?<!\\)\$\$[^\n]*?\$\$|(?<![\\$])\$(?!\s|\$)[^$\n]*?\S\$(?!\$)/g, match => ' '.repeat(match.length));
}

export function collectMarkdownFacts(line: string, index: number, from: number): MarkdownFact[] {
  const text = proseMask(line), facts: MarkdownFact[] = [];
  const definition = text.match(/^ {0,3}\[([^\]]+)\]:/);
  if (definition) {
    const footnote = definition[1].startsWith('^');
    facts.push({ kind: footnote ? 'footnote-definition' : 'definition', value: definition[1].slice(footnote ? 1 : 0), line: index + 1, from, to: from + line.length, source: line });
    if (!footnote) return facts;
  }
  const add = (kind: MarkdownFact['kind'], value: string, match: RegExpMatchArray) => {
    const at = match.index!;
    if (!escaped(text, at)) facts.push({ kind, value, line: index + 1, from: from + at, to: from + at + match[0].length, source: line });
  };
  for (const match of text.matchAll(/!?\[[^\]\n]+\]\[([^\]\n]*)\]/g)) {
    const label = match[1] || match[0].replace(/^!?\[|\]\[\]$/g, '');
    add('reference', label, match);
  }
  for (const match of text.matchAll(/\[\^([^\]\n]+)\](?!:)/g)) add('footnote', match[1], match);
  for (const match of text.matchAll(/(?<!!)\[[^\]\n]*\]\(#([^\s)]+)\)/g)) add('anchor', match[1], match);
  return facts;
}

export function encodingMarkdownIssue(line: string, index: number, from: number): LocalIssue | undefined {
  const invisible = line.split('').findIndex((char, at) => {
    const code = char.charCodeAt(0);
    return code < 32 && code !== 9 && code !== 10 && code !== 13 || code === 127 || code === 65533 || code === 8203 || code === 65279 && from + at > 0;
  });
  if (invisible >= 0) return { ...whole('MDF-14', line, index, from, '此处含异常控制字符、零宽空格、正文BOM或替换字符；请核对用途、编码和原始资料，检查不会猜测或删除字符。'), from: from + invisible, to: from + invisible + 1 };
}

export function localMarkdownRules(line: string, index: number, from: number, previous: string, previousHeading: number): LocalIssue[] {
  const issues: LocalIssue[] = [], text = proseMask(line);
  const heading = line.match(/^ {0,3}(#{1,6})(?=[\p{L}\p{N}])/u);
  if (heading) {
    const after = line.slice(0, heading[0].length) + ' ' + line.slice(heading[0].length);
    issues.push({ ...whole('MDF-02', line, index, from, '井号后没有空格；请确认这里是标题还是普通标签。', 'confirm'), choices: [choice('heading-space', '按标题补一个空格', line, after, from)] });
  }
  const level = line.match(/^ {0,3}(#{1,6})\s+\S/);
  if (level && previousHeading && level[1].length > previousHeading + 1) issues.push({ ...whole('MDF-02', line, index, from, '标题从{before}级跳到{after}级；这是合法写法，可按需要调整目录层级。', 'style'), reasonParams: { before: previousHeading, after: level[1].length } });
  const list = line.match(/^ {0,3}(?:[-+*]|\d+[.)])(?=[\p{L}\p{N}])/u);
  if (list) {
    const after = line.slice(0, list[0].length) + ' ' + line.slice(list[0].length);
    issues.push({ ...whole('MDF-03', line, index, from, '列表标记后没有空格；请确认这里是列表还是普通编号。', 'confirm'), choices: [choice('list-space', '按列表补一个空格', line, after, from)] });
  }
  const quoteDepth = (value: string) => value.match(/^ {0,3}((?:>\s*)+)/)?.[1].replace(/\s/g, '').length ?? 0;
  const beforeDepth = quoteDepth(previous), afterDepth = quoteDepth(line);
  if (beforeDepth && afterDepth > beforeDepth + 1) issues.push({ ...whole('MDF-04', line, index, from, '显式引用从{before}层跳到{after}层；这是合法嵌套，请确认实际引用范围。', 'style'), reasonParams: { before: beforeDepth, after: afterDepth } });
  if (!/[\\$<>]/.test(text)) {
    const broken = text.match(/!?\[[^\]\n]+\]\(([^\s()]+)$/);
    if (broken && /^(?:https?:\/\/|\.\.?\/|\/|#|[\p{L}\p{N}][^:]*\.)/u.test(broken[1]) && !escaped(text, broken.index!)) {
      const after = line + ')';
      issues.push({ ...whole('MDF-07', line, index, from, '行末链接或图片缺少右括号；目标文本已存在，请确认在本行末尾闭合。', 'confirm'), choices: [choice('link-close', '在本行末尾补右括号', line, after, from)] });
    }
  }
  const plain = (value: string) => Boolean(value.trim()) && !/^\s*(?:[#>*+-]|\d+[.)]\s|\[|\||---|===|\\\[|\$)/.test(value) && !/[`<>|]/.test(value);
  if (plain(previous) && plain(line) && !/ {2,}$|\\$/.test(previous)) issues.push(whole('MDF-09', line, index, from, '此处是段落内软换行；当前阅读器按空格显示。若需要另起一行，请先确认换行意图。', 'style'));
  const wide = text.match(/^ {0,3}(?:＃{1,6}|[＊＋－])(?=\s*\S)/);
  if (wide) {
    const ascii = wide[0].replaceAll('＃', '#').replaceAll('＊', '*').replaceAll('＋', '+').replaceAll('－', '-');
    const after = ascii + (/^\s/.test(line.slice(wide[0].length)) ? '' : ' ') + line.slice(wide[0].length);
    issues.push({ ...whole('MDF-10', line, index, from, '行首全角符号会按文字显示；仅在需要标题或列表时改为半角标记。', 'confirm'), choices: [choice('ascii-marker', '按Markdown标记替换此处', line, after, from)] });
  }
  if (!/[\\$<>]/.test(text)) {
    const wideLink = text.match(/!?\[[^\]]+\]（[^（）\s]+）/);
    if (wideLink && !wide) {
      const at = wideLink.index!, after = line.slice(0, at) + wideLink[0].replace('（', '(').replace('）', ')') + line.slice(at + wideLink[0].length);
      issues.push({ ...whole('MDF-10', line, index, from, '链接使用全角括号，会按文字显示；请确认这里确实是链接或图片。', 'confirm'), choices: [choice('ascii-link', '仅替换这处链接括号', line, after, from)] });
    }
  }
  if (/<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s[^>]*|\/?)>/.test(text)) issues.push(whole('MDF-13', line, index, from, '当前阅读器将原始HTML按文字显示；请保留源文并确认阅读或输出目标的支持。'));
  // Currency alone is not a formula candidate; require paired delimiters.
  if (/(?:\$[^$\n]+\$|\\\([^\n]*\\\))/.test(line) && renderDocument(line).html.includes('class="math-error"')) issues.push(whole('MDF-11', line, index, from, '当前公式渲染失败；请在公式编辑中核对表达式或不支持的命令。'));
  if (!/[\\$[\]<>_|]/.test(line)) {
    const ticks = [...text.matchAll(/`+/g)].filter(match => !escaped(line, match.index!));
    if (ticks.length) issues.push(whole('MDF-05', line, index, from, '行内反引号未配对，当前按字面文字显示；请确认代码范围或字面符号用途。'));
  }
  return issues;
}

const normalizedLabel = (value: string) => value.trim().replace(/\s+/g, ' ').toUpperCase();
/** Global dependency work is bounded by the main scan and counted by its caller. */
export function resolveMarkdownFacts(facts: readonly MarkdownFact[], source: string, complete: boolean): { issues: LocalIssue[]; parsePasses: number } {
  const issues: LocalIssue[] = [], references = new Set<string>(), footnotes = new Set<string>();
  for (const fact of facts) {
    if (fact.kind !== 'definition' && fact.kind !== 'footnote-definition') continue;
    const group = fact.kind === 'definition' ? references : footnotes;
    const label = fact.kind === 'definition' ? normalizedLabel(fact.value) : fact.value;
    if (group.has(label)) issues.push({ rule: 'MDF-08', line: fact.line, from: fact.from, to: fact.to, source: fact.source, kind: 'locate', reason: '此引用或脚注有重复定义；请核对实际采用的目标，检查不会覆盖或删除定义。' });
    group.add(label);
  }
  // A definition or heading beyond the covered prefix may resolve this use.
  if (!complete) return { issues, parsePasses: 0 };
  const needsDefinitions = facts.some(fact => fact.kind === 'reference' || fact.kind === 'footnote');
  const env: Parameters<InstanceType<typeof MarkdownIt>['parse']>[1] & { footnotes?: { refs?: Record<string, number> } } = {};
  if (needsDefinitions) {
    const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
    markdownExtensions(md, text => text); md.parse(source, env);
  }
  const needsRenderer = facts.some(fact => fact.kind === 'anchor');
  const rendered = needsRenderer ? renderDocument(source) : undefined;
  const ids = new Set([...rendered?.html.matchAll(/\bid="([^"]+)"/g) ?? []].map(match => match[1]));
  for (const fact of facts) {
    let missing = false, reason = '';
    if (fact.kind === 'reference' && !Object.hasOwn(env.references ?? {}, normalizedLabel(fact.value))) { missing = true; reason = '显式引用链接没有对应定义；请补充目标或在源码重新关联。'; }
    if (fact.kind === 'footnote' && !Object.hasOwn(env.footnotes?.refs ?? {}, ':' + fact.value)) { missing = true; reason = '脚注引用没有对应定义；请补充脚注内容，检查不会代写正文。'; }
    if (fact.kind === 'anchor') {
      // Note citations identify a versioned source, not an in-page heading.
      if (fact.value.startsWith('malo-evidence/')) {
        try { readNoteCitation('#' + fact.value); continue; }
        catch { /* Keep malformed links in the normal diagnostics. */ }
      }
      let target = fact.value; try { target = decodeURIComponent(target); } catch { /* Keep malformed target for diagnosis. */ }
      if (!ids.has(target)) { missing = true; reason = '内部链接无法匹配当前阅读器的实际目标；请核对标题或脚注目标后重新关联。'; }
    }
    if (missing) issues.push({ rule: 'MDF-08', line: fact.line, from: fact.from, to: fact.to, source: fact.source, kind: 'locate', reason });
  }
  return { issues, parsePasses: Number(needsDefinitions) + Number(needsRenderer) };
}
