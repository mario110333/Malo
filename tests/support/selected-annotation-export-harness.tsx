import '@vitejs/plugin-react/preamble';
import '@fontsource-variable/noto-serif-sc';
import '@fontsource-variable/noto-sans-sc';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ExportDialog, type ExportParameters } from '../../components/export-dialog';
import type { Annotation } from '../../lib/annotations';
import type { ReaderDocument } from '../../lib/documents';
import type { Mark } from '../../lib/reader-storage';
import type { FileBridge } from '../../lib/native-files';
import '../../app/globals.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';

const base=document.createElement('base');base.href='/';document.head.prepend(base);
const root = createRoot(document.getElementById('root')!);
const listeners = new Set<(event: MessageEvent) => void>();
const annotation = (id: string, quote: string, note: string, documentId = 'selected-doc'): Annotation => ({
  id, documentId, anchor: { quote, start: 1, prefix: '', suffix: '', occurrences: 1, fingerprint: 'fixture' },
  note, color: 'yellow', createdAt: 1, replies: [{ id: id + '-reply', text: 'COMMITTED_REPLY_' + id, createdAt: 2 }],
});
let doc: ReaderDocument, annotations: Annotation[], marks: Mark[], parameters: ExportParameters;
let task = 0, open = true;
const calls: Record<string, unknown>[] = [], repairs: ExportParameters[] = [], refreshes: ExportParameters[] = [];
const draft = { note: 'UNCOMMITTED_NOTE', reply: 'UNCOMMITTED_REPLY' };
const bridge: FileBridge = {
  addEventListener: (_, listener) => { listeners.add(listener); },
  removeEventListener: (_, listener) => { listeners.delete(listener); },
  postMessage(message) {
    if (!message.startsWith('file:')) throw new Error('Unexpected bridge channel.');
    const request = JSON.parse(message.slice(5)) as Record<string, unknown>;
    calls.push(request);
    if (typeof request.operation !== 'string' || !request.operation.startsWith('export-')) throw new Error('Unexpected fixture file operation.');
    queueMicrotask(() => listeners.forEach(listener => listener({ data: { type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', filePath: 'D:\\fixture-output\\selected.md' }, error: null } } as MessageEvent)));
  },
};
function render() {
  flushSync(() => root.render(open ? <ExportDialog key={task} doc={doc} annotations={annotations} marks={marks}
    bridge={bridge} occupiedPaths={['D:\\fixture-source\\selected.md']} t={key => key}
    initialParameters={parameters} context={{ taskId: 'selected-task-' + task, documentId: doc.id, side: 'right', scope: { kind: 'document' }, sourceContent: doc.draft ?? doc.content, sourcePath: doc.filePath, sourceByteVersion: doc.fileVersion }}
    sourceDocument={doc} side="右侧" onClose={() => { open = false; render(); }}
    onRepair={value => { repairs.push(structuredClone(value)); parameters = structuredClone(value); open = false; render(); }}
    onRefresh={async value => { refreshes.push(structuredClone(value)); parameters = structuredClone(value); task++; render(); return true; }} /> : null));
}
export function mount(options: { annotationIds?: string[]; image?: boolean } = {}) {
  doc = { id: 'selected-doc', name: '所选资料.md', origin: '本地导入', addedAt: 1, filePath: 'D:\\fixture-source\\selected.md', fileVersion: 'disk-1', content: '# SAVED_BODY', draft: '# DRAFT_BODY\n\n正文😀' + (options.image ? '\n\n![missing](https://selected-export.invalid/missing.png)' : '') };
  annotations = [annotation('selected-a', 'QUOTE_A', 'COMMITTED_NOTE_A'), annotation('unselected', 'UNSELECTED_QUOTE', 'UNSELECTED_NOTE'), annotation('selected-b', 'QUOTE_B', 'COMMITTED_NOTE_B'), annotation('foreign', 'FOREIGN_QUOTE', 'FOREIGN_NOTE', 'other-doc')];
  marks = [{ id: 'bookmark', documentId: doc.id, heading: 'BOOKMARK_HEADING', note: 'BOOKMARK_NOTE', percent: 30, scrollTop: 1, createdAt: 1 }];
  parameters = { kind: 'excerpts', paper: 'Letter', margin: 23.5, landscape: true, pageNumbers: false, headerFooter: true, ...(options.annotationIds === undefined ? {} : { annotationIds: [...options.annotationIds] }) };
  calls.length = repairs.length = refreshes.length = 0; task++; open = true; render();
}
export function change(action: 'unselected' | 'selected' | 'remove' | 'selection-prop' | 'clone-prop') {
  if (action === 'unselected') { annotations = annotations.map(item => item.id === 'unselected' ? { ...item, note: 'UNSELECTED_CHANGED' } : item); marks = marks.map(item => ({ ...item, note: 'BOOKMARK_CHANGED' })); }
  if (action === 'selected') annotations = annotations.map(item => item.id === 'selected-a' ? { ...item, note: 'CHANGED_SELECTED_NOTE', replies: [...item.replies!, { id: 'new-reply', text: 'NEW_COMMITTED_REPLY', createdAt: 3 }] } : item);
  if (action === 'remove') annotations = annotations.filter(item => item.id !== 'selected-b');
  if (action === 'selection-prop') parameters = { ...parameters, annotationIds: ['unselected'] };
  if (action === 'clone-prop') parameters = structuredClone(parameters);
  render();
}
export function resume() { task++; open = true; render(); }
export function inspect() { return structuredClone({ calls, repairs, refreshes, doc, annotations, marks, draft, listeners: listeners.size }); }
export function dispose() { open = false; render(); return { listeners: listeners.size, appMounted: !!document.querySelector('.app-shell') }; }
