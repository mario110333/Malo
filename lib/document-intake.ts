import type { ReaderDocument } from './documents';
import type { ReaderSnapshot, ReaderStorage } from './reader-storage';
import type { LibraryRecognition } from './library-structured';
import { withStructuredWorking, libraryRecognitionVersions, LIBRARY_RECOGNITION_MAX_VERSIONS, validateLibraryRecognition, validateLibraryRecognitionOptions, validateLibraryRecognitionVersions } from './library-structured';
import { validateDraftSnapshot, type DraftResource } from './structured-draft-store';
import type { ImageQuickTaskHandoff } from './image-quick-task';
import { retainedLibrarySources } from './library-external-sources';
import { createLibraryRecognitionStore } from './library-recognition-store';
import { draftFromRecognition, validateSourceRegion } from './document-intelligence';
import { originalRecognitionOptionsVersion, createOriginalRecognitionBackend, type OriginalRecognitionOptions } from './original-recognition-backend';
import { openOriginalSource } from './original-source';
import { runRecognitionTask } from './recognition-task-runner';
import { basicRecognitionEngines } from './local-ocr-package';
import { createLocalOcrClient } from './local-ocr-client';
import type { RecognitionBackend } from './recognition-task-runner';
import { validateTaskSpec, type RecognitionTask } from './recognition-task-store';
import { finishImportResult, nextImportOrder, type ImportResult, type ImportOutcome } from './import-results';

