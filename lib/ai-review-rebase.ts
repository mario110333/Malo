import { boundedTextDifferences } from './bounded-text-diff';

function lineStart(source: string, at: number) {
  if (at === 0) return 0;
  return Math.max(source.lastIndexOf('\n', at - 1), source.lastIndexOf('\r', at - 1)) + 1;
}

function lineEnd(source: string, at: number) {
  const next = source.slice(at).search(/[\r\n]/);
  return next === -1 ? source.length : at + next;
}

function uniqueIndex(source: string, quote: string) {
  if (!quote) return -1;
  const at = source.indexOf(quote);
  return at >= 0 && source.indexOf(quote, at + 1) === -1 ? at : -1;
}

function sharedEdges(expected: string, replacement: string) {
  const sharedLength = Math.min(expected.length, replacement.length);
  let prefix = 0;
  while (prefix < sharedLength && expected[prefix] === replacement[prefix]) prefix++;
  let suffix = 0;
  while (suffix < sharedLength - prefix && expected.at(-1 - suffix) === replacement.at(-1 - suffix)) suffix++;
  return { prefix, suffix };
}

function changedLines(expected: string, replacement: string) {
  const { prefix, suffix } = sharedEdges(expected, replacement);
  const start = lineStart(expected, prefix);
  // Do not start inside an original CRLF when just the LF differs.
  const offset = expected[start - 1] === '\r' &&
    (expected[start] === '\n' || replacement[start] === '\n') ? start - 1 : start;
  const tail = expected.length - suffix;
  const endOfChangedLine = lineEnd(expected, tail);
  const end = Math.min(expected.length, endOfChangedLine + (expected.startsWith('\r\n', endOfChangedLine) ? 2 : 1));
  const unchangedTail = expected.length - end;
  return {
    offset,
    before: expected.slice(offset, end),
    after: replacement.slice(offset, replacement.length - unchangedTail),
  };
}

// A unique sentence can disappear from one chapter and reappear in another.
// Require an unchanged source interval as well as a unique match. The suffix
// can change owners when a heading was inserted or renamed before it.
function unchangedLocation(expected: string, current: string) {
  const { prefix, suffix } = sharedEdges(expected, current);
  const heading = /^(?: {0,3}#{1,6}(?:[ \t]+.*|$)|[^\r\n]+\r?\n {0,3}(?:=+|-+)[ \t]*$)/gm;
  const headings = (text: string) => text.match(heading) ?? [];
  let sameOutline: boolean | undefined;
  return (start: number, end: number, located: number) => {
    if (end <= prefix && located === start) return true;
    if (start < expected.length - suffix || located !== start + current.length - expected.length) return false;
    // All subsequent matches in the common suffix have the same preceding edits.
    sameOutline ??= JSON.stringify(headings(expected.slice(0, start))) === JSON.stringify(headings(current.slice(0, located)));
    return sameOutline;
  };
}

type ReviewMerge = { value: string } | { value: null; reason: 'limit' | 'conflict' };

/** Relocate the proposed edits into unchanged, uniquely identifiable lines.
 * The caller still compares the entire live draft at the instant of writing. */
export function mergeReviewDraft(expected: string, current: string, replacement: string): ReviewMerge {
  if (expected === current) return { value: replacement };
  if (expected === replacement) return { value: current };
  const { before, after, offset } = changedLines(expected, replacement);
  // Replacing one intact line needs no quadratic per-character alignment.
  const left = lineEnd(before, 0), right = lineEnd(after, 0);
  const terminator = before.slice(left);
  const singleLine = left > 0 && right > 0 && /^(?:\r\n?|\n)?$/.test(terminator) && terminator === after.slice(right);
  const { changes, limited } = singleLine
    ? { changes: [{ beforeStart: 0, beforeEnd: left, afterStart: 0, afterEnd: right }], limited: false }
    : boundedTextDifferences(before, after);
  if (limited) return { value: null, reason: 'limit' };
  const unchanged = unchangedLocation(expected, current);
  let cursor = 0;
  const pieces: string[] = [];
  for (const change of changes) {
    const beforeStart = offset + change.beforeStart, beforeEnd = offset + change.beforeEnd;
    let start = lineStart(expected, beforeStart), end = lineEnd(expected, beforeEnd);
    // Include neighbouring lines when a repeated line needs more context.
    let quote = expected.slice(start, end);
    let located = uniqueIndex(expected, quote) === start ? uniqueIndex(current, quote) : -1;
    if (located < 0) {
      start = lineStart(expected, Math.max(0, start - 1));
      end = lineEnd(expected, Math.min(expected.length, end + (expected.startsWith('\r\n', end) ? 2 : 1)));
      quote = expected.slice(start, end);
      located = uniqueIndex(expected, quote) === start ? uniqueIndex(current, quote) : -1;
    }
    if (located < 0 || !unchanged(start, end, located) || lineStart(current, located) !== located || lineEnd(current, located + quote.length) !== located + quote.length) return { value: null, reason: 'conflict' };
    const from = located + beforeStart - start;
    const to = located + beforeEnd - start;
    if (from < cursor) return { value: null, reason: 'conflict' };
    pieces.push(current.slice(cursor, from), replacement.slice(offset + change.afterStart, offset + change.afterEnd));
    cursor = to;
  }
  return { value: [...pieces, current.slice(cursor)].join('') };
}

export function rebaseReviewDraft(expected: string, current: string, replacement: string) {
  return mergeReviewDraft(expected, current, replacement).value;
}
