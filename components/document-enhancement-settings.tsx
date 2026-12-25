import { useId, useSyncExternalStore } from 'react';
import type { DocumentEnhancementController } from '@/lib/document-enhancement';
import { LOCAL_OCR_ADAPTER_VERSION, LOCAL_OCR_MODEL_VERSION } from '@/lib/local-ocr-package';
import { Button } from './ui/button';

type Props = {
  controller: DocumentEnhancementController;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  taskBusy?: boolean;
  t: (text: string) => string;
  onReturn?: () => void;
  returnLabel?: string;
  onUpdates: () => void;
};
const PHASE_LABELS = {
  idle: '尚未准备本地组件。',
  'verifying-package': '正在校验本地组件…',
  'loading-core': '正在加载本地识别引擎…',
  'loading-language': '正在加载英语与简体中文模型…',
  initializing: '正在验证引擎初始化…',
  ready: '本地组件已校验，任务开始时按需加载。',
  recognizing: '本地识别引擎正在使用中。',
  failed: '本地组件准备失败。',
  cancelled: '准备已取消，可以重试。',
  closed: '本地组件准备已关闭。',
} as const;
const ERROR_LABELS: Record<string, string> = {
  'recognition-locks-unavailable': '当前环境不支持安全的本地引擎互斥，请在支持的桌面环境中重试。',
  'recognition-engine-busy': '另一项任务正在使用本地引擎，结束后可重试。',
  'local-ocr-package-missing': '本地组件文件缺失，请修复软件安装后重试。',
  'local-ocr-package-corrupt': '本地组件校验不符，请修复软件安装后重试。',
  'local-ocr-package-unavailable': '无法读取本地组件，请检查软件安装后重试。',
  'local-ocr-assets-not-local': '本地组件路径不受支持。',
  'local-ocr-operation-timeout': '本地组件准备超时，资源已释放，可以重试。',
  'local-ocr-cleanup-failed': '本地引擎未能安全释放，请重新打开软件后再准备。',
};

export function DocumentEnhancementSettings({ controller, enabled, onEnabledChange, taskBusy = false, t, onReturn, returnLabel, onUpdates }: Props) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const descriptionId = useId();
  const statusId = useId();
  const preparing = ['verifying-package', 'loading-core', 'loading-language', 'initializing', 'recognizing'].includes(snapshot.phase);
  const unavailable = taskBusy || preparing || snapshot.phase === 'closed';
  const releaseFailed = snapshot.error === 'local-ocr-cleanup-failed';
  return (
    <section className="settings-section" aria-label={t('文档增强')}>
      <label className="check-setting">
        <span>
          <strong>{t('基础离线 OCR')}</strong>
          <small id={descriptionId}>{t('识别图片与扫描页中的文字；结果仍需人工校对。')}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('基础离线 OCR')}
          aria-describedby={`${descriptionId} ${statusId}`}
          checked={enabled}
          aria-checked={enabled}
          disabled={unavailable}
          onChange={event => onEnabledChange(event.target.checked)}
        />
      </label>
      <details className="setting-help"><summary>{t('组件版本')}</summary>
        <p>Tesseract {LOCAL_OCR_ADAPTER_VERSION} · {LOCAL_OCR_MODEL_VERSION}</p>
        <p>{t('支持英语（eng）与简体中文（chi_sim）。')}</p>
        <Button variant="outline" size="sm" onClick={onUpdates}>{t('前往软件更新')}</Button>
      </details>
      <p className="setting-help">
        <output id={statusId} aria-live="polite" aria-busy={preparing}>{t(PHASE_LABELS[snapshot.phase])}</output>
      </p>
      {snapshot.error && (
        <p className="setting-help" role="alert">
          {t(ERROR_LABELS[snapshot.error] ?? '本地引擎初始化未完成，可以重试。')}<br />
          {t('错误代码')}{t('：')}{t(snapshot.error)}
        </p>
      )}
      {taskBusy && <p className="setting-help">{t('识别任务进行中，完成或取消任务后可调整组件。')}</p>}
      {!enabled && <p className="setting-help">{t('已停用。启用后可准备本地组件；不会自动识别文档。')}</p>}
      <div className="update-actions">
        {preparing ? (
          <Button type="button" variant="outline" onClick={() => { void controller.cancel().catch(() => {}); }}>
            {t('取消准备')}
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled={!enabled || taskBusy || snapshot.phase === 'closed' || releaseFailed} onClick={() => { void controller.prepare(snapshot.prepared).catch(() => {}); }}>
            {t(snapshot.phase === 'failed' || snapshot.phase === 'cancelled' ? '重试准备' : snapshot.prepared ? '重新校验组件' : '准备本地组件')}
          </Button>
        )}
        {onReturn && (
          <Button type="button" variant="ghost" onClick={() => { if(taskBusy){onReturn();return;} void controller.cancel().then(onReturn).catch(() => {}); }}>
            {t(returnLabel ?? '返回原任务')}
          </Button>
        )}
      </div>
      <p className="setting-help">{t('组件随软件离线提供；准备只校验并试载，不下载、识别或上传文档。')}</p>
    </section>
  );
}
