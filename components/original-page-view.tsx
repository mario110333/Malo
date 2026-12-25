import { createPortal } from 'react-dom';
import { OriginalRegionPanel, type RegionControls } from './original-region-panel';
import { adjustRegion } from '@/lib/original-region-reading';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  SourceLocation,
  SourceVersion,
  SourceRegion,
  RecognitionPage,
} from '@/lib/document-intelligence';
import {
  recognitionRegionFromViewport,
  recognitionRegionToViewport,
  type ViewportRegion,
} from '@/lib/recognition-region-selection';
import type { OriginalSource, OriginalRasterPage } from '@/lib/original-source';
import {
  checkProofreadingLocation,
  proofreadingPolygon,
  sameOriginalVersion,
  sameGeometry,
} from '@/lib/structured-proofreading';
import './structured-proofreading.css';
import { settleReadingNavigation } from '@/lib/reading-navigation';
import { originalPageWidth, type OriginalPageSize } from '@/lib/original-reading-layout';
import type { OriginalSelectableText } from '@/lib/original-selectable-text';
import { originalTextSelection } from '@/lib/original-text-selection';
import { OriginalImageAiAction } from './image-ai-action';
import { hasBodyMarks, uncoveredBody } from '@/lib/original-page-coverage';
import { Button } from './ui/button';

