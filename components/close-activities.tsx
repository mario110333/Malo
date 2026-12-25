import { createContext, useContext, useLayoutEffect } from 'react';
import type { CloseActivity } from '@/lib/document-close';

// Tasks register descriptions, never the source text or request parameters.
// The window reads this list only on a close request.
export type ActivityRegistry = Map<symbol,CloseActivity & { settled?: Promise<void> }>;
export const WindowActivities = createContext<ActivityRegistry|null>(null);

export function useCloseActivity(present:boolean, name:string, state:string, documentId?:string, blocking=false, waitForCompletion=false) {
  const registry=useContext(WindowActivities);
  useLayoutEffect(()=>{
    if (!registry || !present) return;
    const id=Symbol();
    let finish: (() => void) | undefined;
    const settled = waitForCompletion ? new Promise<void>(resolve => { finish = resolve; }) : undefined;
    registry.set(id,{name,state,documentId,blocking,settled});
    return ()=>{registry.delete(id);finish?.();};
  },[registry,present,name,state,documentId,blocking,waitForCompletion]);
}
