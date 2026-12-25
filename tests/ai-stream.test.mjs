import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { readAiStream } = await import(selectionAiModule('ai-stream'));

test('post-finish metadata is allowed but later text is never published or accepted', async () => {
  const reply = 'data: {"choices":[{"delta":{"content":"正文。"},"finish_reason":"stop"}]}\n\n';
  const usage = 'data: {"choices":[],"usage":{"completion_tokens":2}}\n\n';
  const done = 'data: [DONE]\n\n';
  const complete = new Response(reply + usage + done).body;
  const published = [];
  assert.equal(await readAiStream(complete, '', 100, 4096, text => published.push(text)), '正文。');
  assert.deepEqual(published, ['正文。']);
  for (const late of [
    'data: {"choices":[{"delta":{"content":"迟到"}}]}\n\n',
    'data: {"delta":{"type":"text_delta","text":"迟到"}}\n\n',
  ]) {
    const body = new Response(reply + usage + late + done).body;
    const received = [];
    await assert.rejects(
      readAiStream(body, '', 100, 4096, text => received.push(text)),
      { code: 'response-invalid' },
    );
    assert.deepEqual(received, ['正文。']);
    assert.equal(body.locked, false);
  }
});

test('a completed reply survives a disconnect after the final [DONE] event', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"第一段。"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"结束。"},"finish_reason":"stop"}]}\r\n\r\ndata: [DO',
    'NE]\r\n\r\n',
  ];
  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk === undefined) controller.error(new Error('Connection lost after [DONE]'));
      else controller.enqueue(encoder.encode(chunk));
    },
  }, { highWaterMark: 0 });
  const received = [];
  const answer = await readAiStream(body, '', 100, 4096, text => received.push(text));
  assert.equal(answer, '第一段。结束。');
  assert.equal(received.join(''), answer);
  assert.equal(body.locked, false);
});

test('[DONE] alone cannot confirm an incomplete reply', async () => {
  const body = new Response('data: {"choices":[{"delta":{"content":"半句"}}]}\n\ndata: [DONE]\n\n').body;
  const received = [];
  await assert.rejects(
    readAiStream(body, '', 100, 4096, text => received.push(text)),
    { code: 'response-invalid' },
  );
  assert.deepEqual(received, ['半句']);
  assert.equal(body.locked, false);
});
