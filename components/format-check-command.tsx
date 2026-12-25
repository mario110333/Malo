import type { ReactNode } from 'react';
import { ScanText, ClipboardPaste } from 'lucide-react';
import { MenuItem } from './workspace-controls';

/** A converted TXT source editor retains its selection commands until returning to the body. */
export function TextCheckTools({ t, children }: { t: (key: string) => string; children?: ReactNode }) {
  return children ? <div className="visual-format-toolbar editor-format-tools" role="toolbar" aria-label={t('编辑工具')}>
    {children}
  </div> : null;
}

export function FormatCheckCommand({ documentId, markdown = true, locked = false, t }: { documentId: string; markdown?: boolean; locked?: boolean; t: (key: string) => string }) {
  return <><MenuItem label={t('检查格式')} onClick={() => window.dispatchEvent(new CustomEvent('malo-check-format', { detail: { documentId } }))}>
    <ScanText />{t('检查格式')}
  </MenuItem><MenuItem label={t('按Markdown插入')} disabled={!markdown || locked} reason={t(!markdown ? 'TXT 文档不支持按 Markdown 插入，请使用普通粘贴。' : '文档已锁定，请先解锁再插入。')} onClick={() => window.dispatchEvent(new CustomEvent('malo-insert-markdown', { detail: { documentId } }))}><ClipboardPaste />{t('按Markdown插入')}</MenuItem></>;
}
