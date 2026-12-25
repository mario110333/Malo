/* eslint-disable next/no-img-element -- use the current document's local resource root. */
import { useEffect, useState } from 'react';
import { imageSource, restrictedMarkdownImage } from '@/lib/markdown';
import { safeImageAddress } from '@/lib/visual-editor-address';

export function InsertImagePreview({address,alt,assetRoot,t}:{
  address:string; alt:string; assetRoot?:string; t:(label:string)=>string;
}) {
  const ref=address.trim();
  const blocked = restrictedMarkdownImage(ref);
  const src = !blocked && safeImageAddress(ref) ? imageSource(ref,assetRoot) : '';
  const [preview,setPreview]=useState(''),[failed,setFailed]=useState('');
  useEffect(()=>{
    if (!src) return;
    const timer = setTimeout(()=>{setFailed('');setPreview(src);},180);
    return ()=>clearTimeout(timer);
  },[src]);
  return <div className="insert-image-preview">
    {blocked ? <output>{t('外链图片未读取')}</output> : !src || failed === src ?
      <output>{t('图片未能加载')}</output> : preview===src &&
        <img key={src} alt={alt} src={src} onError={()=>setFailed(src)}/>}
  </div>;
}
