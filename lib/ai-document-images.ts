import MarkdownIt from 'markdown-it';
import { AI_IMAGE_BYTE_LIMIT as imageLimit, AI_SELECTION_LIMIT, type AiServiceConfig } from './ai-service';
import type { AiToolId } from './ai-tools';
import { imageInputCapability, type DocumentImageInput } from './ai-provider-wire';
import { requestNativeFile, type FileBridge } from './native-files';
import { originalCanvasBlob } from './original-source-primitives';

type Options = { markdown:boolean; assetRoot?:string; documentPath?:string };
type Translate = (key:string)=>string;
type Kind = 'local'|'embedded'|'external'|'unavailable';
export type DocumentFigure = {id:string;line:number;label:string;kind:Kind;related:boolean};
export type DocumentImageChoices = Record<string,{mode:'omit'|'image'|'ocr'; caption?:boolean; text?:string; service?:string}>;
export type DocumentImageCapture = {
  text:string; images:DocumentFigure[];
  restore(result:string,partial?:boolean):string;
  matches(result:string,allowReorder?:boolean):boolean;
  localPreview:(src:string)=>string|undefined;
  pixels(id:string,signal:AbortSignal):Promise<Blob>;
};
const rasterData=/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/iu;
const imageFile=/\.(?:png|jpe?g|webp|gif)$/iu;
const normalize=(text:string)=>text.replace(/\\/gu,'/');
const referenceWords=/(?:如图|见图|下图|上图|此图|图\s*[\d一二三四五六七八九十]|图表|曲线|示意|截图|扫描|流程|坐标|表格|插图|图文|配图|图中|figure|chart|diagram|screenshot|graph|illustration|pictured|as shown)/iu;
const decorative=/(?:装饰|分隔线|徽标|头像|封面装饰|decorat|separator|divider|logo|avatar|spacer|icon)/iu;
const fail=(key:string):never=>{throw new Error(key);};
const marker=(id:string)=>'⟦'+id+'⟧';

