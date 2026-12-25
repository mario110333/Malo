import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Check, MinusCircle } from 'lucide-react';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';
import { useDiagrams } from '@/hooks/use-diagrams';
import { scrollFraction, scrollToFraction, useComparisonViewport } from '@/hooks/use-comparison-viewport';
import { DualDocumentColumns } from './dual-document-columns';
import { ComparisonLink, ComparisonSideControl } from './comparison-controls';
import { ReadingZoom } from './reading-edge-tools';
import { AiMarkdown } from './ai-markdown';
import {
  composeReviewDraft,
  reviewBlocks,
  reviewSites,
  type ReviewBlock,
  type ReviewEnvironment,
  type ReviewMark,
  type ReviewSite,
} from '@/lib/ai-review-blocks';
import { reviewConflict, retargetReview, type ReviewConflict } from '@/lib/review-retarget';
import { ReviewTarget } from './ai-review-target';
import { mergeReviewDraft } from '@/lib/ai-review-rebase';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { openTaskModal } from '@/lib/dialog-focus';
import './ai-document-review.css';

export type AiReviewProps = {
  open: boolean;
  onClose: () => void;
  onExit?: () => void;
  operation?: string;
  documentId: string;
  originSide?: 'left' | 'right';
  sessionKey?: object;
  name: string;
  source: string;
  result: string;
  localPreview?: (src: string) => string | undefined;
  complete: boolean;
  suggestion: boolean;
  initialZoom?: number;
  initialLinked?: boolean;
  bodyStyle?: CSSProperties;
  getCurrentSource?: (id: string) => string | undefined;
  t: (value: string) => string;
  apply: (
    id: string,
    expected: string,
    from: number,
    to: number,
    replacement: string,
    reviewDraft?: boolean,
  ) => boolean;
};

const defaultBodyStyle = {
  maxWidth: DEFAULT_SETTINGS.width,
  fontSize: DEFAULT_SETTINGS.fontSize,
  fontWeight: DEFAULT_SETTINGS.fontWeight,
  lineHeight: DEFAULT_SETTINGS.lineHeight / 100,
};

function reviewDocument(source: string) {
  const env: ReviewEnvironment = {};
  return { blocks: reviewBlocks(source, env), env };
}

function scrollChange(panel: HTMLElement | null, id: number) {
  const mark = panel?.querySelector<HTMLElement>(
    '[data-review-change="' + id + '"]',
  );
  if (!panel || !mark || !panel.clientHeight) return;
  const top =
    mark.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  if (top < 8 || top > panel.clientHeight - 40)
    panel.scrollTop += top - Math.min(72, panel.clientHeight / 4);
}

const changeSelector = '[data-review-change]';
const blockSelector = '[data-block]';
const kindLabel = {
  addition: '新增块',
  removal: '删除块',
  move: '移动块',
  block: '结构变化',
  text: '',
};

const ReviewBlocks = memo(function ReviewBlocks({ blocks, marks, gaps, sites, original, localPreview, diagrams, references, t }: {
  blocks: ReviewBlock[];
  marks?: Map<number, ReviewMark[]>;
  gaps?: Map<number, number[]>;
  sites?: ReviewSite[];
  original: boolean;
  localPreview: AiReviewProps['localPreview'];
  diagrams: boolean;
  references: ReviewEnvironment['references'];
  t: AiReviewProps['t'];
}) {
  const gap = (index: number) => gaps?.get(index)?.map((id) => (
    <div key={id} className="ai-change-gap" data-review-change={id} data-review-kind={sites![id].kind}>
      <button className="ai-change-tag">{t(original ? '插入位置' : '原文删除位置')}</button>
    </div>
  ));
  return <>
    {blocks.map((block, index) => {
      const ranges = marks?.get(index);
      const only = ranges?.length === 1 ? sites?.[ranges[0].id] : undefined;
      const coarse = only && only.kind !== 'text' ? only : undefined;
      return <Fragment key={block.start}>
        {gap(index)}
        <div data-block={index} data-review-change={coarse?.id} data-review-kind={coarse?.kind}>
          {original&&ranges?.length?<div className="malo-review-numbers">{ranges.map(mark=>
            <button type="button" key={mark.id} aria-label={t('第 {n} 处').replace('{n}',String(mark.id+1))}
              data-review-order={mark.id+1} className="malo-review-order" data-index={mark.id}/>)}</div>:null}
          {coarse && <button className="ai-change-tag">{t(kindLabel[coarse.kind])}{coarse.unresolvedGroup && ' · ' + t('需核对')}</button>}
          {block.kind === 'source' ? <pre className="ai-review-source">{block.text}</pre> : <AiMarkdown
            className="markdown-body"
            text={block.text}
            marks={coarse ? undefined : ranges}
            original={original}
            localPreview={localPreview}
            diagrams={diagrams}
            references={references}
          />}
        </div>
      </Fragment>;
    })}
    {gap(blocks.length)}
  </>;
});

