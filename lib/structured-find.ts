import type { StructuredBlock, StructuredContent } from './document-intelligence';

export type StructuredFindText = { text: string; blocks: { id: string; from: number; to: number }[] };
const cache = new WeakMap<StructuredContent, StructuredFindText>();

// Literal draft values, including formulas/captions, in the same table order as the editor.
// Markdown punctuation in a structured paragraph must never be interpreted as markup.
export function structuredFindText(content: StructuredContent): StructuredFindText {
  const cached = cache.get(content);
  if (cached) return cached;
  const result: StructuredFindText = { text: '', blocks: [] };
  const visit = (blocks: StructuredBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const cell of [...block.cells].sort((a, b) => a.row - b.row || a.column - b.column)) visit(cell.blocks);
        continue;
      }
      const text = 'text' in block ? block.text : block.kind === 'formula' ? block.latex : block.caption;
      if (result.blocks.length) result.text += '\n';
      const from = result.text.length;
      result.text += text;
      result.blocks.push({ id: block.id, from, to: result.text.length });
    }
  };
  visit(content.blocks);
  cache.set(content, result);
  return result;
}
