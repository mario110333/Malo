import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { MenuItem } from './workspace-controls';
import '../app/cascading-menu.css';

/** A DOM-nested native popover keeps the parent menu in the same top-layer chain. */
export function CascadingMenu({ label, children, icon, detail, width=180 }: {
  label:string; children:ReactNode; icon?:ReactNode; detail?:string; width?:number;
}) {
  'use no memo';
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const focusOnOpen = useRef(false);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trigger = () => root.current?.querySelector<HTMLButtonElement>(':scope > .menu-command');
  const cancelLeave = () => clearTimeout(leaving.current);
  const close = (returnFocus = false) => {
    cancelLeave();
    popup.current?.hidePopover();
    setOpen(false);
    if (returnFocus) trigger()?.focus({ preventScroll: true });
  };
  const show = (focus = false) => {
    cancelLeave();
    if (focus && popup.current) {
      // A pointer may have opened the child on hover. Native light-dismiss
      // then hides it on pointerup on the parent, just before this click.
      if (!popup.current.matches(':popover-open')) popup.current.showPopover();
      popup.current.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
    }
    focusOnOpen.current = focus;
    setOpen(true);
  };
  useEffect(() => () => clearTimeout(leaving.current), []);
  useLayoutEffect(() => {
    const node = popup.current;
    if (!open || !node) return;
    node.showPopover();
    const position = () => {
      const anchor = trigger()?.getBoundingClientRect();
      if (!anchor) return;
      const parent = root.current?.closest<HTMLElement>('[role="menu"]')?.getBoundingClientRect();
      if (!parent) return;
      const right = innerWidth - parent.right - 12;
      const left = parent.left - 12;
      const side = right >= width || right >= left ? 'right' : 'left';
      const available = Math.max(0, side === 'right' ? right : left);
      // Extremely narrow windows keep both levels visible by shrinking the child.
      node.style.width = `${Math.min(width, Math.max(112, available))}px`;
      const x = side === 'right' ? parent.right + 4 : parent.left - node.offsetWidth - 4;
      node.style.left = `${Math.max(8, Math.min(x, innerWidth - node.offsetWidth - 8))}px`;
      node.style.top = `${Math.max(8, Math.min(anchor.top - 6, innerHeight - node.offsetHeight - 8))}px`;
      node.dataset.side = side;
    };
    position();
    if (focusOnOpen.current) node.querySelector<HTMLButtonElement>('button')?.focus();
    let frame = 0;
    const reposition = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; position(); });
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open,width]);

  return <div ref={root} className="cascading-menu"
    onPointerEnter={cancelLeave}
    onPointerLeave={() => {
      leaving.current = setTimeout(() => {
        if (!popup.current?.contains(document.activeElement)) close();
      }, 180);
    }}
    onBlur={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
    }}>
    <MenuItem aria-haspopup="menu" aria-expanded={open} aria-controls={id}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }}
      onClick={() => show(true)}
      onKeyDown={event => {
        if (isCompositionKey(event.nativeEvent)) return;
        if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); show(true); }
      }}>
      {icon}{label}{detail && <small>{detail}</small>}<ChevronRight className="cascading-menu-arrow" aria-hidden="true" />
    </MenuItem>
    {open && <div id={id} ref={popup} popover="auto" role="menu" aria-label={label} tabIndex={-1}
      className="action-menu-popup cascading-menu-popup"
      onPointerEnter={cancelLeave}
      onToggle={event => { if (event.newState === 'closed' && !event.currentTarget.matches(':popover-open')) { cancelLeave(); setOpen(false); } }}
      onKeyDown={event => {
        if (isCompositionKey(event.nativeEvent)) return;
        if (['Escape', 'ArrowLeft'].includes(event.key)) {
          event.preventDefault(); event.stopPropagation(); close(true); return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (at + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[index]?.focus();
      }}>
      {children}
    </div>}
  </div>;
}
