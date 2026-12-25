import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  PanelRight,
  Sparkles,
} from 'lucide-react';
import type { SpaceIndex, SpaceRef } from '@/lib/space-index';
import { spaceShareLabel } from '@/lib/space-path';
import {
  readSpacePreview,
  type Relations,
  type SpaceExcerpt,
  type SpacePreview,
} from '@/lib/space-relations';
import { useSpaceText } from './space-text';
import {
  betweenPreviewAndAnchor,
  previewPosition,
  type Anchor,
} from './preview-position';

export type SpaceActions = {
  onRead: (id: string, ref?: SpaceRef, pane?: 'main' | 'compare') => void;
  compareUnlinked?: boolean;
  onExplain?: (evidence: {
    from: string;
    to: string;
    left: string;
    right: string;
    verifySource: (signal: AbortSignal) => Promise<boolean>;
  }) => void;
};
export type PreviewApi = {
  hover: (
    id: string | null,
    x: number,
    y: number,
    row?: HTMLElement,
    anchor?: () => Anchor | undefined,
    zooming?: boolean,
  ) => void;
  focus: () => boolean;
  close: () => boolean;
  active: () => boolean;
};
type Props = SpaceActions & {
  index: SpaceIndex;
  model: Relations;
  labels: Map<string, string>;
  selected: string | null;
  api: RefObject<PreviewApi | null>;
  host: RefObject<HTMLDivElement | null>;
};
type Request = {
  id: string;
  x: number;
  y: number;
  row?: HTMLElement;
  anchor?: () => Anchor | undefined;
  occurrence: number;
};
type Result = { request: Request; data?: SpacePreview };

function samePreview(first: SpacePreview, second: SpacePreview) {
  const same = (a?: SpaceExcerpt, b?: SpaceExcerpt) =>
    a?.id === b?.id &&
    a?.error === b?.error &&
    a?.text === b?.text &&
    a?.ref?.version === b?.ref?.version &&
    a?.ref?.quote === b?.ref?.quote &&
    a?.ref?.anchorLine === b?.ref?.anchorLine;
  return first.kind === second.kind && same(first.first, second.first) && same(first.second, second.second);
}

