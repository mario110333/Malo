import type { Vertex, World } from './scene-model';

type LayoutPoint = Pick<
  Vertex,
  'i' | 'adjacent' | 'x' | 'y' | 'z' | 'tint' | 'branch' | 'radius' | 'hub'
>;

// All ties resolve by canonical file id (the vertex order), never by entry,
// scan order or link direction. Iterative traversal also works for long chains.
function partitions(points: LayoutPoint[]) {
  const n = points.length;
  const seen = new Uint8Array(n);
  const label = new Int32Array(n);
  const degree = Int32Array.from(points, (p) => p.adjacent.size);
  const totals = new Int32Array(n);
  const count = new Int32Array(n);
  const touched = new Int32Array(n);
  const parts: number[][] = [];
  const rank = (i: number, j: number) => degree[j] - degree[i] || i - j;
  const neighbors = points.map((v) => Array.from(v.adjacent).sort(rank));

  const train: number[][] = [];
  const trainDegree = new Int32Array(n);
  const trainRank = (a: number, b: number) =>
    trainDegree[b] - trainDegree[a] || a - b;
  const test: number[] = [];

  function optimize(
    ids: number[],
    neighbors: number[][],
    degree: Int32Array,
    volume: number,
  ) {
    for (const i of ids) {
      label[i] = i;
      totals[i] = degree[i];
    }
    // Bounded local modularity optimization. Each pass visits each neighbor
    // twice; do not allocate maps per vertex. Ignore weak partitions.
    for (let pass = 0; pass < 10; pass++) {
      let moved = 0;
      for (let i = ids.length - 1; i >= 0; i--) {
        const u = ids[i],
          start = label[u];
        totals[start] -= degree[u];
        let used = 0;
        for (const v of neighbors[u]) {
          const k = label[v];
          if (!count[k]++) touched[used++] = k;
        }
        let best = start,
          score = count[start] * volume - degree[u] * totals[start];
        for (let j = 0; j < used; j++) {
          const k = touched[j],
            gain = count[k] * volume - degree[u] * totals[k];
          if (gain > score) {
            best = k;
            score = gain;
          }
          count[k] = 0;
        }
        if (best !== start) {
          moved++;
          label[u] = best;
        }
        totals[best] += degree[u];
      }
      if (!moved) break;
    }
    // A single local pass often leaves almost every document in a pair.
    // Merge adjacent fragments only while their observed link weight
    // beats the degree-based expectation. Never merge disconnected sets.
    if (ids.length > 32) {
      const groups = new Map<number, number[]>();
      for (const i of ids) {
        const k = label[i];
        const part = groups.get(k);
        if (part) part.push(i);
        else groups.set(k, [i]);
      }
      const floor = Math.max(6, Math.min(40, Math.sqrt(ids.length) * 0.92));
      for (let pass = 0; pass < 6; pass++) {
        let merges = 0;
        const keys = [...groups.keys()].sort(
          (a, b) => totals[a] - totals[b] || a - b,
        );
        for (const k of keys) {
          const own = groups.get(k);
          if (!own || own.length >= floor) continue;
          let used = 0;
          for (const i of own)
            for (const j of neighbors[i]) {
              const dest = label[j];
              if (dest !== k && !count[dest]++) touched[used++] = dest;
            }
          let best = -1,
            gain = 0;
          for (let l = 0; l < used; l++) {
            const dest = touched[l];
            const weight = count[dest];
            count[dest] = 0;
            if (weight < 2 && own.length > 3) continue;
            const delta = weight * volume - totals[k] * totals[dest];
            if (delta > gain) {
              gain = delta;
              best = dest;
            }
          }
          if (best < 0) continue;
          const target = groups.get(best)!;
          for (const i of own) {
            target.push(i);
            label[i] = best;
          }
          totals[best] += totals[k];
          totals[k] = 0;
          groups.delete(k);
          merges++;
        }
        if (!merges) break;
      }
    }
    let score = 0;
    for (const u of ids) {
      for (const v of neighbors[u]) if (label[u] === label[v]) score++;
      score -= (degree[u] * totals[label[u]]) / volume;
    }
    return score / volume;
  }

  // A modularity score can be high even for random wiring. Hide a stable
  // fifth of unordered pairs within this connected component. Compare how
  // many are predicted by the remaining edges with random pairing of the
  // same endpoints. A weak split leaves a cloud, never invented subjects.
  function predictsLinks(ids: number[], volume: number) {
    test.length = 0;
    for (const i of ids) {
      const list: number[] = [];
      train[i] = list;
      for (const j of neighbors[i]) {
        const pair =
          Math.imul(Math.min(i, j) + 1, 0x9e3779b1) ^
          Math.imul(Math.max(i, j) + 1, 0x85ebca77);
        const hash = Math.imul(pair ^ (pair >>> 16), 0xc2b2ae3d) >>> 0;
        if (hash % 5 !== 0) list.push(j);
        else if (i < j) test.push(i, j);
      }
      trainDegree[i] = list.length;
    }
    const m = test.length / 2;
    if (m < 3 || test.length === volume) return false;
    for (const i of ids) train[i].sort(trainRank);
    optimize(
      ids.slice().sort(trainRank),
      train,
      trainDegree,
      volume - test.length,
    );
    let hits = 0;
    for (let i = 0; i < test.length; i += 2) {
      const a = label[test[i]],
        b = label[test[i + 1]];
      if (a === b) hits++;
      count[a]++;
      count[b]++;
    }
    let randomPairs = 0;
    for (const i of ids) {
      randomPairs += count[i] * (count[i] - 1);
      count[i] = 0;
    }
    const expected = randomPairs / (test.length * (test.length - 1));
    // A conservative display heuristic, not a statistical significance test.
    const margin = 0.025 + 2 * Math.sqrt((expected * (1 - expected)) / m);
    return hits >= 3 && hits / m - expected > margin;
  }

  for (let seed = 0; seed < n; seed++) {
    if (seen[seed]) continue;
    const ids = [seed];
    seen[seed] = 1;
    let volume = 0,
      hub = seed,
      leaf = -1;
    for (let i = 0; i < ids.length; i++) {
      const u = ids[i];
      volume += degree[u];
      if (rank(u, hub) < 0) hub = u;
      if (degree[u] === 1 && leaf < 0) leaf = u;
      for (const j of neighbors[u])
        if (!seen[j]) {
          seen[j] = 1;
          ids.push(j);
        }
    }
    if (degree[hub] <= 2) {
      // Follow a chain/ring as a continuous ribbon. Partitioning pairs here
      // would invent hundreds of meaningless communities.
      const path = [leaf >= 0 ? leaf : seed];
      while (path.length < ids.length) {
        const end = path.length - 1;
        const next = neighbors[path[end]];
        path.push(next[0] === path[end - 1] ? next[1] : next[0]);
      }
      parts.push(path);
      continue;
    }
    ids.sort(rank);
    if (
      ids.length < 10 ||
      (degree[hub] === ids.length - 1 && volume === 2 * (ids.length - 1)) ||
      volume === ids.length * (ids.length - 1)
    ) {
      parts.push(ids);
      continue;
    }
    if (
      !predictsLinks(ids, volume) ||
      optimize(ids, neighbors, degree, volume) < 0.08
    ) {
      parts.push(ids);
      continue;
    }
    // Split disconnected pieces left behind by a local move.
    for (const u of ids) {
      if (seen[u] === 2) continue;
      const group = [u];
      seen[u] = 2;
      for (let i = 0; i < group.length; i++) {
        for (const j of neighbors[group[i]])
          if (seen[j] !== 2 && label[u] === label[j]) {
            seen[j] = 2;
            group.push(j);
          }
      }
      parts.push(group);
    }
  }
  return parts.sort((a, b) => b.length - a.length || a[0] - b[0]);
}

