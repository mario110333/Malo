import {
  useEffect,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { ReaderDocument } from '@/lib/documents';
import {
  NativeFileError,
  requestNativeFile,
  type FileBridge,
} from '@/lib/native-files';
import {
  mergeFolderScan,
  pathKey,
  withinRoot,
  type LibraryWorkspace,
} from '@/lib/library-workspace';
import { finishImportResult, importSummary, nativeImportStart, nativeImportReason, type ImportResult, type ImportOutcome } from '@/lib/import-results';

type FolderIssue = { path: string; kind: 'missing' | 'permission' | 'access' | 'partial' | 'unknown'; details: string[] };

function markAccessLost(id: string, path: string, error: string) {
  return (workspace: LibraryWorkspace): LibraryWorkspace => ({
    ...workspace,
    roots: workspace.roots.map(root => root.id === id && root.path === path
      ? { ...root, accessLost: true, error }
      : root),
  });
}

export function useLocalFolders(
  bridge: FileBridge | undefined,
  ready: boolean,
  workspace: LibraryWorkspace,
  setWorkspace: Dispatch<SetStateAction<LibraryWorkspace>>,
  getDocuments: () => readonly ReaderDocument[],
  setDocs: Dispatch<SetStateAction<ReaderDocument[]>>,
  t: (key: string, params?: Record<string, string | number>) => string,
  isClosing?: () => boolean,
) {
  'use no memo'; // Native watcher callbacks and scan cancellation are imperative.
  const [activity, setActivity] = useState<Record<string, number>>({});
  const [message, setMessageState] = useState('');
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [reports,setReports] = useState<ImportResult[]>([]);
  const [shownReport,showReport] = useState('');
  const activeReport = reports.find(item=>item.id===shownReport) ?? (importResult?.id===shownReport ? importResult : null);
  const forgetReport = useCallback((id:string)=>{
    setReports(list=>list.filter(item=>item.id!==id));
    setImportResult(result=>result?.id===id?null:result);
    showReport(current=>current===id?'':current);
  },[]);
  const [details, setDetails] = useState<string[]>([]);
  const latestImportOrder = useRef(-1);
  const nativeBatches = useRef(new Map<string, { result: ImportResult; folders: Promise<void>[] }>());
  const setMessage = (value: string) => { setMessageState(value); setImportResult(null); };
  const trackImport = useCallback((value: ImportResult) => { latestImportOrder.current = Math.max(latestImportOrder.current, value.order); }, []);
  const reportImport = useCallback((value: ImportResult) => {
    // Retain each batch in its own task, including late confirmations,
    // without promoting an older receipt above a more recent import.
    if (value.complete && (value.items.length>1 || value.cancelled || value.error ||
        value.items.some(item=>item.warning || !['added','existing'].includes(item.status)))) {
      setReports(list=>[value,...list.filter(item=>item.id!==value.id)].sort((a,b)=>b.order-a.order));
    }
    if (value.order < latestImportOrder.current) return false;
    latestImportOrder.current = value.order;
    setImportResult(value); setMessageState(''); setDetails([]);
    return true;
  }, []);
  const recordNativeImport = useCallback((id: string, key: string, outcome: ImportOutcome) => {
    const batch = nativeBatches.current.get(id);
    if (!batch) return null;
    batch.result = { ...batch.result, items: batch.result.items.map(item => item.key === key ? { ...item, ...outcome } : item) };
    if (batch.result.complete) reportImport(batch.result);
  }, [reportImport]);
  const completeNativeImport = useCallback(async (id: string, outcomes: unknown[]) => {
    const batch = nativeBatches.current.get(id);
    if (!batch) return;
    await Promise.allSettled(batch.folders);
    let cancelled = false;
    for (const value of outcomes) {
      if (!value || typeof value !== 'object') continue;
      const entry = value as Record<string, unknown>;
      const item = batch.result.items.find(item => item.key === entry.key);
      if (!item || item.status !== 'pending') continue;
      const outcome: ImportOutcome = entry.status === 'skipped' ? { status: 'skipped', reason: '此格式不在当前导入支持范围内。' }
        : entry.status === 'failed' ? { status: 'failed', reason: nativeImportReason(typeof entry.code === 'string' ? entry.code : '') }
        : entry.status === 'cancelled' ? { status: 'unprocessed', reason: '已取消，未处理；此前提交的结果保留。' }
        : { status: 'unconfirmed', reason: '接纳结果尚未确认，已有资料与保护引用保留，请检查文件变更。' };
      if (entry.status === 'cancelled') cancelled = true;
      recordNativeImport(id, item.key, outcome);
    }
    batch.result = finishImportResult(batch.result, cancelled || batch.result.cancelled);
    return reportImport(batch.result) ? batch.result : null;
  }, [recordNativeImport, reportImport]);
  const [issues, setIssues] = useState<Record<string, FolderIssue>>({});
  const running = useRef(new Set<string>());
  const queued = useRef(new Set<string>());
  const restoreTokens = useRef(new Map<string, string>());
  const roots = useRef(workspace.roots);
  const exclusions = useRef(workspace.excludedPaths ?? []);
  useLayoutEffect(() => {
    roots.current = workspace.roots;
    exclusions.current = workspace.excludedPaths ?? [];
  }, [workspace.roots, workspace.excludedPaths]);
  const active = useRef(true);
  const liveIssues = (previous: Record<string, FolderIssue>) => Object.fromEntries(Object.entries(previous).filter(([id, issue]) => roots.current.some(root => root.id === id && pathKey(root.path) === pathKey(issue.path))));
  const refresh = async (path: string, announce = false) => {
    if (!bridge) return;
    const root = roots.current.find(r => pathKey(r.path) === pathKey(path));
    if (!root) return;
    const current = () => active.current && roots.current.some(r => r.id === root.id && pathKey(r.path) === pathKey(path));
    if (running.current.has(pathKey(path))) {
      queued.current.add(path);
      return;
    }
    running.current.add(pathKey(path));
    setActivity((prev) => ({ ...prev, [path]: 0 }));
    try {
      const result = await requestNativeFile(bridge, {
        operation: 'scan-folder',
        path,
      });
      if (!current()) return;
      if (pathKey(result.root) !== pathKey(path)) throw new NativeFileError('invalid-result');
      setDocs((existing) => current() ? mergeFolderScan(existing, result, exclusions.current) : existing);
      setIssues(previous => {
        const next = liveIssues(previous); delete next[root.id];
        if (result.skipped.length) next[root.id] = { path, kind: 'partial', details: [...result.skipped] };
        return next;
      });
      setWorkspace((w) => ({
        ...w,
        roots: w.roots.map((r) =>
          r.id === root.id && pathKey(r.path) === pathKey(path)
            ? {
                ...r,
                accessLost: undefined,
                error: result.skipped.length
                  ? t('部分目录无法读取，请查看详情。')
                  : undefined,
              }
            : r,
        ),
      }));
      if (announce || result.skipped.length) {
        setMessage(
          t('找到 {n} 篇可阅读文档，其他格式已隐藏。', {
            n: result.documents.length,
          }),
        );
        setDetails(result.skipped);
      }
      return result.skipped.length ? { warning: '文件夹已接入，但部分位置读取失败；已发现内容保留。', details: [...result.skipped] } : undefined;
    } catch (error) {
      if (!current()) return;
      const cancelled =
        error instanceof NativeFileError && error.code === 'cancelled';
      if (cancelled) setMessage(t('扫描已取消，已发现的文档仍保留。'));
      else {
        const code = error instanceof NativeFileError ? error.code : '';
        setIssues(previous => ({ ...liveIssues(previous), [root.id]: { path, kind: code === 'not-found' ? 'missing' : code === 'access-denied' ? 'permission' : code === 'not-opened' ? 'access' : 'unknown', details: [] } }));
        setWorkspace((w) => ({
          ...w,
          roots: w.roots.map((r) =>
            r.id === root.id && pathKey(r.path) === pathKey(path)
              ? { ...r, accessLost: code==='access-denied'||code==='not-opened'||r.accessLost, error: t(error instanceof NativeFileError && error.code === 'access-denied' ? '没有权限读取此文件夹，请检查电脑上的访问权限。' : error instanceof NativeFileError && error.code === 'not-found' ? '原文件夹已移动或删除，请重新定位。' : error instanceof NativeFileError && error.code === 'not-opened' ? '请重新选择此目录以恢复本地访问。' : '文件夹暂时无法访问，请刷新或重新定位。') }
              : r,
          ),
        }));
      }
      return { warning: cancelled ? '扫描已取消，已发现的文档仍保留。' : '文件夹已接入，但扫描未完成；请查看文件夹状态。', details: [] as string[] };
    } finally {
      running.current.delete(pathKey(path));
      if (active.current) {
        setActivity((prev) => {
          const next = { ...prev };
          delete next[path];
          return next;
        });
        if (
          queued.current.delete(path) &&
          roots.current.some((r) => pathKey(r.path) === pathKey(path))
        )
          setTimeout(() => void refresh(path), 0);
      }
    }
  };
  const add = async (path?: string, replaceId?: string) => {
    if (!bridge) {
      setMessage(t('请在 Windows 桌面版中添加本地文件夹。'));
      return;
    }
    const old = replaceId ? roots.current.find(root => root.id === replaceId) : undefined;
    const current = () => active.current && (!replaceId || !!old && roots.current.some(root => root.id === old.id && pathKey(root.path) === pathKey(old.path)));
    if (!current()) return;
    try {
      const result = path
        ? { root: path }
        : await requestNativeFile(bridge, {
            operation: 'pick-folder',
          });
      // The native picker granted access before returning. Undo only our own
      // unused selection, and never release a root another operation adopted.
      const releaseSelection = async () => {
        if (!path && !roots.current.some(r => pathKey(r.path) === pathKey(result.root))) {
          await disconnect(result.root);
        }
      };
      if (!current()) { await releaseSelection(); setMessage(t('文件夹位置已变化，请重新打开该文件夹的问题。')); return; }
      const existing = roots.current.find(
        (r) => pathKey(r.path) === pathKey(result.root),
      );
      if (existing) {
        if (existing.id === replaceId) return await refresh(existing.path, true);
        setWorkspace((w) => ({
          ...w,
          expanded: [...new Set([...w.expanded, existing.id, 'local'])],
        }));
        setMessage(t('此文件夹已在工作区中。'));
        return existing.error ? { warning: existing.error, details: issues[existing.id]?.details ?? [] } : undefined;
      }
      const root = { id: replaceId ?? crypto.randomUUID(), path: result.root };
      const previousRoots = roots.current;
      const remap = (value: string) => old && (pathKey(value) === pathKey(old.path) || withinRoot(value, old.path))
        ? result.root.replace(/[\\/]$/, '') + value.slice(old.path.replace(/[\\/]$/, '').length) : value;
      const coveredElsewhere = (value: string) => previousRoots.some(other => other.id !== replaceId && (pathKey(value) === pathKey(other.path) || withinRoot(value, other.path)));
      if (old) {
          const moving = (value: string) => withinRoot(value, old.path) && !coveredElsewhere(value);
          const conflict = () => {
            const occupied = new Set<string>();
            const targets = new Set<string>();
            for (const { filePath } of getDocuments()) {
              if (!filePath) continue;
              if (!moving(filePath)) { occupied.add(pathKey(filePath)); continue; }
              const target = pathKey(remap(filePath));
              if (targets.has(target)) return true;
              targets.add(target);
            }
            for (const target of targets) if (occupied.has(target)) return true;
            return false;
          };
          const inUse = t('新位置的文件已关联其他文档，原位置未变。请另选文件夹。');
          if (conflict()) { await releaseSelection(); setMessage(inUse); return; }
          try { await disconnect(old.path); }
          catch (error) { await releaseSelection(); throw error; }
          // A new document or overlapping root may have arrived during disconnect.
          const changed = !current() || previousRoots.length !== roots.current.length ||
            previousRoots.some(r => !roots.current.some(now => now.id === r.id && now.path === r.path));
          if (changed || conflict()) {
            try {
              if (current()) {
                await restoreAccess(old.path);
                void refresh(old.path);
              }
              setMessage(changed ? t('文件夹位置已变化，请重新打开该文件夹的问题。') : inUse);
            } catch {
              const error = t('请重新选择此目录以恢复本地访问。');
              setWorkspace(markAccessLost(old.id, old.path, error));
              setMessage(error);
            } finally {
              await releaseSelection();
            }
            return;
          }
          // Relocation preserves existing content/identity but forces a new disk baseline check.
          setDocs((docs) =>
            docs.map((d) =>
              d.filePath && moving(d.filePath)
                ? {
                    ...d,
                    filePath: remap(d.filePath),
                    assetRoot: remap(d.filePath).replace(/[\\/][^\\/]+$/, ''),
                    missing: false,
                  }
                : d,
            ),
          );
      }
      restoreTokens.current.delete(pathKey(result.root));
      const relocateExclusions = (values: string[] = []) => [...new Set(values.flatMap(value => {
        const moved = remap(value);
        const shared = coveredElsewhere(value) || previousRoots.some(other => other.id !== replaceId && withinRoot(other.path, value));
        return moved === value ? [value] : shared ? [value, moved] : [moved];
      }))];
      if (old) exclusions.current = relocateExclusions(exclusions.current);
      roots.current = [
        ...roots.current.filter((r) => r.id !== replaceId),
        root,
      ];
      setWorkspace((w) => ({
        ...w,
        roots: [...w.roots.filter((r) => r.id !== replaceId), root],
        ...(old ? { excludedPaths: relocateExclusions(w.excludedPaths) } : {}),
        expanded: [...new Set([...w.expanded, root.id, 'local'])],
      }));
      return await refresh(root.path, true);
    } catch (error) {
      if (!(error instanceof NativeFileError && error.code === 'cancelled'))
        setMessage(t('添加文件夹失败，请重试。'));
    }
  };
  const cancel = async (path: string) => {
    queued.current.delete(path);
    if (bridge)
      await requestNativeFile(bridge, { operation: 'cancel-scan', path }).catch(
        () => {},
      );
  };
  const disconnect = async (path: string) => {
    queued.current.delete(path);
    if (!bridge) throw new NativeFileError('not-opened');
    const result = await requestNativeFile(bridge, {
      operation: 'disconnect-folder',
      path,
    });
    if (typeof result.restoreToken !== 'string')
      throw new NativeFileError('invalid-result');
    restoreTokens.current.set(pathKey(path), result.restoreToken);
    setIssues(previous => Object.fromEntries(Object.entries(previous).filter(([, issue]) => pathKey(issue.path) !== pathKey(path))));
  };
  const restoreAccess = async (path: string) => {
    const key = pathKey(path);
    const token = restoreTokens.current.get(key);
    if (!bridge || !token) throw new NativeFileError('not-opened');
    await requestNativeFile(bridge, {
      operation: 'restore-folder',
      path,
      restoreToken: token,
    });
    restoreTokens.current.delete(key);
  };
  const refreshLatest = useEffectEvent((path: string) => refresh(path));
  const addLatest = useEffectEvent((path: string) => add(path));
  useEffect(() => {
    active.current = true;
    if (!ready || !bridge) return;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const changed = (path: string) => {
      clearTimeout(timers.get(path));
      timers.set(
        path,
        setTimeout(() => {
          timers.delete(path);
          if (roots.current.some((r) => pathKey(r.path) === pathKey(path)))
            void refreshLatest(path);
        }, 600),
      );
    };
    const receive = (event: MessageEvent) => {
      const data = event.data;
      const start = nativeImportStart(data);
      if (start) {
        if (typeof data.retryOf === 'string' && data.retryOf) forgetReport(data.retryOf);
        nativeBatches.current.set(start.id, { result: start, folders: [] }); trackImport(start);
        if (nativeBatches.current.size > 16) {
          const settled = Array.from(nativeBatches.current.entries()).find(([,batch])=>
            batch.result.complete && !batch.result.items.some(item=>item.status==='unconfirmed'));
          if (settled) nativeBatches.current.delete(settled[0]);
        }
      }
      if (data?.type === 'close-request') {
        for (const batch of nativeBatches.current.values()) if (!batch.result.complete) {
          batch.result = finishImportResult(batch.result, true); reportImport(batch.result);
        }
      }
      if (data?.type === 'workspace-folder' && typeof data.root === 'string') {
        const id = typeof data.importBatchId === 'string' ? data.importBatchId : '', key = String(data.importIndex);
        if (isClosing?.() || nativeBatches.current.get(id)?.result.cancelled) { recordNativeImport(id, key, { status: 'unprocessed', reason: '已取消，未处理；此前提交的结果保留。' }); return; }
        const existed = roots.current.some(root => pathKey(root.path) === pathKey(data.root));
        const work = addLatest(data.root).then(scan => {
          const root = roots.current.find(root => pathKey(root.path) === pathKey(data.root));
          recordNativeImport(id, key, root ? { status: existed ? 'existing' : 'added', folderId: root.id, reason: existed ? '此文件夹已在工作区中。' : '文件夹已接入；扫描详情沿文件夹状态查看。', warning: scan?.warning, details: scan?.details } : { status: 'failed', reason: '接入目录未完成，原工作区保留。' });
        });
        nativeBatches.current.get(id)?.folders.push(work); void work;
      }
      if (data?.type === 'unsupported-files' && Array.isArray(data.names)) {
        setMessage(
          data.names.length === 1
            ? t('无法打开「{name}」。目前支持 Markdown 和 TXT 文件。', {
                name: data.names[0],
              })
            : t('无法打开以下文件。目前支持 Markdown 和 TXT 文件。'),
        );
        setDetails(data.names);
      }
      if (data?.type === 'file-import-result') {
        if (typeof data.batchId === 'string' && nativeBatches.current.has(data.batchId)) return;
        const unsupported: string[] = data.unsupported ?? [];
        const failed: string[] = data.failed ?? [];
        const failedFolders: string[] = data.failedFolders ?? [];
        const folders: number = data.folders ?? 0;
        setMessage(
          folders || failedFolders.length
            ? t('已添加 {n} 个文件，接入 {f} 个文件夹，跳过 {m} 项。', {
                n: data.added, f: folders, m: unsupported.length + failed.length + failedFolders.length,
              })
            : data.added === 0 && unsupported.length === 1 && !failed.length
            ? t('无法打开「{name}」。目前支持 Markdown 和 TXT 文件。', {
                name: unsupported[0],
              })
            : t('已添加 {n} 个文件，跳过 {m} 个文件。', {
                n: data.added,
                m: unsupported.length + failed.length,
              }),
        );
        setDetails([
          ...failedFolders.map((name) =>
            t('无法接入文件夹「{name}」，请检查权限后重试。', { name }),
          ),
          ...unsupported.map((name) =>
            t('无法打开「{name}」。目前支持 Markdown 和 TXT 文件。', { name }),
          ),
          ...failed.map((name) =>
            t('读取「{name}」失败，请检查权限后重试。', { name }),
          ),
        ]);
      }
      if (data?.type === 'folder-changed') changed(data.root);
      if (data?.type === 'folder-watch-error')
        setMessage(t('目录监听暂不可用，将在返回窗口时刷新，也可手动刷新。'));
      if (
        data?.type === 'folder-progress' &&
        running.current.has(pathKey(data.root)) &&
        roots.current.some((r) => pathKey(r.path) === pathKey(data.root))
      ) {
        setDocs((docs) =>
          mergeFolderScan(docs, {
            root: data.root,
            documents: data.documents,
            skipped: [],
            hidden: 0,
            complete: false,
          }, exclusions.current),
        );
        setActivity((prev) => ({
          ...prev,
          [data.root]: (prev[data.root] ?? 0) + data.documents.length,
        }));
      }
    };
    const focus = () => roots.current.forEach((r) => changed(r.path));
    bridge.addEventListener('message', receive);
    window.addEventListener('focus', focus);
    roots.current.forEach((r) => void refreshLatest(r.path));
    return () => {
      active.current = false;
      timers.forEach(clearTimeout);
      bridge.removeEventListener('message', receive);
      window.removeEventListener('focus', focus);
    };
  }, [ready, bridge, setDocs, t, trackImport, isClosing, reportImport, recordNativeImport, forgetReport]);
  return {
    add,
    refresh,
    disconnect,
    restoreAccess,
    cancel,
    activity,
    message: importResult ? importSummary(importResult, t) : message,
    details,
    importResult, reports, activeReport, showReport, forgetReport,
    reportImport,
    trackImport,
    recordNativeImport,
    completeNativeImport,
    issues,
    report: (message: string, details: string[]) => {
      setMessage(message);
      setDetails(details);
    },
    dismiss: () => {
      setMessage('');
      setDetails([]);
    },
  };
}
