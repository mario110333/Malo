import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const fixtureKey = 'malo-native-fixture-key';
export const fixtureModel = 'malo-native-fixture';
export const fixtureSelections = ['相同文本😀。', 'Native selection only 😀.'];
export const fixtureResults = {
  explain: '合成解释：此结果仅用于验证原生选区链路。',
  translate: 'Synthetic translation for the selected text.',
  summarize: '合成概括：只覆盖选中的句子。',
  polish: '改写后的文字😀。',
  rewrite: '改写后的文字😀。',
};
const actionMarkers = {
  explain: '用通俗的简体中文', translate: '将非中文原文译为简体中文', summarize: '只用简体中文给出严格短摘要',
  polish: '在原语言中轻度润色', rewrite: '为第一次阅读此文的人重新写一版',
};
const modes = new Set(['success', 'hold', 'reject', 'disconnect']);
const json = (response, status, value) => {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), Connection: 'close' });
  response.end(body);
};
async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('fixture-request-too-large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// A fixture for the actual Windows bridge, not a browser proxy or a model-quality oracle.
// Only the two published synthetic selections and the fake credential are accepted.
export async function startSyntheticProvider({ evidenceRoot, port = 0, idleTimeoutMs = 30 * 60 * 1000 } = {}) {
  if (evidenceRoot) await mkdir(evidenceRoot, { recursive: true });
  const records = [];
  const held = new Map();
  const sockets = new Set();
  let next = { mode: 'success' };
  let sequence = 0;
  let stopped = false;
  let persisted = Promise.resolve();
  let idle;
  const persist = () => {
    if (evidenceRoot) {
      const snapshot = JSON.stringify({ fixture: true, records }, null, 2) + '\n';
      persisted = persisted.then(() => writeFile(resolve(evidenceRoot, 'requests.json'), snapshot));
    }
    return persisted;
  };
  const finish = (response, record) => {
    if (response.destroyed || response.writableEnded) return;
    record.outcome = 'responded';
    json(response, 200, { choices: [{ message: { role: 'assistant', content: fixtureResults[record.action] }, finish_reason: 'stop' }] });
    void persist();
  };
  const server = createServer(async (request, response) => {
    clearTimeout(idle);
    idle = setTimeout(() => void close(), idleTimeoutMs);
    try {
      if (request.method === 'GET' && request.url === '/_fixture/status') {
        json(response, 200, { fixture: true, next, heldIds: [...held.keys()], records });
        return;
      }
      if (request.method === 'POST' && request.url === '/_fixture/next') {
        const value = await readJson(request);
        if (!value || !modes.has(value.mode) || Object.keys(value).some(key => key !== 'mode')) {
          json(response, 400, { error: 'fixture-mode-invalid' }); return;
        }
        next = { mode: value.mode };
        json(response, 200, { next }); return;
      }
      if (request.method === 'POST' && request.url === '/_fixture/release') {
        const pending = [...held.values()]; held.clear();
        for (const item of pending) finish(item.response, item.record);
        json(response, 200, { released: pending.length }); return;
      }
      if (request.method === 'POST' && request.url === '/_fixture/stop') {
        json(response, 200, { stopping: true });
        setImmediate(() => void close()); return;
      }
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        json(response, 404, { error: 'fixture-route' }); return;
      }
      if (request.headers.authorization !== `Bearer ${fixtureKey}`) {
        // Do not read, store or echo a mistakenly supplied real credential or selection.
        json(response, 401, { error: 'synthetic-credential-required' }); return;
      }
      const body = await readJson(request);
      const messages = body?.messages;
      const system = messages?.[0]?.content;
      const text = messages?.[1]?.content;
      const action = typeof system === 'string' && Object.keys(actionMarkers).find(key => system.includes(actionMarkers[key]));
      const exactSelection = fixtureSelections.includes(text);
      const shapeValid = body && Object.keys(body).sort().join(',') === 'messages,model,stream'
        && body.model === fixtureModel && body.stream === false && messages?.length === 2
        && messages[0].role === 'system' && messages[1].role === 'user'
        && messages.every(message => Object.keys(message).sort().join(',') === 'content,role');
      const record = {
        id: ++sequence, action: action || null, exactSelection, shapeValid: !!shapeValid,
        selectionUtf16Length: typeof text === 'string' ? text.length : null,
        selectionSha256: typeof text === 'string' ? createHash('sha256').update(text).digest('hex') : null,
        mode: next.mode, outcome: 'received',
      };
      records.push(record);
      if (!shapeValid || !exactSelection || !action) {
        record.outcome = 'fixture-rejected';
        json(response, 400, { error: 'synthetic-selection-and-shape-required' });
        await persist(); return;
      }
      const current = next; next = { mode: 'success' };
      if (current.mode === 'reject') {
        record.outcome = 'rejected'; json(response, 429, { error: 'synthetic-rate-limit' });
      } else if (current.mode === 'disconnect') {
        record.outcome = 'disconnected'; response.destroy();
      } else if (current.mode === 'hold') {
        held.set(record.id, { response, record });
        response.on('close', () => {
          held.delete(record.id);
          if (record.outcome === 'received') record.outcome = 'client-disconnected';
          void persist();
        });
      } else finish(response, record);
      await persist();
    } catch {
      if (!response.headersSent && !response.destroyed) json(response, 400, { error: 'fixture-request-invalid' });
      else response.destroy();
    }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  const close = async () => {
    if (stopped) return persisted;
    stopped = true; clearTimeout(idle);
    for (const { record } of held.values()) if (record.outcome === 'received') record.outcome = 'fixture-stopped';
    held.clear();
    await new Promise(done => { server.close(done); for (const socket of sockets) socket.destroy(); });
    await persist();
    if (evidenceRoot) await writeFile(resolve(evidenceRoot, 'stopped.json'), JSON.stringify({ stopped: true, pending: held.size, openSockets: sockets.size }) + '\n');
  };
  await new Promise((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const runtime = { fixture: true, processId: process.pid, base, endpoint: `${base}/v1/chat/completions`, model: fixtureModel, fakeKey: fixtureKey, acceptedSelections: fixtureSelections };
  await persist();
  if (evidenceRoot) await writeFile(resolve(evidenceRoot, 'runtime.json'), JSON.stringify(runtime, null, 2) + '\n');
  idle = setTimeout(() => void close(), idleTimeoutMs);
  return { ...runtime, records, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--evidence-root') throw new Error('Usage: node tests/selection-ai-native-provider.mjs --evidence-root <isolated-output-directory>');
  const provider = await startSyntheticProvider({ evidenceRoot: resolve(args[1]) });
  process.once('SIGINT', () => void provider.close());
  process.once('SIGTERM', () => void provider.close());
  process.stdout.write(JSON.stringify({ endpoint: provider.endpoint, model: provider.model, fixture: true }) + '\n');
}
