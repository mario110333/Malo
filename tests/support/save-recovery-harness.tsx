import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DocumentSaveStatus } from '../../components/document-save-status';
import { UnsavedDialog } from '../../components/unsaved-dialog';
import { saveRecovery, saveNeedsVerification, type FileSaveState } from '../../lib/save-recovery';
import type { ReaderDocument } from '../../lib/documents';
import '../../app/globals.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';
const params = new URLSearchParams(location.search);
const docs: ReaderDocument[] = ['left', 'right'].map(id => ({ id, name: id + '.md', origin: '本地导入', content: 'saved', draft: 'draft', addedAt: 1, filePath: `D:/${id}.md`, fileVersion: 'v1' }));
const state: FileSaveState = { error: 'Synthetic save needs verification', errorCode: params.get('code') ?? 'association-unconfirmed', outputOutcome: params.get('outcome') ?? 'committed-unverified' };
document.documentElement.dataset.theme = params.get('theme') ?? 'light';
function Harness() {
  const [receipt, setReceipt] = useState('');
  const [writes, setWrites] = useState(0);
  const recovery = saveRecovery(state);
  return <main><output data-testid="writes">{writes}</output><output data-testid="receipt">{receipt}</output>
    {params.has('close') ? <UnsavedDialog documents={docs} busy={false} error={state.error!}
      progress={{ documentId: 'right', name: 'right.md', index: 2, total: 2, saved: 1, status: 'stopped' }}
      recovery={recovery && { documentId: 'right', ...recovery }} verificationRequired={saveNeedsVerification(state)}
      onRecover={request => setReceipt(JSON.stringify(request))} onChoose={() => setWrites(value => value + 1)} t={text => text} />
      : docs.map(doc => <DocumentSaveStatus key={doc.id} doc={doc} state={state} native stored
        onSave={() => setWrites(value => value + 1)} onSaveAs={() => setWrites(value => value + 1)}
        onRecover={request => setReceipt(JSON.stringify(request))} t={text => text} />)}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
