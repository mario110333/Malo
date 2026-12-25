import { useEffect, useRef, useState, type SetStateAction } from 'react';
import type { Props } from './library-panel-model';

type UndoAction = {
  run: () => void | Promise<boolean>;
  dispose?: () => void;
  beginRun?: () => () => void;
};

export function useLibraryPanelFeedback(p: Pick<Props, 'local' | 't'>) {
  'use no memo'; // Undo callbacks capture the operation they restore.
  const { t } = p;
  const [feedback, setFeedback] = useState('');
  const [feedbackSequence, setFeedbackSequence] = useState(0);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 7000);
    return () => clearTimeout(timer);
  }, [feedback, feedbackSequence]);
  const [undo, publishUndo] = useState<UndoAction>();
  const currentUndo = useRef<UndoAction | undefined>(undefined);
  const mounted = useRef(true);
  const undoRunning = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      currentUndo.current?.dispose?.();
      currentUndo.current = undefined;
    };
  }, []);
  const setUndo = (value: SetStateAction<UndoAction | undefined>) => {
    const previous = currentUndo.current;
    const next = typeof value === 'function' ? value(previous) : value;
    if (!mounted.current) { next?.dispose?.(); return; }
    currentUndo.current = next;
    if (previous !== next) previous?.dispose?.();
    publishUndo(next);
  };
  const [removeBusy, setRemoveBusy] = useState(false);
  const remember = (
    run: () => void | Promise<boolean>,
    message = '整理完成',
    dispose?: () => void,
    beginRun?: () => () => void,
  ) => {
    p.local.dismiss();
    setFeedbackSequence((value) => value + 1);
    setUndo({ run, dispose, beginRun });
    setFeedback(t(message));
  };
  const undoNow = async () => {
    const action = currentUndo.current;
    if (!action || removeBusy || undoRunning.current) return;
    undoRunning.current = true;
    setRemoveBusy(true);
    let endRun: (() => void) | undefined;
    try {
      // Pin before root authorization or any other asynchronous preparation.
      endRun = action.beginRun?.();
      const result = await action.run();
      if (!mounted.current || currentUndo.current !== action) return;
      if (result === false) {
        setFeedback(t('撤销失败，请重试。'));
        return;
      }
      setUndo(undefined);
      setFeedback(t('已撤销'));
    } catch {
      if (mounted.current && currentUndo.current === action)
        setFeedback(t('撤销失败，请重试。'));
    } finally {
      endRun?.();
      undoRunning.current = false;
      if (mounted.current) setRemoveBusy(false);
    }
  };
  return {
    feedback,
    setFeedback,
    undo,
    setUndo,
    removeBusy,
    setRemoveBusy,
    remember,
    undoNow,
  };
}
export type LibraryPanelFeedback = ReturnType<typeof useLibraryPanelFeedback>;
