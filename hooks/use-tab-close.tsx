import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DraftOrigin, DraftCloseOptions } from '@/components/draft-close-options';
import type { CloseAction } from '@/lib/document-close';
import { DialogFrame } from '@/components/dialog-frame';
import { Button } from '@/components/ui/button';
import { changeSession, comparable, serializeTabs, workspaceId } from '@/lib/workspace-session';
import { current, type WorkspaceView } from '@/lib/workspace-views';
import { discardDocumentDraft, documentHasDraft } from '@/lib/library-structured';
import { sameAssociation } from '@/lib/document-association';
import { activeEditorDocument, editorBusy } from '@/lib/editor-session';
import type { ReaderDocument as Doc } from '@/lib/documents';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import type { useWorkspaceSession } from './use-workspace-session';

type Options = {
  tabs: ReturnType<typeof useWorkspaceSession>;
  snapshot: () => ReaderSnapshot | null;
  updateSnapshot: (next:ReaderSnapshot) => void;
  documents: Doc[];
  storage: ReaderStorage;
  setDocs: React.Dispatch<React.SetStateAction<Doc[]>>;
  t: (label: string) => string;
  native: boolean;
  blocked: () => boolean;
  returnFromReading?: () => void;
  unresolved: (doc: Doc) => boolean;
  exitEditing: () => Promise<boolean>;
  changed: (empty: boolean, closed?: string) => void;
  save: (as: boolean, doc: Doc, onSaved?: (doc: Doc) => void) => Promise<boolean>;
  exclusive: <T>(run: () => Promise<T>) => Promise<T>;
  report: (message: string) => void;
};
type Choice = CloseAction;
type Prompt = { view: WorkspaceView; doc: Doc; side: 'left' | 'right' | 'single' };

function unchanged(first: Doc, next: Doc) {
  return sameAssociation(first, next) && first.content === next.content && first.draft === next.draft &&
    first.structured?.revision === next.structured?.revision &&
    first.association?.draftSource?.id === next.association?.draftSource?.id;
}

