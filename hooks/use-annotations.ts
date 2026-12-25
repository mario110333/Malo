import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from 'react';
import { ANNOTATION_QUOTE_LIMIT, createTextAnchor, changeHighlight, highlightCoverage, annotationColorValue, annotationTextColor, annotationText, annotationTextCache, anchorFromSelection, rememberReadingSelection, forgetReadingSelection, resolveAnnotationRange, type Annotation, type TextAnchor, type AnnotationColor } from '@/lib/annotations';
import { bindAnnotationMarkers } from '@/lib/annotation-markers';
import { annotationSource } from '@/lib/annotation-source';
import { readingFormat, type SelectionFormat } from '@/lib/selection-format';
import { settleReadingNavigation } from '@/lib/reading-navigation';
import { isNativeEntranceCovered } from '@/lib/startup-feedback';

export type PlainBodySelection = { documentId: string; article: HTMLElement; range: Range; text: string };
export type AnnotationOption = { anchor: TextAnchor; apply: () => boolean };
export type AnnotationNavigation = { documentId: string; unresolved: Set<string>; jump: (id: string) => void; relink?: (id: string, fromSelection:boolean) => AnnotationOption[] };
const bodyControls = 'button:not(.chapter-fold-toggle),input,textarea,select,[role=button]:not(.chapter-fold-toggle),[data-reader-tool]:not(.chapter-fold-toggle):not(.chapter-fold-label)';

