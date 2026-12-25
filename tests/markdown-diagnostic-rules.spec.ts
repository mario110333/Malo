import { test, expect } from '@playwright/test';
import { checkMarkdownIncrementally, diagnoseMarkdown, validateMarkdownPatches, type MarkdownIssue, type MarkdownPatch } from '../lib/markdown-diagnostics';
import { renderDocument } from '../lib/markdown';
import { applyTextChanges } from '../lib/editor-text';

const samples: { rule: MarkdownIssue['rule']; positive: string; legitimate: string[]; kind: MarkdownIssue['kind'] }[] = [
  { rule: 'MDF-01', positive: '**中文强调 **正文', kind: 'repair', legitimate: ['**正确强调** 与 *正确斜体*', '`**代码 **`', '\\*\\*字面星号 **', '*嵌套 **强调 ** 文本*', '**尾部  **\n下一行', '$x ** y **$', '---\ntitle: **metadata **\n---'] },
  { rule: 'MDF-02', positive: '#标题', kind: 'confirm', legitimate: ['# 标题\n\n## 子标题', 'Setext标题\n===', '```\n#伪标题\n```'] },
  { rule: 'MDF-03', positive: '-列表项', kind: 'confirm', legitimate: ['1. 第一项\n1. 第二项', '- 正常列表\n  - 正常子项', '普通编号2026.10'] },
  { rule: 'MDF-04', positive: '> 引用\n>>> 更深引用', kind: 'style', legitimate: ['> 引用\n合法惰性续行\n> 仍是引用', '> 引用\n>> 嵌套引用'] },
  { rule: 'MDF-05', positive: '````js\nconst value = 1;\n```', kind: 'confirm', legitimate: ['````js\n```\n````', '~~~\ntext\n~~~', '``内含 ` 符号的代码``', '`普通代码`', '\\`字面反引号', '    ```\n    缩进代码里的字面围栏'] },
  { rule: 'MDF-06', positive: '| a | b |\n| --- | --- | --- |', kind: 'locate', legitimate: ['| a | b |\n| --- | --- |\n| 少一格 |', '| a | b |\n| --- | --- |\n| x\\|y | z |', '| a | b |\n| --- | --- |\n| `x|y` | z |'] },
  { rule: 'MDF-07', positive: '[示例](https://example.test/page', kind: 'confirm', legitimate: ['[示例](https://example.test/page)', '![图片](unknown.png)', '`[代码](https://example.test/page`', '[示例](https://example.test/with_(parentheses))'] },
  { rule: 'MDF-08', positive: '[引用][missing]\n\n脚注[^lost]\n\n[旧标题](#removed)', kind: 'locate', legitimate: ['# Same\n\n# Same\n\n[重复标题](#same-2)\n\n脚注[^x]\n\n[脚注目标](#fn1)\n\n[^x]: 正文\n\n[引用][B]\n\n[B]: https://example.test', '[定义][ref]\n\n> [ref]: https://example.test', '$[^literal]$ 与 `[字面][missing]`', '![外部图片](https://example.test/missing.png)'] },
  { rule: 'MDF-09', positive: '第一行文字\n第二行文字', kind: 'style', legitimate: ['第一行文字  \n第二行文字', '第一行文字\\\n第二行文字', '第一段文字\n\n第二段文字', '- 列表\n- 列表'] },
  { rule: 'MDF-10', positive: '＃标题', kind: 'confirm', legitimate: ['普通中文（括号）和＃标签', '`＃字面代码`', 'C:\\work\\literal', '$x * y$'] },
  { rule: 'MDF-11', positive: '$\\notSupportedMaloMacro$', kind: 'locate', legitimate: ['$x^2 + 1$', '$$\nx^2\n$$', '价格 $5 与货币单位', '`$\\notSupportedMaloMacro$`', '```latex\n$\\notSupportedMaloMacro$\n```'] },
  { rule: 'MDF-12', positive: '---\ntitle: 未闭合', kind: 'locate', legitimate: ['---\ntitle: 正常元数据\n---\n\n正文', '正常Setext标题\n---\n\n正文', '前言\n\n---\n\n正文'] },
  { rule: 'MDF-13', positive: '<b>原始HTML</b>', kind: 'locate', legitimate: ['`<b>字面代码</b>`', '<https://example.test/path>', '<person@example.test>', '- [x] 支持的任务\n\n正文[^x]\n\n[^x]: 支持的脚注\n\n$x^2$'] },
  { rule: 'MDF-14', positive: '原文\u0000尾文', kind: 'locate', legitimate: ['👨‍👩‍👧‍👦 👩🏽‍💻 e\u0301 فارسی\u200c עברית\u200f', '\ufeff# 标题\r\n正常正文\r\n', '正文\t正文'] },
];

