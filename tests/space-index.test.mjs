import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spaceModule } from './space-index.modules.mjs';

const { createSpaceIndex, originalLine, spaceLabels, resolveSpaceLink } =
  await import(spaceModule('space-index'));
const { parseOutline } = await import(spaceModule('space-outline'));
const { indexRelations, readSpacePreview } = await import(
  spaceModule('space-relations')
);
const { clearSpaceRoots } = await import(spaceModule('space-native'));
const root = 'D:\\P\\root.md';
const path = (name) => 'D:\\P\\' + name + '.md';
const A = path('a\\README'),
  B = path('b\\README'),
  C = path('c');
const signal = () => new AbortController().signal;

function fixture(source, docs, scope = [], documents = []) {
  const calls = [],
    listeners = new Set();
  let pause;
  const bridge = {
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
    postMessage(message) {
      const req = JSON.parse(message.slice(5));
      calls.push(req);
      const reply = (result) => {
        for (const fn of listeners)
          fn({
            data: {
              type: 'file-result',
              requestId: req.requestId,
              ok: true,
              result,
            },
          });
      };
      if (req.operation === 'cancel-request') return;
      if (req.operation === 'space-clear') {
        scope = [];
        reply({ cleared: true });
        return;
      }
      if (req.operation === 'space-list') {
        reply({
          paths: scope,
          roots: scope.length ? ['D:\\P'] : [],
          skipped: 0,
          limited: false,
        });
        return;
      }
      assert.equal(req.operation, 'space-read');
      assert.ok(req.links.length <= 16);
      const files = req.links.map((link) => {
        const target = decodeURIComponent(link).replaceAll('/', '\\');
        const content = docs.get(target);
        if (content === undefined) return { path: target, error: 'not-found' };
        if (content === null) return { path: target, error: 'outside-scope' };
        const version = createHash('sha256').update(content).digest('hex');
        return { path: target, content, version, fragment: '' };
      });
      if (pause) pause(() => reply({ files }));
      else reply({ files });
    },
  };
  const index = createSpaceIndex({
    entryPath: root,
    source,
    documents,
    bridge,
  });
  return {
    index,
    calls,
    bridge,
    listeners,
    pause(fn) {
      pause = fn;
    },
  };
}

test('directed backlinks, repeated occurrences and non-heading links preserve source and destination', async () => {
  const fixtureDocs = new Map([
    [A, '# Intro\r\n## 2.4 细节\r\n真正的原文\r\n[回到](../root.md)'],
    [B, '# Intro\n另一篇'],
    [C, '[仅反链](root.md)'],
  ]);
  const links = '  [甲](a/README.md#24-细节) 与 [第二个](a/README.md#24-细节)';
  const { index } = fixture(
    '# 入口\r\n' + links + '\r\n[乙](b/README.md)',
    fixtureDocs,
    [C],
  );
  const graph = await index.scan();
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.edges.length, 4);
  assert.deepEqual(
    graph.edges
      .find((e) => e.source === root && e.target === A)
      .refs.map((ref) => [ref.line, ref.occurrence]),
    [
      [2, 0],
      [2, 1],
    ],
  );
  const labels = spaceLabels(graph.nodes);
  assert.notEqual(labels.get(A), labels.get(B));
  const model = indexRelations(graph);
  assert.equal(model.neighbors.get(root).size, 3);
  assert.equal(
    model.neighbors.get(A).get(root),
    model.neighbors.get(root).get(A),
  );
  for (const [focus, hover] of [
    [root, A],
    [A, root],
  ]) {
    const result = await readSpacePreview(
      index,
      model,
      focus,
      hover,
      1,
      signal(),
    );
    assert.equal(result.total, 3);
    assert.equal(result.first.id, root);
    assert.equal(result.first.ref.quote, links);
    assert.equal(result.first.text, '甲 与 第二个');
    assert.equal(result.first.ref.contextOffset, 4);
    assert.equal(result.first.ref.occurrence, 1);
    assert.equal(result.second.ref.anchorLine, 2);
    assert.match(result.second.text, /真正的原文/);
    const back = await readSpacePreview(
      index,
      model,
      focus,
      hover,
      2,
      signal(),
    );
    assert.equal(back.first.id, A);
    assert.equal(back.second.id, root);
    assert.equal(back.second.ref.anchorLine, undefined);
    assert.equal(back.second.detail, '整篇');
  }
  const incoming = await readSpacePreview(index, model, root, C, 0, signal());
  assert.equal(incoming.first.id, C);
  assert.equal(incoming.first.ref.anchorLine, 1);
  index.dispose();
});

