import type { Chapter } from './chapter-match';

export type LinkSide = 'left' | 'right';
export const otherSide = (side: LinkSide): LinkSide =>
  side === 'left' ? 'right' : 'left';
export const chapterLine = 90;

// Use the same heading order as the outline. Cache nodes only, never pixel
// offsets. A font change, a fold or a newly rendered chunk can move a heading.
export function chapterTrack(root: HTMLElement, chapters: readonly Chapter[]) {
  const headings = root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6');
  const nodes = chapters.map((c) => headings[c.index]);
  const visible: number[] = [];
  nodes.forEach((h, i) => {
    if (h && !h.closest('[data-chapter-hidden="true"]')) visible.push(i);
  });
  const byIndex = new Map(visible.map((i, k) => [i, k]));
  function measure(view: HTMLElement) {
    const top = view.getBoundingClientRect().top;
    const max = Math.max(0, view.scrollHeight - view.clientHeight);
    const line = top + chapterLine;
    function start(k: number) {
      if (k === 0) return 0;
      if (k >= visible.length) return max;
      return Math.max(
        0,
        view.scrollTop + nodes[visible[k]].getBoundingClientRect().top - line,
      );
    }
    function current(forcedIndex?: number) {
      if (!visible.length) return null;
      let low = 0,
        high = visible.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        const node = nodes[visible[mid]];
        const group = node.closest('.reading-chunk')?.getBoundingClientRect();
        // Don't force layout of distant content-visibility:auto groups.
        if (group && group.bottom <= line) low = mid;
        else if (
          (group && group.top > line) ||
          node.getBoundingClientRect().top > line
        )
          high = mid;
        else low = mid;
      }
      if (forcedIndex !== undefined) {
        const chapter = chapters.findLastIndex((h) => h.index <= forcedIndex);
        const k = byIndex.get(chapter);
        if (k !== undefined && (max - view.scrollTop < 1 || !max)) low = k;
      }
      const a = start(low),
        b = Math.min(max, start(low + 1));
      const fraction =
        b > a ? Math.max(0, Math.min(1, (view.scrollTop - a) / (b - a))) : 0;
      return { index: visible[low], fraction };
    }
    function target(index: number, fraction: number) {
      const k = byIndex.get(index);
      if (k === undefined) return null;
      const a = Math.min(max, start(k)),
        b = Math.min(max, start(k + 1));
      return a + (b - a) * fraction;
    }
    return { current, target };
  }
  return measure;
}
