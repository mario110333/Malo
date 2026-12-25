import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { citationOutline } from '@/lib/library-metadata';
import type { LibraryEvidenceVersion } from '@/lib/library-evidence-session';
import { evidenceAvailability, resolveEvidenceCitation, type EvidenceVersion } from '@/lib/selection-ai-evidence';
import { conflictCitations, type EvidenceAnswer } from '@/lib/selection-ai-question';
import { selectionAiSourceLabel, selectionAiSourceVersion, type SelectionAiCitationTarget } from './selection-ai-citations';

type Ref = {fragmentId:string;quote:string};
type Props={
  answer:EvidenceAnswer;
  localSources?:readonly LibraryEvidenceVersion[];
  question:string;
  t:(value:string)=>string;
  currentVersion:(id:string)=>EvidenceVersion|null;
  onLocate:(target:SelectionAiCitationTarget,number:number)=>Promise<boolean>;
  current?:number;
  actions:ReactNode;
};
function offsets(sentence:string,quote:string) {
  const found:number[]=[];
  for(let at=sentence.indexOf(quote);at>=0&&quote;at=sentence.indexOf(quote,at+1))found.push(at);
  return found;
}
function references(answer:EvidenceAnswer) {
  const index=new Map<string,number>();
  const sources: {target:SelectionAiCitationTarget;matches:number[]}[]=[];
  const number=(ref:Ref)=>{
    const key=JSON.stringify([ref.fragmentId,ref.quote]);
    let n=index.get(key);
    if(n!==undefined)return n;
    const target=resolveEvidenceCitation(answer.evidence,ref.fragmentId,ref.quote);
    if(!target)return -1;
    n=sources.push({target,matches:offsets(target.fragment.quote,ref.quote)});
    index.set(key,n);
    return n;
  };
  const statements=answer.statements.map(item=>[...new Set(item.citations.map(number))]);
  const conflicts=answer.conflicts.map(item=>conflictCitations(answer.evidence,item.fragmentIds).map(number));
  return {sources,statements,conflicts};
}

