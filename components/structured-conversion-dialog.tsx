import { useEffect, useMemo, useState } from 'react';
import type { StructuredBlock } from '@/lib/document-intelligence';
import {
  consecutiveParagraphs, conversionGrid, previewFormulaConversion, type StructureConversion,
} from '@/lib/structured-conversion';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';

export function StructuredConversionDialog({
  block, siblings, selectedRows, initial, stale, locked, onApply, onClose, t,
}: {
  block: StructuredBlock;
  siblings: StructuredBlock[];
  selectedRows?: number;
  initial: StructureConversion['kind'];
  stale: boolean;
  locked: boolean;
  onApply: (command: StructureConversion) => boolean;
  onClose: () => void;
  t: (key: string) => string;
}) {
  const formula = initial === 'convert-formula';
  const lines = useMemo(() => consecutiveParagraphs(siblings, block.id), [siblings, block.id]);
  const [count, setCount] = useState(selectedRows || 1);
  const [rows, setRows] = useState(() => lines.map(({ id, text }) => ({ id, text })));
  const [delimiter, setDelimiter] = useState<'|' | ' ' | '\t'>('|');
  const [composing, setComposing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [latex, setLatex] = useState(lines[0]?.text ?? '');
  const [preview, setPreview] = useState<{ latex: string; value: Awaited<ReturnType<typeof previewFormulaConversion>> | null }>();
  useEffect(() => {
    if (!formula || composing) return;
    let current = true;
    const timer = setTimeout(() => {
      void previewFormulaConversion(latex).then(
        value => { if (current) setPreview({ latex, value }); },
        () => { if (current) setPreview({ latex, value: null }); },
      );
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [formula, composing, latex]);
  const validCount = Number.isSafeInteger(count) && count >= 1 && count <= lines.length;
  const table = { kind: 'convert-table' as const, delimiter, rows: rows.slice(0, validCount ? count : 0) };
  const grid = formula ? null : conversionGrid(lines, table);
  const ready = preview?.latex === latex ? preview.value : undefined;
  const command = formula ? ready?.command : grid && table;
  return <DialogFrame className="library-task-dialog structured-command-dialog structured-conversion"
    title={t(formula ? '普通行转公式' : '普通行转表格')} closeLabel={t('取消')} onClose={onClose}
    initialFocus={formula ? 'textarea' : 'select'}
    actions={<>
      <Button variant="ghost" onClick={onClose}>{t('取消')}</Button>
      <Button disabled={!command || locked || stale || composing} onClick={() => {
        if (command && !locked && !stale && !composing && !onApply(command)) setFailed(true);
      }}>{t('应用并保留撤销')}</Button>
    </>}>
    <p className="structured-command-note">{t('本次操作可一步撤销；原件与识别历史保留。')}</p>
    <div onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
      {formula ? <>
        <p>{t('原文')} · {lines[0]?.text}</p>
        <label>{t('公式源内容')}<textarea value={latex} maxLength={8192} onChange={event => setLatex(event.target.value)} /></label>
        <div className="structured-formula-preview" aria-label={t('公式预览')}>
          {composing ? t('请完成输入后再采纳。') : ready ? <div dangerouslySetInnerHTML={{ __html: ready.html }} />
            : ready === null ? <output>{t('公式暂不能预览，源内容已保留。')}</output> : t('正在生成预览…')}
        </div>
      </> : <>
        <div className="structured-command-grid">
          <label>{t('从当前行起的行数')}
            <input type="number" min={1} max={lines.length} disabled={!!selectedRows} value={Number.isNaN(count) ? '' : count}
              onChange={event => setCount(event.target.valueAsNumber)} />
          </label>
          <label>{t('分列方式')}<select value={delimiter} onChange={event => setDelimiter(event.target.value as typeof delimiter)}>
            <option value="|">{t('竖线 |')}</option>
            <option value=" ">{t('空格')}</option>
            <option value={'\t'}>{t('制表符')}</option>
          </select></label>
        </div>
        <p>{t('可在原行插入竖线分列。每行至少两列，列数须相同。保留行级出处。')}</p>
        {table.rows.map((row, index) => <label key={row.id}>{t('行')} {index + 1}
          <input value={row.text} maxLength={8192} onChange={event => {
            const text = event.target.value;
            setRows(previous => previous.map((item, at) => at === index ? { ...item, text } : item));
          }} />
        </label>)}
        {grid ? <div className="structured-grid-preview"><table><tbody>
          {grid.map((cells, index) => <tr key={rows[index].id}>{cells.map((cell, at) => <td key={at}>{cell}</td>)}</tr>)}
        </tbody></table></div> : <output>{t('请检查分列符与行数，保留原文字。')}</output>}
      </>}
    </div>
    {(failed || stale || locked) && <p role="alert">{t('操作未能应用，请检查完整单元格范围或重新选择对象；稿件保持原样。')}</p>}
  </DialogFrame>;
}
