import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { GripVertical } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { ToolButton } from './operation-hint';
import { dismissTransientMenus } from '@/lib/dialog-focus';
import { enablePanelAdjustment, placePanel } from '@/lib/floating-panel-geometry';

// An exiting dialog may retain a painted box after it has released focus.
function canRestoreFocus(target: HTMLElement | null): target is HTMLElement {
  return !!target?.isConnected && target !== document.body &&
    !target.closest('dialog:not([open]),[inert],[hidden]') && target.getClientRects().length > 0;
}

/** Anchored utility window. Only containers too small for the utility use a modal boundary. */
export function FloatingPanel({ id, open, onClose, title, subtitle, headerActions, children, side = 'right', width = 285,
  maxHeight = 610, railOffset = 0, anchorId, scopeRef, className = '', hideHeader = false, closeLabel = '关闭', modalBelow = 0, onAfterClose, placement = 'vertical', dismissOnInteractOutside = false, adjustable, anchorSnapshot,
}: {
  id?: string; open: boolean; onClose: () => void; title: ReactNode; subtitle?: string; headerActions?: ReactNode; children: ReactNode;
  side?: 'left' | 'right' | 'center'; railOffset?: number; width?: number; maxHeight?: number; anchorId?: string;
  scopeRef?: RefObject<HTMLElement | null>; className?: string; hideHeader?: boolean; closeLabel?: string; modalBelow?: number;
  onAfterClose?: () => void;
  placement?: 'vertical' | 'inline' | 'avoid-selection' | 'document-side' | 'attached' | 'thread';
  dismissOnInteractOutside?: boolean;
  adjustable?: {move:string;resize:string};
  anchorSnapshot?: DOMRect;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const manual = useRef<ReturnType<typeof placePanel> | null>(null);
  const canAdjust=!!adjustable;
  useLayoutEffect(()=>{manual.current=null;},[anchorId,anchorSnapshot]);
  useEffect(()=>{
    if(open && canAdjust && dialog.current) return enablePanelAdjustment(dialog.current,rect=>{manual.current=rect;});
  },[open,canAdjust]);
  const generated = useId();
  const titleId = `${id ?? generated}-title`;
  const close = useRef(onClose);
  const afterClose = useRef(onAfterClose);
  const previousFocus = useRef<HTMLElement | null>(null);
  const hasOpened = useRef(false);
  const restoreFocus = useCallback(() => {
    const anchor = anchorId ? document.getElementById(anchorId) : null;
    if (canRestoreFocus(anchor)) anchor.focus({ preventScroll: true });
    else if (canRestoreFocus(previousFocus.current)) previousFocus.current.focus({ preventScroll: true });
  }, [anchorId]);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => { afterClose.current = onAfterClose; }, [onAfterClose]);
  useLayoutEffect(() => {
    const element = dialog.current!;
    const keyboardOpening = element.closest<HTMLElement>('.reader-shell')?.dataset.input === 'keyboard';
    element.dataset.instant = String(keyboardOpening);
    if (!open) {
      if (element.open) element.close();
      // The native dialog releases input/focus immediately. Keep its contents
      // unchanged until the CSS exit is actually finished, including rapid
      // reversal and reduced motion; no duration guess or permanent mounting.
      let cancelled = false;
      const finish = () => { if (!cancelled && !element.open) afterClose.current?.(); };
      // A newly mounted, closed utility has no exit to wait for. Querying its
      // animations would flush styles for the freshly mounted reading panes.
      const animations = hasOpened.current ? element.getAnimations() : [];
      if (animations.length) void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
      else finish();
      return () => { cancelled = true; };
    }
    hasOpened.current = true;
    if (!element.contains(document.activeElement)) previousFocus.current = document.activeElement as HTMLElement | null;
    const commandRows = [...(scopeRef?.current ?? element.closest('.reader-shell'))?.querySelectorAll<HTMLElement>('.editor-command-row') ?? []].filter(row => !element.contains(row));
    let frame = 0;
    const place = () => {
      frame = 0;
      const trigger = anchorId ? document.getElementById(anchorId) : null;
      const rail = placement === 'inline' ? trigger?.closest('.chapter-rail')?.getBoundingClientRect() : undefined;
      const liveAnchor=trigger?.getBoundingClientRect();
      const anchor = anchorSnapshot ?? (liveAnchor?.width ? liveAnchor : undefined);
      const scope = scopeRef?.current?.getBoundingClientRect();
      const availableWidth = scope ? Math.min(innerWidth - 32, scope.width - 16) : innerWidth - 32;
      const desk = placement==='document-side'? element.closest('.reader-shell')?.querySelector('.malo-paper')?.getBoundingClientRect():undefined;
      const attached = placement === 'attached' ? scope : undefined;
      const thread = placement === 'thread';
      // The thread hangs beside the page. Its heading stays put as replies grow,
      // and even a tall thread leaves this pane's reading controls available.
      const footer = thread ? scopeRef?.current?.querySelector('.reading-status-bar') : null;
      const threadBottom = Math.min(footer?.getBoundingClientRect().top || scope?.bottom || innerHeight, innerHeight - 8) - 8;
      const modal = !attached && ((thread && availableWidth < 638) || (desk && desk.width<802) || innerWidth < modalBelow || availableWidth < Math.min(width, 240) ||
        (!!anchor && placement === 'inline' && Math.max(anchor.left - (scope?.left ?? 0), (scope?.right ?? innerWidth) - anchor.right) < 248));
      const scopeLeft = !modal && scope ? Math.max(16, scope.left + 8) : 16;
      const scopeRight = !modal && scope ? Math.min(innerWidth - 16, scope.right - 8) : innerWidth - 16;
      const avoidSelection = !modal && placement === 'avoid-selection' && !!anchor;
      const leftSpace = anchor ? anchor.left - scopeLeft - 8 : 0;
      const rightSpace = anchor ? scopeRight - anchor.right - 8 : 0;
      const spaceBeside = Math.max(leftSpace, rightSpace);
      const beside = avoidSelection && spaceBeside >= 320;
      const inlineSpace = placement === 'inline' && anchor && !modal ? spaceBeside : Infinity;
      const panelWidth = attached?.width ?? Math.min(width, modal ? innerWidth - 32 : availableWidth, beside ? spaceBeside : inlineSpace);
      const commandBottom = commandRows.reduce((bottom, row) => row.getClientRects().length ? Math.max(bottom, row.getBoundingClientRect().bottom + 8) : bottom, 0);
      const moreSpaceAbove = anchor && anchor.top - Math.max(47,commandBottom) > innerHeight - 16 - anchor.bottom;
      const above = attached ? attached.top > innerHeight - attached.bottom : !!anchor && !beside && (avoidSelection ? moreSpaceAbove : anchor.top > innerHeight * .65);
      element.style.transformOrigin = modal ? 'center' : `${above ? 'bottom' : 'top'} ${side === 'center' ? 'center' : side}`;
      const minimumTop = Math.max(47, commandBottom, thread && !modal ? (scope?.top ?? 0)+8 : 0);
      const available = attached
        ? (above ? attached.top - minimumTop : innerHeight - attached.bottom - 8)
        : above && !modal ? anchor!.top - minimumTop - 8 : thread && !modal && scope
          ? threadBottom - minimumTop : innerHeight - minimumTop - 16;
      if(!canAdjust || modal || !manual.current) {
        element.style.height='';
        element.style.width = `${panelWidth}px`;
        element.style.maxHeight = `${Math.max(80, Math.min(maxHeight, available))}px`;
      }
      if (element.open && element.matches(':modal') !== modal) element.close();
      element.dataset.modal = String(modal);
      if (!element.open) {
        if (modal) { dismissTransientMenus(); element.showModal(); } else element.show();
        // Opening by pointer never steals the caret from an active document.
        if (!modal && !keyboardOpening && previousFocus.current?.isConnected && !canAdjust) {
          previousFocus.current.focus({ preventScroll: true });
        }
      }
      if (attached) {
        element.dataset.side = above ? 'top' : 'bottom';
        element.style.left = attached.left + 'px';
        element.style.top = (above ? attached.top - element.offsetHeight + 1 : attached.bottom - 1) + 'px';
        return;
      }
      if(placement==='document-side'&&desk&&scope&&!modal){
        const height=Math.max(1,scope.height-27);
        Object.assign(element.style,{left:(scope.right+1)+'px',top:(scope.top+13)+'px',
          width:Math.max(1,desk.right-scope.right-15)+'px',height:height+'px',maxHeight:height+'px',transformOrigin:'right center'});
        return;
      }
      // Measure the actual open content, not its maximum. A short bookmark
      // card should stay next to its footer button instead of floating far up.
      if(canAdjust && !modal && manual.current) {placePanel(element,manual.current);return;}
      const height = element.offsetHeight;
      const inline = !modal && (placement === 'inline' || beside) && !!anchor;
      const preferredTop = thread && scope
        ? Math.min(scope.top + 157, threadBottom - height)
        : inline ? (rail ? rail.top + (rail.height-height)/2 + railOffset : anchor!.top - 24) : above ? anchor!.top - height - 8 : anchor ? anchor.bottom + 8 : 107;
      const top = modal ? Math.max(47, (innerHeight - height) / 2) : Math.max(minimumTop, Math.min(preferredTop, innerHeight - height - 16));
      let left = modal ? (innerWidth - panelWidth) / 2 : side === 'center' && anchor ? anchor.left + (anchor.width - panelWidth) / 2
        : side === 'left' ? anchor?.left ?? 25 : (anchor?.right ?? scope?.right ?? innerWidth - 25) - panelWidth;
      if (thread && scope && !modal) left = scope.right - panelWidth - 25;
      if (inline) {
        const toRight = anchor!.right + 8;
        left = toRight + panelWidth <= scopeRight ? toRight : anchor!.left - panelWidth - 8;
        element.style.transformOrigin = `${left >= anchor!.right ? 'left' : 'right'} center`;
      }
      element.dataset.side = modal ? 'center' : inline ? (left >= anchor!.right ? 'right' : 'left') : above ? 'top' : 'bottom';
      element.style.left = `${Math.max(scopeLeft, Math.min(left, scopeRight - panelWidth))}px`;
      element.style.top = `${top}px`;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    place();
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    if (placement === 'thread') {
      const footer = scopeRef?.current?.querySelector('.reading-status-bar');
      if (footer) observer.observe(footer);
    }
    const anchorContainer = (anchorId ? document.getElementById(anchorId) : null)?.closest('dialog');
    if (anchorContainer && anchorContainer !== element) observer.observe(anchorContainer);
    if (scopeRef?.current) observer.observe(scopeRef.current);
    commandRows.forEach(row => observer.observe(row));
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
    };
  }, [open, anchorId, side, width, maxHeight, railOffset, scopeRef, modalBelow, placement, canAdjust,anchorSnapshot]);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      const element = dialog.current;
      if (event.key !== 'Escape' || isCompositionKey(event) || event.defaultPrevented || !element?.open) return;
      // Clearing a filter or closing search can return focus here while Escape is held.
      if (event.repeat) {
        if (element.contains(document.activeElement)) event.preventDefault();
        return;
      }
      if (element.matches(':modal')) return;
      if (document.querySelector('dialog:modal, [popover]:popover-open:not(.reader-shell[data-question-foreground] .selection-bubble)')) return;
      if (!element.contains(document.activeElement) && document.activeElement !== previousFocus.current) return;
      event.preventDefault(); event.stopPropagation(); close.current();
      const returnTarget = previousFocus.current;
      if (canRestoreFocus(returnTarget)) returnTarget.focus({ preventScroll: true });
      else restoreFocus();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [open, restoreFocus]);
  useEffect(() => {
    if (!open) return;
    let start: { x: number; y: number } | null = null;
    const outside = (event: MouseEvent | PointerEvent) => {
      const element = dialog.current;
      const target = event.target instanceof Element ? event.target : null;
      if (!element?.open || !target || event.button !== 0 || (placement==='document-side' && !element.matches(':modal'))) return false;
      const modal = document.querySelector('dialog:modal');
      // A nested menu or task owns the first dismissal; never discard its input.
      if ((modal && modal !== element && !modal.contains(element)) || document.querySelector('[popover="auto"]:popover-open')) return false;
      if (target === element) {
        const rect = element.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      }
      if (element.contains(target) || (anchorId && document.getElementById(anchorId)?.contains(target))) return false;
      if (element.id && target.closest('[aria-controls]')?.getAttribute('aria-controls') === element.id) return false;
      if (target.closest('.selection-bubble,[data-panel-adjust]')) return false;
      return dismissOnInteractOutside || !target.closest('.floating-panel,button,a,input,textarea,select,[contenteditable=true],[role=button],[role=menu],[role=separator],[role=slider]');
    };
    const down = (event: PointerEvent) => { start = outside(event) ? { x: event.clientX, y: event.clientY } : null; };
    const cancel = () => { start = null; };
    const click = (event: MouseEvent) => {
      const point = start; start = null;
      if (!point || Math.hypot(event.clientX - point.x, event.clientY - point.y) > 6 || !outside(event)) return;
      const wasModal = dialog.current?.matches(':modal');
      if (wasModal) dialog.current?.close();
      close.current();
      if (wasModal) requestAnimationFrame(restoreFocus);
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('click', click, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('click', click, true);
    };
  }, [open, anchorId, restoreFocus, dismissOnInteractOutside, canAdjust, placement]);
  const closeButton=<ToolButton label={closeLabel} onClick={() => { close.current(); requestAnimationFrame(restoreFocus); }}><MaloIcon name="close" /></ToolButton>;
  return <dialog ref={dialog} id={id} className={`floating-panel ${className}`} aria-labelledby={titleId} inert={!open}
    onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); event.stopPropagation(); close.current(); requestAnimationFrame(restoreFocus); }}>
    <header className={`floating-panel-head${hideHeader ? ' floating-panel-head-compact' : ''}`} data-panel-adjust={adjustable?'move':undefined}
      title={adjustable?.move}>
      <div><h2 id={titleId}>{title}</h2>{subtitle && <p title={subtitle}>{subtitle}</p>}</div>
      {headerActions}
      {adjustable ? <div className="floating-panel-head-actions">
        <button type="button" className="ai-panel-move" data-panel-move data-panel-adjust="move" aria-label={adjustable.move} title={adjustable.move}><GripVertical size={16}/></button>
        {closeButton}
      </div> : closeButton}
    </header>
    <div className="floating-panel-content">{children}</div>
    {adjustable && ['n','ne','e','se','s','sw','w','nw'].map(edge=>
      edge==='se' ? <button key={edge} type="button" data-panel-adjust="resize" data-panel-resize={edge} className="ai-resize-handle" aria-label={adjustable.resize} title={adjustable.resize}/>
      : <span key={edge} aria-hidden="true" data-panel-adjust="resize" data-panel-resize={edge} className="ai-resize-handle"/>)}
  </dialog>;
}
