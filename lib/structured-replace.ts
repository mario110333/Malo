import type { Node as ProseNode } from 'prosemirror-model';
import { closeHistory } from 'prosemirror-history';
import type { EditorState, Transaction } from 'prosemirror-state';
import {
  expandReplacement,
  unquoteReplacement,
  type SearchMatch,
} from './compact-search';
import { structuredFindText } from './structured-find';
import {
  structuredVisualSchema,
  visualToStructured,
} from './structured-visual';

type ReplacementBlock = {
  blockId: string;
  pos: number;
  before: string;
  after: string;
  previewFrom: number;
  edits:{from:number;to:number;value:string}[];
};
export type StructuredReplacement = {
  doc: ProseNode;
  materialId: string;
  count: number;
  blocks: ReplacementBlock[];
};

const replacementMeta = 'malo-structured-replacement';
export function isStructuredReplacement(transaction: Transaction) {
  return transaction.getMeta(replacementMeta) === true;
}

/** Consume the existing search projection, never parse draft text as Markdown.
 * Each hit must belong to one literal block; synthetic separators cannot be
 * deleted or used to merge cells/blocks through a replacement.
 */
export function captureStructuredReplacement(
  state: EditorState,
  matches: SearchMatch[],
  replacement: string,
  regexp: boolean,
  expectedText: string,
): StructuredReplacement | null {
  if (state.doc.type.schema !== structuredVisualSchema || !matches.length)
    return null;
  const projection = structuredFindText(visualToStructured(state.doc));
  if (projection.text !== expectedText) return null;
  const positions = new Map<string, number>();
  state.doc.descendants((node, pos) => {
    if (node.attrs.meta?.id) positions.set(node.attrs.meta.id, pos);
  });
  const edits = new Map<
    string,
    { from: number; to: number; value: string }[]
  >();
  let blockIndex = 0,
    previousEnd = -1;
  for (const match of matches) {
    if (
      !Number.isSafeInteger(match.from) ||
      !Number.isSafeInteger(match.to) ||
      match.from < 0 ||
      match.to <= match.from ||
      match.from < previousEnd
    )
      return null;
    previousEnd = match.to;
    while (
      blockIndex < projection.blocks.length &&
      projection.blocks[blockIndex].to <= match.from
    )
      blockIndex++;
    const block = projection.blocks[blockIndex];
    if (!block || match.from < block.from || match.to > block.to) return null;
    const from = match.from - block.from,
      to = match.to - block.from;
    const values = edits.get(block.id) ?? [];
    values.push({
      from,
      to,
      value: regexp
        ? expandReplacement(match, replacement)
        : unquoteReplacement(replacement),
    });
    edits.set(block.id, values);
  }
  const blocks: ReplacementBlock[] = [];
  for (const block of projection.blocks) {
    const editsForBlock = edits.get(block.id);
    if (!editsForBlock) continue;
    const before = projection.text.slice(block.from, block.to);
    const parts: string[] = [];
    let offset = 0;
    for (const edit of editsForBlock) {
      parts.push(before.slice(offset, edit.from), edit.value);
      offset = edit.to;
    }
    parts.push(before.slice(offset));
    const after = parts.join(''),
      pos = positions.get(block.id);
    if (pos === undefined) return null;
    if (after !== before)
      blocks.push({
        blockId: block.id,
        pos,
        before,
        after,
        previewFrom: Math.max(0, editsForBlock[0].from - 100),
        edits: editsForBlock,
      });
  }
  return blocks.length
    ? {
        doc: state.doc,
        materialId: state.doc.attrs.materialId,
        count: blocks.reduce((sum,block)=>sum+block.edits.length,0),
        blocks,
      }
    : null;
}

/** Rebuild each block once from the frozen source, never cumulative offsets. */
export function selectStructuredReplacement(target:StructuredReplacement,include:(at:number)=>boolean):StructuredReplacement|null {
  let index=0, count=0;
  const blocks=target.blocks.flatMap(block=>{
    const edits=block.edits.filter(()=>include(index++));
    if(!edits.length)return [];
    let cursor=0;
    const pieces:string[]=[];
    for(const edit of edits){pieces.push(block.before.slice(cursor,edit.from),edit.value);cursor=edit.to;}
    pieces.push(block.before.slice(cursor));
    const after=pieces.join('');
    if(after===block.before)return [];
    count+=edits.length;
    return [{...block,after,edits,previewFrom:Math.max(0,edits[0].from-100)}];
  });
  return count?{...target,blocks,count}:null;
}

/** Approval uses the captured immutable document, identity and original value.
 * Selection-only navigation is harmless; any intervening content/review change
 * invalidates the entire operation. Validate before dispatching a single step.
 */
export function structuredReplacementTransaction(
  state: EditorState,
  target: StructuredReplacement,
): Transaction | null {
  if (
    state.doc !== target.doc ||
    state.doc.attrs.materialId !== target.materialId
  )
    return null;
  let transaction = closeHistory(state.tr).setMeta(replacementMeta, true);
  for (const block of [...target.blocks].sort((a, b) => b.pos - a.pos)) {
    const node = state.doc.nodeAt(block.pos);
    if (!node || node.attrs.meta?.id !== block.blockId) return null;
    const before = node.isTextblock
      ? node.textContent
      : node.type.name === 'formula'
        ? node.attrs.latex
        : node.type.name === 'image'
          ? node.attrs.caption
          : null;
    if (before !== block.before) return null;
    if (node.isTextblock)
      transaction = transaction.replaceWith(
        block.pos + 1,
        block.pos + node.nodeSize - 1,
        block.after ? structuredVisualSchema.text(block.after) : [],
      );
    else if (node.type.name === 'formula' || node.type.name === 'image')
      transaction = transaction.setNodeMarkup(block.pos, undefined, {
        ...node.attrs,
        [node.type.name === 'formula' ? 'latex' : 'caption']: block.after,
      });
    else return null;
  }
  if (!transaction.docChanged) return null;
  // Reuses the same structural/data budget boundary as all manual edits.
  visualToStructured(transaction.doc);
  return transaction;
}
