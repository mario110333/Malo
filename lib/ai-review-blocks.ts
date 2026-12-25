import MarkdownIt from 'markdown-it';
import { installMathSyntax } from './markdown-math-syntax';
import { boundedTextDifferences, type TextDifferences } from './bounded-text-diff';
import { mapSelectionTokens } from './source-selection-map';

const markdown = new MarkdownIt();
installMathSyntax(markdown);
export type ReviewEnvironment = NonNullable<
  Parameters<typeof markdown.parse>[1]
>;
export type ReviewBlock = {
  start: number;
  end: number;
  kind: string;
  text: string;
};

/** Markdown token maps keep fenced code, tables and lists intact, even with embedded blank lines. */
export function reviewBlocks(
  source: string,
  env: ReviewEnvironment = {},
): ReviewBlock[] {
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g))
    starts.push(match.index! + match[0].length);
  const result: ReviewBlock[] = [];
  // Reference definitions are consumed by markdown-it without a visible token.
  // Keep their source positions so a partial adoption cannot erase them.
  function keepGap(start: number, end: number) {
    const raw = source.slice(start, end);
    const first = raw.search(/[^\r\n]/u);
    const text = raw.slice(first).replace(/[\r\n]+$/u, '');
    if (first >= 0 && text.trim())
      result.push({ start: start + first, end: start + first + text.length, kind: 'source', text });
  }
  for (const token of markdown.parse(source, env)) {
    if (token.level || !token.map || token.nesting === -1) continue;
    const start = starts[token.map[0]],
      stop = starts[token.map[1]] ?? source.length;
    const text = source.slice(start, stop).replace(/[\r\n]+$/u, '');
    if (text.trim()) {
      keepGap(result.at(-1)?.end ?? 0, start);
      result.push({
        start,
        end: start + text.length,
        kind: token.tag || token.type,
        text,
      });
    }
  }
  keepGap(result.at(-1)?.end ?? 0, source.length);
  return result;
}

