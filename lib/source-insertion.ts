import { EditorSelection, type EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';

export type SourceForm = {
  kind:'link'|'image'|'code';
  text:string;
  address:string;
  language:string;
  existing?: { before:string; after:string; suffix:string; original:string; address:string; text:string; language:string };
};

// Expand an insertion point inside an existing, unambiguous Markdown object.
// A selection is intentional. Never widen it into neighboring text.
export function sourceFormAt(state:EditorState, kind:SourceForm['kind']) {
  const cursor = state.selection.main;
  const base:SourceForm = {kind,text:state.sliceDoc(cursor.from,cursor.to),address:'',language:''};
  const node = cursor.empty && syntaxTree(state).resolve(cursor.head,-1);
  if (!node) return {range:cursor,form:base};
  const type = kind === 'code' ? 'FencedCode' : kind === 'link' ? 'Link' : 'Image';
  for (let current:typeof node | null=node; current; current=current.parent) {
    if (current.name !== type || cursor.head<=current.from || cursor.head>=current.to) continue;
    const original=state.sliceDoc(current.from,current.to);
    const range=EditorSelection.range(current.from,current.to);
    if (kind==='code') {
      const match=/^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n(\1[`~]*[ \t]*)$/.exec(original);
      if (!match || current.parent?.name!=='Document') break;
      const [,before,language,text,after]=match;
      return {range,form:{kind,text,address:'',language,existing:{before,after,suffix:'',original,text,language,address:''}}};
    }
    const link = current.getChild('URL');
    const end = current.getChildren('LinkMark').find(mark=>state.sliceDoc(mark.from,mark.to)===']');
    if (!link || !end) break;
    const open = kind==='image'?2:1;
    const raw=state.sliceDoc(current.from+open,end.from);
    const text=raw.replace(/\\([\\[\]])/g,'$1');
    const address=state.sliceDoc(link.from,link.to).replace(/^<|>$/g,'');
    return {range,form:{kind,text,address,language:'',existing:{original,text,address,language:'',before:raw,
      after:state.sliceDoc(end.from,link.from),suffix:state.sliceDoc(link.to,current.to)}}};
  }
  return {range:cursor,form:base};
}

export function sourceMarkup({kind,text,language,address,existing}:SourceForm) {
  if (existing && text===existing.text && address===existing.address && language===existing.language) return existing.original;
  if (kind==='code') {
    const marker = existing?.before[0] || '`';
    let width = existing?.before.length ?? 3;
    for (const run of text.matchAll(marker==='~' ? /~{3,}/g : /`{3,}/g)) width=Math.max(width,run[0].length+1);
    const fence = marker.repeat(width);
    const block=fence+language+'\n'+text+'\n'+(existing && existing.after.trim().length>=width ? existing.after : fence);
    return existing ? block : '\n\n'+block+'\n';
  }
  const display = existing && existing.text===text ? existing.before :
    (text || (kind==='link' ? address : '')).replace(/([\\[\]])/g,'\\$1');
  const prefix = (kind==='image' ? '![' : '[') + display;
  if (existing && address===existing.address)
    return prefix+existing.original.slice((kind==='image'?2:1)+existing.before.length);
  const escaped=address.trim().replaceAll('>','%3E').replaceAll('<','%3C');
  return prefix+(existing?.after ?? '](')+'<'+escaped+'>'+(existing?.suffix ?? ')');
}
