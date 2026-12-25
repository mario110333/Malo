import {
  clamp,
  strokeBins,
  visibleBridge,
  type Pose,
  type Spot,
  type Vertex,
  type World,
} from './scene-model';

import { Overlap } from './scene-overlap';

type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
  v: Vertex;
  text: string;
  font: string;
};
export type SceneHit = { v: Vertex; grouped: boolean; docs?: Vertex[] };
const contains = (b: Box, x: number, y: number) =>
  x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
type Ctx = CanvasRenderingContext2D;
const tau = Math.PI * 2;
// A little oversampling keeps thin oblique lines clear at the 2x scene cap.
const strandScale = 2.5;
const strandHeight = 24;
const hues = [
  '#7ee4d0',
  '#89cce9',
  '#a3deaf',
  '#9db2eb',
  '#75cebf',
  '#ffc987',
  '#f1fff8',
];
const labels = [
  '#bbf6ea',
  '#bdddec',
  '#c9efd3',
  '#d0dafa',
  '#ade2db',
  '#ffe3b8',
  '#f1fff8',
];

function bitmap(w: number, h: number) {
  const el = document.createElement('canvas');
  el.width = Math.ceil(w);
  el.height = Math.ceil(h);
  return el;
}

// These sources are painted once and sampled repeatedly. Prefer CPU-backed
// tiles so reopening the map doesn't build up temporary GPU surfaces. Leave
// the visible, continuously redrawn canvas on its default accelerated path.
const tileContext = (tile: HTMLCanvasElement) => tile.getContext('2d', { willReadFrequently: true })!;

// Rasterize the same concentric falloff once. A live two-radius gradient on
// the accelerated surface stalls the first selection on a cold renderer.
function makeFocusGlow(tint: string) {
  const tile = bitmap(192, 192);
  const brush = tileContext(tile);
  const glow = brush.createRadialGradient(96, 96, 16, 96, 96, 96);
  glow.addColorStop(0, tint + '3a');
  glow.addColorStop(0.4, tint + '0f');
  glow.addColorStop(1, tint + '00');
  brush.fillStyle = glow;
  brush.fillRect(0, 0, 192, 192);
  return tile;
}

/** Tiny reusable glass marks. No live shadowBlur, GPU filter or full-canvas readback. */
function makeMark(tint: string) {
  const el = bitmap(160, 160),
    c = tileContext(el);
  c.translate(80, 80);
  const halo = c.createRadialGradient(0, 0, 12, 0, 0, 79);
  halo.addColorStop(0, tint + '79');
  halo.addColorStop(0.27, tint + '2c');
  halo.addColorStop(0.62, tint + '0c');
  halo.addColorStop(1, tint + '00');
  c.fillStyle = halo;
  c.fillRect(-80, -80, 160, 160);
  const stone = c.createRadialGradient(-6, -7, 0, 0, 0, 19);
  stone.addColorStop(0, '#ffffff');
  stone.addColorStop(0.29, tint);
  stone.addColorStop(0.82, tint + '93');
  stone.addColorStop(1, tint + 'f0');
  c.beginPath();
  c.arc(0, 0, 18, 0, tau);
  c.fillStyle = '#123334';
  c.fill();
  c.fillStyle = stone;
  c.fill();
  c.strokeStyle = '#e3fffa92';
  c.lineWidth = 1.5;
  c.stroke();
  c.beginPath();
  c.arc(-5, -6, 7, 3.25, 4.66);
  c.strokeStyle = '#ffffffa3';
  c.stroke();
  return el;
}

/** Low-contrast, procedural washes on a small cached backing. No artificial
 * graph vertices are added to the scene, even for the single-file case. */
