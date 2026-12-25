import { createRoot } from 'react-dom/client';
import { useLayoutEffect, useState } from 'react';
import { StructuredProofreadingWorkspace } from '../../components/structured-proofreading-workspace';
import { OriginalPageView } from '../../components/original-page-view';
import { createStructuredEditorSession } from '../../lib/structured-editor-session';
import { openStructuredDraftStore, hashBytes, type DraftSnapshot, type DraftResource } from '../../lib/structured-draft-store';
import { openOriginalSource, type OriginalSource } from '../../lib/original-source';
import type { SourceLocation } from '../../lib/document-intelligence';
import { completeStartup } from '../../lib/startup-feedback';
import { structuredSample } from './structured-draft-fixture';
import '../../app/globals.css';
import '../../app/tools.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/comparison-b4.css';
import '../../app/theme-colors.css';
import '../../app/unified-workflow.css';

const identity = (key: string) => key;
export async function mountStructuredProofreading(databaseName: string) {
  completeStartup(); // Standalone adapter probe; the main app is deliberately not loaded.
  const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 1000;
  const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0, 0, 800, 1000);
  context.fillStyle = '#222'; context.font = '24px Arial'; context.fillText('Lecture original — table and formula', 25, 55);
  context.strokeRect(25, 110, 700, 200); context.fillText('a / b + x²', 50, 200);
  const bytes = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
  const byteVersion = await hashBytes(bytes);
  const resources: DraftResource[] = ['original-image', 'owned-image'].map(id => ({ id, role: id === 'original-image' ? 'original' : 'owned', mediaType: 'image/png', byteVersion, bytes }));
  const store = await openStructuredDraftStore(databaseName);
  let record = await store.get('draft-1');
  if (!record) {
    const snapshot = structuredSample(byteVersion, bytes.size);
    const table = snapshot.content.blocks[1];
    if (table.kind !== 'table') throw new Error('fixture-table');
    table.columns = 4; table.cells.push({ id: 'empty-cell', row: 0, column: 3, rowSpan: 2, columnSpan: 1, blocks: [] });
    snapshot.content.blocks.push({ ...structuredClone(snapshot.content.blocks[0]), id: 'second-heading', kind: 'heading', level: 1, text: '第二章' },
      { ...structuredClone(snapshot.content.blocks[0]), id: 'body-2', kind: 'paragraph', text: '第二章独立正文' });
    const working = await store.putWorking('draft-1', 'material-1', 0, snapshot, resources, Date.now());
    record = await store.commit('draft-1', working.revision, Date.now());
  }
  const snapshot = record.working ?? record.saved!;
  const original = await openOriginalSource(bytes, { sourceId: 'source-1', name: 'lecture.png' });
  const session = createStructuredEditorSession(snapshot.content);
  const deliveries: DraftSnapshot[] = []; let failNextSave = false;
  let saveGate: Promise<void> | null = null, releaseSave: (() => void) | null = null;
  let setLock: (locked: boolean) => void = () => {};
  let pending = structuredClone(snapshot);
  const root = createRoot(document.getElementById('root')!);
  document.documentElement.className = 'theme-light'; document.body.style.margin = '0';
  function Harness() {
    const [locked, setLocked] = useState(false);
    useLayoutEffect(() => { setLock = setLocked; }, []);
    return <div className="reader-shell" style={{ height: '100vh' }}><StructuredProofreadingWorkspace name="讲义 · 结构稿适配探针" snapshot={snapshot} session={session} originals={[original]} resources={resources}
      locked={locked} initialDirty={!!record!.working} t={identity}
      onChange={next => { pending = next; }}
      onSave={async next => {
        const gate = saveGate; saveGate = null; if (gate) await gate;
        const expected = failNextSave ? record!.revision - 1 : record!.revision; failNextSave = false;
        record = await store.putWorking('draft-1', 'material-1', expected, next, [], Date.now());
        record = await store.commit('draft-1', record.revision, Date.now());
      }} onChapterDelivery={next => deliveries.push(next)} /></div>;
  }
  root.render(<Harness />);
  return {
    session, resources, original, snapshot,
    content: () => structuredClone(session.content), pending: () => structuredClone(pending), deliveries,
    setLocked: (locked: boolean) => setLock(locked), failNextSave: () => { failNextSave = true; },
    holdNextSave: () => { saveGate = new Promise<void>(resolve => { releaseSave = resolve; }); },
    releaseSave: () => { releaseSave?.(); releaseSave = null; },
    read: () => store.get('draft-1'), backup: () => store.exportBackup(),
    async retain() { record = await store.putWorking('draft-1', 'material-1', record!.revision, pending, [], Date.now()); return record; },
    async unmount() { root.unmount(); store.close(); await original.dispose(); },
  };
}

export function mountOriginalRace(first: OriginalSource, second: OriginalSource, location: SourceLocation) {
  completeStartup();
  const root = createRoot(document.getElementById('root')!);
  const render = (source: OriginalSource, selected?: SourceLocation) => root.render(<OriginalPageView source={source} pageIndex={0} location={selected} t={identity} />);
  render(first);
  return { switchToSecond: () => render(second, location), switchToFirst: () => render(first), unmount: () => root.unmount() };
}
