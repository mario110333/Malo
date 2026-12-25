import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocumentClose } from '../../hooks/use-document-close';
import { UnsavedDialog } from '../../components/unsaved-dialog';
import { ReaderStorage, type ReaderSnapshot } from '../../lib/reader-storage';
import type { ReaderDocument } from '../../lib/documents';
import type { FileBridge } from '../../lib/native-files';
import '../../app/globals.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';

const listeners = new Set<(event: MessageEvent) => void>();
const api = {
  writes: [] as string[], approvals: 0, barriers: 0, failBarrier: false, changeBeforeApproval: false,
  pending: null as null | { id: string; finish: (success: boolean) => void },
  emit: () => listeners.forEach(listener => listener({ data: { type: 'close-request' } } as MessageEvent)),
  blockClose: () => listeners.forEach(listener => listener({ data: { type: 'native-close-blocked' } } as MessageEvent)),
  finish: (success: boolean) => { const pending = api.pending; api.pending = null; pending?.finish(success); },
  changeSaved: (_mode: 'metadata' | 'draft') => {},
};
Object.assign(window, { closeFixture: api });
const bridge: FileBridge = {
  addEventListener: (_, listener) => { listeners.add(listener); },
  removeEventListener: (_, listener) => { listeners.delete(listener); },
  postMessage: message => { if (message === 'close-approved') api.approvals++; },
};
const storage = new ReaderStorage();
await storage.load();
const initial: ReaderDocument[] = ['one', 'two', 'three'].map(id => ({
  id, name: id + '.md', content: 'Saved ' + id, draft: 'Draft ' + id,
  filePath: 'D:/synthetic-close/' + id + '.md', fileVersion: 'v1', origin: '本地导入', addedAt: 1,
}));
await storage.save({ imported: initial, activeId: 'one' });
const realBarrier = storage.barrier.bind(storage);
storage.barrier = async snapshot => {
  api.barriers++;
  if (api.failBarrier) throw new Error('fixture-storage-failure');
  await realBarrier(snapshot);
};
function Harness() {
  const [docs, setDocs] = useState(initial);
  const [error, setError] = useState('');
  const latest = useRef<ReaderSnapshot>({ imported: docs });
  const snapshot = { imported: docs, activeId: 'one' };
  useLayoutEffect(() => {
    latest.current = snapshot;
    api.changeSaved = mode => {
      latest.current = { ...latest.current, imported: latest.current.imported.map(doc => doc.id !== 'one' ? doc : mode === 'draft'
        ? { ...doc, draft: 'Newer draft after first save' }
        : { ...doc, displayName: 'Newer metadata', fileVersion: 'metadata-v3', association: { schema: 1, generation: 'newer-generation' } }) };
      setDocs(latest.current.imported);
    };
  });
  const saving = useRef(false);
  const save = async (_as = false, target?: ReaderDocument, onSaved?: (doc: ReaderDocument) => void) => {
    if (!target) return false;
    api.writes.push(target.id);
    const success = await new Promise<boolean>(finish => { api.pending = { id: target.id, finish }; });
    if (!success) { setError('Synthetic save failed or cancelled'); return false; }
    const { draft, ...old } = target;
    const saved = { ...old, content: draft ?? old.content, fileVersion: 'v2' };
    latest.current = { ...latest.current, imported: latest.current.imported.map(doc => doc.id === saved.id ? saved : doc) };
    await storage.save(latest.current);
    setDocs(latest.current.imported);
    onSaved?.(saved);
    return true;
  };
  const close = useDocumentClose({
    setDocs, snapshot, storage, storageStatus: 'saved', desktop: bridge,
    t: text => text, dirty: docs.some(doc => doc.draft !== undefined), fileSaving: false,
    savingFile: saving, setFileError: setError, saveDocument: save, latestSnapshot: () => latest.current,
    beforeApprove: async () => {
      if (api.changeBeforeApproval) {
        api.changeBeforeApproval = false;
        api.changeSaved('draft');
      }
    },
  });
  return <main><button onClick={api.emit}>Close fixture</button>
    <output data-testid="ready">{String(close.closeReady)}</output>
    {close.closeOpen && <UnsavedDialog documents={close.closeDocuments} progress={close.closeProgress}
      error={error} busy={close.closeBusy} onChoose={choice => void close.chooseClose(choice)} t={text => text} />}
  </main>;
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'light';
createRoot(document.getElementById('root')!).render(<Harness />);
