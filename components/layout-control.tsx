import { isCompositionKey } from '@/lib/keyboard-composition';
import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button } from './ui/button';
import { Slider } from './ui/slider';
import { translate, type Locale } from '@/lib/i18n';

export type LayoutKey = 'fontSize' | 'lineHeight' | 'width';
export const layoutControls = [
  {
    key: 'fontSize',
    label: '字号',
    min: 16,
    max: 24,
    step: 1,
    scale: 1,
    unit: 'px',
  },
  {
    key: 'lineHeight',
    label: '行距',
    min: 155,
    max: 205,
    step: 5,
    scale: 100,
    unit: '倍',
  },
  {
    key: 'width',
    label: '版心宽度',
    min: 620,
    max: 980,
    step: 40,
    scale: 1,
    unit: 'px',
  },
] as const;
type Props = {
  item: (typeof layoutControls)[number];
  value: number;
  locale: Locale;
  active: boolean;
  onChange: (value: number) => void;
  onPointerStart: () => void;
  onActivity: () => void;
  onInputStart: () => void;
  onInputEnd: () => void;
};
export function LayoutControl({
  item,
  value,
  locale,
  active,
  onChange,
  onPointerStart,
  onActivity,
  onInputStart,
  onInputEnd,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const label = translate(locale, item.label);
  const format = (number: number) =>
    item.scale === 100 ? (number / 100).toFixed(2) : String(number);
  const stepped = (number:number) => item.min + Math.round((number - item.min) / item.step) * item.step;
  const unit = translate(locale,item.unit);
  const commit = () => {
    if (draft?.trim() && Number.isFinite(Number(draft)))
      onChange(
        Math.min(
          item.max,
          Math.max(item.min, stepped(Number(draft) * item.scale)),
        ),
      );
    setDraft(null);
    onInputEnd();
  };
  return (
    <div
      className={`layout-control ${active ? 'is-active' : ''}`}
      data-layout={item.key}
    >
      <div className="layout-control-head">
        <label htmlFor={`layout-value-${item.key}`}>{label}</label>
      </div>
      <div className="layout-slider-row">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate(locale, '减小{label}', { label: label.toLowerCase() })}
          disabled={value <= item.min}
          onPointerDown={onPointerStart}
          onClick={() => {
            onActivity();
            onChange(Math.max(item.min, stepped(value - item.step)));
          }}
        >
          <Minus />
        </Button>
        <Slider
          aria-label={label}
          min={item.min}
          max={item.max}
          step={item.step}
          value={value}
          onPointerDownCapture={onPointerStart}
          onValueChange={(next) => {
            onActivity();
            onChange(Number(next));
          }}
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={translate(locale, '增大{label}', { label: label.toLowerCase() })}
          disabled={value >= item.max}
          onPointerDown={onPointerStart}
          onClick={() => {
            onActivity();
            onChange(Math.min(item.max, stepped(value + item.step)));
          }}
        >
          <Plus />
        </Button>
      </div>
      <div className="layout-value">
        <input
          id={`layout-value-${item.key}`}
          type="number"
          inputMode="decimal"
          aria-label={translate(locale, '{label}数值', { label })}
          min={item.min / item.scale}
          max={item.max / item.scale}
          step={item.step / item.scale}
          value={draft ?? format(value)}
          onFocus={() => {
            setDraft(format(value));
          }}
          onChange={(event) => {
            onInputStart();
            const raw = event.target.value;
            setDraft(raw);
            const number = Number(raw) * item.scale;
            if (
              raw.trim() &&
              Number.isFinite(number) &&
              number >= item.min &&
              number <= item.max
            )
              onChange(stepped(number));
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
        />
        <span>{unit}</span>
      </div>
    </div>
  );
}
