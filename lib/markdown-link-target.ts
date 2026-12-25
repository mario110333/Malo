import MarkdownIt from 'markdown-it';
import type { markdownLanguage } from '@codemirror/lang-markdown';
export type LinkDescriptor = { href?: string; occurrence?: number; total?: number; position?: number; element?: Element };
export type MarkdownLinkRange = { from: number; to: number; before: string; href: string; label?: string; autolink?: boolean };

// Called only for an explicit editor/link command. The active source editor
// supplies its existing parser; following/hovering never loads an editor bundle.
export function markdownLinkRange(source: string, tree: ReturnType<typeof markdownLanguage.parser.parse>, descriptor: LinkDescriptor): MarkdownLinkRange | null {
  const md = new MarkdownIt(), env: { references?: Record<string, { href: string; title: string }> } = {};
  const validate = md.validateLink.bind(md);
  md.validateLink = href => /^file:\/\//i.test(href) || validate(href);
  md.parse(source, env);
  const result: (MarkdownLinkRange & { nodeFrom: number; nodeTo: number })[] = [];
  const cursor = tree.cursor();
  do {
    if (cursor.name !== 'Link' && cursor.name !== 'Autolink') continue;
    const node = cursor.node, url = node.getChild('URL');
    const marks = node.getChildren('LinkMark');
    const endLabel = marks.find(mark => source.slice(mark.from, mark.to) === ']');
    const label = endLabel ? source.slice(node.from + 1, endLabel.from) : '';
    let href: string | undefined;
    if (url) href = md.normalizeLink(md.utils.unescapeAll(source.slice(url.from, url.to).replace(/^<|>$/g, '')));
    else {
      const reference = node.getChild('LinkLabel');
      const key = md.utils.normalizeReference(reference ? source.slice(reference.from + 1, reference.to - 1) || label : label);
      href = env.references?.[key]?.href;
    }
    if (!href) continue;
    // An autolink's URL excludes its outer <>; replace the complete syntax.
    const target = cursor.name === 'Autolink' ? node : url ?? node;
    result.push({ from: target.from, to: target.to, before: source.slice(target.from, target.to), href, label: url ? undefined : label, autolink: cursor.name === 'Autolink', nodeFrom: node.from, nodeTo: node.to });
  } while (cursor.next());
  if (descriptor.position !== undefined) return result.find(link => link.nodeFrom <= descriptor.position! && link.nodeTo >= descriptor.position!) ?? null;
  const matches = result.filter(link => link.href === descriptor.href);
  if (descriptor.total !== undefined && matches.length !== descriptor.total) return null;
  if (descriptor.occurrence !== undefined) return matches[descriptor.occurrence] ?? null;
  return matches.length === 1 ? matches[0] : null;
}
export function markdownLinkReplacement(range: MarkdownLinkRange, href: string) {
  const target = `<${href.replace(/[<>\r\n]/g, value => encodeURIComponent(value))}>`;
  // The picker normally returns a relative path, which cannot be an autolink.
  if (range.autolink && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    const label = href.replace(/[\\[\]]/g, value => `\\${value}`);
    return `[${label}](${target})`;
  }
  return range.label === undefined ? target : `[${range.label}](${target})`;
}
