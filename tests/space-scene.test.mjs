import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

function source(name) {
  const module = readFileSync(
    new URL(`../components/space/${name}.ts`, import.meta.url),
    'utf8',
  );
  const code = stripTypeScriptTypes(module).replace(
    /from '\.\/(scene-[a-z]+)'/gu,
    (_all, file) => `from '${source(file)}'`,
  );
  return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
}
const {
  makeWorld,
  prepareWorld,
  prepareWorldSteps,
  detailWorld,
  visibleBridge,
  finishWorld,
  layoutPairs,
  createSpots,
  home,
  project,
  projectionCenterY,
  zoomAt,
  orbit,
  grabPlane,
  grabPivot,
  validPose,
} = await import(source('scene-model'));
const { Overlap } = await import(source('scene-overlap'));
const { packedLayout } = await import(source('scene-layout'));
const { previewPosition, betweenPreviewAndAnchor } = await import(
  source('preview-position')
);
const pages = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i), label: 'README.md' }));
const link = (from, to) => ({ from: String(from), to: String(to) });
const coords = (w) => w.points.map((v) => [v.id, v.x, v.y, v.z, v.tint]);
function fixture(kind, n) {
  const nodes = pages(n),
    edges = [];
  let r = 71;
  function random(mod) {
    r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
    return Math.floor((r * mod) / 2 ** 32);
  }
  for (let i = 0; i < n; i++) {
    if (kind === 'star' && i > 0) edges.push(link(0, i));
    if (kind === 'chain' && i > 0) edges.push(link(i - 1, i));
    if (kind === 'ring') edges.push(link(i, (i + 1) % n));
    if (kind === 'groups' || kind === 'dense') {
      for (let j = 0; j < (kind === 'dense' ? 25 : 5); j++) {
        const local = kind === 'groups' && j < 4;
        edges.push(
          link(i, local ? Math.floor(i / 40) * 40 + random(40) : random(n)),
        );
      }
    }
  }
  return { nodes, edges };
}
test('duplicate, reciprocal, missing and self links preserve only the actual topology', () => {
  const first = pages(5);
  const nodes = first.concat(first[1]);
  const g = makeWorld(nodes, [
    link(0, 1),
    link(0, 1),
    link(1, 0),
    link(1, 2),
    link(0, 0),
    link(0, 77),
  ]);
  assert.equal(g.points.length, 5);
  assert.deepEqual(
    g.wires.map((e) => [e.a.id, e.b.id, e.both]),
    [
      ['0', '1', true],
      ['1', '2', false],
    ],
  );
  const pts = createSpots(g),
    a = g.byId.get('0');
  project(pts, home(), 1280, 720, a, true);
  assert.deepEqual(
    pts.filter((p) => p.on).map((p) => p.v.id),
    ['0', '1'],
  );
  project(pts, home(), 1280, 720, undefined, true);
  assert.equal(pts.filter((p) => p.on).length, 5);
  assert.deepEqual(coords(makeWorld([], [])), []);
});
test('document, scan and edge order do not privilege the entry. Local edits keep the old coordinates', () => {
  for (const kind of ['chain', 'star', 'ring', 'groups', 'isolated', 'dense']) {
    const { nodes, edges } = fixture(kind, 160);
    const before = makeWorld(nodes, edges);
    const after = makeWorld([...nodes].reverse(), [...edges].reverse());
    assert.deepEqual(coords(before), coords(after), kind);
    if (kind === 'chain' || kind === 'ring' || kind === 'star')
      assert.equal(new Set(before.points.map((p) => p.branch)).size, 1);
    const extra = makeWorld(
      [...nodes, { id: 'extra', label: 'README.md' }],
      [...edges, link(2, 'extra')],
      before,
    );
    assert.deepEqual(
      coords(before),
      coords(extra).filter((row) => row[0] !== 'extra'),
      kind,
    );
  }
});

