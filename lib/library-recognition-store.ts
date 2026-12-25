import { validateRecognitionTask, validateTaskSpec, validateTaskResult, type RecognitionTask, type RecognitionTaskStore, type RecognitionTaskSpec } from './recognition-task-store';
import type { RecognitionPage, SourceVersion } from './document-intelligence';
import { libraryRecognitionVersions, LIBRARY_RECOGNITION_MAX_VERSIONS, sameLibrarySourceVersion, validateLibraryRecognition, validateLibraryRecognitionOptions, type LibraryRecognition } from './library-structured';
import { originalRecognitionOptionsVersion, type OriginalRecognitionOptions } from './original-recognition-backend';

export type LibraryRecognitionHost = {
  read():LibraryRecognition;
  retainedSources?():SourceVersion[];
  // The host serializes this transform with live library edits and persists
  // candidate/checkpoint together before publication. No second task database.
  commit(change:(current:LibraryRecognition)=>LibraryRecognition):Promise<LibraryRecognition>;
};
export function createLibraryRecognitionStore(host:LibraryRecognitionHost, materialId:string):RecognitionTaskStore & {
  newVersion(id:string,spec:RecognitionTaskSpec,options:OriginalRecognitionOptions,now:number,signal?:AbortSignal):Promise<RecognitionTask>;
} {
  const databaseName='moonreader-library';
  const captured=() => structuredClone(host.read());
  const checkedTask=(value:LibraryRecognition, id:string) => {
    const task=value.task;
    if (!task || task.id!==id) throw new Error('missing-recognition-task');
    validateRecognitionTask(task);return task;
  };
  const mutate=async(id:string, expected:number, now:number, change:(task:RecognitionTask)=>RecognitionTask, page?:RecognitionPage) => {
    const result=await host.commit(current=>{
      const task=checkedTask(current,id);
      if(task.revision!==expected) throw new Error('recognition-revision-conflict');
      if(!Number.isFinite(now)||now<0)throw new Error('invalid-recognition-task-time');
      const next={...change(structuredClone(task)),revision:expected+1,updatedAt:now};validateRecognitionTask(next);
      let candidates=current.candidates??[];
      if(page){
        validateTaskResult(next.spec,page);
        if(new Blob([JSON.stringify(page)]).size>512*1024)throw new Error('recognition-result-budget');
        const previous=candidates.find(item=>item.pageIndex===page.pageIndex);
        if(previous&&JSON.stringify(previous)!==JSON.stringify(page))throw new Error('recognition-cache-conflict');
        if(!previous)candidates=[...candidates,structuredClone(page)];
      }
      return {...current,task:next,candidates};
    });
    return structuredClone(result.task!);
  };
  const owned=(task:RecognitionTask, run:string) => {if(task.state!=='running'||task.runId!==run)throw new Error('recognition-run-conflict');return task;};
  const readyTask=(id:string,spec:RecognitionTaskSpec,now:number):RecognitionTask => {
    const task:RecognitionTask={schema:1,id,revision:1,spec,state:'ready',runId:null,pages:spec.selectedPages.map(pageIndex=>({pageIndex,state:'pending',attempts:0,resultId:null,errorCode:null})),createdAt:now,updatedAt:now};
    validateRecognitionTask(task);return task;
  };
  return {
    databaseName,close:()=>{},
    async create(id:string,spec:RecognitionTaskSpec,now:number){
      const value=structuredClone(spec);validateTaskSpec(value);
      if(value.materialId!==materialId||value.selectedPages.length>128)throw new Error('recognition-selection-budget');
      value.selectedPages.sort((a,b)=>a-b);
      const result=await host.commit(current=>{
        if(current.task)throw new Error('recognition-revision-conflict');
        if(value.materialId!==current.spec.materialId||!sameLibrarySourceVersion(value.source,current.spec.source)||value.pageCount!==current.spec.pageCount||value.optionsVersion!==current.spec.optionsVersion||JSON.stringify(value.engines)!==JSON.stringify(current.spec.engines))throw new Error('recognition-source-changed');
        if((current.history??[]).some(version=>version.task.id===id))throw new Error('recognition-revision-conflict');
        const task=readyTask(id,value,now);
        return {...current,spec:value,task,candidates:[]};
      });return structuredClone(result.task!);
    },
    async newVersion(id,spec,options,now,signal){
      const value=structuredClone(spec),settings=structuredClone(options);validateTaskSpec(value);validateLibraryRecognitionOptions(settings);
      if(value.materialId!==materialId||value.selectedPages.length>128)throw new Error('recognition-selection-budget');
      if(settings.region&&value.selectedPages.length!==1)throw new Error('recognition-region-single-page');
      if(await originalRecognitionOptionsVersion(settings)!==value.optionsVersion)throw new Error('recognition-options-changed');
      const previous=captured();validateLibraryRecognition(previous);
      if(await originalRecognitionOptionsVersion(previous.options)!==previous.spec.optionsVersion)throw new Error('recognition-options-changed');
      for(const version of previous.history??[])if(await originalRecognitionOptionsVersion(version.options)!==version.task.spec.optionsVersion)throw new Error('recognition-options-changed');
      signal?.throwIfAborted();
      value.selectedPages.sort((a,b)=>a-b);
      const result=await host.commit(current=>{
        signal?.throwIfAborted();
        validateLibraryRecognition(current);
        if(JSON.stringify([current.spec,current.options,current.task,current.candidates,current.history])!==JSON.stringify([previous.spec,previous.options,previous.task,previous.candidates,previous.history]))throw new Error('recognition-revision-conflict');
        if(current.task?.state==='running')throw new Error('recognition-engine-busy');
        if(libraryRecognitionVersions(current).length>=LIBRARY_RECOGNITION_MAX_VERSIONS)throw new Error('recognition-version-budget');
        const retained=host.retainedSources?.();
        if(value.materialId!==current.spec.materialId ||
            (retained ? !retained.some(source=>sameLibrarySourceVersion(source,value.source)) : !sameLibrarySourceVersion(value.source,current.spec.source)) ||
            (sameLibrarySourceVersion(value.source,current.spec.source)&&value.pageCount!==current.spec.pageCount) ||
            (!retained&&JSON.stringify(value.engines)!==JSON.stringify(current.spec.engines)))throw new Error('recognition-source-changed');
        if(libraryRecognitionVersions(current).some(version=>version.task.id===id))throw new Error('recognition-revision-conflict');
        const history=[...(current.history??[])];
        if(current.task){
          const archived=structuredClone(current.task);
          if(archived.state==='ready'||archived.state==='interrupted')archived.state='cancelled';
          history.push({task:archived,candidates:structuredClone(current.candidates??[]),options:structuredClone(current.options)});
        }
        const next={...current,spec:value,options:settings,task:readyTask(id,value,now),candidates:[],history};
        validateLibraryRecognition(next);return next;
      });return structuredClone(result.task!);
    },
    async get(id){const value=captured();return value.task?.id===id?checkedTask(value,id):undefined;},
    async cached(spec,index){validateTaskSpec(spec);if(!spec.selectedPages.includes(index))throw new Error('recognition-page-not-selected');const value=captured();if(JSON.stringify(spec)!==JSON.stringify(value.spec))return undefined;const page=value.candidates?.find(page=>page.pageIndex===index);if(page)validateTaskResult(spec,page);return page;},
    async result(id,index){const value=captured(),task=checkedTask(value,id),checkpoint=task.pages.find(page=>page.pageIndex===index);if(!checkpoint)throw new Error('recognition-page-not-selected');if(!checkpoint.resultId)return undefined;const page=value.candidates?.find(page=>page.id===checkpoint.resultId);if(!page)throw new Error('missing-recognition-checkpoint-result');return page;},
    begin(id,revision,run,options,now){return mutate(id,revision,now,task=>{
      if((task.state==='running'||task.state==='interrupted')&&!options.resumeInterrupted)throw new Error('recognition-resume-required');
      return {...task,state:'running',runId:run,pages:task.pages.map(page=>page.state==='running'||(page.state==='failed'&&options.retryFailed)?{...page,state:'pending',errorCode:null}:page)};
    });},
    claim(id,revision,run,index,now){return mutate(id,revision,now,task=>{owned(task,run);if(task.pages.some(page=>page.state==='running')||!task.pages.some(page=>page.pageIndex===index&&page.state==='pending'))throw new Error('recognition-page-not-pending');return {...task,pages:task.pages.map(page=>page.pageIndex===index?{...page,state:'running',attempts:page.attempts+1}:page)};});},
    checkpoint(id,revision,run,page,now){return mutate(id,revision,now,task=>{owned(task,run);validateTaskResult(task.spec,page);if(!task.pages.some(item=>item.pageIndex===page.pageIndex&&item.state==='running'))throw new Error('recognition-page-not-running');return {...task,pages:task.pages.map(item=>item.pageIndex===page.pageIndex?{...item,state:page.state as 'complete'|'blank',resultId:page.id,errorCode:null}:item)};},structuredClone(page));},
    failPage(id,revision,run,index,error,now){return mutate(id,revision,now,task=>{owned(task,run);if(!task.pages.some(page=>page.pageIndex===index&&page.state==='running'))throw new Error('recognition-page-not-running');return {...task,pages:task.pages.map(page=>page.pageIndex===index?{...page,state:'failed',errorCode:error}:page)};});},
    finish(id,revision,run,stop,now){return mutate(id,revision,now,task=>{owned(task,run);const pages=task.pages.map(page=>page.state==='running'?{...page,state:'pending' as const}:page);return {...task,pages,runId:null,state:stop??(pages.every(page=>['complete','blank'].includes(page.state))?'completed':'partial')};});},
  };
}
