import type { ReaderDocument } from '@/lib/documents';
import type { ExternalFileState } from '@/hooks/use-file-monitor';
import { FileCheck, FileSearch } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { MenuGlyph } from './workspace-command-menus';
import { Button } from './ui/button';
import { ActionMenu, MenuItem } from './workspace-controls';

/** File actions always carry the document shown by this notice. */
export function ExternalFileNotice({ doc, state, busy, onRetry, onCompare, onReload, onSaveAs, onRelink, existingDocument, t }: {
  doc: ReaderDocument; state: ExternalFileState; busy: boolean;
  onRetry: () => void; onCompare: () => void; onReload: () => void; onSaveAs: () => void; onRelink: () => void;
  existingDocument?: { name: string; onOpen: () => void };
  t: (key: string) => string;
}) {
  const needsRelink = state.kind === 'missing' || (state.kind === 'error' && state.code === 'not-opened');
  const primary = existingDocument
    ? { label: t('打开已有文档'), run: existingDocument.onOpen }
    : state.kind === 'changed'
      ? { label: t('查看文件更新'), run: onCompare }
      : needsRelink
        ? { label: t('选择原文件'), run: onRelink }
        : { label: t('重试'), run: onRetry };
  const message = existingDocument
    ? '此路径已关联到已有文档，当前内容和草稿仍保留。'
    : state.kind === 'changed'
      ? '原文件有更新，当前草稿未被覆盖。'
      : state.kind === 'missing'
        ? '原文件已移动或删除，当前内容仍保留。'
        : state.code === 'not-opened'
          ? '需要重新选择原文件才能继续同步，当前内容和草稿仍保留。'
          : state.code === 'access-denied'
            ? '无法访问原文件，请检查文件权限后重试。'
            : '暂时无法读取原文件，当前内容仍保留。';
  return <section className="external-file-notice" data-document-id={doc.id}
    data-error-code={state.kind === 'error' ? state.code : undefined} data-error-stage={state.kind === 'error' ? state.stage : undefined}
    aria-label={`${doc.name} · ${t('文件变更')}`}>
    <div className="external-file-message"><strong title={doc.filePath ?? doc.name}>{doc.name}</strong>
      <span>{t(message)}</span>{existingDocument && <strong title={existingDocument.name}>{existingDocument.name}</strong>}</div>
    <div className="external-file-actions">
      <Button variant="outline" disabled={busy} onClick={primary.run}>{primary.label}</Button>
      <ActionMenu label={t('更多文件操作')} displayLabel="" icon={<MaloIcon name="more"/>} chevron={false} triggerTitle={`${doc.name} · ${t('更多文件操作')}`}>
        {existingDocument && state.kind === 'changed' && <MenuItem disabled={busy} onClick={onCompare}><FileSearch />{t('查看文件更新')}</MenuItem>}
        {state.kind === 'changed' && <MenuItem disabled={busy} onClick={onReload}><FileCheck />{t('使用原文件更新')}</MenuItem>}
        {state.kind === 'error' && (needsRelink || existingDocument) && <MenuItem disabled={busy} onClick={onRetry}><MenuGlyph name="check"/>{t('重试')}</MenuItem>}
        <MenuItem disabled={busy} onClick={onSaveAs}><MenuGlyph name="saveas"/>{t('另存为')}</MenuItem>
        {(!needsRelink || existingDocument) && <MenuItem disabled={busy} onClick={onRelink}><MaloIcon name="folder"/>{t('选择原文件')}</MenuItem>}
      </ActionMenu>
    </div>
  </section>;
}
