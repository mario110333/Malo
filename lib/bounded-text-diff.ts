export type TextDifference = {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
};
export type TextDifferences = {
  changes: TextDifference[];
  limited: boolean;
};
// Limit both allocation and work. A coarse range is explicit, never a truncated
// list pretending to cover every change. Offsets always refer to original UTF-16.
const MAX_TEXT = 200_000, MAX_LINES = 4000, MAX_WORK = 400_000;
type Token = { text: string; start: number; end: number };
function lines(text: string): Token[] {
  const result: Token[] = [];
  const pattern = /[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g;
  for (const match of text.matchAll(pattern)) {
    result.push({ text: match[0], start: match.index, end: match.index + match[0].length });
    if (result.length > MAX_LINES) break;
  }
  return result;
}
function characters(text: string, offset: number): Token[] {
  const result: Token[] = [];
  for (const character of text) {
    result.push({ text: character, start: offset, end: offset + character.length });
    offset += character.length;
  }
  return result;
}
function range(before: string, after: string): TextDifference | null {
  let start = 0, suffix = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  if (start === before.length && start === after.length) return null;
  while (suffix < Math.min(before.length, after.length) - start && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;
  if (start && /[\uD800-\uDBFF]/.test(before[start - 1] ?? after[start - 1])) start--;
  if (suffix && /[\uDC00-\uDFFF]/.test(before[before.length - suffix] ?? after[after.length - suffix])) suffix--;
  return { beforeStart: start, beforeEnd: before.length - suffix, afterStart: start, afterEnd: after.length - suffix };
}
function align(left: Token[], right: Token[], beforeEnd: number, afterEnd: number, budget: { remaining: number }): TextDifference[] | null {
  let first = 0, lastLeft = left.length, lastRight = right.length;
  while (first < Math.min(lastLeft, lastRight) && left[first].text === right[first].text) first++;
  while (lastLeft > first && lastRight > first && left[lastLeft - 1].text === right[lastRight - 1].text) { lastLeft--; lastRight--; }
  const n = lastLeft - first, m = lastRight - first, work = (n + 1) * (m + 1);
  if (work > budget.remaining) return null;
  budget.remaining -= work;
  const width = m + 1, matrix = new Uint32Array(work);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    matrix[i * width + j] = left[first + i].text === right[first + j].text
      ? matrix[(i + 1) * width + j + 1] + 1
      : Math.max(matrix[(i + 1) * width + j], matrix[i * width + j + 1]);
  const changes: TextDifference[] = [];
  let i = 0, j = 0, pending: TextDifference | null = null;
  const startAt = (tokens: Token[], index: number, end: number) => tokens[index]?.start ?? end;
  while (i < n || j < m) {
    if (i < n && j < m && left[first + i].text === right[first + j].text) {
      if (pending) { changes.push(pending); pending = null; }
      i++; j++; continue;
    }
    pending ??= {
      beforeStart: startAt(left, first + i, beforeEnd), beforeEnd: startAt(left, first + i, beforeEnd),
      afterStart: startAt(right, first + j, afterEnd), afterEnd: startAt(right, first + j, afterEnd),
    };
    if (j >= m || i < n && matrix[(i + 1) * width + j] >= matrix[i * width + j + 1]) {
      pending.beforeEnd = left[first + i++].end;
    } else pending.afterEnd = right[first + j++].end;
  }
  if (pending) changes.push(pending);
  return changes;
}
/** Separate line changes, then refine small replacements without splitting emoji. */
export function boundedTextDifferences(before: string, after: string): TextDifferences {
  const coarse = range(before, after);
  if (!coarse) return { changes: [], limited: false };
  const fallback = { changes: [coarse], limited: true };
  if (before.length + after.length > MAX_TEXT) return fallback;
  const left = lines(before), right = lines(after);
  if (left.length > MAX_LINES || right.length > MAX_LINES) return fallback;
  const budget = { remaining: MAX_WORK };
  const aligned = align(left, right, before.length, after.length, budget);
  if (!aligned) return fallback;
  let limited = false;
  const changes = aligned.flatMap(change => {
    const old = before.slice(change.beforeStart, change.beforeEnd), next = after.slice(change.afterStart, change.afterEnd);
    if (!old || !next) return [change];
    // Large replaced paragraphs remain line ranges; do not allocate codepoints
    // for every character of a long document or run a quadratic whole-file diff.
    if (old.length + next.length > 4000) { limited = true; return [change]; }
    const refined = align(characters(old, change.beforeStart), characters(next, change.afterStart), change.beforeEnd, change.afterEnd, budget);
    if (!refined) { limited = true; return [change]; }
    return refined;
  });
  return { changes, limited };
}
