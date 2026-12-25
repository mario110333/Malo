import type { Dispatch, SetStateAction } from 'react';
import type { LibraryRemovalPlan } from '@/lib/library-workspace';
import {
  buildLibraryRemovalPlan,
  type LibraryModal,
  type LibraryRemoveMode,
  type Props,
  type Row,
} from './library-panel-model';
import type { LibraryPanelFeedback } from './use-library-panel-feedback';
import type { LibraryPanelMenuState } from './use-library-panel-menu';
import { documentHasDraft } from '@/lib/library-structured';

const EMPTY_REMOVAL_PLAN: LibraryRemovalPlan = {
  documentIds: [],
  folderIds: [],
  rootIds: [],
  excludedPaths: [],
};
type Options = {
  p: Pick<Props, 'docs' | 'workspace' | 't' | 'onRemove' | 'local'>;
  feedback: LibraryPanelFeedback;
  menuState: LibraryPanelMenuState;
  modal: LibraryModal;
  setModal: Dispatch<SetStateAction<LibraryModal>>;
  targets: Row[];
  setTargets: Dispatch<SetStateAction<Row[]>>;
  removeMode: LibraryRemoveMode;
  setRemoveMode: Dispatch<SetStateAction<LibraryRemoveMode>>;
  includeContents: boolean;
  setIncludeContents: Dispatch<SetStateAction<boolean>>;
  setSelected: Dispatch<SetStateAction<string[]>>;
};
export function useLibraryPanelRemoval({
  p,
  feedback,
  menuState,
  modal,
  setModal,
  targets,
  setTargets,
  removeMode,
  setRemoveMode,
  includeContents,
  setIncludeContents,
  setSelected,
}: Options) {
  'use no memo'; // Authorization rollback and undo retain their transaction tokens.
  const { docs, workspace: w, t } = p;
  const { removeBusy, setRemoveBusy, setUndo, setFeedback, remember } =
    feedback;
  const { menu, rememberFocus, setReturnFocus } = menuState;
  const beginRemove = (items: Row[]) => {
    if (!menu) {
      const focusedKey =
        document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>('[data-row-key]')
              ?.dataset.rowKey
          : undefined;
      rememberFocus(items.find((row) => row.key === focusedKey) ?? items[0]);
    }
    setReturnFocus(true);
    setTargets(items);
    setIncludeContents(false);
    setRemoveMode('selected');
    setModal('remove');
  };
  const plannedRemoval =
    modal === 'remove'
      ? buildLibraryRemovalPlan({
          docs,
          workspace: w,
          targets,
          removeMode,
          includeContents,
        })
      : EMPTY_REMOVAL_PLAN;
  const removalHasDraft =
    modal === 'remove' &&
    docs.some(
      (doc) =>
        plannedRemoval.documentIds.includes(doc.id) && documentHasDraft(doc),
    );
  const movedCount =
    modal === 'remove' && removeMode === 'selected' && !includeContents
      ? docs.filter(
          (doc) =>
            !plannedRemoval.documentIds.includes(doc.id) &&
            !!doc.folderId &&
            plannedRemoval.folderIds.includes(doc.folderId),
        ).length
      : 0;
  const remove = async (save: boolean) => {
    if (removeBusy) return;
    setRemoveBusy(true);
    const roots = w.roots.filter((root) =>
      plannedRemoval.rootIds.includes(root.id),
    );
    try {
      // onRemove may save dirty files inside a root, so it must complete while that root is still authorized.
      const restore = await p.onRemove(plannedRemoval, save);
      if (!restore) return;
      const pendingRestore = new Set<string>();
      const rollback = async () => {
        for (const root of roots)
          if (pendingRestore.has(root.path)) {
            await p.local.restoreAccess(root.path);
            pendingRestore.delete(root.path);
          }
        return restore();
      };
      try {
        for (const root of roots) {
          await p.local.disconnect(root.path);
          pendingRestore.add(root.path);
        }
      } catch {
        let rolledBack = false;
        let endRun: (() => void) | undefined;
        try {
          endRun = restore.beginRun?.();
          rolledBack = await rollback();
        } catch {
          /* Keep the undo action available. */
        } finally {
          endRun?.();
        }
        if (!rolledBack) setUndo({ run: rollback, dispose: restore.dispose, beginRun: restore.beginRun });
        setFeedback(
          t(
            rolledBack
              ? '断开本地文件夹失败，请重试。'
              : '断开失败，资料库撤销未完成，请重试撤销。',
          ),
        );
        return;
      }
      const pendingUndoAccess = new Set(roots.map((root) => root.path));
      remember(
        async () => {
          const reconnected: typeof roots = [];
          try {
            for (const root of roots)
              if (pendingUndoAccess.has(root.path)) {
                await p.local.restoreAccess(root.path);
                pendingUndoAccess.delete(root.path);
                reconnected.push(root);
              }
            if (!(await restore())) throw new Error('library-restore-failed');
          } catch {
            for (const root of reconnected.reverse()) {
              try {
                await p.local.disconnect(root.path);
                pendingUndoAccess.add(root.path);
              } catch {
                /* Access is already restored; a retry can continue with library storage. */
              }
            }
            return false;
          }
          roots.forEach((root) =>
            window.setTimeout(() => void p.local.refresh(root.path), 0),
          );
          return true;
        },
        removeMode === 'library'
          ? '已清空我的资料库，磁盘文件保持不变。'
          : removeMode === 'folder'
            ? '已清空文件夹内容，磁盘文件保持不变。'
            : plannedRemoval.rootIds.length
              ? '已断开本地文件夹，磁盘文件保持不变。'
              : plannedRemoval.excludedPaths.length
                ? '已隐藏本地项目，可随时恢复。'
                : '已从资料库移除，磁盘文件保持不变。',
        restore.dispose,
        restore.beginRun,
      );
      setModal(null);
      setSelected([]);
    } catch {
      setFeedback(t('断开本地文件夹失败，请重试。'));
    } finally {
      setRemoveBusy(false);
    }
  };
  return { beginRemove, plannedRemoval, removalHasDraft, movedCount, remove };
}
export type LibraryPanelRemoval = ReturnType<typeof useLibraryPanelRemoval>;
