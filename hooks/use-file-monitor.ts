import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import type { ReaderDocument, OpenDocument } from '@/lib/documents';
import { requestNativeFile, NativeFileError, type FileBridge } from '@/lib/native-files';
import { NativeSourceError } from '@/lib/native-sources';

export type ExternalFileState = { kind: 'changed'; document: OpenDocument } | { kind: 'missing' } | { kind: 'error'; code: string; stage: 'stat' | 'read-source' };
export type MonitoredFile = Pick<ReaderDocument, 'id' | 'filePath' | 'fileVersion'> & { sourceGeneration?: string };

export function useFileMonitor(documents: readonly ReaderDocument[], bridge: FileBridge | undefined, paused: boolean,
  onResult: (id: string, version: string, state: ExternalFileState | null, manual: boolean, generation?: string) => void,
  readSource?: (document: MonitoredFile, encoding: string | undefined, signal: AbortSignal) => Promise<OpenDocument | undefined>) {
  const checkRef = useRef(new Map<string, (manual?: boolean) => Promise<ExternalFileState | null | 'busy' | 'unavailable'>>());
  const report = useEffectEvent(onResult);
  const read = useEffectEvent(async (document: MonitoredFile, encoding: string | undefined, signal: AbortSignal) => readSource
    ? readSource(document, encoding, signal)
    : requestNativeFile(bridge!, { operation: 'read', path: document.filePath!, encoding, background: true }, signal));
  // Draft edits and focus changes do not restart polling; only file identity/version does.
  const files = JSON.stringify(documents.filter(document => document.filePath && document.fileVersion)
    .map(({ id, filePath, fileVersion, encoding, association }) => ({ id, filePath, fileVersion, encoding, sourceGeneration: association?.generation })));
  useEffect(() => {
    if (!bridge || paused) return;
    const controller = new AbortController();
    const targets = JSON.parse(files) as (MonitoredFile & Pick<ReaderDocument, 'encoding'> & { filePath: string; fileVersion: string })[];
    const checks = checkRef.current;
    const cleanups = targets.map(document => {
    let busy = false;
    let blocked = false;
    let lastResult: string | undefined;
    const publish = (state: ExternalFileState | null, manual: boolean) => {
      if (controller.signal.aborted) return;
      const key = state?.kind === 'changed' ? `changed:${state.document.fileVersion}` : state?.kind === 'error' ? `${state.stage}:${state.code}` : state?.kind ?? 'ok';
      if (key === lastResult && !manual) return;
      lastResult = key;
      report(document.id, document.fileVersion!, state, manual, document.sourceGeneration);
    };
    const check = async (manual = false): Promise<ExternalFileState | null | "busy" | "unavailable"> => {
      if (controller.signal.aborted) return "unavailable";
      if (busy) return "busy";
      busy = true;
      let stage: 'stat' | 'read-source' = 'stat';
      try {
        const stat = await requestNativeFile(bridge,
          { operation: 'stat', path: document.filePath, background: true }, controller.signal);
        blocked = false;
        let state: ExternalFileState | null = null;
        if (!stat.exists) state = { kind: 'missing' };
        else if (stat.fileVersion === document.fileVersion) state = null;
        else {
          stage = 'read-source';
          const encoding = document.encoding === 'gb18030' || document.encoding?.endsWith('-no-bom') ? document.encoding : undefined;
          const disk = await read(document, encoding, controller.signal);
          if (!disk) return 'unavailable';
          state = { kind: 'changed', document: disk };
        }
        publish(state, manual);
        return state;
      } catch (error) {
        blocked = (error instanceof NativeFileError || error instanceof NativeSourceError) && ['not-opened', 'access-denied'].includes(error.code);
        if (controller.signal.aborted) return 'unavailable';
        const state: ExternalFileState = { kind: 'error', code: error instanceof NativeFileError || error instanceof NativeSourceError ? error.code : 'read-error', stage };
        publish(state, manual);
        return state;
      } finally { busy = false; }
    };
    checks.set(document.id, check);
    const initial = setTimeout(() => void check(), 0);
    const timer = setInterval(() => { if (!blocked && globalThis.document.visibilityState === 'visible') void check(); }, 3000);
    const focus = () => void check();
    window.addEventListener('focus', focus);
    return () => { checks.delete(document.id); clearTimeout(initial); clearInterval(timer); window.removeEventListener('focus', focus); };
    });
    return () => { controller.abort(); cleanups.forEach(cleanup => cleanup()); };
  }, [bridge, files, paused]);
  return useCallback((id: string | undefined, manual = false) => (id ? checkRef.current.get(id)?.(manual) : undefined) ?? Promise.resolve('unavailable' as const), []);
}
