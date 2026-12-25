import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MaloIcon } from '@/components/malo-icon';
import { Button } from '@/components/ui/button';
import type { ReaderDocument } from '@/lib/documents';
import {
  editorBusy,
  settleActiveEditorInput,
  editorValue,
  activeEditorDocument,
  retainEditorStates,
} from '@/lib/editor-session';
import { requestNativeFile, type FileBridge } from '@/lib/native-files';
import { readOnlyDocumentSource } from '@/lib/document-association';
import { spaceOrigin, revealSpace, type RevealPoint } from '@/lib/space-reveal';
import type { SceneView } from './SpaceScene';
import type { SpaceRef } from '@/lib/space-index';
import { SpaceLanguage, type SpaceText } from './space-text';
import './entry.css';

const Peek = lazy(() => import('./LinkPreview'));

export type SpacePanel = 'files' | 'links' | 'help' | null;
type CameraState = {
  view?: SceneView;
  focus?: string;
  simple?: boolean;
  before?: {
    focus?: string;
    panel: SpacePanel;
    query: string;
    related: string;
  };
};
function sessionMemory() {
  let camera: CameraState = {};
  return {
    read: () => camera,
    clear: () => {
      camera = {};
    },
    set: (part: CameraState) => {
      camera = { ...camera, ...part };
    },
  };
}
export type SpaceMemory = ReturnType<typeof sessionMemory>;
export type SpaceTarget = {
  path: string;
  ref?: SpaceRef;
  pane?: 'main' | 'compare';
};
export type SpaceSession = {
  entryId:string;
  scopeKey:string;
  origin?:RevealPoint;
  originIds: readonly string[];
  entryPath: string;
  authorityPath: string;
  source: string;
  documents: readonly ReaderDocument[];
  bridge: FileBridge;
  memory: SpaceMemory;
  phase: 'map' | 'reading';
};
export function spaceDocument(doc?: ReaderDocument) {
  return doc &&
    !doc.unloaded &&
    doc.fileKind!=='text' &&
    !doc.structured &&
    !doc.formatSource &&
    doc.filePath &&
    /\.(md|markdown)$/i.test(doc.filePath)
    ? doc
    : undefined;
}
function sourceOf(doc: ReaderDocument) {
  return editorValue(doc.id) ?? doc.draft ?? doc.content;
}
function snapshot(docs: readonly ReaderDocument[]) {
  const active = activeEditorDocument();
  if (!active) return docs;
  return docs.map((doc) =>
    doc.id === active && sourceOf(doc) !== doc.content
      ? { ...doc, draft: sourceOf(doc) }
      : doc,
  );
}

type Restore = (target?: {
  side: 'left' | 'right';
  id: string;
}) => Promise<boolean>;
type Props = {
  t: SpaceText;
  originIds: readonly string[];
  authority: (id?: string) => string | undefined;
  documents: readonly ReaderDocument[];
  current?: ReaderDocument;
  bridge?: FileBridge;
  canSwitch: () => boolean;
  retainReading: (signal: AbortSignal) => Promise<boolean>;
  onUnavailable: (doc?: ReaderDocument) => void;
  capture: () => Restore;
  open: (
    entryPath: string,
    to: SpaceTarget,
    signal: AbortSignal,
    restore: Restore,
  ) => Promise<boolean | 'cancelled'>;
  previewDocuments:readonly ReaderDocument[];
  scopeKey:string;
  follow: (link: HTMLAnchorElement,beside?:boolean) => void;
  closePending: boolean;
};

const launchFocus=()=>document.querySelector<HTMLElement>('.malo-library .ms-launch')?.focus({preventScroll:true});

function permitted(scope:Props, item?:ReaderDocument) {
  return !!item?.filePath && scope.previewDocuments.some(doc=>doc.id===item.id && doc.filePath===item.filePath);
}