export function ExplorerPreview({
  index,
  model,
  labels,
  selected,
  api,
  host,
  onRead,
  onExplain,
  compareUnlinked = !!onExplain,
}: Props) {
  const t = useSpaceText();
  const [request, show] = useState<Request>();
  const [result, publish] = useState<Result>();
  const current = request === result?.request ? result : undefined;
  const pending = useRef<string | null>(null);
  const action = useRef<AbortController | null>(null);
  const timer = useRef(0);
  const card = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const crossing = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  const stay = () => {
    window.clearTimeout(timer.current);
    waiting.current = null;
  };
  const arrived = () => {
    stay();
    pending.current = request?.id ?? null;
  };
  const later = (next: () => void, ms: number) => {
    stay();
    const resume = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        waiting.current = null;
        next();
      }, ms);
    };
    waiting.current = resume;
    resume();
  };
  const close = () => {
    action.current?.abort();
    if (
      card.current?.contains(document.activeElement) &&
      origin.current?.isConnected
    )
      origin.current.focus({ preventScroll: true });
    origin.current = null;
    stay();
    pending.current = null;
    show(undefined);
    return !!request;
  };
  const leave = () => {
    stay();
    pending.current = null;
    later(() => show(undefined), 210);
  };
  useImperativeHandle(api, () => ({
    close,
    active: () => !!pending.current || !!request,
    focus() {
      const button = card.current?.querySelector<HTMLButtonElement>(
        '.ms-evidence-open:not(:disabled)',
      );
      if (!button) return false;
      origin.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      button.focus({ preventScroll: true });
      return true;
    },
    hover(id, x, y, row, anchor, zooming) {
      // The wheel can move to a new anchor without a pointermove. A card
      // appearing in the middle of the gesture can steal its next events.
      if (zooming) {
        if (card.current?.matches(':focus-within')) return;
        if (request) close();
        else {
          stay();
          pending.current = null;
        }
        if (!id) return;
      }
      if (!id) {
        if (!card.current?.matches(':hover, :focus-within')) leave();
        return;
      }
      if (id === pending.current) return;
      stay();
      pending.current = id;
      if (!zooming && id === request?.id && request.row === row) return;
      action.current?.abort();
      if (!crossing.current || !current?.data) show(undefined);
      later(() => {
        if (row && !row.isConnected) {
          pending.current = null;
          return;
        }
        show({ id, x, y, row, anchor, occurrence: 0 });
      }, 185);
    },
  }));
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!request) return;
    const owner = new AbortController();
    void readSpacePreview(
      index,
      model,
      selected,
      request.id,
      request.occurrence,
      owner.signal,
      compareUnlinked,
    )
      .then((data) => {
        if (!owner.signal.aborted) publish({ request, data });
      })
      .catch(() => {
        if (!owner.signal.aborted) publish({ request });
      });
    return () => {
      owner.abort();
      action.current?.abort();
    };
  }, [index, model, selected, request, compareUnlinked]);
  useLayoutEffect(() => {
    const el = card.current;
    const parent = host.current;
    if (!request || !el || !parent) return;
    let trigger: Anchor = {
      left: request.x - 12,
      top: request.y - 12,
      right: request.x + 12,
      bottom: request.y + 12,
    };
    let panel: Anchor;
    const place = () => {
      const bounds = parent.getBoundingClientRect();
      trigger = request.row?.isConnected
        ? request.row.getBoundingClientRect()
        : (request.anchor?.() ?? trigger);
      const pos = previewPosition(bounds.width, bounds.height, el.offsetWidth, {
        left: trigger.left - bounds.left,
        top: trigger.top - bounds.top,
        right: trigger.right - bounds.left,
        bottom: trigger.bottom - bounds.top,
      });
      const limit = pos.maxHeight + 'px';
      if (el.style.maxHeight !== limit) el.style.maxHeight = limit;
      el.style.left = pos.left + 'px';
      el.style.top = pos.top(el.offsetHeight) + 'px';
      panel = el.getBoundingClientRect();
    };
    place();
    // Reuse the measured bounds. Retain a readable card while traversing
    // its gap, even if another marker or list row lies on the direct path.
    const motion = (event: PointerEvent) => {
      crossing.current =
        !event.buttons &&
        betweenPreviewAndAnchor(trigger, panel, event.clientX, event.clientY);
      if (crossing.current) waiting.current?.();
    };
    const resize = new ResizeObserver(place);
    resize.observe(parent);
    resize.observe(el);
    parent.addEventListener('pointerover', motion, true);
    parent.addEventListener('pointermove', motion, true);
    const list = request.row?.closest('.ms-stack,.ms-scroll');
    list?.addEventListener('scroll', place, { passive: true });
    return () => {
      resize.disconnect();
      crossing.current = false;
      parent.removeEventListener('pointerover', motion, true);
      parent.removeEventListener('pointermove', motion, true);
      list?.removeEventListener('scroll', place);
    };
  }, [host, request]);

  if (!request) return null;
  const data = current?.data;
  // The card may have remained open during an external edit. Check both
  // endpoints again on activation, including before handing text to analysis.
  async function verify(accept: (fresh: SpacePreview) => void) {
    if (!request || !data) return;
    action.current?.abort();
    const owner = new AbortController();
    action.current = owner;
    let fresh: SpacePreview;
    try {
      fresh = await readSpacePreview(
        index,
        model,
        selected,
        request.id,
        request.occurrence,
        owner.signal,
        compareUnlinked,
      );
    } catch {
      if (!owner.signal.aborted) publish({ request });
      return;
    }
    if (owner.signal.aborted || (request.row && !request.row.isConnected))
      return;
    if (!samePreview(fresh, data)) {
      publish({ request, data: fresh });
      return;
    }
    accept(fresh);
  }
  const open = (side: SpaceExcerpt, pane?: 'main' | 'compare') =>
    void verify(() => onRead(side.id, side.ref, pane));
  const move = (step: number) => {
    if (data)
      show({
        ...request,
        occurrence: (request.occurrence + step + data.total) % data.total,
      });
  };
  const explain = () =>
    void verify((data) => {
      if (!data?.first.text || !data.second?.text) return;
      onExplain?.({
        from: spaceShareLabel(data.first.id, labels.get(data.first.id)),
        to: spaceShareLabel(data.second.id, labels.get(data.second.id)),
        left: data.first.text,
        right: data.second.text,
        // Settings can outlive this card. Read by the captured pair and occurrence,
        // never by whichever file happens to be under the pointer on return.
        verifySource: async signal => samePreview(data, await readSpacePreview(
          index, model, selected, request.id, request.occurrence, signal, compareUnlinked,
        )),
      });
    });
  return (
    <div
      className="ms-evidence"
      data-ms-dismissible
      data-file={request.id}
      ref={card}
      onPointerEnter={arrived}
      onFocus={arrived}
      onPointerLeave={() => {
        if (!card.current?.matches(':focus-within')) leave();
      }}
      onBlur={(e) => {
        if (
          !e.currentTarget.contains(e.relatedTarget as Node | null) &&
          !e.currentTarget.matches(':hover')
        )
          leave();
      }}
    >
      {!data ? (
        <small>
          {current ? t('未能读取，请重新检查关系') : t('正在读取…')}
        </small>
      ) : (
        <>
          <div className="ms-evidence-head">
            <b>
              {data.kind === 'common'
                ? t('共同原文')
                : data.kind === 'compare'
                  ? t('所选两篇 · 未见直接引用')
                  : data.kind === 'link'
                    ? t('直接引用')
                    : t('原文预览')}
            </b>
            {data.total > 1 && (
              <div className="ms-evidence-nav">
                <button
                  type="button"
                  aria-label={t('上一处引用')}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft />
                </button>
                <span>
                  {request.occurrence + 1} / {data.total}
                </span>
                <button
                  type="button"
                  aria-label={t('下一处引用')}
                  onClick={() => move(1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
            {onExplain && data.first.text && data.second?.text && (
              <button
                type="button"
                title={t('用 AI 解释这两段')}
                onClick={explain}
              >
                <Sparkles /> {t('AI 解释')}
              </button>
            )}
          </div>
          <Excerpt
            side={data.first}
            role={data.kind === 'link' ? t('引用自') + ' · ' : ''}
            labels={labels}
            read={open}
          />
          {data.second && (
            <Excerpt
              side={data.second}
              role={data.kind === 'link' ? t('指向') + ' · ' : ''}
              labels={labels}
              read={open}
            />
          )}
        </>
      )}
    </div>
  );
}

function Excerpt({
  side,
  role,
  labels,
  read,
}: {
  side: SpaceExcerpt;
  role: string;
  labels: Map<string, string>;
  read: (side: SpaceExcerpt, pane?: 'main' | 'compare') => void;
}) {
  const t = useSpaceText();
  const name = labels.get(side.id);
  // Only translate the generated line number. The rest can be a user heading or link label.
  const line = /^第 (\d+) 行(?= · |$)/u.exec(side.detail);
  const detail = side.error
    ? t(side.error)
    : line
      ? t('第 {n} 行', { n: line[1] }) + side.detail.slice(line[0].length)
      : t(side.detail);
  const match = side.ref?.passage || side.ref?.label;
  const preferred = side.ref?.contextOffset;
  const start = match
    ? preferred !== undefined && side.text.startsWith(match, preferred)
      ? preferred
      : side.text.indexOf(match)
    : -1;
  return (
    <div className="ms-evidence-line">
      <button
        type="button"
        className="ms-evidence-open"
        disabled={!!side.error}
        onClick={() => read(side)}
        title={side.id}
      >
        <b>
          {role}
          {name}
        </b>
        <small>
          {side.draft ? t('草稿') + ' · ' : ''}
          {detail}
        </small>
        {side.text && (
          <span>
            {match && start >= 0 ? (
              <>
                {side.text.slice(0, start)}
                <mark>{match}</mark>
                {side.text.slice(start + match.length)}
              </>
            ) : (
              side.text
            )}
          </span>
        )}
      </button>
      {!side.error && (
        <fieldset
          className="ms-place"
          aria-label={t('对照打开 {name}').replace('{name}', () => name ?? '')}
        >
          <button
            type="button"
            className="ms-side-read ms-read-left"
            title={t('在左栏打开')}
            aria-label={t('在左栏打开 {name}').replace(
              '{name}',
              () => name ?? '',
            )}
            onClick={() => read(side, 'main')}
          >
            <PanelLeft />
          </button>
          <button
            type="button"
            className="ms-side-read ms-read-right"
            title={t('在右栏打开')}
            aria-label={t('在右栏打开 {name}').replace(
              '{name}',
              () => name ?? '',
            )}
            onClick={() => read(side, 'compare')}
          >
            <PanelRight />
          </button>
        </fieldset>
      )}
    </div>
  );
}
