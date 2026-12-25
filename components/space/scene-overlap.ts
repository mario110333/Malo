import type { Spot, Vertex } from './scene-model';

// Keep compact graph neighborhoods distinct from incidental screen overlaps.
// Neither changes the topology. Every visible file has one reachable owner.
export class Overlap {
  readonly visible: Spot[] = [];
  private grid = new Int32Array();
  private owner = new Int32Array();
  private next = new Int32Array();
  private count = new Int32Array();
  private groups = new Uint8Array();
  private collisions = new Uint8Array();
  groupCount = 0;

  spacing = 12;
  private step = 1;
  private cols = 0;
  assign(
    points: Spot[],
    w: number,
    h: number,
    focus?: Vertex,
    zoom = 1,
    pivot?: Vertex,
  ) {
    if (this.owner.length < points.length) {
      this.owner = new Int32Array(points.length);
      this.next = new Int32Array(points.length);
      this.count = new Int32Array(points.length);
      this.groups = new Uint8Array(points.length);
      this.collisions = new Uint8Array(points.length);
    }
    const pressure = Math.sqrt(points.length / 1800) / zoom;
    this.groups.fill(0);
    this.collisions.fill(0);
    this.groupCount = 0;
    const scale = zoom * Math.sqrt(w * h) * 0.37;
    for (const pt of points) {
      const v = pt.v;
      if (
        v.hub !== v.i ||
        !pt.shown ||
        v.radius * scale > 43 ||
        v.hub === focus?.hub ||
        (pivot !== v && v.hub === pivot?.hub)
      )
        continue;
      this.groups[v.i] = 1;
      this.groupCount++;
    }
    const min =
      this.groupCount > 0 && points.length > 3000
        ? 32
        : 12 +
          Math.max(0, 1 - points.length / 200) * 8 +
          Math.min(12, Math.max(0, pressure - 1) * 12);
    this.spacing = min;
    // Cell diagonal < min guarantees one leader per occupied cell.
    const step = min * 0.7;
    const cols = Math.ceil(w / step) + 5,
      rows = Math.ceil(h / step) + 5;
    this.step = step;
    this.cols = cols;
    const required = cols * rows;
    if (this.grid.length < required) this.grid = new Int32Array(required);
    else this.grid.fill(0, 0, required);
    this.visible.length = 0;
    const { grid, owner, next, count } = this;
    const place = (pt: Spot) => {
      const cell =
        (Math.floor(pt.y / step) + 2) * cols + Math.floor(pt.x / step) + 2;
      const i = pt.v.i;
      let best = min * min;
      let lead = -1;
      for (let row = cell - 2 * cols; row <= cell + 2 * cols; row += cols)
        for (let k = row - 2; k <= row + 2; k++) {
          const id = grid[k] - 1;
          if (id < 0) continue;
          const p = points[id],
            dx = pt.x - p.x,
            dy = pt.y - p.y;
          const d = dx * dx + dy * dy;
          if (d < best) {
            lead = id;
            best = d;
          }
        }
      if (lead < 0) {
        owner[i] = i;
        grid[cell] = i + 1;
        count[i] = 1;
        next[i] = -1;
        this.visible.push(pt);
      } else {
        owner[i] = lead;
        if (points[lead].v.branch !== pt.v.branch) this.collisions[lead] = 1;
        count[lead]++;
        next[i] = next[lead];
        next[lead] = i;
      }
    };
    if (focus && points[focus.i]?.shown) place(points[focus.i]);
    if (pivot && pivot !== focus && points[pivot.i]?.shown)
      place(points[pivot.i]);
    if (this.groupCount) {
      for (const pt of points)
        if (this.groups[pt.v.i] && pt.v !== pivot) place(pt);
    }
    for (const pt of points) {
      if (!pt.shown || pt.v === focus || pt.v === pivot) continue;
      const { hub, i } = pt.v;
      if (hub < 0 || !this.groups[hub]) place(pt);
      else if (i !== hub) {
        const lead = owner[hub];
        owner[i] = lead;
        count[lead]++;
        next[i] = next[lead];
        next[lead] = i;
      }
    }
  }
  overlaps(
    points: Spot[],
    self: Spot,
    x: number,
    y: number,
    w: number,
    h: number,
  ) {
    const { step, cols, grid } = this;
    const x0 = Math.floor((x - 22) / step) + 2,
      x1 = Math.floor((x + w + 22) / step) + 2;
    const y0 = Math.floor((y - 22) / step) + 2,
      y1 = Math.floor((y + h + 22) / step) + 2;
    for (let row = y0; row <= y1; row++)
      for (let col = x0; col <= x1; col++) {
        const i = grid[row * cols + col] - 1;
        if (!(i >= 0)) continue;
        const p = points[i];
        if (p === self) continue;
        const pad = this.grouped(p.v)
          ? 17
          : this.size(p.v) > 1
            ? 11
            : p.size + 2;
        if (
          p.x > x - pad &&
          p.x < x + w + pad &&
          p.y > y - pad &&
          p.y < y + h + pad
        )
          return true;
      }
    return false;
  }
  mixed(v: Vertex) {
    return !!this.collisions[this.owner[v.i]];
  }
  grouped(v: Vertex) {
    return !!this.groups[v.i] && !this.mixed(v) && this.size(v) > 1;
  }
  // The owner is a picking convenience. Only a folded region can stand for
  // a member at the end of a wire. In particular, an isolated overlapping
  // file must never acquire a connection to another document.
  endpoint(pt: Spot, points: Spot[]) {
    if (!pt.shown) return pt;
    const i = this.owner[pt.v.i];
    return i !== pt.v.i &&
      this.groups[i] &&
      !this.collisions[i] &&
      pt.v.hub === i
      ? points[i]
      : pt;
  }
  leader(pt: Spot) {
    return this.owner[pt.v.i];
  }
  size(v: Vertex) {
    return this.count[this.owner[v.i]];
  }
  members(v: Vertex, points: Spot[]) {
    const list: Vertex[] = [];
    for (let i = this.owner[v.i]; i >= 0; i = this.next[i])
      list.push(points[i].v);
    return list;
  }
}
