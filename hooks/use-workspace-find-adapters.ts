import { useCallback, useState } from 'react';
import type {
  BodyAdapter,
  FindSide,
  ObjectKind,
  SourceFindAdapter,
  WorkspaceProps,
} from '@/components/workspace-find-types';

// Document ids may contain separators. A comparison view follows its document on swap.
export function findAdapterKey(id: string, viewId: string, object: ObjectKind) {
  return JSON.stringify([id, viewId, object]);
}

export function findViewId(element?: Element | null) {
  const pane = element?.closest<HTMLElement>('.compare-pane');
  return pane?.dataset.viewId ?? pane?.dataset.side ?? 'single';
}

// Ordinary library opens reuse a visible copy. When both panes show the same
// document, the originating view disambiguates it even after a swap.
export function findDestination(props: WorkspaceProps, id: string, viewId: string) {
  const { leftId, rightId, leftViewId = 'left', rightViewId = 'right' } = props;
  const doc = props.docs.find(doc => doc.id === id);
  if (!props.compare || viewId === 'single' || doc?.structured || doc?.formatSource)
    return { viewId: 'single', side: 'single' as const };
  const right = leftId !== rightId && (leftId === id || rightId === id)
    ? rightId === id : viewId === rightViewId;
  return right
    ? { viewId: rightViewId, side: 'right' as const }
    : { viewId: leftViewId, side: 'left' as const };
}

type Registration = (BodyAdapter | SourceFindAdapter) & {
  documentId: string;
  viewId: string;
  object: ObjectKind;
};

export function reportFindNavigation(adapter: Registration) {
  const side = adapter.view?.()?.closest<HTMLElement>('.compare-pane')?.dataset.side as FindSide | undefined;
  document.dispatchEvent(new CustomEvent('workspace-find-navigation', {
    detail: { search:true, documentId: adapter.documentId, object: adapter.object, side: side ?? 'single', viewId: adapter.viewId },
  }));
}

// Registry owns adapter identity and invalidation; text/highlights stay in each renderer.
export function useWorkspaceFindAdapters(registerSource: (id: string, viewId: string) => void) {
  const [revision, setRevision] = useState(0);
  const [adapters] = useState(
    () => new Map<string, Registration>(),
  );
  const refresh = useCallback(() => setRevision((v) => v + 1), []);

  const register = useCallback(
    (
      id: string,
      object: ObjectKind,
      adapter: BodyAdapter | SourceFindAdapter,
    ) => {
      const viewId = findViewId(adapter.view?.());
      const key = findAdapterKey(id, viewId, object);
      const entry = { ...adapter, documentId: id, object, viewId };
      adapters.set(key, entry);
      refresh();
      if (object === 'source') registerSource(id, viewId);
      return () => {
        if (adapters.get(key) === entry) {
          adapters.delete(key);
          refresh();
        }
      };
    },
    [refresh, adapters, registerSource],
  );

  return { adapters, revision, register, refresh };
}
export type WorkspaceFindAdapters = ReturnType<typeof useWorkspaceFindAdapters>;
