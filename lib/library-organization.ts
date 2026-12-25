import type { ReaderDocument } from './documents';
import { descendantIds, type LibraryWorkspace } from './library-workspace';
import type { DocumentDragItem } from './document-drag';
export type OrganizationChange = {
  documents: { id: string; before: Pick<ReaderDocument, 'folderId' | 'libraryHidden'>; after: Pick<ReaderDocument, 'folderId' | 'libraryHidden'> }[];
  folders: { id: string; before: string; after: string }[];
};
export function planLibraryOrganization(docs: ReaderDocument[], workspace: LibraryWorkspace, items: DocumentDragItem[], folder: string): OrganizationChange {
  if (!items.length || new Set(items.map(item => item.kind + ':' + item.id)).size !== items.length || folder && !workspace.folders.some(item => item.id === folder) || items.some(item => item.kind === 'doc' ? !docs.some(doc => doc.id === item.id) : !workspace.folders.some(value => value.id === item.id))) throw new Error('拖拽来源或目标已变化，请重试。');
  const folders = items.filter(item => item.kind === 'folder').filter(item => !items.some(other => other.kind === 'folder' && other.id !== item.id && descendantIds(workspace.folders, other.id).has(item.id)));
  if (folders.some(item => descendantIds(workspace.folders, item.id).has(folder))) throw new Error('不能移动到自身或子文件夹。');
  const documents = items.filter(item => item.kind === 'doc').map(item => docs.find(doc => doc.id === item.id)!).filter(doc => !folders.some(item => descendantIds(workspace.folders, item.id).has(doc.folderId ?? '')));
  return {
    documents: documents.filter(doc => (doc.folderId ?? '') !== folder || !!doc.libraryHidden).map(doc => ({ id: doc.id, before: { folderId: doc.folderId, libraryHidden: doc.libraryHidden }, after: { folderId: folder, libraryHidden: false } })),
    folders: folders.map(item => workspace.folders.find(value => value.id === item.id)!).filter(item => item.parent !== folder).map(item => ({ id: item.id, before: item.parent, after: folder })),
  };
}
export function applyLibraryOrganization(docs: ReaderDocument[], workspace: LibraryWorkspace, change: OrganizationChange, undo = false) {
  const from = undo ? 'after' : 'before', to = undo ? 'before' : 'after';
  if (change.documents.some(item => { const doc = docs.find(doc => doc.id === item.id); return !doc || doc.folderId !== item[from].folderId || doc.libraryHidden !== item[from].libraryHidden; }) || change.folders.some(item => workspace.folders.find(folder => folder.id === item.id)?.parent !== item[from])) throw new Error('库内位置已变化，请重新检查后操作。');
  const folders = workspace.folders.map(folder => { const item = change.folders.find(item => item.id === folder.id); return item ? { ...folder, parent: item[to] } : folder; });
  const targetExists = (id: string | undefined) => !id || folders.some(folder => folder.id === id);
  if (change.documents.some(item => !targetExists(item[to].folderId)) || change.folders.some(item => !targetExists(item[to]) || descendantIds(folders, item.id).has(item[to]))) throw new Error('原文件夹已变化，无法安全整理或撤销。');
  return { documents: docs.map(doc => { const item = change.documents.find(item => item.id === doc.id); return item ? { ...doc, ...item[to] } : doc; }), workspace: { ...workspace, folders } };
}

/** List only collisions created by this move. A shared display name never coalesces identities. */
export function organizationDuplicates(docs:ReaderDocument[], workspace:LibraryWorkspace, change:OrganizationChange) {
  const after=applyLibraryOrganization(docs,workspace,change);
  const entries=[
    ...after.documents.filter(doc=>!doc.libraryHidden).map(doc=>({kind:'doc',id:doc.id,name:doc.displayName||doc.name,parent:doc.folderId??''})),
    ...after.workspace.folders.map(item=>({kind:'folder',id:item.id,name:item.name,parent:item.parent})),
  ];
  const moved=new Set([...change.documents,...change.folders].map(item=>item.id));
  const key=(item:typeof entries[number])=>JSON.stringify([item.kind,item.parent,item.name.trim().toLocaleLowerCase()]);
  const seen=new Set<string>();
  const affected=new Set(entries.filter(item=>moved.has(item.id)).map(key));
  const duplicates=new Set<string>();
  for(const item of entries) {
    const id=key(item);
    if(seen.has(id)&&affected.has(id))duplicates.add(item.name);
    seen.add(id);
  }
  return [...duplicates];
}
