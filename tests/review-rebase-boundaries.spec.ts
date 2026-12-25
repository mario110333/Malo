import { expect, test } from '@playwright/test';
import { reviewConflict, retargetReview } from '../lib/review-retarget';
import { mergeReviewDraft, rebaseReviewDraft } from '../lib/ai-review-rebase';

test('a unique line moved into a different section cannot receive an old edit or undo', () => {
  for (const sep of ['\n\n', '\r\n\r\n', '\n']) {
    const draft = (a: string, b: string) => ['## 早班', a, '## 晚班', b].join(sep);
    const original = draft('需复查。', '已完成。');
    const suggestion = draft('需复查进水阀。', '已完成。');
    expect(rebaseReviewDraft(original, draft('已完工。', '需复查。'), suggestion)).toBeNull();
    expect(rebaseReviewDraft(suggestion, draft('已完工。', '需复查进水阀。'), original)).toBeNull();
    expect(rebaseReviewDraft(original, draft('已完工。', '已完成。'), suggestion)).toBeNull();
    expect(rebaseReviewDraft(original, draft('需复查。', '备忘。'), suggestion)).toBe(draft('需复查进水阀。', '备忘。'));
    expect(rebaseReviewDraft(original, '前言'+sep+original, suggestion)).toBe('前言'+sep+suggestion);
  }
});

test('reselection only offers current paragraphs and cannot retarget several changes at once', () => {
  const original = '## 甲\r\n\r\n确认。\r\n\r\n## 乙\r\n\r\n完工。';
  const live = original.replace('确认。', '手动改完。').replace('\r\n完工。', '\r\n确认。');
  const proposal = original.replace('确认。', '重新确认。');
  const conflict = reviewConflict(original, live, proposal)!;
  expect(conflict.targets.map(x => [x.heading, x.line])).toEqual([['甲',3],['乙',7]]);
  expect(retargetReview(conflict, -1)).toBeNull();
  expect(retargetReview(conflict, 0)).toBe(live.replace('手动改完。','重新确认。'));
  expect(retargetReview(conflict, 1)).toBe(live.replace('确认。','重新确认。'));
  expect(reviewConflict(original, live, proposal.replace('完工。','改动。'))).toBeNull();
  expect(reviewConflict(original, live, proposal.replace('重新确认。','# 结构变化'))).toBeNull();
});

test('a long single paragraph permits a distant append while protecting the edited line', () => {
  for (const length of [1999, 2000, 4001, 150000]) {
    const before = '甲'.repeat(length - 1) + '乙\n\n其余。';
    const after = before.replace('乙', '丙');
    const current = before + '补记。';
    expect(rebaseReviewDraft(before, current, after) === after + '补记。').toBe(true);
    expect(rebaseReviewDraft(after, after + '补记。', before) === current).toBe(true);
    expect(rebaseReviewDraft(before, current.replace('乙', '手改'), after)).toBeNull();
  }
});

test('a renamed or repeated heading cannot adopt a relocated line even with identical trailing text', () => {
  const original = '## 日志\r\n\r\n复查👩‍🔬。\r\n\r\n尾注。';
  const replacement = original.replace('复查', '二次核对');
  expect(rebaseReviewDraft(original, '## 日志\r\n\r\n已完成。\r\n\r\n' + original, replacement)).toBeNull();
  expect(rebaseReviewDraft(original, original.replace('日志', '早班'), replacement)).toBeNull();
  expect(rebaseReviewDraft(original, original + '🚲', replacement)).toBe(replacement + '🚲');
});

test('a multi-line diff beyond the budget is distinguished from a change to the same sentence', () => {
  const text = '原'.repeat(2500) + '\r\n第二行';
  expect(mergeReviewDraft(text, text + '\r\n补记', '新'.repeat(2500) + '\r\n第三行')).toEqual({value:null, reason:'limit'});
  expect(mergeReviewDraft('早班', '手改', '晚班')).toEqual({value:null, reason:'conflict'});
});