test('reciprocal links retain the same source, line and occurrence on every entry and listing order', async () => {
  const docs = new Map([
    [A, '[first](../b/README.md)\n[second](../b/README.md)'],
    [B, '[back](../a/README.md)'],
    [root, '# No links'],
  ]);
  for (const listing of [
    [root, A, B],
    [B, A, root],
  ]) {
    for (const entryPath of [root, A, B]) {
      const f = fixture('', docs, listing);
      const index = createSpaceIndex({
        entryPath,
        source: docs.get(entryPath),
        bridge: f.bridge,
      });
      const model = indexRelations(await index.scan());
      for (const [focus, hover] of [
        [A, B],
        [B, A],
      ]) {
        const rows = [];
        for (let i = 0; i < 3; i++) {
          const { first } = await readSpacePreview(
            index,
            model,
            focus,
            hover,
            i,
            signal(),
          );
          rows.push([first.id, first.ref.line, first.ref.occurrence]);
        }
        assert.deepEqual(rows, [
          [A, 1, 0],
          [A, 2, 1],
          [B, 1, 0],
        ]);
      }
      index.dispose();
      f.index.dispose();
    }
  }
});

test('the last of 30,000 directed pairs keeps both source lines and its reverse lookup', async () => {
  // 174 is the smallest number of files that admits 30,000 distinct non-self pairs.
  const names = Array.from({ length: 174 }, (_, i) => (i ? String(i) : 'root'));
  let remaining = 30000;
  const docs = new Map(
    names.map((name) => {
      const lines = names
        .filter((to) => to !== name)
        .slice(0, remaining)
        .map((to) => '[x](' + to + '.md)');
      remaining -= lines.length;
      if (!remaining) lines.push(lines.at(-1));
      return [path(name), lines.join('\n')];
    }),
  );
  const { index } = fixture(docs.get(root), docs);
  try {
    const graph = await index.scan();
    assert.equal(graph.edges.length, 30000);
    const last = graph.edges.find(
      (e) => e.source === path('173') && e.target === path('70'),
    );
    assert.deepEqual(
      last.refs.map((r) => [r.line, r.occurrence]),
      [
        [71, 0],
        [72, 1],
      ],
    );
    assert.equal(
      indexRelations(graph)
        .neighbors.get(last.target)
        .get(last.source)
        .filter((hit) => hit.from === last.source).length,
      2,
    );
    assert.equal(graph.limited, false);
  } finally {
    index.dispose();
  }
});

test('folder-only shared originals are verified hints; repeated templates create no edges', async () => {
  const quote = '阅读区显示目标高亮，保留草稿和本地路径。';
  const template = '每篇都只是重复这段长模板，不应由此出现文件间关系。';
  const files = new Map([
    [A, template + '\n' + quote],
    [B, template],
    [C, template],
    [path('x'), template],
  ]);
  const { index, bridge } = fixture(template + '\n' + quote, files, [
    ...files.keys(),
  ]);
  const graph = await index.scan();
  const model = indexRelations(graph);
  assert.equal(graph.nodes.length, 5);
  assert.equal(graph.edges.length, 0);
  assert.equal(model.neighbors.get(root).size, 1);
  const pair = await readSpacePreview(index, model, root, A, 0, signal());
  assert.equal(pair.kind, 'common');
  assert.equal(pair.first.text, quote);
  assert.equal(pair.second.text, quote);
  assert.equal(pair.second.ref.anchorLine, 2);
  files.set(A, '保留的内容已被外部修改');
  const changed = await readSpacePreview(index, model, root, A, 0, signal());
  assert.equal(changed.second.text, '');
  assert.match(changed.second.error, /更新/);
  assert.equal(indexRelations(await index.scan()).neighbors.size, 0);
  await clearSpaceRoots(bridge, root);
  assert.equal((await index.scan()).nodes.length, 1);
  index.dispose();
});

test('known literal paths containing # and % are not interpreted as URI fragments', async () => {
  const special = path('hello # %25');
  const { index } = fixture(
    '[链接](hello%20%23%20%2525.md#x)',
    new Map([[special, '## x\n目标章节']]),
  );
  const graph = await index.scan();
  assert.equal(graph.edges[0].target, special);
  const model = indexRelations(graph);
  const result = await readSpacePreview(
    index,
    model,
    root,
    special,
    0,
    signal(),
  );
  assert.equal(result.second.ref.anchorLine, 1);
  assert.match(result.second.text, /目标章节/);
  index.dispose();
});

test('visible drafts replace authorized disk versions, never bypass folder checks', async () => {
  const docs = new Map([
    [A, '磁盘旧文'],
    [B, null],
  ]);
  const drafts = [A, B].map((filePath) => ({
    filePath,
    draft: '草稿 ' + filePath,
    content: '',
  }));
  const { index } = fixture(
    '[甲](a/README.md) [乙](b/README.md)',
    docs,
    [],
    drafts,
  );
  const graph = await index.scan();
  const model = indexRelations(graph);
  const first = await readSpacePreview(index, model, root, A, 0, signal());
  assert.equal(first.second.draft, true);
  assert.equal(first.second.text, '草稿 ' + A);
  const denied = await readSpacePreview(index, model, root, B, 0, signal());
  assert.equal(denied.second.text, '');
  assert.ok(denied.second.error);
  assert.ok(!JSON.stringify(denied).includes('草稿'));
  docs.set(A, null);
  const lost = await readSpacePreview(index, model, root, A, 0, signal());
  assert.equal(lost.second.text, '');
  assert.ok(lost.second.error);
  index.dispose();
});

