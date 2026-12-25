import { isCompositionKey } from '@/lib/keyboard-composition';
import { selectedArea, placeAtSelection } from '@/lib/selection-placement';
import { selectReadingRange } from '@/lib/reading-selection';
import { positionMenu } from '@/lib/layer-motion';
import { SPLIT_MIN, SPLIT_MAX } from '@/lib/layout-limits';
import { READING_DIVIDER_HIT_WIDTH, dragRatio, keyboardRatio } from '@/lib/workspace-geometry';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useId,
  type ReactNode,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ButtonHTMLAttributes,
} from 'react';
import { useSelectionTools } from './selection-context';
import { MaloIcon } from './malo-icon';
import { OperationHint } from './operation-hint';
import { documentDragClickSuppressed } from '@/lib/document-drag';

/** Menu commands keep one typography/state contract, independent of toolbar size. */
export function MenuItem({ children, className = '', label, reason, disabled, onClick,
  variant: _variant, size: _size, checked, shortcut, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label?: string; reason?: string; variant?: string; size?: string;
  checked?: boolean; shortcut?: string;
}) {
  const selected = checked ?? props['aria-checked'] ?? props['aria-pressed'];
  const isSelected = selected === true || selected === 'true';
  return <OperationHint label={disabled && reason ? reason : label ?? props.title ?? ''}>
    <button type="button" {...props} className={`menu-command ${className}`}
      role={props.role ?? (selected === undefined ? 'menuitem' : 'menuitemcheckbox')}
      aria-label={props['aria-label'] ?? label} aria-checked={selected === undefined ? undefined : selected === 'mixed' ? 'mixed' : isSelected}
      aria-disabled={disabled || props['aria-disabled'] || undefined}
      onMouseDown={event => { if (!props.draggable) event.preventDefault(); props.onMouseDown?.(event); }}
      onClick={event => {
        if (props.draggable && documentDragClickSuppressed()) { event.preventDefault(); event.stopPropagation(); return; }
        if (disabled || props['aria-disabled'] === true) { event.preventDefault(); event.stopPropagation(); return; }
        onClick?.(event);
      }}>
      <span className="menu-command-label">{children}</span>
      {selected !== undefined && <span className="menu-command-check" aria-hidden="true">{isSelected ? '✓' : selected === 'mixed' ? '–' : ''}</span>}
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  </OperationHint>;
}

export function navigateCommandMenu(event:ReactKeyboardEvent<HTMLElement>, close:()=>void) {
  if (isCompositionKey(event.nativeEvent)) return;
  if (event.key === 'Escape' || (event.key === 'ArrowLeft' &&
      !((event.target as Element).closest('input,textarea,select,[role=grid]')) && event.currentTarget.parentElement?.closest('[role=menu]'))) {
    event.stopPropagation();
    event.preventDefault();
    close();
    return;
  }
  const target = event.target as Element;
  if (event.defaultPrevented && !target.closest('[aria-disabled="true"]') ||
      target.closest('input,textarea,select,[role="grid"]')) return;
  if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
  event.preventDefault();
  const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled],[data-menu-auxiliary],[tabindex="-1"])')]
    .filter(button=>button.closest('[role=menu]')===event.currentTarget);
  event.stopPropagation();
  if (!buttons.length) return;
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
    (index+(event.key === 'ArrowUp' ? -1 : 1)+buttons.length)%buttons.length;
  buttons[next].focus();
}

