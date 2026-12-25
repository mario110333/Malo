import { useEffect } from 'react';
import type { ResourceCleanupPlan } from '@/lib/reader-storage';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { LoadingIndicator } from './loading-indicator';

export type LibraryResourceCleanupState = {
  plan: ResourceCleanupPlan | null;
  busy: boolean;
  error: string;
  result?: { removedCount: number; removedBytes: number };
};
const bytesLabel = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
    : bytes >= 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${bytes} B`;

export function LibraryResourceCleanupDialog({
  state,
  onClose,
  onInspect,
  onConfirm,
  t,
}: {
  state: LibraryResourceCleanupState;
  onClose: () => void;
  onInspect: () => void;
  onConfirm: () => void;
  t: (text: string, params?: Record<string, string | number>) => string;
}) {
  const { plan, busy, error, result } = state;
  useEffect(() => {
    if (!busy) document.getElementById('resource-cleanup-cancel')?.focus();
  }, [busy]);
  return (
    <DialogFrame
      className="library-task-dialog"
      title={t('清理未引用资源')}
      closeLabel={t('关闭')}
      busy={busy}
      initialFocus="#resource-cleanup-cancel"
      onClose={onClose}
      actions={
        <>
          <Button
            id="resource-cleanup-cancel"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t(result ? '完成' : '取消')}
          </Button>
          {!result && (error || !plan) && (
            <Button disabled={busy} onClick={onInspect}>
              {t('重新检查')}
            </Button>
          )}
          {!result && plan && !error && (
            <Button
              disabled={busy || !plan.resources.length}
              onClick={onConfirm}
            >
              {t('清理 {n} 项', { n: plan.resources.length })}
            </Button>
          )}
        </>
      }
    >
      <p>{t('检查库内原件与图片资源，确认后清理未被使用的部分。')}</p>
      <p className="setting-help">
        {t(
          '资料、人工稿、识别记录、备份及可撤销的移除所用资源都会保留；磁盘源文件不会删除。',
        )}
      </p>
      {busy && (
        <LoadingIndicator
          pending
          label={t(plan ? '正在安全清理…' : '正在检查资源…')}
        />
      )}
      {plan && (
        <dl className="resource-cleanup-summary">
          <div>
            <dt>{t('库内资源')}</dt>
            <dd>{bytesLabel(plan.totalBytes)}</dd>
          </div>
          <div>
            <dt>{t('保留资源')}</dt>
            <dd>{bytesLabel(plan.protectedBytes)}</dd>
          </div>
          <div>
            <dt>{t('本次可清理')}</dt>
            <dd>
              {t('{n} 项', { n: plan.resources.length })} ·{' '}
              {bytesLabel(plan.reclaimableBytes)}
            </dd>
          </div>
        </dl>
      )}
      {plan && !plan.resources.length && !busy && !error && !result && (
        <output>
          {t('没有可清理资源。备份或撤销仍在使用的资源暂时保留。')}
        </output>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <output>
          {t('已清理 {n} 项，释放 {size}。', {
            n: result.removedCount,
            size: bytesLabel(result.removedBytes),
          })}
        </output>
      )}
    </DialogFrame>
  );
}
