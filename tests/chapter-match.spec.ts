import { expect, test } from '@playwright/test';
import {
  chapterHeadings,
  matchChapters,
  reviseMatch,
} from '../lib/chapter-match';

function chapters(...titles: string[]) {
  return chapterHeadings([
    { level: 1, title: 'Book' },
    ...titles.map((title) => ({ title, level: 2 })),
  ]);
}

test('rail levels skip a lone title and preserve full outline offsets', () => {
  expect(chapterHeadings([])).toEqual([]);
  expect(chapters()).toEqual([]);
  const toc = [
    { title: 'Book', level: 1 },
    { title: 'Methods', level: 3 },
    { title: 'Details', level: 4 },
    { title: 'Results', level: 3 },
  ];
  const left = chapterHeadings(toc);
  expect(left.map((h) => h.index)).toEqual([1, 3]);
  expect(
    chapterHeadings([...toc, { title: 'Appendix', level: 1 }]).map(
      (h) => h.index,
    ),
  ).toEqual([0, 4]);
  expect(
    matchChapters(left, chapters('Results', 'New', 'Methods'), []),
  ).toEqual({ left: [2, 0], right: [1, -1, 0], manual: [] });
});

test('keys survive unrelated insertions without colliding with literal suffixes or truncated titles', () => {
  const long = '长标题'.repeat(120);
  const names = [
    '摘要',
    '摘要',
    '摘要-2',
    '["摘要",2,1]',
    long + '甲',
    long + '乙',
  ];
  const left = chapters(...names);
  const keys = left.map((h) => h.key);
  expect(new Set(keys).size).toBe(names.length);
  expect(
    chapters('新增', ...names)
      .slice(1)
      .map((h) => h.key),
  ).toEqual(keys);
  const mute = { left: left[1].key, right: null };
  expect(matchChapters(chapters('摘要'), [], [mute]).manual).toEqual([]);
});

test('renumbered chapters match in either order without losing years, product numbers or units', () => {
  const left = chapters(
    '第一章：安装与配置',
    '二、用户 手册',
    '（三）测试',
    '１．３　Web API',
    'Chapter IV: After-word',
    'Part One — History',
    '5G 入门',
    '2025 预算',
    '版本 3',
  );
  const right = chapters(
    'Chapter 1. ＷＥＢ-ＡＰＩ',
    '7. 用户手册',
    '第九节　测试！',
    '安装与配置',
    '2) AFTERWORD',
    'History',
    '4G 入门',
    '2024 预算',
    '版本 4',
  );
  const pairs = matchChapters(left, right, []);
  expect(pairs.left).toEqual([3, 1, 2, 0, 4, 5, -1, -1, -1]);
  expect(pairs.right).toEqual([3, 1, 2, 0, 4, 5, -1, -1, -1]);
});

test('a novel with only explicit chapter labels pairs unique equal labels, never just positions or bare numbers', () => {
  const left = chapters(
    '第一章',
    '第二章',
    '第三章',
    'Chapter 1',
    'Chapter 2',
    '第八章',
    '第八章',
    '7',
  );
  const right = chapters(
    'Chapter 2',
    '第三章',
    '第2章',
    '第一章',
    'Chapter 1',
    '第八章',
    '7',
    'Chapter 7',
  );
  expect(matchChapters(left, right, [])).toEqual({
    left: [3, -1, 1, 4, 0, -1, -1, -1],
    right: [4, 2, -1, 0, 3, -1, -1, -1],
    manual: [],
  });
});

test('missing, number-only and repeated names need user input, even after one duplicate is paired', () => {
  const names = [
    '',
    '　',
    '...',
    '2026',
    '（3）',
    '第八章 2026',
    'Ⅳ',
    '一、',
    '摘要',
    '摘要',
  ];
  const left = chapters(...names),
    right = chapters(...names);
  expect(matchChapters(left, right, []).left).toEqual(names.map(() => -1));
  const change = { left: left[9].key, right: right[8].key };
  const muted = { left: null, right: right[4].key };
  const pairs = matchChapters(left, right, [change, muted]);
  expect(pairs.left.slice(8)).toEqual([-1, 8]);
  expect(pairs.right.slice(8)).toEqual([9, -1]);
  expect(pairs.manual).toEqual([change, muted]);
  expect(matchChapters(left, [], [change, muted])).toEqual({
    left: names.map(() => -1),
    right: [],
    manual: [],
  });
});

test('a unique complete title wins when the shorter subject is ambiguous', () => {
  const left = chapters('第二章 背景', '第三章 背景', '引言');
  const right = chapters('背景', '第二章 背景', '开头', '引 言', '引言');
  expect(matchChapters(left, right, []).left).toEqual([1, -1, 4]);
});

