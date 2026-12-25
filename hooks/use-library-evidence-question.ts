import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { annotationRange, annotationText, matchesAnnotationText, resolveTextAnchor, type TextAnchor } from '@/lib/annotations';
import { captureLibraryReadingEvidence, currentLibraryEvidenceVersion, type LibraryEvidenceVersion } from '@/lib/library-evidence-session';
import { EVIDENCE_LIMITS, evidenceAvailability, normalizeEvidenceSnapshot, type EvidenceSnapshot, type resolveEvidenceCitation } from '@/lib/selection-ai-evidence';
import type { ReaderDocument } from '@/lib/documents';
import { isDocumentDate } from '@/lib/document-date';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import type { SelectionAiQuestionSession } from '@/components/selection-ai-question';
import type { MetadataSnapshot, prepareMetadataApproval } from '@/lib/selection-ai-metadata';
import { retainedLibrarySources } from '@/lib/library-structured';
import { originalEvidenceLocator, type OriginalEvidenceLocator, type OriginalAiEvidenceActions } from '@/lib/selection-ai-original';
import type { FileBridge } from '@/lib/native-files';
import type { ReviewedCsvFileInput, ReviewedCsvFileResult } from '@/lib/selection-ai-file-output';
import { collectOutputSourceManifest } from '@/lib/output-source-manifest';
import { appendEvidenceSelection, removeEvidenceSelection, type EvidenceCollectionBindings, type EvidenceQuestionDraft } from '@/lib/selection-ai-collection';
import { captureLibraryHtmlEvidence, currentLibraryHtmlEvidenceVersion, libraryHtmlEvidenceLocator, type LibraryHtmlEvidenceVersion } from '@/lib/selection-ai-html-evidence';
import type { HtmlReadingSelection, HtmlReadingTarget } from '@/lib/html-reading-bridge';
import { readNoteCitation } from '@/lib/selection-ai-note-citation';

type Citation = NonNullable<ReturnType<typeof resolveEvidenceCitation>> & { occurrence?:number };
type PairedReader = {
  origin: string;
  viewFor: (id: string) => HTMLElement | null;
  open: (id: string) => Promise<boolean>;
};
type LibraryLines = {evidence:EvidenceSnapshot;captured:LibraryEvidenceVersion[]};
function documentMetadata(doc:ReaderDocument, revision:string):MetadataSnapshot|undefined {
  if(doc.origin!=='本地导入')return undefined;
  return {documentId:doc.id,revision,displayName:doc.displayName,tags:doc.tags?[...doc.tags]:undefined,documentDate:doc.documentDate,locked:!!doc.locked};
}
type QuestionState = {session:SelectionAiQuestionSession;captured:LibraryEvidenceVersion[];htmlCaptured?:LibraryHtmlEvidenceVersion[];originalMetadata?:MetadataSnapshot;open:boolean;viewingCitation?:boolean};
type Options = {
  t: (key: string) => string;
  storage: ReaderStorage;
  read: () => ReaderSnapshot;
  liveText: (id:string) => string | undefined;
  exclusive: <T>(work:()=>Promise<T>) => Promise<T>;
  publish: (doc:ReaderDocument,kind:'add'|'update') => void;
  canPrepare: () => boolean;
  canSave: () => boolean;
  currentDocumentId: string | undefined;
  reader: RefObject<HTMLElement|null>;
  openDocument: (id:string) => Promise<boolean>;
  report: (message:string) => void;
  prepareOriginalSave?: () => Promise<boolean>;
  locateOriginal?: (target: OriginalEvidenceLocator) => Promise<boolean>;
  fileBridge?: FileBridge;
  canPrepareHtml?: () => boolean;
  canUseLines?: (doc: ReaderDocument) => boolean;
  locateLines?: (id:string,ref:{line:number;anchor:string;passage:string}) => Promise<boolean>;
  locateHtml?: (target: HtmlReadingTarget) => Promise<boolean>;
};

