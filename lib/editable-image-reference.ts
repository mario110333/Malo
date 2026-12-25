import type { Node as ProseNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { closeHistory } from 'prosemirror-history';

type Apply = (href: string | null, expected: string, desired: string) => boolean;
const bindings = new WeakMap<HTMLImageElement, Apply>();

export function bindEditableImage(
  image: HTMLImageElement,
  editor: EditorView,
  getPos: () => number | undefined,
  serialize: (doc: ProseNode) => string,
) {
  bindings.set(image, (href, expected, desired) => {
    const position = getPos();
    if (
      position === undefined ||
      editor.isDestroyed ||
      !editor.editable ||
      serialize(editor.state.doc) !== expected
    )
      return false;
    const node = editor.state.doc.nodeAt(position);
    if (
      node?.type.name !== 'image' ||
      node.attrs.src !== image.dataset.markdownImage
    )
      return false;
    const edit = closeHistory(editor.state.tr);
    const transaction = href === null ? edit.delete(position, position + node.nodeSize) : edit.setNodeMarkup(
      position,
      undefined,
      { ...node.attrs, src: href },
      node.marks,
    );
    if (serialize(transaction.doc) !== desired) return false;
    editor.dispatch(transaction);
    editor.dispatch(closeHistory(editor.state.tr));
    return true;
  });
  return () => {
    bindings.delete(image);
  };
}

export function getEditableImageAction(image: HTMLImageElement) {
  return bindings.get(image);
}
