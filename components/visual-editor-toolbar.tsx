import type { ReactNode } from 'react';
import {
  NodeSelection,
  type EditorState,
  type Command,
} from 'prosemirror-state';
import { setBlockType, toggleMark } from 'prosemirror-commands';
import { closeHistory } from 'prosemirror-history';
import { sinkListItem, liftListItem } from 'prosemirror-schema-list';
import {
  addRowBefore,
  addRowAfter,
  deleteRow,
  addColumnBefore,
  addColumnAfter,
  deleteColumn,
  deleteTable,
} from 'prosemirror-tables';
import { Code, Link, Image, Table } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { visualSchema } from '@/lib/visual-markdown';
import {
  blockActive,
  paragraphLevel,
  toggleBlock,
  insertVisualRule,
  insertVisualTable,
  alignTableColumn,
} from '@/lib/visual-commands';
import { ParagraphStyles, TablePicker } from './editor-controls';
import { ActionMenu, MenuItem } from './workspace-controls';
import { FormatCheckCommand } from './format-check-command';

type Props = {
  markdownEnabled?: boolean;
  documentId: string;
  state: EditorState | null;
  locked?: boolean;
  t: (key: string) => string;
  run: (command: Command) => void;
  openInsert: (kind: 'link' | 'image' | 'code') => void;
  button: (
    label: string,
    command: Command,
    pressed?: boolean | 'mixed',
    menu?: boolean,
  ) => ReactNode;
};
export function selectedFormat(state: EditorState | null, name: string): boolean | 'mixed' {
  if (!state) return false;
  const mark = visualSchema.marks[name];
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!mark.isInSet(state.storedMarks ?? $from.marks());
  let marked = false, plain = false;
  state.doc.nodesBetween(from, to, node => {
    if (marked && plain) return false;
    if (!node.isText) return;
    if (mark.isInSet(node.marks)) marked = true;
    else plain = true;
  });
  return marked && plain ? 'mixed' : marked;
}

export function VisualEditorToolbar({
  markdownEnabled = true,
  documentId,
  state,
  locked,
  t,
  run,
  openInsert,
  button,
}: Props) {
  const props = { locked, t };
  const marked = (name:string) => selectedFormat(state,name);

  return (
    <div
      className="visual-format-toolbar editor-format-tools"
      role="toolbar"
      aria-label={props.t('编辑工具')}
    >
      <ParagraphStyles
        disabled={props.locked}
        level={state ? paragraphLevel(state) : 0}
        t={props.t}
        onSelect={(level) =>
          run(
            setBlockType(
              level ? visualSchema.nodes.heading : visualSchema.nodes.paragraph,
              level ? { level } : undefined,
            ),
          )
        }
      >
        {button(
          '无序列表',
          toggleBlock('bullet_list'),
          !!state && blockActive(state, 'bullet_list'),
          true,
        )}
        {button(
          '有序列表',
          toggleBlock('ordered_list'),
          !!state && blockActive(state, 'ordered_list'),
          true,
        )}
        {button(
          '引用',
          toggleBlock('blockquote'),
          !!state && blockActive(state, 'blockquote'),
          true,
        )}
        {state &&
          (blockActive(state, 'bullet_list') ||
            blockActive(state, 'ordered_list')) && (
            <>
              <hr />
              {button(
                '增加缩进',
                sinkListItem(visualSchema.nodes.list_item),
                undefined,
                true,
              )}
              {button(
                '减少缩进',
                liftListItem(visualSchema.nodes.list_item),
                undefined,
                true,
              )}
            </>
          )}
      </ParagraphStyles>
      {button('加粗', toggleMark(visualSchema.marks.strong), marked('strong'))}
      {button('斜体', toggleMark(visualSchema.marks.em), marked('em'))}
      <ActionMenu
        label={props.t('字符格式')}
        className="character-menu" displayLabel="" chevron={false} icon={<MaloIcon name="format" />}
      >
        {button(
          '行内代码',
          toggleMark(visualSchema.marks.code),
          marked('code'),
          true,
        )}
        <hr /><FormatCheckCommand documentId={documentId} markdown={markdownEnabled} locked={locked} t={t} />
      </ActionMenu>
      <ActionMenu
        disabled={props.locked}
        label={props.t('插入')}
        className="insert-menu" icon={<MaloIcon name="add" size={16} />}
      >
        {(['link', 'image', 'code'] as const).map((kind) => (
          <MenuItem
            key={kind}
            label={props.t(
              kind === 'link'
                ? '插入链接'
                : kind === 'image'
                  ? '插入图片'
                  : '插入代码块',
            )}
            onClick={() => openInsert(kind)}
          >
            {kind === 'link' ? (
              <Link />
            ) : kind === 'image' ? (
              <Image />
            ) : (
              <Code />
            )}
            {props.t(
              kind === 'link'
                ? '插入链接'
                : kind === 'image'
                  ? '插入图片'
                  : '插入代码块',
            )}
          </MenuItem>
        ))}
        <TablePicker
          disabled={props.locked}
          t={props.t}
          onInsert={(rows, columns) => run(insertVisualTable(rows, columns))}
        />
        {button('插入分隔线', insertVisualRule, undefined, true)}
      </ActionMenu>
      {state &&
        state.selection instanceof NodeSelection &&
        state.selection.node.type.name === 'image' &&
        button('删除所选图片', (state, dispatch) => {
          dispatch?.(state.tr.deleteSelection());
          return true;
        })}
      {state && blockActive(state, 'table') && (
        <ActionMenu
          disabled={props.locked}
          label={props.t('表格工具')}
          icon={<Table />}
        >
          {button('上方插入行', tableStep(addRowBefore), undefined, true)}
          {button('增加行', tableStep(addRowAfter), undefined, true)}
          {button('删除行', tableStep(deleteRow), undefined, true)}
          {button('左侧插入列', tableStep(addColumnBefore), undefined, true)}
          {button('增加列', tableStep(addColumnAfter), undefined, true)}
          {button('删除列', tableStep(deleteColumn), undefined, true)}
          {button('列左对齐', tableStep(alignTableColumn('left')), undefined, true)}
          {button('列居中', tableStep(alignTableColumn('center')), undefined, true)}
          {button('列右对齐', tableStep(alignTableColumn('right')), undefined, true)}
          {button('删除表格', tableStep(deleteTable), undefined, true)}
        </ActionMenu>
      )}
    </div>
  );
}

// Each table operation has its own undo step, even when performed in rapid succession.
function tableStep(command: Command): Command {
  return (state, dispatch, view) => command(state, dispatch && (transaction => {
    dispatch(closeHistory(transaction));
    if (view) dispatch(closeHistory(view.state.tr));
  }), view);
}
