import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnnotationPanel } from '../../components/annotation-panel';
import { AnnotationWorkspaceProvider } from '../../components/annotation-workspace';
import { LibraryNotes } from '../../components/library-notes';
import { SelectionAiAnnotationCollection } from '../../components/selection-ai-annotation-collection';
import { createTextAnchor, type Annotation } from '../../lib/annotations';
import type { ReaderDocument } from '../../lib/documents';
import type { AnnotationEvidence } from '../../lib/selection-ai-annotations';

const text = '原稿与旧摘录';
const docs: ReaderDocument[] = ['a', 'b'].map((id, i) => ({
  id, name: '同名.md', content: text, origin: '本地导入', addedAt: i + 1,
}));
const states: Record<string, AnnotationEvidence['availability']> = {
  first: 'current', second: 'stale', other: 'unknown', absent: 'missing',
};
const initial: Annotation[] = Object.keys(states).map((id, i) => ({
  id, documentId: ['a', 'a', 'b', 'lost'][i], kind: 'comment', color: 'yellow',
  note: '说明-' + id, anchor: createTextAnchor(text, 0, text.length), createdAt: i + 1,
  replies: [{ id: 'reply-' + id, text: '回复-' + id, createdAt: i + 10 }],
}));

function describe(item: Annotation): AnnotationEvidence {
  const availability = states[item.id], title = '同名.md';
  if (availability === 'unknown' || availability === 'missing') {
    return { availability, title, material: null, location: null };
  }
  return {
    availability, title, currentRevision: 'revision-2',
    location: { unitId: 'rendered-body' },
    material: {
      title, documentId: item.documentId, representation: 'manuscript',
      revision: availability === 'current' ? 'revision-2' : 'revision-1',
      coverage: { method: 'read', totalUnits: 1, examinedUnitIds: ['rendered-body'], omitted: [] },
    },
  };
}

function Fixture({ collection }: { collection: boolean }) {
  const [documents, setDocuments] = useState(docs);
  const [items, setItems] = useState(initial);
  const [visited, setVisited] = useState('');
  const ids = documents.map(doc => doc.id);
  return <AnnotationWorkspaceProvider annotations={items} documentIds={ids}
    collectionDocuments={documents.map(doc => ({ documentId: doc.id, title: doc.name, revision: null }))}
    annotationEvidence={describe}
    onLocateAnnotation={(doc, id) => { setVisited(doc + '/' + id); return states[id] === 'current'; }}>
    <button id="reorder" onClick={() => setItems(current => [...current].reverse())}>重排</button>
    <button id="rename" onClick={() => setDocuments(current => current.map(doc =>
      doc.id === 'b' ? { ...doc, displayName: '乙稿' } : doc))}>更名</button>
    <button id="remove" onClick={() => {
      setDocuments(current => current.filter(doc => doc.id !== 'b'));
      setItems(current => current.filter(item => item.documentId !== 'b'));
    }}>移除</button>
    <output id="visited">{visited}</output>
    <output id="records">{JSON.stringify({ items, documents })}</output>
    <LibraryNotes isVisible current="a" docs={documents} marks={[]} annotations={items}
      t={key => key} onOpen={() => {}} onReturn={() => {}} onChange={() => {}} onCollapse={() => {}} />
    {collection ? <SelectionAiAnnotationCollection documentId="a" t={key => key} /> :
    <AnnotationPanel documentId="a" items={items} unresolved={new Set()} t={key => key}
      onChange={(id, changes) => setItems(current => current.flatMap(item =>
        item.id !== id || item.documentId !== 'a' ? [item] : changes ? [{ ...item, ...changes }] : []))} />}
  </AnnotationWorkspaceProvider>;
}

export function mountAnnotationStateAudit(collection: boolean) {
  createRoot(document.getElementById('root')!).render(<Fixture collection={collection} />);
}
