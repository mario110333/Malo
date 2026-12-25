import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { RecognitionPage, SourceLocation, SourceRegion, StructuredBlock } from '@/lib/document-intelligence';
import type { OriginalRasterPage, OriginalSource } from '@/lib/original-source';
import { originalRegionText, regionLocation } from '@/lib/original-region-reading';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';
import { Link2, RotateCcw } from 'lucide-react';

export type RegionControls = {
  host:HTMLElement | null;
  close:()=>void;
  blocks:StructuredBlock[];
  selected:string;
  onRecognize?:()=>void;
  onAssociate?:(id:string,location:SourceLocation)=>void;
};

export function OriginalRegionPanel({ source, raster, page, textState, box, controls, reset, children, t }:{
  source: OriginalSource; raster: OriginalRasterPage; page?:RecognitionPage; textState:string;
  box?:SourceRegion; controls: RegionControls; reset:()=>void; children:ReactNode; t:(key:string)=>string;
}) {
  const {blocks,selected,onAssociate,onRecognize,close}=controls;
  const [copy,setCopy]=useState<{box:SourceRegion; ok:boolean}>();
  const [target,setTarget]=useState('');
  const snippet=useMemo(()=>originalRegionText(page,box),[page,box]);
  const ability=t(source.kind==='image' ? '图片原件' : textState==='ready' ? '文字层可用' :
    textState==='loading' ? '正在读取文字层…' : textState==='copy-denied' ? '此 PDF 限制复制' :
    textState==='error' ? '文字读取失败' : '没有可靠文字层');
  useEffect(()=>{
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape' && !isCompositionKey(event) && !event.defaultPrevented && !document.querySelector('dialog:modal,[role=menu]')) {
        event.preventDefault();close();
      }
    };
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[close]);
  return <>
    <header><strong>{t('框选区域')}</strong>
      <button type="button" onClick={close} aria-label={t('关闭区域面板')}><MaloIcon name="close"/></button></header>
    <div className="malo-box-scroll">
      <p><b>{t('第 {n} 页').replace('{n}', String(raster.pageIndex+1))}</b> · {ability}</p>
      <section><div>{t('位置与大小')}
        <button type="button" onClick={reset}><RotateCcw/>{t('重置')}</button>
      </div>{children}</section>
      <section><div>{t('范围内文字')}
        <button type="button" disabled={!box || !snippet.text} onClick={async()=>{
          if (!box || !snippet.text) return;
          try { await navigator.clipboard.writeText(snippet.text); setCopy({box,ok:true}); }
          catch { setCopy({box,ok:false}); }
        }}><MaloIcon name="copy" />{t('复制文字')}</button>
      </div>
        <blockquote>{snippet.text || t(!box ? '请拖动框选，或填写区域。' : source.textCopyAllowed===false
          ? '此PDF限制复制，原页仅供查看。' : '范围内没有可提取的文字。可使用本地识别。')}</blockquote>
        {copy && copy.box===box && <output>{t(copy.ok?'已复制':'复制失败，请手动复制。')}</output>}
        {snippet.partial && <p>{t('有文字跨出选框，已列出相交的完整文字段，请核对。')}</p>}
        <p>{t('拖动选框调整位置，也可输入百分比。复制文字不会创建校订稿。')}</p>
        {!blocks.length && <p>{t('生成校订稿后可关联原页区域。')}</p>}
      </section>
    </div>
    <footer>
      <Button variant="outline" disabled={!box || !onRecognize} onClick={onRecognize}><MaloIcon name="recognize"/>{t('本地识别')}</Button>
      <Button disabled={!onAssociate || !box || !blocks.length}
        onClick={()=>setTarget(blocks.some(b=>b.id===selected)?selected:blocks[0]?.id??'')}>
        <Link2/>{t('关联原页区域')}</Button>
    </footer>
    {target && box && <DialogFrame title={t('关联原页区域')} className="malo-region-confirm" closeLabel={t('取消')}
      initialFocus="[data-back]" onClose={()=>setTarget('')} actions={<>
        <Button data-back variant="outline" onClick={()=>setTarget('')}>{t('取消')}</Button>
        <Button disabled={!onAssociate || !blocks.some(b=>b.id===target)} onClick={()=>{
          setTarget('');
          onAssociate?.(target,regionLocation(source.source,raster.pageIndex,raster.geometry,box));
        }}>{t('确认关联')}</Button>
      </>}>
      <p>{source.name} · {t('第 {n} 页').replace('{n}', String(raster.pageIndex+1))}</p>
      <label>{t('目标文字块')}
        <select value={target} onChange={event=>setTarget(event.target.value)}>
          {blocks.map((block,index)=><option key={block.id} value={block.id}>
            {index+1} · {'text' in block ? block.text.slice(0,56)||t('空内容') : t(block.kind==='formula'?'公式':block.kind==='table'?'表格':'图片')}
          </option>)}
        </select>
      </label>
      <p>{t('保留已有文字和原关联，添加此版本的页码与框位。只更新校订稿，须重新核对。')}</p>
    </DialogFrame>}
  </>;
}