function atmosphere() {
  const w = 840,
    h = 520,
    el = bitmap(w, h),
    c = tileContext(el);
  c.fillStyle = '#071516';
  c.fillRect(0, 0, w, h);
  function bloom(
    x: number,
    y: number,
    a: number,
    b: number,
    spin: number,
    tint: string,
  ) {
    c.save();
    c.translate(x, y);
    c.rotate(spin);
    c.scale(a, b);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, tint + 'b0');
    g.addColorStop(0.45, tint + '58');
    g.addColorStop(1, tint + '00');
    c.fillStyle = g;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  }
  bloom(416, 241, 494, 347, -0.26, '#184946');
  bloom(167, 409, 432, 219, -0.5, '#194753');
  bloom(707, 82, 365, 141, -0.45, '#215854');
  bloom(627, 321, 421, 117, -0.15, '#243547');
  bloom(454, 234, 400, 92, -0.43, '#143438');
  // Fine contour filaments at the periphery supply a quiet horizon for orbiting.
  c.lineWidth = 0.55;
  for (let i = 0; i < 36; i++) {
    c.strokeStyle =
      'rgba(137,208,190,' + (0.014 + 0.04 * Math.sin(i * 0.25) ** 2) + ')';
    c.beginPath();
    c.moveTo(-10, 285 + i * 5);
    c.bezierCurveTo(195 - i, 264 + i * 4, 231, 621 - i, 530 + i * 7, h + 10);
    c.stroke();
    c.beginPath();
    c.moveTo(330 + i * 6, -10);
    c.bezierCurveTo(
      614 + i * 4,
      50 + i * 3,
      683,
      134 + i * 3,
      w + 10,
      92 + i * 5,
    );
    c.stroke();
  }
  const vignette = c.createRadialGradient(408, 252, 122, 408, 252, 478);
  vignette.addColorStop(0, '#020a1000');
  vignette.addColorStop(1, '#01090cc9');
  c.fillStyle = vignette;
  c.fillRect(0, 0, w, h);
  return el;
}

function disk(c: Ctx, x: number, y: number, r: number) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
}
const collides = (x: number, y: number, w: number, h: number, b: Box) =>
  x < b.x + b.w + 5 && x + w + 5 > b.x && y < b.y + b.h + 3 && y + h + 3 > b.y;

function ordinal(
  v: Vertex,
  focus: Vertex | undefined,
  hot: Vertex | undefined,
) {
  if (v === hot) return 500;
  if (v === focus) return 400;
  if (!focus && hot?.adjacent.has(v.i)) return 200;
  if (focus?.adjacent.has(v.i)) return 100;
  return 0;
}

