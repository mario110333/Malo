import type { ReaderDocument } from './documents';
import { withoutDocumentDraft } from './document-association';

export type LibraryFolder = { id: string; name: string; parent: string };
export type LocalRoot = { id: string; path: string; error?: string; accessLost?:boolean };
export type LibraryWorkspace = {
  folders: LibraryFolder[];
  roots: LocalRoot[];
  excludedPaths?: string[];
  expanded: string[];
  sort: 'import' | 'recent' | 'name';
};
export const emptyWorkspace = (): LibraryWorkspace => ({
  folders: [],
  roots: [],
  expanded: ['library', 'local'],
  sort: 'import',
});
export const pathKey = (path: string) =>
  path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export const withinRoot = (path: string, root: string) =>
  pathKey(path).startsWith(pathKey(root) + '/');
export const isExcludedPath = (path: string, exclusions: readonly string[] = []) =>
  exclusions.some((excluded) => pathKey(path) === pathKey(excluded) || withinRoot(path, excluded));
/** A disconnected or denied root cannot grant a background read. A separate library draft has its own lifetime. */
export function readableFolderPath(path:string|undefined,workspace?:LibraryWorkspace) {
  return !!path && !!workspace && !isExcludedPath(path,workspace.excludedPaths)
    && workspace.roots.some(root=>!root.accessLost&&withinRoot(path,root.path));
}
export function inLibrarySearch(doc:ReaderDocument,workspace:LibraryWorkspace) {
  return !doc.libraryHidden || readableFolderPath(doc.filePath,workspace);
}
export const supportedFile = (name: string) =>
  /\.(md|markdown|txt)$/i.test(name);
export const documentLabel = (doc: ReaderDocument) =>
  doc.displayName || doc.name;

export type LibraryRemovalPlan = {
  documentIds: string[];
  folderIds: string[];
  rootIds: string[];
  excludedPaths: string[];
};

export function applyLibraryRemoval(
  documents: ReaderDocument[],
  workspace: LibraryWorkspace,
  plan: LibraryRemovalPlan,
) {
  const folders = new Set(plan.folderIds.flatMap((id) => [...descendantIds(workspace.folders, id)]));
  const roots = workspace.roots.filter((root) => plan.rootIds.includes(root.id));
  const exclusions = [...new Set([...(workspace.excludedPaths ?? []), ...plan.excludedPaths].map(pathKey))];
  const selected = new Set(plan.documentIds);
  const survivingParent = (id: string) => {
    let parent = workspace.folders.find((folder) => folder.id === id)?.parent ?? '';
    while (folders.has(parent)) parent = workspace.folders.find((folder) => folder.id === parent)?.parent ?? '';
    return parent;
  };
  const removedIds = new Set<string>();
  const nextDocuments = documents.flatMap((doc) => {
    const localRemoval = !!doc.filePath && (
      isExcludedPath(doc.filePath, plan.excludedPaths) || roots.some((root) => withinRoot(doc.filePath!, root.path))
    );
    const folderRemoval = !!doc.folderId && folders.has(doc.folderId);
    if (!selected.has(doc.id) && !(localRemoval && doc.libraryHidden)) {
      return folderRemoval ? [{ ...doc, folderId: survivingParent(doc.folderId!) }] : [doc];
    }
    const stillInRoot = !!doc.filePath && workspace.roots.some((root) =>
      !plan.rootIds.includes(root.id) && withinRoot(doc.filePath!, root.path) && !isExcludedPath(doc.filePath!, exclusions));
    if (stillInRoot && !localRemoval) return [withoutDocumentDraft({ ...doc, libraryHidden: true, folderId: undefined })];
    if (localRemoval && !doc.libraryHidden && !selected.has(doc.id)) return [doc];
    removedIds.add(doc.id);
    return [];
  });
  return {
    documents: nextDocuments,
    workspace: {
      ...workspace,
      folders: workspace.folders.filter((folder) => !folders.has(folder.id)),
      roots: workspace.roots.filter((root) => !plan.rootIds.includes(root.id)),
      excludedPaths: exclusions,
      expanded: workspace.expanded.filter((id) => !folders.has(id) && !plan.rootIds.includes(id)),
    },
    removedIds,
  };
}