function localResource(src:string, options:Options): {kind:Kind; display?:string} {
  if(rasterData.test(src))return {kind:'embedded',display:src};
  if(/^https?:\/\//iu.test(src)||src.startsWith('//'))return {kind:'external'};
  let value:string;
  try { value=normalize(decodeURIComponent(src)); }catch{return {kind:'unavailable'};}
  if(!value || /[\p{Cc}?#]/u.test(value) || !imageFile.test(value))return {kind:'unavailable'};
  const root=normalize(options.assetRoot??'').replace(/\/+$/u,'');
  // Only a document's own local asset directory (or packaged examples) can
  // provide pixels here. In particular UNC paths must never touch the network.
  if(!root || value.startsWith('//') || value.split('/').some(part=>part!=='.' && /[. ]$/u.test(part)))return {kind:'unavailable'};
  const absolute=/^[a-z]:\//iu.test(value);
  if((absolute?value.slice(2):value).includes(':'))return {kind:'unavailable'};
  if(!absolute && /^(?:[a-z][a-z0-9+.-]*:|\/)/iu.test(value))return {kind:'unavailable'};
  const path=absolute?value:root+'/'+value.replace(/^\.\//u,'');
  if(!path.toLowerCase().startsWith(root.toLowerCase()+'/'))return {kind:'unavailable'};
  if(/^\/?examples(?:\/|$)/u.test(root) && !absolute)return {kind:'local',display:'/'+path.replace(/^\//u,'')};
  if(!options.documentPath || !/^[a-z]:(?:\/|$)/iu.test(root) || !/^[a-z]:\//iu.test(normalize(options.documentPath)))return {kind:'unavailable'};
  return {kind:'local',display:'https://moon-file.local/image?path='+encodeURIComponent(path)};
}

type Edit = {from:number;to:number;original:string;token:string;definition?:string;required?:boolean};
type ImageHit = {src:string;alt:string;ref?:string;outerRef?:string;outerHref?:string;from:number;to:number;line:number};
type ImageLink = {href:string;from?:number;to?:number};

function assetKey(href:string, root?:string) {
  if (/^data:/iu.test(href)) return href;
  const destination=href.split('#',1)[0];
  if (/^https?:/iu.test(destination)) return destination;
  try {
    const path=normalize(decodeURIComponent(destination)).replace(/^\.\//u,'');
    const base=normalize(root??'').replace(/\/+$/u,'');
    const local=base && !/^(?:[a-z][a-z0-9+.-]*:|\/)/iu.test(path)?base+'/'+path:path;
    return /^[a-z]:\//iu.test(local) ? new URL('file:///'+local).pathname.toLowerCase() : local;
  } catch { return href; }
}
function parseImages(source:string) {
  const md=new MarkdownIt({html:false});
  // Capture even unsupported schemes. The scanner never follows a destination.
  // Eligibility for actual pixels is determined separately by localResource.
  md.validateLink=()=>true;
  const ruler=md.inline.ruler;
  function originalRule(name:string) {
    const rules=ruler.getRules('');
    ruler.disable(name);
    const others=new Set(ruler.getRules(''));
    ruler.enable(name);
    return rules.find(rule=>!others.has(rule))!;
  }
  const imageRule=originalRule('image');
  ruler.at('image',(state,silent)=>{
    const from=state.pos, found=imageRule(state,silent);
    if(found && !silent){
      const token=state.tokens[state.tokens.length-1];
      token.meta={...token.meta,imageFrom:from,imageTo:state.pos};
    }
    return found;
  });
  // An image may be the entire caption of a link to its full-resolution file.
  // Keep that original destination local along with the preview destination.
  const linkRule=originalRule('link');
  ruler.at('link',(state,silent)=>{
    const start=state.pos, n=state.tokens.length, found=linkRule(state,silent);
    if(found && !silent){
      const added=state.tokens.slice(n), open=added.findIndex(token=>token.type==='link_open');
      if(open>=0){
        const link=added[open];
        if(added[open+1]?.type==='image' && added[open+2]?.type==='link_close'){
          added[open+1].meta={...added[open+1].meta,imageFrom:start,imageTo:state.pos,wrapped:true,outerRef:link.meta?.label,outerHref:link.attrGet('href')};
        } else if (!link.meta?.label) {
          // Keep the caption editable; only the original destination and title stay local.
          const endLabel=state.md.helpers.parseLinkLabel(state,start,true);
          if(endLabel>=0 && state.src[endLabel+1]==='(') {
            const label=state.src.slice(start+1,endLabel);
            const labelIsAddress=state.md.normalizeLink(label)===link.attrGet('href');
            link.meta={...link.meta,linkFrom:labelIsAddress?start:endLabel+1,linkTo:state.pos};
          }
        }
      }
    }
    return found;
  });
  const autoLinkRule=originalRule('autolink');
  ruler.at('autolink',(state,silent)=>{
    const from=state.pos,index=state.tokens.length;
    const found=autoLinkRule(state,silent);
    if(found && !silent) {
      const open=state.tokens.slice(index).find(token=>token.type==='link_open');
      if(open)open.meta={...open.meta,linkFrom:from,linkTo:state.pos};
    }
    return found;
  });
  const definitions:{label:string;href:string;from:number;to:number}[]=[];
  md.core.ruler.after('block','figure_definitions',state=>{
    for(const token of state.tokens)if(token.type==='reference_definition' && token.map && typeof token.meta?.label==='string')
      definitions.push({label:token.meta.label,href:state.env.references?.[token.meta.label]?.href??'',from:token.map[0],to:token.map[1]});
  });
  const lines=source.split(/\r\n|\n|\r/u), starts=[0];
  for(const match of source.matchAll(/\r\n|\r|\n/gu)) starts.push(match.index+match[0].length);
  const hits:ImageHit[]=[], links:ImageLink[]=[], cursors=new Map<number,number>();
  let row:number|undefined;
  for(const block of md.parse(source,{})) {
    if(block.type==='tr_open')row=block.map?.[0];
    if(block.type==='tr_close')row=undefined;
    if(block.type!=='inline')continue;
    const first=block.map?.[0]??row;
    if(first===undefined)continue;
    const children=block.children?.filter(c=>c.type==='image' || c.type==='link_open' && c.meta?.linkFrom!==undefined)??[];
    if(!children.length && row===undefined)continue;
    const offsets:number[]=[];
    for(const [i,part] of block.content.split('\n').entries()){
      const n=first+i,line=lines[n]??'',cursor=cursors.get(n)??0, at=line.indexOf(part,cursor);
      if(at<0){
        if(row!==undefined && line.includes('\\|')){
          const rawOffsets:number[]=[];let visible='';
          for(let p=cursor;p<line.length;p++){
            if(line[p]==='\\'&&line[p+1]==='|')p++;
            rawOffsets.push(p);visible+=line[p];
          }
          const cell=visible.indexOf(part);
          if(cell>=0){
            for(let j=0;j<part.length;j++)offsets.push(starts[n]+rawOffsets[cell+j]);
            offsets.push(starts[n]+line.length);cursors.set(n,rawOffsets[cell+part.length-1]+1);continue;
          }
        }
        if(children.some(child=>child.type==='image'))fail('无法可靠定位文中图片，请检查图片标记。');
        break;
      }
      for(let j=0;j<part.length;j++)offsets.push(starts[n]+at+j);
      offsets.push(starts[n]+line.length);
      cursors.set(n,at+part.length);
    }
    for(const child of children) {
      if(child.type==='link_open'){
        const meta=child.meta as {linkFrom:number;linkTo:number};
        const from=offsets[meta.linkFrom],end=offsets[meta.linkTo-1];
        links.push({from,to:end===undefined?undefined:end+1,href:String(child.attrGet('href')??'')});
        continue;
      }
      const meta=child.meta as {imageFrom:number;imageTo:number;wrapped?:boolean;label?:string;outerRef?:string;outerHref?:string};
      const from=offsets[meta.imageFrom],end=offsets[meta.imageTo-1];
      if(from==null || end==null || source.slice(from,from+2)!==(meta.wrapped?'[!':'!['))fail('无法可靠定位文中图片，请检查图片标记。');
      const line=first+1+(block.content.slice(0,meta.imageFrom).match(/\n/gu)?.length??0);
      hits.push({from,to:end+1,line,src:String(child.attrGet('src')??''),alt:child.content,ref:meta.label,outerRef:meta.outerRef,outerHref:meta.outerHref});
    }
  }
  return {hits,links,lines,starts,definitions};
}

function safeLabel(alt:string) {
  return /(?:data:|file:|https?:|[a-z]:[\\/]|[\\/][\w.-]+[\\/]|\.(?:png|jpe?g|gif|webp|svg)\b)/iu.test(alt)?'':alt.replace(/[⟦⟧\r\n]/gu,' ').trim().slice(0,140);
}

const imageHtml=/<\s*(?:img|picture|source)\b/iu;
function hasActiveImageHtml(value:string) {
  if(!imageHtml.test(value))return false;
  const md=new MarkdownIt({html:true});
  return md.parse(value,{}).some(token=> token.type==='html_block' && imageHtml.test(token.content)
    || token.children?.some(inline=>inline.type==='html_inline' && imageHtml.test(inline.content)));
}

export function captureDocumentImages(source:string, options:Options):DocumentImageCapture {
  const images:DocumentFigure[]=[], edits:Edit[]=[], matched=new Map<string,string>(), refs=new Set<string>();
  const assets=new Map<string,{src:string;kind:Kind;display?:string}>(), cached=new Map<string,Blob>();
  const parsed=options.markdown && source.includes('![')?parseImages(source):undefined;
  let nextId=0, nextRef=0;
  const protect=(from:number,to:number,options:Pick<Edit,'definition'|'required'>={})=>{
    let token:string;
    do {token=marker('malo-ref-'+ ++nextRef);} while(source.includes(token));
    edits.push({from,to,original:source.slice(from,to),token,...options});
  };
  if(parsed) {
    const destinations=new Set<string>();
    for(const hit of parsed.hits){
      destinations.add(assetKey(hit.src,options.assetRoot));
      if(hit.outerHref) destinations.add(assetKey(hit.outerHref,options.assetRoot));
      let id:string;
      do { id='img-'+ ++nextId; } while(source.includes(marker(id)));
      const resource=localResource(hit.src,options), label=safeLabel(hit.alt);
      const context=parsed.lines.slice(Math.max(0,hit.line-3),hit.line+2).join(' ').replace(/!\[[^\]]*\]\([^)]*\)/gu,'');
      const related=!decorative.test(hit.alt) && (referenceWords.test(label+' '+context) || !!label && !/^(?:图(?:片)?|image|photo|figure|img)\s*\d*$/iu.test(label));
      images.push({id,line:hit.line,label,kind:resource.kind,related});assets.set(id,{src:hit.src,...resource});
      if(resource.display){matched.set(hit.src,resource.display);matched.set(resource.display,resource.display);}
      if(hit.ref)refs.add(hit.ref);
      if(hit.outerRef)refs.add(hit.outerRef);
      edits.push({from:hit.from,to:hit.to,original:source.slice(hit.from,hit.to),token:marker(id),definition:[hit.ref,hit.outerRef].filter(Boolean).join('\u0000')});
    }
    for(const link of parsed.links)if(destinations.has(assetKey(link.href,options.assetRoot))){
      if(link.from===undefined || link.to===undefined)throw new Error('无法可靠定位文中图片，请检查图片标记。');
      protect(link.from,link.to,{required:true});
    }
    for(const def of parsed.definitions)if(refs.has(def.label) || destinations.has(assetKey(def.href,options.assetRoot))){
      const from=parsed.starts[def.from],to=parsed.starts[def.to-1]+parsed.lines[def.to-1].length;
      protect(from,to,{definition:def.label,required:!refs.has(def.label)});
    }
  }
  // The reader treats raw HTML as literal text. Preserve source tags locally
  // without passing their private src/srcset attributes to the service.
  if(options.markdown && imageHtml.test(source)){
    let overlap=0;
    const ordered=[...edits].sort((a,b)=>a.from-b.from);
    for(const match of source.matchAll(/<\s*\/?\s*(?:img|picture|source)\b(?:[^>"']|"[^"]*"|'[^']*')*>/giu)){
      const from=match.index,to=from+match[0].length;
      while(overlap<ordered.length&&ordered[overlap].to<=from)overlap++;
      if(ordered[overlap]?.from<to)continue;
      protect(from,to,{required:true});
    }
  }
  edits.sort((a,b)=>a.from-b.from);
  let last=0,text='';
  for(const edit of edits){
    if(edit.from<last)fail('无法可靠定位文中图片，请检查图片标记。');
    text+=source.slice(last,edit.from)+edit.token;last=edit.to;
  }
  text+=source.slice(last);
  const byToken=new Map(edits.map(edit=>[edit.token,edit]));
  return {text,images,
    localPreview(src){return matched.get(src);},
    matches(result,allowReorder=false){
      const tokens=result.match(/⟦img-\d+⟧/gu)?.filter(key=>byToken.has(key))??[];
      const protectedLinks=new Set(result.match(/⟦malo-ref-\d+⟧/gu)??[]);
      return edits.every(edit=>!edit.required || protectedLinks.has(edit.token)) && tokens.length===images.length && new Set(tokens).size===images.length
        && (allowReorder || tokens.every((token,i)=>token===marker(images[i].id)));
    },
    restore(result,partial=false){
      // A generated destination must never become a network request, in the
      // streamed preview, in a reference definition or in a saved Markdown
      // copy (including copies generated from a plain text source).
      if(partial) return result.replace(/!\[/gu,'[').replace(/<\s*(?:img|picture|source)\b/giu,'&lt;image').replace(/⟦[^⟧]*$/u,'')
        .replace(/⟦(?:img-\d+|malo-r+ef-\d+)⟧/gu,key=>byToken.get(key)?.token.startsWith('⟦img-')?'['+key.slice(1,-1)+']':'');
      if(result.includes('![') && parseImages(result).hits.length || hasActiveImageHtml(result))
        fail('结果含未核对的图片地址，请重新生成。');
      const used=new Set<string>(), restored=new Set<string>();
      const value=result.replace(/⟦(?:img-\d+|malo-r+ef-\d+)⟧/gu,key=>{
        const edit=byToken.get(key);
        if(!edit && source.includes(key))return key;
        if(!edit || used.has(key))fail('结果中的图片标记已变化，请重新生成。');
        used.add(key);if(edit!.definition && key.startsWith('⟦img-')) for(const label of edit!.definition.split('\u0000'))restored.add(label);
        return edit!.original;
      });
      const missing=edits.filter(e=>e.token.startsWith('⟦malo-') && e.definition && restored.has(e.definition) && !used.has(e.token));
      const full=missing.length?value+'\n\n'+missing.map(e=>e.original).join('\n'):value;
      // A newly introduced reference might only resolve after original
      // definitions are restored. Check the resulting active image URLs too.
      if(full.includes('![')){
        const allowed=new Map<string,number>();
        for(const img of images) if(used.has(marker(img.id))){
          const src=assets.get(img.id)!.src;allowed.set(src,1+(allowed.get(src)??0));
        }
        for(const hit of parseImages(full).hits){
          const count=allowed.get(hit.src)??0;
          if(!count)fail('结果含未核对的图片地址，请重新生成。');
          allowed.set(hit.src,count-1);
        }
      }
      return full;
    },
    async pixels(id,signal){
      signal.throwIfAborted(); const previous=cached.get(id);if(previous)return previous;
      const entry=assets.get(id);
      if(!entry?.display)throw new Error('此图未从当前资料读取。');
      const blob=await loadDocumentPixels(entry.display,options.documentPath,signal);
      if(blob.size>imageLimit)throw new Error('图片超过 3 MiB，请缩小框选范围。');
      if(cached.size<8 && [...cached.values()].reduce((n,b)=>n+b.size,blob.size)<=2*imageLimit)cached.set(id,blob);
      return blob;
    },
  };
}

async function loadDocumentPixels(display:string,documentPath:string|undefined,signal:AbortSignal) {
  let url=display;
  if(display.startsWith('https://moon-file.local/')){
    const bridge=(window as Window & {chrome?:{webview?:FileBridge}}).chrome?.webview;
    if(!bridge || !documentPath)throw new Error('此图未从当前资料读取。');
    const data=await requestNativeFile(bridge,{operation:'read-image',path:documentPath,link:display},signal);
    if(!rasterData.test(data.dataUrl))throw new Error('此图未从当前资料读取。');
    url=data.dataUrl;
  }
  if(!rasterData.test(url) && !url.startsWith('/examples/'))throw new Error('此图未从当前资料读取。');
  if(url.length>28*1024*1024)throw new Error('此图超过读取上限。');
  const response=await fetch(url,{signal,redirect:'error',credentials:'omit'});
  if(!response.ok)throw new Error('此图未从当前资料读取。');
  const source=await response.blob();
  if(source.size>20*1024*1024 || !/^image\/(png|jpeg|webp|gif)$/iu.test(source.type))throw new Error('此图未从当前资料读取。');
  const image=await createImageBitmap(source),canvas=document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const scale=Math.min(1,1999/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('此图未从当前资料读取。');
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await originalCanvasBlob(canvas);signal.throwIfAborted();return blob;
  } finally {image.close();canvas.width=0;canvas.height=0;}
}

export const imageServiceIdentity=(c:AiServiceConfig)=>JSON.stringify([c.endpoint,c.providerId,c.model,c.reasoningEffort]);
export function documentFigureMode(img:DocumentFigure,action:AiToolId,config:AiServiceConfig|null,choice?:DocumentImageChoices[string],prompt='') {
  if(choice?.mode==='ocr' && choice.text?.trim())return 'ocr';
  if(!config || img.kind==='external' || img.kind==='unavailable' || choice?.mode==='omit')return 'omit';
  const capability=imageInputCapability(config);
  if(capability==='text-only')return 'omit';
  if(choice?.mode==='image')return (choice.service?choice.service===imageServiceIdentity(config):capability==='supported')?'image':'omit';
  const visuallyRelevant=action==='explain'||action==='summarize'||action==='translate'||(action.startsWith('custom:')&&referenceWords.test(prompt));
  return capability==='supported' && img.related && visuallyRelevant?'image':'omit';
}

export async function prepareDocumentImages(capture:DocumentImageCapture,action:AiToolId,config:AiServiceConfig,choices:DocumentImageChoices,signal:AbortSignal,t:Translate=key=>key,prompt=''){
  const images:DocumentImageInput['images']=[],notes:{id:string;line:number;text:string}[]=[],coverage:string[]=[];
  let total=0;
  for(const img of capture.images) {
    signal.throwIfAborted();let mode=documentFigureMode(img,action,config,choices[img.id],prompt),omitted='';
    const key=img.id+' · '+t('原文行')+' '+img.line;
    if(choices[img.id]?.mode==='image'&&mode!=='image')throw new Error(key+' · '+t('服务或模型已变，请重新选择图片发送方式。'));
    if(mode==='image'){
      try {
        if(images.length===8)throw new Error('本次图片超过 8 张，请排除部分图片。');
        const blob=await capture.pixels(img.id,signal);
        if(blob.size>imageLimit)throw new Error('图片超过 3 MiB，请缩小框选范围。');
        if(total+blob.size>2*imageLimit)throw new Error('本次图片总量超过 6 MiB，请排除部分图片。');
        const bytes=new Uint8Array(await blob.arrayBuffer());signal.throwIfAborted();
        const chunks:string[]=[];for(let i=0;i<bytes.length;i+=24576)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
        images.push({id:img.id,line:img.line,png:chunks.join('')});total+=bytes.length;
      }catch(error){
        signal.throwIfAborted();
        const reason=error instanceof Error?error.message:'';
        const known=['本次图片超过 8 张，请排除部分图片。','图片超过 3 MiB，请缩小框选范围。','本次图片总量超过 6 MiB，请排除部分图片。'];
        omitted=t(known.includes(reason)?reason:'图片未就绪，请排除此图或重试。');
        if(choices[img.id]?.mode==='image')throw new Error(key+' · '+omitted);
        mode='omit';
      }
    }
    const summary=[t(mode==='image'?'已附图片':mode==='ocr'?'仅含核对文字':img.kind==='external'?'外链图片未读取':'未附图片'),omitted].filter(Boolean).join(' · ');
    const ocr=mode==='ocr'?choices[img.id].text!.trim():'';
    if(ocr.length>AI_SELECTION_LIMIT)throw new Error(key+' · '+t('识别文字超过选区长度上限，请保留本次要发送的部分。'));
    notes.push({id:img.id,line:img.line,text:[summary,choices[img.id]?.caption?img.label:'',ocr].filter(Boolean).join(' · ')});
    coverage.push(key+' · '+summary);
  }
  signal.throwIfAborted();
  return {images,notes,coverage,tryUnknown:images.length>0 && imageInputCapability(config)==='unknown'};
}