function characterPairs(value: string) {
  const counts = new Map<string, number>();
  for (let i = 1; i < value.length; i++) {
    const pair = value.slice(i - 1, i + 1);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}
function overlap(
  a: Map<string, number>,
  b: Map<string, number>,
  length: number,
) {
  let common = 0;
  for (const [key, count] of a) common += Math.min(count, b.get(key) ?? 0);
  return (2 * common) / Math.max(1, length - 2);
}
/** Compare adjacent characters in both languages without diffing every pair of paragraphs. */
function uniquelyMatches(text: string, blocks: ReviewBlock[], index: number) {
  const target = characterPairs(text);
  const similarity = (other: string) =>
    other === text
      ? 1
      : overlap(target, characterPairs(other), text.length + other.length);
  const samePosition = similarity(blocks[index].text);
  return !blocks.some(
    (block, j) =>
      block.kind === 'p' &&
      j !== index &&
      // A near tie is ambiguous. Readers can keep the whole suggestion instead.
      similarity(block.text) + 0.06 >= samePosition,
  );
}

export function canAdoptBlock(
  before: ReviewBlock[],
  after: ReviewBlock[],
  i: number,
  j = i,
) {
  const a = before[i],
    b = after[j];
  if (!a || !b || a.kind !== b.kind || a.text === b.text) return false;
  if (a.kind !== 'p') return false;
  return retainsParagraphContext(a.text, b.text, boundedTextDifferences(a.text, b.text)) &&
    uniquelyMatches(a.text, after, j) && uniquelyMatches(b.text, before, i);
}

function retainsParagraphContext(before: string, after: string, diff: TextDifferences) {
  const preserved =
    before.length -
    diff.changes.reduce((total, c) => total + c.beforeEnd - c.beforeStart, 0);
  return (
    !diff.limited &&
    preserved >= Math.min(4, before.length) &&
    preserved >= Math.min(before.length, after.length) * 0.3
  );
}

export type ReviewSite = {
  id: number;
  left?: number;
  right?: number;
  before: [number, number];
  after: [number, number];
  kind: 'text' | 'block' | 'addition' | 'removal' | 'move';
  /** Unmatched old/new structures of this kind need a joint decision. */
  unresolvedGroup?: string;
};
export type ReviewMark = { id: number; from: number; to: number };

/** Retain raw Markdown offsets for text that the reader can actually see. */
export function reviewTextMap(
  parser: typeof markdown,
  source: string,
  env: ReviewEnvironment,
) {
  const tokens = parser.parse(source, env);
  mapSelectionTokens(parser, source, tokens);
  if (source.includes('\r\n')) {
    const original: number[] = [];
    for (let i = 0; i < source.length; i++) {
      original.push(i);
      if (source[i] === '\r' && source[i + 1] === '\n') i++;
    }
    original.push(source.length);
    for (const token of tokens.flatMap((block) => block.children ?? [])) {
      const map = token.meta?.sourceSelection as
        | { from: number[]; to: number[] }
        | undefined;
      if (map) {
        map.from = map.from.map((n) => original[n]);
        map.to = map.to.map((n) => original[n]);
      }
    }
  }
  return tokens;
}

function plainIntervals(text: string, env: ReviewEnvironment) {
  const spans: { start: number; end: number }[] = [];
  for (const token of reviewTextMap(markdown, text, env).flatMap(
    (block) => block.children ?? [],
  )) {
    const map = token.meta?.sourceSelection as
      | { from: number[]; to: number[] }
      | undefined;
    if (token.type === 'text' && map?.from.length)
      spans.push({ start: map.from[0], end: map.to[map.to.length - 1] });
  }
  return spans;
}

/** A Chinese phrase may be split at a shared noun or even a single
 * character. Keep the phrase one decision inside the same visible run.
 * Never join across punctuation, a number, markup, or a line boundary. */
function phraseChanges(text:string,changes:TextDifferences['changes']){
  const result:TextDifferences['changes']=[];
  for(const change of changes){
    const prior=result.at(-1);
    if(prior&&change.beforeStart-prior.beforeEnd<=6&&change.afterStart-prior.afterEnd===change.beforeStart-prior.beforeEnd&&
       /^\p{Script=Han}{1,6}$/u.test(text.slice(prior.beforeEnd,change.beforeStart))){
      prior.beforeEnd=change.beforeEnd;prior.afterEnd=change.afterEnd;
    }else result.push({...change});
  }
  return result;
}

/** Longest increasing subsequence separates stable context from moved exact blocks. */
function contextPairs(before: ReviewBlock[], after: ReviewBlock[]) {
  const positions = new Map<string, number[]>(),
    counts = new Map<string, number>();
  for (const [i, block] of after.entries()) {
    const list = positions.get(block.text);
    if (list) list.push(i);
    else positions.set(block.text, [i]);
  }
  for (const block of before)
    counts.set(block.text, (counts.get(block.text) ?? 0) + 1);
  const occurrences = new Map<string, number>(),
    pairs: { left: number; right: number }[] = [];
  for (const [left, block] of before.entries()) {
    const list = positions.get(block.text);
    if (!list || list.length !== counts.get(block.text)) continue;
    const n = occurrences.get(block.text) ?? 0;
    occurrences.set(block.text, n + 1);
    pairs.push({ left, right: list[n] });
  }
  const tails: number[] = [],
    previous: number[] = [];
  for (let i = 0; i < pairs.length; i++) {
    let low = 0,
      high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (pairs[tails[mid]].right < pairs[i].right) low = mid + 1;
      else high = mid;
    }
    previous[i] = low ? tails[low - 1] : -1;
    tails[low] = i;
  }
  const stable = new Set<number>();
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) stable.add(i);
  return {
    anchors: pairs.filter((_, i) => stable.has(i)),
    moved: pairs.filter((_, i) => !stable.has(i)),
  };
}

/** Resolve a small changed region between exact anchors. Crossings indicate relocation.
 * Ambiguous, large or wholly different regions stay available for whole-draft review. */
function likelyPairs(left: ReviewBlock[], right: ReviewBlock[]) {
  if (
    left.length > 48 ||
    right.length > 48 ||
    !left.length || !right.length ||
    [...left, ...right].reduce((n, b) => n + b.text.length, 0) > 100000
  )
    return [];
  const old = left.map((b) => characterPairs(b.text)),
    next = right.map((b) => characterPairs(b.text));
  const scores = left.map((a, i) =>
    right.map((b, j) =>
      a.kind === b.kind
        ? overlap(old[i], next[j], a.text.length + b.text.length)
        : 0,
    ),
  );
  function best(row: number[]) {
    let index = -1,
      first = 0,
      second = 0;
    row.forEach((v, i) => {
      if (v > first) {
        second = first;
        first = v;
        index = i;
      } else second = Math.max(second, v);
    });
    return first >= 0.52 && first - second >= 0.07 ? index : -1;
  }
  const reverse = right.map((_, j) => best(scores.map((row) => row[j])));
  return scores.flatMap((row, i) => {
    const j = best(row);
    return j >= 0 && reverse[j] === i ? [{ i, j }] : [];
  });
}

