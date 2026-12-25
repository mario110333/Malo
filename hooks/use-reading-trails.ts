import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { LinkSide, LocalLinkContext } from '@/lib/local-links';
import {
  advance,
  rememberParagraph,
  locateParagraph,
  trailFor,
  type Trails,
  type Visit,
} from '@/lib/reading-trail';
import {
  captureAnchor,
  readingBlocks,
  loadAnchor,
  restoreAnchor,
  storeAnchor,
} from '@/lib/reading-anchor';
import {
  captureReadingSelection,
  locateReadingSelection,
  selectReadingRange,
} from '@/lib/reading-selection';
import { markReadingOrigin, settleReadingNavigation } from '@/lib/reading-navigation';
import { editorBusy } from '@/lib/editor-session';
import { isCompositionKey } from '@/lib/keyboard-composition';

function viewport(side: LinkSide, id: string) {
  const doc = '[data-link-document="' + CSS.escape(id) + '"]';
  return document.querySelector<HTMLElement>(
    side === 'single'
      ? '.reader-scroll' + doc
      : '.compare-pane[data-side="' + side + '"]' + doc + ' .compare-scroll',
  );
}
function linkText(link: Element) {
  const text = link.closest('p,li,td,blockquote')?.textContent ?? '';
  return text.slice(0, 180);
}
function paragraphContext(view: HTMLElement) {
  const article = view.querySelector('article');
  if (
    !article ||
    view.querySelector('.visual-editor:not([hidden]) .ProseMirror')
  )
    return;
  const blocks = Array.from(readingBlocks(article));
  return {
    size: blocks.length,
    text: (k: number) => {
      const block = blocks[k];
      if (!block) return;
      const value = block.textContent ?? '';
      // Keep in-memory visits bounded even for a single very long paragraph.
      if (!value.length || value.length > 2048) return;
      return block.tagName + ':' + value;
    },
  };
}

function restorePlace(view: HTMLElement, visit: Visit) {
  const saved = visit.anchor;
  if (!saved || !visit.paragraph) return loadAnchor(view, saved);
  const source = paragraphContext(view);
  if (!source) return loadAnchor(view, saved);
  const block = locateParagraph(visit.paragraph, source.size, source.text);
  return block === undefined ? null : loadAnchor(view, { ...saved, block });
}

function capture(
  side: LinkSide,
  id: string,
  link?: Element,
  workspace = false,
): Visit {
  const view = viewport(side, id);
  if (!view || !view.clientHeight) return { id };
  const visit: Visit = {
    id,
    top: view.scrollTop,
    anchor: storeAnchor(view, captureAnchor(view)),
    selection: workspace ? captureReadingSelection(view) : undefined,
  };
  if (workspace && visit.anchor) {
    const source = paragraphContext(view);
    if (source) {
      const saved = rememberParagraph(
        visit.anchor.block,
        source.size,
        source.text,
      );
      if (saved.current) visit.paragraph = saved;
    }
  }
  if (link && view.contains(link)) {
    const href = link.getAttribute('href') ?? '';
    const list = view.querySelectorAll('a[href="' + CSS.escape(href) + '"]');
    visit.link = {
      href,
      occurrence: Array.from(list).indexOf(link),
      total: list.length,
      text: (link.textContent ?? '').slice(0, 128),
      context: linkText(link),
      y: link.getBoundingClientRect().top - view.getBoundingClientRect().top,
    };
  }
  return visit;
}

