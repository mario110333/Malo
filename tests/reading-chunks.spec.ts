import { expect, test } from '@playwright/test';
import { renderDocument } from '../lib/markdown';

function chunkMarkup(html: string) {
  const divs: { start: number; end: number; chunk: boolean }[] = [];
  const chunks: string[] = [];
  const removals: { start: number; end: number }[] = [];
  for (const match of html.matchAll(/<\/?div\b[^>]*>/g)) {
    const tag = match[0];
    const at = match.index;
    if (tag.startsWith('</')) {
      const open = divs.pop();
      if (open?.chunk) {
        chunks.push(html.slice(open.end, at));
        removals.push({ start: open.start, end: open.end }, { start: at, end: at + tag.length });
      }
    } else {
      divs.push({ start: at, end: at + tag.length, chunk: tag === '<div class="reading-chunk">' });
    }
  }
  let withoutChunks = html;
  for (const { start, end } of removals.sort((a, b) => b.start - a.start)) {
    withoutChunks = withoutChunks.slice(0, start) + withoutChunks.slice(end);
  }
  return { chunks, withoutChunks };
}

test('reading chunks preserve rendered content, mappings, links and complete nested blocks', () => {
  const source = [
    '---', 'title: Chunk sample', '---', '',
    '# Opening', '',
    'Before the list [link](https://example.com) and ![picture](cover.png).', '',
    '- outer', '  - nested **item**', '  - another', '- second', '',
    'After the list.', '',
    '| Item | Value |', '| --- | --- |', '| A | 1 |', '',
    'After the table.', '',
    '```ts', 'const value = 42;', '```', '',
    'After the code.', '',
    '$$', 'x^2 + y^2', '$$', '',
    'After the formula.', '',
    '## Middle heading', '',
    'A paragraph with footnote[^one] and $z^2$.', '',
    ...Array.from({ length: 36 }, (_, i) => `Paragraph ${i} with repeated words.\n`),
    '[^one]: Footnote content.',
  ].join('\n');
  const ordinary = renderDocument(source, 'D:/assets', true);
  const grouped = renderDocument(source, 'D:/assets', true, true);
  const { chunks, withoutChunks } = chunkMarkup(grouped.html);

  expect(chunks.length).toBeGreaterThan(1);
  expect(withoutChunks).toBe(ordinary.html);
  expect(grouped.toc).toEqual(ordinary.toc);
  expect(grouped.imagePaths).toEqual(ordinary.imagePaths);
  expect(grouped.html).toContain('data-source-from=');
  expect(grouped.html).toContain('class="table-wrap"');
  expect(grouped.html).toContain('class="math-block"');
  expect(grouped.html).toContain('class="footnotes"');
  expect(grouped.html).toContain('<ul');
  expect(grouped.html).toContain('class="hljs-keyword"');
  for (const chunk of chunks) {
    expect(chunk).toMatch(/^<p(?:\s|>)/);
    expect(chunk).toMatch(/<\/p>\n$/);
    expect(chunk).not.toContain('class="footnotes"');
  }
  expect(grouped.html.indexOf('<h1')).toBeLessThan(grouped.html.indexOf('<div class="reading-chunk">'));
});

test('chunks stay within twenty top-level paragraphs and leave single paragraphs bare', () => {
  const source = Array.from({ length: 41 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
  const { chunks, withoutChunks } = chunkMarkup(renderDocument(source, undefined, false, true).html);
  expect(chunks).toHaveLength(2);
  expect(chunks.map(chunk => [...chunk.matchAll(/<p\b/g)].length)).toEqual([20, 20]);
  expect(withoutChunks).toBe(renderDocument(source).html);
  expect(renderDocument('A single paragraph.', undefined, false, true).html).toBe(renderDocument('A single paragraph.').html);
  expect(renderDocument(source).html).not.toContain('reading-chunk');
});
