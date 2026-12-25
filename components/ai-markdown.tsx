import { useMemo } from 'react';
import MarkdownIt from 'markdown-it';
import katex from 'katex';
import {
  reviewTextMap,
  type ReviewMark,
  type ReviewEnvironment,
} from '@/lib/ai-review-blocks';
import { mermaidMarkup } from '@/lib/mermaid-markup';
import { installMathSyntax } from '@/lib/markdown-math-syntax';

// AI output is untrusted. Keep structure without running HTML, fetching media
// or turning a generated target into an application navigation command.
const markdown = new MarkdownIt({ html: false, linkify: false, breaks: false });
type LocalPreview = (src: string) => string | undefined;
installMathSyntax(markdown);
const fence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, i, options, env, self) =>
  env?.diagrams && tokens[i].info.trim().toLowerCase() === 'mermaid'
    ? mermaidMarkup(markdown.utils.escapeHtml(tokens[i].content))
    : fence(tokens, i, options, env, self);
for (const kind of ['math_inline', 'math_block'])
  markdown.renderer.rules[kind] = (tokens, i) => {
    const source = tokens[i].content;
    if (source.length > 4000) return markdown.utils.escapeHtml(source);
    return katex.renderToString(source, {
      displayMode:
        kind === 'math_block' || ['$$', '\\['].includes(tokens[i].markup),
      throwOnError: false,
      trust: false,
      maxExpand: 800,
      maxSize: 12,
    });
  };
markdown.renderer.rules.image = (tokens, index, _options, env) => {
  const token = tokens[index];
  const alt = markdown.utils.escapeHtml(token.content);
  const preview = env?.localPreview as LocalPreview | undefined;
  const src = preview?.(String(token.attrGet('src') ?? ''));
  return src
    ? '<img loading="lazy" alt="' +
        alt +
        '" src="' +
        markdown.utils.escapeHtml(src) +
        '">'
    : alt;
};
markdown.renderer.rules.link_open = () => '<span class="ai-link-text">';
markdown.renderer.rules.link_close = () => '</span>';

type MarkContext = {
  marks: ReviewMark[];
  seen: Set<number>;
  original: boolean;
};
const escape = markdown.utils.escapeHtml;
function point(id: number) {
  return (
    '<span class="ai-change-point" data-review-change="' +
    id +
    '" aria-hidden="true"></span>'
  );
}
const renderText = markdown.renderer.rules.text!;
markdown.renderer.rules.text = (tokens, i, options, env, self) => {
  const ctx = env?.changeContext as MarkContext | undefined;
  const token = tokens[i];
  const map = token.meta?.sourceSelection as
    | { from: number[]; to: number[] }
    | undefined;
  if (!ctx || !map?.from.length)
    return renderText(tokens, i, options, env, self);
  const tag = ctx.original ? 'del' : 'ins';
  let output = '',
    cursor = 0;
  const first = map.from[0],
    last = map.to[map.to.length - 1];
  for (const mark of ctx.marks) {
    if (mark.from > last) break;
    if (mark.to < first) continue;
    let start = cursor;
    while (start < map.to.length && map.to[start] <= mark.from) start++;
    if (mark.from === mark.to) {
      if (ctx.seen.has(mark.id)) continue;
      output += escape(token.content.slice(cursor, start)) + point(mark.id);
      cursor = start;
    } else {
      let end = start;
      while (end < map.from.length && map.from[end] < mark.to) end++;
      if (end === start) continue;
      output +=
        escape(token.content.slice(cursor, start)) +
        '<' +
        tag +
        ' data-review-change="' +
        mark.id +
        '">' +
        escape(token.content.slice(start, end)) +
        '</' +
        tag +
        '>';
      cursor = end;
    }
    ctx.seen.add(mark.id);
  }
  return output + escape(token.content.slice(cursor));
};

export function AiMarkdown({
  text,
  localPreview,
  diagrams = false,
  references,
  marks,
  original = false,
  className = 'ai-markdown',
}: {
  text: string;
  localPreview?: LocalPreview;
  diagrams?: boolean;
  references?: ReviewEnvironment['references'];
  marks?: ReviewMark[];
  original?: boolean;
  className?: string;
}) {
  const markup = useMemo(() => {
    const env: ReviewEnvironment = { localPreview, diagrams, references };
    if (!marks?.length) return { __html: markdown.render(text, env) };
    const seen = new Set<number>();
    env.changeContext = { marks, original, seen };
    const tokens = reviewTextMap(markdown, text, env);
    const rendered = markdown.renderer.render(tokens, markdown.options, env);
    return {
      __html:
        rendered +
        marks
          .filter((m) => !seen.has(m.id))
          .map((m) => point(m.id))
          .join(''),
    };
  }, [text, localPreview, diagrams, references, marks, original]);
  return (
    <div
      className={marks ? `${className} ai-review-diff` : className}
      dangerouslySetInnerHTML={markup}
    />
  );
}