function restore(
  side: LinkSide,
  visit: Visit,
  signal: AbortSignal,
  report: (message: string) => void,
  restoreSelection = false,
) {
  if (visit.top === undefined) return;
  let frame = 0;
  const stop = () => cancelAnimationFrame(frame);
  signal.addEventListener('abort', stop, { once: true });
  const until = performance.now() + 4500;
  const mount = () => {
    if (signal.aborted) return;
    const view = viewport(side, visit.id);
    if (
      !view?.clientHeight || view.closest('[inert]') ||
      view.hasAttribute('data-preview-pending') ||
      !view.querySelector('article')
    ) {
      if (performance.now() < until) frame = requestAnimationFrame(mount);
      return;
    }
    const saved = visit.link;
    const links = saved
      ? Array.from(
          view.querySelectorAll('a[href="' + CSS.escape(saved.href) + '"]'),
        )
      : [];
    const candidates = saved
      ? links.filter(
          (l) =>
            (l.textContent ?? '').slice(0, 128) === saved.text &&
            linkText(l) === saved.context,
        )
      : [];
    const target =
      saved &&
      (candidates.length === 1
        ? candidates[0]
        : links.length === saved.total &&
            candidates.includes(links[saved.occurrence])
          ? links[saved.occurrence]
          : undefined);
    const range = visit.selection
      ? locateReadingSelection(view, visit.selection)
      : null;
    const anchor = target || range ? null : restorePlace(view, visit);
    const block =
      range?.startContainer.parentElement ??
      target ??
      anchor?.node.parentElement ??
      view.querySelector('article')!;
    if (
      (visit.selection && !range) ||
      (!range && !anchor && !target && (visit.link || visit.anchor))
    )
      report('原文位置有变化，已恢复到附近');
    const place = () => {
      if (range && visit.selection)
        view.scrollTop +=
          range.getBoundingClientRect().top -
          view.getBoundingClientRect().top -
          visit.selection.y;
      else if (target && saved)
        view.scrollTop +=
          target.getBoundingClientRect().top -
          view.getBoundingClientRect().top -
          saved.y;
      else if (anchor) restoreAnchor(view, anchor);
      else view.scrollTop = visit.top ?? 0;
    };
    const cancel = settleReadingNavigation(view, block, place, {
      recordReturn: false,
      onFinish: (completed) => {
        if (!completed || signal.aborted) return;
        if (target && !range) markReadingOrigin(view,target);
        if (!restoreSelection || !range || !visit.selection) return;
        const article = view.querySelector('article');
        if (article) selectReadingRange(range, visit.selection, article);
      },
      isValid: () => !signal.aborted && viewport(side, visit.id) === view,
    });
    signal.addEventListener('abort', cancel, { once: true });
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  };
  frame = requestAnimationFrame(mount);
}

