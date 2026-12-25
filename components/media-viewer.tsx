/* eslint-disable next/no-img-element -- Local desktop images must retain their native asset URLs. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MaloIcon } from './malo-icon';
import { ActionMenu, MenuItem } from './workspace-controls';
import { Button } from './ui/button';
import { openTaskModal } from '@/lib/dialog-focus';
import { ViewedImageAiAction } from './image-ai-action';
import { AiMark } from './ai-mark';
import { useOpenAiSelection } from './selection-ai';
import { captureTableInput, containingCell } from '@/lib/ai-table-scope';
import { readOnlyObjectTarget } from '@/lib/ai-structured-source';
import { handleReaderCopy, tableClipboard, writeClipboard } from '@/lib/structured-clipboard';
import { isCompositionKey } from '@/lib/keyboard-composition';

export type ReaderMedia = { kind: 'image'; src: string; alt: string } | { kind: 'table'; html: string;source?:Element; title?: string; tableSource?: () => string };

export function MediaViewer({ media, documentId, imageDocumentPath, onClose, t }: { media: ReaderMedia; documentId?:string; imageDocumentPath?:string; onClose: () => void; t: (key: string) => string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const imageElement=useRef<HTMLImageElement>(null);
  const openAi=useOpenAiSelection();
  const selectionRange=useRef<Range|null>(null);
  const [hasSelection,setHasSelection]=useState(false);
  const [scale, setScale] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [copyMessage,setCopyMessage]=useState('');
  const [tableSource,setTableSource]=useState<string | null>(null);
  const tableHtml = media.kind === 'table' ? media.html : '';
  // Keep the actual cells attached while a pointer drag changes reader selection state.
  const tableMarkup = useMemo(() => ({ __html: tableHtml.replace(/<a\b[^>]*>/gi, '<span>').replace(/<\/a>/gi, '</span>') }), [tableHtml]);
  useEffect(() => {
    const element = dialog.current!;
    return openTaskModal(element);
  }, []);
  useEffect(()=>{
    if(media.kind!=='table')return;
    const read=()=>{
      const selected=window.getSelection();
      const range=selected?.rangeCount&&!selected.isCollapsed?selected.getRangeAt(0):null;
      if (selected?.isCollapsed && dialog.current?.querySelector(':popover-open')) return;
      const valid=range&&canvas.current?.contains(range.commonAncestorContainer)&&containingCell(range.startContainer)&&containingCell(range.endContainer);
      selectionRange.current=valid?range.cloneRange():null;
      setHasSelection(!!valid);
    };
    document.addEventListener('selectionchange',read);
    const copy=(event:ClipboardEvent)=>{if(canvas.current&&!event.defaultPrevented)handleReaderCopy(event,canvas.current);};
    document.addEventListener('copy',copy);
    return ()=>{document.removeEventListener('selectionchange',read);document.removeEventListener('copy',copy);};
  },[media.kind]);
  const sendTable=(button:HTMLButtonElement,whole:boolean)=>{
    if(!openAi || !documentId || media.kind!=='table')return;
    const table=canvas.current?.querySelector('table'),range=selectionRange.current?.cloneRange();
    if(!table||(!whole&&!range))return;
    const source=media.source;
    const anchor=source?.closest('.table-wrap')?.querySelector<HTMLButtonElement>('.reader-object-menu');
    openAi(()=>{
      const input=captureTableInput(table,whole?{kind:'whole'}:{kind:'range',range:range!});
      if(!input)return null;
      const target=readOnlyObjectTarget(input,documentId,source);
      onClose();
      return target;
    },anchor?.id??button.id,undefined,{rect:anchor?.getBoundingClientRect()??button.getBoundingClientRect(),range:null});
  };
  const zoom = (factor: number) => {
    const box = canvas.current;
    const fit = box && size.width ? Math.min(1, (box.clientWidth - 32) / size.width, (box.clientHeight - 32) / size.height) : 1;
    setScale(value => Math.min(8, Math.max(0.02, (value ?? fit) * factor)));
  };
  return <dialog ref={dialog} className="media-viewer" aria-label={t(media.kind === 'image' ? '图片查看' : '展开表格')}
    onCancel={event => { event.preventDefault(); if(tableSource!==null)setTableSource(null); else onClose(); }}
    onKeyDown={event => {
      if (isCompositionKey(event.nativeEvent)) return;
      if(media.kind==='table' && tableSource===null && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='a'){
        const table=canvas.current?.querySelector('table'),selection=window.getSelection();
        if(table && selection){event.preventDefault();const range=document.createRange();range.selectNode(table);selection.removeAllRanges();selection.addRange(range);}
        return;
      }
      if (media.kind !== 'image' || (event.target as Element).closest('input,textarea,select,[contenteditable="true"]')) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.25); }
      if (event.key === '-') { event.preventDefault(); zoom(0.8); }
      if (event.key === '0') { event.preventDefault(); setScale(null); }
    }}>
    <header className="media-viewer-head"><span className="media-viewer-title">
      <strong>{media.kind==='table' ? tableSource!==null ? t('表格源码') : media.title || t('展开表格') : t('图片查看')}</strong>
      {media.kind === 'image' && media.alt && <small title={media.alt}>{media.alt}</small>}
    </span>
      {media.kind === 'image' && <div className="media-zoom-tools">
        <ViewedImageAiAction element={imageElement} documentPath={imageDocumentPath} title={media.alt || t('图片查看')} disabled={failed || !size.width} t={t}/>
        <Button variant="outline" size="icon" onClick={() => zoom(0.8)} aria-label={t('缩小')}><MaloIcon name="zoomOut" /></Button>
        <output aria-live="off">{scale === null ? t('适应窗口') : `${Math.round(scale * 100)}%`}</output>
        <Button variant="outline" size="icon" onClick={() => zoom(1.25)} aria-label={t('放大')}><MaloIcon name="zoomIn" /></Button>
        <Button variant="outline" onClick={() => setScale(null)}>{t('适应窗口')}</Button>
        <Button variant="outline" onClick={() => setScale(1)}>100%</Button>
      </div>}
      {copyMessage&&<output>{copyMessage}</output>}
      {media.kind==='table'&&<>
        {tableSource!==null&&<Button variant="ghost" onClick={()=>{setTableSource(null);setCopyMessage('');}}>{t('返回表格')}</Button>}
        <Button variant="ghost" size="icon" aria-label={t(tableSource===null?'复制整表':'复制表格源码')} onClick={()=>{
          const table=canvas.current?.querySelector('table');
          const result = tableSource!==null? writeClipboard({plain:tableSource}) : table && writeClipboard(tableClipboard(table));
          void result?.then(()=>setCopyMessage(t('已复制')),()=>setCopyMessage(t('复制失败，请手动选择文字。')));
        }}><MaloIcon name="objectCopy"/></Button>
        {tableSource===null&&<ActionMenu label={t('表格更多操作')} icon={<MaloIcon name="selectionMore"/>} displayLabel="" chevron={false} align="end">
          {media.tableSource&&<MenuItem onClick={()=>{setTableSource(media.tableSource?.() ?? '');setCopyMessage('');}}>{t('查看表格源码')}</MenuItem>}
          {documentId&&openAi&&<>
            <MenuItem disabled={!hasSelection} onMouseDown={e=>e.preventDefault()} onClick={e=>sendTable(e.currentTarget,false)}><AiMark/>{t('表格选区 AI')}</MenuItem>
            <MenuItem onMouseDown={e=>e.preventDefault()} onClick={e=>sendTable(e.currentTarget,true)}><AiMark/>{t('整表 AI')}</MenuItem>
          </>}
        </ActionMenu>}
      </>}
      <Button autoFocus variant="ghost" size="icon" aria-label={t('关闭')} onClick={onClose}><MaloIcon name="close" /></Button></header>
    {/* Keyboard focus allows arrow-key scrolling of oversized media. */}
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
    <section ref={canvas} className="media-canvas" tabIndex={0} aria-label={t('查看内容')}>
      {media.kind === 'image' ? <>
        {failed && <p role="alert">{t('图片加载失败')}</p>}
        <img ref={imageElement} src={media.src} alt={media.alt} decoding="async" onError={() => setFailed(true)}
          onLoad={event => { setFailed(false); setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); }}
          style={scale === null ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } : { width: size.width ? size.width * scale : undefined, maxWidth: 'none', maxHeight: 'none' }} />
      </> : <><div hidden={tableSource!==null} className="markdown-body" dangerouslySetInnerHTML={tableMarkup} />{tableSource!==null && <pre>{tableSource}</pre>}</>}
    </section>
  </dialog>;
}