/** Between reliable anchors, use the neighbouring revisions to disambiguate
 * identical paragraphs whose old and new occurrence counts differ. */
function repeatedAnchors(left: ReviewBlock[], right: ReviewBlock[]) {
  const a = left.map(b => b.text), b = right.map(block => block.text);
  if (!a.length || !b.length || a.length > 48 || b.length > 48 ||
      new Set(a).size === a.length && new Set(b).size === b.length ||
      [...a,...b].reduce((sum,text) => sum + text.length, 0) > 100000) return [];
  const old = a.map(characterPairs), next = b.map(characterPairs);
  const width = b.length + 1, size = (a.length + 1) * width;
  const scores = new Float64Array(size), steps = new Uint8Array(size);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const pos = i * width + j;
      const skipLeft = scores[pos - width], skipRight = scores[pos - 1];
      scores[pos] = Math.max(skipLeft, skipRight);
      steps[pos] = skipLeft > skipRight ? 1 : 2;
      if (left[i - 1].kind !== right[j - 1].kind) continue;
      // An exact neighbour outweighs all approximate pairs in this bounded gap.
      const similarity = a[i - 1] === b[j - 1] ? 100 :
        overlap(old[i - 1], next[j - 1], a[i - 1].length + b[j - 1].length);
      const matched = scores[pos - width - 1] + similarity;
      if (similarity >= 0.45 && matched > scores[pos]) {
        scores[pos] = matched;
        steps[pos] = 3;
      }
    }
  }
  const exact: { left: number; right: number }[] = [];
  let i = a.length, j = b.length;
  while (i && j) {
    switch (steps[i * width + j]) {
      case 1: i--; break;
      case 2: j--; break;
      default:
        i--; j--;
        if (a[i] === b[j]) exact.push({ left: i, right: j });
    }
  }
  return exact.reverse();
}
export function reviewSites(
  before: ReviewBlock[],
  after: ReviewBlock[],
  leftEnv: ReviewEnvironment = {},
  rightEnv: ReviewEnvironment = {},
) {
  const { anchors, moved } = contextPairs(before, after),
    sites: ReviewSite[] = [];
  // A moved and lightly revised table belongs to one decision on both sides.
  const pairedLeft = new Set([...anchors, ...moved].map(p => p.left));
  const pairedRight = new Set([...anchors, ...moved].map(p => p.right));
  for (const kind of new Set(before.map(b => b.kind))) {
    const left = before.map((b,i) => ({b,i})).filter(({b,i}) => b.kind === kind && !pairedLeft.has(i));
    const right = after.map((b,i) => ({b,i})).filter(({b,i}) => b.kind === kind && !pairedRight.has(i));
    for (const { i, j } of likelyPairs(left.map(p => p.b), right.map(p => p.b))) {
      const from = left[i].i, to = right[j].i;
      if (anchors.some(anchor => (anchor.left - from) * (anchor.right - to) < 0))
        moved.push({ left: from, right: to });
    }
  }
  const oldMoves = new Set(moved.map((p) => p.left)),
    newMoves = new Set(moved.map((p) => p.right));
  let priorLeft = -1, priorRight = -1;
  for (const next of [...anchors, { left: before.length, right: after.length }]) {
    if (next.left - priorLeft <= 49 && next.right - priorRight <= 49) {
      const left: number[] = [], right: number[] = [];
      for (let i = priorLeft + 1; i < next.left; i++) if (!oldMoves.has(i)) left.push(i);
      for (let j = priorRight + 1; j < next.right; j++) if (!newMoves.has(j)) right.push(j);
      for (const pair of repeatedAnchors(left.map(i => before[i]), right.map(j => after[j])))
        anchors.push({ left: left[pair.left], right: right[pair.right] });
    }
    priorLeft = next.left;
    priorRight = next.right;
  }
  anchors.sort((a,b) => a.left - b.left);
  const add = (
    left: number | undefined,
    right: number | undefined,
    kind: ReviewSite['kind'],
  ) =>
    sites.push({
      id: 0,
      left,
      right,
      kind,
      before: [0, left === undefined ? 0 : before[left].text.length],
      after: [0, right === undefined ? 0 : after[right].text.length],
    });
  for (const pair of moved) add(pair.left, pair.right, 'move');
  let left = -1,
    right = -1;
  for (const anchor of [
    ...anchors,
    { left: before.length, right: after.length },
  ]) {
    const l: number[] = [],
      r: number[] = [];
    while (++left < anchor.left) if (!oldMoves.has(left)) l.push(left);
    while (++right < anchor.right) if (!newMoves.has(right)) r.push(right);
    const likely = likelyPairs(
      l.map((i) => before[i]),
      r.map((i) => after[i]),
    );
    const resolved = likely.filter((p) =>
      likely.some((q) => (p.i - q.i) * (p.j - q.j) < 0),
    );
    const usedL = new Set(resolved.map((p) => p.i)),
      usedR = new Set(resolved.map((p) => p.j));
    for (const p of resolved) add(l[p.i], r[p.j], 'move');
    const remainingL = l.filter((_, i) => !usedL.has(i)),
      remainingR = r.filter((_, j) => !usedR.has(j));
    const pairs: { li: number; ri: number }[] = [];
    if (remainingL.length === remainingR.length) {
      for (let i = 0; i < remainingL.length; i++)
        pairs.push({ li: remainingL[i], ri: remainingR[i] });
    } else {
      for (const p of likely)
        if (!usedL.has(p.i) && !usedR.has(p.j)) {
          pairs.push({ li: l[p.i], ri: r[p.j] });
          usedL.add(p.i);
          usedR.add(p.j);
        }
      l.forEach((li, i) => {
        if (!usedL.has(i)) add(li, undefined, 'removal');
      });
      r.forEach((ri, j) => {
        if (!usedR.has(j)) add(undefined, ri, 'addition');
      });
    }
    for (const { li, ri } of pairs) {
      const a = before[li],
        b = after[ri];
      if (a.text === b.text) continue;
      if (a.kind !== 'p' || b.kind !== 'p') {
        add(li, ri, 'block');
        continue;
      }
      const diff = boundedTextDifferences(a.text, b.text);
      if (!retainsParagraphContext(a.text, b.text, diff)) {
        add(li, ri, 'block');
        continue;
      }
      const leftText = plainIntervals(a.text, leftEnv),
        rightText = plainIntervals(b.text, rightEnv);
      const phrases=phraseChanges(a.text,diff.changes);
      const visible = phrases.every(d =>
          leftText.some(
            (s) => s.start <= d.beforeStart && s.end >= d.beforeEnd,
          ) &&
          rightText.some((s) => s.start <= d.afterStart && s.end >= d.afterEnd));
      if (!visible) {
        add(li, ri, 'block');
        continue;
      }
      for (const d of phrases) {
        sites.push({
          id: 0,
          left: li,
          right: ri,
          kind: 'text',
          before: [d.beforeStart, d.beforeEnd],
          after: [d.afterStart, d.afterEnd],
        });
      }
    }
  }
  // When several structurally similar objects can't be matched reliably,
  // keep the original and proposed halves together for any partial write.
  const removedKinds = new Set(sites.filter(s => s.kind === 'removal').map(s => before[s.left!].kind));
  const addedKinds = new Set(sites.filter(s => s.kind === 'addition').map(s => after[s.right!].kind));
  for (const s of sites) {
    const kind = s.kind === 'removal' ? before[s.left!].kind : s.kind === 'addition' ? after[s.right!].kind : undefined;
    if (kind && ['table','pre','math_block','source'].includes(kind) && removedKinds.has(kind) && addedKinds.has(kind))
      s.unresolvedGroup = kind;
  }
  // A changed but aligned neighbour is also a valid insertion point.
  const aligned = [...anchors];
  const alignedLeft = new Set(anchors.map(p => p.left));
  for (const s of sites)
    if (s.kind !== 'move' && s.left !== undefined && s.right !== undefined && !alignedLeft.has(s.left)) {
      aligned.push({left:s.left,right:s.right});
      alignedLeft.add(s.left);
    }
  aligned.sort((a,b) => a.left - b.left);
  function counterpart(index: number, original: boolean) {
    let low = 0,
      high = aligned.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((original ? aligned[mid].left : aligned[mid].right) < index)
        low = mid + 1;
      else high = mid;
    }
    const next = aligned[low];
    return next
      ? original
        ? next.right
        : next.left
      : original
        ? after.length
        : before.length;
  }
  sites.sort(
    (a, b) =>
      (a.left ?? counterpart(a.right!, false)) -
        (b.left ?? counterpart(b.right!, false)) ||
      (a.right ?? -1) - (b.right ?? -1) ||
      a.before[0] - b.before[0],
  );
  const leftMarks = new Map<number, ReviewMark[]>(),
    rightMarks = new Map<number, ReviewMark[]>(),
    leftGaps = new Map<number, number[]>(),
    rightGaps = new Map<number, number[]>();
  function append<T>(map: Map<number, T[]>, key: number, value: T) {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  }
  for (const [id, site] of sites.entries()) {
    site.id = id;
    if (site.left === undefined)
      append(leftGaps, counterpart(site.right!, false), id);
    else
      append(leftMarks, site.left, {
        id,
        from: site.before[0],
        to: site.before[1],
      });
    if (site.right === undefined)
      append(rightGaps, counterpart(site.left!, true), id);
    else
      append(rightMarks, site.right, {
        id,
        from: site.after[0],
        to: site.after[1],
      });
  }
  return { sites, leftMarks, rightMarks, leftGaps, rightGaps, anchors: aligned };
}

