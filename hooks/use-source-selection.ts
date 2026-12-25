import { isCompositionKey } from '@/lib/keyboard-composition';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { EditorActions } from '@/components/markdown-editor';

export type SourceRange = { from: number; to: number; head?: number };
type Entry = SourceRange & {
  element: HTMLElement;
  text?: Text;
  offsets?: number[][];
};
const ignoreSelection = () => {};
export function useSourceSelection(
  reader: RefObject<HTMLElement | null>,
  editor: RefObject<EditorActions | null>,
  source: string,
  html: string,
  enabled: boolean,
  autoReveal: boolean,
  documentId: string,
  beforeReveal?: (side: 'editor' | 'reader') => void,
) {
  const update = useRef<(range: SourceRange | null) => void>(ignoreSelection);
  const latest = useRef<SourceRange | null>(null);
  const previousDocument = useRef(documentId);
  const before = useRef(beforeReveal);
  useLayoutEffect(() => {
    before.current = beforeReveal;
  }, [beforeReveal]);
  useLayoutEffect(() => {
    if (previousDocument.current !== documentId) {
      latest.current = null;
      previousDocument.current = documentId;
    }
    const root = reader.current,
      editorApi = editor.current;
    if (!enabled || !root) {
      latest.current = null;
      editor.current?.markRange(null);
      update.current = ignoreSelection;
      return;
    }
    const starts = [0];
    const normalized = source.replace(/\r\n?/g, '\n');
    for (let i = 0; i < normalized.length; i++)
      if (normalized[i] === '\n') starts.push(i + 1);
    const entries: Entry[] = [
      ...root.querySelectorAll<HTMLElement>('[data-source-from]'),
    ]
      .map((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        return {
          element,
          from: Number(element.dataset.sourceFrom),
          to: Number(element.dataset.sourceTo),
          text: walker.nextNode() as Text,
          offsets: element.dataset.sourceOffsets
            ?.split(',')
            .map((pair) => pair.split(':').map(Number)),
        };
      })
      .sort((a, b) => a.from - b.from);
    const byElement = new Map(entries.map((item) => [item.element, item]));
    const blocks: Entry[] = [
      ...root.querySelectorAll<HTMLElement>('[data-source-line]'),
    ]
      .filter((element) => !element.querySelector('[data-source-line]'))
      .map((element) => ({
        element,
        from: starts[Number(element.dataset.sourceLine) - 1] ?? 0,
        to: starts[Number(element.dataset.sourceEnd)] ?? normalized.length,
      }));
    let frame = 0,
      disposed = false;
    let marked: HTMLElement[] = [];
    let visibleRanges: Range[] = [];
    const clear = () => {
      const group = CSS.highlights.get('source-selection');
      if(group) {
        for(const range of visibleRanges) group.delete(range);
        if(!group.size) CSS.highlights.delete('source-selection');
      }
      root.removeAttribute('data-coarse-selection');
      marked.forEach((el) => el.classList.remove('source-block-selection','source-range-line'));
      marked = [];
    };
    const show = (range: SourceRange | null) => {
      clear();
      visibleRanges = [];
      if (!range || range.from === range.to) return;
      const ranges: Range[] = [];
      let low = 0,
        high = entries.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (entries[mid].to <= range.from) low = mid + 1;
        else high = mid;
      }
      for (let i = low; i < entries.length && entries[i].from < range.to; i++) {
        if (ranges.length === 200) {
          ranges.length = 0;
          break;
        }
        const entry = entries[i];
        if (!entry.text) continue;
        const from = entry.offsets
          ? entry.offsets.findIndex((pair) => pair[1] > range.from)
          : Math.max(0, range.from - entry.from);
        let to = entry.offsets
          ? entry.offsets.findIndex((pair) => pair[0] >= range.to)
          : Math.min(entry.text.length, range.to - entry.from);
        if (to < 0) to = entry.text.length;
        if (from < 0 || to <= from) continue;
        const dom = document.createRange();
        dom.setStart(entry.text, Math.min(from, entry.text.length));
        dom.setEnd(entry.text, Math.min(to, entry.text.length));
        ranges.push(dom);
      }
      visibleRanges = ranges;
      if (ranges.length) {
        const group=CSS.highlights.get('source-selection') ?? new Highlight();
        const rows = new Set<HTMLElement>();
        for (const selection of ranges) {
          group.add(selection);
          const row = selection.startContainer.parentElement?.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6');
          if (row && root.contains(row)) rows.add(row);
        }
        marked = [...rows];
        marked.forEach(el => el.classList.add('source-range-line'));
        CSS.highlights.set('source-selection', group);
      } else {
        const candidates = blocks.filter(
          (item) => item.to > range.from && item.from < range.to,
        );
        marked =
          candidates.length > 200
            ? [root.querySelector<HTMLElement>('article') ?? root]
            : candidates.map((item) => item.element);
        marked.forEach((el) => el.classList.add('source-block-selection'));
        if (marked.length) root.setAttribute('data-coarse-selection','true');
      }
    };
    update.current = (range) => {
      latest.current = range;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!disposed) show(range);
      });
    };
    const boundary = (
      node: Node,
      offset: number,
      end: boolean,
    ): number | null => {
      if (node instanceof Element && node.childNodes.length) {
        const child = node.childNodes[end && offset > 0 ? offset - 1 : offset];
        if (child) {
          const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
          let text = child instanceof Text ? child : walker.nextNode();
          if (end && offset > 0) {
            let next: Node | null;
            while ((next = walker.nextNode())) text = next;
          }
          if (text instanceof Text)
            return boundary(text, end && offset > 0 ? text.length : 0, end);
        }
      }
      const element = (
        node instanceof Element ? node : node.parentElement
      )?.closest<HTMLElement>('[data-source-from]');
      const entry = element ? byElement.get(element) : undefined;
      if (entry?.text) {
        const r = document.createRange();
        r.selectNodeContents(element!);
        try {
          r.setEnd(node, offset);
        } catch {
          return null;
        }
        const at = r.toString().length;
        if (entry.offsets)
          return end && at > 0
            ? (entry.offsets[at - 1]?.[1] ?? entry.to)
            : (entry.offsets[at]?.[0] ?? entry.to);
        return Math.min(entry.to, entry.from + at);
      }
      const block = (
        node instanceof Element ? node : node.parentElement
      )?.closest<HTMLElement>('[data-source-line]');
      if (!block) return null;
      return end
        ? (starts[Number(block.dataset.sourceEnd)] ?? normalized.length)
        : (starts[Number(block.dataset.sourceLine) - 1] ?? 0);
    };
    const selection = () => {
      const native = window.getSelection();
      if (!native?.rangeCount || native.isCollapsed) {
        if (
          !document.activeElement?.closest(
            '.cm-editor,.selection-bubble,.annotation-color-menu,.malo-tools,.preview-object-head,.source-compact-tabs,.compare-source-tabs',
          )
        ) {
          editor.current?.markRange(null);
          clear();
        }
        return;
      }
      const range = native.getRangeAt(0);
      if (
        !root.contains(range.startContainer) ||
        !root.contains(range.endContainer)
      )
        return;
      const from = boundary(range.startContainer, range.startOffset, false),
        to = boundary(range.endContainer, range.endOffset, true);
      if (from !== null && to !== null) {
        clear();
        editor.current?.markRange({
          from,
          to,
          head: native.direction === 'backward' ? from : to,
        });
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(selection);
    };
    const finish = (event: Event) => {
      if (
        !autoReveal ||
        (event instanceof KeyboardEvent &&
          (isCompositionKey(event) ||
            event.shiftKey ||
            ![
              'Shift',
              'ArrowLeft',
              'ArrowRight',
              'ArrowUp',
              'ArrowDown',
              'Home',
              'End',
            ].includes(event.key)))
      )
        return;
      const native = window.getSelection();
      if (
        native?.anchorNode &&
        root.contains(native.anchorNode) &&
        !native.isCollapsed
      ) {
        selection();
        before.current?.('editor');
        editor.current?.revealMark();
      } else if (
        latest.current &&
        (!event || (event.target as Element | null)?.closest('.cm-editor'))
      ) {
        show(latest.current);
        const entry =
          entries.find(
            (item) =>
              item.to > latest.current!.from && item.from < latest.current!.to,
          ) ||
          blocks.find(
            (item) =>
              item.to > latest.current!.from && item.from < latest.current!.to,
          );
        if (entry) {
          const view = root.getBoundingClientRect();
          const first = visibleRanges[0]?.getBoundingClientRect(),
            last = visibleRanges.at(-1)?.getBoundingClientRect();
          const rect =
            first && last && last.bottom - first.top <= view.height * 0.6
              ? { top: first.top, bottom: last.bottom }
              : ((latest.current.head === latest.current.from ? first : last) ??
                entry.element.getBoundingClientRect());
          if (
            rect.top < view.top + view.height * 0.2 ||
            rect.bottom > view.bottom - view.height * 0.2
          ) {
            before.current?.('reader');
            root.scrollTop +=
              (rect.top + rect.bottom) / 2 - view.top - view.height * 0.4;
          }
        }
      }
    };
    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointerup', finish);
    document.addEventListener('keyup', finish);
    // The selection may predate the preview, or have changed during rendering.
    // Read from this document's live editor once the destination exists.
    latest.current=editorApi?.selectedRange(documentId) ?? null;
    show(latest.current);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      clear();
      editorApi?.markRange(null);
      update.current = ignoreSelection;
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('keyup', finish);
    };
  }, [reader, editor, source, html, enabled, autoReveal, documentId]);
  return {
    onSelection: (range: SourceRange | null) => update.current(range),
  };
}