test('outdated requests are cancelled, late replies cannot replace current evidence', async () => {
  const f = fixture(
    '[甲](a/README.md) [乙](b/README.md)',
    new Map([
      [A, '旧版'],
      [B, '当前版本'],
    ]),
  );
  const model = indexRelations(await f.index.scan());
  const pending = [];
  f.pause((send) => pending.push(send));
  const ac = new AbortController();
  const canceled = readSpacePreview(f.index, model, root, A, 0, ac.signal);
  ac.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.equal(f.listeners.size, 0);
  const current = readSpacePreview(f.index, model, root, B, 0, signal());
  pending[1]();
  pending[0]();
  assert.equal((await current).second.text, '当前版本');
  const disposed = readSpacePreview(f.index, model, root, B, 0, signal());
  f.index.dispose();
  await assert.rejects(disposed, { name: 'AbortError' });
  assert.equal(f.listeners.size, 0);
  assert.equal(
    f.calls.filter((c) => c.operation === 'cancel-request').length,
    2,
  );
});

test('an excerpt starting with a table includes the header and first body row without changing link coordinates', async () => {
  const rows = [
    '# 时刻',
    '## 北站',
    '',
    '| 班次 | 目的地 | 状态 |',
    '| --- | --- | --- |',
    '| 12 | [海湾](a/README.md) | **待发** |',
    '| 20 | 湖岸 | 取消 |',
    '',
    '## 南站',
    '',
    '不同段落',
  ];
  const input = { path: C, source: rows.join('\n'), links: true };
  const summary = '班次 | 目的地 | 状态\n12 | 海湾 | 待发';
  const doc = parseOutline(input);
  assert.equal(doc.summary, summary);
  assert.equal(doc.links[0].ref.line, 6);
  assert.equal(doc.links[0].ref.column, rows[5].indexOf('[海湾]') + 1);
  const f = fixture(
    '[查班次](c.md#北站)',
    new Map([
      [C, input.source],
      [A, '# 海湾'],
    ]),
  );
  const data = await readSpacePreview(
    f.index,
    indexRelations(await f.index.scan()),
    root,
    C,
    0,
    signal(),
  );
  assert.equal(data.second.ref.anchorLine, 2);
  assert.equal(data.second.ref.quote, '## 北站');
  assert.equal(data.second.text, summary);
  f.index.dispose();
  assert.equal(
    parseOutline({ ...input, fragment: '南站' }).summary,
    '不同段落',
  );
  assert.equal(
    parseOutline({ ...input, source: rows.slice(0, 5).join('\n') }).summary,
    '班次 | 目的地 | 状态',
  );
});

test('source coordinates follow parsed occurrences after prefixes, spans, comments and table cells', () => {
  const rows = [
    '> - `[甲](c.md)` 💡 [甲](c.md) [甲](c.md)',
    '',
    '前 [跨行](',
    'c.md) 后 [末处](c.md)',
    '',
    '<!-- [示例](c.md) --> 正文 [甲](c.md)',
    '',
    '| a | b |',
    '|---|---|',
    '| [甲](c.md) | [甲](c.md) |',
  ];
  const result = parseOutline({
    path: root,
    source: rows.join('\r\n'),
    links: true,
  });
  const expected = [
    [1, rows[0].indexOf('[甲]', 12) + 1],
    [1, rows[0].lastIndexOf('[甲]') + 1],
    [3, 3],
    [4, rows[3].indexOf('[末处]') + 1],
    [6, rows[5].indexOf('[甲]') + 1],
    [10, 3],
    [10, rows[9].lastIndexOf('[甲]') + 1],
  ];
  assert.deepEqual(
    result.links.map(({ ref }) => [ref.line, ref.column]),
    expected,
  );
  for (const [i, { ref }] of result.links.entries()) {
    assert.equal(ref.occurrence, i);
    assert.equal(ref.total, expected.length);
  }
});

