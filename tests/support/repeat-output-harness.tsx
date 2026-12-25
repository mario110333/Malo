import { useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ExportDialog } from '../../components/export-dialog';
import { useExportTask } from '../../hooks/use-export-task';
import type { ExportParameters } from '../../lib/export-snapshot';
import type { ReaderDocument } from '../../lib/documents';
import type { FileBridge } from '../../lib/native-files';
import '../../app/globals.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';

let documents: ReaderDocument[];
let root: Root | undefined, api: ReturnType<typeof useExportTask>, profile: ExportParameters | undefined, error = '';
let outcome: 'success' | 'cancelled' | 'unknown' = 'success';
let failPreferences = false;
const recorded: ExportParameters[] = [], calls: Record<string, unknown>[] = [];
const listeners = new Set<(event: MessageEvent) => void>();
const bridge: FileBridge = {
  addEventListener: (_, listener) => { listeners.add(listener); }, removeEventListener: (_, listener) => { listeners.delete(listener); },
  postMessage(message) {
    if (!message.startsWith('file:')) throw new Error('unexpected-channel');
    const request = JSON.parse(message.slice(5)); calls.push(request);
    const data = outcome === 'success' ? { type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', filePath: request.operation === 'preview-pdf' ? '' : 'C:/synthetic-output/output.md' } }
      : { type: 'file-result', requestId: request.requestId, ok: false, error: { code: outcome === 'cancelled' ? 'cancelled' : 'fixture-unknown', ...(outcome === 'unknown' ? { outputOutcome: 'unknown' } : {}) } };
    queueMicrotask(() => listeners.forEach(listener => listener({ data } as MessageEvent)));
  },
};
function Harness({ initial, native }: { initial?: ExportParameters; native: boolean }) {
  const [preferences, setPreferences] = useState(initial);
  const taskApi = useExportTask({ documents, latest: () => documents, currentId: 'one', side: () => 'right', present: () => true,
    closing: () => false, openDocument: async () => true, reveal: async () => false, onError: value => { error = value; }, t: key => key,
    prepareStructuredResources: async () => ({ resources: [], release: () => {} }),
    lastSuccessfulParameters: preferences, onSuccessfulParameters: (value, current) => {
      if (failPreferences) return Promise.resolve().then(() => { throw new Error('fixture-async-parameter-write-failed'); });
      if (current()) { recorded.push(value); setPreferences(value); }
    } });
  useLayoutEffect(() => { api = taskApi; profile = preferences; });
  const task = taskApi.dialog;
  return <main className="reader-shell theme-light">{task && <ExportDialog key={task.context.taskId} doc={task.doc} annotations={[{ id: 'only-note', documentId: 'one', anchor: { quote: 'SELECTED_QUOTE', prefix: '', suffix: '', start: 0, fingerprint: 'fixture', occurrences: 1 }, note: 'SELECTED_NOTE', color: 'yellow', createdAt: 1 }]} marks={[]}
    initialParameters={task.parameters} context={task.context} sourceDocument={documents.find(doc => doc.id === task.doc.id)} bridge={native ? bridge : undefined}
    occupiedPaths={[]} t={key => key} onRepair={() => {}} onClose={() => taskApi.end(task.context.taskId)}
    onSuccess={parameters => taskApi.rememberSuccess(task.context.taskId, parameters)} />}</main>;
}
export function mount(options: { initial?: ExportParameters; native?: boolean; structured?: boolean } = {}) {
  flushSync(() => root?.unmount()); root = createRoot(document.getElementById('root')!);
  recorded.length = calls.length = 0; listeners.clear(); error = ''; outcome = 'success'; failPreferences = false;
  documents = ['one', 'two'].map(id => ({ id, name: id + '.md', content: '# FRESH_' + id, origin: '本地导入', addedAt: 1,
    ...(options.structured ? { structured: { schema: 1, id: 'draft-' + id, materialId: id, revision: 1, savedAt: 1, updatedAt: 1, working: null,
      saved: { content: { schema: 1, materialId: id, blocks: [] }, sources: [], resourceIds: [] } } } : {}) }));
  flushSync(() => root!.render(<Harness initial={options.initial} native={options.native ?? true} />));
}
export const open = (id = 'one') => api.open(id);
export const openSelected = () => api.open('one', ['only-note']);
export const setOutcome = (value: typeof outcome) => { outcome = value; };
export const setPreferenceFailure = (value: boolean) => { failPreferences = value; };
export const lateSuccess = (taskId: string, parameters: ExportParameters) => api.rememberSuccess(taskId, parameters);
export const inspect = () => structuredClone({ recorded, profile, calls, error, taskId: api.dialog?.context.taskId, parameters: api.dialog?.parameters, listeners: listeners.size });
