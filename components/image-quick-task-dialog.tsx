import { useRef, useState, useSyncExternalStore } from 'react';
import type { ImageQuickTaskController, ImageQuickTaskHandoff } from '@/lib/image-quick-task';
import type { OriginalRecognitionOptions } from '@/lib/original-recognition-backend';
import { DialogFrame } from './dialog-frame';
import { OriginalPageView } from './original-page-view';
import { RecognitionRequestFields } from './recognition-request-fields';
import { documentIntakeMessage } from './document-recognition-notice';
import { Button } from './ui/button';
import './image-quick-task.css';

export const IMAGE_QUICK_TASK_ACCEPT = '.png,.jpg,.jpeg,.webp';
const messages: Record<string, string> = {
  'image-short-source-unsupported': '请选择PNG、JPEG或WebP图片。',
  'image-short-continue-failed': '未能保存到资料库，原图和识别结果仍在此处，可重试。',
  'image-short-saved-release-pending': '已保存到资料库，临时资源尚未释放，请重试关闭。',
  'image-short-release-failed': '资源尚未释放，请重试关闭；释放前不会启动下一任务。',
};

/** The caller owns this controller until close/continue resolves. Do not
 * unmount a running task to simulate cancellation or a durable acknowledgement.
 */
export function ImageQuickTaskDialog({ controller, onContinue, onClose, t, suspended = false, canRecognize, onCheckComponents }: {
  controller: ImageQuickTaskController;
  onContinue: (handoff: ImageQuickTaskHandoff) => Promise<void>;
  onClose: () => void;
  t: (key: string) => string;
  suspended?: boolean;
  canRecognize: boolean;
  onCheckComponents: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [options, setOptions] = useState<OriginalRecognitionOptions>({});
  const [region, setRegion] = useState(false), [notice, setNotice] = useState(''), [readingClipboard, setReadingClipboard] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null), closing = useRef(false);
  const busy = ['opening', 'running', 'stopping', 'continuing', 'closing'].includes(state.phase) || readingClipboard;
  const unavailable = busy || state.blocked || state.continued;
  const changed = !!state.result && JSON.stringify(options) !== JSON.stringify(state.resultOptions);
  const choose = async (file: File) => {
    setNotice('');
    try { await controller.open(file); setOptions({}); setRegion(false); }
    catch { /* The controller retains the last completed result and diagnosis. */ }
  };
  const close = async () => {
    if (closing.current) return;
    closing.current = true; setNotice('');
    try { await controller.close(); onClose(); }
    catch { closing.current = false; }
  };
  const readClipboard = async () => {
    if (unavailable) return;
    setReadingClipboard(true); setNotice('');
    try {
      const items = await navigator.clipboard.read();
      if (closing.current) return;
      const images = items.flatMap(item => {
        const type = ['image/png', 'image/jpeg', 'image/webp'].find(type => item.types.includes(type));
        return type ? [{ item, type }] : [];
      });
      if (images.length !== 1) { setNotice(t('剪贴板中需要一张PNG、JPEG或WebP图片。')); return; }
      const { item, type } = images[0], blob = await item.getType(type);
      if (closing.current) return;
      await choose(new File([blob], `clipboard.${type === 'image/jpeg' ? 'jpg' : type.slice(6)}`, { type }));
    } catch { if (!closing.current) setNotice(t('无法读取剪贴板图片，请选择图片文件。')); }
    finally { if (!closing.current) setReadingClipboard(false); }
  };
  const copy = async () => {
    if (!state.result?.rawText || unavailable) return;
    try { await navigator.clipboard.writeText(state.result.rawText); setNotice(t('已复制')); }
    catch { setNotice(t('复制未完成，可在结果框内选择文字复制。')); }
  };
  const proceed = async () => {
    setNotice('');
    try { await controller.continueToLibrary(onContinue); onClose(); }
    catch { /* Keep this same task and its original/result available for retry. */ }
  };
  if (suspended) return null; // Keep task options while the shared settings dialog owns focus.
  return <DialogFrame title={t('识别图片')} className="image-quick-task-dialog" closeLabel={t('关闭')}
    initialFocus="[data-image-choose]" busy={state.phase === 'continuing' || state.phase === 'closing'} onClose={() => void close()}
    actions={<>
      <Button variant="ghost" disabled={state.phase === 'continuing' || state.phase === 'closing'} onClick={() => void close()}>{t('关闭')}</Button>
      {['running', 'stopping'].includes(state.phase) ? <Button variant="outline" disabled={state.phase === 'stopping'} onClick={() => void controller.cancel().catch(() => {})}>{t('取消识别')}</Button> :
        <Button variant="outline" disabled={unavailable || !canRecognize || !state.source || (region && !options.region)} onClick={() => { setNotice(''); void controller.run(options).catch(() => {}); }}>{t('开始识别')}</Button>}
      <Button variant="outline" disabled={unavailable || !state.result?.rawText || typeof navigator.clipboard?.writeText !== 'function'} onClick={() => void copy()}>{t('复制结果')}</Button>
      <Button disabled={unavailable || !state.result || changed} onClick={() => void proceed()}>{t('继续整理')}</Button>
    </>}
  >
    <p className="image-quick-help">{t('识别后可直接复制；仅“继续整理”会将原图和结果保存到资料库。')}</p>
    <div className="image-quick-inputs">
      <input ref={fileInput} type="file" accept={IMAGE_QUICK_TASK_ACCEPT} hidden aria-label={t('选择图片')} onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
        if (file && !unavailable) void choose(file);
      }} />
      <Button data-image-choose variant="outline" disabled={unavailable} onClick={() => fileInput.current?.click()}>{t(state.source ? '更换图片' : '选择图片')}</Button>
      <Button variant="outline" disabled={unavailable} onClick={onCheckComponents}>{t('检查本地组件')}</Button>
      {typeof navigator.clipboard?.read === 'function' && <Button variant="outline" disabled={unavailable} onClick={() => void readClipboard()}>{t('读取剪贴板图片')}</Button>}
      {state.name && <span className="image-quick-name" title={state.name}>{state.name}</span>}
    </div>
    {!canRecognize && state.source && <p className="image-quick-help">{t('离线 OCR 尚未就绪')}</p>}
    {state.source && <>
      <RecognitionRequestFields documentId={state.materialId!} mode="new" options={options} disabled={unavailable} t={t}
        onChange={change => { if (change.documentId === state.materialId && !unavailable) { setOptions(change.options); setNotice(''); } }} />
      <label className="image-quick-region"><input type="checkbox" checked={region} disabled={unavailable} onChange={event => {
        setRegion(event.currentTarget.checked); setOptions(previous => { const next = { ...previous }; delete next.region; return next; });
      }} />{t('只识别框选区域')}</label>
      <div className="image-quick-preview"><OriginalPageView source={state.source} pageIndex={0} size="page" t={t} imageAiEnabled={!unavailable} selectRegion={region && !unavailable} selectionRegion={options.region}
        onRegion={value => { if (!unavailable) setOptions(previous => { const next = { ...previous }; if (value) next.region = value; else delete next.region; return next; }); }} /></div>
      {region && !options.region && <p className="image-quick-help">{t('请拖动框选或填写区域，再开始识别。')}</p>}
    </>}
    <output className="image-quick-status" aria-live="polite">{t(state.phase === 'opening' ? '正在准备图片…' : state.phase === 'running' ? '正在识别图片…' : state.phase === 'stopping' || state.phase === 'closing' ? '正在停止并释放资源…' : state.phase === 'continuing' ? '正在保存到资料库…' : state.phase === 'cancelled' ? '已取消识别，可调整后重试。' : '')}</output>
    {state.error && <p role="alert">{t(messages[state.error] ?? documentIntakeMessage(state.error))}</p>}
    {state.result && <label className="image-quick-result">{t(state.result.region ? '上次完成的区域识别结果' : '上次完成的整图识别结果')}
      <textarea readOnly value={state.result.rawText} aria-label={t('图片识别结果')} spellCheck={false} />
      {state.result.state === 'blank' && <span>{t('本次没有识别到文字，可调整参数或范围后重试。')}</span>}
      {changed && <span>{t('参数或范围已更改，重新识别后再继续整理。')}</span>}
    </label>}
    {notice && <output>{notice}</output>}
  </DialogFrame>;
}
