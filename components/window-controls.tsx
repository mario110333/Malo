import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MaloIcon } from './malo-icon';
import type { FileBridge } from '@/lib/native-files';
import { frameGrainReady } from '@/hooks/use-frame-grain';
import { captionSurface } from '@/lib/caption-surface';
import { isNativeEntranceCovered } from '@/lib/startup-feedback';

// WM_NCHITTEST codes, ordered by row with the middle cell left empty.
const edges = [[13,'nw'],[12,'n'],[14,'ne'],[10,'w'],[11,'e'],[16,'sw'],[15,'s'],[17,'se']] as const;

export function WindowControls({ bridge, theme, t }: { bridge: FileBridge; theme: string; t: (text:string)=>string }) {
  const maximize = useRef<HTMLButtonElement>(null);
  const grips = useRef<HTMLDivElement>(null);
  const [restorable, setRestorable] = useState(false);
  useEffect(() => {
    const button = maximize.current;
    const header = button?.closest('header');
    const handles = grips.current;
    if (!button || !header || !handles) return;
    let frame = 0, paintTimer = 0, revision = 0;
    let sizing = false, border = 0, edge = 0;
    const syncEdge = () => {
      const next = border / window.devicePixelRatio;
      if (next === edge) return;
      edge = next;
      header.style.setProperty('--resize-edge', edge + 'px');
      handles.style.setProperty('--resize-edge', edge + 'px');
      handles.toggleAttribute('data-resizable', edge > 0);
    };
    const report = () => {
      frame = 0;
      // The native panel owns all hit testing during the entrance. Releasing
      // root.inert below schedules a fresh measurement before interaction.
      if (sizing || isNativeEntranceCovered()) return;
      const rect = button.getBoundingClientRect(), style = getComputedStyle(button);
      const visible = rect.width > 0 && !document.getElementById('startup-shell') && !document.querySelector('dialog:modal');
      const color = (key:string) => style.getPropertyValue(key).trim();
      const region = {
        visible, x:rect.x, y:rect.y, width:rect.width, height:rect.height, scale:window.devicePixelRatio,
        background:theme === 'dark' ? '#26292b' : '#e8f2f0', foreground:color('--foreground'), hover:color('--secondary'),
        pressed:color('--pressed'), focus:button.matches(':focus-visible'), focusColor:color('--focus'),
      };
      bridge.postMessage('caption-region:' + JSON.stringify(region));
      // Hit testing is immediate. Send one small patch only after sizing settles.
      const version = ++revision;
      clearTimeout(paintTimer);
      if (visible && !header.hasAttribute('data-fullscreen')) paintTimer = window.setTimeout(()=>{
        void captionSurface(rect, region.scale, style, theme === 'dark').then(surface=>{
          if (surface && version === revision && !frame)
            bridge.postMessage('caption-region:' + JSON.stringify({...region,surface}));
        }).catch(()=>{}); // DPI change can revoke the old tile during decode.
      }, 85);
    };
    const schedule = () => { if (!sizing && !frame) frame = requestAnimationFrame(report); };
    const resize = () => {syncEdge();schedule();};
    const resized = new ResizeObserver(schedule); resized.observe(header); resized.observe(button);
    const modal = new MutationObserver(schedule); modal.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
    // The native maximize cutout must never punch through the startup surface.
    // Its removal and the root inert release happen in the same turn.
    const root = document.getElementById('root');
    if (root) modal.observe(root,{attributes:true,attributeFilter:['inert']});
    const receive = ({data}:MessageEvent) => {
      if (data?.type !== 'window-state') return;
      const restored = !data.maximized && !data.fullscreen;
      setRestorable(!restored);
      header.toggleAttribute('data-fullscreen', !!data.fullscreen);
      border = restored && data.resizeBorder > 0 && data.resizeBorder <= 16 ? data.resizeBorder : 0;
      sizing = !!data.sizing;
      if (sizing) {revision++;clearTimeout(paintTimer);}
      resize();
    };
    bridge.addEventListener('message',receive);
    window.addEventListener('resize',resize); window.addEventListener(frameGrainReady,schedule);
    button.addEventListener('focus',schedule); button.addEventListener('blur',schedule);
    bridge.postMessage('window-state');schedule();
    return () => {
      revision++;clearTimeout(paintTimer);cancelAnimationFrame(frame);resized.disconnect();modal.disconnect();
      window.removeEventListener('resize',resize);window.removeEventListener(frameGrainReady,schedule);
      button.removeEventListener('focus',schedule);button.removeEventListener('blur',schedule);
      bridge.removeEventListener('message',receive);header.removeAttribute('data-fullscreen');
      handles.removeAttribute('data-resizable'); header.style.removeProperty('--resize-edge');
      bridge.postMessage('caption-region:'+JSON.stringify({visible:false}));
    };
  },[bridge,theme]);
  return <><div className="window-controls">
    <button aria-label={t('最小化')} title={t('最小化')} onClick={()=>bridge.postMessage('minimize-window')}><MaloIcon name="minimize" /></button>
    <button ref={maximize} aria-label={t(restorable ? '还原窗口' : '最大化窗口')} title={t(restorable ? '还原窗口' : '最大化窗口')} onClick={()=>bridge.postMessage('maximize-window')}><MaloIcon name={restorable ? 'restore' : 'maximize'} /></button>
    <button aria-label={t('关闭窗口')} title={t('关闭窗口')} onClick={()=>bridge.postMessage('close-window')}><MaloIcon name="closeWindow" /></button>
  </div>
    {createPortal(<div ref={grips} className="malo-resize-grips" aria-hidden="true">
      {edges.map(([hit,cursor])=><span key={hit} style={{cursor:cursor+'-resize'}}
        onPointerDown={event=>{
          if (!event.isTrusted || !event.isPrimary || event.button !== 0 || document.querySelector('#startup-shell,dialog:modal,:popover-open,.ms-overlay[open]')) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          bridge.postMessage('resize-window:'+hit);
        }}/>)}
    </div>,document.body)}
  </>;
}
