import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-reviewed-csv-'));
after(() => {
  const relative = path.relative(os.tmpdir(), directory);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  fs.rmSync(directory, { recursive: true, force: true });
});
const modules = ['selection-ai-file-output', 'binary-output', 'native-output', 'native-output-contract', 'structured-draft-store', 'document-intelligence'];
for (const name of modules) {
  const source = fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8');
  let output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const dependency of modules) output = output.replaceAll("'./" + dependency + "'", "'./" + dependency + ".mjs'");
  fs.writeFileSync(path.join(directory, name + '.mjs'), output);
}
const { saveReviewedCsv } = await import(pathToFileURL(path.join(directory, 'selection-ai-file-output.mjs')));
const { OUTPUT_OPERATIONS, OUTPUT_LIMITS } = await import(pathToFileURL(path.join(directory, 'native-output-contract.mjs')));
const csv = fs.readFileSync(new URL('../output/2026-11-13-selection-ai-evidence/reviewed-original.csv', import.meta.url), 'utf8');
const document = () => ({ id: 'original-doc', name: '真实来源.pdf', filePath: 'D:/资料/original.pdf',
  association: { draftSource: { filePath: 'D:/资料/人工稿.md' } }, sourceLinks: [{ path: 'D:/资料/历史原件.pdf' }] });
const input = (overrides = {}) => ({ request: { task: 'extract-fields', evidence: { materials: [{ documentId: 'original-doc' }] } },
  csv, checkedCount: 1, signal: new AbortController().signal, current: () => true, onNativeStart: () => {}, ...overrides });

function host(options = {}) {
  const listeners = new Set(), requests = [], chunks = [];
  let context, offset = 0;
  return {
    requests, chunks,
    addEventListener: (_, callback) => listeners.add(callback),
    removeEventListener: (_, callback) => listeners.delete(callback),
    postMessage(wire) {
      assert.ok(wire.startsWith('output:'));
      const request = JSON.parse(wire.slice(7)); requests.push(request);
      const reply = result => queueMicrotask(() => { for (const callback of listeners) callback({ data: { type: 'output-result', protocol: 1,
        requestId: request.requestId, operation: request.operation, hostSessionId: 'csv-test-host', ok: true, result } }); });
      if (request.operation === 'capabilities') {
        options.onCapabilities?.(); reply({ protocol: 1, hostSessionId: 'csv-test-host', operations: [...OUTPUT_OPERATIONS], formats: options.formats ?? ['csv'], ...OUTPUT_LIMITS });
      }
      if (request.operation === 'begin') { context = request.context; reply({ uploadToken: 'csv-upload', nextOffset: 0, context }); }
      if (request.operation === 'write') {
        assert.equal(request.offset, offset); const chunk = Buffer.from(request.base64, 'base64'); chunks.push(chunk); offset += chunk.length;
        options.afterWrite?.(); reply({ uploadToken: 'csv-upload', nextOffset: offset });
      }
      if (request.operation === 'seal') reply({ artifactId: 'csv-artifact', context, format: context.format, byteLength: context.byteLength, byteVersion: context.byteVersion });
      if (request.operation === 'commit') reply({ artifactId: request.artifactId, snapshotKey: request.snapshotKey, commitKey: request.commitKey,
        byteLength: context.byteLength, byteVersion: context.byteVersion, phase: options.phase ?? 'terminal', outcome: options.outcome ?? 'committed',
        code: options.code ?? null, outputPath: options.outcome === 'not-committed' ? null : 'D:/输出/已核对提取结果.csv', recoveryPath: options.recoveryPath ?? null });
      if (request.operation === 'cancel') reply({ taskId: request.taskId, epoch: request.epoch, cancelled: true });
      if (request.operation === 'release') reply({ artifactId: request.artifactId, released: true });
    },
  };
}

test('reviewed original CSV saves the real artifact byte-for-byte with fixed source identity and latest occupied paths', async () => {
  const doc = document(); let occupied = ['D:/早先.md'], started = 0;
  const bridge = host({ onCapabilities: () => { doc.id = 'late-doc'; doc.filePath = 'D:/late.pdf'; doc.sourceLinks[0].path = 'D:/late-link.pdf'; occupied = ['D:/新打开.md']; } });
  assert.equal(typeof saveReviewedCsv, 'function');
  assert.equal(await saveReviewedCsv(input({ onNativeStart: () => started++ }), { bridge, document: doc, occupiedPaths: () => occupied }), 'saved');
  const bytes = Buffer.concat(bridge.chunks), begin = bridge.requests.find(item => item.operation === 'begin'), commit = bridge.requests.find(item => item.operation === 'commit');
  assert.deepEqual(bytes, Buffer.from(csv)); assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
  assert.equal(begin.context.byteLength, bytes.length); assert.equal(begin.context.byteVersion, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(begin.context.documentId, 'original-doc'); assert.equal(begin.context.format, 'csv');
  assert.equal(commit.suggestedName, '已核对提取结果.csv');
  assert.deepEqual(commit.sourcePaths, ['D:/资料/original.pdf', 'D:/资料/人工稿.md', 'D:/资料/历史原件.pdf']);
  assert.deepEqual(commit.occupiedPaths, ['D:/新打开.md']); assert.equal(started, 1);
});

test('an older host is rejected before upload and never receives a Markdown fallback', async () => {
  const bridge = host({ formats: ['docx', 'epub'] });
  await assert.rejects(saveReviewedCsv(input(), { bridge, document: document(), occupiedPaths: () => [] }), /csv-native-unavailable/u);
  assert.deepEqual(bridge.requests.map(item => item.operation), ['capabilities']); assert.equal(bridge.chunks.length, 0);
});

test('empty review and stale or cancelled preparation do not start a native operation', async () => {
  for (const value of [input({ checkedCount: 0 }), input({ current: () => false }), input({ signal: AbortSignal.abort() })]) {
    const bridge = host();
    await assert.rejects(saveReviewedCsv(value, { bridge, document: document(), occupiedPaths: () => [] }));
    assert.equal(bridge.requests.length, 0);
  }
});

test('a source removed during upload cancels before opening the native chooser', async () => {
  let current = true; const bridge = host({ afterWrite: () => { current = false; } });
  await assert.rejects(saveReviewedCsv(input({ current: () => current }), { bridge, document: document(), occupiedPaths: () => [] }), /extraction-evidence-stale/u);
  assert.equal(bridge.requests.some(item => item.operation === 'commit'), false);
  assert.equal(bridge.requests.some(item => item.operation === 'cancel'), true);
});

test('native cancellation is distinct from failure and recovery outcomes require review without a second write', async () => {
  const save = async options => {
    const bridge = host(options), result = await saveReviewedCsv(input(), { bridge, document: document(), occupiedPaths: () => [] });
    assert.equal(bridge.requests.filter(item => item.operation === 'commit').length, 1); return result;
  };
  assert.equal(await save({ outcome: 'not-committed', code: 'cancelled' }), 'cancelled');
  const bridge = host({ outcome: 'not-committed', code: 'output-target-in-use' });
  await assert.rejects(saveReviewedCsv(input(), { bridge, document: document(), occupiedPaths: () => [] }), /csv-not-committed/u);
  for (const outcome of ['committed-with-recovery', 'committed-unverified', 'unknown']) {
    assert.deepEqual(await save({ outcome, recoveryPath: 'D:/输出/recovery.csv' }), { outcome: 'review-required',
      outputPath: 'D:/输出/已核对提取结果.csv', recoveryPath: 'D:/输出/recovery.csv' });
  }
});
