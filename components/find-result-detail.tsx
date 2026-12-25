import type { SearchMatch, TargetSearchResult } from '@/lib/compact-search';

export function findChapter(item: TargetSearchResult, match: SearchMatch) {
  const chapters = item.chapters ?? [];
  let low = 0,
    high = chapters.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (chapters[mid].from <= match.from) low = mid + 1;
    else high = mid;
  }
  return chapters[low - 1]?.title;
}

export function FindSnippet({
  item,
  match,
  inline = false,
}: {
  item: TargetSearchResult;
  match: SearchMatch;
  inline?: boolean;
}) {
  const lookBehind = Math.max(0, match.from - (inline ? 11 : 45));
  const start = inline ? lookBehind + item.text.slice(lookBehind, match.from).lastIndexOf('\n') + 1 : lookBehind;
  const after = inline ? item.text.slice(match.to,match.to+18).split('\n',1)[0] : '';
  const end = inline ? match.to + after.length : Math.min(item.text.length, match.to + 90);
  const compact = (value: string) => value.replace(/[\r\n]+/g, ' ');
  return (
    <span className="find-snippet">
      {start > 0 && (!inline || item.text[start-1] !== '\n') && '…'}
      {compact(item.text.slice(start, match.from))}
      <mark>{compact(item.text.slice(match.from, match.to))}</mark>
      {compact(item.text.slice(match.to, end))}
      {end < item.text.length && (!inline || item.text[end] !== '\n') && '…'}
    </span>
  );
}
