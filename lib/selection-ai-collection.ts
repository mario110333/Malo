import { EVIDENCE_LIMITS, normalizeEvidenceSnapshot, sameEvidenceVersion, type EvidenceSnapshot } from './selection-ai-evidence';

export type EvidenceQuestionDraft = { question: string; allowGeneralKnowledge: boolean;
  prior?: { request:import('./selection-ai-question').EvidenceQuestionRequest;answer:import('./selection-ai-question').EvidenceAnswer } };
export type EvidenceCollectionBindings = {
  pending: boolean;
  request: (draft: EvidenceQuestionDraft) => boolean;
  remove?: (documentId: string, draft: EvidenceQuestionDraft, fragmentId?: string) => boolean;
  cancel: () => void;
};

/** Keep the remaining quoted ranges and their identities exactly as selected. */
export function removeEvidenceSelection(previous: EvidenceSnapshot, documentId: string, fragmentId?: string): EvidenceSnapshot | null {
  const fragments = previous.fragments.filter(fragment => fragment.documentId !== documentId || (fragmentId && fragment.id !== fragmentId));
  if (!fragments.length || fragments.length === previous.fragments.length) return null;
  const materials = previous.materials.filter(material => fragments.some(fragment => fragment.documentId === material.documentId));
  return normalizeEvidenceSnapshot({ schema: 1, materials, fragments });
}

/** Add explicitly captured sources; never replace a prior version or widen its coverage. */
export function appendEvidenceSelection(previous: EvidenceSnapshot, incoming: EvidenceSnapshot): EvidenceSnapshot {
  const base = normalizeEvidenceSnapshot(previous), next = normalizeEvidenceSnapshot(incoming);
  const materials = [...base.materials];
  for (const material of next.materials) {
    const held = base.materials.find(item => item.documentId === material.documentId);
    if (!held) { materials.push(material); continue; }
    if (!sameEvidenceVersion(held, material) || held.coverage.method !== 'selection' || material.coverage.method !== 'selection'
      || material.coverage.examinedUnitIds.some(id => !held.coverage.examinedUnitIds.includes(id))) {
      throw new Error('evidence-version-mismatch');
    }
    for (const fragment of next.fragments.filter(item => item.documentId === material.documentId)) {
      if (base.fragments.some(item => item.documentId === material.documentId && item.location.unitId === fragment.location.unitId
        && item.start < fragment.end && item.end > fragment.start)) throw new Error('evidence-document-already-selected');
    }
  }
  if (materials.length > EVIDENCE_LIMITS.materials) throw new Error('evidence-collection-limit');
  try {
    return normalizeEvidenceSnapshot({ schema: 1, materials,
      fragments: [...base.fragments, ...next.fragments].map((fragment, index) => ({ ...fragment, id: 'e' + (index + 1) })) });
  } catch { throw new Error('evidence-collection-limit'); }
}
