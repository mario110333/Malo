import { useState } from 'react';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import type { ReviewConflict } from '@/lib/review-retarget';

export function ReviewTarget({ conflict, onConfirm, onClose, t }: {
  conflict: ReviewConflict;
  onConfirm: (index: number) => void;
  onClose: () => void;
  t: (key: string) => string;
}) {
  const [selected, select] = useState<number>();
  return <DialogFrame title={t('核对当前位置')} closeLabel={t('关闭')} className="ai-review-target"
    onClose={onClose} actions={<>
      <Button variant="ghost" onClick={onClose}>{t('取消')}</Button>
      <Button disabled={selected === undefined} onClick={() => selected !== undefined && onConfirm(selected)}>
        {t('替换选中的整段')}
      </Button>
    </>}>
    <strong>{t('原文')}</strong><p>{conflict.original}</p>
    <strong>{t('旧建议')}</strong><p>{conflict.suggested}</p>
    <fieldset>
      <legend>{t('从当前稿选一段。该段的手改将被上方建议替换。')}</legend>
      {conflict.targets.map(({start, heading, text, line}, index) =>
        <label key={start}>
          <input type="radio" name="review-target" checked={index === selected} onChange={() => select(index)} />
          <span><small>{t('第 {n} 行').replace('{n}', String(line))} {heading}</small>{text}</span>
        </label>)}
    </fieldset>
  </DialogFrame>;
}