export function useTabClose(opts: Options) {
  const { tabs, t } = opts;
  const readTabs = tabs.read;
  const [prompt, setPrompt] = useState<Prompt>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function close(view: WorkspaceView, choice?: Choice) {
    if (pending.current || opts.blocked()) return;
    const live=tabs.read().views;
    if (opts.returnFromReading && live && (live.right?.id===live.inputGroup?live.right:live.left).current===view.viewId) {
      opts.returnFromReading();return;
    }
    pending.current = true;
    const fail = (message: string) => (choice ? setProblem : opts.report)(t(message));
    setProblem('');
    try {
      const state = tabs.read();
      const views = state.views;
      if (!views) return;
      const group = [views.left, views.right].find(candidate =>
        candidate?.tabs.some(tab => tab.viewId === view.viewId && tab.place.id === view.place.id));
      if (!group) return;
      const id = view.place.id;
      const showing = group.current === view.viewId;
      const changingShape = showing && group.tabs.length === 1;
      const editing = activeEditorDocument();
      if (showing && (editing === id || changingShape || opts.snapshot()?.imported.find(doc=>doc.id===id)?.structured)) {
        if (editing && editorBusy(editing)) return fail('请先完成当前输入或插入操作。');
        if (!await opts.exitEditing()) return;
      }
      const live = tabs.read();
      const snapshot = opts.snapshot();
      const doc = snapshot?.imported.find(item => item.id === id);
      if (!doc || !snapshot || !live.views || opts.blocked()) return;
      const all = [...live.views.left.tabs, ...live.views.right?.tabs ?? []];
      if (!all.some(item => item.viewId === view.viewId) || (showing &&
          live.views.left.current !== view.viewId && live.views.right?.current !== view.viewId)) return;
      const last = !all.some(tab => tab.viewId !== view.viewId && tab.place.id === id);
      if (last && opts.unresolved(doc)) return fail('保存结果尚未确认，请先核对写入。');
      if (last && !choice && documentHasDraft(doc)) {
        setPrompt({ view, doc, side: !views.right ? 'single' : group === views.left ? 'left' : 'right' });
        return;
      }
      if (choice && (!last || !prompt || !unchanged(prompt.doc, doc))) return fail('草稿已变化，请返回文档重新检查。');
      const index = group.tabs.findIndex(tab => tab.viewId === view.viewId);
      const canCompare = (key: string) => comparable(snapshot.imported.find(item => item.id === key));
      const candidates = [...group.tabs.slice(index + 1), ...group.tabs.slice(0, index).reverse()];
      const adjacent = candidates.find(item => !views.right || canCompare(item.place.id));
      const action = { type: 'close' as const, viewId: view.viewId, nextViewId: adjacent?.viewId };
      let next = changeSession(live, action, canCompare);
      if (!next && showing && candidates.length && views.right) {
        // No compatible neighbour on this side. Keep the other group and
        // merge background tabs before closing the original view.
        const merged = changeSession(live, { type:'exit', keep:group.id === views.left.id ? 'right' : 'left' }, canCompare);
        if (merged) next = changeSession(merged, action, canCompare);
      }
      if (!next) return;
      if (choice) {
        setBusy(true);
        if (choice === 'save' || choice === 'saveAs') {
          let receipt: Doc | undefined;
          if (!await opts.save(choice === 'saveAs', doc, saved => { receipt = saved; })) return fail('保存未完成，文档仍在。');
          const after = opts.snapshot()?.imported.find(item => item.id === id);
          if (!after || opts.unresolved(after) || documentHasDraft(after) || (receipt && !sameAssociation(receipt, after)))
            return fail('稿件仍有修改或写入待核对，请回到文档。');
        } else {
          const committed = next;
          await opts.exclusive(async () => {
            const base = opts.snapshot();
            const target = base?.imported.find(item => item.id === id);
            if (!base || !target || !unchanged(doc,target) || opts.unresolved(target)) throw new Error('stale-tab');
            const replacement = choice === 'discard' ? discardDocumentDraft(target) : target;
            const imported = base.imported.map(item => item.id === id ? replacement : item);
            const saved = { ...base, imported, tabSession: serializeTabs(committed.views),
              activeId: workspaceId(committed.views), comparison: committed.comparison };
            await opts.storage.saveIfCurrent({ ...saved, imported: imported.filter(item => item.origin === '本地导入') },
              () => opts.snapshot() === base && tabs.read().views === live.views && !opts.blocked());
            if (opts.snapshot() !== base || tabs.read().views !== live.views) throw new Error('stale-tab');
            opts.updateSnapshot(saved);
            if (replacement !== target) opts.setDocs(items => items.map(item =>
              item.id === id && unchanged(item,target) ? replacement : item));
          });
        }
      }
      if (tabs.read().views !== live.views || opts.blocked()) return fail('阅读现场已变化，请重新选择要关闭的标签。');
      if (changingShape && next.views) {
        const retained = current(next.views.left);
        const keep = retained.place.id;
        const position = live.comparison.paired?.id === keep
          ? live.comparison.paired.positions[group === views.left ? 'right' : 'left'] : live.comparison.positions[keep];
        const snapshot = opts.snapshot();
        if (position && snapshot) opts.updateSnapshot({ ...snapshot, positions: { ...snapshot.positions, [keep]: position } });
      }
      tabs.publish(next);
      opts.changed(!next.views, showing ? id : undefined);
      setPrompt(undefined);
    } catch {
      fail('未能确认本机保留，标签仍在。请重试或另存文件。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const action = useRef(close);
  useLayoutEffect(() => { action.current = close; });
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || isCompositionKey(event) || event.repeat || !event.ctrlKey || event.altKey ||
          event.shiftKey || event.key.toLowerCase() !== 'w' || document.querySelector('dialog:modal')) return;
      const views = readTabs().views;
      if (!views) return;
      event.preventDefault();
      const group = views.right?.id === views.inputGroup ? views.right : views.left;
      void action.current(current(group));
    }
    window.addEventListener('keydown',key);
    return () => window.removeEventListener('keydown',key);
  }, [readTabs]);
  const cancel = () => { if (!pending.current) setPrompt(undefined); };
  const doc = prompt?.doc;
  const blocked = doc && opts.unresolved(opts.documents.find(item=>item.id===doc.id) ?? doc);
  return { close, open: !!prompt, dialog: prompt && doc && <DialogFrame title={t('关闭前要保存修改吗？')} onClose={cancel}
    className="malo-close-tab" closeLabel="" busy={busy} initialFocus="[data-return]" dismissOnBackdrop={false}
    actions={!busy && <Button variant="ghost" data-return onClick={cancel}>{t('回到编辑')}</Button>}>
    <DraftOrigin doc={doc} side={prompt.side !== 'single' ? t(prompt.side === 'left' ? '左栏' : '右栏') : undefined} t={t}/>
    {(problem || blocked) && <p role="alert">{blocked ? t('保存结果尚未确认，请先核对写入。') : problem}</p>}
    {busy ? <output>{t('正在处理，请稍候…')}</output> :
      <DraftCloseOptions t={t} doc={doc} native={opts.native} blocked={blocked} offerAs={!!problem}
        onChoose={choice=>void close(prompt.view,choice)}/>}
  </DialogFrame> };
}