/** One raster only, owned by this visible pane; the task owns OriginalSource. */
export function OriginalPageView({
  source,
  pageIndex,
  location,
  t,
  selectRegion = false,
  onRegion,
  onSuggestRegion,
  selectionRegion,
  textOnlyRegions,
  revealLocation = false,
  size = 'width',
  materialId,
  onTextPage,
  imageAiEnabled = true, controls, targets, onTarget,
}: {
  source: OriginalSource;
  pageIndex: number;
  location?: SourceLocation;
  t: (key: string) => string;
  selectRegion?: boolean;
  onRegion?: (region: SourceRegion | null) => void;
  onSuggestRegion?: (region: SourceRegion) => void;
  selectionRegion?: SourceRegion;
  textOnlyRegions?: readonly RecognitionPage[];
  revealLocation?: boolean;
  size?: OriginalPageSize;
  materialId?: string;
  onTextPage?: (page: OriginalSelectableText | null) => void;
  imageAiEnabled?: boolean;
  controls?: RegionControls;
  targets?: { id:string; location:SourceLocation }[];
  onTarget?: (id:string,link:SourceLocation)=>void;
}) {
  const container = useRef<HTMLElement>(null);
  const [viewport, setViewport] = useState({ width: 1, height: 1 });
  useEffect(() => {
    if (size !== 'page' || !container.current) return;
    const root = container.current, pane = root.closest<HTMLElement>('.structured-original-pane') ?? root.parentElement;
    if (!pane) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const next = { width: Math.max(1, pane.clientWidth - 38), height: Math.max(96, pane.clientHeight - 38) };
      setViewport(previous => previous.width === next.width && previous.height === next.height ? previous : next);
    };
    const observer = new ResizeObserver(() => { if (!frame) frame = requestAnimationFrame(measure); });
    observer.observe(pane);
    measure();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [size]);
  const [page, setPage] = useState<{
    source: OriginalSource;
    version: SourceVersion;
    index: number;
    raster: OriginalRasterPage;
    url: string;
  } | null>(null);
  const [failure, setFailure] = useState<{
    source: OriginalSource;
    index: number;
  } | null>(null);
  useEffect(() => {
    const abort = new AbortController(),
      version = { ...source.source };
    let url: string | null = null;
    // Keep old pixels hidden immediately through the render identity check.
    void (async () => {
      const geometry = await source.geometry(pageIndex);
      const largest = Math.max(geometry.width, geometry.height);
      // Ceil-rounded dimensions still fit the 4MP visual budget.
      const scale = Math.min(2, 1999 / largest);
      const raster = await source.renderPage(pageIndex, {
        scale,
        maxPixels: 4_000_000,
        signal: abort.signal,
      });
      if (abort.signal.aborted || !sameOriginalVersion(version, source.source))
        return;
      url = URL.createObjectURL(raster.blob);
      setPage({ source, version, index: pageIndex, raster, url });
    })().catch(() => {
      if (!abort.signal.aborted) setFailure({ source, index: pageIndex });
    });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [
    source,
    source.source.sourceId,
    source.source.byteVersion,
    source.source.byteLength,
    pageIndex,
  ]);
  const [overlay, setOverlay] = useState<{
    page: NonNullable<typeof page>;
    location: SourceLocation;
    points: string | null;
  } | null>(null);
  const [locationFailure, setLocationFailure] = useState<SourceLocation>();
  const [selection, setSelection] = useState<{
    page: NonNullable<typeof page>;
    rect: ViewportRegion;
  } | null>(null);
  const [selectionError, setSelectionError] = useState('');
  const drag = useRef<{
    page: NonNullable<typeof page>;
    x: number;
    y: number;
    bounds: DOMRect;
    start: ViewportRegion;
    handle:string;
    rect: ViewportRegion;
  } | null>(null);
  const [dragPage,setDragPage] = useState<typeof page>();
  const selectionBox = useRef<HTMLDivElement>(null);
  const [blank, setBlank] = useState<typeof page>();
  useEffect(() => {
    let current = true;
    if (
      !page ||
      page.source !== source ||
      page.index !== pageIndex ||
      !location
    )
      return;
    void (async () => {
      await checkProofreadingLocation(source, location);
      const polygon = proofreadingPolygon(page.version, page.raster, location);
      if (current)
        setOverlay({
          page,
          location,
          points:
            polygon?.map((point) => `${point.x},${point.y}`).join(' ') ?? null,
        });
    })().catch(() => {
      if (current) setLocationFailure(location);
    });
    return () => {
      current = false;
    };
  }, [source, pageIndex, page, location]);
  const visible =
    page?.source === source &&
    sameOriginalVersion(page.version, source.source) &&
    page.index === pageIndex
      ? page
      : null;
  const textHost = useRef<HTMLDivElement>(null), textLayer = useRef<OriginalSelectableText | null>(null);
  const textCallback = useRef(onTextPage);
  const textLabel = useRef(t('可选择的原页文字'));
  const [textResult, setTextResult] = useState<{
    visible: NonNullable<typeof page>; state: 'ready' | 'unavailable' | 'error'; text?: OriginalSelectableText['page'];
  } | null>(null);
  useLayoutEffect(() => {
    textCallback.current = onTextPage; textLabel.current = t('可选择的原页文字');
    if (textLayer.current && textLayer.current.root.getAttribute('aria-label') !== textLabel.current) textLayer.current.root.setAttribute('aria-label', textLabel.current);
  }, [onTextPage, t]);
  useEffect(() => {
    if (!visible || !textHost.current || !source.selectableTextPage || source.textCopyAllowed === false) return;
    const controller = new AbortController(), host = textHost.current;
    let current: OriginalSelectableText | null = null;
    void source.selectableTextPage(pageIndex, host, {
      materialId: materialId ?? source.source.sourceId, resultId: `visible-${pageIndex}`, optionsVersion: 'original-text-selection-v1',
      label: textLabel.current, signal: controller.signal,
    }).then(result => {
      if (controller.signal.aborted) { result?.dispose(); return; }
      current = result; textLayer.current = result;
      textCallback.current?.(result);
      setTextResult({ visible, text:result?.page, state: result ? 'ready' : 'unavailable' });
    }, () => {
      if (!controller.signal.aborted) setTextResult({ visible, state: 'error' });
    });
    return () => {
      controller.abort(); current?.dispose();
      if (textLayer.current === current) { textLayer.current = null; textCallback.current?.(null); }
    };
  }, [visible, source, pageIndex, materialId]);
  const textState = source.kind !== 'pdf' || !source.selectableTextPage ? 'unavailable' : source.textCopyAllowed === false ? 'copy-denied' : textResult?.visible === visible ? textResult.state : 'loading';
  const error =
    failure?.source === source && failure.index === pageIndex && !visible
      ? t('原页暂不可用，校订稿仍可继续整理。')
      : location && locationFailure === location
        ? t('来源版本或页坐标不匹配，请重新关联。')
        : '';
  const points =
    overlay?.page === visible && overlay.location === location
      ? overlay.points
      : null;
  const marker = useRef<SVGPolygonElement>(null);
  useEffect(() => {
    const target = marker.current, view = target?.closest<HTMLElement>('.structured-original-pane');
    if (!revealLocation || !points || !target || !view) return;
    return settleReadingNavigation(view, target, () => {
      const hit = target.getBoundingClientRect(), bounds = view.getBoundingClientRect();
      view.scrollTop += hit.top - bounds.top - bounds.height * 0.35;
    }, {recordReturn:false});
  }, [points, revealLocation, visible]);
  const preview = useRef<HTMLImageElement>(null);
  const [suggestion, setSuggestion] = useState<{ page: NonNullable<typeof page>; value: SourceRegion }>();
  const offerRegion = !!onSuggestRegion;
  useEffect(()=>{
    const image=preview.current;
    if (!image || !visible || source.kind!=='pdf' || textState!=='unavailable') return;
    const inspect=()=>{
      if (!image.naturalWidth) return;
      // Only indicate a possible blank for a nearly flat, light raster.
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=192;
      const ctx=canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(image,0,0,192,192);
      const pixels=ctx.getImageData(0,0,192,192).data;
      for(let i=0;i<pixels.length;i+=4) if (Math.min(pixels[i],pixels[i+1],pixels[i+2])<235) return;
      setBlank(visible);
    };
    if (image.complete) inspect(); else image.addEventListener('load',inspect);
    return ()=>image.removeEventListener('load',inspect);
  },[visible,textState,source]);
  useEffect(() => {
    const image = preview.current, result = textLayer.current?.page;
    if (!offerRegion || !image || !visible || textState !== 'ready' || !result) return;
    const value = uncoveredBody(result);
    if (!value) return;
    const inspect = () => {
      if (image.naturalWidth && hasBodyMarks(image, visible.raster, value)) setSuggestion({ page: visible, value });
    };
    if (image.complete) inspect();
    else image.addEventListener('load', inspect);
    return () => image.removeEventListener('load', inspect);
  }, [visible, textState, offerRegion]);
  const rect =
    visible && selectionRegion ? recognitionRegionToViewport(visible.raster, selectionRegion)
      : selection?.page === visible
      ? selection.rect
      : { left: 0, top: 0, width: 100, height: 100 };
  const publishRegion = (value: ViewportRegion) => {
    if (!visible) return;
    try {
      const region = recognitionRegionFromViewport(visible.raster, value);
      setSelection({ page: visible, rect: value });
      setSelectionError('');
      onRegion?.(region);
    } catch {
      onRegion?.(null);
      setSelectionError(t('区域超出原页或为空，请调整后重新选择。'));
    }
  };
  const textBoxes = visible && !selectRegion ? (textOnlyRegions ?? []).flatMap(result => {
    if (!result.region || !sameGeometry(result.geometry, visible.raster.geometry)) return [];
    return [{ id: result.id, rect: recognitionRegionToViewport(visible.raster, result.region) }];
  }) : [];
  const fields = selectRegion && visible && (
        <fieldset className="recognition-region-fields">
          <legend>{t('拖动框选，或填写原页可见区域的百分比')}</legend>
          {(['left', 'top', 'width', 'height'] as const).map((key, index) => (
            <label key={key}>
              {t(['左', '上', '宽', '高'][index])}
              <input
                type="number"
                min={0}
                max={100}
                step="0.01"
                aria-label={t(['左侧 %', '顶部 %', '宽度 %', '高度 %'][index])}
                value={
                  Number.isFinite(rect[key]) ? Number(rect[key].toFixed(2)) : ''
                }
                onChange={(event) => {
                  const next = { ...rect, [key]: event.target.valueAsNumber };
                  setSelection({ page: visible, rect: next });
                  publishRegion(next);
                }}
              /><span>%</span>
            </label>
          ))}
          {selectionError && <p role="alert">{selectionError}</p>}
        </fieldset>
  );
  const panel=selectRegion && visible && controls?.host && createPortal(
    <OriginalRegionPanel key={visible.url} controls={controls} raster={visible.raster} source={source}
      textState={textState} page={textState==='ready'?textResult?.text:undefined} box={selectionRegion}
      t={t} reset={()=>publishRegion({left:0,top:0,width:100,height:100})}>{fields}</OriginalRegionPanel>,controls.host);
  return (
    <section
      ref={container}
      className="original-page-view"
      aria-label={t('原件')}
      aria-busy={!visible && !error}
      data-original-text-state={textState}
      data-image={source.kind==='image'}
      data-possible-blank={visible && blank===visible ? true : undefined}
    >
      {error && <p role="alert">{error}</p>}
      {!visible && !error && <output>{t('正在准备原页…')}</output>}
      {visible && suggestion?.page === visible && onSuggestRegion && !selectRegion && (
        <div className="original-text-coverage original-region-help">
          {t('文字层只覆盖页边，请核对正文。')}{' '}
          <Button variant="outline" onClick={() => onSuggestRegion(suggestion.value)}>{t('预选正文区域')}</Button>
        </div>
      )}
      {visible && imageAiEnabled && source.textCopyAllowed !== false && <OriginalImageAiAction
        key={visible.url} raster={visible.raster}
        title={[source.name, source.kind === 'pdf' ? t('原页') + ' ' + (pageIndex + 1) : '', selectRegion ? t('框选区域') : t('整图')].filter(Boolean).join(' · ')}
        region={selectRegion ? selectionRegion : undefined} disabled={selectRegion && !selectionRegion} t={t}/>}
      {textBoxes.length > 0 && <p className="original-text-coverage original-region-help">{t('框选区仅提取到文字。如有表格或公式，请对照原件校订其结构。')}</p>}
      {visible && source.kind === 'pdf' && ['unavailable', 'copy-denied', 'error'].includes(textState) && <p className="original-text-coverage">{t(textState === 'copy-denied' ? '此PDF限制复制，原页仅供查看。' : textState === 'error' ? '当前页文字读取失败，原页和稿件仍保留。' : blank===visible ? '本页可能为空白页，未发现可选文字。' : '当前页没有可靠可选文字；可查找校订稿。')}</p>}
      {visible && (
        <div
          className="original-page-image"
          data-region-select={selectRegion}
          style={{
            aspectRatio: `${visible.raster.width}/${visible.raster.height}`,
            width: originalPageWidth(visible.raster, size, viewport),
            marginInline: 'auto',
          }}
          onPointerDown={(event) => {
            if (!selectRegion || event.button !== 0 || !event.isPrimary) return;
            const handle = selectionRegion && event.target instanceof Element
              ? event.target.getAttribute('data-adjust') ?? '' : '';
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            const bounds = event.currentTarget.getBoundingClientRect(),
              x = Math.max(
                0,
                Math.min(
                  100,
                  ((event.clientX - bounds.left) / bounds.width) * 100,
                ),
              ),
              y = Math.max(
                0,
                Math.min(
                  100,
                  ((event.clientY - bounds.top) / bounds.height) * 100,
                ),
              );
            drag.current = {
              page: visible,
              x,
              y,
              bounds,
              handle, start:rect,
              rect: handle ? rect : { left: x, top: y, width: 0, height: 0 },
            };
          }}
          onCopy={event => {
            const current = textLayer.current;
            if (!current?.available()) return;
            const selected = originalTextSelection(current.root, current.page);
            if (selected) { event.clipboardData.setData('text/plain', selected.text); event.preventDefault(); }
            else {
              const anchor = window.getSelection()?.anchorNode;
              if (anchor && current.root.contains(anchor)) event.preventDefault();
            }
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (!selectRegion || !current || current.page !== visible || !event.isPrimary) return;
            const x = Math.max(
                0,
                Math.min(
                  100,
                  ((event.clientX - current.bounds.left) /
                    current.bounds.width) *
                    100,
                ),
              ),
              y = Math.max(
                0,
                Math.min(
                  100,
                  ((event.clientY - current.bounds.top) /
                    current.bounds.height) *
                    100,
                ),
              );
            current.rect = adjustRegion(current.start,current.handle,current.x,current.y,x,y);
            const box = selectionBox.current;
            if (box) {
              if (box.hidden) { box.hidden=false; setDragPage(visible); }
              for (const [key,value] of Object.entries(current.rect)) box.style.setProperty(key,value+'%');
            }
          }}
          onPointerUp={(event) => {
            if (!event.isPrimary) return;
            setDragPage(undefined);
            const current = drag.current;
            drag.current = null;
            if (selectRegion && current?.page === visible) {
              const bounds = event.currentTarget.getBoundingClientRect();
              if (
                ['left', 'top', 'width', 'height'].some(
                  (key) =>
                    Math.abs(
                      (bounds[key as keyof DOMRect] as number) -
                        (current.bounds[key as keyof DOMRect] as number),
                    ) > 0.5,
                )
              ) {
                setSelection(null);
                onRegion?.(null);
                setSelectionError(t('原页布局已改变，请重新框选。'));
              } else publishRegion(current.rect);
            }
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={event => {
            if (!event.isPrimary) return;
            setDragPage(undefined);
            drag.current = null;
            setSelection(null);
            onRegion?.(null);
          }}
        >
          <img ref={preview} src={visible.url} alt={`${t('原件')} · ${pageIndex + 1}`} />
          <div className="original-text-host" ref={textHost} />
          {textBoxes.map(({id, rect}) => (
            <div key={id} className="original-text-region" role="note" aria-label={t('仅提取文字')}
              style={{left: rect.left+'%', top: rect.top+'%', width: rect.width+'%', height: rect.height+'%'}}>
              <span style={{[rect.top < 4 ? 'top' : 'bottom']: rect.top < 4 ? 0 : '100%', [rect.left > 65 ? 'right' : 'left']: 0}}>{t('仅提取文字')}</span>
            </div>
          ))}
          {visible && !selectRegion && targets?.map((item,index)=>{
            if(!item.location.polygon || !sameGeometry(item.location.geometry,visible.raster.geometry)) return null;
            try {
              const box=proofreadingPolygon(source.source,visible.raster,item.location);
              if(!box) return null;
              return <svg key={index+':'+item.id} className="original-location-overlay original-target" aria-hidden="true"
                viewBox={`0 0 ${visible.raster.width} ${visible.raster.height}`}>
                <polygon points={box.map(point=>point.x+','+point.y).join(' ')} onClick={()=>onTarget?.(item.id,item.location)}/>
              </svg>;
            } catch {return null;}
          })}
          {points && !selectRegion && (
            <svg
              className="original-location-overlay"
              viewBox={`0 0 ${visible.raster.width} ${visible.raster.height}`}
              aria-label={t('关联原页区域')}
            >
              <polygon ref={marker} points={points} />
            </svg>
          )}
          {selectRegion && <div ref={selectionBox} data-adjust="move" aria-label={t('待识别区域')}
            className="malo-region-rectangle" hidden={!selectionRegion && dragPage !== visible}
            style={{left:rect.left+'%',top:rect.top+'%',width:rect.width+'%',height:rect.height+'%'}}>
            {['nw','ne','sw','se'].map(handle=><i aria-hidden="true" key={handle} data-adjust={handle}/>)}
          </div>}
        </div>
      )}
      {controls ? panel : fields}
      {visible &&
        location &&
        overlay?.page === visible &&
        overlay.location === location &&
        overlay.points === null && (
          <p className="structured-context">
            {t('仅关联到此页，没有精确区域。')}
          </p>
        )}
    </section>
  );
}
