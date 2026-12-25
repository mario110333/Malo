/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- Scrollable read-only diff panes need keyboard focus. */
import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { MaloIcon } from './malo-icon';
import { ReadingZoom } from './reading-edge-tools';
import { Button } from '@/components/ui/button';
import { openTaskModal } from '@/lib/dialog-focus';
import { boundedTextDifferences, type TextDifference } from '@/lib/bounded-text-diff';
import { useComparisonViewport } from '@/hooks/use-comparison-viewport';
import { DualDocumentColumns } from './dual-document-columns';
import { ComparisonSideControl, type ComparisonSide } from './comparison-controls';
import './file-comparison-diff.css';

type ComparisonLine = { text: string; start: number; end: number };
function comparisonLines(content: string): ComparisonLine[] | null {
  const lines: ComparisonLine[] = [];
  for (const match of content.matchAll(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)) {
    if (lines.length === 450) return null;
    lines.push({ text: match[0].replace(/[\r\n]+$/, ''), start: match.index, end: match.index + match[0].length });
  }
  if (!lines.length || /[\r\n]$/.test(content)) lines.push({ text: '', start: content.length, end: content.length });
  return lines.length <= 450 ? lines : null;
}
function sideRange(change: TextDifference, side: 'local' | 'disk') {
  return side === 'local' ? [change.beforeStart, change.beforeEnd] : [change.afterStart, change.afterEnd];
}
function DifferenceLine({ line, last, side, changes, active, t }: {
  line: ComparisonLine; last: boolean; side: 'local' | 'disk'; changes: readonly TextDifference[]; active: number; t: (key: string) => string;
}) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  changes.forEach((change, index) => {
    const [start, end] = sideRange(change, side);
    if (start === end ? start < line.start || start >= line.end && !(last && start === line.end)
      : start >= line.end || end <= line.start) return;
    const from = Math.min(line.text.length, Math.max(0, start - line.start));
    const to = Math.min(line.text.length, Math.max(from, end - line.start));
    if (from > cursor) parts.push(line.text.slice(cursor, from));
    parts.push(<mark key={index} className="comparison-difference" data-side={side} data-change-index={index}
      data-active={active === index || undefined} data-empty={from === to || undefined}
      aria-label={from === to ? t('此侧没有对应文字或仅换行变化') : undefined}>{line.text.slice(from, to)}</mark>);
    cursor = Math.max(cursor, to);
  });
  if (cursor < line.text.length) parts.push(line.text.slice(cursor));
  return <span className="comparison-line-text">{parts.length ? parts : line.text || ' '}</span>;
}

