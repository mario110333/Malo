import { crc32, deflateSync } from 'node:zlib';
import type { Plugin } from 'vite';
import { frameGrain } from '../lib/frame-grain';

// Single-channel 8-bit PNG. No encoder dependency or browser-side compression.
function block(name:string, bytes:Buffer) {
  const data=Buffer.alloc(12+bytes.length);
  data.writeUInt32BE(bytes.length);
  data.write(name,4,'ascii');
  bytes.copy(data,8);
  data.writeUInt32BE(crc32(data.subarray(4,-4)),data.length-4);
  return data;
}

function grayPng(n:number,pixels:Uint8ClampedArray) {
  const head=Buffer.alloc(13);
  head.writeUInt32BE(n);
  head.writeUInt32BE(n,4);
  head[8]=8;
  const rows=Buffer.alloc(n*(n+1));
  for(let i=0;i<n;i++) rows.set(pixels.subarray(i*n,i*n+n), i*(n+1)+1);
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),block('IHDR',head),
    block('IDAT',deflateSync(rows,{level:1})),block('IEND',Buffer.alloc(0)),
  ]);
}

// Paint the same material before React starts. The browser selects one asset
// at the current resolution. Other scales retain the existing runtime path.
export function packagedFrameGrain():Plugin {
  const scales=[1,1.25,1.5,1.75,2];
  const file=(scale:number)=>'branding/frame-'+Math.round(scale*100)+'.png';
  return {
    name:'malo-frame-grain',
    apply:'build',
    buildStart(){
      for(const scale of scales) {
        const {n,luminance}=frameGrain(scale);
        this.emitFile({type:'asset',fileName:file(scale),source:grayPng(n,luminance)});
      }
    },
    transformIndexHtml(){
      const css=scales.map(scale=>`@media (resolution:${scale}dppx){:root{--grain-file:${file(scale)};--frame-grain:url("./${file(scale)}");--grain-size:${Math.round(389*scale)/scale}px}}`).join('');
      return [{tag:'style',children:css,injectTo:'head'}];
    },
  };
}
