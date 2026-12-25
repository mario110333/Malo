export const THEMES = ['light', 'dark'] as const;
// Preserve historical preference IDs on read and on unrelated settings edits.
export type Theme = (typeof THEMES)[number] | 'paper' | 'ink';
export const THEME_NAMES: Record<Theme, string> = {
  light: '明亮',
  dark: '暗色',
  paper: '纸杏',
  ink: '墨青',
};
export const isTheme = (value: unknown): value is Theme =>
  value === 'light' || value === 'dark' || value === 'paper' || value === 'ink';
export const isDarkTheme = (theme: Theme) => theme === 'dark' || theme === 'ink';
export const resolveTheme = (theme: Theme, followSystem: boolean, systemDark: boolean) =>
  (followSystem ? systemDark : isDarkTheme(theme)) ? 'dark' : 'light';
