import { evidenceAvailability, resolveEvidenceCitation, type EvidenceMaterial, type EvidenceLocation,
  type EvidenceSnapshot, type EvidenceVersion } from '@/lib/selection-ai-evidence';
import { Button } from './ui/button';

export type SelectionAiCitationTarget = NonNullable<ReturnType<typeof resolveEvidenceCitation>> & {occurrence?:number};
function pageAndChapter(location: EvidenceLocation | undefined, t: (text: string) => string) {
  return [location?.pageIndex === undefined ? '' : `${t('页')} ${location.pageIndex + 1}`,
    location?.chapter ? t('章节 {name}').replace('{name}', () => location.chapter!) : ''].filter(Boolean);
}
export function sourceLineLabel(range: string | undefined, t: (text: string) => string) {
  if (!range) return '';
  const [start, end] = range.split('-');
  return !end || start === end
    ? t('第 {n} 行').replace('{n}', start)
    : t('行 {range}').replace('{range}', range);
}
export function selectionAiSourceLabel(material: EvidenceMaterial, location: EvidenceLocation | undefined, t: (text: string) => string) {
  return [material.title, ...pageAndChapter(location, t)].join(' · ');
}
export function selectionAiSourceVersion(material: EvidenceMaterial, location: EvidenceLocation | undefined, t: (text: string) => string) {
  return [`${t('版本')} ${material.revision}`, material.source ? `${t('原件')} ${material.source.byteVersion}` : '',
    location?.blockId ? `${t('块')} ${location.blockId}` : ''].filter(Boolean).join(' · ');
}
// Coverage messages travel with the evidence. Localize the display only, never the quotes.
function coverageReason(reason: string, t: (text: string) => string) {
  const count = reason.match(/\d+/)?.[0];
  if (!count) return t(reason);
  const template = reason.replace(count, '{n}');
  const translated = t(template);
  return translated === template ? reason : translated.replace('{n}', count);
}
export function SelectionAiEvidenceScope({evidence, onRemove, selected, onToggle, t}: {
  selected?:Set<string>;onToggle?:(id:string)=>void;
  evidence: EvidenceSnapshot; onRemove?: (documentId: string, fragmentId?:string) => void; t: (text: string) => string;
}) {
  const label = t('发送范围 · {count} 份资料');
  return <details open={selected?true:undefined} className="ai-evidence-scope"><summary>{label.replace('{count}', String(evidence.materials.length))}</summary>
    {evidence.materials.map(material => <section key={material.documentId}>
      <strong>{material.title}</strong>
      <p>{t(material.coverage.method === 'read' ? '通读所提供文字' : material.coverage.method === 'retrieval' ? '检索覆盖' : '选区覆盖')}
        {' · '}{t('{count} 个文字单元').replace('{count}', `${material.coverage.examinedUnitIds.length}/${material.coverage.totalUnits ?? t('总量未知')}`)}</p>
      {material.coverage.omitted.map((reason, index) => <p key={index}>{t('未覆盖')}{t('：')}{coverageReason(reason, t)}</p>)}
      {evidence.fragments.filter(fragment => fragment.documentId === material.documentId).map(fragment => <div key={fragment.id}>
        <label>
          {selected&&<input type="checkbox" checked={selected.has(fragment.id)} disabled={!onToggle} onChange={()=>onToggle?.(fragment.id)}/>}
          <span>{[fragment.id, ...pageAndChapter(fragment.location, t),
            fragment.location.unitId==='source-lines' ? sourceLineLabel(fragment.location.blockId, t) : ''].filter(Boolean).join(' · ')}</span>
        </label><blockquote>{fragment.quote}</blockquote>
        {onRemove && evidence.fragments.filter(item=>item.documentId===material.documentId).length > 1 &&
          <Button variant="ghost" size="sm" onClick={() => onRemove(material.documentId,fragment.id)}>{t('移出此片段')}</Button>}
      </div>)}
      <details><summary>{t('来源详情')}</summary><p className="ai-scope ai-original-source">{selectionAiSourceVersion(material, undefined, t)}</p></details>
      {onRemove && evidence.materials.length > 1 && <Button variant="ghost" size="sm" onClick={() => onRemove(material.documentId)}>{t('移出本次范围')}</Button>}
    </section>)}
  </details>;
}
export function SelectionAiCitations({ evidence, citations, currentVersion, onLocate, onNotice, t, showQuote, distinguish }: {
  showQuote?:boolean;
  distinguish?:boolean;
  evidence: EvidenceSnapshot;
  citations: readonly { fragmentId: string; quote: string }[];
  currentVersion: (documentId: string) => EvidenceVersion | null;
  onLocate: (target: SelectionAiCitationTarget) => boolean | Promise<boolean>;
  onNotice: (text: string) => void;
  t: (text: string) => string;
}) {
  const locate = async (fragmentId: string, quote: string) => {
    const target = resolveEvidenceCitation(evidence, fragmentId, quote);
    if (!target || evidenceAvailability(target.material, currentVersion(target.material.documentId)) !== 'current') {
      onNotice('引用版本已过期或缺失，原句仍保留，不跳转到其他版本。'); return;
    }
    try { if (!await onLocate(target)) onNotice('原位置无法可靠定位，原句仍保留。'); }
    catch { onNotice('原位置无法可靠定位，原句仍保留。'); }
  };
  return <>{citations.map((citation, index) => {
    const target = resolveEvidenceCitation(evidence, citation.fragmentId, citation.quote);
    const current = !!target && evidenceAvailability(target.material, currentVersion(target.material.documentId)) === 'current';
    const ambiguous = !!target && target.fragment.quote.indexOf(citation.quote) !== target.fragment.quote.lastIndexOf(citation.quote);
    const label = target ? selectionAiSourceLabel(target.material, target.fragment.location, t)
      + (distinguish ? ' · ' + t('片段') + ' ' + citation.fragmentId : '') : citation.fragmentId;
    return <div className="ai-citation" key={index}>
      {(showQuote || ambiguous) && <p className="ai-cited-text">{ambiguous ? target.fragment.quote : citation.quote}</p>}
      {ambiguous && <p className="ai-review-warning">{t('片段内有多处相同原句，无法确定位置。')}</p>}
      <Button variant="outline" size="sm" disabled={!current || ambiguous} aria-label={`${t('回到引用位置')} · ${label}`}
        onClick={() => void locate(citation.fragmentId, citation.quote)}>{label}</Button>
      <details><summary>{t(current ? '引用原句' : '引用失效，查看原句')}</summary>
        <blockquote>{citation.quote}</blockquote>
        {target && <p className="ai-scope ai-original-source">{selectionAiSourceVersion(target.material, target.fragment.location, t)}</p>}
        {!current && <p>{t('引用版本已过期或缺失，原句仍保留，不跳转到其他版本。')}</p>}
      </details>
    </div>;
  })}</>;
}
