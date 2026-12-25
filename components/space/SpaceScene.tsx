import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  clamp,
  createSpots,
  detailWorld,
  home,
  makeWorld,
  project,
  projectionCenterY,
  orbit,
  grabPivot,
  zoomAt,
  validPose,
  type Pose,
  type SceneDocument,
  type SceneLink,
  type Vertex,
  type World,
} from './scene-model';
import { useSceneWorld } from './use-scene-world';
import { Painter, type SceneHit } from './scene-draw';
import type { PreviewApi } from './ExplorerPreview';
import { useSpaceText, type SpaceText } from './space-text';
import './scene-stack.css';

type Frame = {
  pose: Pose;
  slots: [string, number][];
  pinned?: string;
  overview?: Pose;
};
type Detail = { id: string; start: Pose; width: number; height: number };
export type SceneView = Frame & { full?: Frame; detail?: Detail };
export type SceneApi = {
  reset(): void;
  zoom(factor: number): void;
  getView(): SceneView;
  getPose(): number[];
  setPose(pose: number[]): void;
  project(id: string): { x: number; y: number } | null;
};
type Props = {
  nodes: SceneDocument[];
  edges: SceneLink[];
  provisional?: boolean;
  rootId: string;
  focusId: string | null;
  simple: boolean;
  initialView?: SceneView;
  onHover: PreviewApi['hover'];
  onClear?: () => void;
  onCameraInput?: () => void;
  onSelect: (id: string) => void;
  onRead: (id: string) => void;
  api: RefObject<SceneApi | null>;
  paused: boolean;
};

