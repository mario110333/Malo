import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import ts from 'typescript';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-original-contract-'));
after(() => {
  const relative = path.relative(os.tmpdir(), root);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe temporary test path');
  fs.rmSync(root, { recursive: true, force: true });
});
for (const name of ['native-file-contract', 'native-files']) {
  const source = fs.readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace("'./native-file-contract'", "'./native-file-contract.mjs'");
  fs.writeFileSync(path.join(root, `${name}.mjs`), compiled);
}
const { requestNativeFile } = await import(pathToFileURL(path.join(root, 'native-files.mjs')));
const { isNativeFileResult, NATIVE_ORIGINAL_MAX_BYTES } = await import(pathToFileURL(path.join(root, 'native-file-contract.mjs')));
const version = 'a'.repeat(64);
function original(bytes = Buffer.from('%PDF-1.7\n'), extension = 'pdf', mediaType = 'application/pdf') {
  return { name: `source.${extension}`, filePath: `C:/original/source.${extension}`, byteVersion: version,
    byteLength: bytes.length, mediaType, base64: bytes.toString('base64') };
}
test('original read and pick require byte-only result fields and supported matching signatures', () => {
  const fixtures = [original(), original(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'png', 'image/png'),
    original(Buffer.from([255, 216, 255, 217]), 'jpeg', 'image/jpeg'), original(Buffer.from('RIFF1234WEBP'), 'webp', 'image/webp')];
  for (const operation of ['original-read', 'original-pick']) for (const fixture of fixtures) {
    assert.equal(isNativeFileResult(operation, fixture), true);
    for (const field of Object.keys(fixture)) {
      const missing = { ...fixture }; delete missing[field];
      assert.equal(isNativeFileResult(operation, missing), false, field);
    }
    assert.equal(isNativeFileResult(operation, { ...fixture, mediaType: 'text/plain' }), false);
    assert.equal(isNativeFileResult(operation, { ...fixture, base64: Buffer.alloc(fixture.byteLength).toString('base64') }), false);
  }
  assert.equal(isNativeFileResult('original-read', { ...original(), mediaType: 'image/png' }), false);
});
test('original protocol rejects malformed paths, versions and dishonest byte lengths', () => {
  const valid = original();
  for (const filePath of ['source.pdf', 'C:source.pdf', '/source.pdf', 'C:/original/source.pdf:stream',
    'C:/original/../source.pdf', 'C:/original/source.pdf\0', '\\\\?\\C:\\original\\source.pdf', 'C:/source.gif'])
    assert.equal(isNativeFileResult('original-read', { ...valid, filePath }), false, filePath);
  assert.equal(isNativeFileResult('original-read', { ...valid, filePath: '\\\\server\\share\\source.pdf' }), true);
  for (const byteVersion of ['', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)])
    assert.equal(isNativeFileResult('original-read', { ...valid, byteVersion }), false);
  for (const byteLength of [0, -1, valid.byteLength - 1, valid.byteLength + 1, 1.5, Number.NaN, NATIVE_ORIGINAL_MAX_BYTES + 1])
    assert.equal(isNativeFileResult('original-read', { ...valid, byteLength }), false);
  assert.equal(isNativeFileResult('original-read', { ...valid, name: 'other.pdf' }), false);
});
test('base64 validation is canonical, length bound and linear for multi-MiB payloads', () => {
  for (const fixture of [original(Buffer.from('%PDF-A!')), original(Buffer.from('%PDF-A!!'))]) {
    assert.equal(isNativeFileResult('original-read', fixture), true);
    const padding = fixture.base64.endsWith('==') ? 2 : 1;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const at = fixture.base64.length - padding - 1;
    const alternate = alphabet[alphabet.indexOf(fixture.base64[at]) + 1];
    assert.equal(isNativeFileResult('original-read', { ...fixture, base64: fixture.base64.slice(0, at) + alternate + fixture.base64.slice(at + 1) }), false);
    for (const base64 of [fixture.base64 + '=', fixture.base64.slice(0, -1), fixture.base64.replace('V', ' '), fixture.base64.replace('V', '_')])
      assert.equal(isNativeFileResult('original-read', { ...fixture, base64 }), false);
  }
  const bytes = Buffer.alloc(2 * 1024 * 1024); bytes.write('%PDF-');
  const large = original(bytes);
  assert.equal(isNativeFileResult('original-read', large), true);
  assert.equal(isNativeFileResult('original-read', { ...large, base64: large.base64.slice(0, -2) + '!=' }), false);
});
test('original stat keeps true empty/large sizes and nulls only for absent files', () => {
  const present = { filePath: 'C:/source.pdf', exists: true, byteVersion: version, byteLength: 0 };
  assert.equal(isNativeFileResult('original-stat', present), true);
  assert.equal(isNativeFileResult('original-stat', { ...present, byteLength: NATIVE_ORIGINAL_MAX_BYTES + 1 }), true);
  const missing = { filePath: 'C:/gone.pdf', exists: false, byteVersion: null, byteLength: null };
  assert.equal(isNativeFileResult('original-stat', missing), true);
  for (const altered of [{ ...missing, byteVersion: version }, { ...missing, byteLength: 0 }, { ...present, byteVersion: null }, { ...present, byteLength: null }])
    assert.equal(isNativeFileResult('original-stat', altered), false);
});
function bridge() {
  const listeners = new Set(); const sent = [];
  return { listeners, sent, postMessage(message) { sent.push(JSON.parse(message.slice(5))); },
    addEventListener(name, listener) { listeners.add(listener); }, removeEventListener(name, listener) { listeners.delete(listener); },
    emit(payload) { for (const listener of listeners) listener({ data: payload }); } };
}
for (const operation of ['original-stat', 'original-read']) {
  test(`${operation}: abort sends native cancellation, isolates neighbors and ignores late result`, async () => {
    const native = bridge(); const controller = new AbortController();
    const pending = requestNativeFile(native, { operation, path: 'C:/source.pdf', background: true }, controller.signal);
    const neighbor = requestNativeFile(native, { operation: 'original-stat', path: 'C:/neighbor.pdf' });
    controller.abort(); await assert.rejects(pending, error => error.code === 'cancelled');
    assert.equal(native.sent[2].operation, 'cancel-request');
    assert.equal(native.sent[2].targetRequestId, native.sent[0].requestId);
    native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: original() });
    assert.equal(native.listeners.size, 1);
    const result = { filePath: 'C:/neighbor.pdf', exists: false, byteVersion: null, byteLength: null };
    native.emit({ type: 'file-result', requestId: native.sent[1].requestId, ok: true, result });
    assert.deepEqual(await neighbor, result); assert.equal(native.listeners.size, 0);
  });
  test(`${operation}: background deadline rejects and cancels without retry`, async () => {
    const native = bridge(); const timers = []; const setTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay) => { const timer = setTimeout(callback, delay); timers.push({ callback, delay }); return timer; };
    let pending;
    try { pending = requestNativeFile(native, { operation, path: 'C:/source.pdf', background: true }); }
    finally { globalThis.setTimeout = setTimeout; }
    assert.equal(timers.length, 1); assert.equal(timers[0].delay, 10000);
    timers[0].callback(); await assert.rejects(pending, error => error.code === 'read-timeout');
    assert.equal(native.sent.length, 2); assert.equal(native.sent[1].operation, 'cancel-request');
    assert.equal(native.listeners.size, 0);
  });
}
test('picker cancellation returns no result and an untyped abort cannot abandon its system dialog', async () => {
  const native = bridge(); const controller = new AbortController();
  const pending = requestNativeFile(native, { operation: 'original-pick' }, controller.signal);
  controller.abort(); assert.equal(native.listeners.size, 1); assert.equal(native.sent.length, 1);
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: false, error: { code: 'cancelled' } });
  await assert.rejects(pending, error => error.code === 'cancelled'); assert.equal(native.listeners.size, 0);
});