export function ActionMenu({
  label,
  icon,
  children,
  displayLabel,
  align, gap,
  closeOnSelect = true,
  onOpen,
  triggerTitle,
  hint,
  focusCurrent,
  returnFocus,
  disabled = false,
  preserveScroll = false,
  className = '',
  chevron = true,
}: {
  className?: string;
  chevron?: boolean | ReactElement;
  label: string;
  icon: ReactNode;
  children: ReactNode;
  displayLabel?: ReactNode;
  align?: 'start'|'end'|'center';
  gap?: number;
  closeOnSelect?: boolean;
  onOpen?: () => void;
  triggerTitle?: string;
  hint?: ReactNode;
  focusCurrent?: boolean;
  returnFocus?: () => HTMLElement | null;
  disabled?: boolean;
  preserveScroll?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    popup = useRef<HTMLDivElement>(null);
  const stopPositioning = useRef<(() => void) | null>(null);
  const hasOpened = useRef(false);
  useEffect(() => () => stopPositioning.current?.(), []);
  const id = useId();
  const dismiss = () => {
    popup.current?.hidePopover();
    (returnFocus?.() ?? trigger.current)?.focus({preventScroll:true});
  };
  return (
    <div className={`action-menu ${className}`}>
      <OperationHint label={triggerTitle ?? label} detail={hint}>
        <button
          type="button"
          disabled={disabled}
          ref={trigger}
          popoverTarget={id}
          aria-label={label}
          title={triggerTitle}
          aria-expanded={false}
          aria-haspopup="menu"
          data-icon-only={displayLabel === '' || undefined}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'ArrowDown' || (event.key === 'ArrowRight' && trigger.current?.closest('[role=menu]'))) {
              event.preventDefault();
              event.stopPropagation();
              if (!popup.current?.matches(':popover-open'))
                trigger.current?.click();
              const current = focusCurrent && popup.current?.querySelector<HTMLElement>('[aria-current="location"]');
              if (current) current.focus();
              else popup.current
                ?.querySelector<HTMLElement>('[role=grid], button:not([disabled],[data-menu-auxiliary],[tabindex="-1"])')
                ?.focus();
            }
          }}
        >
          {icon}
          <span className="action-menu-label">{displayLabel ?? label}</span>
          {chevron === true ? <MaloIcon name="appMenu" /> : chevron}
        </button>
      </OperationHint>
      <div
        id={id}
        ref={popup}
        popover="auto"
        tabIndex={-1}
        className="action-menu-popup" data-align={align} data-gap={gap}
        role="menu"
        data-document-drag-scroll={preserveScroll || undefined}
        aria-label={label}
        onToggle={() => {
          const menu = popup.current!;
          const open = menu.matches(':popover-open');
          stopPositioning.current?.();
          stopPositioning.current = null;
          trigger.current?.setAttribute('aria-expanded', String(open));
          if (open) {
            onOpen?.();
            let frame = 0;
            const place = () => {
              frame = 0;
              if (!menu.matches(':popover-open') || !trigger.current) return;
              positionMenu(menu,trigger.current);
            };
            const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
            const observer = new ResizeObserver(schedule);
            observer.observe(menu);
            observer.observe(trigger.current!);
            const scope = trigger.current!.closest('.malo-titlebar, .reading-view-toolbar, .compare-pane, .editor-toolbar');
            if (scope) observer.observe(scope);
            // A side label can move the anchor without resizing either box.
            // Observe only the nearby command group, never document content.
            const commandGroup = trigger.current!.closest('.malo-tab-group, .malo-brand, .editor-toolbar, .reading-view-toolbar');
            const mutations = new MutationObserver(schedule);
            if (commandGroup) mutations.observe(commandGroup, { childList: true, characterData: true, subtree: true });
            window.addEventListener('resize', schedule, { passive: true });
            window.addEventListener('scroll', schedule, { passive: true, capture: true });
            stopPositioning.current = () => {
              observer.disconnect();
              mutations.disconnect();
              window.removeEventListener('resize', schedule);
              window.removeEventListener('scroll', schedule, true);
              cancelAnimationFrame(frame);
              frame = 0;
            };
            place();
            const current = menu.querySelector<HTMLElement>('[aria-current="location"]');
            if (focusCurrent && !menu.contains(document.activeElement))
              (current ?? menu).focus({preventScroll:true});
            if (!preserveScroll || !hasOpened.current)
              current?.scrollIntoView({block:focusCurrent ? 'center' : 'nearest'});
            hasOpened.current = true;
          }
        }}
        onClick={(event) => {
          if ((event.target as Element).closest('[data-menu-dismiss]')) {
            event.stopPropagation();
            dismiss();
            return;
          }
          if (
            closeOnSelect &&
            !(event.target as Element).closest(
              '[data-keep-open],[aria-disabled="true"],[aria-haspopup]',
            ) &&
            (event.target as Element).closest('button:not([disabled])')
          )
            popup.current?.hidePopover();
        }}
        onKeyDown={event => navigateCommandMenu(event, dismiss)}
      >
        {children}
      </div>
    </div>
  );
}

