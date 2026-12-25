import type { AiSelectionTarget } from './ai-selection';
import {
  captureTableInput,
  checkStructuredLength,
  containingCell,
  type StructuredInput,
} from './ai-table-scope';
import { readingSelectionMarkdown } from './ai-reading-markdown';

export function codeInput(
  source: string,
  language: string,
  firstLine = 1,
): StructuredInput {
  checkStructuredLength(source);
  const fence = '`'.repeat(
    Math.max(3, ...Array.from(source.matchAll(/`+/g), (m) => m[0].length + 1)),
  );
  const info = language.match(/^[\w.+#-]+/)?.[0] ?? '';
  const lastLine =
    firstLine + (source.replace(/\n$/, '').match(/\n/g)?.length ?? 0);
  return {
    text: checkStructuredLength(
      fence +
        info +
        '\n' +
        source +
        (source.endsWith('\n') ? '' : '\n') +
        fence,
    ),
    structure: {
      kind: info.toLowerCase() === 'mermaid' ? 'mermaid' : 'code',
      language: info,
      firstLine,
      lastLine,
    },
  };
}
function codeLanguage(code: Element) {
  return code.closest('.mermaid-block')
    ? 'mermaid'
    : (Array.from(code.classList)
        .find((name) => name.startsWith('language-'))
        ?.slice(9) ?? '');
}
export function objectInput(element: Element): StructuredInput | null {
  if (element instanceof HTMLTableElement)
    return captureTableInput(element, { kind: 'whole' });
  const formula = element.matches('.katex,.katex-display,.math-error');
  if (formula) {
    const tex =
      element.querySelector('annotation[encoding="application/x-tex"]')
        ?.textContent ??
      (element.matches('.math-error') ? element.textContent : null);
    return tex
      ? { text: checkStructuredLength(tex), structure: { kind: 'formula' } }
      : null;
  }
  const code = element.matches('code')
    ? element
    : element.querySelector(
        element.matches('.mermaid-block')
          ? '.mermaid-source pre code'
          : 'pre > code, :scope > code',
      );
  if (!code) return null;
  return codeInput(code.textContent ?? '', codeLanguage(code));
}
export function rangeInput(
  range: Range | null | undefined,
  plain: string,
): { text: string; structure?: StructuredInput['structure'] } {
  if (!range || range.collapsed) return { text: plain };
  const startCell = containingCell(range.startContainer),
    endCell = containingCell(range.endContainer);
  if (
    startCell &&
    endCell &&
    startCell.closest('table') === endCell.closest('table')
  ) {
    const input = captureTableInput(startCell.closest('table')!, {
      kind: 'range',
      range,
      cellText: readingSelectionMarkdown(range, plain),
    });
    if (input) return input;
  }
  const container = range.commonAncestorContainer;
  const el = container instanceof Element ? container : container.parentElement;
  const code = el?.closest('pre>code');
  if (code) {
    const before = range.cloneRange();
    before.selectNodeContents(code);
    before.setEnd(range.startContainer, range.startOffset);
    return codeInput(
      range.toString(),
      codeLanguage(code),
      1 + (before.toString().match(/\n/g)?.length ?? 0),
    );
  }
  const formula = el?.closest('.katex,.math-error');
  if (formula) {
    const input = objectInput(formula);
    if (input) return input;
  }
  const text = checkStructuredLength(readingSelectionMarkdown(range, plain));
  // A selection that includes prose around an inline formula keeps both.
  if (range.cloneContents().querySelector('.katex,.math-error,.mermaid-block'))
    return { text, structure: { kind: 'mixed' } };
  const start =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const end =
    range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;
  if (
    start?.closest('p,li,blockquote,pre,td,th,h1,h2,h3,h4,h5,h6') !==
    end?.closest('p,li,blockquote,pre,td,th,h1,h2,h3,h4,h5,h6')
  )
    return { text, structure: { kind: 'mixed' } };
  return { text };
}
export function readOnlyObjectTarget(
  input: StructuredInput,
  documentId: string,
  source?: Element | null,
): AiSelectionTarget {
  const scope =
    source?.closest<HTMLElement>(
      '.compare-pane,.structured-workspace,.document-panels',
    ) ?? undefined;
  const origin =
    scope?.dataset.side === 'left'
      ? '正文阅读 · 左侧'
      : scope?.dataset.side === 'right'
        ? '正文阅读 · 右侧'
        : '正文阅读';
  return {
    ...input,
    documentId,
    origin,
    scope,
    reason: () =>
      '跨块或复杂对象仅支持阅读辅助；请选择单段文字后生成修改建议。',
  };
}
