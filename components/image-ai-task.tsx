import { useContext, useEffect, useRef, useState } from 'react';
import { AI_IMAGE_BYTE_LIMIT, AI_SELECTION_LIMIT, requestAiImage, requestAiSelection } from '@/lib/ai-service';
import { getAiTools } from '@/lib/ai-tools';
import { recognizeImageText } from '@/lib/recognize-image-text';
import { imageInputCapability } from '@/lib/ai-provider-wire';
import { AiWorkspaceService, useWorkspaceService } from './ai-workspace-service';
import { TaskSettingsNavigation } from './task-settings-context';
import { AiMarkdown } from './ai-markdown';
import { AiMark } from './ai-mark';
import { ImageOcrAvailability } from './image-ocr-availability';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import './image-ai-task.css';

const actions = {
  describe: '描述画面', translate: '翻译图中文字', ask: '就此图提问', extract: '提取图中文字',
} as const;
type Action = keyof typeof actions;
const messages: Record<string,string> = {
  'image-unsupported': '当前模型无法读取图片',
  'image-service-changed': '服务或型号已更改，请核对后再次发送。',
  authentication: '服务鉴权失败，请检查凭据及账号权限。',
  timeout: '等待超时，服务的处理状态未知。重发可能产生额外费用。',
  cancelled: '已停止接收结果。服务可能已处理请求，请确认后再发送。',
  'unknown-outcome': '连接中断，服务的处理状态未知。重发可能产生额外费用。',
  busy: '已有 AI 请求正在处理，请先结束该请求。',
  rejected: '服务拒绝请求，请检查凭据、模型或服务额度。',
  'response-too-large': '结果超过本次长度上限，正文保持原样。',
  'config-missing': '配置后即可使用，当前内容尚未发送。',
  'response-invalid': '服务未返回完整文字，正文保持原样。',
  'request-too-large': '图片超过 3 MiB，请缩小框选范围。',
};

