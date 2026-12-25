import { isCompositionKey } from '@/lib/keyboard-composition';
import { DeleteIconButton } from './delete-icon-button';
import { TaskSettingsNavigation } from './task-settings-context';
import { MaloIcon } from './malo-icon';
import { positionMenu } from '@/lib/layer-motion';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ANNOTATION_COLORS,
  annotationColorValue,
  colorLabels,
  type AnnotationColor,
  type CustomAnnotationColor,
} from '@/lib/annotations';

export function AnnotationColorPicker({
  value,
  custom = [],
  onChange,
  t,
  label = '批注',
  children,
}: {
  value?: AnnotationColor;
  custom?: CustomAnnotationColor[];
  onChange: (color: AnnotationColor) => void;
  t: (key: string) => string;
  label?: string;
  children?: ReactNode;
}) {
  const goToSettings = useContext(TaskSettingsNavigation);
  const [open, setOpen] = useState(false);
  const keyboardStart = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const popup = menu.current,
      trigger = root.current?.querySelector('button');
    if (!open || !popup || !trigger) return;
    popup.showPopover();
    const parent = trigger.closest('.selection-bubble');
    const hidden = () => setOpen(false);
    parent?.addEventListener('selection-hidden', hidden);
    const place = () => positionMenu(popup,trigger);
    place();
    if (keyboardStart.current) popup.querySelector<HTMLElement>('[aria-checked=true],button')?.focus();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      parent?.removeEventListener('selection-hidden', hidden);
      if (popup.isConnected) popup.hidePopover();
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  const choices = [
    ...ANNOTATION_COLORS.map((value) => ({
      value,
      name: t(colorLabels[value]),
    })),
    ...custom,
  ];
  if (value && !choices.some((item) => item.value === value))
    choices.push({ value, name: value });
  const navigate = (event: React.KeyboardEvent<HTMLElement>) => {
    if (isCompositionKey(event.nativeEvent) || event.defaultPrevented) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      event.stopPropagation();
      root.current?.querySelector('button')?.focus();
      return;
    }
    if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!open) { keyboardStart.current = true; setOpen(true); return; }
    const rows = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])];
    const index = rows.findIndex(row => row.contains(event.target as Node));
    const next = event.key === 'End' ? rows.length - 1 : event.key === 'Home' ? 0 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows[next]?.focus();
  };
  return (
    <div
      ref={root}
      className="annotation-color-picker"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={t(label)}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={navigate}
        onMouseDown={(event) => event.preventDefault()}
        onClick={event => { keyboardStart.current = !event.detail; setOpen(!open); }}
      >
        {value && (
          <span
            className="color-dot"
            style={{ background: annotationColorValue(value) }}
          />
        )}
        {value ? choices.find((item) => item.value === value)?.name : t(label)}{' '}
        <MaloIcon name="document" size={13}/>
      </button>
      {open && (
        <div
          ref={menu}
          popover="manual"
          className="annotation-color-menu"
          tabIndex={-1} onKeyDown={navigate}
          onClick={event=>{if((event.target as Element).closest('.annotation-menu-actions button:not(:disabled)'))setOpen(false);}}
          role="menu"
          aria-label={t('选择批注颜色')}
        >
          {choices.map((item, index) => (
            <button
              type="button"
              key={`${item.value}-${index}`}
              role="menuitemradio"
              aria-checked={value === item.value}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange(item.value);
                setOpen(false);
              }}
            >
              <span
                className="color-dot"
                style={{ background: annotationColorValue(item.value) }}
              />
              {item.name} {value===item.value && <MaloIcon name="saved"/>}
            </button>
          ))}
          <button type="button" role="menuitem" className="manage-colors"
            onMouseDown={event=>event.preventDefault()}
            onClick={()=>{ setOpen(false); goToSettings('批注配色'); }}>{t('管理批注颜色')}</button>
          {children && (
            <div className="annotation-menu-actions">{children}</div>
          )}
        </div>
      )}
    </div>
  );
}

