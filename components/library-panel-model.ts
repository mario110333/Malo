import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';
import { documentHasDraft } from '@/lib/library-structured';
import { documentPathKey, type ReaderDocument } from '@/lib/documents';
import { documentMatchesQuery, type DocumentOpenContext } from '@/lib/document-source';
import type { Position } from '@/lib/reader-storage';
import {
  descendantIds,
  documentLabel,
  inLibrarySearch,
  isExcludedPath,
  pathKey,
  withinRoot,
  type LibraryRemovalPlan,
  type LibraryWorkspace,
} from '@/lib/library-workspace';
import type { FileBridge } from '@/lib/native-files';
import type { LibraryRemovalUndo } from '@/lib/library-removal-undo';
import type { useLocalFolders } from '@/hooks/use-local-folders';
import type { DocumentDragItem } from '@/lib/document-drag';

export type LibraryRow = {
  key: string;
  name: string;
  depth: number;
  kind: 'doc' | 'folder' | 'root' | 'directory';
  id: string;
  path?: string;
  local?: boolean;
  error?: string;
  parent?: string;
};
export type LibraryPanelProps = {
  collapse?: ReactNode;
  pendingNotes?:(ids:readonly string[])=>number;
  onChooseMaterials?: () => void;
  docs: ReaderDocument[];
  workspace: LibraryWorkspace;
  currentId?: string;
  clearSelectionRef: RefObject<(() => void) | null>;
  positions: Record<string, Position>;
  setDocs: Dispatch<SetStateAction<ReaderDocument[]>>;
  setWorkspace: Dispatch<SetStateAction<LibraryWorkspace>>;
  onOpen: (id: string) => void;
  onOpenDocuments: (ids: string[], side?: 'left' | 'right') => void;
  onCompare: (id: string) => void;
  onOpenTarget: (id: string, side: 'left' | 'right' | 'single') => void;
  openTarget?: 'left' | 'right';
  openContext?: DocumentOpenContext;
  onNew: (parent: string) => void;
  onImport: (parent: string) => void;
  onRemove: (
    plan: LibraryRemovalPlan,
    save: boolean,
  ) => Promise<LibraryRemovalUndo | null>;
  onCleanupResources?: () => void;
  onBackup: () => void;
  onRestore: () => void;
  open: boolean;
  onFiles: (files: File[], parent: string) => void;
  onDropEnd: () => void;
  onOrganize: (items: DocumentDragItem[], folder: string) => Promise<boolean>;
  organizationNotice?: { run: () => Promise<boolean>; message: string };
  onRelink: (id: string) => void;
  bridge?: FileBridge;
  busy: boolean;
  error: string;
  local: ReturnType<typeof useLocalFolders>;
  t: (key: string, params?: Record<string, string | number>) => string;
};
export type Row = LibraryRow;
export type Props = LibraryPanelProps;
export type LibraryRename = { row: Row; value: string };
export type LibraryModal =
  | 'folder'
  | 'move'
  | 'properties'
  | 'remove'
  | 'restore'
  | 'backup'
  | 'details'
  | 'folder-error'
  | null;
export type LibraryRemoveMode = 'selected' | 'library' | 'folder';
export type LibraryMenu = {
  x: number;
  y: number;
  rows: Row[];
  mode?: 'new' | 'more';
};
export { DOCUMENT_DRAG_MIME as LIBRARY_DRAG_MIME } from '@/lib/document-drag';
export const libraryDestination = (row?: Row) =>
  row?.kind === 'folder' ? row.id : (row?.parent ?? '');