export function SplitDivider({
  value,
  onChange,
  label,
  horizontal = false,
  appearance = 'documents',
  reading = false,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  horizontal?: boolean;
  appearance?: 'source' | 'documents';
  reading?: boolean;
}) {
  const drag = useRef<{
    pointerId: number;
    start: number;
    span: number;
    originRatio: number;
    lastRatio: number;
  } | null>(null);
  const frame = useRef(0);
  const pendingValue = useRef<number | null>(null);
  const change = useRef(onChange);
  useLayoutEffect(() => { change.current = onChange; }, [onChange]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const flush = () => {
    cancelAnimationFrame(frame.current); frame.current = 0;
    const next = pendingValue.current;
    pendingValue.current = null;
    if (drag.current && next !== null && next !== drag.current.lastRatio) {
      drag.current.lastRatio = next;
      change.current(next);
    }
  };
  const coordinate = (event: ReactPointerEvent<HTMLDivElement>) =>
    horizontal ? event.clientY : event.clientX;
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // A cancel/lost capture event can carry a synthetic (0, 0). Commit only
    // the last real move in that case, without waiting for a queued frame.
    if (reading && event.type === 'pointerup') {
      pendingValue.current = dragRatio(current.originRatio, coordinate(event) - current.start, current.span);
    }
    flush();
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return (
    <div
      className={`split-divider${horizontal ? ' horizontal-divider' : ''}`}
      data-appearance={appearance}
      style={reading ? { width: READING_DIVIDER_HIT_WIDTH } : undefined}
      title={label}
      // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- The resizable separator needs pointer and keyboard handlers.
      role="separator"
      aria-label={label}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={SPLIT_MAX}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        const rect = event.currentTarget.parentElement!.getBoundingClientRect();
        const span = horizontal ? rect.height : rect.width;
        if (span <= 0) return;
        event.preventDefault();
        drag.current = {
          pointerId: event.pointerId,
          start: reading ? coordinate(event) : horizontal ? rect.top : rect.left,
          span,
          originRatio: reading ? value : 0,
          lastRatio: value,
        };
        event.currentTarget.dataset.dragging = 'true';
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        pendingValue.current = dragRatio(current.originRatio, coordinate(event) - current.start, current.span);
        if (!frame.current) frame.current = requestAnimationFrame(flush);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(50)}
      onKeyDown={(event) => {
        if (isCompositionKey(event.nativeEvent)) return;
        const next = keyboardRatio(value, event.key, horizontal);
        if (next !== null) {
          event.preventDefault();
          if (next !== value) onChange(next);
        }
      }}
    />
  );
}

type SelectionBubbleProps = {
  children: ReactNode;
  label: string;
  className?: string;
  retainedRange?: Range | null;
};

export function SelectionBubble(props:SelectionBubbleProps) {
  const mode=useSelectionTools();
  return mode==='drag'?null:<VisibleSelectionBubble {...props} automatic={mode==='auto'} />;
}