export const ORIGINAL_FILE_ACCEPT='.pdf,.png,.jpg,.jpeg,.webp';
export const isOriginalFile=(name:string)=>/\.(pdf|png|jpe?g|webp)$/i.test(name);
const basicEngines = basicRecognitionEngines;
export type DocumentIntakeState={ activity:'idle'|'importing'|'saving-original'|'recognizing'; documentId:string|null; error:string; committedIds?:string[]; importResult?:ImportResult };
export type DocumentIntakeHost={
  storage:ReaderStorage;
  read():ReaderSnapshot;
  // Hosts with tabs restore tabSession before activeId. Project the tabs
  // without publishing until the resource transaction has committed.
  tabsForOpen?(id:string):ReaderSnapshot['tabSession'];
  publish(doc:ReaderDocument,kind:'add'|'existing'|'recognition'|'working',activate?:boolean):void;
  onPersisting(value:boolean):void;
};
export type DocumentIntakeBatchContext={signal:AbortSignal;exclusive<T>(work:()=>Promise<T>):Promise<T>;committed(ids:string[]):void;result(file:File,outcome:ImportOutcome):void};
export type DocumentIntakeCloseLease={exclusive<T>(work:()=>Promise<T>):Promise<T>;release():void};
export function parseRecognitionPages(input:string,count:number):number[] {
  if (!Number.isSafeInteger(count)||count<1)throw new Error('invalid-recognition-selection');
  const result=new Set<number>();
  for (const part of input.trim().split(/[,，]/)) {
    const match=/^\s*(\d+)(?:\s*[-—]\s*(\d+))?\s*$/.exec(part);
    if(!match)throw new Error('invalid-recognition-selection');
    const start=Number(match[1]),end=Number(match[2]??match[1]);
    if(start<1||end<start||end>count)throw new Error('invalid-recognition-selection');
    if(end-start>=128)throw new Error('recognition-selection-budget');
    for(let page=start;page<=end;page++){result.add(page-1);if(result.size>128)throw new Error('recognition-selection-budget');}
  }
  return [...result].sort((a,b)=>a-b);
}
// One controller owns the current import/run. Machine checkpoints use the main
// library transaction; human content is changed only by the explicit apply action.
export function createDocumentIntakeController(host:DocumentIntakeHost,options:{assetBase:string;backendFactory?:(document:ReaderDocument,signal:AbortSignal)=>Promise<RecognitionBackend>;sourceFactory?:typeof openOriginalSource}) {
  let state:DocumentIntakeState={activity:'idle',documentId:null,error:''};
  type Operation={controller:AbortController;done:Promise<void>};
  const listeners=new Set<()=>void>();let operation:Operation|undefined,pending=Promise.resolve();
  let closeLease:DocumentIntakeCloseLease|undefined;
  let activeTaskId:string|undefined;
  const report=(patch:Partial<DocumentIntakeState>)=>{state={...state,...patch};listeners.forEach(listener=>listener());};
  const document=(id:string)=>{const doc=host.read().imported.find(item=>item.id===id);if(!doc?.structured||!doc.recognition)throw new Error('recognition-library-target-changed');return doc;};
  function enqueue<T>(work:()=>Promise<T>) {
    const job=pending.then(async()=>{host.onPersisting(true);try{return await work();}finally{host.onPersisting(false);}});
    pending=job.then(()=>{},()=>{});return job;
  }
  function exclusive<T>(work:()=>Promise<T>) {
    if(closeLease)return Promise.reject(new Error('document-close-in-progress'));
    return enqueue(work);
  }
  async function flush() { let tail:Promise<void>;do{tail=pending;await tail;}while(tail!==pending); }
  function commit(id:string,change:(doc:ReaderDocument)=>ReaderDocument,kind:'recognition'|'working') {
    return enqueue(async()=>{
      const snapshot=host.read(),doc=document(id),next=change(doc);
        await host.storage.save({...snapshot,imported:snapshot.imported.filter(item=>item.origin==='本地导入').map(item=>item.id===id?next:item)});
        host.publish(next,kind);return next;
    });
  }
  const store=(id:string)=>createLibraryRecognitionStore({read:()=>document(id).recognition!,retainedSources:()=>retainedLibrarySources(document(id)),commit:async change=>(await commit(id,doc=>({...doc,recognition:change(structuredClone(doc.recognition!))}),'recognition')).recognition!},id);
  async function stopInterrupted(id:string,taskId:string) {
    const task=document(id).recognition!.task;
    if(task?.id===taskId&&task.state==='running')await store(id).finish(task.id,task.revision,task.runId!,'interrupted',Date.now());
  }
  async function openedOriginal(doc:ReaderDocument,signal:AbortSignal) {
    const spec=doc.recognition!.spec;
    const resources=await host.storage.resourcesFor({imported:[doc]});signal.throwIfAborted();
    const source=[doc.structured!.working,doc.structured!.saved].flatMap(snapshot=>snapshot?.sources??[]).find(item=>item.sourceId===spec.source.sourceId&&item.byteVersion===spec.source.byteVersion&&item.byteLength===spec.source.byteLength);
    const resource=resources.find(item=>item.id===source?.resourceId);
    if(!source||!resource||resource.role!=='original'||resource.bytes.size!==spec.source.byteLength)throw new Error('recognition-source-changed');
    const opened=await openOriginalSource(resource.bytes,{sourceId:source.sourceId,name:doc.name,signal,maxBytes:32*1024*1024});
    if(opened.source.byteVersion!==spec.source.byteVersion||opened.source.byteLength!==spec.source.byteLength||opened.pageCount!==spec.pageCount){await opened.dispose();throw new Error('recognition-source-changed');}
    return opened;
  }
  async function continueTask(id:string,taskStore:ReturnType<typeof store>,task:RecognitionTask,backend:RecognitionBackend,signal:AbortSignal) {
    activeTaskId=task.id;
    try{await runRecognitionTask({store:taskStore,taskId:task.id,source:task.spec.source,backend,signal,retryFailed:true,resumeInterrupted:true});}
    catch(error){try{await stopInterrupted(id,task.id);}catch{report({error:'recognition-checkpoint-save-failed'});}throw error;}
  }
  function launch(activity:DocumentIntakeState['activity'],id:string|null,work:(signal:AbortSignal)=>Promise<void>) {
    if(closeLease)return Promise.reject(new Error('document-close-in-progress'));
    if(operation) return Promise.reject(new Error('recognition-engine-busy'));
    let resolve!:()=>void,reject!:(error:unknown)=>void;
    const owner:Operation={controller:new AbortController(),done:new Promise<void>((yes,no)=>{resolve=yes;reject=no;})};
    // Register before listeners or any user callback/await can re-enter intake.
    operation=owner;activeTaskId=undefined;report({activity,documentId:id,error:'',committedIds:[]});
    void Promise.resolve().then(()=>work(owner.controller.signal)).catch((error:unknown)=>{
      if(!(owner.controller.signal.aborted && error instanceof DOMException && error.name==='AbortError'))report({error:error instanceof Error?error.message:'recognition-engine-failed'});
      throw error;
    }).finally(()=>{if(operation===owner){operation=undefined;report({activity:'idle'});}}).then(resolve,reject);
    return owner.done;
  }
  const committed=(ids:string[])=>report({committedIds:[...new Set([...(state.committedIds??[]),...ids])]});
  function snapshotWithOriginal(doc:ReaderDocument,activate:boolean):ReaderSnapshot {
    const live=host.read();
    return {
      ...live,
      activeId:activate?doc.id:live.activeId,
      tabSession:activate&&host.tabsForOpen?host.tabsForOpen(doc.id):live.tabSession,
      imported:[...live.imported.filter(item=>item.origin==='本地导入'),doc],
    };
  }
  async function importOriginal(file:File,folderId:string,signal:AbortSignal,onCommitted?:(id:string,existing:boolean)=>void,activate=true) {
    signal.throwIfAborted();
    if(!isOriginalFile(file.name))throw new Error('original-source-unsupported');
    const mayAlreadyExist=!/\.pdf$/i.test(file.name) && host.read().imported.some(item=>item.name===file.name &&
      (item.folderId??'')===folderId && item.recognition?.spec.source.byteLength===file.size);
    if(!mayAlreadyExist) await host.storage.checkOriginalIntakeCapacity(file.size);
    signal.throwIfAborted();
    const id=crypto.randomUUID(),sourceId=crypto.randomUUID(),resourceId=crypto.randomUUID();
    const original=await (options.sourceFactory??openOriginalSource)(file,{sourceId,name:file.name,signal,maxBytes:32*1024*1024});
    let primary:unknown,failed=false;
    try{
      signal.throwIfAborted();const now=Date.now();
      const snapshot={content:{schema:1 as const,materialId:id,blocks:[]},sources:[{...original.source,resourceId}],resourceIds:[resourceId]};
      const recognition:LibraryRecognition={schema:1,spec:{materialId:id,source:{...original.source},pageCount:original.pageCount,selectedPages:[0],optionsVersion:await originalRecognitionOptionsVersion({}),engines:basicEngines(original.kind==='pdf')},options:{},accepted:[]};
      const header=new Uint8Array(await file.slice(0,12).arrayBuffer());
      const mediaType=original.kind==='pdf'?'application/pdf':header[0]===137?'image/png':header[0]===255?'image/jpeg':'image/webp';
      const resource:DraftResource={id:resourceId,role:'original',mediaType,byteVersion:original.source.byteVersion,bytes:new Blob([file],{type:mediaType})};
      const doc:ReaderDocument={id,name:file.name,content:'',origin:'本地导入',sourceKind:'imported',folderId,addedAt:now,lastOpened:activate ? now : undefined,structured:{schema:1,id:crypto.randomUUID(),materialId:id,revision:1,saved:snapshot,working:null,savedAt:now,updatedAt:now},recognition};
      signal.throwIfAborted();report({activity:'saving-original',documentId:id});
      await enqueue(async()=>{
        // Last cancellation boundary is inside the shared write queue. Once
        // saveWithResources starts, let it settle and publish actual success.
        signal.throwIfAborted();const current=host.read();
        const existing=original.kind==='image' && current.imported.find(item=>item.name===file.name &&
          (item.folderId??'')===folderId && item.recognition?.spec.source.byteVersion===original.source.byteVersion &&
          item.recognition.spec.source.byteLength===original.source.byteLength);
        if(existing){
          host.publish(existing,'existing',activate);committed([existing.id]);onCommitted?.(existing.id,true);return;
        }
        if(mayAlreadyExist) await host.storage.checkOriginalIntakeCapacity(file.size);
        signal.throwIfAborted();
        await host.storage.saveWithResources(snapshotWithOriginal(doc,activate),[resource]);
        committed([id]);host.publish(doc,'add',activate);onCommitted?.(id,false);
      });
    }catch(error){failed=true;primary=error;}
    try{await original.dispose();}catch(error){if(failed)throw new AggregateError([primary,error],'original-intake-and-release-failed');throw error;}
    if(failed)throw primary;
  }
  return {
    getSnapshot:()=>state,subscribe(this:void,listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    flush,
    exclusive,
    acceptImageQuickTask(handoff: ImageQuickTaskHandoff) {
      if(operation)return Promise.reject(new Error('recognition-engine-busy'));
      // Capture before joining the shared write queue; callers cannot retarget it.
      const {name,snapshot,resources,recognition}=structuredClone(handoff),id=snapshot.content.materialId;
      validateDraftSnapshot(snapshot,id);validateLibraryRecognition(recognition);
      const source=snapshot.sources[0],resource=resources[0],page=recognition.accepted[0];
      if(!name||name.length>32767||recognition.spec.materialId!==id||recognition.spec.pageCount!==1||
        recognition.task?.state!=='completed'||recognition.accepted.length!==1||!page||
        snapshot.sources.length!==1||snapshot.resourceIds.length!==1||resources.length!==1||
        !resource||resource.role!=='original'||!['image/png','image/jpeg','image/webp'].includes(resource.mediaType)||
        source?.resourceId!==resource.id||snapshot.resourceIds[0]!==resource.id||
        JSON.stringify(recognition.spec.source)!==JSON.stringify({sourceId:source.sourceId,byteVersion:source.byteVersion,byteLength:source.byteLength})||
        JSON.stringify(snapshot.content)!==JSON.stringify(draftFromRecognition([page])))throw new Error('image-short-handoff-invalid');
      return exclusive(async()=>{
        const base=host.read(),existing=base.imported.find(doc=>doc.id===id);
        if(existing){
          if(existing.recognition?.task?.id!==recognition.task!.id||JSON.stringify(existing.recognition.spec)!==JSON.stringify(recognition.spec)||
            JSON.stringify(existing.recognition.accepted.map(page=>page.id))!==JSON.stringify(recognition.accepted.map(page=>page.id)))throw new Error('image-short-handoff-conflict');
          return existing; // Acknowledged retry preserves any later human edits.
        }
        await host.storage.checkOriginalIntakeCapacity(resource.bytes.size);
        const now=Date.now(),doc:ReaderDocument={id,name,content:'',origin:'本地导入',sourceKind:'imported',folderId:'',addedAt:now,lastOpened:now,
          structured:{schema:1,id:crypto.randomUUID(),materialId:id,revision:1,saved:snapshot,working:null,savedAt:now,updatedAt:now},recognition};
        await host.storage.saveWithResources(snapshotWithOriginal(doc,true),resources);
        committed([id]);host.publish(doc,'add');return doc;
      });
    },
    isClosing:()=>!!closeLease,
    beginClose() {
      if(closeLease)return closeLease;
      const lease:DocumentIntakeCloseLease={
        exclusive<T>(work:()=>Promise<T>){
          if(closeLease!==lease)return Promise.reject(new Error('document-close-in-progress'));
          return enqueue(async()=>{if(closeLease!==lease)throw new Error('document-close-in-progress');return work();});
        },
        release(){if(closeLease===lease)closeLease=undefined;},
      };
      closeLease=lease;operation?.controller.abort();return lease;
    },
    importBatch(files:readonly File[],folderId='',handlers:{onFinished?:(report:ImportResult)=>void;onFirst?:(id:string)=>void;prepare?:(signal:AbortSignal)=>Promise<boolean>;texts?:(files:File[],folderId:string,context:DocumentIntakeBatchContext)=>Promise<void|'keep-reading'>}={}) {
      const accepted=[...files],parent=folderId;
      return launch('importing',null,async signal=>{
        let batch:ImportResult={id:crypto.randomUUID(),order:nextImportOrder(),items:accepted.map((file,index)=>({key:String(index),name:file.name,path:file.webkitRelativePath||undefined,kind:'file',status:'pending'})),complete:false,cancelled:false};
        const publish=()=>{if(!state.importResult||state.importResult.id===batch.id)report({importResult:batch});};
        report({importResult:batch});
        let firstDelivered = false;
        const result=(file:File,outcome:ImportOutcome)=>{
          const index=accepted.findIndex((candidate,index)=>candidate===file&&batch.items[index].status==='pending');
          if(index<0)return;
          batch={...batch,items:batch.items.map((item,at)=>at===index?{...item,...outcome}:item)};publish();
          // Original files and text take different processing paths. Only the
          // first successful item in selection order may take the foreground.
          if (handlers.onFirst && !firstDelivered && !signal.aborted) {
            const first = batch.items.find(item => ['pending','added','existing'].includes(item.status));
            if (first?.documentId && first.status !== 'pending') {
              firstDelivered = true;
              handlers.onFirst(first.documentId);
            }
          }
        };
        let failure:unknown;
        try {
        signal.throwIfAborted();
        if(handlers.prepare && !await handlers.prepare(signal)){batch=finishImportResult(batch,true);publish();return;}
        signal.throwIfAborted();
        const texts=accepted.filter(file=>!isOriginalFile(file.name));
        let activateOriginals=true;
        if(texts.length){
          if(!handlers.texts)throw new Error('original-source-unsupported');
          const focus=await handlers.texts(texts,parent,{signal,committed,result,exclusive:work=>enqueue(async()=>{signal.throwIfAborted();return work();})});
          activateOriginals=focus!=='keep-reading';
        }
        for(const file of accepted.filter(file=>isOriginalFile(file.name))){
          signal.throwIfAborted();report({activity:'importing',documentId:null});
          try { await importOriginal(file,parent,signal,(id,existing)=>result(file,{status:existing?'existing':'added',documentId:id,reason:existing?'已在资料库中':'原件已保存到资料库，未改动磁盘原文件。'}),activateOriginals && !handlers.onFirst);
            activateOriginals=false; }
          catch(error) { if(!(signal.aborted&&error instanceof DOMException&&error.name==='AbortError'))result(file,{status:'failed',reason:'原件读入未完成。',error:error instanceof Error?error.message:undefined});throw error; }
        }
        }catch(error){failure=error;throw error;}
        finally { batch=finishImportResult(batch,batch.cancelled||signal.aborted,failure instanceof Error?failure.message:undefined);publish();handlers.onFinished?.(batch); }
      });
    },
    importFile(file:File,folderId='') {
      return launch('importing',null,signal=>importOriginal(file,folderId,signal));
    },
    run(id:string,pages?:number[]) {
      return launch('recognizing',id,async signal=>{
        const initial=document(id),taskStore=store(id);
        let task=initial.recognition!.task;
        if(!task){const spec=structuredClone(initial.recognition!.spec);if(pages)spec.selectedPages=[...pages];
          // Source replacement may retain a complex result's engine metadata.
          // This action explicitly runs the installed basic engine, not that model.
          const resources=await host.storage.resourcesFor({imported:[initial]});signal.throwIfAborted();
          const source=retainedLibrarySources(initial).find(item=>item.sourceId===spec.source.sourceId&&item.byteVersion===spec.source.byteVersion&&item.byteLength===spec.source.byteLength);
          spec.engines=basicEngines(resources.find(item=>item.id===source?.resourceId)?.mediaType==='application/pdf');
          task=JSON.stringify(spec.engines)===JSON.stringify(initial.recognition!.spec.engines)
            ?await taskStore.create(crypto.randomUUID(),spec,Date.now())
            :await taskStore.newVersion(crypto.randomUUID(),spec,initial.recognition!.options,Date.now(),signal);}
        else if(pages&&JSON.stringify(pages)!==JSON.stringify(task.spec.selectedPages))throw new Error('recognition-scope-fixed');
        activeTaskId=task.id;
        if(task.state==='completed')return;
        signal.throwIfAborted();
        let backend:RecognitionBackend;
        if(options.backendFactory)backend=await options.backendFactory(document(id),signal);
        else {
          const doc=document(id),opened=await openedOriginal(doc,signal);
          try{backend=createOriginalRecognitionBackend(opened,()=>createLocalOcrClient({assetBase:options.assetBase,language:doc.recognition!.options.language}),doc.recognition!.options);}catch(error){await opened.dispose();throw error;}
        }
        await continueTask(id,taskStore,task,backend,signal);
      });
    },
    newVersion(id:string,pages:number[],settings?:OriginalRecognitionOptions) {
      return launch('recognizing',id,async signal=>{
        const initial=document(id),recognition=initial.recognition!;
        if(recognition.task?.state==='running')throw new Error('recognition-engine-busy');
        if(libraryRecognitionVersions(recognition).length>=LIBRARY_RECOGNITION_MAX_VERSIONS)throw new Error('recognition-version-budget');
        const nextOptions=structuredClone(settings??recognition.options);validateLibraryRecognitionOptions(nextOptions);
        const spec=structuredClone(recognition.spec);spec.selectedPages=[...pages];validateTaskSpec(spec);
        if(spec.selectedPages.length>128)throw new Error('recognition-selection-budget');
        if(nextOptions.region&&spec.selectedPages.length!==1)throw new Error('recognition-region-single-page');
        spec.selectedPages.sort((a,b)=>a-b);
        await validateLibraryRecognitionVersions([initial]);
        spec.optionsVersion=await originalRecognitionOptionsVersion(nextOptions);signal.throwIfAborted();
        const opened=await openedOriginal(initial,signal);
        let backend:RecognitionBackend|undefined,started=false;
        try{
          spec.engines=basicEngines(opened.kind==='pdf');
          if(nextOptions.region)validateSourceRegion(nextOptions.region,await opened.geometry(spec.selectedPages[0]));
          signal.throwIfAborted();
          const proposed={...initial,recognition:{...recognition,spec,options:nextOptions}};
          if(options.backendFactory){backend=await options.backendFactory(proposed,signal);await opened.dispose();}
          else backend=createOriginalRecognitionBackend(opened,()=>createLocalOcrClient({assetBase:options.assetBase,language:nextOptions.language}),nextOptions);
          signal.throwIfAborted();
          const taskStore=store(id),task=await taskStore.newVersion(crypto.randomUUID(),spec,nextOptions,Date.now(),signal);
          started=true;await continueTask(id,taskStore,task,backend,signal);
        }finally{
          if(!started){if(backend)await backend.close();else await opened.dispose();}
        }
      });
    },
    async apply(id:string) {
      if(closeLease)throw new Error('document-close-in-progress');
      if(operation)throw new Error('recognition-engine-busy');
      return exclusive(async()=>{
        const snapshot=host.read(),doc=document(id);
        if(doc.locked)throw new Error('recognition-target-locked');
        const draft=(doc.structured!.working??doc.structured!.saved)!;
        if(draft.content.blocks.length)throw new Error('recognition-human-draft-protected');
        const candidates=doc.recognition!.candidates??[];
        if(!candidates.length)throw new Error('missing-recognition-pages');
        const next=withStructuredWorking(doc,{...draft,content:draftFromRecognition(candidates)},Date.now());
        const result={...next,structuredView:next.structuredView && {...next.structuredView,mode:'proofread' as const,narrowTab:'draft' as const},
          recognition:{...doc.recognition!,accepted:structuredClone(candidates)}};
        await host.storage.save({...snapshot,imported:snapshot.imported.filter(item=>item.origin==='本地导入').map(item=>item.id===id?result:item)});
        host.publish(result,'working');return result;
      });
    },
    async cancel() {
      const owner=operation,taskId=activeTaskId,id=state.documentId;owner?.controller.abort();
      let failure:unknown;
      try{await owner?.done;}catch(error){if(!(error instanceof DOMException&&error.name==='AbortError'))failure=error;}
      await flush();
      if(id&&taskId){const doc=host.read().imported.find(item=>item.id===id);if(doc?.recognition?.task?.id===taskId&&doc.recognition.task.state==='running')await stopInterrupted(doc.id,taskId);}
      if(failure!==undefined)throw failure;
    },
  };
}
export type DocumentIntakeController=ReturnType<typeof createDocumentIntakeController>;
