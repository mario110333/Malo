export type BuiltinAiAction = 'explain' | 'translate' | 'summarize' | 'polish' | 'rewrite';
export type AiToolId = BuiltinAiAction | `custom:${string}`;
export type AiTool = { id: AiToolId; label: string; prompt: string };
export const AI_TOOLS_CHANGED = 'malo-ai-tools-changed';
export const AI_TOOL_PROMPT_LIMIT = 4000;
const storageKey = 'malo.ai.tools.v1';

export const DEFAULT_AI_TOOLS: readonly AiTool[] = [
  { id: 'explain', label: '解释', prompt: '用通俗的简体中文把意思讲给第一次读这段话的人听。只交付一个自然段，最多三句、100 个汉字。第一句说清主旨，后面只解释一个最容易误解的条件、术语或因果。日常用语无需再定义。不要写标题、列表、类比、背景或逐项说明。保留原文的事实、数字与触发条件。区分提出申请和获得批准，不擅自补上审批、例外或结果。' },
  { id: 'translate', label: '翻译（中英）', prompt: '将非中文原文译为简体中文，中文原文译为英语。只输出译文。逐段对应，保留原来的标题级别、换行、列表层级、表格行列、引用和强调；代码、公式、链接目标、编号、单位及数字保持原样。不要增加前言、总结或代码围栏。' },
  { id: 'summarize', label: '概括选段', prompt: '只用简体中文给出严格短摘要。短文用一至三句话，总长不超过 80 个汉字；长文用两至四条简短要点。结果必须短于原文，保留关键事实、数字与例外。极短原文只保留最核心的信息。不要列标题、补充背景、举例或加入原文没有的推论。' },
  { id: 'polish', label: '润色建议', prompt: '在原语言中轻度润色，只改病句、冗词、语序与衔接。保持原意、语气、事实、引文、数字及限定条件，逐一保留段落、标题、列表、表格和换行结构。仅输出可以原位替换的正文。' },
  { id: 'rewrite', label: '重写建议', prompt: '为第一次阅读此文的人重新写一版，使用原语言。先在心中提取关键信息，再从读者最关心的结论、决定或影响起笔，随后交代条件和过程。原文按时间顺序展开时，改用结论先行或按选择分组；原文已是结论先行时，可改按问题和答案组织。包含多个信息点时，至少改变其中两个信息点的先后关系，不能只替换同义词。保留原有事实、金额、日期、限定、引用和必要的 Markdown 格式，表格和代码保持结构。只输出可独立阅读的新正文。' },
];

function validTool(value: unknown): value is AiTool {
  if (!value || typeof value !== 'object') return false;
  const tool = value as Partial<AiTool>;
  return typeof tool.id === 'string' && (DEFAULT_AI_TOOLS.some(item => item.id === tool.id) || /^custom:[a-zA-Z0-9_-]{1,100}$/u.test(tool.id))
    && typeof tool.prompt === 'string' && !!tool.prompt.trim() && tool.prompt.length <= AI_TOOL_PROMPT_LIMIT
    && typeof tool.label === 'string' && !!tool.label.trim() && tool.label.length <= 80;
}

function readTools(): AiTool[] {
  if (typeof window === 'undefined') return [];
  const raw = window.localStorage?.getItem(storageKey);
  if (!raw) return [];
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data) || !data.every(validTool) || new Set(data.map(item => item.id)).size !== data.length)
    throw new Error('invalid-tool-settings');
  return data;
}

export function getAiTools(): AiTool[] {
  let saved: AiTool[];
  try { saved = readTools(); } catch { saved = []; }
  return [...DEFAULT_AI_TOOLS.map(tool => ({ ...tool, prompt: saved.find(item => item.id === tool.id)?.prompt ?? tool.prompt })),
    ...saved.filter(item => item.id.startsWith('custom:'))];
}

export function updateAiTool(tool: AiTool): void {
  updateAiTools([tool]);
}

export function updateAiTools(tools: readonly AiTool[]): void {
  if (!tools.every(validTool)) throw new Error('invalid-tool-settings');
  const saved = new Map(readTools().map(tool => [tool.id, tool]));
  for (const tool of tools) {
    saved.set(tool.id, { ...tool, label: tool.label.trim(), prompt: tool.prompt.trim() });
  }
  window.localStorage.setItem(storageKey, JSON.stringify([...saved.values()]));
  window.dispatchEvent(new Event(AI_TOOLS_CHANGED));
}

export function removeAiTool(id: AiToolId): void {
  const saved = readTools().filter(item => item.id !== id);
  window.localStorage.setItem(storageKey, JSON.stringify(saved));
  window.dispatchEvent(new Event(AI_TOOLS_CHANGED));
}
