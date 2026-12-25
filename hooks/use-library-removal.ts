import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { ReaderDocument as Doc } from '@/lib/documents';
import {
  applyLibraryRemoval,
  pathKey,
  type LibraryRemovalPlan,
  type LibraryWorkspace,
} from '@/lib/library-workspace';
import type {
  ReaderSnapshot,
  ReaderStorage,
  Mark,
  Position,
} from '@/lib/reader-storage';
import type { Annotation } from '@/lib/annotations';
import type { ComparisonState } from '@/lib/comparison';
import { pruneSession, serializeTabs, workspaceId } from '@/lib/workspace-session';
import type { useWorkspaceSession } from './use-workspace-session';
import { storageFailureMessage } from '@/lib/storage-errors';
import { documentHasDraft } from '@/lib/library-structured';
import { sameAssociation, archivedDocumentAssociation } from '@/lib/document-association';
import { referencedDraftResources } from '@/lib/structured-draft-store';
import { protectLibraryUndo, type LibraryRemovalUndo } from '@/lib/library-removal-undo';
import { collectOutputSourceManifest } from '@/lib/output-source-manifest';
import type { SourceRetainers } from '@/lib/source-retainers';
import { NativeSourceError } from '@/lib/native-sources';

type StateSetter<T> = Dispatch<SetStateAction<T>>;
type Options = {
  workspace: LibraryWorkspace;
  activeId: string;
  comparisonState: ComparisonState;
  compareOpen: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  tab: 'toc' | 'annotations' | 'bookmarks';
  ready: boolean;
  closeOpen: boolean;
  fileSaving: boolean;
  latestLibrary: RefObject<ReaderSnapshot | null>;
  storage: ReaderStorage;
  sourceRetainers: SourceRetainers;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  prepareRemoval: (ids: readonly string[]) => Promise<void>;
  syncSources: () => Promise<void>;
  canMutate: () => boolean;
  exitEditing: () => Promise<boolean>;
  t: (key: string) => string;
  toast: (message: string) => void;
  saveDocument: (
    saveAs?: boolean,
    target?: Doc,
    onSaved?: (document: Doc) => void,
  ) => Promise<boolean>;
  setFileError: (message: string) => void;
  replacements: { clear: () => void };
  setDocs: StateSetter<Doc[]>;
  setWorkspace: StateSetter<LibraryWorkspace>;
  tabs: ReturnType<typeof useWorkspaceSession>;
  setMarks: StateSetter<Mark[]>;
  setAnnotations: StateSetter<Annotation[]>;
  setPositions: StateSetter<Record<string, Position>>;
  setEditorMode: StateSetter<'read' | 'source' | 'visual'>;
};

