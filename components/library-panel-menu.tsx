import { isCompositionKey } from '@/lib/keyboard-composition';
import type { Dispatch, SetStateAction, ReactNode } from 'react';
import {
  FileText,
  Folder,
  FolderOpen,
  Upload,
  ClipboardPaste,
  Trash2,
  Undo2,
  Archive,
  Columns2,
  Star,
  Pencil,
  Scissors,
  ArrowRight,
  Copy,
  RefreshCw,
  Info,
} from 'lucide-react';
import { descendantIds } from '@/lib/library-workspace';
import { documentOpenLabel } from '@/lib/document-source';
import { MenuItem } from './workspace-controls';
import { CascadingMenu } from './cascading-menu';
import {
  editable,
  removable,
  libraryDestination as destination,
  type Props,
  type Row,
  type LibraryModal,
  type LibraryRemoveMode,
} from './library-panel-model';
import type { LibraryPanelMenuState } from './use-library-panel-menu';
import type { LibraryPanelOrganization } from './use-library-panel-organization';
import type { LibraryPanelRemoval } from './use-library-panel-removal';
import type { LibraryPanelSelection } from './use-library-panel-selection';

export function LibraryPanelMenu({
  p,
  sources,
  menuState,
  view,
  changeView,
  organization,
  removal,
  selection,
  setModal,
  setTargets,
  setParent,
  setName,
  setRemoveMode,
  setIncludeContents,
}: {
  sources: Map<string, string>;
  view: string;
  changeView: (id: string) => void;
  p: Pick<
    Props,
    | 'docs'
    | 'workspace'
    | 'setWorkspace'
    | 't'
    | 'busy'
    | 'bridge'
    | 'onNew'
    | 'onImport'
    | 'onOpen'
    | 'onOpenTarget'
    | 'onOpenDocuments'
    | 'openContext'
    | 'onCompare'
    | 'onRelink'
    | 'local'
    | 'onCleanupResources'
  >;
  menuState: LibraryPanelMenuState;
  organization: LibraryPanelOrganization;
  removal: LibraryPanelRemoval;
  selection: LibraryPanelSelection;
  setModal: Dispatch<SetStateAction<LibraryModal>>;
  setTargets: Dispatch<SetStateAction<Row[]>>;
  setParent: Dispatch<SetStateAction<string>>;
  setName: Dispatch<SetStateAction<string>>;
  setRemoveMode: Dispatch<SetStateAction<LibraryRemoveMode>>;
  setIncludeContents: Dispatch<SetStateAction<boolean>>;
}) {
  const { docs, workspace: w, setWorkspace, t } = p;
  const { menu, popup, closeMenu, setMenu, setReturnFocus } = menuState;
  const { beginFolder, beginRename, move, updateDocuments, pathAction } =
    organization;
  const { beginRemove } = removal;
  const { cut, setCut } = selection;
  const button = (
    label: string,
    icon: ReactNode,
    action: () => void,
    shortcut?: string,
    disabled = false,
  ) => (
    <MenuItem
      role="menuitem"
      aria-label={t(label)}
      disabled={disabled || p.busy}
      onClick={() => {
        closeMenu();
        action();
      }}
    >
      {icon}
      <span>{t(label)}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </MenuItem>
  );
  const items = menu?.rows ?? [];
  const one = items.length === 1 ? items[0] : undefined;
  const oneDocument = one?.kind === 'doc' ? docs.find(doc => doc.id === one.id) : undefined;
  const singleViewOnly = !!oneDocument?.structured || !!oneDocument?.formatSource;
  const context = p.openContext;
  const alreadyOpen = !!context && (context.left === one?.id || context.right === one?.id);
  const menuFolderScope =
    one?.kind === 'folder' && one.id
      ? descendantIds(w.folders, one.id)
      : undefined;
  const folderHasContents =
    !!menuFolderScope &&
    (menuFolderScope.size > 1 ||
      docs.some((doc) => !!doc.folderId && menuFolderScope.has(doc.folderId)));
  const docIds = items.filter((r) => r.kind === 'doc').map((r) => r.id);
  const newItems = (r?: Row) => (
    <>
      {button('新建 Markdown', <FileText />, () => p.onNew(destination(r)))}
      {button(r?.id ? '新建子文件夹' : '新建库内文件夹', <Folder />, () =>
        beginFolder(r),
      )}
      {button(r?.id ? '导入文件到此处' : '导入文件', <Upload />, () =>
        p.onImport(destination(r)),
      )}
      {button(
        '添加本地文件夹到工作区…',
        <FolderOpen />,
        () => void p.local.add(),
      )}
    </>
  );
  const sortItems = (
    <>
      {(['import', 'recent', 'name'] as const).map((sort, i) => (
        <MenuItem
          role="menuitemradio"
          aria-checked={w.sort === sort}
          key={sort}
          onClick={() => {
            setWorkspace((w) => ({ ...w, sort }));
            closeMenu();
          }}
        >
          {t(['导入顺序', '最近阅读', '文件名'][i])}
        </MenuItem>
      ))}
    </>
  );
  const sortEntry = (
    <CascadingMenu label={t('排序方式')}>{sortItems}</CascadingMenu>
  );
  return (
    <>
      {menu && (
        <div
          ref={popup}
          popover="auto"
          role="menu"
          tabIndex={-1}
          className="action-menu-popup library-menu"
          aria-label={t('资料库操作')}
          onToggle={(e) => {
            if (e.newState === 'closed') {
              setReturnFocus(true);
              setMenu(undefined);
            }
          }}
          onKeyDown={(e) => {
            if (e.defaultPrevented || isCompositionKey(e.nativeEvent)) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              closeMenu();
            }
            if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
              e.preventDefault();
              const buttons = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                  'button:not(:disabled)',
                ),
              ].filter(
                (button) => button.closest('[role="menu"]') === e.currentTarget,
              );
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              buttons[
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? buttons.length - 1
                    : (index +
                        (e.key === 'ArrowUp' ? -1 : 1) +
                        buttons.length) %
                      buttons.length
              ]?.focus();
            }
          }}
        >
          {menu.mode === 'new' ? (
            <><small className="library-menu-note">{t('目标文件夹')} · {t('我的资料库')}</small>{newItems()}</>
          ) : menu.mode === 'more' ? (
            <>
              {['tree','all','favorite','unsaved'].map((id,index) =>
                <MenuItem role="menuitemradio" aria-checked={id === view} key={id} onClick={() => {
                  closeMenu();
                  changeView(id);
                }}>{t(['文件夹','全部文档','收藏','未保存'][index])}</MenuItem>)}
              <hr />
              {sortEntry}
              <hr />
              {button(
                '恢复隐藏的本地项目…',
                <Undo2 />,
                () => setModal('restore'),
                undefined,
                !w.excludedPaths?.length,
              )}
              <hr />
              {button('备份与恢复…', <Archive />, () => setModal('backup'))}
              {p.onCleanupResources &&
                button('清理未引用资源…', <Trash2 />, p.onCleanupResources)}
              <hr />
              {button('清空我的资料库…', <Trash2 />, () => {
                setTargets([]);setRemoveMode('library');setIncludeContents(true);setModal('remove');
              },undefined,!docs.some(doc=>!doc.libraryHidden)&&!w.folders.length)}
            </>
          ) : (
            <>
              {!items.length && (
                <>
                  {newItems()}
                  <hr />
                  {button(
                    '粘贴',
                    <ClipboardPaste />,
                    () => move(cut, ''),
                    'Ctrl+V',
                    !cut.length,
                  )}
                  {sortEntry}
                </>
              )}
              {items.length>1&&<small className="library-menu-note">{t('已选')} {items.length} {t('项')}</small>}
              {items.length===2&&(()=>{
                const eligible=docIds.length===2&&docIds[0]!==docIds[1]&&docIds.every(id=>docs.some(doc=>doc.id===id&&!doc.structured&&!doc.formatSource));
                return <>
                  {button('对照阅读',<Columns2/>,()=>p.onOpenDocuments(docIds,context?.focus),undefined,!eligible)}
                  {!eligible&&<small className="library-menu-note">{t('请选择两份不同的 Markdown 或 TXT 文档。')}</small>}
                </>;
              })()}
              {one?.kind === 'doc' && (
                <>
                  {!context && button('打开', <FileText />, () => p.onOpen(one.id))}
                  {context && button(alreadyOpen ? documentOpenLabel(one.id,context,docs,sources,t) : '在当前栏打开',<FileText/>,()=>p.onOpen(one.id))}
                  {!singleViewOnly && !alreadyOpen && (
                    <>
                      {button(context ? documentOpenLabel(one.id, { ...context, focus: 'left' }, docs, sources, t) : '在左侧打开', <Columns2 />,
                        () => p.onOpenTarget(one.id, 'left'))}
                      {button(context ? documentOpenLabel(one.id, { ...context, focus: 'right' }, docs, sources, t) : '在右侧打开', <Columns2 />,
                        () => context ? p.onOpenTarget(one.id, 'right') : p.onCompare(one.id))}
                    </>
                  )}
                  {context && button('以单文档打开', <FileText />, () =>
                    p.onOpenTarget(one.id, 'single'),
                  )}
                </>
              )}
              {one?.kind === 'doc'
                ? button(
                    docs.find((d) => d.id === one.id)?.favorite
                      ? '取消收藏'
                      : '收藏文档',
                    <Star />,
                    () =>
                      updateDocuments(docIds, {
                        favorite: !docs.find((d) => d.id === one.id)?.favorite,
                      }),
                  )
                : docIds.length === items.length &&
                  !!docIds.length && (
                    <>
                      {button('全部收藏', <Star />, () =>
                        updateDocuments(docIds, { favorite: true }),
                      )}
                      {button('取消全部收藏', <Star />, () =>
                        updateDocuments(docIds, { favorite: false }),
                      )}
                    </>
                  )}
              {one?.kind === 'folder' && !one.local && (
                <>
                  <small className="library-menu-note">{t('目标文件夹')} · {one.name}</small>
                  {newItems(one)}
                  {one.id
                    ? button(
                        '清空文件夹内容…',
                        <Trash2 />,
                        () => {
                          setTargets([one]);
                          setRemoveMode('folder');
                          setIncludeContents(true);
                          setModal('remove');
                        },
                        undefined,
                        !folderHasContents,
                      )
                    : button(
                        '清空我的资料库…',
                        <Trash2 />,
                        () => {
                          setTargets([]);
                          setRemoveMode('library');
                          setIncludeContents(true);
                          setModal('remove');
                        },
                        undefined,
                        !docs.some((doc) => !doc.libraryHidden) &&
                          !w.folders.length,
                      )}
                  {button(
                    '粘贴',
                    <ClipboardPaste />,
                    () => move(cut, one.id),
                    'Ctrl+V',
                    !cut.length,
                  )}
                </>
              )}
              {one &&
                editable(items) &&
                button(one.kind === 'doc' ? '修改库内显示名' : '修改库内文件夹名称', <Pencil />, () => beginRename(one), 'F2')}
              {editable(items) &&
                button('剪切', <Scissors />, () => setCut(items), 'Ctrl+X')}
              {items.length > 0 &&
                items.every(
                  (r) => r.kind === 'doc' || (r.kind === 'folder' && !!r.id),
                ) &&
                button(
                  items.some((r) => r.local) ? '添加到我的资料库…' : '移到库内文件夹…',
                  <ArrowRight />,
                  () => {
                    setTargets(items);
                    setParent('');
                    setModal('move');
                  },
                )}
              {one?.path && p.bridge && (
                <>
                  <hr />
                  {button(
                    one.kind === 'doc'
                      ? '在资源管理器中显示'
                      : '在资源管理器中打开',
                    <FolderOpen />,
                    () =>
                      void pathAction(
                        one,
                        one.kind === 'doc' ? 'show-file' : 'show-folder',
                      ),
                  )}
                  {button(
                    one.kind === 'doc' ? '复制文件路径' : '复制文件夹路径',
                    <Copy />,
                    () => void pathAction(one, 'copy-path'),
                  )}
                </>
              )}
              {one?.kind === 'doc' &&
                p.bridge &&
                button('重新关联文件', <FolderOpen />, () =>
                  p.onRelink(one.id),
                )}
              {one?.local &&
                one.kind !== 'doc' &&
                w.roots.some((r) => r.id === one.id) &&
                button(
                  '刷新',
                  <RefreshCw />,
                  () =>
                    void p.local.refresh(
                      w.roots.find((r) => r.id === one.id)!.path,
                      true,
                    ),
                )}
              {one?.key === 'local' &&
                button(
                  '添加本地文件夹到工作区…',
                  <FolderOpen />,
                  () => void p.local.add(),
                )}
              {one?.kind === 'root' &&
                button(
                  '重新定位…',
                  <FolderOpen />,
                  () => void p.local.add(undefined, one.id),
                )}
              {removable(items) && (
                <>
                  <hr />
                  {button(
                    one?.kind === 'root'
                      ? '断开本地文件夹'
                      : one?.local
                        ? '从本地文件夹视图隐藏'
                        : items.some((item) => item.local)
                          ? '移除选中项目'
                          : '从资料库移除',
                    <Trash2 />,
                    () => beginRemove(items),
                    'Delete',
                  )}
                </>
              )}
              {one?.kind === 'doc' &&
                button('属性', <Info />, () => {
                  setTargets(items);
                  setName(
                    (docs.find((d) => d.id === one.id)?.tags ?? []).join(', '),
                  );
                  setModal('properties');
                })}
            </>
          )}
        </div>
      )}
    </>
  );
}
