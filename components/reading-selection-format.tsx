import type { ReactNode } from 'react';
import { MaloIcon } from './malo-icon';
import { ActionMenu, MenuItem } from './workspace-controls';
import { useWorkspaceFind } from './workspace-find-context';
import type { MarkState } from '@/lib/selection-format';

type Command = 'bold' | 'italic' | 'inline-code';
type Marks = { bold: MarkState; italic: MarkState; code: MarkState };

export function SelectionMore({ documentId, t, text, run, marks, children }: {
  documentId: string; text?: string; marks?: Marks;
  run?: (name: Command) => void; children?: ReactNode; t: (key:string)=>string;
}) {
  const find = useWorkspaceFind();
  const invalid = !!text && (text.length > 300 || /[\r\n]/.test(text));
  return <ActionMenu label={t('更多选区命令')} displayLabel="" className="selection-more"
    align="end" gap={6} chevron={false} icon={<MaloIcon name="selectionMore" />}>
    {run && <ActionMenu label={t('字符格式')} chevron={false} icon={<MaloIcon name="format" />}>
      {(['bold','italic','inline-code'] as const).map(key=>{
        const label=key==='bold'?'加粗':key==='italic'?'斜体':'行内代码';
        return <MenuItem key={key} label={t(label)} aria-pressed={marks?.[key==='inline-code'?'code':key] ?? false}
          onClick={()=>run(key)}>
          <MaloIcon name={key==='inline-code'?'formatMark':key} />{t(label)}
        </MenuItem>;
      })}
    </ActionMenu>}
    {find && text && <MenuItem label={t('查找选中内容')} disabled={invalid}
      reason={t('请选择不超过 300 字的单行文字')}
      onClick={event=>find.open(documentId,'body',text,event.currentTarget)}>
      <MaloIcon name="find"/>{t('查找选中内容')}
    </MenuItem>}
    {children}
  </ActionMenu>;
}
