import type { Annotation } from './annotations';
import { evidenceSourceLabel, type EvidenceAvailability, type EvidenceLocation, type EvidenceMaterial } from './selection-ai-evidence';
import { evidenceMarkdownText as markdown, evidenceMarkdownQuote as quote } from './selection-ai-markdown';

export type AnnotationEvidence = {
  title: string;
  material: EvidenceMaterial | null;
  location: EvidenceLocation | null;
  availability: EvidenceAvailability | 'unknown';
  currentRevision?: string; // Current library revision only; never a substitute for the annotation's original version.
  noteOrigin?: 'human' | 'ai'; // Legacy notes do not carry this field: never guess from their text.
};
export type AnnotationResult = {
  key: string;
  annotation: Annotation;
  evidence: AnnotationEvidence;
  fingerprint: string;
};
export type AnnotationQuery = {
  scope: { kind: 'selected'; documentIds: readonly string[] } | { kind: 'library' };
  text: string;
  status: 'all' | 'open' | 'resolved' | 'unlinked';
  limit?: number;
};
export type AnnotationQueryResult = {
  rows: readonly AnnotationResult[];
  coverage: { scope: AnnotationQuery['scope']; examined: number; matched: number; returned: number; complete: boolean };
};
export const annotationResultKey = (documentId: string, annotationId: string) => JSON.stringify([documentId, annotationId]);
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

/** Reads submitted records only. The window's AnnotationWorkspace drafts are intentionally not accepted. */
export function queryCommittedAnnotations(annotations: readonly Annotation[], query: AnnotationQuery,
  source: (annotation: Annotation) => AnnotationEvidence): AnnotationQueryResult {
  const limit = query.limit ?? 200;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || query.text.length > 2000
    || !['all', 'open', 'resolved', 'unlinked'].includes(query.status)) throw new Error('invalid-annotation-query');
  if (!query.scope || !['selected', 'library'].includes(query.scope.kind)) throw new Error('invalid-annotation-scope');
  if (query.scope.kind === 'selected' && (!query.scope.documentIds.length || query.scope.documentIds.length > 8
    || query.scope.documentIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)
    || new Set(query.scope.documentIds).size !== query.scope.documentIds.length)) throw new Error('invalid-annotation-scope');
  const documents = query.scope.kind === 'selected' ? new Set(query.scope.documentIds) : null;
  const needle = normalize(query.text.trim()), rows: AnnotationResult[] = [], seen = new Set<string>();
  let examined = 0, matched = 0, complete = true;
  for (const annotation of annotations) {
    if (documents && !documents.has(annotation.documentId)) continue;
    if (examined >= 50000) { complete = false; break; }
    examined++;
    const key = annotationResultKey(annotation.documentId, annotation.id);
    if (seen.has(key)) throw new Error('duplicate-annotation-identity');
    seen.add(key);
    if (query.status === 'open' && (annotation.kind !== 'comment' || annotation.resolved)) continue;
    if (query.status === 'resolved' && (annotation.kind !== 'comment' || !annotation.resolved)) continue;
    if (needle && ![annotation.anchor.quote, annotation.note, ...(annotation.replies ?? []).map(reply => reply.text)]
      .some(value => normalize(value).includes(needle))) continue;
    const evidence = source(annotation);
    if (evidence.material && evidence.material.documentId !== annotation.documentId) throw new Error('annotation-source-mismatch');
    if (evidence.availability === 'current' && (!evidence.material || !evidence.location))
      throw new Error('annotation-location-missing');
    if (query.status === 'unlinked' && evidence.availability === 'current') continue;
    matched++;
    if (rows.length >= limit) continue;
    const copy = structuredClone(annotation), context = structuredClone(evidence);
    rows.push({ key, annotation: copy, evidence: context, fingerprint: JSON.stringify([copy, context]) });
  }
  return { rows, coverage: { scope: structuredClone(query.scope), examined, matched,
    returned: rows.length, complete: complete && matched === rows.length } };
}

const availabilityLabels = { current: '引用位置已关联；内容仍需核对', stale: '引用已过期，保留原句', missing: '来源缺失，保留原句', unknown: '来源版本或位置未核实' };

/** Export only an explicit selection, preserving duplicate quotations as distinct records. */
export function buildAnnotationReadingNote(result: AnnotationQueryResult, selectedKeys: readonly string[]) {
  if (!selectedKeys.length || new Set(selectedKeys).size !== selectedKeys.length) throw new Error('invalid-annotation-selection');
  const selected = selectedKeys.map(key => {
    const row = result.rows.find(item => item.key === key);
    if (!row) throw new Error('annotation-selection-expired');
    return row;
  });
  const lines = ['# 摘录与已提交批注', '',
    result.coverage.scope.kind === 'library' ? '查询范围：资料库已提交批注。仅导出下方明确选择的记录。'
      : '查询范围：明确选择的资料的已提交批注。仅导出下方明确选择的记录。',
    `实际检查 ${result.coverage.examined} 条；匹配 ${result.coverage.matched} 条；返回 ${result.coverage.returned} 条。${result.coverage.complete ? '' : '范围或返回结果未完整覆盖。'}`, ''];
  for (const row of selected) {
    const { annotation, evidence } = row;
    const label = evidence.material ? evidenceSourceLabel(evidence.material, evidence.location ?? undefined)
      : `${evidence.title} · 来源版本未知`;
    lines.push(`## ${markdown(evidence.title)}`, '', `出处：${markdown(label)}`, '',
      `资料ID：${markdown(annotation.documentId)}；批注ID：${markdown(annotation.id)}`, '',
      `来源状态：${availabilityLabels[evidence.availability]}`, '',
      `批注状态：${annotation.kind === 'comment' ? annotation.resolved ? '已解决' : '未解决' : '高亮'}`, '',
      '### 原句', '', quote(annotation.anchor.quote), '');
    if (evidence.currentRevision) lines.push(`当前资料版本（不代表批注原版本）：${markdown(evidence.currentRevision)}`, '');
    if (annotation.note.trim()) lines.push(`### ${evidence.noteOrigin === 'ai' ? 'AI 解释（待核）'
      : evidence.noteOrigin === 'human' ? '人工整理' : '批注文字（原记录未标明人工或AI来源）'}`, '', markdown(annotation.note), '');
    for (const reply of annotation.replies ?? []) lines.push('### 已提交回复', '', markdown(reply.text), '');
  }
  return { markdown: lines.join('\n'), selection: selected.map(row => ({ key: row.key, fingerprint: row.fingerprint })) };
}

/** Recheck immediately before handing the note to the existing output task. */
export function annotationReadingNoteCurrent(note: ReturnType<typeof buildAnnotationReadingNote>, current: AnnotationQueryResult): boolean {
  return note.selection.every(selected => current.rows.some(row => row.key === selected.key && row.fingerprint === selected.fingerprint));
}
