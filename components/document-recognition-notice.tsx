import { MaloIcon } from './malo-icon';
import { useMemo, useState } from 'react';
import type { WorkspaceTask } from './workspace-tasks';
import type { ReaderDocument } from '@/lib/documents';
import type { DocumentIntakeState } from '@/lib/document-intake';
import { Button } from './ui/button';
import { libraryRecognitionVersions } from '@/lib/library-structured';
import { uncoveredBody } from '@/lib/original-page-coverage';

export function documentIntakeMessage(code: string) {
  const messages: Record<string, string> = {
    'import-folder-changed': '导入目标文件夹已变化，未改用其他位置；请重新选择目标。',
    'original-image-corrupt': '图片内容损坏或不完整，未新增这份原件。',
    'original-source-unsupported': '原件内容不受支持或与扩展名不符，请检查文件。',
    'document-close-in-progress': '正在处理关闭，请完成关闭选择后重试。',
    'library-original-budget': '单份原件最多 32 MiB，请拆分后读入。',
    'library-resource-budget':
      '资料库原件与附件容量已达 64 MiB，请先创建完整备份。',
    'library-structured-metadata-budget':
      '识别结果超过资料库结构容量，已保留此前完成页。',
    'recognition-engine-busy': '另一项任务正在使用本地引擎，请结束后重试。',
    'recognition-locks-unavailable': '当前环境不支持安全的本地引擎互斥。',
    'recognition-human-draft-protected':
      '已有人工稿已保留；可复制识别结果后自行整理。',
    'recognition-target-locked': '请先解锁资料，再生成校订稿。',
    'recognition-checkpoint-save-failed':
      '检查点未能保存，请恢复存储空间后重试取消；当前资料仍保留。',
    'invalid-recognition-selection':
      '请填写有效页码，例如 1,3-5，且不超过原件页数。',
    'recognition-selection-budget': '一次任务最多选择 128 页。',
    'recognition-scope-fixed': '继续任务沿用原页范围；已完成页不会重复识别。',
    'recognition-version-budget':
      '每份资料最多保留8个识别版本，旧结果与人工稿仍保留。请先创建完整备份；版本清理入口尚未开放。',
    'recognition-region-single-page': '区域识别只能选择一页，请重新选择。',
    'recognition-source-changed':
      '原件版本已改变，旧候选与人工稿仍保留。请核对原件后重试。',
    'invalid-original-recognition-region': '识别区域无效，请返回原页重新框选。',
    'source-region-outside-page': '区域超出原页，请返回原页重新框选。',
    'local-ocr-package-missing': '本地组件缺失，请到设置检查组件。',
    'local-ocr-package-corrupt': '本地组件校验失败，请修复安装后重试。',
    'local-ocr-operation-timeout': '识别超时，已完成页仍保留，可继续任务。',
  };
  return (
    messages[code] ??
    '操作未完成，原件与已有稿件仍保留。请检查文件、组件和存储空间后重试。'
  );
}
/** Announce work left in the background through its own return command.
 * Opening a receipt is always read-only, even after a cancellation. */
type Origin = {id:string;side?:'left'|'right'};

export function useRecognitionReturns(docs:ReaderDocument[], state:DocumentIntakeState, visible?:string, inspection?:Origin|null) {
  const active = state.activity==='recognizing' ? state.documentId : null;
  const [pending,setPending] = useState<Origin[]>([]);
  const side = inspection?.id===active ? inspection?.side : undefined;
  // A newly started task can precede its first document record. Keep its
  // original side through the return from inspection, even in that gap.
  const next = pending.filter(item => item.id === active ||
    (item.id !== visible && docs.some(doc => doc.id === item.id && doc.recognition)));
  if (active && !next.some(item => item.id === active)) next.push({id:active,side});
  if (next.length !== pending.length || next.some((item,i) => pending[i] !== item)) setPending(next);
  return (t:(key:string)=>string, open:(id:string,side?:'left'|'right')=>Promise<boolean>):WorkspaceTask[] => {
    const results:WorkspaceTask[]=[];
    for (const item of pending) {
      const {id,side}=item;
      if (id===visible) continue;
      const doc=docs.find(entry=>entry.id===id);
      if (!doc?.recognition) continue;
      const task=doc.recognition.task, running=active===id;
      const done=task?.pages.filter(page=>!!page.resultId).length ?? 0;
      const flag=running?'正在识别原件':task?.state==='completed'?'已完成':task?.state==='cancelled'?'已停止':'未完成';
      results.push({
        key:'recognition:'+id,kind:'recognition',documentId:id,side,name:t('返回识别'),
        origin:(side?t(side==='left'?'左栏':'右栏')+' · ':'')+doc.name,
        rowTitle:t('识别文字'),description:t('原件识别任务')+(task?' · '+done+'/'+task.pages.length:''),
        state:t(flag),badge:running?t('识别中'):undefined,attention:running?'busy':task?.state==='completed'?'fresh':'error',
        resume:async()=>{
          if (await open(id,side)) requestAnimationFrame(()=>{
            const target=document.querySelector<HTMLElement>('[data-task-recognition]');
            if (target?.dataset.taskRecognition===id) target.focus({preventScroll:true});
          });
        },
      });
    }
    return results;
  };
}

