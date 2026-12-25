import type { ReaderDocument } from '@/lib/documents';
import { parseRecognitionPages } from '@/lib/document-intake';
import { documentIntakeMessage } from './document-recognition-notice';
import { RecognitionRequestFields, type RecognitionRequestFieldsProps } from './recognition-request-fields';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';

export function RecognitionTaskDialog({
 doc, pages, onPages, onMode, onCheck, onStart, onClose, error, ...fields
}: RecognitionRequestFieldsProps & {
 doc:ReaderDocument; pages:string; onPages:(input:string)=>void; onMode:(mode:'new'|'resume')=>void;
 onCheck:()=>void; onStart:()=>void; onClose:()=>void; error:string;
}) {
  const {t,mode,disabled,options}=fields;
  const {spec,task}=doc.recognition!;
  const resume=mode==='resume' && !!task;
  const scope=resume ? task.spec.selectedPages.map(page=>page+1).join(',') : pages;
  let count=0, problem='';
  try { count=parseRecognitionPages(scope,spec.pageCount).length; }
  catch (reason) {problem=t(documentIntakeMessage(reason instanceof Error?reason.message:''));}
  const box=options.region;
  return <DialogFrame className="library-task-dialog malo-recognition" title={t('识别原件')}
    closeLabel={t('取消')} onClose={onClose} initialFocus={box || resume?'[data-back]':'#recognition-page-range'}
    actions={<>
      <Button data-back variant="ghost" onClick={onClose}>{t('取消')}</Button>
      <Button variant="outline" onClick={onCheck}>{t('检查本地组件')}</Button>
      <Button disabled={disabled || !count || !!doc.locked || resume && task.state==='completed'} onClick={onStart}>
        <MaloIcon name="recognize"/>{t(resume?'继续识别':task?'开始新识别':'开始识别')}
      </Button>
    </>}>
    <p className="malo-recognition-object">{doc.displayName || doc.name} · {spec.pageCount} {t('页')}</p>
    {task && (!box || resume) && <label>{t('任务方式')}
      <select aria-label={t('任务方式')} value={mode} onChange={event=>onMode(event.target.value as 'new'|'resume')}>
        <option value="resume">{t('继续原范围')}</option><option value="new">{t('新范围识别')}</option>
      </select>
    </label>}
    <label><strong>{t('识别页码')}</strong>
      <input id="recognition-page-range" aria-label={t('识别页码')} value={scope} maxLength={600} spellCheck={false}
        disabled={!!box || resume} onChange={event=>onPages(event.target.value)}/>
    </label>
    <output className="malo-recognition-range" aria-live="polite">{problem ||
      <>{t(box?'选定区域':'整页')} · {t('本次识别')} {count} {t('页')}
        {box && <span> · {t('左')} {Math.round(box.x)} · {t('宽')} {Math.round(box.width)} · {t('高')} {Math.round(box.height)}</span>}</>}
    </output>
    {!resume && !box && <p className="setting-help">{t('可输入 1,3-5，单次最多 128 页。')}</p>}
    <RecognitionRequestFields {...fields}/>
    {resume && <p className="setting-help">{t('继续任务沿用原页范围，只处理未完成与失败页。重开软件不会自动识别。')}</p>}
    {task && !resume && <p className="setting-help">{t('生成独立候选版本，旧结果与人工稿保留。相同页码也可重新识别；每份资料最多保留8个识别版本。')}</p>}
    <p className="setting-help">{t(box ? '本次只识别选定页的局部区域，使用离线OCR，不表示整页已识别。' :
      '英语与简体中文离线识别；PDF 优先读取可靠文字层。复杂表格、公式和多栏读序仍需人工整理。')}</p>
    <p className="setting-help">{t('识别结果逐页保存为候选，生成校订稿后仍需校对；已有人工稿不会被替换。')}</p>
    {doc.locked && <output>{t('文档已锁定')}</output>}
    {error && <p role="alert">{error}</p>}
  </DialogFrame>;
}
