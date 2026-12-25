import { useEffect, useState } from 'react';
import { Code, Plus, Link, Image, List, ListOrdered, Quote, IndentIncrease, IndentDecrease } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import type { SelectionFormat } from '@/lib/selection-format';
import type { ReaderDocument } from '@/lib/documents';
import { editorCommands, runEditorCommand } from '@/lib/editor-session';
import { ToolButton } from './operation-hint';
import { ParagraphStyles, TablePicker } from './editor-controls';
import { ActionMenu, MenuItem } from './workspace-controls';
import { FormatCheckCommand } from './format-check-command';

export function DocumentQuickAccess({ doc, busy, onLock, t }: {
  doc: ReaderDocument; busy: boolean; onLock: () => void; t: (key:string) => string;
}) {
  const [, update] = useState(0);
  useEffect(() => {
    const change = () => update(value => value + 1);
    window.addEventListener('malo-editor-commands', change);
    return () => window.removeEventListener('malo-editor-commands', change);
  }, []);
  const history = editorCommands(doc.id);
  return <div className="document-quick-access" data-locked={!!doc.locked} aria-label={`${t('当前文档')} · ${doc.name}`}>
    {doc.locked && <ToolButton label={t('解锁文档')} disabled={busy} onClick={onLock}><MaloIcon name="unlock"/><span>{t('已锁定')}</span></ToolButton>}
    {!doc.structured && !doc.locked && <ToolButton label={t('撤销')} disabled={busy || !history.undo} reason={t('没有可撤销的操作')} onClick={() => runEditorCommand(doc.id, 'undo')}><MaloIcon name="undo" /></ToolButton>}
    {!doc.structured && !doc.locked && <ToolButton label={t('重做')} disabled={busy || !history.redo} reason={t('没有可重做的操作')} onClick={() => runEditorCommand(doc.id, 'redo')}><MaloIcon name="redo" /></ToolButton>}
  </div>;
}

/** Commands are visible before the single lazy editor is needed. */
export function BodyFormatStandby({ format, documentId, markdown = true, locked, run, t }: { format?:SelectionFormat; documentId: string; markdown?: boolean; locked: boolean; run: (name: string) => void; t: (key: string) => string }) {
  if (!markdown || locked) return null;
  const action = (label: string, name: string, icon: React.ReactNode, menu = false) => {
    const Control = menu ? MenuItem : ToolButton;
    const pressed = name === 'bold' || name === 'italic' || name === 'quote' ? format?.[name] ?? false :
      name === 'bullet' ? !!format?.list && !format.ordered : name === 'ordered' ? !!format?.ordered :
      name === 'inline-code' ? format?.code ?? false : undefined;
    return <Control aria-pressed={pressed} key={name} label={t(label)} disabled={locked} onClick={() => run(name)}>{icon}{menu && t(label)}</Control>;
  };
  return <div className="visual-format-toolbar editor-format-tools" role="toolbar" aria-label={t('编辑工具')}>
    <ParagraphStyles disabled={locked} level={format?.level ?? 0} t={t} onSelect={level => run(`heading:${level}`)}>
      {action('无序列表', 'bullet', <List />, true)}{action('有序列表', 'ordered', <ListOrdered />, true)}{action('引用', 'quote', <Quote />, true)}
      {format?.list && <><hr />{action('增加缩进', 'indent', <IndentIncrease />, true)}{action('减少缩进', 'outdent', <IndentDecrease />, true)}</>}
    </ParagraphStyles>
    {action('加粗', 'bold', <MaloIcon name="bold" />)}{action('斜体', 'italic', <MaloIcon name="italic" />)}
    <ActionMenu label={t('字符格式')} className="character-menu" displayLabel="" chevron={false} icon={<MaloIcon name="format" />}>{action('行内代码', 'inline-code', <MaloIcon name="formatMark" />, true)}<hr /><FormatCheckCommand documentId={documentId} markdown={markdown} locked={locked} t={t} /></ActionMenu>
    <ActionMenu disabled={locked} label={t('插入')} className="insert-menu" icon={<MaloIcon name="add" size={16} />}>
      {action('插入链接', 'insert-link', <Link />, true)}{action('插入图片', 'insert-image', <Image />, true)}{action('插入代码块', 'insert-code', <Code />, true)}
      <TablePicker disabled={locked} t={t} onInsert={(rows,columns)=>run(`insert-table:${rows}:${columns}`)} />{action('插入分隔线', 'separator', <Plus />, true)}
    </ActionMenu>
  </div>;
}
