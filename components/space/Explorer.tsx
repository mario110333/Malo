import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  BookOpen,
  CircleHelp,
  Focus,
  FolderOpen,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  SPACE_FILES,
  spaceError,
  spaceKey,
  spaceLabels,
  type SpaceGraph,
  type SpaceIndex,
  type SpaceNode,
} from '@/lib/space-index';
import { indexRelations } from '@/lib/space-relations';
import { spaceShareLabel } from '@/lib/space-path';
import type { SpaceMemory, SpacePanel as Panel } from './SpaceEntry';
import { SpaceScene, type SceneApi } from './SpaceScene';
import {
  ExplorerPreview,
  type PreviewApi,
  type SpaceActions,
} from './ExplorerPreview';
import { useSpaceText } from './space-text';
import './explorer.css';

type Props = SpaceActions & {
  index: SpaceIndex;
  memory: SpaceMemory;
  startAt: string;
  paused: boolean;
  onExit: () => void;
  onChoose: () => void;
  onClearRoots?: () => void;
  onAnalyze?: (files: { id: string; label: string }[]) => void;
  refresh: () => void;
};
const tail = (p: string) => p.split(/[\\/]/).slice(-2).join(' / ');
const nothing: SpaceGraph = {
  root: '',
  nodes: [],
  edges: [],
  processed: 0,
  maxFiles: 0,
  resumed: 0,
  limited: false,
  done: false,
  roots: [],
  skipped: 0,
  inaccessible: 0,
  discovered: 0,
  read: 0,
  failed: 0,
  denied: 0,
  references: 0,
  limits: [],
  phrasesLimited: false,
  phrases: new Map(),
};

