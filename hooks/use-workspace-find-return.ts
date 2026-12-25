import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FindLocation, ObjectKind, WorkspaceProps } from '@/components/workspace-find-types';
import { findAdapterKey, findDestination, type WorkspaceFindAdapters } from './use-workspace-find-adapters';
import type { WorkspaceFindSession } from './use-workspace-find-session';

type ReturnPoint = { id: string; object: ObjectKind; viewId: string; location: FindLocation };

// A search origin survives later hits, footnotes and in-page jumps. Keep only anchors, never document text.
export function useWorkspaceFindReturn(props: WorkspaceProps, registry: WorkspaceFindAdapters, session: WorkspaceFindSession) {
  const [point, setPoint] = useState<ReturnPoint | null>(null);
  const pointRef = useRef(point);
  const [origin,setOrigin]=useState<ReturnPoint|null>(null);
  const searchKey=useRef('');
  const libraryQuery=useRef<string|undefined>(undefined);
  const hold = useRef(false);
  const saveOrigin = useCallback((id:string,object:ObjectKind,viewId:string,key:string,query?:string)=>{
    if (hold.current || key===searchKey.current) return;
    const location=registry.adapters.get(findAdapterKey(id,viewId,object))?.capture?.();
    if(!location)return;
    searchKey.current=key;
    libraryQuery.current=query;
    setOrigin({id,object,viewId,location});
    pointRef.current=null;
    setPoint(null);
  },[registry.adapters]);
  if (origin && !props.docs.some(doc => doc.id === origin.id)) setOrigin(null);
  useLayoutEffect(()=>{
    if (!origin) { searchKey.current='';libraryQuery.current=undefined; }
  },[origin]);
  const operation = useRef(0);
  const returning = useRef(false);
  const latest = useRef({ props, session });
  useLayoutEffect(() => { latest.current = { props, session }; });
  const cancelReturn = useCallback(() => { operation.current++; hold.current = false; }, []);
  const capture = useCallback((id: string, object: ObjectKind, viewId: string) => {
    if (hold.current || (searchKey.current && latest.current.session.expanded)) return;
    const adapter = registry.adapters.get(findAdapterKey(id, viewId, object));
    const location = adapter?.capture?.();
    if (!location) return;
    const next = { id, object, location, viewId };
    pointRef.current = next;
    setPoint(next);
  }, [registry.adapters]);
  useEffect(() => {
    if (!point || props.docs.some(doc => doc.id === point.id)) return;
    queueMicrotask(() => {
      if (pointRef.current !== point || latest.current.props.docs.some(doc => doc.id === point.id)) return;
      pointRef.current = null;
      setPoint(null);
    });
  }, [point, props.docs]);
  useEffect(() => {
    const jump = (event: Event) => {
      const view = (event as CustomEvent<{ view: HTMLElement }>).detail.view;
      for (const adapter of registry.adapters.values()) {
        if (adapter.view?.() !== view) continue;
        capture(adapter.documentId, adapter.object, adapter.viewId);
        break;
      }
    };
    const search = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId: string; object: ObjectKind; viewId?: string; search?:boolean }>).detail;
      if(detail.search&&detail.viewId) {
        const key=JSON.stringify(['local',detail.documentId,detail.viewId,detail.object,latest.current.session.session.query]);
        if(!searchKey.current || latest.current.session.session.query!==libraryQuery.current)
          saveOrigin(detail.documentId,detail.object,detail.viewId,key);
        return;
      }
      if (detail.object === 'body') return;
      // Source links outside the find bar can still emit a document-only event.
      const candidates = [...registry.adapters.values()].filter(adapter =>
        adapter.documentId === detail.documentId && adapter.object === detail.object);
      const viewId = detail.viewId ?? (candidates.length === 1 ? candidates[0].viewId : undefined);
      if (viewId) capture(detail.documentId, detail.object, viewId);
    };
    document.addEventListener('malo-reading-jump', jump);
    document.addEventListener('workspace-find-navigation', search);
    const interrupt = () => { if (returning.current) { returning.current = false; cancelReturn(); } };
    for (const name of ['wheel', 'pointerdown', 'keydown', 'touchstart']) document.addEventListener(name, interrupt, { capture: true, passive: true });
    return () => {
      cancelReturn();
      document.removeEventListener('malo-reading-jump', jump);
      document.removeEventListener('workspace-find-navigation', search);
      for (const name of ['wheel', 'pointerdown', 'keydown', 'touchstart']) document.removeEventListener(name, interrupt, true);
    };
  }, [registry.adapters, capture, cancelReturn, saveOrigin]);
  const returnToReading = async (beforeSearch=false) => {
    const saved = beforeSearch?origin:pointRef.current;
    const consumed=()=>{
      pointRef.current=null;
      setPoint(null);
      if(beforeSearch){searchKey.current='';setOrigin(null);}
    };
    if (!saved) return;
    const { props: current, session: state } = latest.current;
    const fail = () => state.showNotice(current.t('阅读位置已变化，无法恢复原锚点'));
    if (!current.docs.some(doc => doc.id === saved.id)) {
      consumed(); fail(); return;
    }
    const token = ++operation.current;
    returning.current = true;
    hold.current = true;
    try {
      const { viewId, side } = findDestination(current, saved.id, saved.viewId);
      const key = findAdapterKey(saved.id, viewId, saved.object);
      const existing = registry.adapters.get(key)?.view?.();
      if (!existing?.clientHeight && !await current.onOpenDocument(saved.id, side)) return;
      if (token !== operation.current) return;
      document.dispatchEvent(new CustomEvent('workspace-find-object', { detail: { documentId: saved.id, object: saved.object, side, viewId } }));
      const deadline = performance.now() + 1500;
      await new Promise<void>(resolve => {
        const restore = () => {
          if (token !== operation.current) { resolve(); return; }
          const adapter = registry.adapters.get(key);
          if (adapter?.view?.()?.clientHeight && adapter.view()?.getClientRects().length) {
            if (!adapter.restore?.(saved.location)) fail();
            consumed(); resolve();
          } else if (performance.now() < deadline) requestAnimationFrame(restore);
          else { fail(); resolve(); }
        };
        requestAnimationFrame(restore);
      });
    } finally { if (token === operation.current) { hold.current = false; returning.current = false; } }
  };
  const beginResult = (id: string, object: ObjectKind, key:string, query:string) => { saveOrigin(id,object,session.viewId,'library:'+key,query); hold.current = true; };
  const endResult = () => { hold.current = false; };
  return { available: !!point, hasOrigin:!!origin, capture, beginResult, endResult, returnToReading };
}
export type WorkspaceFindReturn = ReturnType<typeof useWorkspaceFindReturn>;
