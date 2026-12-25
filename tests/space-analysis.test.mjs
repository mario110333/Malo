import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// The analysis module only imports types. Every read and model call below is
// supplied by this test; no preferences, provider transport or host are loaded.
const source = readFileSync(
  new URL('../lib/space-analysis.ts', import.meta.url),
  'utf8',
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const {
  analysisSample,
  analysisCitations,
  analyzeSpace,
  loadAnalysisFile,
  verifyAnalysisFile,
  SPACE_ANALYSIS_FILES,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')
);

const a = { id: 'D:\\秘密\\a.md', label: '仅本地A' },
  b = { id: 'D:\\秘密\\b.md', label: '仅本地B' };
const sentence = '关闭阅读后回到原来的空间位置。';
const first = '# 范围\r\n\r\n恢复规则。' + sentence + '\r\n结束。';
const second = '没有直接链接，镜头仍保持原位。';
const config = { endpoint: 'https://mock.invalid', model: 'mock' };
const service = config.endpoint + ' · ' + config.model;

function createMock() {
  const files = new Map([
    [a.id, { source: first, version: 'v1' }],
    [b.id, { source: second, draft: true }],
  ]);
  const requests = [],
    reads = [];
  const controller = new AbortController();
  const index = {
    async read(from, path, signal) {
      assert.equal(from, path);
      assert.equal(signal, controller.signal);
      reads.push(path);
      return { path, ...files.get(path) };
    },
  };
  const tools = {
    async status() {
      return { configured: true, config };
    },
    async request(input, signal) {
      assert.equal(signal, controller.signal);
      requests.push(input);
      return '两段都说到恢复位置。\n【1】' + sentence + '\n【2】' + second;
    },
  };
  const load = async (file) =>
    analysisSample(await loadAnalysisFile(index, file, controller.signal));
  const run = (samples, q = '这两篇有何共同点？') =>
    analyzeSpace(index, samples, q, service, tools, controller.signal);
  return { files, index, controller, tools, requests, reads, load, run };
}

test('explicit two-file send includes only the numbered preview and the question; local citations keep the whole source line', async () => {
  const m = createMock();
  const samples = [await m.load(a), await m.load(b)];
  assert.equal(m.requests.length, 0);
  assert.equal(samples[1].snapshot.draft, true);
  const result = await m.run(samples);
  assert.equal(m.requests.length, 1);
  const input = m.requests[0];
  assert.equal(
    input.text,
    '【1】\n' + first.replaceAll('\r\n', '\n') + '\n\n【2】\n' + second,
  );
  assert.equal(input.action, 'explain');
  assert.equal(input.scope, 'document');
  assert.match(input.documentInstruction, /这两篇有何共同点/);
  assert.ok(!JSON.stringify(input).includes('秘密'));
  assert.ok(!JSON.stringify(input).includes('仅本地'));
  assert.deepEqual(m.reads, [a.id, b.id, a.id, b.id, a.id, b.id]);
  assert.equal(result.citations.length, 2);
  const citation = result.citations[0];
  assert.equal(citation.file.id, a.id);
  assert.equal(citation.ref.anchorLine, 3);
  assert.equal(citation.ref.quote, '恢复规则。' + sentence);
  assert.equal(citation.ref.passage, sentence);
});

test('long document window boundaries are visible; outside or tampered material cannot be cited or submitted', async () => {
  const m = createMock();
  m.files.set(a.id, { source: 'x'.repeat(9999) + '😀\r\n' + sentence });
  const head = await m.load(a);
  assert.equal(head.truncated, true);
  assert.equal(head.end, 1);
  assert.equal(head.text.length, 9999);
  assert.equal(analysisCitations('【1】' + sentence, [head]).length, 0);
  const tail = analysisSample(head.snapshot, 2);
  assert.equal(tail.text, sentence);
  assert.equal(tail.start, 2);
  assert.equal(
    analysisCitations('【1】' + sentence, [tail])[0].ref.anchorLine,
    2,
  );
  await assert.rejects(m.run([{ ...tail, text: '未经预览的内容' }]));
  await assert.rejects(m.run(Array(SPACE_ANALYSIS_FILES + 1).fill(tail)));
  await assert.rejects(m.run([]));
  await assert.rejects(m.run([tail], '   '));
  assert.equal(m.requests.length, 0);
});

test('Windows absolute paths are omitted in the actual preview and payload', async () => {
  const m = createMock();
  const lines = [
    'D:\\本机\\草稿.md',
    'file:///D:/private.md',
    '[参见](D%3A%2Fprivate.md)',
    '\\\\server\\share\\folder',
    '资料见 https://example.invalid/read',
  ];
  m.files.set(a.id, { source: lines.join('\n') });
  const sample = await m.load(a);
  assert.equal(sample.skipped, 4);
  assert.equal(sample.truncated, true);
  assert.equal(sample.text, lines[4]);
  await assert.rejects(m.run([sample], 'D:\\秘密\\a.md'));
  await m.run([sample]);
  assert.equal(m.requests[0].text, '【1】\n' + lines[4]);
});

test('an ambiguous, invented, misassigned or malicious quote cannot navigate', async () => {
  const m = createMock();
  m.files.set(a.id, {
    source: sentence + '\r\n重复的原句必须拒绝。\r\n重复的原句必须拒绝。',
  });
  const selected = [await m.load(a), await m.load(b)];
  const response = [
    '【1】重复的原句必须拒绝。',
    '【8】' + sentence,
    '【2】' + sentence,
    '【1】完全虚构的原文。',
    '【1】file:///C:/outside.exe',
    '【1】' + sentence,
    '【1】' + sentence,
  ].join('\n');
  const verified = analysisCitations(response, selected);
  assert.equal(verified.length, 1);
  assert.equal(verified[0].file.id, a.id);
  assert.equal(verified[0].ref.href, '');
});

test('file changes, access loss, and draft changes block sending even when names match', async () => {
  for (const replacement of [
    { source: first, version: 'v2' },
    { source: first, version: 'v1', draft: true },
    { source: '已替换', version: 'v1' },
    { error: 'outside-scope' },
  ]) {
    const m = createMock(),
      sample = await m.load(a);
    m.files.set(a.id, replacement);
    await assert.rejects(m.run([sample]), /已变化/);
    assert.equal(m.requests.length, 0);
  }
});

test('wrong provider, model or missing credentials block sending', async () => {
  for (const state of [
    { configured: false, config: null },
    { configured: true, config: { ...config, model: 'other' } },
    {
      configured: true,
      config: { ...config, endpoint: 'https://other.invalid' },
    },
  ]) {
    const m = createMock(),
      sample = await m.load(a);
    m.tools.status = async () => state;
    await assert.rejects(m.run([sample]), /服务已变化/);
    assert.equal(m.requests.length, 0);
  }
});

test('abort during verification and late model replies cannot publish stale results', async () => {
  const m = createMock(),
    sample = await m.load(a);
  m.tools.status = async () => {
    m.controller.abort();
    return { configured: true, config };
  };
  await assert.rejects(m.run([sample]), { name: 'AbortError' });
  assert.equal(m.requests.length, 0);
  const late = createMock(),
    chosen = await late.load(b);
  late.tools.request = async () => {
    late.controller.abort();
    return '已失效的返回';
  };
  await assert.rejects(late.run([chosen]), { name: 'AbortError' });
});

test('after a response, documents and service are checked again; stale citation clicks are refused', async () => {
  const m = createMock(),
    sample = await m.load(a);
  m.tools.request = async () => {
    m.files.set(a.id, { error: 'outside-scope' });
    return '【1】' + sentence;
  };
  await assert.rejects(m.run([sample]), /已变化/);
  const changed = createMock(),
    pick = await changed.load(a);
  changed.tools.request = async () => {
    changed.tools.status = async () => ({ configured: false, config: null });
    return '【1】' + sentence;
  };
  await assert.rejects(changed.run([pick]), /服务已变化/);
  const click = createMock(),
    good = await click.load(a);
  await click.run([good]);
  click.files.set(a.id, { source: first, version: 'new' });
  await assert.rejects(
    verifyAnalysisFile(click.index, good.snapshot, click.controller.signal),
    /已变化/,
  );
});

test('empty and inaccessible files cannot be submitted', async () => {
  const m = createMock();
  m.files.set(a.id, { source: '\t  \n' });
  await assert.rejects(m.load(a), /没有可发送/);
  m.files.set(a.id, { error: 'outside-scope' });
  await assert.rejects(m.load(a), /无法读取/);
  assert.equal(m.requests.length, 0);
});
