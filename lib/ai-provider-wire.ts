import { aiReasoningParameters, getAiProvider, type AiModelInfo } from './ai-providers';
import { cloudPlatformRequest, cloudPlatformResult, isCloudPlatformEndpoint } from './ai-cloud-platforms';
import { lmStudioRequest, lmStudioResult } from './ai-lm-studio';
import type { AiServiceConfig } from './ai-service';

type WireRequest = { url: string; method: 'GET' | 'HEAD' | 'POST'; headers: Record<string,string>; body?: string };
type Task = { kind: 'models'; cursor?: string } | { kind: 'generate'; system: string; text: string; maxOutput: number };

export function allowedAiEndpoint(config: AiServiceConfig, url: URL): boolean {
  const provider = getAiProvider(url.href, config.providerId);
  if (config.providerId && !provider) return false;
  if (!provider || provider.id === 'custom') return url.pathname.endsWith('/chat/completions');
  if (provider.status === 'retired' || provider.id === 'meta') return false;
  if (provider.wire === 'cloud') return isCloudPlatformEndpoint(provider.gatewayId ?? provider.id, url.href);
  if (provider.address === 'azure') return url.protocol === 'https:' && !url.port
    && /^[a-z0-9-]+\.(?:openai\.azure\.com|services\.ai\.azure\.com)$/u.test(url.hostname)
    && url.pathname === '/openai/v1/chat/completions';
  if (provider.address === 'local') return ['localhost','[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/u.test(url.hostname)
    ? url.pathname === '/v1/chat/completions' : false;
  return provider.endpoint === url.href || !!provider.aliases?.includes(url.href);
}

export async function providerRequest(config: AiServiceConfig, credential: string, task: Task | { kind: 'probe' }): Promise<WireRequest> {
  const provider = getAiProvider(config.endpoint, config.providerId);
  if (task.kind === 'probe') {
    const headers: Record<string, string> = credential ? { Authorization: 'Bearer ' + credential } : {};
    return { url: config.endpoint, method: 'HEAD', headers };
  }
  if (provider?.wire === 'cloud') return cloudPlatformRequest({ ...config, providerId: provider.gatewayId ?? provider.id }, credential, task);
  if (provider?.wire === 'lmstudio') return lmStudioRequest(config, credential, task);
  const headers: Record<string,string> = {};
  if (provider?.wire === 'anthropic') {
    headers['x-api-key'] = credential;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (provider?.auth === 'azure') headers['api-key'] = credential;
  else if (credential) headers.Authorization = 'Bearer ' + credential;
  if (task.kind === 'models') {
    const mode = provider?.discovery ?? (!provider ? 'openai' : undefined);
    if (!mode) throw new Error('discovery-unavailable');
    let address = config.endpoint.replace(/\/chat\/completions$/u, '/models');
    if (mode === 'gemini') {
      address = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
      delete headers.Authorization; headers['x-goog-api-key'] = credential;
    }
    if (mode === 'anthropic') address = 'https://api.anthropic.com/v1/models?limit=1000';
    if (mode === 'ollama') address = new URL('/api/tags', config.endpoint).href;
    if (mode === 'cohere') address = 'https://api.cohere.ai/v1/models?endpoint=chat&page_size=100';
    if (mode === 'fireworks') address = 'https://api.fireworks.ai/v1/accounts/fireworks/models?pageSize=200';
    const url = new URL(address);
    if (task.cursor) url.searchParams.set(mode === 'anthropic' ? 'after_id' : mode === 'cohere' ? 'page_token' : 'pageToken', task.cursor);
    return { url: url.href, method: 'GET', headers };
  }
  headers['Content-Type'] = 'application/json';
  const parameters = aiReasoningParameters(config);
  let body: object;
  if (provider?.wire === 'anthropic') body = { model: config.model, max_tokens: Math.min(task.maxOutput, 32768),
    system: task.system, messages: [{ role: 'user', content: task.text }], ...parameters };
  else if (provider?.wire === 'agent') body = { model: config.model, instructions: task.system, input: task.text, tools: [] };
  else body = { model: config.model, ...parameters,
    messages: [{ role: 'system', content: task.system }, { role: 'user', content: task.text }], stream: false };
  return { url: config.endpoint, method: 'POST', headers, body: JSON.stringify(body) };
}

let imageDirectory: { endpoint: string; provider: string; entries: Map<string, boolean> } | undefined;

export function rememberImageDirectory(config: AiServiceConfig, models: AiModelInfo[]) {
  const provider = getAiProvider(config.endpoint, config.providerId)?.id;
  if (provider !== 'lmstudio' && provider !== 'openrouter') return;
  const entries = new Map<string,boolean>();
  for (const model of models) if (typeof model.images === 'boolean') entries.set(model.id, model.images);
  imageDirectory = { endpoint:config.endpoint, provider, entries };
}

export function imageInputCapability(config: AiServiceConfig): 'supported' | 'text-only' | 'unknown' {
  let endpoint: URL;
  try { endpoint = new URL(config.endpoint); } catch { return 'unknown'; }
  if (!allowedAiEndpoint(config, endpoint)) return 'unknown';
  const provider = getAiProvider(endpoint.href, config.providerId);
  const learned = imageDirectory?.endpoint === config.endpoint && imageDirectory.provider === provider?.id
    ? imageDirectory.entries.get(config.model) : undefined;
  const images = provider?.modelInfo.find(item => item.id === config.model)?.images ?? learned;
  return images === true ? 'supported' : images === false ? 'text-only' : 'unknown';
}

// Start with the provider's ordinary stateless request so the image keeps its
// chosen endpoint, authentication, model and reasoning parameters.
export async function providerImageRequest(config: AiServiceConfig, key: string, system: string, text: string, png: string): Promise<WireRequest> {
  const wire = await providerRequest(config, key, { kind: 'generate', system, text, maxOutput: 24000 });
  const provider = getAiProvider(config.endpoint, config.providerId);
  const body = JSON.parse(wire.body!);
  const url = 'data:image/png;base64,' + png;
  if (provider?.wire === 'anthropic') {
    body.messages = [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }, { type: 'text', text }] }];
  } else if (provider?.wire === 'cloud' && provider.id === 'vertex') {
    body.contents = [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: png } }, { text }] }];
  } else if (provider?.wire === 'cloud') {
    body.messages = [{ role: 'user', content: [{ image: { format: 'png', source: { bytes: png } } }, { text }] }];
  } else if (provider?.wire === 'lmstudio') {
    body.input = [{ type: 'image', data_url: url }, { type: 'text', content: text }];
  } else if (provider?.wire === 'agent') {
    body.input = [{ role: 'user', content: [{ type: 'input_image', image_url: url }, { type: 'input_text', text }] }];
  } else {
    body.messages[1].content = [{ type: 'image_url', image_url: { url } }, { type: 'text', text }];
  }
  return { ...wire, body: JSON.stringify(body) };
}

