import { closeHistory } from 'prosemirror-history';
import type { EditorState, Transaction } from 'prosemirror-state';
import type { Node as ProseNode } from 'prosemirror-model';
import {
  draftFromRecognition,
  validateStructuredContent,
  type RecognitionPage,
  type StructuredBlock,
} from './document-intelligence';
import { structuredToVisual, visualToStructured } from './structured-visual';

export type RecognitionApprovalTarget = {
  state: EditorState;
  materialId: string;
  blockId: string | null;
};
export type RecognitionApprovalAction = 'insert' | 'replace';
export function isTextOnlyOcrRegion(page: RecognitionPage) {
  return !!page.region && page.state === 'complete' && page.method === 'ocr' &&
    page.engine.id === 'tesseract-wasm' && page.blocks.length > 0 &&
    page.blocks.every(block => block.kind === 'text' && !block.structure);
}
export function candidateBlocks(page: RecognitionPage): StructuredBlock[] {
  try {
    return draftFromRecognition([page]).blocks;
  } catch {
    return [];
  } // Unmapped/unsupported objects remain candidates, never guessed editable text.
}
export function structuredBlockLabel(block: StructuredBlock): string {
  if ('text' in block) return block.text;
  if (block.kind === 'formula') return block.latex;
  if (block.kind === 'image') return block.caption;
  return block.cells
    .map((cell) => cell.blocks.map(structuredBlockLabel).join('\n'))
    .join('\n');
}
export function captureRecognitionApproval(
  state: EditorState,
  blockId: string | null,
): RecognitionApprovalTarget | null {
  let found = !blockId;
  state.doc.descendants((node) => {
    if (node.attrs.meta?.id === blockId) found = true;
  });
  return found
    ? { state, materialId: state.doc.attrs.materialId, blockId }
    : null;
}
/** Explicit one-block approval. A candidate never replaces a whole human draft. */
export function recognitionApprovalTransaction(
  state: EditorState,
  target: RecognitionApprovalTarget,
  candidate: StructuredBlock,
  action: RecognitionApprovalAction,
): Transaction | null {
  if (
    state !== target.state ||
    state.doc.attrs.materialId !== target.materialId
  )
    return null;
  let pos = state.doc.content.size,
    original: ProseNode | null = null;
  state.doc.descendants((node, at) => {
    if (node.attrs.meta?.id === target.blockId) {
      pos = at;
      original = node;
    }
  });
  if ((target.blockId && !original) || (action === 'replace' && !original))
    return null;
  const old = original as ProseNode | null;
  const block = structuredClone(candidate);
  // New identities are local to the adopted copy; approving the same candidate
  // twice must not duplicate IDs, including nested table cells.
  const renew = (value: StructuredBlock) => {
    value.id = crypto.randomUUID();
    value.review = 'unreviewed';
    if (value.kind === 'table')
      for (const cell of value.cells) {
        cell.id = crypto.randomUUID();
        cell.blocks.forEach(renew);
      }
  };
  renew(block);
  let replacement = block;
  if (action === 'replace' && old) {
    const base = old.attrs.meta as StructuredBlock;
    if ('text' in base && 'text' in block)
      replacement = {
        ...base,
        text: block.text,
        provenance: 'recognition',
        sources: block.sources,
        review: 'needs-review',
      };
    else if (base.kind === block.kind)
      replacement = { ...block, id: base.id, review: 'needs-review' };
    else return null; // Never flatten a table/formula/image into text.
  }
  const content = {
    schema: 1 as const,
    materialId: target.materialId,
    blocks: [replacement],
  };
  validateStructuredContent(content);
  const node = structuredToVisual(content).firstChild!;
  const start = action === 'insert' && old ? pos + old.nodeSize : pos;
  const end = action === 'replace' && old ? pos + old.nodeSize : start;
  const transaction = closeHistory(state.tr).replaceWith(start, end, node);
  visualToStructured(transaction.doc);
  return transaction;
}
