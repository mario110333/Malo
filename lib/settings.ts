import type { Locale } from './i18n';
import { isTheme, type Theme } from './themes';
import {
  validAnnotationColor,
  type AnnotationColor,
  type CustomAnnotationColor,
} from './annotations';
export type Settings = {
  localOcrEnabled:boolean;
  selectionToolbar: boolean;
  highlightColor: AnnotationColor;
  annotationColors: CustomAnnotationColor[];
  locale: Locale;
  theme: Theme;
  followSystemTheme: boolean;
  formatToolbarVisible: boolean;
  font: 'sans' | 'serif' | 'smiley' | 'kai' | 'fangsong';
  fontWeight: number;
  startup: 'window' | 'fullscreen' | 'remember';
  resumeReading: boolean;
  fontSize: number;
  lineHeight: number;
  width: number;
  zoom: number;
  sourceZoom: number;
  sourceWrap: boolean;
  sourceSync: boolean;
  sourceAutoReveal: boolean;
  sourceViewport: boolean;
  sourceLayout: 'auto' | 'columns' | 'rows';
};
export const DEFAULT_SETTINGS: Settings = {
  localOcrEnabled:true,
  selectionToolbar: true,
  highlightColor: 'yellow',
  annotationColors: [],
  locale: 'zh-CN',
  theme: 'light',
  followSystemTheme: true,
  formatToolbarVisible: true,
  font: 'sans',
  fontWeight: 400,
  startup: 'remember',
  resumeReading: true,
  fontSize: 18,
  lineHeight: 195,
  width: 740,
  zoom: 100,
  sourceZoom: 100,
  sourceWrap: true,
  sourceSync: true,
  sourceAutoReveal: true,
  sourceViewport: true,
  sourceLayout: 'auto',
};

export function clampSetting(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.min(max, Math.max(min, parsed))
    : fallback;
}

export function normalizeSettings(value?: Partial<Settings>): Settings {
  return {
    localOcrEnabled:value?.localOcrEnabled !== false,
    selectionToolbar: value?.selectionToolbar !== false,
    highlightColor: validAnnotationColor(value?.highlightColor)
      ? value.highlightColor
      : 'yellow',
    annotationColors: Array.isArray(value?.annotationColors)
      ? value.annotationColors
          .filter(
            (item) =>
              item &&
              typeof item.name === 'string' &&
              item.name.trim() &&
              /^#[0-9a-f]{6}$/i.test(item.value),
          )
          .slice(0, 24)
          .map((item) => ({
            name: item.name.trim().slice(0, 30),
            value: item.value.toLowerCase() as `#${string}`,
          }))
      : [],
    locale:
      value?.locale === 'en' || value?.locale === 'zh-TW'
        ? value.locale
        : 'zh-CN',
    // Preserve explicit legacy choices; only new preferences follow the system.
    theme: isTheme(value?.theme) ? value.theme : 'light',
    followSystemTheme:
      typeof value?.followSystemTheme === 'boolean'
        ? value.followSystemTheme
        : value?.theme == null,
    formatToolbarVisible: value?.formatToolbarVisible !== false,
    font:
      value?.font === 'serif' ||
      value?.font === 'sans' ||
      value?.font === 'smiley' ||
      value?.font === 'kai' ||
      value?.font === 'fangsong'
        ? value.font
        : DEFAULT_SETTINGS.font,
    fontWeight: clampSetting(value?.fontWeight, 400, 200, 900),
    startup:
      value?.startup === 'window' || value?.startup === 'fullscreen'
        ? value.startup
        : 'remember',
    resumeReading: value?.resumeReading !== false,
    fontSize: clampSetting(value?.fontSize, DEFAULT_SETTINGS.fontSize, 16, 24),
    lineHeight: clampSetting(
      value?.lineHeight,
      DEFAULT_SETTINGS.lineHeight,
      155,
      205,
    ),
    width: clampSetting(value?.width, DEFAULT_SETTINGS.width, 620, 980),
    zoom: clampSetting(value?.zoom, DEFAULT_SETTINGS.zoom, 50, 200),
    sourceZoom: clampSetting(value?.sourceZoom, 100, 50, 200),
    sourceWrap: value?.sourceWrap !== false,
    sourceSync: value?.sourceSync !== false,
    sourceAutoReveal: value?.sourceAutoReveal !== false,
    sourceViewport: value?.sourceViewport !== false,
    sourceLayout:
      value?.sourceLayout === 'columns' || value?.sourceLayout === 'rows'
        ? value.sourceLayout
        : 'auto',
  };
}

export const nativeWeight = (font: Settings['font']) =>
  !['serif', 'sans'].includes(font);
