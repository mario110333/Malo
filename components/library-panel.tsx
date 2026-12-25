import { isCompositionKey } from '@/lib/keyboard-composition';
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { LibraryLookupContext } from './workspace-find-context';
import { X } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { documentSourceLabels } from '@/lib/document-source';
import {
  buildLibraryRows,
  type LibraryPanelProps as Props,
  type Row,
  type LibraryModal,
  type LibraryRename,
  type LibraryRemoveMode,
} from './library-panel-model';
import { useLibraryPanelFeedback } from './use-library-panel-feedback';
import { useLibraryPanelSelection } from './use-library-panel-selection';
import { useLibraryPanelMenu } from './use-library-panel-menu';
import { useLibraryPanelOrganization } from './use-library-panel-organization';
import { useLibraryPanelRemoval } from './use-library-panel-removal';
import { LibraryPanelTree } from './library-panel-tree';
import { LibraryPanelMenu } from './library-panel-menu';
import { LibraryPanelDialogs } from './library-panel-dialogs';
import '../app/library-cleanup.css';


export function LibraryPanel(p: Props) {
  'use no memo'; // Native popovers, drag payloads and focus coordinate imperative state.
  const { docs, workspace: w, t } = p;
  const findBody=useContext(LibraryLookupContext);
  const sources = useMemo(() => documentSourceLabels(docs, t), [docs, t]);
  const [searchText, setSearchText] = useState('');
  // Ignore whitespace-only input without trimming a meaningful filename query.
  const query = searchText.trim() ? searchText : '';
  const [view, setView] = useState('tree');
  const [rename, setRename] = useState<LibraryRename>();
  const [modal, setModal] = useState<LibraryModal>(null);
  const [removeMode, setRemoveMode] = useState<LibraryRemoveMode>('selected');
  const [targets, setTargets] = useState<Row[]>([]);
  const [parent, setParent] = useState('');
  const [name, setName] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [includeContents, setIncludeContents] = useState(false);
  const feedbackState = useLibraryPanelFeedback(p);
  const { feedback, setFeedback, undo, setUndo, undoNow, removeBusy } = feedbackState;
  const organizationCommitted = useEffectEvent((notice: NonNullable<Props['organizationNotice']>) => feedbackState.remember(notice.run, notice.message));
  useEffect(() => { if (p.organizationNotice) organizationCommitted(p.organizationNotice); }, [p.organizationNotice]);
  // Reading progress updates the visible percentages, but only recent order
  // and membership depend on it. Opening a panel should not rebuild its tree.
  const recent = view === 'recent' && !query;
  const positions = recent || w.sort === 'recent' ? p.positions : undefined;
  const currentId = recent ? p.currentId : undefined;
  const { left, right, focus } = recent && p.openContext ? p.openContext : {};
  const { rows, expanded } = useMemo(() => buildLibraryRows({
    docs,
    workspace: w,
    positions: positions ?? {},
    currentId,
    openContext: left && right && focus ? { left, right, focus } : undefined,
    t,
    query,
    view,
  }), [docs, w, positions, currentId, left, right, focus, t, query, view]);
  const selection = useLibraryPanelSelection({
    p,
    rows,
    query,
    view,
    isBlocked: () =>
      p.busy ||
      feedbackState.removeBusy ||
      !!modal ||
      !!menuState.menu ||
      !!rename,
    move: (items, folder) => organization.move(items, folder),
    beginRemove: (items) => removal.beginRemove(items),
    beginRename: (row) => organization.beginRename(row),
    undoNow,
    setFeedback,
  });
  const { setSelected } = selection;
  const menuState = useLibraryPanelMenu({ rows, selection, modal, rename });
  const { menu, openMenu, closeMenu } = menuState;
  const organization = useLibraryPanelOrganization({
    p,
    feedback: feedbackState,
    menuState,
    rename,
    setRename,
    setCut: selection.setCut,
    setParent,
    setName,
    setModal,
    name,
    parent,
  });
  const { pathIssue, setPathIssue } = organization;
  const removal = useLibraryPanelRemoval({
    p,
    feedback: feedbackState,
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
  });
  return (
    <div className="library-explorer">
      <div className="panel-head">
        <strong title={p.openTarget ? t(p.openTarget === 'left' ? '打开到：左侧' : '打开到：右侧') : undefined}>{t('资料库')}</strong>
        <div className="library-head-actions">
          <button
            title={t('新建或添加')}
            aria-label={t('新建或添加')}
            onClick={(e) => {
              if (menu?.mode === 'new') {
                closeMenu();
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              openMenu(
                {
                  x: rect.left,
                  y: rect.bottom + 5,
                  rows: [],
                  mode: 'new',
                },
                e.currentTarget,
              );
            }}
          >
            <MaloIcon name="add"/>
          </button>
          <button
            title={t('更多资料库操作')}
            aria-label={t('更多资料库操作')}
            onClick={(e) => {
              if (menu?.mode === 'more') {
                closeMenu();
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              openMenu(
                {
                  x: rect.left,
                  y: rect.bottom + 5,
                  rows: [],
                  mode: 'more',
                },
                e.currentTarget,
              );
            }}
          >
            <MaloIcon name="more"/>
          </button>
          {p.collapse}
        </div>
      </div>

      <div className="input-icon library-search">
        <MaloIcon name="search" />
        <input
          ref={searchInput}
          aria-label={t('搜索文档')}
          placeholder={t('搜索资料')}
          value={searchText}
          onChange={(e) => {
            setSearchText(e.target.value);
            selection.clearSelection();
          }}
          onKeyDown={e => {
            if (isCompositionKey(e.nativeEvent) || p.busy || !rows.length) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              selection.focusResults();
            }
            if (e.key === 'Enter' && query && rows[0].kind === 'doc') {
              e.preventDefault();
              p.onOpen(rows[0].id);
            }
          }}
        />
        {searchText && (
          <button aria-label={t('清除搜索')} onClick={() => {
            selection.returnToRows();
            setSearchText('');
            selection.clearSelection();
            searchInput.current?.focus();
          }}>
            <X />
          </button>
        )}
        <button type="button" aria-label={t('AI 查找')} title={t('问所选资料')} aria-haspopup="dialog"
          onClick={p.onChooseMaterials} disabled={!p.onChooseMaterials || p.busy}>
          <MaloIcon name="searchAI" />
        </button>
      </div>
      {query&&findBody&&<button className="library-in-text" disabled={p.busy} onClick={()=>findBody(query)}>
        <MaloIcon name="find"/><span>{t('搜资料库正文')}</span><small>{query}</small>
      </button>}
      {view !== 'tree' && (
        <button
          className="library-back"
          onClick={() => {
            selection.returnToRows();
            setView('tree');
            setSearchText('');
            selection.clearSelection();
            searchInput.current?.focus();

          }}
        >
          {t('返回文件夹')}
        </button>
      )}
      <LibraryPanelTree
        p={p}
        rows={rows}
        expanded={expanded}
        query={query}
        recent={recent}
        sources={sources}
        selection={selection}
        menuState={menuState}
        organization={organization}
        rename={rename}
        setRename={setRename}
        onFolderIssue={row => { setTargets([row]); setModal('folder-error'); }}
      />
      {Object.entries(p.local.activity).map(([path, count]) => (
        <div className="library-status" key={path}>
          <span title={path}>
            {t('正在扫描，已发现 {n} 篇文档', { n: count })}
          </span>
          <button onClick={() => void p.local.cancel(path)}>{t('取消')}</button>
        </div>
      ))}
      {(feedback || p.local.message || undo) && (
        <output className="library-status" data-import={p.local.importResult ? '' : undefined}>
          <span>{p.local.importResult ? p.local.message : feedback || p.local.message || t('可撤销上一步操作')}</span>
          {pathIssue?.kind === 'doc' && p.local.message && (
            <button
              onClick={() => {
                p.onRelink(pathIssue.id);
                p.local.dismiss();
                setPathIssue(undefined);
              }}
            >
              {t('重新关联文件')}
            </button>
          )}
          {undo && (
            <button title={t('撤销')} aria-label={t('撤销')} disabled={removeBusy} onClick={undoNow}>
              <MaloIcon name="undo" />
            </button>
          )}
          {(p.local.details.length > 0 || p.local.importResult) && (
            <button onClick={() => p.local.importResult ? p.local.showReport(p.local.importResult.id) : setModal('details')}>{t('查看详情')}</button>
          )}
          <button
            aria-label={t('关闭')}
            onClick={() => {
              setFeedback('');
              setUndo(undefined);
              p.local.dismiss();
            }}
          >
            <X />
          </button>
        </output>
      )}
      <LibraryPanelMenu
        view={query && view === 'recent' ? 'all' : view}
        changeView={id => {
          if (id === 'tree') selection.returnToRows();
          if (id === 'recent' || id === 'tree') setSearchText('');
          setView(id);

          setSelected([]);
        }}
        sources={sources}
        p={p}
        menuState={menuState}
        organization={organization}
        removal={removal}
        selection={selection}
        setModal={setModal}
        setTargets={setTargets}
        setParent={setParent}
        setName={setName}
        setRemoveMode={setRemoveMode}
        setIncludeContents={setIncludeContents}
      />
      <LibraryPanelDialogs
        p={p}
        modal={modal}
        setModal={setModal}
        removeMode={removeMode}
        targets={targets}
        parent={parent}
        setParent={setParent}
        name={name}
        setName={setName}
        includeContents={includeContents}
        setIncludeContents={setIncludeContents}
        sources={sources}
        organization={organization}
        removal={removal}
        removeBusy={feedbackState.removeBusy}
      />
    </div>
  );
}
