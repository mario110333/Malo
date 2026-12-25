import type { ReaderDocument } from '@/lib/documents';
import { MaloIcon } from './malo-icon';
import { MenuGlyph } from './workspace-command-menus';
import type { CloseAction } from '@/lib/document-close';
import type { ReactNode } from 'react';

type T = (key:string)=>string;
export function DraftOrigin({doc,side,t}:{doc:ReaderDocument;side?:string;t:T}) {
  const origin=doc.structured ? t('资料库')+' / '+t('校订稿') :
    doc.filePath?.replace(/[\\/][^\\/]+$/, '').replace(/[\\/]/g,' / ') || t('尚未保存到文件');
  return <div className="malo-draft-origin">
    <MaloIcon name="file" size={16}/>
    <span>{side && side+' · '}{doc.displayName || doc.name}</span>
    <small>{origin}</small>
  </div>;
}

function Mark({path}:{path:string}) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
    fill="none"><path d={path}/></svg>;
}
export function DraftCloseOptions({doc,native,blocked=false,offerAs,onChoose,t}:{
  doc:ReaderDocument;native:boolean;blocked?:boolean;offerAs:boolean;
  onChoose:(action:CloseAction)=>void;t:T;
}) {
  const proof = !!doc.structured, first = !doc.filePath;
  const protectedDraft = proof && !doc.structured?.saved;
  const option=(action:CloseAction,label:string,consequence:string,icon:ReactNode,disabled=false)=>
    <button type="button" aria-label={t(label)} onClick={()=>onChoose(action)}
      disabled={disabled || blocked} data-action={action}>
      {icon}<span><b>{t(label)}</b><small>{t(consequence)}</small></span>
      <Mark path="m9 6 6 6-6 6"/>
    </button>;
  return <>
    {!proof && !native && <p>{t('这里只能下载副本。保留本机稿后可继续编辑。')}</p>}
    <div className="malo-draft-choices">
      {(native || proof) && option('save',proof?'保存校订稿并关闭':'保存并关闭',proof?'保存到资料库，原件不变。':
        first?'选择文件位置，写入成功后关闭。':'将修改写回原文件。',<MenuGlyph name="save"/>)}
      {offerAs && native && !proof && !first && option('saveAs','另存为并关闭','选择新位置，原文件保持不变。',<MenuGlyph name="saveas"/>)}
      {option('keep','保留本机稿并关闭',proof?'保留当前工作稿，下次可继续校订。':first?'下次从资料库继续，不创建文件。':
        '下次从资料库继续，原文件不变。',<Mark path="M4 5h16v12H4zM2 20h20"/>)}
      {option('discard','放弃修改',protectedDraft?'还没有已保存的校订稿，请先保存或保留本机稿。':
        first && !proof && doc.sourceKind==='untitled'?'这份新稿没有已保存的版本，内容将丢失。':'丢弃这次未保存的修改并关闭。',
        <Mark path="M4 6h16m-11 0V3h6v3M6 6l1 14h10l1-14m-8 4v6m4-6v6"/>,protectedDraft)}
    </div>
  </>;
}
