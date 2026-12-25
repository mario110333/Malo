import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { mountHtmlContent, type ReflowReadingSession } from '@/lib/html-intake';
import { reflowSourceOffset, htmlRangeOffsets, htmlReadingPosition, htmlTextRange, resolveHtmlPosition, type HtmlReadingPosition, type HtmlTextSegment, type ReflowLink } from '@/lib/html-reader-content';
import './html-reader.css';

const diagnosticText = {
  'active-content-removed': '已阻止脚本和主动内容',
  'style-removed': '已移除来源样式，使用安全重排',
  'attribute-removed': '已移除不支持的属性',
  'unsupported-element': '部分元素仅保留文字',
  'external-link-blocked': '外部链接未打开',
  'resource-blocked': '已阻止外部或不安全资源',
  'resource-missing': '图片缺失或不支持，请补选资源',
};

/** A visible read-only HTML view. The library/host owns saving and search UI. */
export function HtmlReader({ session, prepareLabels, position, reveal, onPosition, onSelection, onPositionMismatch, onNavigate, bodyStyle, t = text => text, label = t('HTML只读阅读'), diagnosticLabel = t('HTML 安全重排') }: {
  session: ReflowReadingSession;
  prepareLabels?: (root: HTMLElement) => void;
  t?: (text: string) => string;
  label?: string;
  diagnosticLabel?: string;
  bodyStyle?: CSSProperties;
  position?: HtmlReadingPosition;
  reveal?: { from: number; to: number; requestId: string | number };
  onPosition?: (position: HtmlReadingPosition) => void;
  onSelection?: (selection: { from: number; to: number; quote: string } | null) => void;
  onPositionMismatch?: () => void;
  onNavigate?: (destination: ReflowLink) => void;
}) {
  const viewport = useRef<HTMLElement>(null), article = useRef<HTMLElement>(null);
  const callbacks = useRef({ onPosition, onSelection, onPositionMismatch, onNavigate });
  const initialPosition = useRef(position);
  const revealFrom = reveal?.from, revealTo = reveal?.to, revealRequest = reveal?.requestId;
  useLayoutEffect(() => { callbacks.current = { onPosition, onSelection, onPositionMismatch, onNavigate }; initialPosition.current = position; }, [onPosition, onSelection, onPositionMismatch, onNavigate, position]);
  const [mismatch, setMismatch] = useState(false);
  useEffect(() => {
    const root = article.current!, view = viewport.current!;
    const release = mountHtmlContent(root, session);
    prepareLabels?.(root);
    const byNode = new WeakMap<Node, HtmlTextSegment>();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null, index = 0;
    while ((node = walker.nextNode())) byNode.set(node, session.content.segments[index++]);
    const saved = initialPosition.current;
    const offset = saved ? resolveHtmlPosition(session.content, session.source.byteVersion, saved) : 0;
    setMismatch(offset === null);
    if (offset === null) callbacks.current.onPositionMismatch?.();
    else if (saved) {
      const range = htmlTextRange(root, session.content, offset);
      if (range) view.scrollTop += range.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capture = () => {
      timer = undefined;
      const rect = view.getBoundingClientRect(), body = root.getBoundingClientRect();
      const caret = document.caretPositionFromPoint(Math.min(rect.right - 12, Math.max(rect.left + 12, body.left + 8)), Math.max(rect.top + 12, body.top + 2));
      const segment = caret && byNode.get(caret.offsetNode);
      if (caret && segment) callbacks.current.onPosition?.(htmlReadingPosition(session.content, session.source.byteVersion, segment.from + reflowSourceOffset(caret.offsetNode, caret.offset)));
    };
    const scroll = () => { if (timer) clearTimeout(timer); timer = setTimeout(capture, 160); };
    const selection = () => {
      const selected = document.getSelection();
      callbacks.current.onSelection?.(selected && !selected.isCollapsed && selected.rangeCount ? htmlRangeOffsets(root, session.content, selected.getRangeAt(0)) : null);
    };
    const link = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('a') : null;
      if (!target || !root.contains(target)) return;
      event.preventDefault();
      const chapterId = target.getAttribute('data-malo-chapter');
      if (chapterId) { callbacks.current.onNavigate?.({ chapterId, fragment: target.getAttribute('data-malo-fragment') ?? '' }); return; }
      const href = target.getAttribute('href');
      if (href?.startsWith('#')) {
        const destination = root.querySelector(`[data-malo-node="${href.slice(1)}"]`);
        if (destination) view.scrollTop += destination.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
      }
    };
    view.addEventListener('scroll', scroll, { passive: true });
    root.addEventListener('mouseup', selection); view.addEventListener('keyup', selection); root.addEventListener('click', link);
    return () => {
      // Capture the final visible position before dropping this pane's DOM/URLs.
      if (timer) { clearTimeout(timer); capture(); }
      view.removeEventListener('scroll', scroll); root.removeEventListener('mouseup', selection); view.removeEventListener('keyup', selection); root.removeEventListener('click', link); release();
    };
  }, [session, prepareLabels]);
  useEffect(() => {
    if (revealFrom === undefined || revealTo === undefined || revealRequest === undefined || !article.current) return;
    const range = htmlTextRange(article.current, session.content, revealFrom, revealTo);
    if (!range) { setMismatch(true); callbacks.current.onPositionMismatch?.(); return; }
    const view = viewport.current!;
    view.scrollTop += range.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight / 2;
    const selection = document.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
  }, [session, prepareLabels, revealFrom, revealTo, revealRequest]);
  // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- This named scroll viewport needs focus for PageDown/keyboard reading.
  return <section ref={viewport} className="html-reader" aria-label={label} tabIndex={0} data-source-version={session.source.byteVersion}>
    {mismatch && <output className="html-reader-notice">{t('保存的位置与当前内容不符，请重新定位。')}</output>}
    {!!session.content.diagnostics.length && <details className="html-reader-notice"><summary>{diagnosticLabel} · {t('{n} 项提示').replace('{n}', String(session.content.diagnostics.length))}</summary><ul>{session.content.diagnostics.map((item, index) => <li key={index}>{t(diagnosticText[item.code])}{item.path ? t('：') + item.path : ''}{item.count > 1 ? t('（{n}）').replace('{n}', String(item.count)) : ''}</li>)}</ul></details>}
    <article ref={article} className="html-reader-body" lang={session.content.language || undefined} dir={session.content.direction} style={bodyStyle} />
  </section>;
}
