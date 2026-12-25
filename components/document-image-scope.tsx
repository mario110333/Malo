import { useContext, useEffect, useRef, useState } from 'react';
import { documentFigureMode, imageServiceIdentity, type DocumentFigure, type DocumentImageCapture, type DocumentImageChoices } from '@/lib/ai-document-images';
import { imageInputCapability } from '@/lib/ai-provider-wire';
import { recognizeImageText } from '@/lib/recognize-image-text';
import { AI_SELECTION_LIMIT, type AiServiceConfig } from '@/lib/ai-service';
import type { AiToolId } from '@/lib/ai-tools';
import { TaskSettingsNavigation } from './task-settings-context';
import { ImageOcrAvailability } from './image-ocr-availability';
import { Button } from './ui/button';
import './document-image-scope.css';

type Props = {
  capture:DocumentImageCapture; action:AiToolId; prompt?:string; config:AiServiceConfig|null;
  choices:DocumentImageChoices; onChange:(value:DocumentImageChoices)=>void;
  disabled?:boolean; needsChoice?:boolean; t:(key:string)=>string;
};
type Choice = DocumentImageChoices[string];

function FigureRow({figure, capture, action, config, choice, change, prompt, disabled, t}: Omit<Props,'choices'|'onChange'> & {
  figure:DocumentFigure; choice?:Choice; change:(value?:Choice)=>void;
}) {
  const available=figure.kind==='embedded'||figure.kind==='local';
  const capability=config?imageInputCapability(config):'unknown';
  const mode=documentFigureMode(figure,action,config,choice??{mode:'omit'},prompt);
  const canOcr=useContext(ImageOcrAvailability);
  const openSettings=useContext(TaskSettingsNavigation);
  const [review,setReview]=useState<string|null>(null),[notice,setNotice]=useState('');
  const [working,setWorking]=useState(false),[preview,setPreview]=useState('');
  const job=useRef<AbortController|null>(null);
  useEffect(()=>()=>{job.current?.abort();job.current=null;},[capture]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
  async function read(ocr:boolean) {
    if(job.current || disabled || !available)return;
    const controller=new AbortController();job.current=controller;setWorking(true);setNotice('');
    try {
      const blob=await capture.pixels(figure.id,controller.signal);
      controller.signal.throwIfAborted();
      if(!ocr){setPreview(URL.createObjectURL(blob));return;}
      const text=await recognizeImageText(blob,controller.signal);
      controller.signal.throwIfAborted();
      setReview(text);
      if(!text.trim())setNotice(t('本次没有识别到文字，可调整参数或范围后重试。'));
    } catch {
      if(!controller.signal.aborted)setNotice(t(ocr?'离线识别未完成，请检查本地组件。':'图片未就绪，请排除此图或重试。'));
    } finally {if(job.current===controller){job.current=null;setWorking(false);}}
  }
  const disposition=t(mode==='image'?'随文发送图片':mode==='ocr'?'仅含核对文字':figure.kind==='external'?'外链图片未读取':choice?.caption?'仅发送说明':'不发送图片');
  const label=[t('原文行')+' '+figure.line,figure.label||figure.id].join(' · ');
  const changed=choice?.mode==='image'&&mode!=='image';
  const selection=changed?'changed':choice?.mode??'omit';
  const reviewedText = review?.trim() ?? '';
  return <li><details>
    <summary><span>{label}</span><span>{disposition}</span></summary>
    <div className="document-image-controls">
      <select aria-label={t('图片发送方式')+' · '+label} value={selection} disabled={disabled||working}
        onChange={event=>{
          const value=event.target.value;
          change(value==='image'&&config?{mode:'image',service:imageServiceIdentity(config),caption:choice?.caption}:{mode:'omit',caption:choice?.caption});
          setReview(null);setNotice('');
        }}>
        {changed&&<option value="changed" disabled>{t('需重新选择')}</option>}
        <option value="omit">{t('不发送图片')}</option>
        {config&&available&&capability!=='text-only'&&<option value="image">{t(capability==='unknown'?'尝试发送图片':'随文发送图片')}</option>}
        {choice?.mode==='ocr'&&<option value="ocr">{t('仅含核对文字')}</option>}
      </select>
      {figure.label&&<label><input type="checkbox" checked={!!choice?.caption} disabled={disabled||working}
        onChange={event=>change({...choice,mode:choice?.mode??'omit',caption:event.target.checked})}/>{t('发送说明')}</label>}
      {changed&&<output>{t('服务或模型已变，请重新选择图片发送方式。')}</output>}
      {available&&<Button variant="ghost" size="sm" disabled={working||disabled} onClick={()=>preview?setPreview(''):void read(false)}>{t(preview?'收起原图':'查看原图')}</Button>}
      {available&&<Button variant="ghost" size="sm" disabled={working||disabled}
        onClick={()=>choice?.mode==='ocr'?setReview(choice.text??''):canOcr?void read(true):openSettings('文档增强')}>{t(choice?.mode==='ocr'?'核对识别文字':'使用离线 OCR')}</Button>}
      {working&&<Button variant="ghost" size="sm" onClick={()=>job.current?.abort()}>{t('停止')}</Button>}
    </div>
    {preview&&<img className="document-image-preview" src={preview} alt={label}/>}
    {review!==null&&<div className="document-image-review">
      <label>{t('核对识别文字')}<textarea value={review} disabled={disabled} onChange={event=>{setReview(event.target.value);if(choice?.mode==='ocr')change({mode:'omit',caption:choice.caption});}}/></label>
      <Button variant="outline" size="sm" disabled={disabled||!reviewedText||reviewedText.length>AI_SELECTION_LIMIT}
        onClick={()=>{change({mode:'ocr',text:reviewedText,caption:choice?.caption});setReview(null);setNotice('');}}>{t('使用核对文字')}</Button>
      {reviewedText.length>AI_SELECTION_LIMIT&&<output>{t('识别文字超过选区长度上限，请保留本次要发送的部分。')}</output>}
    </div>}
    {notice&&<output>{notice}</output>}
  </details></li>;
}

export function DocumentImageScope({capture,action,prompt,config,choices,onChange,disabled,needsChoice,t}:Props) {
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(needsChoice && details.current)details.current.open=true;},[needsChoice]);
  const count=capture.images.filter(figure=>documentFigureMode(figure,action,config,choices[figure.id]??{mode:'omit'},prompt)==='image').length;
  const capability=config?imageInputCapability(config):'unknown';
  if(!capture.images.length)return null;
  return <details className="document-image-scope" ref={details}><summary>
    <strong>{t('文中图片')}</strong><span>{count>8?t('拟附图片')+' '+count+' · '+t('单次最多 8 张'):count?t('本次附图')+' '+count+' / '+capture.images.length:t('本次仅发送文字')}</span>
  </summary>
    {config&&capability!=='supported'&&<p>{t(capability==='text-only'?'当前模型无法读取图片':'尚未确认此型号在当前服务能否读取图片。')}</p>}
    <ul>{capture.images.map(figure=><FigureRow key={figure.id} figure={figure} capture={capture} action={action} prompt={prompt} config={config} choice={choices[figure.id]} disabled={disabled} t={t}
      change={value=>{const next={...choices};if(value)next[figure.id]=value;else delete next[figure.id];onChange(next);}}/>)}</ul>
  </details>;
}