test('overview keeps a real representative per connected pair of regions, independent of the budget', () => {
  const { nodes, edges } = fixture('groups', 3200);
  const g = makeWorld(nodes, edges);
  const reverse = makeWorld([...nodes].reverse(), [...edges].reverse());
  const pair = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  function audit(world) {
    const { wires, points, backdrop } = world;
    const expected = new Set(
      wires
        .filter((l) => l.a.branch !== l.b.branch)
        .map((l) => pair(l.a.branch, l.b.branch)),
    );
    const { order, bridges } = backdrop;
    assert.ok(bridges > 0 && bridges <= wires.length);
    assert.equal(order.length, wires.length);
    assert.equal(new Set(order).size, wires.length);
    const actual = new Set(),
      ids = [];
    for (const i of order.slice(0, bridges)) {
      const { a, b } = wires[i];
      actual.add(pair(a.branch, b.branch));
      ids.push(pair(a.id, b.id));
      assert.ok(a.outgoing.has(b.i));
    }
    assert.deepEqual(actual, expected);
    const spots = createSpots(world);
    let checked = 0;
    for (const first of order.slice(0, bridges)) {
      const edge = wires[first];
      const key = pair(edge.a.branch, edge.b.branch);
      const alt = wires.find(
        (l) => l !== edge && pair(l.a.branch, l.b.branch) === key,
      );
      if (!alt) continue;
      spots[alt.a.i].shown = spots[alt.b.i].shown = true;
      const id = visibleBridge(world, spots, first);
      assert.equal(wires[id], alt);
      spots[alt.a.i].shown = spots[alt.b.i].shown = false;
      if (++checked === 30) break;
    }
    assert.equal(checked, 30);
    for (const v of points) {
      const direct = new Set(
        v.incident.map((i) => (wires[i].a === v ? wires[i].b.i : wires[i].a.i)),
      );
      assert.deepEqual(direct, v.adjacent);
      assert.equal(v.incident.length, v.adjacent.size);
    }
    return ids.sort();
  }
  assert.deepEqual(audit(g), audit(reverse));
});

test('layout worker needs only numeric pairs and reproduces the full world and edge plan', () => {
  for (const type of ['groups', 'star', 'chain', 'dense']) {
    const { nodes, edges } = fixture(type, 800);
    const source = makeWorld(nodes, edges);
    const draft = prepareWorld(nodes, edges, false);
    const pairs = layoutPairs(draft.wires);
    assert.ok(pairs instanceof Uint32Array);
    assert.equal(pairs.length, draft.wires.length * 2);
    const coords = packedLayout(draft.points.length, pairs);
    const applied = finishWorld(draft, undefined, coords);
    assert.deepEqual(applied, source);
    const fallback = finishWorld(
      prepareWorld(nodes, edges, false),
      undefined,
      new Float64Array([NaN]),
    );
    assert.deepEqual(fallback, source);
  }
});

test('random wiring does not invent groups, and dense connected sets retain real boundaries', () => {
  const nodes = pages(1680);
  let r = 79279;
  const edges = [];
  for (let i = 0; i < nodes.length; i++)
    for (let j = 0; j < 6; j++) {
      r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
      edges.push(link(i, Math.floor((r / 4294967296) * nodes.length)));
    }
  const cloud = makeWorld(nodes, edges);
  assert.equal(
    new Set(cloud.points.map((v) => v.branch)).size,
    1,
    'no evidence for communities',
  );
  assert.ok(cloud.points.every((v) => v.hub < 0));

  const dense = pages(288),
    concentrated = [];
  for (let i = 0; i < dense.length; i++) {
    for (let j = 1; j <= 46; j++)
      concentrated.push(link(i, Math.floor(i / 96) * 96 + ((i + j) % 96)));
    if (i % 96 === 0) concentrated.push(link(i, (i + 96) % 288));
  }
  const grouped = makeWorld(dense, concentrated);
  assert.equal(new Set(grouped.points.map((v) => v.branch)).size, 3);
  assert.equal(
    grouped.wires.filter((e) => e.a.branch !== e.b.branch).length,
    3,
  );
  for (let i = 0; i < 288; i++)
    assert.equal(
      grouped.byId.get(String(i)).branch,
      grouped.byId.get(String(Math.floor(i / 96) * 96)).branch,
    );
  assert.deepEqual(
    coords(grouped),
    coords(makeWorld(dense.toReversed(), concentrated.toReversed())),
  );
});
test('a screen collision cannot make an isolated file the endpoint of a link', () => {
  const graph = makeWorld(pages(4), [link(1, 2)]);
  const spots = createSpots(graph),
    stack = new Overlap();
  project(spots, home(), 580, 475, undefined, false);
  for (const [i, pt] of spots.entries())
    Object.assign(pt, { x: [100, 107, 360, 450][i], y: 200, shown: true });
  stack.assign(spots, 580, 475);
  const p = spots[1];
  assert.equal(stack.leader(p), 0);
  assert.equal(stack.size(spots[0].v), 2);
  const endpoint = stack.endpoint(p, spots);
  assert.equal(endpoint.v.id, '1');
  assert.equal(stack.mixed(spots[0].v), true);
  assert.equal(stack.grouped(spots[0].v), false);
});

