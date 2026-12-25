type Config = { endpoint: string; model: string; reasoningEffort?: string };
type Task =
  | { kind: 'generate'; system: string; text: string; maxOutput: number }
  | { kind: 'models'; cursor?: string };
type Model = { id: string; name?: string; levels?: string[]; images?: boolean };
const efforts = ['off', 'on', 'low', 'medium', 'high'];

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

export function lmStudioRequest(config: Config, key: string, task: Task) {
  const base = new URL(config.endpoint);
  const loopback =
    ['localhost', '[::1]'].includes(base.hostname) ||
    /^127\.\d+\.\d+\.\d+$/.test(base.hostname);
  if (
    !loopback ||
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/v1/chat/completions'
  )
    fail('invalid-endpoint');
  const headers: Record<string, string> = {};
  if (key) headers.Authorization = 'Bearer ' + key;
  if (task.kind === 'models')
    return {
      url: base.origin + '/api/v1/models',
      method: 'GET' as const,
      headers,
    };
  if (config.reasoningEffort && !efforts.includes(config.reasoningEffort))
    fail('invalid-config');
  headers['Content-Type'] = 'application/json';
  return {
    url: base.origin + '/api/v1/chat',
    method: 'POST' as const,
    headers,
    body: JSON.stringify({
      model: config.model,
      input: task.text,
      system_prompt: task.system,
      store: false,
      stream: false,
      integrations: [],
      ...(config.reasoningEffort ? { reasoning: config.reasoningEffort } : {}),
    }),
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function lmStudioResult(kind: 'models', value: unknown): Model[];
export function lmStudioResult(kind: 'generate', value: unknown): string;
export function lmStudioResult(
  kind: 'models' | 'generate',
  value: unknown,
): Model[] | string {
  const data = record(value);
  if (kind === 'models') {
    if (!Array.isArray(data.models)) fail('response-invalid');
    const items: Model[] = [];
    for (const model of data.models.map(record)) {
      if (
        model.type !== 'llm' ||
        typeof model.key !== 'string' ||
        !model.key.trim()
      )
        continue;
      const allowed = record(
        record(model.capabilities).reasoning,
      ).allowed_options;
      const levels = Array.isArray(allowed)
        ? [
            ...new Set(
              allowed.filter(
                (v): v is string =>
                  typeof v === 'string' && efforts.includes(v),
              ),
            ),
          ]
        : [];
      items.push({
        id: model.key,
        ...(typeof record(model.capabilities).vision === 'boolean' ? {images:record(model.capabilities).vision as boolean} : {}),
        ...(typeof model.display_name === 'string'
          ? { name: model.display_name }
          : {}),
        ...(levels.length ? { levels } : {}),
      });
    }
    return items;
  }
  if (!Array.isArray(data.output)) fail('response-invalid');
  const outputs = data.output.map(record);
  if (outputs.some((row) => row.type !== 'message' && row.type !== 'reasoning'))
    fail('response-invalid');
  const message = outputs
    .filter((row) => row.type === 'message' && typeof row.content === 'string')
    .map((row) => row.content)
    .join('\n');
  if (!message.trim()) fail('response-invalid');
  return message;
}
