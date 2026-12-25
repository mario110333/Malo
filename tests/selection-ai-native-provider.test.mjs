import test from 'node:test';
import assert from 'node:assert/strict';
import { startSyntheticProvider, fixtureKey, fixtureModel, fixtureResults, fixtureSelections } from './selection-ai-native-provider.mjs';

test('synthetic native fixture accepts exact selection, controls failures, and closes held transport', async () => {
  const provider = await startSyntheticProvider();
  const send = (body, signal, key = fixtureKey) => fetch(provider.endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body), signal,
  });
  const request = {
    model: fixtureModel, stream: false,
    messages: [{ role: 'system', content: '润色下面选区' }, { role: 'user', content: fixtureSelections[0] }],
  };
  const mode = value => fetch(`${provider.base}/_fixture/next`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: value }),
  });
  try {
    const success = await send(request);
    assert.equal(success.status, 200);
    assert.equal((await success.json()).choices[0].message.content, fixtureResults.polish);
    assert.equal((await send(request, undefined, 'not-a-synthetic-key')).status, 401);
    const unexpected = { ...request, messages: [request.messages[0], { role: 'user', content: 'unexpected selection' }] };
    assert.equal((await send(unexpected)).status, 400);
    assert.equal(JSON.stringify(provider.records).includes('unexpected selection'), false);
    await mode('reject');
    assert.equal((await send(request)).status, 429);
    await mode('disconnect');
    await assert.rejects(send(request));
    await mode('hold');
    const cancellation = new AbortController();
    const cancelled = send(request, cancellation.signal);
    const rejected = assert.rejects(cancelled, error => error.name === 'AbortError');
    const deadline = Date.now() + 3000;
    while (!provider.records.some(record => record.mode === 'hold')) {
      assert.ok(Date.now() < deadline, 'held request should reach the fixture');
      await new Promise(done => setTimeout(done, 10));
    }
    cancellation.abort(); await rejected;
    await mode('hold');
    const delayed = send(request);
    const secondDeadline = Date.now() + 3000;
    while (provider.records.filter(record => record.mode === 'hold').length < 2) {
      assert.ok(Date.now() < secondDeadline, 'second held request should reach the fixture');
      await new Promise(done => setTimeout(done, 10));
    }
    const released = await fetch(`${provider.base}/_fixture/release`, { method: 'POST' });
    assert.equal(released.status, 200);
    assert.equal((await (await delayed).json()).choices[0].message.content, fixtureResults.polish);
    assert.equal(provider.records.filter(record => record.exactSelection && record.shapeValid).length, 5);
  } finally { await provider.close(); }
});
