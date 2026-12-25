import { tableClipboard, writeClipboard } from './structured-clipboard';
import { isCompositionKey } from './keyboard-composition';
import type { ReaderMedia } from '@/components/media-viewer';

type Translate = (label: string) => string;
export type ObjectPanel = {
  anchor: HTMLElement;
  source: Element;
  documentId: string;
  action: 'menu' | 'formula' | 'source';
  tableSource?: () => string;
};
export const objectPanelEvent = 'malo-reader-object-panel';
export function requestObjectPanel(target: ObjectPanel) {
  if (!target.anchor.isConnected || !target.source.isConnected) return;
  if (!target.anchor.id) target.anchor.id = 'object-' + crypto.randomUUID();
  target.anchor.dispatchEvent(new CustomEvent(objectPanelEvent, {bubbles:true, detail:target}));
}

// Markdown and ProseMirror manage these descendants themselves. Use the very
// same artwork as the React controls without mounting a root per code block.
export const objectArt = ['objectCopy','selectionMore','enlarge','backref','info','annotation','highlight'] as const;
export function drawObjectIcon(target:Element, name:typeof objectArt[number]) {
  const icon = document.querySelector('#malo-object-art [data-symbol="'+name+'"]');
  if (icon) target.append(icon.cloneNode(true));
}

function button(label:string, icon:typeof objectArt[number], t:Translate) {
  const control = document.createElement('button');
  control.type = 'button';
  control.contentEditable = 'false';
  control.className = 'reader-tool';
  control.dataset.readerTool = label;
  control.ariaLabel = control.title = t(label);
  drawObjectIcon(control,icon);
  control.onmousedown = e => e.preventDefault();
  return control;
}

export function objectAction(source:Element, documentId:string, t:Translate, tableSource?:()=>string) {
  const formula = source.matches('.katex,.katex-display,.math-error');
  const label = formula ? '查看公式源文' : source.matches('table') ? '表格更多操作' :
    source.matches('.mermaid-block') ? '图表更多操作' : '代码更多操作';
  const control = button(label, 'selectionMore', t);
  control.classList.add('reader-object-menu');
  control.setAttribute('aria-haspopup', formula ? 'dialog' : 'menu');
  control.onclick = e => {
    e.stopPropagation();
    requestObjectPanel({anchor:control,source,documentId,tableSource,action:formula?'formula':'menu'});
  };
  control.onkeydown = event => {
    if (event.key === 'ArrowDown' && !isCompositionKey(event) && !formula) {
      event.preventDefault(); event.stopPropagation(); control.click();
    }
  };
  return control;
}

function bindCopy(control: HTMLButtonElement, copy:()=>Promise<void>, failure:string, t:Translate) {
  let latest = 0, timer: number | undefined;
  const label = control.title;
  control.onclick = async event => {
    event.stopPropagation();
    const attempt = ++latest;
    window.clearTimeout(timer);
    let message = '已复制';
    try { await copy(); }
    catch { message = failure; }
    if (attempt !== latest || !control.isConnected) return;
    control.ariaLabel = control.title = control.dataset.feedback = t(message);
    timer = window.setTimeout(() => {
      control.ariaLabel = control.title = label;
      delete control.dataset.feedback;
    }, 2200);
  };
  return () => { latest++; window.clearTimeout(timer); control.onclick = null; };
}

function toolRow() {
  const row = document.createElement('span');
  row.className = 'malo-object-line';
  row.dataset.readerTool = 'commands';
  row.contentEditable = 'false';
  return row;
}

export function tableActions(table:HTMLTableElement, documentId:string, t:Translate, open:(media:ReaderMedia)=>void, source?:()=>string) {
  const row = toolRow();
  const expand = button('展开表格','enlarge',t);
  const copy = button('复制整表','objectCopy',t);
  const off = bindCopy(copy,()=>writeClipboard(tableClipboard(table)), '复制失败，请手动选择文字。', t);
  expand.onclick = e => {
    e.stopPropagation();
    expand.focus({preventScroll:true});
    const snapshot = table.cloneNode(true) as HTMLTableElement;
    snapshot.querySelectorAll('[data-reader-tool]').forEach(item=>item.remove());
    snapshot.querySelectorAll('[id]').forEach(item=>item.removeAttribute('id'));
    const heading = table.closest('.table-wrap')?.previousElementSibling;
    const title = heading?.matches('h1,h2,h3,h4,h5,h6')
      ? [...heading.childNodes].filter(n=>!(n instanceof Element && n.hasAttribute('data-reader-tool'))).map(n=>n.textContent).join('').trim()
      : '';
    open({kind:'table',html:snapshot.outerHTML,source:table,title,tableSource:source});
  };
  row.append(copy,expand,objectAction(table,documentId,t,source));
  const scroll = document.createElement('div');
  scroll.className='malo-table-scroll';
  scroll.tabIndex=0;
  scroll.setAttribute('role','region');
  scroll.ariaLabel=t('表格');
  table.before(row,scroll);
  scroll.append(table);
  return {row, dispose: () => {
    off(); row.remove(); scroll.replaceWith(table);
  }};
}

const languages:Record<string,string> = {
  js:'JavaScript',javascript:'JavaScript', ts:'TypeScript', typescript:'TypeScript',
  py:'Python',python:'Python', json:'JSON', html:'HTML', css:'CSS', sql:'SQL', java:'Java',
  bash:'Bash', sh:'Shell',cs:'C#',csharp:'C#', cpp:'C++',md:'Markdown', markdown:'Markdown'
};
export function codeActions(pre:HTMLElement,code:HTMLElement,documentId:string,t:Translate) {
  const row = toolRow();
  const language = [...code.classList].find(item=>item.startsWith('language-'))?.slice(9) ?? '';
  row.dataset.language = Object.hasOwn(languages,language) ? languages[language] : language;
  const copy = button('复制代码','objectCopy',t);
  const off = bindCopy(copy,()=>navigator.clipboard.writeText(code.textContent ?? ''),'复制失败，请手动选择代码',t);
  row.append(copy);
  if (!pre.closest('.mermaid-block')) row.append(objectAction(pre,documentId,t));
  pre.prepend(row);
  return {row,dispose: () => { off(); row.remove(); }};
}

// Map source line numbers on demand. Preserve the actual cell escapes, spaces,
// link destinations and line endings instead of serializing the rendered table.
export function originalTable(wrap: HTMLElement, text:string) {
  const first = Number(wrap.dataset.sourceLine), last = Number(wrap.dataset.sourceEnd);
  if (!first || last < first || !last) return '';
  let line = 1, from = 0;
  for (const m of text.matchAll(/\r\n|\n|\r/g)) {
    if (line === last) return text.slice(from,m.index);
    if (++line === first) from = m.index! + m[0].length;
  }
  return line===last ? text.slice(from) : '';
}
