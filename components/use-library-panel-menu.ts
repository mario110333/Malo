import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  LibraryModal,
  LibraryRename,
  LibraryMenu,
  Row,
} from './library-panel-model';
import type { LibraryPanelSelection } from './use-library-panel-selection';

export function useLibraryPanelMenu({
  rows,
  selection,
  modal,
  rename,
}: {
  rows: Row[];
  selection: LibraryPanelSelection;
  modal: LibraryModal;
  rename?: LibraryRename;
}) {
  'use no memo';
  const { tree, setSelected, lastSelected } = selection;
  const [menu, setMenu] = useState<LibraryMenu>();
  const popup = useRef<HTMLDivElement>(null);
  const [menuOrigin, setMenuOrigin] = useState<{
    key?: string;
    index: number;
    trigger?: HTMLElement;
  }>();
  const [returnFocus, setReturnFocus] = useState(false);
  const rememberFocus = (row?: Row, trigger?: HTMLElement) => {
    const focused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    const key =
      row?.key ??
      focused?.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey;
    setMenuOrigin({
      key,
      index: rows.findIndex((item) => item.key === key),
      trigger: trigger ?? focused,
    });
  };
  const openMenu = (
    next: NonNullable<typeof menu>,
    trigger: HTMLElement,
    row?: Row,
  ) => {
    rememberFocus(row, trigger);
    setReturnFocus(false);
    setMenu(next);
  };
  useEffect(() => {
    if (!returnFocus || menu || modal || rename) return;
    let frame = 0;
    const waitingDialogs = new Set<HTMLDialogElement>();
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    };
    const restore = () => {
      const node = tree.current;
      if (!node) return;
      const panel = node.closest('.library-explorer');
      const active = document.activeElement;
      // A task launched by an action owns focus until it closes, including tasks
      // outside this panel. The library's floating dialog is only its shell.
      const shell = node.closest('dialog');
      const tasks = [
        ...document.querySelectorAll<HTMLDialogElement>('dialog:modal'),
      ].filter((dialog) => dialog !== shell);
      if (tasks.length) {
        tasks.forEach((dialog) => {
          if (!waitingDialogs.has(dialog)) {
            waitingDialogs.add(dialog);
            dialog.addEventListener('close', schedule, { once: true });
          }
        });
        return;
      }
      setReturnFocus(false);
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== shell &&
        (!panel?.contains(active) ||
          active.matches(
            'input,textarea,select,[contenteditable]:not([contenteditable="false"])',
          ))
      )
        return;
      const origin = menuOrigin;
      const visibleRows = [
        ...node.querySelectorAll<HTMLElement>('[data-row-key]'),
      ].filter((row) => row.getClientRects().length > 0);
      const source = visibleRows.find(
        (row) => row.dataset.rowKey === origin?.key,
      );
      const replacement =
        visibleRows[
          Math.max(0, Math.min(origin?.index ?? 0, visibleRows.length - 1))
        ];
      const trigger = origin?.trigger;
      const target =
        source ??
        (origin?.key ? replacement : undefined) ??
        (trigger?.isConnected && trigger.getClientRects().length
          ? trigger
          : node);
      if (!source && origin?.key && replacement?.dataset.rowKey) {
        setSelected([replacement.dataset.rowKey]);
        lastSelected.current = replacement.dataset.rowKey;
      }
      target.focus({ preventScroll: true });
    };
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      waitingDialogs.forEach((dialog) =>
        dialog.removeEventListener('close', schedule),
      );
    };
  }, [
    menu,
    modal,
    rename,
    menuOrigin,
    returnFocus,
    tree,
    setSelected,
    lastSelected,
  ]);
  useLayoutEffect(() => {
    const node = popup.current;
    if (!node || !menu) return;
    node.showPopover();
    const position = () => {
      node.style.left = `${Math.max(8, Math.min(menu.x, innerWidth - node.offsetWidth - 8))}px`;
      node.style.top = `${Math.max(8, Math.min(menu.y, innerHeight - node.offsetHeight - 8))}px`;
    };
    position();
    node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    let frame = 0;
    const reposition = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          position();
        });
    };
    window.addEventListener('resize', reposition);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', reposition);
    };
  }, [menu]);
  const closeMenu = () => {
    if (menu) setReturnFocus(true);
    setMenu(undefined);
  };
  return {
    menu,
    setMenu,
    popup,
    rememberFocus,
    openMenu,
    closeMenu,
    setReturnFocus,
  };
}
export type LibraryPanelMenuState = ReturnType<typeof useLibraryPanelMenu>;