function allPatches(issue: MarkdownIssue) {
  return [...(issue.patch ? [issue.patch] : []), ...(issue.choices?.map(choice => choice.patch) ?? [])];
}
function verifyPatch(source: string, patch: MarkdownPatch) {
  const normalized = source.replace(/\r\n|\r/g, '\n');
  expect(validateMarkdownPatches(source, [patch])).toBe(true);
  expect(patch.to).toBeGreaterThan(patch.from);
  expect(normalized.slice(patch.from, patch.to)).toBe(patch.before);
  const result = applyTextChanges(normalized, [patch]);
  expect(result.slice(0, patch.from)).toBe(normalized.slice(0, patch.from));
  expect(result.slice(patch.from + patch.text.length)).toBe(normalized.slice(patch.to));
}

for (const sample of samples) test(`${sample.rule} has a real diagnostic, legitimate counterexamples and valid original ranges`, async () => {
  const diagnosis = await diagnoseMarkdown(sample.positive, undefined, { includeStyle: true });
  const actual = diagnosis.issues.filter(issue => issue.rule === sample.rule);
  expect(actual.some(issue => issue.kind === sample.kind), sample.positive).toBe(true);
  expect(diagnosis.partial).toBe(false);
  for (const issue of actual) {
    expect(issue.from).toBeGreaterThanOrEqual(0);
    expect(issue.to).toBeGreaterThan(issue.from);
    expect(issue.to).toBeLessThanOrEqual(sample.positive.length);
    if (issue.kind === 'confirm') { expect(issue.patch).toBeUndefined(); expect(issue.choices!.length).toBeGreaterThan(0); }
    if (issue.kind === 'style' || issue.kind === 'locate') expect(issue.patch).toBeUndefined();
    allPatches(issue).forEach(patch => verifyPatch(sample.positive, patch));
  }
  for (const legitimate of sample.legitimate) expect((await diagnoseMarkdown(legitimate, undefined, { includeStyle: true })).issues.filter(issue => issue.rule === sample.rule), legitimate).toEqual([]);
});

test('intent choices are never automatic patches and produce the stated actual parser behavior', async () => {
  const inputs = ['#标题', '-列表项', '[示例](https://example.test/page', '＃标题', '[示例]（https://example.test/page）', '````js\nconst value = 1;\n```'];
  const tags = ['<h1 ', '<ul', '<a href=', '<h1 ', '<a href=', '<pre'];
  for (let i = 0; i < inputs.length; i++) {
    const source = inputs[i], issue = (await diagnoseMarkdown(source)).issues.find(issue => issue.kind === 'confirm')!;
    expect(issue.patch).toBeUndefined();
    const selected = issue.choices![0]; verifyPatch(source, selected.patch);
    const fixed = applyTextChanges(source, [selected.patch]);
    expect(renderDocument(fixed).html).toContain(tags[i]);
    expect((await diagnoseMarkdown(fixed)).issues.filter(next => next.rule === issue.rule)).toEqual([]);
  }
});

test('styles require explicit opt-in and never join errors or automatic repair', async () => {
  const source = '# 章\n\n### 合法跳级\n\n第一行文字\n第二行文字\n\n> 引用\n>>> 合法深引用';
  const initial = await checkMarkdownIncrementally(source);
  expect(initial.result.issues).toEqual([]);
  const enabled = await checkMarkdownIncrementally(source, initial.cache, undefined, { includeStyle: true });
  expect(enabled.result.issues.map(issue => issue.rule)).toEqual(['MDF-02', 'MDF-09', 'MDF-04']);
  expect(enabled.result.issues.every(issue => issue.kind === 'style' && !issue.patch && !issue.choices)).toBe(true);
  const disabled = await checkMarkdownIncrementally(source, enabled.cache);
  expect(disabled.result.issues).toEqual([]);
});

