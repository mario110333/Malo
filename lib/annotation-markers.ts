import type { Annotation } from './annotations';
import { drawObjectIcon } from './reader-object-tools';
import { chapterHeadings } from './chapter-match';

const rendered = new WeakMap<HTMLElement, {article:HTMLElement; ranges:Map<string,Range>; documentId:string}>();

/** Borrow only the resolved DOM ranges of the mounted article. No duplicate
 * text model or cached offsets in a draft. Read the outline only with the list open. */
export function noteHeadings(scope: Element, documentId: string) {
  const map = new Map<string,string>();
  const record = rendered.get(scope as HTMLElement);
  if (!record || documentId !== record.documentId) return map;
  const headings = [...record.article.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(node => ({
    title: [...node.childNodes].filter(child=>!(child instanceof HTMLElement && child.matches('button,[aria-hidden=true],[data-reader-tool],[hidden]')))
        .map(child=>child.textContent).join('').trim(), level:Number(node.tagName[1]), node
  }));
  const main = chapterHeadings(headings);
  for(const [id,range] of record.ranges) {
    if (range.collapsed) continue;
    let low = 0, high = main.length;
    while(low < high) {
      const mid = (low+high) >>> 1;
      const heading = headings[main[mid].index].node;
      if(heading.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING) low = mid+1;
      else high = mid;
    }
    if(low) map.set(id, String(low).padStart(2,'0') + '　' + main[low-1].title);
  }
  return map;
}

export function noteRange(view: HTMLElement, documentId: string, id:string) {
  const record = rendered.get(view);
  return record?.documentId === documentId ? record.ranges.get(id) : undefined;
}

/** Keep controls out of the article and editor. Only materialise visible rows. */
export function bindAnnotationMarkers(article:HTMLElement,ranges:Map<string,Range>,items:Annotation[],
  open:(id:string)=>void, label:string) {
  const view=article.closest<HTMLElement>('.reader-scroll');
  if(!view||!ranges.size)return;
  const first=items.find(item=>ranges.has(item.id));
  if(!first)return;
  const record={article,ranges,documentId:first.documentId};
  rendered.set(view,record);
  view.dispatchEvent(new Event('malo-annotation-ranges',{bubbles:true}));
  const byBlock=new Map<Element,string[]>();
  const records=new Map(items.map(item=>[item.id,item]));
  const selector='p,li,h1,h2,h3,h4,h5,h6,td,th,blockquote';
  for(const [id,range] of ranges){
    const element=range.startContainer.parentElement;
    const block=element?.closest(selector)??element;
    if(!block)continue;
    byBlock.set(block,[...byBlock.get(block)??[],id]);
  }
  const visible=new Set<Element>();
  const pins=new Map<string,HTMLButtonElement>();
  view.classList.add('with-annotation-pins');
  let next=0;
  function place(){
    next=0;
    if(!view||!view.isConnected)return;
    const box=view.getBoundingClientRect();
    const width=view.clientWidth;
    const desired=new Map<string,{x:number;y:number}>();
    const occupied:number[]=[];
    for(const block of visible){
      const ids=byBlock.get(block);
      if(!ids)continue;
      const bounds=block.getBoundingClientRect();
      for(const id of ids){
        const row=ranges.get(id)?.getClientRects()[0];
        if(!row || !row.height || !row.width)continue;
        const y=Math.max(0,Math.round(row.top+row.height/2-box.top+view.scrollTop-12));
        if(occupied.some(top=>Math.abs(top-y)<22))continue;
        const edge=width-(bounds.right-box.left);
        const x=edge>=27 ? Math.round(bounds.right-box.left+2) : Math.round(bounds.left-box.left-26);
        if(x<0||width<30)continue;
        occupied.push(y);
        desired.set(id,{x,y});
      }
    }
    for(const [id,pin] of pins)if(!desired.has(id)){pin.remove();pins.delete(id);}
    for(const [id,{x,y}] of desired){
      const item=records.get(id);
      if(!item)continue;
      let button=pins.get(id);
      if(!button){
        button=document.createElement('button');
        button.type='button';
        button.className='malo-annotation-pin';
        button.setAttribute('data-reader-tool','');
        button.setAttribute('aria-label',label+' · '+item.anchor.quote.slice(0,45));
        button.title=item.note || item.anchor.quote.slice(0,80);
        button.dataset.resolved=String(!!item.resolved);
        drawObjectIcon(button,item.kind==='comment'?'annotation':'highlight');
        button.addEventListener('click',()=>open(id));
        button.addEventListener('mousedown',event=>event.preventDefault());
        view.append(button);
        pins.set(id,button);
      }
      button.style.top=y+'px';
      button.style.left=x+'px';
    }
  }
  const schedule=()=>{if(!next)next=requestAnimationFrame(place);};
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(entry.isIntersecting)visible.add(entry.target);
      else visible.delete(entry.target);
    }
    schedule();
  },{root:view});
  for(const block of byBlock.keys()) observer.observe(block);
  const resize=new ResizeObserver(schedule);
  resize.observe(view);
  resize.observe(article);
  const hit=(event:PointerEvent)=>{
    if(event.button!==0 || event.defaultPrevented || !getSelection()?.isCollapsed ||
       !(event.target instanceof Element) || event.target.closest('button,a,input,textarea,summary,[data-reader-tool]'))return;
    const block=event.target.closest(selector);
    for(const id of block&&byBlock.has(block)?byBlock.get(block)!:ranges.keys()){
      const range=ranges.get(id);
      if(!range || !range.intersectsNode(event.target))continue;
      if(!Array.from(range.getClientRects()).some(rect=>rect.left<=event.clientX && rect.right>=event.clientX &&
          rect.top<=event.clientY && rect.bottom>=event.clientY))continue;
      event.preventDefault();
      open(id);
      break;
    }
  };
  article.addEventListener('pointerup',hit,true);
  return ()=>{
    observer.disconnect();resize.disconnect();cancelAnimationFrame(next);
    article.removeEventListener('pointerup',hit,true);
    pins.forEach(pin=>pin.remove());
    if(rendered.get(view)===record) {
      rendered.delete(view);
      view.classList.remove('with-annotation-pins');
      view.dispatchEvent(new Event('malo-annotation-ranges',{bubbles:true}));
    }
  };
}
