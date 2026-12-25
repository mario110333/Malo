import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { requestNativeFile, NativeFileError } from '@/lib/native-files';
import {
  libraryDestination as destination,
  type LibraryModal,
  type LibraryRename,
  type Props,
  type Row,
} from './library-panel-model';
import type { LibraryPanelFeedback } from './use-library-panel-feedback';
import type { LibraryPanelMenuState } from './use-library-panel-menu';

type Options = {
  p: Pick<
    Props,
    'docs' | 'workspace' | 'setDocs' | 'setWorkspace' | 't' | 'bridge' | 'local' | 'onOrganize'
  >;
  feedback: LibraryPanelFeedback;
  menuState: LibraryPanelMenuState;
  rename?: LibraryRename;
  setRename: Dispatch<SetStateAction<LibraryRename | undefined>>;
  setCut: Dispatch<SetStateAction<Row[]>>;
  setParent: Dispatch<SetStateAction<string>>;
  setName: Dispatch<SetStateAction<string>>;
  setModal: Dispatch<SetStateAction<LibraryModal>>;
  name: string;
  parent: string;
};
export function useLibraryPanelOrganization({
  p,
  feedback,
  menuState,
  rename,
  setRename,
  setCut,
  setParent,
  setName,
  setModal,
  name,
  parent,
}: Options) {
  'use no memo'; // Commands capture metadata and native/focus operation state.
  const { docs, workspace: w, setDocs, setWorkspace, t } = p;
  const { remember, setFeedback } = feedback;
  const { menu, rememberFocus, setReturnFocus } = menuState;
  const [pathIssue, setPathIssue] = useState<Row>();
  const pendingMove = useRef(0);
  const folderSubmitted = useRef(false);
  useEffect(() => () => cancelAnimationFrame(pendingMove.current), []);
  const toggle = (key: string, open?: boolean) =>
    setWorkspace((old) => ({
      ...old,
      expanded:
        (open ?? !old.expanded.includes(key))
          ? [...new Set([...old.expanded, key])]
          : old.expanded.filter((id) => id !== key),
    }));
  const updateDocuments = (ids: string[], changes: Partial<ReaderDocument>) => {
    const before = docs.filter((d) => ids.includes(d.id));
    setDocs((all) =>
      all.map((d) => (ids.includes(d.id) ? { ...d, ...changes } : d)),
    );
    remember(() =>
      setDocs((all) =>
        all.map((d) => {
          const old = before.find((x) => x.id === d.id);
          if (!old) return d;
          const result = { ...d };
          for (const key of Object.keys(changes) as (keyof ReaderDocument)[])
            if(JSON.stringify(d[key])===JSON.stringify(changes[key])) Object.assign(result, { [key]: old[key] });
          return result;
        }),
      ),
    );
  };
  const move = (items: Row[], folder: string) => {
    if (items.some(item => item.kind !== 'doc' && item.kind !== 'folder')) { setFeedback(t('此处暂不支持移动或复制本地文件。')); return; }
    const frozen = items.map(item => ({ kind: item.kind as 'doc' | 'folder', id: item.id }));
    const submit = () => { pendingMove.current = 0; void p.onOrganize(frozen, folder).then(done => { if (done) setCut([]); }); };
    // The explicit move dialog closes in its confirm handler. Submit after
    // that close, through the same modal/input barriers used by a drop.
    if (document.querySelector('dialog.library-task-dialog:modal')) { cancelAnimationFrame(pendingMove.current); pendingMove.current = requestAnimationFrame(submit); }
    else submit();
  };
  const beginFolder = (r?: Row) => {
    folderSubmitted.current = false;
    setParent(destination(r));
    setName('');
    setModal('folder');
  };
  const beginRename = (row: Row) => {
    if (!menu) rememberFocus(row);
    setReturnFocus(true);
    setRename({ row, value: row.name });
  };
  const saveRename = () => {
    if (!rename?.value.trim()) return;
    const candidate=rename.value.trim().toLocaleLowerCase();
    const conflict=rename.row.kind==='doc'
      ?docs.some(doc=>doc.id!==rename.row.id&&!doc.libraryHidden&&(doc.folderId??'')===(rename.row.parent??'')&&(doc.displayName||doc.name).toLocaleLowerCase()===candidate)
      :w.folders.some(folder=>folder.id!==rename.row.id&&folder.parent===(rename.row.parent??'')&&folder.name.toLocaleLowerCase()===candidate);
    if(conflict&&candidate!==rename.row.name.toLocaleLowerCase()){
      setFeedback(t('同一文件夹已有此名称，请换一个名称。'));setRename(undefined);return;
    }
    if (rename.row.kind === 'doc')
      updateDocuments([rename.row.id], { displayName: rename.value.trim() });
    else {
      const old = w.folders.find((f) => f.id === rename.row.id);
      if(!old){setRename(undefined);return;}
      setWorkspace((w) => ({
        ...w,
        folders: w.folders.map((f) =>
          f.id === old.id ? { ...f, name: rename.value.trim() } : f,
        ),
      }));
      remember(() =>
        setWorkspace((w) => ({
          ...w,
          folders: w.folders.map((f) =>
            f.id === old.id && f.name===rename.value.trim() ? { ...f, name: old.name } : f,
          ),
        })),
      );
    }
    setRename(undefined);
  };
  const pathAction = async (
    row: Row,
    operation: 'show-file' | 'show-folder' | 'copy-path',
  ) => {
    if (!row.path || !p.bridge) return;
    setPathIssue(undefined);
    p.local.dismiss();
    setFeedback('');
    try {
      await requestNativeFile(p.bridge, { operation, path: row.path });
      if (operation === 'copy-path') setFeedback(t('路径已复制'));
    } catch (error) {
      if (operation !== 'copy-path') setPathIssue(row);
      setFeedback('');
      p.local.report(
        t(
          error instanceof NativeFileError && error.code === 'not-opened'
            ? '本地访问未授权，请右键选择“重新关联文件”。'
            : '无法完成路径操作，请检查文件是否存在或重试。',
        ),
        [],
      );
    }
  };
  const folderExists=!!name.trim()&&w.folders.some(item=>item.parent===parent&&item.name.toLocaleLowerCase()===name.trim().toLocaleLowerCase());
  const createFolder = () => {
    if (folderSubmitted.current || !name.trim() || folderExists) return;
    folderSubmitted.current = true;
    if (parent && !w.folders.some(folder => folder.id === parent)) {
      setModal(null);
      setFeedback(t('原文件夹已变化，无法安全整理或撤销。'));
      return;
    }
    const id = crypto.randomUUID();
    setWorkspace((w) => ({
      ...w,
      folders: [...w.folders, { id, name: name.trim(), parent }],
      expanded: [...new Set([...w.expanded, parent || 'library'])],
    }));
    remember(() => {
      setDocs((all) =>
        all.map((d) => (d.folderId === id ? { ...d, folderId: parent } : d)),
      );
      setWorkspace((w) => ({
        ...w,
        folders: w.folders
          .filter((f) => f.id !== id)
          .map((f) => (f.parent === id ? { ...f, parent } : f)),
      }));
    });
    setModal(null);
  };
  return {
    toggle,
    updateDocuments,
    move,
    beginFolder,
    beginRename,
    saveRename,
    pathAction,
    pathIssue,
    setPathIssue,
    createFolder,folderExists,
  };
}
export type LibraryPanelOrganization = ReturnType<
  typeof useLibraryPanelOrganization
>;