test('folded regions that collide remain a pile with distinct link endpoints', () => {
  const graph = makeWorld(pages(6), [link(1, 4), link(0, 1), link(3, 4)]);
  const spots = createSpots(graph),
    stack = new Overlap();
  project(spots, home(), 580, 475, undefined, false);
  for (const [i, p] of spots.entries()) {
    Object.assign(p, { x: 100 + i * 2, y: 200, shown: true });
    Object.assign(p.v, {
      branch: i < 3 ? 0 : 3,
      hub: i < 3 ? 0 : 3,
      radius: 0.02,
    });
  }
  stack.assign(spots, 580, 475);
  assert.equal(stack.visible.length, 1);
  assert.equal(stack.members(spots[0].v, spots).length, 6);
  assert.equal(stack.grouped(spots[0].v), false);
  assert.equal(stack.mixed(spots[0].v), true);
  assert.notEqual(
    stack.endpoint(spots[1], spots),
    stack.endpoint(spots[4], spots),
  );
  spots[3].x = 280;
  stack.assign(spots, 580, 475);
  assert.equal(stack.grouped(spots[0].v), true);
  assert.equal(stack.mixed(spots[0].v), false);
  assert.equal(stack.endpoint(spots[1], spots), spots[0]);
  assert.equal(stack.endpoint(spots[4], spots), spots[3]);
});

