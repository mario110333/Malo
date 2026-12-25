import { test, expect } from '@playwright/test';
import { EditorState, type Transaction } from '@codemirror/state';
import { history, isolateHistory, undo, redo } from '@codemirror/commands';
import { markdownLanguage } from '@codemirror/lang-markdown';
import MarkdownIt from 'markdown-it';
import { preserveSource, rawSource } from '../lib/editor-history';
import { markdownLinkRange, markdownLinkReplacement } from '../lib/markdown-link-target';

const oldLink = 'file:///D:/One/missing%20%23.docx';
const newLink = 'file:///D:/One/repaired%20%23%25.docx';
for (const example of [
  {
    name: 'autolink',
    before: `<${oldLink}>\r\n\r\n<${oldLink}>`,
    after: `<${oldLink}>\r\n\r\n<${newLink}>`,
  },
  {
    name: 'autolink with picker relative destination',
    before: `<${oldLink}>\r\n\r\n<${oldLink}>`,
    destination: 'Next.md',
    after: `<${oldLink}>\r\n\r\n[Next.md](<Next.md>)`,
  },
  {
    name: 'autolink with relative brackets and fragment',
    before: `<${oldLink}>\r\n\r\n<${oldLink}>`,
    destination: '../Attachments/new[1]%20%23.md#part',
    renderedHref: '../Attachments/new%5B1%5D%20%23.md#part',
    after: `<${oldLink}>\r\n\r\n[../Attachments/new\\[1\\]%20%23.md#part](<../Attachments/new[1]%20%23.md#part>)`,
  },
  {
    name: 'inline link',
    before: `[First](${oldLink})\r\n\r\n[Second](<${oldLink}> "Retained title")`,
    after: `[First](${oldLink})\r\n\r\n[Second](<${newLink}> "Retained title")`,
  },
  {
    name: 'reference link',
    before: `[First][r]\r\n\r\n[Second][r]\r\n\r\n[r]: ${oldLink} "Shared title"`,
    after: `[First][r]\r\n\r\n[Second](<${newLink}>)\r\n\r\n[r]: ${oldLink} "Shared title"`,
  },
]) test(`${example.name} repair changes only the chosen use and undoes separately from prior input`, () => {
  const original = `${example.before}\r\n\r\nPrior input: `;
  let state = EditorState.create({ doc: original.replace(/\r\n/g, '\n'), extensions: [history(), preserveSource(original)] });
  const dispatch = (transaction: Transaction) => { state = transaction.state; };
  dispatch(state.update({ changes: { from: state.doc.length, insert: '保留' }, userEvent: 'input.type' }));
  const source = state.doc.toString();
  const range = markdownLinkRange(source, markdownLanguage.parser.parse(source), { href: oldLink, occurrence: 1, total: 2 });
  expect(range).not.toBeNull();
  const destination = example.destination ?? newLink;
  dispatch(state.update({ changes: { from: range!.from, to: range!.to, insert: markdownLinkReplacement(range!, destination) }, annotations: isolateHistory.of('full'), userEvent: 'input.link-repair' }));
  const expected = `${example.after}\r\n\r\nPrior input: 保留`;
  expect(state.field(rawSource)).toBe(expected);
  const md = new MarkdownIt();
  const validate = md.validateLink.bind(md);
  md.validateLink = href => /^file:\/\//i.test(href) || validate(href);
  const links = md.parse(state.field(rawSource), {}).flatMap(token => token.children ?? []).filter(token => token.type === 'link_open').map(token => token.attrGet('href'));
  expect(links).toEqual([oldLink, example.renderedHref ?? destination]);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(original + '保留');
  expect(redo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(expected);
  expect(undo({ state, dispatch })).toBe(true);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(original);
});

test('grouped undo and redo restore every mixed newline and unknown syntax', () => {
  const original = '😀\r\none\rtwo\n<unknown>\r\nlast';
  let state = EditorState.create({ doc: original.replace(/\r\n|\r/g, '\n'),
    extensions: [history(), preserveSource(original)] });
  const dispatch = (transaction: Transaction) => { state = transaction.state; };
  dispatch(state.update({ changes: { from: 2, to: 7, insert: ' A\nB ' }, userEvent: 'input.type' }));
  dispatch(state.update({ changes: { from: 7, to: 8, insert: '\nC' }, userEvent: 'input.type' }));
  const edited = state.field(rawSource);
  expect(edited).not.toBe(original);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(original);
  expect(redo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(edited);
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.field(rawSource)).toBe(original);
});

test('character edits preserve newline history without allocating another source snapshot', () => {
  let state = EditorState.create({ doc: 'a\nb\nc', extensions: [history(), preserveSource('a\rb\r\nc')] });
  const dispatch = (transaction: Transaction) => { state = transaction.state; };
  dispatch(state.update({ changes: { from: 2, insert: '中文' }, userEvent: 'input.type' }));
  expect(state.field(rawSource)).toBe('a\r中文b\r\nc');
  undo({ state, dispatch });
  expect(state.field(rawSource)).toBe('a\rb\r\nc');
});
