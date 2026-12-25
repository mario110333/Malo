import { MaloIcon } from './malo-icon';
import { useContext, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { FindContext, FindBarContext, RangeFindContext, LibraryLookupContext } from './workspace-find-context';
import { WorkspaceFindBar } from './workspace-find-bar';
import { WorkspaceFindLibraryPanel } from './workspace-find-library-panel';
import type { WorkspaceProps } from './workspace-find-types';
import {
  useWorkspaceFindSession,
  useWorkspaceFindSourceFallback,
} from '@/hooks/use-workspace-find-session';
import { findAdapterKey, useWorkspaceFindAdapters } from '@/hooks/use-workspace-find-adapters';
import { useWorkspaceFindLibrary } from '@/hooks/use-workspace-find-library';
import { useWorkspaceFindSearch } from '@/hooks/use-workspace-find-search';
import { useWorkspaceFindNavigation } from '@/hooks/use-workspace-find-navigation';
import { useWorkspaceFindInteractions } from '@/hooks/use-workspace-find-interactions';
import { useBodyFindTarget } from '@/hooks/use-workspace-find-body';
import { useWorkspaceFindReturn } from '@/hooks/use-workspace-find-return';

export { useWorkspaceFind } from './workspace-find-context';
export { useBodyFindTarget } from '@/hooks/use-workspace-find-body';
export type { SourceFindAdapter } from './workspace-find-types';

export function BodyFindRegistration(props: {
  elementRef: { current: HTMLElement | null };
  documentId: string;
  version: string;
  enabled: boolean;
  beforeReveal?: () => void;
}) {
  useBodyFindTarget(
    props.elementRef,
    props.documentId,
    props.version,
    props.enabled,
    props.beforeReveal,
  );
  return null;
}

export function WorkspaceFindProvider(props: WorkspaceProps) {
  const {
    docs,
    currentId,
    compare,
    leftId,
    rightId,
    floating = false,
    t,
    children,
  } = props;
  const state = useWorkspaceFindSession(props);
  const registry = useWorkspaceFindAdapters(state.registerSource);
  const readingReturn = useWorkspaceFindReturn(props, registry, state);
  const libraryState = useWorkspaceFindLibrary(props, state, registry, readingReturn);
  const search = useWorkspaceFindSearch(props, state, registry, libraryState);
  const sourceAvailable = registry.adapters.has(findAdapterKey(state.focusedId, state.viewId, 'source'));
  const sourceLocked = !!docs.find((doc) => doc.id === state.focusedId)?.locked;
  useWorkspaceFindSourceFallback(sourceAvailable, state, t);
  const navigation = useWorkspaceFindNavigation(
    state,
    registry,
    search,
    libraryState.library,
    sourceLocked,
    t,
  );
  const layout = useWorkspaceFindInteractions(
    state,
    registry,
    libraryState,
    navigation,
    search.query,
    floating,
  );
  const { register, refresh } = registry;
  const { open, focusedId, expanded } = state;
  const sharedId = compare && leftId === rightId ? leftId : undefined;
  const { rangeRequest, setRangeRequest } = libraryState;
  const range = useMemo(() => ({
    query: expanded ? state.session.query : '', request: rangeRequest, consume: () => setRangeRequest(undefined),
  }), [expanded, state.session.query, rangeRequest, setRangeRequest]);
  const context = useMemo(
    () => ({
      register,
      refresh,
      open,
      side:state.side,
      close:state.close,
      focusedId,
      sharedId,
      expanded,
      object: state.session.object,
    }),
    [register, refresh, open, focusedId, sharedId, expanded, state.session.object, state.side, state.close],
  );

  const bar = (
    <WorkspaceFindBar
      docs={docs}
      currentId={currentId}
      compare={compare}
      floating={floating}
      t={t}
      state={state}
      libraryState={libraryState}
      search={search}
      navigation={navigation}
      layout={layout}
      sourceAvailable={sourceAvailable}
      originalAvailable={registry.adapters.has(findAdapterKey(focusedId, state.viewId, 'original'))}
      coverage={state.session.object === 'original' ? registry.adapters.get(state.adapterKey)?.coverage
        : docs.find(doc => doc.id === state.focusedId)?.structured ? t('校订稿：搜索当前工作稿；原件需切换搜索对象')
        : registry.adapters.get(state.adapterKey)?.coverage}
      sourceLocked={sourceLocked}
      readingReturn={readingReturn}
    />
  );
  const portalRoot = libraryState.library
    ? document.querySelector('.reader-shell')
    : null;
  return (
    <FindContext.Provider value={context}>
      <FindBarContext.Provider value={bar}>
        <LibraryLookupContext.Provider value={libraryState.enterLibrary}>
          <RangeFindContext.Provider value={range}>{children}</RangeFindContext.Provider>
        </LibraryLookupContext.Provider>
        {portalRoot
          ? createPortal(
              <WorkspaceFindLibraryPanel
                docs={docs}
                folders={props.folders}
                t={t}
                state={state}
                libraryState={libraryState}
                search={search}
              />,
              portalRoot,
            )
          : null}
      </FindBarContext.Provider>
    </FindContext.Provider>
  );
}
export function FindHere({ id, side = 'single', original, t }: {
  id:string; original?:boolean; side?: 'single'|'left'|'right'; t: (key:string)=>string;
}) {
  const find = useContext(FindContext);
  if (!find) return null;
  const expanded = find.expanded && find.focusedId === id && find.side === side;
  return <button type="button" data-find-side={side} className="find-icon find-here"
    id={find.side === side ? 'workspace-find-trigger' : 'workspace-find-'+side}
    aria-label={t('搜索本文内容')} title={t('搜索本文内容') + '  Ctrl+F'} aria-expanded={expanded}
    aria-controls="workspace-find-controls"
    onMouseDown={event => event.preventDefault()}
    onClick={event => {
      if (expanded) { find.close(); return; }
      const pane = event.currentTarget.closest('.compare-pane,.reading-stage');
      const selection = getSelection();
      const text = selection && !selection.isCollapsed && pane?.contains(selection.anchorNode)
        && pane.contains(selection.focusNode) && selection.anchorNode?.parentElement?.closest('.reader-scroll')
        ? selection.toString() : undefined;
      const source = pane?.querySelector('.cm-editor');
      find.open(id,original ? 'original' : source && !text ? 'source' : undefined,text,event.currentTarget);
    }}>
    <MaloIcon name="find" />{original && <span>{t('查找')}</span>}
  </button>;
}

export function CompactFindBar() {
  return useContext(FindBarContext);
}
