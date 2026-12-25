import { MaloIcon } from './malo-icon';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { scrollFraction, scrollToFraction, useComparisonViewport } from '@/hooks/use-comparison-viewport';
import { DualDocumentColumns } from './dual-document-columns';
import { ReadingZoom } from './reading-edge-tools';
import { Button } from './ui/button';
import './comparison-controls.css';

export type ComparisonSide = 'left' | 'right';

export function ComparisonLink({ linked, label, title, onToggle, showDisconnected }: {
  linked: boolean;
  label: ReactNode;
  title?: string;
  onToggle: () => void;
  showDisconnected?: boolean;
}) {
  const icon = showDisconnected ? linked ? 'linked' : 'unlinked' : linked ? 'sync' : 'unsync';
  return <button type="button" title={title} aria-pressed={linked} onClick={onToggle}>
    <MaloIcon name={icon} />{label}
  </button>;
}

export function ComparisonSideControl({ side, labels, onSide, label, className }: {
  side: ComparisonSide;
  labels: readonly [string, string];
  onSide: (side: ComparisonSide) => void;
  label: string;
  className?: string;
}) {
  return <fieldset className={`comparison-side-control${className ? ` ${className}` : ''}`} aria-label={label}>
    {(['left', 'right'] as const).map((item, index) =>
      <Button key={item} size="sm" variant="ghost" aria-pressed={item === side}
        onClick={() => onSide(item)}>{labels[index]}</Button>,
    )}
  </fieldset>;
}

export function ComparisonStatus({ linked, onToggle, zoom, onZoom, t }: {
  linked: boolean;
  onToggle: () => void;
  zoom: number;
  onZoom: (delta: number | null) => void;
  t: (value: string) => string;
}) {
  return <footer className="comparison-view-status">
    <ComparisonLink linked={linked} label={t('按进度联动')} onToggle={onToggle} />
    <ReadingZoom zoom={zoom} onZoom={onZoom} t={t} />
  </footer>;
}

export function ComparisonPreview({ labels, regionLabels = labels, children, t }: {
  labels: readonly [string, string];
  regionLabels?: readonly [string, string];
  children: readonly [ReactNode, ReactNode];
  t: (value: string) => string;
}) {
  const left = useRef<HTMLDivElement>(null), right = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(50);
  const [side, setSide] = useState<ComparisonSide>('left');
  const [linked, setLinked] = useState(false);
  const switchProgress = useRef<number | null>(null);
  const viewport = useComparisonViewport(left, right);
  useLayoutEffect(() => {
    const pane = (side === 'left' ? left : right).current;
    if (pane && switchProgress.current !== null) scrollToFraction(pane, switchProgress.current);
    switchProgress.current = null;
  }, [side]);
  const pane = (which: ComparisonSide, index: 0 | 1) => <section className="compare-pane comparison-preview-pane" aria-label={regionLabels[index]} data-comparison-side={which}>
    <h3 className="document-header">{labels[index]}</h3>
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard access to scrolling content. */}
    <div className="comparison-preview-body" tabIndex={0} ref={which === 'left' ? left : right}
      onScroll={event => linked && viewport.follow(event.currentTarget, (which === 'left' ? right : left).current)}>
      <div style={{ zoom: viewport.zoom / 100 }} data-comparison-anchor>{children[index]}</div>
    </div>
  </section>;
  const onSide = (next: ComparisonSide) => {
    if (next === side) return;
    const from = (side === 'left' ? left : right).current;
    switchProgress.current = linked && from ? scrollFraction(from) : null;
    setSide(next);
  };
  return <div className="comparison-reader compact-comparison comparison-preview" data-mobile-side={side}>
    <ComparisonSideControl side={side} labels={labels} label={t('阅读视图')} onSide={onSide} />
    <DualDocumentColumns ratio={ratio} onRatio={setRatio} label={t('调整双文档宽度')} onKeyDown={viewport.onZoomKeyDown}>
      {pane('left', 0)}{pane('right', 1)}
    </DualDocumentColumns>
    <ComparisonStatus linked={linked} onToggle={() => setLinked(!linked)} zoom={viewport.zoom} onZoom={viewport.changeZoom} t={t} />
  </div>;
}
