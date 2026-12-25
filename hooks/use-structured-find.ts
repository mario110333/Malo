import { useEffect, useLayoutEffect, useRef } from 'react';
import { useWorkspaceFind } from '@/components/workspace-find-context';
import { findHighlightRules } from '@/lib/find-highlight';
import type { StructuredContent } from '@/lib/document-intelligence';
import { structuredFindText } from '@/lib/structured-find';
import { captureAnchor, storeAnchor, loadAnchor, restoreAnchor } from '@/lib/reading-anchor';
import { settleReadingNavigation } from '@/lib/reading-navigation';
import type { SearchMatch } from '@/lib/compact-search';
import type { BodyAdapter } from '@/components/workspace-find-types';

export function useStructuredFind(id: string, content: StructuredContent, pane: { current: HTMLElement | null }, beforeReveal: () => void, requestReplace?: BodyAdapter['requestReplace'], replacementUnavailable?: string) {
  const find = useWorkspaceFind();
  const before = useRef(beforeReveal);
  const replacement = useRef(requestReplace);
  useLayoutEffect(() => { before.current = beforeReveal; replacement.current = requestReplace; });
  const register = find?.register;
  useEffect(() => {
    if (!register || !id || !pane.current) return;
    const root = pane.current, projection = structuredFindText(content);
    let frame = 0, paintFrame = 0, stop: (() => void) | undefined;
    let matches: SearchMatch[] = [], current: SearchMatch | null = null;
    const key = `workspace-find-${id}`;
    const sheet = document.createElement('style');
    sheet.textContent = findHighlightRules(key);
    document.head.append(sheet);
    const blockElement = (id: string) => root.querySelector<HTMLElement>(`[data-structured-block="${CSS.escape(id)}"]`);
    const blockOffsets = new Map(projection.blocks.map(block => [block.id, block.from]));
    const blockAt = (offset: number, ending = false) => {
      let low = 0, high = projection.blocks.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (ending ? projection.blocks[mid].to < offset : projection.blocks[mid].to <= offset) low = mid + 1;
        else high = mid;
      }
      return projection.blocks[low];
    };
    const range = (match: SearchMatch) => {
      const block = blockAt(match.from);
      const end = blockAt(match.to, true);
      if (!block || !end) return null;
      const a = blockElement(block.id), b = blockElement(end.id);
      if (!a || !b) return null;
      const result = document.createRange();
      // Atoms render previews; their exact search value is still the model's literal value.
      const locate = (element: HTMLElement, offset: number): [Node, number] | null => {
        if (element.matches('.structured-formula,figure')) return null;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const size = node.textContent?.length ?? 0;
          if (offset <= size) return [node, offset];
          offset -= size;
        }
        return null;
      };
      const start = locate(a, match.from - block.from), finish = locate(b, match.to - end.from);
      if (start && finish) { result.setStart(...start); result.setEnd(...finish); }
      else { result.setStartBefore(a); result.setEndAfter(b); }
      return result;
    };
    const paint = () => {
      paintFrame = 0;
      if (!('highlights' in CSS)) return;
      const visible: Range[] = [], bounds = root.getBoundingClientRect();
      if (matches.length && root.clientHeight) {
        const first = captureAnchor(root)?.node;
        const id = (first instanceof Element ? first : first?.parentElement)?.closest<HTMLElement>('[data-structured-block]')?.dataset.structuredBlock;
        const from = id ? blockOffsets.get(id) ?? 0 : 0;
        let low = 0, high = matches.length;
        while (low < high) { const mid = (low + high) >>> 1; if (matches[mid].to < from) low = mid + 1; else high = mid; }
        for (let at = low; at < matches.length && visible.length < 512; at++) {
          const found = range(matches[at]);
          if (!found) continue;
          const box = found.getBoundingClientRect();
          if (box.top > bounds.bottom) break;
          if (box.bottom >= bounds.top) visible.push(found);
        }
      }
      CSS.highlights.set(key, new Highlight(...visible));
      const selected = current && range(current);
      CSS.highlights.set(`${key}-current`, new Highlight(...selected ? [selected] : []));
    };
    const requestPaint = () => { if (!paintFrame) paintFrame = requestAnimationFrame(paint); };
    root.addEventListener('scroll', requestPaint, { passive: true });
    const dispose = register(id, 'body', {
      requestReplace: (...args) => replacement.current?.(...args) ?? false,
      replacementUnavailable,
      text: () => projection.text,
      chapters: () => content.blocks.filter(block => block.kind === 'heading').map(block => ({ title: 'text' in block ? block.text : '', from: projection.blocks.find(item => item.id === block.id)?.from ?? 0 })),
      view: () => root,
      anchor: () => projection.blocks.find(block => (blockElement(block.id)?.getBoundingClientRect().bottom ?? 0) > root.getBoundingClientRect().top + 48)?.from ?? 0,
      capture: () => ({ version: projection.text, offset: 0, quote: '', top: root.scrollTop, anchor: storeAnchor(root, captureAnchor(root, 48)) }),
      restore: saved => {
        before.current();
        const anchor = loadAnchor(root, saved.anchor);
        if (!anchor && saved.version !== projection.text) return false;
        frame = requestAnimationFrame(() => {
          if (anchor?.node.parentElement) stop = settleReadingNavigation(root, anchor.node.parentElement, () => restoreAnchor(root, anchor), { recordReturn: false });
          else root.scrollTop = saved.top;
        });
        return true;
      },
      highlight: (next, selected) => { matches = next; current = selected; requestPaint(); },
      reveal: (match, recordReturn = true) => {
        before.current();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const selected = range(match), target = selected?.startContainer instanceof Element ? selected.startContainer : selected?.startContainer.parentElement;
          if (!target) return;
          stop = settleReadingNavigation(root, target, () => {
            const hit = selected!.getBoundingClientRect(), bounds = root.getBoundingClientRect();
            root.scrollTop += hit.top - bounds.top - bounds.height * 0.35;
          }, { recordReturn });
        });
      },
    });
    return () => { dispose(); stop?.(); cancelAnimationFrame(frame); cancelAnimationFrame(paintFrame); root.removeEventListener('scroll', requestPaint); sheet.remove(); CSS.highlights?.delete(key); CSS.highlights?.delete(`${key}-current`); };
  }, [id, content, pane, register, replacementUnavailable]);
}