export function DocumentRecognitionNotice({
  doc,
  state,
  onOpen,
  onNew,
  onCancel,
  onApply,
  onCopy,
  busy,
  t,
}: {
  doc: ReaderDocument;
  state: DocumentIntakeState;
  onOpen: () => void;
  onNew: () => void;
  onCancel: () => void;
  onApply: () => void;
  onCopy: () => void;
  busy: boolean;
  t: (key: string) => string;
}) {
  const task = doc.recognition?.task;
  const ownBusy =
    state.activity === 'recognizing' && state.documentId === doc.id;
  const completed = task?.pages.filter((page) => page.resultId).length ?? 0;
  const failed =
    task?.pages.filter((page) => page.state === 'failed').length ?? 0;
  const human = !!(doc.structured?.working ?? doc.structured?.saved)?.content
    .blocks.length;
  const applied = human && !!doc.recognition?.accepted.length;
  const candidates = !!doc.recognition?.candidates?.length;
  const edges = useMemo(() => doc.recognition?.candidates?.filter(uncoveredBody).map(page => page.pageIndex + 1),
    [doc.recognition?.candidates]);
  const versions = doc.recognition
    ? libraryRecognitionVersions(doc.recognition)
    : [];
  if (!ownBusy && !task && !candidates) return null;
  return (
    <aside className="document-resource-notice" tabIndex={-1} data-task-recognition={doc.id} aria-label={t('原件识别任务')}>
      <MaloIcon name="recognize"/>
      <span>
        <strong>
          {t(
            ownBusy
              ? '正在识别原件'
              : applied
                ? '已生成待校对稿'
                : candidates
                  ? '识别结果已保留'
                  : task
                    ? '识别任务可继续'
                    : '原件已保存，尚未识别',
          )}{' '}
          · {doc.name}
        </strong>
        <small aria-live="polite">
          {task
            ? `${t('已完成')} ${completed}/${task.pages.length} ${t('页')} · ${t('失败')} ${failed} ${t('页')} · ${t('未处理')} ${Math.max(0,task.pages.length-completed-failed)} ${t('页')}`
            : t('图片／扫描页使用离线 OCR；PDF 优先读取可靠文字层。')}
          {t('；生成的文字均需校对，原件保持独立。')}
        </small>
        {!!edges?.length && (
          <small><output title={edges.join(', ')}>{t('仅提取到页边文字，正文覆盖待核。请查看原页，必要时框选重识别。')} {t('页')} {edges.slice(0, 8).join(', ')}{edges.length > 8 && ' … (+' + (edges.length - 8) + ')'}</output></small>
        )}
        {versions.length > 1 && (
          <small>
            {t('当前识别版本')} {versions.length} ·{' '}
            {t('旧候选与人工稿均保留；新结果需比较后采纳。')}
          </small>
        )}
        {human && !applied && candidates && (
          <small>{t('已有人工稿已保留，可复制识别结果后自行整理。')}</small>
        )}
        {failed > 0 && (
          <small>
            {t(
              documentIntakeMessage(
                task!.pages.find((page) => page.state === 'failed')!
                  .errorCode ?? '',
              ),
            )}
          </small>
        )}
      </span>
      <div>
        {ownBusy ? (
          <Button variant="outline" onClick={onCancel}>
            {t('取消识别')}
          </Button>
        ) : (
          <Button
            variant="outline"
            disabled={busy || task?.state === 'completed'}
            onClick={onOpen}
          >
            {t(task ? '继续识别' : '识别原件')}
          </Button>
        )}
        {task && (
          <Button variant="outline" disabled={busy} onClick={onNew}>
            {t('新范围识别')}
          </Button>
        )}
        {candidates && (
          <Button variant="ghost" disabled={busy} onClick={onCopy}>
            {t('复制结果')}
          </Button>
        )}
        {candidates && !applied && (
          <Button
            variant="outline"
            disabled={busy || human || !!doc.locked}
            onClick={onApply}
          >
            {t('生成校订稿')}
          </Button>
        )}
      </div>
    </aside>
  );
}
