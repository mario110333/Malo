import { localizeDocxLabels } from '@/lib/docx-reflow-labels';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { HtmlReader } from './html-reader';
import { DocxQuickView } from './docx-quick-view';
import { Button } from './ui/button';
import { docxSourceAnchors, type DocxReading, type DocxReadingPosition, type DocxSourceAnchor } from '@/lib/docx-reading';
import './docx-reader.css';

const originalText = (key: string) => key;

/** A visible DOCX content view. The host owns the original, progress and library registration. */
export function DocxReader({ reading, position, reveal, bodyStyle, onPosition, onSelection, onSourceLocation, onSourceSelection, onPositionMismatch, mode, onModeChange, onReady, onOpenOriginal, onFind, t = originalText }: {
  reading: DocxReading;
  position?: DocxReadingPosition;
  reveal?: { from: number; to: number; requestId: string | number };
  bodyStyle?: CSSProperties;
  onPosition?: (position: DocxReadingPosition) => void;
  onSelection?: (selection: { from: number; to: number; quote: string } | null) => void;
  onSourceLocation?: (anchors: readonly DocxSourceAnchor[] | null) => void;
  onSourceSelection?: (anchors: readonly DocxSourceAnchor[] | null) => void;
  onPositionMismatch?: () => void;
  mode?: 'quick' | 'reflow';
  onModeChange?: (mode: 'quick' | 'reflow') => void;
  onReady?: () => void;
  onFind?:()=>void;
  onOpenOriginal?: (original: Blob, name: string) => Promise<void>;
  t?: (key: string) => string;
}) {
  const prepareLabels = useCallback((root: HTMLElement) => localizeDocxLabels(root, t), [t]);
  useEffect(() => { onReady?.(); }, [onReady]);
  const sourceKey = JSON.stringify([reading.session.source.sourceId, reading.session.source.byteVersion]);
  const [local, setLocal] = useState<{ sourceKey: string; mode: 'quick' | 'reflow'; seenReveal?: string }>();
  const opening = useRef(false);
  const [officeStatus, setOfficeStatus] = useState<'idle' | 'opening' | 'failed' | 'mismatch'>('idle');
  async function openOriginal() {
    if (!onOpenOriginal || opening.current) return;
    opening.current = true;
    setOfficeStatus('opening');
    try {
      await onOpenOriginal(reading.original, reading.name);
      setOfficeStatus('idle');
    } catch (error) {
      setOfficeStatus(error && typeof error === 'object' && 'code' in error && error.code === 'docx-original-mismatch' ? 'mismatch' : 'failed');
    } finally {
      opening.current = false;
    }
  }
  const callbacks = useRef({ onModeChange });
  useLayoutEffect(() => { callbacks.current = { onModeChange }; }, [onModeChange]);
  const revealKey = reveal ? JSON.stringify([reveal.requestId, reveal.from, reveal.to]) : undefined;
  const newReveal = revealKey !== undefined && (local?.sourceKey !== sourceKey || local.seenReveal !== revealKey);
  useEffect(() => { if (newReveal) callbacks.current.onModeChange?.('reflow'); }, [sourceKey, revealKey, newReveal]);
  const active = newReveal ? 'reflow' : mode ?? (local?.sourceKey === sourceKey ? local.mode : 'quick');
  const capture=useRef<(()=>void)|null>(null);
  const choose = (next: 'quick' | 'reflow') => { if (active==='quick' && next==='reflow') capture.current?.(); setLocal({ sourceKey, mode: next, seenReveal: revealKey }); callbacks.current.onModeChange?.(next); };
  return <section className="docx-reader-frame reflow-reader-frame" aria-label={t('DOCX只读文档')} data-docx-mode={active}>
    <fieldset className="docx-reader-modes" aria-label={t('DOCX阅读模式')}><Button variant="ghost" aria-pressed={active === 'quick'} onClick={() => choose('quick')}>{t('快速版式')}</Button><Button variant="ghost" aria-pressed={active === 'reflow'} onClick={() => choose('reflow')}>{t('内容重排')}</Button>
      {onOpenOriginal && <Button variant="ghost" disabled={officeStatus === 'opening'} onClick={() => void openOriginal()}>{t('用系统办公软件打开')}</Button>}
    </fieldset>
    {officeStatus === 'failed' && <p role="alert" className="html-reader-notice">{t('打开失败。请检查系统的 DOCX 默认应用后重试。')}</p>}
    {officeStatus === 'mismatch' && <p role="alert" className="html-reader-notice">{t('所选文件与库内原件不同。请重新选择最初导入的 Word 文档。')}</p>}
    <details className="html-reader-notice reflow-reader-notices">
      <summary>{t(active === 'quick' ? '快速版式可能与原件分页不同' : '按段落重排，页码可能变化')} · {t('查看详情')}</summary>
      {active === 'quick' ? <><p>{t('快速版式使用系统字体，分页、字体和浮动位置可能与 Word/WPS 不同。')}</p><p>{t('内容重排支持文字续读与检索返回。按可对应的段落衔接，版式和页码可能变化。')}</p></> : <><p>{t('按内容结构显示，原始分页、分栏与浮动位置可能变化。')}</p><p>{t('插入、删除与移动修订以文字标签和下划线／删除线保留。原生公式当前显示占位。')}</p></>}
      <ul>{reading.diagnostics.map((item, index) => <li key={index}>{t(item.detail)}</li>)}</ul>
    </details>
    <div className="docx-reader-view">{active === 'quick' ? <DocxQuickView t={t} reading={reading} capture={capture} position={position} onPosition={onPosition} onFind={onFind} /> : <HtmlReader t={t} prepareLabels={prepareLabels} session={reading.session} position={position} reveal={reveal} bodyStyle={bodyStyle} label={t('DOCX只读阅读')} diagnosticLabel={t('DOCX内容重排')}
      onPosition={value => { onPosition?.(value); onSourceLocation?.(docxSourceAnchors(reading, value.utf16Offset)); }}
      onSelection={value => { onSelection?.(value); onSourceSelection?.(value ? docxSourceAnchors(reading, value.from, value.to) : null); }}
      onPositionMismatch={onPositionMismatch} />}</div>
  </section>;
}
