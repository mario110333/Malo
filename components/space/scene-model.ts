import { arrange, retain, applyLayout } from './scene-layout';
/** Persistent world coordinates. A view filter changes visibility, never the embedding. */
export type SceneDocument = {
  id: string;
  label: string;
  unread?: boolean;
  pending?: boolean;
};
export type SceneLink = { from: string; to: string };
export type Vertex = SceneDocument & {
  i: number;
  x: number;
  y: number;
  z: number;
  weight: number;
  tint: number;
  branch: number;
  hub: number;
  radius: number;
  adjacent: Set<number>;
  outgoing: Set<number>;
  incident: number[];
};
export type Wire = { a: Vertex; b: Vertex; both: boolean; sample: number };
export type World = {
  partial: boolean;
  points: Vertex[];
  wires: Wire[];
  backdrop: ReturnType<typeof planBackdrop>;
  byId: Map<string, Vertex>;
};
// Leave extra room below the map for expansion and scope controls. Projection,
// inverse projection and wheel zoom use the same optical center.
const lift = 16;
export const projectionCenterY = (height: number) => height / 2 - lift;
export const clamp = (x: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, x));

export function makeWorld(
  nodes: SceneDocument[],
  edges: SceneLink[],
  previous?: World,
  partial = nodes.some((v) => !!v.pending),
): World {
  return finishWorld(prepareWorld(nodes, edges, partial), previous);
}