type SceneOptions = Props & {
  t: SpaceText;
  onCancel?: () => void;
  prepared?: (previous?: World) => World;
  waiting?: boolean;
};
type Stack = { docs: Vertex[]; x: number; y: number };
function createScene(
  canvas: HTMLCanvasElement,
  options: SceneOptions,
  show: (next: Stack | null) => void,
  setDetail: (visible: boolean) => void,
) {
  const paint = new Painter(canvas);
  const events = new AbortController();
  const listen = { signal: events.signal };
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let graph =
    options.prepared?.() ??
    makeWorld(options.nodes, options.edges, undefined, options.provisional);
  let whole = graph;
  let pendingWorld = false;
  let initial = options.initialView;
  let full: Frame | undefined;
  let detail: Detail | undefined;
  let points = createSpots(graph);
  let props = options;
  let queued: SceneOptions | undefined;
  let w = 0,
    h = 0,
    raf = 0,
    frames = 0;
  let needsPaint = false;
  let over: Vertex | undefined;
  let member: Vertex | undefined;
  let pointer: { x: number; y: number } | undefined;
  let changedUnderPointer: { x: number; y: number; id: string } | undefined;
  // Do not let a stack replace the grabbed document in the next frame.
  let pinned: Vertex | undefined;
  let pose = home(),
    goal = home();
  let slide: { start: number; from: Pose; duration: number } | null = null;
  let drag: {
    id: number;
    x: number;
    y: number;
    target?: Vertex;
    hit?: SceneHit;
    pivot: Pick<Vertex, 'x' | 'y' | 'z'>;
    pan: boolean;
    repeatGroup: boolean;
    moved: boolean;
    nextInputUntil: number;
    start: Pose;
  } | null = null;
  let previousTap: { x: number; y: number; id: string; t: number; group: boolean } | null = null;
  const repeatsTap = (e: PointerEvent, time: number) =>
    previousTap !== null && time - previousTap.t < 430 &&
    Math.hypot(previousTap.x - e.clientX, previousTap.y - e.clientY) < 9;
  let pinched = false;
  const touches = new Map<number, { x: number; y: number }>();
  const center = () =>
    props.focusId ? graph.byId.get(props.focusId) : undefined;
  let expanded = false;
  let overview: Pose | null = null;
  function forgetDetail() {
    if (!overview) return;
    if (previousTap?.group) previousTap = null;
    overview = null;
    setDetail(false);
  }
  function restore() {
    if (!overview) return;
    move(overview, 270);
    forgetDetail();
    canvas.focus({ preventScroll: true });
  }
  function dismiss() {
    if (!expanded) return;
    expanded = false;
    member = undefined;
    request();
    show(null);
    props.onHover(null, 0, 0);
  }
  function takeControl() {
    if (initial && whole.partial) props.onCameraInput?.();
    initial = undefined;
  }
  function stop() {
    takeControl();
    if (!slide) return;
    slide = null;
    goal = [...pose];
  }
  const blocked = () => props.paused || document.hidden || w < 1 || h < 1;
  function request() {
    needsPaint = true;
    if (!raf && !blocked()) raf = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    raf = 0;
    if (blocked()) return;
    // WebView2 can delay the next pointermove when the frame queue empties
    // between drag samples. Keep it open for one 60 Hz interval plus jitter.
    // A callback without a change does no projection, paint or DOM work.
    if (drag && now < drag.nextInputUntil) raf = requestAnimationFrame(tick);
    if (!needsPaint) return;
    needsPaint = false;
    if (slide) {
      const t = reduce.matches
        ? 1
        : clamp((now - slide.start) / slide.duration, 0, 1);
      if (t >= 1) {
        pose = [...goal];
        slide = null;
      } else {
        const u = 1 - (1 - t) ** 3;
        for (let i = 0; i < pose.length; i++)
          pose[i] = slide.from[i] * (1 - u) + goal[i] * u;
      }
    }
    const v = center();
    project(points, pose, w, h, v, props.simple);
    paint.draw(graph, points, pose, v, over, pinned, member, props.t);
    if (canvas.dataset.projected !== String(points.length))
      canvas.dataset.projected = String(points.length);
    canvas.dataset.frames = String(++frames);
    if (slide) request();
    else canvas.dataset.pose = pose.map((x) => x.toFixed(5)).join(',');
  }
  function clear() {
    paint.release();
    if (!over) return;
    over = undefined;
    canvas.style.cursor = 'grab';
    props.onHover(null, 0, 0);
    request();
  }
  function move(next: Pose, duration = 390) {
    dismiss();
    clear();
    goal = next;
    slide =
      duration > 0 && !reduce.matches
        ? { start: performance.now(), from: [...pose], duration }
        : null;
    if (!slide) pose = [...next];
    request();
  }
  function pause() {
    paint.release();
    if (drag || pinched) pinned = undefined;
    dismiss();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    needsPaint = false;
    slide = null;
    goal = [...pose];
    drag = null;
    touches.clear();
    pointer = changedUnderPointer = undefined;
    pinched = false;
    previousTap = null;
    over = undefined;
    canvas.style.cursor = 'grab';
  }
  function frame(): Frame {
    return {
      pose: [...pose],
      slots: paint.slots(),
      pinned: pinned?.id,
      overview: overview ?? undefined,
    };
  }
  function loadFrame(saved: Frame) {
    pinned = saved.pinned ? graph.byId.get(saved.pinned) : undefined;
    pose = [...saved.pose];
    goal = [...pose];
    slide = null;
    overview = saved.overview ?? null;
    setDetail(!!overview);
    paint.loadSlots(saved.slots, graph);
  }
  function updateView(changed = false) {
    pendingWorld ||= changed;
    if (!w || !h || !whole.points.length) return;
    const selected =
      props.simple && props.focusId && whole.byId.has(props.focusId)
        ? props.focusId
        : null;
    // The saved frame uses coordinates of the whole library. Until the
    // complete layout is available, show the fresh batch at a usable scale.
    // Deliberate camera input supersedes this deferred restoration.
    const first = whole.partial ? undefined : initial;
    if (first) {
      initial = undefined;
      full = first.full;
    }
    if (!pendingWorld && !first && (detail?.id ?? null) === selected) return;
    pendingWorld = false;
    if (selected) full ??= first?.full ?? frame();
    const previous = detail;
    detail = undefined;
    pinned = undefined;
    previousTap = null;
    dismiss();
    clear();
    if (selected) {
      const restore =
        first?.detail?.id === selected
          ? first.detail
          : previous?.id === selected
            ? previous
            : undefined;
      detail = restore ?? {
        id: selected,
        start: [...pose],
        width: w,
        height: h,
      };
      const local = detailWorld(
        whole,
        selected,
        detail.start,
        detail.width,
        detail.height,
      );
      graph = local.graph;
      points = createSpots(graph);
      paint.clearLayout();
      canvas.dataset.local = local.repacked ? 'spread' : 'fit';
      if (first?.detail === restore && first && restore) loadFrame(first);
      else if (!restore) {
        forgetDetail();
        move(local.pose, 0);
      }
    } else {
      graph = whole;
      points = createSpots(graph);
      paint.clearLayout();
      delete canvas.dataset.local;
      const saved = full ?? first?.full ?? first;
      if (saved) loadFrame(saved);
      full = undefined;
    }
    request();
  }
  function resize() {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) {
      w = h = 0;
      pause();
      return;
    }
    if (w !== width || h !== height) {
      dismiss();
      clear();
    }
    w = width;
    h = height;
    if (!blocked()) {
      paint.resize(w, h);
      updateView();
      request();
    }
  }
  function zoom(factor: number, x = w / 2, y = projectionCenterY(h), duration = 180) {
    if (!Number.isFinite(factor) || factor <= 0 || !w || !h) return;
    takeControl();
    move(zoomAt(goal, w, h, x, y, factor), duration);
  }
  const api: SceneApi = {
    getPose: () => [...pose],
    setPose: (p) => {
      previousTap = null;
      pinned = undefined;
      if (validPose(p)) {
        takeControl();
        move([...p], 0);
      }
    },
    reset: () => {
      initial = undefined;
      full = undefined;
      forgetDetail();
      pinned = undefined;
      const p = home();
      // Avoid spinning back through every full revolution the reader has made.
      pose[0] = Math.atan2(Math.sin(pose[0]), Math.cos(pose[0]));
      move(p, 420);
    },
    getView: () => initial ?? { ...frame(), full, detail },
    zoom: (factor) => zoom(factor),
    project: (id) => {
      const v = graph.byId.get(id);
      const pt = v && points[v.i];
      if (!pt?.shown) return null;
      const rect = canvas.getBoundingClientRect();
      return { x: rect.left + pt.x, y: rect.top + pt.y };
    },
  };
  function local(e: MouseEvent) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  function pinch() {
    const [a, b] = touches.values();
    const rect = canvas.getBoundingClientRect();
    return {
      d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      x: (a.x + b.x) / 2 - rect.left,
      y: (a.y + b.y) / 2 - rect.top,
    };
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (blocked() || e.button > 2) return;
      e.preventDefault();
      // A second tap on a group belongs to the group even if a file has
      // moved under the pointer. Still track the press for drag and pinch.
      const repeatGroup = previousTap?.group === true && e.button === 0 &&
        !e.shiftKey && repeatsTap(e, performance.now());
      if (!repeatGroup) stop();
      dismiss();
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size > 1) {
        pinched = true;
        drag = null;
        clear();
        return;
      }
      const { x, y } = local(e);
      const target = repeatGroup ? undefined : paint.pick(x, y);
      const last = changedUnderPointer;
      changedUnderPointer = undefined;
      if (
        last &&
        last.id !== target?.id &&
        Math.hypot(last.x - x, last.y - y) < 4
      ) {
        touches.delete(e.pointerId);
        previousTap = null;
        clear();
        props.onCancel?.();
        return;
      }
      if (target) paint.hold(target, x, y, points);
      const selected = center();
      drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        target,
        hit: target ? paint.capture(target, points, e.shiftKey) : undefined,
        pivot:
          target ??
          grabPivot(
            pose,
            w,
            h,
            points.length,
            x,
            y,
            selected && points[selected.i],
          ),
        pan: e.button !== 0 || e.shiftKey,
        repeatGroup,
        moved: false,
        nextInputUntil: 0,
        start: [...pose],
      };
      props.onHover(null, 0, 0);
      canvas.style.cursor = 'grabbing';
    },
    listen,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (blocked()) return;
      if (pinched && touches.size > 1) {
        // Hovering pens and mice can move during a touch gesture. They did
        // not press the canvas, so no matching pointerup will arrive here.
        if (!touches.has(e.pointerId)) return;
        const old = pinch();
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const next = pinch();
        const p = zoomAt(pose, w, h, old.x, old.y, next.d / old.d);
        p[6] += (next.x - old.x) / w;
        p[7] += (next.y - old.y) / h;
        move(p, 0);
        return;
      }
      if (touches.has(e.pointerId))
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (drag) {
        if (drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        drag.nextInputUntil = performance.now() + 24;
        pinned = drag.target;
        let p: Pose = [...drag.start];
        if (drag.pan) {
          p[6] += dx / w;
          p[7] += dy / h;
        } else {
          const speed =
            3.7 / Math.max(390, Math.min(w, h)) / Math.sqrt(Math.max(1, p[2]));
          p = orbit(
            p,
            w,
            h,
            points.length,
            p[0] + dx * speed,
            p[1] - dy * speed,
            drag.pivot,
          );
          // Discard only excess vertical travel at the pitch limit. Reversing
          // a single pixel must move the view without losing the grabbed point.
          if (p[1] !== drag.start[1] - dy * speed)
            drag.y = e.clientY - (drag.start[1] - p[1]) / speed;
        }
        move(p, 0);
        return;
      }
      if (pinched || slide || expanded || e.pointerType === 'touch') return;
      const { x, y } = local(e),
        hit = paint.pick(x, y);
      pointer = { x, y };
      if (
        changedUnderPointer &&
        Math.hypot(x - changedUnderPointer.x, y - changedUnderPointer.y) >= 4
      )
        changedUnderPointer = undefined;
      const label = paint.hold(hit, x, y, points);
      if (hit === over) return;
      pinned = undefined;
      over = hit;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      props.onHover(
        hit && (label ? !label.docs : paint.stack.size(hit) === 1)
          ? hit.id
          : null,
        e.clientX,
        e.clientY,
        undefined,
        hit
          ? () =>
              over === hit && points[hit.i]?.v === hit
                ? paint.anchor(points[hit.i], x, y)
                : undefined
          : undefined,
      );
      request();
    },
    listen,
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      touches.delete(e.pointerId);
      if (pinched) {
        if (!touches.size) {
          canvas.style.cursor = 'grab';
          pinched = false;
          if (queued) sync(queued);
        }
        return;
      }
      if (!drag || drag.id !== e.pointerId) return;
      const start = drag;
      drag = null;
      const update = queued;
      // Keep the single caption at the first click for a possible double
      // click. Reflowing it here could put another file under the pointer.
      if (
        update ||
        start.moved ||
        start.pan ||
        !start.hit ||
        start.hit.docs ||
        Math.hypot(start.x - e.clientX, start.y - e.clientY) >= 4
      )
        clear();
      if (update) {
        sync(update);
        if (start.target && !graph.byId.has(start.target.id)) {
          previousTap = null;
          canvas.style.cursor = 'grab';
          props.onCancel?.();
          return;
        }
      }
      canvas.style.cursor = 'grab';
      if (start.repeatGroup && !start.moved) return;
      if (
        start.moved ||
        (start.pan && !(e.button === 0 && e.shiftKey && start.hit?.docs)) ||
        blocked() ||
        Math.hypot(start.x - e.clientX, start.y - e.clientY) >= 4
      ) {
        previousTap = null;
        return;
      }
      const t = performance.now();
      if (!start.hit || !start.target) {
        previousTap = null;
        props.onClear?.();
        return;
      }
      if (
        previousTap && !previousTap.group &&
        previousTap.id === start.target.id &&
        repeatsTap(e, t)
      ) {
        const id = previousTap.id;
        previousTap = null;
        props.onRead(id);
        return;
      }
      const v = graph.byId.get(start.target.id)!;
      if (start.hit.grouped && !e.shiftKey && pose[2] < 18 && v.radius > 0) {
        previousTap = { x: e.clientX, y: e.clientY, t, id: v.id, group: true };
        overview ??= [...pose];
        setDetail(true);
        const zoom = clamp(Math.max(pose[2] * 1.7, 0.72 / v.radius), 1.25, 18);
        move([pose[0], pose[1], zoom, v.x, v.y, v.z, 0, 0], 300);
        return;
      }
      if (start.hit.docs) {
        previousTap = null;
        const docs = start.hit.docs.map((doc) => graph.byId.get(doc.id)!);
        if (docs.some((doc) => !doc)) {
          props.onCancel?.();
          return;
        }
        const { x, y } = local(e);
        expanded = true;
        show({ docs, x, y });
        return;
      }
      previousTap = { x: e.clientX, y: e.clientY, t, id: start.target.id, group: false };
      props.onSelect(start.target.id);
    },
    listen,
  );
  function releasePivot() {
    if (!pinned) return;
    // Pinned markers take precedence when assigning overlap groups. Clear
    // their influence in the rendered frame as well as the pointer state.
    pinned = undefined;
    request();
  }
  function cancelGesture() {
    touches.clear();
    pinched = false;
    drag = null;
    clear();
    releasePivot();
    if (queued) sync(queued);
    previousTap = null;
    canvas.style.cursor = 'grab';
  }
  canvas.addEventListener('pointercancel', cancelGesture, listen);
  canvas.addEventListener(
    'lostpointercapture',
    (e) => {
      if (touches.has(e.pointerId)) cancelGesture();
    },
    listen,
  );
  window.addEventListener('blur', cancelGesture, listen);
  canvas.addEventListener(
    'pointerleave',
    () => {
      changedUnderPointer = pointer = undefined;
      if (!drag) releasePivot();
      clear();
    },
    listen,
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), listen);
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (blocked()) return;
      e.preventDefault();
      const { x, y } = local(e);
      const d = clamp(
        e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h : 1),
        -300,
        300,
      );
      if (pinched || !d) return;
      pointer = { x, y };
      pinned = drag?.target ?? paint.pick(x, y);
      const label = !drag && paint.hold(pinned, x, y, points);
      stop();
      previousTap = null;
      const factor = Math.exp(-d * (e.ctrlKey ? 0.007 : 0.0017));
      const hover = drag ? undefined : label ? label.v : pinned;
      over = hover;
      props.onHover(
        hover && (label ? !label.docs : paint.stack.size(hover) === 1)
          ? hover.id
          : null,
        e.clientX,
        e.clientY,
        undefined,
        hover
          ? () =>
              over === hover && points[hover.i]?.v === hover
                ? paint.anchor(points[hover.i], x, y)
                : undefined
          : undefined,
        true,
      );
      if (label) {
        // A caption can be far from the document. Keep both in place until
        // the pointer leaves it, including when the cluster unfolds below it.
        const spot = points[label.v.i];
        pose = zoomAt(pose, w, h, spot.x, spot.y, factor);
        goal = [...pose];
        request();
      } else zoom(factor, x, y, 0);
      if (drag) {
        drag.x = e.clientX;
        drag.y = e.clientY;
        drag.start = [...pose];
        drag.moved = true;
      }
    },
    { ...listen, passive: false },
  );
  canvas.addEventListener(
    'keydown',
    (e) => {
      if (isCompositionKey(e) || e.ctrlKey || e.altKey || e.metaKey || blocked()) return;
      const p: Pose = [...goal];
      let rotate = true;
      switch (e.key) {
        case 'ArrowUp':
          p[1] += 0.15;
          break;
        case 'ArrowDown':
          p[1] -= 0.15;
          break;
        case 'ArrowLeft':
          p[0] -= 0.15;
          break;
        case 'ArrowRight':
          p[0] += 0.15;
          break;
        case '+':
        case '=':
          api.zoom(1.24);
          rotate = false;
          break;
        case '-':
          api.zoom(1 / 1.24);
          rotate = false;
          break;
        case 'Home':
          api.reset();
          rotate = false;
          break;
        case 'Enter': {
          const target =
            center() ??
            (over && paint.stack.size(over) === 1 ? over : undefined);
          if (!e.repeat && target) props.onRead(target.id);
          rotate = false;
          break;
        }
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (rotate) {
        takeControl();
        move(orbit(goal, w, h, points.length, p[0], p[1], center()), 150);
      }
    },
    listen,
  );
  window.addEventListener(
    'space-dismiss',
    () => {
      if (!expanded) {
        restore();
        return;
      }
      dismiss();
      canvas.focus({ preventScroll: true });
    },
    listen,
  );
  document.addEventListener(
    'pointerdown',
    (e) => {
      // Activating a preview rechecks its originating row asynchronously.
      // Keep that row mounted through the click and the version check.
      if (
        expanded &&
        e.target instanceof Element &&
        !e.target.closest('.ms-stack,.ms-evidence')
      )
        dismiss();
    },
    { ...listen, capture: true },
  );
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  window.addEventListener('resize', resize, listen);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) pause();
      else resize();
    },
    listen,
  );
  function sync(next: SceneOptions) {
    const prev = props;
    if (
      initial &&
      prev.nodes === next.nodes &&
      (prev.simple !== next.simple || prev.focusId !== next.focusId)
    )
      initial = undefined;
    if (next.waiting) {
      // Keep the last interactive projection through the final layout.
      // A replacement index unmounts this scene and cancels its own worker.
      next = {
        ...next,
        nodes: prev.nodes,
        edges: prev.edges,
        provisional: prev.provisional,
      };
    }
    const changed =
      prev.nodes !== next.nodes ||
      prev.edges !== next.edges ||
      prev.provisional !== next.provisional;
    const filter =
      prev.simple !== next.simple ||
      (next.simple && prev.focusId !== next.focusId);
    if ((changed || filter) && (drag || pinched) && !next.paused) {
      // Leave the active projection and the press target untouched. A later
      // batch replaces this pending one rather than interrupting a gesture.
      queued = next;
      return;
    }
    queued = undefined;
    props = next;
    if (changed) {
      if (over && pointer) changedUnderPointer = { ...pointer, id: over.id };
      dismiss();
      clear();
      whole =
        next.prepared?.(whole) ??
        makeWorld(next.nodes, next.edges, whole, next.provisional);
      drag = null;
      previousTap = null;
      pinned = undefined;
    }
    if (changed || filter) updateView(changed);
    if (next.paused) {
      if (!prev.paused) pause();
      return;
    }
    if (prev.paused) resize();
    if (
      changed ||
      prev.t !== next.t ||
      prev.simple !== next.simple ||
      prev.focusId !== next.focusId
    )
      request();
  }
  resize();
  return {
    api,
    restore,
    preview(id: string | null, x: number, y: number, row?: HTMLElement) {
      if (!expanded) return;
      member = id ? graph.byId.get(id) : undefined;
      props.onHover(id, x, y, row);
      request();
    },
    sync,
    dispose() {
      expanded = false;
      pause();
      observer.disconnect();
      events.abort();
      paint.dispose();
    },
  };
}

