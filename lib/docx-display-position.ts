import type { DocxReading, DocxReadingPosition } from './docx-reading';
import { htmlReadingPosition, resolveHtmlPosition } from './html-reader-content';

// The office-style preview can omit revisions, formulae and floating objects.
// Use only paragraphs with the same text, occurrence count and order in both
// presentations. A page number is never treated as an offset in the manuscript.
export function mapDocxPreview(reading:DocxReading, doc:Document) {
  const {session:{content,source},anchors}=reading;
  const key=(text:string)=>text.replace(/\s+/gu,'');
  const index=new Map<string,{offsets:number[];paragraphs:HTMLElement[]}>();
  for (const anchor of anchors) {
    const text=key(content.text.slice(anchor.from,anchor.to));
    if(!text)continue;
    let entry=index.get(text);
    if(!entry) {entry={offsets:[],paragraphs:[]};index.set(text,entry);}
    entry.offsets.push(anchor.from);
  }
  for (const paragraph of doc.querySelectorAll<HTMLElement>('section.docx article p')) {
    const text=key(paragraph.textContent??'');
    if(text) index.get(text)?.paragraphs.push(paragraph);
  }
  const points:{offset:number; element:HTMLElement}[]=[];
  for (const {offsets,paragraphs} of index.values()) {
    if(offsets.length!==paragraphs.length)continue;
    offsets.forEach((offset,i)=>points.push({offset,element:paragraphs[i]}));
  }
  points.sort((a,b)=>a.offset-b.offset);
  const ordered=points.filter((point,i)=>!i || !!(points[i-1].element.compareDocumentPosition(point.element)&Node.DOCUMENT_POSITION_FOLLOWING));
  return {
    restore(position?:DocxReadingPosition) {
      if(!position)return true;
      const offset=resolveHtmlPosition(content,source.byteVersion,position);
      if(offset===null)return false;
      const entry=ordered.findLast(p=>p.offset<=offset);
      if (!entry) return false;
      doc.defaultView?.scrollBy(0,entry.element.getBoundingClientRect().top-12);
      return true;
    },
    capture() {
      if(!ordered.length)return null;
      let lo=0, hi=ordered.length;
      while(lo<hi) {
        const mid=(lo+hi)>>>1;
        if (ordered[mid].element.getBoundingClientRect().bottom<=14)lo=mid+1;else hi=mid;
      }
      const element=ordered[Math.min(lo,ordered.length-1)];
      if(element.element.getBoundingClientRect().top>(doc.defaultView?.innerHeight??0))return null;
      return htmlReadingPosition(content,source.byteVersion,element.offset);
    },
  };
}
