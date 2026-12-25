import { ensureSyntaxTree, foldable, foldEffect, unfoldEffect, unfoldAll, foldedRanges } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { EditorSelection, Transaction } from '@codemirror/state';
import { chapterScope } from './chapter-fold-state';
const navigation = new WeakMap<EditorView, { value: string; ranges: { from: number; to: number }[]; current: number }>();

function sourceChapters(view: EditorView) {
  const tree = ensureSyntaxTree(view.state, view.state.doc.length, 25);
  if (!tree) return null;
  const ranges: { from: number; to: number; heading: number; level: number; fold: boolean }[] = [];
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^(ATX|Setext)Heading[1-6]$/.test(node.name)) continue;
    const line = view.state.doc.lineAt(Math.max(node.from, node.to - 1));
    const range = foldable(view.state, line.from, line.to);
    ranges.push({ from: range?.from ?? node.to, to: range?.to ?? node.to, heading: node.from, level: Number(node.name.at(-1)), fold: !!range });
  }
  return ranges;
}
export function revealSourceChapter(view: EditorView, from: number, to = from) {
  const effects: ReturnType<typeof unfoldEffect.of>[] = [];
  const value = view.state.doc.toString(); let temporary = navigation.get(view);
  if (!temporary || temporary.value !== value) { temporary = { value, ranges: [], current: from }; navigation.set(view, temporary); }
  temporary.current = from;
  foldedRanges(view.state).between(0, view.state.doc.length, (start, end) => {
    if (from <= end && to > start) { effects.push(unfoldEffect.of({ from: start, to: end })); if (temporary.ranges.length < 64 && !temporary.ranges.some(range => range.from === start && range.to === end)) temporary.ranges.push({ from: start, to: end }); }
  });
  if (effects.length) view.dispatch({ effects });
}
export function sourceChapterCommands(view: EditorView, documentId: string, context: string, refuse: (reason: string) => void) {
  const scope = chapterScope(documentId, context);
  let focus: { value: string; ranges: { from: number; to: number }[] } | undefined;
  const finishNavigation = () => {
    const temporary = navigation.get(view); if (!temporary || view.compositionStarted) return;
    if (temporary.value !== view.state.doc.toString()) { navigation.delete(view); return; }
    const protectedRanges = temporary.ranges.filter(range => (temporary.current > range.from && temporary.current <= range.to) || view.state.selection.ranges.some(selection => selection.from <= range.to && selection.to > range.from));
    view.dispatch({ effects: temporary.ranges.filter(range => !protectedRanges.includes(range)).map(range => foldEffect.of(range)) }); temporary.ranges = protectedRanges;
  };
  const command = (event: Event) => {
    const detail = (event as CustomEvent<{ scope: string; action: string }>).detail; if (detail.scope !== scope) return;
    if (detail.action === 'expand-all') { focus = undefined; navigation.delete(view); unfoldAll(view); return; }
    if (detail.action === 'restore-focus') {
      if (!focus) return;
      if (view.compositionStarted) { refuse('请先完成当前输入，再折叠章节。'); return; }
      const previous = focus; focus = undefined; unfoldAll(view);
      if (previous.value === view.state.doc.toString()) view.dispatch({ effects: previous.ranges.filter(range => !view.state.selection.ranges.some(selection => selection.from <= range.to && selection.to > range.from)).map(range => foldEffect.of(range)) });
      else refuse('内容已变化，原折叠现场已安全展开。');
      return;
    }
    if (detail.action === 'restore-navigation') { finishNavigation(); return; }
    if (view.compositionStarted) { refuse('请先完成当前输入，再折叠章节。'); return; }
    const ranges = sourceChapters(view); if (!ranges) { refuse('长文源码尚在解析，请稍后再折叠章节。'); return; }
    const current = ranges.findLast(range => range.heading <= view.state.selection.main.from);
    if ((detail.action === 'copy-current' || detail.action === 'export-current') && current) {
      window.dispatchEvent(new CustomEvent('malo-chapter-delivery', { detail: { scope, documentId, ordinal: ranges.indexOf(current), sourceLine: view.state.doc.lineAt(current.heading).number, sourceValue: view.state.doc.toString(), level: current.level, action: detail.action } })); return;
    }
    if (detail.action !== 'collapse-all' && detail.action !== 'focus-current') return;
    if (detail.action === 'focus-current') {
      if (!current) { refuse('请先进入一个章节。'); return; }
      if (!focus) { const previous: { from: number; to: number }[] = []; foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => { previous.push({ from, to }); }); focus = { value: view.state.doc.toString(), ranges: previous }; }
      unfoldAll(view);
    } else focus = undefined;
    let skipped = false;
    const effects = ranges.flatMap(range => {
      if (!range.fold || (detail.action === 'focus-current' && current && ((range.heading >= current.heading && range.heading < current.to) || (range.heading < current.heading && current.heading < range.to)))) return [];
      if (view.state.selection.ranges.some(selection => selection.from <= range.to && selection.to > range.from)) { skipped = true; return []; }
      return [foldEffect.of(range)];
    });
    if (effects.length) view.dispatch({ effects });
    if (skipped) refuse('已保留光标或选区所在章节，请移开选区后再收起。');
  };
  window.addEventListener('malo-chapter-command', command);
  // The fold gutter handles clicks on its own DOM, outside CM's editable content.
  const manual = (event: MouseEvent) => {
    if (!(event.target as Element).closest('.cm-foldGutter')) return;
    focus = undefined; navigation.delete(view);
    const block = view.lineBlockAtHeight(event.clientY - view.documentTop), line = view.state.doc.lineAt(block.from);
    let folded = false;
    foldedRanges(view.state).between(line.from, line.to, from => { if (from >= line.from && from <= line.to) folded = true; });
    if (folded) return;
    const range = foldable(view.state, line.from, line.to);
    if (!range) return;
    const selection = view.state.selection;
    const inside = selection.ranges.filter(item => item.from <= range.to && item.to > range.from);
    if (view.compositionStarted || inside.some(item => !item.empty)) {
      event.preventDefault(); event.stopPropagation();
      refuse(view.compositionStarted ? '请先完成当前输入，再折叠章节。' : '选区包含本章正文，请先收起选区。');
    } else if (inside.length) {
      const ranges = selection.ranges.map(item => inside.includes(item) ? EditorSelection.cursor(range.from) : item);
      view.dispatch({ selection: EditorSelection.create(ranges, selection.mainIndex), annotations: Transaction.addToHistory.of(false) });
    }
  };
  view.dom.addEventListener('click', manual, true); window.addEventListener('malo-chapter-navigation-end', finishNavigation);
  return () => { window.removeEventListener('malo-chapter-command', command); window.removeEventListener('malo-chapter-navigation-end', finishNavigation); view.dom.removeEventListener('click', manual, true); navigation.delete(view); };
}