export function prepareWorld(
  nodes: SceneDocument[],
  edges: SceneLink[],
  partial: boolean,
) {
  const steps = prepareWorldSteps(nodes, edges, partial);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

// The small inline path and the interruptible worker path share insertion
// order, duplicate handling and stable indices. No incomplete draft escapes.
export function* prepareWorldSteps(
  nodes: SceneDocument[],
  edges: SceneLink[],
  partial: boolean,
) {
  const byId = new Map<string, Vertex>();
  const points: Vertex[] = [],
    wires: Wire[] = [];
  const stable = [...nodes].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  if (stable.length >= 4096) yield;
  for (const doc of stable) {
    if (byId.has(doc.id)) continue;
    const v: Vertex = {
      id: doc.id,
      label: doc.label || doc.id.split(/[\\/]/).pop() || '…',
      unread: doc.unread,
      pending: doc.pending,
      i: points.length,
      x: 0,
      y: 0,
      z: 0,
      tint: 0,
      weight: 0,
      branch: -1,
      hub: -1,
      radius: 0,
      adjacent: new Set(),
      outgoing: new Set(),
      incident: [],
    };
    byId.set(doc.id, v);
    points.push(v);
    if ((points.length & 2047) === 0) yield;
  }
  let processed = 0;
  for (const link of edges) {
    if ((++processed & 8191) === 0) yield;
    const a = byId.get(link.from),
      b = byId.get(link.to);
    if (!a || !b || a === b || a.outgoing.has(b.i)) continue;
    a.outgoing.add(b.i);
    a.adjacent.add(b.i);
    b.adjacent.add(a.i);
    if (!b.outgoing.has(a.i)) {
      // A stable key for distant line sampling. Input order must not affect
      // which strands are drawn when opening a different document.
      const key =
        Math.imul(Math.min(a.i, b.i) + 1, 0x9e3779b1) ^
        Math.imul(Math.max(a.i, b.i) + 1, 0x85ebca77);
      const sample =
        (Math.imul(key ^ (key >>> 16), 0xc2b2ae3d) >>> 0) / 4294967296;
      a.incident.push(wires.length);
      b.incident.push(wires.length);
      wires.push({ a, b, both: false, sample });
    }
  }
  for (const line of wires) {
    if ((++processed & 16383) === 0) yield;
    line.both = line.b.outgoing.has(line.a.i);
  }
  for (const v of points)
    v.weight = Math.min(3.8, Math.log2(1 + v.adjacent.size) * 0.66);
  return { points, wires, byId, partial };
}

export function layoutPairs(wires: Wire[]) {
  const pairs = new Uint32Array(wires.length * 2);
  for (let i = 0; i < wires.length; i++) {
    pairs[i * 2] = wires[i].a.i;
    pairs[i * 2 + 1] = wires[i].b.i;
  }
  return pairs;
}

export function finishWorld(
  draft: ReturnType<typeof prepareWorld>,
  previous?: World,
  placements?: Float64Array,
): World {
  const { points, wires, partial } = draft;
  // Batches should not bounce the map around. They also must not determine
  // the final layout, which is a function of the complete library alone.
  if (
    !(placements && applyLayout(points, placements)) &&
    (!previous || (previous.partial && !partial) || !retain(points, previous))
  )
    arrange(points);
  // New batches may more than double the graph. Keep the positions the
  // reader has already seen while the full, entry-independent layout loads.
  if (partial && previous?.partial) {
    for (const point of points) {
      const old = previous.byId.get(point.id);
      if (!old) continue;
      point.x = old.x;
      point.y = old.y;
      point.z = old.z;
    }
  }
  return { ...draft, backdrop: planBackdrop(wires, points.length) };
}

// Keep a real edge per connected pair of regions, then a stable sample of
// background strokes. Bucket once at scan completion, never sort on a drag.
// Directed adjacency and all incident edges remain independent of this plan.
export const strokeBins = 1024;
function planBackdrop(wires: Wire[], n: number) {
  const pairKey = (a: number, b: number) =>
    (Math.min(a, b) + 1) * (n + 1) + Math.max(a, b) + 1;
  const across = new Map<number, number>();
  const counts = new Uint32Array(strokeBins);
  const order = new Uint32Array(wires.length);
  for (let i = 0; i < wires.length; i++) {
    const line = wires[i],
      a = line.a.branch,
      b = line.b.branch;
    counts[Math.floor(line.sample * strokeBins)]++;
    if (a === b) continue;
    const key = pairKey(a, b);
    const old = across.get(key);
    if (
      old === undefined ||
      line.sample < wires[old].sample ||
      (line.sample === wires[old].sample &&
        Math.min(line.a.i, line.b.i) < Math.min(wires[old].a.i, wires[old].b.i))
    )
      across.set(key, i);
  }
  const first = new Uint8Array(wires.length);
  let cursor = 0;
  for (const i of across.values()) {
    order[cursor++] = i;
    first[i] = 1;
    counts[Math.floor(wires[i].sample * strokeBins)]--;
  }
  for (let k = 0; k < counts.length; k++) {
    const size = counts[k];
    counts[k] = cursor;
    cursor += size;
  }
  for (let i = 0; i < wires.length; i++)
    if (!first[i])
      order[counts[Math.floor(wires[i].sample * strokeBins)]++] = i;
  const next = new Uint32Array(across.size ? wires.length : 0);
  // Link alternatives for each region pair in the same stable bucket order.
  // The representative usually fits. Only a clipped pair needs a lookup.
  if (across.size)
    for (let slot = order.length - 1; slot >= across.size; slot--) {
      const i = order[slot],
        { a, b } = wires[i];
      if (a.branch === b.branch) continue;
      const root = across.get(pairKey(a.branch, b.branch))!;
      next[i] = next[root];
      next[root] = i + 1;
    }
  return { order, bridges: across.size, next };
}

export function visibleBridge(world: World, points: Spot[], first: number) {
  for (let index = first; index >= 0; index = world.backdrop.next[index] - 1) {
    const { a, b } = world.wires[index];
    if (points[a.i].shown && points[b.i].shown) return index;
  }
  return first;
}

export type Pose = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
export function home(): Pose {
  return [0, 0, 1, 0, 0, 0, 0, 0];
}
export const limits = { min: 0.3, max: 24, pitch: Math.PI / 2 - 0.003 };
export function validPose(p: number[]): p is Pose {
  return (
    p.length === 8 &&
    p.every(Number.isFinite) &&
    Math.abs(p[1]) <= limits.pitch &&
    p[2] >= limits.min &&
    p[2] <= limits.max
  );
}

export type Spot = {
  v: Vertex;
  x: number;
  y: number;
  scale: number;
  depth: number;
  on: boolean;
  shown: boolean;
  size: number;
};
export function createSpots(world: World): Spot[] {
  return world.points.map((v) => ({
    v,
    x: 0,
    y: 0,
    scale: 1,
    depth: 0,
    on: false,
    shown: false,
    size: 0,
  }));
}

// Rotate in world space about a selected document. A perspective projection and
// a variable optical zoom let the user inspect the network without clipping it.
export function project(
  spots: Spot[],
  pose: Pose,
  w: number,
  h: number,
  focus: Vertex | undefined,
  simple: boolean,
) {
  const [yaw, pitch, zoom, ox, oy, oz, panX, panY] = pose;
  const cy = Math.cos(yaw),
    sy = Math.sin(yaw);
  const cp = Math.cos(pitch),
    sp = Math.sin(pitch);
  const centerX = (0.5 + panX) * w,
    centerY = projectionCenterY(h) + panY * h;
  const { rx, reachY, density } = extent(spots.length, w, h);
  const size = clamp(11 - Math.log2(1 + spots.length) * 0.74, 3.1, 10.5);
  const grow = clamp(zoom ** 0.28, 0.72, 1.9);
  for (const pt of spots) {
    const v = pt.v;
    pt.on = !simple || !focus || v === focus || focus.adjacent.has(v.i);
    if (!pt.on) {
      pt.shown = false;
      continue;
    }
    const x = v.x - ox,
      y = v.y - oy,
      z = v.z - oz;
    const rz = cy * z - sy * x;
    const depth = cp * rz + sp * y;
    const scale = 6 / (6 - depth);
    pt.scale = scale;
    pt.depth = depth;
    pt.x = centerX + (cy * x + sy * z) * scale * rx * zoom;
    pt.y = centerY + (cp * y - sp * rz) * scale * reachY * zoom;
    pt.shown = pt.x >= 0 && pt.y >= 0 && pt.x <= w && pt.y <= h;
    const weight = v.weight;
    const highlight = v === focus;
    const diameter = highlight
      ? Math.max(10, size + 3)
      : (size + weight) * (1 - 0.39 * density);
    pt.size =
      diameter * clamp(scale + depth * density * 0.85, 0.51, 1.6) * grow;
  }
}

function extent(n: number, w: number, h: number) {
  const density = clamp((n - 38) / 120, 0, 1);
  const ry = Math.max(h * 0.235, h * 0.5 - 96 + 10 * density);
  const rx = Math.min(
    Math.max(w * 0.28, w * 0.5 - 70),
    ry * (2.04 + 0.25 * density),
  );
  const padding = w <= 660 || h <= 546 ? 85 : 104;
  const reachY = Math.min(Math.max(h * 0.18, h * 0.5 - padding), rx * 1.22);
  return { rx, reachY, density };
}

export function zoomAt(
  pose: Pose,
  w: number,
  h: number,
  x: number,
  y: number,
  factor: number,
): Pose {
  const next: Pose = [...pose];
  next[2] = clamp(pose[2] * factor, limits.min, limits.max);
  const k = next[2] / pose[2];
  next[6] = (0.5 + pose[6] - x / w) * k + x / w - 0.5;
  next[7] = (0.5 + pose[7] - (y + lift) / h) * k + (y + lift) / h - 0.5;
  return next;
}

// Retain exactly the screen point grabbed at pointer down. Subtract the
// projected displacement, rather than rotating around the first document.
export function orbit(
  pose: Pose,
  w: number,
  h: number,
  n: number,
  yaw: number,
  pitch: number,
  pivot?: Pick<Vertex, 'x' | 'y' | 'z'>,
): Pose {
  const next: Pose = [...pose];
  next[0] = yaw;
  next[1] = clamp(pitch, -limits.pitch, limits.pitch);
  if (!pivot) return next;
  const { rx, reachY } = extent(n, w, h);
  const x = pivot.x - pose[3],
    y = pivot.y - pose[4],
    z = pivot.z - pose[5];
  for (const sign of [1, -1]) {
    const [a, b] = sign === 1 ? pose : next;
    const rz = Math.cos(a) * z - Math.sin(a) * x;
    const k = (sign * pose[2] * 6) / (6 - Math.cos(b) * rz - Math.sin(b) * y);
    next[6] += ((Math.cos(a) * x + Math.sin(a) * z) * rx * k) / w;
    next[7] += ((Math.cos(b) * y - Math.sin(b) * rz) * reachY * k) / h;
  }
  return next;
}

// On empty space, intersect the pointer ray with the focal plane. Keep the
// pivot inside the scene's extent even when the view is panned far away.
export function grabPlane(
  pose: Pose,
  w: number,
  h: number,
  n: number,
  x: number,
  y: number,
) {
  const [a, b, zoom, ox, oy, oz, panX, panY] = pose;
  const { rx, reachY } = extent(n, w, h);
  const u = (x - w * (0.5 + panX)) / (rx * zoom);
  const v = (y + lift - h * (0.5 + panY)) / (reachY * zoom);
  const scale = 1 / Math.max(1, Math.hypot(u, v) / 2);
  return {
    x: ox + (u * Math.cos(a) + v * Math.sin(a) * Math.sin(b)) * scale,
    y: oy + v * Math.cos(b) * scale,
    z: oz + (u * Math.sin(a) - v * Math.cos(a) * Math.sin(b)) * scale,
  };
}

// Detail is a disposable view. Keep the full layout and its identities intact,
// including when changing the selection several times inside the view.
export function detailWorld(
  world: World,
  id: string,
  view: Pose,
  w: number,
  h: number,
) {
  const center = world.byId.get(id)!;
  const docs = [center];
  const links: SceneLink[] = [];
  for (const i of center.adjacent) {
    const v = world.points[i];
    docs.push(v);
    if (center.outgoing.has(i)) links.push({ from: id, to: v.id });
    if (v.outgoing.has(center.i)) links.push({ from: v.id, to: id });
  }
  const draft = prepareWorld(docs, links, world.partial);
  for (const v of draft.points) {
    const { x, y, z, tint, branch } = world.byId.get(v.id)!;
    Object.assign(v, { x, y, z, tint, branch });
  }
  const graph = {
    ...draft,
    backdrop: planBackdrop(draft.wires, world.points.length),
  };
  const focus = graph.byId.get(id)!;
  const pose: Pose = [view[0], view[1], 1, focus.x, focus.y, focus.z, 0, 0];
  const narrow = w <= 660 || h <= 546;
  const radiusX = Math.max(w * 0.32, w / 2 - (narrow ? 32 : 52));
  const radiusY = Math.max(h * 0.21, h / 2 - (narrow ? 102 : 126));
  const spots = createSpots(graph);
  project(spots, pose, w, h, focus, false);
  let left = 0,
    top = 0,
    right = 0,
    bottom = 0;
  for (const pt of spots) {
    const x = pt.x - w / 2,
      y = pt.y - h / 2 + lift;
    left = Math.min(x, left);
    right = Math.max(x, right);
    top = Math.min(y, top);
    bottom = Math.max(y, bottom);
  }
  if (spots.length > 1) {
    pose[2] = clamp(
      Math.min((2 * radiusX) / (right - left), (2 * radiusY) / (bottom - top)),
      limits.min,
      limits.max,
    );
    pose[6] = (-pose[2] * (left + right)) / (2 * w);
    pose[7] = (-pose[2] * (top + bottom)) / (2 * h);
  }
  project(spots, pose, w, h, focus, false);
  const repacked = detailCrowded(spots, w, h, radiusX, radiusY);
  if (repacked) {
    pose[2] = 1;
    pose[3] = pose[4] = pose[5] = pose[6] = pose[7] = 0;
    spreadDetail(graph.points, focus, pose, w, h, radiusX, radiusY);
  }
  return { graph, pose, repacked };
}

function detailCrowded(
  spots: Spot[],
  w: number,
  h: number,
  rx: number,
  ry: number,
) {
  const gap = 26,
    cols = Math.ceil(w / gap) + 4;
  const used = new Map<number, Spot[]>();
  for (const pt of spots) {
    if (
      Math.abs(pt.x - w / 2) > rx + 1 ||
      Math.abs(pt.y - h / 2 + lift) > ry + 1
    )
      return true;
    const cell = Math.floor(pt.x / gap) + Math.floor(pt.y / gap) * cols;
    for (let line = cell - cols; line <= cell + cols; line += cols)
      for (let i = line - 1; i <= line + 1; i++) {
        const bucket = used.get(i);
        if (bucket?.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < gap))
          return true;
      }
    const bucket = used.get(cell);
    if (bucket) bucket.push(pt);
    else used.set(cell, [pt]);
  }
  return false;
}

