import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AI_SERVICE_CHANGED,
  getAiServiceStatus,
  requestAiSelection,
} from '@/lib/ai-service';
import {
  AnalysisError,
  SPACE_ANALYSIS_FILES,
  analysisSample,
  analyzeSpace,
  loadAnalysisFile,
  verifyAnalysisFile,
  type AnalysisCitation,
  type AnalysisFile,
  type AnalysisSample,
  type AnalysisResponse,
} from '@/lib/space-analysis';
import type { SpaceIndex } from '@/lib/space-index';
import type { SpaceActions } from './ExplorerPreview';
import { useSpaceText } from './space-text';
import './analysis.css';

type Props = {
  files: AnalysisFile[];
  index: Pick<SpaceIndex, 'read'>;
  service: string;
  onRead: SpaceActions['onRead'];
  close: () => void;
};
type Choice = { file: AnalysisFile; sample?: AnalysisSample; error?: string };
const tools = { status: getAiServiceStatus, request: requestAiSelection };
const failure = (error: unknown) =>
  error instanceof AnalysisError
    ? error.message
    : '本次请求未完成。可重试或换用较少的摘录。';

export default function SpaceAnalysis({
  files,
  index,
  service,
  onRead,
  close,
}: Props) {
  const t = useSpaceText();
  const dialog = useRef<HTMLDialogElement>(null);
  const reads = useRef(new Map<string, AbortController>());
  const active = useRef<AbortController | null>(null);
  const [initial] = useState(() => ({ index, service }));
  const [query, search] = useState('');
  const [limit, showMore] = useState(60);
  const [question, ask] = useState('');
  const [selection, choose] = useState<Choice[]>([]);
  const [busy, waiting] = useState(false);
  const [error, report] = useState('');
  const [result, present] = useState<AnalysisResponse>();
  const [invalid, expire] = useState(false);
  const changed =
    invalid || index !== initial.index || service !== initial.service;
  const samples = useMemo(
    () => selection.flatMap((row) => (row.sample ? [row.sample] : [])),
    [selection],
  );
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term
      ? files.filter(
          (file) =>
            file.label.toLowerCase().includes(term) ||
            file.id.toLowerCase().includes(term),
        )
      : files;
  }, [files, query]);
  function cancel() {
    for (const request of reads.current.values()) request.abort();
    reads.current.clear();
    active.current?.abort();
    active.current = null;
  }
  function dismiss() {
    cancel();
    close();
  }
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const contain = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.stopPropagation();
    };
    node.addEventListener('keydown', contain);
    const changedService = () => {
      cancel();
      expire(true);
    };
    window.addEventListener(AI_SERVICE_CHANGED, changedService);
    return () => {
      window.removeEventListener(AI_SERVICE_CHANGED, changedService);
      node.removeEventListener('keydown', contain);
      cancel();
      node.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (changed) cancel();
  }, [changed]);

  function select(file: AnalysisFile, checked: boolean) {
    if (active.current || changed) return;
    report('');
    if (!checked) {
      reads.current.get(file.id)?.abort();
      reads.current.delete(file.id);
      choose((rows) => rows.filter((row) => row.file.id !== file.id));
      return;
    }
    if (
      selection.length >= SPACE_ANALYSIS_FILES ||
      selection.some((row) => row.file.id === file.id)
    )
      return;
    const controller = new AbortController();
    reads.current.set(file.id, controller);
    choose((rows) => [...rows, { file }]);
    const finish = (value: Choice) => {
      if (
        controller.signal.aborted ||
        reads.current.get(file.id) !== controller
      )
        return;
      reads.current.delete(file.id);
      choose((rows) =>
        rows.map((row) => (row.file.id === file.id ? value : row)),
      );
    };
    void loadAnalysisFile(index, file, controller.signal)
      .then((snapshot) => finish({ file, sample: analysisSample(snapshot) }))
      .catch((error) => finish({ file, error: failure(error) }));
  }

  async function run(citation?: AnalysisCitation) {
    if (changed || active.current || reads.current.size) return;
    const controller = new AbortController();
    active.current = controller;
    waiting(true);
    report('');
    try {
      if (citation) {
        const sample = samples.find(
          (item) => item.snapshot.id === citation.file.id,
        );
        if (!sample) return;
        await verifyAnalysisFile(index, sample.snapshot, controller.signal);
        if (controller.signal.aborted) return;
        close();
        onRead(citation.file.id, citation.ref);
        return;
      }
      const answer = await analyzeSpace(
        index,
        samples,
        question,
        service,
        tools,
        controller.signal,
      );
      if (!controller.signal.aborted) present(answer);
    } catch (reason) {
      if (!controller.signal.aborted) {
        present(undefined);
        report(failure(reason));
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        waiting(false);
      }
    }
  }

  function setStart(sample: AnalysisSample, start: number) {
    if (!start || active.current) return;
    report('');
    const next = analysisSample(sample.snapshot, start);
    choose((rows) =>
      rows.map((row) =>
        row.sample === sample ? { ...row, sample: next } : row,
      ),
    );
  }
  const [fromLine, afterLine] = t('从第 {line} 行').split('{line}');
  const canSend =
    !!question.trim() &&
    samples.length > 0 &&
    samples.length === selection.length &&
    samples.every((sample) => !!sample.text.trim());
  return (
    <dialog
      className="ms-analysis"
      ref={dialog}
      aria-label={t('AI 查找')}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2>
          <Sparkles size={16} />
          {t('AI 查找')}
        </h2>
        <small title={service}>
          {t('发往')} {service}
        </small>
      </header>
      {changed ? (
        <output>{t('文档范围或 AI 服务已改变，请重新打开查找。')}</output>
      ) : result ? (
        <section className="ms-analysis-result" aria-live="polite">
          <strong>{t('AI 回复 · 仅供参考')}</strong>
          <p>{result.answer}</p>
          {result.citations.length > 0 ? (
            <h3>{t('已核对的原文')}</h3>
          ) : (
            <small>{t('没有可唯一定位的引文。')}</small>
          )}
          {result.citations.map((citation) => (
            <button
              type="button"
              key={citation.file.id + '-' + citation.ref.line}
              disabled={busy}
              onClick={() => void run(citation)}
            >
              <b>
                {citation.file.label} ·{' '}
                {t('第 {n} 行', { n: citation.ref.line })}
              </b>
              <span>{citation.passage}</span>
            </button>
          ))}
        </section>
      ) : (
        <>
          <input
            className="ms-analysis-question"
            value={question}
            disabled={busy}
            maxLength={600}
            aria-label={t('查找或对照的问题')}
            placeholder={t('想找什么？也可以让 AI 对照几篇文档')}
            onChange={(event) => {
              report('');
              ask(event.currentTarget.value);
            }}
          />
          <div className="ms-analysis-columns">
            <section className="ms-analysis-picker">
              <input
                type="search"
                aria-label={t('筛选可选文件')}
                disabled={busy}
                placeholder={t('筛选文件')}
                value={query}
                onChange={(event) => {
                  search(event.currentTarget.value);
                  showMore(60);
                }}
              />
              <div key={query}>
                {matches.slice(0, limit).map((file) => {
                  const checked = selection.some(
                    (row) => row.file.id === file.id,
                  );
                  return (
                    <label key={file.id} title={file.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={
                          busy ||
                          (!checked && selection.length >= SPACE_ANALYSIS_FILES)
                        }
                        onChange={(event) =>
                          select(file, event.currentTarget.checked)
                        }
                      />
                      <span>{file.label}</span>
                    </label>
                  );
                })}
                {!matches.length && <small>{t('没有匹配的文件')}</small>}
                {matches.length > limit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => showMore(limit + 60)}
                  >
                    {t('显示更多')}
                  </Button>
                )}
              </div>
            </section>
            <section className="ms-analysis-preview" aria-label={t('发送预览')}>
              {!selection.length && (
                <small>
                  {t(
                    '选择最多 {n} 篇文档，在这里核对将发送的内容。文件名和路径留在本地。',
                    { n: SPACE_ANALYSIS_FILES },
                  )}
                </small>
              )}
              {selection.map(({ file, sample, error: loadError }, i) => (
                <article key={file.id}>
                  <div>
                    <b title={file.id}>
                      【{i + 1}】{file.label}
                      {sample?.snapshot.draft ? ' · ' + t('草稿') : ''}
                    </b>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => select(file, false)}
                    >
                      {t('移除')}
                    </Button>
                  </div>
                  {!sample ? (
                    <small>{t(loadError || '正在读取…')}</small>
                  ) : (
                    <>
                      <div className="ms-analysis-coverage">
                        {sample.truncated && sample.snapshot.lines > 1 ? (
                          <label>
                            {fromLine}
                            <input
                              type="number"
                              min={1}
                              max={sample.snapshot.lines}
                              aria-label={t('{file} 起始行').replace(
                                '{file}',
                                () => file.label,
                              )}
                              disabled={busy}
                              defaultValue={sample.start}
                              onChange={(event) => {
                                const value = Math.min(
                                  sample.snapshot.lines,
                                  Math.max(
                                    1,
                                    Math.trunc(
                                      event.currentTarget.valueAsNumber,
                                    ) || sample.start,
                                  ),
                                );
                                setStart(sample, value);
                              }}
                              onBlur={(event) => {
                                event.currentTarget.value = String(
                                  sample.start,
                                );
                              }}
                            />
                            {afterLine}
                          </label>
                        ) : null}
                        <small>
                          {sample.truncated
                            ? t('摘录至 {end} / {total} 行', {
                                end: sample.end,
                                total: sample.snapshot.lines,
                              })
                            : t('全文')}{' '}
                          · {t('{n} 字符', { n: sample.text.length })}
                          {sample.skipped
                            ? ' · ' +
                              t('略去含本地路径的 {n} 行', {
                                n: sample.skipped,
                              })
                            : ''}
                        </small>
                      </div>
                      <pre>
                        {sample.text || t('当前范围内没有可发送的内容。')}
                      </pre>
                    </>
                  )}
                </article>
              ))}
            </section>
          </div>
        </>
      )}
      {!changed && error && <p role="alert">{t(error)}</p>}
      <footer>
        {!changed && busy && <output>{t('正在处理…')}</output>}
        <Button variant="ghost" onClick={dismiss}>
          {busy && !changed ? t('取消请求') : t('关闭')}
        </Button>
        {!changed &&
          (result ? (
            <Button disabled={busy} onClick={() => present(undefined)}>
              {t('返回选材')}
            </Button>
          ) : (
            <Button disabled={busy || !canSend} onClick={() => void run()}>
              {selection.length
                ? t('发送所选 {n} 篇', { n: selection.length })
                : t('发送所选内容')}
            </Button>
          ))}
      </footer>
    </dialog>
  );
}
