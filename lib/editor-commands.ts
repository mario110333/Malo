import { EditorSelection, type SelectionRange, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export type MarkdownAction =
  | 'bold'
  | 'italic'
  | 'heading'
  | 'link'
  | 'list'
  | 'ordered-list'
  | 'quote'
  | 'code'
  | 'inline-code'
  | 'rule';

export function sourceParagraphLevel(view: EditorView) {
  const range = view.state.selection.main,
    levels = new Set<number>();
  const first = view.state.doc.lineAt(range.from).number,
    last = view.state.doc.lineAt(Math.max(range.from, range.to - 1)).number;
  for (let number = first; number <= last; number++) {
    levels.add(
      view.state.doc.line(number).text.match(/^(#{1,6})\s/)?.[1].length ?? 0,
    );
    if (levels.size > 1) return -1;
  }
  return [...levels][0];
}

export function insertMarkdown(
  view: EditorView,
  text: string,
  cursor = text.length,
) {
  if (view.composing) return false;
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + cursor },
    userEvent: 'input.insert',
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

export function insertMarkdownTable(
  view: EditorView,
  rows: number,
  columns: number,
) {
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(columns) ||
    rows < 1 ||
    rows > 100 ||
    columns < 1 ||
    columns > 30
  )
    return false;
  const row = '| ' + Array(columns).fill(' ').join(' | ') + ' |';
  const lines = [
    row,
    '| ' + Array(columns).fill('---').join(' | ') + ' |',
    ...Array(Math.max(0, rows - 1)).fill(row),
  ];
  const prefix = view.state.selection.main.from > 0 ? '\n\n' : '';
  return insertMarkdown(
    view,
    prefix + lines.join('\n') + '\n\n',
    prefix.length + 2,
  );
}

function inlineCode(doc: Text, range: SelectionRange, selected: string) {
  const { from, to, anchor, head } = range;
  const left = doc.lineAt(from), right = doc.lineAt(to);
  const start = from - left.from, end = to - right.from;
  // Markdown trims one space at each end of a code span, except for all spaces.
  const canPad = /[^ ]/.test(selected);
  const pad = canPad && left.text[start - 1] === ' ' && right.text[end] === ' ' ? 1 : 0;
  let before = 0, after = 0;
  while (left.text[start - pad - before - 1] === '`') before++;
  while (right.text[end + pad + after] === '`') after++;
  let width = 1, containsDelimiter = false;
  for (const [run] of selected.matchAll(/`+/g)) {
    width = Math.max(width, run.length + 1);
    if (run.length === before) containsDelimiter = true;
  }
  if (before && before === after && !containsDelimiter) {
    const size = before + pad;
    return {
      changes: [{ from: from - size, to: from }, { from: to, to: to + size }],
      range: EditorSelection.range(anchor - size, head - size),
    };
  }
  // Do not merge a delimiter into an existing, unrelated run of backticks.
  if (!pad && (before || after)) return { changes: [], range };
  const ticks = '`'.repeat(width);
  const spacer = width > 1 || (canPad && selected.startsWith(' ') && selected.endsWith(' ')) ? ' ' : '';
  const size = width + spacer.length;
  return {
    changes: [{ from, insert: ticks + spacer }, { from: to, insert: spacer + ticks }],
    range: EditorSelection.range(anchor + size, head + size),
  };
}

export function formatMarkdown(
  view: EditorView,
  action: MarkdownAction,
  level = 2,
) {
  if (view.composing) return false;
  if (
    action === 'heading' ||
    action === 'list' ||
    action === 'ordered-list' ||
    action === 'quote'
  ) {
    const lines = new Set<number>();
    for (const range of view.state.selection.ranges) {
      const first = view.state.doc.lineAt(range.from).number;
      const last = view.state.doc.lineAt(
        range.to > range.from ? range.to - 1 : range.to,
      ).number;
      for (let line = first; line <= last; line++) lines.add(line);
    }
    const pattern =
      action === 'heading'
        ? /^#{1,6}\s+/
        : action === 'quote'
          ? /^>\s?/
          : action === 'ordered-list'
            ? /^[ \t]*\d{1,9}[.)][ \t]+/
            : /^[ \t]*[-+*][ \t]+/;
    const list = action === 'list' || action === 'ordered-list';
    const remove =
      action !== 'heading' &&
      [...lines].every((number) =>
        pattern.test(view.state.doc.line(number).text),
      );
    view.dispatch({
      changes: [...lines]
        .sort((a, b) => a - b)
        .map((number, index) => {
          const line = view.state.doc.line(number);
          const indent = list ? line.text.match(/^[ \t]*/)![0] : '';
          const existing = list
            ? line.text.match(/^[ \t]*(?:\d{1,9}[.)]|[-+*])[ \t]+/)?.[0] ?? indent
            : line.text.match(pattern)?.[0] ?? '';
          const prefix =
            action === 'heading'
              ? level
                ? '#'.repeat(level) + ' '
                : ''
              : action === 'quote'
                ? '> '
                : action === 'ordered-list'
                  ? `${index + 1}. `
                  : '- ';
          return {
            from: line.from,
            to: line.from + existing.length,
            insert: indent + (remove ? '' : prefix),
          };
        }),
      userEvent: 'input.format',
      scrollIntoView: true,
    });
  } else if (action === 'rule') return insertMarkdown(view, '\n\n---\n\n');
  else {
    view.dispatch({
      ...view.state.changeByRange((range) => {
        const selected = view.state.sliceDoc(range.from, range.to);
        if (action === 'inline-code') return inlineCode(view.state.doc, range, selected);
        const token =
          action === 'bold'
            ? '**'
            : action === 'italic'
              ? '*'
              : '';
        if (
          token &&
          view.state.sliceDoc(
            Math.max(0, range.from - token.length),
            range.from,
          ) === token &&
          view.state.sliceDoc(range.to, range.to + token.length) === token
        ) {
          return {
            changes: [
              { from: range.from - token.length, to: range.from, insert: '' },
              { from: range.to, to: range.to + token.length, insert: '' },
            ],
            range: EditorSelection.range(
              range.from - token.length,
              range.to - token.length,
            ),
          };
        }
        const before =
          token ||
          (action === 'link'
            ? '['
            : (range.from > view.state.doc.lineAt(range.from).from
                ? '\n'
                : '') + '```\n');
        const after = token || (action === 'link' ? '](https://)' : '\n```\n');
        return {
          changes: {
            from: range.from,
            to: range.to,
            insert: before + selected + after,
          },
          range: EditorSelection.range(
            range.from + before.length,
            range.from + before.length + selected.length,
          ),
        };
      }),
      userEvent: 'input.format',
      scrollIntoView: true,
    });
  }
  view.focus();
  return true;
}
