import {useEffect} from 'react';
import {loadVisualEditor,loadMarkdownEditor} from '@/components/prepared-editors';
export function useEditorWarmup(value:string|null){
 useEffect(()=>{
  if(value===null)return;
  let cancelled=false;
  const warm=()=>{
   void loadMarkdownEditor().catch(()=>{});
   void loadVisualEditor().then(module=>{if(!cancelled)module.prepareVisualDocument(value);}).catch(()=>{});
  };
  if('requestIdleCallback' in window){
   const id=window.requestIdleCallback(warm,{timeout:1500});
   return ()=>{cancelled=true;window.cancelIdleCallback(id);};
  }
  const timer=setTimeout(warm,300);
  return ()=>{cancelled=true;clearTimeout(timer);};
 },[value]);
}