export function migrateWorkspace(
  documents: ReaderDocument[],
  workspace?: LibraryWorkspace,
) {
  if (workspace) return { documents, workspace };
  const next = emptyWorkspace();
  const groups = new Map<string, string>();
  const migrated = documents.map((doc) => {
    if (!doc.group) return doc;
    let id = groups.get(doc.group);
    if (!id) {
      id = crypto.randomUUID();
      groups.set(doc.group, id);
      next.folders.push({ id, name: doc.group, parent: '' });
    }
    return { ...doc, folderId: id };
  });
  return { documents: migrated, workspace: next };
}

export function descendantIds(
  folders: LibraryFolder[],
  id: string,
): Set<string> {
  const result = new Set([id]);
  let size = 0;
  while (size !== result.size) {
    size = result.size;
    for (const folder of folders)
      if (result.has(folder.parent)) result.add(folder.id);
  }
  return result;
}

export function validateWorkspace(value: unknown, docs: ReaderDocument[]) {
  if (value === undefined) return;
  const w = value as LibraryWorkspace;
  if (
    !w ||
    !Array.isArray(w.folders) ||
    !Array.isArray(w.roots) ||
    (w.excludedPaths !== undefined && (!Array.isArray(w.excludedPaths) || w.excludedPaths.some((path) => typeof path !== 'string' || !path))) ||
    !Array.isArray(w.expanded) ||
    w.expanded.some((id) => typeof id !== 'string') ||
    !['import', 'recent', 'name'].includes(w.sort)
  )
    throw new Error('invalid-workspace');
  const ids = new Set<string>();
  for (const f of w.folders) {
    if (
      !f ||
      typeof f.id !== 'string' ||
      !f.id ||
      ids.has(f.id) ||
      typeof f.name !== 'string' ||
      !f.name.trim() ||
      typeof f.parent !== 'string'
    )
      throw new Error('invalid-folder');
    ids.add(f.id);
  }
  for (const f of w.folders) {
    if (f.parent && !ids.has(f.parent))
      throw new Error('missing-folder-parent');
    const seen = new Set([f.id]);
    let parent = f.parent;
    while (parent) {
      if (seen.has(parent)) throw new Error('folder-cycle');
      seen.add(parent);
      parent = w.folders.find((x) => x.id === parent)!.parent;
    }
  }
  const paths = new Set<string>();
  for (const r of w.roots) {
    if (
      !r ||
      typeof r.id !== 'string' ||
      !r.id ||
      ids.has(r.id) ||
      typeof r.path !== 'string' ||
      !/^(?:[a-z]:[\\/]|\\\\)/i.test(r.path) ||
      paths.has(pathKey(r.path)) ||
      (r.accessLost !== undefined && typeof r.accessLost !== 'boolean') ||
      (r.error !== undefined && typeof r.error !== 'string')
    )
      throw new Error('invalid-local-root');
    ids.add(r.id);
    paths.add(pathKey(r.path));
  }
  for (const doc of docs)
    if (doc.folderId && !w.folders.some((f) => f.id === doc.folderId))
      throw new Error('missing-document-folder');
}

export type FolderScan = {
  root: string;
  documents: { name: string; filePath: string }[];
  skipped: string[];
  hidden: number;
  complete: boolean;
};
export function mergeFolderScan(
  docs: ReaderDocument[],
  result: FolderScan,
  excludedPaths: readonly string[] = [],
): ReaderDocument[] {
  const byPath = new Map(
    docs.filter((d) => d.filePath).map((d) => [pathKey(d.filePath!), d]),
  );
  const visible = result.documents.filter((d) => !isExcludedPath(d.filePath, excludedPaths));
  const found = new Set(visible.map((d) => pathKey(d.filePath)));
  const next = docs.map((doc) => {
    if (!doc.filePath || !withinRoot(doc.filePath, result.root) || isExcludedPath(doc.filePath, excludedPaths)) return doc;
    const missing = found.has(pathKey(doc.filePath)) ? false : result.complete ? true : doc.missing;
    return doc.missing === missing ? doc : { ...doc, missing };
  });
  for (const input of visible)
    if (!byPath.has(pathKey(input.filePath))) {
      const doc: ReaderDocument = {
        ...input,
        id: crypto.randomUUID(),
        content: '',
        origin: '本地导入',
        sourceKind: 'local',
        addedAt: Date.now(),
        libraryHidden: true,
        unloaded: true,
        assetRoot: input.filePath.replace(/[\\/][^\\/]+$/, ''),
      };
      next.push(doc);
      byPath.set(pathKey(input.filePath), doc);
    }
  return next;
}