// Newly imported documents can have lastOpened === addedAt before anyone
// has read them. A later visit, a real reading position, or a visible pane
// is evidence of opening. Keep independent snapshots distinct by ID.
function recentDocuments(
  docs: ReaderDocument[],
  positions: Props['positions'],
  currentId?: string,
  context?: DocumentOpenContext,
) {
  const recent = new Map<string, { doc: ReaderDocument; time: number; visible: boolean }>();
  for (const doc of docs) {
    if (doc.sourceKind === 'untitled' && !doc.filePath && !(doc.draft ?? doc.content)) continue;
    const visible = doc.id === currentId || doc.id === context?.left || doc.id === context?.right;
    const opened = doc.lastOpened ?? 0;
    const recorded = positions[doc.id]?.updatedAt ?? 0;
    if (!visible && !recorded && opened <= doc.addedAt) continue;
    const key = documentPathKey(doc) ?? 'id:' + doc.id;
    const time = opened > doc.addedAt ? opened : recorded || doc.addedAt;
    const existing = recent.get(key);
    if (!existing || (visible && !existing.visible) || (visible === existing.visible && time > existing.time))
      recent.set(key, { doc, time, visible });
  }
  return Array.from(recent.values()).sort((a, b) => b.time - a.time).map(item => item.doc);
}

// Tree construction only reads library metadata; lazy document bodies remain unloaded.
export function buildLibraryRows({
  docs,
  workspace: w,
  query,
  view,
  positions,
  currentId,
  openContext,
  t,
}: Pick<Props, 'docs' | 'workspace' | 'positions' | 'currentId' | 'openContext' | 't'> & {
  query: string;
  view: string;
}) {
  const expanded = new Set(w.expanded);
  const sort = (items: ReaderDocument[]) =>
    [...items].sort((a, b) =>
      w.sort === 'name'
        ? documentLabel(a).localeCompare(documentLabel(b))
        : w.sort === 'recent'
          ? (b.lastOpened ?? positions[b.id]?.updatedAt ?? 0) -
            (a.lastOpened ?? positions[a.id]?.updatedAt ?? 0)
          : a.addedAt - b.addedAt,
    );
  const activeDocs=docs.filter(doc=>inLibrarySearch(doc,w));
  const rows = (() => {
    const result: Row[] = [];
    const docRow = (
      d: ReaderDocument,
      depth: number,
      local = false,
      suffix = '',
    ): Row => ({
      key: `d:${d.id}${suffix}`,
      id: d.id,
      name: documentLabel(d),
      kind: 'doc',
      depth,
      path: d.filePath,
      local,
      parent: d.folderId,
    });
    if (view === 'recent' && !query) {
      return recentDocuments(activeDocs, positions, currentId, openContext).map(doc => docRow(doc, 0, !!doc.libraryHidden));
    }
    if (query || view !== 'tree') {
      result.push(
        ...sort(
          activeDocs.filter(
            (d) =>
              (!query ||
                documentMatchesQuery(d, query)) &&
              (view !== 'favorite' || d.favorite) && (view !== 'unsaved' || documentHasDraft(d)),
          ),
        ).map((d) => docRow(d, 0, !!d.libraryHidden)),
      );
      return result;
    }
    const visit = (parent: string, depth: number) => {
      const children = w.folders.filter(f => f.parent === parent);
      // User-created folders are appended in import order. Sorting a detached
      // list keeps the persisted order available when switching back.
      if (w.sort !== 'import') children.sort((a,b) => a.name.localeCompare(b.name));
      for (const f of children) {
        result.push({
          key: f.id,
          id: f.id,
          name: f.name,
          depth,
          kind: 'folder',
          parent,
        });
        if (expanded.has(f.id)) visit(f.id, depth + 1);
      }
      result.push(
        ...sort(
          docs.filter((d) => !d.libraryHidden && (d.folderId ?? '') === parent),
        ).map((d) => docRow(d, depth)),
      );
    };
    // A root row is useful only when the user has more than one tree.
    if (!w.roots.length && expanded.has('library')) {
      visit('', 0);
      return result;
    }
    result.push({
      key: 'library',
      id: '',
      name: t('我的资料库'),
      depth: 0,
      kind: 'folder',
    });
    if (expanded.has('library')) visit('', 1);
    if (!w.roots.length) return result;
    result.push({
      key: 'local',
      id: 'local',
      name: t('本地文件夹'),
      depth: 0,
      kind: 'directory',
      local: true,
    });
    if (!expanded.has('local')) return result;
    for (const root of w.roots) {
      result.push({
        key: root.id,
        id: root.id,
        name:
          root.path
            .replace(/[\\/]$/, '')
            .split(/[\\/]/)
            .pop() || root.path,
        depth: 0,
        kind: 'root',
        path: root.path,
        local: true,
        error: root.error,
      });
      if (!expanded.has(root.id)) continue;
      const rootDocs = docs.filter(
        (d) =>
          d.filePath &&
          withinRoot(d.filePath, root.path) &&
          !isExcludedPath(d.filePath, w.excludedPaths),
      );
      const visitLocal = (path: string, depth: number) => {
        const directories = new Map<string, string>();
        const files: ReaderDocument[] = [];
        for (const d of rootDocs) {
          if (!withinRoot(d.filePath!, path)) continue;
          const relative = d
            .filePath!.replace(/\\/g, '/')
            .slice(path.replace(/[\\/]$/, '').length + 1);
          if (relative.includes('/')) {
            const segment = relative.split('/')[0];
            directories.set(
              segment.toLowerCase(),
              path.replace(/[\\/]$/, '') + '/' + segment,
            );
          } else files.push(d);
        }
        for (const child of [...directories.values()].sort((a, b) =>
          a.localeCompare(b),
        )) {
          const key = `n:${root.id}:${pathKey(child)}`;
          result.push({
            key,
            id: root.id,
            name: child.split('/').pop()!,
            depth,
            kind: 'directory',
            path: child,
            local: true,
          });
          if (expanded.has(key)) visitLocal(child, depth + 1);
        }
        result.push(
          ...sort(files).map((d) => docRow(d, depth, true, `:${root.id}`)),
        );
      };
      visitLocal(root.path, 1);
    }
    return result;
  })();
  return { rows, activeDocs, expanded };
}

