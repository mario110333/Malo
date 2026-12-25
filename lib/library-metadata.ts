import MarkdownIt from 'markdown-it';
import type { ReaderDocument } from './documents';
import { textDocumentFormat } from './document-text-kind';

// Invoked by Properties only. Never read the file or instantiate a document editor for a label.
export function libraryTitle(doc: ReaderDocument,t:(key:string)=>string) {
  if(doc.unloaded)return t('尚未载入');
  if(doc.structured){
    const first=(doc.structured.working??doc.structured.saved)?.content.blocks.find(block=>block.kind==='heading');
    return first?.kind==='heading'?first.text:t('没有文内标题');
  }
  if(doc.formatSource||textDocumentFormat(doc)!=='markdown')return t('未记录文内标题');
  const content=doc.draft??doc.content;
  const limit=32768;
  const head=content.length<=limit?content:content.slice(0,limit).replace(/[^\r\n]+$/,'');
  const tokens=new MarkdownIt({html:false}).parse(head,{});
  const first=tokens.findIndex(token=>token.type==='heading_open');
  const title=first<0?'':tokens[first+1]?.children?.map(t=>t.type==='text'||t.type==='code_inline'||t.type==='image'?t.content:'').join('');
  return title||t(content.length<=limit?'没有文内标题':'开头未找到标题');
}

export function libraryFolderPath(folders:readonly {name:string;id:string;parent:string}[],id:string) {
  const names:string[]=[];
  const visited=new Set<string>();
  while(id&&!visited.has(id)){
    visited.add(id);
    const folder=folders.find(value=>value.id===id);
    if(!folder)break;
    names.unshift(folder.name);
    id=folder.parent;
  }
  return names.join(' / ');
}


/** Local-only labels for a source-line citation. Keep actual evidence,
 * version checks and request data untouched. Skip work beyond a short prefix. */
export function citationOutline(source:string) {
  const limit=32768;
  const prefix=source.length<=limit ? source : source.slice(0,limit).replace(/[^\n\r]+$/,'');
  const tokens=new MarkdownIt({html:false}).parse(prefix,{});
  const names:{line:number;title:string;level:string}[]=[];
  for(let i=0;i<tokens.length-1;i++) {
    const token=tokens[i];
    if(token.type!=='heading_open'||!token.map||token.level!==0)continue;
    const title=tokens[i+1].children?.map(child=>child.type==='text'||child.type==='code_inline'||child.type==='image'?child.content:'').join('').trim();
    if(title)names.push({line:token.map[0]+1,title,level:token.tag});
  }
  return {title:names.find(row=>row.level==='h1')?.title,headings:names,length:prefix.length};
}

