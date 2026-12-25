export type Chapter = { title: string; index: number; key: string; parent?: number };
export type Correction = { left: string | null; right: string | null };

/** Keep the rail at one level. Pairing needs its descendants and their
 * original outline offsets, including headings that skip a level. */
export function chapterHeadings(
  toc: readonly { title: string; level: number }[],
  includeSections = false,
): Chapter[] {
  const root = toc.reduce((min, h) => Math.min(min, h.level), 6);
  const level =
    toc.filter((h) => h.level === root).length > 1
      ? root
      : toc.reduce(
          (min, h) => (h.level > root ? Math.min(min, h.level) : min),
          7,
        );
  const chapters: Chapter[] = [];
  const counts = new Map<string, number>();
  const ancestors: number[] = [];
  toc.forEach((h, index) => {
    if (h.level < level || (!includeSections && h.level !== level)) return;
    while (ancestors.length && toc[chapters[ancestors.at(-1)!].index].level >= h.level)
      ancestors.pop();
    const parent = ancestors.at(-1);
    ancestors.push(chapters.length);
    counts.set(h.title, (counts.get(h.title) ?? 0) + 1);
    chapters.push({ title: h.title, index, key: '', parent });
  });
  // An unrelated insertion must not invalidate a correction. A change in the
  // number of identical headings, however, makes their old ordinals unsafe.
  const seen = new Map<string, number>();
  for (const chapter of chapters) {
    const { title } = chapter;
    const count = counts.get(title);
    const occurrence = (seen.get(title) ?? 0) + 1;
    seen.set(title, occurrence);
    chapter.key = JSON.stringify(
      count === 1 ? [title] : [title, count, occurrence],
    );
  }
  return chapters;
}

const chinese =
  /^[([【]?第\s*[零〇一二三四五六七八九十百千万两兩壹贰叁肆伍陆柒捌玖拾\divxlcdm]+\s*(?:部分|章|节|節|卷|篇|回|部)/u;
const english =
  /^[([【]?(?:chapter|ch\.|part|section)\s*(?:\d+(?:\.\d+)*|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=$|[\s\p{P}])/u;
// Require a separator. The digits in “5G” or “2025 预算” can be the subject.
const list =
  /^[([【]?(?:\d{1,3}(?:\.\d{1,3})*|[零〇一二三四五六七八九十百千万两兩]+|[ivx]+)(?=[\s、.:)\]】—–-])/u;

function chapterIndex(chapters: readonly Chapter[]) {
  const keys = new Map<string, number>();
  const full = new Map<string, number>(),
    subject = new Map<string, number>();
  function add(map: Map<string, number>, key: string, index: number) {
    map.set(key, map.has(key) ? -1 : index);
  }
  chapters.forEach(({ title, key }, index) => {
    keys.set(key, index);
    const name = title.normalize('NFKC').trim().toLowerCase();
    const numbered = name.replace(chinese, '').replace(english, '');
    if (numbered !== name && !numbered.replace(/[\s\p{P}]/gu, '')) {
      // Novels often use only “第七章” or “Chapter 7”. Match the complete
      // label only, never translate a number or infer one from the position.
      add(full, name, index);
      return;
    }
    const text = numbered.replace(list, '').replace(/[\s\p{P}]/gu, '');
    if (
      !/\p{L}/u.test(text) ||
      /^(?:[零〇一二三四五六七八九十百千万两兩]+|[ivx]+)$/u.test(text)
    )
      return;
    add(full, name, index);
    add(subject, text, index);
  });
  return { keys, full, subject };
}

/** Arrays use chapter ordinals. Only Chapter.index refers to the full outline. */
export function matchChapters(
  left: readonly Chapter[],
  right: readonly Chapter[],
  changes: readonly Correction[],
) {
  const a = chapterIndex(left),
    b = chapterIndex(right);
  const manual: Correction[] = [];
  // An explicit -1 reserves a chapter even though it has no partner.
  const forward: number[] = [],
    backward: number[] = [];
  for (let k = changes.length - 1; k >= 0; k--) {
    const change = changes[k];
    const i = change.left === null ? -1 : a.keys.get(change.left);
    const j = change.right === null ? -1 : b.keys.get(change.right);
    if (i === undefined || j === undefined || (i < 0 && j < 0)) continue;
    if (forward[i] !== undefined || backward[j] !== undefined) continue;
    if (i >= 0) forward[i] = j;
    if (j >= 0) backward[j] = i;
    manual.push(change);
  }
  // Uniqueness is global. Resolving one duplicate never justifies guessing
  // which other copy to link, even when only one unpaired chapter remains.
  for (const field of ['full', 'subject'] as const) {
    for (const [name, i] of a[field]) {
      const j = b[field].get(name);
      if (
        i < 0 ||
        j === undefined ||
        j < 0 ||
        forward[i] !== undefined ||
        backward[j] !== undefined
      )
        continue;
      forward[i] = j;
      backward[j] = i;
    }
  }
  return {
    left: left.map((_, i) => forward[i] ?? -1),
    right: right.map((_, j) => backward[j] ?? -1),
    manual: manual.reverse(),
  };
}

type Side = 'left' | 'right';

/** One dialog edit. Reuse manual for a no-op so undo has no empty steps. */
export function reviseMatch(
  chapters: Record<Side, Chapter[]>,
  matches: ReturnType<typeof matchChapters>,
  edit:
    | { left: number; right: number }
    | { side: Side; index: number; action: 'unlink' | 'auto' },
): Correction[] {
  const { manual } = matches;
  if ('side' in edit && edit.action === 'auto') {
    const { side, index } = edit;
    const own = chapters[side][index];
    if (!own || !manual.length) return manual;
    const other = side === 'left' ? 'right' : 'left';
    const automatic = matchChapters(chapters.left, chapters.right, []);
    const peer = chapters[other][automatic[side][index]];
    // Unlink mutes both ends. Release the automatic partner's mute as
    // well, but never take it away from a different explicit pairing.
    const result = manual.filter(
      (c) =>
        c[side] !== own.key && !(c[side] === null && c[other] === peer?.key),
    );
    return result.length === manual.length ? manual : result;
  }

  const unlink = 'side' in edit;
  const i = !unlink
    ? edit.left
    : edit.side === 'left'
      ? edit.index
      : matches.right[edit.index];
  const j = !unlink
    ? edit.right
    : edit.side === 'right'
      ? edit.index
      : matches.left[edit.index];
  const left = chapters.left[i],
    right = chapters.right[j];
  if (!left || !right || (!unlink && matches.left[i] === j)) return manual;

  const result = manual.filter(
    (c) => c.left !== left.key && c.right !== right.key,
  );
  const oldLeft = chapters.left[matches.right[j]];
  const oldRight = chapters.right[matches.left[i]];
  if (oldLeft) result.push({ left: oldLeft.key, right: null });
  if (oldRight) result.push({ left: null, right: oldRight.key });
  if (!unlink) result.push({ left: left.key, right: right.key });
  return result;
}
