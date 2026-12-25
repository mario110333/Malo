type ClipboardContent = { plain: string; html?: string; markdown?: string };
const tags = new Set(
  'TABLE THEAD TBODY TFOOT TR TH TD PRE CODE B STRONG EM I P DIV SPAN BR OL UL LI BLOCKQUOTE H1 H2 H3 H4 H5 H6'.split(
    ' ',
  ),
);
const scripts =
  'script,style,template,button,input,textarea,select,iframe,object,embed,svg,[hidden],[data-reader-tool]';
const asElement = (node: Node) =>
  node.nodeType === 1 ? (node as Element) : node.parentElement;
const escapeText = (s: string) => s.replace(/([\\*_\x60[\]<>~])/gu, '\\$1');
function codeFence(text: string, minimum: number) {
  let width = minimum;
  for (const run of text.matchAll(/\x60+/gu))
    width = Math.max(width, run[0].length + 1);
  return '\x60'.repeat(width);
}

// Build a fresh, inert fragment. Only structure and visible text cross from
// external HTML into the editor; no source attributes or resources are imported.
function clean(node: Node): Node {
  if (node.nodeType === Node.TEXT_NODE)
    return document.createTextNode(node.textContent ?? '');
  const fragment = document.createDocumentFragment();
  if (!(node instanceof Element)) {
    for (const child of node.childNodes) fragment.append(clean(child));
    return fragment;
  }
  if (node.matches(scripts)) return fragment;
  const formula = node.hasAttribute('data-latex')
    ? node.getAttribute('data-latex')
    : node.matches('.katex-display,.katex,math,.math-error')
      ? (node.querySelector('annotation[encoding="application/x-tex"]')
          ?.textContent ??
        (node.matches('.math-error') ? node.textContent : null))
      : null;
  if (formula) {
    const el = document.createElement(
      node.matches('.katex-display,[display="block"]') ? 'div' : 'span',
    );
    el.dataset.maloTex = el.tagName === 'DIV' ? 'display' : 'inline';
    el.textContent = formula;
    return el;
  }
  const el = tags.has(node.tagName)
    ? document.createElement(node.tagName.toLowerCase())
    : null;
  if (el) {
    if (
      node.tagName === 'OL' &&
      /^\d{1,6}$/u.test(node.getAttribute('start') ?? '')
    )
      el.setAttribute('start', node.getAttribute('start')!);
    if (node.matches('td,th'))
      for (const attr of ['rowspan', 'colspan']) {
        const n = node.getAttribute(attr);
        if (n && /^\d{1,4}$/u.test(n)) el.setAttribute(attr, n);
      }
    if (node.matches('code')) {
      const lang = Array.from(node.classList).find((c) =>
        /^language-[\w.+#-]+$/u.test(c),
      );
      if (lang) el.className = lang;
    }
    if (
      node.matches('[data-malo-tex]') &&
      ['display', 'inline'].includes(node.getAttribute('data-malo-tex')!)
    ) {
      el.dataset.maloTex = node.getAttribute('data-malo-tex')!;
      el.textContent = node.textContent;
      return el;
    }
    if (node.tagName === 'PRE' && node.querySelector('code')) {
      el.append(clean(node.querySelector('code')!));
      return el;
    }
  }
  for (const child of node.childNodes) (el ?? fragment).append(clean(child));
  return el ?? fragment;
}

function tableRows(table: HTMLTableElement): string[][] {
  const rows = Array.from(table.rows, () => [] as string[]);
  let count = 0;
  for (const row of table.rows) {
    let x = 0;
    const y = row.rowIndex;
    for (const cell of row.cells) {
      while (rows[y][x] !== undefined) x++;
      const end = Math.min(rows.length, y + (cell.rowSpan || rows.length));
      count += (end - y) * cell.colSpan;
      if (count > 120000) throw new Error('表格范围过大，请缩小范围。');
      for (let r = y; r < end; r++)
        for (let c = x; c < x + cell.colSpan; c++) rows[r][c] = '';
      rows[y][x] = Array.from(cell.childNodes, asMarkdown)
        .join('')
        .trim()
        .replace(/\s*\n+\s*/gu, ' ')
        .replace(/\|/gu, '\\|');
      x += cell.colSpan;
    }
  }
  return rows;
}

function asMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE)
    return escapeText(node.textContent ?? '');
  if (node instanceof HTMLElement) {
    const text = node.textContent ?? '';
    if (node.dataset.maloTex)
      return node.dataset.maloTex === 'display'
        ? '\n\n$$\n' + text + '\n$$\n\n'
        : '$' + text + '$';
    if (node.tagName === 'PRE') {
      const fence = codeFence(text, 3),
        lang =
          node.querySelector('code')?.className.replace(/^language-/u, '') ??
          '';
      return (
        '\n\n' +
        fence +
        lang +
        '\n' +
        text.replace(/\n$/u, '') +
        '\n' +
        fence +
        '\n\n'
      );
    }
    if (node.tagName === 'CODE') {
      const ticks = codeFence(text, 1);
      return ticks + ' ' + text + ' ' + ticks;
    }
    if (node instanceof HTMLTableElement) {
      const rows = tableRows(node);
      if (!rows.length) return '';
      const width = rows.reduce((n, row) => Math.max(n, row.length), 0);
      const line = (row: string[]) =>
        '| ' +
        Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') +
        ' |';
      return (
        '\n\n' +
        [
          line(rows[0]),
          line(Array<string>(width).fill('---')),
          ...rows.slice(1).map(line),
        ].join('\n') +
        '\n\n'
      );
    }
  }
  if (node.nodeName === 'UL' || node.nodeName === 'OL') {
    const list = node as HTMLElement;
    const start = Number(list.getAttribute('start') ?? 1);
    const items = Array.from(list.children)
      .filter((item) => item.tagName === 'LI')
      .map((item, i) => {
        const bullet = node.nodeName === 'OL' ? String(start + i) + '. ' : '- ';
        const lines = Array.from(item.childNodes, asMarkdown)
          .join('')
          .trim()
          .split('\n');
        return bullet + lines.join('\n' + ' '.repeat(bullet.length));
      });
    return '\n\n' + items.join('\n') + '\n\n';
  }
  const body = Array.from(node.childNodes, asMarkdown).join('');
  switch (node.nodeName) {
    case 'BR':
      return '\n';
    case 'STRONG':
    case 'B':
      return '**' + body + '**';
    case 'EM':
    case 'I':
      return '*' + body + '*';
    case 'P':
    case 'DIV':
      return '\n\n' + body.trim() + '\n\n';
    case 'LI':
      return body;
    case 'BLOCKQUOTE':
      return '\n\n' + body.trim().replace(/^/gmu, '> ') + '\n\n';
    case 'H1':
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H5':
    case 'H6':
      return (
        '\n\n' + '#'.repeat(Number(node.nodeName[1])) + ' ' + body + '\n\n'
      );
    default:
      return body;
  }
}

