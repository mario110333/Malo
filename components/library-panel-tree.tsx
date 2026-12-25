import { isCompositionKey } from '@/lib/keyboard-composition';
import { useMemo } from 'react';
import { AlertCircle, Star } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { documentHasDraft } from '@/lib/library-structured';
import { Button } from './ui/button';
import { documentSourcePath } from '@/lib/document-source';
import { documentLabel, withinRoot } from '@/lib/library-workspace';
import { documentDragItems, documentDragClickSuppressed } from '@/lib/document-drag';
import {
  LIBRARY_DRAG_MIME as MIME,
  type Props,
  type Row,
  type LibraryRename,
} from './library-panel-model';
import type { Dispatch, SetStateAction } from 'react';
import type { LibraryPanelSelection } from './use-library-panel-selection';
import type { LibraryPanelMenuState } from './use-library-panel-menu';
import type { LibraryPanelOrganization } from './use-library-panel-organization';

export function LibraryPanelTree({
  p,
  rows,
  expanded,
  query,
  recent,
  sources,
  selection,
  menuState,
  organization,
  rename,
  setRename,
  onFolderIssue,
}: {
  p: Pick<
    Props,
    | 'docs'
    | 'workspace'
    | 't'
    | 'currentId'
    | 'positions'
    | 'onOpen'
    | 'onDropEnd'
    | 'local'
  >;
  rows: Row[];
  expanded: Set<string>;
  query: string;
  recent: boolean;
  sources: Map<string, string>;
  selection: LibraryPanelSelection;
  menuState: LibraryPanelMenuState;
  organization: LibraryPanelOrganization;
  rename?: LibraryRename;
  setRename: Dispatch<SetStateAction<LibraryRename | undefined>>;
  onFolderIssue: (row: Row) => void;
}) {
  'use no memo'; // Tree drag payloads and focus use the selection controller's refs.
  const { docs, workspace: w, t } = p;
  const {
    tree,
    selected,
    setSelected,
    selectedRows,
    cut,
    dropTarget,
    clearSelection,
    startDrag,
    endDrag,
    enterDrag,
    leaveDrag,
    focusRow,
    selectRow,
    drop,
    libraryKeyboard,
  } = selection;
  const { closeMenu, openMenu } = menuState;
  const { saveRename } = organization;
  const toggle = (key: string, open?: boolean) =>
    organization.toggle(key, open);
  const nameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    docs.forEach((doc) => {
      const key = documentLabel(doc).toLocaleLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [docs]);
  const byId = useMemo(() => new Map(docs.map(doc => [doc.id, doc])), [docs]);
  const selectedKeys = new Set(selected);
  const cutKeys = new Set(cut.map(item => item.key));
  const localIds = useMemo(() => new Set(docs.filter(doc => doc.libraryHidden).map(doc => doc.id)), [docs]);
  return (
    <div
      ref={tree}
      className="library-tree doc-list"
      data-document-drag-scroll
      role="tree"
      aria-label={t('资料库文件')}
      aria-multiselectable="true"
      tabIndex={0}
      onKeyDown={libraryKeyboard}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          clearSelection();
          closeMenu();
        }
      }}
      onContextMenu={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          setSelected([]);
          openMenu({ x: e.clientX, y: e.clientY, rows: [] }, e.currentTarget);
        }
      }}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes(MIME) ||
          e.dataTransfer.types.includes('Files')
        ) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={(e) => drop(e)}
    >
      {rows.map((row) => {
        const doc =
          row.kind === 'doc' ? byId.get(row.id) : undefined;
        const current = !!doc && doc.id === p.currentId;
        const source =
          doc &&
          (recent || !!query ||
            (nameCounts.get(documentLabel(doc).toLocaleLowerCase()) ?? 0) > 1)
            ? sources.get(doc.id)
            : undefined;
        return (
          <div
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={doc ? undefined : expanded.has(row.key)}
            aria-selected={selectedKeys.has(row.key)}
            aria-current={current || undefined}
            tabIndex={0}
            data-row-key={row.key}
            key={row.key}
            title={row.path || row.name}
            className={`library-row ${doc ? 'doc-card' : 'folder-row'} ${selectedKeys.has(row.key) ? 'selected' : ''} ${current ? 'active' : ''} ${cutKeys.has(row.key) ? 'cut' : ''} ${dropTarget === row.key ? 'drop-target' : ''}`}
            style={{ paddingLeft: doc && row.depth
              ? `calc(var(--doc-indent,44px) + ${(Math.min(row.depth,6)-1)*16}px)`
              : (doc ? 28 : 5) + Math.min(row.depth, 6) * 16 }}
            draggable={
              !rename && (!!doc || (row.kind === 'folder' && !!row.id))
            }
            onClick={(e) => {
              if (documentDragClickSuppressed()) { e.preventDefault(); e.stopPropagation(); return; }
              if (rename) return;
              selectRow(row, e.ctrlKey || e.metaKey, e.shiftKey);
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                if (doc) p.onOpen(doc.id);
                else toggle(row.key);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const items = selectedKeys.has(row.key) ? selectedRows : [row];
              setSelected(items.map((r) => r.key));
              openMenu(
                { x: e.clientX, y: e.clientY, rows: items },
                e.currentTarget,
                row,
              );
            }}
            onKeyDown={(e) => {
              if (rename || isCompositionKey(e.nativeEvent)) return;
              const index = rows.indexOf(row);
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                e.preventDefault();
                const next =
                  rows[
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? rows.length - 1
                        : Math.max(
                            0,
                            Math.min(
                              rows.length - 1,
                              index + (e.key === 'ArrowDown' ? 1 : -1),
                            ),
                          )
                  ];
                selectRow(next, false, e.shiftKey);
                focusRow(next.key);
              }
              if (e.key === 'ArrowRight' && !doc) {
                e.preventDefault();
                toggle(row.key, true);
              }
              if (e.key === 'ArrowLeft' && !doc) {
                e.preventDefault();
                toggle(row.key, false);
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                // The first keydown may have just committed a rename and restored row focus.
                if (e.repeat) return;
                if (doc) p.onOpen(doc.id);
                else toggle(row.key);
              }
              if (e.key === ' ' && !e.ctrlKey) {
                e.preventDefault();
                selectRow(row, true, false);
              }
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const items = selectedKeys.has(row.key) ? selectedRows : [row];
                setSelected(items.map(item => item.key));
                openMenu(
                  { x: rect.left + 20, y: rect.bottom, rows: items },
                  e.currentTarget,
                  row,
                );
              }
            }}
            onDragStart={(event) => startDrag(event, row)}
            onDragEnd={endDrag}
            onDragEnter={(event) => enterDrag(event, row, toggle)}
            onDragLeave={leaveDrag}
            onDragOver={(e) => {
              if (
                !e.dataTransfer.types.includes(MIME) &&
                !e.dataTransfer.types.includes('Files')
              )
                return;
              e.preventDefault();
              e.dataTransfer.dropEffect =
                row.local || doc
                  ? 'none'
                  : e.dataTransfer.types.includes('Files') ||
                      documentDragItems().some(item => localIds.has(item.id))
                    ? 'copy'
                    : 'move';
            }}
            onDrop={(e) => drop(e, row)}
          >
            {!doc && <MaloIcon name={expanded.has(row.key) ? 'folderOpen' : 'folderNext'}/>}
            <MaloIcon name={doc ? 'file' : 'folder'} />
            {rename?.row.key === row.key ? (
              <input
                ref={(node) => {
                  if (node) node.focus();
                }}
                aria-label={t(doc ? '修改库内显示名' : '修改库内文件夹名称')}
                value={rename.value}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) =>
                  setRename({ ...rename, value: e.target.value })
                }
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (isCompositionKey(e.nativeEvent)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    saveRename();
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setRename(undefined);
                  }
                }}
                onBlur={saveRename}
              />
            ) : (
              <span className="library-row-name">
                {Array.from({ length: Math.max(0, row.depth - 1) }, (_, i) => (
                  <i
                    key={i}
                    aria-hidden="true"
                    className="library-tree-guide"
                    style={{ left: 23 + i * 16 }}
                  />
                ))}
                <span
                  title={
                    doc
                      ? (documentSourcePath(doc) ?? source ?? row.name)
                      : (row.path ?? row.name)
                  }
                  className={doc ? 'doc-open' : ''}
                >
                  {row.name}
                </span>
                {source && (
                  <small
                    className="library-source"
                    title={doc ? (documentSourcePath(doc) ?? source) : source}
                  >
                    {source}
                  </small>
                )}
                {!!doc?.tags?.length && (
                  <small className="library-tags" title={doc.tags.join(' · ')}>
                    {doc.tags.join(' · ')}
                  </small>
                )}
                {query && !source && (
                  <small>
                    {row.path ||
                      w.folders.find((f) => f.id === doc?.folderId)?.name ||
                      t('我的资料库')}
                  </small>
                )}
              </span>
            )}
            {doc?.favorite && <Star className="favorite-mark" />}
            {doc && documentHasDraft(doc) && <i className="malo-unsaved" title={t('未保存')} />}
            {doc?.missing && <small>{t('失联')}</small>}
            {doc && recent && !doc.missing && <small>{Math.round(p.positions[doc.id]?.percent ?? 0)}%</small>}
            {row.error && <Button variant="ghost" className="library-folder-error" title={row.error} aria-label={t('查看「{name}」文件夹问题', { name: row.name })}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={event => { event.stopPropagation(); onFolderIssue(row); }}><AlertCircle aria-hidden="true" /></Button>}
            {row.kind === 'root' &&
              expanded.has(row.key) &&
              !docs.some(
                (d) => d.filePath && withinRoot(d.filePath, row.path!),
              ) && (
                <small className="folder-empty">
                  {t('此文件夹中暂无支持的文档')}
                </small>
              )}
          </div>
        );
      })}
      {!rows.length && (
        <p className="library-empty">
          {t(query ? '没有匹配的文档' : '暂无文档')}
        </p>
      )}
    </div>
  );
}
