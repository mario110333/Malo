import {
  NodeSelection,
  TextSelection,
  type Command,
  type EditorState,
} from 'prosemirror-state';
import { lift, wrapIn } from 'prosemirror-commands';
import { wrapInList, liftListItem } from 'prosemirror-schema-list';
import { isInTable, selectedRect } from 'prosemirror-tables';
import { closeHistory } from 'prosemirror-history';
import { visualSchema } from './visual-markdown';

export function blockActive(state: EditorState, type: string) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const current = $from.node(depth).type.name;
    if (current === type) return true;
    // In a mixed nested list only the nearest list owns the command.
    if ((type === 'ordered_list' || type === 'bullet_list') &&
        (current === 'ordered_list' || current === 'bullet_list')) return false;
  }
  return false;
}

export function paragraphLevel(state: EditorState) {
  const levels = new Set<number>();
  const inspect = (node: import('prosemirror-model').Node) => {
    if (node.isTextblock)
      levels.add(node.type.name === 'heading' ? node.attrs.level : 0);
    return !node.isTextblock;
  };
  if (state.selection.empty) inspect(state.selection.$from.parent);
  else
    state.doc.nodesBetween(state.selection.from, state.selection.to, inspect);
  return levels.size === 1 ? [...levels][0] : -1;
}

export const toggleBlock =
  (type: 'bullet_list' | 'ordered_list' | 'blockquote'): Command =>
  (state, dispatch, view) => {
    if (blockActive(state, type))
      return type === 'blockquote'
        ? lift(state, dispatch, view)
        : liftListItem(visualSchema.nodes.list_item)(state, dispatch, view);
    if (type !== 'blockquote') {
      const { $from, $to } = state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        const list = $from.node(depth);
        if (list.type !== visualSchema.nodes.bullet_list && list.type !== visualSchema.nodes.ordered_list) continue;
        if ($to.depth < depth || $to.node(depth) !== list) return false;
        dispatch?.(closeHistory(state.tr).setNodeMarkup($from.before(depth), visualSchema.nodes[type], {
          sourceId: list.attrs.sourceId, tight: list.attrs.tight,
        }));
        return true;
      }
    }
    return (
      type === 'blockquote'
        ? wrapIn(visualSchema.nodes[type])
        : wrapInList(visualSchema.nodes[type])
    )(state, dispatch, view);
  };

export const insertVisualRule: Command = (state, dispatch, view) => {
  if (!dispatch) return true;
  const rule = visualSchema.nodes.horizontal_rule.create();
  const { selection, tr } = state;
  // At the end of a document the previous insertion leaves its rule selected.
  if (selection instanceof NodeSelection && selection.node.type === rule.type) {
    tr.insert(selection.to, rule);
    tr.setSelection(NodeSelection.create(tr.doc, selection.to));
  } else {
    tr.replaceSelectionWith(rule);
  }
  dispatch(closeHistory(tr).scrollIntoView());
  if (view) dispatch(closeHistory(view.state.tr));
  return true;
};

export const insertVisualTable =
  (rows: number, columns: number): Command =>
  (state, dispatch, view) => {
    if (
      !Number.isInteger(rows) ||
      !Number.isInteger(columns) ||
      rows < 1 ||
      rows > 100 ||
      columns < 1 ||
      columns > 30
    )
      return false;
    const { $from, $to, empty } = state.selection;
    // Replacing every character with a block otherwise leaves an empty
    // paragraph before the table. Keep the original block's line ending.
    const wholeParagraph = state.selection instanceof TextSelection && !empty && $from.depth === 1 && $from.sameParent($to) &&
      $from.parent.type === visualSchema.nodes.paragraph &&
      $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
    const table = visualSchema.nodes.table.create(
      wholeParagraph ? { sourceId: $from.parent.attrs.sourceId } : null,
      Array.from({ length: rows }, (_, row) =>
        visualSchema.nodes.table_row.create(
          null,
          Array.from({ length: columns }, () =>
            (row
              ? visualSchema.nodes.table_cell
              : visualSchema.nodes.table_header
            ).createAndFill()!,
          ),
        ),
      ),
    );
    if (dispatch) {
      const transaction = wholeParagraph
        ? state.tr.replaceWith($from.before(), $to.after(), table)
        : state.tr.replaceSelectionWith(table);
      // Find the newly inserted table in the changed range, not an earlier table.
      let start: number | undefined;
      // Schema fitting may insert before a heading, while the old caret maps
      // after the table. Inspect the actual changed ranges, not that caret.
      transaction.mapping.maps.forEach((map,index) => map.forEach((_oldStart,_oldEnd,newStart,newEnd) => {
        const later = transaction.mapping.slice(index+1);
        transaction.doc.nodesBetween(later.map(newStart,-1),later.map(newEnd,1),(node,pos) => {
          if (node.type.name === 'table' && node.eq(table) && start === undefined) {start=pos;return false;}
          return true;
        });
      }));
      if (start !== undefined)
        transaction.setSelection(
          TextSelection.create(transaction.doc, start + 4),
        );
      dispatch(closeHistory(transaction).scrollIntoView());
      if (view) dispatch(closeHistory(view.state.tr));
    }
    return true;
  };

export const alignTableColumn =
  (align: 'left' | 'center' | 'right'): Command =>
  (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (dispatch) {
      const { table, tableStart: start, map, left, right } = selectedRect(state);
      const positions = new Set<number>();
      for (let row = 0; row < map.height; row++)
        for (let column = left; column < right; column++)
          positions.add(map.map[row * map.width + column]);
      const tr = state.tr;
      positions.forEach((pos) => {
        const node = table.nodeAt(pos);
        if (node)
          tr.setNodeMarkup(start + pos, undefined, { ...node.attrs, align });
      });
      dispatch(tr);
    }
    return true;
  };
