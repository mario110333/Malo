import {
  cloneElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useId,
  type ReactElement,
  type ReactNode,
  type ButtonHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';

// Share the native menu/popover mechanism without another floating UI runtime.
export function OperationHint({
  label,
  detail,
  describe = false,
  children,
}: {
  label: string;
  detail?: ReactNode;
  /** Expose extra context even when no pointer has opened the tooltip. */
  describe?: boolean;
  children: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    id = useId();
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setAnchor(null);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const props = children.props;
  // An empty hint still paints a popover background. Menus without extra help
  // should return the original control instead of a blank hover rectangle.
  if (!label.trim()) return children;
  // cloneElement stores these event callbacks; it never invokes them during render.
  /* eslint-disable react/react-compiler -- cloneElement attaches callbacks without invoking them. */
  return (
    <>
      {cloneElement(children, {
        'aria-describedby': anchor || describe
          ? [props['aria-describedby'], id].filter(Boolean).join(' ')
          : props['aria-describedby'],
        onMouseEnter: (event) => {
          const target = event.currentTarget;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            timer.current = null;
            if (target.isConnected && target.matches(':hover')) setAnchor(target);
          }, 400);
          props.onMouseEnter?.(event);
        },
        onMouseLeave: (event) => {
          clear();
          props.onMouseLeave?.(event);
        },
        onPointerDown: (event) => {
          clear();
          props.onPointerDown?.(event);
        },
        onBlur: (event) => {
          clear();
          props.onBlur?.(event);
        },
        onClick: (event) => {
          clear();
          props.onClick?.(event);
        },
        onKeyDown: (event) => {
          if (event.key === 'Escape') {
            clear();
          }
          props.onKeyDown?.(event);
        },
      })}
      {!anchor && describe && <span hidden id={id}>{detail ?? label}</span>}
      {anchor && (
        <HintPopup anchor={anchor} id={id} label={detail ?? label} onClose={clear} />
      )}
    </>
  );
  /* eslint-enable react/react-compiler */
}

function HintPopup({
  anchor,
  id,
  label,
  onClose,
}: {
  anchor: HTMLButtonElement;
  id: string;
  label: ReactNode;
  onClose: () => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = popup.current!;
    element.showPopover();
    const rect = anchor.getBoundingClientRect(),
      box = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(rect.left + (rect.width - box.width) / 2, innerWidth - box.width - 8))}px`;
    element.style.top = `${rect.bottom + box.height + 8 < innerHeight ? rect.bottom + 6 : Math.max(8, rect.top - box.height - 6)}px`;
    const hide = () => onClose();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        element.hidePopover();
        onClose();
      }
    };
    window.addEventListener('resize', hide);
    window.addEventListener('dragenter', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('dragenter', hide, true);
      window.removeEventListener('scroll', hide, true);
      if (element.isConnected) element.hidePopover();
    };
  }, [anchor, onClose]);
  return createPortal(
    <div
      ref={popup}
      id={id}
      popover="manual"
      role="tooltip"
      className="operation-hint"
    >
      {label}
    </div>,
    anchor.closest('[popover]:popover-open,dialog[open]') ??
      anchor.closest('.reader-shell') ??
      document.body,
  );
}

export function ToolButton({
  label,
  hint,
  disabled,
  reason,
  children,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  reason?: string;
  hint?: ReactNode;
}) {
  return (
    <OperationHint label={disabled && reason ? reason : label} detail={hint}>
      <button
        type="button"
        aria-label={label}
        aria-disabled={disabled || undefined}
        {...props}
        onMouseDown={(event) => {
          event.preventDefault();
          props.onMouseDown?.(event);
        }}
        onClick={(event) => {
          if (disabled) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onClick?.(event);
        }}
      >
        {children}
      </button>
    </OperationHint>
  );
}
