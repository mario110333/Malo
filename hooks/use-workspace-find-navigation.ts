import { useEffect, useRef, useState } from 'react';
import {
  expandReplacement,
  unquoteReplacement,
  type SearchMatch,
} from '@/lib/compact-search';
import type {
  BodyAdapter,
  SourceFindAdapter,
  WorkspaceProps,
} from '@/components/workspace-find-types';
import type { WorkspaceFindSession } from './use-workspace-find-session';
import { reportFindNavigation, type WorkspaceFindAdapters } from './use-workspace-find-adapters';
import type { WorkspaceFindSearch } from './use-workspace-find-search';

// Navigation and replacement use the same fixed document/object registration.
export function useWorkspaceFindNavigation(
  state: WorkspaceFindSession,
  registry: WorkspaceFindAdapters,
  search: WorkspaceFindSearch,
  library: boolean,
  sourceLocked: boolean,
  t: WorkspaceProps['t'],
) {
  const {
    adapterKey,
    scope,
    session,
    current,
    setCurrent,
    expanded,
    setMenu,
    replacement,
    setReplaceStatus,
  } = state;
  const { adapters, revision, refresh } = registry;
  const { results, total, query, object } = search;
  const [review,setReview] = useState<{
    key:string; adapter:SourceFindAdapter; revision:number; documentId:string; side:WorkspaceFindSession['side'];
    text:string; matches:SearchMatch[]; replacement:string; query:string; regexp:boolean;
  }|null>(null);
  const replaceAdvance = useRef<{ id: string; from: number } | null>(null);
  useEffect(() => {
    if (library || !total) return;
    const item =
      results.find((value) => value.id === current?.id && value.total) ??
      results.find((value) => value.id === adapterKey && value.total) ??
      results.find((value) => value.total);
    if (!item?.matches.length) {
      let live = true;
      queueMicrotask(() => {
        if (live) setCurrent(null);
      });
      return () => {
        live = false;
      };
    }
    const advance = replaceAdvance.current;
    const offset =
      advance?.id === item.id
        ? advance.from
        : current?.id === item.id && current.from !== undefined
          ? current.from
          : (adapters.get(item.id)?.anchor() ?? 0);
    let low = 0,
      high = item.matches.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (item.matches[mid].from < offset) low = mid + 1;
      else high = mid;
    }
    const index =
        advance?.id === item.id && low === item.matches.length
          ? 0
          : Math.min(low, item.matches.length - 1),
      from = item.matches[index].from;
    if (
      current?.id === item.id &&
      current.index === index &&
      current.from === from
    )
      return;
    let live = true;
    queueMicrotask(() => {
      if (live) {
        setCurrent({ id: item.id, index, from });
        if (advance?.id === item.id) {
          replaceAdvance.current = null;
          const adapter = adapters.get(item.id);
          if (!adapter) return;
          reportFindNavigation(adapter);
          adapter.reveal(item.matches[index]);
        }
      }
    });
    return () => {
      live = false;
    };
  }, [results, total, current, library, adapterKey, adapters, setCurrent]);
  useEffect(() => {
    for (const [key, adapter] of adapters) {
      const item =
        !library && expanded && query
          ? results.find((r) => r.id === key)
          : undefined;
      adapter.highlight(
        item?.matches ?? [],
        item && current?.id === key
          ? (item.matches[current.index] ?? null)
          : null,
      );
    }
  }, [results, library, expanded, query, current, revision, adapters]);
  const currentOrdinal = current
    ? results
        .slice(
          0,
          Math.max(
            0,
            results.findIndex((item) => item.id === current.id),
          ),
        )
        .reduce((n, item) => n + item.matches.length, 0) + current.index
    : -1;
  const navigate = (
    delta: number,
    specific?: { id: string; index: number },
  ) => {
    if (!total) return;
    let ordinal =
      ((currentOrdinal < 0 ? 0 : currentOrdinal) + delta + total) % total;
    let hit:
      | { item: (typeof results)[number]; match: SearchMatch; index: number }
      | undefined;
    for (const item of results) {
      const index = specific
        ? specific.id === item.id
          ? specific.index
          : -1
        : ordinal < item.matches.length
          ? ordinal
          : -1;
      if (index >= 0) {
        const match = item.matches[index];
        if (match) hit = { item, match, index };
        break;
      }
      if (!specific) ordinal -= item.matches.length;
    }
    if (!hit) return;
    const adapter = adapters.get(hit.item.id);
    if (!adapter) return;
    reportFindNavigation(adapter);
    setCurrent({ id: hit.item.id, index: hit.index, from: hit.match.from });
    setMenu(null);
    adapter.reveal(hit.match);
  };

  const replaceMatches = (all: boolean, advance = false) => {
    if (sourceLocked || library || scope === 'both' || object === 'original' || !total || !expanded || search.result.pending || review) return;
    const item = results.find((value) => value.id === adapterKey);
    const adapter = adapters.get(adapterKey);
    const selected =
      current?.id === item?.id
        ? item?.matches[current!.index]
        : item?.matches[0];
    if (!item || !adapter || (!all && !selected)) return;
    if (object === 'body') {
      if ((adapter as BodyAdapter).replacementUnavailable) return;
      const requested = (adapter as BodyAdapter).requestReplace?.(
        all ? item.matches : [selected!], replacement, session.options.regexp, item.text,
      ) ?? false;
      setReplaceStatus(t(requested ? '请在确认窗口审批替换。' : '此范围暂不能替换；请确认处于编辑模式且命中位于同一内容块内。'));
      if (requested) setMenu(null);
      return;
    }
    const source=adapter as SourceFindAdapter;
    if (all) {
      if (source.text()!==item.text) {
        setReplaceStatus(t('内容已更新，请重试'));
        refresh();
        return;
      }
      setReview({key:adapterKey,adapter:source,revision:source.revision(),documentId:item.documentId,side:state.side,
        text:item.text,matches:item.matches,query,replacement,regexp:session.options.regexp});
      setMenu(null);
      return;
    }
    const ok = source.replace(
      [selected!],
      replacement,
      session.options.regexp,
      item.text,
    );
    if (ok && advance && selected)
      replaceAdvance.current = {
        id: item.id,
        from:
          selected.from +
          (session.options.regexp
            ? expandReplacement(selected, replacement)
            : unquoteReplacement(replacement)
          ).length,
      };
    setReplaceStatus(t(ok ? '替换完成，可撤销' : '内容已更新，请重试'));
    setCurrent(null);
    refresh();
  };

  const body = object === 'body' ? adapters.get(adapterKey) as BodyAdapter | undefined : undefined;
  const canReplace = !library && scope !== 'both' && (object === 'source' || typeof body?.requestReplace === 'function');
  const replacementUnavailable = body?.replacementUnavailable;
  const isExpired=()=>!review || !expanded || !canReplace || sourceLocked || object!=='source'
    || review.side!==state.side || review.key!==adapterKey || adapters.get(adapterKey)!==review.adapter
    || review.revision!==review.adapter.revision() || query!==review.query || replacement!==review.replacement;
  function confirmReplacement(include:(at:number)=>boolean) {
    if(!review || isExpired())return false;
    const chosen=review.matches.filter((_,index)=>include(index));
    if(!chosen.length || !review.adapter.replace(chosen,review.replacement,review.regexp,review.text))return false;
    setReview(null);
    setReplaceStatus(t('替换完成，可撤销'));
    setCurrent(null);
    refresh();
    return true;
  }
  return { currentOrdinal, navigate, replaceMatches, canReplace, replacementUnavailable,
    review, expired:!!review&&isExpired(), confirmReplacement, cancelReplacement:()=>setReview(null) };
}
export type WorkspaceFindNavigation = ReturnType<
  typeof useWorkspaceFindNavigation
>;
