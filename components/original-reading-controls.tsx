import { isCompositionKey } from '@/lib/keyboard-composition';
import { MaloIcon } from './malo-icon';
import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { OriginalSource } from '@/lib/original-source';
import type { OriginalOutline } from '@/lib/original-outline';
import type { OriginalPageSize } from '@/lib/original-reading-layout';

/** Uses the open read-only source. It never creates a recognition task. */
export function OriginalReadingControls({
  source,
  pageIndex,
  size,
  onSize,
  onPage,
  compact, t,
}: {
  source: OriginalSource;
  pageIndex: number;
  compact?:boolean;
  size: OriginalPageSize;
  onSize: (size: OriginalPageSize) => void;
  onPage: (index: number) => void;
  t: (key: string) => string;
}) {
  const [input, setInput] = useState<{ page: number; text: string } | null>(
    null,
  );
  const [outline, setOutline] = useState<OriginalOutline | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(!!source.outline);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!source.outline) return;
    const controller = new AbortController();
    void source
      .outline(controller.signal)
      .then(
        (value) => {
          if (!controller.signal.aborted) setOutline(value);
        },
        () => {
          if (!controller.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [source, attempt]);
  const loadOutline = () => {
    if (failed && !loading) {
      setLoading(true);
      setFailed(false);
      retry((value) => value + 1);
    }
  };
  const jump = () => {
    if (!input || input.page !== pageIndex) return;
    const value = Number(input.text);
    if (Number.isSafeInteger(value) && value >= 1 && value <= source.pageCount)
      onPage(value - 1);
    setInput(null);
  };
  const [pagePrefix, pageSuffix] = t('第 {n} 页').split('{n}');
  const stops=[25,50,75,100,125,150,200,300];
  const position=typeof size==='number'?stops.indexOf(size): -1;
  const zoom=(delta:number)=>onSize(stops[position<0 ? 3 : position+delta]);
  const markers=outline?.entries.filter(entry=>entry.pageIndex!==null && entry.level===0) ?? [];
  const active=markers.findLastIndex(item=>item.pageIndex!<=pageIndex);
  const offset=Math.max(0,Math.min(markers.length-7,active-3));
  return (
    <>
      {source.kind==='pdf' && <div className="malo-original-page">
      <button type="button" aria-label={t('上一页')} disabled={pageIndex<=0} onClick={()=>onPage(pageIndex-1)}><MaloIcon name="previousPage"/></button>
      <label className="original-page-jump">
        {compact ? <span className="proof-page-label">{pagePrefix.trim()}</span> : <span className="original-page-label">{t('页码')}</span>}
        <input
          type="number"
          min={1}
          max={source.pageCount}
          aria-label={t('原件页码')}
          value={input?.page === pageIndex ? input.text : pageIndex + 1}
          onChange={(event) =>
            setInput({ page: pageIndex, text: event.target.value })
          }
          onBlur={jump}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              jump();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setInput(null);
            }
          }}
        />
        {compact && pageSuffix?.trim() && <span className="proof-page-label">{pageSuffix.trim()}</span>}
        <span>/ {source.pageCount}</span>
      </label>
      <button type="button" aria-label={t('下一页')} disabled={pageIndex>=source.pageCount-1} onClick={()=>onPage(pageIndex+1)}><MaloIcon name="nextPage"/></button>
      </div>}
      <div className="malo-original-scale">
      <button type="button" aria-label={t('缩小原件')} disabled={position<1} onClick={()=>zoom(-1)}><MaloIcon name="zoomOut"/></button>
      <label>
      <select
        className="original-reading-zoom"
        aria-label={t('原件倍率')}
        value={size}
        onChange={(event) =>
          onSize(
            event.target.value === 'width' || event.target.value === 'page'
              ? event.target.value
              : Number(event.target.value),
          )
        }
      >
        <option value="width">{t('适宽')}</option>
        <option value="page">{t('整页')}</option>
        {stops.map((value) => (
          <option key={value} value={value}>
            {value}%
          </option>
        ))}
      </select><ChevronDown aria-hidden="true"/></label>
      <button type="button" aria-label={t('放大原件')} disabled={position===stops.length-1} onClick={()=>zoom(1)}><MaloIcon name="zoomIn"/></button>
      </div>
      {source.kind === 'pdf' && !compact && (
        <nav className="malo-original-rail" aria-label={t('原件目录')}>
        <label title={t('原件目录')}><MaloIcon name="outline"/>
        <select
          className="original-outline-picker"
          aria-label={t('原件目录')}
          value=""
          onFocus={loadOutline}
          onPointerDown={loadOutline}
          onChange={(event) => {
            const entry = outline?.entries[Number(event.target.value)];
            if (entry?.pageIndex !== null && entry?.pageIndex !== undefined)
              onPage(entry.pageIndex);
          }}
        >
          <option value="">
            {t(
              loading
                ? '正在读取目录…'
                : failed
                  ? '目录读取失败，重新打开重试'
                  : outline
                    ? outline.entries.length
                      ? '原件目录'
                      : '此PDF没有目录'
                    : '原件目录',
            )}
          </option>
          {outline?.entries.map((entry, index) => (
            <option
              key={index}
              value={index}
              disabled={entry.pageIndex === null}
            >
              {'— '.repeat(Math.min(4, entry.level))}
              {entry.title}
              {entry.pageIndex === null
                ? ` · ${t('无法定位')}`
                : ` · ${entry.pageIndex + 1}`}
            </option>
          ))}
          {outline?.truncated && (
            <option disabled>{t('目录较长，仅显示前1000项或16层。')}</option>
          )}
        </select></label>
        {markers.slice(offset,offset+7).map((entry,i)=>
          <button key={i} type="button" title={entry.title} aria-label={entry.title}
            aria-current={active===offset+i?'location':undefined}
            onClick={()=>onPage(entry.pageIndex!)}>{String(offset+i+1).padStart(2,'0')}</button>
        )}
        </nav>
      )}
    </>
  );
}
