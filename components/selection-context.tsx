import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { FileOutput } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { ToolButton } from './operation-hint';

import type { SelectionCapture } from '@/lib/selection-export';

type ExportSelection = (documentId: string, capture: () => SelectionCapture) => void;
const ExportContext = createContext<ExportSelection | undefined>(undefined);
const CopyErrorContext = createContext<((message: string) => void) | undefined>(undefined);
const Context = createContext<'auto'|'manual'|'drag'>('auto');
export function SelectionToolsProvider({ enabled, children, onExport, onCopyError }: {
  enabled: boolean; children: ReactNode; onExport?: ExportSelection;
  onCopyError: (message: string) => void;
}) {
  const [selecting, setSelecting] = useState(false);
  useEffect(() => {
    const start = (event: PointerEvent) => { const target=event.target as Element; if (event.button === 0 && target.closest('.markdown-body') && !target.closest('button, .selection-bubble, .annotation-color-menu, .comment-composer')) setSelecting(true); };
    const end = () => setSelecting(false);
    const key = (event: KeyboardEvent) => { if(event.target instanceof Element && event.target.closest('.cm-content'))return; if (event.shiftKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) setSelecting(true); };
    document.addEventListener('pointerdown', start, true); document.addEventListener('pointerup', end, true); document.addEventListener('pointercancel', end, true);
    document.addEventListener('keydown', key, true); document.addEventListener('keyup', end, true); window.addEventListener('blur', end);
    return () => { document.removeEventListener('pointerdown', start, true); document.removeEventListener('pointerup', end, true); document.removeEventListener('pointercancel', end, true); document.removeEventListener('keydown', key, true); document.removeEventListener('keyup', end, true); window.removeEventListener('blur', end); };
  }, []);
  return <CopyErrorContext value={onCopyError}><ExportContext value={onExport}><Context value={selecting?'drag':enabled?'auto':'manual'}>{children}</Context></ExportContext></CopyErrorContext>;
}
export const useSelectionTools = () => useContext(Context);

export function SelectionCopyButton({ copy, t, title, iconOnly }: {
  copy: () => Promise<void>; t: (key: string) => string; title?: string; iconOnly?: boolean;
}) {
  const report = useContext(CopyErrorContext);
  const latest = useRef(0);
  return <button type="button" title={title} aria-label={iconOnly ? t('复制') : undefined}
    onMouseDown={event=>event.preventDefault()} onClick={async event => {
    const button = event.currentTarget;
    const attempt = ++latest.current;
    try { await copy(); }
    catch {
      if (attempt === latest.current && button.isConnected && button.getClientRects().length)
        report?.(t('复制失败，请检查剪贴板权限。'));
    }
  }}><MaloIcon name="copy"/>{!iconOnly && t('复制')}</button>;
}

export function SelectionExportButton({ documentId, t, capture, menu }: {
  documentId: string; t: (key: string) => string; capture: () => SelectionCapture; menu?: boolean;
}) {
  const open = useContext(ExportContext);
  if (!open) return null;
  const label = t('导出选区');
  return <ToolButton label={label} role={menu ? 'menuitem' : undefined} className={menu ? 'menu-command' : undefined} onClick={() => open(documentId, capture)}>
    <FileOutput aria-hidden="true" />{label}
  </ToolButton>;
}