export function useAnnotations(reader: RefObject<HTMLElement | null>, html: string, documentId: string, items: Annotation[], namespace = 'moon', setItems?: Dispatch<SetStateAction<Annotation[]>>, trackSelection = true,
  openThread?: (id:string)=>void, label='查看批注', onLocated?: (view:HTMLElement, documentId:string)=>void, source?: string) {
  const capture = useMemo(() => annotationSource(documentId, source), [documentId, source]);
  const open = useEffectEvent((id:string)=>openThread?.(id));
  const hasThread=!!openThread;
  const [selection, setSelection] = useState<{ documentId: string; anchor: TextAnchor; format: SelectionFormat } | null>(null);
  const [plainSelection,setPlainSelection] = useState<PlainBodySelection|null>(null);
  const [unresolved, setUnresolved] = useState<Set<string>>(new Set());
  const currentSelection=useEffectEvent(()=>selection);
  const ranges = useRef(new Map<string, Range>());
  const stopNavigation = useRef<(() => void) | undefined>(undefined);
  const held = useRef(false);
  const [retainedRange,setRetainedRange] = useState<Range | null>(null);
  const [coverage,setCoverage]=useState<{any:boolean;color:AnnotationColor|null}>({any:false,color:null});
  const [history,setHistory]=useState<{before:Annotation[];after:Annotation[];label:string}|null>(null);
  const clearSession = () => { held.current=false; setHistory(null); setRetainedRange(null); setSelection(null);setPlainSelection(null);setCoverage({any:false,color:null}); };
  useEffect(() => { held.current=false; let active=true; queueMicrotask(()=>{if(active){setHistory(null);setRetainedRange(null);setSelection(null);setPlainSelection(null);}}); return ()=>{active=false;}; }, [html,documentId]);
  useEffect(() => {
    if (!retainedRange) return;
    const dismiss=(event:Event)=>{if(!(event.target instanceof Element)||!event.target.closest('.selection-bubble,.annotation-color-menu,.comment-composer,.comment-guard,.settings-window'))clearSession();};
    const timer=setTimeout(()=>{if(!document.querySelector('.comment-composer[open],.annotation-color-menu:popover-open,.settings-window[open]'))clearSession();},10000);
    document.addEventListener('pointerdown',dismiss,true);document.addEventListener('keydown',dismiss,true);
    return ()=>{clearTimeout(timer);document.removeEventListener('pointerdown',dismiss,true);document.removeEventListener('keydown',dismiss,true);};
  },[retainedRange]);
  function highlight(color:AnnotationColor|null,collapse?:()=>void,mode:'toggle'|'set'='toggle') {
    const article=reader.current?.querySelector<HTMLElement>('.ProseMirror,article');
    if(!selection || selection.documentId!==documentId || !article || !setItems)return;
    const model=annotationText(article),resolved=resolveAnnotationRange(model,selection.anchor);
    if(!resolved)return;
    const changed=changeHighlight(items,documentId,selection.anchor,color,model,mode);
    if(changed===items)return;
    const oldSet=new Set(items);
    // Cutting an existing highlight creates new ranges with their own offsets.
    const next=changed.map(item=>oldSet.has(item)||item.anchor===selection.anchor ? item : {...item,anchor:capture(item.anchor)});
    const nextSet=new Set(next);
    const before=items.filter(item=>!nextSet.has(item)),after=next.filter(item=>!oldSet.has(item));
    const nextCoverage=highlightCoverage(next,documentId,selection.anchor,model);
    setHistory({before,after,label:!nextCoverage.any?'恢复高亮':coverage.any?'撤销改色':'撤销添加高亮'});
    held.current=true;setRetainedRange(resolved);setCoverage(nextCoverage);
    setItems(previous=>previous===items?next:previous);
    if(collapse)collapse();else window.getSelection()?.removeAllRanges();
  }
  function undoHighlight(){
    if(!setItems||!history)return;
    const afterIds=new Set(history.after.map(item=>item.id));
    setItems(previous=>history.after.every(item=>previous.includes(item))&&history.before.every(item=>afterIds.has(item.id)||!previous.some(current=>current.id===item.id))?[...previous.filter(item=>!afterIds.has(item.id)),...history.before]:previous);
    setHistory(null);
  }
  useEffect(() => {
    if (!trackSelection) return;
    const article = reader.current?.querySelector<HTMLElement>('article') ?? reader.current?.querySelector<HTMLElement>('.ProseMirror');
    if (!article) return;
    // A comparison pane sees the visual editor's outer article. Keep its
    // annotation navigation, but let the editor's own hook handle selection.
    const ownsSelection = !article.matches('article.visual-document');
    const { read: getModel, clear: clearModel } = annotationTextCache(article);
    const missing = new Set<string>();
    const resolved = new Map<string, Range>();
    const colors = new Map<AnnotationColor, Highlight>();
    const comments = new Highlight();
    for (const item of items) {
      if (item.documentId !== documentId) continue;
      // A saved highlight can reuse the selection's anchor. Release its reading text.
      forgetReadingSelection(item.anchor);
      const model = getModel();
      const range = resolveAnnotationRange(model, item.anchor);
      if (range) { resolved.set(item.id, range); if (item.kind === 'comment') { if (!item.resolved) comments.add(range); } else { if (!colors.has(item.color)) colors.set(item.color, new Highlight()); colors.get(item.color)!.add(range); } }
      else missing.add(item.id);
    }
    ranges.current = resolved;
    const unbind=hasThread ? bindAnnotationMarkers(article,resolved,items,id=>open(id),label) : undefined;
    const highlightName = (color: string) => `${namespace}-${color.replace('#', 'custom-')}`;
    // Most reading surfaces have no annotations. Avoid invalidating the whole
    // document's styles before the newly mounted panes measure their layout.
    const style = colors.size || comments.size ? document.createElement('style') : null;
    if (style) {
      style.textContent = [...colors.keys()].map(color => `::highlight(${highlightName(color)}) { background-color: ${annotationColorValue(color)}; color: ${annotationTextColor(color)}; text-decoration: underline ${annotationColorValue(color)}; }`).join('\n');
      if (comments.size) {
        style.textContent += `::highlight(${namespace}-comments) { text-decoration: underline 2px solid var(--comment-line, var(--primary)); }`;
        CSS.highlights.set(`${namespace}-comments`, comments);
      }
      document.head.append(style);
      colors.forEach((highlight, color) => CSS.highlights.set(highlightName(color), highlight));
    }
    let disposed = false;
    let selecting = false;
    const reading = !article.matches('.ProseMirror');
    const markOverlap = (range?: Range) => {
      if (!comments.size) return;
      let overlaps = false;
      if (range) for (const note of comments) {
        if (note instanceof Range && range.compareBoundaryPoints(Range.START_TO_END,note) > 0 &&
            range.compareBoundaryPoints(Range.END_TO_START,note) < 0) {
          overlaps = true;
          break;
        }
      }
      article.toggleAttribute('data-selection-on-comment',overlaps);
    };
    const selected = () => {
      if (selecting) return;
      const savedSelection=currentSelection();
      if (document.activeElement?.closest('.comment-composer,.comment-guard,.settings-window')) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) { markOverlap(); setPlainSelection(null); if(!held.current){if(savedSelection){setSelection(null);setCoverage({any:false,color:null});}}else if(savedSelection)setCoverage(highlightCoverage(items,documentId,savedSelection.anchor,getModel())); return; }
      const range = selection.getRangeAt(0);
      const owned = article.contains(range.commonAncestorContainer);
      markOverlap(owned ? range : undefined);
      if (!owned) setPlainSelection(null);
      if (!owned && !savedSelection) return;
      let text = owned ? selection.toString() : '';
      const selectedAnchor = text && text.length <= ANNOTATION_QUOTE_LIMIT ? anchorFromSelection(article, range, getModel()) : null;
      const anchor = selectedAnchor && capture(selectedAnchor);
      if(owned && reading && !anchor && text.trim()){
        const common=range.commonAncestorContainer;
        const parent=common.nodeType===Node.ELEMENT_NODE ? common as Element : common.parentElement;
        const endpointControl=(node:Node)=>(node instanceof Element?node:node.parentElement)?.closest(bodyControls);
        const controls=parent?.closest(bodyControls)||endpointControl(range.startContainer)||endpointControl(range.endContainer);
        if(!controls && common.nodeType===Node.ELEMENT_NODE && text.length<=12_000){
          const fragment=range.cloneContents();
          const tools=fragment.querySelectorAll(bodyControls);
          // Icon-only controls add no text. Keep the browser's actual line
          // breaks across paragraphs and code instead of joining DOM nodes.
          if([...tools].some(tool=>tool.textContent?.trim())){
            tools.forEach(tool=>tool.remove());
            text=fragment.textContent??'';
          }
        }
        setPlainSelection(controls || !text.trim() ? null : {documentId,article,range:range.cloneRange(),text});
      }else setPlainSelection(null);
      if(anchor && held.current){held.current=false;setHistory(null);setRetainedRange(null);}
      if (reading && anchor) rememberReadingSelection(anchor, documentId, getModel().text, selection.direction === 'backward');
      setSelection(anchor ? { documentId, anchor, format: readingFormat(range) } : null);
      setCoverage(anchor?highlightCoverage(items,documentId,anchor,getModel()):{any:false,color:null});
    };
    // The toolbar is hidden during a drag. Sample the finished range once,
    // including a pointer released outside the paragraph or reading surface.
    const startDrag = (event:PointerEvent) => { selecting = event.button===0 && event.target instanceof Node && article.contains(event.target); };
    const startKeySelection = (event:KeyboardEvent) => {
      if(event.shiftKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key))selecting=true;
    };
    const finishSelection = () => { if(selecting){ selecting=false;selected(); } };
    if (ownsSelection) {
      article.addEventListener('pointerdown',startDrag,true);
      article.addEventListener('keydown',startKeySelection,true);
      window.addEventListener('pointerup',finishSelection,true);
      window.addEventListener('pointercancel',finishSelection,true);
      window.addEventListener('keyup',finishSelection,true);
      window.addEventListener('blur',finishSelection);
      document.addEventListener('selectionchange', selected);
    } else clearModel();
    // A selection can already exist when React installs this effect. Read it
    // after setup rather than clearing it and waiting for another DOM event.
    let selectionFrame = 0;
    queueMicrotask(() => { if (!disposed) {
      setUnresolved(previous => previous.size === missing.size && [...previous].every(id => missing.has(id)) ? previous : missing);
      // Selection.rangeCount can force layout of every restored paragraph.
      // Keep the listeners live, but sample the covered reader at frame time.
      if (ownsSelection) {
        if (isNativeEntranceCovered()) selectionFrame = requestAnimationFrame(selected);
        else selected();
      }
    } });
    return () => {
      disposed = true;
      if (selectionFrame) cancelAnimationFrame(selectionFrame);
      if (ownsSelection) article.removeAttribute('data-selection-on-comment');
      unbind?.();
      clearModel();
      article.removeEventListener('pointerdown',startDrag,true);
      article.removeEventListener('keydown',startKeySelection,true);
      window.removeEventListener('pointerup',finishSelection,true);
      window.removeEventListener('pointercancel',finishSelection,true);
      window.removeEventListener('keyup',finishSelection,true);
      window.removeEventListener('blur',finishSelection);
      stopNavigation.current?.(); stopNavigation.current = undefined; style?.remove();
      document.removeEventListener('selectionchange', selected);
      colors.forEach((_, color) => CSS.highlights.delete(highlightName(color)));
      if (comments.size) CSS.highlights.delete(`${namespace}-comments`);
      ranges.current.clear();
    };
  }, [reader, html, documentId, items, namespace, trackSelection, hasThread, label, capture]);
  const jump = useCallback((id: string) => {
    const range = ranges.current.get(id);
    const view = reader.current?.closest<HTMLElement>('.reader-scroll, .compare-scroll') ?? reader.current;
    if (!range || !view) return;
    const target = range.startContainer.parentElement;
    if (!target) return;
    stopNavigation.current = settleReadingNavigation(view, target, () => {
      const delta = range.getBoundingClientRect().top - view.getBoundingClientRect().top - 80;
      if (Math.abs(delta) > 0.5) view.scrollTop += delta;
    }, {
      initial: () => target.scrollIntoView({ block: 'center' }),
      ordinaryFrames: 1,
      // A comment card may reserve its column after the first scroll frame.
      settleLayout: hasThread && !view.hasAttribute('data-thread')
        && items.some(item => item.id === id && item.documentId === documentId && item.kind === 'comment'),
      onFinish: completed => { if (completed) onLocated?.(view, documentId); },
      isValid: () => ranges.current.get(id) === range && !range.collapsed
        && view.contains(range.startContainer) && view.contains(range.endContainer),
    });
  }, [reader, documentId, onLocated, hasThread, items]);
  const relink = useCallback((id:string,fromSelection:boolean):AnnotationOption[]=>{
    const article=reader.current?.querySelector<HTMLElement>('.ProseMirror,article');
    const item=items.find(note=>note.id===id&&note.documentId===documentId);
    if(!setItems || !article || !item || !unresolved.has(id))return [];
    const model=annotationText(article);
    const options:TextAnchor[]=[];
    if(fromSelection){
      const live=window.getSelection();
      if(live?.rangeCount && !live.isCollapsed && article.contains(live.getRangeAt(0).commonAncestorContainer)){
        const anchor=anchorFromSelection(article,live.getRangeAt(0),model);
        if(anchor)options.push(anchor);
      }
    }else{
      const quote=item.anchor.quote;
      for(let at=model.text.indexOf(quote);quote && at>=0 && options.length<20;at=model.text.indexOf(quote,at+1)){
        options.push(createTextAnchor(model.text,at,at+quote.length,model.fingerprint));
      }
    }
    // Undo checks identity to avoid overwriting a later relink. The confirmed
    // candidate and the stored anchor must be the same source-bound object.
    return options.map(capture).map(anchor=>({anchor,apply:()=>{
      if(!article.isConnected || !reader.current?.contains(article) || !article.getClientRects().length)return false;
      const latest=annotationText(article);
      if(latest.fingerprint!==anchor.fingerprint || latest.text.slice(anchor.start,anchor.start+anchor.quote.length)!==anchor.quote)return false;
      setItems(previous=>previous.map(note=>note.id===id && note.documentId===documentId && note.anchor===item.anchor
        ? {...note,anchor}:note));
      if(window.getSelection()?.rangeCount)window.getSelection()?.collapseToEnd();
      return true;
    }}));
  },[reader,documentId,setItems,unresolved,items,capture]);
  return { selection, plainSelection, unresolved, jump,
    relink: unresolved.size && setItems ? relink : undefined,
    highlight, retainedRange, undoHighlight, coverage, undoLabel:history?.label };
}