test('last valid correction wins on both sides, a mute blocks automatic pairing and removing it restores the pair', () => {
  const left = chapters('A', 'B', 'C', 'D', 'E');
  const right = chapters('E', 'D', 'C', 'B', 'A');
  const link = { left: left[0].key, right: right[3].key };
  const skipLeft = { left: left[2].key, right: null };
  const skipRight = { left: null, right: right[1].key };
  const conflicting = [
    { left: left[1].key, right: link.right },
    { left: link.left, right: right[0].key },
    { left: skipLeft.left, right: skipRight.right },
  ];
  const changes = [
    ...conflicting,
    link,
    skipLeft,
    skipRight,
    { left: link.left, right: 'removed' },
    { left: 'deleted', right: link.right },
    { left: null, right: null },
  ];
  const pairs = matchChapters(left, right, changes);
  expect(pairs).toEqual({
    left: [3, -1, -1, -1, 0],
    right: [4, -1, -1, 0, -1],
    manual: [link, skipLeft, skipRight],
  });
  expect(matchChapters(left, right, [link]).left).toEqual([3, -1, 2, 1, 0]);
  expect(matchChapters(left, right, []).left).toEqual([4, 3, 2, 1, 0]);
});

test('replacing a line leaves both displaced chapters free, including old manual partners', () => {
  const left = chapters('甲', '乙', '丙', '丁');
  const right = chapters('丁', '丙', '乙', '甲');
  const pair = { left, right };
  const initial = matchChapters(left, right, []);
  const replace = { left: 0, right: 2 };
  const changed = reviseMatch(pair, initial, replace);
  const preview = matchChapters(left, right, changed);
  expect(preview.left).toEqual([2, -1, 1, 0]);
  expect(preview.right).toEqual([3, 2, 0, -1]);
  expect(preview.manual).toHaveLength(3);
  expect(reviseMatch(pair, preview, replace)).toBe(preview.manual);
  expect(reviseMatch(pair, initial, { left: 3, right: 0 })).toBe(
    initial.manual,
  );
  expect(reviseMatch(pair, preview, { left: -1, right: 1 })).toBe(
    preview.manual,
  );

  // Replace the manual partner with the free natural target. The displaced
  // chapter on the right must stay muted even when its old mate is available.
  const next = reviseMatch(pair, preview, { left: 0, right: 3 });
  const after = matchChapters(left, right, next);
  expect(after.left).toEqual([3, -1, 1, 0]);
  expect(after.manual).toContainEqual({ left: null, right: right[2].key });
  expect(after.manual).toContainEqual({ left: left[1].key, right: null });
  expect(preview.manual).toEqual(changed);
  expect(initial.manual).toEqual([]);
  expect(initial.left).toEqual([3, 2, 1, 0]);
});

test('unlink from either side mutes both ends, single chapter auto restores the opposite end too', () => {
  const left = chapters('序章', '中段', '末尾');
  const right = chapters('插曲', '末尾', '序章', '中段');
  const pair = { left, right };
  const initial = matchChapters(left, right, []);
  for (const side of ['left', 'right'] as const) {
    const index = side === 'left' ? 1 : 3;
    const unlink = { side, index, action: 'unlink' as const };
    const cut = reviseMatch(pair, initial, unlink);
    const preview = matchChapters(left, right, cut);
    expect(preview.left).toEqual([2, -1, 1]);
    expect(preview.right).toEqual([-1, 2, 0, -1]);
    expect(preview.manual).toHaveLength(2);
    expect(reviseMatch(pair, preview, unlink)).toBe(preview.manual);
    const auto = reviseMatch(pair, preview, { side, index, action: 'auto' });
    expect(matchChapters(left, right, auto)).toEqual(initial);
  }
});

test('single chapter auto leaves unrelated manual lines alone and switching sides preserves them', () => {
  const left = chapters('甲', '乙', '丙', '丁');
  const right = chapters('甲', '乙', '丙', '丁');
  const pair = { left, right };
  const before = matchChapters(left, right, [
    { left: left[0].key, right: right[1].key },
    { left: left[1].key, right: right[0].key },
    { left: left[2].key, right: right[3].key },
  ]);
  const auto = reviseMatch(pair, before, {
    side: 'left',
    index: 0,
    action: 'auto',
  });
  expect(auto).toEqual(before.manual.slice(1));
  const edited = matchChapters(left, right, auto);
  expect(edited.left).toEqual([-1, 0, 3, -1]);
  const reversed = matchChapters(
    right,
    left,
    auto.map((c) => ({ left: c.right, right: c.left })),
  );
  expect(reversed.left).toEqual(edited.right);
  expect(reversed.right).toEqual(edited.left);
});
