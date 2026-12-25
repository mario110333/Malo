import { MaloIcon } from './malo-icon';
import type { Settings } from '@/lib/settings';
import { ToolButton } from './operation-hint';
import { ActionMenu, MenuItem } from './workspace-controls';
import { revealPreview } from '@/lib/reading-motion';
import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';

export function useSourceZoom(setSettings: Dispatch<SetStateAction<Settings>>) {
  return useCallback(
    (delta: number | null) =>
      setSettings((value) => {
        return {
          ...value,
          sourceZoom:
            delta === null
              ? 100
              : Math.max(50, Math.min(200, value.sourceZoom + delta)),
        };
      }),
    [setSettings],
  );
}

type Translate = (key: string) => string;

export function ReturnToBody({ show, disabled, t }: { show: () => void; disabled?: boolean; t: Translate }) {
  return <ToolButton className="source-view-toggle" label={t('返回正文')} disabled={disabled} onClick={show}>
    <MaloIcon name="prose" /><span>{t('返回正文')}</span>
  </ToolButton>;
}

export function SourcePreviewHeader({ sync, toggle, close, pending, visible, t }: {
  pending:boolean; visible:boolean;
  sync: boolean; toggle: () => void; close: () => void; t: Translate;
}) {
  const header = useRef<HTMLDivElement>(null);
  const seen = useRef(false);
  useLayoutEffect(() => {
    if (!visible) { seen.current = false; return; }
    const parent = header.current?.parentElement;
    if (!parent || pending || seen.current) return;
    seen.current = true;
    const animation = revealPreview(parent);
    return () => animation?.cancel();
  }, [pending, visible]);
  return <div ref={header} className="preview-object-head" data-reader-tool>
    <span>{t('只读预览')}{pending && ' · ' + t('正在更新')}<span className="source-approximate"> · {t('块级定位')}</span></span>
    <ToolButton label={t('同步滚动')} aria-pressed={sync} onClick={toggle}>
      <MaloIcon name={sync ? 'sync' : 'unsync'} /><span>{t('同步滚动')}</span>
    </ToolButton>
    <ToolButton label={t('关闭预览')} onClick={close}><MaloIcon name="closePreview" /></ToolButton>
  </div>;
}

export function SourceControls({settings, split, onSplit, onSettings, onZoom, t}: {
  settings: Settings; split: boolean; onSplit: () => void;
  onSettings: (changes: Partial<Settings>) => void; onZoom: (delta: number | null) => void; t: Translate;
}) {
  return <>
    <ActionMenu label={t('源码视图选项')} className="source-options" displayLabel={t('源码选项')}
      icon={<MaloIcon name="sourceOptions" />} chevron={false}>
      <MenuItem checked={settings.sourceWrap} onClick={() => onSettings({sourceWrap:!settings.sourceWrap})}>{t('自动换行')}</MenuItem>
      <label className="source-option" data-keep-open>{t('对照排列')}
        <select aria-label={t('对照排列')} value={settings.sourceLayout} onChange={event => onSettings({sourceLayout:event.target.value as Settings['sourceLayout']})}>
          <option value="auto">{t('自动适配')}</option><option value="columns">{t('左右排列')}</option><option value="rows">{t('上下排列')}</option>
        </select>
      </label>
      <MenuItem checked={settings.sourceSync} onClick={() => onSettings({sourceSync:!settings.sourceSync})}>
        <MaloIcon name={settings.sourceSync ? 'sync' : 'unsync'} />{t('同步滚动')}
      </MenuItem>
      <MenuItem checked={settings.sourceAutoReveal} onClick={() => onSettings({sourceAutoReveal:!settings.sourceAutoReveal})}>{t('选区自动定位')}</MenuItem>
      <MenuItem checked={settings.sourceViewport} onClick={() => onSettings({sourceViewport:!settings.sourceViewport})}>{t('显示预览视野范围')}</MenuItem>
      <hr />
      <p className="source-options-note">{t('源码显示大小')} · {settings.sourceZoom}%</p>
      <MenuItem disabled={settings.sourceZoom<=50} onClick={() => onZoom(-10)}><MaloIcon name="zoomOut" />{t('缩小源码显示')}</MenuItem>
      <MenuItem disabled={settings.sourceZoom>=200} onClick={() => onZoom(10)}><MaloIcon name="zoomIn" />{t('放大源码显示')}</MenuItem>
      <MenuItem shortcut="Ctrl+0" onClick={() => onZoom(null)}>{t('重置显示大小')}</MenuItem>
    </ActionMenu>
    <ToolButton className="source-preview-toggle" label={t('源码预览')} aria-pressed={split} onClick={onSplit}>
      <MaloIcon name="preview" /><span>{t('预览')}</span>
    </ToolButton>
  </>;
}
