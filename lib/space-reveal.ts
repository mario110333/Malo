// Main window boundary only. The scene behind the mask owns its own motion.
export type RevealPoint = {x:number;y:number};
export function spaceOrigin() {
  const rect=document.querySelector<HTMLElement>('.malo-library .ms-launch')?.getBoundingClientRect();
  return rect?.width ? {x:rect.left+rect.width/2,y:rect.top+rect.height/2}:undefined;
}
const active=new WeakMap<HTMLElement,Animation>();
function circle(frame:HTMLElement,origin:RevealPoint) {
  const rect=frame.getBoundingClientRect();
  const x=origin.x-rect.x, y=origin.y-rect.y;
  const radius=Math.hypot(Math.max(Math.abs(x),Math.abs(rect.width-x)),Math.max(Math.abs(y),Math.abs(rect.height-y)));
  const path=(r:number)=>'circle('+r+'px at '+x+'px '+y+'px)';
  return [{clipPath:path(0)},{clipPath:path(radius)}];
}
export function revealSpace(frame:HTMLElement,origin?:RevealPoint,closing=false) {
  const previous=active.get(frame);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  if(!origin || reduced.matches || !frame.animate) {
    previous?.cancel();
    return Promise.resolve();
  }
  let animation:Animation;
  if(closing && previous && previous.playState==='running') {
    animation=previous;
    animation.reverse();
  } else {
    previous?.cancel();
    animation=frame.animate(circle(frame,origin),{
      duration:160,easing:'cubic-bezier(.2,.72,.2,1)',direction:closing?'reverse':'normal',fill:'both',
    });
    animation.id='malo-space-reveal';
    active.set(frame,animation);
  }
  const stop=()=>animation.cancel();
  reduced.addEventListener('change',stop,{once:true});
  window.addEventListener('resize',stop,{once:true});
  return animation.finished.catch(()=>{}).then(()=>{
    reduced.removeEventListener('change',stop);
    window.removeEventListener('resize',stop);
    if(active.get(frame)!==animation)return;
    active.delete(frame);
    if(animation.playbackRate>0 && animation.effect?.getTiming().direction==='normal')animation.cancel();
  });
}

export function clearSpaceMask(frame:HTMLElement) {
  active.get(frame)?.cancel();
  active.delete(frame);
  frame.getAnimations().find(a=>a.id==='malo-space-reveal')?.cancel();
}
