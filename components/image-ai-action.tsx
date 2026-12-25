import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import type { SourceRegion } from '@/lib/document-intelligence';
import { cropOriginalRaster } from '@/lib/original-raster-region';
import { originalCanvasBlob, type OriginalRasterPage } from '@/lib/original-source-primitives';
import { AiMark } from './ai-mark';
import { Button } from './ui/button';
import { requestNativeFile, type FileBridge } from '@/lib/native-files';

const ImageAiTask = lazy(() => import('./image-ai-task'));
type Translate = (value: string) => string;
type Props = { title: string; disabled?: boolean; t: Translate };

function ImageAction({ title, read, disabled, t }: Props & { read: (signal: AbortSignal) => Promise<Blob> }) {
  const [snapshot, setSnapshot] = useState<{ blob: Blob; title: string } | null>(null);
  const [error, setError] = useState(false), [opening, setOpening] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  async function open() {
    if (active.current) return;
    const task = new AbortController();
    active.current = task; setOpening(true); setError(false);
    try {
      const blob = await read(task.signal);
      if (!task.signal.aborted) setSnapshot({ blob, title });
    } catch { if (!task.signal.aborted) setError(true); }
    finally { active.current = null; if (!task.signal.aborted) setOpening(false); }
  }
  return <>
    <Button variant="outline" disabled={disabled || opening} onClick={() => void open()}><AiMark />{t('图片 AI')}</Button>
    {error && <span role="alert">{t('无法读取此图的像素。可在「识别图片」中打开本地原图。')}</span>}
    {snapshot && <Suspense fallback={<output>{t('正在准备图片…')}</output>}>
      <ImageAiTask blob={snapshot.blob} title={snapshot.title} onClose={() => setSnapshot(null)} t={t}/>
    </Suspense>}
  </>;
}

export function ViewedImageAiAction({ element, documentPath, ...props }: Props & { element: RefObject<HTMLImageElement | null>; documentPath?: string }) {
  return <ImageAction {...props} read={signal => viewedRaster(element.current, documentPath, signal, true)}/>;
}

export async function viewedRaster(image: HTMLImageElement | null, documentPath:string | undefined, signal:AbortSignal, forAI=false) {
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) throw new Error('image-unavailable');
    const link = image.currentSrc || image.src;
    if (new URL(link,location.href).origin === 'https://moon-file.local') {
      const bridge = (window as Window & {chrome?:{webview?:FileBridge}}).chrome?.webview;
      if (!documentPath || !bridge) throw new Error('native-image-unavailable');
      const file = await requestNativeFile(bridge,{operation:'read-image',path:documentPath,link},signal);
      if (!file.dataUrl?.startsWith('data:image/')) throw new Error('native-image-unavailable');
      const local = new Image(); local.src = file.dataUrl; await local.decode(); signal.throwIfAborted();
      image = local;
    }
    if (image.naturalWidth * image.naturalHeight > 40_000_000 && !forAI) throw new Error('image-size-limit');
    const scale = forAI ? Math.min(1, 1999 / Math.max(image.naturalWidth, image.naturalHeight)) : 1;
    const canvas = document.createElement('canvas');
    try {
      canvas.width = Math.max(1,Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d'); if (!context) throw new Error('canvas-unavailable');
      context.drawImage(image,0,0,canvas.width,canvas.height);
      const blob = await originalCanvasBlob(canvas); signal.throwIfAborted();
      return blob;
    } finally { canvas.width = 0; canvas.height = 0; }
}

export function OriginalImageAiAction({ raster, region, ...props }: Props & { raster: OriginalRasterPage; region?: SourceRegion }) {
  return <ImageAction {...props} read={async signal => region ? (await cropOriginalRaster(raster, region, signal)).blob : raster.blob} />;
}
