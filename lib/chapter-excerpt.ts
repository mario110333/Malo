import { excerptReferences } from './excerpt-references';
import { renderDocument } from './markdown';

export type ChapterExcerpt = { value: string; title: string; level: number; ordinal: number; fromLine: number; toLine: number; definitions: number; sourceLines: number[]; identity: { sequence: string; path: string; unique: boolean } };
export function outputChapters(source: string) {
  const document = new DOMParser().parseFromString(renderDocument(source).html, 'text/html');
  return [...document.body.children].filter(element => /^H[1-6]$/.test(element.tagName))
    .map((heading,ordinal)=>({ordinal, title: heading.textContent ?? '', level: Number(heading.tagName[1]),
      sourceLine:Number(heading.getAttribute('data-source-line'))}));
}

/** Explicit delivery only: exact source range, descendants and actual reference definitions. */
export function chapterExcerpt(source: string, ordinal: number, sourceLine?: number): ChapterExcerpt | null {
  if (!Number.isInteger(ordinal) || ordinal < 0) return null;
  const document = new DOMParser().parseFromString(renderDocument(source).html, 'text/html');
  const headings = [...document.body.children].filter(element => /^H[1-6]$/.test(element.tagName));
  if (sourceLine !== undefined) { if (!Number.isInteger(sourceLine) || sourceLine < 1) return null; ordinal = headings.findIndex(heading => Number(heading.getAttribute('data-source-line')) === sourceLine); }
  const heading = headings[ordinal]; if (!heading) return null;
  const sequence = headings.map(item => [Number(item.tagName[1]), item.textContent ?? ''] as const);
  const stack: (readonly [number, string])[] = [], paths: string[] = [];
  for (const item of sequence) { while (stack.length && stack[stack.length - 1][0] >= item[0]) stack.pop(); stack.push(item); paths.push(JSON.stringify(stack)); }
  const identity = { sequence: JSON.stringify(sequence), path: paths[ordinal], unique: paths.filter(path => path === paths[ordinal]).length === 1 };
  const fromLine = Number(heading.getAttribute('data-source-line')), level = Number(heading.tagName[1]);
  const next = headings.slice(ordinal + 1).find(element => Number(element.tagName[1]) <= level);
  const starts = [0]; for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
  const endLine = next ? Number(next.getAttribute('data-source-line')) - 1 : starts.length;
  if (!fromLine || !endLine) return null;
  const slice = (first: number, end: number) => source.slice(starts[first], starts[end] ?? source.length);
  const body = slice(fromLine - 1, endLine);
  const { value, definitions, sourceLines } = excerptReferences(source, body, fromLine, endLine, starts);
  return { value, title: heading.textContent ?? '', level, ordinal, fromLine, toLine: endLine, definitions, sourceLines, identity };
}
