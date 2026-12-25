import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ScanText } from 'lucide-react';
import type { ReaderDocument } from '@/lib/documents';
import type { MarkdownDiagnosis, MarkdownIssue, MarkdownCheckCache } from '@/lib/markdown-diagnostics';
import { captureMarkdownInsertion, captureSourcePatchTarget, applySourcePatches, revealSourcePatch, editorBusy, runEditorCommand, type SourcePatchTarget } from '@/lib/editor-session';
import { Button } from './ui/button';
import { markdownReviewPreference, saveMarkdownReviewPreference } from '@/lib/markdown-review-preferences';
import { DialogFrame } from './dialog-frame';
import { MarkdownInsertDialog } from './markdown-insert-dialog';
import './markdown-format-review.css';

type Review = MarkdownDiagnosis & { value: string; target: SourcePatchTarget | null };
type Decision = { choice?: string; selected: boolean };
type Pending = { session?: number; revision?: number; items: Record<string, Decision> };

function filterDecisions(pending: Pending | null, keep: (id: string) => boolean): Pending | null {
  if (!pending) return null;
  const entries = Object.entries(pending.items).filter(([id]) => keep(id));
  return entries.length ? { ...pending, items: Object.fromEntries(entries) } : null;
}

// The ID only encodes the rule version, rule and offset. Compare the entire bounded
// diagnostic (including all choices and patches), and reject missing or ambiguous IDs.
function sameSuggestion(id: string, before: MarkdownIssue[], after: MarkdownIssue[]) {
  const old = before.filter(item => item.id === id);
  const next = after.filter(item => item.id === id);
  return old.length === 1 && next.length === 1 && JSON.stringify(old[0]) === JSON.stringify(next[0]);
}

// Patch offsets are UTF-16 offsets in the editor, independent of the file's line endings.
function difference(before: string, after: string) {
  let start = 0, end = before.length, nextEnd = after.length;
  while (start < end && start < nextEnd && before[start] === after[start]) start++;
  while (end > start && nextEnd > start && before[end-1] === after[nextEnd-1]) { end--; nextEnd--; }
  return { start, end, nextEnd };
}

function excerpt(line: string, start: number, end: number) {
  // Keep the underlying text copyable. Only decorate whitespace inside the change.
  return <pre>{line.slice(0, start)}<mark>{line.slice(start, end).split(/([ \t]+)/).map((part, i) =>
    i % 2 ? <span key={i} className="format-review-spaces" data-glyph={part.replaceAll(' ', '·').replaceAll('\t','→')}>{part}</span> : part
  )}</mark>{line.slice(end)}</pre>;
}

function comparison(issue: MarkdownIssue, t: (key: string) => string) {
  const suggestion = issue.after ?? issue.choices?.[0]?.after;
  const diff = suggestion === undefined ? null : difference(issue.source, suggestion);
  const start = issue.column ?? 0;
  const end = start + issue.to - issue.from;
  const invisible = issue.rule === 'MDF-14' && issue.source.charCodeAt(start);
  return <div className="format-review-diff">
    <div><small>{t(diff ? '改前' : '原文')}</small>
      {diff ? excerpt(issue.source, diff.start, diff.end) : invisible !== false ?
        <pre>{issue.source.slice(0, start)}<mark>U+{invisible.toString(16).padStart(4,'0').toUpperCase()}</mark>{issue.source.slice(end)}</pre>
        : start || end < issue.source.length ? excerpt(issue.source, start, end) : <pre>{issue.source}</pre>}
    </div>
    {diff && suggestion !== undefined && <div><small>{t(issue.after === undefined ? '建议改为' : '改后')}</small>{excerpt(suggestion, diff.start, diff.nextEnd)}</div>}
  </div>;
}

type FormatPreview = {id: string; before: string; after: string};