export default function ImageAiTask({ blob, title, onClose, t }: {
  blob: Blob; title: string; onClose: () => void; t: (value: string) => string;
}) {
  const status = useWorkspaceService(true), config = status?.config;
  const canOcr = useContext(ImageOcrAvailability);
  const preview = useRef<HTMLImageElement>(null);
  const openSettings = useContext(TaskSettingsNavigation);
  const [action, setAction] = useState<Action>('describe'), [question, setQuestion] = useState('');
  const [review, setReview] = useState<string | null>(null), [result, setResult] = useState(''), [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'ocr'|'network'|null>(null), [rejected, setRejected] = useState('');
  const job = useRef<AbortController | null>(null);
  const identity = JSON.stringify([config?.endpoint, config?.providerId, config?.model]);
  const capability = rejected === identity ? 'text-only' : config ? imageInputCapability(config) : 'unknown';
  const readable = action === 'translate' || action === 'extract';
  const textMode = readable && review !== null;
  const reviewedText = review?.trim() ?? '';
  const oversized = blob.size > AI_IMAGE_BYTE_LIMIT;
  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    if (preview.current) preview.current.src = objectUrl;
    return () => { URL.revokeObjectURL(objectUrl); job.current?.abort(); job.current = null; };
  }, [blob]);
  async function run(kind: 'ocr'|'network') {
    if (job.current || (kind === 'network' && !config) || (kind === 'ocr' && !canOcr)) return;
    const owner = new AbortController();
    job.current = owner; setBusy(kind); setNotice('');
    try {
      if (kind === 'ocr') {
        const text=await recognizeImageText(blob,owner.signal);
        owner.signal.throwIfAborted();
        setReview(text); setResult('');
        if (!text.trim()) setNotice(t('本次没有识别到文字，可调整参数或范围后重试。'));
      } else {
        const prompt = action === 'ask' ? question.trim() : action === 'describe' ? t('描述图中可见的画面和关系。')
          : action === 'translate' ? getAiTools().find(tool=>tool.id==='translate')!.prompt : t('按阅读顺序逐字提取图中文字，保留分行、数字与单位。');
        const answer = textMode ? await requestAiSelection({ action: 'translate', text: reviewedText },owner.signal)
          : await requestAiImage({ config: config!, image: blob, text: prompt, tryUnknown: capability === 'unknown' }, owner.signal);
        owner.signal.throwIfAborted(); setResult(answer);
      }
    } catch (error) {
      if (job.current !== owner) return;
      const code = error instanceof Error ? error.message : '';
      if (code === 'image-unsupported') setRejected(identity);
      setNotice(t(kind === 'ocr' ? owner.signal.aborted ? '已取消识别，可调整后重试。' : '离线识别未完成，请检查本地组件。'
        : messages[code] ?? '服务未返回完整文字，正文保持原样。'));
    } finally { if (job.current === owner) { job.current = null; setBusy(null); } }
  }
  const send = textMode ? action === 'translate' && !!reviewedText && reviewedText.length <= AI_SELECTION_LIMIT
    : !oversized && capability !== 'text-only' && (action !== 'ask' || !!question.trim());
  return <>
    <DialogFrame title={<><AiMark/> {t('图片 AI')}</>} className="image-ai-dialog" closeLabel={t('关闭')} onClose={onClose}
      actions={<>
        {busy ? <Button variant="outline" onClick={() => job.current?.abort()}>{t('停止')}</Button> :
          !config && status !== undefined ? <Button onClick={() => openSettings('AI 服务')}>{t('配置 AI 服务')}</Button> :
          config && !(textMode && action === 'extract') && <Button disabled={!send} onClick={() => void run('network')}>
            {t(textMode ? '只发送已核对文字' : capability === 'unknown' ? '尝试发送图片' : '发送图片')}</Button>}
      </>}>
      {config && <div className="ai-workspace-bar"><AiWorkspaceService status={status} disabled={!!busy} t={t} onSettings={() => openSettings('AI 服务')}/></div>}
      <figure><img ref={preview} alt={title}/><figcaption>{title}</figcaption></figure>
      <fieldset className="image-ai-actions" aria-label={t('图片操作')}>{Object.entries(actions).map(([id,label]) =>
        <Button key={id} size="sm" variant="outline" aria-pressed={action === id} disabled={!!busy} onClick={() => {
          setAction(id as Action); setResult(''); setNotice('');
        }}>{t(label)}</Button>)}</fieldset>
      {action === 'ask' && <label>{t('你的问题')}<textarea maxLength={4000} value={question} onChange={event => { setQuestion(event.target.value); setResult(''); }} disabled={!!busy}/></label>}
      {!textMode && (oversized || !config || capability !== 'supported') && <p>{t(oversized ? messages['request-too-large'] : !config ?
        status === undefined ? '正在读取服务…' : status === null ? '无法读取 AI 配置' : '配置后即可使用，当前内容尚未发送。'
        : capability === 'text-only' ? '当前模型无法读取图片' : '尚未确认此型号在当前服务能否读取图片。')}</p>}
      {readable && !textMode && <Button className="image-ai-ocr" size="sm" variant="ghost" disabled={!!busy} onClick={() => canOcr ? void run('ocr') : openSettings('文档增强')}>{t('使用离线 OCR')}</Button>}
      {textMode && <><label>{t('核对识别文字')}<textarea value={review} disabled={!!busy} onChange={event => {setReview(event.target.value); setResult('');}}/></label>
        {action === 'translate' && reviewedText.length > AI_SELECTION_LIMIT && <p>{t('识别文字超过选区长度上限，请保留本次要发送的部分。')}</p>}
        <Button variant="ghost" disabled={!!busy} onClick={() => {setReview(null); setResult(''); setNotice('');}}>{t('改用图片')}</Button></>}
      {busy && <output>{t(busy === 'ocr' ? '正在识别图片…' : '正在请求…')}</output>}
      {notice && !(notice === t(messages['image-unsupported']) && capability === 'text-only') && <output>{notice}</output>}
      {result && <div className="image-ai-result"><AiMarkdown text={result}/></div>}
    </DialogFrame>

  </>;
}
