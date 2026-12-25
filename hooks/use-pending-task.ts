import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeEditorKind, type EditorKind } from '@/lib/editor-session';

/** The newest task owns its feedback; an obsolete completion cannot clear it. */
export function usePendingTask(scopeKey = '') {
  const generation = useRef(0);
  const mounted = useRef(true);
  const cancellation = useRef<AbortController | null>(null);
  const scope = useMemo(() => ({ key: scopeKey }), [scopeKey]);
  const activeScope = useRef(scope);
  const [pending, setPending] = useState<{
    token: number;
    label: string;
    scope: typeof scope;
  } | null>(null);
  useLayoutEffect(() => {
    const lifecycle = mounted,
      sequence = generation,
      controller = cancellation;
    lifecycle.current = true;
    activeScope.current = scope;
    sequence.current++;
    return () => {
      lifecycle.current = false;
      sequence.current++;
      controller.current?.abort();
    };
  }, [scope]);
  const begin = useCallback(
    (label: string) => {
      if (!mounted.current || activeScope.current !== scope) return -1;
      const token = ++generation.current;
      cancellation.current?.abort();
      cancellation.current = new AbortController();
      if (mounted.current) setPending({ token, label, scope });
      return token;
    },
    [scope],
  );
  const isCurrent = useCallback(
    (token: number) => mounted.current && generation.current === token,
    [],
  );
  const isScopeCurrent = useCallback(
    () => mounted.current && activeScope.current === scope,
    [scope],
  );
  const finish = useCallback((token: number) => {
    if (mounted.current && generation.current === token) {
      cancellation.current?.abort();
      setPending(null);
    }
  }, []);
  const signal = useCallback(
    (token: number) =>
      generation.current === token && cancellation.current
        ? cancellation.current.signal
        : AbortSignal.abort(),
    [],
  );
  return {
    pending: pending?.scope === scope ? pending : null,
    begin,
    finish,
    isCurrent,
    isScopeCurrent,
    signal,
  };
}

/** Session registration is the real mount boundary, including a warm import. */
export function waitForEditorActivation(
  documentId: string,
  kind: EditorKind,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return Promise.resolve(false);
  if (activeEditorKind(documentId) === kind) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      window.removeEventListener('malo-editor-commands', check);
      signal?.removeEventListener('abort', cancel);
      resolve(ready);
    };
    const check = () => {
      if (activeEditorKind(documentId) === kind) finish(true);
    };
    const cancel = () => finish(false);
    const timer = setTimeout(() => finish(false), 3000);
    window.addEventListener('malo-editor-commands', check);
    signal?.addEventListener('abort', cancel, { once: true });
    check();
  });
}
