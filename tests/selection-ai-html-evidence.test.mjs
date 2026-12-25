import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';
const { captureLibraryHtmlEvidence: capture, currentLibraryHtmlEvidenceVersion: current, libraryHtmlEvidenceLocator: locate } =
  await import(selectionAiModule('selection-ai-html-evidence'));
const {noteCitationLink, readNoteCitation}=await import(selectionAiModule('selection-ai-note-citation'));
const source={sourceId:'html-source',resourceId:'original-html',byteVersion:'a'.repeat(64),byteLength:418};
const doc={id:'html-doc',name:'合同.html',content:'不得把库里的投影或全文当作本次选区',origin:'本地导入',
  formatSource:{schema:1,kind:'html',source,parserVersion:'safe-reflow-v1',resources:[]}};
const selected={documentId:doc.id,kind:'html',source,parserVersion:'safe-reflow-v1',chapterId:'html',textUnit:'utf16',basis:'html-safe-reflow',from:27,to:39,quote:'第二处120元/月😀。',text:'未'.repeat(27)+'第二处120元/月😀。'+'秘密未选正文'};

test('HTML question evidence preserves the exact second offset, immutable source and reflow meaning, without invented pages or full text',async()=>{
  const result=await capture(doc,selected),material=result.evidence.materials[0],fragment=result.evidence.fragments[0];
  assert.equal(fragment.quote,selected.quote);assert.equal(fragment.start,27);assert.equal(fragment.end,39);
  assert.equal(material.source.byteVersion,source.byteVersion);assert.equal(material.representation,'original-text');
  assert.match(material.revision,/^html-reflow-sha256:[a-f0-9]{64}$/u);
  assert.equal(fragment.location.unitId,'html-safe-reflow:html');assert.equal(fragment.location.pageIndex,undefined);
  assert.equal(material.coverage.method,'selection');assert.equal(material.coverage.totalUnits,null);
  assert.equal(JSON.stringify(result.evidence).includes(doc.content),false);
  assert.equal(Object.isFrozen(result.captured.selection.source),true);
  assert.equal('text' in result.captured.selection,false);assert.equal(JSON.stringify(result).includes('秘密未选正文'),false);
  const reordered=await capture({...doc,displayName:'新标题'},{...selected,source:{byteLength:418,byteVersion:source.byteVersion,resourceId:source.resourceId,sourceId:source.sourceId}});
  assert.equal(reordered.captured.version.revision,result.captured.version.revision);
  assert.equal(current(result.captured,{...doc,displayName:'人改标题',locked:true,formatSource:{...doc.formatSource,position:{utf16Offset:80},resources:[{path:'图.png'}]}}),result.captured.version);
});

test('a wrong source tuple, parser, coordinate basis, identity or length is rejected before creating question evidence',async()=>{
  for(const value of [
    {...selected,documentId:'another'}, {...selected,source:{...source,sourceId:'other'}}, {...selected,source:{...source,resourceId:'other'}},
    {...selected,source:{...source,byteVersion:'b'.repeat(64)}}, {...selected,source:{...source,byteLength:419}},
    {...selected,parserVersion:'other-parser'}, {...selected,textUnit:'codepoint'}, {...selected,basis:'html-source-code'},
    {...selected,kind:'docx'}, {...selected,to:40}, {...selected,quote:''},
  ])await assert.rejects(capture(doc,value),/html-evidence-unavailable/u);
});

test('saved citations retain a bounded Unicode subrange and ambiguous subquotes never pick an occurrence',async()=>{
  const quote='120元😀，另付120元😀。';
  const {captured,evidence}=await capture(doc,{...selected,quote,to:selected.from+quote.length});
  const material=evidence.materials[0],fragment=evidence.fragments[0];
  assert.equal(noteCitationLink(material,fragment,'120元'),'');
  assert.equal(locate(captured,{material,fragment,quote:'120元'},doc),null);
  const label='另付120元😀',link=noteCitationLink(material,fragment,label);
  const saved=readNoteCitation(link.slice(link.indexOf('(')+1,-1));
  assert.equal(saved.fragment.start,selected.from+quote.indexOf(label));
  assert.equal(saved.fragment.end,saved.fragment.start+label.length);
  assert.equal(saved.quote,label);
  assert.equal(saved.material.revision,material.revision);
  assert.throws(()=>readNoteCitation('#malo-evidence/not@a@reference'));
});

test('currentness tracks the retained HTML bytes and parser independently of the visible scroll position',async()=>{
  const {captured}=await capture(doc,selected);
  assert.equal(current(captured,undefined),null);assert.equal(current(captured,{...doc,unloaded:true}),null);
  for(const changed of [{...doc,formatSource:undefined}, {...doc,formatSource:{...doc.formatSource,parserVersion:'safe-reflow-v2'}},
    {...doc,formatSource:{...doc.formatSource,source:{...source,byteLength:419}}}])assert.equal(current(captured,changed).revision,'changed-since-capture');
});

test('a citation returns the fixed HTML tuple and UTF16 subrange, never a repeated-text search or a page coordinate',async()=>{
  const {captured,evidence}=await capture(doc,selected),target={material:evidence.materials[0],fragment:evidence.fragments[0],quote:'120元/月😀'};
  const locator=locate(captured,target,doc);
  assert.equal(locator.from,30);assert.equal(locator.to,38);assert.equal(locator.quote,target.quote);
  assert.equal(locator.basis,'html-safe-reflow');assert.equal(locator.chapterId,'html');assert.deepEqual(locator.source,source);
  assert.equal(locate(captured,{...target,quote:'未提供的字句'},doc),null);
  assert.equal(locate(captured,{...target,fragment:{...target.fragment,start:0}},doc),null);
  assert.equal(locate(captured,{...target,fragment:{...target.fragment,location:{unitId:'html-safe-reflow:html',pageIndex:0}}},doc),null);
});
