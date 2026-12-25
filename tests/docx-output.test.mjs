import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-docx-output-'));
after(() => { const relative = path.relative(os.tmpdir(), directory); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)); fs.rmSync(directory, { recursive: true, force: true }); });
for (const name of ['native-output-contract', 'native-output', 'binary-output']) {
  const source = fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replaceAll("'./native-output-contract'", "'./native-output-contract.mjs'").replaceAll("'./native-output'", "'./native-output.mjs'").replaceAll("'./binary-output'", "'./binary-output.mjs'");
  fs.writeFileSync(path.join(directory, name + '.mjs'), output);
}
const { saveBinaryOutput } = await import(pathToFileURL(path.join(directory, 'binary-output.mjs')));
const saveDocx = (...args) => saveBinaryOutput(...args, 'docx');
const { beginNativeOutputClose } = await import(pathToFileURL(path.join(directory, 'native-output.mjs')));
const { OUTPUT_OPERATIONS, OUTPUT_LIMITS } = await import(pathToFileURL(path.join(directory, 'native-output-contract.mjs')));
const bytes = Uint8Array.from({ length: 300000 }, (_, index) => index % 251);
const artifact = { bytes: new Blob([bytes]), byteLength: bytes.length, byteVersion: createHash('sha256').update(bytes).digest('hex') };
const snapshot = { key: 'fixed-snapshot', input: { doc: { id: 'right-document', name: '原稿.md', association: { draftSource: { filePath: 'D:/old/source.md' } } }, context: { sourcePath: 'D:/new/source.md', side: 'right' } }, resources: [{ source: 'https://moon-file.local/image?path=D%3A%2Fold%2Fblue.svg' }] };