/** The panel owns request state. This adapter owns fixed library identities and durable notes. */
export function useLibraryEvidenceQuestion(options:Options) {
  const latest=useRef(options),generation=useRef(0),saving=useRef(false);
  useLayoutEffect(()=>{latest.current=options;});
  const [state,setState]=useState<QuestionState|null>(null),[adding,setAdding]=useState(false);
  const addition=useRef<{base:QuestionState;draft:EvidenceQuestionDraft}|null>(null);
  const originalLocator=(material:EvidenceSnapshot['materials'][number],fragment:EvidenceSnapshot['fragments'][number])=>{
    const doc=latest.current.read().imported.find(doc=>doc.id===material.documentId);
    return doc?.structured?originalEvidenceLocator(material,fragment,retainedLibrarySources(doc)):null;
  };
  const originalMaterialCurrent=(material:EvidenceSnapshot['materials'][number],evidence:EvidenceSnapshot)=>{
    const fragments=evidence.fragments.filter(fragment=>fragment.documentId===material.documentId);
    return fragments.length>0&&fragments.every(fragment=>!!originalLocator(material,fragment));
  };
  const originalCurrent=(evidence:EvidenceSnapshot)=>evidence.materials.length===1&&evidence.fragments.length===1
    &&originalMaterialCurrent(evidence.materials[0],evidence);
  const currentVersion=(id:string)=>{
    const html=state?.htmlCaptured?.find(item=>item.documentId===id);
    if(html)return currentLibraryHtmlEvidenceVersion(html,latest.current.read().imported.find(doc=>doc.id===id));
    const held=state?.captured.find(item=>item.documentId===id);
    if(held){
      const doc=latest.current.read().imported.find(item=>item.id===id);
      if(held.libraryLines&&(!doc||!latest.current.canUseLines?.(doc)))return null;
      return currentLibraryEvidenceVersion(held,doc,latest.current.liveText(id));
    }
    const material=state?.session.evidence.materials.find(item=>item.documentId===id);
    return material?.representation==='original-text'&&originalMaterialCurrent(material,state!.session.evidence)?material:null;
  };
  const evidenceCurrent=(evidence:EvidenceSnapshot)=>evidence.materials.every(material=>state?.htmlCaptured?.some(item=>item.documentId===material.documentId)
    ?evidenceAvailability(material,currentVersion(material.documentId))==='current'
    :material.representation==='original-text'?originalMaterialCurrent(material,evidence):evidenceAvailability(material,currentVersion(material.documentId))==='current');
  const collection:EvidenceCollectionBindings={pending:adding,request:draft=>{
    if(!state||saving.current||!latest.current.canSave()||!evidenceCurrent(state.session.evidence)||state.session.evidence.fragments.length>=EVIDENCE_LIMITS.fragments
      ||draft.question.length>2000||typeof draft.allowGeneralKnowledge!=='boolean')return false;
    generation.current++;addition.current={base:state,draft:{...draft}};setAdding(true);setState({...state,open:false});
    latest.current.report('请选择本篇的另一处或其他资料的片段，再用资料问答加入。');return true;
  },cancel:()=>{generation.current++;addition.current=null;setAdding(false);},remove:(documentId,draft,fragmentId)=>{
    if (!state || addition.current || saving.current || !latest.current.canSave()) return false;
    const evidence = removeEvidenceSelection(state.session.evidence, documentId, fragmentId);
    if (!evidence) return false;
    const remaining = evidence.materials[0];
    const doc = evidence.materials.length === 1 ? latest.current.read().imported.find(item => item.id === remaining.documentId) : undefined;
    generation.current++;
    setState({
      session: {...state.session, id:crypto.randomUUID(), evidence,
        initialQuestion:draft.question, initialAllowGeneralKnowledge:draft.allowGeneralKnowledge,prior:draft.prior},
      captured:state.captured.filter(item => evidence.materials.some(material => material.documentId === item.documentId)),
      htmlCaptured:state.htmlCaptured?.filter(item => evidence.fragments.some(fragment => fragment.documentId === item.documentId
        && fragment.start === item.selection.from && fragment.end === item.selection.to)),
      originalMetadata:doc && evidenceCurrent(evidence) ? documentMetadata(doc, remaining.revision) : undefined,
      open:true,
    });
    return true;
  }};
  function adopt(next:QuestionState,expected:typeof addition.current) {
    if(addition.current!==expected)return false;
    if(!expected){setState(next);return true;}
    if(!evidenceCurrent(expected.base.session.evidence)){
      addition.current=null;setAdding(false);setState({...expected.base,open:true});
      latest.current.report('资料版本已变化或缺失，未加入新片段；请重新准备问答范围。');return false;
    }
    try{
      const evidence=appendEvidenceSelection(expected.base.session.evidence,next.session.evidence);
      addition.current=null;setAdding(false);
      setState({session:{...next.session,evidence,originDocumentId:expected.base.session.originDocumentId,
        initialQuestion:expected.draft.question,initialAllowGeneralKnowledge:expected.draft.allowGeneralKnowledge,prior:expected.draft.prior},
        originalMetadata:evidence.materials.length===1?next.originalMetadata:undefined,
        captured:[...expected.base.captured,...next.captured.filter(item=>!expected.base.captured.some(held=>held.documentId===item.documentId))],htmlCaptured:[...(expected.base.htmlCaptured??[]),...(next.htmlCaptured??[])],open:true});return true;
    }catch(error){
      latest.current.report(error instanceof Error&&error.message==='evidence-document-already-selected'
        ?'该片段与已选范围重叠，请选择其他位置。'
        :error instanceof Error&&error.message==='evidence-version-mismatch'
          ?'仅可追加同一版本、同一页或章节的片段。':'组合片段超过本次范围预算，未加入新片段；原范围仍保留。');return false;
    }
  }
  function prepareLines({evidence,captured}:LibraryLines) {
    if(saving.current||!captured.length)return false;
    for(const item of captured){
      const doc=latest.current.read().imported.find(value=>value.id===item.documentId);
      if(!doc||!latest.current.canUseLines?.(doc)||currentLibraryEvidenceVersion(item,doc,latest.current.liveText(doc.id))?.revision!==item.version.revision)
        return false;
    }
    const first=captured[0],doc=latest.current.read().imported.find(value=>value.id===first.documentId);
    return adopt({session:{id:crypto.randomUUID(),evidence,originDocumentId:first.documentId},captured,open:true,
      originalMetadata:captured.length===1&&doc?documentMetadata(doc,first.version.revision):undefined},addition.current);
  }
  function prepareOriginal(input:EvidenceSnapshot,anchorId:string) {
    if(saving.current||!latest.current.canSave())return false;
    try {
      const evidence=normalizeEvidenceSnapshot(input);
      if(!originalCurrent(evidence))return false;
      const material=evidence.materials[0],doc=latest.current.read().imported.find(doc=>doc.id===material.documentId);
      if(!doc)return false;
      generation.current++;
      return adopt({session:{id:crypto.randomUUID(),evidence,anchorId,originDocumentId:material.documentId},captured:[],
        originalMetadata:documentMetadata(doc,material.revision),open:true},addition.current);
    }catch{return false;}
  }
  async function prepare(input:{documentId:string;anchor:TextAnchor;anchorId?:string}) {
    if(!latest.current.canPrepare()||saving.current)return;
    const id=++generation.current,expected=addition.current,host=latest.current,doc=host.read().imported.find(item=>item.id===input.documentId);
    const article=host.reader.current?.querySelector<HTMLElement>('article');
    if(!doc||!article||host.currentDocumentId!==doc.id)return;
    const model=annotationText(article),start=resolveTextAnchor(model.text,input.anchor);
    if(start===null)return;
    try {
      const result=await captureLibraryReadingEvidence(doc,{text:model.text,start,end:start+input.anchor.quote.length});
      if(id!==generation.current||!latest.current.canPrepare()||latest.current.currentDocumentId!==doc.id
        ||currentLibraryEvidenceVersion(result.captured,latest.current.read().imported.find(item=>item.id===doc.id),latest.current.liveText(doc.id))?.revision!==result.captured.version.revision)return;
      adopt({session:{id:crypto.randomUUID(),evidence:result.evidence,anchorId:input.anchorId,originDocumentId:doc.id},captured:[result.captured],
        originalMetadata:documentMetadata(doc,result.captured.version.revision),open:true},expected);
    }catch{latest.current.report('无法准备本次选区，请重新选择正文片段。');}
  }
  async function prepareHtml(input:HtmlReadingSelection|null,anchorId:string) {
    if(!input||saving.current||!latest.current.canPrepareHtml?.()||latest.current.currentDocumentId!==input.documentId){
      latest.current.report('无法准备本次HTML选区，请从当前重排正文重新选择。');return false;
    }
    const id=++generation.current,expected=addition.current,doc=latest.current.read().imported.find(doc=>doc.id===input.documentId);
    if(!doc)return false;
    try{
      const result=await captureLibraryHtmlEvidence(doc,input);
      if(id!==generation.current||!latest.current.canPrepareHtml?.()||latest.current.currentDocumentId!==doc.id
        ||currentLibraryHtmlEvidenceVersion(result.captured,latest.current.read().imported.find(item=>item.id===doc.id))?.revision!==result.captured.version.revision)return false;
      return adopt({session:{id:crypto.randomUUID(),evidence:result.evidence,anchorId,originDocumentId:doc.id},captured:[],htmlCaptured:[result.captured],
        originalMetadata:documentMetadata(doc,result.captured.version.revision),open:true},expected);
    }catch{latest.current.report('无法准备本次HTML选区，请从当前重排正文重新选择。');return false;}
  }
  async function locate(target:Citation, captured:{html?:LibraryHtmlEvidenceVersion;manuscript?:LibraryEvidenceVersion;annotation?:{id:string;fingerprint:string};paired?:PairedReader} = {
    html:state?.htmlCaptured?.find(item=>item.documentId===target.material.documentId&&item.selection.from===target.fragment.start&&item.selection.to===target.fragment.end),
    manuscript:state?.captured.find(item=>item.documentId===target.material.documentId),
  }) {
    const {html,manuscript}=captured;
    const annotationCurrent=()=>{
      if(!captured.annotation)return true;
      const live=latest.current.read().annotations?.find(item=>item.documentId===target.material.documentId&&item.id===captured.annotation!.id);
      return !!live&&live.anchor.fingerprint===captured.annotation.fingerprint&&live.anchor.start===target.fragment.start&&live.anchor.quote===target.quote;
    };
    if(!annotationCurrent())return false;
    if(html){
      const locator=()=>libraryHtmlEvidenceLocator(html,target,latest.current.read().imported.find(doc=>doc.id===html.documentId));
      if(!locator()||!latest.current.locateHtml)return false;
      if(latest.current.currentDocumentId!==html.documentId&&!await latest.current.openDocument(html.documentId))return false;
      const fixed=locator(),reveal=latest.current.locateHtml;return annotationCurrent()&&!!fixed&&!!reveal&&reveal(fixed);
    }
    if(target.material.representation==='original-text') {
      const locator=originalLocator(target.material,target.fragment);
      if(!locator||!latest.current.locateOriginal)return false;
      if(latest.current.currentDocumentId!==locator.documentId&&!await latest.current.openDocument(locator.documentId))return false;
      if(!originalLocator(target.material,target.fragment))return false;
      return latest.current.locateOriginal(locator);
    }
    const manuscriptCurrent=()=>!!manuscript&&evidenceAvailability(target.material,currentLibraryEvidenceVersion(manuscript,
      latest.current.read().imported.find(item=>item.id===manuscript.documentId),latest.current.liveText(manuscript.documentId)))==='current';
    if(!manuscriptCurrent()||!manuscript)return false;
    if(target.fragment.location.unitId==='source-lines'){
      const host=latest.current;
      const {citedLine}=await import('@/lib/library-evidence-lines');
      const doc=latest.current.read().imported.find(item=>item.id===manuscript.documentId);
      if(!doc||!host.locateLines||!latest.current.canUseLines?.(doc)||!manuscriptCurrent())return false;
      const ref=citedLine(manuscript.text,target.fragment,target.quote,target.occurrence);
      return !!ref&&host.locateLines(doc.id,ref);
    }
    if(target.fragment.location.unitId!=='rendered-body')return false;
    const host=latest.current;
    const paired = captured.paired;
    const destination = target.material.documentId;
    if (paired) {
      if (!paired.viewFor(destination) && !await paired.open(destination)) return false;
    } else if (host.currentDocumentId !== destination && !await host.openDocument(destination)) return false;
    const deadline=performance.now()+1500;
    while(performance.now()<deadline) {
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      if(!manuscriptCurrent()||!annotationCurrent())return false;
      const view = paired ? paired.viewFor(destination)
        : latest.current.currentDocumentId === destination ? latest.current.reader.current : null;
      if (!view) continue;
      const article=view.querySelector<HTMLElement>('article');if(!article)continue;
      const model=annotationText(article),fragment=target.fragment;
      if(captured.annotation&&!matchesAnnotationText(model.text,{start:fragment.start,quote:fragment.quote,fingerprint:captured.annotation.fingerprint}))continue;
      if(model.text.slice(fragment.start,fragment.end)!==fragment.quote)continue;
      const offset=target.occurrence??fragment.quote.indexOf(target.quote);
      if(offset<0||!fragment.quote.startsWith(target.quote,offset)||
        (target.occurrence===undefined&&offset!==fragment.quote.lastIndexOf(target.quote)))return false;
      const start=fragment.start+offset,range=annotationRange(model,start,target.quote.length);
      if(!range)return false;
      view.scrollBy({top:range.getBoundingClientRect().top-view.getBoundingClientRect().top-view.clientHeight/2,behavior:'instant'});
      const selection=getSelection();selection?.removeAllRanges();selection?.addRange(range);return true;
    }
    return false;
  }
  async function followNoteCitation(href:string, view:HTMLElement|null, paired?:PairedReader) {
    const origin=paired?.origin ?? latest.current.currentDocumentId;
    const current = () => !!origin && !!view && latest.current.canSave() && (paired
      ? paired.viewFor(origin) === view
      : latest.current.currentDocumentId === origin && latest.current.reader.current === view);
    try {
      if(!current())throw new Error('unavailable');
      const target=readNoteCitation(href), {material,fragment}=target;
      const doc=latest.current.read().imported.find(item=>item.id===material.documentId);
      if(!doc||doc.unloaded)throw new Error('missing-source');
      let manuscript:LibraryEvidenceVersion|undefined, html:LibraryHtmlEvidenceVersion|undefined;
      if(material.representation==='manuscript'&&['rendered-body','source-lines'].includes(fragment.location.unitId)) {
        const captured=await captureLibraryReadingEvidence(doc,{text:target.quote,start:0,end:target.quote.length});
        manuscript=captured.captured;
        if(manuscript.version.revision!==material.revision)throw new Error('source-changed');
      } else if(doc.formatSource?.kind==='html'&&fragment.location.unitId.startsWith('html-safe-reflow:')) {
        const format=doc.formatSource;
        const captured=await captureLibraryHtmlEvidence(doc,{documentId:doc.id,kind:'html',source:format.source,parserVersion:format.parserVersion,
          chapterId:fragment.location.unitId.slice('html-safe-reflow:'.length),basis:'html-safe-reflow',textUnit:'utf16',from:fragment.start,to:fragment.end,quote:target.quote});
        html=captured.captured;
        if(!libraryHtmlEvidenceLocator(html,target,doc)||doc.content.slice(fragment.start,fragment.end)!==target.quote)throw new Error('source-changed');
      } else if(!originalLocator(material,fragment))throw new Error('source-changed');
      if(!current())throw new Error('navigation-changed');
      document.dispatchEvent(new CustomEvent('malo-reading-jump',{detail:{view}}));
      if(await locate(target,{html,manuscript,annotation:target.annotation,paired}))return true;
    } catch { /* An external or edited note may have lost its source identity. */ }
    latest.current.report('原位置无法可靠定位，原句仍保留。');
    return false;
  }
  async function saveNote(input:{request:{evidence:EvidenceSnapshot};markdown:string},name=latest.current.t('资料问答待核笔记.md')) {
    if(saving.current||!latest.current.canSave()||!evidenceCurrent(input.request.evidence))return false;
    saving.current=true;
    try{return await latest.current.exclusive(async()=>{
      if(input.request.evidence.materials.some(material=>material.representation==='original-text')
        &&(!latest.current.prepareOriginalSave||!await latest.current.prepareOriginalSave()))return false;
      if(!latest.current.canSave()||!evidenceCurrent(input.request.evidence))return false;
      const base=latest.current.read();
      const doc:ReaderDocument={id:`local-${crypto.randomUUID()}`,name,content:input.markdown,origin:'本地导入',sourceKind:'untitled',fileKind:'markdown',encoding:'utf-8',addedAt:Date.now()};
      const current=()=>latest.current.canSave()&&evidenceCurrent(input.request.evidence)
        &&base===latest.current.read();
      await latest.current.storage.saveIfCurrent({...base,imported:[...base.imported.filter(item=>item.origin==='本地导入'),doc]},current);
      latest.current.publish(doc,'add');return true;
    });}catch{return false;}finally{saving.current=false;}
  }
  async function exportExtractionCsv(input:ReviewedCsvFileInput):Promise<ReviewedCsvFileResult> {
    const current=()=>input.current()&&evidenceCurrent(input.request.evidence);
    if(!current())throw new Error('extraction-evidence-stale');
    const host=latest.current,document=host.read().imported.find(doc=>doc.id===input.request.evidence.materials[0]?.documentId);
    if(!document)throw new Error('extraction-evidence-stale');
    // The writer freezes these fields before its first await; the library stays live for occupancy.
    const captured=structuredClone({id:document.id,name:document.name,filePath:document.filePath,
      association:document.association,sourceLinks:document.sourceLinks}),bridge=host.fileBridge;
    const output=await import('@/lib/selection-ai-file-output');
    if(!bridge)return output.downloadReviewedCsv({...input,current});
    return output.saveReviewedCsv({...input,current},{bridge,document:captured,
      occupiedPaths:()=>[...new Set(collectOutputSourceManifest(latest.current.read().imported).owners.flatMap(owner=>owner.paths.map(item=>item.path)))]});
  }
  const currentMetadata=(id:string):MetadataSnapshot|null=>{
    const doc=latest.current.read().imported.find(item=>item.id===id),version=currentVersion(id);
    return doc&&version?documentMetadata(doc,version.revision)??null:null;
  };
  async function applyMetadata(approval:ReturnType<typeof prepareMetadataApproval>) {
    const changes=approval.changes,keys=Object.keys(changes);
    if(saving.current||!keys.length||keys.some(key=>key!=='displayName'&&key!=='tags'&&key!=='documentDate')
      ||changes.displayName!==undefined&&(!changes.displayName.trim()||changes.displayName.length>200)
      ||'documentDate' in changes&&!isDocumentDate(changes.documentDate)
      ||changes.tags!==undefined&&(changes.tags.length>32||changes.tags.some(tag=>!tag.trim()||tag.length>64)||new Set(changes.tags).size!==changes.tags.length))return false;
    const matches=()=>{
      const current=currentMetadata(approval.documentId);
      return latest.current.canSave()&&!!current&&!current.locked&&current.revision===approval.expectedRevision
        &&current.displayName===approval.expectedMetadata.displayName&&current.documentDate===approval.expectedMetadata.documentDate
        &&JSON.stringify(current.tags??[])===JSON.stringify(approval.expectedMetadata.tags);
    };
    if(!matches())return false;saving.current=true;
    try{return await latest.current.exclusive(async()=>{
      const material=state?.session.evidence.materials.find(item=>item.documentId===approval.documentId);
      if(material?.representation==='original-text'&&(!latest.current.prepareOriginalSave||!await latest.current.prepareOriginalSave()))return false;
      if(!matches())return false;
      const base=latest.current.read(),doc=base.imported.find(item=>item.id===approval.documentId)!;
      const next={...doc,...changes};
      await latest.current.storage.saveIfCurrent({...base,imported:base.imported.filter(item=>item.origin==='本地导入').map(item=>item.id===doc.id?next:item)},
        ()=>matches()&&base===latest.current.read());
      latest.current.publish(next,'update');return true;
    });}catch{return false;}finally{saving.current=false;}
  }
  const originalActions:OriginalAiEvidenceActions={current:originalCurrent,question:prepareOriginal,
    locate:async evidence=>{const material=evidence.materials[0],fragment=evidence.fragments[0];return !!material&&!!fragment&&locate({material,fragment,quote:fragment.quote});},
    saveNote:input=>saveNote({request:{evidence:input.evidence},markdown:input.markdown},latest.current.t('原件AI辅助待核笔记.md'))};
  const citationOrigin=useRef<{documentId:string;top:number} | undefined>(undefined);
  async function backToAnswer(){
    const source=citationOrigin.current;
    const id=state?.session.id;
    citationOrigin.current=undefined;
    if(source&&latest.current.currentDocumentId&&latest.current.currentDocumentId!==source.documentId&&
        latest.current.read().imported.some(doc=>doc.id===source.documentId)){
      if(await latest.current.openDocument(source.documentId))requestAnimationFrame(()=>{
        const reader=latest.current.reader.current;
        if(reader&&latest.current.currentDocumentId===source.documentId)reader.scrollTop=source.top;
      });
    }
    setState(value=>value&&value.session.id===id?{...value,open:true,viewingCitation:false}:value);
  }
  async function locatePanelCitation(target:Citation) {
    const modal = !!document.querySelector('.selection-ai-question-panel:modal,.selection-ai-data-panel:modal');
    const sessionId = state?.session.id;
    const host=latest.current, origin=host.currentDocumentId&&{documentId:host.currentDocumentId,top:host.reader.current?.scrollTop??0};
    const found = await locate(target);
    if(found){
      if(!state?.viewingCitation)citationOrigin.current=origin||undefined;
      setState(value => value?.session.id === sessionId && value?.open
        ? {...value,open:!modal,viewingCitation:true} : value);
    }
    return found;
  }
  return {state,prepare,prepareHtml,prepareLines,backToAnswer,currentVersion,locate:locatePanelCitation,followNoteCitation,saveNote,currentMetadata,applyMetadata,originalActions,exportExtractionCsv,collection,
    end:()=>{generation.current++;addition.current=null;setAdding(false);setState(null);},
    dismiss:()=>setState(value=>value?{...value,open:false,viewingCitation:false}:null),
    show:()=>setState(value=>value?{...value,open:true,viewingCitation:false}:null)};
}
