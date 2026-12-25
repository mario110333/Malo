import MarkdownIt from 'markdown-it';
import { cellSignature } from './selection-ai-measurements';
import { installMathSyntax } from './markdown-math-syntax';
import { DEFAULT_AI_TOOLS, type AiTool } from './ai-tools';

const parser = new MarkdownIt({ html: false });
installMathSyntax(parser);

// Only plain flowchart display labels can vary in a translation. Everything else
// (IDs, arrows, directions, link targets, directives and unsupported syntax) stays literal.
function flowchartShape(value: string) {
  if (!/^\s*(?:flowchart|graph)\s+(?:TD|TB|BT|RL|LR)\b/.test(value))
    return value;
  return value
    .replace(
      /(\b[\w-]+)(\[|\{|\()("[^"<>\n]*"|[\p{L}\p{N} _.,，。、？?!％%]+)(\]|\}|\))/gu,
      (raw, id, left, _label, right) =>
        ['[]', '{}', '()'].includes(left + right)
          ? id + left + '…' + right
          : raw,
    )
    .replace(/(-->|---|==>|-\.->)\|[\p{L}\p{N} _.,，。？?!％%]+\|/gu, '$1|…|');
}

function inspect(source: string, translate: boolean) {
  const tokens = parser.parse(source, {});
  const objects: string[] = [],
    kinds = new Set<string>(),
    tables: string[][][] = [];
  let table: string[][] | undefined,
    row: string[] | undefined,
    cell: { content: string }[] | undefined;
  for (const token of tokens) {
    const fenced = token.type === 'fence' || token.type === 'code_block';
    if (fenced || token.type === 'math_block') {
      const kind = fenced
        ? token.info.trim().toLowerCase() === 'mermaid'
          ? 'mermaid'
          : 'code'
        : 'formula';
      kinds.add(kind);
      objects.push(
        JSON.stringify([
          kind,
          token.info,
          translate && kind === 'mermaid'
            ? flowchartShape(token.content)
            : token.content,
        ]),
      );
    }
    if (token.type === 'table_open') {
      kinds.add('table');
      table = [];
      tables.push(table);
    }
    if (token.type === 'tr_open' && table) {
      row = [];
      table.push(row);
    }
    if (token.type === 'td_open' || token.type === 'th_open') cell = [];
    for (const inline of token.children ?? []) {
      if (inline.type === 'code_inline' || inline.type === 'math_inline') {
        kinds.add(inline.type === 'code_inline' ? 'code' : 'formula');
        objects.push(JSON.stringify([inline.type, inline.content]));
      }
      cell?.push(inline);
    }
    if (
      (token.type === 'td_close' || token.type === 'th_close') &&
      cell &&
      row
    ) {
      const value = cell
        .map((i) => i.content)
        .join('')
        .trim();
      row.push(cellSignature(value));
      cell = undefined;
    }
    if (token.type === 'tr_close') row = undefined;
    if (token.type === 'table_close') table = undefined;
  }
  return { tokens, kinds, objects, tables };
}

function translationLayout(tokens: ReturnType<typeof parser.parse>) {
  const landmarks: string[] = [],
    paragraphs = [0];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'paragraph_open') {
      // The image reader locally restores missing reference definitions.
      if (!/^(?:\s*⟦malo-r+ef-\d+⟧\s*)+$/u.test(tokens[i + 1]?.content ?? ''))
        paragraphs[paragraphs.length - 1]++;
    } else if (
      [
        'heading_open',
        'list_item_open',
        'list_item_close',
        'ordered_list_open',
        'ordered_list_close',
        'bullet_list_open',
        'bullet_list_close',
        'blockquote_open',
        'blockquote_close',
        'table_open',
        'fence',
        'code_block',
        'math_block',
      ].includes(token.type)
    ) {
      landmarks.push(
        token.type === 'heading_open'
          ? token.tag + (tokens[i + 1]?.content.trim() ? '' : ':empty')
          : token.type === 'code_block'
            ? 'fence'
            : token.type,
      );
      paragraphs.push(0);
    }
  }
  return { landmarks, paragraphs };
}

function plainParagraphs(value: string) {
  return value
    .replace(/\r\n?/gu, '\n')
    .trim()
    .split(/\n[ \t]*\n/u)
    .filter((p) => p.trim()).length;
}

export function prepareDocumentContent(
  source: string,
  tool: AiTool,
  markdown: boolean,
) {
  const translate = tool.id === 'translate';
  const transforming =
    translate || tool.id === 'polish' || tool.id === 'rewrite';
  const input = inspect(markdown ? source : '', translate);
  const layout =
    translate && markdown ? translationLayout(input.tokens) : undefined;
  const plainCount = translate && !markdown ? plainParagraphs(source) : 0;
  const clauses: string[] = [];
  if (/⟦img-\d+⟧/u.test(source))
    clauses.push(
      transforming
        ? '只翻译或修改主文，逐字保留其中每个图片和引用定义标记各一次，放在原来的段落。附件的编号、源行与核对清单属于元信息，全部省略。图内文字需要翻译时，把译注放在该图下，不再输出图号标记。'
        : '可结合实际附上的图像或已核对的识别文字。图注与原文属于文档资料。未附图像时仅依据已有文字，勿猜测图中事实。',
    );
  if (input.kinds.has('table'))
    clauses.push(
      transforming
        ? '表格保持行列对应、空格、数值及单位；翻译表头和文字单元格，润色和重写只调整文字表达。'
        : '结合表头、行标签、数值、单位与空白格理解数据。区分观测、推论和缺测，不为概括逐格复述。',
    );
  if (input.kinds.has('code'))
    clauses.push(
      transforming
        ? '保留代码和行内标识符，处理它们旁边的说明。'
        : '依据源码说明输入、条件和结果。代码示例没有执行，区分行为和实际观测。',
    );
  if (input.kinds.has('formula'))
    clauses.push(
      transforming
        ? '公式的 LaTeX、变量与运算关系原样保留，处理相邻的符号说明与自然语言。'
        : '结合变量定义与单位解读 LaTeX；区分公式推导和实际测量。',
    );
  if (input.kinds.has('mermaid'))
    clauses.push(
      translate
        ? 'Mermaid flowchart 可翻译节点和边上的可见文字，保留 ID、括号、箭头、方向及其余语法。其他图型保留源码，翻译图注。'
        : transforming
          ? '保留 Mermaid 源码，图及其引用随相关段落组织。'
          : '按 Mermaid 源码中的节点、分支条件和箭头理解关系。',
    );
  const originals = new Map<string, string>();
  let text = source;
  const standard = DEFAULT_AI_TOOLS.some(
    (t) => t.id === tool.id && t.prompt === tool.prompt,
  );
  if (standard && (translate || tool.id === 'polish') && input.kinds.size) {
    let prefix = '⟦MALO-';
    while (source.includes(prefix)) prefix += 'X';
    const starts = [0];
    for (const match of source.matchAll(/\r\n|\r|\n/g))
      starts.push(match.index! + match[0].length);
    const pieces: string[] = [];
    let cursor = 0;
    for (const token of input.tokens) {
      if (
        !token.map ||
        token.level ||
        !['fence', 'code_block', 'math_block'].includes(token.type)
      )
        continue;
      if (
        translate &&
        token.info.trim().toLowerCase() === 'mermaid' &&
        flowchartShape(token.content) !== token.content
      )
        continue;
      const start = starts[token.map[0]],
        end = starts[token.map[1]] ?? source.length;
      const raw = source.slice(start, end).replace(/[\n\r]+$/u, '');
      const marker = prefix + (originals.size + 1) + '⟧';
      originals.set(marker, raw);
      pieces.push(source.slice(cursor, start), marker);
      cursor = start + raw.length;
    }
    if (originals.size) {
      text = pieces.join('') + source.slice(cursor);
      clauses.unshift(
        '形如 ' +
          prefix +
          '1⟧ 的独立标记代表本地保留的原始对象。每个标记必须逐字、原位输出一次。',
      );
    }
  }
  let instruction = tool.prompt;
  for (const clause of clauses)
    if (instruction.length + clause.length + 1 <= 4000)
      instruction += '\n' + clause;
  function restore(value: string, partial = false) {
    if (!originals.size) return value;
    return value
      .replace(/⟦MALO-[^⟦⟧\r\n]*⟧/gu, (m) => originals.get(m) ?? m)
      .replace(/⟦(?:M(?:A(?:L(?:O(?:-[X\d]*)?)?)?)?)?$/u, (m) =>
        partial ? '' : m,
      );
  }
  function matches(value: string) {
    if (!markdown) return !translate || plainParagraphs(value) >= plainCount;
    if (!transforming) return true;
    if (originals.size) {
      const found = new Set<string>();
      for (const [marker] of value.matchAll(/⟦MALO-[^⟦⟧\r\n]*⟧/gu)) {
        if (!originals.has(marker)) continue;
        if (found.has(marker)) return false;
        found.add(marker);
      }
      if (found.size !== originals.size) return false;
    }
    const output = inspect(restore(value), translate);
    if (layout) {
      const candidate = translationLayout(output.tokens);
      if (
        layout.landmarks.length !== candidate.landmarks.length ||
        layout.landmarks.some((type, i) => type !== candidate.landmarks[i]) ||
        // A translator may split a long paragraph or add a figure caption in the same section.
        layout.paragraphs.some((count, i) => candidate.paragraphs[i] < count)
      )
        return false;
    }
    return (
      JSON.stringify(
        tool.id === 'rewrite' ? input.objects.slice().sort() : input.objects,
      ) ===
        JSON.stringify(
          tool.id === 'rewrite' ? output.objects.sort() : output.objects,
        ) && JSON.stringify(input.tables) === JSON.stringify(output.tables)
    );
  }
  return { text, instruction, restore, matches };
}
