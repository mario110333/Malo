import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';
const { providerImageRequest, providerRequest, withDocumentImages, imageInputCapability, readModelPage, rememberImageDirectory } = await import(selectionAiModule('ai-provider-wire'));
const { AI_PROVIDERS } = await import(selectionAiModule('ai-providers'));
const config = (id, model, endpoint) => ({ providerId:id, model, endpoint:endpoint ?? AI_PROVIDERS.find(item=>item.id===id).endpoint });

test('model capability binds to both account endpoint and model identity',()=>{
  assert.equal(imageInputCapability(config('deepseek','deepseek-flash')),'supported');
  assert.equal(imageInputCapability(config('deepseek','deepseek-v4-pro')),'text-only');
  assert.equal(imageInputCapability(config('deepseek','deepseek-flash','https://elsewhere.invalid/v1/chat/completions')),'unknown');
  const local=config('lmstudio','learned');
  const models=readModelPage(local,{models:[{type:'llm',key:'learned',capabilities:{vision:true}},{type:'llm',key:'blind',capabilities:{vision:false}}]}).models;
  rememberImageDirectory(local,models);
  assert.equal(imageInputCapability(local),'supported');assert.equal(imageInputCapability({...local,model:'blind'}),'text-only');
  assert.equal(imageInputCapability({...local,endpoint:'http://localhost:6222/v1/chat/completions'}),'unknown');
  const router=config('openrouter','r/image-model');
  const found=readModelPage(router,{data:[{id:'r/camera',architecture:{input_modalities:['image','text']}},{id:'r/words',architecture:{input_modalities:['text']}}]}).models;
  rememberImageDirectory(router,found);
  assert.equal(imageInputCapability({...router,model:'r/camera'}),'supported');assert.equal(imageInputCapability({...router,model:'r/words'}),'text-only');
});

test('each image wire places image bytes in a typed block and retains the user instruction',async()=>{
  for(const [id,model,path] of [
    ['deepseek','deepseek-flash',b=>b.messages[1].content[0].image_url.url],
    ['anthropic','claude-opus-5-5',b=>b.messages[0].content[0].source.data],
    ['vertex','gemini-3-flash-preview',b=>b.contents[0].parts[0].inlineData.data],
    ['bedrock','us.amazon.nova-2-lite-v1:0',b=>b.messages[0].content[0].image.source.bytes],
    ['lmstudio','custom-local',b=>b.input[0].data_url],
    ['perplexity','remote-model',b=>b.input[0].content[0].image_url],
  ]) {
    const cfg=config(id,model,id==='vertex'?'https://aiplatform.googleapis.com/v1/publishers/google':undefined);
    const wire=await providerImageRequest(cfg,'synthetic-key','safe','reviewed question','AQIDBA==');
    assert.ok(path(JSON.parse(wire.body)).endsWith('AQIDBA=='),id);
    assert.ok(wire.body.includes('reviewed question'));assert.ok(!wire.body.includes('synthetic-key'));
  }
});

test('a single generation retains its model, system instructions and two ordered figure references on all six image protocols',async()=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4xkAAAAASUVORK5CYII=';
  const text='First ⟦img-3⟧ then ⟦img-7⟧.';
  for (const [id,model,parts] of [
    ['deepseek','deepseek-flash',b=>b.messages[1].content], ['anthropic','claude-opus-5-5',b=>b.messages[0].content],
    ['vertex','gemini-3-flash-preview',b=>b.contents[0].parts],['bedrock','us.amazon.nova-2-lite-v1:0',b=>b.messages[0].content],
    ['lmstudio','custom-local',b=>b.input],['perplexity','remote-model',b=>b.input[0].content],
  ]) {
    const cfg=config(id,model,id==='vertex'?'https://aiplatform.googleapis.com/v1/publishers/google':undefined);
    const wire=await providerRequest(cfg,'fixture',{kind:'generate',text,system:'Keep figure identifiers.',maxOutput:250});
    const attached=await withDocumentImages(Promise.resolve(wire),cfg,{config:cfg,images:[{id:'img-3',line:10,png},{id:'img-7',line:22,png}],tryUnknown:true},text);
    const blocks=parts(JSON.parse(attached.body));
    assert.equal(blocks.length,5,id);assert.ok(JSON.stringify(blocks[0]).includes(text),id);
    for (const [id,line,caption] of [[3,10,blocks[1]],[7,22,blocks[3]]]) {
      const token='⟦img-'+id+'⟧';
      assert.equal(attached.body.split(token).length-1,1,'Each source placeholder must occur only in the document text');
      assert.ok(JSON.stringify(blocks[0]).includes(token));
      assert.ok(JSON.stringify(caption).includes('附件图片 '+id+'，原文第 '+line+' 行。仅供定位，请勿输出这条说明。'));
    }
    assert.ok(JSON.stringify(blocks[2]).includes(png));assert.ok(JSON.stringify(blocks[4]).includes(png));
    assert.ok(attached.body.includes('Keep figure identifiers.'),id);assert.equal(attached.url,wire.url);assert.deepEqual(attached.headers,wire.headers);
  }
});
