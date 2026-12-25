// Serialize only the user's DOM range. Never include local resource addresses,
// hidden controls or a neighbouring paragraph to reconstruct formatting.
export function readingSelectionMarkdown(
  range: Range | null | undefined,
  plain: string,
): string {
  if (!range || range.collapsed) return plain;
  const common = range.commonAncestorContainer;
  const container =
    common.nodeType === 1 ? (common as Element) : common.parentElement;
  if (!container?.closest('article,.ProseMirror,.html-reader')) return plain;
  const normalize = (value: string) => value.replace(/\s+/gu, '');
  const fragment = range.cloneContents();
  fragment.querySelectorAll('button,input,textarea,select,script,style,[data-reader-tool]:not(.chapter-fold-label)').forEach(node=>node.remove());
  if (normalize(range.toString()) !== normalize(plain) && normalize(fragment.textContent??'') !== normalize(plain)) return plain;
  // The first selected item can be in the middle of an ordered list. Carry
  // its original numbering into the partial ol emitted by cloneContents.
  const startNode=range.startContainer;
  let item=(startNode instanceof Element?startNode:startNode.parentElement)?.closest('li');
  const partialOrders:number[]=[];
  while(item && container.contains(item)){
    const list=item.parentElement;
    if(list instanceof HTMLOListElement)partialOrders.unshift(list.start + Array.from(list.children).indexOf(item));
    item=list?.parentElement?.closest('li')??null;
  }
  // A range spanning siblings in one list omits that list's DOM node.
  // Restore the actual list type before reading the selected li children.
  const listShell=container.matches('ol,ul')?container.cloneNode(false) as HTMLElement:null;
  if(listShell){
    if(listShell instanceof HTMLOListElement && partialOrders.length)listShell.start=partialOrders.shift()!;
    listShell.append(fragment);
  }
  const clonedOrders=(listShell??fragment).querySelectorAll('ol');
  partialOrders.forEach((start,i)=>{if(clonedOrders[i])clonedOrders[i].start=start;});
  const wrap = (el: Element, value: string): string => {
    const tag = el.tagName.toLowerCase();
    if (!value) return '';
    if (tag === 'strong' || tag === 'b') return '**' + value + '**';
    if (tag === 'em' || tag === 'i') return '*' + value + '*';
    if (tag === 's' || tag === 'del') return '~~' + value + '~~';
    if (tag === 'pre') {
      const code=el.querySelector('code');
      const raw = code?.textContent ?? value;
      const language=Array.from(code?.classList??[]).find(c=>c.startsWith('language-'))?.slice(9).match(/^[\w.+#-]+/)?.[0]??'';
      const fence = '`'.repeat(
        Math.max(3, ...Array.from(raw.matchAll(/`+/g), (m) => m[0].length + 1)),
      );
      return '\n\n' + fence + language + '\n' + raw + (raw.endsWith('\n')?'':'\n') + fence + '\n\n';
    }
    if (tag === 'code') {
      const marker = '`'.repeat(
        Math.max(
          1,
          ...Array.from(value.matchAll(/`+/g), (m) => m[0].length + 1),
        ),
      );
      return marker + value + marker;
    }
    if (/^h[1-6]$/.test(tag))
      return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + value + '\n\n';
    if (tag === 'li'){
      const parent=el.parentElement;
      const marker=parent instanceof HTMLOListElement ? (parent.start+Array.from(parent.children).indexOf(el))+'. ' : '- ';
      return '\n'+marker+value.trim().replace(/\n+/g,'\n'+' '.repeat(marker.length));
    }
    if (tag === 'blockquote')
      return (
        '\n\n' +
        value
          .trim()
          .split('\n')
          .map((line) => '> ' + line)
          .join('\n') +
        '\n\n'
      );
    if (tag === 'ol'||tag==='ul')return '\n'+value.trim()+'\n';
    if (tag === 'p')
      return '\n\n' + value + '\n\n';
    if (tag === 'a') {
      const url = el.getAttribute('href') ?? '';
      if (
        /^https?:\/\//i.test(url) &&
        !/^https?:\/\/(?:moonreader|moon-file)\.local\b/i.test(url)
      )
        return '[' + value + '](<' + url.replace(/>/g, '%3E') + '>)';
    }
    return value;
  };
  function visit(node: Node): string {
    if (node.nodeType === 3) return node.textContent ?? '';
    if(node instanceof Element && node.matches('.katex,.math-error')){
      const tex=node.querySelector('annotation[encoding="application/x-tex"]')?.textContent??(node.matches('.math-error')?node.textContent:null);
      return tex?'$'+tex+'$':'';
    }
    if(node instanceof Element && node.matches('.mermaid-block')){
      const code=node.querySelector('.mermaid-source pre code')?.textContent;
      return code?'\n\n```mermaid\n'+code+'\n```\n\n':'';
    }
    if (
      node instanceof Element &&
      node.matches('button,input,script,style,[hidden],[aria-hidden="true"]')
    )
      return '';
    if (node instanceof Element && node.tagName === 'BR') return '  \n';
    if (node instanceof Element && node.tagName === 'TABLE') {
      const rows = Array.from(node.querySelectorAll('tr'), (row) =>
        Array.from(row.children, (cell) =>
          visit(cell)
            .trim()
            .replace(/\|/g, '\\|')
            .replace(/\s*\n\s*/g, ' '),
        ),
      );
      if (!rows.length) return '';
      const cols = Math.max(...rows.map((row) => row.length));
      const line = (row: string[]) =>
        '| ' +
        Array.from({ length: cols }, (_, i) => row[i] ?? '').join(' | ') +
        ' |';
      return (
        '\n\n' +
        [
          line(rows[0]),
          line(Array(cols).fill('---')),
          ...rows.slice(1).map(line),
        ].join('\n') +
        '\n\n'
      );
    }
    const children = Array.from(node.childNodes, visit).join('');
    return node instanceof Element ? wrap(node, children) : children;
  }
  // cloneContents omits the common ancestor. Rebuild only the table shell
  // when a range starts and ends inside it, without copying unselected cells.
  if (container.matches('table,thead,tbody,tfoot,tr')) {
    const shell = container.cloneNode(false) as Element;
    shell.append(fragment);
    const table = container.ownerDocument.createElement('table');
    if (shell.tagName === 'TABLE') return visit(shell).trim() || plain;
    table.append(shell);
    return visit(table).trim() || plain;
  }
  let formatted = visit(listShell??fragment);
  for (
    let el: Element | null = listShell ? container.parentElement : container;
    el && !el.matches('article,.ProseMirror,.html-reader');
    el = el.parentElement
  ) {
    if (el.matches('strong,b,em,i,code,s,del,a'))
      formatted = wrap(el, formatted);
    else if(el.matches('li,ol,ul,blockquote'))formatted=wrap(el,formatted);
    else if (el.matches('p,h1,h2,h3,h4,h5,h6,td,th')) {
      if (
        /^H[1-6]$/.test(el.tagName) &&
        el.textContent?.trim() === plain.trim()
      )
        formatted = wrap(el, formatted);
      if(el.matches('td,th'))break;
    }
  }
  return formatted.trim() || plain;
}
