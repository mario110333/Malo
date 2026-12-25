import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';

function releaseVersion(value:unknown) {
  const parts=typeof value==='string' && /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value);
  return parts ? parts.slice(1).map(Number) : null;
}

export function LocalAiServiceCheck({provider,endpoint,t,disabled,onChecking}:{
  provider:string;endpoint:string;t:(key:string)=>string;disabled:boolean;onChecking:(value:boolean)=>void;
}) {
  const job=useRef<AbortController|null>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  useEffect(()=>()=>{job.current?.abort();job.current=null;},[]);
  const local=URL.canParse(endpoint) ? new URL(endpoint) : null;
  const canCheck=provider==='ollama' && local && ['localhost','127.0.0.1','[::1]'].includes(local.hostname)
    && ['http:','https:'].includes(local.protocol) && !local.username && !local.password;
  async function check() {
    if(!canCheck || disabled || job.current)return;
    const owner=new AbortController();job.current=owner;setBusy(true);setMessage('');onChecking(true);
    const options:RequestInit={signal:AbortSignal.any([owner.signal,AbortSignal.timeout(8000)]),credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'};
    try {
      const installed=await fetch(new URL('/api/version',local),options);
      if(!installed.ok)throw Error();
      const current=releaseVersion((await installed.json()).version);
      if(!current)throw Error();
      const release=await fetch('https://api.github.com/repos/ollama/ollama/releases/latest',options);
      if(!release.ok)throw Error();
      const latest=releaseVersion((await release.json()).tag_name);
      if(!latest)throw Error();
      const difference=latest.map((part,i)=>part-current[i]).find(value=>value!==0)??0;
      if(!owner.signal.aborted)setMessage(t(difference>0?'可用新版本':'已核对版本')+' · '+current.join('.')+(difference>0?' → '+latest.join('.'):''));
    } catch {if(!owner.signal.aborted)setMessage(t('未能核对版本，请检查连接或查看官方版本记录。'));}
    finally {if(job.current===owner){job.current=null;setBusy(false);onChecking(false);}}
  }
  if(!['ollama','lmstudio'].includes(provider))return null;
  return <div className="local-ai-check">
    {canCheck && <Button variant="outline" size="sm" disabled={busy || disabled} onClick={()=>void check()}>{t(busy?'正在检查…':'检查服务更新')}</Button>}
    <a className="ai-key-link" href={provider==='ollama'?'https://github.com/ollama/ollama/releases':'https://lmstudio.ai/changelog'} target="_blank" rel="noopener noreferrer">{t('官方版本记录')}</a>
    {message && <output>{message}</output>}
  </div>;
}
