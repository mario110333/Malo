type Config = {
  endpoint: string;
  model: string;
  providerId?: string;
  reasoningEffort?: string;
};
type Task =
  | { kind: 'generate'; system: string; text: string; maxOutput: number }
  | { kind: 'models'; cursor?: string };
type Request = {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
};
type Model = { id: string; name?: string };

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function isCloudPlatformEndpoint(
  providerId: string,
  endpoint: string,
): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return false;
  if (providerId === 'bedrock' || providerId === 'nova') {
    const match =
      /^bedrock-runtime\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com(\.cn)?$/.exec(
        url.hostname,
      );
    return (
      !!match &&
      match[1].startsWith('cn-') === !!match[2] &&
      url.pathname === '/'
    );
  }
  if (providerId !== 'vertex') return false;
  const path = url.pathname.replace(/\/$/, '');
  if (path === '/v1/publishers/google')
    return url.hostname === 'aiplatform.googleapis.com';
  const project =
    /^\/v1\/projects\/([a-z][a-z0-9-]{4,28}[a-z0-9]|\d+)\/locations\/(global|[a-z]+(?:-[a-z]+)+\d+)$/.exec(
      path,
    );
  if (!project) return false;
  return (
    url.hostname ===
    (project[2] === 'global' ? '' : project[2] + '-') +
      'aiplatform.googleapis.com'
  );
}

export async function cloudPlatformRequest(
  config: Config,
  credential: string,
  task: Task,
): Promise<Request> {
  const id =
    config.providerId ??
    (new URL(config.endpoint).hostname.startsWith('bedrock-runtime.')
      ? 'bedrock'
      : 'vertex');
  if (!isCloudPlatformEndpoint(id, config.endpoint)) fail('invalid-endpoint');
  if (!credential || /\s/.test(credential)) fail('invalid-config');
  const base = new URL(config.endpoint),
    path = base.pathname.replace(/\/$/, '');
  const aws = id !== 'vertex',
    express = !aws && path === '/v1/publishers/google';
  const headers: Record<string, string> = express
    ? { 'x-goog-api-key': credential }
    : { Authorization: 'Bearer ' + credential };
  if (task.kind === 'models') {
    if (express) fail('discovery-unavailable');
    const discovery = aws
      ? new URL(
          'https://' +
            base.host.replace('bedrock-runtime.', 'bedrock.') +
            '/foundation-models?byOutputModality=TEXT',
        )
      : new URL('/v1beta1/publishers/google/models?pageSize=1000', base.origin);
    if (!aws && task.cursor)
      discovery.searchParams.set('pageToken', task.cursor);
    return { url: discovery.href, method: 'GET', headers };
  }
  const model = config.model;
  if (!model || (!aws && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(model)))
    fail('invalid-config');
  const effort = config.reasoningEffort;
  let body: Record<string, unknown>, url: string;
  if (aws) {
    url = base.origin + '/model/' + encodeURIComponent(model) + '/converse';
    body = {
      system: [{ text: task.system }],
      messages: [{ role: 'user', content: [{ text: task.text }] }],
    };
    if (effort) {
      if (
        !/^(?:(?:us|eu|jp|global)\.)?amazon\.nova-2-lite-v1:0$/.test(model) ||
        !['disabled', 'low', 'medium', 'high'].includes(effort)
      )
        fail('invalid-config');
      body.additionalModelRequestFields = {
        reasoningConfig:
          effort === 'disabled'
            ? { type: 'disabled' }
            : { type: 'enabled', maxReasoningEffort: effort },
      };
    }
  } else {
    url =
      base.origin +
      path +
      (express ? '' : '/publishers/google') +
      '/models/' +
      encodeURIComponent(model) +
      ':generateContent';
    body = {
      systemInstruction: { parts: [{ text: task.system }] },
      contents: [{ role: 'user', parts: [{ text: task.text }] }],
    };
    if (effort) {
      const level = effort.toUpperCase();
      if (!['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'].includes(level))
        fail('invalid-config');
      body.generationConfig = { thinkingConfig: { thinkingLevel: level } };
    }
  }
  return {
    url,
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function cloudPlatformResult(
  config: Config,
  kind: 'models',
  json: unknown,
): Model[];
export function cloudPlatformResult(
  config: Config,
  kind: 'generate',
  json: unknown,
  onPartial?:(text:string)=>void,
): string;
export function cloudPlatformResult(
  config: Config,
  kind: 'models' | 'generate',
  json: unknown,
): Model[] | string;
export function cloudPlatformResult(
  config: Config,
  kind: 'models' | 'generate',
  json: unknown,
  onPartial?:(text:string)=>void,
): Model[] | string {
  const data = record(json),
    aws = new URL(config.endpoint).hostname.startsWith('bedrock-runtime.');
  if (kind === 'models') {
    const rows = aws ? data.modelSummaries : data.publisherModels;
    if (!Array.isArray(rows)) fail('response-invalid');
    const result: Model[] = [];
    for (const row of rows.map(record)) {
      if (aws) {
        if (
          !Array.isArray(row.inputModalities) ||
          !row.inputModalities.includes('TEXT') ||
          !Array.isArray(row.outputModalities) ||
          !row.outputModalities.includes('TEXT') ||
          record(row.modelLifecycle).status !== 'ACTIVE'
        )
          continue;
        if (typeof row.modelId === 'string')
          result.push({
            id: row.modelId,
            name: typeof row.modelName === 'string' ? row.modelName : undefined,
          });
      } else if (
        typeof row.name === 'string' &&
        /^publishers\/google\/models\/gemini-[\w.-]+$/.test(row.name) &&
        !/(?:-image|-live|-tts|-embedding|-audio|-robotics|-translate|-omni)/i.test(
          row.name,
        )
      ) {
        result.push({
          id: row.name.split('/').pop()!,
          name:
            typeof row.displayName === 'string' ? row.displayName : undefined,
        });
      }
    }
    return result;
  }
  const candidate = record(
    Array.isArray(data.candidates) ? data.candidates[0] : undefined,
  );
  const stop = aws ? data.stopReason : candidate.finishReason;
  const limited=stop === 'MAX_TOKENS' || stop === 'max_tokens';
  if (
    !limited && !(aws ? stop === 'end_turn' || stop === 'stop_sequence' : stop === 'STOP')
  )
    fail('response-invalid');
  const parts = aws
    ? record(record(data.output).message).content
    : record(candidate.content).parts;
  if (!Array.isArray(parts)) fail(limited?'model-output-limit':'response-invalid');
  const text = parts
    .map(record)
    .filter((part) => part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
  if(limited){if(text)onPartial?.(text);fail('model-output-limit');}
  if (!text.trim()) fail('response-invalid');
  return text;
}
