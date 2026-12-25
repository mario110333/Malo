import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MaloIcon } from './malo-icon';
import type { useReadingLink } from '@/hooks/use-reading-link';
import {
  matchChapters,
  reviseMatch,
  type Correction,
} from '@/lib/chapter-match';
import { otherSide, type LinkSide } from '@/lib/reading-link';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { ChapterBoard } from './chapter-board';
import { pairFrom, type Endpoint, type Pair } from './chapter-drag';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import './chapter-picker.css';

type Props = {
  link: ReturnType<typeof useReadingLink>;
  names: Record<LinkSide, string>;
  t: (key: string) => string;
  apply: (changes: Correction[], origin: Endpoint) => void;
  close: () => void;
};
type Draft = { changes: Correction[]; recent: Pair | null; message: string };

export default function ChapterPicker({ link, names, close, apply, t }: Props) {
  const [{ origin, chapters, initial }] = useState(() => ({
    origin: link.location(),
    chapters: link.chapters,
    initial: link.changes,
  }));
  const [history, setHistory] = useState<Draft[]>([
    { changes: initial, recent: null, message: '' },
  ]);
  const [selected, setSelected] = useState<Endpoint | null>(null);
  const [check, setCheck] = useState<'leave' | 'reset' | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const checking = useRef(false);
  useLayoutEffect(() => {
    const dialog = controls.current?.closest('dialog');
    if (check) dialog?.querySelector<HTMLElement>('[data-continue]')?.focus();
    else if (checking.current) dialog?.querySelector<HTMLElement>('.chapter-list button[tabindex="0"]')?.focus();
    checking.current = !!check;
  }, [check]);
  const board = useRef<{ clearSearch: () => boolean }>(null);
  const latest = history[history.length - 1];
  const canUndo = history.length > 1;
  const draft = latest.changes;
  const matches = useMemo(
    () => matchChapters(chapters.left, chapters.right, draft),
    [chapters, draft],
  );
  const [initialRows] = useState(() => {
    const peer = matches[origin.side][origin.index];
    return pairFrom(
      origin,
      peer >= 0 ? peer : link.location(otherSide(origin.side)).index,
    );
  });
  const current = selected ?? (latest?.recent && {side: 'left' as const, index: latest.recent.left});
  const manual = current &&
    matches.manual.some(
      (c) => c[current.side] === chapters[current.side][current.index].key,
    );
  const paired = useMemo(() => matches.left.filter(i => i >= 0).length, [matches]);
  const explicit = useMemo(() => matches.manual.filter(c => c.left !== null && c.right !== null).length, [matches]);
  const dirty = useMemo(
    () =>
      initial.length !== draft.length ||
      initial.some(
        (c, i) => c.left !== draft[i].left || c.right !== draft[i].right,
      ),
    [initial, draft],
  );

  function conflict({ left, right }: Pair, after = false) {
    if (matches.left[left] === right) return '';
    const titles = [
      chapters.right[matches.left[left]],
      chapters.left[matches.right[right]],
    ]
      .filter(Boolean)
      .map((c) => '「' + c.title + '」')
      .join(' · ');
    return titles
      ? t(after ? '已解除匹配：{name}' : '将解除匹配：{name}').replace(
          '{name}',
          () => titles,
        )
      : '';
  }
  const select = useCallback((item: Endpoint | null) => {
    setSelected(item);
    setCheck(null);
  }, []);
  function change(edit: Parameters<typeof reviseMatch>[2] | 'reset') {
    select(null);
    const changes =
      edit === 'reset' ? [] : reviseMatch(chapters, matches, edit);
    if (changes === matches.manual) return;
    const recent = edit !== 'reset' && 'left' in edit ? edit : null;
    const message = recent
      ? conflict(recent, true)
      : edit !== 'reset' && 'action' in edit && edit.action === 'unlink'
        ? t('已解除匹配：{name}').replace(
            '{name}',
            () => chapters[edit.side][edit.index].title,
          )
        : t('已恢复自动匹配');
    setHistory((prev) => [...prev.slice(-50), { changes, recent, message }]);
  }
  const undo = useCallback(() => {
    select(null);
    setHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, [select]);
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (!(event.target instanceof Element) || isCompositionKey(event)) return;
      const dialog = event.target.closest('.chapter-picker');
      if (!dialog || dialog.querySelector('[data-drag]')) return;
      if (event.key === 'Escape') {
        if (check) setCheck(null);
        else if (selected) select(null);
        // Let the focused search box clear its own filter before the dialog
        // handles an Escape that applies to the entire board.
        else if (event.target instanceof HTMLInputElement && event.target.value) return;
        else if (!board.current?.clearSearch()) return;
      } else if (
        !(event.target instanceof HTMLInputElement) &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'z'
      ) {
        if (canUndo && !check) undo();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  }, [selected, check, canUndo, select, undo]);
  function requestClose() {
    if (check) setCheck(null);
    else if (dirty) setCheck('leave');
    else close();
  }
  const connected = current && matches[current.side][current.index] >= 0;
  const status = selected
    ? t(selected.side === 'left' ? '请选择右栏章节' : '请选择左栏章节')
    : latest?.message || (current ? '' : t('选择两侧章节建立配对'));
  return (
    <DialogFrame
      title={t('章节配对')}
      headerActions={<output className="chapter-count">
        {t('{n} 对已匹配').replace('{n}', String(paired))}　·　{t('{n} 对手动').replace('{n}', String(explicit))}
      </output>}
      closeLabel={t('关闭')}
      onClose={requestClose}
      className="chapter-picker"
      actions={
        check ? (
          <>
            <output>{check === 'leave' ? t('匹配修改尚未应用') :
              t('恢复自动会改变 {n} 处关系').replace('{n}', String(matches.manual.length))}</output>
            <Button variant="outline" data-continue="" onClick={() => setCheck(null)}>
              {t('继续修改')}
            </Button>
            <Button variant="destructive" onClick={check === 'leave' ? close : () => change('reset')}>
              {t(check === 'leave' ? '放弃修改' : '确认恢复')}
            </Button>
          </>
        ) : (
          <>
            <div className="chapter-history">
            <Button variant="ghost" onClick={undo} disabled={!canUndo}>
              <MaloIcon name="undo" />
              {t('撤销')}
            </Button>
            <Button
              className="chapter-reset"
              variant="ghost"
              disabled={!matches.manual.length}
              title={t('将重置 {n} 项手动设置').replace(
                '{n}',
                String(matches.manual.length),
              )}
              onClick={() => setCheck('reset')}
            >
              {t('全部恢复自动')}
            </Button>
            </div>
            <div className="chapter-current">
              {connected && current && <Button variant="ghost" onClick={() => change({ ...current, action: 'unlink' })}>
                <MaloIcon name="unlinked" />{t('解除配对')}
              </Button>}
              {manual && current && <Button variant="ghost" onClick={() => change({ ...current, action: 'auto' })}>
                {t('本章恢复自动')}
              </Button>}
            </div>
            <Button variant="outline" onClick={requestClose}>
              {t('取消')}
            </Button>
            <Button onClick={() => apply(matches.manual, origin)}>
              {t(link.byChapter ? '应用' : '应用并按章节联动')}
            </Button>
          </>
        )
      }
    >
      <section className="chapter-editor" inert={!!check}>
        <p className="chapter-instructions">
          {t('拖动章节到另一侧，或依次点选两章')}
        </p>
        <ChapterBoard
          ref={board}
          chapters={chapters}
          names={names}
          activeSide={origin.side}
          initialRows={initialRows}
          matches={matches}
          selected={selected}
          recent={latest?.recent ?? null}
          t={t}
          onPair={change}
          onSelect={select}
          onUnlink={(item) => change({ ...item, action: 'unlink' })}
          conflict={conflict}
        />
        <div className="chapter-feedback" ref={controls}>
          <output title={status}>{status}</output>
        </div>
      </section>
    </DialogFrame>
  );
}