test('safe anchors and link discovery guard malformed, duplicate and commented examples', () => {
  const probe = (source, fragment = 'a') =>
    parseOutline({ path: root, source, fragment, links: true });
  for (const text of [
    '<a id="a"></a><a id="a"></a>',
    '\\<a id="a"></a>',
    '<!--\n\n<a id="a"></a>\n\n-->',
    '~~~md\n<a id="a"></a>\n~~~',
    '<a id="a"></a>\n## a',
  ])
    assert.equal(probe(text).anchorLine, undefined, text);
  assert.equal(
    probe('## 12.1 周报\n## 1.21 周报', '121-周报').anchorState,
    'ambiguous',
  );
  assert.equal(probe('<a id = "a"></a>\n# 目标').anchorLine, 1);
  assert.equal(probe('## A\n## A', 'a').anchorState, 'ambiguous');
  assert.equal(probe('## A\n## A', 'a-2').anchorLine, 2);
  const parsed = probe(
    '<!-- [隐藏](h.md) -->\n[本地](c.md)\n\n~~~\n[x](a.md)\n~~~',
  );
  assert.deepEqual(
    parsed.links.map((item) => item.path),
    [C],
  );
  assert.equal(originalLine('a\rb\r\nc\nd', 4), 'd');
  assert.equal(originalLine('a\rb\r\nc\nd', 5), undefined);
  assert.equal(resolveSpaceLink(root, 'file://otherhost/thing.md'), null);
  assert.equal(resolveSpaceLink(root, '//otherhost/a.md'), null);
  assert.equal(resolveSpaceLink(root, '..%2f..%2fa.md'), null);
  assert.equal(resolveSpaceLink(root, 'aux.md'), null);
  assert.equal(resolveSpaceLink(root, '%ZZ.md'), null);
});

test('limits, incremental expansion, long cycles and same-title large sets', async () => {
  const count = 1440;
  const files = new Map(
    Array.from({ length: count }, (_, i) => [
      path('n' + i),
      '# 同名\n[后一篇](n' + ((i + 1) % count) + '.md)',
    ]),
  );
  const f = fixture('[起点](n0.md)', files);
  const first = await f.index.scan({ maxFiles: 64 });
  assert.equal(first.processed, 64);
  assert.equal(first.limited, true);
  assert.equal(first.nodes[64].error, 'limit');
  const graph = await f.index.scan({ maxFiles: count + 1 });
  assert.equal(graph.done, true);
  assert.equal(graph.processed, count + 1);
  assert.equal(graph.edges.length, count + 1);
  assert.equal(graph.limited, false);
  assert.equal(new Set(spaceLabels(graph.nodes).values()).size, count + 1);
  assert.equal(indexRelations(graph).neighbors.get(path('n0')).size, 3);
  assert.ok(
    f.calls.every(
      (c) => c.operation === 'space-list' || c.operation === 'space-read',
    ),
  );
  f.index.dispose();
});

test('a complete frontier of authorized links can advance during traversal without accepting an unfinished listing', async () => {
  const items = Array.from({ length: 68 }, (_, i) => 'leaf' + i);
  const docs = new Map(items.map((k) => [path(k), '# ' + k]));
  docs.set(A, '# listed on page 1');
  docs.set(B, '# listed on page 2');
  const source = items.map((k) => '[x](' + k + '.md)').join('\n');
  for (const outcome of ['complete', 'cancel', 'changed']) {
    const c = new AbortController(),
      progress = [];
    const f = fixture(source, docs);
    const original = f.bridge.postMessage.bind(f.bridge);
    const cursor = '1'.repeat(32);
    let release;
    f.bridge.postMessage = (message) => {
      const q = JSON.parse(message.slice(5));
      if (q.operation === 'cancel-request') return;
      if (q.operation !== 'space-list') return original(message);
      function reply(paths, next, roots = ['D:\\P']) {
        for (const fn of f.listeners)
          fn({
            data: {
              type: 'file-result',
              requestId: q.requestId,
              ok: true,
              result: { paths, next, roots, skipped: 0, limited: false },
            },
          });
      }
      if (!q.spaceCursor) return reply([A], cursor);
      assert.equal(q.spaceCursor, cursor);
      release = () =>
        reply([B], null, outcome === 'changed' ? ['D:\\Q'] : undefined);
    };
    const run = f.index.scan({
      signal: c.signal,
      onProgress: (g) => progress.push(g),
    });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const reads = f.calls
        .filter((v) => v.operation === 'space-read')
        .flatMap((v) => v.links);
      assert.ok(release);
      assert.equal(
        progress.some((g) => g.done),
        false,
      );
      if (outcome === 'cancel') c.abort();
      release();
      if (outcome === 'complete') {
        const all = await run;
        assert.equal(all.read, 71);
        assert.equal(all.edges.length, 68);
        assert.equal(all.done, true);
      } else {
        await assert.rejects(
          run,
          outcome === 'changed'
            ? { code: 'invalid-result' }
            : { name: 'AbortError' },
        );
        assert.equal(
          progress.some((g) => g.done),
          false,
        );
      }
      assert.equal(reads.length, 64);
      assert.ok(reads.every((file) => /leaf\d+\.md$/.test(file)));
      assert.equal(f.listeners.size, 0);
    } finally {
      f.index.dispose();
    }
  }
});

