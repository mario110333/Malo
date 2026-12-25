// Ephemeral selections/results never enter the document store or backups.
import type { EvidenceSnapshot } from './selection-ai-evidence';
import type { AiStructure } from './ai-table-scope';
export type AiUndo = { reason: () => string | null; undo: () => boolean };
export type AiSelectionTarget = {
  documentId: string;
  origin: string;
  text: string;
  structure?: AiStructure;
  wholeDocument?: boolean;
  documentImages?: import('./ai-document-images').DocumentImageCapture;
  documentMarkdown?: boolean;
  saveDraft?: (result:string)=>Promise<boolean>;
  scope?: HTMLElement;
  evidence?: EvidenceSnapshot;
  reason: () => string | null;
  replacementReason?: (text: string) => string | null;
  replace?: (text: string) => AiUndo | null;
  insert?: (text: string) => AiUndo | null;
  saveNote?: (note: string) => boolean;
};
const captures = new Map<string, () => AiSelectionTarget | null>();
export function registerAiSelection(
  documentId: string,
  capture: () => AiSelectionTarget | null,
) {
  let target: AiSelectionTarget | null = null,
    history: AiUndo | null = null;
  const expired = () => '原编辑视图已结束，结果已保留，请重新选择文字后生成。';
  const release = () => {
    if (target) {
      target.reason = expired;
      delete target.replace;
      delete target.replacementReason;
      delete target.insert;
      delete target.saveNote;
      delete target.scope;
      target = null;
    }
    if (history) {
      history.reason = expired;
      history.undo = () => false;
      history = null;
    }
    if (typeof window !== 'undefined')
      window.dispatchEvent(new Event('malo-ai-target-released'));
  };
  const wrapped = () => {
    const next = capture();
    if (!next) return null;
    release();
    target = next;
    for (const action of ['replace', 'insert'] as const) {
      const apply = next[action];
      if (apply)
        next[action] = (text) => {
          history = apply(text);
          return history;
        };
    }
    return next;
  };
  captures.set(documentId, wrapped);
  return () => {
    if (captures.get(documentId) === wrapped) captures.delete(documentId);
    release();
  };
}
export function captureAiSelection(documentId: string) {
  return captures.get(documentId)?.() ?? null;
}
export const validAiText = (text: string) =>
  !!text.trim() && text.length <= 24_000 && !text.includes('\0');