/** Persist before UI removal; undo merges only this transaction's fields into newer state. */
export function useLibraryRemoval({
  workspace,
  activeId,
  comparisonState,
  compareOpen,
  leftOpen,
  rightOpen,
  tab,
  ready,
  closeOpen,
  fileSaving,
  latestLibrary,
  storage,
  sourceRetainers,
  exclusive,
  prepareRemoval,
  syncSources,
  canMutate,
  exitEditing,
  t,
  toast,
  saveDocument,
  setFileError,
  replacements,
  setDocs,
  setWorkspace,
  tabs,
  setMarks,
  setAnnotations,
  setPositions,
  setEditorMode,
}: Options) {
  const removeLibraryDocuments = async (
    plan: LibraryRemovalPlan,
    save: boolean,
  ): Promise<LibraryRemovalUndo | null> => {
    if (fileSaving || closeOpen || !ready) return null;
    if (!(await exitEditing())) return null;
    setFileError('');
    try { return await exclusive(async () => {
    if (!canMutate()) return null;
    if (save)
      for (const doc of (latestLibrary.current?.imported ?? []).filter((d) => plan.documentIds.includes(d.id))) {
        if (
          documentHasDraft(doc) &&
          !(await saveDocument(false, doc))
        )
          return null;
      }
    if (!canMutate()) return null;
    await prepareRemoval(plan.documentIds);
    const source = latestLibrary.current;
    if (!source) return null;
    if (save && source.imported.some(doc => plan.documentIds.includes(doc.id) && documentHasDraft(doc))) {
      setFileError(t('保存后仍有新修改，稿件已保留。请再次保存后再移除。')); return null;
    }
    const beforeDocs = source.imported;
    const before = {
      ...source,
      imported: beforeDocs,
      comparison: comparisonState,
      panels: { ...source.panels, left: leftOpen, right: rightOpen, context: tab },
    };
    const change = applyLibraryRemoval(
      beforeDocs,
      source.workspace ?? workspace,
      plan,
    );
    const afterById = new Map(change.documents.map((doc) => [doc.id, doc]));
    const affectedIds = new Set(
      beforeDocs
        .filter((doc) => {
          const after = afterById.get(doc.id);
          return (
            !after ||
            after.folderId !== doc.folderId ||
            after.libraryHidden !== doc.libraryHidden ||
            after.draft !== doc.draft
          );
        })
        .map((doc) => doc.id),
    );
    const remaining = new Set(change.documents.map((doc) => doc.id));
    const comparisonRemoved =
      !remaining.has(comparisonState.left) ||
      !remaining.has(comparisonState.right);
    const survivingSide = compareOpen
      ? [comparisonState.left, comparisonState.right].find(
          (id) => remaining.has(id) && !change.removedIds.has(id),
        )
      : undefined;
    const nextActive =
      comparisonRemoved && survivingSide
        ? survivingSide
        : remaining.has(activeId)
          ? activeId
          : (change.documents.find((doc) => !doc.libraryHidden)?.id ??
            change.documents[0]?.id ??
            '');
    // The fallback keeps a surviving tab readable. It was never the other
    // member of the previous pair and must not be offered as one on resume.
    const nextComparison = comparisonRemoved
      ? { ...comparisonState, left: '', right: '', paired: undefined }
      : comparisonState;
    const beforeTabs = tabs.read();
    const nextTabs = pruneSession({ ...beforeTabs, comparison: nextComparison }, remaining, nextActive);
    const next = {
      ...before,
      workspace: change.workspace,
      imported: change.documents.filter((doc) => doc.origin === '本地导入'),
      activeId: workspaceId(nextTabs.views),
      tabSession: serializeTabs(nextTabs.views,nextTabs.waiting),
      marks: (before.marks ?? []).filter(
        (mark) => !change.removedIds.has(mark.documentId),
      ),
      unsubmittedAnnotations:before.unsubmittedAnnotations?.filter(draft=>!change.removedIds.has(draft.documentId)),
      annotations: (before.annotations ?? []).filter(
        (annotation) => !change.removedIds.has(annotation.documentId),
      ),
      positions: Object.fromEntries(
        Object.entries(before.positions ?? {}).filter(
          ([id]) => !change.removedIds.has(id),
        ),
      ),
      comparison: nextTabs.comparison,
    };
    const affected = beforeDocs.filter(doc => affectedIds.has(doc.id));
    const projection = collectOutputSourceManifest(affected.map(archivedDocumentAssociation));
    const scope = crypto.randomUUID();
    const releaseResources = storage.protectResources(
      referencedDraftResources(
        beforeDocs
          .filter((doc) => affectedIds.has(doc.id))
          .flatMap((doc) => (doc.structured ? [doc.structured] : [])),
      ),
    );
    let lease;
    try {
      lease = sourceRetainers.capture('undo', { ...projection,
        owners: projection.owners.map((owner, index) => ({ ...owner, ownerId: `undo:${scope}:${index}` })) });
    } catch (error) { releaseResources(); throw error; }
    const protection = protectLibraryUndo(lease, releaseResources);
    try {
      // The independent undo root must be confirmed while original owners
      // still exist; an aborted storage removal cannot create a coverage gap.
      await syncSources();
      await storage.save(next);
    } catch (error) {
      protection.dispose();
      setFileError(t(error instanceof NativeSourceError ? '来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。' : storageFailureMessage(error)));
      return null;
    }
    latestLibrary.current = { ...next, imported: change.documents };
    setDocs(change.documents);
    setWorkspace(change.workspace);
    setMarks(next.marks);
    setAnnotations(next.annotations);
    setPositions(next.positions);
    tabs.publish(nextTabs);
    if (comparisonRemoved && compareOpen) {
      replacements.clear();
      setEditorMode('read');
      toast(t('对照文档已移除，保留另一篇文档'));
    } else if (!remaining.has(activeId)) setEditorMode('read');
    // Removal is already durable: a failed post-sync must still deliver undo.
    try { await syncSources(); }
    catch { setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。')); }
    let restorePhase: 'pending' | 'persisted' | 'done' = 'pending';
    return Object.assign(
      async () => exclusive(async () => {
        if (restorePhase === 'done') return true;
        if (!protection.canContinue() || !canMutate()) return false;
        if (restorePhase === 'persisted') {
          try { await syncSources(); }
          catch { setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。')); return false; }
          restorePhase = 'done'; protection.dispose(); return true;
        }
        const present = latestLibrary.current;
        if (!present) return false;
        const originals = new Map(beforeDocs.map((doc) => [doc.id, doc]));
        // Hidden rows can acquire a new association while this closure lives.
        if (present.imported.some(doc => {
          const original = originals.get(doc.id), after = afterById.get(doc.id);
          return original && after && affectedIds.has(doc.id) && original.draft !== after.draft &&
            doc.draft === after.draft && doc.content === after.content && !sameAssociation(doc, after);
        })) return false;
        const mergedDocs = present.imported.map((doc) => {
          const original = originals.get(doc.id);
          const after = afterById.get(doc.id);
          if (!original || !after || !affectedIds.has(doc.id)) return doc;
          return {
            ...doc,
            folderId:
              doc.folderId === after.folderId
                ? original.folderId
                : doc.folderId,
            libraryHidden:
              doc.libraryHidden === after.libraryHidden
                ? original.libraryHidden
                : doc.libraryHidden,
            draft:
              doc.draft === after.draft && doc.content === after.content
                ? original.draft
                : doc.draft,
            association:
              doc.draft === after.draft && doc.content === after.content && sameAssociation(doc, after)
                ? doc.association && { ...doc.association, draftSource: original.association?.draftSource }
                : doc.association,
          };
        });
        // Reopening a removed file can give the same Windows path a new
        // document ID. Restoring either its old row or notes would mix owners.
        const restoring = beforeDocs.filter(doc => change.removedIds.has(doc.id));
        const restoredPaths = new Set(restoring.flatMap(doc => doc.filePath ? [pathKey(doc.filePath)] : []));
        if (present.imported.some(doc => change.removedIds.has(doc.id) || (doc.filePath && restoredPaths.has(pathKey(doc.filePath))))) {
          setFileError(t('原文件已由其他文档使用，无法撤销此次移除。'));
          return false;
        }
        mergedDocs.push(...restoring);
        const undoWorkspace: LibraryWorkspace = {
          ...(present.workspace ?? change.workspace),
          folders: [
            ...(present.workspace?.folders ?? change.workspace.folders),
            ...before.workspace!.folders.filter(
              (folder) =>
                !(present.workspace?.folders ?? change.workspace.folders).some(
                  (item) => item.id === folder.id,
                ),
            ),
          ],
          roots: [
            ...(present.workspace?.roots ?? change.workspace.roots),
            ...before.workspace!.roots.filter(
              (root) =>
                !(present.workspace?.roots ?? change.workspace.roots).some(
                  (item) => item.id === root.id,
                ),
            ),
          ],
          excludedPaths: (present.workspace?.excludedPaths ?? []).filter(
            (path) =>
              !plan.excludedPaths.some(
                (added) =>
                  pathKey(path) === pathKey(added) &&
                  !(before.workspace?.excludedPaths ?? []).some(
                    (old) => pathKey(old) === pathKey(path),
                  ),
              ),
          ),
          expanded: [
            ...new Set([
              ...(present.workspace?.expanded ?? []),
              ...before.workspace!.expanded,
            ]),
          ],
        };
        const undoMarks = [
          ...(present.marks ?? []),
          ...(before.marks ?? []).filter(
            (mark) =>
              change.removedIds.has(mark.documentId) &&
              !(present.marks ?? []).some((item) => item.id === mark.id),
          ),
        ];
        const undoAnnotations = [
          ...(present.annotations ?? []),
          ...(before.annotations ?? []).filter(
            (annotation) =>
              change.removedIds.has(annotation.documentId) &&
              !(present.annotations ?? []).some(
                (item) => item.id === annotation.id,
              ),
          ),
        ];
        const undoPositions = { ...present.positions };
        for (const id of change.removedIds)
          if (before.positions?.[id] && !undoPositions[id])
            undoPositions[id] = before.positions[id];
        const undoSnapshot = {
          ...present,
          imported: mergedDocs.filter((doc) => doc.origin === '本地导入'),
          workspace: undoWorkspace,
          marks: undoMarks,
          annotations: undoAnnotations,
          positions: undoPositions,
          activeId: present.activeId || before.activeId,
          tabSession: present.activeId ? present.tabSession : before.tabSession,
        };
        try {
          await storage.save(undoSnapshot);
        } catch (error) {
          setFileError(t(storageFailureMessage(error)));
          return false;
        }
        restorePhase = 'persisted';
        latestLibrary.current = { ...undoSnapshot, imported: mergedDocs };
        setDocs(mergedDocs);
        setWorkspace(undoWorkspace);
        setMarks(undoMarks);
        setAnnotations(undoAnnotations);
        setPositions(undoPositions);
        if (!present.activeId && before.activeId) tabs.publish(beforeTabs);
        try { await syncSources(); }
        catch { setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。')); return false; }
        restorePhase = 'done'; protection.dispose();
        return true;
      }),
      { dispose: protection.dispose, beginRun: protection.beginRun },
    );
    }); } catch (error) {
      setFileError(t(error instanceof NativeSourceError || error instanceof Error && /^(source-|output-source-manifest-)/.test(error.message)
        ? '来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。' : storageFailureMessage(error)));
      return null;
    }
  };

  return removeLibraryDocuments;
}
