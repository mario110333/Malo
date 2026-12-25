import { useMemo, useState } from 'react';
import { Button } from './ui/button';
import { useAnnotationCollection } from './annotation-workspace';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import type { Annotation } from '@/lib/annotations';
import { annotationReadingNoteCurrent, buildAnnotationReadingNote, queryCommittedAnnotations,
  type AnnotationEvidence, type AnnotationQuery, type AnnotationQueryResult } from '@/lib/selection-ai-annotations';
import './selection-ai-annotations.css';

export function SelectionAiAnnotationCollection({ documentId, t }: { documentId: string; t: (text: string) => string }) {
  const collection = useAnnotationCollection();
  const [scope, setScope] = useState<'selected' | 'library'>('selected');
  const [documentIds, setDocumentIds] = useState<string[]>(documentId ? [documentId] : []);
  const [text, setText] = useState(''), [status, setStatus] = useState<AnnotationQuery['status']>('all'), [documentFilter, setDocumentFilter] = useState('');
  const [search, setSearch] = useState<{ query: AnnotationQuery; result: AnnotationQueryResult } | null>(null);
  const [selected, setSelected] = useState<string[]>([]), [page, setPage] = useState(0), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false);
  const documents = useMemo(() => new Map(collection?.collectionDocuments?.map(item => [item.documentId, item]) ?? []), [collection?.collectionDocuments]);
  const hints = useMemo(() => {
    const seen = new Set<string>(), repeated = new Set<string>(), counts = new Map<string,number>();
    for (const doc of documents.values()) {
      const key = doc.title.toLocaleLowerCase();
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    const result = new Map<string,string>();
    if (!repeated.size) return result;
    const sourceKey = (title:string,hint:string) => JSON.stringify([title,hint]).toLocaleLowerCase();
    for (const doc of documents.values()) {
      if (!repeated.has(doc.title.toLocaleLowerCase())) continue;
      const hint = doc.sourceHint || doc.documentId;
      result.set(doc.documentId,hint);
      const key = sourceKey(doc.title,hint);
      counts.set(key,(counts.get(key) ?? 0)+1);
    }
    for (const [id,hint] of result) {
      if (counts.get(sourceKey(documents.get(id)!.title,hint))! > 1) result.set(id,id);
    }
    return result;
  }, [documents]);
  const { message: successMessage, ref: successRef, show: showSuccess, clear: clearSuccess } = useTransientNotice();
  const knownDocuments = useMemo(() => new Set(collection?.documentIds ?? []), [collection?.documentIds]);
  if (!collection) return null;
  const title = (id: string) => documents.get(id)?.title ?? `${t('资料')} ${id}（${t('标题未知')}）`;
  const choiceLabel = (id: string, name = title(id)) => hints.has(id) ? `${name} · ${hints.get(id)}` : name;
  const describe = (annotation: Annotation): AnnotationEvidence => collection.annotationEvidence?.(annotation) ?? {
    title: title(annotation.documentId), material: null, location: null,
    availability: knownDocuments.has(annotation.documentId) ? 'unknown' : 'missing',
    ...(documents.get(annotation.documentId)?.revision ? { currentRevision: documents.get(annotation.documentId)!.revision! } : {}),
  };
  const reset = () => { setSearch(null); setSelected([]); setPage(0); setNotice(''); clearSuccess(); };
  const run = () => {
    const query: AnnotationQuery = { scope: scope === 'library' ? { kind: 'library' } : { kind: 'selected', documentIds: [...documentIds] }, text, status, limit: 200 };
    try {
      const result = queryCommittedAnnotations(collection.annotations, query, describe);
      setSearch({ query, result }); setSelected([]); setPage(0); setNotice('');
    } catch { setNotice('查询未完成，请核对资料范围后重试。'); }
  };
  const prepare = () => {
    if (!search) throw new Error('annotation-selection-expired');
    const note = buildAnnotationReadingNote(search.result, selected);
    const current = queryCommittedAnnotations(collection.annotations, search.query, describe);
    if (!annotationReadingNoteCurrent(note, current)) throw new Error('annotation-selection-expired');
    return { note, sources: selected.map(key => {
      const row = search.result.rows.find(item => item.key === key)!;
      return { annotation: row.annotation, evidence: row.evidence };
    }) };
  };
  const copy = async () => {
    setNotice(''); clearSuccess();
    try { const { note } = prepare(); await navigator.clipboard.writeText(note.markdown); showSuccess('已复制。'); }
    catch { setNotice('批注或出处已变化，请重新查询后选择；原记录仍保留。'); }
  };
  const output = () => {
    setNotice('');clearSuccess();
    try {
      const {note}=prepare();
      if(!collection.onExportAnnotationNote?.(documentId,note.markdown,note.selection)) setNotice('导出未打开，所选记录与结果仍保留。');
    } catch {setNotice('批注或出处已变化，请重新查询后选择；原记录仍保留。');}
  };
  const save = async () => {
    if (!collection.onSaveAnnotationNote || !search || saving) return;
    setNotice(''); clearSuccess();
    try {
      const { note, sources } = prepare(); setSaving(true);
      const ok = await collection.onSaveAnnotationNote({ markdown: note.markdown, scope: search.query.scope, sources });
      if (ok) showSuccess('已创建整理笔记');
      else setNotice('保存未完成，所选记录与结果仍保留。');
    } catch { setNotice('保存未完成，所选记录与结果仍保留。'); }
    finally { setSaving(false); }
  };
  const needle = documentFilter.trim().normalize('NFKC').toLowerCase();
  const matchingDocuments = needle ? collection.documentIds.filter(id =>
    `${choiceLabel(id)} ${id}`.normalize('NFKC').toLowerCase().includes(needle)) : collection.documentIds;
  const rows = search?.result.rows.slice(page * 20, page * 20 + 20) ?? [];
  const availability = { current: '引用位置已核实', stale: '来源已过期，保留原句', missing: '来源缺失，保留原句', unknown: '批注来源版本或位置未知' };
  return <section className="annotation-collection" aria-label={t('已提交批注整理')}>
    <label>{t('查询范围')}<select aria-label={t('批注整理查询范围')} value={scope} disabled={saving} onChange={event => { setScope(event.target.value as 'selected' | 'library'); reset(); }}>
      <option value="selected">{t('所选资料（最多8篇）')}</option><option value="library">{t('整个资料库的已提交批注')}</option>
    </select></label>
    {scope === 'selected' && <>
      <ul className="annotation-collection-documents">{documentIds.map(id => <li key={id}><span>{choiceLabel(id)}</span>
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setDocumentIds(previous => previous.filter(value => value !== id)); reset(); }}>{t('移出本次范围')}</Button></li>)}</ul>
      <input aria-label={t('筛选要加入的资料')} placeholder={t('按标题筛选资料')} value={documentFilter} onChange={event => setDocumentFilter(event.target.value)} />
      <select aria-label={t('加入资料到本次范围')} value="" disabled={saving || documentIds.length >= 8} onChange={event => {
        const id = event.target.value;
        if (id && !documentIds.includes(id) && documentIds.length < 8) { setDocumentIds(previous => [...previous, id]); reset(); }
      }}><option value="">{t('加入资料到本次范围')}</option>{matchingDocuments.filter(id => !documentIds.includes(id)).slice(0, 200).map(id => <option key={id} value={id}>{choiceLabel(id)}</option>)}</select>
      {matchingDocuments.length > 200 && <small>{t('资料选单最多显示200项，可输入标题缩小列表。')}</small>}
    </>}
    <input type="search" aria-label={t('查询已提交批注文字')} maxLength={2000} placeholder={t('原句、笔记、已提交回复')} value={text} disabled={saving}
      onChange={event => { setText(event.target.value); reset(); }} />
    <select aria-label={t('整理批注状态')} value={status} disabled={saving} onChange={event => { setStatus(event.target.value as AnnotationQuery['status']); reset(); }}>
      {([['all', '全部状态'], ['open', '未解决'], ['resolved', '已解决'], ['unlinked', '来源待核或失联']] as const).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
    </select>
    <Button variant="outline" disabled={saving || (scope === 'selected' && !documentIds.length)} onClick={run}>{t('查找已提交批注')}</Button>
    {!search && notice && <output aria-live="polite">{t(notice)}</output>}
    {search && <>
      <output>{t(search.query.scope.kind === 'library' ? '实际范围：整个资料库的已提交批注' : '实际范围：明确所选资料的已提交批注')} · {t('已检查')} {search.result.coverage.examined}
        {' · '}{t('匹配')} {search.result.coverage.matched} · {t('返回 {count}').replace('{count}', String(search.result.coverage.returned))}</output>
      {!search.result.coverage.complete && <output>{t('结果未完整返回，请缩小范围或筛选；不代表资料不存在。')}</output>}
      {!search.result.rows.length && <output>{t('没有符合条件的已提交批注；未检查资料正文。')}</output>}
      {!!search.result.rows.length && <div className="annotation-collection-actions">
        <Button variant="ghost" disabled={saving} onClick={()=>setSelected(search.result.rows.map(item=>item.key))}>{t('选择当前结果')}</Button>
        <Button variant="ghost" disabled={saving||!selected.length} onClick={()=>setSelected([])}>{t('清空选择')}</Button>
      </div>}
      <div className="annotation-collection-actions"><Button variant="outline" disabled={!selected.length || saving} onClick={() => void copy()}>{t('复制所选整理 MD')} ({selected.length})</Button>
        {collection.onAskAnnotationQuotes&&<Button variant="outline" disabled={!selected.length||saving} onClick={async()=>{
          setSaving(true);setNotice('');
          try{
            const {sources}=prepare();
            if(!await collection.onAskAnnotationQuotes?.(sources.map(item=>item.annotation)))setNotice('部分原句无法唯一核对，请先定位原句或缩小范围。');
          }catch{setNotice('批注或出处已变化，请重新查询后选择；原记录仍保留。');}
          finally{setSaving(false);}
        }}>{t('问所选原句')}</Button>}
        {collection.onExportAnnotationNote && <Button variant="outline" disabled={!selected.length || saving} onClick={output}>{t('导出所选摘录')}</Button>}
        {collection.onSaveAnnotationNote && <Button variant="outline" disabled={!selected.length || saving} onClick={() => void save()}>{t('保存为整理笔记')}</Button>}
        {notice && <output className="annotation-collection-notice" aria-live="polite">{t(notice)}</output>}
        {successMessage && !notice && <output className="annotation-collection-notice" ref={successRef}>{t(successMessage)}</output>}
      </div>
      {rows.map(row => {
        const source = documents.get(row.annotation.documentId);
        const expired = row.evidence.availability === 'current' && (!source ||
          (source.checkedRevision !== undefined && source.checkedRevision !== row.evidence.material?.revision));
        return <section className="annotation-card" key={row.key}>
        <h3>{choiceLabel(row.annotation.documentId, row.evidence.title)}</h3>
        {expired && <p>{t('批注或出处已变化，请重新查询后选择；原记录仍保留。')}</p>}
        {row.evidence.availability !== 'current' && <p>{t(availability[row.evidence.availability])}</p>}
        <label className="annotation-select"><input type="checkbox" aria-label={`${t('选择整理记录')} ${row.annotation.documentId} ${row.annotation.id}`} checked={selected.includes(row.key)} disabled={saving}
          onChange={event => setSelected(previous => event.target.checked ? [...previous, row.key] : previous.filter(key => key !== row.key))} />{t('选择整理记录')}</label>
        <blockquote>{row.annotation.anchor.quote}</blockquote>
        {row.annotation.note && <p>{t(row.evidence.noteOrigin === 'human' ? '人工整理' : row.evidence.noteOrigin === 'ai' ? 'AI 解释（待核）' : '批注文字（原记录未标明人工或AI来源）')}{t('：')}{row.annotation.note}</p>}
        {row.annotation.replies?.map(reply => <p key={reply.id}>{t('已提交回复')}{t('：')}{reply.text}</p>)}
        <details><summary>{t('来源详情')}</summary>
          <p>{t('资料ID')}{t('：')}{row.annotation.documentId} · {t('批注ID')}{t('：')}{row.annotation.id}</p>
          {row.evidence.material && row.evidence.location && <p>
            {t('批注版本')}{t('：')}{row.evidence.material.revision} · {t('原句位置')}{t('：')}{row.evidence.location.unitId}
          </p>}
          {row.evidence.currentRevision && <p>{t('当前资料版本（不代表批注原版本）')}{t('：')}{row.evidence.currentRevision}</p>}
        </details>
        {!expired && collection.onLocateAnnotation && row.evidence.availability !== 'missing' && <Button variant="ghost" onClick={() => {
          try {
            if (!search || !queryCommittedAnnotations(collection.annotations, search.query, describe).rows.some(current => current.key === row.key && current.fingerprint === row.fingerprint))
              throw new Error('annotation-selection-expired');
            void Promise.resolve(collection.onLocateAnnotation!(row.annotation.documentId, row.annotation.id))
              .then(ok => { if (!ok) setNotice('原位置无法可靠定位，原句仍保留。'); })
              .catch(() => setNotice('原位置无法可靠定位，原句仍保留。'));
          } catch { setNotice('批注或出处已变化，请重新查询后选择；原记录仍保留。'); }
        }}>{t(row.evidence.availability==='current'?'回到已核实批注':'定位原句')}</Button>}
      </section>;
      })}
      {search.result.rows.length > 20 && <div className="ai-action-row"><Button variant="outline" disabled={page === 0} onClick={() => setPage(value => value - 1)}>{t('上一组')}</Button>
        <span>{page + 1}/{Math.ceil(search.result.rows.length / 20)}</span><Button variant="outline" disabled={(page + 1) * 20 >= search.result.rows.length} onClick={() => setPage(value => value + 1)}>{t('下一组')}</Button></div>}
    </>}
  </section>;
}
