import { useRef } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { librarySourceLinks } from '@/lib/library-external-sources';
import type { ExternalSourceDialogState } from '@/hooks/use-library-external-sources';
import { ORIGINAL_FILE_ACCEPT } from '@/lib/document-intake';
import { DialogFrame } from './dialog-frame';
import { ComparisonPreview } from './comparison-controls';
import { Button } from './ui/button';
import { LoadingIndicator } from './loading-indicator';

export function ExternalSourceDialog({
  doc,
  state,
  native,
  onSelect,
  onFile,
  onPick,
  onCheck,
  onAccept,
  onCancel,
  t,
}: {
  doc: ReaderDocument;
  state: ExternalSourceDialogState;
  native: boolean;
  onSelect: (sourceId: string) => void;
  onFile: (file: File) => void;
  onPick: () => void;
  onCheck: () => void;
  onAccept: () => void;
  onCancel: () => void;
  t: (key: string) => string;
}) {
  const picker = useRef<HTMLInputElement>(null),
    links = librarySourceLinks(doc),
    link = links.find((link) => link.sourceId === state.sourceId);
  if (!link) return null;
  const newer =
    link.observedVersion &&
    (link.observedVersion.byteVersion !== link.version.byteVersion ||
      link.observedVersion.byteLength !== link.version.byteLength);
  return (
    <DialogFrame
      title={t('来源与版本')}
      className="recognition-comparison-dialog library-task-dialog"
      closeLabel={t('关闭')}
      busy={state.busy}
      onClose={onCancel}
      actions={
        <>
          <Button variant="outline" onClick={onCancel}>
            {t(state.busy ? '取消准备' : '返回校订稿')}
          </Button>
          {state.plan && (
            <Button disabled={state.busy || !!doc.locked} onClick={onAccept}>
              {t(state.plan.sameVersion ? '确认重新关联' : '保留为新原件版本')}
            </Button>
          )}
        </>
      }
    >
      <p>{doc.name}</p>
      <p className="setting-help">
        {t(
          '外部原件只读；新版或失联不会覆盖人工稿。旧原件、识别结果和原页关联继续保留。',
        )}
      </p>
      <label>
        {t('关联来源')}
        <select
          aria-label={t('关联来源')}
          value={state.sourceId}
          disabled={state.busy}
          onChange={(event) => onSelect(event.target.value)}
        >
          {links.map((link, index) => (
            <option key={link.sourceId} value={link.sourceId}>
              {index + 1} · {link.name}
            </option>
          ))}
        </select>
      </label>
      <output className="version-status">
        {t(
          link.status === 'missing'
            ? '磁盘原件失联，库内副本仍可校对。'
            : newer
              ? '磁盘原件有新版，已有人工稿保持。'
              : link.status === 'linked'
                ? '原件已关联'
                : '尚未检查外部来源',
        )}
        {!link.path &&
          ` · ${t('请选择原件关联；浏览器导入无法持续访问磁盘路径。')}`}
      </output>
      {link.path && <p className="external-source-path">{link.path}</p>}
      <div className="version-page-actions">
        <Button
          variant="outline"
          disabled={state.busy || !!doc.locked}
          onClick={() => (native ? onPick() : picker.current?.click())}
        >
          {t('选择／重新关联原件')}
        </Button>
        <Button
          variant="ghost"
          disabled={state.busy || !native || !link.path || !!doc.locked}
          onClick={onCheck}
        >
          {t('检查来源更新')}
        </Button>
      </div>
      <input
        ref={picker}
        type="file"
        accept={ORIGINAL_FILE_ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      {state.busy && <LoadingIndicator pending label={t('正在核对原件…')} />}
      {state.plan && (
        <>
          <p>
            {t(
              state.plan.sameVersion
                ? '完整字节一致，仅重新关联原件。'
                : '字节不同，将增加独立原件版本；人工稿不变。',
            )}
          </p>
          <ComparisonPreview labels={[t('库内原件'), t('所选原件')]} t={t}>
            <>
              <p>
                {state.plan.previousPageCount ?? t('待读取')} {t('页')} ·{' '}
                {state.plan.previousVersion.byteLength} B
              </p>
              <small>{state.plan.previousVersion.byteVersion}</small>
            </>
            <>
              <p>{state.plan.name}</p>
              <p>
                {state.plan.pageCount} {t('页')} ·{' '}
                {state.plan.source.byteLength} B
              </p>
              <small>{state.plan.source.byteVersion}</small>
            </>
          </ComparisonPreview>
          <p className="setting-help">
            {t('确认前再核对磁盘版本；不会自动识别、替换或删除旧内容。')}
          </p>
        </>
      )}
      {doc.locked && (
        <p>{t('资料已锁定，可查看来源；解锁后重新打开才能更新关联。')}</p>
      )}
      {state.message && (
        <output className="version-status">{state.message}</output>
      )}
      {state.error && <p role="alert">{state.error}</p>}
    </DialogFrame>
  );
}
