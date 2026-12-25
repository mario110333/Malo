import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';

function moduleUrl(name, dependencies = {}) {
  const source = readFileSync(
    new URL('../lib/' + name + '.ts', import.meta.url),
    'utf8',
  );
  let js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  for (const [file, url] of Object.entries(dependencies)) {
    js = js.replace("'./" + file + "'", "'" + url + "'");
  }
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
}
const contract = moduleUrl('native-file-contract');
const files = moduleUrl('native-files', { 'native-file-contract': contract });
const { isNativeFileResult } = await import(contract);
const { requestNativeFile } = await import(files);
const {
  readSpaceLinks,
  chooseSpaceRoot,
  listSpaceRoots,
  finishSpaceListing,
  clearSpaceRoots,
} = await import(moduleUrl('space-native', { 'native-files': files }));

function transport() {
  const listeners = new Set(),
    sent = [];
  return {
    listeners,
    sent,
    postMessage(message) {
      sent.push(JSON.parse(message.slice(5)));
    },
    addEventListener(_name, fn) {
      listeners.add(fn);
    },
    removeEventListener(_name, fn) {
      listeners.delete(fn);
    },
    reply(index, result) {
      for (const listener of listeners)
        listener({
          data: {
            type: 'file-result',
            requestId: sent[index].requestId,
            ok: true,
            result,
          },
        });
    },
  };
}
const entry = 'C:\\book\\index.md',
  folder = 'D:\\另一个目录',
  path = folder + '\\a #%25.md';
const item = {
  path,
  content: '段落',
  version: 'a'.repeat(64),
  fragment: '标题',
};
const listing = { roots: [folder], paths: [path], skipped: 1, limited: false };

test('space protocol validates finite Markdown-only payloads and explicit coverage', () => {
  for (const [operation, result] of Object.entries({
    'space-read': { files: [item, { path: '', error: 'batch-limit' }] },
    'space-folder': { root: null },
    'space-list': listing,
    'space-open': { filePath: path },
    'space-clear': { cleared: true },
  })) {
    assert(isNativeFileResult(operation, result));
    for (const field of Object.keys(result)) {
      const missing = { ...result };
      delete missing[field];
      assert(!isNativeFileResult(operation, missing));
    }
  }
  for (const filePath of [
    'C:\\books\\..\\x.md',
    '\\\\remote\\x.md',
    'file:///x.md',
    'D:\\a.txt',
    'D:\\x:y.md',
  ]) {
    assert(!isNativeFileResult('space-open', { filePath }));
    assert(
      !isNativeFileResult('space-list', { ...listing, paths: [filePath] }),
    );
  }
  for (const updates of [
    { limited: 0 },
    { skipped: -1 },
    { roots: ['C:\\'] },
    { paths: Array(1025).fill(path) },
    { next: '' },
    { inaccessible: -1 },
  ]) {
    assert(!isNativeFileResult('space-list', { ...listing, ...updates }));
  }
  for (const batch of [
    [],
    Array(17).fill(item),
    [{ ...item, error: 'outside-scope' }],
    [{ ...item, version: 'stale' }],
    [{ ...item, content: 'a'.repeat(2097153) }],
  ]) {
    assert(!isNativeFileResult('space-read', { files: batch }));
  }
});

test('folder pages are scoped to a single scan, cancellable and consumed once', async () => {
  const b = transport(),
    c = new AbortController();
  const next = '1'.repeat(32);
  const more = () =>
    finishSpaceListing({ ...listing, next }, b, entry, c.signal);
  const result = more();
  assert.equal(b.sent[0].spaceCursor, next);
  b.reply(0, { ...listing, paths: [entry], next: null, skipped: 2 });
  const all = await result;
  assert.deepEqual(all.paths, [entry, path]);
  assert.equal(all.skipped, 2);
  for (const bad of [{ next }, { roots: [] }]) {
    const pending = more();
    b.reply(b.sent.length - 1, { ...listing, ...bad });
    await assert.rejects(pending, { code: 'invalid-result' });
  }
  const last = more();
  c.abort();
  await assert.rejects(last, { code: 'cancelled' });
  assert.equal(b.listeners.size, 0);
});

test('picker, fresh listing and revocation stay separate from explicit opening', async () => {
  const b = transport();
  const picker = chooseSpaceRoot(b, entry);
  b.reply(0, { root: null });
  assert.equal(await picker, null);
  const picked = chooseSpaceRoot(b, entry);
  b.reply(1, { root: folder });
  assert.equal(await picked, folder);
  const search = listSpaceRoots(b, entry, new AbortController().signal);
  b.reply(2, listing);
  assert.deepEqual(await search, listing);
  const clear = clearSpaceRoots(b, entry);
  b.reply(3, { cleared: true });
  await clear;
  const opening = requestNativeFile(b, {
    operation: 'space-open',
    path: entry,
    sourcePath: path,
  });
  b.reply(4, { filePath: path });
  assert.deepEqual(await opening, { filePath: path });
  assert.deepEqual(
    b.sent.map((r) => r.operation),
    ['space-folder', 'space-folder', 'space-list', 'space-clear', 'space-open'],
  );
  assert(b.sent.every((r) => r.path === entry));
  assert.equal(b.listeners.size, 0);
});

test('aborted listing cancels only that request, late result cannot substitute preview', async () => {
  const b = transport(),
    controller = new AbortController();
  const listingPromise = listSpaceRoots(b, entry, controller.signal);
  const read = readSpaceLinks(b, entry, entry, [path]);
  controller.abort();
  await assert.rejects(listingPromise, { code: 'cancelled' });
  assert.equal(b.sent[2].operation, 'cancel-request');
  assert.equal(b.sent[2].targetRequestId, b.sent[0].requestId);
  b.reply(0, listing);
  assert.equal(b.listeners.size, 1);
  b.reply(1, { files: [item] });
  assert.deepEqual(await read, [item]);
  assert.equal(b.listeners.size, 0);
});

test('partial batches retry only their unfinished tail and preserve escaped names', async () => {
  const b = transport();
  const read = readSpaceLinks(b, entry, entry, [path, 'other.md']);
  assert.match(b.sent[0].links[0], /a%20%23%2525\.md$/);
  b.reply(0, { files: [item, { path: '', error: 'batch-limit' }] });
  await Promise.resolve();
  assert.deepEqual(b.sent[1].links, ['other.md']);
  const missing = { path: 'C:\\book\\other.md', error: 'not-found' };
  b.reply(1, { files: [missing] });
  assert.deepEqual(await read, [item, missing]);
  const bad = readSpaceLinks(b, entry, entry, [path]);
  b.reply(2, { files: [{ path: '', error: 'batch-limit' }] });
  await assert.rejects(bad, { code: 'invalid-result' });
  assert.equal(b.listeners.size, 0);
});