export function SpaceScene(props: Props) {
  const t = useSpaceText();
  const built = useSceneWorld(
    props.nodes,
    props.edges,
    !!props.provisional,
    props.paused,
  );
  const ref = useRef<HTMLCanvasElement>(null);
  const [stack, show] = useState<Stack | null>(null);
  const [detail, setDetail] = useState(false);
  const [cancelled, notify] = useState(0);
  useEffect(() => {
    if (!cancelled) return;
    const id = window.setTimeout(() => notify(0), 2600);
    return () => window.clearTimeout(id);
  }, [cancelled]);
  const scene = useRef<ReturnType<typeof createScene> | null>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const options: SceneOptions = {
      ...props,
      t,
      waiting: built.via === 'pending',
      prepared: 'world' in built ? built.world : undefined,
      onCancel: () => notify((n) => n + 1),
    };
    if (!scene.current) {
      if (options.waiting) {
        options.nodes = [];
        options.edges = [];
        options.provisional = true;
      }
      scene.current = createScene(ref.current, options, show, setDetail);
    } else scene.current.sync(options);
  }, [props, t, built]);
  useImperativeHandle(props.api, () => scene.current!.api, []);
  useLayoutEffect(
    () => () => {
      scene.current?.dispose();
      scene.current = null;
    },
    [],
  );
  return (
    <>
      <canvas
        ref={ref}
        className="space-scene"
        data-layout={built.via}
        aria-busy={built.via === 'pending'}
        tabIndex={0}
        aria-label={t(
          '三维文档关系。方向键旋转，加减号缩放，Home 复位，回车读当前文档',
        )}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          touchAction: 'none',
          cursor: 'grab',
        }}
      />
      {!!cancelled && !props.paused && (
        <output className="ms-scene-notice">
          {t('文件列表已变化，请重新选择。')}
        </output>
      )}
      {detail && !props.paused && (
        <button
          className="ms-group-back"
          type="button"
          data-ms-dismissible
          title={t('返回展开前的视角 · Esc')}
          onClick={() => scene.current?.restore()}
        >
          {t('返回原视角')}
        </button>
      )}
      {stack && !props.paused && (
        <StackMenu stack={stack} scene={scene} props={props} />
      )}
    </>
  );
}