export default function Explorer({
  index,
  startAt,
  memory,
  paused,
  onRead,
  onExit,
  onChoose,
  onClearRoots,
  onAnalyze,
  refresh,
  onExplain,
  compareUnlinked,
}: Props) {
  const t = useSpaceText();
  const [scan, set] = useState<{ index: SpaceIndex; graph: SpaceGraph }>();
  const g = scan?.index === index ? scan.graph : nothing;
  const [progress, update] = useState(0),
    [failure, fail] = useState(false);
  const [limit, raise] = useState(0);
  const [stopped, stop] = useState(false);
  const scanning = useRef<AbortController | null>(null);
  const scanned = useRef<{ index: SpaceIndex; limit: number } | null>(null);
  const [selected, select] = useState<string | null>(
    memory.read().focus ?? null,
  );
  const [wantsSimple, simplify] = useState(memory.read().simple ?? false);
  const model = useMemo(() => indexRelations(g), [g]);
  const simple = wantsSimple && !!selected && model.nodes.has(selected);
  const [panel, panelTo] = useState<Panel>(null),
    [query, find] = useState(''),
    [related, filterLinks] = useState('');
  const cam = useRef<SceneApi | null>(null);
  const peek = useRef<PreviewApi | null>(null);
  const host = useRef<HTMLDivElement>(null),
    list = useRef<HTMLInputElement>(null);
  const remember = useCallback(() => {
    const view = cam.current?.getView();
    if (view) memory.set({ view });
  }, [memory]);
  const leaveSimple = useCallback(() => {
    const back = memory.read().before;
    const id =
      back?.focus && (!g.done || g.nodes.some((n) => n.id === back.focus))
        ? back.focus
        : undefined;
    peek.current?.close();
    select(id ?? null);
    simplify(false);
    find(back?.query ?? '');
    filterLinks(back?.related ?? '');
    panelTo(back?.panel === 'links' && !id ? null : (back?.panel ?? null));
    memory.set({ focus: id, simple: false, before: undefined });
  }, [memory, g]);
  const cancelPendingDetail = () => {
    if (!wantsSimple || simple) return;
    simplify(false);
    select(null);
    memory.clear();
  };
  const pick = (id: string | null) => {
    cancelPendingDetail();
    if (!id && simple) return leaveSimple();
    peek.current?.close();
    filterLinks('');
    select(id);
    memory.set({ focus: id ?? undefined });
    panelTo(null);
  };
  const enter = (id: string) => {
    pick(id);
    host.current?.querySelector('canvas')?.focus({ preventScroll: true });
  };
  const reset = useCallback(() => {
    memory.clear();
    find('');
    filterLinks('');
    select(null);
    simplify(false);
    panelTo(null);
    peek.current?.close();
    cam.current?.reset();
  }, [memory]);
  useEffect(() => {
    if (
      paused ||
      (scanned.current?.index === index && scanned.current.limit === limit)
    )
      return;
    const cancel = new AbortController();
    scanning.current = cancel;
    const atStart = performance.now();
    // A new visit has no live graph. Keep the saved view for the complete
    // layout, but let the reader use newly checked files immediately. When
    // returning from an edit, restore the open map as one coherent view.
    const restoring = !!scanned.current && !!memory.read().view;
    let lastPaint = 0;
    queueMicrotask(() => {
      if (!cancel.signal.aborted) {
        update(0);
        fail(false);
        stop(false);
      }
    });
    void index
      .scan({
        maxFiles: limit || undefined,
        resume: true,
        signal: cancel.signal,
        onProgress: (part) => {
          if (cancel.signal.aborted || part.done) return;
          update(part.processed);
          const now = performance.now();
          if (
            restoring ||
            (part.processed < 2 && part.nodes.length !== 1) ||
            (part.discovered < 128 && now - atStart <= 350) ||
            (lastPaint && (now - lastPaint < 1600 || peek.current?.active()))
          )
            return;
          // Keep the list and the map useful while new files are being read.
          // A restarted scan must catch up before replacing its prior batch.
          lastPaint = now;
          set((last) =>
            last?.index === index &&
            (last.graph.done || last.graph.processed >= part.processed)
              ? last
              : { index, graph: part },
          );
        },
      })
      .then((graph) => {
        if (cancel.signal.aborted) return;
        scanning.current = null;
        const wanted = memory.read().focus;
        const target = wanted ? spaceKey(wanted) : '';
        const found =
          target && graph.nodes.find((n) => spaceKey(n.id) === target);
        scanned.current = { index, limit };
        select(found ? found.id : null);
        if (!found && memory.read().simple) {
          simplify(false);
          memory.clear();
        }
        set({ index, graph });
      })
      .catch(() => {
        if (!cancel.signal.aborted) fail(true);
      });
    return () => {
      cancel.abort();
      if (scanning.current === cancel) scanning.current = null;
    };
  }, [index, memory, limit, paused]);
  const ready = g.nodes.length > 0;
  const expanding = g.done && g.maxFiles < limit;
  function cancelScan() {
    if (!scanning.current) return;
    scanning.current.abort();
    scanning.current = null;
    scanned.current = { index, limit };
    stop(true);
  }
  useLayoutEffect(() => {
    if (!ready) return;
    const api = cam.current;
    return () => {
      const view = api?.getView();
      if (view) memory.set({ view });
    };
  }, [ready, memory]);
  useLayoutEffect(() => {
    // A later animation frame can steal focus back from a result row and
    // cancel the preview that the reader has just requested.
    if (panel === 'files' || panel === 'links')
      list.current?.focus({ preventScroll: true });
  }, [panel]);
  useEffect(() => {
    if (paused) return;
    const dismiss = () => {
      if (!peek.current?.close()) panelTo(null);
    };
    const key = (event: KeyboardEvent) => {
      if (isCompositionKey(event) || event.defaultPrevented) return;
      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        (event.target as Element)?.closest?.('.ms-file,.ms-stack,.space-scene')
      ) {
        if (!peek.current?.focus()) return;
      } else if (event.key === 'Escape') {
        if (!peek.current?.close()) {
          if (host.current?.querySelector('.ms-stack,.ms-group-back'))
            window.dispatchEvent(new Event('space-dismiss'));
          else if (panel) panelTo(null);
          else if (simple) leaveSimple();
          else return;
          host.current?.querySelector('canvas')?.focus({ preventScroll: true });
        }
      } else if (
        (event.target as Element)?.closest?.(
          'input,textarea,[contenteditable=true]',
        )
      )
        return;
      else if (event.key === 'Home') reset();
      else if (
        event.key === '/' ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f')
      ) {
        if (panel === 'files') list.current?.focus({ preventScroll: true });
        else panelTo('files');
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('space-dismiss', dismiss);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('space-dismiss', dismiss);
      window.removeEventListener('keydown', key, true);
    };
  }, [paused, reset, panel, simple, leaveSimple]);

  const labels = useMemo(() => spaceLabels(g.nodes), [g]);
  const nodes = useMemo(
    () =>
      g.nodes.map((n) => ({
        id: n.id,
        label: labels.get(n.id)!,
        unread: !!n.error,
        pending: !!n.pending || n.error === 'limit',
      })),
    [g, labels],
  );
  const edges = useMemo(
    () => g.edges.map((e) => ({ from: e.source, to: e.target })),
    [g],
  );
  const picked = selected ? model.nodes.get(selected) : undefined;
  const relations = picked ? model.neighbors.get(picked.id) : undefined;
  const alerts = useMemo(() => g.nodes.filter((n) => n.error), [g]);
  const limited = useMemo(
    () => alerts.filter((n) => n.error === 'outside-scope'),
    [alerts],
  );
  const filter = panel === 'links' ? related : query;
  const sorted = useMemo(() => {
    if (panel === 'help') return alerts;
    if (panel !== 'files' && panel !== 'links') return [];
    const candidates =
      panel === 'links'
        ? Array.from(
            (selected ? model.neighbors.get(selected) : undefined)?.keys() ??
              [],
            (id) => model.nodes.get(id)!,
          )
        : g.nodes;
    const term = filter.trim().toLowerCase().replaceAll('\\', '/');
    return term
      ? candidates.filter((n) =>
          (n.path + ' ' + n.title)
            .toLowerCase()
            .replaceAll('\\', '/')
            .includes(term),
        )
      : candidates;
  }, [panel, filter, alerts, g, model, selected]);
  const toggle = (target: Panel) => {
    peek.current?.close();
    panelTo(panel === target ? null : target);
  };
  const open: SpaceActions['onRead'] = (id, ref, pane) => {
    peek.current?.close();
    remember();
    onRead(id, ref, pane);
  };
  function item(node: SpaceNode) {
    const label = labels.get(node.id) ?? node.title;
    const hits = relations?.get(node.id);
    const incoming =
      hits?.filter((h) => h.kind === 'link' && h.to === picked?.id).length ?? 0;
    const outgoing =
      hits?.filter((h) => h.kind === 'link' && h.from === picked?.id).length ??
      0;
    const hint =
      hits?.[0]?.kind === 'common'
        ? t('共同原文')
        : [
            incoming ? t('入链 {count} 处', { count: incoming }) : '',
            outgoing ? t('出链 {count} 处', { count: outgoing }) : '',
          ]
            .filter(Boolean)
            .join(' · ');
    const preview = (el: HTMLElement) => {
      const box = el.getBoundingClientRect();
      peek.current?.hover(node.id, box.left, box.top + box.height / 2, el);
    };
    return (
      <div
        className="ms-file"
        data-in={incoming || undefined}
        data-out={outgoing || undefined}
        key={node.id}
        onPointerEnter={(event) => preview(event.currentTarget)}
        onPointerMove={(event) => preview(event.currentTarget)}
        onPointerLeave={() => peek.current?.hover(null, 0, 0)}
        onFocus={(event) => preview(event.currentTarget)}
        onBlur={() => peek.current?.hover(null, 0, 0)}
      >
        <button
          type="button"
          onClick={() => enter(node.id)}
          title={node.path}
          aria-label={t('选中 {name}').replace('{name}', () => label)}
        >
          <i data-kind={node.error ? 'error' : 'file'} />
          <span>
            <b>{label}</b>
            <small>
              {node.error
                ? t(spaceError(node.error)) + ' · '
                : hint
                  ? hint + ' · '
                  : ''}
              {tail(node.path)}
            </small>
          </span>
        </button>
        <button
          type="button"
          className="ms-square"
          onClick={() => open(node.id)}
          aria-label={t('阅读 {name}').replace('{name}', () => label)}
          title={t('阅读原文')}
        >
          <BookOpen />
        </button>
      </div>
    );
  }
  const active = picked?.id ?? null;
  const title = picked ? labels.get(picked.id) : t('文档空间');
  const single = g.done && g.nodes.length === 1 && !alerts.length;
  return (
    <div
      className="ms-world"
      ref={host}
      data-nodes={g.nodes.length}
      data-edges={g.edges.length}
      data-done={g.done && !expanding}
      data-limited={g.limited}
      data-read={g.read}
      data-references={g.references}
      data-resumed={g.resumed}
      data-selected={active}
      data-simple={simple}
      inert={paused}
    >
      {ready ? (
        <SpaceScene
          nodes={nodes}
          provisional={!g.done}
          edges={edges}
          rootId={g.root}
          focusId={active}
          simple={simple}
          initialView={memory.read().view}
          onHover={(...args) => peek.current?.hover(...args)}
          onSelect={pick}
          onClear={() => pick(null)}
          onCameraInput={cancelPendingDetail}
          onRead={(id) => open(id)}
          api={cam}
          paused={paused}
        />
      ) : (
        <div className="ms-building">
          <div aria-hidden="true" className="ms-sign">
            <i />
            <i />
            <i />
          </div>
          <strong>
            {stopped
              ? t('已停止检查')
              : failure
                ? t('读取中断')
                : t('正在梳理文档关系')}
          </strong>
          <span>
            {failure
              ? t('检查当前文件及其本地链接后重试。')
              : progress
                ? t('已检查 {count} 份文档', { count: progress })
                : t('从当前文档的链接开始')}
          </span>
          {failure || stopped ? (
            <button type="button" onClick={refresh}>
              {t('重试')}
            </button>
          ) : (
            <button type="button" onClick={cancelScan}>
              {t('停止检查')}
            </button>
          )}
        </div>
      )}
      <div className="ms-sky-top">
        <button
          type="button"
          className="ms-round"
          onClick={() => {
            remember();
            onExit();
          }}
          title={t('返回阅读 · Esc')}
          aria-label={t('返回阅读')}
        >
          <ArrowLeft />
        </button>
        <div className="ms-title">
          <b title={picked?.path ?? startAt}>{title}</b>
          <small>
            {stopped
              ? t('已停止检查')
              : failure
                ? t('读取中断')
                : expanding
                  ? t('继续检查 · 已检查 {count} 份', {
                      count: Math.max(progress, g.processed),
                    })
                  : g.done
                    ? t('{files} 份文件 · {links} 条引用关系', {
                        files: g.read,
                        links: g.edges.length,
                      })
                    : t('已检查 {count} 份', { count: progress })}
            {g.done && g.discovered > g.read
              ? ' · ' + t('{count} 份未读取', { count: g.discovered - g.read })
              : ''}
          </small>
        </div>
        <div className="ms-mode">
          {[false, true].map((mode) => (
            <button
              type="button"
              key={String(mode)}
              aria-pressed={simple === mode}
              title={
                mode
                  ? t('只看选中文件和直接引用')
                  : t('显示已发现的所有文件和关系')
              }
              onClick={() => {
                if (mode === simple) return;
                if (!mode) return leaveSimple();
                const next =
                  active ??
                  model.nodes.get(startAt)?.id ??
                  model.nodes.get(index.root)?.id;
                if (!next) return;
                pick(next);
                memory.set({
                  simple: true,
                  before: { focus: active ?? undefined, panel, query, related },
                });
                simplify(true);
              }}
            >
              {mode ? t('精简') : t('全览')}
            </button>
          ))}
        </div>
        <div className="ms-top-tools">
          <button
            type="button"
            className="ms-tool"
            aria-label={t('找文件')}
            aria-pressed={panel === 'files'}
            title={t('查找与浏览文件 · Ctrl+F')}
            onClick={() => toggle('files')}
          >
            <Search />
            <span>{t('找文件')}</span>
          </button>
          <button
            type="button"
            className="ms-round"
            title={t('操作与范围')}
            aria-label={t('操作与范围')}
            aria-pressed={panel === 'help'}
            onClick={() => toggle('help')}
          >
            <CircleHelp />
          </button>
        </div>
      </div>
      {!panel && ready && (
        <div className="ms-caution">
          {stopped || failure ? (
            <button type="button" onClick={refresh}>
              {stopped ? t('已停止检查 · 重试') : t('读取中断 · 重试')}
            </button>
          ) : !g.done || expanding ? (
            <button type="button" onClick={cancelScan}>
              {t('停止检查')}
            </button>
          ) : (
            <>
              {g.limited &&
                (g.limits.includes('files') && g.maxFiles < SPACE_FILES ? (
                  <button
                    type="button"
                    onClick={() => {
                      remember();
                      raise(Math.min(SPACE_FILES, g.maxFiles * 2));
                    }}
                  >
                    {t('已检查 {count} 份 · 扩大范围继续', {
                      count: g.processed,
                    })}
                  </button>
                ) : (
                  <button type="button" onClick={() => panelTo('help')}>
                    {t('已达到探索上限 · 查看范围')}
                  </button>
                ))}
              {limited.length > 0 || single ? (
                <button type="button" onClick={onChoose}>
                  <FolderOpen />
                  {single
                    ? t('未发现出链 · 选择文件夹')
                    : t('{count} 份在范围外 · 选择文件夹', {
                        count: limited.length,
                      })}
                </button>
              ) : (
                g.skipped + g.inaccessible > 0 && (
                  <button type="button" onClick={() => panelTo('help')}>
                    {t('有 {count} 项未读取', {
                      count: g.skipped + g.inaccessible,
                    })}
                  </button>
                )
              )}
            </>
          )}
        </div>
      )}
      <div className="ms-sky-bottom">
        {picked && (
          <button
            type="button"
            className="ms-files-btn"
            onClick={() => toggle('links')}
            aria-pressed={panel === 'links'}
            title={t('查看此文件的引用与共同原文')}
          >
            <span>{t('关联')}</span>
            <em>{relations?.size ?? 0}</em>
          </button>
        )}
        <div className="ms-key">
          <span className="ms-hint-file">{t('单击选中')}</span>
          <span className="ms-hint-group">
            {t('点数字展开 · Shift + 单击列出文件')}
          </span>
          <i />
          {t('拖动旋转')}
          <span className="ms-hint-pan">
            <i />
            {t('右键平移')}
          </span>
          <i />
          {t('滚轮缩放')}
          <i />
          <span className="ms-hint-file">{t('双击阅读')}</span>
        </div>
        <div className="ms-nav">
          <button
            type="button"
            title={t('缩小')}
            aria-label={t('缩小空间')}
            onClick={() => cam.current?.zoom(0.8)}
          >
            <Minus />
          </button>
          <button
            type="button"
            title={t('回到初始视角 · Home')}
            aria-label={t('复位视角')}
            onClick={reset}
          >
            <Focus />
          </button>
          <button
            type="button"
            title={t('放大')}
            aria-label={t('放大空间')}
            onClick={() => cam.current?.zoom(1.25)}
          >
            <Plus />
          </button>
        </div>
      </div>
      {panel && (
        <aside className="ms-hud" data-ms-dismissible key={panel}>
          <div className="ms-hud-top">
            <strong>
              {panel === 'files'
                ? t('全部文档')
                : panel === 'links'
                  ? t('关联文件')
                  : t('探索与范围')}
            </strong>
            <button
              type="button"
              aria-label={t('收起详情')}
              onClick={() => toggle(null)}
            >
              <X />
            </button>
          </div>
          {(panel === 'files' || panel === 'links') && (
            <div className="ms-search-row">
              <label className="ms-find">
                <Search />
                <input
                  ref={list}
                  aria-label={t('输入标题或路径')}
                  placeholder={t('输入标题或路径')}
                  value={filter}
                  onChange={(event) => {
                    peek.current?.close();
                    if (panel === 'links')
                      filterLinks(event.currentTarget.value);
                    else find(event.currentTarget.value);
                  }}
                  onKeyDown={(event) => {
                    if (
                      !isCompositionKey(event.nativeEvent) && !event.repeat &&
                      event.key === 'Enter' &&
                      sorted[0]
                    )
                      enter(sorted[0].id);
                  }}
                />
              </label>
              {panel === 'files' &&
                onAnalyze &&
                g.done &&
                !expanding &&
                g.nodes.length > alerts.length && (
                  <button
                    type="button"
                    title={t('选择资料后用 AI 查找')}
                    className="ms-ai-find"
                    onClick={() => {
                      peek.current?.close();
                      onAnalyze(
                        g.nodes
                          .filter((node) => !node.error && !node.pending)
                          .map((node) => ({
                            id: node.id,
                            label: spaceShareLabel(
                              node.path,
                              labels.get(node.id),
                            ),
                          })),
                      );
                    }}
                  >
                    <Sparkles />
                    {t('AI 查找')}
                  </button>
                )}
            </div>
          )}
          {panel === 'links' && picked && (
            <div className="ms-hud-top">
              <small>{labels.get(picked.id)}</small>
              <button
                type="button"
                aria-label={t('阅读选中文件')}
                title={t('阅读原文')}
                onClick={() => open(picked.id)}
              >
                <BookOpen />
              </button>
            </div>
          )}
          <Results
            matches={sorted}
            item={item}
            key={panel + '-' + filter}
            noResults={
              panel === 'help'
                ? ''
                : panel === 'links' && !filter
                  ? t('当前范围内未发现直接引用或共同原文')
                  : t('没有匹配的文件')
            }
          >
            {panel === 'help' && (
              <div className="ms-help">
                <p>
                  {t(
                    '单击选中文件，悬停核对原文，双击或按 Enter 阅读。点击数字放大群组，点重叠圆环或按住 Shift 点击查看列表。精简保留选中的文件和直接来往。点空白取消选择。',
                  )}
                </p>
                <p>
                  {t(
                    '拖动旋转，右键或按住 Shift 拖动平移。滚轮缩放，方向键旋转，Home 复位。',
                  )}
                </p>
                <h3>{t('本次读取')}</h3>
                <p>
                  {stopped
                    ? t('已停止检查')
                    : failure
                      ? t('读取中断')
                      : !g.done || expanding
                        ? t('已检查 {count} 份', { count: progress })
                        : t(
                            '发现 {found} 份，成功读取 {read} 份，未读 {unread} 份。其中 {denied} 份无权访问，{failed} 份读取失败。共找到 {refs} 处引用。',
                            {
                              found: g.discovered,
                              read: g.read,
                              unread: g.discovered - g.read,
                              denied: g.denied,
                              failed: g.failed,
                              refs: g.references,
                            },
                          )}
                  {g.inaccessible
                    ? t('有 {count} 个目录无法检查。', {
                        count: g.inaccessible,
                      })
                    : ''}
                  {g.phrasesLimited ? t('共同原文仅检查了部分段落。') : ''}
                </p>
                {!stopped && !failure && (!g.done || expanding) && (
                  <button
                    type="button"
                    className="ms-update"
                    onClick={cancelScan}
                  >
                    {t('停止检查')}
                  </button>
                )}
                <p>
                  {t(
                    '沿本地 Markdown 链接查找。选择文件夹后，可补充其中的反向引用和独立文件。相同文字只作提示。',
                  )}
                </p>
                <small>{index.root}</small>
                {index.authority !== index.root && (
                  <small>
                    {t('沿读自 {path}').replace(
                      '{path}',
                      () => index.authority,
                    )}
                  </small>
                )}
                {g.roots.map((root) => (
                  <small key={root}>{root}</small>
                ))}
                {(g.limited || alerts.length > 0 || g.skipped > 0) && (
                  <p>
                    {g.limited ? t('读取达到上限，关系网不完整。') : ''}
                    {g.skipped
                      ? t('目录中跳过 {count} 项。', { count: g.skipped })
                      : ''}
                    {alerts.length
                      ? t('空心节点表示未读到的文件，共 {count} 份。', {
                          count: alerts.length,
                        })
                      : ''}
                  </p>
                )}
                <button
                  type="button"
                  className="ms-read"
                  onClick={() => {
                    remember();
                    onChoose();
                  }}
                >
                  <FolderOpen />
                  {t('选择允许读取的文件夹')}
                </button>
                {onClearRoots && g.roots.length > 0 && (
                  <button
                    type="button"
                    className="ms-update"
                    onClick={() => {
                      panelTo(null);
                      onClearRoots();
                    }}
                  >
                    {t('撤销本次文件夹授权')}
                  </button>
                )}
                <button
                  type="button"
                  className="ms-update"
                  onClick={() => {
                    remember();
                    panelTo(null);
                    refresh();
                  }}
                >
                  <RefreshCw />
                  {t('重新检查关系')}
                </button>
              </div>
            )}
          </Results>
        </aside>
      )}
      {!paused && ready && (
        <ExplorerPreview
          key={JSON.stringify([active, g.processed, g.done])}
          index={index}
          model={model}
          labels={labels}
          selected={active}
          api={peek}
          host={host}
          onRead={open}
          onExplain={onExplain}
          compareUnlinked={compareUnlinked}
        />
      )}
    </div>
  );
}

function Results({
  matches,
  item,
  noResults,
  children,
}: {
  matches: SpaceNode[];
  item: (node: SpaceNode) => React.ReactNode;
  noResults: string;
  children?: React.ReactNode;
}) {
  const t = useSpaceText();
  const [limit, more] = useState(80);
  return (
    <div
      className="ms-scroll"
      onScroll={(event) => {
        const el = event.currentTarget;
        if (
          el.scrollTop + el.clientHeight > el.scrollHeight - 350 &&
          limit < matches.length
        )
          more(limit + 80);
      }}
    >
      {children}
      {matches.slice(0, limit).map(item)}
      {limit < matches.length && (
        <button
          type="button"
          className="ms-update"
          onClick={() => more(limit + 80)}
        >
          {t('继续显示 · 余 {count} 份', { count: matches.length - limit })}
        </button>
      )}
      {!matches.length && noResults && <small>{noResults}</small>}
    </div>
  );
}
