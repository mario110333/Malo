import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { annotationColorValue, annotationTextColor, highlightCoverage, type Annotation, type AnnotationColor, type TextAnchor } from '@/lib/annotations';
import { changeHtmlHighlight, htmlSelectionAnchor, resolveHtmlAnnotation, type HtmlAnnotationState } from '@/lib/html-library-reading';
import { htmlTextRange } from '@/lib/html-reader-content';
import type { AnnotationReading } from '@/lib/html-library-reading';
import { validHtmlReadingSelection } from '@/lib/html-reading-bridge';
import { useAnnotationAuthor } from '@/components/annotation-workspace';

const EMPTY: Annotation[] = [];
export function useHtmlAnnotations(options: {
  session?: AnnotationReading; documentId: string; locked: boolean; host: RefObject<HTMLElement | null>;
  annotations?: Annotation[]; onChange?: Dispatch<SetStateAction<Annotation[]>>;
  trackSelection?: boolean;
  onState?: (state: HtmlAnnotationState | null) => void;
  reveal: (range: { from: number; to: number }) => void;
}) {
  const { session, documentId, host } = options, items = options.annotations ?? EMPTY;
  const author = useAnnotationAuthor();
  const current = useRef(options), active = useRef(true);
  useLayoutEffect(() => { current.current = options; });
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const [selected, setSelected] = useState<{ value: { from: number; to: number; quote: string }; anchor: TextAnchor | null; range: Range } | null>(null);
  useEffect(() => {
    if (!selected) return;
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('.selection-bubble,.annotation-color-menu,.comment-composer')) setSelected(null);
    };
    const timer = setTimeout(() => { if (!document.querySelector('.comment-composer[open],.annotation-color-menu:popover-open')) setSelected(null); }, 10_000);
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismiss, true);
    return () => { clearTimeout(timer); document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismiss, true); };
  }, [selected]);
  const owned = useMemo(() => items.filter(item => item.documentId === documentId), [items, documentId]);
  useEffect(() => {
    if (!session) return;
    const root = host.current?.querySelector<HTMLElement>('.html-reader-body');
    if (!root) return;
    const unresolved = new Set<string>(), ranges = new Map<string, { from: number; to: number }>();
    const groups = new Map<string, Range[]>(), namespace = `html-annotations-${documentId}`;
    for (const item of owned) {
      const from = resolveHtmlAnnotation(session, item.anchor), to = from === null ? 0 : from + item.anchor.quote.length;
      const range = from === null ? null : htmlTextRange(root, session.content, from, to);
      if (from === null || !range) { unresolved.add(item.id); continue; }
      ranges.set(item.id, { from, to });
      const color = item.kind === 'comment' ? 'comments' : item.color;
      const group = groups.get(color) ?? []; group.push(range); groups.set(color, group);
    }
    const sheet = document.createElement('style'), names: string[] = [];
    if (CSS.highlights) {
      for (const [color, ranges] of groups) {
        const name = `${namespace}-${names.length}`; names.push(name);
        CSS.highlights.set(name, new Highlight(...ranges));
        sheet.textContent += `::highlight(${CSS.escape(name)}){${color === 'comments' ? 'text-decoration:underline dotted var(--primary)' : `background:${annotationColorValue(color)};color:${annotationTextColor(color)}`}}`;
      }
      document.head.append(sheet);
    }
    current.current.onState?.({ documentId, byteVersion: session.source.byteVersion, unresolved,
      jump: id => { const range = ranges.get(id); if (active.current && range) current.current.reveal(range); } });
    return () => { names.forEach(name => CSS.highlights?.delete(name)); sheet.remove(); current.current.onState?.(null); };
  }, [session, owned, host, documentId]);

  const onSelection = (value: { from: number; to: number; quote: string } | null) => {
    if (!session || current.current.trackSelection === false) return;
    if (!value) {
      if (!document.querySelector('.comment-composer[open],.annotation-color-menu:popover-open')) setSelected(null);
      return;
    }
    const selection = document.getSelection();
    if (!selection?.rangeCount || !host.current?.querySelector('.html-reader-body')?.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    try {
      if (!validHtmlReadingSelection(session, value)) { setSelected(null); return; }
      const anchor = value.quote.length <= 5000 && !current.current.locked && current.current.onChange ? htmlSelectionAnchor(session, value) : null;
      setSelected({ value: { from: value.from, to: value.to, quote: value.quote }, anchor, range: selection.getRangeAt(0).cloneRange() });
    }
    catch { setSelected(null); }
  };
  const writable = () => !!session && current.current.session===session && active.current && !current.current.locked && !!current.current.onChange && !!selected?.anchor;
  const highlight = (color: AnnotationColor | null, mode: 'toggle' | 'set' = 'toggle') => {
    if (!writable()) return;
    current.current.onChange!(items => active.current && !current.current.locked ? changeHtmlHighlight(items, documentId, session!, selected!.anchor!, color, mode) : items);
  };
  const comment = (note: string) => {
    if (!writable() || !note.trim()) return;
    const item: Annotation = { id: crypto.randomUUID(), documentId, anchor: selected!.anchor!, color: 'yellow', kind: 'comment', noteOrigin:'human', note: note.trim(), createdAt: Date.now(), ...(author && {author}) };
    current.current.onChange!(items => active.current && !current.current.locked ? [...items, item] : items);
  };
  const coverage = selected?.anchor && session ? highlightCoverage(owned.filter(item => resolveHtmlAnnotation(session, item.anchor) !== null), documentId, selected.anchor) : { any: false, color: null };
  const visible = selected && host.current?.contains(selected.range.startContainer) ? selected : null;
  return { selected:visible, onSelection, highlight, comment, coverage };
}
