import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useBodyActivation, type BodyActivationRequest } from '../../hooks/use-body-activation';
import { useEditorModeController } from '../../hooks/use-editor-mode-controller';
import { loadVisualEditor, VisualEditor } from '../../components/prepared-editors';
import { activeEditorKind, editorValue, hasBodyInput, settleActiveEditorInput } from '../../lib/editor-session';
import type { Annotation } from '../../lib/annotations';

const original = '# IME table\n\n| Name | Value |\n| --- | --- |\n| Alpha | Beta |\n';
const id = 'cold-handoff', t = (key: string) => key;
export type ColdHandoffFixture = { release(accepted?: boolean): void; read(): { acquiring: boolean; pending: boolean; value: string; snapshot: string | undefined; error: string; events: { type: string; owner: string; isComposing?: boolean; at: number }[] }; settle(): Promise<string | undefined> };
function acquisition() { let release!: (accepted: boolean) => void; const promise = new Promise<boolean>(resolve => { release = resolve; }); return { release, promise, acquiring: false }; }
declare global { interface Window { coldHandoff: ColdHandoffFixture } }
function Harness() {
  const [mode, setMode] = useState<'read' | 'visual' | 'source'>('read'), [value, setValue] = useState(original), [error, setError] = useState('');
  const [request, setRequest] = useState<BodyActivationRequest | null>(null), [annotations, setAnnotations] = useState<Annotation[]>([]);
  const gate = useRef<ReturnType<typeof acquisition> | null>(null);
  const events = useRef<{ type: string; owner: string; isComposing?: boolean; at: number }[]>([]);
  const controller = useEditorModeController({ scope: id, documentId: id, documentIds: [id], value, mode, t, onError: setError, onValue: (_, next) => setValue(next),
    // The real comparison-pane adapter may await the previous editor's exit
    // here. Hold exactly that public boundary, without replacing either hook.
    acquire: () => { gate.current!.acquiring = true; return gate.current!.promise; },
    beforeEnter: (_, entry) => setRequest(entry?.activation ?? null), onEnter: setMode,
    onSwitch: setMode, onRollback: setMode, onExit: () => setMode('read'),
  });
  const { isPending: _, ...activation } = useBodyActivation({ contextKey: id, enabled: mode === 'read', prepare: loadVisualEditor,
    activate: entry => controller.enter('visual', { activation: entry }).then(() => {}), onError: () => setError('activation-failed'),
  });
  useLayoutEffect(() => {
    if (!gate.current) gate.current = acquisition();
    window.coldHandoff = {
    release: (accepted = true) => { events.current.push({ type: accepted ? 'release-acquire' : 'reject-acquire', owner: 'host', at: performance.now() }); gate.current!.release(accepted); if (!accepted) gate.current = acquisition(); }, read: () => ({ acquiring: gate.current!.acquiring, pending: hasBodyInput(), value, snapshot: activeEditorKind(id) ? editorValue(id) : undefined, error, events: [...events.current] }),
    settle: async () => (await settleActiveEditorInput())?.snapshot.value,
  }; });
  useLayoutEffect(() => {
    const types = ['compositionstart', 'compositionend', 'input', 'focusin', 'focusout'];
    const record = (event: Event) => { const target = event.target as Element | null; events.current.push({ type: event.type, owner: target?.closest('.body-input-buffer') ? 'buffer' : target?.closest('.ProseMirror') ? 'visual' : 'other', isComposing: (event as InputEvent).isComposing, at: performance.now() }); };
    types.forEach(type => document.addEventListener(type, record, true));
    return () => types.forEach(type => document.removeEventListener(type, record, true));
  }, []);
  return <main style={{ width: 760, padding: 24 }}>
    {mode === 'read' ? <article className="markdown-body" {...activation}><h1>IME table</h1><table><tbody><tr><td><p>Alpha</p></td><td>Beta</td></tr></tbody></table></article> :
      <VisualEditor documentId={id} value={value} savedValue={original} active dark={false} style={{}} t={t} onChange={setValue}
        annotations={annotations} setAnnotations={setAnnotations} colors={[]} highlightColor="yellow" onHighlightColor={() => {}} onComment={() => {}}
        selectionRequest={request ? { ...request, documentId: id } : null} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