function indexPane(panel: HTMLDivElement | null) {
  return {
    panel,
    blocks: Array.from(panel?.querySelectorAll<HTMLElement>(blockSelector) ?? []),
    marks: Array.from(panel?.querySelectorAll<HTMLElement>(changeSelector) ?? []),
  };
}

function rangeChanges(range: Range, marks: HTMLElement[]) {
  let low = 0, high = marks.length;
  while (low < high) {
    const mid = (low + high) >>> 1, mark = marks[mid];
    if (range.comparePoint(mark, mark.childNodes.length) < 0) low = mid + 1;
    else high = mid;
  }
  const ids = new Set<number>();
  for (let index = low; index < marks.length; index++) {
    const mark = marks[index];
    if (range.comparePoint(mark, 0) > 0) break;
    if (range.intersectsNode(mark)) ids.add(Number(mark.dataset.reviewChange));
  }
  return [...ids];
}

type Decision = { ids: number[]; whole: boolean; explicit?: { before: string; after: string } };
type ReviewDecisions = { history: Decision[]; excluded: number[] };
const sessions = new WeakMap<object, { documentId: string; source: string; result: string; decisions: ReviewDecisions }>();
export function AiDocumentReview(props: AiReviewProps) {
  return <ReviewContent key={props.documentId + '\0' + props.source} {...props}/>;
}

