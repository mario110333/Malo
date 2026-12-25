import { ReaderStorage, type ReaderSnapshot } from '../../lib/reader-storage';
import { createDocumentIntakeController, type DocumentIntakeController, type DocumentIntakeHost } from '../../lib/document-intake';
import { openOriginalSource } from '../../lib/original-source';
import { taskPage } from './recognition-task-fixture';
import { createLibraryRecognitionStore } from '../../lib/library-recognition-store';
import { libraryRecognitionVersions, withStructuredWorking } from '../../lib/library-structured';
import * as backup from '../../lib/library-backup';
import * as structured from '../../lib/library-structured';
import type { ReaderDocument } from '../../lib/documents';
import type { PageGeometry, SourceRegion } from '../../lib/document-intelligence';
import type { RecognitionPageRequest } from '../../lib/recognition-task-runner';

type BackendFactory = NonNullable<Parameters<typeof createDocumentIntakeController>[1]['backendFactory']>;
export const recognitionVersionsOld: ReaderSnapshot = {
  imported: [{ id:'retained-md', name:'保留.md', content:'# 保存原稿\r\n保留 😀', draft:'# 人工草稿\r\n保持不变 😀', origin:'本地导入', addedAt:1, sourceKind:'imported' }],
  annotations: [{ id:'retained-note', documentId:'retained-md', color:'yellow', note:'识别版本不能覆盖', createdAt:1, kind:'comment', anchor:{ quote:'人工草稿', prefix:'# ', suffix:'\r\n保持不变 😀', start:2, fingerprint:'versions-note', occurrences:1 } }],
};

// Backend-contract fixture on the actual main ReaderStorage IndexedDB schema.
// It uses retained real PDF bytes/geometries but deterministic recognition text.
export async function recognitionVersionsFixture(base64:string) {
  const databaseName='malo-library-test-recognition-versions-'+crypto.randomUUID();
  const stores=new Set<ReaderStorage>(),controllers=new Set<DocumentIntakeController>();
  const reader=(name:string)=>{const value=new ReaderStorage({databaseName:name,legacyKey:'unused-'+name});stores.add(value);return value;};
  let storage=reader(databaseName),snapshot=await storage.load();
  const host:DocumentIntakeHost={
    get storage(){return storage;},read:()=>snapshot,onPersisting:()=>{},
    publish(doc,kind){snapshot={...snapshot,activeId:kind==='add'?doc.id:snapshot.activeId,imported:kind==='add'?[...snapshot.imported,doc]:snapshot.imported.map(item=>item.id===doc.id?doc:item)};},
  };
  const file=new File([Uint8Array.from(atob(base64),character=>character.charCodeAt(0))],'版本冻结原件.pdf',{type:'application/pdf'});
  const opened=await openOriginalSource(file,{sourceId:'fixture-geometries',name:file.name});
  let geometries:PageGeometry[];
  try{geometries=await Promise.all([0,1,2].map(index=>opened.geometry(index)));}finally{await opened.dispose();}
  const page=(request:RecognitionPageRequest,text='第 '+(request.pageIndex+1)+' 页候选 😀',region?:SourceRegion)=>{
    const value=taskPage(request),geometry=structuredClone(geometries[request.pageIndex]);
    value.geometry=geometry;value.rawText=text;
    for(const block of value.blocks){block.location.geometry=structuredClone(geometry);block.range!.length=text.length;}
    if(region){value.region=structuredClone(region);value.diagnostics.push({code:'recognition-partial-page-region',severity:'info'});}
    return value;
  };
  const create=(backendFactory:BackendFactory=async doc=>({processPage:async request=>page(request,undefined,doc.recognition!.options.region),close:async()=>{}}))=>{
    const value=createDocumentIntakeController(host,{assetBase:'/ocr/v7-fast/',backendFactory});controllers.add(value);return value;
  };
  const write=async(value:ReaderSnapshot)=>{await storage.save(value);snapshot=value;};
  const doc=()=>snapshot.imported.find(item=>item.structured)!;
  const writeDoc=(value:ReaderDocument)=>write({...snapshot,imported:snapshot.imported.map(item=>item.id===value.id?value:item)});
  const store=()=>createLibraryRecognitionStore({read:()=>doc().recognition!,commit:async change=>{const value={...doc(),recognition:change(structuredClone(doc().recognition!))};await writeDoc(value);return value.recognition;}},doc().id);
  await write(structuredClone(recognitionVersionsOld));
  const controller=create();await controller.importFile(file);
  return {
    databaseName,host,controller,create,page,doc,writeDoc,write,store,reader,backup,structured,geometries,
    get storage(){return storage;},read:()=>snapshot,versions:()=>libraryRecognitionVersions(doc().recognition!),
    async manual(){
      const value=doc(),draft=structuredClone(value.structured!.working!);
      const first=draft.content.blocks[0];if(first.kind!=='paragraph')throw new Error('fixture-expected-paragraph');
      first.text='旧版本采纳后的人工唯一稿 😀';first.provenance='manual';first.review='reviewed';
      await writeDoc(withStructuredWorking(value,draft,Date.now()));return draft;
    },
    async reopen(){storage.close();storage=reader(databaseName);snapshot=await storage.load();return snapshot;},
    async durable(){const value=reader(databaseName);try{return await value.load();}finally{value.close();}},
    async shutdown(){try{for(const value of controllers){await value.cancel();await value.flush();}}finally{for(const value of stores)value.close();}},
  };
}
export type RecognitionVersionsFixture=Awaited<ReturnType<typeof recognitionVersionsFixture>>;
