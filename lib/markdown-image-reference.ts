import MarkdownIt from 'markdown-it';
import { markdownLanguage } from '@codemirror/lang-markdown';

export type ImageOccurrence = {
  href: string;
  occurrence: number;
  total: number;
};
export function markdownImageReplacement(
  source: string,
  target: ImageOccurrence,
  href: string | null,
) {
  const md = new MarkdownIt(),
    env: { references?: Record<string, { href: string; title: string }> } = {};
  md.parse(source, env);
  const cursor = markdownLanguage.parser.parse(source).cursor();
  const matches: { from: number; to: number; text: string }[] = [];
  do {
    if (cursor.name !== 'Image') continue;
    const node = cursor.node,
      url = node.getChild('URL');
    const close = node
      .getChildren('LinkMark')
      .find((mark) => source.slice(mark.from, mark.to) === ']');
    if (!close) continue;
    const alt = source.slice(node.from + 2, close.from);
    const ref = node.getChild('LinkLabel');
    const key = md.utils.normalizeReference(
      ref ? source.slice(ref.from + 1, ref.to - 1) || alt : alt,
    );
    const definition = env.references?.[key];
    const current = url
      ? md.normalizeLink(
          md.utils.unescapeAll(
            source.slice(url.from, url.to).replace(/^<|>$/g, ''),
          ),
        )
      : definition?.href;
    if (current !== target.href) continue;
    if (href === null) {
      // Only remove this use. Other references may depend on the same definition.
      matches.push({ from: node.from, to: node.to, text: '' });
    } else if (url) {
      const angled = source[url.from] === '<';
      matches.push({
        from: url.from,
        to: url.to,
        text: angled ? '<' + href + '>' : href,
      });
    } else {
      const title = definition?.title
        ? ' "' + definition.title.replace(/["\\]/g, '\\$&') + '"'
        : '';
      matches.push({
        from: close.to,
        to: node.to,
        text: '(' + href + title + ')',
      });
    }
  } while (cursor.next());
  return matches.length === target.total
    ? (matches[target.occurrence] ?? null)
    : null;
}