function ReviewItem({
  issue, selected, firstStyle, disabled, previewDisabled, blocked, choiceId, preview, t, text,
  choose, select, runSourceAction, showPreview, ignore, ignoreRule,
}: {
  issue: MarkdownIssue; selected: boolean; firstStyle: boolean; disabled: boolean;
  previewDisabled: boolean; blocked: boolean; choiceId?: string; preview?: FormatPreview;
  t: (key: string) => string; text: (key: string, params?: Record<string, string | number>) => string;
  choose: (id: string, choice: string) => void; select: (id: string, checked: boolean) => void;
  runSourceAction: (action: 'locate', issue: MarkdownIssue) => Promise<void>;
  showPreview: (issue: MarkdownIssue) => Promise<void>;
  ignore: (issue: MarkdownIssue) => void; ignoreRule: (rule: string) => void;
}) {
  return <section className="format-review-item" data-selected={selected}>
    {issue.kind === 'style' && firstStyle && <h3 className="format-review-group">{t('结构与风格建议')}</h3>}
    <div className="format-review-item-head">
      <strong>{text('第{n}行', { n: issue.line })}</strong>
      <small>{issue.rule} · {t(issue.kind === 'style' ? '结构与风格建议' : issue.patch ? '可修复' : issue.choices?.length ? '需确认用途' : '仅诊断')}</small>
      <Button variant="ghost" disabled={disabled} onClick={() => void runSourceAction('locate', issue)}>{t('定位源码')}</Button>
    </div>
    <p>{text(issue.reason, issue.reasonParams)}</p>
    {comparison(issue, t)}
    {!!issue.choices?.length && <div className="format-review-choices">
      {issue.choices.map(choice => <Button key={choice.id} variant="outline" disabled={disabled} aria-pressed={choiceId === choice.id} onClick={() => choose(issue.id, choice.id)}>{t(choice.label)}</Button>)}
      <Button variant="ghost" disabled={disabled} aria-pressed={choiceId === 'keep'} onClick={() => choose(issue.id, 'keep')}>{t('保持原文')}</Button>
    </div>}
    <div className="format-review-options">
      {(issue.patch || issue.choices?.length) ? <label>
        <input type="checkbox" checked={selected} disabled={disabled || !issue.patch} onChange={event => select(issue.id, event.target.checked)} />
        <span aria-live="polite">{t(selected ? '已选中这处修复' : issue.patch ? '勾选这处修复' : choiceId === 'keep' ? '已保留原文' : '先选择上方方案')}</span>
      </label> : null}
      {(issue.after || issue.choices?.length) ? <Button variant="ghost" disabled={previewDisabled} aria-expanded={!!preview} onClick={() => void showPreview(issue)}>{t(preview ? '收起预览' : '查看渲染预览')}</Button> : null}
      <Button variant="ghost" disabled={blocked} onClick={() => ignore(issue)}>{t('本次忽略')}</Button>
      <Button variant="ghost" disabled={blocked} onClick={() => ignoreRule(issue.rule)}>{t('本篇暂不提示此规则')}</Button>
    </div>
    {preview && <div className="format-review-diff format-render-preview"><div><small>{t('改前显示')}</small><div dangerouslySetInnerHTML={{ __html: preview.before }} /></div><div><small>{t('改后显示')}</small><div dangerouslySetInnerHTML={{ __html: preview.after }} /></div></div>}
  </section>;
}

