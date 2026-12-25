import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { RangeResult, RangeSource, RangeHit } from '@/lib/workspace-find-range';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { RangeFindContext } from './workspace-find-context';
import './workspace-find-range.css';

type Props = {
  input: RangeSource; current: number;
  t: (key: string) => string;
  onReveal: (hit: RangeHit) => void;
};

/** Keep results attached to the immutable source, never to chapter titles. */
export function WorkspaceFindRange(props: Props) {
  const { input } = props;
  const source = 'book' in input ? input.book.source : input.original.source;
  return <RangePanel key={JSON.stringify([source.sourceId, source.byteVersion, source.byteLength])} {...props} />;
}

function RangePanel({ input, current, t, onReveal }: Props) {
  const context = useContext(RangeFindContext);
  const book = 'book' in input ? input.book : undefined;
  const count = 'book' in input ? input.book.chapters.length : input.original.pageCount;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [range, setRange] = useState(() => count > 1024 ? String(Math.max(0, current) + 1) : '1-' + count);
  const [result, setResult] = useState<RangeResult>();
  const [error, setError] = useState(false);
  const [progress, setProgress] = useState('');
  const [active, setActive] = useState<number>();
  const operation = useRef<AbortController | null>(null);
  // Closing or replacing the search relinquishes the in-flight reader.
  // Explicit cancellation keeps it attached to report partial results.
  const detachSearch = useCallback(() => {
    const pending = operation.current;
    operation.current = null;
    pending?.abort();
    setProgress('');
  }, []);
  const title = t(book ? '查找指定章节' : '查找指定页');
  const request = context?.request, consume = context?.consume;
  useEffect(() => {
    if (!book || !request || book.source.sourceId !== request.sourceId || book.source.byteVersion !== request.byteVersion) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      detachSearch();
      setActive(undefined);
      setQuery(request.query); setResult(undefined); setError(false); setOpen(true); consume?.();
    });
    return () => { cancelled = true; };
  }, [book, request, consume, detachSearch]);
  useEffect(() => () => { operation.current?.abort(); operation.current = null; }, []);
  const run = async () => {
    if (operation.current || !query.trim() || !range.trim()) return;
    const controller = new AbortController();
    operation.current = controller;
    setProgress(t('正在搜索…')); setResult(undefined); setError(false); setActive(undefined);
    try {
      const { findInRange } = await import('@/lib/workspace-find-range');
      if (operation.current !== controller) return;
      const value = await findInRange(input, range, query, controller.signal, (n, total) => {
        if (operation.current === controller) setProgress(n + '/' + total);
      });
      if (operation.current === controller) setResult(value);
    } catch { if (operation.current === controller) setError(true); }
    finally {
      if (operation.current === controller) { operation.current = null; setProgress(''); }
    }
  };
  const close = () => { detachSearch(); setOpen(false); };
  return <>
    <Button variant="ghost" size="icon" title={title} aria-label={title} disabled={!count}
      onClick={() => { if (!result && !query) setQuery(context?.query ?? ''); setOpen(true); }}><ChevronDown /></Button>
    {open && <DialogFrame title={title} className="library-task-dialog workspace-find-range"
      initialFocus={active === undefined ? '.range-query' : '[aria-current=true]'}
      onClose={close} closeLabel={t('关闭')}
      actions={progress
        ? <Button variant="outline" onClick={() => operation.current?.abort()}>{t('取消查找')}</Button>
        : <Button disabled={!query.trim() || !range.trim()} onClick={run}>{t('开始查找')}</Button>}>
      <label>{t('查找内容')}<input className="range-query" disabled={!!progress} value={query}
        onKeyDown={event => { if (event.key === 'Enter' && !isCompositionKey(event.nativeEvent)) { event.preventDefault(); void run(); } }}
        onChange={event => { setQuery(event.target.value); setResult(undefined); setError(false); }} /></label>
      <label>{t(book ? '章节序号' : '页码')} (1–{count})
        <input disabled={!!progress} placeholder="1,3-5" value={range}
          onKeyDown={event => { if (event.key === 'Enter' && !isCompositionKey(event.nativeEvent)) { event.preventDefault(); void run(); } }}
          onChange={event => { setRange(event.target.value); setResult(undefined); setError(false); }} />
      </label>
      <small>{t(book ? '仅查所选章节正文，不载入插图。' : '仅查所选页文字层，不启动识别。')} {t('按原文查找，忽略大小写。范围示例 1,3-5。')}</small>
      {error && <p role="alert">{t('请检查范围和查找词。一次最多选 1024 项，查找词最多 1024 字符。')}</p>}
      {progress && <output aria-live="polite">{progress}</output>}
      {result && <>
        <output aria-live="polite">
          {result.stop && <strong>{t(result.stop === 'limit' ? '已达 200 处匹配或 400 万字符上限，请缩小范围。' :
            result.stop === 'cancelled' ? '搜索已取消' : '读取失败')} </strong>}
          {t('已查正文')} {result.units.filter(unit => unit.status === 'searched').length}/{result.requested.length}
          {' · '}{result.hits.length} {t('处匹配')}
        </output>
        {(['searched', 'partial', 'empty', 'failed', 'limit', 'unfinished'] as const).map(status => {
          const numbers = status === 'unfinished' ? result.requested.slice(result.units.length)
            : result.units.filter(unit => unit.status === status).map(unit => unit.index);
          if (!numbers.length) return null;
          const label = { searched: '已查正文', partial: '仅部分文字', empty: '无可靠文字', failed: '读取失败', limit: '超出读取限制', unfinished: '未查完' }[status];
          return <small key={status}>{t(label)} · {numbers.map(n => n + 1).join(', ')}</small>;
        })}
        {result.hits.map((hit, i) => <button key={i} className="range-hit" aria-current={active === i}
          onClick={() => { setActive(i); close(); onReveal(hit); }}>
          <strong>{hit.index + 1} {t(book ? '章节' : '页')}</strong> {hit.snippet}
        </button>)}
      </>}
    </DialogFrame>}
  </>;
}
