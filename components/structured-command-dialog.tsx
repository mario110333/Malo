import { isCompositionKey } from '@/lib/keyboard-composition';
import { useLayoutEffect, useRef, useState } from 'react';
import type { StructuredBlock } from '@/lib/document-intelligence';
import type { StructuredCommand } from '@/lib/structured-commands';
import type { StructureConversion } from '@/lib/structured-conversion';
import { StructuredConversionDialog } from './structured-conversion-dialog';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';

type Table = Extract<StructuredBlock, { kind: 'table' }>;
type CommandKind = Exclude<StructuredCommand, StructureConversion>['kind'];
export type CommandDialogMode = 'table' | 'merge' | 'move' | 'split-block' | 'merge-block' | StructureConversion['kind'];
type Props = {
  table?: Table;
  block: StructuredBlock;
  siblings: StructuredBlock[];
  initial: CommandDialogMode;
  initialOffset?: number;
  selectedRows?: number;
  stale: boolean;
  locked: boolean;
  onApply: (command: StructuredCommand) => boolean;
  onClose: () => void;
  t: (key: string) => string;
};
export function StructuredCommandDialog(props: Props) {
  if (props.initial === 'convert-table' || props.initial === 'convert-formula')
    return <StructuredConversionDialog {...props} initial={props.initial} />;
  return <EditCommandDialog {...props} />;
}
function EditCommandDialog({
  table,
  block,
  siblings,
  initial,
  initialOffset = 0,
  stale,
  locked,
  onApply,
  onClose,
  t,
}: Props) {
  const [kind, setKind] = useState<CommandKind>(
    initial === 'split-block' || initial === 'merge-block'
      ? initial
      : initial === 'move'
        ? 'move-block'
        : initial === 'merge'
          ? 'merge-cells'
          : 'insert-row',
  );
  const [offset, setOffset] = useState(initialOffset);
  const splitInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    splitInput.current?.setSelectionRange(initialOffset, initialOffset);
  }, [initialOffset]);
  const splitPreview = (side: 'before' | 'after') => {
    if (!('text' in block)) return '';
    let start = side === 'before' ? Math.max(0, offset - 80) : offset;
    let end =
      side === 'before' ? offset : Math.min(block.text.length, offset + 80);
    if (start > 0 && /[\uDC00-\uDFFF]/.test(block.text[start])) start++;
    if (end < block.text.length && /[\uD800-\uDBFF]/.test(block.text[end - 1]))
      end--;
    return block.text.slice(start, end) || t('空内容');
  };
  const [index, setIndex] = useState(1),
    [top, setTop] = useState(1),
    [left, setLeft] = useState(1),
    [bottom, setBottom] = useState(1),
    [right, setRight] = useState(table ? Math.min(2, table.columns) : 1),
    [cellId, setCellId] = useState(
      table?.cells.find((cell) => cell.rowSpan > 1 || cell.columnSpan > 1)
        ?.id ?? '',
    ),
    [position, setPosition] = useState(
      siblings.findIndex((item) => item.id === block.id) + 1,
    ),
    [group, setGroup] = useState(0),
    [error, setError] = useState('');
  const moving = kind === 'move-block',
    textCommand = kind === 'split-block' || kind === 'merge-block',
    deleting = kind === 'delete-row' || kind === 'delete-column';
  const nextBlock =
    siblings[siblings.findIndex((item) => item.id === block.id) + 1];
  const labels: Record<CommandKind, string> = {
    'insert-row': '插入行',
    'delete-row': '删除行',
    'insert-column': '插入列',
    'delete-column': '删除列',
    'merge-cells': '合并单元格',
    'split-cell': '拆分单元格',
    'move-block': '移动块／阅读顺序',
    'split-block': '拆分文字块',
    'merge-block': '合并相邻文字块',
  };
  const countBlocks = (values: StructuredBlock[]): number =>
    values.reduce(
      (sum, item) =>
        sum +
        1 +
        (item.kind === 'table'
          ? item.cells.reduce(
              (total, cell) => total + countBlocks(cell.blocks),
              0,
            )
          : 0),
      0,
    );
  const removed =
    deleting && table
      ? table.cells.filter((cell) =>
          kind === 'delete-row'
            ? cell.row === index - 1 && cell.rowSpan === 1
            : cell.column === index - 1 && cell.columnSpan === 1,
        )
      : [];
  const axisMax = table
    ? kind.endsWith('row')
      ? table.rows
      : table.columns
    : 0;
  const indexMax = axisMax + (kind.startsWith('insert') ? 1 : 0);
  const integer = (value: number, max: number) =>
    Number.isSafeInteger(value) && value >= 1 && value <= max;
  const valid =
    kind === 'split-block'
      ? 'text' in block &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset <= block.text.length
      : kind === 'merge-block'
        ? 'text' in block &&
          !!nextBlock &&
          'text' in nextBlock &&
          block.kind === nextBlock.kind
        : moving
          ? integer(position, siblings.length) &&
            position !== siblings.findIndex((item) => item.id === block.id) + 1
          : kind === 'merge-cells'
            ? !!table &&
              integer(top, table.rows) &&
              integer(bottom, table.rows) &&
              integer(left, table.columns) &&
              integer(right, table.columns) &&
              bottom >= top &&
              right >= left &&
              (bottom > top || right > left)
            : kind === 'split-cell'
              ? !!table?.cells.some(
                  (cell) =>
                    cell.id === cellId &&
                    (cell.rowSpan > 1 || cell.columnSpan > 1),
                )
              : integer(index, indexMax) && (!deleting || axisMax > 1);
  const apply = () => {
    if (!valid || stale || locked) return;
    let command: StructuredCommand;
    if (kind === 'split-block') command = { kind, offset };
    else if (kind === 'merge-block') command = { kind };
    else if (moving) {
      const others = siblings.filter((item) => item.id !== block.id);
      command = { kind, beforeId: others[position - 1]?.id ?? null };
    } else if (kind === 'merge-cells')
      command = {
        kind,
        top: top - 1,
        left: left - 1,
        bottom: bottom - 1,
        right: right - 1,
      };
    else if (kind === 'split-cell') command = { kind, cellId };
    else command = { kind, index: index - 1 };
    if (!onApply(command))
      setError(
        t('操作未能应用，请检查完整单元格范围或重新选择对象；稿件保持原样。'),
      );
  };
  const numberInput = (
    label: string,
    value: number,
    set: (value: number) => void,
    max: number,
  ) => (
    <label>
      {t(label)}
      <input
        type="number"
        aria-label={t(label)}
        min={1}
        max={max}
        value={Number.isNaN(value) ? '' : value}
        onChange={(event) => {
          set(event.target.valueAsNumber);
          setError('');
        }}
      />
    </label>
  );
  return (
    <DialogFrame
      className="library-task-dialog structured-command-dialog"
      title={t(textCommand ? '文字块结构' : moving ? '阅读顺序' : '表格结构')}
      closeLabel={t('取消')}
      onClose={onClose}
      initialFocus="[data-command-cancel]"
      actions={
        <>
          <Button data-command-cancel variant="ghost" onClick={onClose}>
            {t('取消')}
          </Button>
          <Button
            disabled={!valid || stale || locked}
            variant={deleting ? 'destructive' : 'default'}
            onClick={apply}
          >
            {t(deleting ? '确认删除并保留撤销' : '应用并保留撤销')}
          </Button>
        </>
      }
    >
      <p className="structured-command-note">
        {t('本次操作可一步撤销；原件与识别历史保留。')}
      </p>
      {!moving && !textCommand && (
        <label>
          {t('结构操作')}
          <select
            aria-label={t('结构操作')}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as CommandKind);
              setIndex(1);
              setError('');
            }}
          >
            {(Object.keys(labels) as CommandKind[])
              .filter(
                (value) =>
                  value !== 'move-block' &&
                  value !== 'split-block' &&
                  value !== 'merge-block',
              )
              .map((value) => (
                <option key={value} value={value}>
                  {t(labels[value])}
                </option>
              ))}
          </select>
        </label>
      )}
      {table && !moving && !textCommand && (
        <p>
          {t('当前表格')} · {table.rows} × {table.columns}
        </p>
      )}
      {kind === 'split-block' && 'text' in block ? (
        <>
          <label>
            {t('点选拆分位置')}
            <textarea
              ref={splitInput}
              aria-label={t('点选拆分位置')}
              readOnly
              value={block.text}
              onKeyDown={(event) => {
                if (isCompositionKey(event.nativeEvent)) return;
                if (
                  event.altKey ||
                  event.metaKey ||
                  (event.ctrlKey && !['Home', 'End'].includes(event.key))
                )
                  return;
                const input = event.currentTarget;
                let next = input.selectionStart;
                if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = block.text.length;
                else if (event.key === 'ArrowLeft') {
                  next = Math.max(0, next - 1);
                  if (next > 0 && /[\uDC00-\uDFFF]/.test(block.text[next]))
                    next--;
                } else if (event.key === 'ArrowRight') {
                  next = Math.min(block.text.length, next + 1);
                  if (
                    next < block.text.length &&
                    /[\uDC00-\uDFFF]/.test(block.text[next])
                  )
                    next++;
                } else return;
                event.preventDefault();
                input.setSelectionRange(next, next);
                setOffset(next);
                setError('');
              }}
              onSelect={(event) => {
                setOffset(event.currentTarget.selectionStart);
                setError('');
              }}
            />
          </label>
          <p>
            {t(
              '在文字中点选位置，或用左右方向键调整；标题拆出的后半段为正文，来源关联保留。',
            )}
          </p>
          <p>
            {t('拆分位置')} ·{' '}
            {t(
              offset === 0
                ? '开头'
                : offset === block.text.length
                  ? '末尾'
                  : '光标处',
            )}
          </p>
          <div className="structured-command-text-preview">
            <strong>{t('前段末尾')}</strong>
            <pre>{splitPreview('before')}</pre>
            <strong>{t('后段开头')}</strong>
            <pre>{splitPreview('after')}</pre>
          </div>
        </>
      ) : kind === 'merge-block' ? (
        <>
          <p>
            {t(
              '与后一个同类文字块合并，两个块的文字以换行分隔，来源关联一并保留。',
            )}
          </p>
          <div className="structured-command-text-preview">
            <strong>{t('当前块')}</strong>
            <pre>{'text' in block ? block.text : ''}</pre>
            <strong>{t('下一个块')}</strong>
            <pre>
              {nextBlock && 'text' in nextBlock
                ? nextBlock.text
                : t('无兼容文字块')}
            </pre>
          </div>
        </>
      ) : kind === 'merge-cells' ? (
        <>
          <div className="structured-command-grid">
            {numberInput('起始行', top, setTop, table!.rows)}
            {numberInput('结束行', bottom, setBottom, table!.rows)}
            {numberInput('起始列', left, setLeft, table!.columns)}
            {numberInput('结束列', right, setRight, table!.columns)}
          </div>
          <p>
            {t(
              '只合并矩形内完整单元格，各格内容按行列顺序保留；跨越边界的合并格需先拆分。',
            )}
          </p>
        </>
      ) : kind === 'split-cell' ? (
        <>
          <label>
            {t('选择合并格')}
            <select
              aria-label={t('选择合并格')}
              value={cellId}
              onChange={(event) => setCellId(event.target.value)}
            >
              <option value="">{t('请选择')}</option>
              {table!.cells
                .filter((cell) => cell.rowSpan > 1 || cell.columnSpan > 1)
                .map((cell) => (
                  <option key={cell.id} value={cell.id}>
                    {t('行')} {cell.row + 1} · {t('列')} {cell.column + 1} ·{' '}
                    {cell.rowSpan} × {cell.columnSpan}
                  </option>
                ))}
            </select>
          </label>
          <p>{t('原内容留在左上格，其余拆出的格子为空；不猜测内容归属。')}</p>
        </>
      ) : moving ? (
        <>
          <p>{t('在同一正文或单元格内移动，块内容和原页关联保持。')}</p>
          {numberInput('移动后位置', position, setPosition, siblings.length)}
          <ol
            className="structured-command-order"
            start={group * 20 + 1}
            aria-label={t('当前阅读顺序')}
          >
            {siblings.slice(group * 20, group * 20 + 20).map((item) => (
              <li
                key={item.id}
                aria-current={item.id === block.id ? 'true' : undefined}
              >
                <span>
                  {'text' in item
                    ? item.text.slice(0, 100) || t('空内容')
                    : t(
                        item.kind === 'table'
                          ? '表格'
                          : item.kind === 'formula'
                            ? '公式'
                            : '图片',
                      )}
                </span>
                {item.id === block.id && <strong>{t('当前块')}</strong>}
              </li>
            ))}
          </ol>
          {siblings.length > 20 && (
            <div className="structured-command-paging">
              <Button
                variant="outline"
                disabled={group === 0}
                onClick={() => setGroup((value) => value - 1)}
              >
                {t('上一组')}
              </Button>
              <span>
                {group + 1} / {Math.ceil(siblings.length / 20)}
              </span>
              <Button
                variant="outline"
                disabled={(group + 1) * 20 >= siblings.length}
                onClick={() => setGroup((value) => value + 1)}
              >
                {t('下一组')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          {numberInput(
            kind.endsWith('row') ? '行位置' : '列位置',
            index,
            setIndex,
            indexMax,
          )}
          <p>
            {t(
              deleting
                ? '删除所选行列；仍跨越其他行列的合并格会缩减跨度并保留内容。'
                : '在此位置之前插入；末尾位置用于追加，跨越插入位置的合并格会扩展。',
            )}
          </p>
          {deleting && (
            <output className="structured-command-delete">
              {t('将移除的单元格')} {removed.length} · {t('包含内容块')}{' '}
              {removed.reduce((sum, cell) => sum + countBlocks(cell.blocks), 0)}
              <br />
              {t(
                '确认后这些内容从当前稿移除，可撤销恢复；保存后重开不保留本次撤销记录。',
              )}
            </output>
          )}
        </>
      )}
      {(stale || locked || error) && (
        <p role="alert">
          {locked
            ? t('文档已锁定')
            : stale
              ? t('目标已变化，请取消后重新选择。')
              : error}
        </p>
      )}
    </DialogFrame>
  );
}
