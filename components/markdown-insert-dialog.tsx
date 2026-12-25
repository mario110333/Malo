import { useEffect, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { applyMarkdownInsertion, captureMarkdownInsertion, type MarkdownInsertionTarget } from '@/lib/editor-session';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';

export function MarkdownInsertDialog({ doc, onSource, t, unavailable, active = true }: { active?: boolean; doc: ReaderDocument; onSource: () => Promise<boolean>; t: (key: string) => string; unavailable: boolean }) {
  const [open, setOpen] = useState(false), [markdown, setMarkdown] = useState(''), [html, setHtml] = useState(''), [error, setError] = useState('');
  const [target, setTarget] = useState<MarkdownInsertionTarget | null>(null);
  const latest = useRef({ doc, unavailable }); useEffect(() => { latest.current = { doc, unavailable }; });
  useEffect(() => {
    if (!active) return;
    const receive = (event: Event) => { if ((event as CustomEvent<{ documentId: string }>).detail.documentId !== doc.id || latest.current.unavailable || latest.current.doc.unloaded || latest.current.doc.locked) return;
      setTarget(captureMarkdownInsertion(doc.id)); setMarkdown(''); setHtml(''); setError(''); setOpen(true);
    };
    window.addEventListener('malo-insert-markdown', receive); return () => window.removeEventListener('malo-insert-markdown', receive);
  }, [doc.id, active]);
  useEffect(() => { let live = true; if (!open) return; const timer = setTimeout(() => { void import('@/lib/markdown').then(({ renderDocument }) => { if (live) setHtml(renderDocument(markdown).html); }); }, 200); return () => { live = false; clearTimeout(timer); }; }, [open, markdown]);
  if (!open) return null;
  const forbidden = doc.locked || unavailable || !markdown.trim() || markdown.length > 200_000;
  return <DialogFrame title={<>{t('Markdown插入预览')}<small className="format-review-identity">{doc.name}</small></>} closeLabel={t('关闭')} onClose={() => setOpen(false)} className="format-review-dialog"
    actions={<><Button variant="outline" onClick={() => setOpen(false)}>{t('取消')}</Button>{!target ? <Button disabled={doc.locked || unavailable} onClick={async () => { const id = doc.id; if (await onSource() && latest.current.doc.id === id) setTarget(captureMarkdownInsertion(id)); }}>{t('前往源码插入')}</Button> : <Button disabled={forbidden} onClick={() => { if (!target || !applyMarkdownInsertion(target, markdown)) { setError(t('内容或编辑会话已变化，请重新检查。')); return; } setOpen(false); }}>{t('确认插入')}</Button>}</>}>
    <p className="format-review-coverage">{t('只改变明确选择的插入内容，一次撤销。')}</p>
    <div className="format-review-diff"><label><small>{t('请输入明确的Markdown文本')}</small><textarea aria-label={t('请输入明确的Markdown文本')} maxLength={200_000} rows={10} value={markdown} onChange={event => setMarkdown(event.target.value)} /></label><div><small>{t('查看渲染预览')}</small><div className="format-insert-preview" dangerouslySetInnerHTML={{ __html: html }} /></div></div>
    {error && <p role="alert">{error}</p>}
  </DialogFrame>;
}
