import { useMemo } from 'react';
import type { SearchTarget } from '@/lib/compact-search';
import { useCompactSearchEngine } from './use-compact-search-engine';
import type { WorkspaceProps } from '@/components/workspace-find-types';
import type { WorkspaceFindSession } from './use-workspace-find-session';
import { findAdapterKey, type WorkspaceFindAdapters } from './use-workspace-find-adapters';
import type { WorkspaceFindLibrary } from './use-workspace-find-library';
import { librarySearchScope } from '@/lib/library-search-scope';

// Builds targets from live adapters or real library drafts; the existing engine owns execution.
export function useWorkspaceFindSearch(
  {
    compare,
    leftId,
    rightId,
    leftViewId = 'left',
    rightViewId = 'right',
    positions,
  }: Pick<
    WorkspaceProps,
    'compare' | 'leftId' | 'rightId' | 'leftViewId' | 'rightViewId' | 'positions'
  >,
  state: WorkspaceFindSession,
  registry: WorkspaceFindAdapters,
  libraryState: WorkspaceFindLibrary,
) {
  const { scope, session, expanded, composing, adapterKey } = state;
  const { revision, adapters } = registry;
  const {
    library,
    filtered,
    libraryObject,
    libraryQuery,
    libraryOptions,
    sort,
  } = libraryState;
  const object = session.object;
  const leftKey = compare && leftId ? findAdapterKey(leftId, leftViewId, object) : undefined;
  const rightKey = compare && rightId ? findAdapterKey(rightId, rightViewId, object) : undefined;
  const keys = useMemo(
    () => scope === 'both' ? [leftKey, rightKey] : [adapterKey],
    [scope, leftKey, rightKey, adapterKey],
  );
  const collection = useMemo(() => librarySearchScope(filtered,libraryObject), [filtered,libraryObject]);
  const targets = useMemo<SearchTarget[]>(() => {
    if (revision < 1 && !library) return [];
    if (library) return collection.targets;
    if (!expanded || !session.query) return [];
    return keys
      .filter((key): key is string => !!key)
      .flatMap((key) => {
        const adapter = adapters.get(key);
        return adapter
          ? [
              {
                id: key,
                documentId: adapter.documentId,
                object,
                text: adapter.text(),
                version: String(revision),
                chapters:
                  'chapters' in adapter ? adapter.chapters() : undefined,
              },
            ]
          : [];
      });
  }, [
    library,
    collection,
    keys,
    object,
    revision,
    expanded,
    session.query,
    adapters,
  ]);
  const query = library ? libraryQuery : session.query;
  const whitespaceOnly =
    (library ? libraryObject === 'body' : object === 'body') &&
    !!query &&
    !query.trim();
  const options = library
    ? libraryOptions
    : {
        ...session.options,
        regexp: object === 'source' && session.options.regexp,
      };
  const result = useCompactSearchEngine(
    targets,
    query,
    options,
    (library || expanded) && !whitespaceOnly && !composing,
  );
  const results = useMemo(
    () => (result.pending || result.error ? [] : result.results),
    [result.pending, result.error, result.results],
  );
  const total = results.reduce((n, item) => n + item.total, 0);

  const libraryResults = useMemo(() => {
    const groups = new Map<
      string,
      { documentId: string; items: typeof results; total: number }
    >();
    for (const item of results) {
      if (!item.total) continue;
      const group = groups.get(item.documentId) ?? {
        documentId: item.documentId,
        items: [],
        total: 0,
      };
      group.items.push(item);
      group.total += item.total;
      groups.set(item.documentId, group);
    }
    const byId=new Map(filtered.map(doc=>[doc.id,doc]));
    return [...groups.values()].sort((a, b) =>
      sort === 'name'
        ? (
            byId.get(a.documentId)?.name ?? ''
          ).localeCompare(
            byId.get(b.documentId)?.name ?? '',
          )
        : sort === 'recent'
          ? (byId.get(b.documentId)?.lastOpened ?? positions[b.documentId]?.updatedAt ??
              byId.get(b.documentId)?.addedAt ??
              0) -
            (byId.get(a.documentId)?.lastOpened ?? positions[a.documentId]?.updatedAt ??
              byId.get(a.documentId)?.addedAt ??
              0)
          : b.total - a.total,
    );
  }, [results, sort, filtered, positions]);
  return {
    leftKey,
    rightKey,
    omitted: collection.omitted,
    partial:collection.partial,
    bodyCount: collection.bodyCount,
    object,
    query,
    whitespaceOnly,
    result,
    results,
    total,
    libraryResults,
    targetPending: !library && keys.some(key => key && adapters.get(key)?.pending),
  };
}
export type WorkspaceFindSearch = ReturnType<typeof useWorkspaceFindSearch>;
