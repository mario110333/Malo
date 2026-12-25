import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { lmStudioRequest, lmStudioResult } = await import(
  selectionAiModule('ai-lm-studio')
);
const config = {
  endpoint: 'http://127.0.0.1:1234/v1/chat/completions',
  model: 'local/model',
};
const task = {
  kind: 'generate',
  system: '说明',
  text: '例句',
  maxOutput: 24000,
};

test('LM Studio discovers the reasoning choices for each text model', () => {
  assert.equal(
    lmStudioRequest(config, '', { kind: 'models' }).url,
    'http://127.0.0.1:1234/api/v1/models',
  );
  assert.deepEqual(
    lmStudioResult('models', {
      models: [
        {
          type: 'llm',
          key: 'local/model',
          display_name: 'Model',
          capabilities: {
            reasoning: {
              allowed_options: ['off', 'low', 'high', 'low', 'unknown'],
            },
          },
        },
        { type: 'embedding', key: 'vector' },
        { type: 'decision', key: 'router' },
        { type: 'llm', key: 'other' },
      ],
    }),
    [
      { id: 'local/model', name: 'Model', levels: ['off', 'low', 'high'] },
      { id: 'other' },
    ],
  );
});

test('LM Studio keeps local chat stateless and displays only final answers', () => {
  const request = lmStudioRequest(
    { ...config, reasoningEffort: 'high' },
    'fixture',
    task,
  );
  assert.equal(request.url, 'http://127.0.0.1:1234/api/v1/chat');
  assert.equal(request.headers.Authorization, 'Bearer fixture');
  assert.deepEqual(JSON.parse(request.body), {
    model: 'local/model',
    input: '例句',
    system_prompt: '说明',
    store: false,
    stream: false,
    integrations: [],
    reasoning: 'high',
  });
  assert.equal(
    lmStudioRequest(config, '', task).headers.Authorization,
    undefined,
  );
  assert.equal(
    lmStudioResult('generate', {
      output: [
        { type: 'reasoning', content: '分析' },
        { type: 'message', content: '答案' },
      ],
    }),
    '答案',
  );
  assert.throws(
    () => lmStudioResult('generate', { output: [{ type: 'tool_call' }] }),
    { code: 'response-invalid' },
  );
  assert.throws(
    () =>
      lmStudioRequest(
        { ...config, endpoint: 'https://example.com/v1/chat/completions' },
        'fixture',
        task,
      ),
    { code: 'invalid-endpoint' },
  );
});