const golden = Math.PI * (3 - Math.sqrt(5));
type Region = { x: number; y: number; r: number; docs: number[] };
// Bounded circle packing replaces rows of equal boxes. Put large communities
// near the middle and prefer nearby regions that share actual references.
function pack(groups: number[][], points: LayoutPoint[]) {
  const placed: Region[] = [];
  const owner = new Int32Array(points.length).fill(-1);
  for (const docs of groups) {
    const i = placed.length;
    const r = Math.sqrt(docs.length);
    const affinity = new Int32Array(i);
    let sum = 0;
    for (const v of docs)
      for (const j of points[v].adjacent) {
        const dest = owner[j];
        if (dest >= 0) {
          affinity[dest]++;
          sum++;
        }
      }
    const region = { x: 0, y: 0, r, docs };
    let best = Infinity,
      right = 0;
    for (let u = 0; u < i; u++) {
      const base = placed[u],
        d = base.r + r;
      right = Math.max(right, base.x + d);
      for (let t = 0; t < 14; t++) {
        const a = (i * 0.9 + u * 2.3) * golden + (t * Math.PI) / 7;
        const x = base.x + d * Math.cos(a),
          y = base.y + d * Math.sin(a);
        let score = x * x * 0.36 + y * y;
        if (score >= best) continue;
        for (let j = 0; j < i; j++) {
          const b = placed[j],
            ds = (x - b.x) ** 2 + (y - b.y) ** 2;
          if (ds < (r + b.r) ** 2 - 1e-6) {
            score = Infinity;
            break;
          }
          if (affinity[j]) score += (0.4 * ds * affinity[j]) / sum;
        }
        if (score < best) {
          region.x = x;
          region.y = y;
          best = score;
        }
      }
    }
    if (!Number.isFinite(best)) region.x = right;
    placed.push(region);
    for (const v of docs) owner[v] = i;
  }
  return placed;
}
export function arrange(points: LayoutPoint[]) {
  if (!points.length) return;
  const parts = partitions(points);
  const multi = parts.length > 1;
  // A cloud of isolated files is not a community. Preserve separate labels
  // and edges, but distribute the small tail in a common area with bounded work.
  const cutoff = Math.min(
    72,
    parts.findIndex((g) => g.length === 1) < 0
      ? parts.length
      : parts.findIndex((g) => g.length === 1),
  );
  const regions = parts.slice(0, cutoff);
  if (cutoff < parts.length) regions.push(parts.slice(cutoff).flat());
  for (let i = 0; i < parts.length; i++)
    for (const id of parts[i]) {
      points[id].branch = i;
      points[id].tint = multi ? i % 5 : 0;
    }
  regions.sort((a, b) => b.length - a.length);
  const circles = pack(regions, points);
  const left = Math.min(...circles.map((p) => p.x - p.r)),
    right = Math.max(...circles.map((p) => p.x + p.r));
  const top = Math.min(...circles.map((p) => p.y - p.r)),
    bottom = Math.max(...circles.map((p) => p.y + p.r));
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i],
      ids = c.docs,
      total = ids.length;
    const route =
      total > 2 &&
      ids.every(
        (k) =>
          points[k].adjacent.size <= 2 &&
          points[k].branch === points[ids[0]].branch,
      );
    const foldable =
      circles.length >= 3 &&
      total >= 12 &&
      ids.every((k) => points[k].branch === points[ids[0]].branch);
    const start = golden * (i + 0.16);
    const depth = circles.length > 1 ? 0.49 * Math.sin(i * golden) : 0;
    const scatter =
      circles.length > 1
        ? Math.min(0.51, Math.sqrt(total / points.length) * 1.1)
        : 0.79;
    for (let j = 0; j < total; j++) {
      const v = points[ids[j]];
      if (foldable) {
        v.hub = ids[0];
        v.radius = (2 * c.r) / Math.sqrt((right - left) * (bottom - top));
      }
      const u = total === 1 ? 0 : j / (total - 1);
      const radius = Math.sqrt(u);
      const theta = start + (route ? Math.sqrt(j) * 3.54 : j * golden);
      const offset = multi && j > 0 ? 0.2 / Math.sqrt(total) : 0;
      const offX = radius * Math.cos(theta) + offset * Math.sin(v.i * 23.63);
      const offY = radius * Math.sin(theta) + offset * Math.cos(v.i * 3.58);
      const dz = route ? Math.sin(theta * 0.75) : Math.sin(j * 1.327 + start);
      const z = depth + (j === 0 ? 0 : scatter * dz) * Math.sqrt(1 - u * 0.91);
      const k = 1 - z / 6,
        gap = circles.length > 1 ? 0.88 : 0.96;
      v.x = ((2 * (c.x + c.r * gap * offX - left)) / (right - left) - 1) * k;
      v.y = ((2 * (c.y + c.r * gap * offY - top)) / (bottom - top) - 1) * k;
      v.z = z;
    }
  }
}

