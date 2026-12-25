import { rememberCitation } from './reading-navigation';
import { drawObjectIcon } from './reader-object-tools';

export function decorateReadingNotes(root:HTMLElement, t:(text:string)=>string) {
  const cleanup: Array<() => void> = [];
  const front = root.querySelector<HTMLDetailsElement>('details.front-matter');
  const title = front?.nextElementSibling;
  if (front && title?.matches('h1')) {
    const summary = front.querySelector('summary')!;
    const info = document.createElement('button');
    info.type = 'button';
    info.title = info.ariaLabel = t('文档信息');
    info.dataset.readerTool = 'metadata';
    const show = (visible:boolean) => {
      front.open = visible;
      front.hidden = !visible;
      info.setAttribute('aria-expanded', String(visible));
    };
    info.onclick = e => { e.stopPropagation(); show(!front.open); };
    summary.hidden = true;
    title.after(front);
    drawObjectIcon(info,'info');
    title.append(info);
    show(front.open);
    cleanup.push(()=>{ info.remove(); summary.hidden = front.hidden = false; title.before(front); });
  }

  // markdown-it generates one back-link per citation. Display a single command
  // bound to the actual launch point in *this* pane, even with two copies open.
  const notes = new Map<string,HTMLAnchorElement>();
  for (const ref of root.querySelectorAll<HTMLAnchorElement>('.footnote-ref > a')) {
    const label = ref.textContent;
    ref.textContent = label?.replace(/^\[(\d+)(?::\d+)?\]$/, '$1') ?? '';
    ref.ariaLabel = t('查看脚注') + ' ' + ref.textContent;
    cleanup.push(()=>{ ref.textContent = label; ref.removeAttribute('aria-label'); });
  }
  for (const note of root.querySelectorAll<HTMLElement>('.footnote-item[id]')) {
    const [back, ...others] = note.querySelectorAll<HTMLAnchorElement>('.footnote-backref');
    if (!back) continue;
    const href = back.getAttribute('href'), label = back.textContent;
    others.forEach(link=>link.hidden=true);
    back.textContent = '';
    back.dataset.readerTool = 'backref';
    back.ariaLabel = back.dataset.caption = t('回到引文');
    drawObjectIcon(back,'backref');
    notes.set('#'+note.id, back);
    cleanup.push(()=>{
      others.forEach(link=>link.hidden=false);
      delete back.dataset.caption;
      delete back.dataset.readerTool;
      back.textContent = label;
      back.removeAttribute('aria-label');
      if (href) back.setAttribute('href',href);
    });
  }
  const visit = (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || event.defaultPrevented) return;
    if (anchor.closest('.footnote-ref') && anchor.id) {
      const back = notes.get(anchor.getAttribute('href') ?? '');
      if (back) {
        rememberCitation(anchor);
        back.setAttribute('href','#'+anchor.id);
        back.focus({preventScroll:true});
      }
    } else if (anchor.matches('.footnote-backref')) {
      const target = anchor.getAttribute('href')?.slice(1);
      if (target) root.querySelector<HTMLElement>('#'+CSS.escape(target))?.focus({preventScroll:true});
    }
  };
  if (notes.size) root.addEventListener('click',visit,true);
  return () => { root.removeEventListener('click',visit,true); cleanup.forEach(f=>f()); };
}