test('dependency diagnostics use real heading and footnote ids, preserve duplicates and disclose work', async () => {
  let source = '名字\n===\n\n# 名字\n\n[标题](#名字-2)\n\n正文[^x]\n\n[脚注](#fn1)\n\n[^x]: 注释\n\n[引用][ref]\n\n[ref]: https://first.test\n[ref]: https://second.test';
  let scan = await checkMarkdownIncrementally(source);
  expect(scan.result.issues.filter(issue => issue.rule === 'MDF-08')).toHaveLength(1);
  expect(scan.result.issues.find(issue => issue.rule === 'MDF-08')!.reason).toContain('重复定义');
  expect(scan.result.dependencyLines).toBeGreaterThan(source.split('\n').length);
  expect(scan.result.processedLines).toBe(source.split('\n').length + scan.result.dependencyLines!);
  const variants = [source.replace('# 名字', '# 新名'), source.replace('[^x]: 注释', '[^different]: 注释'), source.replace('[ref]: https://first.test\n[ref]: https://second.test', ''), '新增普通正文\n\n' + source];
  for (source of variants) {
    scan = await checkMarkdownIncrementally(source, scan.cache);
    expect(scan.result.issues).toEqual((await diagnoseMarkdown(source)).issues);
    expect(scan.result.processedLines).toBeGreaterThanOrEqual(scan.result.dependencyLines!);
  }
  const malformedDefinition = '[引用][ref]\n\n[ref]: https://example.test "未结束标题';
  expect((await diagnoseMarkdown(malformedDefinition)).issues.some(issue => issue.rule === 'MDF-08' && issue.reason.includes('没有对应定义'))).toBe(true);
});

test('incremental local rules and choice ranges match fresh scans after context and offset changes', async () => {
  let source = '# 文档\n\n' + '普通段落\n\n'.repeat(850) + '#标题\n-列表\n\n**尾部强调 **\n\n| a | b |\n| --- | --- |\n| x | y | z |';
  let scan = await checkMarkdownIncrementally(source);
  source = source.replace('普通段落', '**新增强调 **');
  scan = await checkMarkdownIncrementally(source, scan.cache);
  expect(scan.result.processedLines).toBeLessThan(8);
  const variants = [source, source.replace('**新增强调 **', '```\n**新增强调 **'), source.replace('**新增强调 **', '$$\n**新增强调 **'), source.replace('| a | b |', '| a | b | c |'), source.replace('普通段落\n\n', ''), source + '\n\n[引用][missing]', source + '\n\n[标题](#文档)'];
  for (source of variants) {
    scan = await checkMarkdownIncrementally(source, scan.cache);
    const fresh = await diagnoseMarkdown(source);
    expect(scan.result.issues).toEqual(fresh.issues);
    expect(scan.result.partial).toBe(fresh.partial);
    scan.result.issues.forEach(issue => allPatches(issue).forEach(patch => verifyPatch(source, patch)));
  }
});

test('bounded checks never guess unresolved targets outside coverage and remain cancellable', async () => {
  const source = '[引用][tail]\n\n[脚注](#fn1)\n\n脚注[^last]\n\n' + '普通段落\n\n'.repeat(1600) + '[tail]: https://example.test\n\n[^last]: 文末注释';
  const result = await diagnoseMarkdown(source);
  expect(result.partial).toBe(true);
  expect(result.issues.filter(issue => issue.rule === 'MDF-08')).toEqual([]);
  expect(result.coverage).toHaveLength(14);
  expect(result.coverage!.every(rule => rule.detected && rule.uncovered)).toBe(true);
  const controller = new AbortController(), pending = diagnoseMarkdown(source, controller.signal);
  controller.abort(); await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  const capped = await diagnoseMarkdown('**范围问题 **\n'.repeat(101));
  expect(capped.partial).toBe(true); expect(capped.checkedLines).toBe(100); expect(capped.issues).toHaveLength(100);
});

test('encoding anomalies remain locate-only inside literal contexts without stripping emoji or joining characters', async () => {
  const inputs = ['---\ntitle: a\u0000b\n---', '```\na\u200bb\n```', '$$\na\u007fb\n$$', '正文\n\ufeff第二行', '缺失\ufffd字'];
  for (const source of inputs) {
    const issues = (await diagnoseMarkdown(source)).issues.filter(issue => issue.rule === 'MDF-14');
    expect(issues).toHaveLength(1); expect(issues[0].kind).toBe('locate');
    expect(issues[0].patch).toBeUndefined(); expect(issues[0].choices).toBeUndefined();
    expect(issues[0].to - issues[0].from).toBe(1);
  }
  const emoji = '👨‍👩‍👧‍👦 👩🏽‍💻 e\u0301 فارسی\u200c עברית\u200f';
  expect((await diagnoseMarkdown(emoji)).issues).toEqual([]);
});
