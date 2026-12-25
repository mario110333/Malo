import type {
  SourceLocation,
  StructuredBlock,
  StructuredContent,
} from '../../lib/document-intelligence';
import {
  attachStructuredEditor,
  createStructuredEditorSession,
} from '../../lib/structured-editor-session';
import {
  captureStructuredCommand,
  structuredCommandTransaction,
  type StructuredCommand,
} from '../../lib/structured-commands';
import { completeStartup } from '../../lib/startup-feedback';
import { TextSelection } from 'prosemirror-state';
import { captureStructuredEdit } from '../../lib/structured-visual';

const source: SourceLocation = {
  sourceId: 'exact-original',
  byteVersion: 'c'.repeat(64),
  byteLength: 327,
  pageIndex: 2,
  geometry: {
    width: 800,
    height: 1000,
    unit: 'image-px',
    origin: 'top-left',
    rotation: 0,
  },
  polygon: [
    { x: 10, y: 10 },
    { x: 90, y: 10 },
    { x: 90, y: 50 },
    { x: 10, y: 50 },
  ],
};
const base = (id: string) => ({
  id,
  provenance: 'recognition' as const,
  sources: [structuredClone(source)],
  review: 'reviewed' as const,
});
const paragraph = (id: string, text: string): StructuredBlock => ({
  ...base(id),
  kind: 'paragraph',
  text,
});

/** Hand-authored payload oracle, independent of recognition quality. */
export function structuredCommandsSample(): StructuredContent {
  const inner: StructuredBlock = {
    ...base('inner-table'),
    kind: 'table',
    rows: 2,
    columns: 2,
    cells: [
      {
        id: 'inner-span',
        row: 0,
        column: 0,
        rowSpan: 2,
        columnSpan: 2,
        blocks: [
          paragraph('inner-text', '嵌套保留'),
          paragraph('inner-next', '嵌套阅读顺序'),
        ],
      },
    ],
  };
  return {
    schema: 1,
    materialId: 'commands-material',
    blocks: [
      { ...base('heading'), kind: 'heading', level: 1, text: '结构命令' },
      paragraph('lead', '正文前段 😀'),
      {
        ...base('table'),
        kind: 'table',
        rows: 3,
        columns: 4,
        cells: [
          {
            id: 'vertical',
            row: 0,
            column: 0,
            rowSpan: 2,
            columnSpan: 1,
            blocks: [
              paragraph('vertical-text', '纵合并'),
              {
                ...base('formula'),
                kind: 'formula',
                latex: '\\frac{a}{b}',
                display: true,
              },
              {
                ...base('manual-original'),
                provenance: 'manual',
                sources: [],
                kind: 'paragraph',
                text: '既有手工内容',
              },
            ],
          },
          {
            id: 'horizontal',
            row: 0,
            column: 1,
            rowSpan: 1,
            columnSpan: 2,
            blocks: [paragraph('horizontal-text', '横合并')],
          },
          {
            id: 'empty-span',
            row: 0,
            column: 3,
            rowSpan: 3,
            columnSpan: 1,
            blocks: [],
          },
          {
            id: 'lower-span',
            row: 1,
            column: 1,
            rowSpan: 2,
            columnSpan: 1,
            blocks: [paragraph('lower-text', '删锚点时保留')],
          },
          {
            id: 'image-cell',
            row: 1,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            blocks: [
              {
                ...base('image'),
                kind: 'image',
                resourceId: 'owned-exact-bytes',
                caption: '完整资源关联',
              },
            ],
          },
          {
            id: 'list-cell',
            row: 2,
            column: 0,
            rowSpan: 1,
            columnSpan: 1,
            blocks: [
              {
                ...base('list'),
                kind: 'list-item',
                text: '列表原文',
                ordered: true,
                depth: 2,
              },
            ],
          },
          {
            id: 'nested-cell',
            row: 2,
            column: 2,
            rowSpan: 1,
            columnSpan: 1,
            blocks: [inner],
          },
        ],
      },
      paragraph('tail', '正文后段'),
    ],
  };
}

/** A disposable real EditorView; no app profile, persistence or extra editor. */
export function mountStructuredCommands() {
  completeStartup();
  const host = document.createElement('div');
  host.style.cssText = 'padding:30px;max-width:900px;font:16px sans-serif';
  document.getElementById('root')!.replaceChildren(host);
  const style = document.createElement('style');
  style.textContent =
    'table{border-collapse:collapse}td{border:1px solid #aaa;padding:12px;min-width:75px;min-height:35px}.ProseMirror{outline:none}.ProseMirror p{min-height:24px}';
  host.append(style);
  const session = createStructuredEditorSession(structuredCommandsSample());
  let editing = true,
    locked = false,
    selected = '',
    changes = 0;
  const editor = attachStructuredEditor(host, session, {
    scope: 'commands-fixture',
    editing: () => editing,
    locked: () => locked,
    t: (key) => key,
    onChange: () => {
      changes++;
    },
    onSelectBlock: (id) => {
      selected = id;
    },
    onFeedback: () => {},
    onChapterDelivery: () => {},
  });
  return {
    editor,
    session,
    content: () => structuredClone(session.content),
    selected: () => selected,
    changes: () => changes,
    placeCursor(blockId: string, offset: number) {
      const target = captureStructuredEdit(editor.view.state, blockId);
      const node = target && editor.view.state.doc.nodeAt(target.pos);
      if (
        !target ||
        !node?.isTextblock ||
        offset < 0 ||
        offset > node.content.size
      )
        return false;
      editor.view.dispatch(
        editor.view.state.tr
          .setSelection(
            TextSelection.create(
              editor.view.state.doc,
              target.pos + 1 + offset,
            ),
          )
          .setMeta('addToHistory', false),
      );
      editor.view.focus();
      return true;
    },
    setEditing(value: boolean) {
      editing = value;
      editor.refresh();
    },
    setLocked(value: boolean) {
      locked = value;
      editor.refresh();
    },
    apply(blockId: string, command: StructuredCommand) {
      const target = editor.captureCommand(blockId);
      return !!target && editor.applyCommand(target, command);
    },
    dispatchRaw(blockId: string, command: StructuredCommand) {
      const target = captureStructuredCommand(editor.view.state, blockId);
      const transaction =
        target &&
        structuredCommandTransaction(editor.view.state, target, command);
      if (!transaction) return false;
      const before = editor.view.state;
      editor.view.dispatch(transaction);
      return before !== editor.view.state;
    },
    destroy() {
      editor.destroy();
      host.remove();
    },
  };
}
