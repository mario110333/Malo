import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { MaloIcon } from './malo-icon';

/** A tab is a file view. A visit is a precise reading position in one column.
 * Share the popup layout and keyboard handling, never the selection model. */
export function CaptionChoices({ title, count, close, children }: {
  title: string; count: number; close: string; children: () => ReactNode;
}) {
  return <>
    <div className="caption-choice-head">
      <strong>{title}</strong><span>{count}</span>
      <button type="button" aria-label={close + ' · ' + title} data-menu-dismiss data-menu-auxiliary>
        <MaloIcon name="close"/>
      </button>
    </div>
    <MenuRows className="caption-choices">{children}</MenuRows>
  </>;
}

export function MenuRows({className,children}: {className: string; children: () => ReactNode}) {
  const list = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const menu = list.current?.closest<HTMLElement>('[popover]');
    if (!menu) return;
    let live = true;
    // Keep large closed lists off the reading and input paths. Make
    // the real rows available before the first frame is placed or focused.
    const open = (event: Event) => {
      if ((event as ToggleEvent).newState === 'open') flushSync(() => setVisible(true));
    };
    const release = () => {
      if (live && !menu.matches(':popover-open')) setVisible(false);
    };
    const close = () => {
      if (menu.matches(':popover-open')) return;
      const exit = menu.getAnimations().find(animation => animation.id === 'malo-layer');
      if (exit) void exit.finished.then(release, release);
      else release();
    };
    menu.addEventListener('beforetoggle', open);
    menu.addEventListener('toggle', close);
    return () => {
      live = false;
      menu.removeEventListener('beforetoggle', open);
      menu.removeEventListener('toggle', close);
    };
  }, []);
  return <div className={className} ref={list}>{visible && children()}</div>;
}
