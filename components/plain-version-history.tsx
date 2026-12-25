import { useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { FileTextComparison } from './file-comparison';
import './plain-version-history.css';

export function PlainVersionHistory({ doc, onRestoreCopy, onClose, scopeLabel, t }: {
  doc: ReaderDocument; onRestoreCopy: (versionId: string) => Promise<boolean>;
  onClose: () => void; scopeLabel?: string; t: (key: string) => string;
}) {
  const [opened] = useState(doc);
  const versions = [
    ...(opened.plainHistory?.pending ? [{ key: `pending:${opened.plainHistory.pending.id}`, version: opened.plainHistory.pending, pending: true }] : []),
    ...[...(opened.plainHistory?.entries ?? [])].reverse().map(version => ({ key: version.id, version, pending: false })),
  ];
  const [versionId, setVersionId] = useState(versions[0]?.key ?? '');
  const [busy, setBusy] = useState(false), [restored, setRestored] = useState(false), [error, setError] = useState('');
  const selected = versions.find(version => version.key === versionId), stale = doc !== opened;
  const restore = async () => {
    if (!selected || busy || restored || stale) return;
    setBusy(true); setError('');
    try {
      if (!await onRestoreCopy(selected.key)) throw new Error('plain-history-not-saved');
      setRestored(true);
    } catch { setError('恢复副本未写入，当前稿和原件仍保留。请重试。'); }
    finally { setBusy(false); }
  };
  return <DialogFrame title={t('文稿历史')} closeLabel={t('返回')} onClose={onClose} busy={busy}
    className="file-comparison plain-version-history" actions={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('返回当前稿')}</Button>
      <Button onClick={() => void restore()} disabled={!selected || busy || restored || stale}>{t(busy ? '正在恢复副本…'
        : selected?.pending ? '保留保存前版本为副本' : '恢复为新副本')}</Button>
    </>}>
    <p className="setting-help">{opened.displayName ?? opened.name}{scopeLabel ? ` · ${scopeLabel}` : ''}</p>
    <p className="setting-help">{t('最多保留最近8个不同的旧正式版本；恢复新增资料，不覆盖当前稿或原文件。')}</p>
    {!!opened.plainHistory?.pending && <output>{t('保存结果尚未确认，保存前版本单独保留，不计为成功历史。')}</output>}
    {!versions.length && <output>{t('尚无旧正式版本；下一次确认保存后保留前一版。')}</output>}
    {stale && <output>{t('稿件或版本已改变，当前展示打开时的快照；关闭后重新比较。')}</output>}
    {error && <output role="alert">{t(error)}</output>}
    {restored && <output>{t('恢复副本已保存到资料库。')}</output>}
    {!!versions.length && <label className="plain-history-select">{t('保留版本')}<select aria-label={t('保留版本')} value={versionId} disabled={busy}
      onChange={event => { setVersionId(event.target.value); setRestored(false); setError(''); }}>
      {versions.map(({ key, version, pending }, index) => <option key={key} value={key}>{t(pending ? '待确认保存前版本' : '旧正式版本')}
        {pending ? '' : ` ${index + 1}`} · {new Date(version.retainedAt).toLocaleString()}</option>)}
    </select></label>}
    {selected && <>
      <details className="plain-history-source"><summary>{t('保留时间与来源')}</summary>
        <p>{t('保留于')}{t('：')}{new Date(selected.version.retainedAt).toLocaleString()}</p>
        <p>{t('来源')}{t('：')}{selected.version.source.filePath ?? t('来源路径未知')}</p>
        <p>{t('原文件版本')}{t('：')}{selected.version.source.fileVersion ?? t('来源版本未知')}</p>
        {!!selected.version.source.assetRoot && <p>{t('资源位置')}{t('：')}{selected.version.source.assetRoot}</p>}
      </details>
      <FileTextComparison local={selected.version.content} disk={opened.draft ?? opened.content} t={t} busy={busy}
        beforeLabel={selected.pending ? '待确认保存前版本' : '旧正式版本'} afterLabel={opened.draft !== undefined ? '当前工作稿' : '当前已保存稿'} navigationLabel="版本变化导航" />
    </>}
  </DialogFrame>;
}
