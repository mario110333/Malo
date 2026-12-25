import { validAiText, type AiSelectionTarget } from './ai-selection';
import { evidenceAvailability, normalizeEvidenceSnapshot, type EvidenceFragment, type EvidenceMaterial,
  evidenceSourceLabel, type EvidenceSnapshot, type EvidenceVersion } from './selection-ai-evidence';
import { evidenceMarkdownText, evidenceMarkdownQuote } from './selection-ai-markdown';
import { noteCitationLink } from './selection-ai-note-citation';
import type { SourceVersion } from './document-intelligence';
import type { OriginalTextLocator } from './original-text-selection';

export type OriginalEvidenceLocator = OriginalTextLocator;
export type OriginalAiEvidenceActions = {
  current: (evidence: EvidenceSnapshot) => boolean;
  question: (evidence: EvidenceSnapshot, anchorId: string) => boolean;
  locate: (evidence: EvidenceSnapshot) => Promise<boolean>;
  saveNote: (input: { evidence: EvidenceSnapshot; markdown: string }) => Promise<boolean>;
};

/** Compare the captured original against retained immutable bytes, independently of the visible page. */
export function originalEvidenceLocator(material: EvidenceMaterial, fragment: EvidenceFragment, sources: readonly SourceVersion[]): OriginalEvidenceLocator | null {
  const source = sources.find(source => source.sourceId === material.source?.sourceId && source.byteVersion === material.source.byteVersion);
  const pageIndex = fragment.location.pageIndex;
  if (material.representation !== 'original-text' || !source || pageIndex === undefined || !Number.isSafeInteger(pageIndex) || pageIndex < 0
    || material.documentId !== fragment.documentId || material.revision !== `${source.byteVersion}:${source.byteLength}:${pageIndex}`
    || fragment.location.unitId !== `page-${pageIndex}` || material.coverage.totalUnits !== null && pageIndex >= material.coverage.totalUnits
    || !Number.isSafeInteger(fragment.start) || fragment.start < 0 || fragment.end !== fragment.start + fragment.quote.length || !fragment.quote) return null;
  return { documentId: material.documentId, source: { sourceId: source.sourceId, byteVersion: source.byteVersion, byteLength: source.byteLength }, pageIndex,
    from: fragment.start, to: fragment.end, quote: fragment.quote };
}

export function originalReadingNoteMarkdown(evidence: EvidenceSnapshot, action: string, result: string): string {
  const snapshot = normalizeEvidenceSnapshot(evidence);
  if (snapshot.materials.length !== 1 || snapshot.fragments.length !== 1 || snapshot.materials[0].representation !== 'original-text' || !validAiText(result)) throw new Error('invalid-original-reading-note');
  const material = snapshot.materials[0], fragment = snapshot.fragments[0];
  return ['# 原件阅读辅助（AI辅助，待核）', '', `出处：${evidenceMarkdownText(evidenceSourceLabel(material, fragment.location))}`, '',
    '仅依据下方明确选区发起；AI辅助可能包含扩展知识，保存不表示已查证。', '',
    ...material.coverage.omitted.map(text => `未覆盖：${evidenceMarkdownText(text)}`), '', '## 原句', '', evidenceMarkdownQuote(fragment.quote), '',
    noteCitationLink(material, fragment, fragment.quote), '',
    `## AI辅助（待核） · ${evidenceMarkdownText(action)}`, '', evidenceMarkdownText(result), ''].join('\n');
}

/** The original-page owner supplies its real text mapping. This adapter never creates a PDF/OCR text layer. */
export function captureOriginalSelectionAiTarget(options: {
  evidence: EvidenceSnapshot;
  fragmentId: string;
  currentVersion: (documentId: string) => EvidenceVersion | null;
  active: () => boolean;
  origin?: string;
  scope?: HTMLElement;
  saveNote?: (input: { material: EvidenceMaterial; fragment: EvidenceFragment; note: string }) => boolean;
}): AiSelectionTarget | null {
  let snapshot: EvidenceSnapshot;
  try { snapshot = normalizeEvidenceSnapshot(options.evidence); } catch { return null; }
  const fragment = snapshot.fragments.find(item => item.id === options.fragmentId);
  const material = fragment && snapshot.materials.find(item => item.documentId === fragment.documentId);
  if (!fragment || !material || material.representation !== 'original-text' || !material.source
    || fragment.location.pageIndex === undefined || fragment.quote.length > 12000 || !options.active()
    || evidenceAvailability(material, options.currentVersion(material.documentId)) !== 'current') return null;
  const current = () => options.active() && evidenceAvailability(material, options.currentVersion(material.documentId)) === 'current';
  return {
    documentId: material.documentId,
    origin: options.origin ?? '原件文字',
    text: fragment.quote,
    evidence: snapshot,
    scope: options.scope,
    reason: () => !current() ? '原件版本或视图已变化，结果已保留，请从原页重新选择。'
      : '原件文字仅支持辅助与引用笔记；修改请到校订稿。',
    ...(options.saveNote ? { saveNote: (note: string) => {
      if (!current() || !validAiText(note)) return false;
      try { return options.saveNote!({ material, fragment, note }) === true; } catch { return false; }
    } } : {}),
  };
}