export function AnnotationColorSettings({
  selected, onSelect,
  colors,
  onChange,
  t,
}: {
  selected: AnnotationColor;
  onSelect:(color:AnnotationColor)=>void;
  colors: CustomAnnotationColor[];
  onChange: (
    colors: CustomAnnotationColor[],
    replaced?: { from: AnnotationColor; to: AnnotationColor },
  ) => void;
  t: (key: string) => string;
}) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('#b9c9f2');
  const [editing, setEditing] = useState<number | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const normalizedValue = value.trim().toLowerCase();
  const validHex = /^#[0-9a-f]{6}$/.test(normalizedValue);
  const duplicate = colors.some(
    (color, index) =>
      index !== editing && color.value.toLowerCase() === normalizedValue,
  );
  const valid =
    !!name.trim() &&
    validHex &&
    !duplicate &&
    (editing !== null || colors.length < 24);
  const reset = () => {
    setEditing(null);
    setName('');
    setValue('#b9c9f2');
  };
  const save = () => {
    if (!valid) return;
    const next = {
      name: name.trim(),
      value: normalizedValue as `#${string}`,
    };
    if (editing === null) onChange([...colors, next]);
    else {
      const previous = colors[editing];
      if (!previous) {
        reset();
        return;
      }
      onChange(
        colors.map((color, index) => (index === editing ? next : color)),
        previous.value === next.value
          ? undefined
          : { from: previous.value, to: next.value },
      );
    }
    reset();
  };
  return (
    <section className="custom-annotation-colors" tabIndex={-1} aria-label={t('批注配色')}>
      <h4>{t('批注配色')}</h4>
      <p className="setting-help">{t('查看预置颜色，管理自定义颜色。')}</p>
      <div className="base-color-list">
        {ANNOTATION_COLORS.map((color) => (
          <button type="button" key={color} aria-pressed={selected===color} onClick={()=>onSelect(color)}>
            <i
              className="color-dot"
              style={{ background: annotationColorValue(color) }}
            />
            {t(colorLabels[color])}{selected===color && <MaloIcon name="saved"/>}
          </button>
        ))}
      </div>
      <h4>{t('自定义颜色')}</h4>
      {colors.length === 0 && (
        <p className="setting-help custom-color-empty">
          {t('还没有自定义颜色，在下方添加。')}
        </p>
      )}
      {colors.map((color, index) => (
        <div className="custom-color-row" key={`${color.value}-${index}`}>
          <button type="button" className="custom-pick" aria-label={color.name} aria-pressed={selected===color.value} onClick={()=>onSelect(color.value)}>
            <span className="color-dot" style={{ background: color.value }} />
            {selected===color.value && <MaloIcon name="saved"/>}
          </button>
          <span title={color.name}>{color.name}</span>
          <code>{color.value}</code>
          <button
            type="button"
            onClick={() => {
              setEditing(index);
              setName(color.name);
              setValue(color.value);
              nameInput.current?.focus();
            }}
          >
            {t('修改')}
          </button>
          <DeleteIconButton
            label={`${t('删除颜色')} ${color.name}`}
            onClick={() => {
              onChange(
                colors.filter((_, at) => at !== index),
                { from: color.value, to: 'yellow' },
              );
              if (editing === index) reset();
              else if (editing !== null && editing > index)
                setEditing(editing - 1);
            }}
          />
        </div>
      ))}
      <div className="custom-color-editor">
        <h5>{t(editing === null ? '添加颜色' : '修改颜色')}</h5>
        <div className="color-editor-fields">
          <label>
            {t('颜色名称')}
            <input
              ref={nameInput}
              aria-label={t('颜色名称')}
              placeholder={t('颜色名称')}
              value={name}
              maxLength={30}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="color-editor-value">
            <label className="color-editor-swatch">
              <span className="sr-only">{t('自定义颜色')}</span>
              <input
                type="color"
                aria-label={t('自定义颜色')}
                value={validHex ? normalizedValue : '#b9c9f2'}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
            <label>
              {t('颜色值')}
              <input
                aria-label={t('颜色值')}
                aria-invalid={!validHex}
                aria-describedby="custom-color-feedback"
                value={value}
                placeholder="#b9c9f2"
                maxLength={7}
                spellCheck={false}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
          </div>
        </div>
        <p
          id="custom-color-feedback"
          className="setting-help color-editor-feedback"
          aria-live="polite"
        >
          {t(
            !validHex
              ? '请输入有效的六位 HEX 颜色值。'
              : duplicate
                ? '此颜色已添加，请使用其他颜色值。'
                : editing === null && colors.length >= 24
                  ? '已达到 24 种颜色上限。'
                  : '使用色样选择颜色，或输入 HEX 颜色值。',
          )}
        </p>
        <button
          className="color-editor-save"
          type="button"
          disabled={!valid}
          onClick={save}
        >
          {t(editing === null ? '添加颜色' : '保存修改')}
        </button>
        {editing !== null && (
          <button type="button" className="color-editor-cancel" onClick={reset}>
            {t('取消')}
          </button>
        )}
      </div>
      <p className="setting-help">
        {t('最多添加 24 种颜色。修改或移除自定义颜色不会改变已有批注。')}
      </p>
    </section>
  );
}
