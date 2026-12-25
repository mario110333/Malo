import MarkdownIt from 'markdown-it';
import { readNoteCitation } from './selection-ai-note-citation';
import { evidenceMarkdownText } from './selection-ai-markdown';

// Only inspect matching export copies. Use the parser's source map so code,
// examples, block quotes and user-authored links are not rewritten as metadata.
const parser = new MarkdownIt({html:true});
const citation = /\[回到引用位置\]\((#malo-evidence\/[A-Za-z0-9_-]+)\)$/u;
const sourceLabel = /^(出处|资料)：(.+?) · 资料ID (.+?) · 版本 (.+)$/u;
const metadata = /^资料ID：(.+?)；批注ID：(.+)$/u;
const versionLabel = (revision:string) => {
  const digest = /^(?:[a-z0-9-]+:)?([a-f0-9]{64})(?::|$)/iu.exec(revision);
  if (digest) return '版本 ' + digest[1].slice(0,12);
  return /^(?:saved|working|current|v):?\d+$/iu.test(revision) ? '版本 ' + revision : '版本未核实';
};
function readableLocation(href:string) {
  try {
    const {fragment,material}=readNoteCitation(href);
    const {pageIndex,chapter}=fragment.location;
    return [versionLabel(material.revision), pageIndex===undefined ? '' : '第 '+(pageIndex+1)+' 页',
      chapter && !/[\\/:]/u.test(chapter) ? '章节 '+evidenceMarkdownText(chapter) : '',
      '原文第 '+(fragment.start+1)+' 个字符附近', '当前位置未核实'].filter(Boolean).join(' · ');
  } catch { return '原文位置未核实'; }
}

type Change = {from:number;replacement:string};
const omitted='（内部标识已省略）';

// A reading selection can flatten a link to its label and add paragraph
// breaks. Match generated lines only. Never pick the first of repeated targets.
function renderedExcerpt(parts:string[], lines:string[], changes:Map<number,Change>) {
  const replacements=new Map<string,string>();
  const remember=(raw:string,replacement:string)=>{
    const prior=replacements.get(raw);
    replacements.set(raw,prior===undefined || prior===replacement ? replacement : '原文位置未核实');
  };
  for(const [i,{from,replacement}] of changes) {
    const line=lines[i], prefix=line.slice(0,from);
    remember(line,prefix+replacement);
    if(citation.test(line)) {
      for(const label of [prefix,prefix.replace(/^- /u,'')]) {
        if(label)remember(label+'回到引用位置',label+replacement);
      }
    }
  }
  const selected=parts.join('');
  const prose=new Set<number>();
  for(const token of parser.parse(selected,{})) {
    if(token.type!=='inline' || !token.map)continue;
    for(let i=token.map[0];i<token.map[1];i++)prose.add(i);
  }
  for(let p=0;p<parts.length;p+=2) {
    const value=parts[p];
    if(!prose.has(p/2) || !value)continue;
    const replacement=replacements.get(value);
    if(replacement!==undefined){parts[p]=replacement;continue;}
    // An incomplete identifier is possible at either boundary. Keep repeated
    // user prose intact and mask only matches confined to generated metadata.
    if((p!==0 && p!==parts.length-1) || value.length<8)continue;
    let internal=false;
    for(let i=0;i<lines.length;i++){
      const start=lines[i].indexOf(value);
      if(start<0)continue;
      const change=changes.get(i);
      if(!change || start<change.from){internal=false;break;}
      internal=true;
    }
    if(internal)parts[p]=omitted;
  }
  return parts.join('');
}

export function portableNoteMarkdown(markdown:string, original=markdown, sourceLines?:readonly number[]): string {
  if (!original.includes('#malo-evidence/') && !original.includes('资料ID')) return markdown;
  const lines=original.split(/\r\n|\r|\n/u);
  const line=(i:number)=>lines[i] ?? '';
  const changes=new Map<number,Change>();
  const set=(i:number,replacement:string,from=0)=>changes.set(i,{from,replacement});
  const blocks=parser.parse(original,{}).filter(token=>token.type==='inline' && token.map);
  const plain=new Set(blocks.filter(token=>token.level===1 && token.map![1]===token.map![0]+1).map(token=>token.map![0]));
  const isNote=blocks.some(token=>{
    if (token.level!==1) return false;
    const start=token.map![0], title=line(start), next=line(start+2);
    return title==='# 摘录与已提交批注' && next.startsWith('查询范围：') ||
      title==='# 资料问答（AI结果，待核）' && next.startsWith('问题：') ||
      title==='# 已人工核对的提取结果' && next.startsWith('仅包含') ||
      title==='# 原件阅读辅助（AI辅助，待核）' && next.startsWith('出处：');
  });
  if (!isNote) return markdown;
  for (const i of plain) {
    const meta=metadata.exec(line(i));
    if (meta && line(i-2).startsWith('出处：') && line(i+2).startsWith('来源状态：') && line(i+4).startsWith('批注状态：')) {
      const fallback='资料 '+meta[1]+'（标题未知）';
      if (line(i-4)==='## '+fallback && line(i-2)==='出处：'+fallback+' · 来源版本未知') {
        set(i-4,'资料标题未知',3);
        set(i-2,'资料标题未知 · 来源版本未知',3);
      }
      set(i,''); // Preserve line numbers used by resource repair.
      continue;
    }
    const source=sourceLabel.exec(line(i));
    if (!source) continue;
    const adjacent=line(i+2);
    if (!(adjacent.startsWith('> ') || adjacent.startsWith('来源状态：') || metadata.test(adjacent)
      || adjacent.startsWith('仅依据下方明确选区发起'))) continue;
    const [,kind,title,,details]=source;
    const [revision,...location]=details.split(' · ');
    const readable=location.filter(item=>/^第 \d+ 页$/u.test(item) || /^章节 [^\\/:]+$/u.test(item));
    set(i,' · '+[versionLabel(revision),...readable].join(' · '), (kind+'：'+title).length);
    if (adjacent==='来源状态：本次版本仍当前') set(i+2,'来源状态：生成笔记时版本一致，当前未核实。');
  }
  let returnSection=-1;
  for (const block of blocks) {
    const [start,end]=block.map!;
    if (block.level===1 && /^#{1,3} /u.test(line(start))) {
      returnSection=line(start)==='## 返回批注原文' ? start : -1;
    }
    const index=end-1;
    const match=citation.exec(line(index));
    if (!match || !block.children?.some(token=>token.type==='link_open' && token.attrGet('href')===match[1])) continue;
    const noteItem=returnSection>=0 && line(start).startsWith('- ') && line(index).endsWith(' · '+match[0]);
    const reference=block.level===1 && start===index && match[0]===line(index) && line(index-2).startsWith('> ');
    if (!noteItem && !reference) continue;
    if (noteItem) set(returnSection,'## 批注出处');
    set(index,readableLocation(match[1]),match.index);
  }
  // Apply only changes on selected lines. Never fill a clipped reference
  // with unselected text, even if the omitted part is available in memory.
  const parts=markdown.split(/(\r\n|\r|\n)/u);
  let first=0;
  if (markdown!==original && !sourceLines?.length) {
    const at=original.indexOf(markdown);
    if (at<0 || original.lastIndexOf(markdown)!==at) return renderedExcerpt(parts,lines,changes);
    first=original.slice(0,at).split(/\r\n|\r|\n/u).length-1;
  }
  for (let p=0; p<parts.length; p+=2) {
    const i=sourceLines?.length ? sourceLines[p/2]-1 : first+p/2;
    const change=changes.get(i), selected=parts[p];
    if (!change || !selected) continue;
    const full=line(i);
    const offset=p===0 && parts.length>1 && full.endsWith(selected) ? full.length-selected.length : full.indexOf(selected);
    if (offset<0 || offset+selected.length<=change.from) continue;
    const complete=offset<=change.from && offset+selected.length===full.length;
    parts[p]=selected.slice(0,Math.max(0,change.from-offset))+(complete ? change.replacement : omitted);
  }
  return parts.join('');
}
