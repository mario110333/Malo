import { useEffect, useMemo, useState } from 'react';
import type { StructuredBlock } from '@/lib/document-intelligence';
import type { DraftResource } from '@/lib/structured-draft-store';
import {
  compareStructuredVersions,
  type StructuredVersion,
  type StructuredDifference,
} from '@/lib/structured-version-diff';
import { boundedTextDifferences } from '@/lib/bounded-text-diff';
import { canRecoverStructuredVersion } from '@/lib/structured-version-recovery';
import { DialogFrame } from './dialog-frame';
import { ComparisonPreview } from './comparison-controls';
import { Button } from './ui/button';
import { StructuredFormulaPreview } from './structured-formula-preview';

function PagedValue({
  value,
  label,
  t,
}: {
  value: string;
  label: string;
  t: (key: string) => string;
}) {
  const [part, setPart] = useState(0),
    size = 20_000,
    count = Math.max(1, Math.ceil(value.length / size));
  const boundary = (index: number) =>
    index > 0 && /[\uDC00-\uDFFF]/.test(value[index] ?? '') ? index - 1 : index;
  return (
    <section aria-label={label}>
      <pre>
        {value.slice(boundary(part * size), boundary((part + 1) * size))}
      </pre>
      {count > 1 && (
        <div className="version-page-actions">
          <Button
            variant="ghost"
            disabled={!part}
            onClick={() => setPart(part - 1)}
          >
            {t('上一部分')}
          </Button>
          <output>
            {part + 1} / {count}
          </output>
          <Button
            variant="ghost"
            disabled={part + 1 === count}
            onClick={() => setPart(part + 1)}
          >
            {t('下一部分')}
          </Button>
        </div>
      )}
    </section>
  );
}
function BlockPreview({
  block,
  resources,
  t,
}: {
  block: StructuredBlock;
  resources: readonly DraftResource[];
  t: (key: string) => string;
}) {
  const [preview, setPreview] = useState<{ resource: DraftResource; url: string }>();
  const resource =
    block.kind === 'image'
      ? resources.find((value) => value.id === block.resourceId)
      : undefined;
  const url = preview?.resource === resource ? preview?.url : undefined;
  useEffect(() => {
    if (!resource || !/^image\/(png|jpeg|webp)$/.test(resource.mediaType))
      return;
    const created = URL.createObjectURL(resource.bytes);
    let active = true;
    queueMicrotask(() => {
      if (active) setPreview({ resource, url: created });
    });
    return () => {
      active = false;
      URL.revokeObjectURL(created);
    };
  }, [resource]);
  if ('text' in block)
    return <PagedValue value={block.text} label={t('文字内容')} t={t} />;
  if (block.kind === 'formula')
    return (
      <>
        <StructuredFormulaPreview
          value={block.latex}
          display={block.display}
          composing={false}
          t={t}
        />
        <PagedValue value={block.latex} label={t('公式源内容')} t={t} />
      </>
    );
  if (block.kind === 'image')
    return (
      <>
        {url ? (
          <img
            key={url}
            src={url}
            alt={block.caption}
            onError={() => setPreview(current => current?.url === url ? undefined : current)}
          />
        ) : (
          <p>{t('图片资源不可用，关联与差异记录仍保留。')}</p>
        )}
        <p>{block.caption}</p>
        <small>{resource?.byteVersion ?? block.resourceId}</small>
      </>
    );
  return (
    <>
      <p>
        {t('表格')} · {block.rows} × {block.columns} · {block.cells.length}{' '}
        {t('单元格')}
      </p>
      {block.cells.length <= 200 && block.rows <= 100 ? (
        <div className="version-table-scroll">
          <table>
            <tbody>
              {Array.from({ length: block.rows }, (_, row) => (
                <tr key={row}>
                  {block.cells
                    .filter((cell) => cell.row === row)
                    .sort((a, b) => a.column - b.column)
                    .map((cell) => (
                      <td
                        key={cell.id}
                        rowSpan={cell.rowSpan}
                        colSpan={cell.columnSpan}
                      >
                        {cell.blocks.map((child) => (
                          <span key={child.id}>
                            {'text' in child
                              ? child.text.slice(0, 1000)
                              : child.kind === 'formula'
                                ? child.latex.slice(0, 1000)
                                : t(
                                    child.kind === 'table'
                                      ? '嵌套表格'
                                      : '图片',
                                  )}
                          </span>
                        ))}
                      </td>
                    ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t('大型表格请在完整结构记录中逐部分查看。')}</p>
      )}
      <small>
        {t('表格预览保留合并跨度；完整文字、嵌套对象和来源见下方结构记录。')}
      </small>
    </>
  );
}
const kindLabel = {
  added: '新增',
  removed: '删除',
  changed: '已修改',
  moved: '顺序变化',
  metadata: '来源／记录变化',
} as const;
const fieldLabels: Record<string, string> = {
  content: '内容',
  text: '文字',
  kind: '类型',
  sources: '原页关联',
  review: '核对状态',
  provenance: '识别出处',
  rows: '行数',
  columns: '列数',
  cells: '单元格与嵌套内容',
  latex: '公式源内容',
  display: '公式显示方式',
  resourceId: '图片关联',
  caption: '图片说明',
  level: '标题层级',
  ordered: '列表编号',
  number: '列表序号',
  order: '对象顺序',
  resources: '资源记录',
  'recognition-pages': '完整识别页与诊断',
  'version-record': '版本与识别任务记录',
};
const blockLabels: Record<string, string> = {
  paragraph: '段落',
  heading: '标题',
  'list-item': '列表项',
  formula: '公式',
  image: '图片',
  table: '表格',
};
function versionLabel(label: string, t: (key: string) => string) {
  const numbered = /^(识别版本|原件版本|历史版本)( \d+)$/.exec(label);
  return numbered ? `${t(numbered[1])}${numbered[2]}` : t(label);
}
function TextDifferencePreview({ before, after, t }: { before: string; after: string; t: (key: string) => string }) {
  const result = useMemo(() => boundedTextDifferences(before, after), [before, after]);
  const [selected, setSelected] = useState(0);
  const current = result.changes[selected];
  const pane = (side: 'before' | 'after') => {
        const value = side === 'before' ? before : after;
        const start = current?.[side === 'before' ? 'beforeStart' : 'afterStart'] ?? 0;
        const end = current?.[side === 'before' ? 'beforeEnd' : 'afterEnd'] ?? 0;
        // Context slices must also preserve UTF-16 surrogate boundaries.
        const boundary = (at: number) => at > 0 && /[\uDC00-\uDFFF]/.test(value[at] ?? '') ? at - 1 : at;
        const from = boundary(Math.max(0, start - 120)), to = boundary(Math.min(value.length, end + 120));
        return <>
          {current && <p>{t('第 {n} 行').replace('{n}', String(value.slice(0, start).split(/\r\n|\r|\n/).length))}</p>}
          {end - start <= 20_000 ? <pre>{from > 0 && '…'}{value.slice(from, start)}<mark data-change={side} data-current-change>{value.slice(start, end) || '∅'}</mark>{value.slice(end, to)}{to < value.length && '…'}</pre>
            : <PagedValue key={`${side}:${selected}`} value={value.slice(start, end)} label={t('变化文字')} t={t} />}
          <details><summary>{t('完整文字')}</summary><PagedValue value={value} label={t('文字内容')} t={t} /></details>
        </>;
  };
  return <>
    {result.limited && <p className="setting-help">{t('较大变化按整段显示，未省略正文；完整内容可分部分查看。')}</p>}
    <div className="version-page-actions" aria-label={t('文字变化导航')}>
      <Button variant="ghost" disabled={!selected} onClick={() => setSelected(selected - 1)}>{t('上一处文字变化')}</Button>
      <output aria-live="polite">{selected + (current ? 1 : 0)} / {result.changes.length}</output>
      <Button variant="ghost" disabled={selected + 1 >= result.changes.length} onClick={() => setSelected(selected + 1)}>{t('下一处文字变化')}</Button>
    </div>
    <ComparisonPreview labels={[t('旧版本内容'), t('新版本内容')]} t={t}>{pane('before')}{pane('after')}</ComparisonPreview>
  </>;
}
function DifferencePreview({
  difference,
  resources,
  t,
}: {
  difference: StructuredDifference;
  resources: readonly DraftResource[];
  t: (key: string) => string;
}) {
  const { before, after } = difference;
  const text =
    before &&
    after &&
    'text' in before &&
    'text' in after
      ? { before: before.text, after: after.text }
      : null;
  const pane = (block: typeof before, data: typeof difference.beforeData) => <>
    {block ? <BlockPreview block={block} resources={resources} t={t} /> :
      <PagedValue value={JSON.stringify(data ?? null, null, 2)} label={t('完整记录')} t={t} />}
    {block && <details>
      <summary>{t('完整结构与来源记录')}</summary>
      <PagedValue value={JSON.stringify(block, null, 2)} label={t('完整记录')} t={t} />
    </details>}
  </>;
  return (
    <>
      <p>
        {t('变化字段')}{t('：')}
        {difference.fields
          .map((field) => t(fieldLabels[field] ?? '结构属性'))
          .join(' · ')}{' '}
        ·{' '}
        {t(
          difference.matchedBy === 'source'
            ? '同一字节版本的唯一区域'
            : difference.matchedBy === 'id'
              ? '固定块身份'
              : '未自动配对',
        )}
      </p>
      {text ? <TextDifferencePreview before={text.before} after={text.after} t={t} /> :
        <ComparisonPreview labels={[t('旧版本内容'), t('新版本内容')]} t={t}>
          {pane(before, difference.beforeData)}{pane(after, difference.afterData)}
        </ComparisonPreview>}
      {text && <details><summary>{t('完整结构与来源记录')}</summary><PagedValue value={JSON.stringify({ before, after }, null, 2)} label={t('完整记录')} t={t} /></details>}
    </>
  );
}
/** Read-only immutable versions; adoption continues through the existing block approval. */
export function StructuredVersionComparison({
  versions,
  resources,
  onClose,
  stale,
  onRestore,
  t,
}: {
  versions: StructuredVersion[];
  resources: readonly DraftResource[];
  onClose: () => void;
  stale: boolean;
  onRestore?: (version: StructuredVersion) => Promise<void>;
  t: (key: string) => string;
}) {
  const [left, setLeft] = useState(
      versions.some((value) => value.key === 'saved')
        ? 'saved'
        : versions[0].key,
    ),
    [right, setRight] = useState('current'),
    [selected, setSelected] = useState(0),
    [restoring, setRestoring] = useState(false),
    [restored, setRestored] = useState(false),
    [restoreError, setRestoreError] = useState('');
  const before = versions.find((value) => value.key === left)!,
    after = versions.find((value) => value.key === right)!;
  const differences = useMemo(
    () => compareStructuredVersions(before, after, resources),
    [before, after, resources],
  );
  const pages = Math.max(1, Math.ceil(differences.length / 20)),
    current = differences[selected],
    page = Math.floor(selected / 20);
  const choose = (side: 'left' | 'right', key: string) => {
    (side === 'left' ? setLeft : setRight)(key);
    setSelected(0);
    setRestored(false);
    setRestoreError('');
  };
  return (
    <DialogFrame
      title={t('完整版本差异')}
      closeLabel={t('关闭')}
      className="recognition-comparison-dialog library-task-dialog"
      onClose={onClose}
      busy={restoring}
      actions={
        <><Button variant="outline" onClick={onClose} disabled={restoring}>
          {t('返回校订稿')}
        </Button>{onRestore && <Button variant="outline" disabled={restoring || restored || stale || !canRecoverStructuredVersion(before)} onClick={async () => {
          setRestoring(true); setRestoreError('');
          try { await onRestore(before); setRestored(true); }
          catch { setRestoreError(t('恢复副本未写入，当前稿和原件仍保留。请重试。')); }
          finally { setRestoring(false); }
        }}>{t(restoring ? '正在恢复副本…' : '将旧版本恢复为副本')}</Button>}</>
      }
    >
      <p className="setting-help">
        {t('只读比较；人工稿保留。采纳请使用指定块比较。')}
      </p>
      {onRestore && <p className="setting-help">{t('恢复将新增独立资料，保留当前稿与原件；不复制批注或运行任务。')}</p>}
      {restoreError && <output role="alert">{restoreError}</output>}
      {restored && <output>{t('恢复副本已保存到资料库。')}</output>}
      {stale && (
        <output className="version-status">
          {t('稿件或版本已改变，当前展示打开时的快照；关闭后重新比较。')}
        </output>
      )}
      <div className="recognition-comparison-fields">
        {(['left', 'right'] as const).map((side) => (
          <label key={side}>
            {t(side === 'left' ? '旧版本' : '新版本')}
            <select
              aria-label={t(side === 'left' ? '旧版本' : '新版本')}
              value={side === 'left' ? left : right}
              disabled={restoring}
              onChange={(event) => choose(side, event.target.value)}
            >
              {versions.map((value) => (
                <option key={value.key} value={value.key}>
                  {versionLabel(value.label, t)}
                  {value.savedAt !== undefined && ` · ${new Date(value.savedAt).toLocaleString()}`}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {versions.some(version => version.key.startsWith('history:')) && <p className="setting-help">{t('最多保留最近 8 个不同的已保存人工版本；当前稿、识别版本与撤销记录分别保留。')}</p>}
      {(before.unavailablePages.length > 0 ||
        after.unavailablePages.length > 0) && (
        <output className="version-status">
          {t('部分页无法转换为可编辑对象，完整原始结果与诊断仍参与比较。')}{' '}
          {t('旧版本')}{t('：')}
          {before.unavailablePages.map((page) => page + 1).join(', ') || '—'}{t('；')}
          {t('新版本')}{t('：')}
          {after.unavailablePages.map((page) => page + 1).join(', ') || '—'}
        </output>
      )}
      <p>
        {t('差异')}{t('：')}{differences.length} · {t('新增')}{' '}
        {differences.filter((value) => value.kind === 'added').length} ·{' '}
        {t('删除')}{' '}
        {differences.filter((value) => value.kind === 'removed').length} ·{' '}
        {t('已修改')}{' '}
        {differences.filter((value) => value.kind === 'changed').length}
      </p>
      <details className="version-comparison-help">
        <summary>{t('比较范围与配对规则')}</summary>
        <p className="setting-help">
          {t('原件版本比较字节与关联记录；识别后可比较文字和结构对象。')}
        </p>
        <p className="setting-help">
          {t(
            '不同识别版的块号不自动对应；只有固定身份或同一版本的唯一区域配对，其他对象分别显示新增／删除。',
          )}
        </p>
      </details>
      <div className="version-difference-list" aria-label={t('全部差异列表')}>
        {differences.slice(page * 20, (page + 1) * 20).map((value, index) => (
          <Button
            key={value.key}
            variant="ghost"
            aria-pressed={selected === page * 20 + index}
            onClick={() => setSelected(page * 20 + index)}
          >
            {page * 20 + index + 1} · {t(kindLabel[value.kind])} ·{' '}
            {t(
              blockLabels[(value.after ?? value.before)?.kind ?? ''] ??
                fieldLabels[value.fields[0]] ??
                '记录',
            )}{' '}
            {value.beforeIndex !== undefined ? value.beforeIndex + 1 : '—'} →{' '}
            {value.afterIndex !== undefined ? value.afterIndex + 1 : '—'}
          </Button>
        ))}
      </div>
      <div className="version-page-actions" aria-label={t('差异导航')}>
        <Button variant="ghost" disabled={!selected} onClick={() => setSelected(selected - 1)}>{t('上一处变化')}</Button>
        <output aria-live="polite">{selected + (current ? 1 : 0)} / {differences.length}</output>
        <Button variant="ghost" disabled={selected + 1 >= differences.length} onClick={() => setSelected(selected + 1)}>{t('下一处变化')}</Button>
      </div>
      {pages > 1 && (
        <div className="version-page-actions">
          <Button
            variant="ghost"
            disabled={!page}
            onClick={() => {
              setSelected((page - 1) * 20);
            }}
          >
            {t('上一组差异')}
          </Button>
          <output>
            {page + 1} / {pages}
          </output>
          <Button
            variant="ghost"
            disabled={page + 1 === pages}
            onClick={() => {
              setSelected((page + 1) * 20);
            }}
          >
            {t('下一组差异')}
          </Button>
        </div>
      )}
      {current ? (
        <DifferencePreview
          key={`${left}:${right}:${current.key}`}
          difference={current}
          resources={resources}
          t={t}
        />
      ) : (
        <p>{t('这两个完整版本没有差异。')}</p>
      )}
    </DialogFrame>
  );
}
