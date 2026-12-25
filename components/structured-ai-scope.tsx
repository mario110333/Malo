import { useRef, useState } from 'react';
import type { AiSelectionTarget } from '@/lib/ai-selection';
import './structured-ai-scope.css';

export function StructuredAiScope({
  target,
  t,
  disabled,
  onChange,
}: {
  target: AiSelectionTarget;
  t: (key: string) => string;
  disabled?: boolean;
  onChange: (next: AiSelectionTarget) => void;
}) {
  const [error, setError] = useState('');
  const original = useRef<AiSelectionTarget | null>(null);
  const scope = target.structure;
  if (!scope) return null;
  if (scope.kind !== 'table') {
    if (scope.kind === 'mixed' || scope.kind === 'formula')
      return <small>{t(scope.kind === 'mixed' ? '混合选区' : '公式')}</small>;
    if (!('firstLine' in scope)) return null;
    return (
      <small>
        {scope.kind === 'mermaid' ? 'Mermaid' : scope.language || t('代码')} ·{' '}
        {t('所选行')} {scope.firstLine}–{scope.lastLine}
      </small>
    );
  }
  const change = (rowHeaders: boolean, columnHeaders: boolean) => {
    try {
      const text = scope.render(rowHeaders, columnHeaders);
      if (
        original.current?.structure?.kind !== 'table' ||
        original.current.structure.render !== scope.render
      )
        original.current = target;
      const next = {
        ...original.current,
        text,
        structure: { ...scope, rowHeaders, columnHeaders },
      };
      if (rowHeaders || columnHeaders) {
        delete next.replace;
        delete next.insert;
        delete next.replacementReason;
        next.reason = () =>
          '跨块或复杂对象仅支持阅读辅助；请选择单段文字后生成修改建议。';
      }
      onChange(next);
      setError('');
    } catch (e) {
      setError(
        t(
          e instanceof Error
            ? e.message
            : '格式化选区超过 12,000 字符，请缩小范围。',
        ),
      );
    }
  };
  return (
    <div className="structured-ai-scope">
      <small>
        {t(
          scope.part === 'whole'
            ? '整张表格'
            : scope.part === 'cells'
              ? '所选单元格'
              : '格内文字',
        )}{' '}
        · {scope.rows} × {scope.columns} · R{scope.row}
        {scope.rows > 1 ? '–' + (scope.row + scope.rows - 1) : ''} C
        {scope.column}
        {scope.columns > 1 ? '–' + (scope.column + scope.columns - 1) : ''}
      </small>
      {scope.canAddRowHeaders && (
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={scope.rowHeaders}
            onChange={(e) =>
              change(e.currentTarget.checked, scope.columnHeaders)
            }
          />
          {t('行标题（第一列）')}
        </label>
      )}
      {scope.canAddColumnHeaders && (
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={scope.columnHeaders}
            onChange={(e) => change(scope.rowHeaders, e.currentTarget.checked)}
          />
          {t('列标题（表头）')}
        </label>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
