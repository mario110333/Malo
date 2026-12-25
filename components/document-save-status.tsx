import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { SaveDestination } from './save-destination';
import { FloatingPanel } from './floating-panel';
import { MaloIcon } from './malo-icon';
import type { ReaderDocument } from '@/lib/documents';
import { ToolButton } from './operation-hint';
import { documentHasDraft } from '@/lib/library-structured';
import { SAVE_RECOVERY_LABELS, SAVE_WAIT_TEXT, saveNeedsVerification, saveRetryAllowed, saveRecovery, type FileSaveState, type SaveRecoveryRequest } from '@/lib/save-recovery';

function useRecentReceipt(savedAt: number) {
  const expiry = savedAt + 2000;
  const subscribe = useCallback((refresh: () => void) => {
    if (expiry <= Date.now()) return () => {};
    const timer = setTimeout(refresh, expiry - Date.now());
    return () => clearTimeout(timer);
  }, [expiry]);
  return useSyncExternalStore(subscribe, () => expiry > Date.now());
}

export function DocumentSaveStatus({
  doc,
  state,
  stored = true,
  native = false,
  busy = false,
  onSave,
  onSaveAs,
  onRecover,
  t,
}: {
  doc: ReaderDocument;
  state?: FileSaveState;
  stored?: boolean;
  native?: boolean;
  busy?: boolean;
  onSave: () => void;
  onSaveAs?: () => void;
  onRecover?: (request: SaveRecoveryRequest) => void;
  t: (key: string) => string;
}) {
  const dirty = documentHasDraft(doc);
  const checking = state?.activity === 'query';
  const wait = state?.activity === 'write' ? state.wait : undefined;
  const [detailsFor, setDetails] = useState<string>();
  const details = detailsFor === doc.id && !!state?.error;
  const anchor = useId();
  const panel = useId();
  const description = useId();
  const recovery = saveRecovery(state);
  const needsVerification = !!state?.error && saveNeedsVerification(state);
  // A failed Save As does not grant permission to retry against the original.
  const retry = saveRetryAllowed(state);
  const recent = useRecentReceipt(state?.noticeAt ?? state?.savedAt ?? 0);
  if (doc.formatSource || !dirty && !state?.activity && !state?.error && !recent) return null;
  const status = wait?.cancel ? 'choose' : state?.activity ? 'busy' : state?.error ? 'failed' :
    recent && !state?.notice && !dirty ? 'saved' : 'write';
  const label = t(checking ? '核对中' : status === 'choose' ? '取消' : status === 'busy' ? '写入中' :
    status === 'failed' ? needsVerification ? '需核对' : '保存失败' :
    status === 'saved' ? '已保存' : doc.structured ? '保存校订稿' : native ? '保存' : '下载副本');
  const detail = t(wait?.cancel ? '取消选择保存位置' : wait ? SAVE_WAIT_TEXT[wait.stage] :
    checking ? '正在核对保存结果' : state?.error ? '查看保存问题' : state?.activity ? '正在写入文件…' :
    status === 'saved' ? '已保存' : doc.structured ? '保存校订稿到资料库 · Ctrl+S' :
    !native ? '下载 Markdown 副本 · Ctrl+S' : doc.filePath ? '保存到原文件 · Ctrl+S' : '保存');
  const draft = dirty ? t(stored ? doc.structured ? '工作稿已保留 · 尚未保存校订稿' :
    '草稿已保留 · 尚未写回文件' : '草稿尚未完成保留') : '';
  const dismiss = () => setDetails(undefined);
  const receipt = status === 'busy' || status === 'saved';
  const destination = details && (document.getElementById(anchor)?.closest('.reader-shell') ?? document.body);
  const visibleLabel = <span key={status} className="receipt-change">
    {(receipt || status === 'failed') && <MaloIcon name={status} />}
    <span>{label}</span>
  </span>;
  return (
    <div className={`save-control${dirty ? ' is-dirty' : ''}${state?.error ? ' save-failed' : ''}`}
      data-status={status} data-document={doc.id}
      data-plain-save={status === 'write' && native && !doc.structured || undefined} data-error-code={state?.errorCode}
      data-error-stage={state?.errorStage} data-error-cause={state?.errorCause}>
      <SaveDestination id={description} doc={doc} native={native} dirty={dirty} state={state} recent={recent}
        stored={stored} t={t} hidden={!!state?.error || status === 'choose'} label={label}/>
      {!dirty && recent && state?.notice && !state.error ? null : receipt ?
        <span className="document-save-status" aria-label={detail}>{visibleLabel}</span> :
        <ToolButton id={anchor}
        className="document-save-status"
        aria-expanded={status === 'failed' ? details : undefined}
        aria-controls={details ? panel : undefined}
        aria-label={detail}
        aria-describedby={status === 'write' ? description : undefined}
        aria-haspopup={status === 'failed' ? 'dialog' : undefined}
        label={status === 'write' ? '' : [detail,wait?.cancel && t(SAVE_WAIT_TEXT[wait.stage]),doc.displayName || doc.name,doc.filePath,draft].filter(Boolean).join('\n')}
        disabled={status === 'write' && (busy || !!doc.unloaded)}
        reason={t('正在写入文件…')}
        onClick={() => {
          if (wait?.cancel) wait.cancel();
          else if (state?.error) setDetails(details ? undefined : doc.id);
          else onSave();
        }}
      >
        {visibleLabel}
      </ToolButton>}
      {details && state?.error && destination && createPortal(
        <FloatingPanel id={panel} open={details} anchorId={anchor} width={308} dismissOnInteractOutside
          title={<><MaloIcon name="failed" />{label}</>} className="save-error-detail"
          closeLabel={t('返回编辑')} onClose={dismiss}>
        <div className="save-issue">
          <strong>{doc.displayName || doc.name}</strong>
          <p role="alert">{state.error}</p>
          {draft && <p>{draft}</p>}
          <small>{state.errorTargetPath ?? doc.filePath}</small>
          {state.errorCode && <details>
            <summary>{t('查看详情')}</summary>
            {[state.errorCode,state.errorStage,state.errorCause].filter(Boolean).join(' · ')}
          </details>}
        </div>
        <footer>
          {onSaveAs && !doc.structured && !needsVerification &&
            <button disabled={busy} onClick={() => { dismiss(); onSaveAs(); }}>{t('另存为')}</button>}
          {recovery && onRecover && <button disabled={busy} onClick={() => {
            dismiss(); onRecover({ documentId:doc.id, ...recovery });
          }}>{t(SAVE_RECOVERY_LABELS[recovery.action])}</button>}
          {retry && <button disabled={busy} onClick={() => { dismiss(); onSave(); }}>{t('重试保存')}</button>}
        </footer>
        </FloatingPanel>, destination)}
      <output className="sr-only" aria-atomic="true">{label}{draft && ' · ' + draft}</output>
    </div>
  );
}