/** Project accepted decisions onto the original snapshot. Both ends of a move
 * use one site ID, including a move whose contents changed. */
export function composeReviewDraft(
  source: string, result: string, before: ReviewBlock[], after: ReviewBlock[],
  plan: ReturnType<typeof reviewSites>, accepted: ReadonlySet<number>,
): string {
  if (!accepted.size) return source;
  type Piece = { text: string; left?: number; right?: number };
  const pieces: (Piece | undefined)[] = before.map((b, left) => ({left, text: b.text}));
  for (const {left, right} of plan.anchors) pieces[left]!.right = right;
  const incoming = new Map<number, Piece>();
  const inline = new Map<number, ReviewSite[]>();
  for (const site of plan.sites) {
    const {left, right} = site;
    if (!accepted.has(site.id)) {
      if (site.kind === 'move') pieces[left!]!.right = right;
      continue;
    }
    if (site.kind === 'text') {
      const list = inline.get(left!);
      if (list) list.push(site);
      else inline.set(left!, [site]);
    } else if (site.kind === 'block') {
      pieces[left!]!.text = after[right!].text;
    } else {
      if (left !== undefined) pieces[left] = undefined;
      if (right !== undefined) incoming.set(right, { right, text: after[right].text });
    }
  }
  for (const [left, changes] of inline) {
    let text = before[left].text;
    for (const site of changes.sort((a,b) => b.before[0] - a.before[0]))
      text = text.slice(0, site.before[0]) +
        after[site.right!].text.slice(...site.after) + text.slice(site.before[1]);
    pieces[left]!.text = text;
  }
  const stationary = new Map<number, number>();
  for (const piece of pieces)
    if (piece?.right !== undefined) stationary.set(piece.right, piece.left!);
  const insertions = new Map<number, Piece[]>();
  let slot = before.length;
  for (let i = after.length - 1; i >= 0; i--) {
    slot = stationary.get(i) ?? slot;
    const piece = incoming.get(i);
    if (piece) {
      const list = insertions.get(slot);
      if (list) list.push(piece);
      else insertions.set(slot, [piece]);
    }
  }
  const ordered: Piece[] = [];
  for (let i = 0; i <= before.length; i++) {
    const added = insertions.get(i);
    if (added) for (let n = added.length - 1; n >= 0; n--) ordered.push(added[n]);
    if (pieces[i]) ordered.push(pieces[i]!);
  }
  if (!ordered.length) return '';
  const newline = source.match(/\r\n|\n|\r/u)?.[0] ?? '\n';
  const parts = [source.slice(0, before[0]?.start ?? 0)];
  for (const [i, piece] of ordered.entries()) {
    const prev = ordered[i-1];
    if (prev) {
      if (prev.left !== undefined && piece.left === prev.left + 1)
        parts.push(source.slice(before[prev.left].end, before[piece.left].start));
      else if (prev.right !== undefined && piece.right === prev.right + 1)
        parts.push(result.slice(after[prev.right].end, after[piece.right].start));
      else parts.push(newline + newline);
    }
    parts.push(piece.text);
  }
  parts.push(source.slice(before.at(-1)?.end ?? source.length));
  return parts.join('');
}