test('short suffixes disambiguate same names without shadowing an existing title', () => {
  const nodes = [
    ['D:/P/前记/附卷/INDEX.md', '目录'],
    ['D:\\P\\后记\\附卷\\index.md', '目录'],
    ['D:/P/后记/README.md', '目录'],
    ['D:/P/后记/另册/README.md', '目录'],
    ['D:/P/extra.md', '另册 / readme.MD'],
    ['D:/P/extra2.md', '前记 / 附卷 / index.md'],
  ].map(([path, title]) => ({ id: path, path, title }));
  const wanted = [
    'P / 前记 / 附卷 / INDEX.md',
    '后记 / 附卷 / index.md',
    '后记 / README.md',
    '后记 / 另册 / README.md',
    '另册 / readme.MD',
    '前记 / 附卷 / index.md',
  ];
  for (const order of [nodes, nodes.slice().reverse()]) {
    const labels = spaceLabels(order);
    assert.deepEqual(
      nodes.map((n) => labels.get(n.id)),
      wanted,
    );
  }
});

test('a directory prefix, an empty source and repeated targets keep canonical citation order', async () => {
  const parent = path('a\\Z'),
    deep = path('a\\a\\L'),
    sibling = path('a-b\\a');
  const docs = new Map([
    [deep, '[x](../../root.md)'],
    [parent, '[x](../root.md)\n[second](../c.md)\n[last](../root.md)'],
    [A, '# Only a heading'],
    [sibling, '[x](../root.md)'],
    [C, '[x](root.md)'],
  ]);
  const want = [
    [C, root, [1]],
    [root, deep, [1]],
    [root, sibling, [2]],
    [parent, root, [1, 3]],
    [parent, C, [2]],
    [sibling, root, [1]],
    [deep, root, [1]],
  ];
  for (const list of [
    Array.from(docs.keys()),
    Array.from(docs.keys()).reverse(),
  ]) {
    const { index } = fixture('[deep](a/a/L.md)\n[b](a-b/a.md)', docs, list);
    const g = await index.scan();
    assert.deepEqual(
      g.edges.map((e) => [e.source, e.target, e.refs.map((ref) => ref.line)]),
      want,
    );
    index.dispose();
  }
});

test('lazy neighborhoods keep every direction and common quotation across cache eviction', () => {
  const nodes = Array.from({ length: 24 }, (_, i) => ({ id: path('p' + i) }));
  const id = (i) => nodes[i].id;
  const edges = nodes.flatMap((n, i) => [
    {
      source: n.id,
      target: id((i + 1) % nodes.length),
      refs: [{ line: 2 }, { line: 5 }],
    },
    {
      source: n.id,
      target: id((i + nodes.length - 1) % nodes.length),
      refs: [{ line: 9 }],
    },
  ]);
  const phrases = new Map([
    [
      id(0),
      [
        { key: '同一句', line: 12 },
        { key: '已有引用', line: 14 },
      ],
    ],
    [id(1), [{ key: '已有引用', line: 21 }]],
    [id(3), [{ key: '同一句', line: 8 }]],
  ]);
  const { neighbors } = indexRelations({ nodes, edges, phrases });
  const signature = (a, b) =>
    neighbors
      .get(id(a))
      .get(id(b))
      .map((hit) =>
        hit.kind === 'link'
          ? [hit.from, hit.to, hit.ref.line]
          : [hit.key, hit.left, hit.right],
      );
  const want = [
    [id(0), id(1), 2],
    [id(0), id(1), 5],
    [id(1), id(0), 9],
  ];
  for (let cycle = 0; cycle < 2; cycle++) {
    assert.deepEqual(signature(0, 1), want);
    assert.deepEqual(signature(1, 0), want);
    assert.deepEqual(signature(3, 0), [['同一句', 12, 8]]);
    assert.equal(neighbors.get(id(0)).size, 3);
    assert.equal(neighbors.size, 24);
    assert.equal(Array.from(neighbors).length, nodes.length);
  }
});

test('shared visible text survives strong spans, CJK soft wrapping, repeated paragraphs and scan order', async () => {
  const quote = '河面上最后一盏渔灯逐渐消失在夜色里。';
  const wrapped = '河面上**最后一盏**渔灯\n逐渐消失在夜色里。';
  for (const reversed of [true, false]) {
    const files = [[A, '# 同题\n\n第一节。\n\n' + wrapped + '\n\n' + wrapped], [B, quote],
      [C, '河面上最后一盏渔灯逐渐消失在暮色里。']];
    if (reversed) files.reverse();
    const f = fixture('# 索引', new Map(files), files.map(([path]) => path));
    try {
      const graph = await f.index.scan();
      const model = indexRelations(graph);
      assert.equal(graph.edges.length, 0);
      assert.equal(model.neighbors.get(A)?.get(B)?.length, 2);
      assert.ok(!model.neighbors.get(A)?.has(C));
      for (const [at, line] of [[0,5],[1,8]]) {
        const pair = await readSpacePreview(f.index, model, B, A, at, signal());
        assert.equal(pair.kind, 'common');
        assert.equal(pair.first.ref.passage, quote);
        assert.equal(pair.second.ref.passage, quote);
        assert.equal(pair.first.ref.anchorLine, line);
        assert.equal(pair.first.ref.quote, '河面上**最后一盏**渔灯');
        assert.equal(pair.second.ref.anchorLine, 1);
        assert.ok(pair.first.text.includes(quote));
      }
    } finally { f.index.dispose(); }
  }
});

