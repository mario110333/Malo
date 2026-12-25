import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useWorkspaceFind } from '@/components/workspace-find-context';
import type { OriginalSource } from '@/lib/original-source';
import type { RecognitionPage, SourceLocation } from '@/lib/document-intelligence';
import type { FindLocation } from '@/components/workspace-find-types';

// Reuse the open original and its existing reliable per-page text reader. No OCR/index job.
export function useOriginalFind(options: {
  id: string;
  source?: OriginalSource;
  pageIndex: number;
  pane: { current: HTMLElement | null };
  pending?: boolean;
  t: (key: string) => string;
  reveal: (location: SourceLocation) => void;
  restore: (location: FindLocation) => void;
}) {
  const find = useWorkspaceFind(), register = find?.register;
  const active = !!find?.expanded && find.focusedId === options.id && find.object === 'original';
  const { id, source, pageIndex, pane, pending, t } = options;
  const [read, setRead] = useState<{ source: OriginalSource; page: number; result: RecognitionPage | null; failed: boolean } | null>(null);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const result = read && read.source === source && read.page === pageIndex ? read : null;
  useEffect(() => {
    if (!active || !source) return;
    const controller = new AbortController();
    void source.extractTextPage(pageIndex, { materialId: id, resultId: `search-${id}-${pageIndex}`, optionsVersion: 'search-current-page-v1', signal: controller.signal }).then(
      value => { if (!controller.signal.aborted) setRead({ source, page: pageIndex, result: value, failed: false }); },
      () => { if (!controller.signal.aborted) setRead({ source, page: pageIndex, result: null, failed: true }); },
    );
    return () => controller.abort();
  }, [active, source, pageIndex, id]);
  useEffect(() => {
    if (!register || !id) return;
    const version = source ? `${source.source.sourceId}:${source.source.byteVersion}:${source.source.byteLength}` : '';
    const reliable = result?.result?.state === 'complete' ? result.result : null;
    const text = reliable?.rawText ?? '';
    const coverage = !source ? t(pending ? '正在准备原件；尚未搜索' : '原件不可用；尚未搜索')
      : `${t('原件')} ${pageIndex + 1}/${source.pageCount} · ${t(!result ? '当前页尚未读取文字' : result.failed ? '当前页文字读取失败，未覆盖' : !reliable ? '当前页无可靠文字，未覆盖；可搜索校订稿' : '仅搜索当前页可靠文字')}${source.pageCount > 1 ? ` · ${source.pageCount - 1} ${t('页尚未搜索')}` : ''}`;
    return register(id, 'original', {
      text: () => text, chapters: () => [], anchor: () => 0, coverage, pending: active && !!source && !result,
      view: () => pane.current,
      capture: () => source && pane.current ? { version, page: pageIndex, offset: pane.current.scrollTop / Math.max(1, pane.current.clientWidth), quote: '', top: pane.current.scrollTop } : null,
      restore: saved => {
        if (!source || saved.version !== version || saved.page === undefined || saved.page >= source.pageCount) return false;
        latest.current.restore(saved); return true;
      },
      highlight: () => {},
      reveal: match => {
        const block = reliable?.blocks.find(block => block.range && match.from >= block.range.start && match.from < block.range.start + block.range.length);
        if (block) latest.current.reveal(block.location);
      },
    });
  }, [register, id, source, pageIndex, pane, pending, result, t, active]);
}