type Site = { x: number; y: number };
// Use staggered rows for dense neighborhoods. Reserve a place for the
// selected caption and expand toward the corners only if the ellipse fills
// up. The hit radius stays the same as in the overview.
function localSites(
  n: number,
  w: number,
  h: number,
  halfW: number,
  halfH: number,
) {
  let rx = halfW,
    ry = halfH,
    power = 2.8,
    shift = 0;
  const gap =
    12.08 + Math.min(12, Math.max(0, Math.sqrt((n + 1) / 1800) - 1) * 12);
  const safe = (x: number, y: number) =>
    x * x + y * y > 34 ** 2 &&
    !(y >= 20 && y <= 65 && Math.abs(x) < (w < 650 ? 91 : 161));
  function fill(step: number, sites?: Site[]) {
    const dy = (step * Math.sqrt(3)) / 2;
    let count = 0;
    for (let j = -Math.floor(ry / dy); j <= ry / dy; j++) {
      const y = j * dy + shift;
      const radius =
        rx * Math.max(0, 1 - (Math.abs(j * dy) / ry) ** power) ** (1 / power);
      const offset = (j & 1) * 0.5;
      for (
        let i = Math.ceil(-radius / step - offset);
        i <= radius / step - offset;
        i++
      ) {
        const x = (i + offset) * step;
        if (!safe(x, y)) continue;
        sites?.push({ x, y });
        if (++count === n && !sites) return count;
      }
    }
    return count;
  }
  let lo = gap;
  if (fill(lo) < n) {
    rx = Math.max(halfW, w / 2 - 14);
    ry = Math.max(halfH, h / 2 - 64);
    power = 6;
    shift = lift;
  }
  let hi = Math.max(gap, Math.sqrt((5 * rx * ry) / n));
  for (let j = 0; j < 8 && hi - lo > 0.025; j++) {
    const mid = (lo + hi) / 2;
    if (fill(mid) >= n) lo = mid;
    else hi = mid;
  }
  const sites: Site[] = [];
  fill(lo, sites);
  if (sites.length > n) {
    // Drop only excess outer sites. A half-filled last row would bias the view.
    const distance = (p: Site) =>
      Math.abs(p.x / rx) ** power + Math.abs((p.y - shift) / ry) ** power;
    sites.sort((a, b) => distance(a) - distance(b));
    sites.length = n;
  }
  return sites;
}