export type DocumentImageInput = { config: AiServiceConfig; images: {id:string;line:number;png:string}[]; tryUnknown:boolean };
const imageWireFail = (code:string):never => { throw Object.assign(new Error(code),{code}); };

/** Attach all chosen figures to the existing user message, after the ordinary
 * provider-specific request has been built. Never starts a second request. */
export async function withDocumentImages(request: ReturnType<typeof providerRequest>, current:AiServiceConfig, input:DocumentImageInput, text:string):Promise<WireRequest> {
  if (!input?.config || current.endpoint !== input.config.endpoint || current.model !== input.config.model
    || current.providerId !== input.config.providerId || current.reasoningEffort !== input.config.reasoningEffort) imageWireFail('image-service-changed');
  const capability = imageInputCapability(current);
  if (capability === 'text-only') imageWireFail('image-unsupported');
  if (capability === 'unknown' && input.tryUnknown !== true) imageWireFail('image-confirmation');
  if (!Array.isArray(input.images) || !input.images.length || input.images.length > 8) imageWireFail('request-too-large');
  const seen=new Set<string>(); let total=0;
  for (const part of input.images) {
    if (!part || !/^img-[1-9]\d{0,5}$/u.test(part.id) || seen.has(part.id) || !Number.isSafeInteger(part.line) || part.line<1
      || !Number.isSafeInteger(part.png?.length) || !text.includes('⟦'+part.id+'⟧')) imageWireFail('request-invalid');
    seen.add(part.id); total+=part.png.length;
    if (part.png.length>4*1024*1024 || total>8*1024*1024) imageWireFail('request-too-large');
    if (part.png.length<44 || part.png.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(part.png)) imageWireFail('request-invalid');
    const head=Uint8Array.from(atob(part.png.slice(0,32)),c=>c.charCodeAt(0)), v=new DataView(head.buffer);
    const w=v.getUint32(16),h=v.getUint32(20);
    if (v.getUint32(0)!==0x89504e47 || v.getUint32(4)!==0x0d0a1a0a || v.getUint32(8)!==13 || v.getUint32(12)!==0x49484452
      || !w || !h || w>2048 || h>2048 || w*h>4000000) imageWireFail('request-invalid');
  }
  const wire=await request, provider=getAiProvider(current.endpoint,current.providerId), body=JSON.parse(wire.body!);
  const kind=provider?.wire, vertex=kind==='cloud' && provider?.id==='vertex';
  const textBlock=(value:string) => kind==='lmstudio'?{type:'text',content:value}:kind==='agent'?{type:'input_text',text:value}
    :kind==='cloud'?{text:value}:{type:'text',text:value};
  const content:object[]=[textBlock(text)];
  for(const {id,line,png} of input.images) {
    content.push(textBlock('附件图片 '+id.slice(4)+'，原文第 '+line+' 行。仅供定位，请勿输出这条说明。'));
    const url='data:image/png;base64,'+png;
    if(kind==='anthropic')content.push({type:'image',source:{type:'base64',media_type:'image/png',data:png}});
    else if(vertex)content.push({inlineData:{mimeType:'image/png',data:png}});
    else if(kind==='cloud')content.push({image:{format:'png',source:{bytes:png}}});
    else if(kind==='lmstudio')content.push({type:'image',data_url:url});
    else if(kind==='agent')content.push({type:'input_image',image_url:url});
    else content.push({type:'image_url',image_url:{url}});
  }
  if(vertex) body.contents[0].parts=content;
  else if(kind==='lmstudio') body.input=content;
  else if(kind==='agent') body.input=[{role:'user',content}];
  else body.messages[body.messages.length-1].content=content;
  return {...wire,body:JSON.stringify(body)};
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function providerText(config: AiServiceConfig, value: unknown, onPartial?:(text:string)=>void): string | undefined {
  const provider = getAiProvider(config.endpoint, config.providerId), data = record(value);
  const limited=(text?:string):never=>{
    if(text)onPartial?.(text);
    throw Object.assign(new Error('model-output-limit'),{code:'model-output-limit'});
  };
  if (provider?.wire === 'lmstudio') return lmStudioResult('generate', value);
  if (provider?.wire === 'cloud') {
    const result = cloudPlatformResult({ ...config, providerId: provider.gatewayId ?? provider.id }, 'generate', value,onPartial);
    return typeof result === 'string' ? result : undefined;
  }
  if (provider?.wire === 'anthropic') {
    const text=Array.isArray(data.content)?data.content.map(record).filter(block => block.type === 'text').map(block => typeof block.text === 'string' ? block.text : '').join(''):undefined;
    if(data.stop_reason==='max_tokens')limited(text);
    return data.stop_reason==='end_turn'||data.stop_reason==='stop_sequence'?text:undefined;
  }
  if (provider?.wire === 'agent') {
    const text=(Array.isArray(data.output)?data.output:[]).map(record).filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(item => Array.isArray(item.content) ? item.content.map(record) : [])
      .filter(block => block.type === 'output_text').map(block => typeof block.text === 'string' ? block.text : '').join('');
    if(data.status==='incomplete'&&record(data.incomplete_details).reason==='max_output_tokens')limited(text);
    return data.status==='completed'?text:undefined;
  }
  const choice = record(Array.isArray(data.choices) && data.choices[0]), message = record(choice.message);
  if (message.refusal || message.tool_calls) return;
  const text=provider?.id === 'mistral' && Array.isArray(message.content)
    ? message.content.map(record).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
    : typeof message.content === 'string' ? message.content : undefined;
  if(choice.finish_reason==='length')limited(text);
  return text;
}

export function readModelPage(config: AiServiceConfig, value: unknown): { models: AiModelInfo[]; cursor?: string } {
  const provider = getAiProvider(config.endpoint, config.providerId), data = record(value);
  if (provider?.wire === 'lmstudio') return { models: lmStudioResult('models', value) };
  if (provider?.wire === 'cloud') {
    const result = cloudPlatformResult({ ...config, providerId: provider.gatewayId ?? provider.id }, 'models', value);
    if (!Array.isArray(result)) throw new Error('response-invalid');
    return { models: result, ...(provider.id === 'vertex' && typeof data.nextPageToken === 'string' ? { cursor: data.nextPageToken } : {}) };
  }
  const mode = provider?.discovery;
  const rows = mode === 'together' ? value : ['gemini','cohere','ollama','fireworks'].includes(mode ?? '') ? data.models : data.data;
  if (!Array.isArray(rows)) throw new Error('response-invalid');
  const models: AiModelInfo[] = [];
  for (const value of rows) {
    const item = record(value);
    if (mode === 'gemini' && (!Array.isArray(item.supportedGenerationMethods) || !item.supportedGenerationMethods.includes('generateContent'))) continue;
    if (mode === 'together' && item.type && item.type !== 'chat') continue;
    if (mode === 'fireworks' && (item.supportsServerless !== true || (item.kind && item.kind !== 'HF_BASE_MODEL'))) continue;
    if (item.active === false) continue;
    const id = mode === 'gemini' && typeof item.name === 'string' ? item.name.replace(/^models\//u, '')
      : mode === 'cohere' || mode === 'ollama' || mode === 'fireworks' ? item.name : item.id;
    const name = item.displayName ?? item.display_name ?? item.name;
    if (typeof id !== 'string') continue;
    if (record(item.capabilities).completion_chat === false) continue;
    const outputs = record(item.architecture).output_modalities;
    if (Array.isArray(outputs) && !outputs.includes('text')) continue;
    if (provider && /(?:^|[-/])(?:embedding|embed|rerank|moderation|asr|tts|realtime|image|imagen|veo|sora|whisper|ocr|deep-research|translate|translation)(?:[-/.:]|$)/iu.test(id)) continue;
    const inputs = record(item.architecture).input_modalities;
    const images = provider?.id === 'openrouter' && Array.isArray(inputs) && inputs.length && inputs.every(value => typeof value === 'string')
      ? inputs.includes('image') : undefined;
    models.push({ id, ...(typeof name === 'string' && name !== id ? { name } : {}), ...(typeof images === 'boolean' ? { images } : {}) });
  }
  const cursor = mode === 'gemini' || mode === 'fireworks' ? data.nextPageToken : mode === 'anthropic' && data.has_more ? data.last_id : mode === 'cohere' ? data.next_page_token : undefined;
  return { models, ...(typeof cursor === 'string' && cursor ? { cursor } : {}) };
}
