import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { isCloudPlatformEndpoint, cloudPlatformRequest, cloudPlatformResult } =
  await import(selectionAiModule('ai-cloud-platforms'));
const bedrock = {
  providerId: 'bedrock',
  endpoint: 'https://bedrock-runtime.us-east-1.amazonaws.com',
  model: 'us.amazon.nova-2-lite-v1:0',
  reasoningEffort: 'high',
};
const vertex = {
  providerId: 'vertex',
  endpoint:
    'https://us-central1-aiplatform.googleapis.com/v1/projects/malo-test/locations/us-central1',
  model: 'gemini-3-flash-preview',
  reasoningEffort: 'LOW',
};
const generate = {
  kind: 'generate',
  system: '翻译',
  text: '示例',
  maxOutput: 24000,
};

test('Bedrock Converse uses the regional profile and high effort without a token limit', async () => {
  const request = await cloudPlatformRequest(bedrock, 'fixture', generate);
  assert.equal(
    request.url,
    'https://bedrock-runtime.us-east-1.amazonaws.com/model/us.amazon.nova-2-lite-v1%3A0/converse',
  );
  assert.equal(request.headers.Authorization, 'Bearer fixture');
  const body = JSON.parse(request.body);
  assert.deepEqual(body.additionalModelRequestFields, {
    reasoningConfig: { type: 'enabled', maxReasoningEffort: 'high' },
  });
  assert.equal(body.inferenceConfig, undefined);
  assert.equal(
    cloudPlatformResult(bedrock, 'generate', {
      stopReason: 'end_turn',
      output: {
        message: { content: [{ reasoningContent: {} }, { text: '结果' }] },
      },
    }),
    '结果',
  );
  assert.throws(
    () =>
      cloudPlatformResult(bedrock, 'generate', { stopReason: 'max_tokens' }),
    { code: 'model-output-limit' },
  );
  const list = await cloudPlatformRequest(bedrock, 'fixture', {
    kind: 'models',
  });
  assert.equal(
    list.url,
    'https://bedrock.us-east-1.amazonaws.com/foundation-models?byOutputModality=TEXT',
  );
  const active = {
    modelId: 'm',
    modelName: '模型',
    modelLifecycle: { status: 'ACTIVE' },
    inputModalities: ['TEXT'],
    outputModalities: ['TEXT'],
  };
  assert.deepEqual(
    cloudPlatformResult(bedrock, 'models', {
      modelSummaries: [
        active,
        { ...active, modelLifecycle: { status: 'LEGACY' } },
      ],
    }),
    [{ id: 'm', name: '模型' }],
  );
});

test('Vertex scopes authentication, generates with the official enum, and reads only final text', async () => {
  const request = await cloudPlatformRequest(vertex, 'fixture', generate);
  assert.equal(
    request.url,
    vertex.endpoint +
      '/publishers/google/models/gemini-3-flash-preview:generateContent',
  );
  assert.equal(request.headers.Authorization, 'Bearer fixture');
  assert.deepEqual(JSON.parse(request.body).generationConfig, {
    thinkingConfig: { thinkingLevel: 'LOW' },
  });
  const express = {
    ...vertex,
    endpoint: 'https://aiplatform.googleapis.com/v1/publishers/google',
  };
  const apiKeyRequest = await cloudPlatformRequest(
    express,
    'fixture',
    generate,
  );
  assert.equal(apiKeyRequest.headers.Authorization, undefined);
  assert.equal(apiKeyRequest.headers['x-goog-api-key'], 'fixture');
  assert.equal(
    apiKeyRequest.url,
    express.endpoint + '/models/gemini-3-flash-preview:generateContent',
  );
  await assert.rejects(
    () => cloudPlatformRequest(express, 'fixture', { kind: 'models' }),
    { code: 'discovery-unavailable' },
  );
  assert.equal(
    cloudPlatformResult(vertex, 'generate', {
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [{ thought: true, text: '思考' }, { text: '答案' }],
          },
        },
      ],
    }),
    '答案',
  );
  const list = await cloudPlatformRequest(vertex, 'fixture', {
    kind: 'models',
    cursor: 'page/2',
  });
  assert.equal(new URL(list.url).searchParams.get('pageToken'), 'page/2');
  assert.deepEqual(
    cloudPlatformResult(vertex, 'models', {
      publisherModels: [
        { name: 'publishers/google/models/gemini-3-flash-preview' },
        { name: 'publishers/google/models/gemini-image' },
      ],
    }).map((row) => row.id),
    ['gemini-3-flash-preview'],
  );
});

test('cloud credentials require the correct HTTPS service, region and path', () => {
  for (const endpoint of [
    vertex.endpoint.replace('us-central1-aiplatform', 'us-east1-aiplatform'),
    vertex.endpoint.replace('googleapis.com', 'googleapis.com.example.com'),
    vertex.endpoint + '?key=test',
    vertex.endpoint.replace('https:', 'http:'),
  ])
    assert.equal(isCloudPlatformEndpoint('vertex', endpoint), false);
  for (const endpoint of [
    bedrock.endpoint + '/unexpected',
    bedrock.endpoint.replace('.com', '.com.example.com'),
    bedrock.endpoint + '.cn',
  ])
    assert.equal(isCloudPlatformEndpoint('bedrock', endpoint), false);
});
