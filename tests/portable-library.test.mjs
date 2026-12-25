import { test } from 'node:test';
import assert from 'node:assert/strict';
import { libraryModule } from './support/library-modules.mjs';

const backup = await libraryModule('library-backup');
const manifest = await libraryModule('portable-library-manifest');
const { collectOutputSourceManifest } = await libraryModule('output-source-manifest');
const { applyPlainSaveHistoryEvent, recoverPlainVersionCopy } = await libraryModule('plain-version-history');
const { sameReaderSnapshotInputs } = await libraryModule('reader-storage');
const plain=(content,draft)=>({id:'same-id',name:'paper.md',content,...(draft===undefined?{}:{draft}),origin:'本地导入',addedAt:1,filePath:'D:/same/paper.md',assetRoot:'D:/same',sourceKind:'local'});
void test('legacy imports reject embedded credential fields before they reach the library or disable its next backup',async()=>{
  for(const version of [1,2]) {
    const legacy=doc=>JSON.stringify({format:'moonreader-library-backup',version,snapshot:{imported:[doc]}});
    const clean=plain('password: this sentence is ordinary document text');
    const broken=legacy({...clean, credentials:{token:'synthetic'}});
    assert.throws(()=>backup.readLibraryBackup(broken),/backup-contains-credentials/);
    await assert.rejects(backup.readCompleteLibraryBackup(broken),/backup-contains-credentials/);
    assert.equal((await backup.readCompleteLibraryBackup(legacy(clean))).snapshot.imported[0].content,clean.content);
  }
});
const historyEvent=(target,id)=>({phase:'prepare',original:{identity:{originalRequestId:id,hostSessionId:'host',frontendEpoch:'epoch',ownerId:target.id},target:structuredClone(target),submittedDigest:'a'.repeat(64)}});
void test('approved material date survives backup and a different accepted date is retained on merge',async()=>{
  const doc={...plain('body'),documentDate:'2024-02-29'};
  const saved=await backup.createCompleteLibraryBackup({imported:[doc]},[],{portable:true});
  const {snapshot}=await backup.readCompleteLibraryBackup(saved);
  assert.equal(snapshot.imported[0].documentDate,doc.documentDate);
  const merged=backup.mergeLibraryBackup({imported:[{...doc,documentDate:'2024-03-01'}]},snapshot,()=> 'copy-different-date',{portable:true});
  assert.deepEqual(merged.imported.map(item=>item.documentDate),['2024-03-01','2024-02-29']);
  await assert.rejects(backup.createCompleteLibraryBackup({imported:[{...doc,documentDate:'2023-02-29'}]},[]),/invalid-document-date/);
});
void test('bounded ordinary history does not apply the structured-only 8 MiB limit to large plain manuscripts',async()=>{
  const body='x'.repeat(1024*1024),doc={...plain(body+'current','large working'),plainHistory:{schema:1,entries:Array.from({length:8},(_,index)=>({
    id:'large-'+index,retainedAt:index,content:body+index,source:{documentId:'same-id',name:'paper.md',filePath:'D:/same/paper.md',fileVersion:'v'+index,unknown:['source-generation-unknown']},
  }))}};
  const text=await backup.createCompleteLibraryBackup({imported:[doc]},[]);
  assert.equal(JSON.parse(text).version,5);assert.ok(text.length>8*1024*1024);
});
void test('ordinary history retains eight distinct old versions and exact request replay is idempotent without changing the working draft',async()=>{
  let doc={...plain('baseline','unique working'),fileVersion:'v0',fileKind:'markdown',association:{schema:1,generation:'generation-0'}};
  for(const source of [{...doc,origin:'内置',sourceKind:'built-in'},{...doc,sourceKind:'untitled'}]) {
    const first=historyEvent(source,'first-save');
    assert.equal(await applyPlainSaveHistoryEvent(source,first),source);
    const established={...source,origin:'本地导入',sourceKind:'local',content:source.draft,draft:undefined};
    assert.equal(await applyPlainSaveHistoryEvent(established,{...first,phase:'commit',document:established}),established);
    assert.equal(await applyPlainSaveHistoryEvent(source,{...first,phase:'not-committed'}),source);
  }
  const other={...doc,id:'other',draft:'unrelated draft'},captured={imported:[doc,other],annotations:[]};
  assert.equal(sameReaderSnapshotInputs(captured,{...captured,imported:[doc,other]}),true);
  const panels = {left:true,right:false,context:'toc'};
  assert.equal(sameReaderSnapshotInputs({...captured,panels},{...captured,panels:{...panels}}),true);
  assert.equal(sameReaderSnapshotInputs({...captured,panels},{...captured,panels:{...panels,context:'annotations'}}),false);
  assert.equal(sameReaderSnapshotInputs(captured,{...captured,imported:[doc,{...other,draft:'later unrelated input'}]}),false);
  assert.equal(sameReaderSnapshotInputs(captured,{...captured,annotations:[]}),false);
  for(let index=0;index<11;index++) {
    const event=historyEvent(doc,'history-'+index),prior=structuredClone(doc);
    const prepared=await applyPlainSaveHistoryEvent(doc,event,index*2);
    assert.deepEqual(doc,prior);assert.equal(prepared.plainHistory.pending.content,doc.content);
    const saved={...prepared,content:'saved-'+index,draft:'later working '+index,fileVersion:'v'+(index+1),association:{schema:1,generation:'generation-'+(index+1)}};
    const commit={...event,phase:'commit',document:saved};
    doc=await applyPlainSaveHistoryEvent(saved,commit,index*2+1);
    assert.equal(doc.draft,'later working '+index);assert.equal(doc.plainHistory.pending,undefined);
    assert.equal(await applyPlainSaveHistoryEvent(doc,commit),doc);
  }
  assert.deepEqual(doc.plainHistory.entries.map(entry=>entry.content),Array.from({length:8},(_,index)=>'saved-'+(index+2)));
  const pending=await applyPlainSaveHistoryEvent(doc,historyEvent(doc,'same-content'));
  const same={...pending,draft:undefined,fileVersion:'next-identical-version',association:{schema:1,generation:'next-generation'}};
  const unchanged=await applyPlainSaveHistoryEvent(same,{...historyEvent(doc,'same-content'),phase:'commit',document:same});
  assert.equal(unchanged.plainHistory.entries.length,8);
  assert.equal(unchanged.plainHistory.entries.some(entry=>entry.id==='same-content'),false);
});
void test('unknown ordinary save preimages remain separate, foreign failure cannot clear them and safe copies preserve unknown provenance',async()=>{
  const original={...plain('old unique text','current human draft'),name:'unknown.txt',fileKind:'text'};
  delete original.filePath;delete original.assetRoot;
  const event=historyEvent(original,'pending-history'),prepared=await applyPlainSaveHistoryEvent(original,event,25);
  assert.equal(prepared.plainHistory.entries.length,0);
  assert.deepEqual(prepared.plainHistory.pending.source.unknown,['source-path-unknown','source-version-unknown','source-generation-unknown']);
  await assert.rejects(applyPlainSaveHistoryEvent(prepared,{...historyEvent(original,'other-request'),phase:'not-committed'}),/plain-history-request-conflict/);
  const failed=await applyPlainSaveHistoryEvent(prepared,{...event,phase:'not-committed'});
  assert.equal(failed.plainHistory.pending,undefined);assert.equal(failed.plainHistory.entries.length,0);assert.equal(failed.draft,original.draft);
  const pendingSave={requestId:'native-debt',hostSessionId:'old-host',frontendEpoch:'old-epoch',ownerId:original.id,targetPath:'D:/unknown.txt',submittedDigest:'b'.repeat(64),outcome:'unknown'};
  const source={...prepared,pendingSave},recovered=recoverPlainVersionCopy(source,'pending:pending-history','copy',50);
  assert.equal(source.plainHistory.pending.id,'pending-history');
  assert.equal(recovered.source,source);assert.deepEqual(recovered.source.plainHistory.pending,prepared.plainHistory.pending);
  assert.match(recovered.copy.name,/未确认保存前副本/);assert.equal(recovered.copy.content,original.content);
  for(const key of ['draft','filePath','fileVersion','association','pendingSave','plainHistory'])assert.equal(recovered.copy[key],undefined);
  assert.deepEqual(recovered.copy.portableSource,{schema:1,documentId:original.id});
});
void test('portable inventory reports actual included content and explicit omissions; v3 remains readable',async()=>{
  const snapshot={imported:[plain('saved','working')],annotations:[],marks:[]};
  const text=await backup.createCompleteLibraryBackup(snapshot,[],{portable:true,createdAt:100});
  const envelope=JSON.parse(text),restored=await backup.readCompleteLibraryBackup(text);
  assert.equal(envelope.version,3);
  assert.equal(restored.manifest.createdAt,100);
  assert.equal(restored.manifest.materials[0].working,true);
  assert.equal(restored.manifest.resources.length,0);
  assert.ok(restored.manifest.omissions.includes('external-file-and-markdown-asset-bytes'));
  assert.equal((await backup.readCompleteLibraryBackup(await backup.createCompleteLibraryBackup(snapshot,[]))).manifest,undefined);
  envelope.manifest.resources.push({id:'pretend',byteLength:12});
  await assert.rejects(backup.readCompleteLibraryBackup(JSON.stringify(envelope)),/portable-manifest-mismatch/);
});
void test('portable restore detects body and draft corruption even if the inventory still matches, and reads packages without checksums',async()=>{
  // Split an emoji exactly at the checksum boundary, where replacing either
  // surrogate must affect the result even when both texts have the same size.
  const base={imported:[plain('','未保存内容')]};
  const offset=JSON.stringify(base).indexOf('"content":""')+'"content":"'.length;
  const body='a'.repeat(1024*1024-offset-1)+'😀尾';
  base.imported[0].content=body;
  const archive=JSON.parse(await backup.createCompleteLibraryBackup({
    ...base, unsubmittedAnnotations:[{documentId:'same-id',annotationId:'note',reply:'只在本机保留',edit:null}],
  },[],{portable:true}));
  assert.ok(!Object.hasOwn(archive.snapshot,'unsubmittedAnnotations'));
  // Restoration clears window-only annotation drafts, not the document draft.
  const restored={...base,unsubmittedAnnotations:undefined};
  for (const change of [{content:body.replace('😀','😁')},{draft:'未保存内客'}]) {
    const broken=structuredClone(archive);
    Object.assign(broken.snapshot.imported[0],change);
    await assert.rejects(backup.readCompleteLibraryBackup(JSON.stringify(broken)),/backup-snapshot-hash-mismatch/);
  }
  assert.deepEqual((await backup.readCompleteLibraryBackup(JSON.stringify(archive))).snapshot,restored);
  delete archive.snapshotSha256Blocks;
  assert.deepEqual((await backup.readCompleteLibraryBackup(JSON.stringify(archive))).snapshot,restored);
});
void test('same native path with different saved text or working draft keeps independent portable copies and citations',()=>{
  const current={imported:[plain('current')],activeId:'same-id'};
  for(const incomingDoc of [plain('older'),plain('current','unique working')]) {
    let sequence=0;
    const incoming={imported:[incomingDoc],annotations:[{id:'note',documentId:'same-id',anchor:{quote:'old',prefix:'',suffix:'',start:0,fingerprint:'old',occurrences:1},color:'yellow',note:'retained',createdAt:1}]};
    const merged=backup.mergeLibraryBackup(current,incoming,()=>`new-${++sequence}`,{portable:true});
    assert.equal(merged.imported.length,2);
    assert.deepEqual(merged.imported[0],current.imported[0]);
    assert.equal(merged.imported[1].content,incomingDoc.content);
    assert.equal(merged.imported[1].draft,incomingDoc.draft);
    assert.equal(merged.imported[1].filePath,undefined);
    assert.equal(merged.imported[1].assetRoot,undefined);
    assert.equal(merged.imported[1].importedPath,'D:/same/paper.md');
    assert.ok(collectOutputSourceManifest([merged.imported[1]]).owners[0].paths.some(path=>path.ref==='import-origin'&&path.path==='D:/same/paper.md'));
    assert.equal(merged.annotations[0].documentId,merged.imported[1].id);
    assert.equal(merged.activeId,current.activeId);
  }
  const legacy=backup.mergeLibraryBackup(current,{imported:[plain('older')]},()=> 'legacy-copy');
  assert.equal(legacy.imported.length,1);
});
void test('portable restore treats a foreign path as the source of a local copy, never a writable file or live monitor target',async()=>{
  const saved = {...plain('saved on the first machine'), fileVersion:'old-file'};
  const locator = {...plain(''), id:'locator', name:'linked.md', filePath:'D:/same/linked.md', unloaded:true};
  const text = await backup.createCompleteLibraryBackup({imported:[saved,locator]},[],{portable:true});
  const {snapshot} = await backup.readCompleteLibraryBackup(text);
  let serial = 0;
  const restore = current => backup.mergeLibraryBackup(current,snapshot,()=>`restored-${++serial}`,{portable:true});
  const empty = restore({imported:[]});
  const [copy,unloaded] = empty.imported;
  assert.equal(copy.content,'saved on the first machine');
  assert.equal(copy.filePath,undefined);
  assert.equal(copy.fileVersion,undefined);
  assert.equal(copy.assetRoot,undefined);
  assert.deepEqual(copy.portableSource,{schema:1,documentId:'same-id',filePath:'D:/same/paper.md',assetRoot:'D:/same',fileVersion:'old-file'});
  assert.equal(unloaded.unloaded,true);
  assert.equal(unloaded.filePath,locator.filePath);
  assert.deepEqual(restore(empty).imported,empty.imported);
  // Same-machine restore can reuse a matching, already-open native document.
  const same = restore({imported:[saved]});
  assert.equal(same.imported.length,2);
  assert.deepEqual(same.imported[0],saved);
});
void test('portable pathless differing working drafts cannot disappear into same-id deduplication',()=>{
  const old=plain('saved','current');delete old.filePath;delete old.assetRoot;
  const incoming={...old,draft:'imported unique draft'};
  const merged=backup.mergeLibraryBackup({imported:[old]},{imported:[incoming]},()=> 'independent',{portable:true});
  assert.equal(merged.imported.length,2);
  assert.equal(merged.imported[1].draft,'imported unique draft');
});
void test('loaded local-folder rows remain reachable after detaching, while locator-only rows do not duplicate an open file',()=>{
  const open=plain('current','new working text');
  const archive={...plain('backup','earlier text'),libraryHidden:true,missing:true};
  const locator={...open,content:'',draft:undefined,libraryHidden:true,unloaded:true};
  const workspace={folders:[],roots:[{id:'dir',path:'D:/same'}],expanded:[],sort:'import'};
  let n=0;
  const restore=(current,doc)=>backup.mergeLibraryBackup(current,{imported:[doc],workspace},()=> 'copy-'+(++n),{portable:true});
  const first=restore({imported:[open]},archive);
  const copy=first.imported[1];
  assert.equal(copy.draft,archive.draft);
  assert.equal(copy.filePath,undefined);
  assert.ok(!copy.libraryHidden && !copy.missing && !copy.unloaded);
  assert.deepEqual(restore(first,archive).imported,first.imported);
  assert.deepEqual(restore(first,locator).imported,first.imported);
});
void test('equivalent bookmarks and comments with different local IDs do not multiply on a repeated portable restore',()=>{
  const snapshot = id => ({
    imported:[plain('saved')],
    annotations:[{
      id:'note-'+id, documentId:'same-id', note:'same comment', createdAt:1, color:'yellow',
      anchor:{quote:'saved',prefix:'',suffix:'',start:0,fingerprint:'fingerprint',occurrences:1},
    }],
    marks:[{id:'mark-'+id,documentId:'same-id',heading:'same',note:'bookmark',scrollTop:0,percent:0,createdAt:2}],
  });
  const local=snapshot('local'),incoming=snapshot('archive');
  let n=0, restored=local;
  for (let i=0;i<2;i++) {
    restored=backup.mergeLibraryBackup(restored,incoming,()=>`allocated-${++n}`,{portable:true});
    assert.deepEqual(restored.annotations,local.annotations);
    assert.deepEqual(restored.marks,local.marks);
    assert.deepEqual(restored.imported,local.imported);
  }
});
void test('portable aliases make repeated imports idempotent while retaining differing annotations and external byte versions',()=>{
  const note=text=>({id:'same-note',documentId:'same-id',anchor:{quote:'saved',prefix:'',suffix:'',start:0,fingerprint:'fingerprint',occurrences:1},color:'yellow',note:text,createdAt:1});
  const current={imported:[{...plain('saved'),fileVersion:'v-current'}],annotations:[note('current note')]};
  const incoming={imported:[{...plain('saved'),fileVersion:'v-old'}],annotations:[note('imported note')]};
  let sequence=0;
  const merged=backup.mergeLibraryBackup(current,incoming,()=>`copy-${++sequence}`,{portable:true});
  assert.equal(merged.imported.length,2);assert.equal(merged.annotations.length,2);
  assert.equal(merged.imported[1].portableSource.fileVersion,'v-old');
  const repeated=backup.mergeLibraryBackup(merged,incoming,()=>`copy-${++sequence}`,{portable:true});
  assert.equal(repeated.imported.length,2);assert.equal(repeated.annotations.length,2);
  const edited=structuredClone(merged);edited.imported[1].draft='new local editing';
  const retained=backup.mergeLibraryBackup(edited,incoming,()=>`copy-${++sequence}`,{portable:true});
  assert.equal(retained.imported.length,3);assert.equal(retained.imported[1].draft,'new local editing');
  for(const metadata of [{displayName:'来自包的别名',tags:['保留标签'],favorite:true,group:'研究'}, {name:'重命名.md',locked:true}, {encoding:'gb18030',lineEnding:'crlf'}]) {
    const base={imported:[plain('same')]},archive={imported:[{...plain('same'),...metadata}]};
    const kept=backup.mergeLibraryBackup(base,archive,()=>`metadata-${++sequence}`,{portable:true});
    assert.equal(kept.imported.length,2);
    for(const [key,value] of Object.entries(metadata))assert.deepEqual(kept.imported[1][key],value);
    const repeatedMetadata=backup.mergeLibraryBackup(kept,archive,()=>`metadata-${++sequence}`,{portable:true});
    assert.equal(repeatedMetadata.imported.length,2);
  }
});
void test('identical draft text with different relative image origins keeps both and remains idempotent',async()=>{
  const doc = root => ({
    ...plain('baseline','![image](a.png)'), fileVersion:'v-current',
    association:{schema:1,generation:'new',draftSource:{id:'image',generation:'old',
      filePath:root+'/paper.md',assetRoot:root,unknown:[]}},
  });
  const local=doc('D:/local'), foreign=doc('D:/foreign');
  const text=await backup.createCompleteLibraryBackup({imported:[foreign]},[],{portable:true});
  const {snapshot}=await backup.readCompleteLibraryBackup(text);
  let n=0;
  const restore = current => backup.mergeLibraryBackup(current,snapshot,()=>`copy-${++n}`,{portable:true});
  const merged=restore({imported:[local]});
  assert.equal(merged.imported.length,2);
  assert.deepEqual(merged.imported[0],local);
  assert.equal(merged.imported[1].portableSource.filePath,'D:/foreign/paper.md');
  assert.equal(merged.imported[1].filePath,undefined);
  assert.deepEqual(restore(merged).imported,merged.imported);
});
void test('re-export after a local save uses the new read-only source for repeat matching even if a receiving ID collides',()=>{
  const saved={...plain('re-exported'),portableSource:{schema:1,documentId:'old',filePath:'D:/old/paper.md'}};
  let n=0;
  const restore=current=>backup.mergeLibraryBackup(current,{imported:[saved]},()=> 'copy-'+(++n),{portable:true});
  const first=restore({imported:[plain('local')]});
  assert.equal(first.imported.length,2);
  assert.equal(first.imported[1].portableSource.filePath,saved.filePath);
  assert.deepEqual(restore(first).imported,first.imported);
});
void test('structured portable copies with remapped material and annotation identities deduplicate on a repeated import',()=>{
  const content={schema:1,materialId:'same-id',blocks:[{id:'block',kind:'paragraph',text:'saved structure',sources:[],provenance:'manual',review:'reviewed'}]};
  const snapshot={content,sources:[],resourceIds:[]};
  const doc={id:'same-id',name:'structure',content:'',origin:'本地导入',addedAt:1,structured:{schema:1,id:'draft',materialId:'same-id',revision:3,saved:snapshot,working:null,savedAt:2,updatedAt:2,history:[{id:'h',revision:1,savedAt:1,snapshot:structuredClone(snapshot)}]}};
  const current={imported:[plain('different')],annotations:[]},incoming={imported:[doc],annotations:[]};let sequence=0;
  const merged=backup.mergeLibraryBackup(current,incoming,()=>`copy-${++sequence}`,{portable:true});
  assert.equal(merged.imported.length,2);
  const repeated=backup.mergeLibraryBackup(merged,incoming,()=>`copy-${++sequence}`,{portable:true});
  assert.equal(repeated.imported.length,2);
  // The original restore command offered an independent proofreading copy.
  // Legacy callers preserve it on the first transfer, but not on every retry.
  const restoreLegacy=target=>backup.mergeLibraryBackup(target,incoming,()=>`copy-${++sequence}`,{portable:true,legacy:true});
  const first=restoreLegacy(incoming);
  assert.equal(first.imported.length,2);
  assert.deepEqual(first.imported[0],doc);
  assert.deepEqual(restoreLegacy(first).imported,first.imported);
  assert.equal(backup.mergeLibraryBackup(incoming,incoming,()=> 'unused',{portable:true}).imported.length,1);
});
void test('two saved local copies of one source keep separate reading positions, including after a second transfer',()=>{
  const saved = (id,scrollTop) => ({
    id, name:'paper.md', content:'same', origin:'本地导入', addedAt:scrollTop,
    sourceKind:'imported',portableSource:{schema:1,documentId:'source',filePath:'D:/book/paper.md'},
  });
  const incoming={
    imported:[saved('paper1',16),saved('paper2',90)],
    positions:{
      paper1:{scrollTop:16,percent:3,updatedAt:1},
      paper2:{scrollTop:90,percent:10,updatedAt:2},
    },
  };
  let n=0;
  const restore = current => backup.mergeLibraryBackup(current,incoming,()=>`copy-${++n}`,{portable:true});
  const first=restore({imported:[]});
  assert.deepEqual(first.imported.map(doc=>doc.id),['paper1','paper2']);
  assert.deepEqual(first.positions,incoming.positions);
  const again=restore(first);
  assert.deepEqual(again.imported,first.imported);
  assert.deepEqual(again.positions,first.positions);
});
void test('retained HTML and historical resources are counted and hash-checked; fake resources and credentials are rejected',async()=>{
  const bytes=new Blob(['<p>original</p>'],{type:'text/html'}),hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await bytes.arrayBuffer()))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  const resource={id:'html-original',role:'original',mediaType:'text/html',byteVersion:hash,bytes};
  const doc={id:'html',name:'original.html',content:'original',origin:'本地导入',addedAt:1,formatSource:{schema:1,kind:'html',source:{sourceId:'source',byteVersion:hash,byteLength:bytes.size,resourceId:resource.id},parserVersion:'test',resources:[]}};
  const text=await backup.createCompleteLibraryBackup({imported:[doc]},[resource],{portable:true,createdAt:200});
  const restored=await backup.readCompleteLibraryBackup(text);
  assert.equal(JSON.parse(text).version,4);
  assert.equal(restored.manifest.resources[0].byteVersion,hash);
  assert.equal(restored.manifest.materials[0].originals[0].resourceId,resource.id);
  assert.equal(await restored.resources[0].bytes.text(),'<p>original</p>');
  await assert.rejects(backup.createCompleteLibraryBackup({imported:[doc]},[{...resource,byteVersion:'a'.repeat(64)}],{portable:true}),/draft-original-mismatch/);
  await assert.rejects(backup.createCompleteLibraryBackup({imported:[{...doc,credentials:{key:'do-not-export'}}]},[resource],{portable:true}),/backup-contains-credentials/);
  assert.throws(()=>manifest.validatePortableLibraryManifest({}, {imported:[doc]},[resource]),/portable-manifest-mismatch/);
});
void test('unknown terminal save retains submitted identity and isolated target across backup and copied import',async()=>{
  const pending={requestId:'request',hostSessionId:'old-host',frontendEpoch:'old-frontend',ownerId:'same-id',targetPath:'D:/output/unconfirmed.md',submittedDigest:'a'.repeat(64),outcome:'unknown'};
  const doc={...plain('saved','unique working'),pendingSave:pending};
  const text=await backup.createCompleteLibraryBackup({imported:[doc]},[],{portable:true,createdAt:123});
  assert.equal(JSON.parse(text).version,4);
  const restored=await backup.readCompleteLibraryBackup(text);
  assert.deepEqual(restored.snapshot.imported[0].pendingSave,pending);
  const copied=backup.mergeLibraryBackup({imported:[plain('different')]},restored.snapshot,()=> 'new-doc',{portable:true});
  assert.deepEqual(copied.imported[1].pendingSave,pending);
  const inventory=collectOutputSourceManifest([copied.imported[1]]);
  assert.equal(inventory.complete,false);
  assert.ok(inventory.owners[0].paths.some(path=>path.path===pending.targetPath));
  assert.ok(inventory.owners[0].unknown.includes('pending-save-outcome-unknown'));
  await assert.rejects(backup.createCompleteLibraryBackup({imported:[{...doc,pendingSave:{...pending,submittedDigest:'not-a-digest'}}]},[]),/invalid-pending-save/);
});


