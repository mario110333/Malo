import { useRef } from 'react';
import type { ComplexIntakeState } from '@/hooks/use-complex-recognition-intake';
import { COMPLEX_RECOGNITION_ACCEPT } from '@/lib/complex-recognition-intake';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { LoadingIndicator } from './loading-indicator';

export function ComplexRecognitionIntakeDialog({
  name,
  state,
  locked,
  onFile,
  onAccept,
  onCancel,
  t,
}: {
  name: string;
  state: ComplexIntakeState;
  locked: boolean;
  onFile: (file: File) => void;
  onAccept: () => void;
  onCancel: () => void;
  t: (key: string) => string;
}) {
  const input = useRef<HTMLInputElement>(null),
    plan = state.plan;
  return (
    <DialogFrame
      className="library-task-dialog"
      title={t('导入复杂识别结果')}
      closeLabel={t('取消')}
      onClose={onCancel}
      initialFocus="[data-complex-cancel]"
      actions={
        <>
          <Button data-complex-cancel variant="ghost" onClick={onCancel}>
            {t(state.busy ? '取消准备' : '取消')}
          </Button>
          <Button disabled={state.busy || !plan || locked} onClick={onAccept}>
            {t('确认保留候选')}
          </Button>
        </>
      }
    >
      <p>{name}</p>
      <p className="setting-help">
        {t(
          '导入已生成的表格／公式结构结果，核对原件后作为独立候选保留；人工稿需逐块比较后采纳。',
        )}
      </p>
      <Button
        variant="outline"
        disabled={state.busy || locked}
        onClick={() => input.current?.click()}
      >
        {t('选择识别结果包…')}
      </Button>
      <input
        hidden
        ref={input}
        type="file"
        accept={COMPLEX_RECOGNITION_ACCEPT}
        aria-label={t('复杂识别结果包')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      <LoadingIndicator
        pending={state.busy}
        label={t('正在核对识别结果…')}
        scopeKey={state.documentId}
      />
      {plan && (
        <section aria-label={t('候选概要')} className="complex-intake-summary">
          <strong>{plan.fileName}</strong>
          <p>
            {t('来源指纹')} · {plan.source.byteVersion}
          </p>
          <p>
            {t('结构识别引擎')} · {plan.engine.id} / {plan.engine.version} /{' '}
            {plan.engine.modelVersion}
          </p>
          <p>
            {t('页')} ·{' '}
            {plan.summary.selectedPages.map((value) => value + 1).join(', ')} /{' '}
            {plan.pageCount}
          </p>
          <p>
            {t('表格')} {plan.summary.tables} · {t('公式')}{' '}
            {plan.summary.formulas} · {t('文字块')} {plan.summary.textBlocks} ·{' '}
            {t('诊断')} {plan.summary.diagnostics}
          </p>
          {(plan.summary.hasRegions ||
            plan.summary.pageOnlySourceBlocks > 0) && (
            <p>
              {t(
                '包含局部区域或仅页级来源，请在原页校对；不表示整页识别完整。',
              )}
            </p>
          )}
        </section>
      )}
      <details>
        <summary>{t('结果包与能力说明')}</summary>
        <p>
          {t(
            '本入口读取本地结果包，不运行复杂模型，也不上传资料。复杂模型的运行、质量与分发仍在准备中。',
          )}
        </p>
        <p>
          {t(
            '需要与当前资料身份、原件字节、页几何及识别参数一致的规范结果包；普通JSON、原始模型HTML或截图不能直接导入。',
          )}
        </p>
      </details>
      {(state.error || locked) && (
        <p role="alert">
          {locked ? t('文档已锁定，请解锁后再导入候选。') : state.error}
        </p>
      )}
    </DialogFrame>
  );
}
