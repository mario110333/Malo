import { reviewBlocks, type ReviewBlock } from './ai-review-blocks';

type Target = ReviewBlock & { heading: string; line: number };

export type ReviewConflict = {
  current: string;
  original: string;
  suggested: string;
  targets: Target[];
};

// A deliberate reassignment is limited to one paragraph. Never turn a
// multi-block edit, insertion, deletion, or structural change into a line swap.
export function reviewConflict(expected: string, current: string, replacement: string): ReviewConflict | null {
  const before = reviewBlocks(expected), after = reviewBlocks(replacement);
  if (before.length !== after.length) return null;
  const index = before.findIndex((block, i) => block.text !== after[i].text);
  const old = before[index], next = after[index];
  if (!old || old.kind !== 'p' || next.kind !== 'p' ||
      expected.slice(0, old.start) !== replacement.slice(0, next.start) ||
      expected.slice(old.end) !== replacement.slice(next.end)) return null;
  const live = reviewBlocks(current);
  const targets: Target[] = [];
  let heading = '', line = 1, offset = 0;
  const outlines = (blocks: ReviewBlock[]) => blocks.filter(block => /^h[1-6]$/.test(block.kind)).map(block => block.text);
  const sameOutline = live.length === before.length && JSON.stringify(outlines(before)) === JSON.stringify(outlines(live));
  for (const [i, block] of live.entries()) {
    if (/^h[1-6]$/.test(block.kind)) heading = block.text.replace(/^ {0,3}#{1,6}[ \t]+/, '').replace(/\r?\n[ \t]*[=-]+[ \t]*$/, '');
    if (block.kind !== 'p' || block.text === next.text ||
        !(block.text === old.text || sameOutline && i === index)) continue;
    if (targets.length === 12) return null;
    for (const _ of current.slice(offset, block.start).matchAll(/\r\n?|\n/g)) line++;
    offset = block.start;
    targets.push({ ...block, heading, line });
  }
  return targets.length ? { current, original: old.text, suggested: next.text, targets } : null;
}

export function retargetReview(conflict: ReviewConflict, index: number) {
  const target = conflict.targets[index];
  if (!target) return null;
  return conflict.current.slice(0, target.start) + conflict.suggested + conflict.current.slice(target.end);
}
