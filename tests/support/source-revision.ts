import { EditorView } from '@codemirror/view';

// Deliver an independent revision between preview and approval. No keyboard bypasses the modal.
export function changeSource() {
  const view=EditorView.findFromDOM(document.querySelector('.cm-editor')!);
  if(!view)throw new Error('No active source view');
  view.dispatch({changes:{from:0,insert:'新的编辑\n'}});
}
