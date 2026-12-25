import { isCompositionKey } from '@/lib/keyboard-composition';
import { useState, type ReactNode } from 'react';
import { Table } from 'lucide-react';
import { ActionMenu , MenuItem } from './workspace-controls';


export function ParagraphStyles({
  level,
  onSelect,
  t,
  children,
  disabled = false,
}: {
  level: number;
  onSelect: (level: number) => void;
  t: (key: string) => string;
  children?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <ActionMenu
      disabled={disabled}
      label={t('段落样式')}
      className="paragraph-menu"
      displayLabel={t('段落')}
      icon={null}
    >
      {Array.from({ length: 7 }, (_, item) => (
        <MenuItem
          key={item}
          label={t(item ? `标题 ${item}` : '正文')}
          className={`paragraph-style style-${item}`}
          aria-pressed={level === item}
          onClick={() => onSelect(item)}
        >
          <span>{t(item ? `标题 ${item}` : '正文')}</span>
        </MenuItem>
      ))}
      {children && <><hr />{children}</>}
    </ActionMenu>
  );
}

export function TablePicker({
  onInsert,
  t,
  disabled = false,
}: {
  onInsert: (rows: number, columns: number) => void;
  t: (key: string) => string;
  disabled?: boolean;
}) {
  const [size, setSize] = useState({ rows: 2, columns: 2 });
  const dimensions = (columns: number, rows: number) =>
    t(columns === 1 ? '1 列' : '{n} 列').replace('{n}', String(columns)) + ' × ' +
    t(rows === 1 ? '1 行' : '{n} 行').replace('{n}', String(rows));
  const valid = (rows:number,columns:number) => Number.isInteger(rows) && rows >= 1 && rows <= 100 &&
    Number.isInteger(columns) && columns >= 1 && columns <= 30;
  const invalid = !valid(size.rows,size.columns);
  const insert = (
    element: HTMLElement,
    rows = size.rows,
    columns = size.columns,
  ) => {
    if (disabled || !valid(rows,columns)) return;
    onInsert(rows, columns);
    let menu = element.closest<HTMLElement>('[popover]');
    while (menu) {
      const parent = menu.parentElement?.closest<HTMLElement>('[popover]');
      if (menu.matches(':popover-open')) menu.hidePopover();
      menu = parent ?? null;
    }
  };
  return (
    <ActionMenu disabled={disabled} className="table-picker-menu" label={t('插入表格')} icon={<Table />} closeOnSelect={false}>
      <div className="table-picker">
        <output aria-live="polite">
          {dimensions(size.columns, size.rows)} · {t('含一行表头')}
        </output>
        {/* This is an interactive two-dimensional size chooser with arrow-key navigation. */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role */}
        <table
          className="table-picker-grid"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- An interactive two-dimensional table size chooser.
          role="grid"
          aria-label={t('选择表格行列')}
          tabIndex={0}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              insert(event.currentTarget);
              return;
            }
            const changes: Record<string, [number, number]> = {
              ArrowLeft: [0, -1],
              ArrowRight: [0, 1],
              ArrowUp: [-1, 0],
              ArrowDown: [1, 0],
            };
            const delta = changes[event.key];
            if (!delta) return;
            event.preventDefault();
            event.stopPropagation();
            setSize((value) => ({
              rows: Math.max(1, Math.min(8, (Math.trunc(value.rows) || 1) + delta[0])),
              columns: Math.max(1, Math.min(10, (Math.trunc(value.columns) || 1) + delta[1])),
            }));
          }}
        >
          <tbody>
            {Array.from({ length: 8 }, (_, row) => (
              <tr key={row}>
                {Array.from({ length: 10 }, (_, column) => (
                  <td
                    key={column}
                    aria-selected={row < size.rows && column < size.columns}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={dimensions(column + 1, row + 1)}
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerEnter={() =>
                        setSize({ rows: row + 1, columns: column + 1 })
                      }
                      onClick={(event) =>
                        insert(event.currentTarget, row + 1, column + 1)
                      }
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="table-size-inputs">
          {(['rows','columns'] as const).map(field=>{
            const rows = field === 'rows', limit = rows ? 100 : 30;
            return <label key={field}>
              {t(rows ? '行' : '列')}
              <input aria-label={t(rows ? '表格行数' : '表格列数')} type="number" min={1} max={limit}
                value={size[field] || ''}
                aria-invalid={!Number.isInteger(size[field]) || size[field]<1 || size[field]>limit}
                onChange={event => setSize({...size,[field]:Number(event.target.value)})}
                onKeyDown={event=>{
                  if(event.key==='Enter' && !isCompositionKey(event.nativeEvent)) {
                    event.preventDefault();
                    if(!invalid) insert(event.currentTarget);
                  }
                }}/>
            </label>;
          })}
        </div>
        {invalid && <small role="alert">{t('请输入 1–100 行、1–30 列的整数。')}</small>}
        <MenuItem
          disabled={invalid}
          label={t('插入指定表格')}
          onClick={(event) => insert(event.currentTarget)}
        >
          {t('插入指定表格')}
        </MenuItem>
      </div>
    </ActionMenu>
  );
}
