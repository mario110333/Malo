import { cancelReadingNavigation, scrollReadingTarget, settleReadingNavigation } from './reading-navigation';
import type { ScrollTail } from './source-viewport';
import { revealFoldedElement } from './chapter-fold-state';

export type PreviewBlock = { element: HTMLElement; start: number; end: number };

export type ReadingCitation = {
  href: string;
  occurrence?: number;
  total?: number;
  label: string;
  passage?: string;
};

// The same quotation can occur in another paragraph. Only a verified source
// line may supply the rendered match, and ambiguous matches stay unmarked.
function passageAt(reader: HTMLElement, line: number, phrase: string) {
  const block = previewBlocks(reader).find(b => b.start <= line && b.end >= line);
  if (!block) return;
  const texts = document.createTreeWalker(block.element, NodeFilter.SHOW_TEXT);
  let hit: { target: HTMLElement; range: Range } | undefined;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = node.textContent ?? '';
    const start = text.indexOf(phrase);
    if (start < 0 || node.parentElement?.closest('button,[aria-hidden="true"],annotation')) continue;
    const target = node.parentElement?.closest<HTMLElement>('[data-source-line][data-source-end]');
    if (!target || Number(target.dataset.sourceLine) > line || Number(target.dataset.sourceEnd) < line) continue;
    if (hit || text.indexOf(phrase, start + 1) >= 0) return;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + phrase.length);
    hit = { target, range };
  }
  return hit;
}

function centerPassage(view: HTMLElement, target: HTMLElement, range: Range) {
  settleReadingNavigation(view, target, () => {
    if (!view.contains(range.startContainer)) return;
    const box = range.getBoundingClientRect(), reader = view.getBoundingClientRect();
    if (box.height > 0) view.scrollTop += (box.top + box.bottom - reader.top - reader.bottom) / 2;
  }, { recordReturn: false });
}

/** A physical Markdown line may share one rendered paragraph with many
 * occurrences of the same link. Never approximate an occurrence by height. */
export function revealCitation(reader: HTMLElement, line: number, cite: ReadingCitation) {
  let target: HTMLElement | null = null;
  const passage = !cite.href && cite.passage ? passageAt(reader, line, cite.passage) : undefined;
  if (cite.passage && !cite.href) {
    target = passage?.target ?? null;
  } else if (cite.href && cite.occurrence !== undefined) {
    const selector = 'article a[href="' + CSS.escape(cite.href) + '"][data-link-occurrence="' + cite.occurrence + '"]';
    const links = reader.querySelectorAll<HTMLAnchorElement>(selector);
    const link = links[0];
    const row = link?.closest<HTMLElement>('[data-source-line][data-source-end]');
    if (
      links.length === 1 && row && Number(row.dataset.sourceLine) <= line && Number(row.dataset.sourceEnd) >= line &&
      Number(link.dataset.linkTotal) === cite.total &&
      (!cite.label || (link.textContent ?? '').trim().replace(/\s+/gu, ' ') === cite.label)
    ) target = link;
  } else if (!cite.href) {
    target = reader.querySelector<HTMLElement>(
      'article :is(h1,h2,h3,h4,h5,h6)[data-source-line="' + line + '"]',
    );
  }
  if (!target) return false;
  if (passage) centerPassage(reader, target, passage.range);
  else scrollReadingTarget(reader, target, 'center', false);
  const arrival = target;
  const temporary = !arrival.hasAttribute('tabindex') && arrival.tagName !== 'A';
  if (temporary) arrival.tabIndex = -1;
  arrival.dataset.citationArrival = 'true';
  const highlight = passage && typeof Highlight !== 'undefined' && CSS.highlights ? new Highlight(passage.range) : undefined;
  // A removed paragraph may never dispatch blur. Drop its registry entry on unmount.
  const removed = highlight ? new MutationObserver(() => {
    if (!arrival.isConnected || !arrival.contains(passage?.range.startContainer ?? null)) clear();
  }) : undefined;
  const clear = () => {
    removed?.disconnect();
    if (highlight && CSS.highlights.get('malo-arrival') === highlight) CSS.highlights.delete('malo-arrival');
    delete arrival.dataset.citationArrival;
    if (temporary) arrival.removeAttribute('tabindex');
  };
  arrival.focus({ preventScroll: true });
  if (document.activeElement !== arrival) { clear(); return false; }
  if (highlight) {
    CSS.highlights.set('malo-arrival', highlight);
    removed?.observe(reader.closest('.reader-shell') ?? reader, { childList: true, subtree: true });
  }
  arrival.addEventListener('blur', clear, { once: true });
  return true;
}

export function previewBlocks(reader: HTMLElement): PreviewBlock[] {
  return Array.from(reader.querySelectorAll<HTMLElement>('article > [data-source-line], article > .reading-chunk > [data-source-line]'), element => ({
    element, start: Number(element.dataset.sourceLine), end: Number(element.dataset.sourceEnd),
  }));
}

export function visiblePreviewLine(reader: HTMLElement, blocks: PreviewBlock[], offset = 20) {
  blocks = blocks.filter(block => !block.element.closest('[data-chapter-hidden="true"]'));
  const top = reader.getBoundingClientRect().top + offset;
  let low = 0, high = blocks.length - 1, match = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle].element.getBoundingClientRect().top <= top) { match = middle; low = middle + 1; }
    else high = middle - 1;
  }
  const block = blocks[match];
  if (!block) return 1;
  const box = block.element.getBoundingClientRect();
  const progress = Math.max(0, Math.min(1, (top - box.top) / Math.max(1, box.height)));
  return block.start + progress * Math.max(1, block.end - block.start + 1);
}

export function scrollPreviewToLine(reader: HTMLElement, blocks: PreviewBlock[], line: number, edge?: 'start' | 'end', settle = false, tail?: ScrollTail, recordReturn = true) {
  if (tail && edge !== 'start') { line = tail.line; edge = undefined; }
  if (!tail && !edge && line <= (blocks[0]?.start ?? 1)) edge = 'start';
  if (edge) { const target = edge === 'start' ? blocks[0] : blocks.at(-1); if (target) revealFoldedElement(target.element); cancelReadingNavigation(reader); reader.scrollTop = edge === 'start' ? 0 : reader.scrollHeight - reader.clientHeight; return; }
  let low = 0, high = blocks.length - 1, match = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (blocks[middle].start <= line) { match = middle; low = middle + 1; }
    else high = middle - 1;
  }
  const block = blocks[match];
  if (!block) return;
  revealFoldedElement(block.element);
  const progress = Math.max(0, Math.min(1, (line - block.start) / Math.max(1, block.end - block.start + 1)));
  const place = () => {
    const box = block.element.getBoundingClientRect();
    const maximum = Math.max(0, reader.scrollHeight - reader.clientHeight);
    const natural = reader.scrollTop + box.top - reader.getBoundingClientRect().top + box.height * progress - 20;
    const top = tail ? Math.max(0, Math.min(maximum, natural)) * (1 - tail.progress) + maximum * tail.progress : natural;
    reader.scrollTo({ top,
      behavior: 'instant' });
  };
  if (settle) settleReadingNavigation(reader, block.element, place, {recordReturn});
  else { cancelReadingNavigation(reader); place(); }
}
