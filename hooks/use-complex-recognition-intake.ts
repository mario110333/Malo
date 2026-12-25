import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import {
  createComplexRecognitionIntake,
  type ComplexRecognitionIntakePlan,
} from '@/lib/complex-recognition-intake';

export type ComplexIntakeState = {
  documentId: string;
  busy: boolean;
  plan: ComplexRecognitionIntakePlan | null;
  error: string;
};
export function useComplexRecognitionIntake(options: {
  storage: ReaderStorage;
  read: () => ReaderSnapshot;
  publish: (doc: ReaderDocument) => void;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  capture: (id: string) => Promise<boolean>;
  canOpen: () => boolean;
  t: (key: string) => string;
  report: (message: string) => void;
}) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  // eslint-disable-next-line react/react-compiler -- Construction only stores host callbacks.
  const [controller] = useState(() =>
    createComplexRecognitionIntake({
      storage: options.storage,
      read: () => latest.current.read(),
      publish: (doc) => latest.current.publish(doc),
      exclusive: (work) => latest.current.exclusive(work),
    }),
  );
  const [state, setState] = useState<ComplexIntakeState | null>(null),
    stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  const abort = useRef<AbortController | null>(null),
    operation = useRef<Promise<void> | null>(null),
    opening = useRef(false);
  useEffect(() => () => abort.current?.abort(), []);
  const update = (patch: Partial<ComplexIntakeState>) =>
    setState((value) => (value ? { ...value, ...patch } : null));
  async function run(
    work: (signal: AbortSignal, value: ComplexIntakeState) => Promise<void>,
  ) {
    const value = stateRef.current;
    if (!value || operation.current) return;
    const active = new AbortController();
    abort.current = active;
    update({ busy: true, error: '' });
    const job = (async () => {
      try {
        await work(active.signal, value);
      } catch (error) {
        if (!active.signal.aborted)
          update({
            plan: null,
            error: latest.current.t(
              complexIntakeMessage(error instanceof Error ? error.message : ''),
            ),
          });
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
  return {
    state,
    async open(documentId: string) {
      if (stateRef.current || opening.current || !latest.current.canOpen())
        return;
      opening.current = true;
      try {
        if (
          (await latest.current.capture(documentId)) &&
          latest.current.canOpen()
        )
          setState({ documentId, busy: false, plan: null, error: '' });
      } finally {
        opening.current = false;
      }
    },
    prepare: (file: File) =>
      run(async (signal, value) => {
        update({ plan: null });
        const plan = await controller.prepare(value.documentId, file, signal);
        signal.throwIfAborted();
        update({ plan });
      }),
    accept: () =>
      run(async (signal, value) => {
        if (!value.plan) return;
        await controller.accept(value.plan, signal);
        latest.current.report(
          latest.current.t('复杂候选已保留，请比较后逐块采纳。'),
        );
        setState(null);
      }),
    cancel,
  };
}
function complexIntakeMessage(code: string) {
  if (code === 'recognition-version-budget')
    return '每份资料最多保留8个识别版本，旧结果与人工稿仍保留。请先创建完整备份；版本清理入口尚未开放。';
  if (/locked/.test(code)) return '文档已锁定，请解锁后再导入候选。';
  if (/budget|too-large/.test(code))
    return '识别包超过容量限制，请按页拆分；已有资料和稿件保留。';
  if (/source|geometry|region|page/.test(code))
    return '识别结果与库内原件版本或页范围不符，请核对来源后重试。';
  if (/stale|changed|busy|running/.test(code))
    return '来源或任务已变化，请重新选择识别包。';
  return '识别包未能导入，请使用规范的复杂结构结果包；已有资料和人工稿保留。';
}
