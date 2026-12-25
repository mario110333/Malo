import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Annotation } from '@/lib/annotations';
import { AnnotationWorkspace } from '@/lib/annotation-workspace';
import type { AnnotationEvidence, AnnotationQuery } from '@/lib/selection-ai-annotations';

export type AnnotationCollectionDocument = { documentId: string; title: string; revision: string | null; readonly sourceHint?: string; readonly checkedRevision?: string | null };
export type AnnotationCollectionBindings = {
  collectionDocuments?: readonly AnnotationCollectionDocument[];
  annotationEvidence?: (annotation: Annotation) => AnnotationEvidence;
  onSaveAnnotationNote?: (input: { markdown: string; scope: AnnotationQuery['scope'];
    sources: readonly { annotation: Annotation; evidence: AnnotationEvidence }[] }) => Promise<boolean>;
  onAskAnnotationQuotes?: (items:readonly Annotation[])=>Promise<boolean>;
  onExportAnnotationNote?: (id:string,markdown:string,selection:readonly {key:string;fingerprint:string}[])=>boolean;
  onLocateAnnotation?: (documentId: string, annotationId: string) => boolean | Promise<boolean>;
};
const CollectionContext = createContext<(AnnotationCollectionBindings & {
  annotations: readonly Annotation[]; documentIds: readonly string[];
}) | null>(null);
export function useAnnotationCollection() { return useContext(CollectionContext); }

const Context = createContext<AnnotationWorkspace | null>(null);
// Capture the current setting at submission, never when rendering an older note.
const AuthorContext = createContext<string | undefined>(undefined);
export function useAnnotationAuthor() { return useContext(AuthorContext); }
export function AnnotationWorkspaceProvider({ drafts, children, author, annotations, documentIds, collectionDocuments, annotationEvidence,
  onSaveAnnotationNote, onExportAnnotationNote, onAskAnnotationQuotes, onLocateAnnotation }: AnnotationCollectionBindings & { drafts?:AnnotationWorkspace; author?:string; children: ReactNode; annotations: Annotation[]; documentIds: readonly string[] }) {
  const [store] = useState(() => drafts ?? new AnnotationWorkspace());
  // Typing in the document changes its object, not annotation ownership.
  const membership = JSON.stringify(documentIds);
  useEffect(() => { store.prune(JSON.parse(membership) as string[], annotations); }, [store, membership, annotations]);
  const collection = useMemo(() => ({ annotations, documentIds, collectionDocuments, annotationEvidence, onSaveAnnotationNote, onExportAnnotationNote, onAskAnnotationQuotes, onLocateAnnotation }),
    [annotations, documentIds, collectionDocuments, annotationEvidence, onSaveAnnotationNote, onExportAnnotationNote, onAskAnnotationQuotes, onLocateAnnotation]);
  return <Context value={store}><CollectionContext value={collection}>
    <AuthorContext value={author?.trim() || undefined}>{children}</AuthorContext>
  </CollectionContext></Context>;
}
export function useAnnotationWorkspace() {
  const store = useContext(Context);
  if (!store) throw new Error('annotation-workspace-provider-required');
  return store;
}
export function useAnnotationDraft(documentId: string, annotationId: string) {
  const store = useAnnotationWorkspace(), token = store.draftKey(documentId, annotationId);
  const draft = useSyncExternalStore(listener => store.subscribe(token, listener), () => store.draft(documentId, annotationId), () => store.draft(documentId, annotationId));
  return [draft, (patch: Parameters<AnnotationWorkspace['write']>[2]) => store.write(documentId, annotationId, patch)] as const;
}
export function useAnnotationView(documentId: string) {
  const store = useAnnotationWorkspace(), token = store.viewKey(documentId);
  const view = useSyncExternalStore(listener => store.subscribe(token, listener), () => store.view(documentId), () => store.view(documentId));
  return [view, (patch: Parameters<AnnotationWorkspace['changeView']>[1]) => store.changeView(documentId, patch)] as const;
}