test('all on-screen files remain reachable exactly once, even after rotation or zoom', () => {
  const groups = new Overlap();
  for (const [kind, n] of [
    ['star', 1400],
    ['chain', 1400],
    ['groups', 1400],
    ['dense', 1400],
    ['isolated', 1400],
    ['groups', 8192],
  ]) {
    const { nodes, edges } = fixture(kind, n);
    const world = makeWorld(nodes, edges);
    const points = createSpots(world);
    for (const [w, h, yaw, pitch, z] of [
      [1280, 720, 0, 0, 1],
      [480, 360, 1.55, 0.25, 1],
      [800, 620, -1, 0.33, 1],
      [1280, 720, 0.72, -0.24, 3],
    ]) {
      const pose = [yaw, pitch, z, 0, 0, 0, 0, 0];
      const focus = world.byId.get('0');
      project(points, pose, w, h, focus, false);
      groups.assign(points, w, h, focus, z);
      const seen = new Set();
      for (const pt of groups.visible) {
        const members = groups.members(pt.v, points);
        assert.equal(members.length, groups.size(pt.v));
        for (const v of members) {
          assert.equal(groups.leader(points[v.i]), pt.v.i);
          assert.equal(points[v.i].shown, true);
          assert.equal(seen.has(v.i), false);
          seen.add(v.i);
        }
      }
      if (points[focus.i].shown)
        assert.equal(groups.leader(points[focus.i]), focus.i);
      assert.equal(seen.size, points.filter((p) => p.shown).length);
      if (!yaw) {
        assert.equal(seen.size, n);
        if (n === 1400) assert.ok(groups.visible.length > n * 0.55, kind);
      }
    }
  }
});
test('button and keyboard zoom keep the center document visible at both limits', () => {
  const spots = createSpots(makeWorld(pages(1), []));
  for (const [w, h] of [[1440, 830], [470, 481]]) {
    let pose = home();
    project(spots, pose, w, h, undefined, false);
    const { x, y } = spots[0];
    for (const factor of [1.24, 1.25, 0.8, 1 / 1.24]) {
      for (let i = 0; i < 24; i++) {
        pose = zoomAt(pose, w, h, w / 2, projectionCenterY(h), factor);
        project(spots, pose, w, h, undefined, false);
        assert.ok(spots[0].shown);
        assert.ok(Math.hypot(spots[0].x - x, spots[0].y - y) < 1e-6);
      }
      assert.equal(pose[2], factor > 1 ? 24 : 0.3);
    }
  }
});
test('camera preserves a grabbed document and empty-space anchor over twenty mixed transforms', () => {
  const { nodes, edges } = fixture('groups', 320);
  const g = makeWorld(nodes, edges);
  const pts = createSpots(g);
  const [w, h] = [1280, 720];
  const initial = [0.28, -0.26, 1.72, -0.21, -0.11, 0.2, 0.083, 0.14];
  for (const item of [
    g.points[95],
    { ...g.points[0], ...grabPlane(initial, w, h, pts.length, 410, 238) },
  ]) {
    let p = [...initial];
    const v = pts[item.i];
    v.v = item;
    project(pts, p, w, h, undefined, false);
    const x = v.x,
      y = v.y;
    if (item.i === 0) assert.ok(Math.hypot(x - 410, y - 238) < 1e-6);
    for (let j = 0; j < 20; j++) {
      p = zoomAt(p, w, h, x, y, j % 2 ? 1.25 : 0.8);
      p = orbit(p, w, h, pts.length, p[0] + 0.17, p[1] - 0.04, item);
      project(pts, p, w, h, undefined, false);
      assert.ok(validPose(p));
      assert.ok(Math.hypot(x - v.x, y - v.y) < 1e-6);
    }
  }
  assert.equal(validPose([0, 0, 0, 0, 0, 0, 0, NaN]), false);
});
test('selection attracts a nearby free drag continuously and has no effect from 144 px', () => {
  const { nodes, edges } = fixture('groups', 320);
  const graph = makeWorld(nodes, edges);
  const spots = createSpots(graph);
  const [w, h] = [580, 475];
  for (const z of [1, 4, 8, 24])
    for (const pitch of [-1.2, 0, 1.2]) {
      const start = [0.9, pitch, 1, 0, 0, 0, 0, 0];
      project(spots, start, w, h, undefined, false);
      const pt = spots[92];
      const p = zoomAt(start, w, h, pt.x, pt.y, z);
      project(spots, p, w, h, pt.v, false);
      assert.ok(pt.shown);
      const selected = { ...pt };
      for (const dir of [0, 1.2, Math.PI, -1.2]) {
        let prev;
        const speed = 3.7 / h / Math.sqrt(z);
        for (let d = 0; d <= 160; d += 0.25) {
          const x = selected.x + d * Math.cos(dir),
            y = selected.y + d * Math.sin(dir);
          const pivot = grabPivot(p, w, h, spots.length, x, y, selected);
          if (d >= 144)
            assert.deepEqual(pivot, grabPlane(p, w, h, spots.length, x, y));
          if (d <= 20)
            assert.deepEqual(pivot, { x: pt.v.x, y: pt.v.y, z: pt.v.z });
          const after = orbit(
            p,
            w,
            h,
            spots.length,
            p[0] + 90 * speed,
            p[1] - 36 * speed,
            pivot,
          );
          project(spots, after, w, h, pt.v, false);
          if (d <= 52)
            assert.ok(Math.hypot(pt.x - selected.x, pt.y - selected.y) <= 13);
          if (prev)
            assert.ok(
              Math.hypot(pt.x - prev.x, pt.y - prev.y) < 2,
              'drag discontinuity at ' + d + ' px, ' + z + 'x',
            );
          prev = { x: pt.x, y: pt.y };
        }
      }
    }
});