const stride = 7;
// Only canonical numeric ids cross the layout worker boundary. Keep labels,
// paths, evidence and the directed graph in the owning UI.
export function packedLayout(count: number, pairs: Uint32Array) {
  const points: LayoutPoint[] = Array.from({ length: count }, (_, i) => ({
    i,
    adjacent: new Set<number>(),
    x: 0,
    y: 0,
    z: 0,
    branch: -1,
    tint: 0,
    hub: -1,
    radius: 0,
  }));
  for (let j = 0; j < pairs.length; j += 2) {
    const a = pairs[j],
      b = pairs[j + 1];
    points[a].adjacent.add(b);
    points[b].adjacent.add(a);
  }
  arrange(points);
  const output = new Float64Array(count * stride);
  for (const p of points) {
    const j = p.i * stride;
    output[j] = p.x;
    output[j + 1] = p.y;
    output[j + 2] = p.z;
    output[j + 3] = p.branch;
    output[j + 4] = p.tint;
    output[j + 5] = p.hub;
    output[j + 6] = p.radius;
  }
  return output;
}

export function applyLayout(points: LayoutPoint[], values: Float64Array) {
  if (
    !(values instanceof Float64Array) ||
    values.length !== points.length * stride ||
    !values.every(Number.isFinite)
  )
    return false;
  for (const p of points) {
    const j = p.i * stride;
    p.x = values[j];
    p.y = values[j + 1];
    p.z = values[j + 2];
    p.branch = values[j + 3];
    p.tint = values[j + 4];
    p.hub = values[j + 5];
    p.radius = values[j + 6];
  }
  return true;
}