test('a soft break keeps word spacing, while hard breaks, code and link targets do not form a sentence', async () => {
  const before = 'A lantern floated', after = 'across the narrow river.';
  const f = fixture(before + ' ' + after, new Map([
    [A, before + '\n' + after],
    [B, before + '  \n' + after],
    [C, before + ' `' + after + '`'],
  ]), [A,B,C]);
  try {
    const graph = await f.index.scan();
    const model = indexRelations(graph);
    assert.deepEqual([...model.neighbors.get(root).keys()], [A]);
    const pair = await readSpacePreview(f.index, model, root, A, 0, signal());
    assert.equal(pair.first.ref.passage, before + ' ' + after);
  } finally { f.index.dispose(); }
});

test('same sentence inside different paragraphs keeps its own source positions', async () => {
  const quote = '阅读区显示目标高亮，保留草稿和本地路径。';
  const f = fixture(
    '计划。\n这是前言。' + quote + '这是补充。',
    new Map([[B, '# 模拟操作\n\n- 每次切换后。' + quote + '见录屏。']]),
    [B],
  );
  const model = indexRelations(await f.index.scan());
  const pair = await readSpacePreview(f.index, model, root, B, 0, signal());
  assert.equal(pair.kind, 'common');
  assert.equal(pair.first.ref.anchorLine, 2);
  assert.equal(pair.second.ref.anchorLine, 3);
  assert.equal(pair.first.ref.passage, quote);
  assert.equal(pair.second.ref.passage, quote);
  assert.notEqual(pair.first.text, pair.second.text);
  assert.ok(pair.second.text.startsWith('每次切换后'));
  assert.ok(pair.second.ref.quote.startsWith('- 每次切换后'));
  f.index.dispose();
});

test('a long shared sentence is kept whole while the quote marker stays in the source only', async () => {
  const sentence = '河水带着灯影慢慢地流过桥洞'.repeat(18) + '。';
  const f = fixture(
    sentence,
    new Map([[B, '> 开头。' + sentence + '结语。']]),
    [B],
  );
  const model = indexRelations(await f.index.scan());
  const pair = await readSpacePreview(f.index, model, root, B, 0, signal());
  assert.equal(pair.kind, 'common');
  assert.ok(pair.second.text.includes(sentence));
  assert.ok(!pair.second.text.includes('>'));
  assert.equal(pair.second.ref.quote, '> 开头。' + sentence + '结语。');
  f.index.dispose();
});

test('empty sections do not borrow an unrelated chapter; ambiguous links open only the file', async () => {
  const f = fixture(
    '[甲](a/README.md#empty) [乙](b/README.md#note-2)',
    new Map([
      [A, '前言\n\n## Empty\n## Next\n这一节不是前一节的内容。'],
      [B, '## Note\n## Note\n## Note\n'],
    ]),
  );
  const model = indexRelations(await f.index.scan());
  const empty = await readSpacePreview(f.index, model, root, A, 0, signal());
  assert.equal(empty.second.text, 'Empty');
  assert.equal(empty.second.ref.anchorLine, 3);
  const ambiguous = await readSpacePreview(
    f.index,
    model,
    root,
    B,
    0,
    signal(),
  );
  assert.equal(ambiguous.second.ref.anchorLine, undefined);
  assert.equal(ambiguous.second.ref.fragment, '');
  assert.match(ambiguous.second.detail, /重名/);
  f.index.dispose();
});

test('a 500-way star exposes every reachable spoke and handles removed files', async () => {
  const files = new Map(
    Array.from({ length: 500 }, (_, i) => [path('f' + i), '# Doc ' + i]),
  );
  const refs = Array.from(
    files.keys(),
    (_, i) => '[条目 ' + i + '](f' + i + '.md)',
  ).join('\n');
  files.delete(path('f400'));
  const f = fixture(refs, files);
  const progress = [];
  const graph = await f.index.scan({
    onProgress: (snapshot) => progress.push(snapshot),
  });
  assert.equal(progress[0].processed, 1);
  assert.equal(progress[0].done, false);
  assert.equal(progress.at(-1).done, true);
  assert.equal(graph.edges.length, 500);
  assert.deepEqual(
    [graph.discovered, graph.read, graph.denied, graph.failed, graph.limited],
    [501, 500, 0, 1, false],
  );
  const model = indexRelations(graph);
  assert.equal(model.neighbors.get(root).size, 500);
  const missing = await readSpacePreview(
    f.index,
    model,
    root,
    path('f400'),
    0,
    signal(),
  );
  assert.equal(missing.first.ref.anchorLine, 401);
  assert.match(missing.second.error, /不存在/);
  assert.equal(missing.second.text, '');
  assert.equal(f.listeners.size, 0);
  f.index.dispose();
});

