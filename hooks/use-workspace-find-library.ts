import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { textFingerprint } from '@/lib/annotations';
import type { ReaderDocument } from '@/lib/documents';
import { descendantIds, withinRoot } from '@/lib/library-workspace';
import {
  DEFAULT_MATCH_OPTIONS,
  type TargetSearchResult,
} from '@/lib/compact-search';
import type { WorkspaceProps } from '@/components/workspace-find-types';
import type { WorkspaceFindSession } from './use-workspace-find-session';
import { findAdapterKey, findDestination, reportFindNavigation, type WorkspaceFindAdapters } from './use-workspace-find-adapters';
import type { WorkspaceFindReturn } from './use-workspace-find-return';

function resultVersion(doc:ReaderDocument|undefined) {
  if(!doc||doc.unloaded)return '';
  return JSON.stringify([doc.name,doc.fileVersion,doc.association?.generation,doc.formatSource?.source.byteVersion,
    doc.structured?.revision, doc.structured||doc.formatSource?null:textFingerprint(doc.draft??doc.content)]);
}

// Library search is an independent query and a cancellable, on-demand read session.
export function useWorkspaceFindLibrary(
  props: WorkspaceProps,
  sessionState: WorkspaceFindSession,
  registry: WorkspaceFindAdapters,
  readingReturn: WorkspaceFindReturn,
) {
  const { docs, folders, libraryScopeKey, onLoadLibrary, onOpenDocument, t } = props;
  const {
    session,
    clearNotice,
    setReplaceStatus,
    setMenu,
    libraryInput,
    input,
    setCurrent,
  } = sessionState;
  const { adapters } = registry;
  const [library, setLibrary] = useState(false),
    [libraryQuery, setLibraryQuery] = useState(''),
    [libraryOptions, setLibraryOptions] = useState({
      ...DEFAULT_MATCH_OPTIONS,
    });
  const [libraryLoading, setLibraryLoading] = useState(false),
    [folder, setFolder] = useState(''),
    [favorites, setFavorites] = useState(false),
    [libraryObject, setLibraryObject] = useState<'body' | 'filename' | 'both'>(
      'body',
    ),
    [sort, setSort] = useState('recent');
  const [libraryFailures, setLibraryFailures] = useState<string[]>([]),
    [loadRequest, setLoadRequest] = useState(0),
    [visibleResults, setVisibleResults] = useState(40);
  const libraryRead = useRef<AbortController | null>(null);
  const [failedIds,setFailedIds]=useState<string[]>([]);
  const [libraryInitial, setLibraryInitial] = useState(0);
  const [rangeRequest, setRangeRequest] = useState<{ sourceId: string; byteVersion: string; query: string }>();
  const filtered = useMemo(() => {
    if (!library) return [];
    const ids = folder.startsWith('folder:') ? descendantIds(folders, folder.slice(7)) : null;
    return docs.filter(doc => (!favorites || doc.favorite) && (!folder ||
      (ids ? ids.has(doc.folderId ?? '') : !!doc.filePath&&withinRoot(doc.filePath,folder.slice(5)))));
  }, [docs, folders, folder, favorites, library]);
  // Loading updates docs. Restart only for an explicit scope change, not for
  // each completed batch of the current request.
  const scope = useRef(filtered);
  useLayoutEffect(() => { scope.current = filtered; }, [filtered]);
  const resultsRef = useRef<HTMLDivElement>(null);
  // One lightweight cursor survives long reading detours. Never retain results
  // or document text, and invalidate it on a different search or removed file.
  const searchKey = useMemo(() => JSON.stringify([libraryQuery, libraryOptions, folder, favorites, libraryObject, sort,libraryScopeKey]),
    [libraryQuery, libraryOptions, folder, favorites, libraryObject, sort,libraryScopeKey]);
  const [cursor, setCursor] = useState<{ top: number; key: string; omitted: boolean; documentId: string; searchKey: string; version:string } | null>(null);
  if (cursor && (cursor.searchKey !== searchKey || !docs.some(doc => doc.id === cursor.documentId))) setCursor(null);
  const restoreScroll = useRef(false);
  const cursorDoc=cursor&&library ? docs.find(doc=>doc.id===cursor.documentId):undefined;
  const changed=useMemo(()=>!!cursor&&!!cursorDoc&&resultVersion(cursorDoc)!==cursor.version,[cursor,cursorDoc]);
  const needsBody=libraryObject!=='filename'&&!!libraryQuery.trim();
  const generation = useRef(0);
  const revealFrame = useRef(0);
  const finishReveal = useRef<(() => void) | null>(null);
  const cancelReveal = () => {
    generation.current++;
    cancelAnimationFrame(revealFrame.current);
    finishReveal.current?.();
    finishReveal.current = null;
  };
  useEffect(() => () => { generation.current++; cancelAnimationFrame(revealFrame.current); }, []);
  useEffect(() => {
    generation.current++;
    cancelAnimationFrame(revealFrame.current);
    finishReveal.current?.();
    finishReveal.current = null;
  }, [libraryQuery, libraryOptions, folder, favorites, libraryObject, sort,libraryScopeKey]);
  useEffect(() => {
    const interrupt = () => {
      if (!finishReveal.current) return;
      generation.current++;
      cancelAnimationFrame(revealFrame.current);
      finishReveal.current();
      finishReveal.current = null;
    };
    for (const name of ['wheel', 'pointerdown', 'keydown', 'touchstart']) document.addEventListener(name, interrupt, { capture: true, passive: true });
    return () => { for (const name of ['wheel', 'pointerdown', 'keydown', 'touchstart']) document.removeEventListener(name, interrupt, true); };
  }, []);

  useEffect(() => {
    if (!library || !onLoadLibrary) return;
    const controller = new AbortController();
    libraryRead.current = controller;
    const selected = new Set(scope.current.filter(doc => doc.unloaded).map(doc => doc.id));
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setLibraryInitial(selected.size);
      setLibraryFailures([]);
      setFailedIds([]);
      if (!selected.size || !needsBody) return;
      setLibraryLoading(true);
      return onLoadLibrary(controller.signal, selected);
    })
      .then(
        (summary) => {
          if (!controller.signal.aborted) {
            setLibraryFailures(summary?.failed ?? []);
            setFailedIds(summary?.failedIds??[]);
          }
        },
        () => {
          if (!controller.signal.aborted)
            setLibraryFailures([t('读取未完成，请重试')]);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLibraryLoading(false);
      });
    return () => {
      controller.abort();
      libraryRead.current = null;
    };
  }, [library, onLoadLibrary, loadRequest, t, favorites, folder, libraryObject, needsBody, libraryScopeKey]);
  const enterLibrary = (fromNames?:string) => {
    cancelReveal();
    restoreScroll.current = false;
    setCursor(null);
    clearNotice();
    setReplaceStatus('');
    setLibraryInitial(docs.filter((doc) => doc.unloaded).length);
    setLibraryFailures([]);
    setVisibleResults(40);
    setLibraryLoading(!!onLoadLibrary);
    setLibraryQuery(fromNames??session.query);
    if(fromNames!==undefined){setFolder('');setFavorites(false);setLibraryObject('body');}
    setLibraryOptions(fromNames!==undefined?DEFAULT_MATCH_OPTIONS:{ ...session.options, regexp: false });
    setLibrary(true);
    setMenu(null);
    requestAnimationFrame(() => libraryInput.current?.focus());
  };

  const leaveLibrary = () => {
    cancelReveal();
    setLibrary(false);
    setMenu(null);
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };

  const resumeLibrary = () => {
    cancelReveal();
    if (!cursor) {
      enterLibrary();
      return;
    }
    restoreScroll.current = true;
    setLibraryLoading(!!onLoadLibrary);
    setLibrary(true);
    setMenu(null);
  };
  const restoreResults = () => {
    if (!restoreScroll.current || !cursor) return;
    if(changed){restoreScroll.current=false;libraryInput.current?.focus();return;}
    const viewport = resultsRef.current;
    if (!viewport) return;
    const attribute = cursor.omitted ? 'data-library-omission' : 'data-library-result';
    const target = viewport.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(cursor.key)}"]`);
    const details = target?.closest('details');
    if (details) details.open = true;
    viewport.scrollTop = cursor.top;
    if (target) {
      target.focus({ preventScroll: true });
      const row = target.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
      if (row.bottom > bounds.bottom || row.top < bounds.top)
        target.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    restoreScroll.current = false;
  };
  const openLibraryResult = async (item: TargetSearchResult | { object: 'epub'; documentId: string; id: string }, index: number) => {
    cancelReveal();
    const token = generation.current;
    const viewport = resultsRef.current;
    const omitted = item.object === 'epub';
    setCursor({ top: viewport?.scrollTop ?? 0, omitted, key: omitted ? item.id : `${item.id}:${index}`,
      documentId: item.documentId, searchKey,version:resultVersion(filtered.find(doc=>doc.id===item.documentId)) });
    const { viewId, side } = findDestination(props, item.documentId, sessionState.viewId);
    readingReturn.beginResult(sessionState.focusedId, session.object,searchKey,libraryQuery);
    finishReveal.current = () => { readingReturn.endResult(); finishReveal.current = null; };
    let ok: boolean;
    try { ok = await onOpenDocument(item.documentId, side); }
    catch {
      if (token === generation.current) { finishReveal.current?.(); sessionState.showNotice(t('内容尚未就绪，请返回搜索结果重试')); }
      return;
    }
    if (token !== generation.current) return;
    if (!ok) { finishReveal.current?.(); return; }
    const next = {
      query: libraryQuery,
      options: { ...libraryOptions, regexp: false },
      object: 'body' as const,
    };
    sessionState.adoptLibraryResult(item.documentId, viewId, next);
    setLibrary(false);
    if (item.object === 'epub') {
      const source = filtered.find(doc => doc.id === item.documentId)?.formatSource?.source;
      if (source) setRangeRequest({ sourceId: source.sourceId, byteVersion: source.byteVersion, query: libraryQuery });
    }
    if (item.object === 'filename' || item.object === 'epub') { finishReveal.current?.(); return; }
    const match = item.matches[index];
    const deadline = performance.now() + 1500;
    const reveal = () => {
      if (token !== generation.current) return;
      const key = findAdapterKey(item.documentId, viewId, 'body');
      const adapter = adapters.get(key);
      const view = adapter?.view?.();
      if (adapter && view?.clientHeight && view.getClientRects().length && adapter.text() === item.text) {
        reportFindNavigation(adapter);
        adapter.reveal(match, false);
        setCurrent({ id: key, index, from: match.from });
        finishReveal.current?.();
      } else if (performance.now() < deadline) revealFrame.current = requestAnimationFrame(reveal);
      else {
        finishReveal.current?.();
        sessionState.showNotice(t(adapter && adapter.text() !== item.text ? '内容已变化，请返回搜索结果重新选择' : '内容尚未就绪，请返回搜索结果重试'));
      }
    };
    revealFrame.current = requestAnimationFrame(reveal);
  };

  const cancelRead = () => {
    libraryRead.current?.abort();
    setLibraryLoading(false);
  };
  const retryRead = () => {
    setLibraryLoading(true);
    setLoadRequest((value) => value + 1);
  };
  return {
    filtered,
    rangeRequest,
    setRangeRequest,
    library,
    libraryQuery,
    setLibraryQuery,
    libraryOptions,
    setLibraryOptions,
    libraryLoading,
    folder,
    setFolder,
    favorites,
    setFavorites,
    libraryObject,
    setLibraryObject,
    sort,
    setSort,
    libraryFailures,
    failedIds,
    changed,
    needsBody,
    libraryInitial,
    visibleResults,
    setVisibleResults,
    enterLibrary,
    leaveLibrary,
    openLibraryResult,
    cancelRead,
    retryRead,
    resultsRef,
    restoreResults,
    canResume: !!cursor,
    resumeLibrary,
  };
}
export type WorkspaceFindLibrary = ReturnType<typeof useWorkspaceFindLibrary>;
