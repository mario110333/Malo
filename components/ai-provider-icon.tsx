import { Cable } from 'lucide-react';

const logos: Record<string, string> = {
  deepseek: 'deepseek-color',
  openai: 'openai',
  google: 'gemini-color',
  anthropic: 'claude-color',
  xai: 'grok',
  qwen: 'qwen-color',
  zhipu: 'zhipu-color',
  kimi: 'kimi-color',
  minimax: 'minimax-color',
  doubao: 'doubao-color',
  ernie: 'wenxin-color',
  hunyuan: 'hunyuan-color',
  mimo: 'xiaomimimo',
  spark: 'spark-color',
  mistral: 'mistral-color',
  cohere: 'cohere-color',
  perplexity: 'perplexity-color',
  meta: 'meta-color',
  nova: 'nova-color',
  'azure-openai': 'azure-color',
  bedrock: 'bedrock-color',
  vertex: 'vertexai-color',
  bailian: 'bailian-color',
  ark: 'volcengine-color',
  qianfan: 'baidu-color',
  tokenhub: 'tencentcloud-color',
  siliconflow: 'siliconcloud-color',
  openrouter: 'openrouter-color',
  groq: 'groq',
  together: 'together-color',
  fireworks: 'fireworks-color',
  ollama: 'ollama',
  lmstudio: 'lmstudio',
};

export function ProviderIcon({ id, size = 20 }: { id: string; size?: number }) {
  const symbol = logos[id];
  return (
    <span
      className="ai-brand-icon"
      aria-hidden="true"
      style={{ width: size, height: size }}
    >
      {symbol ? (
        <img
          alt=""
          width={size}
          height={size}
          src={'./ai-brands/' + symbol + '.svg'}
        />
      ) : (
        <Cable size={size - 3} />
      )}
    </span>
  );
}
