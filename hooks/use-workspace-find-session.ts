import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { DEFAULT_MATCH_OPTIONS } from '@/lib/compact-search';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import { findAdapterKey, findViewId } from './use-workspace-find-adapters';
import type {
  CurrentFindMatch,
  FindSide,
  ObjectKind,
  Session,
  WorkspaceProps,
} from '@/components/workspace-find-types';

function freshSession(): Session {
  return { query: '', options: { ...DEFAULT_MATCH_OPTIONS }, object: 'body' };
}

// The shared bar borrows a view's query, never its editing focus.
export function useWorkspaceFindSession({
  currentId,
  currentSide,
  compare,
  leftId,
  rightId,
  leftViewId = 'left',
  rightViewId = 'right',
  t,
}: WorkspaceProps) {
  const currentView = !compare ? 'single'
    : (currentSide ? currentSide === 'right' : currentId === rightId && currentId !== leftId)
      ? rightViewId : leftViewId;
  const sessions = useRef(new Map<string, Session>());
  const remember = useCallback((id: string, value: Session) => {
    sessions.current.delete(id);
    sessions.current.set(id, value);
    if (sessions.current.size > 32) sessions.current.delete(sessions.current.keys().next().value!);
  }, []);
  const [target, setTarget] = useState({ id: currentId, viewId: currentView });
  const { id: focusedId, viewId } = target;
  const key = JSON.stringify([focusedId, viewId]);
  const side: FindSide = !compare ? 'single' : viewId === rightViewId ? 'right' : 'left';
  const [expanded, setExpanded] = useState(false),
    [both, setBoth] = useState(false);
  const scope = !compare ? 'focused' : both ? 'both' : side;
  const [session, setSession] = useState<Session>(freshSession);
  const [menu, setMenu] = useState<
    'scope' | 'options' | 'results' | 'replace' | 'object' | null
  >(null);
  const [current, setCurrent] = useState<CurrentFindMatch | null>(null);

  const [composing, setComposing] = useState(false);
  const [replacement, setReplacement] = useState(''),
    [replaceStatus, setReplaceStatus] = useState('');
  const {
    message: notice,
    show: showNotice,
    clear: clearNotice,
    ref: noticeRef,
  } = useTransientNotice();

  const input = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    libraryInput = useRef<HTMLInputElement>(null),
    returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    trigger.current = document.querySelector<HTMLButtonElement>('[data-find-side="' + side + '"]');
  }, [side, focusedId, viewId, expanded]);
  const active = useRef({ focusedId, viewId, session, expanded, both });
  useLayoutEffect(() => {
    active.current = { focusedId, viewId, session, expanded, both };
  }, [focusedId, viewId, session, expanded, both]);
  const registerSource = useCallback((id: string, view: string) => {
    if (id !== active.current.focusedId || view !== active.current.viewId) return;
    setSession((previous) => {
      const next = { ...previous, object: 'source' as const };
      remember(JSON.stringify([id, view]), next);
      return next;
    });
  }, [remember]);
  const setScope = (value: 'focused' | 'left' | 'right' | 'both') => {
    input.current?.focus({ preventScroll: true });
    setBoth(value === 'both');
    if (value !== 'left' && value !== 'right') return;
    const id = value === 'left' ? leftId : rightId;
    const view = value === 'left' ? leftViewId : rightViewId;
    if (!id || (id === focusedId && view === viewId)) return;
    clearNotice();
    setReplaceStatus('');
    setTarget({ id, viewId: view });
    setSession(sessions.current.get(JSON.stringify([id, view])) ?? freshSession());
    returnFocus.current = trigger.current;
  };
  const update = (patch: Partial<Session>) => {
    clearNotice();
    setReplaceStatus('');
    if (patch.query !== undefined || patch.object !== undefined)
      setCurrent(null);
    if (patch.object !== undefined) {
      if (patch.object === 'body' && session.options.regexp)
        showNotice(t('正文使用字面查找，源码正则已保留'));
      document.dispatchEvent(
        new CustomEvent('workspace-find-object', {
          detail: { documentId: focusedId, object: patch.object, side, viewId },
        }),
      );
    }
    setSession((previous) => {
      const next = { ...previous, ...patch };
      remember(key, next);
      return next;
    });
  };
  const open = useCallback(
    (id?: string, object?: ObjectKind, selected?: string, origin?: HTMLElement) => {
      const nextId = id || active.current.focusedId || currentId;
      if (!nextId) return;
      const launcher = origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      const pane = launcher?.closest<HTMLElement>('.compare-pane');
      const nextView = pane?.dataset.findDocument === nextId ? findViewId(pane)
        : nextId === active.current.focusedId ? active.current.viewId : currentView;
      const nextKey = JSON.stringify([nextId, nextView]);
      clearNotice();
      setReplaceStatus('');
      const previous = sessions.current.get(nextKey) ?? freshSession();
      const next = { ...previous, object: object ?? previous.object };
      if (selected && !selected.includes('\n') && selected.length <= 300)
        next.query = selected;
      remember(nextKey, next);
      setTarget({ id: nextId, viewId: nextView });
      if (pane || !active.current.expanded) setBoth(false);
      setSession(next);
      setExpanded(true);
      if (
        !active.current.expanded ||
        active.current.focusedId !== nextId ||
        active.current.viewId !== nextView ||
        active.current.session.object !== next.object ||
        active.current.session.query !== next.query
      )
        setCurrent(null);
      if (!launcher?.closest('.compact-find') || launcher === trigger.current)
        returnFocus.current = launcher;
      requestAnimationFrame(() => {
        if (!active.current.expanded || active.current.viewId !== nextView || document.querySelector('dialog:modal')) return;
        input.current?.focus({ preventScroll: true });
        input.current?.select();
      });
    },
    [currentId, currentView, clearNotice, remember],
  );
  const close = useCallback(() => {
    window.dispatchEvent(new Event('malo-chapter-navigation-end'));
    clearNotice();
    setReplaceStatus('');
    setMenu(null);
    setExpanded(false);
    setComposing(false);
    setCurrent(null);
    setSession((previous) => ({ ...previous, query: '' }));
    const origin = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      if (active.current.expanded || document.querySelector('dialog:modal')) return;
      for (const target of [origin, trigger.current]) {
        const pane = target?.closest<HTMLElement>('[data-find-document]');
        if (
          !target?.isConnected ||
          (pane && (pane.dataset.findDocument !== active.current.focusedId || findViewId(pane) !== active.current.viewId)) ||
          !target.getClientRects().length ||
          getComputedStyle(target).visibility !== 'visible' ||
          target.matches(':disabled') ||
          target.closest('[inert]')
        )
          continue;
        target.focus({ preventScroll: true });
        if (document.activeElement === target) break;
      }
    });
  }, [clearNotice]);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) {
        clearNotice();
        setReplaceStatus('');
        if (!compare) setBoth(false);
        if (active.current.focusedId === currentId && active.current.viewId === currentView) return;
        setTarget({ id: currentId, viewId: currentView });
        if (!compare || !active.current.both) {
          setSession(sessions.current.get(JSON.stringify([currentId, currentView])) ?? freshSession());
          setCurrent(null);
        }
      }
    });
    return () => {
      live = false;
    };
  }, [currentId, currentView, compare, clearNotice]);

  const adoptLibraryResult = (id: string, view: string, next: Session) => {
    remember(JSON.stringify([id, view]), next);
    setTarget({ id, viewId: view });
    setBoth(false);
    setSession(next);
    setExpanded(true);
    setMenu(null);
    setCurrent(null);
  };
  return {
    focusedId,
    viewId,
    side,
    adapterKey: findAdapterKey(focusedId, viewId, session.object),
    expanded,
    scope,
    setScope,
    session,
    setSession,
    menu,
    setMenu,
    current,
    setCurrent,
    composing,
    setComposing,
    replacement,
    setReplacement,
    replaceStatus,
    setReplaceStatus,
    notice,
    showNotice,
    clearNotice,
    noticeRef,
    input,
    libraryInput,
    active,
    registerSource,
    update,
    open,
    close,
    adoptLibraryResult,
  };
}

export type WorkspaceFindSession = ReturnType<typeof useWorkspaceFindSession>;

export function useWorkspaceFindSourceFallback(
  sourceAvailable: boolean,
  state: WorkspaceFindSession,
  t: WorkspaceProps['t'],
) {
  const { session, focusedId, active, setSession, showNotice } = state;
  useEffect(() => {
    let live = true;
    if (session.object === 'source' && !sourceAvailable)
      queueMicrotask(() => {
        if (live) {
          if (active.current.expanded) showNotice(t('已切换为正文查找'));
          setSession((previous) => ({ ...previous, object: 'body' }));
        }
      });
    return () => {
      live = false;
    };
  }, [
    sourceAvailable,
    focusedId,
    session.object,
    t,
    showNotice,
    active,
    setSession,
  ]);
}