function StackMenu({
  stack,
  scene,
  props,
}: {
  stack: Stack;
  scene: RefObject<ReturnType<typeof createScene> | null>;
  props: Props;
}) {
  const t = useSpaceText();
  const [query, filter] = useState('');
  const [limit, more] = useState(80);
  const needle = query.trim().toLowerCase().replaceAll('\\', '/');
  const matches = needle
    ? stack.docs.filter((v) =>
        (v.label + ' ' + v.id)
          .toLowerCase()
          .replaceAll('\\', '/')
          .includes(needle),
      )
    : stack.docs;
  return (
    <aside
      data-ms-dismissible
      className="ms-stack"
      style={{
        left: 'clamp(8px,' + stack.x + 'px,100% - min(290px,100% - 8px))',
        top: 'clamp(50px,' + stack.y + 'px,100% - min(300px,100% - 50px))',
      }}
      aria-label={t('此处重叠的文档')}
    >
      <strong>
        {t('{count} 份文档在此重叠', { count: stack.docs.length })}
      </strong>
      {stack.docs.length > 12 && (
        <label className="ms-find">
          <input
            aria-label={t('输入标题或路径')}
            placeholder={t('输入标题或路径')}
            value={query}
            onChange={(event) => {
              scene.current?.preview(null, 0, 0);
              filter(event.currentTarget.value);
              more(80);
            }}
          />
        </label>
      )}
      {!matches.length && <small>{t('没有匹配的文件')}</small>}
      {matches.slice(0, limit).map((v) => (
        <button
          type="button"
          key={v.id}
          title={v.id}
          aria-pressed={props.focusId === v.id}
          onMouseEnter={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            scene.current?.preview(
              v.id,
              rect.left > window.innerWidth / 2 ? rect.left : rect.right,
              e.clientY,
              e.currentTarget,
            );
          }}
          onFocus={(e) => {
            if (!e.currentTarget.matches(':focus-visible')) return;
            const box = e.currentTarget.getBoundingClientRect();
            scene.current?.preview(
              v.id,
              box.left > window.innerWidth / 2 ? box.left : box.right,
              box.top + box.height / 2,
              e.currentTarget,
            );
          }}
          onMouseLeave={() => scene.current?.preview(null, 0, 0)}
          onBlur={() => scene.current?.preview(null, 0, 0)}
          onClick={() => {
            scene.current?.preview(null, 0, 0);
            props.onSelect(v.id);
          }}
          onDoubleClick={() => props.onRead(v.id)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || isCompositionKey(e.nativeEvent)) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) props.onRead(v.id);
          }}
        >
          {v.label}
        </button>
      ))}
      {limit < matches.length && (
        <button type="button" onClick={() => more(limit + 80)}>
          {t('继续显示 · 余 {count} 份', { count: matches.length - limit })}
        </button>
      )}
    </aside>
  );
}
