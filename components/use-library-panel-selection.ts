import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { beginDocumentDrag, endDocumentDrag, readDocumentDrag } from '@/lib/document-drag';
import {
  editable,
  removable,
  libraryDestination as destination,
  LIBRARY_DRAG_MIME as MIME,
  type Props,
  type Row,
} from './library-panel-model';

type Options = {
  p: Pick<Props, 'busy' | 'local' | 'onDropEnd' | 'onFiles' | 't' | 'docs' | 'workspace' | 'open' | 'clearSelectionRef'>;
  rows: Row[];
  query: string;
  view: string;
  isBlocked: () => boolean;
  move: (items: Row[], folder: string) => void;
  beginRemove: (items: Row[]) => void;
  beginRename: (row: Row) => void;
  undoNow: () => Promise<void>;
  setFeedback: (message: string) => void;
};

type Place = { query: string; top: number; key?: string };

function rowElement(tree: HTMLElement, key: string) {
  return tree.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`);
}

export function useLibraryPanelSelection({
  p,
  rows,
  query,
  view,
  isBlocked,
  move,
  beginRemove,
  beginRename,
  undoNow,
  setFeedback,
}: Options) {
  'use no memo';
  const { t } = p;
  const [selected, setSelected] = useState<string[]>([]);
  const lastSelected = useRef('');
  const [cut, setCut] = useState<Row[]>([]);
  const tree = useRef<HTMLDivElement>(null);
  // Each view keeps its last filtered position separate from the unfiltered tree.
  const places = useRef(new Map<string, Place>());
  const slot = view + (query ? ':filter' : '');
  const returning = useRef(false);
  useLayoutEffect(() => {
    lastSelected.current = '';
  }, [slot, query]);
  useLayoutEffect(() => {
    const node = tree.current;
    if (!node || !p.open) return;
    const firstOpen = places.current.size === 0;
    const previous = places.current.get(slot);
    const place: Place = previous?.query === query
      ? previous : { top: 0, query };
    places.current.set(slot, place);
    const shouldFocus = returning.current;
    returning.current = false;
    let cancelled = false;
    const restore = () => {
      if (cancelled) return;
      // A new tree is already at the top. Even assigning zero here would
      // force layout of the reader while React is still mounting it.
      if (!firstOpen) node.scrollTop = place.top;
      if (shouldFocus && place.key) {
        const target = rowElement(node, place.key);
        if (target) target.focus();
      }
    };
    // Child layout effects run before FloatingPanel opens its dialog.
    if (node.closest('dialog')?.open === false) queueMicrotask(restore);
    else restore();
    const remember = () => { place.top = node.scrollTop; };
    const rememberFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.dataset.rowKey)
        place.key = event.target.dataset.rowKey;
    };
    node.addEventListener('scroll', remember, { passive: true });
    node.addEventListener('focusin', rememberFocus);
    return () => {
      cancelled = true;
      node.removeEventListener('scroll', remember);
      node.removeEventListener('focusin', rememberFocus);
    };
  }, [slot, query, p.open]);
  const [dropTarget, setDropTarget] = useState('');
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverKey = useRef('');
  const selectedKeys = new Set(selected);
  const selectedRows = selectedKeys.size ? rows.filter((row) => selectedKeys.has(row.key)) : [];
  // Collapsing a folder or removing a favorite can hide a selected row even
  // when the query has not changed. Expanding it later must not reselect it.
  if (selectedRows.length < selected.length) setSelected(selectedRows.map(row => row.key));
  const clearDropTarget = useCallback(() => {
    if (!hoverKey.current) return;
    clearTimeout(hover.current);
    hoverKey.current = '';
    setDropTarget('');
  }, []);
  useEffect(() => {
    window.addEventListener('malo-document-drag-end', clearDropTarget);
    window.addEventListener('malo-document-drag-leave', clearDropTarget);
    return () => {
      clearDropTarget();
      window.removeEventListener('malo-document-drag-end', clearDropTarget);
      window.removeEventListener('malo-document-drag-leave', clearDropTarget);
    };
  }, [clearDropTarget]);
  useLayoutEffect(() => {
    if (!p.open || (dropTarget && !rows.some(row => row.key === dropTarget))) clearDropTarget();
  }, [p.open, rows, dropTarget, clearDropTarget]);
  const clearSelection = useCallback(() => {
    lastSelected.current = '';
    setSelected(current => current.length ? [] : current);
  }, []);
  // Pointer down and focus may both leave the tree on the same click.
  // Invalidate only the selection owner, never the entire reader.
  useImperativeHandle(p.clearSelectionRef, () => clearSelection, [clearSelection]);
  const startDrag = (event: DragEvent, row: Row) => {
    p.local.dismiss();
    const items = selected.includes(row.key) ? selectedRows : [row];
    if (
      items.some((item) => item.kind === 'root' || item.kind === 'directory')
    ) {
      event.preventDefault();
      return;
    }
    if (isBlocked() || !beginDocumentDrag(event.dataTransfer, items.map(({ kind, id }) => ({ kind: kind as 'doc' | 'folder', id })), row.name)) { event.preventDefault(); return; }
    setFeedback('');
  };
  const endDrag = () => {
    p.onDropEnd();
    clearDropTarget();
    endDocumentDrag();
  };
  const leaveDrag = (event: DragEvent) => {
    // A sibling's dragenter may precede the previous row's dragleave.
    if (event.currentTarget.getAttribute('data-row-key') !== hoverKey.current) return;
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    clearDropTarget();
  };
  const enterDrag = (
    event: DragEvent,
    row: Row,
    toggle: (key: string, open: boolean) => void,
  ) => {
    if (row.kind !== 'folder' || row.local || isBlocked() ||
        (!event.dataTransfer.types.includes(MIME) && !event.dataTransfer.types.includes('Files'))) {
      clearDropTarget();
      return;
    }
    if (hoverKey.current === row.key) return;
    clearTimeout(hover.current); hoverKey.current = row.key;
    setDropTarget(row.key);
    hover.current = setTimeout(() => toggle(row.key, true), 650);
  };
  const focusRow = (key: string) => {
    if (tree.current) rowElement(tree.current, key)?.focus();
  };
  const focusResults = () => {
    const key = places.current.get(slot)?.key;
    if (key && tree.current && rowElement(tree.current, key)) focusRow(key);
    else if (rows.length) focusRow(rows[0].key);
  };
  const selectRow = (row: Row, ctrl: boolean, shift: boolean) => {
    if (shift) {
      const from = rows.findIndex((r) => r.key === lastSelected.current);
      const to = rows.indexOf(row);
      setSelected(
        rows
          .slice(
            Math.max(0, Math.min(from < 0 ? to : from, to)),
            Math.max(from, to) + 1,
          )
          .map((r) => r.key),
      );
    } else if (ctrl) {
      lastSelected.current = row.key;
      setSelected((old) =>
        old.includes(row.key)
          ? old.filter((k) => k !== row.key)
          : [...old, row.key],
      );
    } else {
      setSelected([row.key]);
      lastSelected.current = row.key;
    }
  };
  const drop = (event: DragEvent, row?: Row) => {
    event.preventDefault();
    event.stopPropagation();
    p.onDropEnd();
    p.local.dismiss();
    clearDropTarget();
    // The tree consumes the drop, so the window listener cannot stop edge
    // scrolling for us. Claim an internal drag before releasing its identity.
    try {
      if (isBlocked() || row?.local || row?.kind === 'doc') {
        setFeedback(t('此处暂不支持移动或复制本地文件。'));
        return;
      }
      if (event.dataTransfer.types.includes(MIME)) {
        try {
          const items = readDocumentDrag(event.dataTransfer, item => item.kind === 'doc' ? p.docs.some(doc => doc.id === item.id) : p.workspace.folders.some(folder => folder.id === item.id), true);
          move(items.map(item => { const doc = item.kind === 'doc' ? p.docs.find(doc => doc.id === item.id) : undefined; return { ...item, key: (doc ? 'd:' : 'f:') + item.id, name: doc?.displayName || doc?.name || p.workspace.folders.find(folder => folder.id === item.id)?.name || '', depth: 0, local: !!doc?.libraryHidden }; }), destination(row));
        } catch (error) { setFeedback(t(error instanceof Error ? error.message : '拖拽来源已失效，请重新拖动。')); }
      } else if (event.dataTransfer.files.length)
        p.onFiles(Array.from(event.dataTransfer.files), destination(row));
    } finally {
      endDocumentDrag();
    }
  };
  const libraryKeyboard = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const shell = tree.current?.closest('dialog');
    if (
      isBlocked() ||
      isCompositionKey(e.nativeEvent) ||
      target.closest(
        'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="menu"],[role="textbox"]',
      ) ||
      (target.closest('dialog') && target.closest('dialog') !== shell) ||
      [...document.querySelectorAll('dialog:modal')].some(
        (dialog) => dialog !== shell,
      )
    )
      return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      setCut([]);
      clearDropTarget();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'a' && rows.length && rows.every(row => row.kind === 'doc')) {
      e.preventDefault();
      e.stopPropagation();
      setSelected(rows.map(row => row.key));
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.stopPropagation();
      void undoNow();
    }
    if (ctrl && e.key.toLowerCase() === 'x' && editable(selectedRows)) {
      e.preventDefault();
      e.stopPropagation();
      setCut(selectedRows);
    }
    if (
      ctrl &&
      e.key.toLowerCase() === 'v' &&
      cut.length &&
      selectedRows[0]?.kind === 'folder' &&
      !selectedRows[0].local
    ) {
      e.preventDefault();
      e.stopPropagation();
      move(cut, destination(selectedRows[0]));
    }
    if (e.key === 'Delete' && removable(selectedRows)) {
      e.preventDefault();
      e.stopPropagation();
      beginRemove(selectedRows);
    }
    if (e.key === 'F2' && selectedRows.length === 1 && editable(selectedRows)) {
      e.preventDefault();
      e.stopPropagation();
      beginRename(selectedRows[0]);
    }
  };
  return {
    selected,
    setSelected,
    selectedRows,
    lastSelected,
    cut,
    setCut,
    tree,
    dropTarget,
    clearSelection,
    startDrag,
    endDrag,
    enterDrag,
    leaveDrag,
    focusRow,
    focusResults,
    returnToRows: () => { returning.current = true; },
    selectRow,
    drop,
    libraryKeyboard,
  };
}
export type LibraryPanelSelection = ReturnType<typeof useLibraryPanelSelection>;
