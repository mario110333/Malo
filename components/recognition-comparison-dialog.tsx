import { useState } from 'react';
import {
  libraryRecognitionVersions,
  type LibraryRecognition,
} from '@/lib/library-structured';
import type { StructuredBlock } from '@/lib/document-intelligence';
import {
  candidateBlocks,
  isTextOnlyOcrRegion,
  structuredBlockLabel,
  type RecognitionApprovalAction,
} from '@/lib/recognition-comparison';
import { DialogFrame } from './dialog-frame';
import { ComparisonPreview } from './comparison-controls';
import { Button } from './ui/button';

export function RecognitionComparisonDialog({
  recognition,
  name,
  target,
  locked,
  reading,
  onEdit,
  onClose,
  onApply,
  t,
}: {
  recognition: LibraryRecognition;
  name: string;
  target?: StructuredBlock;
  locked: boolean;
  reading: boolean;
  onEdit: () => void;
  onClose: () => void;
  onApply: (
    pageId: string,
    block: StructuredBlock,
    action: RecognitionApprovalAction,
  ) => boolean;
  t: (key: string) => string;
}) {
  // Capture the comparison; live task results never change approved content.
  const [versions] = useState(() =>
    structuredClone(libraryRecognitionVersions(recognition)),
  );
  const [version, setVersion] = useState(versions.length - 1);
  const [pageIndex, setPageIndex] = useState(0),
    [blockIndex, setBlockIndex] = useState(0);
  const [baseline, setBaseline] = useState('draft');
  const [action, setAction] = useState<RecognitionApprovalAction>('insert');
  const [error, setError] = useState('');
  const selectedVersion = versions[version],
    page = selectedVersion?.candidates[pageIndex];
  const blocks = page ? candidateBlocks(page) : [],
    block = blocks[blockIndex];
  const previous =
    baseline === 'draft'
      ? undefined
      : versions
          .find((value) => value.task.id === baseline)
          ?.candidates.find((value) => value.pageIndex === page?.pageIndex);
  const before =
    baseline === 'draft'
      ? target
        ? structuredBlockLabel(target)
        : t('当前稿没有选中块；采纳将插入稿件末尾。')
      : previous
        ? previous.rawText
        : t('这个版本没有此页的已完成结果。');
  const compatible =
    target &&
    block &&
    (('text' in target && 'text' in block) || target.kind === block.kind);
  const label = (index: number) =>
    `${t('版本')} ${index + 1} · ${versions[index].task.spec.selectedPages.map((value) => value + 1).join(',')} ${t('页')}${versions[index].options.region ? ` · ${t('局部区域')}` : ''}`;
  return (
    <DialogFrame
      className="recognition-comparison-dialog library-task-dialog"
      title={t('比较识别结果')}
      closeLabel={t('取消')}
      onClose={onClose}
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('取消')}
          </Button>
          {reading && !locked && (
            <Button variant="outline" onClick={onEdit}>
              {t('进入编辑')}
            </Button>
          )}
          <Button
            disabled={
              !block ||
              locked ||
              reading ||
              (action === 'replace' && !compatible)
            }
            onClick={() => {
              if (block && onApply(page.id, block, action)) onClose();
              else
                setError(
                  t('稿件、候选或输入状态已改变；未修改正文，请重新比较。'),
                );
            }}
          >
            {t(action === 'insert' ? '采纳为新块' : '替换此块')}
          </Button>
        </>
      }
    >
      <p>{name}</p>
      <p className="setting-help">
        {t(
          '只处理下方指定块；识别版本和其他人工内容保持保留。采纳后仍需校对，可一次撤销。',
        )}
      </p>
      <label>
        {t('候选版本')}
        <select
          aria-label={t('候选版本')}
          value={version}
          onChange={(event) => {
            setVersion(Number(event.target.value));
            setPageIndex(0);
            setBlockIndex(0);
            setError('');
          }}
        >
          {versions.map((value, index) => (
            <option key={value.task.id} value={index}>
              {label(index)}
            </option>
          ))}
        </select>
      </label>
      <div className="recognition-comparison-fields">
        <label>
          {t('候选页')}
          <select
            aria-label={t('候选页')}
            value={pageIndex}
            onChange={(event) => {
              setPageIndex(Number(event.target.value));
              setBlockIndex(0);
            }}
          >
            {selectedVersion?.candidates.map((value, index) => (
              <option key={value.id} value={index}>
                {value.pageIndex + 1} · {t(value.region ? '局部区域' : '整页')}{' '}
                · {t(value.state === 'blank' ? '空白结果' : '已完成')}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('候选块')}
          <select
            aria-label={t('候选块')}
            value={blockIndex}
            onChange={(event) => setBlockIndex(Number(event.target.value))}
          >
            {blocks.map((value, index) => (
              <option key={value.id} value={index}>
                {index + 1} · {structuredBlockLabel(value).slice(0, 50)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t('对比参考')}
        <select
          aria-label={t('对比参考')}
          value={baseline}
          onChange={(event) => setBaseline(event.target.value)}
        >
          <option value="draft">{t('当前校订稿 · 指定块')}</option>
          {versions.map((value, index) => (
            <option key={value.task.id} value={value.task.id}>
              {label(index)}
            </option>
          ))}
        </select>
      </label>
      {baseline !== 'draft' && (
        <p className="setting-help">
          {t(
            '历史候选展示此页原始结果，供人工比较；候选块序号不表示与旧稿一一对应。',
          )}
        </p>
      )}
      <ComparisonPreview labels={[t('参考内容'), t('待采纳候选')]} regionLabels={[t('对比参考内容'), t('待采纳候选')]} t={t}>
        <pre>{before}</pre>
        <>
          {page && isTextOnlyOcrRegion(page) && <p className="setting-help">{t('框选区仅提取到文字。如有表格或公式，请对照原件校订其结构。')}</p>}
          <pre>
            {block
              ? structuredBlockLabel(block)
              : t('此版本还没有可采纳块；空白结果不会删除正文。')}
          </pre>
        </>
      </ComparisonPreview>
      <label>
        {t('采纳方式')}
        <select
          aria-label={t('采纳方式')}
          value={action}
          onChange={(event) =>
            setAction(event.target.value as RecognitionApprovalAction)
          }
        >
          <option value="insert">
            {t(target ? '插入到指定块之后' : '插入稿件末尾')}
          </option>
          <option value="replace" disabled={!compatible}>
            {t('替换指定块')}
          </option>
        </select>
      </label>
      <p className="setting-help">
        {t('指定目标')}{t('：')}
        {target ? structuredBlockLabel(target).slice(0, 180) : t('稿件末尾')}
        {action === 'replace' && ` · ${t('将替换此块全部内容，其他块保持。')}`}
      </p>
      {locked && <p>{t('文档已锁定，可比较；解锁后重新打开才能采纳。')}</p>}
      {reading && <p>{t('当前为阅读模式，请进入编辑后采纳。')}</p>}
      {error && <p role="alert">{error}</p>}
    </DialogFrame>
  );
}
