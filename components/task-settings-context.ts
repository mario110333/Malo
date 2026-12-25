import { createContext } from 'react';

export type TaskSettingsPage = 'AI 服务' | '管理工具' | '文档增强' | '批注配色';
/** A task stays mounted while settings owns the foreground. */
export const TaskSettingsNavigation = createContext<(page: TaskSettingsPage) => void>(() => {});
