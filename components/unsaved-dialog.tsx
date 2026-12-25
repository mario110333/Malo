import { useLayoutEffect, useRef, useState } from 'react';
import { MaloIcon } from './malo-icon';
import { Button } from './ui/button';
import { DialogFrame } from './dialog-frame';
import { DraftCloseOptions, DraftOrigin } from './draft-close-options';
import type { ReaderDocument } from '@/lib/documents';
import type { UnsubmittedAnnotation } from '@/lib/annotation-workspace';
import type { CloseAction, CloseChoice, CloseActivity, CloseSaveProgress } from '@/lib/document-close';
import { SAVE_RECOVERY_LABELS, SAVE_WAIT_TEXT, type SaveRecoveryRequest } from '@/lib/save-recovery';
import type { SaveWait } from '@/lib/native-files';

export function UnsavedDialog({
  documents, library = documents, native = true, activities = [], notes = [], origin,
  busy, error, onChoose, t, progress, wait, recovery, onRecover, verificationRequired = false,
}: {
  documents: ReaderDocument[];
  library?: ReaderDocument[];
  origin?:(doc:ReaderDocument)=>string;
  activities?: CloseActivity[];
  notes?: UnsubmittedAnnotation[];
  native?:boolean;
  busy: boolean;
  error: string;
  onChoose: (choice: CloseChoice) => void;
  t: (key: string, values?:Record<string,string|number>) => string;
  progress?: CloseSaveProgress | null;
  wait?: SaveWait;
  recovery?: SaveRecoveryRequest | null;
  onRecover?: (request: SaveRecoveryRequest) => void;
  verificationRequired?: boolean;
}) {
  const [plan,setPlan] = useState(()=>new Map(documents.map(doc=>[doc.id,
    (!doc.pendingSave && (native || doc.structured) ? 'save' : 'keep') as CloseAction])));
  const [keepNotes,retain] = useState(true);
  const committed = new Set(progress?.completedIds ?? []);
  const pending = documents.filter(doc=>!committed.has(doc.id));
  const saved = documents.filter(doc=>committed.has(doc.id));
  const single = documents.length===1 && !notes.length && !activities.length;
  const blocked = verificationRequired || activities.some(item=>item.blocking);
  const onlyKeep = pending.length>0 && pending.every(doc=>plan.get(doc.id)==='keep') && keepNotes;
  const custom = pending.some(doc=>plan.get(doc.id)!=='save') || !keepNotes;
  const canDiscard = pending.every(doc=>!doc.structured || !!doc.structured.saved);
  const originById = (id?:string) => library.find(doc=>doc.id===id)?.name;
  const dismiss = () => onChoose('cancel');
  const current = useRef<HTMLLIElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(()=>{
    const node = error ? warning.current : current.current;
    node?.scrollIntoView({block:'nearest'});
  },[progress,error]);
  const submit = () => onChoose({actions:plan,keepNotes});
  const summary = <>{progress && <div className="close-save-progress" aria-live="polite">
    <strong>{t('当前资料')} {progress.index}/{progress.total} · {progress.name}</strong>
    <p>{t('已保存')} {progress.saved}/{progress.total} · {t(wait ? SAVE_WAIT_TEXT[wait.stage] : progress.status === 'stopped'
      ? '已停止，请处理当前资料后重试。'
      : progress.status === 'protecting' ? '正在保留关闭现场…' : '正在保存，请稍候…')}</p>
  </div>}
    {error && <p role="alert" ref={warning} className="task-error">{error}</p>}
    {verificationRequired && <p>{t('请先检查本次保存结果，避免重复写入。')}</p>}
    {recovery && onRecover && <Button variant="outline" disabled={busy}
      onClick={() => onRecover(recovery)}>{t(SAVE_RECOVERY_LABELS[recovery.action])}</Button>}
    {busy && !progress && <output>{t('正在保留关闭现场…')}</output>}
  </>;
  const cancel = <Button variant={single?'ghost':'outline'} data-return disabled={busy && !wait?.cancel}
    onClick={()=>wait?.cancel ? wait.cancel() : dismiss()}>
    {t(wait?.cancel?'取消选择保存位置':single?'回到编辑':'取消')}
  </Button>;
  if (single) {
    const doc = documents[0];
    return <DialogFrame title={t('关闭前要保存修改吗？')} closeLabel="" busy={busy}
      initialFocus="[data-return]" onClose={dismiss} dismissOnBackdrop={false}
      className="malo-close-tab unsaved-dialog" actions={cancel}>
      <DraftOrigin doc={doc} side={origin?.(doc)} t={t}/>
      {summary}
      {!busy && <DraftCloseOptions t={t} native={native} doc={doc} blocked={blocked}
        offerAs={progress?.status==='stopped' && !committed.has(doc.id)} onChoose={onChoose}/>}
    </DialogFrame>;
  }
  const filesOnly = native && !notes.length && !activities.length && !progress && !blocked && !error &&
    pending.length > 1 && pending.every(doc=>!doc.structured && doc.filePath && !doc.pendingSave);
  const title = filesOnly ? t('关闭窗口前，处理 {count} 份未保存的文稿',{count:pending.length}) : t('关闭窗口前核对');
  return <DialogFrame title={title} closeLabel="" busy={busy}
    initialFocus="[data-return]" onClose={dismiss} dismissOnBackdrop={false}
    className={'unsaved-dialog malo-window-close'+(filesOnly?' file-list-only':'')} actions={<>
      {cancel}
      {!!pending.length && !custom && <>
        <Button variant="ghost" className="discard-action" disabled={busy || blocked || !canDiscard}
          onClick={()=>onChoose('discard')}>{t('放弃修改')}</Button>
        <Button variant="outline" disabled={busy || blocked} onClick={()=>onChoose('keep')}>{t('保留草稿')}</Button>
      </>}
      <Button disabled={busy || blocked} onClick={submit}>
        {t(onlyKeep?'保留草稿':custom ? '按所选方式关闭' : progress?.status==='stopped' ? '继续保存并关闭' :
          !documents.length ? '确认关闭' : '全部保存并关闭')}
      </Button>
    </>}>
    {summary}
    {!!activities.length && <section><h3>{t('进行中的任务')}</h3>
      <ul>{activities.map((task,index)=><li key={index}>
        <strong>{task.name}{originById(task.documentId) && originById(task.documentId)!==task.name && ' · '+originById(task.documentId)}</strong>
        <small>{task.state}</small>
      </li>)}</ul>
    </section>}
    {!!pending.length && <section>{!filesOnly && <h3>{t('待处理')} · {pending.length}</h3>}
      <ul className="unsaved-files">{pending.map(doc=>{
        const writing = doc.id===progress?.documentId && progress.status==='saving';
        const permanent = !!doc.structured && !doc.structured.saved;
        return <li key={doc.id} ref={doc.id===progress?.documentId?current:undefined} data-current={doc.id===progress?.documentId}>
          {filesOnly && <MaloIcon name="file" size={16}/>}
          <div><strong>{doc.displayName || doc.name}{filesOnly && <i className="malo-unsaved" aria-label={t('未保存')}/>}</strong>
            <small>{[origin?.(doc),doc.structured?t('资料库')+' / '+t('校订稿'):doc.filePath || t('尚未保存到文件')].filter(Boolean).join(' · ')}</small>
            {permanent && <small>{t('这份校订资料尚无已保存稿，请保留草稿或先保存。')}</small>}
            {plan.get(doc.id)==='discard' && <small className="malo-discard-hint">{t('未保存的修改将丢失。')}</small>}
          </div>
          {writing ? <output>{t('正在写入文件…')}</output> :
            <select disabled={busy || blocked || !!doc.pendingSave} aria-label={t('关闭方式')+' · '+(doc.filePath || doc.name)}
              value={plan.get(doc.id)} onChange={event=>{
                const action=event.currentTarget.value as CloseAction;
                setPlan(previous=>new Map(previous).set(doc.id,action));
              }}>
              {(native || doc.structured) && <option value="save">{t(doc.structured?'保存校订稿':doc.filePath?'保存到原文件':'保存')}</option>}
              {native && !doc.structured && doc.filePath && <option value="saveAs">{t('另存为')}…</option>}
              <option value="keep">{t('保留本机稿')}</option>
              <option value="discard" disabled={permanent}>{t('放弃修改')}</option>
            </select>}
        </li>;
      })}</ul>
      <p>{t(filesOnly?'本机稿可从资料库找回，原文件保持不变。':'校订稿保存到资料库，普通文档保存到文件；也可保留草稿下次继续。')}</p>
    </section>}
    {!!notes.length && <section>
      <h3>{t('未提交的批注与回复')} · {notes.length}</h3>
      <ul>{notes.map(item=><li key={item.annotationId}>
        <strong>{originById(item.documentId)}</strong>
        <small>{(item.reply || item.edit)?.slice(0,90)}</small>
      </li>)}</ul>
      <label><input type="checkbox" checked={keepNotes} disabled={busy || blocked} onChange={event=>retain(event.target.checked)}/>
        {t('仅保留在本机，下次可继续填写。')}</label>
      {!keepNotes && <p className="malo-discard-hint">{t('未提交的文字将丢失。')}</p>}
    </section>}
    {!!saved.length && <section><h3>{t('已保存')} · {saved.length}</h3><ul>{saved.map(doc=>{
      const latest=library.find(item=>item.id===doc.id) ?? doc;
      return <li key={doc.id}><strong>{latest.name}</strong><small>{latest.filePath || t('资料库')}</small></li>;
    })}</ul></section>}
  </DialogFrame>;
}
