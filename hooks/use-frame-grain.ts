import { useEffect } from 'react';
import { frameGrain } from '@/lib/frame-grain';

export const frameGrainReady = 'malo-frame-grain-ready';

// Non-standard DPI and the development server use the same luminance
// samples as the pre-built PNGs. No pixel work on ordinary launches.
function film(dpr: number) {
  const {n,luminance}=frameGrain(dpr);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const out = ctx.createImageData(n,n);
  for(let i=0;i<luminance.length;i++){
    out.data[4*i] = out.data[4*i+1] = out.data[4*i+2] = luminance[i];
    out.data[4*i+3] = 255;
  }
  ctx.putImageData(out,0,0);
  return canvas;
}

export function useFrameGrain() {
  useEffect(() => {
    let media: MediaQueryList, frame = 0, generation = 0, url = '';
    const root = document.documentElement.style;
    function refresh() {
      media?.removeEventListener('change', refresh);
      media = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      media.addEventListener('change', refresh);
      const request = ++generation;
      cancelAnimationFrame(frame);
      const packaged = getComputedStyle(document.documentElement).getPropertyValue('--grain-file').trim();
      if (packaged) {
        if (url) URL.revokeObjectURL(url);
        url = '';
        root.setProperty('--frame-grain', `url("${new URL(packaged,document.baseURI).href}")`);
        root.removeProperty('--grain-size');
        window.dispatchEvent(new Event(frameGrainReady));
        return;
      }
      frame = requestAnimationFrame(() => {
        const scale = Math.max(1, Math.min(3, devicePixelRatio));
        const canvas = film(scale);
        canvas?.toBlob(blob => {
          if (!blob || request !== generation) return;
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(blob);
          root.setProperty('--frame-grain', `url("${url}")`);
          root.setProperty('--grain-size', canvas.width / scale + 'px');
          window.dispatchEvent(new Event(frameGrainReady));
        });
      });
    }
    refresh();
    return () => {
      generation++;
      media.removeEventListener('change', refresh);
      cancelAnimationFrame(frame);
      if (url) URL.revokeObjectURL(url);
      root.removeProperty('--frame-grain');
      root.removeProperty('--grain-size');
    };
  }, []);
}
