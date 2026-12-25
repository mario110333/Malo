import type { Settings } from './settings';

const messages = {
  工具管理: ['Tool management', '工具管理'],
  内置工具: ['Built-in tools', '內建工具'],
  自定义工具: ['Custom tools', '自訂工具'],
  暂无自定义工具: ['No custom tools yet', '暫無自訂工具'],
  返回工具列表: ['Back to tools', '返回工具清單'],
  新建工具: ['New tool', '新增工具'],
  创建工具: ['Create tool', '建立工具'],
  保存更改: ['Save changes', '儲存變更'],
  工具草稿: ['Draft', '草稿'],
  说明选中文字的含义: ['Clarify the meaning of selected text', '說明選取文字的含義'],
  在中文与英文之间翻译: ['Translate between Chinese and English', '在中文與英文之間翻譯'],
  提取选段的关键信息: ['Summarize the selected passage', '擷取選取段落的關鍵資訊'],
  改善措辞并保留原意: ['Improve wording while preserving meaning', '改善措辭並保留原意'],
  调整表达与内容顺序: ['Revise phrasing and reorder ideas', '調整表達與內容順序'],
  请输入工具名称: ['Enter a tool name.', '請輸入工具名稱'],
  请输入提示词: ['Enter instructions.', '請輸入提示詞'],
  工具已恢复: ['Tool restored', '工具已復原'],
  无法删除工具: ['The tool could not be deleted.', '無法刪除工具'],
  无法恢复工具: ['The tool could not be restored.', '無法復原工具'],
  '工具已删除：': ['Tool deleted: ', '工具已刪除：'],
  '保存 AI 设置？': ['Save AI settings?', '儲存 AI 設定？'],
  '本次设置有未保存的修改。': ['This settings session has unsaved changes.', '本次設定有未儲存的修改。'],
} as const;

export function translateAiSettings(locale: Settings['locale'], text: string): string | undefined {
  const labels = Object.hasOwn(messages, text) ? messages[text as keyof typeof messages] : undefined;
  return locale === 'en' ? labels?.[0] : locale === 'zh-TW' ? labels?.[1] : undefined;
}
