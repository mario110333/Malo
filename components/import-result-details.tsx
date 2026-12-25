import { DialogFrame } from './dialog-frame';
import { importSummary } from '@/lib/import-results';
import type { WorkspaceTask } from './workspace-tasks';
import { useState } from 'react';
import { importCounts, type ImportResult, type ImportStatus } from '@/lib/import-results';
import { documentIntakeMessage } from './document-recognition-notice';
import type { ReaderDocument } from '@/lib/documents';
import { Button } from './ui/button';
import './import-result-details.css';

const labels: Record<ImportStatus, string> = { pending: '正在处理', added: '新增', existing: '已有', skipped: '跳过', failed: '失败', unprocessed: '未处理', unconfirmed: '待核对' };
export function ImportResultDetails({ result, documents, onOpen, onOpenFolder, t }: {
  result: ImportResult; documents: ReaderDocument[]; onOpen: (id: string) => void; onOpenFolder: (id: string) => void; t: (key: string) => string;
}) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  const pageSize = 60;
  const showMore = (key: string) => setLimits(current => ({
    ...current, [key]: (current[key] ?? pageSize) + pageSize,
  }));
  const counts = importCounts(result), folders = importCounts(result, 'folder');
  return <div className="import-result-details" data-import-result={result.id}>
    {result.cancelled && <output>{t('已取消，未处理项没有导入；已提交结果保留。')}</output>}
    {result.error && <p role="alert">{t(documentIntakeMessage(result.error))}</p>}
    {(['added', 'existing', 'skipped', 'failed', 'unprocessed', 'unconfirmed'] as const).map(status => {
      const items = result.items.filter(item => item.status === status);
      const visible = limits[status] ?? pageSize;
      return <section key={status} aria-label={t(labels[status])}>
        <h3>{t(labels[status])} <span>{counts[status]} {t('个文件')}{folders[status] > 0 && ` · ${folders[status]} ${t('个文件夹')}`}</span></h3>
        {!!items.length && <ul>{items.slice(0, visible).map(item => {
          const document = item.documentId && documents.find(document => document.id === item.documentId);
          const detailKey = 'item:' + item.key;
          const detailLimit = limits[detailKey] ?? pageSize;
          return <li key={item.key}>
            <strong>{item.name}</strong>{item.kind === 'folder' && <small>{t('文件夹')}</small>}
            {item.path && <p className="import-result-path">{item.path}</p>}
            {item.reason && <p>{t(item.reason)}</p>}
            {item.warning && <p role="alert">{t(item.warning)}</p>}
            {item.details?.slice(0, detailLimit).map((detail, index) => <p className="import-result-path" key={index}>{detail}</p>)}
            {(item.details?.length ?? 0) > detailLimit && <Button variant="ghost" onClick={() => showMore(detailKey)}>{t('显示更多明细')}</Button>}
            {item.error && <p>{t(documentIntakeMessage(item.error))}</p>}
            {document && <Button variant="outline" onClick={() => onOpen(document.id)}>{t('打开对应资料')}</Button>}
            {item.kind === 'folder' && item.folderId && <Button variant="outline" onClick={() => onOpenFolder(item.folderId!)}>{t('定位对应文件夹')}</Button>}
            {item.documentId && !document && <small>{t('对应资料已移除，结果记录保留。')}</small>}
          </li>;
        })}</ul>}
        {items.length > visible && <Button variant="ghost" onClick={() => showMore(status)}>{t('显示更多本组结果')}</Button>}
      </section>;
    })}
  </div>;
}

type T = (key: string, params?:Record<string,string|number>)=>string;
export function importReturnTask(result:ImportResult, resume:()=>void, t:T): WorkspaceTask {
  const errors = result.items.filter(item=>item.status==='failed').length;
  const needsReview = result.items.some(item=>item.warning || ['unconfirmed','unprocessed'].includes(item.status));
  return {
    key:'import:'+result.id, kind:'import', name:t('返回导入结果'),
    description:t('导入结果')+' · '+result.items.length,
    origin:result.items[0]?.name + (result.items.length>1 ? '…' : ''),
    state:errors ? t('失败')+' '+errors : t(needsReview?'待核对':'已完成'),
    attention:errors || needsReview?'error':undefined, resume,
  };
}

export function ImportTaskDialog({result,documents,onOpen,onOpenFolder,t,busy,onRetry,hide,finish}:{
  result:ImportResult;
  documents:ReaderDocument[];
  onOpen:(id:string)=>void;
  onOpenFolder:(id:string)=>void;
  t:T;
  busy:boolean;
  onRetry?:()=>void;
  hide:()=>void;
  finish:()=>void;
}) {
  return <DialogFrame className="import-result-dialog" title={t('导入结果')} closeLabel={t('收起导入结果')}
    onClose={hide} actions={<>
      {onRetry && <Button variant="outline" disabled={busy} onClick={onRetry}>{t('仅重试失败项')}</Button>}
      <span className="dialog-action-spacer"/>
      <Button variant="ghost" onClick={hide}>{t('收起')}</Button>
      <Button onClick={finish}>{t('完成')}</Button>
    </>}>
    <p>{importSummary(result,t)}</p>
    <ImportResultDetails result={result} documents={documents} t={t} onOpen={onOpen} onOpenFolder={onOpenFolder}/>
  </DialogFrame>;
}