function content(node: Node, plain: string): ClipboardContent {
  const wrapper = document.createElement('div');
  wrapper.append(clean(node));
  if (
    !wrapper.querySelector(
      'table,pre,code,strong,b,em,i,ol,ul,blockquote,h1,h2,h3,h4,h5,h6,[data-malo-tex]',
    )
  )
    return { plain };
  const markdown = asMarkdown(wrapper).trim();
  return { plain: plain || markdown, html: wrapper.innerHTML, markdown };
}

export function tableClipboard(table: HTMLTableElement): ClipboardContent {
  const cleaned = clean(table) as HTMLTableElement;
  const plain = Array.from(cleaned.rows, (row) =>
    Array.from(row.cells, (cell) => cell.textContent?.trim() ?? '').join('\t'),
  ).join('\n');
  return {
    plain,
    html: cleaned.outerHTML,
    markdown: asMarkdown(cleaned).trim(),
  };
}
export function isCellText(range: Range) {
  const cell = asElement(range.startContainer)?.closest('td,th');
  return !!cell && cell === asElement(range.endContainer)?.closest('td,th');
}
function isLiteralSelection(range: Range) {
  return !!asElement(range.commonAncestorContainer)?.closest('article[data-plain-text]');
}
function selectedTextLines(fragment: DocumentFragment) {
  // The TXT reader renders one paragraph per line, including empty lines.
  // A cloned multi-line range already clips its first and last paragraphs.
  // Ignore chunk wrappers and preserve whitespace within every selected line.
  const lines = fragment.querySelectorAll('p');
  return lines.length ? Array.from(lines, line => line.textContent).join('\n') : fragment.textContent ?? '';
}
export function selectionClipboard(
  range: Range,
  plain?: string,
): ClipboardContent {
  if (isLiteralSelection(range)) return { plain: selectedTextLines(range.cloneContents()) };
  plain ??= range.toString();
  const first = asElement(range.startContainer),
    last = asElement(range.endContainer);
  const startCell = first?.closest('td,th'),
    endCell = last?.closest('td,th');
  if (startCell && startCell === endCell) return { plain };
  const sourceTable = startCell?.closest('table');
  if (sourceTable && endCell?.closest('table') === sourceTable) {
    const touched = Array.from(sourceTable.rows).flatMap((row) =>
      Array.from(row.cells)
        .filter((cell) => range.intersectsNode(cell))
        .map((cell) => ({ row: row.rowIndex, col: cell.cellIndex, cell })),
    );
    if (
      touched.length &&
      touched.every(({ cell }) => cell.rowSpan === 1 && cell.colSpan === 1)
    ) {
      const min = touched.reduce((n, c) => Math.min(n, c.col), Infinity),
        max = touched.reduce((n, c) => Math.max(n, c.col), 0);
      const clipped = document.createElement('table');
      let original = -1,
        row: HTMLTableRowElement;
      for (const { row: y, col, cell } of touched) {
        if (y !== original) {
          row = clipped.insertRow();
          for (let i = min; i <= max; i++) row.insertCell();
          original = y;
        }
        const part = range.cloneRange();
        if (cell !== startCell) part.setStart(cell, 0);
        if (cell !== endCell) part.setEnd(cell, cell.childNodes.length);
        row!.cells[col - min].append(part.cloneContents());
      }
      return tableClipboard(clipped);
    }
  }
  const container = asElement(range.commonAncestorContainer);
  if (!container) return { plain };
  const fragment = range.cloneContents();
  if (container.matches('table,thead,tbody,tfoot,tr')) {
    const table = document.createElement('table');
    if (container.tagName === 'TABLE') table.append(fragment);
    else {
      const inner = container.cloneNode(false) as HTMLElement;
      inner.append(fragment);
      table.append(inner);
    }
    return tableClipboard(table);
  }
  const formula = first?.closest(
    '[data-latex],.katex,.katex-display,.math-error',
  );
  if (formula?.contains(last ?? null))
    return content(formula.closest('.katex-display') ?? formula, plain);
  const pre = first?.closest('pre');
  if (pre?.contains(last ?? null)) {
    const code = pre.querySelector('code');
    if (code && plain.trimEnd() === code.textContent?.trimEnd())
      return content(pre, plain);
  }
  return content(fragment, plain);
}
export function writeCopyEvent(event: ClipboardEvent, value: ClipboardContent) {
  if (!event.clipboardData) return false;
  event.clipboardData.setData('text/plain', value.plain);
  if (value.html) event.clipboardData.setData('text/html', value.html);
  if (value.markdown)
    event.clipboardData.setData('text/markdown', value.markdown);
  event.preventDefault();
  return true;
}
export async function writeClipboard(value: ClipboardContent) {
  if (
    value.html &&
    navigator.clipboard?.write &&
    typeof ClipboardItem === 'function'
  ) {
    try {
      return await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([value.plain], { type: 'text/plain' }),
          'text/html': new Blob([value.html], { type: 'text/html' }),
        }),
      ]);
    } catch {
      /* The plain Markdown remains editable on older clipboard backends. */
    }
  }
  return navigator.clipboard.writeText(value.markdown ?? value.plain);
}
export function selectedMarkdown(root: HTMLElement | null, retained?: Range | null) {
  const selection = window.getSelection();
  const range = retained ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
  if (!range || range.collapsed || !root?.isConnected || !root.contains(range.commonAncestorContainer)) return null;
  // Do not silently drop a selected image or include hidden/folded paragraphs.
  const fragment = range.cloneContents();
  if (fragment.querySelector('img,video,iframe,object,[hidden]:not([data-reader-tool]),[data-chapter-hidden="true"]'))
    throw new Error('选区含图片或隐藏内容，请在源码中选择完整片段后导出。');
  if (isLiteralSelection(range)) return selectedTextLines(fragment);
  const first = asElement(range.startContainer), last = asElement(range.endContainer);
  if (first?.closest('td,th,pre') || last?.closest('td,th,pre')) {
    const value = selectionClipboard(range);
    if (value.markdown) return value.markdown;
  }
  const wrapper = document.createElement('div');
  wrapper.append(clean(fragment));
  return asMarkdown(wrapper).trim();
}