test('a grabbed point remains the stack representative and reveals every member after zooming', () => {
  const { nodes, edges } = fixture('groups', 320);
  const graph = makeWorld(nodes, edges),
    spots = createSpots(graph);
  const clusters = new Overlap();
  project(spots, home(), 1280, 720, undefined, false);
  const first = spots[1],
    second = spots[5];
  first.x = second.x = 540;
  first.y = second.y = 305;
  clusters.assign(spots, 1280, 720, undefined, 1, second.v);
  assert.equal(clusters.leader(first), second.v.i);
  assert.equal(clusters.leader(second), second.v.i);
  assert.ok(clusters.size(second.v) >= 2);
  const crowded = fixture('groups', 8192);
  const dense = createSpots(makeWorld(crowded.nodes, crowded.edges));
  const direct = [];
  for (const zoom of [1, 5]) {
    project(dense, [0, 0, zoom, 0, 0, 0, 0, 0], 1280, 720, undefined, false);
    clusters.assign(dense, 1280, 720, undefined, zoom);
    direct.push(
      clusters.visible.filter((pt) => clusters.size(pt.v) === 1).length,
    );
  }
  assert.ok(direct[1] > direct[0]);
});
test('incremental batches keep old positions and expose new links until the complete scan settles', () => {
  const { nodes, edges } = fixture('groups', 400);
  const partial = makeWorld(
    nodes.map((node, i) => ({ ...node, pending: i >= 300 })),
    edges.filter((edge) => Number(edge.from) < 300),
  );
  const more = makeWorld(
    nodes.map((node, i) => ({ ...node, pending: i === 399 })),
    edges.filter((e) => e.from !== '399'),
    partial,
  );
  assert.equal(partial.partial, true);
  assert.equal(more.partial, true);
  assert.deepEqual(coords(more), coords(partial));
  assert.ok(more.wires.length > partial.wires.length);
  assert.ok(more.byId.get('382').outgoing.size > 0);
  const complete = makeWorld(nodes, edges, more);
  assert.equal(complete.partial, false);
  assert.ok(complete.byId.get('382').outgoing.size > 0);
  // A provisional graph depends on scheduling and on the entry document.
  // At completion all orders must give the same map as a fresh full scan.
  const expected = coords(makeWorld(nodes, edges));
  assert.deepEqual(coords(complete), expected);
  const reverse = makeWorld(
    [...nodes].reverse(),
    [...edges].reverse().slice(0, 60),
    undefined,
    true,
  );
  assert.deepEqual(coords(makeWorld(nodes, edges, reverse)), expected);
});
test('large worker batches retain earlier coordinates, then let the full library determine the layout', () => {
  const { nodes, edges } = fixture('groups', 2200);
  const take = (n) => [
    nodes.slice(0, n),
    edges.filter(({ from, to }) => Number(from) < n && Number(to) < n),
  ];
  const first = makeWorld(...take(13), undefined, true);
  const grow = (count, prior, partial) => {
    const draft = prepareWorld(...take(count), partial);
    const packed = packedLayout(count, layoutPairs(draft.wires));
    return finishWorld(draft, prior, packed);
  };
  const second = grow(1648, first, true);
  const third = grow(2130, second, true);
  for (const [before, after] of [
    [first, second],
    [second, third],
  ]) {
    assert.ok(after.wires.length > before.wires.length);
    for (const { id, x, y, z } of before.points) {
      const next = after.byId.get(id);
      assert.deepEqual([next.x, next.y, next.z], [x, y, z]);
    }
  }
  const complete = grow(nodes.length, third, false);
  assert.deepEqual(coords(complete), coords(makeWorld(nodes, edges)));
});

