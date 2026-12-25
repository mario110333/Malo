import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { AI_PROVIDERS } from '@/lib/ai-providers';
import { ProviderIcon } from './ai-provider-icon';

const groups = [
  ['direct', '模型提供方'],
  ['platform', '云平台与聚合服务'],
  ['local', '本机与自定义'],
] as const;

export function AiProviderPicker({
  value,
  disabled,
  onChange,
  t,
}: {
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
  t: (text: string) => string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = AI_PROVIDERS.find((item) => item.id === value);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (isCompositionKey(event)) return;
      if (
        event.key !== 'Escape' ||
        !(event.target instanceof Node) ||
        !root.current?.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, close]);

  return (
    <div className="ai-provider-picker" ref={root} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        type="button"
        className="ai-provider-current"
        ref={trigger}
        aria-label={t('服务提供方') + ' · ' + t(current?.name ?? '')}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <ProviderIcon id={value} size={24} />
        <span>{t(current?.name ?? '服务提供方')}</span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="ai-provider-choices" aria-label={t('服务提供方')}>
          {groups.map(([group, title]) => (
            <section key={group} aria-label={t(title)}>
              <h5>{t(title)}</h5>
              <div>
                {AI_PROVIDERS.filter((item) => item.group === group).map(
                  (item) => (
                    <button
                      type="button"
                      key={item.id}
                      aria-pressed={value === item.id}
                      disabled={disabled}
                      onClick={() => {
                        onChange(item.id);
                        close();
                      }}
                    >
                      <ProviderIcon id={item.id} size={24} />
                      <span>
                        {t(item.name)}
                      </span>
                      {value === item.id && <Check size={14} />}
                    </button>
                  ),
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