export function buildLibraryRemovalPlan({
  docs,
  workspace: w,
  targets,
  removeMode,
  includeContents,
}: Pick<Props, 'docs' | 'workspace'> & {
  targets: Row[];
  removeMode: LibraryRemoveMode;
  includeContents: boolean;
}): LibraryRemovalPlan {
  if (removeMode === 'library')
    return {
      documentIds: docs
        .filter((doc) => !doc.libraryHidden)
        .map((doc) => doc.id),
      folderIds: w.folders.map((folder) => folder.id),
      rootIds: [],
      excludedPaths: [],
    };
  const selectedFolders = targets.filter(
    (row) => row.kind === 'folder' && row.id,
  );
  const folderScope = new Set(
    selectedFolders.flatMap((row) => [...descendantIds(w.folders, row.id)]),
  );
  const folderIds =
    removeMode === 'folder'
      ? [...folderScope].filter(
          (id) => !selectedFolders.some((row) => row.id === id),
        )
      : [...folderScope];
  const localPaths = targets
    .filter(
      (row) =>
        row.local &&
        (row.kind === 'doc' || row.kind === 'directory') &&
        row.path,
    )
    .map((row) => row.path!);
  const rootIds = targets
    .filter((row) => row.kind === 'root')
    .map((row) => row.id);
  const rootPaths = w.roots
    .filter((root) => rootIds.includes(root.id))
    .map((root) => root.path);
  const documentIds = docs
    .filter(
      (doc) =>
        targets.some(
          (row) => row.kind === 'doc' && !row.local && row.id === doc.id,
        ) ||
        ((includeContents || removeMode === 'folder') &&
          !!doc.folderId &&
          folderScope.has(doc.folderId)) ||
        (doc.libraryHidden &&
          !!doc.filePath &&
          [...localPaths, ...rootPaths].some(
            (path) =>
              pathKey(doc.filePath!) === pathKey(path) ||
              withinRoot(doc.filePath!, path),
          )),
    )
    .map((doc) => doc.id);
  return { documentIds, folderIds, rootIds, excludedPaths: localPaths };
}

export const editable = (items: Row[]) =>
  items.length > 0 &&
  items.every(
    (r) => !r.local && (r.kind === 'doc' || (r.kind === 'folder' && r.id)),
  );
export const removable = (items: Row[]) =>
  items.length > 0 &&
  items.every(
    (r) =>
      (!r.local && (r.kind === 'doc' || (r.kind === 'folder' && r.id))) ||
      r.kind === 'root' ||
      (r.local && !!r.path && (r.kind === 'doc' || r.kind === 'directory')),
  );