/** One per visible document. The modal and every patch retain this pane's identity. */
export function MarkdownFormatReview({ doc, side, active = true, ownsSource = true, onSource, onSave, nativeSave, unavailable = false, t }: {
  doc: ReaderDocument; side?: string; active?: boolean; ownsSource?: boolean; onSource: () => Promise<boolean>;
  onSave: (doc: ReaderDocument) => void; nativeSave: boolean; unavailable?: boolean; t: (key: string) => string;
}) {
  const markdown = doc.fileKind !== 'text' && !/\.txt$/i.test(doc.name);
  const value = doc.draft ?? doc.content;
  const [review, setReview] = useState<Review | null>(null), [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [ignoredValue, setIgnoredValue] = useState<string | null>(null);
  const [ignoredRules, setIgnoredRules] = useState<string[]>(() => markdownReviewPreference(doc.id).rules);
  const [includeStyle, setIncludeStyle] = useState(() => markdownReviewPreference(doc.id).style);
  const [busy, setBusy] = useState(false);
  const [failure, setError] = useState<string | { preview: true }>('');
  const error = typeof failure === 'string' ? failure : t('预览加载失败，请重试。');
  const [preview, setPreview] = useState<FormatPreview | null>(null);
  const [success, setSuccess] = useState<{ count: number; line: number; target: SourcePatchTarget } | null>(null);
  const [undoValue, setUndoValue] = useState<string | null>(null);
  const undone = undoValue !== null && undoValue === (captureSourcePatchTarget(doc.id)?.value ?? value);
  const [entering, setEntering] = useState(false);
  const enteringRef = useRef(false), previewToken = useRef(0);
  if (success && success.target.value === doc.content) setSuccess(null);
  const [revisionTick, setRevisionTick] = useState(0);
  const controller = useRef<AbortController | null>(null), generation = useRef(0);
  const cache = useRef<MarkdownCheckCache | undefined>(undefined);
  const openRef = useRef(false);
  useEffect(() => { openRef.current = open; }, [open]);
  const latest = useRef({ doc, value, markdown, unavailable, onSource, ownsSource, pending });
  const feedback = useRef({ review, ignored, ignoredValue, success });
  // Event callbacks use the latest committed target, including changed lock state.
  useLayoutEffect(() => { latest.current = { doc, value, markdown, unavailable, onSource, ownsSource, pending }; });
  useEffect(() => { feedback.current = { review, ignored, ignoredValue, success }; });
  useEffect(() => {
    if (!open && !success) return;
    const change = () => setRevisionTick(tick => tick + 1);
    window.addEventListener('malo-editor-commands', change);
    return () => window.removeEventListener('malo-editor-commands', change);
  }, [open, success]);
  const cancelCheck = useCallback(() => { controller.current?.abort(); generation.current++; previewToken.current++; }, []);
  const check = useCallback(async (mode: 'idle' | 'recheck' | 'display', style = includeStyle) => {
    const incremental = mode === 'idle';
    if (enteringRef.current || (incremental && openRef.current)) return;
    cancelCheck(); const token = generation.current, abort = new AbortController(); controller.current = abort;
    const current = latest.current, target = captureSourcePatchTarget(current.doc.id);
    if (incremental && (openRef.current || current.unavailable || editorBusy(current.doc.id))) return;
    const snapshot = target?.value ?? current.value;
    const previous = feedback.current.review;
    // Looking up a source range changes the view, not the text. Keep its pending decisions.
    if (incremental && previous?.target && current.ownsSource && previous.value === snapshot &&
        previous.target.session === target?.session && previous.target.revision === target.revision) return;
    if (!incremental) { openRef.current = true; setOpen(true); setUndoValue(null); setSuccess(null); }
    const retain = mode === 'display' && previous?.value === snapshot && !current.doc.locked;
    if (!retain) setPending(null);
    setPreview(null); setError('');
    if (!current.markdown || current.doc.unloaded) { setPending(null); setReview(null); return; }
    setBusy(true);
    try {
      const { checkMarkdownIncrementally } = await import('@/lib/markdown-diagnostics');
      const { result, cache: nextCache } = await checkMarkdownIncrementally(snapshot, incremental ? cache.current : undefined, abort.signal, { includeStyle: style });
      if (generation.current === token && latest.current.doc.id === current.doc.id && snapshot === (captureSourcePatchTarget(current.doc.id)?.value ?? latest.current.value)) {
        cache.current = nextCache;
        const old = feedback.current;
        if (incremental && old.review && old.ignoredValue === old.review.value) {
          // Keep an ignored, unchanged context only when it maps uniquely in both snapshots.
          const same = (a: MarkdownIssue, b: MarkdownIssue) => a.rule === b.rule && a.source === b.source && a.patch?.before === b.patch?.before;
          const kept = old.review.issues.filter(issue => old.ignored.includes(issue.id)).flatMap(issue => {
            const matches = result.issues.filter(next => same(issue, next));
            return matches.length === 1 && old.review!.issues.filter(next => same(issue, next)).length === 1 ? [matches[0].id] : [];
          });
          setIgnored(kept); setIgnoredValue(snapshot);
        }
        if (incremental && old.success && old.success.target.value !== snapshot) setSuccess(null);
        if (retain) setPending(all => filterDecisions(all, id => sameSuggestion(id, previous.issues, result.issues)));
        setReview({ ...result, value: snapshot, target: current.ownsSource ? target : null });
      } else if (generation.current === token) setPending(null);
    } catch (cause) {
      if (generation.current === token && !abort.signal.aborted) {
        setPending(null);
        setError(cause instanceof Error ? cause.message : t('检查失败，请重试。'));
      }
    } finally { if (generation.current === token) setBusy(false); }
  }, [cancelCheck, t, includeStyle]);
  useEffect(() => {
    if (!active) return;
    const request = (event: Event) => {
      if ((event as CustomEvent<{ documentId: string }>).detail.documentId === latest.current.doc.id) void check('recheck');
    };
    window.addEventListener('malo-check-format', request);
    return () => window.removeEventListener('malo-check-format', request);
  }, [doc.id, active, check]);
  // Changing check options must not abort the replacement check it just started.
  useEffect(() => () => cancelCheck(), [doc.id, cancelCheck]);
  useEffect(() => {
    if (!markdown || doc.unloaded || open || unavailable) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Composition may not change the model before its first character.
        if (editorBusy(doc.id)) { schedule(); return; }
        void check('idle');
      }, 900);
    };
    schedule();
    return () => { clearTimeout(timer); if (!openRef.current) cancelCheck(); };
  }, [doc.id, value, markdown, doc.unloaded, open, unavailable, check, cancelCheck]);
  // This component is keyed by document ID by its callers; no cross-document modal state.
  const currentTarget = captureSourcePatchTarget(doc.id);
  const stale = !!review && (review.value !== (currentTarget?.value ?? value) ||
    (!!review.target && (!currentTarget || currentTarget.session !== review.target.session || currentTarget.revision !== review.target.revision)));
  // An unbound review can still be observing a body editor or the other pane's source.
  // Only an explicit, verified handoff below may carry decisions into a new session.
  if (pending && (stale || doc.locked || !markdown || doc.unloaded || (!entering &&
    (pending.session !== (currentTarget?.session ?? captureMarkdownInsertion(doc.id)?.session) ||
     pending.revision !== currentTarget?.revision)))) setPending(null);
  useEffect(() => {
    let live = true;
    if (stale) queueMicrotask(() => { if (live) { previewToken.current++; setPreview(null); } });
    return () => { live = false; };
  }, [stale]);
  const issues = review?.issues.filter(issue => !(ignoredValue === review.value && ignored.includes(issue.id)) && !ignoredRules.includes(issue.rule)).map(issue => {
    const confirmed = issue.choices?.find(choice => choice.id === pending?.items[issue.id]?.choice);
    return confirmed ? { ...issue, patch: confirmed.patch, after: confirmed.after } : issue;
  }) ?? [];
  const text = (key: string, params: Record<string, string | number> = {}) => { let value = t(key); for (const [name, replacement] of Object.entries(params)) value = value.replaceAll(`{${name}}`, String(replacement)); return value; };
  const persistRules = (rules: string[]) => { setIgnoredRules(rules); saveMarkdownReviewPreference(doc.id, { rules, style: includeStyle }); };
  const chosen = issues.filter(issue => pending?.items[issue.id]?.selected && issue.patch);
  const awaitingSelection = !chosen.length && issues.some(issue => issue.choices?.length && issue.patch);
  const orderedIssues = [...issues.filter(issue => issue.kind !== 'style'), ...issues.filter(issue => issue.kind === 'style')];
  const reason = !markdown ? t('TXT 文档不启用 Markdown 语法检查。') : doc.locked ? t('文档已锁定，仍可查看建议；解锁后重新检查才能应用。') : unavailable ? t('当前文档正在处理其他任务，请完成后重试。') : stale ? t('内容或编辑会话已变化，请重新检查。') : editorBusy(doc.id) ? t('请先完成当前输入或插入操作，再重新检查。') : '';
  const undoReady = success && ownsSource && currentTarget?.session === success.target.session && currentTarget.revision === success.target.revision && currentTarget.value === success.target.value && !doc.locked && !editorBusy(doc.id);
  const blocked = busy || entering;
  const failed = t('修复未应用：内容、权限或编辑会话已变化。请重新检查。');
  function close(keepSelection = false) {
    cancelCheck(); setBusy(false); setOpen(false); setError(''); setPreview(null);
    if (!keepSelection) setPending(null);
  }
  const pendingLocation = useRef<{ target: SourcePatchTarget; from: number; to?: number; token: number } | null>(null);
  // A frame can arrive before React commits the dialog's removal. Only place
  // the caret after the modal has released focus and the editor is interactive.
  useEffect(() => {
    if (open || !pendingLocation.current) return;
    const { target, from, to, token } = pendingLocation.current;
    pendingLocation.current = null;
    if (generation.current === token && latest.current.ownsSource && !revealSourcePatch(target, from, to))
      setError(t('内容或编辑会话已变化，请重新检查。'));
  }, [open, t]);
  function locate(target: SourcePatchTarget, from: number, to?: number) {
    close(to !== undefined);
    pendingLocation.current = { target, from, to, token: generation.current };
  }

  async function runSourceAction(action: 'enter' | 'apply' | 'locate', issue?: MarkdownIssue) {
    if (!review || enteringRef.current || busy || reason) return;
    const patches = chosen.map(item => item.patch!).sort((a, b) => a.from - b.from);
    if (action === 'apply') {
      if (!patches.length) return;
      if (patches.some((patch, index) => index > 0 && patch.from < patches[index - 1].to)) {
        setError(t('选择的方案与其他修复范围重叠，请分别处理。')); return;
      }
    }
    const token = generation.current;
    enteringRef.current = true; setEntering(true); setError('');
    try {
      // Acquire this pane even when another pane is already editing the same document.
      // Never rebind a review which was made against a particular source revision.
      if (!review.target) {
        if (!(await latest.current.onSource())) { setError(t('未能进入源码，未修改正文。请重试。')); return; }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      const current = latest.current;
      if (generation.current !== token) return;
      const target = captureSourcePatchTarget(doc.id);
      if (current.doc.id !== doc.id || !current.ownsSource || current.unavailable || current.doc.locked ||
          (action === 'apply' && current.pending !== pending) ||
          !target || editorBusy(doc.id) || target.value !== review.value ||
          (review.target && (review.target.session !== target.session || review.target.revision !== target.revision))) {
        setError(failed); return;
      }
      if (action === 'enter') {
        setReview({ ...review, target });
      } else if (issue) {
        setReview({ ...review, target });
        setPending(all => all && { ...all, session: target.session, revision: target.revision });
        const patch = issue.patch ?? issue.choices?.[0]?.patch;
        if (patch) {
          const { start, end } = difference(patch.before, patch.text);
          locate(target, patch.from + (start === end ? Math.max(0, start - 1) : start), patch.from + end);
        } else locate(target, issue.from, issue.to);
      } else {
        if (!applySourcePatches(target, patches)) { setError(failed); return; }
        const updated = captureSourcePatchTarget(doc.id);
        if (updated) {
          const first = patches[0];
          setSuccess({ count: patches.length, line: chosen.find(item => item.patch === first)!.line, target: updated });
          locate(updated, first.from + difference(first.before, first.text).start);
        } else close();
        setReview(null); setPending(null);
      }
    } catch { setError(failed); }
    finally { enteringRef.current = false; setEntering(false); }
  }

  async function showPreview(issue: MarkdownIssue) {
    const token = ++previewToken.current;
    if (preview?.id === issue.id) { setPreview(null); return; }
    const after = issue.after ?? issue.choices?.[0]?.after;
    if (after === undefined) return;
    try {
      const { renderDocument } = await import('@/lib/markdown');
      if (token !== previewToken.current) return;
      setPreview({ id: issue.id, before: renderDocument(issue.source).html, after: renderDocument(after).html });
      setError(previous => typeof previous === 'string' ? previous : '');
    } catch { if (token === previewToken.current) setError({ preview: true }); }
  }
  function decide(id: string, choice: string | undefined, selected: boolean) {
    setError('');
    setPending({
      session: currentTarget?.session ?? captureMarkdownInsertion(doc.id)?.session,
      revision: currentTarget?.revision,
      items: { ...pending?.items, [id]: { choice, selected } },
    });
  }
  function choose(id: string, choice: string) {
    if (pending?.items[id]?.choice === choice) return;
    decide(id, choice, false);
    previewToken.current++; setPreview(null);
  }
  function ignoreSuggestions(matches: (item: MarkdownIssue) => boolean) {
    const ids = new Set(issues.filter(matches).map(item => item.id));
    setPending(all => filterDecisions(all, id => !ids.has(id)));
    previewToken.current++;
    if (preview && ids.has(preview.id)) setPreview(null);
    setError('');
  }
  function showReview() {
    setUndoValue(null); setError(''); setOpen(true);
    openRef.current = true;
  }
  function undo() {
    if (!undoReady || !runEditorCommand(doc.id, 'undo')) { setError(t('无法撤销，请检查当前文稿。')); return; }
    setSuccess(null); setUndoValue(captureSourcePatchTarget(doc.id)?.value ?? null); setError('');
  }
  const identity = `${side ? side + ' · ' : ''}${doc.name}`;
  const first = orderedIssues[0];
  const summary = !success && !undone && !error && first
    ? text('第{n}行', {n: first.line}) + ' · ' + text(first.reason, first.reasonParams).split(/[；;。]/, 1)[0] : '';
  return <>
    {markdown && <MarkdownInsertDialog active={active} doc={doc} onSource={onSource} unavailable={unavailable || open} t={t} />}
    {!open && markdown && ((issues.length && !stale) || success || undone || error) ? <output className="document-resource-notice format-diagnostic-notice" data-reader-tool aria-live="polite">
      <ScanText aria-hidden="true" /><span>
        <strong>{error || (success ? `${text('已修复{n}处', { n: success.count })} · ${t('尚未保存')}` : undone ? t('已撤销修复') : `${t(issues.some(issue => issue.kind !== 'style') ? '发现疑似格式问题' : '结构与风格建议')} (${issues.length})`)}</strong>
        <small title={identity}>{summary ? summary + ' · ' : ''}{identity}{success && ' · ' + text('第{n}行', { n: success.line })}</small>
      </span>
      <div>{success ? <>
        <Button disabled={unavailable || doc.locked || !!editorBusy(doc.id) || (currentTarget?.value ?? value) !== success.target.value} onClick={() => onSave(doc)}>{t(nativeSave ? '保存修改' : '下载副本')}</Button>
        <Button variant="ghost" disabled={unavailable || !undoReady} onClick={undo}>{t('撤销修复')}</Button>
      </> : null}
        <Button variant="ghost" onClick={() => {
          if (success || undone || error || stale) void check('recheck'); else showReview();
        }}>{t(success || undone ? '继续检查' : '查看建议')}</Button>
        <Button variant="ghost" onClick={() => {
          if (!success && !undone && !error) { setIgnored(issues.map(issue => issue.id)); setIgnoredValue(review?.value ?? null); }
          setSuccess(null); setUndoValue(null); setError(''); setPending(null);
        }}>{t(success || undone || error ? '关闭' : '本次忽略')}</Button></div>
    </output> : null}
    {open && <DialogFrame title={<>{t('检查格式')}<small className="format-review-identity">{identity}</small></>} closeLabel={t('关闭格式检查')} busy={entering} onClose={() => close()} className="format-review-dialog"
      actions={<>
        {(error || reason || entering || awaitingSelection || !!chosen.length) && <span className="format-review-status" role={error ? 'alert' : 'status'}>
          {error || (entering ? t('正在准备源码编辑…') : reason || t(awaitingSelection ? '已选方案，请勾选要修复的位置。' : '应用到源码草稿，可撤销，不自动保存。'))}
        </span>}
        <Button variant="outline" disabled={entering} onClick={() => close()}>{t('取消')}</Button>
        <Button variant="outline" disabled={blocked} onClick={() => { setIgnored([]); void check('recheck'); }}>{t('重新检查')}</Button>
        {review && !review.target && !chosen.length && !awaitingSelection ? <Button variant="outline" disabled={blocked || !!reason} onClick={() => void runSourceAction('enter')}>{t('前往源码修复')}</Button>
          : <Button disabled={blocked || !!reason || !chosen.length} onClick={() => void runSourceAction('apply')}>{text('应用所选{n}处', { n: chosen.length })}</Button>}
      </>}>
      <div className="format-review-controls">
        <p className="format-review-coverage">{t('对比改动，勾选要修复的地方。高亮中的 · 表示空格。')}</p>
        <label className="format-review-style"><input type="checkbox" checked={includeStyle} disabled={blocked} onChange={event => { const style = event.target.checked; setIncludeStyle(style); saveMarkdownReviewPreference(doc.id, { rules: ignoredRules, style }); void check('display', style); }} />{t('显示结构与换行建议')}</label>
      </div>
      <details className="format-review-coverage"><summary>{t('检查覆盖与未覆盖')}</summary><p>{t('本地检查覆盖14类代表问题；不是全文正确性或任意异常自动修复的保证。')}</p>{review?.coverage?.map(item => <p key={item.rule}><strong>{item.rule}</strong> · {t('已检查')}{t('：')}{t(item.detected)}<br />{t('尚未覆盖')}{t('：')}{t(item.uncovered)}</p>)}</details>
      {busy && <output>{t('正在检查，可关闭取消。')}</output>}
      {review?.partial && <output>{t('仅完成部分检查：已达到范围上限，或跳过超长行。没有提示不代表全文正确。')} ({text('已检查{n}行', { n: review.checkedLines })})</output>}
      {!busy && review && !issues.length && <p>{t('本次检查未发现未忽略的疑似问题；不代表全文正确。')}</p>}
      {!busy && orderedIssues.map((issue, index) => <ReviewItem key={issue.id}
        issue={issue} selected={!!pending?.items[issue.id]?.selected} firstStyle={orderedIssues[index - 1]?.kind !== 'style'}
        blocked={blocked} disabled={blocked || !!reason} previewDisabled={blocked || stale}
        choiceId={pending?.items[issue.id]?.choice} preview={preview?.id === issue.id ? preview : undefined}
        t={t} text={text} choose={choose} runSourceAction={runSourceAction} showPreview={showPreview}
        select={(id, checked) => decide(id, pending?.items[id]?.choice, checked)}
        ignore={item => {
          ignoreSuggestions(other => other.id === item.id);
          setIgnored(all => ignoredValue === review?.value ? [...all, item.id] : [item.id]);
          setIgnoredValue(review!.value);
        }}
        ignoreRule={rule => {
          ignoreSuggestions(other => other.rule === rule);
          persistRules([...new Set([...ignoredRules, rule])]);
        }}
      />)}
      {(ignored.length > 0 || ignoredRules.length > 0) && <Button variant="ghost" onClick={() => { setIgnored([]); persistRules([]); }}>{t('恢复已忽略提示')}</Button>}
      {ignoredRules.length > 0 && <small>{t('本篇忽略规则已保留，可随时恢复。')}</small>}
      <span hidden>{revisionTick}</span>
    </DialogFrame>}
  </>;
}
