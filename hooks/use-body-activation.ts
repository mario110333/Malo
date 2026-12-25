import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { registerBodyInput, activeEditorDocument, createEditorComposition } from '@/lib/editor-session';
import { annotationText, anchorFromSelection, type TextAnchor } from '@/lib/annotations';

import { isFocusingReadingSelection } from '@/lib/reading-selection';
import { captureParagraphCaret, type ParagraphCaret } from '@/lib/reading-anchor';

export type BodyActivationRequest = { receiving?: Promise<void>; anchor?: TextAnchor; point?: { x: number; y: number; caret?: ParagraphCaret }; text?: string; readText?: () => string; settleInput?: () => Promise<boolean>; composed?: boolean; token: number };

function inputBuffer(article: HTMLElement, documentId: string, point?: { x: number; y: number }) {
  const buffer = document.createElement('textarea');
  buffer.className = 'body-input-buffer';
  buffer.setAttribute('aria-label', '正文输入');
  buffer.style.left = `${point?.x ?? article.getBoundingClientRect().left}px`;
  buffer.style.top = `${point?.y ?? article.getBoundingClientRect().top}px`;
  buffer.dataset.documentId = documentId;
  document.body.append(buffer);
  return buffer;
}

/** A plain input buffers cold-start typing/IME; it is not a second editor. */
export function useBodyActivation({ enabled, contextKey, prepare, confirmEntry, activate, onError }: {
  enabled: boolean; contextKey?: string; prepare: () => Promise<unknown>;
  confirmEntry?: (buffer: HTMLTextAreaElement, point?: BodyActivationRequest['point']) => Promise<boolean> | boolean;
  activate: (request: BodyActivationRequest) => void | Promise<unknown>;
  onError: () => void;
}) {
  const pending = useRef<HTMLTextAreaElement | null>(null);
  const [isPending, setIsPending] = useState(false);
  const generation = useRef(0);
  const previousContext = useRef(contextKey);
  const cancelComposition = useRef<(() => void) | null>(null);
  const retry = useRef<(() => void) | null>(null);
  const releaseInput = useRef<(() => void) | null>(null);
  const releaseArmed = useRef<(() => void) | null>(null), releasePointer = useRef<(() => void) | null>(null);
  const pointerFinished = useRef<Promise<void> | null>(null);
  const pointerFocus = useRef(false), suppressFocus = useRef(false), resumeKeyboard = useRef<HTMLElement | null>(null);
  useEffect(() => () => { generation.current++; releaseArmed.current?.(); releasePointer.current?.(); cancelComposition.current?.(); releaseInput.current?.(); pending.current?.remove(); pending.current = null; }, []);
  useLayoutEffect(() => {if (!enabled || previousContext.current !== contextKey) {generation.current++; releaseArmed.current?.(); releasePointer.current?.(); resumeKeyboard.current = null; cancelComposition.current?.(); releaseInput.current?.(); retry.current = null; pending.current?.remove();pending.current = null;setIsPending(false);} previousContext.current = contextKey;}, [enabled,contextKey]);
  const start = (article: HTMLElement, point?: BodyActivationRequest['point'], text = '', seed?: { buffer: HTMLTextAreaElement; anchor?: TextAnchor; composing: boolean; restore?: () => boolean }) => {
    if (!enabled) return;
    if (pending.current) {retry.current?.(); return;}
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const anchor = seed ? seed.anchor : range && !range.collapsed && article.contains(range.commonAncestorContainer)
      ? anchorFromSelection(article, range, annotationText(article)) ?? undefined : undefined;
    const buffer = seed?.buffer ?? inputBuffer(article, contextKey ?? '', point);
    if (!seed) buffer.value = text;
    pending.current = buffer;
    // Pointer selections stay in reading DOM. Reaching this point means a
    // caret click or actual typing, including IME replacing a reading range.
    if (document.activeElement !== buffer) buffer.focus({ preventScroll: true });
    let composed = !!seed?.composing;
    let finishComposition: (() => void) | undefined;
    const composition = createEditorComposition(() => finishComposition?.());
    if (seed?.composing) composition.start();
    buffer.addEventListener('compositionstart', () => { composition.start(); composed = true; });
    buffer.addEventListener('compositionend', composition.end);
    buffer.addEventListener('input', event => {
      const input = event as InputEvent;
      if (input.isComposing) composed = true;
      composition.input(input.isComposing);
    });
    buffer.addEventListener('keyup', event => composition.keyup(event.key, event.isComposing));
    const request = ++generation.current;
    let resolveComplete!: () => void;
    const complete = new Promise<void>(resolve => {resolveComplete = resolve;});
    const input = registerBodyInput(contextKey ?? '',complete);
    const release = () => {composition.dispose(); input.finish(); resolveComplete(); if (releaseInput.current === release) releaseInput.current = null;};
    releaseInput.current = release;
    let running = false;
    const activateBuffer = async () => {
      if (running) return;
      running = true;
      if (!confirmEntry) setIsPending(true);
      let retained = false;
      let emptyKeyboard = false;
      let readingSelectionTookOver = false;
      try {
        // Loading can continue independently if a first composition is cancelled.
        const prepared = prepare();
        void prepared.catch(() => {});
        // The other pane can retain a reading selection or lose focus before
        // acquiring this editor. Never discard text or an IME session.
        if (confirmEntry) {
          const accepted = await confirmEntry(buffer, point);
          if (request !== generation.current || pending.current !== buffer || (!accepted && !buffer.value && !composed)) return;
          setIsPending(true);
        }
        const handoff: BodyActivationRequest = { receiving: complete, anchor, point, text: buffer.value || undefined, readText: () => buffer.value, composed, token: request,
          settleInput: async () => {
            // Entering another pane can await its previous editor's release.
            // A new browser composition during that wait still owns this input.
            while (request === generation.current && pending.current === buffer && composition.busy())
              await new Promise<void>(resolve => { finishComposition = resolve; cancelComposition.current = resolve; });
            handoff.composed = composed;
            if(point && !buffer.value && !composed) {
              while(pointerFinished.current) await pointerFinished.current;
              const live=window.getSelection();
              if(live?.rangeCount && !live.isCollapsed && article.contains(live.getRangeAt(0).commonAncestorContainer)){
                readingSelectionTookOver=true;
                return false;
              }
            }
            return request === generation.current && pending.current === buffer;
          },
        };
        if (seed) {
          if (!await handoff.settleInput!()) return;
          if (!buffer.value) { emptyKeyboard = true; return; }
        }
        await prepared;
        // A warm editor can resolve in the same turn as the first click of a
        // double-click. Let the browser finish the gesture before replacing its DOM.
        if(point && !confirmEntry && !buffer.value && !composed)await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        await Promise.all(input.previous);
        if (!await handoff.settleInput!()) return;
        // Cancelling the first keyboard composition need not turn reading
        // into an editor. Keep a lightweight, IME-ready target for the next key.
        if (seed && !buffer.value) { emptyKeyboard = true; return; }
        // Read at the receiving layout effect so text committed during an
        // asynchronous acquisition is included once with its final metadata.
        const accepted = await activate(handoff);
        if(readingSelectionTookOver)return;
        if (accepted === false && buffer.value) throw new Error('Editor did not accept input');
        const deadline = Date.now() + 3000;
        while (activeEditorDocument() !== contextKey && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve,20));
        if (activeEditorDocument() !== contextKey) throw new Error('Editor unavailable');
      } catch { if (request === generation.current) {
        retained = true;
        buffer.classList.add('is-recovery');
        buffer.style.left = `${Math.max(12,Math.min(point?.x ?? 12,innerWidth - 332))}px`;
        buffer.style.top = `${Math.max(12,Math.min(point?.y ?? 12,innerHeight - 132))}px`;
        buffer.focus({preventScroll:true}); onError();
      } }
      finally {
        running = false;
        if (request === generation.current) setIsPending(false);
        if (!retained) {
          const rearm = emptyKeyboard && request === generation.current && document.activeElement === buffer && article.isConnected;
          release(); retry.current = null; cancelComposition.current = null; if (pending.current === buffer) pending.current = null; buffer.remove();
          if (rearm && !seed?.restore?.()) armKeyboard(article);
        }
      }
    };
    retry.current = () => {void activateBuffer();};
    void activateBuffer();
  };
  function armKeyboard(article: HTMLElement) {
    if (!enabled || pending.current || !article.isConnected) return;
    releaseArmed.current?.(); resumeKeyboard.current = null;
    const selection = window.getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const saved = range && article.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
    const anchor = saved && !saved.collapsed ? anchorFromSelection(article, saved, annotationText(article)) ?? undefined : undefined;
    const backward = !!saved && selection?.anchorNode === saved.endContainer && selection.anchorOffset === saved.endOffset;
    const restore = () => {
      if (!saved || saved.collapsed || !selection || !article.contains(saved.commonAncestorContainer)) return false;
      suppressFocus.current = true;
      try { article.focus({ preventScroll: true }); }
      finally { suppressFocus.current = false; }
      if (document.activeElement === article) {
        const {startContainer: a, startOffset: i, endContainer: b, endOffset: j} = saved;
        if (backward) selection.setBaseAndExtent(b, j, a, i);
        else selection.setBaseAndExtent(a, i, b, j);
      }
      return true;
    };
    const buffer = inputBuffer(article, contextKey ?? ''); buffer.tabIndex = -1;
    let released = false;
    const cleanup = (remove = true) => {
      if (released) return;
      released = true;
      buffer.removeEventListener('compositionstart', accept); buffer.removeEventListener('input', accept);
      buffer.removeEventListener('keydown', navigate); buffer.removeEventListener('blur', blur);
      if (releaseArmed.current === removeArmed) releaseArmed.current = null;
      if (remove) buffer.remove();
    };
    const removeArmed = () => cleanup();
    const blur = () => cleanup();
    const accept = (event: Event) => {
      cleanup(false);
      start(article, undefined, '', { buffer, anchor, restore, composing: event.type === 'compositionstart' || (event as InputEvent).isComposing === true });
    };
    const navigate = (event: globalThis.KeyboardEvent) => {
      if (isCompositionKey(event)) return;
      if (!event.ctrlKey && !event.metaKey && !['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
      cleanup(); resumeKeyboard.current = article;
      suppressFocus.current = true; article.focus({ preventScroll: true }); suppressFocus.current = false;
      if (saved && saved.commonAncestorContainer.isConnected) { selection?.removeAllRanges(); selection?.addRange(saved); }
      // Do not cancel the browser's Tab/reading/selection/shortcut action.
    };
    releaseArmed.current = removeArmed;
    buffer.addEventListener('compositionstart', accept); buffer.addEventListener('input', accept);
    buffer.addEventListener('keydown', navigate); buffer.addEventListener('blur', blur);
    buffer.focus({ preventScroll: true });
  }
  return {
    isPending,
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget || pointerFocus.current || suppressFocus.current) return;
      if (!isFocusingReadingSelection(event.currentTarget)) armKeyboard(event.currentTarget);
    },
    onKeyUp: (event: KeyboardEvent<HTMLElement>) => {
      if (resumeKeyboard.current === event.currentTarget && event.target === event.currentTarget && document.activeElement === event.currentTarget) armKeyboard(event.currentTarget);
    },
    onPointerDown: () => {
      releasePointer.current?.(); releaseArmed.current?.(); resumeKeyboard.current = null; pointerFocus.current = true;
      let finish!:()=>void;
      pointerFinished.current=new Promise<void>(resolve=>{finish=resolve;});
      const clear = () => { pointerFocus.current = false; pointerFinished.current=null; finish(); window.removeEventListener('pointerup', clear); window.removeEventListener('pointercancel', clear); window.removeEventListener('blur',clear); if (releasePointer.current === clear) releasePointer.current = null; };
      releasePointer.current = clear; window.addEventListener('pointerup', clear); window.addEventListener('pointercancel', clear); window.addEventListener('blur',clear);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      releasePointer.current?.();
      if (event.defaultPrevented || event.button !== 0 || (event.target as HTMLElement).closest('a,button,input,textarea,select,summary,img,svg,.mermaid,.mermaid-block,.katex,.math-error,[data-reader-tool],.reader-math-object')) return;
      const selection = window.getSelection();
      if (selection?.rangeCount && !selection.isCollapsed && event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
      const { clientX: x, clientY: y } = event;
      const caret = captureParagraphCaret(event.currentTarget, event.target as Element, x, y);
      start(event.currentTarget, { x, y, caret });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget || !enabled || event.ctrlKey || event.metaKey || event.altKey || (event.key.length !== 1 && event.key !== 'Enter' && event.key !== 'Process')) return;
      // A warm editor can mount before the first compositionstart. Keep the
      // original range in reading mode until the IME actually sends text.
      if (isCompositionKey(event.nativeEvent)) {
        armKeyboard(event.currentTarget);
        return;
      }
      event.preventDefault();
      start(event.currentTarget, undefined, event.key === 'Enter' ? '\n' : event.key);
    },
  };
}
