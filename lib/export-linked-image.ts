import {requestNativeFile, type FileBridge} from './native-files';
import {sameExportBytes, type ExportSnapshot} from './export-snapshot';

// Never resolve a pathless reference relative to the application. A native
// image URL is a handle, not permission to fetch it as a web address.
export async function linkedImageData(source:string,origin:string|undefined,bridge?:FileBridge,signal?:AbortSignal) {
  if (/^(data:image\/|blob:)/i.test(source)) return source;
  if (!source.startsWith('https://moon-file.local/image?path=') || !bridge || !origin)
    throw new Error('图片的本机来源不可用');
  const result=await requestNativeFile(bridge,{operation:'read-image',path:origin,link:source},signal);
  if(!result.dataUrl?.startsWith('data:image/'))throw new Error('本机图片未返回有效字节');
  return result.dataUrl;
}

// On a repeat preview or write, revalidate only external bytes actually
// included in this snapshot. Bundled fonts, data URLs, diagrams, placeholders
// and content-addressed draft resources don't require more disk access.
export async function linkedImagesCurrent(snapshot:ExportSnapshot,origin:string|undefined,bridge:FileBridge,signal:AbortSignal) {
  for(const item of snapshot.resources) {
    if(item.kind!=='image'||item.status!=='captured'||!item.source.startsWith('https://moon-file.local/image?path='))continue;
    try {
      const data=await linkedImageData(item.source,origin,bridge,signal);
      const bytes=await (await fetch(data,{signal})).blob();
      if(!await sameExportBytes(item,bytes))return false;
      signal.throwIfAborted();
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }
  return true;
}