void test('DOCX and EPUB retain one exact package root, actual part position and declared format through v4 portable backup',async()=>{
  const {default:JSZip}=await import('jszip');
  for(const [kind,mediaType,chapterId] of [['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document','word/document.xml'],['epub','application/epub+zip','OPS/chapter.xhtml']]) {
    const zip=new JSZip();zip.file(chapterId,kind==='docx'?'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>':'<html xmlns="http://www.w3.org/1999/xhtml"><body>原句😀</body></html>');
    const bytes=new Blob([await zip.generateAsync({type:'uint8array'})],{type:mediaType}),hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await bytes.arrayBuffer()))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    const resource={id:kind+'-package',role:'original',mediaType,byteVersion:hash,bytes};
    const formatSource={schema:1,kind,source:{sourceId:kind+'-source',byteVersion:hash,byteLength:bytes.size,resourceId:resource.id},parserVersion:kind+'-reflow-v1',resources:[],position:{chapterId,utf16Offset:3,quote:'原句😀',byteVersion:hash}};
    const doc={id:'same-id',name:'source.'+kind,content:'',origin:'本地导入',addedAt:1,formatSource};
    const text=await backup.createCompleteLibraryBackup({imported:[doc]},[resource],{portable:true,createdAt:200});
    const parsed=await backup.readCompleteLibraryBackup(text);assert.equal(JSON.parse(text).version,4);assert.equal(parsed.manifest.materials[0].format,kind);
    assert.deepEqual(parsed.snapshot.imported[0].formatSource,formatSource);assert.deepEqual(new Uint8Array(await parsed.resources[0].bytes.arrayBuffer()),new Uint8Array(await bytes.arrayBuffer()));
    let sequence=0;const merged=backup.mergeLibraryBackup({imported:[plain('different')]},parsed.snapshot,()=>kind+'-copy-'+(++sequence),{portable:true});
    assert.equal(merged.imported.length,2);assert.equal(merged.imported[1].formatSource.source.resourceId,resource.id);
    assert.equal(backup.mergeLibraryBackup(merged,parsed.snapshot,()=>kind+'-copy-'+(++sequence),{portable:true}).imported.length,2);
    await assert.rejects(backup.createCompleteLibraryBackup({imported:[doc]},[{...resource,mediaType:'text/html'}]),/draft-original-mismatch/);
    await assert.rejects(backup.createCompleteLibraryBackup({imported:[{...doc,formatSource:{...formatSource,position:{...formatSource.position,chapterId:'../other.xml'}}}]},[resource]),/invalid-format-resource-path/);
    await assert.rejects(backup.createCompleteLibraryBackup({imported:[{...doc,formatSource:{...formatSource,resources:[{path:'image.png',resourceId:'other',byteVersion:hash,mediaType:'image/png'}]}}]},[resource]),/invalid-package-format-resources/);
  }
});
