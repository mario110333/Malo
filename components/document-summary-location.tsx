import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function DocumentSummaryLocation({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const pane = anchor.current?.closest('.reader-scroll');
    if (!pane) return;
    let target: HTMLElement | null = null;
    let editor: HTMLElement | null = null;
    const attach = () => {
      if (target && pane.contains(target)) return;
      const article = pane.querySelector<HTMLElement>('article.markdown-body');
      if (!article) return;
      editor = article.querySelector('.ProseMirror');
      if (editor) {
        editor.dispatchEvent(new CustomEvent('malo-summary-slot', { detail:true }));
        target = editor.querySelector('[data-doc-summary-slot]');
      } else if (!article.classList.contains('visual-document')) {
        const first = article.querySelector(':scope > .reading-chunk:first-child > :first-child') ?? article.firstElementChild;
        if (!first) return;
        target = document.createElement('div');
        target.dataset.readerTool = 'summary';
        target.dataset.docSummarySlot = '';
        if (first.matches('h1')) first.after(target);
        else first.before(target);
      }
      setSlot(target);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(pane, { subtree:true, childList:true });
    return () => {
      observer.disconnect();
      if (editor?.isConnected) editor.dispatchEvent(new CustomEvent('malo-summary-slot', { detail:false }));
      else target?.remove();
    };
  }, []);
  return <><span hidden ref={anchor}/>{slot && createPortal(children, slot)}</>;
}