export class Painter {
  // A patterned stroke forces an expensive shader compilation on the first
  // selection. Paint the same curve along its local x-axis, then rotate it.
  // The control point is at most 32px off-axis, so the curve peaks at 16px.
  // Reuse one padded strip instead of a viewport-sized layer.
  private readonly strand = tileContext(bitmap(256, strandHeight * strandScale));
  private drawStrand(
    tint: string,
    x: number,
    y: number,
    dx: number,
    dy: number,
    len: number,
    bend: number,
    width: number,
  ) {
    if (!len) return;
    const brush = this.strand;
    const tile = brush.canvas;
    const pixels = Math.min(8192, Math.ceil((len + 8) * strandScale));
    if (tile.width < pixels) tile.width = Math.ceil(pixels / 256) * 256;
    // A rotated sub-rectangle can sample the previous, longer curve just
    // outside its source bounds. Clear in device pixels, including padding.
    brush.resetTransform();
    brush.clearRect(0, 0, tile.width, tile.height);
    brush.setTransform(pixels / (len + 8), 0, 0, strandScale, 0, 0);
    const ramp = brush.createLinearGradient(4, 0, len + 4, 0);
    ramp.addColorStop(0, tint + '5c');
    ramp.addColorStop(0.42, tint + 'cd');
    ramp.addColorStop(1, tint + '8c');
    brush.strokeStyle = ramp;
    brush.lineWidth = width;
    brush.lineCap = 'round';
    brush.beginPath();
    brush.moveTo(4, 4);
    brush.quadraticCurveTo(len / 2 + 4, 4 + len * bend, len + 4, 4);
    brush.stroke();
    const c = this.ink;
    c.save();
    c.transform(dx / len, dy / len, -dy / len, dx / len, x, y);
    c.drawImage(tile, 0, 0, pixels, tile.height, -4, -4, len + 8, strandHeight);
    c.restore();
  }
  private readonly marks = hues.map(makeMark);
  private readonly focusGlow = ['#a2f2e1', '#ffd4a0'].map(makeFocusGlow);
  // Reuse a small mip for distant nodes rather than downsampling the glass
  // pigment from its native resolution hundreds of times per drag frame.
  private readonly tiny = this.marks.map((source) => {
    const sprite = bitmap(40, 40);
    tileContext(sprite).drawImage(source, 0, 0, 40, 40);
    return sprite;
  });
  private readonly sky = atmosphere();
  private text?: (
    value: string,
    params?: Record<string, string | number>,
  ) => string;
  private readonly faces = new Map<string, { text: string; width: number }>();
  private readonly prior = new Map<number, number>();
  private readonly hits: Box[] = [];
  private held?: { box: Box; target: SceneHit };
  readonly stack = new Overlap();
  private readonly drawn: Spot[] = this.stack.visible;
  private readonly related = new Set<number>();
  private readonly selected: number[] = [];
  private readonly candidates: Spot[] = [];
  private readonly stackSprites = new Map<number, HTMLCanvasElement>();
  private readonly light: Spot[] = [];
  private readonly faint: Spot[] = [];
  private readonly depth: Spot[] = [];
  private ink: Ctx;
  private w = 0;
  private h = 0;
  private dpr = 0;
  private margins: CanvasGradient | null = null;
  private canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ink = canvas.getContext('2d', { alpha: false })!;
  }
  dispose() {
    // Release the backing stores at unmount. Pausing to read another file
    // must keep the exact frame and its hit targets for the return trip.
    this.canvas.width = this.sky.width = 0;
    for (const sprite of this.marks) sprite.width = 0;
    for (const sprite of this.focusGlow) sprite.width = 0;
    for (const sprite of this.tiny) sprite.width = 0;
    for (const sprite of this.stackSprites.values()) sprite.width = 0;
    this.stackSprites.clear();
    this.strand.canvas.width = 0;
  }
  resize(w: number, h: number) {
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      2,
      Math.sqrt(4_200_000 / (w * h)),
    );
    if (this.w === w && this.h === h && this.dpr === ratio) return;
    this.dpr = ratio;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.ink.setTransform(
      this.canvas.width / w,
      0,
      0,
      this.canvas.height / h,
      0,
      0,
    );
    const fade = this.ink.createLinearGradient(0, 0, 0, h);
    const t = Math.min(0.31, (h < 546 || w < 660 ? 64 : 92) / h);
    fade.addColorStop(0, '#071516f2');
    fade.addColorStop(t * 0.65, '#071516dc');
    fade.addColorStop(t, '#07151600');
    fade.addColorStop(1 - t, '#07151600');
    fade.addColorStop(1 - t * 0.65, '#071516dc');
    fade.addColorStop(1, '#071516f2');
    this.margins = fade;
  }
  capture(v: Vertex, points: Spot[], includeBehind = false): SceneHit {
    if (this.held?.target.v === v) {
      const { box, target } = this.held;
      if (!includeBehind) return target;
      // A zoom can unfold other markers under the caption. Its primary
      // action must stay stable. Shift+click also exposes every new stack
      // under it, without treating a screen collision as a document link.
      const docs = new Set(target.docs ?? [v]);
      for (const pt of this.drawn) {
        if (pt.v !== v && !contains(box, pt.x, pt.y)) continue;
        for (const item of this.stack.members(pt.v, points)) docs.add(item);
      }
      return docs.size > 1 ? { v, grouped: false, docs: [...docs] } : target;
    }
    return {
      v,
      grouped: this.stack.grouped(v),
      docs: this.stack.size(v) > 1 ? this.stack.members(v, points) : undefined,
    };
  }
  hold(v: Vertex | undefined, x: number, y: number, points: Spot[]) {
    if (this.held?.target.v === v && this.held && contains(this.held.box, x, y))
      return this.held.target;
    this.held = undefined;
    if (!v) return;
    const box = this.hits.find((b) => b.v === v && contains(b, x, y));
    if (!box) return;
    const target = this.capture(v, points);
    this.held = { box, target };
    return target;
  }
  release() {
    this.held = undefined;
  }
  anchor(pt: Spot, x: number, y: number) {
    const caption = this.hits.find((b) => b.v === pt.v);
    const r = Math.max(14, pt.size + 5);
    const left = Math.min(x - r, pt.x - r, caption?.x ?? x);
    const top = Math.min(y - r, pt.y - r, caption?.y ?? y);
    const right = Math.max(
      x + r,
      pt.x + r,
      caption ? caption.x + caption.w : x,
    );
    const bottom = Math.max(
      y + r,
      pt.y + r,
      caption ? caption.y + caption.h : y,
    );
    const rect = this.canvas.getBoundingClientRect();
    return {
      left: left + rect.left,
      top: top + rect.top,
      right: right + rect.left,
      bottom: bottom + rect.top,
    };
  }
  pick(x: number, y: number) {
    if (this.held && contains(this.held.box, x, y)) return this.held.target.v;
    let closest: Vertex | undefined,
      best = Infinity,
      core = 0;
    for (const pt of this.drawn) {
      const dx = x - pt.x,
        dy = y - pt.y,
        dist = dx * dx + dy * dy;
      if (dist < best && dist < Math.max(13, pt.size + 6) ** 2) {
        closest = pt.v;
        best = dist;
        core = this.stack.grouped(pt.v)
          ? 14
          : this.stack.size(pt.v) > 1
            ? 6
            : Math.max(3, pt.size * 0.85);
      }
    }
    // An exact direct hit takes precedence over a neighboring label. Outside
    // the visible core the more generous hit slop gives way to the label.
    if (best <= core * core) return closest;
    for (const b of this.hits) if (contains(b, x, y)) return b.v;
    return closest;
  }
  slots(): [string, number][] {
    // Only visible captions influence the exact return frame. Avoid retaining
    // the full library or hundreds of historical labels in reading sessions.
    return this.hits.map(({ v }) => [v.id, this.prior.get(v.i) ?? 0]);
  }
  loadSlots(slots: [string, number][], graph: World) {
    for (const [id, k] of slots) {
      const v = graph.byId.get(id);
      if (v) this.prior.set(v.i, k);
    }
  }
  clearLayout() {
    this.release();
    this.prior.clear();
    this.faces.clear();
    this.hits.length = this.drawn.length = 0;
  }
  draw(
    world: World,
    points: Spot[],
    pose: Pose,
    focus: Vertex | undefined,
    hot: Vertex | undefined,
    pivot?: Vertex,
    member?: Vertex,
    t?: Painter['text'],
  ) {
    if (this.text !== t) {
      this.text = t;
      this.faces.clear();
    }
    const c = this.ink,
      w = this.w,
      h = this.h;
    const skyX = 12 * Math.sin(pose[0]),
      skyY = -10 * Math.sin(pose[1]);
    c.globalAlpha = 1;
    c.drawImage(this.sky, -18 + skyX, -16 + skyY, w + 36, h + 32);
    this.stack.assign(points, w, h, focus, pose[2], pivot);
    if (member && points[member.i].shown)
      hot = points[this.stack.leader(points[member.i])].v;
    const singleHot =
      member ??
      (hot &&
      (this.held?.target.v === hot
        ? !this.held.target.docs
        : this.stack.size(hot) === 1)
        ? hot
        : undefined);
    const anchor = focus ?? singleHot;
    this.hits.length = 0;
    this.related.clear();
    if (anchor)
      for (const i of anchor.adjacent) {
        const pt = points[i];
        if (pt.shown) this.related.add(this.stack.leader(pt));
      }
    this.light.length = this.faint.length = this.depth.length = 0;
    const shown = this.drawn.length;
    const resolve = (v: Vertex) => this.stack.endpoint(points[v.i], points);
    for (const pt of this.drawn) {
      if (pt.depth < -0.26) this.depth.push(pt);
      else if (pt.depth > 0.24) this.light.push(pt);
      else this.faint.push(pt);
    }
    c.lineCap = 'round';
    const density = Math.max(1, Math.sqrt(this.drawn.length / 106));
    const labelsCap = Math.max(
      5,
      Math.min(78, Math.floor((w * h) / (15800 * density))),
    );
    const dense = shown > 110 || world.wires.length > 490;
    // Build one path per depth range. Drawing each strand separately would
    // overexpose intersections and grow work with every stroke on large graphs.
    const selected = this.selected;
    selected.length = 0;
    let strongest = -1;
    const { order, bridges } = world.backdrop;
    const grouped = dense && bridges > 0;
    const buckets = dense ? (grouped ? 2 : 1) : 3;
    // Draw every relationship on demand, but avoid a solid web in the
    // overview. Keep incidence highlights independent of the distant budget.
    const fraction = Math.min(
      1,
      Math.max(1450, shown * 1.6) / Math.max(1, world.wires.length),
    );
    const sampleEnd = Math.ceil(fraction * strokeBins) / strokeBins;
    const incident = anchor?.incident;
    for (let pass = 0; pass < buckets; pass++) {
      c.beginPath();
      // Highlight incident edges once. All remaining passes visit only the
      // visible level of detail, including the mandatory regional bridges.
      const head = pass === 0 && incident ? -incident.length : 0;
      for (let slot = head; slot < order.length; slot++) {
        const highlight = slot < 0;
        const i = highlight
          ? incident![-1 - slot]
          : slot < bridges
            ? visibleBridge(world, points, order[slot])
            : order[slot];
        const line = world.wires[i];
        if (!highlight) {
          if (slot >= bridges && line.sample >= fraction) {
            if (line.sample >= sampleEnd) break;
            continue;
          }
          if (line.a === anchor || line.b === anchor) continue;
          if (grouped && (line.a.branch === line.b.branch ? 1 : 0) !== pass)
            continue;
        }
        const a = resolve(line.a),
          b = resolve(line.b);
        if (
          !a.on ||
          !b.on ||
          (a.x < 0 && b.x < 0) ||
          (a.y < 0 && b.y < 0) ||
          (a.x > w && b.x > w) ||
          (a.y > h && b.y > h)
        )
          continue;
        if (highlight) {
          if (
            focus &&
            singleHot &&
            focus !== singleHot &&
            (line.a === singleHot || line.b === singleHot)
          )
            strongest = i;
          else selected.push(i);
          continue;
        }
        if (a === b || (dense && !a.shown && !b.shown)) continue;
        if (
          !dense &&
          Math.round(clamp((a.depth + b.depth) * 1.52 + 1, 0, 2)) !== pass
        )
          continue;
        c.moveTo(a.x, a.y);
        if (dense) c.lineTo(b.x, b.y);
        else {
          const bend = Math.min(
            0.084,
            28 / (Math.hypot(a.x - b.x, a.y - b.y) + 1),
          );
          c.quadraticCurveTo(
            (a.x + b.x) * 0.5 - (b.y - a.y) * bend,
            (a.y + b.y) * 0.5 + (b.x - a.x) * bend,
            b.x,
            b.y,
          );
        }
      }
      c.strokeStyle = pass === 1 && dense ? '#a2dece' : '#8bc6c2';
      c.lineWidth = dense
        ? pass === 1
          ? 0.85
          : 0.62
        : [0.74, 0.96, 1.1][pass];
      c.globalAlpha =
        (dense
          ? pass === 1
            ? 0.31
            : Math.max(
                this.stack.groupCount ? 0.16 : 0.056,
                Math.min(0.16, 2.95 / Math.sqrt(world.wires.length)),
              )
          : [0.25, 0.39, 0.52][pass]) * (anchor ? 0.28 : 1);
      c.stroke();
    }
    // Accent the incident edges with an illuminated, tapered path and a cut
    // arrowhead. The line itself curves so it remains visible between labels.
    c.globalAlpha = 1;
    const surge = selected.length > 48;
    if (surge) c.beginPath();
    if (strongest >= 0) selected.push(strongest);
    for (const index of selected) {
      const edge = world.wires[index],
        a = resolve(edge.a),
        b = resolve(edge.b);
      const dx = b.x - a.x,
        dy = b.y - a.y,
        len = Math.hypot(dx, dy);
      if (len < 1 && index !== strongest) continue;
      if (surge && index !== strongest) {
        c.moveTo(a.x, a.y);
        c.lineTo(b.x, b.y);
        continue;
      }
      if (index === strongest && surge) {
        c.lineWidth = 0.96;
        c.strokeStyle = '#9fe6cd3f';
        c.stroke();
      }
      c.globalAlpha = strongest >= 0 && index !== strongest ? 0.38 : 1;
      const bend = Math.min(0.09, 32 / len);
      const cx = (a.x + b.x) / 2 - dy * bend,
        cy = (a.y + b.y) / 2 + dx * bend;
      const tint = edge.both
        ? '#e8eee4'
        : edge.a === anchor
          ? '#80e7ce'
          : '#f4c48a';
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.quadraticCurveTo(cx, cy, b.x, b.y);
      c.strokeStyle = tint + '15';
      c.lineWidth = 4.4;
      c.stroke();
      this.drawStrand(tint, a.x, a.y, dx, dy, len, bend, index === strongest ? 2.2 : 1.45);
      if (len < 64) continue;
      c.fillStyle = tint;
      for (const t of edge.both ? [0.27, 0.73] : [0.66]) {
        const x = (1 - t) ** 2 * a.x + 2 * t * (1 - t) * cx + t * t * b.x;
        const y = (1 - t) ** 2 * a.y + 2 * t * (1 - t) * cy + t * t * b.y;
        const ux = (dx * (t < 0.5 ? -1 : 1)) / len,
          uy = (dy * (t < 0.5 ? -1 : 1)) / len;
        c.beginPath();
        c.moveTo(x + ux * 4.8, y + uy * 4.8);
        c.lineTo(x - ux * 4 + uy * 3, y - uy * 4 - ux * 3);
        c.lineTo(x - ux * 1.6, y - uy * 1.6);
        c.lineTo(x - ux * 4 - uy * 3, y - uy * 4 + ux * 3);
        c.closePath();
        c.fill();
      }
    }
    if (surge && strongest < 0) {
      c.lineWidth = 0.96;
      c.strokeStyle = '#9fe6cd3f';
      c.stroke();
    }
    const high = points.length > 500;
    for (const group of [this.depth, this.faint, this.light]) {
      for (const pt of group) {
        const { x, y, size: r, v } = pt;
        if (v === focus || v === hot) continue;
        const near = this.related.has(v.i);
        c.globalAlpha = near
          ? 1
          : clamp(0.69 + pt.depth * 0.79, 0.38, 1) * (anchor ? 0.37 : 1);
        if (this.stack.size(v) > 1) {
          this.badge(pt, false);
        } else if (v.unread) {
          disk(c, x, y, Math.max(1.6, r * 0.77));
          c.fillStyle = '#102429';
          c.fill();
          c.lineWidth = r > 4 ? 1.5 : 1;
          c.strokeStyle = '#d9b791';
          c.stroke();
        } else if (high && r < 5.6 && !near) {
          disk(c, x, y, r * 0.67);
          c.fillStyle = hues[v.tint];
          c.fill();
        } else {
          const radius = r * (dense && !near ? 3.8 : 4.1);
          c.drawImage(
            (radius * this.dpr <= 25 ? this.tiny : this.marks)[v.tint],
            x - radius,
            y - radius,
            radius * 2,
            radius * 2,
          );
        }
      }
    }
    c.globalAlpha = 1;
    for (const v of [focus, hot === focus ? undefined : hot]) {
      const pt = v && points[v.i];
      if (!pt?.shown) continue;
      const { x, y } = pt,
        r = dense ? 6 : Math.max(11, pt.size);
      const tint = pt.v.unread ? '#ffd4a0' : '#a2f2e1';
      c.drawImage(this.focusGlow[pt.v.unread ? 1 : 0], x - r * 6, y - r * 6, r * 12, r * 12);
      disk(c, x, y, r + 6);
      c.fillStyle = '#0e2224cf';
      c.fill();
      c.strokeStyle = tint + 'cd';
      c.lineWidth = 1.3;
      c.stroke();
      disk(c, x, y, r + 11);
      c.strokeStyle = tint + '4a';
      c.lineWidth = 0.9;
      c.stroke();
      if (this.stack.size(pt.v) > 1) {
        this.badge(pt, true);
        continue;
      }
      if (pt.v.unread) {
        disk(c, x, y, r * 0.8);
        c.strokeStyle = '#f4c28d';
        c.lineWidth = 1.8;
        c.stroke();
        continue;
      }
      c.drawImage(this.marks[6], x - r * 4.2, y - r * 4.2, r * 8.4, r * 8.4);
    }
    if (this.margins) {
      c.fillStyle = this.margins;
      c.fillRect(0, 0, w, h);
    }
    const priority = (a: Spot) =>
      ordinal(a.v, focus, hot) +
      Math.min(a.v.adjacent.size, 20) * 0.49 +
      a.depth * 4;
    const candidates = this.candidates;
    candidates.length = 0;
    const skip = Math.max(1, Math.floor(this.drawn.length / (labelsCap * 14)));
    for (let i = 0; i < this.drawn.length; i++) {
      const pt = this.drawn[i];
      if (
        pt.v === focus ||
        pt.v === hot ||
        i % skip === 0 ||
        pt.v.adjacent.size >= 12 ||
        this.related.has(pt.v.i)
      )
        candidates.push(pt);
    }
    candidates.sort((a, b) => priority(b) - priority(a));
    // Search more candidate positions on crowded maps, but spread the
    // captions among neighborhoods rather than labeling only the front one.
    const crowded = this.drawn.length > 180 || this.stack.groupCount > 8;
    const cap = crowded
      ? Math.min(labelsCap, Math.max(4, Math.floor((w * h) / 56500)))
      : labelsCap;
    const named = new Set<number>();
    const retained = this.held?.box;
    if (retained) {
      this.caption(retained, true, 1);
      named.add(retained.v.branch);
    }
    let attempts = 0;
    for (const pt of candidates) {
      if (retained?.v === pt.v) continue;
      if (this.hits.length >= cap || attempts >= Math.max(60, cap * 23)) break;
      if (
        crowded &&
        grouped &&
        named.has(pt.v.branch) &&
        pt.v !== focus &&
        pt.v !== hot
      )
        continue;
      attempts++;
      const before = this.hits.length;
      this.label(pt, focus, hot, points);
      if (this.hits.length > before) named.add(pt.v.branch);
    }
    this.canvas.dataset.visible = String(this.drawn.length);
    this.canvas.dataset.groups = String(this.stack.groupCount);
    this.canvas.dataset.stacks = String(
      this.drawn.reduce((n, p) => n + Number(this.stack.size(p.v) > 1), 0),
    );
    this.canvas.dataset.labels = String(this.hits.length);
  }
  private badge(pt: Spot, active: boolean) {
    const count = this.stack.size(pt.v);
    if (this.stack.grouped(pt.v)) {
      const c = this.ink;
      const r = active ? 16 : 14;
      const tint = hues[pt.v.tint];
      c.globalAlpha = Math.max(c.globalAlpha, active ? 1 : 0.72);
      c.drawImage(this.marks[pt.v.tint], pt.x - 48, pt.y - 48, 96, 96);
      disk(c, pt.x, pt.y, r);
      c.fillStyle = '#123036';
      c.fill();
      c.strokeStyle = tint;
      c.lineWidth = active ? 1.8 : 1.1;
      c.stroke();
      c.fillStyle = '#e6fffa';
      c.font = '600 11px "Segoe UI",sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(String(count), pt.x, pt.y + 0.3, r * 1.65);
      return;
    }
    const tint = this.stack.mixed(pt.v) ? 6 : pt.v.tint;
    const key =
      active || this.drawn.length < 180 || this.stack.mixed(pt.v)
        ? Math.min(count, 100)
        : -1 - tint;
    let sprite = this.stackSprites.get(key);
    if (!sprite) {
      sprite = bitmap(48, 48);
      const c = sprite.getContext('2d')!;
      disk(c, 24, 24, 22);
      c.fillStyle = key < 0 ? '#0d2c32' : '#19494d';
      c.fill();
      c.strokeStyle = key < 0 ? hues[tint] + 'ad' : '#a0e4d9';
      c.lineWidth = 2;
      c.stroke();
      c.font = key > 99 ? 'bold 19px "Segoe UI"' : '600 29px "Segoe UI"';
      c.fillStyle = '#e5fffe';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      if (key > 0) c.fillText(key > 99 ? '99+' : String(key), 24, 24, 41);
      else c.drawImage(this.tiny[tint], -24, -24, 96, 96);
      this.stackSprites.set(key, sprite);
    }
    const r = active
      ? 11
      : key > 0
        ? Math.min(10, this.stack.spacing / 2)
        : Math.min(
            10,
            this.stack.spacing * 0.51,
            (2.1 + Math.sqrt(count) * 1.52) *
              clamp(1 + pt.depth * 0.48, 0.72, 1.45),
          );
    this.ink.drawImage(sprite, pt.x - r, pt.y - r, 2 * r, 2 * r);
  }
  private label(
    point: Spot,
    focus: Vertex | undefined,
    hot: Vertex | undefined,
    points: Spot[],
  ) {
    const { x, y, size: r, v } = point,
      c = this.ink,
      w = this.w,
      h = this.h;
    const active = v === hot || v === focus;
    const font = active ? 15 : 14;
    c.font =
      (active ? '600 ' : '500 ') +
      font +
      'px "Segoe UI","Microsoft YaHei UI",sans-serif';
    const limit =
      w < 650 ? 142 : active ? 282 : this.drawn.length > 180 ? 124 : 198;
    const mixed = this.stack.mixed(v) && v !== focus;
    const key =
      (mixed ? 'mixed-' : '') +
      font +
      '-' +
      v.i +
      '-' +
      limit +
      '-' +
      (this.stack.grouped(v)
        ? 'group'
        : this.stack.size(v) > 1 && v !== focus
          ? this.stack.size(v)
          : 0);
    if (this.faces.size > 1200) this.faces.clear();
    let data = this.faces.get(key);
    if (!data) {
      let text = this.stack.grouped(v)
        ? v.label
        : this.stack.size(v) > 1 && v !== focus
          ? active || mixed
            ? (this.text?.('展开 {count} 份文档', {
                count: this.stack.size(v),
              }) ?? '展开 ' + this.stack.size(v) + ' 份文档')
            : v.label + ' +' + (this.stack.size(v) - 1)
          : v.label;
      if (c.measureText(text).width > limit) {
        const chars = Array.from(text.slice(0, 128));
        let lo = 0,
          hi = chars.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >>> 1;
          if (c.measureText(chars.slice(0, mid).join('') + '…').width > limit)
            hi = mid - 1;
          else lo = mid;
        }
        text = chars.slice(0, lo).join('') + '…';
      }
      data = { text, width: Math.ceil(c.measureText(text).width) };
      this.faces.set(key, data);
    }
    const bw = data.width + (active ? 24 : 12),
      bh = active ? 30 : 23;
    const space = active
      ? Math.max(11, r) + 17
      : this.stack.grouped(v)
        ? 18
        : r + 5;
    const narrow = w <= 660 || h <= 546;
    const low = Math.min(h * 0.2, narrow ? 58 : 79),
      high = h - Math.min(h * 0.2, narrow ? 58 : 79);
    const last = this.prior.get(v.i) ?? 0;
    const xs = [
        -bw / 2,
        space,
        -bw - space,
        -bw / 2,
        -bw / 2,
        space + 20,
        -bw - space - 20,
        -bw / 2,
        space,
        -space - bw,
        -space - bw,
        space,
      ],
      ys = [
        space,
        -bh / 2,
        -bh / 2,
        -bh - space,
        space + 20,
        -bh / 2,
        -bh / 2,
        -bh - space - 20,
        -bh - space,
        -bh - space,
        space,
        space,
      ];
    for (let j = -1; j < xs.length; j++) {
      if (j === last) continue;
      const k = j < 0 ? last : j;
      const left = Math.round(x + xs[k]),
        top = Math.round(y + ys[k]);
      if (left < 8 || top < low || left + bw > w - 8 || top + bh > high)
        continue;
      if (
        top + bh > h - (narrow ? 110 : 132) &&
        left + bw > w * 0.5 - 189 &&
        left < w * 0.5 + 189
      )
        continue;
      if (this.hits.some((b) => collides(left, top, bw, bh, b))) continue;
      if (!active && this.stack.overlaps(points, point, left, top, bw, bh))
        continue;
      const other = active && (v === focus ? hot : focus);
      if (other && points[other.i].shown) {
        const p = points[other.i];
        const r = Math.max(17, p.size + 6);
        if (
          p.x > left - r &&
          p.x < left + bw + r &&
          p.y > top - r &&
          p.y < top + bh + r
        )
          continue;
      }
      if (k >= 4) {
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(clamp(x, left, left + bw), clamp(y, top, top + bh));
        c.strokeStyle = '#b4e6d98f';
        c.lineWidth = 0.8;
        c.stroke();
      }
      this.prior.set(v.i, k);
      const box = {
        x: left,
        y: top,
        w: bw,
        h: bh,
        v,
        text: data.text,
        font: c.font,
      };
      const near = this.related.has(v.i);
      const alpha =
        active || near
          ? 1
          : hot || focus
            ? 0.65
            : clamp(0.96 + point.depth * 0.1, 0.86, 1);
      this.caption(box, active, alpha);
      break;
    }
  }
  private caption(box: Box, active: boolean, alpha: number) {
    const { x, y, w, h, v, font, text } = box;
    const c = this.ink;
    this.hits.push(box);
    c.globalAlpha = alpha;
    c.beginPath();
    c.roundRect(x, y, w, h, active ? 9 : 6);
    c.fillStyle = active ? '#123433fa' : '#081e21ef';
    c.fill();
    if (active) {
      c.strokeStyle = '#adebdaa4';
      c.lineWidth = 1;
      c.stroke();
    }
    c.fillStyle = active || this.stack.mixed(v) ? '#f1fff8' : labels[v.tint];
    c.font = font;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x + w * 0.5, y + h * 0.5 + 0.5);
    c.globalAlpha = 1;
  }
}
