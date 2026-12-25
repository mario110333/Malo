import { annotationText, createTextAnchor, resolveAnnotationRange, type TextAnchor } from './annotations';
import { captureAnchor, restoreAnchor, type ReadingAnchor } from './reading-anchor';
import type { VisualDocument } from './visual-markdown';
export type EditingViewport = { anchor?: TextAnchor; compactOffset?: number; sourceLine?: number; y: number; top: number; viewTop?: number };
export type VisualSourceBlock = { index: number; startLine: number; endLine: number };
function lineBreaks(value: string) {
  let count = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\r') { count++; if (value[index + 1] === '\n') index++; }
    else if (value[index] === '\n') count++;
  }
  return count;
}
// ProseMirror's top-level blocks and the original Markdown blocks share order.
// Use their source spans rather than comparing rendered text offsets with raw
// syntax characters (headings, links and tables all differ there).
export function visualSourceBlocks(document: Pick<VisualDocument, 'prefix' | 'blocks'>): VisualSourceBlock[] {
  const ranges: VisualSourceBlock[] = [];
  let line = 1 + lineBreaks(document.prefix);
  for (const block of document.blocks.values()) {
    const next = line + Math.max(1, lineBreaks(block.raw));
    ranges.push({ index: ranges.length, startLine: line, endLine: next });
    line += lineBreaks(block.raw);
  }
  return ranges.length ? ranges : [{ index: 0, startLine: 1, endLine: 2 }];
}
export function visualSourceBlockAtLine(blocks: readonly VisualSourceBlock[], sourceLine: number) {
  let low = 0, high = blocks.length - 1, found = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle].startLine <= sourceLine) { found = middle; low = middle + 1; }
    else high = middle - 1;
  }
  const block = blocks[found];
  const end = blocks[found + 1]?.startLine ?? block.endLine;
  const progress = Math.max(0, Math.min(0.999, (sourceLine - block.startLine) / Math.max(1, end - block.startLine)));
  return { block, progress };
}
function contentRoot(view: HTMLElement): HTMLElement {
  return view.querySelector<HTMLElement>('.visual-editor:not([hidden]) .ProseMirror') ?? view.querySelector<HTMLElement>('article') ?? view;
}
export function captureEditingViewport(view: HTMLElement, focusRatio = 0): EditingViewport {
  if (view.scrollTop <= 1) return { top: 0, viewTop: view.getBoundingClientRect().top, y: 0 };
  const captured = captureAnchor(view,view.clientHeight*focusRatio) ?? captureAnchor(view), model = annotationText(contentRoot(view));
  const segment = captured && model.segments.find(item=>item.node===captured.node);
  const at = segment ? segment.start + captured!.offset : -1;
  const result={ compactOffset:at>=0 ? model.text.slice(0,at).replace(/\s/g,'').length : undefined, top:view.scrollTop, viewTop:view.getBoundingClientRect().top, y:captured?.y ?? 0, anchor:at>=0 ? createTextAnchor(model.text,at,Math.min(model.text.length,at+48)) : undefined }; return result;
}
export function restoreEditingViewport(view: HTMLElement, saved: EditingViewport) {
  if (saved.top <= 1 && !saved.anchor && saved.compactOffset === undefined && saved.sourceLine === undefined) {
    view.scrollTop = 0;
    return null;
  }
  const model=annotationText(contentRoot(view)); let range=saved.anchor ? resolveAnnotationRange(model,saved.anchor) : null;
  if (!range && saved.anchor && model.segments.length) {
    // Identical paragraphs cannot be disambiguated by quotation. Match the
    // whitespace-independent offset rather than differing HTML/ProseMirror spacing.
    let at=Math.min(saved.anchor.start,Math.max(0,model.text.length-1));
    if(saved.compactOffset!==undefined){
      let count=0;
      for(let index=0;index<model.text.length;index++)if(!/\s/.test(model.text[index])){if(count===saved.compactOffset){at=index;break;}count++;}
    }
    const segment=model.segments.find(item=>item.end>at) ?? model.segments.at(-1)!;
    range=document.createRange(); const offset=Math.max(0,Math.min(segment.node.length-1,at-segment.start));range.setStart(segment.node,offset);range.setEnd(segment.node,offset+1);
  }
  if(range) {const anchor={node:range.startContainer,offset:range.startOffset,y:saved.y+(saved.viewTop??view.getBoundingClientRect().top)-view.getBoundingClientRect().top};restoreAnchor(view,anchor);return anchor;}
  view.scrollTop=saved.top;return null;
}
// Reader controls and asynchronously decoded media can change layout after commit.
// Hold the current passage until the next user action, never against their scroll.
export function stabilizeEditingViewport(
  view: HTMLElement,
  saved: EditingViewport,
  initial?: { anchor: ReadingAnchor | null },
) {
  const content=contentRoot(view), intentRoot=view.closest('.comparison-reader') ?? view;
  const previous=view.style.getPropertyValue('overflow-anchor');
  let stopped=false;
  let anchor:ReadingAnchor|null=initial?.anchor??null;
  let skipInitialResize=!!initial;
  const restore=()=>{
    if(stopped || !content.isConnected)return;
    if(anchor?.node.isConnected)restoreAnchor(view,anchor);
    else anchor=restoreEditingViewport(view,saved);
  };
  const observer=new ResizeObserver(()=>{
    // observe() reports the current size once. The caller already restored the
    // position during its layout effect; repeating that work before first paint
    // forces a second full-document layout for large ProseMirror documents.
    if(skipInitialResize){skipInitialResize=false;if(anchor && !anchor.node.isConnected)restore();return;}
    restore();
  });
  const stop=()=>{
    if(stopped)return;stopped=true;observer.disconnect();
    content.removeEventListener('load',restore,true);
    for(const event of ['pointerdown','wheel','touchstart','keydown'])intentRoot.removeEventListener(event,stop,true);
    if(previous)view.style.setProperty('overflow-anchor',previous);else view.style.removeProperty('overflow-anchor');
  };
  view.style.setProperty('overflow-anchor','none');
  observer.observe(content);content.addEventListener('load',restore,true);
  for(const event of ['pointerdown','wheel','touchstart','keydown'])intentRoot.addEventListener(event,stop,{capture:true,passive:true});
  if(!initial)restore();
  return stop;
}

// A visible caret can fall out of view as earlier paragraphs wrap. Only follow
// a recent edit, never a reader who has already scrolled away from that edit.
// Reuse the editor's size observer. No geometry reads while typing or scrolling.
export function followTypedCaret(view: HTMLElement, editor: HTMLElement) {
  const events = new AbortController();
  let following = false;
  let frame = 0;
  function stop() {
    following = false;
    cancelAnimationFrame(frame);
    frame = 0;
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'focusout']) {
    view.addEventListener(event, stop, { capture: true, passive: true, signal: events.signal });
  }
  const reveal = () => {
    frame = 0;
    const selection = window.getSelection();
    if (!following || document.activeElement !== editor || !selection?.isCollapsed ||
        !selection.rangeCount || !editor.contains(selection.anchorNode)) return;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    const box = view.getBoundingClientRect();
    if (!caret.height || box.height < 48) return;
    const inset = Math.min(64, box.height * 0.18);
    if (caret.top >= box.top + inset && caret.bottom <= box.bottom - inset) return;
    view.scrollTop += (caret.top + caret.bottom - box.top - box.bottom) / 2;
  };
  return {
    edited() { following = true; },
    resized() { if (following && !frame) frame = requestAnimationFrame(reveal); },
    dispose() { stop(); events.abort(); },
  };
}
