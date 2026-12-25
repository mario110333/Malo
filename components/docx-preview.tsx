import { formulaProblem } from '@/lib/document-diagnostic-labels';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DocxArtifact } from '@/lib/document-docx';
import { Button } from './ui/button';

export function DocxPreview({ artifact, stale, onStatus, purpose = 'output', t }: { t:(key:string)=>string; artifact: DocxArtifact; stale: boolean; onStatus: (success: boolean) => void; purpose?: 'output' | 'source' }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [zoom, setZoom] = useState(100), [error, setError] = useState('');
  const fitting = useRef(true);
  const status = useRef(onStatus);
  useLayoutEffect(() => { status.current = onStatus; }, [onStatus]);
  useEffect(() => {
    let cancelled = false, observer: ResizeObserver | undefined, renderedDocument: Document | undefined;
    const stopExternalLink = (event: Event) => {
      if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter' && (event as KeyboardEvent).key !== ' ') return;
      const element = event.target as Element | null;
      const link = element?.nodeType === 1 ? element.closest('a[href]') : element?.parentElement?.closest('a[href]');
      if (link && !link.getAttribute('href')?.startsWith('#')) { event.preventDefault(); event.stopPropagation(); }
    };
    const target = frame.current;
    const render = async () => {
      const doc = target?.contentDocument; if (!doc) throw new Error('预览窗口不可用');
      const { renderAsync } = await import('docx-preview');
      if (cancelled) return;
      renderedDocument = doc;
      for (const event of ['click', 'auxclick', 'keydown']) doc.addEventListener(event, stopExternalLink, true);
      doc.head.replaceChildren(); doc.body.replaceChildren();
      const policy = doc.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy';
      policy.content = "default-src 'none'; img-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
      doc.head.append(policy);
      const style = doc.createElement('style'); style.textContent = 'html,body{margin:0;background:#e9ecef}body{overflow-wrap:anywhere}a{pointer-events:none}.docx-wrapper{padding:16px!important}.docx-wrapper>section.docx{margin-bottom:16px!important}'; doc.head.append(style);
      await renderAsync(artifact.bytes, doc.body, doc.head, { useBase64URL: true, renderAltChunks: false, renderComments: false,
        ...(purpose === 'source' ? { renderChanges: true, ignoreFonts: true } : {}), ignoreHeight: true, breakPages: false, inWrapper: true });
      if (cancelled) return;
      for (const link of doc.querySelectorAll('a[href]')) if (!link.getAttribute('href')?.startsWith('#')) {
        link.removeAttribute('href'); link.removeAttribute('target'); link.setAttribute('tabindex', '-1'); link.setAttribute('aria-disabled', 'true');
      }
      const { restoreDocxMath } = await import('@/lib/docx-preview-math');
      if (cancelled) return;
      await restoreDocxMath(artifact.bytes, doc);
      if (!cancelled) {
        const fitWidth = () => {
          const page = doc.querySelector<HTMLElement>('section.docx');
          if (page && target && fitting.current) setZoom(Math.max(20, Math.min(150, Math.floor((target.clientWidth - 38) / page.offsetWidth * 100))));
        };
        fitWidth(); observer = new ResizeObserver(fitWidth); if (target) observer.observe(target);
        setError(''); status.current(true);
      }
    };
    let started = false;
    const ready = () => { if (started) return; started = true; void render().catch(failure => { if (!cancelled) { setError(failure instanceof Error ? failure.message : '预览失败'); status.current(false); } }); };
    target?.addEventListener('load', ready);
    // about:blank is already loaded in browsers that do not emit another load.
    if (target?.contentDocument?.readyState === 'complete') ready();
    return () => {
      cancelled = true; observer?.disconnect(); target?.removeEventListener('load', ready);
      for (const event of ['click', 'auxclick', 'keydown']) renderedDocument?.removeEventListener(event, stopExternalLink, true);
    };
  }, [artifact, purpose]);
  useEffect(() => {
    const wrapper = frame.current?.contentDocument?.querySelector<HTMLElement>('.docx-wrapper');
    if (wrapper) wrapper.style.zoom = `${zoom}%`;
  }, [zoom]);
  const fit = () => {
    fitting.current = true;
    const doc = frame.current?.contentDocument, page = doc?.querySelector<HTMLElement>('section.docx');
    if (doc && page) setZoom(Math.max(20, Math.min(150, Math.floor((frame.current!.clientWidth - 38) / page.offsetWidth * 100))));
  };
  return <section className="docx-artifact-preview" aria-label={t(purpose === 'source' ? 'DOCX原包快速预览' : 'Word产物预览')} data-docx-hash={artifact.byteVersion} data-stale={stale}>
    <p>{t(stale ? purpose === 'source' ? '原包已变化，请重新载入。' : '预览已过期，请更新。' : purpose === 'source' ? 'DOCX快速版式 · 近似，原包保留' : '内置快速预览 · 分页可能与Word/WPS有差异')}</p>
    {purpose === 'output' && <p className="output-help">{t('读取本次DOCX；中文字体按本机可用字体回退。准确分页请在Word/WPS中核对。')}</p>}
    {error && <p role="alert">{t(purpose === 'source' ? '快速预览失败，DOCX原包仍保留。' : '预览失败，已生成的DOCX仍保留。')}{formulaProblem(error, t)}</p>}
    <iframe ref={frame} title={t(purpose === 'source' ? 'DOCX原包近似内容' : '实际DOCX内容')} sandbox="allow-same-origin" />
    <div className="docx-preview-controls"><Button variant="ghost" aria-label={t('缩小')} onClick={() => { fitting.current = false; setZoom(value => Math.max(20, value - 10)); }}>−</Button><Button variant="ghost" onClick={fit}>{t('适合宽度')}</Button><span>{zoom}%</span><Button variant="ghost" aria-label={t('放大')} onClick={() => { fitting.current = false; setZoom(value => Math.min(200, value + 10)); }}>＋</Button></div>
  </section>;
}
