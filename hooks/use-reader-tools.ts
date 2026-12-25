import { useEffect, type RefObject } from 'react';
import type { ReaderMedia } from '@/components/media-viewer';
import { useImageResources } from './use-image-resources';
import { handleReaderCopy } from '@/lib/structured-clipboard';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { decorateReadingNotes } from '@/lib/reader-notes';
import { objectAction, originalTable, requestObjectPanel, codeActions, tableActions } from '@/lib/reader-object-tools';

export function useReaderTools(reader: RefObject<HTMLElement | null>, html: string, t: (key: string) => string,
  open: (media: ReaderMedia) => void, enabled:boolean, documentId:string | undefined, allowReplace:boolean, markdown:string) {
  const resources = useImageResources(reader, html, t, enabled, true, allowReplace);
  useEffect(() => {
    const root = reader.current;
    if (!root || !enabled || !documentId) return;
    const cleanup = [decorateReadingNotes(root,t)];
    root.querySelectorAll<HTMLElement>('pre').forEach(pre => {
      const code = pre.querySelector('code');
      if (!code || pre.closest('.front-matter')) return;
      cleanup.push(codeActions(pre,code,documentId,t).dispose);
    });
    root.querySelectorAll<HTMLElement>('.table-wrap').forEach(wrap => {
      const table = wrap.querySelector('table');
      if (table) cleanup.push(tableActions(table,documentId,t,open,()=>originalTable(wrap,markdown)).dispose);
    });
    root.querySelectorAll('.mermaid-block').forEach(block=>{
      const action = objectAction(block,documentId,t);
      block.append(action);
      cleanup.push(()=>action.remove());
    });
    root.querySelectorAll<HTMLElement>('.katex,.math-error').forEach(formula=>{
      const rendered = formula.closest<HTMLElement>('.katex-display') ?? formula;
      const holder = document.createElement('span');
      holder.className='reader-math-object';
      holder.tabIndex=0;
      holder.setAttribute('role','button');
      holder.title=t('查看公式源文');
      holder.setAttribute('aria-description',holder.title);
      rendered.before(holder); holder.append(rendered);
      const show = () => {
        holder.focus({preventScroll:true});
        requestObjectPanel({anchor:holder,source:rendered,documentId,action:'formula'});
      };
      holder.onclick = e => { if (!window.getSelection()?.toString()) { e.stopPropagation(); show(); } };
      holder.onkeydown = e => {
        if (!isCompositionKey(e) && (e.key==='Enter'||e.key===' ')) {e.preventDefault(); e.stopPropagation(); show();}
      };
      cleanup.push(()=>holder.replaceWith(rendered));
    });
    const images = [...root.querySelectorAll<HTMLImageElement>('img')];
    images.forEach(img => { img.tabIndex = 0; img.setAttribute('role', 'button'); img.setAttribute('aria-label', `${t('查看图片')} ${img.alt}`); img.decoding = 'async'; });
    const show = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && (isCompositionKey(event) || (event.key !== 'Enter' && event.key !== ' '))) return;
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !img.naturalWidth) return;
      event.preventDefault(); event.stopImmediatePropagation(); img.focus({ preventScroll: true }); open({ kind: 'image', src: img.currentSrc || img.src, alt: img.alt });
    };
    const copySelection=(event:ClipboardEvent)=>{if(!event.defaultPrevented)handleReaderCopy(event,root);};
    document.addEventListener('copy',copySelection);
    root.addEventListener('click', show, true); root.addEventListener('keydown', show, true);
    return () => {
      cleanup.forEach(dispose=>dispose());
      document.removeEventListener('copy',copySelection);
      root.removeEventListener('click', show, true); root.removeEventListener('keydown', show, true);
    };
  }, [reader, html, t, open, enabled, documentId,markdown]);
  return resources;
}
