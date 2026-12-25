import { isCompositionKey } from '@/lib/keyboard-composition';
import { useLayoutEffect, useRef } from 'react';
import { chosenChapter, type ChapterCommand, chapterScope, chaptersFromBlocks, chapterFolds, reconcileChapterFolds, setChapterFolds, subscribeChapterFolds, revealChapterBlock, focusChapter, restoreChapterFocus, restoreChapterReveals, requestChapterDelivery } from '@/lib/chapter-fold-state';

/** Reader DOM only. The visual editor uses decorations, never these DOM mutations. */
export function useReaderChapterFolds(ref: { current: HTMLElement | null }, documentId: string, version: string, enabled: boolean, context: string, t: (key: string) => string, sourceValue: string, ready: boolean, onFeedback: (message: string, origin?:Element) => void) {
  const latest = useRef({ sourceValue, ready });
  useLayoutEffect(() => { latest.current = { sourceValue, ready }; }, [sourceValue, ready]);
  useLayoutEffect(() => {
    const root = ref.current?.querySelector<HTMLElement>('article.markdown-body');
    if (!root || !enabled) return;
    const blocks = [...root.children] as HTMLElement[];
    const chapters = chaptersFromBlocks(blocks.map(block => ({ text: block.textContent ?? '', ...(/^H[1-6]$/.test(block.tagName) ? { title: block.textContent ?? '', level: Number(block.tagName[1]) } : {}) })));
    const scope = chapterScope(documentId, context), tools: HTMLElement[] = [], labels = new Map<HTMLElement, string | null>();
    let lastNavigation = -1;
    reconcileChapterFolds(scope, chapters, true);
    const buttons = new Map<string, { button: HTMLButtonElement; label: HTMLElement }>();
    for (const chapter of chapters) {
      if (!chapter.hasBody) continue;
      const heading = blocks[chapter.index];
      labels.set(heading, heading.getAttribute('aria-label')); heading.setAttribute('aria-label', chapter.title);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'chapter-fold-toggle'; button.dataset.readerTool = ''; button.dataset.chapterFold = '';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.6');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'm9 6 6 6-6 6'); svg.append(path); button.append(svg);
      const label = document.createElement('small'); label.className = 'chapter-fold-label'; label.dataset.readerTool = ''; label.textContent = t('正文已折叠');
      heading.prepend(button); heading.append(label); tools.push(button, label); buttons.set(chapter.key, { button, label });
      button.addEventListener('pointerdown', event => { event.stopPropagation(); event.preventDefault(); });
      button.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
      button.addEventListener('click', event => {
        event.stopPropagation(); const next = new Set(chapterFolds(scope));
        if (next.has(chapter.key)) next.delete(chapter.key);
        else {
          const selection = window.getSelection();
          if (selection?.rangeCount && !selection.isCollapsed && blocks.slice(chapter.index + 1, chapter.end).some(block => selection.getRangeAt(0).intersectsNode(block))) {
            onFeedback(t('选区包含本章正文，请先收起选区。'),button); return;
          }
          next.add(chapter.key);
        }
        const top = heading.getBoundingClientRect().top; setChapterFolds(scope, next);
        if (ref.current) ref.current.scrollTop += heading.getBoundingClientRect().top - top;
      });
    }
    const paint = () => {
      const folds = chapterFolds(scope), hidden = new Set<number>();
      for (const chapter of chapters) {
        const closed = folds.has(chapter.key), tool = buttons.get(chapter.key);
        if (tool) { tool.button.setAttribute('aria-expanded', String(!closed)); tool.button.setAttribute('aria-label', `${t(closed ? '展开章节' : '收起章节')} · ${chapter.title}`); tool.button.title = tool.button.getAttribute('aria-label')!; tool.label.textContent = t('正文已折叠'); tool.label.hidden = !closed; }
        if (closed) for (let index = chapter.index + 1; index < chapter.end; index++) hidden.add(index);
      }
      for (let index = 0; index < blocks.length; index++) {
        if (hidden.has(index)) blocks[index].dataset.chapterHidden = 'true'; else delete blocks[index].dataset.chapterHidden;
      }
    };
    const unsubscribe = subscribeChapterFolds(scope, paint); paint();
    const command = (event: Event) => {
      const detail = (event as CustomEvent<ChapterCommand>).detail;
      if (detail.scope !== scope) return;
      const selection = window.getSelection(), range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      const safe = chapters.filter(chapter => chapter.hasBody && !(range && blocks.slice(chapter.index + 1, chapter.end).some(block => range.intersectsNode(block))));
      const selected = selection?.anchorNode ? blocks.findIndex(block => block.contains(selection.anchorNode)) : -1;
      const threshold = ref.current!.getBoundingClientRect().top + 32;
      const visible = blocks.findIndex(block => block.dataset.chapterHidden !== 'true' && block.getBoundingClientRect().bottom >= threshold);
      const index = selected >= 0 ? selected : Math.max(0, visible);
      const chapter = chosenChapter(chapters,index,detail.target);
      if (detail.target && !chapter) {
        onFeedback(t('章节范围已变化，请重新选择章节导出。'),root);
        return;
      }
      if (detail.action === 'restore-focus') { restoreChapterFocus(scope); return; }
      if (detail.action === 'restore-navigation') { restoreChapterReveals(scope, chapters, index); return; }
      if (detail.action === 'focus-current' && chapter) { focusChapter(scope, chapters, chapter, new Set(chapters.filter(item => !safe.includes(item)).map(item => item.key))); return; }
      if ((detail.action === 'copy-current' || detail.action === 'export-current') && chapter) { requestChapterDelivery(scope, documentId, chapters, chapter, detail.action, { sourceLine: latest.current.ready ? Number(blocks[chapter.index].dataset.sourceLine) : 0, sourceValue: latest.current.sourceValue.replace(/\r\n|\r/g, '\n') }); return; }
      if (detail.action !== 'collapse-all' && detail.action !== 'expand-all') return;
      setChapterFolds(scope, detail.action === 'expand-all' ? new Set() : new Set(safe.map(chapter => chapter.key)));
    };
    const reveal = (event: Event) => {
      const target = (event as CustomEvent<{ target: Element }>).detail.target;
      const index = blocks.findIndex(block => block === target || block.contains(target));
      if (index >= 0) { lastNavigation = index; revealChapterBlock(scope, chapters, index); }
    };
    const link = (event: MouseEvent) => {
      const href = (event.target as Element).closest('a')?.getAttribute('href');
      if (!href?.startsWith('#')) return;
      let id = ''; try { id = decodeURIComponent(href.slice(1)); } catch { return; }
      const target = root.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
      if (target) reveal(new CustomEvent('malo-chapter-reveal', { detail: { target } }));
    };
    const selectAll = (event: KeyboardEvent) => {
      if (isCompositionKey(event)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') setChapterFolds(scope, new Set());
      if (!['Escape', 'ArrowLeft', 'ArrowRight'].includes(event.key) || event.defaultPrevented || event.shiftKey ||
          event.ctrlKey || event.metaKey || event.altKey || event.target !== root) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || !root.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
      event.preventDefault();
      if (event.key === 'ArrowLeft') selection.collapseToStart(); else selection.collapseToEnd();
    };
    const finishNavigation = () => { if (lastNavigation >= 0) restoreChapterReveals(scope, chapters, lastNavigation); };
    window.addEventListener('malo-chapter-navigation-end', finishNavigation);
    window.addEventListener('malo-chapter-command', command); root.addEventListener('malo-chapter-reveal', reveal); root.addEventListener('click', link, true); root.addEventListener('keydown', selectAll);
    return () => {
      unsubscribe(); window.removeEventListener('malo-chapter-command', command); root.removeEventListener('malo-chapter-reveal', reveal); root.removeEventListener('click', link, true); root.removeEventListener('keydown', selectAll);
      window.removeEventListener('malo-chapter-navigation-end', finishNavigation);
      for (const tool of tools) tool.remove(); for (const block of blocks) delete block.dataset.chapterHidden;
      for (const [heading, label] of labels) { if (label === null) heading.removeAttribute('aria-label'); else heading.setAttribute('aria-label', label); }
    };
  }, [ref, documentId, version, enabled, context, t, onFeedback]);
}
