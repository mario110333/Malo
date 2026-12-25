import { test, expect } from '@playwright/test';
import { DEFAULT_AI_TOOLS, type BuiltinAiAction } from '../lib/ai-tools';
import { prepareDocumentContent } from '../lib/ai-document-content';
import { canAdoptBlock, composeReviewDraft, reviewBlocks, reviewSites } from '../lib/ai-review-blocks';

const md = [
  '水深见下表，使用 `depth` 及 $v=d/t$。',
  '| 位置 | 早 | 晚 |\n|---|---|---|\n| 北岸 | 12 cm |  |\n| 南岸 | 8 cm | 0 cm |',
  '```python\nif depth >= 8:\n    flag()\n```',
  '$$\nv=d/t\n$$',
  '```mermaid\nflowchart LR\n    A[读取] -->|有效| B[登记]\n```',
  '```mermaid\nsequenceDiagram\n    A->>B: 读取\n```',
].join('\n\n');

const plan = (id: BuiltinAiAction) =>
  prepareDocumentContent(
    md,
    DEFAULT_AI_TOOLS.find((tool) => tool.id === id)!,
    true,
  );

test('explanation and summary read real structure while translation preserves protected objects', () => {
  for (const id of ['explain', 'summarize'] as const) {
    const input = plan(id);
    expect(input.text).toBe(md);
    for (const token of ['单位', '源码', 'LaTeX', '分支'])
      expect(input.instruction).toContain(token);
  }
  const translation = plan('translate');
  expect(translation.text).not.toContain('if depth');
  expect(translation.text).not.toContain('sequenceDiagram');
  expect(translation.text).toContain('A[读取]');
  const answer = translation.text
    .replace('A[读取]', 'A[Read]')
    .replace('|有效|', '|Valid|')
    .replace('B[登记]', 'B[Record]');
  expect(translation.matches(answer)).toBe(true);
  expect(translation.restore(answer)).toContain('    flag()');
  expect(translation.restore(answer)).toContain('sequenceDiagram');
  expect(translation.restore('word ⟦MALO-', true)).toBe('word ');
  for (const broken of [
    answer.replace('12 cm', '21 cm'),
    answer.replace('0 cm', ''),
    answer.replace('8 cm', '8 m'),
    answer.replace('A[Read]', 'D[Read]'),
    answer.replace('$v=d/t$', '$v=d+t$'),
    answer.replace('⟦MALO-1⟧', ''),
  ])
    expect(translation.matches(broken)).toBe(false);
});
test('polishing preserves flowcharts and rewriting cannot alter the code threshold', () => {
  const polished = plan('polish'),
    rewrite = plan('rewrite');
  expect(polished.text).not.toContain('flowchart');
  expect(polished.restore(polished.text)).toBe(md);
  expect(rewrite.text).toBe(md);
  expect(rewrite.matches(md.replace('>= 8', '> 8'))).toBe(false);
  expect(rewrite.matches(md.replace('水深见下表', '先查水深'))).toBe(true);
});

test('accept a local edit only when both paragraphs have a unique counterpart', () => {
  const north = '北站每日 09:00 检查消防水泵，并记录压力。';
  const south = '南站每日 17:00 检查排水泵，并记录流量。';
  const blocks = (a: string, b: string) => reviewBlocks(a + '\n\n' + b);
  const before = blocks(north, south),
    revised = (s: string) => s.replace('检查', '核查');
  for (const i of [0, 1]) {
    expect(
      canAdoptBlock(before, blocks(revised(south), revised(north)), i),
    ).toBe(false);
    expect(
      canAdoptBlock(before, blocks(revised(north), revised(south)), i),
    ).toBe(true);
    expect(
      canAdoptBlock(
        blocks(north, north),
        blocks(revised(north), revised(north)),
        i,
      ),
    ).toBe(false);
  }
});

test('table measurements retain their meaning in Chinese and English', () => {
  const table = (v: string) =>
    '| 项目 | 值 |\n| --- | --- |\n| 项目 A | ' + v + ' |';
  const tool = DEFAULT_AI_TOOLS.find((item) => item.id === 'translate')!;
  for (const [original, equivalent, wrong] of [
    ['5 万元', 'CNY 50,000', '5 元'],
    ['12 千克', '12 kilograms', '12 毫克'],
    ['1.25 美元', 'USD 1.25', '1.25 元'],
    ['250 毫升', '250 mL', '250 L'],
    ['20 ℃', '20 °C', '20 °F'],
    ['8 cm', '8 厘米', '8 m'],
    ['80％', '80%', '80‰'],
    ['用量 12 千克', 'Use 12 kg', '用量 12 毫克'],
    ['5 万元', '5 萬元', '5 万美元'],
    ['12 千瓦时', '12 kWh', '12 千瓦'],
    ['3 mg/L', '3 毫克/升', '3 mg/mL'],
    ['12 光年', '12 光年', '12 纳米'],
    ['12 mW', '12 mW', '12 MW'],
    ['-USD 15', '-15 美元', '15 美元'],
    ['(5 万元)', 'CNY -50,000', '5 万元'],
  ]) {
    const plan = prepareDocumentContent(table(original), tool, true);
    expect(plan.matches(table(equivalent)), original + ' → ' + equivalent).toBe(
      true,
    );
    expect(plan.matches(table(wrong)), original + ' → ' + wrong).toBe(false);
  }
});