// Preserve established positions for small local edits. Try a short spiral
// around a surviving neighbor for each new document, quantizing only the
// occupancy test. Larger topology changes rebuild the layout in one pass.
export function retain(points: Vertex[], previous: World) {
  const n = points.length;
  const fresh: Vertex[] = [];
  let changed = 0,
    common = 0;
  const limit = Math.max(3, Math.floor(n * 0.12));
  for (const v of points) {
    const old = previous.byId.get(v.id);
    if (!old) {
      if (fresh.push(v) > limit) return false;
      continue;
    }
    common++;
    for (const j of v.adjacent) {
      const prior = previous.byId.get(points[j].id);
      if (prior && !old.adjacent.has(prior.i)) changed++;
    }
    if (old.adjacent.size > v.adjacent.size)
      changed += old.adjacent.size - v.adjacent.size;
    if (changed > limit * 2 && !previous.partial) return false;
    v.x = old.x;
    v.y = old.y;
    v.z = old.z;
    v.tint = old.tint;
    v.branch = old.branch;
    v.radius = old.radius;
  }
  if (common < Math.max(n, previous.points.length) * 0.8) return false;
  // Hub indices belong to one snapshot; remap through stable document ids.
  const hubs = new Map<string, number>();
  for (const v of points) hubs.set(v.id, v.i);
  for (const v of points) {
    if (!v.radius) continue;
    const owner = previous.byId.get(v.id)!;
    v.hub = hubs.get(previous.points[owner.hub]?.id) ?? -1;
    if (v.hub < 0) v.radius = 0;
  }
  if (!fresh.length) return true;
  const pitch = 1.28 / Math.sqrt(n);
  const cell = (x: number, y: number) =>
    Math.round(x / pitch) * 4096 + Math.round(y / pitch);
  const used = new Set(points.map((v) => cell(v.x, v.y)));
  for (const v of fresh) {
    const base = Array.from(v.adjacent)
      .map((i) => previous.byId.get(points[i].id))
      .find((p) => p);
    v.branch = base?.branch ?? -1;
    v.tint = base?.tint ?? 0;
    v.z = (base?.z ?? 0) * 0.9 + Math.sin(v.i) * 0.11;
    for (let j = 0; j < 64; j++) {
      const r = base
        ? pitch * Math.sqrt(1 + j) * 0.79
        : 0.96 * Math.sqrt((j + 1) / 64);
      const t = (v.i + j) * golden;
      v.x = (base?.x ?? 0) + Math.cos(t) * r;
      v.y = (base?.y ?? 0) + Math.sin(t) * r;
      const k = cell(v.x, v.y);
      if (Math.max(Math.abs(v.x), Math.abs(v.y)) <= 1 && !used.has(k)) {
        used.add(k);
        break;
      }
      if (j === 63) return false;
    }
  }
  return true;
}
