import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { SourceFindAdapter } from '@/components/workspace-find-types';
import type { WorkspaceFindSession } from './use-workspace-find-session';
import { findAdapterKey, findViewId, type WorkspaceFindAdapters } from './use-workspace-find-adapters';
import type { WorkspaceFindLibrary } from './use-workspace-find-library';
import type { WorkspaceFindNavigation } from './use-workspace-find-navigation';

// Keyboard routing and floating geometry use live session refs without replacing the input.
export function useWorkspaceFindInteractions(
  state: WorkspaceFindSession,
  registry: WorkspaceFindAdapters,
  libraryState: WorkspaceFindLibrary,
  navigation: WorkspaceFindNavigation,
  query: string,
  floating: boolean,
) {
  const { expanded, menu, setMenu, active, open, close, libraryInput } = state;
  const { adapters } = registry;
  const { library } = libraryState;
  const { navigate } = navigation;
  const barRoot = useRef<HTMLDivElement>(null),
    barContent = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = barContent.current;
    const bar = barRoot.current;
    const anchor = document.querySelector<HTMLButtonElement>('[data-find-side="' + state.side + '"]');
    if (!bar || !element || !expanded || !floating || library) return;
    const pane = anchor?.closest('.compare-pane,.reading-stage') ?? document.querySelector('.reading-stage');
    const tools = document.querySelector('.malo-tools');
    const pair = tools?.querySelector('.malo-pair');
    const foot = anchor?.closest('footer');
    if (!pane || !tools) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      const paper = pane.getBoundingClientRect(), row = tools.getBoundingClientRect();
      const borrowed = paper.width < 345 || paper.height < 175;
      const edge = pair?.getBoundingClientRect().left ?? row.right;
      const single = state.side === 'single';
      const width = borrowed ? Math.max(0, edge - row.left - 5)
        : Math.min(534, Math.max(0,paper.width - (single ? 28 : 18)));
      const left = borrowed ? row.left : paper.left + (single ? 14 : 9);
      const top = borrowed ? row.y + (row.height - 38) / 2 :
        (foot?.getBoundingClientRect().top ?? paper.bottom) - 58;
      bar.dataset.borrowed = String(borrowed);
      bar.dataset.density = width >= 484 ? 'full' : width >= 400 ? 'medium' : 'narrow';
      element.style.setProperty('--find-float-width', width+'px');
      element.style.setProperty('--find-float-left', left+'px');
      element.style.setProperty('--find-float-top', top+'px');
      element.style.setProperty('--find-float-height', Math.max(38,innerHeight-top-8)+'px');
      const commands = tools.querySelectorAll<HTMLElement>(':scope > :not(.malo-pair)');
      for (const group of commands) group.inert = borrowed;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    place();
    window.addEventListener('resize',schedule);
    const observer = new ResizeObserver(schedule);
    for (const node of [tools,pair,pane,foot]) if(node) observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize',schedule);
      observer.disconnect();
      delete bar.dataset.borrowed;
      delete bar.dataset.density;
      for (const group of tools.querySelectorAll<HTMLElement>(':scope > [inert]')) group.inert = false;
    };
  }, [expanded, floating, library, state.side, state.focusedId, state.viewId]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented || isCompositionKey(event) ||
        document.querySelector('dialog:modal:not(.library-content-search)')
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        if (library) {
          libraryInput.current?.focus();
          libraryInput.current?.select();
          return;
        }
        if (barRoot.current?.inert) return;
        const source = target?.closest<HTMLElement>('[data-source-document]');
        const pane = target?.closest<HTMLElement>('[data-find-document]');
        const id =
          source?.dataset.sourceDocument ??
          pane?.dataset.findDocument ??
          active.current.focusedId;
        const range = window.getSelection();
        const selection = target?.closest('.compact-find')
          ? undefined
          : source
            ? (
                adapters.get(findAdapterKey(id, findViewId(source), 'source')) as SourceFindAdapter | undefined
              )?.selection()
            : !pane || (pane.contains(range?.anchorNode ?? null) && pane.contains(range?.focusNode ?? null))
              ? range?.toString()
              : undefined;
        // Returning focus to the other pane's article would enter that pane
        // for keyboard input. Its own find button keeps the search local.
        const borrowed = pane?.matches('.compare-pane[data-active="false"]') && target?.matches('article.markdown-body')
          ? pane.querySelector<HTMLElement>('[data-find-side]') : null;
        open(
          id,
          source
            ? 'source'
            : (target?.closest('.structured-original-pane') || document.querySelector('.structured-proofreading-workspace[data-mode=original]')) ? 'original' : target?.closest('.reader-scroll,.ProseMirror')
              ? 'body'
              : undefined,
          selection,
          borrowed ?? (target instanceof HTMLElement ? target : undefined),
        );
        return;
      }
      if (event.key !== 'Escape' || (!library && barRoot.current?.inert) ||
          document.querySelector('[popover="auto"]:popover-open')) return;
      if (menu) {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
        requestAnimationFrame(() =>
          document
            .getElementById(
              library
                ? menu === 'object'
                  ? 'library-find-object'
                  : 'library-find-options'
                : menu === 'options'
                  ? 'workspace-find-options'
                  : menu === 'scope'
                    ? 'workspace-find-scope'
                    : menu === 'replace'
                      ? 'workspace-find-replace'
                      : 'workspace-find-count',
            )
            ?.focus({ preventScroll: true }),
        );
        return;
      }
      if (
        !library &&
        active.current.expanded &&
        !document.querySelector('[popover]:popover-open') &&
        // A nonmodal outline can stay open alongside the active find field.
        (barContent.current?.contains(target) || !document.querySelector('.floating-panel[open]'))
      ) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    document.addEventListener('keydown', keydown, true);
    return () => document.removeEventListener('keydown', keydown, true);
  }, [open, close, library, menu, adapters, active, libraryInput, setMenu]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isCompositionKey(event) ||
        library ||
        document.querySelector('dialog:modal')
      )
        return;
      if (
        event.key === 'F3' ||
        ((event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          event.key.toLowerCase() === 'g')
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (barRoot.current?.inert) return;
        if (!expanded || !query) open();
        else navigate(event.shiftKey ? -1 : 1);
      }
    };
    document.addEventListener('keydown', keys, true);
    return () => document.removeEventListener('keydown', keys, true);
  });

  return { barRoot, barContent };
}
