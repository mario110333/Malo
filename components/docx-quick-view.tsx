import { quickViewReason } from '@/lib/document-diagnostic-labels';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { mapDocxPreview } from '@/lib/docx-display-position';
import type { DocxReadingPosition } from '@/lib/docx-reading';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { DocxPreview } from './docx-preview';
import type { DocxReading } from '@/lib/docx-reading';
import { prepareDocxQuickPreview } from '@/lib/docx-quick-preview';

/** One visible consumer of the original bytes and existing preview engine. */
export function DocxQuickView({ reading, position, onPosition, onFind, capture, t }: {
  t:(key:string)=>string;
  reading: DocxReading;position?:DocxReadingPosition;onPosition?:(place:DocxReadingPosition)=>void;
  onFind?:()=>void;capture?:RefObject<(()=>void)|null>;
}) {
  const host=useRef<HTMLDivElement>(null);
  const callbacks=useRef({position,onPosition,onFind});
  useLayoutEffect(()=>{callbacks.current={position,onPosition,onFind};});
  const [unlocated,setUnlocated]=useState(false);
  const [prepared, setPrepared] = useState<{ reading: DocxReading; result?: Awaited<ReturnType<typeof prepareDocxQuickPreview>>; error?: string }>();
  const [completed, setCompleted] = useState<DocxReading>();
  useEffect(() => {
    const abort = new AbortController();
    void prepareDocxQuickPreview(reading, { signal: abort.signal }).then(result => {
      if (!abort.signal.aborted) setPrepared({ reading, result });
    }, error => { if (!abort.signal.aborted) setPrepared({ reading, error: error instanceof Error ? error.message : '源文档检查失败' }); });
    return () => abort.abort();
  }, [reading]);
  useEffect(()=>{
    const frame=host.current?.querySelector('iframe'),doc=frame?.contentDocument;
    if(!doc || completed!==reading || !callbacks.current.onPosition)return;
    const map=mapDocxPreview(reading,doc);
    let timer:ReturnType<typeof setTimeout>|undefined;
    const save=()=>{
      clearTimeout(timer);timer=undefined;
      const point=map.capture();
      if(point)callbacks.current.onPosition?.(point);
    };
    const moved=()=>{clearTimeout(timer);timer=setTimeout(save,160);};
    const find=(event:KeyboardEvent)=>{
      if(!callbacks.current.onFind || isCompositionKey(event) || !event.ctrlKey || event.altKey || event.key.toLowerCase()!=='f')return;
      event.preventDefault();save();callbacks.current.onFind();
    };
    const tick=requestAnimationFrame(()=>{
      setUnlocated(!map.restore(callbacks.current.position));
      doc.addEventListener('scroll',moved,{passive:true});
      doc.addEventListener('keydown',find);
      if(capture)capture.current=save;
    });
    return ()=>{
      cancelAnimationFrame(tick);
      doc.removeEventListener('scroll',moved);
      doc.removeEventListener('keydown',find);
      if(capture?.current===save)capture.current=null;
      clearTimeout(timer);
    };
  },[completed,reading,capture]);
  const current = prepared?.reading === reading ? prepared : undefined;
  if (!current) return <output className="html-reader-notice">{t('正在检查原包快速版式…')}</output>;
  if (current.error) return <p className="html-reader-notice" role="alert">{t('快速版式不可用：')}{t(current.error)}{t('。原包保留，可切换内容重排。')}</p>;
  const result = current.result!;
  if (!result.available || !result.artifact) return <section className="html-reader-notice" aria-label={t('快速版式不可用')}><p>{t('当前原包含暂不支持的对象或资源，可切换内容重排。原字节仍保留。')}</p><details><summary>{t('查看检查详情')}</summary><ul>{result.reasons.map((reason, index) => <li key={index}>{quickViewReason(reason, t)}</li>)}</ul></details></section>;
  return <div ref={host} className="docx-quick-view" aria-busy={completed !== reading}>
    {unlocated && <output className="html-reader-notice">{t('此段无法在快速版式中定位，可返回内容重排。')}</output>}<DocxPreview t={t} artifact={result.artifact} stale={false} onStatus={() => setCompleted(reading)} purpose="source" /></div>;
}