// Invert the current projection so this remains a 3D neighborhood that can
// be grabbed and turned. When the viewport is full, use the remaining depth
// while keeping every overlapping member available in the same stack.
function spreadDetail(
  points: Vertex[],
  focus: Vertex,
  pose: Pose,
  w: number,
  h: number,
  width: number,
  height: number,
) {
  const [yaw, pitch] = pose;
  const cy = Math.cos(yaw),
    sy = Math.sin(yaw),
    cp = Math.cos(pitch),
    sp = Math.sin(pitch);
  const { rx, reachY } = extent(points.length, w, h);
  const angle = Math.PI * (3 - Math.sqrt(5));
  const sites =
    points.length > 120
      ? localSites(points.length - 1, w, h, width, height)
      : [];
  let cursor = 0;
  for (const v of points) {
    if (v === focus) {
      v.x = v.y = v.z = 0;
      continue;
    }
    const i = cursor++,
      a = i * angle;
    const r = Math.sqrt((i + 2) / (points.length + 0.25));
    const depth = 0.36 * Math.sin(i * 1.618 + 0.7);
    const inv = (6 - depth) / 6;
    const slot = sites.length ? sites[i % sites.length] : undefined;
    const x = ((slot?.x ?? r * Math.cos(a) * width) * inv) / rx;
    const y = ((slot?.y ?? r * Math.sin(a) * height) * inv) / reachY;
    const z = cp * depth - sp * y;
    v.x = cy * x - sy * z;
    v.y = cp * y + sp * depth;
    v.z = sy * x + cy * z;
  }
}