export function copyReadingSelection(
  fallback: string,
  retained?: Range | null,
) {
  const selection = window.getSelection();
  const range =
    retained ??
    (selection?.rangeCount && !selection.isCollapsed
      ? selection.getRangeAt(0)
      : null);
  return writeClipboard(
    range && !range.collapsed ? selectionClipboard(range) : { plain: fallback },
  );
}
export function handleReaderCopy(event: ClipboardEvent, root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const value = selectionClipboard(range);
  if (value.html || isCellText(range) || isLiteralSelection(range)) writeCopyEvent(event, value);
}
export function clipboardMarkdown(data: DataTransfer): string | undefined {
  const html = data.getData('text/html');
  if (html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const result = content(template.content, data.getData('text/plain'));
    if (result.markdown) return result.markdown;
  }
  const plain = data.getData('text/plain');
  if (/^\s*\|[^\n]*\|\r?\n\s*\|\s*:?-+:?\s*\|(?:\r?\n|$)/u.test(plain))
    return plain;
  if (
    /^(?:[ \t]*\|?[^\n]*\|[^\n]*\r?\n[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-|[ \t]*(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*\n(?:\x60{3,}|~{3,})\s*$|\s*\$\$[\s\S]+\$\$\s*$)/u.test(
      plain,
    )
  )
    return plain;
  return undefined;
}