test('translation protects headings, paragraphs and list items while allowing equivalent Markdown and wrapping', () => {
  const translate = DEFAULT_AI_TOOLS.find((tool) => tool.id === 'translate')!;
  const src = '# 步骤\n\n阅读档案。\n\n签字入库。\n\n- 记录\n- 核验';
  const normal =
    'Steps\n=====\n\nRead the\nfile.\n\nSign and archive it.\n\n* Record\n* Verify';
  const plan = prepareDocumentContent(src, translate, true);
  expect(plan.matches(normal)).toBe(true);
  for (const missing of [
    normal.replace('Steps\n=====\n\n', ''),
    normal.replace('Steps\n=====', '#'),
    normal.replace('Sign and archive it.\n\n', ''),
    normal.replace('\n* Verify', ''),
    'Read the file.',
  ]) {
    expect(plan.matches(missing)).toBe(false);
  }
  const plain = prepareDocumentContent(
    '第一步。\r\n\r\n第二步。',
    translate,
    false,
  );
  expect(plain.matches('First\nstep.\n\nSecond step.')).toBe(true);
  expect(plain.matches('First step.')).toBe(false);
  expect(
    prepareDocumentContent('一处软\r\n换行。', translate, false).matches(
      'One wrapped paragraph.',
    ),
  ).toBe(true);
  const figure = prepareDocumentContent(
    '# 图\n\n⟦img-1⟧\n\n结论。\n\n⟦malo-ref-1⟧',
    translate,
    true,
  );
  expect(
    figure.matches('# Chart\n\n⟦img-1⟧\n\nLabel translation.\n\nConclusion.'),
  ).toBe(true);
});

test('review aligns both sides of edits, moves and inserted or removed structures',()=>{
  const a='北站每天记录水温、盐度与天气，并登记日志。', b='南岸每周检查风向、流速与云量，并复核时间。';
  const blocks=(...values:string[])=>reviewBlocks(values.join('\r\n\r\n'));
  const moved=reviewSites(blocks(a,b),blocks(b.replace('每周','每月'),a.replace('每天','每日')));
  expect(moved.sites.map(s=>[s.left,s.right,s.kind])).toEqual([[0,1,'move'],[1,0,'move']]);
  const structural=reviewSites(blocks('# 开始',a,'# 结束','旧清单'),blocks('# 开始','增补说明',a,'# 结束'));
  expect(structural.sites.map(s=>s.kind).sort()).toEqual(['addition','removal']);
  expect([...structural.leftGaps.values()].flat()).toHaveLength(1);
  expect([...structural.rightGaps.values()].flat()).toHaveLength(1);
  const old=blocks('先确认**北岸**。\r\n再确认南岸。'),next=blocks('先确认**东岸**。\r\n再确认西岸。');
  const ranges=reviewSites(old,next).sites;
  expect(ranges.map(s=>[old[0].text.slice(...s.before),next[0].text.slice(...s.after),s.kind])).toEqual([['北','东','text'],['南','西','text']]);
});

test('a moved table remains one decision and excluded content and reference links retain their source', () => {
  const table = '| Station | Note |\r\n| --- | --- |\r\n| North | Clear |';
  const changed = table.replace('Clear', 'Open');
  const source = ['# Field report', table, 'Morning inspection.', 'Evening inspection.', 'Staff recorded the weather.', '[log]: saved/report.md'].join('\r\n\r\n') + '\r\n';
  const result = ['# Field report', 'Morning inspection.', 'Evening inspection.', changed, 'Staff recorded the temperature.', '[log]: saved/report.md'].join('\r\n\r\n') + '\r\n';
  const before = reviewBlocks(source), after = reviewBlocks(result), plan = reviewSites(before, after);
  const move = plan.sites.find(site => site.kind === 'move');
  expect(move).toBeTruthy();
  expect(before[move!.left!].text).toBe(table);
  expect(after[move!.right!].text).toBe(changed);
  const other = new Set(plan.sites.filter(site => site !== move).map(site => site.id));
  expect(composeReviewDraft(source,result,before,after,plan,other)).toBe(source.replace('weather.', 'temperature.'));
  expect(composeReviewDraft(source,result,before,after,plan,new Set([move!.id]))).toBe(result.replace('temperature.', 'weather.'));
});

test('accepting the only visible change preserves the untouched line endings and whitespace', () => {
  const source = '# Notes\r\n\r\n\r\nMorning report.\r\n', result = '# Notes\n\nEvening report.';
  const before=reviewBlocks(source), after=reviewBlocks(result), plan=reviewSites(before,after);
  expect(composeReviewDraft(source,result,before,after,plan,new Set(plan.sites.map(site=>site.id)))).toBe(source.replace('Morning', 'Evening'));
});

test('adjacent duplicate paragraphs keep the unchanged occurrence when another line is inserted', () => {
  const row='核对日期，随后复查。', changed='核对水位，随后复查。';
  const source=[row,row].join('\n\n'), result=[changed,row,'交接记录。'].join('\n\n');
  const before=reviewBlocks(source), after=reviewBlocks(result), plan=reviewSites(before,after);
  expect(plan.sites.map(s=>s.kind).sort()).toEqual(['addition','text']);
  const edit=plan.sites.find(s=>s.kind==='text')!;
  expect(edit.left).toBe(0);
  expect(composeReviewDraft(source,result,before,after,plan,new Set([edit.id]))).toBe(changed+'\n\n'+row);
});
