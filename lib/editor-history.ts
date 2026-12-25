import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';
import { applyTextChanges } from './editor-text';

// History stores only newline kinds, never another full source snapshot.
const restoreEndings = StateEffect.define<string>();
// A cross-engine handoff may change only the raw newline spelling. Carry that
// exact source through one history event, without making a copy on each keystroke.
export const setHandoffSource = StateEffect.define<string>();
const endingKinds = (raw: string) => (raw.match(/\r\n|\r|\n/g) ?? [])
  .map(ending => ending === '\r\n' ? 'w' : ending === '\r' ? 'c' : 'n').join('');

export const rawSource = StateField.define<string>({
  create: () => '',
  update(raw, transaction) {
    const handoff = transaction.effects.filter(effect => effect.is(setHandoffSource)).at(-1);
    if (handoff) return handoff.value;
    const restore = transaction.effects.filter(effect => effect.is(restoreEndings)).at(-1);
    if (restore) {
      let index = 0;
      return transaction.newDoc.toString().replace(/\n/g, () => {
        const kind = restore.value[index++];
        return kind === 'w' ? '\r\n' : kind === 'c' ? '\r' : '\n';
      });
    }
    if (!transaction.docChanged) return raw;
    const changes: { from: number; to: number; text: string }[] = [];
    transaction.changes.iterChanges((from, to, _a, _b, insert) =>
      changes.push({ from, to, text: insert.toString() }));
    return applyTextChanges(raw, changes);
  },
});

export function preserveSource(source: string): Extension {
  return [rawSource.init(() => source), invertedEffects.of(transaction => {
    if (transaction.effects.some(effect => effect.is(setHandoffSource)))
      return [setHandoffSource.of(transaction.startState.field(rawSource))];
    let affectsEndings = transaction.effects.some(effect => effect.is(restoreEndings));
    transaction.changes.iterChangedRanges((from, to, newFrom, newTo) => {
      if (transaction.startState.doc.lineAt(from).number !== transaction.startState.doc.lineAt(to).number ||
          transaction.newDoc.lineAt(newFrom).number !== transaction.newDoc.lineAt(newTo).number) affectsEndings = true;
    });
    return affectsEndings ? [restoreEndings.of(endingKinds(transaction.startState.field(rawSource)))] : [];
  })];
}
