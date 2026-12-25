import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';
const {captureLibraryReadingEvidence:capture,currentLibraryEvidenceVersion:current}=await import(selectionAiModule('library-evidence-session'));
const doc={id:'contract',name:'contract.md',origin:'本地导入',content:'# Contract\n\nFirst 120元/月😀\n\nSecond 120元/月😀',filePath:'D:/contract.md',fileVersion:'v1'};

test('reading evidence sends only real selected UTF16 range while a digest identifies the complete fixed manuscript',async()=>{
  const text='Contract\nFirst 120元/月😀\nSecond 120元/月😀',start=text.indexOf('Second');
  const result=await capture(doc,{text,start,end:text.length});
  assert.equal(result.evidence.fragments[0].quote,text.slice(start));
  assert.equal(result.evidence.fragments[0].start,start);
  assert.equal(result.evidence.materials[0].coverage.method,'selection');
  assert.equal(result.evidence.materials[0].coverage.omitted.length,1);
  assert.match(result.captured.version.revision,/^sha256:[a-f0-9]{64}$/);
  const renamed=await capture({...doc,displayName:'Human display name'},{text,start,end:text.length});
  assert.equal(renamed.captured.version.revision,result.captured.version.revision);
  assert.equal(current(result.captured,{...doc,tags:['changed']}),result.captured.version);
  assert.equal(current(result.captured,{...doc,draft:'Late human draft'}).revision,'changed-since-capture');
  assert.equal(current(result.captured,doc,'Unsettled editor text').revision,'changed-since-capture');
});

test('same text under another source generation is stale; unloaded, format and invalid surrogate excerpts are never substituted',async()=>{
  const unit={text:'😀same',start:0,end:6},result=await capture(doc,unit);
  assert.equal(current(result.captured,{...doc,fileVersion:'v2'}).revision,'changed-since-capture');
  assert.equal(current(result.captured,{...doc,association:{generation:'new'}}).revision,'changed-since-capture');
  assert.equal(current(result.captured,{...doc,unloaded:true}),null);
  await assert.rejects(capture({...doc,formatSource:{}},unit),/evidence-selection-unavailable/);
  await assert.rejects(capture(doc,{...unit,start:1}),/invalid-evidence/);
});