test('a changed source cannot substantiate an old quote or jump while its target remains', async () => {
  const docs = new Map([
    [A, '[出处](../c.md#title)'],
    [B, null],
    [C, '# Title\n有效正文'],
  ]);
  const f = fixture('', docs, [A, B, C]);
  const graph = await f.index.scan();
  assert.deepEqual(
    [graph.discovered, graph.read, graph.denied, graph.failed, graph.limited],
    [4, 3, 1, 0, false],
  );
  const model = indexRelations(graph);
  const preview = () => readSpacePreview(f.index, model, C, A, 0, signal());
  assert.equal((await preview()).second.ref.anchorLine, 1);
  docs.set(A, '已删除');
  const changed = await preview();
  for (const side of [changed.first, changed.second]) {
    assert.ok(side.error);
    assert.equal(side.text, '');
    assert.equal(side.ref, undefined);
  }
  assert.equal((await f.index.scan()).edges.length, 0);
  f.index.dispose();
});

test('expand resumes the same checked snapshot; explicit refresh checks all files again', async () => {
  const files = new Map(
    Array.from({ length: 1400 }, (_, i) => [
      path('f' + i),
      '# Doc ' + i + '\n正文 ' + i,
    ]),
  );
  const refs = Array.from(
    files.keys(),
    (_, i) => '[条目 ' + i + '](f' + i + '.md)',
  ).join('\n');
  const f = fixture(refs, files);
  const readCount = () =>
    f.calls.reduce(
      (n, c) => n + (c.operation === 'space-read' ? c.links.length : 0),
      0,
    );
  const graph = await f.index.scan({ maxFiles: 1200, resume: true });
  assert.equal(graph.processed, 1200);
  assert.equal(graph.resumed, 0);
  assert.equal(graph.limited, true);
  assert.equal(readCount(), 1199);
  const expanded = await f.index.scan({ maxFiles: 2400, resume: true });
  assert.equal(expanded.nodes.length, 1401);
  assert.equal(expanded.processed, 1401);
  assert.equal(expanded.resumed, 1200);
  assert.equal(expanded.edges.length, 1400);
  assert.equal(expanded.limited, false);
  assert.equal(readCount(), 1400);
  const refreshed = await f.index.scan({ maxFiles: 4800 });
  assert.equal(refreshed.resumed, 0);
  assert.equal(readCount(), 2800);
  files.set(path('f1'), '# 重写了\n新内容');
  const changed = await readSpacePreview(
    f.index,
    indexRelations(refreshed),
    root,
    path('f1'),
    0,
    signal(),
  );
  assert.ok(changed.second.error);
  const latest = await f.index.scan({ maxFiles: 8192, resume: true });
  assert.equal(latest.resumed, 1400);
  assert.equal(latest.nodes.find((n) => n.id === path('f1')).title, '重写了');
  assert.equal(readCount(), 2802);
  f.index.dispose();
});

test('scope change prevents reusing deferred scan results and hidden drafts', async () => {
  const f = fixture(
    '[A](a/README.md)',
    new Map([
      [A, '正文'],
      [B, '独立文档'],
    ]),
    [B],
  );
  await f.index.scan({ maxFiles: 2, resume: true });
  await clearSpaceRoots(f.bridge, root);
  const newScope = await f.index.scan({ maxFiles: 3, resume: true });
  assert.equal(newScope.resumed, 0);
  assert.equal(newScope.nodes.length, 2);
  assert.ok(newScope.nodes.every((n) => n.id !== B));
  f.index.dispose();
});

test('optional comparison for unlinked pairs uses actual text and never invents a relation or filename excerpt', async () => {
  const f = fixture(
    '# 起点\n关闭后恢复到原位置。',
    new Map([
      [A, '# 站台\n保留镜头视角。'],
      [B, '# 只写标题'],
      [C, ''],
    ]),
    [A, B, C],
  );
  const graph = await f.index.scan();
  const model = indexRelations(graph);
  assert.equal(
    (await readSpacePreview(f.index, model, root, A, 0, signal())).kind,
    'file',
  );
  const comparison = await readSpacePreview(
    f.index,
    model,
    root,
    A,
    0,
    signal(),
    true,
  );
  assert.equal(comparison.kind, 'compare');
  assert.equal(comparison.first.text, '关闭后恢复到原位置。');
  assert.equal(comparison.second.text, '保留镜头视角。');
  for (const empty of [B, C]) {
    const result = await readSpacePreview(
      f.index,
      model,
      root,
      empty,
      0,
      signal(),
      true,
    );
    assert.equal(result.kind, 'file');
    assert.equal(result.first.text, '');
    assert.equal(result.second, undefined);
  }
  assert.equal(model.neighbors.size, 0);
  assert.ok(
    f.calls.every(
      (c) => c.operation === 'space-list' || c.operation === 'space-read',
    ),
  );
  f.index.dispose();
});

