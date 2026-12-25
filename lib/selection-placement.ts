/** All measurements are in viewport coordinates. Nothing here writes a reading position. */
export function selectedArea(range:Range, backward=false) {
  const node=range.commonAncestorContainer;
  const parent=node instanceof Element ? node : node.parentElement;
  const view=parent?.closest<HTMLElement>('.reader-scroll,.html-reader,.compare-scroll');
  if(!view?.isConnected || !parent?.closest('.markdown-body,.html-reader-body'))return;
  const bounds=view.getBoundingClientRect();
  const top=Math.max(0,bounds.top), bottom=Math.min(innerHeight,bounds.bottom);
  const left=Math.max(0,bounds.left), right=Math.min(innerWidth,bounds.right);
  const lines=range.getClientRects();
  const edge=(step:1|-1)=>{
    for(let i=step===1?0:lines.length-1;i>=0&&i<lines.length;i+=step){
      const line=lines[i];
      if(line.width&&line.height&&line.bottom>top&&line.top<bottom&&line.right>left&&line.left<right)return line;
    }
  };
  const first=edge(1),last=edge(-1);
  if(!first||!last)return;
  // Follow the moving end horizontally, but leave the whole visible selection clear.
  return {top,bottom,left,right,line:backward?first:last,first,last,backward,view,paired:!!view.closest('.compare-pane')};
}

export function placeAtSelection(element:HTMLElement, area:NonNullable<ReturnType<typeof selectedArea>>, form=false) {
  const {top,bottom,left,right,line,first,last,backward,paired}=area;
  const available=Math.max(0,right-left-16);
  if(!form){
    element.toggleAttribute('data-compact',available<350);
    element.toggleAttribute('data-tight',available<182);
  }
  element.style.maxWidth=(form ? Math.min(innerWidth-16,Math.max(available,270)) : available)+'px';
  const width=element.offsetWidth, height=element.offsetHeight;
  const below=Math.min(last.bottom,bottom)+9, above=Math.max(first.top,top)-height-9;
  const preferBelow=last.top>=first.bottom ? !backward : paired&&!form;
  // In a very short pane, let the temporary explanation extend over the
  // pane's own chrome before obscuring the selected text or hiding Copy.
  const extend=above<top && below+height>bottom && element.classList.contains('selection-fallback');
  const roomAbove=above>=(extend?8:top);
  const down=below+height<=(extend?innerHeight-8:bottom) && (preferBelow || !roomAbove);
  if(!form && !roomAbove && !down && height>bottom-top) return false;
  const midpoint=(Math.max(left,line.left)+Math.min(right,line.right))/2;
  const x=Math.max(8,Math.min(innerWidth-8-width,Math.max(left+8,Math.min(midpoint-width/2,right-width-8))));
  const y=down ? below : roomAbove ? above :
    (top+bottom)/2<line.top ? Math.max(8,top) : Math.min(innerHeight-height-8,bottom-height);
  element.style.left=Math.round(x)+'px';
  element.style.top=Math.round(Math.max(4,Math.min(innerHeight-height-4,y)))+'px';
  element.dataset.side=down?'bottom':'top';
  element.dataset.anchorTop=String(first.top);
  element.dataset.anchorBottom=String(last.bottom);
  return true;
}
