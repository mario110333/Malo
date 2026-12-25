import type { AiSelectionTarget } from './ai-selection';
import type { TextAnchor } from './annotations';
import { rangeInput } from './ai-structured-source';
export function captureReadingAiTarget(options: {
  documentId: string;
  text: string;
  anchor: TextAnchor;
  version: string;
  current: () => { version: string } | null;
  saveNote: (anchor: TextAnchor, note: string) => void;
  scope?: HTMLElement;
  range?: Range | null;
}): AiSelectionTarget | null {
  if (!options.text.trim() || options.text.length > 12000) return null;
  const anchor = structuredClone(options.anchor);
  const selected=typeof window!=='undefined'?window.getSelection():null;
  const candidate=options.range ?? (selected?.rangeCount?selected.getRangeAt(0):null);
  const range=candidate && (!options.scope || options.scope.contains(candidate.commonAncestorContainer)) ? candidate : null;
  const {text,structure}=rangeInput(range,options.text);
  if(text.length>12000) throw new Error('格式化选区超过 12,000 字符，请缩小范围。');
  return {
    documentId: options.documentId,
    origin:
      options.scope?.dataset.side === 'left'
        ? '正文阅读 · 左侧'
        : options.scope?.dataset.side === 'right'
          ? '正文阅读 · 右侧'
          : '正文阅读',
    text,
    structure,
    scope: options.scope,
    reason: () =>
      options.current()?.version !== options.version
        ? '原文已变化，建议已保留，请重新选择并生成。'
        : '此阅读快照仅支持辅助与批注；修改请进入正文编辑后选择文字。',
    saveNote: (note) => {
      if (options.current()?.version !== options.version) return false;
      options.saveNote(anchor, note);
      return true;
    },
  };
}