test('second-pass grouping keeps well-connected neighborhoods together without merging disconnected files', () => {
  const nodes = pages(160);
  const edges = [];
  for (let i = 0; i < 150; i++) {
    const group = Math.floor(i / 30) * 30;
    for (const step of [1, 2, 4, 8])
      edges.push(link(i, group + ((i + step) % 30)));
    if (i % 30 === 0) edges.push(link(i, (i + 30) % 150));
  }
  const world = makeWorld(nodes, edges);
  const groups = new Set(world.points.map((p) => p.branch));
  assert.ok(groups.size >= 15 && groups.size <= 25);
  assert.ok(
    world.wires.filter((e) => e.a.branch === e.b.branch).length >
      world.wires.length * 0.8,
  );
  const isolated = world.points.filter((p) => !p.adjacent.size);
  assert.equal(isolated.length, 10);
  assert.equal(new Set(isolated.map((p) => p.branch)).size, 10);
  for (const edge of world.wires)
    assert.ok(edge.sample >= 0 && edge.sample < 1);
});
test('groups of linked documents fit in the overview and open without moving file coordinates', () => {
  const count = 48,
    size = 96;
  const nodes = pages(count * size);
  const edges = [];
  for (let index = 0; index < count; index++) {
    const hub = index * size;
    for (let j = 1; j < size; j++) {
      edges.push(link(hub, hub + j), link(hub + j, hub + (j % (size - 1)) + 1));
    }
    edges.push(link(hub, ((index + 1) % count) * size));
  }
  const graph = makeWorld(nodes, edges);
  const before = coords(graph);
  const pts = createSpots(graph),
    groups = new Overlap();
  const w = 952,
    h = 557;
  project(pts, home(), w, h, undefined, false);
  groups.assign(pts, w, h);
  const aggregates = groups.visible.filter((pt) => groups.grouped(pt.v));
  assert.ok(aggregates.length >= count * 0.8);
  const item = aggregates[0].v;
  const ids = groups.members(item, pts);
  assert.ok(ids.length >= size);
  const zoom = 0.72 / item.radius;
  project(
    pts,
    [0, 0, zoom, item.x, item.y, item.z, 0, 0],
    w,
    h,
    undefined,
    false,
  );
  groups.assign(pts, w, h, undefined, zoom);
  assert.equal(groups.grouped(item), false);
  const direct = ids.filter((v) => pts[v.i].shown && groups.size(v) === 1);
  assert.ok(direct.length > size / 2);
  assert.deepEqual(coords(graph), before);
});

test('preview cards clear whole labels and rows with a traversable gap after resizing', () => {
  for (const [w, h] of [
    [470, 475],
    [580, 475],
    [952, 557],
    [1440, 860],
  ]) {
    for (const width of [28, 142, 268, 324])
      for (const cx of [width / 2 + 10, w / 2, w - width / 2 - 10])
        for (const cy of [80, h / 2, h - 90]) {
          const trigger = {
            left: cx - width / 2,
            right: cx + width / 2,
            top: cy - 25,
            bottom: cy + 25,
          };
          const place = previewPosition(w, h, 344, trigger);
          for (const height of [
            40,
            Math.min(245, place.maxHeight),
            place.maxHeight,
          ]) {
            const box = {
              left: place.left,
              right: place.left + 344,
              top: place.top(height),
              bottom: place.top(height) + height,
            };
            assert.ok(
              box.left >= 8 &&
                box.right <= w - 8 &&
                box.top >= 8 &&
                box.bottom <= h - 8,
            );
            assert.ok(
              box.right < trigger.left ||
                trigger.right < box.left ||
                box.bottom < trigger.top ||
                trigger.bottom < box.top,
            );
            assert.equal(betweenPreviewAndAnchor(trigger, box, cx, cy), false);
            const closest = (v, l, r) => Math.min(r, Math.max(l, v));
            const x = closest(cx, box.left, box.right),
              y = closest(cy, box.top, box.bottom);
            const qx = closest(x, trigger.left, trigger.right),
              qy = closest(y, trigger.top, trigger.bottom);
            assert.ok(
              betweenPreviewAndAnchor(trigger, box, (x + qx) / 2, (y + qy) / 2),
            );
          }
        }
  }
});
test('simple mode frames every direct neighbor and preserves the original scene', () => {
  const docs = pages(82);
  const direct = Array.from({ length: 60 }, (_, i) =>
    i % 2 ? link(i + 1, 0) : link(0, i + 1),
  );
  const full = makeWorld(docs, [
    ...direct,
    link(0, 2),
    link(1, 81),
    link(1, 2),
  ]);
  const orig = coords(full);
  const pose = [0.87, -0.6, 8, 0, 0, 0, 0.5, -0.4];
  const old = createSpots(full);
  project(old, pose, 470, 475, full.byId.get('0'), true);
  assert.ok(old.filter((p) => p.shown).length < 61);
  for (const [w, h] of [
    [470, 475],
    [580, 475],
    [952, 557],
    [1440, 860],
  ]) {
    const local = detailWorld(full, '0', pose, w, h);
    const points = createSpots(local.graph);
    const focus = local.graph.byId.get('0');
    project(points, local.pose, w, h, focus, true);
    assert.equal(points.filter((p) => p.shown).length, 61);
    assert.equal(local.graph.wires.length, 60);
    assert.equal(focus.outgoing.size, 31);
    assert.equal(local.graph.wires.filter((x) => x.both).length, 1);
    assert.ok(validPose(local.pose));
    assert.equal(local.pose[0], pose[0]);
    assert.equal(local.pose[1], pose[1]);
    assert.ok(
      points.every(
        (p) => p.x >= 16 && p.x <= w - 16 && p.y >= 56 && p.y <= h - 70,
      ),
    );
    const stack = new Overlap();
    stack.assign(points, w, h, focus, local.pose[2]);
    assert.equal(stack.visible.length, 61);
    assert.deepEqual(coords(full), orig);
    const solo = detailWorld(full, '80', pose, w, h);
    assert.equal(solo.graph.points.length, 1);
    assert.equal(solo.repacked, false);
    assert.equal(solo.graph.wires.length, 0);
  }
});

