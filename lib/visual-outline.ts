import type { TocItem } from './markdown';
import type { Node as ProseNode } from 'prosemirror-model';

/** Reuse the actual heading DOM instead of rendering a hidden Markdown preview. */
export function updateVisualOutline(
  root: HTMLElement,
  prefix = '',
  doc?: ProseNode,
): TocItem[] {
  const used = new Map<string, number>();
  const modelHeadings: ProseNode[] = [];
  doc?.descendants((node) => {
    if (node.type.name === 'heading') modelHeadings.push(node);
    return node.type.name !== 'preserved_block';
  });
  const headings = [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')];
  let modelIndex = 0;
  return headings.map((heading) => {
    const modelHeading = heading.closest('.preserved-markdown')
      ? undefined
      : modelHeadings[modelIndex++];
    let title = modelHeading?.textContent;
    if (title === undefined) {
      const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
      const parts: string[] = [];
      let node: Node | null;
      while ((node = walker.nextNode()))
        if (!node.parentElement?.closest('[data-reader-tool]'))
          parts.push(node.textContent ?? '');
      title = parts.join('');
    }
    const base =
      title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '') || 'section';
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const id = count === 1 ? base : `${base}-${count}`;
    heading.id = prefix + id;
    return { id, title, level: Number(heading.tagName.slice(1)) };
  });
}