type Options = {
  side: LinkSide;
  id: string;
  panes: Record<LinkSide, string>;
  hasView: (side: 'left' | 'right', id: string, viewId: string) => boolean;
  open: (id: string, side: LinkSide, shared?: boolean, viewId?: string) => Promise<boolean>;
  trails: Trails;
  update: Dispatch<SetStateAction<Trails>>;
  blocked: () => boolean;
  focus: (side:'left'|'right',id:string)=>void;
  report: (message: string) => void;
};
export function useReadingTrails(options: Options) {
  'use no memo';
  const { trails, update } = options;
  const pending = useRef<AbortController | null>(null);
  const latest = useRef(options);
  const { side, id, panes } = options;
  const current = trailFor(trails[side], id);
  useLayoutEffect(() => {
    latest.current = options;
  });
  function begin() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    return request.signal;
  }
  function leave(context: LocalLinkContext) {
    const previousTrail = trailFor(trails[context.side], context.documentId);
    const authorityId = previousTrail.visits[previousTrail.at].authorityId ?? context.documentId;
    const here = capture(
      context.side,
      context.documentId,
      context.descriptor.element,
    );
    if (context.side !== 'single' && panes.left === panes.right)
      here.shared = true;
    const opposite = context.side === 'left' ? 'right' : 'left';
    const peer=context.side!=='single'&&!here.shared?capture(opposite,panes[opposite]):undefined;
    return (to: string) => {
      if(peer?.id===to) {
        const before=trailFor(trails[opposite],to);
        const previous={...before.visits[before.at],...peer,returnPeer:here};
        update(prev=>({...prev,[opposite]:advance(before,previous,{id:to,authorityId})}));
        return;
      }
      // Opening beside adds its own tab/visit, the source group must not advance.
      if(context.beside)return;
      update((prev) => ({
        ...prev,
        [context.side]: advance(previousTrail, { ...here, authorityId }, { id: to, authorityId }),
      }));
    };
  }
  function snapshot(full = true) {
    const places =
      side === 'single'
        ? [capture(side, id, undefined, full)]
        : [
            capture('left', panes.left, undefined, full),
            capture('right', panes.right, undefined, full),
          ];
    return { trails, places };
  }
  function resume(
    saved: ReturnType<typeof snapshot>,
    replace?: { target: string; ids: (string | undefined)[] },
  ) {
    const signal = begin();
    saved.places.forEach((v, i) => {
      const old =
        saved.places.length === 1 ? 'single' : i === 0 ? 'left' : 'right';
      if (replace && (v.id === replace.target || !replace.ids.includes(v.id)))
        return;
      if (
        replace &&
        saved.places[1 - i]?.id === v.id &&
        replace.ids[i] !== v.id
      )
        return;
      const pane = replace ? (replace.ids[0] === v.id ? 'left' : 'right') : old;
      restore(pane, v, signal, options.report, !replace);
    });
    if (!replace) update(saved.trails);
    return signal;
  }
  async function go(to: number) {
    const dest = current.visits[to];
    if (!dest || to === current.at || options.blocked() || editorBusy(id))
      return;
    const onPeer = side !== 'single' && dest.id !== id && panes[side === 'left' ? 'right' : 'left'] === dest.id;
    // The two views need not have been visible together when this visit was recorded.
    // Prefer the tab still owned by this pane. A closed or moved view cannot claim it.
    const shared = onPeer && dest.viewId ? options.hasView(side, dest.id, dest.viewId) : dest.shared;
    if (onPeer && !shared) {
      const opposite=side==='left'?'right':'left';
      const source=capture(side,id);
      const before=trailFor(trails[opposite],dest.id);
      const previous={...before.visits[before.at],...capture(opposite,dest.id),returnPeer:source};
      const signal=begin();
      if(!await options.open(dest.id,opposite))return;
      const next={...dest,viewId:previous.viewId,returnPeer:undefined};
      update(prev=>({...prev,[opposite]:advance(before,previous,next)}));
      if(!signal.aborted)restore(opposite,dest,signal,options.report);
      return;
    }
    const here = capture(side, id);
    const signal = begin();
    if (side !== 'single' && panes.left === panes.right) here.shared = true;
    const opened = await options.open(dest.id, side, shared, dest.viewId);
    if (!opened) return;
    update((prev) => ({ ...prev, [side]: advance(current, {
      ...here, viewId: current.visits[current.at].viewId, authorityId: current.visits[current.at].authorityId, returnPeer:current.visits[current.at].returnPeer,
    }, to) }));
    if (signal.aborted)return;
    restore(side,dest,signal,options.report);
    if(side!=='single'&&dest.returnPeer&&to<current.at){
      const peer=side==='left'?'right':'left';
      if(panes[peer]===dest.returnPeer.id){
        options.focus(peer,dest.returnPeer.id);
        restore(peer,dest.returnPeer,signal,options.report);
      }
    }
  }
  const handler = useRef(go);
  useLayoutEffect(() => {
    handler.current = go;
  });
  useLayoutEffect(() => {
    const navigate = (event: KeyboardEvent | MouseEvent) => {
      if (
        event.defaultPrevented ||
        latest.current.blocked() ||
        document.querySelector(
          'dialog[open],[role="dialog"][aria-modal="true"]:not([hidden])',
        )
      )
        return;
      const key = event instanceof KeyboardEvent;
      if (
        key &&
        (!event.altKey ||
          event.shiftKey ||
          event.ctrlKey ||
          event.metaKey ||
          isCompositionKey(event))
      )
        return;
      const delta = key
        ? event.key === 'ArrowLeft'
          ? -1
          : event.key === 'ArrowRight'
            ? 1
            : 0
        : event.button === 3
          ? -1
          : event.button === 4
            ? 1
            : 0;
      if (!delta || !current.visits[current.at + delta]) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void handler.current(current.at + delta);
    };
    window.addEventListener('keydown', navigate, true);
    window.addEventListener('mouseup', navigate, true);
    return () => {
      window.removeEventListener('keydown', navigate, true);
      window.removeEventListener('mouseup', navigate, true);
    };
  }, [current.at, current.visits]);
  useLayoutEffect(() => {
    const interrupt = () => pending.current?.abort();
    const names = ['pointerdown', 'wheel', 'touchstart', 'keydown'];
    for (const name of names)
      window.addEventListener(name, interrupt, {
        capture: true,
        passive: true,
      });
    return () => {
      interrupt();
      for (const name of names)
        window.removeEventListener(name, interrupt, true);
    };
  }, []);
  function authority(doc?: string) {
    if (!doc) return;
    const scope = current.visits[current.at].id === doc && current.visits[current.at].authorityId;
    if (scope) return scope;
    for (const order of Object.values(trails)) {
      if (order?.visits[order.at].id === doc && order.visits[order.at].authorityId)
        return order.visits[order.at].authorityId;
    }
  }
  return {
    current,
    go,
    leave,
    snapshot,
    resume,
    authority,
    cancel: () => pending.current?.abort(),
    restoreTab: (target: LinkSide, visit: Visit) => restore(target, visit, begin(), options.report, true),
    reset: () => update({}),
  };
}