function ReviewContent(props: AiReviewProps) {
  const { open, onClose, source, result, suggestion, complete, t } = props;
  const dialog = useRef<HTMLDialogElement>(null),
    left = useRef<HTMLDivElement>(null),
    right = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(50),
    [linked, setLinked] = useState(props.initialLinked ?? true),
    [side, setSide] = useState<'left' | 'right'>('left');
  const viewport = useComparisonViewport(left, right, props.initialZoom, open);
  const [selected, setSelected] = useState(0),
    [message, setMessage] = useState('');
  const [decisions, setDecisions] = useState<ReviewDecisions>(() => {
    const previous = props.sessionKey && sessions.get(props.sessionKey);
    return previous?.documentId === props.documentId && previous.source === source && previous.result === result
      ? previous.decisions : { history: [], excluded: [] };
  });
  const adopted = useMemo(() => new Set(decisions.history.flatMap(op => op.ids)), [decisions.history]);
  const excluded = useMemo(() => new Set(decisions.excluded), [decisions.excluded]);
  const [conflict, setConflict] = useState<{ comparison: ReviewConflict; decision: Decision; showing: boolean }>();
  const [batch,setBatch]=useState<Decision>();
  const [checked,setChecked]=useState<Set<number>>(()=>new Set());
  const [rangeIds, setRangeIds] = useState<number[]>([]);
  const originalDoc = useMemo(() => reviewDocument(source), [source]);
  const generatedDoc = useMemo(() => reviewDocument(result), [result]);
  const before = originalDoc.blocks,
    after = generatedDoc.blocks;
  const dark = !!document.querySelector(
    '.reader-shell:is([data-theme="dark"],[data-theme="ink"])',
  );
  useDiagrams(left, source, dark, t, open && /mermaid/i.test(source));
  useDiagrams(
    right,
    result,
    dark,
    t,
    open && complete && /mermaid/i.test(result),
  );
  const plan = useMemo(
    () =>
      suggestion && complete && open
        ? reviewSites(before, after, originalDoc.env, generatedDoc.env)
        : undefined,
    [suggestion, complete, open, before, after, originalDoc, generatedDoc],
  );
  const sites = plan?.sites;
  const active = Math.min(selected, (sites?.length ?? 0) - 1);
  const site = sites?.[active];
  const remaining = useMemo(() => sites?.filter(s => !adopted.has(s.id) && !excluded.has(s.id)).map(s => s.id) ?? [], [sites, adopted, excluded]);
  const layoutOnly = useMemo(() => !!plan && !remaining.length && !excluded.size &&
    !decisions.history.some(op => op.whole) && composeReviewDraft(source, result, before, after, plan, adopted) !== result,
    [plan, remaining, excluded, decisions.history, source, result, before, after, adopted]);
  const risks=useMemo(()=>new Set((sites??[]).filter(s=>{
    if(s.kind!=='text'||s.left===undefined||s.right===undefined)return true;
    const left=before[s.left],right=after[s.right];
    if(!left||!right||left.kind!==right.kind||!/^p$|^h[1-6]$/.test(left.kind))return true;
    // Numbers or units outside the changed word still matter to a quote or table.
    const units=/[+\-−]?\d[\d,.]*\s*(?:[a-zA-Z%℃°]+|[年月日元万亿个秒克米吨页时分倍件升]{1,3})?/gu;
    return JSON.stringify(left.text.match(units))!==JSON.stringify(right.text.match(units));
  }).map(item=>item.id)),[sites,before,after]);
  const selectedPending = rangeIds.filter(id => !adopted.has(id) && !excluded.has(id));
  const selectedExcluded = rangeIds.filter(id => excluded.has(id));
  const semanticLinks =
    (before.length === after.length &&
      !sites?.some(
        (s) =>
          s.kind === 'move' || s.kind === 'addition' || s.kind === 'removal',
      )) ||
    !complete;
  const down = useRef<{ x: number; y: number } | null>(null);
  const paneIndex = useRef<ReturnType<typeof indexPane>[]>([]);
  const markIndex = useRef(new Map<number, HTMLElement[]>());
  const activeBlocks = useRef<HTMLElement[]>([]);
  const applied = useRef(new Map<string, ReadonlySet<number>>());
  useLayoutEffect(() => {
    if (!open) return;
    const panes = [indexPane(left.current), indexPane(right.current)];
    const index = new Map<number, HTMLElement[]>();
    for (const {marks} of panes) for (const mark of marks) {
      const id = Number(mark.dataset.reviewChange);
      const list = index.get(id);
      if (list) list.push(mark);
      else index.set(id, [mark]);
    }
    for(const button of left.current?.querySelectorAll<HTMLElement>('.malo-review-order')??[]){
      index.get(Number(button.dataset.index))?.push(button);
    }
    paneIndex.current = panes;
    markIndex.current = index;
    return () => {
      for (const [attribute, ids] of applied.current) for (const id of ids)
        for (const mark of index.get(id) ?? []) mark.removeAttribute(attribute);
      applied.current.clear();
      paneIndex.current = [];
      markIndex.current = new Map();
    };
  }, [open, before, after, plan, props.localPreview, complete, t]);
  useLayoutEffect(()=>{
    if(!open||!suggestion||!semanticLinks||!linked||before.length!==after.length||before.length>500)return;
    const [original,generated]=paneIndex.current;
    if(!original||!generated)return;
    const heights=new WeakMap<Element,number>();
    const observer=new ResizeObserver(entries=>{
      const changed=new Set<number>();
      for(const entry of entries){
        heights.set(entry.target,entry.borderBoxSize[0].blockSize);
        changed.add(Number((entry.target.parentElement as HTMLElement).dataset.block));
      }
      for(const i of changed){
        const a=original.blocks[i],b=generated.blocks[i];
        if(!a?.lastElementChild||!b?.lastElementChild)continue;
        const left=heights.get(a.lastElementChild),right=heights.get(b.lastElementChild);
        const min=left&&right?Math.ceil(Math.max(left,right))+'px':'';
        a.style.setProperty('--row-text',min);b.style.setProperty('--row-text',min);
      }
    });
    const blocks=[...original.blocks,...generated.blocks];
    for(const block of blocks)if(block.lastElementChild)observer.observe(block.lastElementChild);
    return ()=>{observer.disconnect();for(const block of blocks)block.style.removeProperty('--row-text');};
  },[open,semanticLinks,linked,before,after,suggestion,plan]);
  useLayoutEffect(() => {
    for (const block of activeBlocks.current) block.removeAttribute('data-active');
    activeBlocks.current = [];
    const [original, generated] = paneIndex.current;
    const activeLeft = site?.left === undefined ? undefined : original?.blocks[site.left];
    const activeRight = site?.right === undefined ? undefined : generated?.blocks[site.right];
    for (const block of [activeLeft, activeRight]) if (block) {
      block.setAttribute('data-active', '');
      activeBlocks.current.push(block);
    }
    const flags = new Map<string, ReadonlySet<number>>([
      ['data-current-change', new Set(active < 0 ? [] : [active])],
      ['data-range-change', new Set(rangeIds)],
      ['data-excluded-change', excluded],
      ['data-adopted-change', adopted],
    ]);
    for (const [attribute, next] of flags) {
      const previous = applied.current.get(attribute);
      for (const id of previous ?? []) if (!next.has(id))
        for (const mark of markIndex.current.get(id) ?? []) mark.removeAttribute(attribute);
      for (const id of next) if (!previous?.has(id))
        for (const mark of markIndex.current.get(id) ?? []) mark.setAttribute(attribute, '');
    }
    applied.current = flags;
  }, [before, after, plan, props.localPreview, complete, t, site, active, rangeIds, excluded, adopted, open]);
  useEffect(() => {
    if (!open || !sites) return;
    function capture() {
      const selection = window.getSelection();
      const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
      const pane = paneIndex.current.find(p => range && p.panel?.contains(range.commonAncestorContainer));
      const next = range && pane ? rangeChanges(range, pane.marks) : [];
      setRangeIds(previous => previous.length === next.length && previous.every((id,i) => id === next[i]) ? previous : next);
    }
    // Measure only the settled selection; dragging still uses native text selection.
    const root = dialog.current;
    let hovered: number | undefined;
    let hoveredMarks: HTMLElement[] = [];
    function hover(target: EventTarget | null) {
      const mark = target instanceof Element ? target.closest<HTMLElement>(changeSelector) : null;
      const id = mark ? Number(mark.dataset.reviewChange) : undefined;
      if (id === hovered) return;
      for (const marked of hoveredMarks) marked.removeAttribute('data-hovered-change');
      hoveredMarks = id === undefined ? [] : markIndex.current.get(id) ?? [];
      for (const marked of hoveredMarks) marked.setAttribute('data-hovered-change', '');
      hovered = id;
    }
    const enter = (e: Event) => hover(e.target);
    const leave = () => hover(null);
    root?.addEventListener('pointerup', capture);
    root?.addEventListener('keyup', capture);
    root?.addEventListener('pointerover', enter);
    root?.addEventListener('pointerleave', leave);
    root?.addEventListener('focusin', enter);
    document.addEventListener('selectionchange', selectionCleared);
    function selectionCleared() {
      if (window.getSelection()?.isCollapsed) setRangeIds(previous => previous.length ? [] : previous);
    }
    return () => {
      root?.removeEventListener('pointerup', capture);
      root?.removeEventListener('keyup', capture);
      root?.removeEventListener('pointerover', enter);
      root?.removeEventListener('pointerleave', leave);
      root?.removeEventListener('focusin', enter);
      leave();
      document.removeEventListener('selectionchange', selectionCleared);
    };
  }, [open, sites]);
  useLayoutEffect(() => {
    if (open && dialog.current) return openTaskModal(dialog.current);
  }, [open]);
  const position = (panel: HTMLElement, index: number, fraction = 0) => {
    const el = paneIndex.current.find(p => p.panel === panel)?.blocks[index];
    if (el) {
      const block = el.getBoundingClientRect();
      panel.scrollTop +=
        block.top -
        panel.getBoundingClientRect().top -
        12 +
        block.height * fraction;
    }
  };
  const scrollAnchor = (from: HTMLElement) => {
    const top = from.getBoundingClientRect().top + 13;
    const blocks = paneIndex.current.find(p => p.panel === from)?.blocks ?? [];
    let lo = 0,
      hi = blocks.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (blocks[mid].getBoundingClientRect().top <= top) lo = mid;
      else hi = mid - 1;
    }
    const block = blocks[lo];
    if (!block) return null;
    const rect = block.getBoundingClientRect();
    return {
      index: lo,
      fraction: Math.max(
        0,
        Math.min(
          1,
          (top - rect.top) / Math.max(1, rect.height),
        ),
      ),
    };
  };
  const follow = (from: HTMLElement, to: HTMLElement | null) => {
    if (!linked) return;
    viewport.follow(from, to, semanticLinks ? (sourcePane, targetPane) => {
      const anchor = scrollAnchor(sourcePane);
      if (anchor) position(targetPane, anchor.index, anchor.fraction);
    } : undefined);
  };
  const pendingChange = useRef<number | null>(null);
  const navigationAnchor = useRef<number | null>(null);
  const pendingPosition = useRef<ReturnType<typeof scrollAnchor> | number>(
    null,
  );
  useLayoutEffect(() => {
    const anchor = pendingPosition.current,
      panel = side === 'left' ? left.current : right.current;
    if (pendingChange.current !== null) {
      scrollChange(panel, pendingChange.current);
      pendingChange.current = null;
    } else if (panel && anchor !== null) {
      if (typeof anchor === 'number') scrollToFraction(panel, anchor);
      else position(panel, anchor.index, anchor.fraction);
    }
    pendingPosition.current = null;
  }, [side]);
  const switchSide = (next: 'left' | 'right') => {
    if (next === side) return;
    const panel = side === 'left' ? left.current : right.current;
    pendingChange.current = navigationAnchor.current;
    pendingPosition.current = panel && linked ? semanticLinks ? scrollAnchor(panel) : scrollFraction(panel) : null;
    setSide(next);
  };
  const goto = (id: number) => {
    if (!sites?.[id]) return;
    navigationAnchor.current = id;
    setSelected(id);
    setConflict(undefined);
    if (!left.current?.clientHeight || !right.current?.clientHeight)
      pendingChange.current = id;
    setMessage('');
    viewport.pauseFollowing();
    scrollChange(left.current, id);
    scrollChange(right.current, id);
  };
  function dismiss() {
    setBatch(undefined);
    setConflict(undefined);
    setMessage('');
    onClose();
  }
  function remember(next: ReviewDecisions) {
    setConflict(undefined);
    setDecisions(next);
    if (props.sessionKey)
      sessions.set(props.sessionKey, { documentId: props.documentId, source, result, decisions: next });
  }
  function draft(history: Decision[]) {
    if (history.some(op => op.whole)) return result;
    return composeReviewDraft(source, result, before, after, plan!, new Set(history.flatMap(op => op.ids)));
  }
  function write(history: Decision[], notice: string) {
    if (!complete || !plan) return;
    const included = new Set(history.flatMap(op => op.ids));
    const groups = new Set(plan.sites.filter(s => s.unresolvedGroup && included.has(s.id)).map(s => s.unresolvedGroup));
    const unresolved = plan.sites.find(s => s.unresolvedGroup && groups.has(s.unresolvedGroup) && !included.has(s.id));
    if (unresolved) {
      goto(unresolved.id);
      setMessage(t('这些结构的增删位置无法唯一匹配。请一并采纳、排除这些改动，或采纳全文。'));
      return;
    }
    setConflict(undefined);
    const previous = decisions.history.at(-1);
    const undoExplicit = history.length < decisions.history.length && previous?.explicit;
    const expected = undoExplicit ? undoExplicit.after : draft(decisions.history);
    const replacement = undoExplicit ? undoExplicit.before : draft(history);
    const current = props.getCurrentSource ? props.getCurrentSource(props.documentId) : expected;
    const merged = current === undefined ? undefined : mergeReviewDraft(expected, current, replacement);
    if (merged?.value === null) {
      const decision = history.at(-1);
      if (current !== undefined && decision && history.length > decisions.history.length &&
          !decisions.history.some(op => op.explicit)) {
        const comparison = reviewConflict(expected, current, replacement);
        if (comparison) {
          setConflict({ comparison, decision, showing: false });
          setMessage(t('原稿已变化，尚未采纳。请核对当前位置，或用当前稿重新生成建议。'));
          return;
        }
      }
      setMessage(t(merged.reason === 'limit'
        ? '原稿已变化，本次改动范围过大。正文未改动，请分段核对或用当前稿重新生成建议。'
        : '原稿已变化，无法确认原位置。正文未改动，请用当前稿重新生成建议。'));
      return;
    }
    if (!merged || current === undefined || !props.apply(props.documentId, current, 0, current.length, merged.value, true)) {
      setMessage(t('原稿已变化、已锁定或正在编辑，请重新核对。'));
      return;
    }
    remember({ ...decisions, history });
    window.getSelection()?.removeAllRanges();
    setMessage(notice);
  }
  function confirmTarget(index: number) {
    if (!conflict || !complete || !suggestion) return;
    const { comparison, decision } = conflict;
    const before = comparison.current, after = retargetReview(comparison, index);
    setConflict(undefined);
    if (after === null || props.getCurrentSource?.(props.documentId) !== before ||
        !props.apply(props.documentId, before, 0, before.length, after, true)) {
      setMessage(t('原稿已变化、已锁定或正在编辑，请重新核对。'));
      return;
    }
    // Preserve a single exact checkpoint for the selected paragraph's hand edits.
    remember({ ...decisions, history: [...decisions.history, { ...decision, explicit: { before, after } }] });
    window.getSelection()?.removeAllRanges();
    setMessage(t('已替换选中的段落，尚未保存。'));
  }
  function accept(ids: number[], whole = false) {
    if (!ids.length && !whole) return;
    write([...decisions.history, { ids, whole }], whole ? t('已采纳全文，尚未保存。') : t('已采纳 {n} 处修改，尚未保存。').replace('{n}', String(ids.length)));
  }
  function confirm(ids:number[],whole=false) {
    if(!complete||(!ids.length&&!whole))return;
    setChecked(new Set());
    setBatch({ids:[...ids],whole});
  }
  function undo(last: boolean) {
    let index = decisions.history.length - 1;
    if (index < 0) return;
    if (!last && !decisions.history.some(op => op.explicit) && !decisions.history[index].whole && decisions.history[index].ids.length === 1) {
      const at = decisions.history.findIndex(op => op.ids.length === 1 && op.ids[0] === active);
      if (at >= 0) index = at;
    }
    write(decisions.history.filter((_, i) => i !== index), t('已撤销本次采纳。'));
  }
  function exclude(ids: number[], value: boolean) {
    const next = new Set(excluded);
    for (const id of ids) { if (value) next.add(id); else next.delete(id); }
    remember({ ...decisions, excluded: [...next] });
    window.getSelection()?.removeAllRanges();
    setMessage(t(value ? '已排除选区内的改动' : '已恢复选区内的改动'));
  }
  const pane = (which: 'left' | 'right', blocks: ReviewBlock[]) => {
    const original = which === 'left',
      marks = original ? plan?.leftMarks : plan?.rightMarks,
      gaps = original ? plan?.leftGaps : plan?.rightGaps;
    const header = t(original ? '原文' : suggestion ? '建议稿' : '译文');
    return (
      <section
        className="compare-pane ai-review-pane"
        data-side={which}
        data-comparison-side={which}
        aria-label={header}
      >
        <div className="document-header">{!original&&<MaloIcon name="ai" size={19}/>}
          <strong>{original?header:'AI '+header}</strong><span>{original?props.name:props.operation===t('润色全文') ? t('全文润色') : props.operation}</span>
          {!complete&&!original&&<small>{t('结果不完整')}</small>}
        </div>
        {/* The scrolling region must be reachable for Page Up / Page Down. */}
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Delegates native button clicks, including keyboard activation. */}
        <div
          ref={original ? left : right}
          className="reader-scroll"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard access to scrolling text.
          tabIndex={0}
          onScroll={(e) =>
            follow(e.currentTarget, original ? right.current : left.current)
          }
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) navigationAnchor.current = null;
          }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget || e.pointerType === 'touch') navigationAnchor.current = null;
            down.current = { x: e.clientX, y: e.clientY };
          }}
          onClick={(e) => {
            const key=(e.target as Element).closest<HTMLElement>('.malo-review-order');
            if(key){goto(Number(key.dataset.index));return;}
            const tag = (e.target as Element).closest('.ai-change-tag');
            const mark = tag?.closest<HTMLElement>(changeSelector);
            if (mark) goto(Number(mark.dataset.reviewChange));
          }}
          onPointerUp={(e) => {
            const origin = down.current;
            down.current = null;
            const target = e.target as Element;
            if (
              e.button !== 0 ||
              !origin ||
              Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 4 ||
              !window.getSelection()?.isCollapsed ||
              target.closest('.ai-change-tag')
            )
              return;
            const mark = target.closest<HTMLElement>(changeSelector);
            if (mark) goto(Number(mark.dataset.reviewChange));
          }}
        >
          <div className="ai-review-content" style={{ ...(props.bodyStyle ?? defaultBodyStyle), zoom: viewport.zoom / 100 }}>
            <ReviewBlocks blocks={blocks} marks={marks} gaps={gaps} sites={sites} original={original}
              localPreview={props.localPreview} diagrams={original || complete}
              references={(original ? originalDoc : generatedDoc).env.references} t={t} />
          </div>
        </div>
      </section>
    );
  };
  return (
    <dialog
      ref={dialog}
      className="ai-review-window" data-mode={suggestion?'edit':'read'}
      aria-label={t(suggestion ? '对照修改' : '对照阅读')}
      onKeyDown={(e) => {
        if (batch||conflict?.showing||isCompositionKey(e.nativeEvent)) return;
        viewport.onZoomKeyDown(e);
        if ((e.target as Element).closest('.reader-scroll') && ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key))
          navigationAnchor.current = null;
        if (e.key === 'F3' && sites?.length) {
          e.preventDefault();
          goto((active + (e.shiftKey ? -1 : 1) + sites.length) % sites.length);
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && decisions.history.length) {
          e.preventDefault();
          e.stopPropagation();
          undo(true);
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="comparison-reader compact-comparison ai-review" data-mobile-side={side}>
        <header className="ai-review-head">
          <button onClick={dismiss}><MaloIcon name="back" size={16}/>{t('回到 AI')}</button>
          <i/><strong>{t(suggestion?'对照修改':'对照阅读')}</strong>
          {suggestion?<div className="ai-review-navigation">
            <button aria-label={t('上一处')} disabled={active<=0} onClick={()=>goto(active-1)}><MaloIcon name="previousMatch"/></button>
            <span>{t('第 {n} 处').replace('{n}',(active+1)+' / '+(sites?.length??0))}</span>
            <button aria-label={t('下一处')} disabled={active+1>=(sites?.length??0)} onClick={()=>goto(active+1)}><MaloIcon name="nextMatch"/></button>
          </div>:<ComparisonLink linked={linked} label={t(semanticLinks?'同步滚动':'按进度联动')} onToggle={()=>setLinked(!linked)}/>}
          <i/><button onClick={props.onExit??dismiss}>{t('关闭审阅')}<MaloIcon name="close"/></button>
        </header>
        <ComparisonSideControl side={side} labels={[t('原文'), t(suggestion ? '建议稿' : '译文')]} onSide={switchSide} label={t('阅读视图')} />
        <DualDocumentColumns reading
          ratio={ratio}
          onRatio={setRatio}
          label={t('调整双文档宽度')}
          onPointerDownCapture={event => {
            if ((event.target as Element).closest('.split-divider')) viewport.pauseFollowing();
          }}
        >
          {pane('left', before)}
          {pane('right', after)}
        </DualDocumentColumns>
        {suggestion && (
          <footer className="ai-review-actions">
            <button disabled={!decisions.history.length} onClick={()=>undo(true)}><MaloIcon name="undo" size={16}/>{t('撤销采纳')}</button>
            <i/><span className="malo-review-status">{t('{n} 处待审').replace('{n}',String(remaining.length))}</span>
            {excluded.size>0&&<button onClick={()=>exclude([...excluded],false)}>{t('清除排除')} · {excluded.size}</button>}
            {!!rangeIds.length && <fieldset aria-label={t('选区操作')} className="ai-review-range">
              {!!selectedPending.length && <>
                <button onMouseDown={e => e.preventDefault()} onClick={() => confirm(selectedPending)}><Check/>{t('采纳选区内 {n} 处').replace('{n}', String(selectedPending.length))}</button>
                <button onMouseDown={e => e.preventDefault()} onClick={() => exclude(selectedPending, true)}><MinusCircle/>{t('排除选区内 {n} 处').replace('{n}', String(selectedPending.length))}</button>
              </>}
              {!!selectedExcluded.length && <button onMouseDown={e => e.preventDefault()} onClick={() => exclude(selectedExcluded, false)}>{t('恢复选区内 {n} 处').replace('{n}', String(selectedExcluded.length))}</button>}
            </fieldset>}
            <div className="ai-review-batch">
              <button className="malo-batch" disabled={!complete||source===result||(!remaining.length&&!layoutOnly)}
                onClick={()=>confirm(remaining,!excluded.size)}>
                {layoutOnly&&adopted.size?t('采用建议稿排版'):t(excluded.size?'采纳其余 · {n} 处':'采纳全文 · {n} 处').replace('{n}',String(remaining.length))}
              </button>
              <i/>
              <button disabled={!site||adopted.has(active)} onClick={()=>exclude([active],!excluded.has(active))}>
                {t(excluded.has(active)?'恢复':'排除')}
              </button>
              <button className="ai-review-accept" disabled={!site||adopted.has(active)||excluded.has(active)}
                onClick={()=>accept([active])}>{t(adopted.has(active)?'此处已采纳':excluded.has(active)?'此处已排除':'采纳此处')}</button>
            </div>
            {conflict && <button onClick={() => setConflict({ ...conflict, showing: true })}>{t('核对当前位置')}</button>}
            <output>{message || (complete && !sites?.length && source !== result ? t('仅排版空白有变化') : '')}</output>
          </footer>
        )}
        {(!suggestion||viewport.zoom!==100)&&<footer className="comparison-view-status"><ReadingZoom zoom={viewport.zoom} onZoom={viewport.changeZoom} t={t} /></footer>}
      </div>
      {open&&batch&&<DialogFrame title={t('确认采纳')} closeLabel="" onClose={()=>setBatch(undefined)}
        className="malo-review-confirm" initialFocus="[data-return]" dismissOnBackdrop={false} actions={<>
          <Button variant="outline" data-return onClick={()=>setBatch(undefined)}>{t('取消')}</Button>
          <Button disabled={batch.ids.some(id=>risks.has(id)&&!checked.has(id))} onClick={()=>{
            setBatch(undefined);accept(batch.ids,batch.whole);
          }}>{batch.ids.length?t('确认采纳 {n} 处').replace('{n}',String(batch.ids.length)):t('采用建议稿排版')}</Button>
        </>}>
        <p>{props.name} · {t('只修改工作稿，尚未保存。')}</p>
        {!!excluded.size&&<p>{t('已排除 {n} 处').replace('{n}',String(excluded.size))}</p>}
        {batch.ids.filter(id=>risks.has(id)).map(id=>{
          const item=sites![id];
          return <label key={id}>
            <input type="checkbox" checked={checked.has(id)} onChange={()=>setChecked(before=>{
              const next=new Set(before);if(!next.delete(id))next.add(id);return next;
            })}/>
            <span>{t('已核对第 {n} 处的结构与数值').replace('{n}',String(id+1))}
              <del>{item.left!==undefined&&before[item.left].text}</del>
              <ins>{item.right!==undefined&&after[item.right].text}</ins>
            </span>
          </label>;
        })}
      </DialogFrame>}
      {open && conflict?.showing && <ReviewTarget conflict={conflict.comparison} t={t}
        onConfirm={confirmTarget} onClose={() => setConflict({ ...conflict, showing: false })} />}
    </dialog>
  );
}
