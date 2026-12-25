import { useLayoutEffect, useRef } from 'react';

/** The marker is a sibling of the reading surface. It never participates in
 * selection, layout, Markdown conversion, reader measurements or export. */
export function AnswerReferenceMarker({number,quote}:{number:number;quote:string}){
  const marker=useRef<HTMLSpanElement>(null);
  useLayoutEffect(()=>{
    const node=marker.current;
    const stage=node?.closest('.reader-shell')?.querySelector<HTMLElement>('.reading-stage');
    if(!node||!stage)return;
    let frame=0;
    const back=node.closest('.reader-shell')?.querySelector<HTMLElement>('.ai-citation-return');
    const reset=()=>{if(back) {back.style.removeProperty('inset');back.removeAttribute('data-nearby');}};
    const place=()=>{
      frame=0;
      node.hidden=true;
      reset();
      const selection=getSelection();
      const ranges=window.CSS?.highlights?.get('malo-arrival');
      const candidate=ranges?.values().next().value;
      const range=candidate instanceof Range?candidate:selection?.rangeCount?selection.getRangeAt(0):null;
      if(!range||!stage.contains(range.startContainer)||range.toString()!==quote)return;
      const rects=range.getClientRects(),last=rects[rects.length-1];
      const parent=range.endContainer.parentElement?.closest('.reader-scroll')??stage;
      const bounds=parent.getBoundingClientRect();
      const paragraph=range.startContainer.parentElement?.closest('p,[data-citation-arrival]');
      const heading=paragraph?.previousElementSibling;
      if(back && heading?.matches('h1,h2,h3,h4,h5,h6') && !heading.hasAttribute('data-chapter-hidden')) {
        const title=heading.getBoundingClientRect();
        const label=document.createRange();
        label.selectNodeContents(heading);
        const ink=Math.max(...Array.from(label.getClientRects(),rect=>rect.right));
        const x=title.right-back.offsetWidth, y=title.top+(title.height-back.offsetHeight)/2;
        if(x>ink+10 && y>=bounds.top && y+back.offsetHeight<bounds.bottom) {
          back.style.inset=y+'px auto auto '+x+'px';
          back.dataset.nearby='';
        }
      }
      if(!last||last.top<bounds.top||last.bottom>bounds.bottom||last.right+23>bounds.right)return;
      // Avoid covering a character following a mid-sentence reference.
      const text=range.endContainer.textContent;
      if(text&&range.endOffset<text.length&&text.slice(range.endOffset).trim())return;
      node.style.left=(last.right+4)+'px';
      node.style.top=(last.top-2)+'px';
      node.hidden=false;
    };
    const update=()=>{if(!frame)frame=requestAnimationFrame(place)};
    const observer=new ResizeObserver(update);
    observer.observe(stage);
    const changed=new MutationObserver(update);
    changed.observe(stage,{childList:true,subtree:true,attributes:true,attributeFilter:['data-citation-arrival']});
    stage.addEventListener('scroll',update,true);
    document.addEventListener('selectionchange',update);
    update();
    return ()=>{
      observer.disconnect();changed.disconnect();
      stage.removeEventListener('scroll',update,true);
      document.removeEventListener('selectionchange',update);
      cancelAnimationFrame(frame);reset();
    };
  },[number,quote]);
  return <span ref={marker} className="malo-citation-number" aria-hidden="true" hidden>[{number}]</span>
}
