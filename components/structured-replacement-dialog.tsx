import { selectStructuredReplacement, type StructuredReplacement } from '@/lib/structured-replace';
import { ReplacementPreview } from './replacement-preview';

export function StructuredReplacementDialog({target,stale,locked,composing,onApply,onClose,t}:{
  target:StructuredReplacement;stale:boolean;locked:boolean;composing:boolean;
  onApply:(selected:StructuredReplacement)=>boolean;onClose:()=>void;t:(key:string)=>string;
}){
  const reason = locked ? t('文档已锁定，解锁后可替换') : composing ? t('请完成当前输入后重试。')
    : stale?t('内容已更新，请重新查找后替换。'):'';
  return <ReplacementPreview title={t('确认替换校订稿')} t={t} count={target.count} reason={reason}
    description={t('仅修改以下文字、公式源内容或图注，保留块、表格跨度与原件关联；可一次撤销。')}
    read={index=>{
      let i=0;
      while(index>=target.blocks[i].edits.length){index-=target.blocks[i].edits.length;i++;}
      const block=target.blocks[i],edit=block.edits[index];
      return {label:t('内容块')+' '+(i+1),value:block.before,from:edit.from,to:edit.to,insert:edit.value};
    }}
    onClose={onClose} onApply={include=>{
      const selected=selectStructuredReplacement(target,include);
      return !!selected&&onApply(selected);
    }}/>;
}
