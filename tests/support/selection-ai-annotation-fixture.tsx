import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnnotationPanel } from '../../components/annotation-panel';
import { AnnotationWorkspaceProvider } from '../../components/annotation-workspace';
import { FloatingPanel } from '../../components/floating-panel';
import type { Annotation } from '../../lib/annotations';
import '../../app/globals.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';

const anchor = { quote: '重复原句', prefix: '', suffix: '', start: 0, fingerprint: '5:original', occurrences: 1 };
const initial: Annotation[] = [
  { id: 'same-id', documentId: 'a', anchor, note: '已提交说明A', kind: 'comment', color: 'yellow', createdAt: 1, replies: [{ id: 'reply-a', text: '已提交回复 A-001', createdAt: 2 }] },
  { id: 'same-id', documentId: 'b', anchor, note: 'AI前缀不证明来源', kind: 'comment', color: 'yellow', createdAt: 3, resolved: true },
  { id: 'other', documentId: 'c', anchor: { ...anchor, quote: '其他资料原句' }, note: '未选资料不得混入', kind: 'comment', color: 'yellow', createdAt: 4 },
  { id: 'lost', documentId: 'missing', anchor: { ...anchor, quote: '失联原句' }, note: '保留失联记录', kind: 'comment', color: 'yellow', createdAt: 5 },
];
declare global { interface Window { annotationCollectionFixture: { copied: string[]; saved: string[]; failSave: boolean } } }
const fixture = { copied: [] as string[], saved: [] as string[], failSave: false };
window.annotationCollectionFixture = fixture;
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { fixture.copied.push(value); } } });
function Fixture() {
  const [annotations, setAnnotations] = useState(initial), [open, setOpen] = useState(false);
  return <main className="reader-shell" style={{ height: '100vh', background: 'var(--background)', color: 'var(--foreground)' }}>
    <button id="annotation-trigger" onClick={() => setOpen(true)}>打开本篇批注</button>
    <button onClick={() => setAnnotations(previous => previous.map(item => item.documentId === 'a' ? { ...item, note: '其他操作已更新提交说明' } : item))}>模拟已提交批注变化</button>
    <AnnotationWorkspaceProvider annotations={annotations} documentIds={['a', 'b', 'c']}
      collectionDocuments={[{ documentId: 'a', title: '资料甲', revision: 'current:9' }, { documentId: 'b', title: '资料乙', revision: 'current:2' }, { documentId: 'c', title: '资料丙', revision: null }]}
      onSaveAnnotationNote={async input => { if (fixture.failSave) return false; fixture.saved.push(input.markdown); return true; }}>
      <FloatingPanel open={open} onClose={() => setOpen(false)} title="本篇批注" anchorId="annotation-trigger" width={480} maxHeight={650} modalBelow={600} className="annotation-collection-fixture">
        <AnnotationPanel documentId="a" items={annotations.filter(item => item.documentId === 'a')} unresolved={new Set()} onJump={() => {}} t={text => text}
          onChange={(id, changes) => setAnnotations(previous => previous.flatMap(item => item.documentId !== 'a' || item.id !== id ? [item] : changes ? [{ ...item, ...changes }] : []))} />
      </FloatingPanel>
    </AnnotationWorkspaceProvider>
  </main>;
}
document.documentElement.className = 'theme-light';
const root = document.createElement('div'); document.body.appendChild(root); createRoot(root).render(<Fixture />);