function VisibleSelectionBubble({children,label,className='',retainedRange,automatic}:SelectionBubbleProps & {automatic:boolean}) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element=popup.current!;
    let frame=0,shown=false, explicit=false, dismissed:Range|null=null;
    // A notice can resize the reading viewport without a scroll or window resize.
    // Share the bubble's observer only while this selection is on screen.
    let viewport:HTMLElement|undefined;
    const watchViewport=(view?:HTMLElement)=>{
      if(view===viewport)return;
      if(viewport)observer.unobserve(viewport);
      viewport=view;
      if(viewport)observer.observe(viewport);
    };
    const range=()=>{
      const selection=window.getSelection();
      return retainedRange??(selection?.rangeCount&&!selection.isCollapsed?selection.getRangeAt(0):null);
    };
    const hide=()=>{
      if(!shown)return;
      shown=false;
      watchViewport();
      element.dispatchEvent(new Event('selection-hidden'));
      element.querySelectorAll<HTMLElement>('[popover="auto"]:popover-open').forEach(child=>child.hidePopover());
      if(element.matches(':popover-open'))element.hidePopover();
    };
    const position=()=>{
      const current=range();
      if(dismissed && current && (current.startContainer!==dismissed.startContainer || current.startOffset!==dismissed.startOffset ||
          current.endContainer!==dismissed.endContainer || current.endOffset!==dismissed.endOffset))dismissed=null;
      const bounds=current && !dismissed && (automatic||explicit) && selectedArea(current,window.getSelection()?.direction==='backward');
      if(!bounds){hide();return;}
      if(!element.matches(':popover-open'))element.showPopover();
      shown=true;
      if(!placeAtSelection(element,bounds)){hide();return;}
      watchViewport(bounds.view);
      // A viewport change can move the trigger without resizing it. Place
      // open menus in parent-first order so nested commands follow the bar.
      for(const menu of element.querySelectorAll<HTMLElement>('[role="menu"]:popover-open')){
        const trigger=menu.previousElementSibling;
        if(trigger instanceof HTMLButtonElement)positionMenu(menu,trigger);
      }
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;position();});};
    const reveal=(event:MouseEvent|KeyboardEvent)=>{
      const current=range();
      if(!current || !current.commonAncestorContainer.isConnected ||
        !(event.target instanceof Element) || event.target.closest('input,textarea,dialog[open],.cm-content') ||
        document.querySelector('dialog:modal'))return;
      const article=(current.startContainer instanceof Element?current.startContainer:current.startContainer.parentElement)
        ?.closest('.markdown-body,.html-reader-body');
      if(!article || event instanceof MouseEvent && (!article.contains(event.target) ||
        !Array.from(current.getClientRects()).some(rect=>event.clientX>=rect.left&&event.clientX<=rect.right&&
          event.clientY>=rect.top&&event.clientY<=rect.bottom)))return;
      explicit=true;
      dismissed=null;
      position();
      if(!shown)return;
      event.preventDefault();event.stopImmediatePropagation();
      if(event instanceof KeyboardEvent)element.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
    };
    const keys=(event:KeyboardEvent)=>{
      if(isCompositionKey(event)||event.defaultPrevented)return;
      if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){reveal(event);return;}
      if(!shown||event.key!=='Escape'||document.querySelector('dialog[open]'))return;
      const child=[...element.querySelectorAll<HTMLElement>(':popover-open')].at(-1);
      if(child){
        if(child.matches('.annotation-color-menu'))child.parentElement?.querySelector('button')?.click();
        else child.hidePopover();
        child.parentElement?.querySelector('button')?.focus({preventScroll:true});
      }else{
        if(document.querySelector('[popover=auto]:popover-open,.floating-panel[open],.compact-find input:focus'))return;
        const current=range();
        dismissed=current?.cloneRange()??null;
        explicit=false;
        const restore=element.contains(document.activeElement);
        const backward=window.getSelection()?.direction==='backward';
        hide();
        if(restore && dismissed){
          const start=dismissed.startContainer;
          const parent=start instanceof Element?start:start.parentElement;
          const article=parent?.closest<HTMLElement>('.compare-pane article.markdown-body:not(.visual-document)');
          if(article){
            // Returning focus to the scroller would switch the active writing pane.
            if(document.activeElement instanceof HTMLElement && element.contains(document.activeElement))document.activeElement.blur();
            selectReadingRange(dismissed,{backward,focused:true},article);
          }else parent?.closest<HTMLElement>('.ProseMirror,.reader-scroll,.html-reader')?.focus({preventScroll:true});
        }
      }
      event.preventDefault();event.stopImmediatePropagation();
    };
    const down=(event:PointerEvent)=>{
      if(event.button!==0 || element.contains(event.target as Node))return;
      explicit=false;
      if(!automatic)hide();
    };
    const observer=new ResizeObserver(schedule);
    observer.observe(element);
    position();
    document.addEventListener('selectionchange',schedule);
    window.addEventListener('scroll',schedule,true);
    window.addEventListener('resize',schedule);
    window.addEventListener('keydown',keys,true);
    window.addEventListener('contextmenu',reveal,true);
    window.addEventListener('pointerdown',down,true);
    return ()=>{
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('selectionchange',schedule);
      window.removeEventListener('scroll',schedule,true);
      window.removeEventListener('resize',schedule);
      window.removeEventListener('keydown',keys,true);
      window.removeEventListener('contextmenu',reveal,true);
      window.removeEventListener('pointerdown',down,true);
      if(element.isConnected&&element.matches(':popover-open'))element.hidePopover();
    };
  },[retainedRange,automatic]);
  return <div ref={popup} popover="manual" className={`selection-bubble ${className}`} role="toolbar" tabIndex={-1} aria-label={label}
    onMouseDown={event=>{if((event.target as Element).closest('button'))event.preventDefault();}}>
    {children}
  </div>;
}