export function useDocumentSpace(props: Props) {
  'use no memo';
  const { t } = props;
  const [session, setSession] = useState<SpaceSession>();
  const originIds = session?.originIds;
  const [firstId,secondId]=props.originIds;
  const hasLocalView=useMemo(()=>props.previewDocuments.some(doc=>!!doc.filePath&&(doc.id===firstId||doc.id===secondId)),
    [props.previewDocuments,firstId,secondId]);
  useLayoutEffect(() => {
    if (originIds) return retainEditorStates(originIds);
  }, [originIds]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const memory = useRef(new Map<string, SpaceMemory>());
  const restore = useRef<Restore>(undefined);
  const operation = useRef<AbortController>(undefined);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  function authorityFor(doc?: ReaderDocument) {
    if (!doc?.filePath) return;
    const id = props.authority(doc.id);
    const origin =
      session?.authorityPath ??
      (id ? props.documents.find((d) => d.id === id)?.filePath : undefined);
    const prefix = origin?.slice(
      0,
      Math.max(origin.lastIndexOf('/'), origin.lastIndexOf('\\')) + 1,
    );
    return prefix &&
      prefix.length > 3 &&
      doc.filePath.toLowerCase().startsWith(prefix.toLowerCase())
      ? origin
      : undefined;
  }
  const show = session?.phase === 'map';
  const reading = session?.phase === 'reading';
  useEffect(() => () => operation.current?.abort(), []);
  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current || props.closePending) return;
    const ctl = new AbortController();
    operation.current = ctl;
    setBusy(true);
    setNotice('');
    try {
      await fn(ctl.signal);
    } catch {
      if (!ctl.signal.aborted)
        setNotice(t('这次打开未完成，请检查文件、读取范围或编辑状态。'));
    } finally {
      operation.current = undefined;
      if (!ctl.signal.aborted) setBusy(false);
    }
  };
  const [Room,setRoom] = useState<typeof import('./SpaceRoom').default>();
  const [preparing,setPreparing]=useState(false);
  const [problem,setProblem]=useState('');
  const scope=useRef(props.scopeKey);
  const cancelPreparation=useCallback(()=>{
    if(!preparing)return;
    operation.current?.abort();
    setPreparing(false);
    setBusy(false);
    requestAnimationFrame(launchFocus);
  },[preparing]);
  const entryId=session?.entryId;
  const originDoc=entryId ? props.documents.find(doc=>doc.id===entryId) : undefined;
  const validOrigin=!session || !!(originDoc && permitted(props,originDoc) && originDoc.filePath===session.entryPath && session.scopeKey===props.scopeKey);
  const interrupt=useEffectEvent(()=>{
    operation.current?.abort();
    setPreparing(false);
    setBusy(false);
    if (session && !validOrigin) {
      session.memory.clear();
      setProblem(t('空间的读取范围或入口已变化，请回到原工作区重新进入。'));
    }
  });
  useLayoutEffect(()=>{
    if (scope.current!==props.scopeKey || props.closePending || !validOrigin) interrupt();
    if (scope.current!==props.scopeKey) {
      memory.current.clear();
      scope.current=props.scopeKey;
    }
  },[props.scopeKey,props.closePending,session,validOrigin]);
  async function retainReading(signal: AbortSignal) {
    if (!reading) return true;
    if (await latest.current.retainReading(signal) && !signal.aborted) return true;
    if (!signal.aborted) setProblem(t('保存或输入需要处理，原阅读现场保持不变。'));
    return false;
  }
  function enter() {
    if (operation.current || show || props.closePending) return;
    if (!props.canSwitch()) {
      if(activeEditorDocument() && editorBusy(activeEditorDocument()!))
        setProblem(t('请先完成当前输入或插入操作。'));
      return;
    }
    if (session && !validOrigin) return;
    const doc=spaceDocument(session ? originDoc : props.current);
    if (!doc?.filePath || !props.bridge) { props.onUnavailable(props.current); return; }
    const entryPath=doc.filePath, bridge=props.bridge;
    const authorityPath=session?.authorityPath ?? authorityFor(doc) ?? entryPath;
    const {scopeKey}=props;
    const origin=spaceOrigin();
    const active=props.current?.id;
    setPreparing(true);setProblem('');
    void run(async signal=>{
      try {
        if (!permitted(latest.current,doc)) throw new Error('unavailable');
        if (!reading) await settleActiveEditorInput();
        signal.throwIfAborted();
        const [module,stat]=await Promise.all([
          import('./SpaceRoom'),
          requestNativeFile(bridge,{operation:'stat',path:entryPath,background:true},signal),
        ]);
        signal.throwIfAborted();
        if (reading && !await retainReading(signal)) return;
        const live=latest.current, root=spaceDocument(live.documents.find(d=>d.id===doc.id));
        if (live.closePending || live.current?.id!==active || scopeKey!==live.scopeKey) return;
        if (!root || !permitted(live,root) || !live.canSwitch() || root.filePath!==entryPath ||
            !stat.exists || stat.filePath.replaceAll('\\','/').toLowerCase()!==entryPath.replaceAll('\\','/').toLowerCase() ||
            root.fileVersion && stat.fileVersion!==root.fileVersion || readOnlyDocumentSource(root).filePath!==entryPath)
          throw new Error('unavailable');
        setRoom(()=>module.default);
        const docs=snapshot(live.previewDocuments);
        if(session) {
          const old=new Map(session.documents.map(d=>[d.id,d]));
          const changed=sourceOf(root)!==session.source||docs.length!==old.size||docs.some(d=>{
            const previous=old.get(d.id);
            return !previous||previous.draft!==d.draft||previous.content!==d.content||
              previous.fileVersion!==d.fileVersion||previous.filePath!==d.filePath;
          });
          setSession({...session,origin,phase:'map',...(changed?{documents:docs,source:sourceOf(root)}:{})});
          return;
        }
        let saved = memory.current.get(entryPath);
        if (!saved) {
          saved=sessionMemory();
          if(memory.current.size>=16)memory.current.delete(memory.current.keys().next().value!);
          memory.current.set(entryPath,saved);
        }
        restore.current=live.capture();
        setSession({entryId:doc.id,scopeKey,origin,originIds:live.originIds,entryPath,authorityPath,
          source:sourceOf(root),documents:docs,memory:saved,bridge,phase:'map'});
      } catch {
        if (!signal.aborted) {
          setProblem(t('无法进入空间，请检查当前文件、读取范围或编辑状态。'));
          requestAnimationFrame(launchFocus);
        }
      } finally { setPreparing(false); }
    });
  }
  async function leave() {
    const frame=document.querySelector<HTMLElement>('.ms-overlay[open]');
    if (frame) await revealSpace(frame,session?.origin,true);
    restore.current=undefined;
    setProblem('');
    setSession(undefined);
  }
  function exit() {
    if(props.closePending)return;
    void run(async signal => {
      if (!await retainReading(signal)) return;
      if (restore.current && !(await restore.current())) {
        const message=t('暂时无法恢复进入空间前的文档。当前稿件已保留。');
        if(show && validOrigin)setNotice(message);else setProblem(message);
        return;
      }
      await leave();
    });
  }
  const onOpen = (path: string, ref?: SpaceRef, pane?: 'main' | 'compare') => {
    if (!session) return;
    void run(async (signal) => {
      if (!restore.current) return;
      const ok = await latest.current.open(
        session.authorityPath,
        { path, ref, pane },
        signal,
        restore.current,
      );
      if (ok==='cancelled')return;
      if (!ok) {
        if (!signal.aborted) setNotice(t('文件或编辑状态已变化，未切换文档。'));
        return;
      }
      if (pane) await leave();
      else setSession({ ...session, phase: 'reading' });
    });
  };
  useEffect(()=>{
    if(!preparing)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||isCompositionKey(event)||event.defaultPrevented||document.querySelector('dialog:modal'))return;
      event.preventDefault();event.stopPropagation();cancelPreparation();
    };
    window.addEventListener('keydown',cancel,true);
    return ()=>window.removeEventListener('keydown',cancel,true);
  },[preparing,cancelPreparation]);
  const action = useRef(enter);
  useLayoutEffect(() => {
    action.current = preparing ? cancelPreparation : enter;
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        !event.altKey ||
        event.code !== 'KeyG' ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        isCompositionKey(event) ||
        event.repeat ||
        event.defaultPrevented ||
        document.querySelector(
          'dialog[open],[role="dialog"][aria-modal="true"]',
        )
      )
        return;
      event.preventDefault();
      action.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  return {
    show,
    reading, returnToSpace:enter,
    originIds:session?.originIds,
    launch:
      (
        <Button
          type="button"
          className="ms-launch"
          variant="ghost"
          disabled={busy&&!preparing}
          aria-keyshortcuts="Alt+G"
          title={
            preparing?t('取消进入空间'):reading ? t('关闭阅读，回到空间') : t('文档空间') + '  Alt + G'
          }
          aria-label={t(preparing?'取消进入空间':reading ? '关闭阅读，回到空间' : '文档空间')}
          onMouseDown={(event) => {
            // The browser normally collapses a range before the click
            // handler can capture the workspace.
            const range = window.getSelection();
            if (
              !reading &&
              event.button === 0 &&
              range?.rangeCount &&
              !range.isCollapsed &&
              range.anchorNode?.parentElement?.closest('.reader-scroll article')
            )
              event.preventDefault();
          }}
          onClick={preparing ? cancelPreparation : enter}
        >
          <MaloIcon name={reading || preparing ? 'close' : 'space'} />
          <span>{t(preparing?'取消进入空间':reading ? '回到空间' : '空间')}</span>
          {!reading && !preparing && <MaloIcon name="exit" />}
        </Button>
      ),
    content: (
      <SpaceLanguage.Provider value={t}>
        {(preparing||problem)&&!props.closePending&&<div className="ms-preparing">
          <output>{preparing?t('正在打开空间…'):problem}</output>
          {preparing ? <button onClick={cancelPreparation}>{t('取消')}</button> :
            <>
              {validOrigin&&<button onClick={enter}>{t('重试')}</button>}
              {session&&<button onClick={exit}>{t('回到原工作区')}</button>}
              {(!session||validOrigin)&&<button onClick={()=>setProblem('')}>{t('取消')}</button>}
            </>}
        </div>}
        <Suspense fallback={null}>
          {Room && session && validOrigin && (
            <Room
              session={session}
              busy={busy}
              notice={notice}
              onRefresh={() => {
                const docs = snapshot(props.previewDocuments);
                const root = docs.find(
                  (doc) => doc.filePath === session.entryPath,
                );
                setSession({
                  ...session,
                  documents: docs,
                  source: root ? sourceOf(root) : session.source,
                });
              }}
              onExit={exit}
              onOpen={onOpen}
              disabled={props.closePending}
            />
          )}
          {!show && !props.closePending && hasLocalView && (
            <Peek
              key={props.scopeKey}
              documents={props.previewDocuments}
              bridge={props.bridge}
              follow={props.follow}
              entry={authorityFor}
            />
          )}
        </Suspense>
      </SpaceLanguage.Provider>
    ),
  };
}

