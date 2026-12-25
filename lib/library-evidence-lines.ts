import type { ReaderDocument } from './documents';
import { captureEvidence, EVIDENCE_LIMITS, type EvidenceFragment } from './selection-ai-evidence';
import { libraryEvidenceIdentity, manuscriptEvidenceVersion, type LibraryEvidenceVersion } from './library-evidence-session';
import { isLibraryAnalysisDocument } from './space-library-analysis';

export type LibraryExcerpt = {
  documentId:string;
  text:string;
  title:string;
  draft:boolean;
  from:number;
  anchor?:{start:number;quote:string};
  to:number;
  version?:string;
  path?:string;
  generation?:string;
};

const pathInText = /(?:(?<![a-z0-9])[a-z](?::|%3a)\s*(?:[\\/]|%2f|%5c)|file:(?:\/\/|%2f)|\\\\[\w\p{L}.-]+\\)/iu;
export const containsDevicePath = (text:string) => pathInText.test(text);

export function excerptCurrent(item:LibraryExcerpt,doc:ReaderDocument|undefined,live:string|undefined|null) {
  return !!doc && live!==null && doc.id===item.documentId && isLibraryAnalysisDocument(doc) &&
    item.path===doc.filePath && item.generation===doc.association?.generation && item.version===doc.fileVersion &&
    (live??doc.draft??doc.content)===item.text;
}

/** Keep absolute positions locally and take exactly the requested lines, including mixed line breaks. */
export function selectedLines(item:LibraryExcerpt) {
  const {text,from,to}=item;
  if(item.anchor){
    const {start,quote}=item.anchor;
    if(start<0||text.indexOf(quote)!==start||text.lastIndexOf(quote)!==start)return;
    return {start,end:start+quote.length};
  }
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<1||to<from)return;
  let line=1, start=0;
  const br=/\r\n?|\n/gu;
  for(let match=br.exec(text);match;match=br.exec(text)){
    if(line===to)return {start,end:match.index};
    if(++line===from)start=br.lastIndex;
  }
  if(line===to)return {start,end:text.length};
}

export function inspectExcerpts(items:readonly LibraryExcerpt[]) {
  const ranges=items.map(item=>{
    const range=selectedLines(item);
    if(!range)return {error:'请核对起止行。',quote:''};
    const quote=item.text.slice(range.start,range.end);
    return {...range,quote,error:!quote.trim()?'此范围没有文字。':containsDevicePath(quote)?'含本机路径，请另选行。':''};
  });
  const size=ranges.reduce((n,x)=>n+x.quote.length,0);
  const count=new Set(items.map(x=>x.documentId)).size;
  const error=count>EVIDENCE_LIMITS.materials?'本次最多 8 份资料。':
    ranges.length>EVIDENCE_LIMITS.fragments?'本次最多 64 段。':
    size>EVIDENCE_LIMITS.characters?'所选文字超过 12,000 个码元，请缩小范围。':
    ranges.find(r=>r.error)?.error??'';
  return {ranges,count,size,error};
}

export async function captureExcerpts(items:readonly LibraryExcerpt[],getDocument:(id:string)=>ReaderDocument|undefined,
  liveText:(id:string)=>string|undefined|null){
  const {ranges,error}=inspectExcerpts(items);
  if(error||!items.length)throw new Error(error||'请选择片段。');
  const captured:LibraryEvidenceVersion[]=[];
  const verify=(item:LibraryExcerpt)=>{
    const doc=getDocument(item.documentId);
    if(!doc||!excerptCurrent(item,doc,liveText(item.documentId)))throw new Error('原文已变，请重新选取片段。');
    return doc;
  };
  const materials=[];
  for(const documentId of new Set(items.map(item=>item.documentId))){
    const chosen=items.filter(item=>item.documentId===documentId),first=chosen[0],doc=verify(first);
    const version=await manuscriptEvidenceVersion({...doc,draft:first.text});
    captured.push({documentId,text:first.text,identity:libraryEvidenceIdentity(doc),version,libraryLines:true});
    const excerpts=chosen.map(item=>{
      verify(item);
      const range=ranges[items.indexOf(item)];
      if(!('start' in range))throw new Error('请核对起止行。');
      return {text:item.text,start:range.start,end:range.end,location:{unitId:'source-lines',blockId:String(item.from)+'-'+String(item.to)}};
    });
    materials.push({...version,title:first.title,coverage:{method:'selection' as const,totalUnits:1,examinedUnitIds:['source-lines'],
      omitted:['仅所选行，不含其他正文、图片或文件路径。']},excerpts});
  }
  items.forEach(verify);
  return {captured,evidence:captureEvidence(materials)};
}

/** Only committed, still unique original quotations. A comment and its
 * replies are not evidence of what the author wrote. */
export function annotationExcerpts(notes:readonly import('./annotations').Annotation[],docs:readonly ReaderDocument[],live:(id:string)=>string|undefined|null){
  if(!notes.length||notes.length>EVIDENCE_LIMITS.fragments)return;
  const items:LibraryExcerpt[]=[];
  for(const note of notes){
    const doc=docs.find(item=>item.id===note.documentId);
    if(!doc||!isLibraryAnalysisDocument(doc))return;
    const value=live(doc.id),quote=note.anchor.quote;
    if(value===null||!quote.trim()||containsDevicePath(quote))return;
    const text=value??doc.draft??doc.content,start=text.indexOf(quote);
    if(start<0||start!==text.lastIndexOf(quote))return;
    if(items.some(item=>item.documentId===doc.id&&item.anchor?.start===start&&item.anchor.quote===quote))continue;
    const from=1+(text.slice(0,start).match(/\r\n?|\n/gu)?.length??0);
    const title=(doc.displayName||doc.name).split(/[\\/]/u).pop()||'…';
    items.push({documentId:doc.id,text,title,draft:doc.draft!==undefined||text!==doc.content,from,
      to:from+(quote.match(/\r\n?|\n/gu)?.length??0),generation:doc.association?.generation,version:doc.fileVersion,
      path:doc.filePath,anchor:{start,quote}});
  }
  return items;
}

export function citedLine(text:string,fragment:EvidenceFragment,quote:string,occurrence?:number){
  if(fragment.location.unitId!=='source-lines'||text.slice(fragment.start,fragment.end)!==fragment.quote)return;
  const offset=occurrence??fragment.quote.indexOf(quote);
  if(!quote||offset<0||!fragment.quote.startsWith(quote,offset)||
    (occurrence===undefined&&offset!==fragment.quote.lastIndexOf(quote)))return;
  const before=text.slice(0,fragment.start+offset);
  const line=(before.match(/\r\n?|\n/gu)?.length??0)+1;
  const anchor=text.slice(Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'))+1).split(/\r\n?|\n/u,1)[0];
  return {line,anchor,passage:quote.split(/\r\n?|\n/u,1)[0]};
}
