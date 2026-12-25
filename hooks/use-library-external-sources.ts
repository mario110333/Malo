import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createLibraryExternalSourceController,
  librarySourceLinks,
  type ExternalSourcePlan,
  type LibrarySourceSummary,
} from '@/lib/library-external-sources';
import type { ReaderDocument } from '@/lib/documents';
import type { ReaderStorage, ReaderSnapshot } from '@/lib/reader-storage';
import { requestNativeFile, type FileBridge } from '@/lib/native-files';
import {
  resourceProtectionMessage,
  storageFailureMessage,
} from '@/lib/storage-errors';

export type ExternalSourceDialogState = {
  documentId: string;
  sourceId: string;
  busy: boolean;
  error: string;
  message: string;
  plan: ExternalSourcePlan | null;
};
function errorMessage(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    'not-opened': '原路径尚未获准访问，请选择原件重新关联。',
    'not-found': '磁盘原件失联，库内原件和人工稿仍保留。请重新关联。',
    changed: '检查后磁盘原件又有变化，未更新资料。请重新检查。',
    'original-too-large': '单份原件最多 32 MiB，请拆分后读入。',
    'invalid-original': '所选文件不是有效原件，已有资料保持保留。',
    'invalid-result': '原件读取结果无效，已有资料保持保留。请重新选择。',
    'unsupported-format': '请选择支持的 PDF、PNG、JPEG 或 WebP 原件。',
    'original-source-unsupported': '请选择支持的 PDF、PNG、JPEG 或 WebP 原件。',
    'read-busy': '原件读取队列繁忙，已有资料保持保留，请稍后重试。',
    'external-source-plan-stale':
      '来源或版本已改变，未更新资料。请重新选择并确认。',
    'external-source-target-locked': '资料已锁定，请解锁后重新关联或接受新版。',
    'external-source-page-count-unchecked':
      '请先选择原件核对页数，再关联磁盘路径。',
    'library-source-version-budget':
      '同一来源最多保留8份原件版本，旧原件与人工稿仍保留。',
    'recognition-version-budget':
      '每份资料最多保留8个识别版本，旧结果与人工稿仍保留。',
    'recognition-engine-busy': '请结束当前识别任务后重试。',
    'read-timeout': '检查来源超时，已有资料仍保留，可重试。',
    'access-denied': '无法读取原件，请检查权限或重新关联。',
  };
  return (
    messages[code] ??
    resourceProtectionMessage(error) ??
    storageFailureMessage(error)
  );
}
function nativeOriginal(result: {
  name: string;
  base64: string;
  mediaType: string;
}) {
  const binary = atob(result.base64),
    bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return new File([bytes], result.name, { type: result.mediaType });
}
export function useLibraryExternalSources(options: {
  storage: ReaderStorage;
  read: () => ReaderSnapshot;
  publish: (doc: ReaderDocument) => void;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  capture: (id: string) => Promise<boolean>;
  desktop?: FileBridge;
  canOpen: () => boolean;
  report: (message: string) => void;
  t: (key: string) => string;
}) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  // eslint-disable-next-line react/react-compiler -- The controller stores callbacks; it does not read the live host during construction.
  const [controller] = useState(() =>
    createLibraryExternalSourceController({
      storage: options.storage,
      read: () => latest.current.read(),
      publish: (doc) => latest.current.publish(doc),
      exclusive: (work) => latest.current.exclusive(work),
    }),
  );
  const [state, setState] = useState<ExternalSourceDialogState | null>(null);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  const abort = useRef<AbortController | null>(null),
    operation = useRef<Promise<void> | null>(null);
  const update = (value: Partial<ExternalSourceDialogState>) =>
    setState((previous) => (previous ? { ...previous, ...value } : null));
  async function run(
    work: (
      signal: AbortSignal,
      current: ExternalSourceDialogState,
    ) => Promise<void>,
  ) {
    const current = stateRef.current;
    if (!current || operation.current) return;
    const active = new AbortController();
    abort.current = active;
    update({ busy: true, error: '', message: '' });
    const job = (async () => {
      try {
        await work(active.signal, current);
      } catch (error) {
        const cancelled =
          active.signal.aborted ||
          (error instanceof Error && error.message === 'cancelled');
        if (!cancelled)
          update({ error: latest.current.t(errorMessage(error)), plan: null });
      } finally {
        if (abort.current === active) abort.current = null;
        update({ busy: false });
      }
    })();
    operation.current = job;
    await job;
    if (operation.current === job) operation.current = null;
  }
  async function cancel() {
    abort.current?.abort();
    await operation.current;
    setState(null);
  }
  useEffect(() => () => abort.current?.abort(), []);
  async function prepare(file: File, path?: string) {
    await run(async (signal, current) => {
      const plan = await controller.prepare(
        current.documentId,
        current.sourceId,
        file,
        path,
        signal,
      );
      signal.throwIfAborted();
      update({ plan });
    });
  }
  const liveLink = (
    current: ExternalSourceDialogState,
  ): LibrarySourceSummary => {
    const doc = latest.current
      .read()
      .imported.find((doc) => doc.id === current.documentId);
    const link =
      doc &&
      librarySourceLinks(doc).find(
        (link) => link.sourceId === current.sourceId,
      );
    if (!link) throw new Error('external-source-target-changed');
    return link;
  };
  return {
    state,
    cancel,
    async open(id: string, sourceId?: string) {
      if (
        stateRef.current ||
        !latest.current.canOpen() ||
        operation.current ||
        !(await latest.current.capture(id))
      )
        return;
      const doc = latest.current.read().imported.find((doc) => doc.id === id),
        link =
          doc &&
          librarySourceLinks(doc).find(
            (link) => !sourceId || link.sourceId === sourceId,
          );
      if (link)
        setState({
          documentId: id,
          sourceId: link.sourceId,
          busy: false,
          error: '',
          message: '',
          plan: null,
        });
    },
    select(sourceId: string) {
      if (!operation.current)
        update({ sourceId, plan: null, message: '', error: '' });
    },
    prepare,
    async pick() {
      await run(async (signal, current) => {
        const bridge = latest.current.desktop;
        if (!bridge) return;
        const result = await requestNativeFile(bridge, {
          operation: 'original-pick',
        });
        signal.throwIfAborted();
        const plan = await controller.prepare(
          current.documentId,
          current.sourceId,
          nativeOriginal(result),
          result.filePath,
          signal,
        );
        if (
          plan.source.byteVersion !== result.byteVersion ||
          plan.source.byteLength !== result.byteLength
        )
          throw new Error('changed');
        signal.throwIfAborted();
        update({ plan });
      });
    },
    async check() {
      await run(async (signal, current) => {
        const link = liveLink(current),
          bridge = latest.current.desktop;
        if (!link.path || !bridge) throw new Error('not-opened');
        const result = await requestNativeFile(
          bridge,
          { operation: 'original-stat', path: link.path, background: true },
          signal,
        );
        await controller.observe(
          current.documentId,
          current.sourceId,
          result.exists
            ? {
                status: 'linked',
                observedVersion: {
                  sourceId: link.sourceId,
                  byteVersion: result.byteVersion!,
                  byteLength: result.byteLength!,
                },
                expectedLink: link,
              }
            : { status: 'missing', expectedLink: link },
          signal,
        );
        signal.throwIfAborted();
        if (!result.exists) {
          update({
            plan: null,
            message: latest.current.t(
              '磁盘原件失联，库内原件和人工稿仍保留。请重新关联。',
            ),
          });
          return;
        }
        if (
          result.byteVersion === link.version.byteVersion &&
          result.byteLength === link.version.byteLength
        ) {
          update({ plan: null, message: latest.current.t('来源未变化。') });
          return;
        }
        const bytes = await requestNativeFile(
          bridge,
          {
            operation: 'original-read',
            path: link.path,
            expectedVersion: result.byteVersion!,
            background: true,
          },
          signal,
        );
        const plan = await controller.prepare(
          current.documentId,
          current.sourceId,
          nativeOriginal(bytes),
          bytes.filePath,
          signal,
        );
        if (
          plan.source.byteVersion !== bytes.byteVersion ||
          plan.source.byteLength !== bytes.byteLength
        )
          throw new Error('changed');
        signal.throwIfAborted();
        update({ plan });
      });
    },
    async accept() {
      await run(async (signal, current) => {
        const plan = current.plan;
        if (!plan) return;
        if (plan.path && latest.current.desktop) {
          const result = await requestNativeFile(
            latest.current.desktop,
            {
              operation: 'original-read',
              path: plan.path,
              expectedVersion: plan.source.byteVersion,
              background: true,
            },
            signal,
          );
          if (
            result.byteVersion !== plan.source.byteVersion ||
            result.byteLength !== plan.source.byteLength
          )
            throw new Error('changed');
        }
        const doc = await controller.accept(plan, signal);
        update({
          plan: null,
          message: latest.current.t(
            plan.sameVersion
              ? '原件已重新关联，人工稿和原页关联保持。'
              : '新原件版本已保留，旧原件和人工稿保持。需要时再主动识别。',
          ),
        });
        latest.current.report(
          latest.current.t(
            plan.sameVersion ? '原件已重新关联' : '新原件版本已保留',
          ),
        );
        // The storage commit owns the outcome. A later cancel cannot report a
        // successfully committed acceptance as a failed write.
        if (!doc.structured) throw new Error('external-source-target-changed');
      });
    },
  };
}
