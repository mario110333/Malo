import { useEffect, useId, useRef, type ReactNode } from 'react';
import { MaloIcon } from './malo-icon';
import { Button } from './ui/button';
import { openTaskModal } from '@/lib/dialog-focus';
export function DialogFrame({
  title,
  children,
  actions,
  onClose,
  closeLabel,
  busy = false,
  className = '',
  initialFocus,
  dismissOnBackdrop = true,
  headerActions,
}: {
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  closeLabel: string;
  busy?: boolean;
  className?: string;
  initialFocus?: string;
  dismissOnBackdrop?: boolean;
  headerActions?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const element = dialog.current!;
    const cleanup = openTaskModal(element, dismissOnBackdrop);
    element.querySelector<HTMLElement>(initialFocus ?? '[data-dialog-close]')?.focus();
    return cleanup;
  }, [initialFocus,dismissOnBackdrop]);
  return (
    <dialog
      ref={dialog}
      className={`task-dialog ${className}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onClose();
      }}
    >
      <header className="task-dialog-head">
        <h2 id={id}>{title}</h2>
        {headerActions}
        {closeLabel && <Button
          data-dialog-close
          variant="ghost"
          size="icon"
          aria-label={closeLabel}
          disabled={busy}
          onClick={onClose}
        >
          <MaloIcon name="close" />
        </Button>}
      </header>
      <div className="task-dialog-body">{children}</div>
      <footer className="task-dialog-actions">{actions}</footer>
    </dialog>
  );
}
