import type { EditorView } from 'prosemirror-view';
import type { Fragment, Node as ProseNode } from 'prosemirror-model';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { captureTableInput, checkStructuredLength, type AiStructure } from './ai-table-scope';
import { codeInput, objectInput, rangeInput, readOnlyObjectTarget } from './ai-structured-source';
import { readingSelectionMarkdown } from './ai-reading-markdown';
import { closeHistory, undo } from 'prosemirror-history';
import type { AiSelectionTarget, AiUndo } from './ai-selection';
import { validAiText } from './ai-selection';

// Loaded only with the already active editor bundle. No second EditorView.
export function captureProseAiSelection(
  view: EditorView,
  options: {
    documentId: string;
    origin: string;
    available: () => boolean;
    editable: () => boolean;
    busy: () => boolean;
    structured?: boolean;
    serializeSelection?: (doc:ProseNode, from:number, to:number)=>string;
    parseParagraph?: (markdown:string)=>Fragment|null;
    saveNote?: (note: string) => boolean;
  },
): AiSelectionTarget | null {
  if (view.isDestroyed || !options.available() || options.busy()) return null;
  const { selection, doc } = view.state;
  if(selection instanceof NodeSelection && selection.node.type.name==='inline_math'){
    return readOnlyObjectTarget({text:selection.node.attrs.latex,structure:{kind:'formula'}},options.documentId,view.dom);
  }
  if(selection instanceof CellSelection) {
    const first=view.nodeDOM(selection.$anchorCell.pos),last=view.nodeDOM(selection.$headCell.pos);
    if(!(first instanceof HTMLTableCellElement)||!(last instanceof HTMLTableCellElement))return null;
    const table=first.closest('table');
    if(!table)return null;
    const input=captureTableInput(table,{kind:'cells',first,last});
    return input?readOnlyObjectTarget(input,options.documentId,view.dom):null;
  }
  if(selection instanceof NodeSelection && selection.node.type.name==='preserved_block'){
    const dom=view.nodeDOM(selection.from);
    const preview=dom instanceof Element?dom.firstElementChild:null;
    if(!preview)return null;
    const dragged=view.dom.ownerDocument.getSelection();
    const draggedRange=dragged?.rangeCount && !dragged.isCollapsed ? dragged.getRangeAt(0) : null;
    if(draggedRange && preview.contains(draggedRange.commonAncestorContainer)) {
      const input=rangeInput(draggedRange,draggedRange.toString());
      if(input.text.trim())return readOnlyObjectTarget({...input,structure:input.structure??{kind:'mixed'}},options.documentId,view.dom);
    }
    const block=preview.firstElementChild;
    if(preview.childElementCount===1 && block?.matches('.mermaid-block,.math-block')){
      const object=block.matches('.math-block')?block.querySelector('.katex,.math-error'):block;
      const input=object&&objectInput(object);
      return input?readOnlyObjectTarget(input,options.documentId,view.dom):null;
    }
    const range=document.createRange();
    range.selectNodeContents(preview);
    const text=checkStructuredLength(readingSelectionMarkdown(range,range.toString()));
    return text.trim()?readOnlyObjectTarget({text,structure:{kind:'mixed'}},options.documentId,view.dom):null;
  }
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { from, to, $from, $to } = selection;
  const plain = doc.textBetween(from, to, '\n', '\ufffc');
  let text = plain;
  let structure:AiStructure|undefined;
  if($from.sameParent($to)&&$from.parent.type.name==='code_block'){
    const startLine=1+($from.parent.textContent.slice(0,$from.parentOffset).match(/\n/g)?.length??0);
    return readOnlyObjectTarget(codeInput(plain,String($from.parent.attrs.params??''),startLine),options.documentId,view.dom);
  }
  if (options.serializeSelection) {
    try { text = options.serializeSelection(doc,from,to) || plain; } catch { return null; }
  }
  if (!text.trim() || text.length > 12_000) return null;
  const cellAt=(resolved:typeof $from)=>{
    for(let depth=resolved.depth;depth>0;depth--){
      if(['cell','header_cell'].includes(resolved.node(depth).type.spec.tableRole))return view.nodeDOM(resolved.before(depth));
    }
    return null;
  };
  const startCell=cellAt($from),endCell=cellAt($to);
  if(startCell instanceof HTMLTableCellElement && endCell instanceof HTMLTableCellElement && startCell.closest('table')===endCell.closest('table')){
    const start=view.domAtPos(from),end=view.domAtPos(to),range=document.createRange();
    range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);
    const input=captureTableInput(startCell.closest('table')!,{kind:'range',range,cellText:text});
    if(input){
      if(startCell!==endCell)return readOnlyObjectTarget(input,options.documentId,view.dom);
      structure=input.structure;
      text=input.text;
    }
  }else if(!$from.sameParent($to))structure={kind:'mixed'};
  let textOnly =
    $from.sameParent($to) &&
    ['paragraph', 'heading', 'list_item'].includes($from.parent.type.name);
  const originalMarks = new Map<string, string>();
  const markKey = (mark: import('prosemirror-model').Mark) => JSON.stringify([mark.type.name,mark.attrs]);
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && !node.isText) textOnly = false;
    if (node.type.name==='inline_math' && !structure) structure={kind:'mixed'};
    if (node.isText) for (const mark of node.marks) originalMarks.set(markKey(mark), mark.type.name);
  });
  const reason = () =>
    view.isDestroyed || !options.available()
      ? '请返回发起建议的文档与编辑视图。'
      : options.busy()
        ? '请完成当前输入或插入操作后再采纳。'
        : view.state.doc !== doc
          ? '原文已变化，建议已保留，请重新选择并生成。'
          : !options.editable()
            ? '文档已锁定或处于只读状态，请先主动开启编辑。'
            : !textOnly
              ? '跨块或复杂对象仅支持阅读辅助；请选择单段文字后生成修改建议。'
              : null;
  const checkedParagraph = (result:string) => {
    if (!options.parseParagraph) return null;
    const content = options.parseParagraph(result);
    if (!content) return null;
    const marks = new Set<string>();
    content.forEach(child => child.marks.forEach(mark => marks.add(markKey(mark))));
    return [...originalMarks.keys()].every(mark=>marks.has(mark)) ? content : null;
  };
  const apply = (result: string, insert: boolean): AiUndo | null => {
    if (reason() || !validAiText(result)) return null;
    const parent = $from.parent,
      parentPos = $from.before();
    let tr = closeHistory(view.state.tr);
    const content = options.parseParagraph ? checkedParagraph(result) : null;
    if (options.parseParagraph && !content) return null;
    if (insert) {
      // Explicitly insert after the owning text block, never at a new selection.
      const meta = options.structured
        ? {
            id: crypto.randomUUID(),
            kind: 'paragraph',
            text: result,
            provenance: 'ai',
            review: 'needs-review',
            sources: [],
          }
        : undefined;
      const paragraph = doc.type.schema.nodes.paragraph.create(
        options.structured ? { meta } : { sourceId: null },
        content ?? doc.type.schema.text(result),
      );
      tr = tr.insert($from.after(), paragraph);
    } else {
      tr = content ? tr.replaceWith(from, to, content) : tr.insertText(result, from, to);
      if (options.structured)
        tr.setNodeMarkup(parentPos, undefined, {
          ...parent.attrs,
          meta: {
            ...parent.attrs.meta,
            provenance: 'ai',
            review: 'needs-review',
          },
        });
    }
    const previous = view.state.doc;
    view.dispatch(tr.scrollIntoView());
    if (view.state.doc === previous) return null;
    const approved = view.state.doc;
    view.dispatch(closeHistory(view.state.tr));
    const undoReason = () =>
      view.isDestroyed || !options.available()
        ? '请返回发起建议的文档与编辑视图。'
        : !options.editable() || options.busy()
          ? '请解锁并完成输入后再撤销。'
          : view.state.doc !== approved
            ? '采纳后已有其他编辑，请使用文档的撤销按顺序恢复。'
            : null;
    return {
      reason: undoReason,
      undo: () => !undoReason() && undo(view.state, view.dispatch),
    };
  };
  return {
    documentId: options.documentId,
    origin:
      view.dom.closest<HTMLElement>('.compare-pane')?.dataset.side === 'left'
        ? `${options.origin} · 左侧`
        : view.dom.closest<HTMLElement>('.compare-pane')?.dataset.side ===
            'right'
          ? `${options.origin} · 右侧`
          : options.origin,
    text,
    structure,
    scope:
      view.dom.closest<HTMLElement>(
        '.compare-pane,.structured-workspace,.document-panels',
      ) ?? undefined,
    reason,
    replacementReason: options.parseParagraph ? result => result && !checkedParagraph(result) ? '建议改变了段落结构或原有格式，可复制结果后核对。' : null : undefined,
    replace: (result) => apply(result, false),
    insert: (result) => apply(result, true),
    saveNote: options.saveNote,
  };
}