test('a permitted reading trail keeps the active file as graph root and resolves sibling links relative to it', async () => {
  const entry = 'D:\\资料\\街区\\旧车站.md';
  const authority = 'D:\\资料\\从这里开始.md';
  const sibling = 'D:\\资料\\口述\\司机.md';
  const f = fixture('', new Map([[sibling, '# 口述\n原文摘录']]));
  const index = createSpaceIndex({
    entryPath: entry,
    authorityPath: authority,
    bridge: f.bridge,
    source: '[相关内容](../口述/司机.md)',
  });
  const graph = await index.scan();
  assert.equal(graph.root, entry);
  assert.equal(index.root, entry);
  assert.deepEqual(
    graph.nodes.map((n) => n.path),
    [entry, sibling],
  );
  const read = await index.read(entry, '../口述/司机.md');
  assert.equal(read.summary, '原文摘录');
  assert.ok(f.calls.every((c) => c.path === authority));
  assert.ok(
    f.calls
      .filter((c) => c.operation === 'space-read')
      .every((c) => c.sourcePath === entry),
  );
  index.dispose();
  f.index.dispose();
});

test('AI labels never use a local absolute path, preserving human display labels', async () => {
  const { spaceShareLabel } = await import(spaceModule('space-path'));
  assert.equal(spaceShareLabel(A, 'D: / P / a / README.md'), 'README');
  assert.equal(spaceShareLabel(B, '正文 D:\\个人\\文件.md'), 'README');
  assert.equal(spaceShareLabel(C, '\\\\remote\\share\\file.md'), 'c');
  assert.equal(spaceShareLabel(A, 'a / README.md'), 'a / README.md');
  assert.equal(spaceShareLabel(B, '旧车站'), '旧车站');
});

test('literal square brackets in link text survive in reading, excerpts and later offsets', async () => {
  const line = '原句：[借\\[还\\]号](c.md)，后文[第二条](c.md)。';
  const f = fixture(line, new Map([[C, '# 归还\n正文']]));
  const graph = await f.index.scan();
  const model = indexRelations(graph);
  const first = await readSpacePreview(f.index, model, root, C, 0, signal());
  const second = await readSpacePreview(f.index, model, root, C, 1, signal());
  const visible = '原句：借[还]号，后文第二条。';
  assert.equal(first.first.text, visible);
  assert.equal(first.first.ref.label, '借[还]号');
  assert.equal(second.first.ref.contextOffset, visible.indexOf('第二条'));
  assert.equal(second.first.ref.column, line.indexOf('[第二条]') + 1);
  f.index.dispose();

  const { default: MarkdownIt } = await import('markdown-it');
  const { installMathSyntax } = await import(
    spaceModule('markdown-math-syntax')
  );
  const md = new MarkdownIt();
  installMathSyntax(md);
  assert.match(md.render(line), /借\[还\]号/);
  const split = parseOutline({
    path: root,
    source: '[甲\\[](c.md)和[\\]乙](d.md)',
    links: true,
  });
  assert.deepEqual(
    split.links.map((x) => x.ref.label),
    ['甲[', ']乙'],
  );
  assert.equal(md.parse('\\[x^2\\]', {})[0].type, 'math_block');
  const tokens = md.parseInline('前\\[a\\] [式\\(z\\)和$x$](c.md)', {})[0]
    .children;
  assert.deepEqual(
    tokens.filter((t) => t.type === 'math_inline').map((t) => t.content),
    ['a', 'z', 'x'],
  );
});

test('identical link labels keep distinct offsets in the rendered line', async () => {
  const f = fixture(
    '第一次见[来源](c.md)，第二次见[来源](c.md)。',
    new Map([[C, '# 标题\n正文']]),
  );
  const model = indexRelations(await f.index.scan());
  const first = await readSpacePreview(f.index, model, root, C, 0, signal());
  const second = await readSpacePreview(f.index, model, root, C, 1, signal());
  assert.equal(first.first.text, '第一次见来源，第二次见来源。');
  assert.equal(first.first.ref.contextOffset, first.first.text.indexOf('来源'));
  assert.equal(
    second.first.ref.contextOffset,
    second.first.text.lastIndexOf('来源'),
  );
  assert.match(second.first.ref.quote, /c\.md/);
  f.index.dispose();
});