function host(options = {}) {
  const listeners = new Set(), requests = [], chunks = [];
  let context, offset = 0, receipt;
  const bridge = {
    requests, chunks,
    addEventListener: (_, callback) => listeners.add(callback),
    removeEventListener: (_, callback) => listeners.delete(callback),
    postMessage(wire) {
      assert.ok(wire.startsWith('output:')); const request = JSON.parse(wire.slice(7)); requests.push(request);
      const reply = result => queueMicrotask(() => { for (const callback of listeners) callback({ data: { type: 'output-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: 'docx-host', ok: true, result } }); });
      if (request.operation === 'capabilities') { options.onCapabilities?.(); reply({ protocol: 1, hostSessionId: 'docx-host', operations: [...OUTPUT_OPERATIONS], formats: options.formats ?? ['docx'], ...OUTPUT_LIMITS }); }
      if (request.operation === 'begin') { context = request.context; reply({ uploadToken: 'upload', nextOffset: 0, context }); }
      if (request.operation === 'write') { assert.equal(request.offset, offset); const chunk = Buffer.from(request.base64, 'base64'); chunks.push(chunk); offset += chunk.length; options.afterWrite?.(); reply({ uploadToken: 'upload', nextOffset: offset }); }
      if (request.operation === 'seal') reply({ artifactId: 'actual-artifact', context, format: context.format, byteLength: context.byteLength, byteVersion: context.byteVersion });
      if (request.operation === 'commit') {
        receipt = { artifactId: request.artifactId, snapshotKey: request.snapshotKey, commitKey: request.commitKey, byteLength: context.byteLength, byteVersion: options.badHash ? '0'.repeat(64) : context.byteVersion, phase: 'terminal', outcome: options.cancelled ? 'not-committed' : 'committed', code: options.cancelled ? 'cancelled' : null, outputPath: options.cancelled ? null : 'D:/copy.' + context.format };
        options.onCommit?.(); setTimeout(() => reply(receipt), 1);
      }
      if (request.operation === 'status') reply(receipt);
      if (request.operation === 'cancel') reply({ taskId: request.taskId, epoch: request.epoch, cancelled: true });
      if (request.operation === 'release') reply({ artifactId: request.artifactId, released: true });
    },
  };
  return bridge;
}

test('DOCX save transmits the exact bytes and fixed side and protects all captured sources', async () => {
  const bridge = host();
  const result = await saveDocx(bridge, artifact, snapshot, () => ['D:/other.md'], new AbortController().signal, () => true);
  assert.equal(result.outcome, 'committed'); assert.deepEqual(Buffer.concat(bridge.chunks), Buffer.from(bytes));
  assert.equal(bridge.requests.find(request => request.operation === 'begin').context.side, 'right');
  assert.deepEqual(bridge.requests.find(request => request.operation === 'commit').sourcePaths, ['D:/new/source.md', 'D:/old/source.md', 'D:/old/blue.svg']);
  assert.equal(bridge.requests.filter(request => request.operation === 'commit').length, 1);
});
test('a source that changes during upload cancels without opening a save intent', async () => {
  let current = true; const bridge = host({ afterWrite: () => { current = false; } });
  await assert.rejects(saveDocx(bridge, artifact, snapshot, () => [], new AbortController().signal, () => current), /export-source-stale/);
  assert.equal(bridge.requests.some(request => request.operation === 'commit'), false); assert.equal(bridge.requests.some(request => request.operation === 'cancel'), true);
});
test('accepted DOCX commits retain their receipt through abort and the close barrier', async () => {
  const controller = new AbortController(); let close;
  const bridge = host({ onCommit: () => { controller.abort(); close = beginNativeOutputClose(bridge); } });
  const result = await saveDocx(bridge, artifact, snapshot, () => [], controller.signal, () => true);
  assert.equal(result.outcome, 'committed'); await close.flush(); close.release();
  assert.equal(bridge.requests.filter(request => request.operation === 'commit').length, 1);
});
test('a mismatched commit digest is unknown and is checked without re-sending the write', async () => {
  const bridge = host({ badHash: true });
  await assert.rejects(saveDocx(bridge, artifact, snapshot, () => [], new AbortController().signal, () => true), error => error.code === 'output-artifact-mismatch' && error.outcome === 'unknown');
  assert.equal(bridge.requests.filter(request => request.operation === 'commit').length, 1); assert.equal(bridge.requests.filter(request => request.operation === 'status').length, 1);
});
test('system cancellation retains the artifact and returns a non-commit receipt', async () => {
  const bridge = host({ cancelled: true }); const result = await saveDocx(bridge, artifact, snapshot, () => [], new AbortController().signal, () => true);
  assert.equal(result.outcome, 'not-committed'); assert.equal(result.code, 'cancelled'); assert.equal(artifact.bytes.size, 300000);
});
test('structured DOCX protects every linked original path without changing library draft identity', async () => {
  const structured = structuredClone(snapshot);
  structured.input.doc.structured = { id: 'draft-id', revision: 7, working: { content: { blocks: [{ id: 'human', text: '唯一人工修改' }] } } };
  structured.input.doc.sourceLinks = [{ path: 'D:/originals/scan.pdf' }, { path: 'D:/old/scan.pdf', status: 'missing' }];
  const before = JSON.stringify(structured.input.doc), bridge = host({ cancelled: true });
  const result = await saveDocx(bridge, artifact, structured, () => [], new AbortController().signal, () => true);
  assert.equal(result.outcome, 'not-committed'); assert.equal(JSON.stringify(structured.input.doc), before);
  assert.deepEqual(bridge.requests.find(request => request.operation === 'commit').sourcePaths, ['D:/new/source.md', 'D:/old/source.md', 'D:/originals/scan.pdf', 'D:/old/scan.pdf', 'D:/old/blue.svg']);
});

test('EPUB reuses the same exact-byte commit, source protection and receipt without a second writer', async () => {
  const bridge = host({ formats: ['docx', 'epub'] });
  const result = await saveBinaryOutput(bridge, artifact, snapshot, () => ['D:/other.md'], new AbortController().signal, () => true, 'epub');
  assert.equal(result.outcome, 'committed'); assert.equal(result.outputPath, 'D:/copy.epub');
  assert.deepEqual(Buffer.concat(bridge.chunks), Buffer.from(bytes));
  assert.equal(bridge.requests.find(request => request.operation === 'begin').context.format, 'epub');
  assert.equal(bridge.requests.find(request => request.operation === 'commit').suggestedName, '原稿.epub');
  assert.equal(bridge.requests.filter(request => request.operation === 'commit').length, 1);
});

test('an old DOCX-only host rejects EPUB before upload or picker admission', async () => {
  const bridge = host();
  await assert.rejects(saveBinaryOutput(bridge, artifact, snapshot, () => [], new AbortController().signal, () => true, 'epub'), error => error.code === 'output-unsupported-format' && error.outcome === undefined);
  assert.deepEqual(bridge.requests.map(request => request.operation), ['capabilities']);
});

test('CSV uses the same exact-byte writer with captured minimal sources and latest occupied paths', async () => {
  const csv = Buffer.from('\uFEFF"姓名","值"\r\n"中文","固定原件出处"\r\n', 'utf8');
  const csvArtifact = { bytes: new Blob([csv], { type: 'text/csv;charset=utf-8' }), byteLength: csv.length, byteVersion: createHash('sha256').update(csv).digest('hex') };
  const source = { key: 'csv-source-and-payload-sha', input: { doc: { id: 'csv-source', name: '核对.csv', sourceLinks: [{ path: 'D:/retained/original.pdf' }] },
    context: { side: 'single', sourcePath: 'D:/original.pdf' } }, resources: [] };
  let occupied = ['D:/old-open.md'];
  const bridge = host({ formats: ['docx', 'csv'], onCapabilities: () => {
    source.key = 'later-key'; source.input.doc.id = 'later-document'; source.input.doc.name = 'later-name.md';
    source.input.context.sourcePath = 'D:/later.pdf'; source.input.doc.sourceLinks[0].path = 'D:/later-link.pdf';
    csvArtifact.bytes = new Blob(['changed']); csvArtifact.byteVersion = '0'.repeat(64); csvArtifact.byteLength = 7;
    occupied = ['D:/opened-later.md'];
  } });
  const result = await saveBinaryOutput(bridge, csvArtifact, source, () => occupied, new AbortController().signal, () => true, 'csv');
  assert.equal(result.outcome, 'committed'); assert.equal(result.outputPath, 'D:/copy.csv');
  assert.deepEqual(Buffer.concat(bridge.chunks), csv);
  const begin = bridge.requests.find(request => request.operation === 'begin'), commit = bridge.requests.find(request => request.operation === 'commit');
  assert.equal(begin.context.documentId, 'csv-source'); assert.equal(begin.context.format, 'csv');
  assert.equal(commit.snapshotKey, 'csv-source-and-payload-sha'); assert.equal(commit.suggestedName, '核对.csv');
  assert.deepEqual(commit.sourcePaths, ['D:/original.pdf', 'D:/retained/original.pdf']);
  assert.deepEqual(commit.occupiedPaths, ['D:/opened-later.md']);
  assert.equal(bridge.requests.filter(request => request.operation === 'commit').length, 1);
});

test('a host without CSV refuses before beginning upload and does not fall back to Markdown', async () => {
  const bridge = host({ formats: ['docx', 'epub'] });
  await assert.rejects(saveBinaryOutput(bridge, artifact, snapshot, () => [], new AbortController().signal, () => true, 'csv'), error => error.code === 'output-unsupported-format');
  assert.deepEqual(bridge.requests.map(request => request.operation), ['capabilities']);
});
