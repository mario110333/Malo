import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Only the two in-memory modules are loaded. No storage, host, or provider.
async function load(name) {
  const source = readFileSync(
    new URL('../lib/' + name + '.ts', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  return import(
    'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')
  );
}
const { createLibraryAnalysis } = await load('space-library-analysis');
const { analysisSample, analyzeSpace, loadAnalysisFile, verifyAnalysisFile } =
  await load('space-analysis');
const t = (key) => key;
const doc = (id, extra = {}) => ({
  id,
  name: 'README.md',
  origin: '本地导入',
  addedAt: 1,
  content: '这行原文只在资料库中出现。',
  ...extra,
});
const config = { endpoint: 'https://mock.invalid', model: 'mock' };
function session(documents, panes = []) {
  const reads = [],
    requests = [],
    editor = new Map(),
    abort = new AbortController();
  const state = createLibraryAnalysis(documents, panes, t, (id) => {
    reads.push(id);
    return editor.get(id);
  });
  const tools = {
    async status() {
      return { configured: true, config };
    },
    async request(input) {
      requests.push(input);
      return '【1】这行原文只在资料库中出现。';
    },
  };
  const pick = async (i = 0) =>
    analysisSample(
      await loadAnalysisFile(state.index, state.files[i], abort.signal),
    );
  const run = (...samples) =>
    analyzeSpace(
      state.index,
      samples,
      '找出共同点',
      config.endpoint + ' · ' + config.model,
      tools,
      abort.signal,
    );
  const verify = (sample) =>
    verifyAnalysisFile(state.index, sample.snapshot, abort.signal);
  return { ...state, reads, requests, editor, tools, abort, pick, run, verify };
}

test('current and pane order do not preselect or read anything; collisions and path-like IDs stay private', async () => {
  const left = doc('D:\\保密\\left.md', {
    filePath: 'D:\\保密\\left.md',
    displayName: 'D:\\保密\\left.md',
  });
  const right = doc('__proto__', { displayName: '右侧手记' });
  const docs = [
    doc('1'),
    doc('2', { name: 'readme.MD' }),
    doc('3', { name: 'C:\\保密\\README.md' }),
    right,
    left,
  ];
  const s = session(docs, [left.id, right.id]);
  assert.deepEqual(
    s.files.slice(0, 2).map((f) => f.label),
    ['左栏 · README.md', '右栏 · 右侧手记'],
  );
  assert.equal(
    new Set(s.files.map((f) => f.label.toLowerCase())).size,
    docs.length,
  );
  assert.deepEqual(
    s.files.map((f) => s.documentId(f.id)),
    [left.id, right.id, '1', '2', '3'],
  );
  assert.doesNotMatch(JSON.stringify(s.files), /保密|__proto__|[a-z]:/i);
  assert.deepEqual(s.reads, []);
  assert.deepEqual(s.requests, []);
  const single = session(docs, [right.id]);
  assert.equal(single.files[0].label, '当前文档 · 右侧手记');
  assert.equal(session(docs, [right.id, right.id]).files.length, docs.length);
  assert.ok((await s.index.read(left.id, left.id)).error);
  assert.ok((await s.index.read(s.files[0].id, s.files[1].id)).error);
  assert.deepEqual(s.reads, []);
});

test('hidden, unloaded, locked, non-Markdown and ambiguous IDs never yield text or a target', async () => {
  const blocked = [
    { libraryHidden: true },
    { unloaded: true },
    { missing: true },
    { locked: true },
    { pendingSave: {} },
    { structured: {} },
    { formatSource: {} },
    { recognition: {} },
    { fileKind: 'text' },
    { name: '秘密.txt' },
    { filePath: 'C:\\秘密\\wrong.pdf' },
  ].map((flags, i) =>
    Object.defineProperty(
      doc('deny' + i, { displayName: '秘密', ...flags }),
      'content',
      {
        get() {
          return assert.fail('ineligible content was read');
        },
      },
    ),
  );
  const s = session(
    [
      ...blocked,
      doc('duplicate'),
      doc('duplicate', { libraryHidden: true }),
      doc('allowed', { name: 'OK.markdown' }),
    ],
    ['deny0', 'allowed'],
  );
  assert.deepEqual(
    s.files.map((f) => f.label),
    ['右栏 · OK.markdown'],
  );
  for (const id of [...blocked.map((d) => d.id), 'duplicate']) {
    assert.equal(s.documentId(id), undefined);
    assert.equal((await s.index.read(id, id)).source, '');
  }
  assert.deepEqual(s.reads, []);
});

test('live editor wins over draft, draft over baseline, empty and busy edits never fall through', async () => {
  const s = session([
    doc('a', { draft: '已保留的草稿' }),
    doc('b', { draft: '' }),
  ]);
  assert.equal((await s.pick()).text, '已保留的草稿');
  s.editor.set('a', '即时编辑器快照');
  const sample = await s.pick();
  assert.equal(sample.text, '即时编辑器快照');
  assert.equal(sample.snapshot.draft, true);
  s.editor.set('a', '');
  await assert.rejects(s.pick(), /没有可发送/);
  await assert.rejects(s.pick(1), /没有可发送/);
  s.editor.set('a', null);
  await assert.rejects(s.pick(), /无法读取/);
  await assert.rejects(s.run(sample), /已变化/);
  assert.equal(s.requests.length, 0);
});

test('only the two manually chosen passages leave the picker; verified citations map to real library IDs', async () => {
  const left = doc('本地:左侧', {
    content: '无关的旧正文',
    draft: '# 草稿\r\nD:\\私密\\笔记.md\r\n这行原文只在资料库中出现。',
  });
  const right = doc('本地:右侧', { content: '第二篇的原文来自右栏。' });
  const s = session(
    [doc('other', { content: '没有选择我。' }), right, left],
    [left.id, right.id],
  );
  const a = await s.pick(0),
    b = await s.pick(1);
  assert.equal(s.requests.length, 0);
  const { citations } = await s.run(a, b);
  assert.equal(
    s.requests[0].text,
    '【1】\n# 草稿\n这行原文只在资料库中出现。\n\n【2】\n第二篇的原文来自右栏。',
  );
  assert.doesNotMatch(
    JSON.stringify(s.requests),
    /README|没有选择|本地:|私密|左栏 · |右栏 · |旧正文/,
  );
  assert.ok(!s.reads.includes('other'));
  assert.equal(citations.length, 1);
  await s.verify(a);
  assert.equal(s.documentId(citations[0].file.id), left.id);
  assert.equal(citations[0].ref.anchorLine, 3);
  assert.equal(citations[0].ref.quote, '这行原文只在资料库中出现。');
});

test('removal, replacement, relink, revoked access, or content changes invalidate a preview before sending', async () => {
  for (const change of [
    (docs) => docs.pop(),
    (docs) => {
      docs[0] = doc('a');
    },
    (docs) => {
      docs[0].filePath = 'D:\\other.md';
    },
    (docs) => {
      docs[0].association = { generation: 'v2' };
    },
    (docs) => {
      docs[0].id = 'replacement';
    },
    (docs) => {
      docs[0].libraryHidden = true;
    },
    (docs) => {
      docs[0].locked = true;
    },
    (docs) => {
      docs[0].unloaded = true;
    },
    (docs) => {
      docs[0].fileVersion = 'v2';
    },
    (docs) => {
      docs[0].draft = docs[0].content;
    },
    (docs) => {
      docs[0].content = '正文已变化';
    },
    (_, s) => s.editor.set('a', '新输入'),
  ]) {
    const docs = [doc('a')],
      s = session(docs),
      selected = await s.pick();
    change(docs, s);
    await assert.rejects(s.run(selected), /已变化/);
    assert.equal(s.requests.length, 0);
  }
});

test('rechecks after reply, before a jump, and after cancellation', async () => {
  const docs = [doc('a')],
    s = session(docs),
    a = await s.pick();
  s.tools.request = async () => {
    docs[0].libraryHidden = true;
    return '【1】这行原文只在资料库中出现。';
  };
  await assert.rejects(s.run(a), /已变化/);
  assert.equal(s.documentId(a.snapshot.id), undefined);
  const next = session([doc('b')]),
    b = await next.pick();
  const answer = await next.run(b);
  assert.equal(answer.citations.length, 1);
  next.editor.set('b', '改稿');
  await assert.rejects(next.verify(b), /已变化/);
  next.abort.abort();
  await assert.rejects(
    next.index.read(b.snapshot.id, b.snapshot.id, next.abort.signal),
    { name: 'AbortError' },
  );
});
