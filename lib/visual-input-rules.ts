import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { closeHistory, undo } from 'prosemirror-history';
import type { Node } from 'prosemirror-model';

const inputRule = new PluginKey<boolean>('malo-local-input-rule');

/** Small local Markdown shortcuts; existing blocks and IME are left untouched. */
export function visualInputRules() {
  return new Plugin<boolean>({
    key: inputRule,
    state: { init: () => false, apply: (transaction,previous) => transaction.getMeta(inputRule) === true || (!transaction.docChanged && !transaction.selectionSet && previous) },
    props: {
      handleTextInput(view, from, to, text) {
        if (view.composing || !view.editable || text !== ' ' || from !== to) return false;
        const position = view.state.doc.resolve(from);
        if (position.depth !== 1 || position.parent.type.name !== 'paragraph' || position.parentOffset > 10) return false;
        // Keep inline objects in the prefix so a shortcut can never replace them.
        const prefix = position.parent.textBetween(0, position.parentOffset, '', '\uFFFC') + text;
        const schema = view.state.schema;
        let block: Node | undefined;
        const tail = position.parent.content.cut(position.parentOffset);
        const paragraph = schema.nodes.paragraph.create(null, tail);
        const heading = /^(#{1,6}) $/.exec(prefix);
        const ordered = /^(\d{1,9})[.)] $/.exec(prefix);
        if (heading) block = schema.nodes.heading.create({level:heading[1].length}, tail);
        else if (/^> $/.test(prefix)) block = schema.nodes.blockquote.create(null, paragraph);
        else if (/^[-+*] $/.test(prefix)) block = schema.nodes.bullet_list.create(null, schema.nodes.list_item.create(null, paragraph));
        else if (ordered) block = schema.nodes.ordered_list.create({order:Number(ordered[1])},schema.nodes.list_item.create(null,paragraph));
        if (!block) return false;
        view.dispatch(view.state.tr.insertText(text,from,to));
        const current = view.state.selection.$from;
        const transaction = closeHistory(view.state.tr).replaceWith(current.before(), current.after(), block);
        transaction.setSelection(TextSelection.near(transaction.doc.resolve(current.before() + 1)));
        view.dispatch(transaction.setMeta(inputRule,true));
        return true;
      },
      handleKeyDown(view, event) {
        if (view.composing || !view.editable) return false;
        if (event.key === 'Backspace' && inputRule.getState(view.state)) {
          event.preventDefault(); return undo(view.state,view.dispatch,view);
        }
        if (event.key !== 'Enter' || !view.state.selection.empty) return false;
        const position = view.state.selection.$from;
        if (position.depth !== 1 || position.parent.type.name !== 'paragraph' || position.parentOffset !== position.parent.content.size) return false;
        const fence = /^```([\w-]*)$/.exec(position.parent.textBetween(0, position.parentOffset, '', '\uFFFC'));
        if (!fence) return false;
        // An arrow key can move the native caret before selectionchange reaches
        // ProseMirror. Use that caret for the normal split, not a fence conversion.
        const selection = event.target && view.dom.ownerDocument.getSelection();
        if (selection?.anchorNode && selection.focusNode && view.dom.contains(selection.anchorNode) && view.dom.contains(selection.focusNode)) {
          const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
          const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
          if (anchor !== position.pos || head !== position.pos) {
            if (Math.min(anchor, head) >= position.start() && Math.max(anchor, head) <= position.end())
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)));
            return false;
          }
        }
        const block = view.state.schema.nodes.code_block.create({params:fence[1]});
        const transaction = closeHistory(view.state.tr).replaceWith(position.before(),position.after(),block);
        transaction.setSelection(TextSelection.near(transaction.doc.resolve(position.before()+1)));
        view.dispatch(transaction.setMeta(inputRule,true)); event.preventDefault(); return true;
      },
    },
  });
}

