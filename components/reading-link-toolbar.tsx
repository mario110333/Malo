import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { CascadingMenu } from './cascading-menu';
import { MaloIcon } from './malo-icon';
import type { useReadingLink } from '@/hooks/use-reading-link';
import { ActionMenu, MenuItem } from './workspace-controls';
import './reading-link-toolbar.css';

const ChapterPicker = lazy(() => import('./chapter-picker'));

type Link = ReturnType<typeof useReadingLink>;
type Translate = (key: string) => string;
type Props = {
  link: Link;
  names: Record<'left' | 'right', string>;
  t: Translate;
  progress: boolean;
  paused: boolean;
  sourceOpen: boolean;
  onMode: (mode: 'progress' | 'chapter' | 'off') => void;
  onSwap: () => void;
  onPickSide: (side:'left'|'right') => void;
  onExit: (side:'left'|'right') => void;
  onUndo: (side:'left'|'right') => void;
  replacements: Partial<Record<'left'|'right',{ name:string }>>;
  sameDraft: boolean;
};

export function ReadingLinkToolbar({
  link,
  names,
  t,
  progress,
  paused,
  sourceOpen,
  onMode,
  onSwap, onPickSide, onExit, onUndo, replacements, sameDraft,
}: Props) {
  // The existing container query decides when the separate swap key folds.
  // No host-width guess or resize handler on the reading surface.
  const swap = useRef<HTMLButtonElement>(null);
  const [compact,setCompact] = useState(false);
  useLayoutEffect(() => {
    const button = swap.current;
    if (!button) return;
    const sync = () => setCompact(!button.getClientRects().length);
    const observer = new ResizeObserver(sync);
    observer.observe(button);
    sync();
    return () => observer.disconnect();
  },[]);
  const [editing, setEditing] = useState<Link['chapters'] | null>(null);
  const { byChapter, available, missing } = link;
  const canEdit = available && !paused && !sourceOpen;
  const open = canEdit && editing === link.chapters;
  if (editing && !open) setEditing(null);
  const linked = progress || byChapter;
  const unmatched = byChapter && missing && canEdit;
  const disabledReason = sourceOpen
    ? t('返回正文后可按章节联动')
    : !available
      ? t('两栏都需要章节标题')
      : undefined;
  const mode = t(!linked ? '独立' : byChapter ? '按章节' : '按进度');
  const label = linked && paused ? t('已暂停') + ' · ' + mode : unmatched ? t('未配对') : mode;
  const modes = <>
    <MenuItem role="menuitemradio" aria-checked={!linked} onClick={() => onMode('off')}>
      {t('独立滚动')}
    </MenuItem>
    <MenuItem
      role="menuitemradio"
      aria-checked={progress}
      onClick={() => {
        if (!progress) onMode('progress');
      }}
    >
      {t('按进度联动')}
    </MenuItem>
    <MenuItem
      role="menuitemradio"
      aria-checked={byChapter}
      aria-label={t('按章节联动')}
      disabled={!!disabledReason}
      reason={disabledReason}
      onClick={() => {
        if (!byChapter) onMode('chapter');
      }}
    >
      {t('按章节联动')}
    </MenuItem>
  </>;
  return (
    <>
      <div className="malo-relation" data-paused={linked && paused}>
        {sameDraft && <span className="malo-shared">{t('同稿')}</span>}
        <button ref={swap} type="button" aria-label={t('交换文档')} title={t('交换文档')} onClick={onSwap}>
          <MaloIcon name="swap" />
        </button>
        <div className="malo-link-mode" data-compact={compact}>
          <ActionMenu align="end" gap={6} chevron={<MaloIcon name="linkMenu"/>}
            label={t('联动方式') + ' · ' + (unmatched ? mode + ' · ' : '') + label}
            displayLabel={linked && paused ? <>{t('暂停')}<span className="paused-link-mode"> · {mode}</span></> : linked && !unmatched ? t('联动') : label}
            icon={<MaloIcon name={!linked ? 'unlinked' : paused ? 'paused' : 'linked'} />}
            triggerTitle={linked && paused ? t('编辑期间暂停联动') + ' · ' + mode
              : unmatched ? t('本章未匹配，另一栏已停住') : label}
          >
            {compact ? <>
              <MenuItem onClick={onSwap}><MaloIcon name="swap"/>{t('交换左右文档')}</MenuItem>
              <CascadingMenu label={t('滚动方式')} icon={<MaloIcon name={linked?'linked':'unlinked'} />}
                detail={mode}>{modes}</CascadingMenu>
            </> : <>{modes}<hr /></>}
            <MenuItem
              aria-haspopup="dialog"
              disabled={!canEdit}
              reason={disabledReason ?? t('编辑期间暂停联动')}
              onClick={(event) => {
                event.currentTarget
                  .closest<HTMLElement>('[popover]')
                  ?.hidePopover();
                setEditing(link.chapters);
              }}
            >
              <MaloIcon name="outline" />
              {t('章节配对')}…
            </MenuItem>
            <CascadingMenu label={t('换入文档')} icon={<MaloIcon name="file" size={16}/>} width={244}>
              {(['left','right'] as const).map(side => <MenuItem key={side} onClick={() => onPickSide(side)}>
                {t(side === 'left' ? '换入左栏' : '换入右栏')} · {names[side]}
              </MenuItem>)}
            </CascadingMenu>
            {(['left','right'] as const).map(side => replacements[side] && <MenuItem key={side} onClick={() => onUndo(side)}>
              {t(side === 'left' ? '撤回左栏换入' : '撤回右栏换入')} · {replacements[side].name}
            </MenuItem>)}
            <hr />
            {(['left','right'] as const).map(side => <MenuItem key={side} className="exit-compare" onClick={() => onExit(side)}
              aria-label={t(side === 'left' ? '保留左栏并退出对照' : '保留右栏并退出对照')}>
              {t(side === 'left' ? '保留左篇退出' : '保留右篇退出')}
            </MenuItem>)}
          </ActionMenu>
        </div>
      </div>
      {open && canEdit && (
        <Suspense fallback={null}>
          <ChapterPicker
            names={names}
            link={link}
            t={t}
            close={() => setEditing(null)}
            apply={(changes, origin) => {
              link.apply(changes, origin);
              onMode('chapter');
              setEditing(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
