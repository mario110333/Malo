import { useEffect } from 'react';
import { DOCUMENT_DRAG_MIME, allowDocumentDragClick, documentDragItems, endDocumentDrag } from '@/lib/document-drag';
import { isCompositionKey } from '@/lib/keyboard-composition';

// Internal drags own a document identity. External files can also drive edge scrolling.
export function useDocumentDragLifecycle(exists: (id: string) => boolean) {
  useEffect(() => {
    if (documentDragItems().some(item => item.kind === 'doc' && !exists(item.id))) endDocumentDrag();
  }, [exists]);
  useEffect(() => {
    let frame = 0, scroller: HTMLElement | null = null, speed = 0;
    let externalTarget: EventTarget | null = null;
    const stopScroll = () => { cancelAnimationFrame(frame); frame = 0; scroller = null; speed = 0; };
    const reset = () => { externalTarget = null; stopScroll(); };
    const tick = () => {
      frame = 0;
      if (!scroller || !speed || (!externalTarget && !documentDragItems().length)) return;
      scroller.scrollTop += speed;
      frame = requestAnimationFrame(tick);
    };
    const over = (event: DragEvent) => {
      const files = !!event.dataTransfer?.types.includes('Files') && !event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME);
      if (!files && !documentDragItems().length) {
        if (externalTarget) reset();
        return;
      }
      const target = event.target instanceof Element && event.target.closest<HTMLElement>('[data-document-drag-scroll]');
      if (!target) { reset(); return; }
      // Folder hover starts on enter and remains cancellable away from the edges.
      externalTarget = files ? event.target : null;
      if (event.type === 'dragenter') return;
      const rect = target.getBoundingClientRect();
      const nextSpeed = event.clientY < rect.top + 35 ? -6 : event.clientY > rect.bottom - 35 ? 6 : 0;
      if (!nextSpeed) { stopScroll(); return; }
      scroller = target; speed = nextSpeed; if (!frame) frame = requestAnimationFrame(tick);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (externalTarget) {
        if (event.defaultPrevented || isCompositionKey(event)) return;
        // One Escape cancels the drag, leaving the focused control and drawer alone.
        event.preventDefault();
        event.stopPropagation();
      } else if (!documentDragItems().length) return;
      endDocumentDrag();
    };
    const leave = (event: DragEvent) => {
      // The next row can receive dragenter before the previous row gets dragleave.
      if (externalTarget && event.target instanceof Element && event.target !== externalTarget) return;
      if (!event.relatedTarget && (externalTarget || event.clientX <= 0 || event.clientY <= 0 || event.clientX >= innerWidth || event.clientY >= innerHeight)) {
        // Native OLE startup can report a zero-coordinate leave while the
        // pointer is still inside. Clear presentation, not the frozen identity;
        // real drop/dragend, Escape, blur and owner teardown end the gesture.
        reset(); window.dispatchEvent(new Event('malo-document-drag-leave'));
      }
    };
    window.addEventListener('dragenter', over, true);
    window.addEventListener('dragover', over, true);
    window.addEventListener('dragend', endDocumentDrag);
    window.addEventListener('drop', endDocumentDrag);
    window.addEventListener('blur', endDocumentDrag);
    window.addEventListener('keydown', key, true);
    window.addEventListener('dragleave', leave);
    window.addEventListener('malo-document-drag-end', reset);
    window.addEventListener('pointerdown', allowDocumentDragClick, true);
    return () => {
      window.removeEventListener('dragenter', over, true);
      window.removeEventListener('dragover', over, true);
      window.removeEventListener('dragend', endDocumentDrag);
      window.removeEventListener('drop', endDocumentDrag);
      window.removeEventListener('blur', endDocumentDrag);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('malo-document-drag-end', reset);
      window.removeEventListener('pointerdown', allowDocumentDragClick, true);
      reset();
      endDocumentDrag();
    };
  }, []);
}
