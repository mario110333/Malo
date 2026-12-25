import { useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { documentPathKey, type OpenDocument, type ReaderDocument as Doc } from '@/lib/documents';
import { documentAssetRoot, sameAssociation, withoutDocumentDraft } from '@/lib/document-association';
import { documentHasDraft } from '@/lib/library-structured';
import { editorBusy, editorValue, refreshEditorDocument } from '@/lib/editor-session';
import { requestNativeFile, type FileBridge } from '@/lib/native-files';
import type { ReaderSnapshot } from '@/lib/reader-storage';
import type { ExternalFileState, useFileMonitor } from './use-file-monitor';

type Review = { target: Doc; disk: OpenDocument; notice?: string; returnOnly?: boolean };
const localChanged = { notice: '当前稿件状态已变，请返回核对。', returnOnly: true };
const diskChanged = { notice: '原文件又有变化，请刷新比较。' };
type Options = {
  desktop?: FileBridge;
  latestLibrary: RefObject<ReaderSnapshot | null>;
  externalFiles: Record<string, ExternalFileState>;
  setExternalFiles: Dispatch<SetStateAction<Record<string, ExternalFileState>>>;
  setDocs: Dispatch<SetStateAction<Doc[]>>;
  checkFile: ReturnType<typeof useFileMonitor>;
  blocked: (doc: Doc) => boolean;
  saveDocument: (saveAs: boolean, target: Doc) => Promise<boolean>;
  confirmTask: (request: { title: string; body: string; action: string }) => Promise<boolean>;
  t: (key: string) => string;
};

function sameLocal(doc: Doc, target: Doc) {
  return sameAssociation(doc, target) && doc.draft === target.draft && doc.content === target.content &&
    documentAssetRoot(doc) === documentAssetRoot(target) && doc.association?.draftSource?.id === target.association?.draftSource?.id;
}

function matchesReview(state: ExternalFileState | undefined, disk: OpenDocument) {
  return state?.kind === 'changed' && !!disk.fileVersion && state.document.fileVersion === disk.fileVersion &&
    state.document.filePath === disk.filePath && state.document.content === disk.content;
}

/** The monitor can advance while either dialog is open. Only an explicit refresh changes the reviewed pair. */
export function useFileReview({ desktop, latestLibrary, externalFiles, setExternalFiles, setDocs, checkFile,
  blocked, saveDocument, confirmTask, t }: Options) {
  const [review, setReview] = useState<Review | null>(null);
  const latest = useRef(externalFiles);
  const loading = useRef(false);
  useLayoutEffect(() => { latest.current = externalFiles; }, [externalFiles]);
  const local = (target: Doc) => {
    const doc = latestLibrary.current?.imported.find(item => item.id === target.id);
    if (!doc || !sameLocal(doc, target) || editorBusy(target.id) || doc.association?.transfer || blocked(doc)) return;
    const value = editorValue(target.id);
    if (value === undefined || value === (doc.draft ?? doc.content)) return doc;
  };

  async function apply(pair: Review) {
    if (loading.current) return false;
    const { target, disk } = pair;
    const reject = (reason: Pick<Review, 'notice' | 'returnOnly'>) => {
      setReview({ target, disk, ...reason });
      return false;
    };
    const validate = async () => {
      const path = target.filePath;
      if (!desktop || !path || !disk.filePath || documentPathKey(target) !== documentPathKey(disk) ||
          !local(target)) return reject(localChanged);
      if (!matchesReview(latest.current[target.id], disk)) return reject(diskChanged);
      // A writer can replace the file between polls. Stat hashes bytes without acquiring a new source.
      try {
        const stat = await requestNativeFile(desktop, { operation: 'stat', path, background: true });
        if (!stat.exists) return reject({ notice: '原文件已移动或删除，当前内容仍保留。' });
        if (stat.filePath !== path || stat.fileVersion !== disk.fileVersion || !matchesReview(latest.current[target.id], disk))
          return reject(diskChanged);
      } catch { return reject({ notice: '暂时无法读取原文件，当前内容仍保留。' }); }
      return !!local(target) || reject(localChanged);
    };
    loading.current = true;
    try {
      if (!await validate()) return false;
      if (documentHasDraft(target)) {
        if (!await confirmTask({
          title: t('重新加载'),
          body: target.name + '\n\n' + t('重新加载会放弃当前草稿，是否继续？'),
          action: t('重新加载'),
        })) return false;
        if (!await validate()) return false;
      }
      if (!local(target) || !refreshEditorDocument(target.id, disk.content))
        return reject(localChanged);
      setDocs(all => all.map(doc => sameLocal(doc, target) ? withoutDocumentDraft({ ...doc, ...disk }) : doc));
      setExternalFiles(previous => {
        if (!matchesReview(previous[target.id], disk)) return previous;
        const next = { ...previous };
        delete next[target.id];
        return next;
      });
      return true;
    } finally { loading.current = false; }
  }

  async function refresh(pair: Review) {
    const { target } = pair;
    const result = await checkFile(target.id, true);
    const doc = local(target);
    if (!doc) setReview({ ...pair, ...localChanged });
    // A writer can undo B back to the original bytes. The monitor reports no
    // change relative to A, but B must no longer be shown as the current file.
    else if (result === null) setReview({ target: doc, disk: {
      name: doc.name, content: doc.content, filePath: doc.filePath, fileVersion: doc.fileVersion,
    } });
    else if (result && typeof result === 'object' && result.kind === 'changed')
      setReview({ target: doc, disk: result.document });
    else setReview({ ...pair, notice: result === 'busy' ? '文件检查正在进行，请稍后重试。' :
      typeof result === 'object' && result.kind === 'missing' ? '原文件已移动或删除，当前内容仍保留。' :
      '暂时无法读取原文件，当前内容仍保留。' });
  }

  const startReview = (target: Doc, disk: OpenDocument, direct: boolean) => {
    if (loading.current) return;
    if (direct) void apply({ target, disk });
    else setReview({ target, disk });
  };
  if (!review) return { startReview, comparison: null };
  const { target, disk, returnOnly } = review;
  const state = externalFiles[target.id];
  const restored = !state && disk.fileVersion === target.fileVersion;
  const notice = review.notice ?? (restored ? '原文件已还原，草稿仍保留。'
    : !matchesReview(state, disk) ? diskChanged.notice : undefined);
  return { startReview, comparison: {
    local: target.draft ?? target.content, disk: disk.content, revision: disk.fileVersion, name: target.name,
    notice: notice && t(notice), onClose: () => setReview(null),
    onReload: notice ? undefined : () => apply(review),
    onRefresh: notice && !returnOnly ? () => refresh(review) : undefined,
    onSaveAs: returnOnly ? undefined : async () => {
      const doc = local(target);
      if (doc) {
        if (await saveDocument(true, doc)) return true;
        // The first save can initialize a legacy association even when the picker is cancelled.
        // Only adopt that initialization, never a relink or a change of text.
        const current = latestLibrary.current?.imported.find(item => item.id === target.id);
        if (current && blocked(current)) {
          setReview({ ...review, notice: '请先返回并查询本次保存结果。', returnOnly: true });
        } else if (!doc.association && current?.association && !current.association.transfer &&
          !current.association.draftSource && sameLocal({ ...current, association: undefined }, doc)) {
          setReview({ ...review, target: current });
        }
        return false;
      }
      setReview({ ...review, ...localChanged });
      return false;
    },
  } };
}
