import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

// A widget keeps the reading summary outside the editable document and its history.
export function bindVisualSummarySlot(view: EditorView) {
  const toggle = (event: Event) => {
    const show = (event as CustomEvent<boolean>).detail;
    view.setProps({ decorations: show ? state => {
      const first = state.doc.firstChild;
      const pos = first?.type.name === 'heading' && first.attrs.level === 1 ? first.nodeSize : 0;
      return DecorationSet.create(state.doc, [Decoration.widget(pos, () => {
        const slot = document.createElement('div');
        slot.dataset.docSummarySlot = '';
        slot.dataset.readerTool = 'summary';
        slot.contentEditable = 'false';
        return slot;
      }, { key:'document-summary', side:-1, ignoreSelection:true, stopEvent:() => true })]);
    } : undefined });
  };
  view.dom.addEventListener('malo-summary-slot', toggle);
  return () => view.dom.removeEventListener('malo-summary-slot', toggle);
}