const smooth = (n: number) => {
  const t = clamp(n, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Choose one world-space pivot at pointer down. Close to the selection use
 * its depth, gradually allowing lateral motion along its camera-facing plane.
 * The outer band blends into the ordinary free orbit, including under pan. */
export function grabPivot(
  pose: Pose,
  w: number,
  h: number,
  n: number,
  x: number,
  y: number,
  selected?: Spot,
) {
  const free = grabPlane(pose, w, h, n, x, y);
  if (!selected?.shown) return free;
  const dx = x - selected.x,
    dy = y - selected.y;
  const distance = Math.hypot(dx, dy);
  if (distance >= 144) return free;
  const [a, b, zoom] = pose;
  const { rx, reachY } = extent(n, w, h);
  const slip = smooth((distance - 20) / 140) / (zoom * selected.scale);
  const u = (dx * slip) / rx,
    v = (dy * slip) / reachY;
  const ca = Math.cos(a),
    sa = Math.sin(a),
    sb = Math.sin(b);
  const anchor = selected.v;
  const t = smooth((distance - 60) / 84);
  return {
    x: (anchor.x + u * ca + v * sa * sb) * (1 - t) + t * free.x,
    y: (anchor.y + v * Math.cos(b)) * (1 - t) + t * free.y,
    z: (anchor.z + u * sa - v * ca * sb) * (1 - t) + t * free.z,
  };
}
