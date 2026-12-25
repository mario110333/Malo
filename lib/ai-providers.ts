import catalog from './ai-provider-catalog.json';

export type AiModelInfo = { id: string; name?: string; levels?: string[]; images?: boolean };
export type AiProvider = {
  id: string; name: string; group: string; status: string; gatewayId?: string; source: string;
  endpoint: string; models: readonly string[]; modelInfo: readonly CatalogModel[];
  aliases?: string[]; keyUrl?: string; discovery?: string; wire?: string; address?: string; auth?: string;
};
type CatalogModel = AiModelInfo & { style?: string; defaultEffort?:string };
type ModelSelection = { endpoint: string; model: string; providerId?: string; modelName?: string; reasoningEffort?: string; modelReasoningLevels?: string[] };
export const AI_PROVIDERS: readonly AiProvider[] = catalog.map(provider => ({
  ...provider, models: provider.models.map(model => model.id), modelInfo: provider.models,
}));

export function getAiProvider(endpoint: string, preferredId?: string): AiProvider | undefined {
  if (preferredId) return AI_PROVIDERS.find(provider => provider.id === preferredId);
  if (!endpoint) return undefined;
  const address = endpoint.trim().replace(/\/+$/u, '');
  return AI_PROVIDERS.find(provider => provider.status === 'available'
    && (provider.endpoint === address || provider.aliases?.includes(address)));
}

function catalogModel(config: ModelSelection) {
  return getAiProvider(config.endpoint, config.providerId)?.modelInfo.find(model => model.id === config.model);
}

export function getAiModelName(config: ModelSelection): string {
  return catalogModel(config)?.name || config.modelName || config.model;
}

export function getAiReasoningLevels(config: ModelSelection): readonly string[] {
  if (getAiProvider(config.endpoint, config.providerId)?.id === 'lmstudio') return config.modelReasoningLevels ?? [];
  return catalogModel(config)?.levels ?? [];
}

export function getDefaultAiEffort(config: ModelSelection) {
  const model=catalogModel(config);
  return model?.defaultEffort && model.levels?.includes(model.defaultEffort) ? model.defaultEffort : undefined;
}

export function validLmStudioLevels(levels: unknown): levels is string[] {
  return Array.isArray(levels) && levels.length <= 5 && new Set(levels).size === levels.length
    && levels.every(value => ['off','on','low','medium','high'].includes(value));
}

const effortLabels: Record<string, string> = {
  none: '关闭思考', disabled: '关闭思考', false: '关闭思考', true: '开启思考', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', minimal: '最低',
};
export function aiReasoningLabel(level: string): string {
  return effortLabels[level.toLowerCase()] ?? '服务默认';
}

export function aiReasoningParameters(config: ModelSelection): Record<string, unknown> {
  const effort = config.reasoningEffort, model = catalogModel(config);
  if (!effort || !model?.levels?.includes(effort)) return {};
  if (model.style === 'deepseek') return effort === 'disabled'
    ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: effort };
  if (model.style === 'anthropic') return { output_config: { effort } };
  if (model.style === 'thinking-type') return { thinking: { type: effort } };
  if (model.style === 'qwen-toggle') return { enable_thinking: effort === 'true' };
  return { reasoning_effort: effort };
}