/** Only citations validated against the request snapshot can become navigation buttons. */
export function AnswerWithSources({answer,question,t,localSources,currentVersion,onLocate,current,actions}:Props){
  const {sources,statements,conflicts}=useMemo(()=>references(answer),[answer]);
  const labels=useMemo(()=>{
    const labels=new Map<string,ReturnType<typeof citationOutline>>();
    const titles=new Set<string>(),duplicates=new Set<string>();
    for(const source of localSources??[]){
      if(!source.libraryLines || !sources.some(({target})=>target.material.documentId===source.documentId &&
        target.material.revision===source.version.revision && target.fragment.location.unitId==='source-lines'))continue;
      const label=citationOutline(source.text);
      labels.set(source.documentId,label);
      if(label.title) {
        if(titles.has(label.title))duplicates.add(label.title);
        titles.add(label.title);
      }
    }
    return {labels,duplicates};
  },[sources,localSources]);
  const [show,setShow]=useState<number>();
  const [limit,setLimit]=useState(12);
  const available=sources.map(({target})=>evidenceAvailability(target.material,currentVersion(target.material.documentId))==='current');
  const open=(n:number)=>{
    const source=sources[n-1];
    if(!source)return;
    if(!available[n-1]||source.matches.length!==1){
      setLimit(12);setShow(n);
      requestAnimationFrame(()=>document.getElementById('evidence-source-'+n)?.scrollIntoView({block:'nearest'}));
      return;
    }
    setShow(undefined);
    void onLocate(source.target,n);
  };
  const inline=(n:number)=>n<0?<span key={n}>{t('未定位')}</span>:<button key={n} type="button" className="malo-inline-cite"
    aria-label={t('核对出处')+' '+n+' · '+sources[n-1].target.material.title} aria-pressed={current===n}
    data-evidence-number={n} onClick={()=>open(n)}>[{n}]</button>;
  return <>
    <p className="malo-asked">{question}</p>
    {answer.statements.map((item,i)=>{
      const simple=item.kind==='evidence' && !item.warnings.length && item.text.length<=160;
      const cut=i===0 && simple ? item.text.indexOf('\n') : -1;
      const lead=cut>0 && cut<=80 ? item.text.slice(0,cut) : '';
      const content=lead?item.text.slice(cut+1):item.text;
      const end=statements[i].length && /[。！？.!?]$/.test(content) ? content.slice(-1) : '';
      return <section key={i} className="ai-statement" data-flow={simple}
        aria-label={t(item.kind==='evidence'?'依据资料的 AI 陈述（待核）':'一般知识（未由所选资料支持）')}>
        {item.kind!=='evidence'&&<h3>{t('一般知识（未由所选资料支持）')}</h3>}
        {lead && <strong className="answer-lead">{lead}</strong>}
        <p className="ai-result">{end?content.slice(0,-1):content}{statements[i].map(inline)}{end}{simple && /^[A-Za-z0-9]/.test(answer.statements[i+1]?.text??'') && ' '}</p>
        {item.warnings.map(warning=><p key={warning} className="ai-review-warning">{t(warning)}</p>)}
      </section>;
    })}
    {!!answer.conflicts.length&&<section><h3>{t('来源冲突（待核）')}</h3>{answer.conflicts.map((item,i)=>
      <p className="ai-conflict" key={i}>{item.explanation}{conflicts[i].map(inline)}</p>)}</section>}
    {!!answer.gaps.length && <section className="answer-gaps" aria-label={t('缺项与未覆盖')}>
      {answer.gaps.map((gap,i)=>{
        const intro=gap.match(/^.{1,52}?(?:[。！？]|[.!?](?=\s|$))/u)?.[0];
        return <p key={i}>{intro?<><b>{intro}</b>{gap.slice(intro.length)}</>:<b>{gap}</b>}</p>;
      })}
    </section>}
    {!!sources.length&&<section aria-label={t('出处')} className="malo-answer-sources">
      <h3>{t('出处')}</h3>
      {sources.map(({target,matches},i)=>{
        const n=i+1, {material,fragment,quote}=target;
        const label=selectionAiSourceLabel(material,fragment.location,t);
        const repeated=matches.length>1;
        const state=!available[i]?t('原文已变'):repeated?t('有多处相同原句'):n===current?t('查看中'):'';
        const location=fragment.location;
        const local=labels.labels.get(material.documentId);
        const row=location.unitId==='source-lines'?location.blockId?.split('-'):undefined;
        const main=local?.title && !labels.duplicates.has(local.title)?local.title:material.title;
        const chapter=row && local && fragment.end<=local.length
          ? local.headings.findLast(item=>item.line<=Number(row[0]))?.title : undefined;
        const lines=row?.length===2 && row[0]===row[1] ? t('第 {n} 行').replace('{n}',row[0]) : t('行')+' '+location.blockId;
        return <div className="ai-citation" key={i} id={'evidence-source-'+n}>
          <button type="button" className="malo-source-link" aria-label={t('回到引用位置')+' · '+label+' · '+t('片段')+' '+fragment.id}
            title={quote} disabled={!available[i]||repeated} aria-pressed={current===n} onClick={()=>open(n)}>
            <b>{n}</b><strong title={material.title}>{main}</strong>
            <span>{location.unitId==='source-lines' ? [chapter!==main&&chapter,lines].filter(Boolean).join(' · ') :location.chapter??
              (location.pageIndex!==undefined?t('页')+' '+(location.pageIndex+1):'')}</span>
            <small>{state}</small>
          </button>
          <button type="button" aria-label={t('引用原句')+' '+n} aria-expanded={show===n}
            onClick={()=>{setLimit(12);setShow(show===n?undefined:n)}}><ChevronRight size={15}/></button>
          {(show===n||repeated||!available[i])&&<div className="malo-citation-context">
            <p className="ai-cited-text">{quote}</p>
            <small className="ai-original-source">{selectionAiSourceVersion(material,location,t)}</small>
            {!available[i]&&<p>{t('引用版本已过期或缺失，原句仍保留，不跳转到其他版本。')}</p>}
            {repeated&&<><p className="ai-review-warning">{t('片段内有多处相同原句，无法确定位置。')}</p>
              {matches.slice(0,limit).map((offset,j)=><button key={offset} type="button"
                disabled={!available[i]||!['rendered-body','source-lines'].includes(location.unitId)}
                onClick={()=>void onLocate({...target,occurrence:offset},n)}>
                {j+1}. {fragment.quote.slice(Math.max(0,offset-16),offset)}<mark>{quote}</mark>{fragment.quote.slice(offset+quote.length,offset+quote.length+16)}
              </button>)}
              {matches.length>limit&&<button type="button" onClick={()=>setLimit(value=>value+12)}>{t('显示更多')}</button>}
            </>}
          </div>}
        </div>
      })}
    </section>}
    {actions}
  </>;
}