test('the 1073-neighbor detail view leaves the selected point and its title clear', () => {
  const { nodes, edges } = fixture('star', 1074);
  const world = makeWorld(nodes, edges);
  const start = [1.12, -0.86, 8, 0, 0, 0, 0.17, -0.035];
  for (const [w, h] of [
    [470, 475],
    [580, 475],
    [952, 557],
    [1440, 860],
  ]) {
    const { graph, pose, repacked } = detailWorld(world, '0', start, w, h);
    assert.equal(repacked, true);
    const focus = graph.byId.get('0'),
      points = createSpots(graph),
      stack = new Overlap();
    project(points, pose, w, h, focus, true);
    stack.assign(points, w, h, focus, pose[2]);
    assert.equal(stack.size(focus), 1);
    assert.equal(stack.visible.length, 1074);
    const origin = points[focus.i];
    for (const pt of points) {
      if (pt.v === focus) continue;
      assert.ok(pt.shown && pt.y >= 56 && pt.y <= h - 56);
      const dx = pt.x - origin.x,
        dy = pt.y - origin.y;
      assert.ok(Math.hypot(dx, dy) > 31);
      assert.ok(Math.abs(dx) >= (w < 650 ? 88 : 158) || dy < 21 || dy > 64);
    }
  }
});

test('reframing needs no redistribution if the existing projection is readable', () => {
  const g = makeWorld(pages(4), [link(0, 1), link(0, 2)]);
  const a = g.byId.get('0');
  Object.assign(a, { x: 0, y: 0, z: 0 });
  Object.assign(g.byId.get('1'), { x: -0.42, y: 0.3, z: 0.1 });
  Object.assign(g.byId.get('2'), { x: 0.6, y: -0.2, z: -0.1 });
  const snap = coords(g);
  const { graph, pose, repacked } = detailWorld(g, '0', home(), 952, 557);
  assert.equal(repacked, false);
  assert.deepEqual(coords(graph), snap.slice(0, 3));
  assert.ok(validPose(pose));
  for (const v of g.points) Object.assign(v, { x: 0.27, y: 0.6, z: 0.05 });
  const second = detailWorld(g, '0', pose, 952, 557);
  assert.equal(second.repacked, true);
  assert.equal(
    new Set(coords(second.graph).map((v) => v.slice(1, 4).join(' '))).size,
    3,
  );
});

test('yielding during a dense layout never publishes a partial wire list or changes a direction', () => {
  const { nodes, edges } = fixture('dense', 1900);
  const work = prepareWorldSteps(nodes, edges, true);
  const signature = (draft) => [
    draft.points.map((p) => [
      p.id,
      p.weight,
      [...p.adjacent],
      [...p.outgoing],
      p.incident,
    ]),
    draft.wires.map((w) => [w.a.i, w.b.i, w.both, w.sample]),
    draft.partial,
  ];
  const original = JSON.stringify({ nodes, edges });
  const cancelled = prepareWorldSteps(nodes, edges, false);
  let yields = 0;
  let current = work.next();
  while (!current.done) {
    assert.equal(current.value, undefined);
    yields++;
    if (yields <= 2) assert.equal(cancelled.next().done, false);
    if (yields === 2) cancelled.return();
    current = work.next();
  }
  assert.ok(yields >= 4);
  assert.equal(cancelled.next().done, true);
  assert.deepEqual(
    signature(current.value),
    signature(prepareWorld(nodes, edges, true)),
  );
  assert.equal(JSON.stringify({ nodes, edges }), original);
});
