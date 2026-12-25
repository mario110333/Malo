import { isCompositionKey } from './keyboard-composition';

/** Close ephemeral menus without changing persistent manual popovers or focus. */
export function dismissTransientMenus(): void {
  document.querySelectorAll<HTMLElement>('[popover="auto"]:popover-open')
    .forEach(popover => popover.hidePopover());
}

// Chromium can send Tab from the last control to browser chrome. Only handle
// the two boundaries, leaving normal navigation inside a dialog to the browser.
function modalTabEdge(dialog: HTMLDialogElement, end: boolean): HTMLElement | null {
  const controls = dialog.querySelectorAll<HTMLElement>(
    'button, input, textarea, select, a[href], summary, iframe, [tabindex], [contenteditable], audio[controls], video[controls]',
  );
  for (let n = 0; n < controls.length; n++) {
    const node = controls[end ? controls.length - n - 1 : n];
    if (node.tabIndex < 0 || node.matches(':disabled') || node.closest('[inert]') ||
        node.closest('dialog') !== dialog || !node.getClientRects().length || getComputedStyle(node).visibility !== 'visible') continue;
    if (node instanceof HTMLInputElement && node.type === 'radio' && node.name && !node.checked &&
        [...dialog.querySelectorAll<HTMLInputElement>('input[type=radio]:checked')]
          .some(other => other.form === node.form && other.name === node.name)) continue;
    return node;
  }
  return null;
}

/** Open an app modal after dismissing transient menus, and restore a visible focus target. */
export function openTaskModal(element: HTMLDialogElement, dismissOnBackdrop = true): () => void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // A menu item may remain focused after its popover has already begun closing.
  const parentPopover = active?.closest<HTMLElement>('[popover="auto"]');
  const trigger = parentPopover?.id
    ? [...document.querySelectorAll<HTMLElement>('[popovertarget]')]
        .find(node => node.getAttribute('popovertarget') === parentPopover.id)
    : null;
  const restore = trigger ?? (parentPopover ? null : active);

  // Only auto popovers are transient menus. Manual popovers include pinned tools
  // and document panels whose visibility is user state and must be preserved.
  dismissTransientMenus();
  element.showModal();
  const wrapTab = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.altKey || event.metaKey || event.ctrlKey ||
        event.defaultPrevented || isCompositionKey(event) || !(event.target instanceof Element) ||
        event.target !== document.activeElement || event.target.closest('dialog:modal') !== element ||
        event.target.closest('[popover]:popover-open')) return;
    const edge = modalTabEdge(element, !event.shiftKey);
    if (edge && edge !== event.target) return;
    event.preventDefault();
    modalTabEdge(element, event.shiftKey)?.focus();
  };
  document.addEventListener('keydown', wrapTab);
  // Route a genuine backdrop click through the existing Escape/cancel path.
  // Forms in a write operation already guard that path, including "save on close".
  let start: {x:number;y:number} | null = null;
  const backdrop=(event:MouseEvent)=>{
    if(!dismissOnBackdrop || event.target!==element || event.button!==0) return false;
    const rect=element.getBoundingClientRect();
    return event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom;
  };
  const down=(event:PointerEvent)=>{start=backdrop(event)?{x:event.clientX,y:event.clientY}:null;};
  const cancel=()=>{start=null;};
  const click=(event:MouseEvent)=>{
    const point=start;start=null;
    if(point && backdrop(event) && Math.hypot(point.x-event.clientX,point.y-event.clientY)<6) {
      event.stopPropagation();
      element.dispatchEvent(new Event('cancel',{cancelable:true}));
    }
  };
  element.addEventListener('pointerdown',down);
  element.addEventListener('pointercancel',cancel);
  element.addEventListener('click',click);

  return () => {
    document.removeEventListener('keydown', wrapTab);
    element.removeEventListener('pointerdown',down);
    element.removeEventListener('pointercancel',cancel);
    element.removeEventListener('click',click);
    if (element.open) element.close();
    if (restore?.isConnected && restore.getClientRects().length) {
      restore.focus({ preventScroll: true });
    }
    // A resumed task may have removed its own return button on completion.
    if (document.activeElement === document.body) {
      const parent = document.querySelector<HTMLDialogElement>('dialog:modal');
      const fallback = parent ? modalTabEdge(parent, false) :
        document.querySelector<HTMLElement>('.malo-tab[data-joined=true] [role=tab]') ??
        document.querySelector<HTMLElement>('.malo-brand .action-menu > button');
      fallback?.focus({ preventScroll: true });
    }
  };
}