export function FileTextComparison({ local, disk, revision, t, busy = false, beforeLabel = '我的修改', afterLabel = '原文件更新', navigationLabel = '文件变化导航' }: {
  local: string; disk: string; revision?: string; t: (key: string) => string; busy?: boolean;
  beforeLabel?: string; afterLabel?: string; navigationLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const difference = useMemo(() => boundedTextDifferences(local, disk), [local, disk]);
  const lines = useMemo(() => local.length + disk.length <= 200_000
    ? { local: comparisonLines(local), disk: comparisonLines(disk) } : { local: null, disk: null }, [local, disk]);
  const showLineChanges = !!lines.local && !!lines.disk;
  const left = useRef<HTMLElement>(null), right = useRef<HTMLElement>(null);
  const viewport = useComparisonViewport(left, right, 100, true, showLineChanges ? 'lines' : 'text');
  const [ratio, setRatio] = useState(50);
  const [side, setSide] = useState<ComparisonSide>('left');
  const [shownRevision, setShownRevision] = useState(revision);
  const [selection, setSelection] = useState<{ local: string; disk: string; index: number } | null>(null);
  // Only explicit file refresh changes the revision. Release the old text and
  // show the new file on narrow screens, keeping the user's split and zoom.
  if (shownRevision !== revision) {
    setShownRevision(revision);
    setSelection(null);
    setSide('right');
  }
  const active = selection?.local === local && selection.disk === disk ? selection.index : -1;
  useEffect(() => {
    if (active < 0 || !difference.changes[active]) return;
    const dialog = ref.current!;
    if (showLineChanges) {
      dialog.querySelectorAll<HTMLElement>(`[data-change-index="${active}"]`).forEach(element => {
        if (element.getClientRects().length) element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      });
    } else {
      dialog.querySelectorAll<HTMLTextAreaElement>('.comparison-columns textarea').forEach((element, index) => {
        const [start, end] = sideRange(difference.changes[active], index === 0 ? 'local' : 'disk');
        const source = index === 0 ? local : disk;
        // Textareas normalize CRLF/CR to LF; the diff retains source UTF-16 offsets.
        const prefix = source.slice(0, start).replace(/\r\n|\r/g, '\n');
        element.setSelectionRange(prefix.length, prefix.length + source.slice(start, end).replace(/\r\n|\r/g, '\n').length);
        if (!element.clientHeight) return;
        const line = prefix.match(/\n/g)?.length ?? 0;
        const count = (element.value.match(/\n/g)?.length ?? 0) + 1;
        const cssHeight = parseFloat(getComputedStyle(element).lineHeight);
        // Uniform, unwrapped lines avoid accumulated fractional-pixel drift at the tail.
        const height = count * cssHeight > element.clientHeight ? element.scrollHeight / count : cssHeight;
        element.scrollTop = Math.max(0, line * height - element.clientHeight / 3);
        const body = dialog.closest<HTMLElement>('.comparison-body,.task-dialog-body')!;
        const top = element.getBoundingClientRect().top + line * height - element.scrollTop;
        const bounds = body.getBoundingClientRect();
        if (top < bounds.top || top + height > bounds.bottom) body.scrollTop += top - bounds.top - 8;
      });
    }
  }, [active, difference, showLineChanges, local, disk, side]);
  const labels = [t(beforeLabel), t(afterLabel)] as const;
  const pane = (which: ComparisonSide, version: 'local' | 'disk', title: string, content: string) => {
    const paneRef = which === 'left' ? left : right;
    const scrollProps = {
      ref: (node: HTMLElement | null) => { paneRef.current = node; },
      style: { fontSize: `${14 * viewport.zoom / 100}px` },
      'aria-label': title,
    };
    return <section className="compare-pane" data-comparison-side={which}><h3 className="document-header">{title}</h3>
      {showLineChanges ? <div className="comparison-lines" tabIndex={0} {...scrollProps}>{lines[version]!.map((line, index, rows) =>
        <span className="comparison-line" data-comparison-anchor key={index}>
          <span className="comparison-line-number" aria-hidden="true">{index + 1}</span>
          <DifferenceLine line={line} last={index === rows.length - 1} side={version} changes={difference.changes} active={active} t={t} />
        </span>)}</div> : <textarea readOnly spellCheck={false} wrap="off" value={content} {...scrollProps} />}
    </section>;
  };
  return <div className="file-text-comparison comparison-reader compact-comparison" data-mobile-side={side} ref={ref}>
      <nav className="file-comparison-diff-nav" aria-label={t(navigationLabel)}>
        <Button variant="ghost" size="sm" disabled={busy || active <= 0}
          onClick={() => setSelection({ local, disk, index: active - 1 })}>{t('上一处变化')}</Button>
        <output aria-live="polite">{difference.changes.length ? active < 0
          ? `${t('变化范围')} ${difference.changes.length}` : `${active + 1} / ${difference.changes.length}` : t('文字内容相同')}</output>
        <Button variant="ghost" size="sm" disabled={busy || active + 1 >= difference.changes.length}
          onClick={() => setSelection({ local, disk, index: active + 1 })}>{t('下一处变化')}</Button>
      </nav>
      {difference.limited && <p className="file-comparison-diff-limit">{t('内容较长或差异较多，部分变化合并为范围；未自动合并正文。')}</p>}
      {!showLineChanges && <p className="file-comparison-diff-limit">{t('长文显示完整只读文本；变化导航按范围定位。')}</p>}
      <ComparisonSideControl side={side} labels={labels} label={t('阅读视图')} onSide={setSide} />
      <DualDocumentColumns ratio={ratio} onRatio={setRatio} label={t('调整双文档宽度')} onKeyDown={event => {
        if (isCompositionKey(event.nativeEvent)) return;
        viewport.onZoomKeyDown(event);
        if (event.key !== 'F3' || busy || !difference.changes.length) return;
        event.preventDefault();
        const count = difference.changes.length;
        const index = active < 0 ? (event.shiftKey ? count - 1 : 0) : (active + count + (event.shiftKey ? -1 : 1)) % count;
        setSelection({ local, disk, index });
      }}>
        {pane('left', 'local', labels[0], local)}{pane('right', 'disk', labels[1], disk)}
      </DualDocumentColumns>
      <footer className="comparison-view-status">
        <ReadingZoom zoom={viewport.zoom} onZoom={viewport.changeZoom} t={t}/>
      </footer>
    </div>;
}

export function FileComparison({ local, disk, revision, name, notice, onClose, onReload, onRefresh, onSaveAs, t }: {
  local: string; disk: string; revision?: string; name?: string; onClose: () => void;
  notice?: string; onRefresh?: () => Promise<void>;
  onReload?: () => boolean | Promise<boolean>; onSaveAs?: () => Promise<boolean>;
  t: (key: string) => string;
}) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current!, cleanup = openTaskModal(dialog);
    dialog.querySelector<HTMLButtonElement>('[data-dialog-close]')?.focus();
    return cleanup;
  }, []);
  const reload = async () => {
    if (busy || (!onRefresh && !onReload)) return;
    setBusy(true); setError('');
    try {
      if (onRefresh) await onRefresh();
      else if (await onReload?.()) onClose();
    } catch { setError(t('重新加载失败，可重试。')); }
    finally { setBusy(false); }
  };
  const saveAs = async () => {
    if (busy || !onSaveAs) return;
    setBusy(true); setError('');
    try {
      if (await onSaveAs()) onClose();
    } catch { setError(t('另存为失败，可重试。')); }
    finally { setBusy(false); }
  };
  return <dialog className="file-comparison" ref={ref} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="comparison-head"><h2 id={titleId}>{t('查看文件更新')}</h2>
      <Button data-dialog-close variant="ghost" size="icon" aria-label={t('返回')} disabled={busy} onClick={onClose}><MaloIcon name="close" /></Button>
    </header>
    <div className="comparison-body">
      <div className="comparison-context"><MaloIcon name="file" />
        {name && <strong title={name}>{name}</strong>}
        <span aria-live="polite">{notice ?? t('原文件有更新')}</span>
      </div>
      <FileTextComparison local={local} disk={disk} revision={revision} t={t} busy={busy} />
      <div className="comparison-note"><MaloIcon name="failed" /><div><strong>{t('仅比较，不自动合并')}</strong>
        <p>{t('使用原文件更新前，会确认是否放弃我的修改。')}</p></div></div>
      {error && <p className="comparison-error" role="alert">{error}</p>}
    </div>
    <footer className="comparison-actions">
      <Button variant="outline" disabled={busy} onClick={onClose}>{t('继续修改')}</Button>
      {onSaveAs && <Button variant="outline" disabled={busy} onClick={() => void saveAs()}>{t('我的修改另存为')}</Button>}
      {onRefresh || onReload ? <Button disabled={busy} onClick={reload}>{t(onRefresh ? '刷新比较' : '使用原文件更新')}</Button> : null}
    </footer>
  </dialog>;
}
