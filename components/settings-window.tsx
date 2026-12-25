import { useSettingsPosition } from '@/hooks/use-settings-position';
import { UpdateCheck } from './update-check';
import { DocumentEnhancementSettings } from './document-enhancement-settings';
import { AiServiceSettings } from './ai-service-settings';
import { AiToolSettings } from './ai-tool-settings';
import type { AiSettingsDraftHandle } from './ai-settings-draft';
import { DialogFrame } from './dialog-frame';
import type { TaskSettingsPage } from './task-settings-context';
import type { DocumentEnhancementController } from '@/lib/document-enhancement';
import { WindowsIntegration } from './windows-integration';
import { BRAND } from '@/lib/brand';
import { THEMES, THEME_NAMES, type Theme } from '@/lib/themes';
import { BrandLogo } from './brand-logo';
import { openTaskModal } from '@/lib/dialog-focus';
import type { FileBridge } from '@/lib/native-files';
import { license as appLicense, maloChannel, version as appVersion } from '../package.json';
import { AnnotationColorSettings } from './annotation-color-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SettingsCategoryIcon, SettingsShortcuts } from './settings-navigation';
import { ReadingTypeSettings } from './reading-type-settings';
import { MaloIcon } from './malo-icon';
import {
  Maximize,
  FolderOpen,
  Check,
} from 'lucide-react';
import {
  LayoutControl,
  layoutControls,
  type LayoutKey,
} from './layout-control';
import { Button } from './ui/button';
import { translate } from '@/lib/i18n';
import { translateAiSettings } from '@/lib/ai-settings-i18n';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/settings';
import './ai-settings-navigation.css';

const aiPages = [
  { id: 'AI 服务', label: '服务配置' },
  { id: '管理工具', label: '工具管理' },
] as const;
type AiPage = typeof aiPages[number]['id'];

type Props = {
  enhancement?:DocumentEnhancementController;
  taskBusy?:boolean;
  enhancementRequest?:number;
  destination?:TaskSettingsPage;
  onReturnTask?:()=>void;
  returnTaskLabel?:string;
  updateBridge?: FileBridge;
  canPeek: boolean;
  open: boolean;
  onClose: () => void;
  settings: Settings;
  resolvedTheme?: Theme;
  onChange: (value: Settings) => void;
  desktop: boolean;
  sendWindow: (message: string) => void;
  author: string;
  onAuthor: (value: string) => void;
};
export function SettingsWindow({
  enhancement,taskBusy,enhancementRequest,destination,onReturnTask,returnTaskLabel,
  updateBridge,
  canPeek,
  open,
  onClose,
  settings,
  resolvedTheme = settings.theme,
  onChange,
  desktop,
  sendWindow,
  author,
  onAuthor,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const [category, setCategory] = useState('排版');
  // A settings opening is one trial session, even when changing categories.
  const layoutValues = (value: Settings) => ({
    font: value.font,
    fontSize: value.fontSize,
    fontWeight: value.fontWeight,
    lineHeight: value.lineHeight,
    width: value.width,
  });
  const [layoutSession, setLayoutSession] = useState(() => ({
    open,
    initial: layoutValues(settings),
  }));
  if (layoutSession.open !== open) {
    setLayoutSession({ open, initial: layoutValues(settings) });
  }
  const layoutChanged = Object.entries(layoutSession.initial).some(
    ([key, value]) => settings[key as keyof typeof layoutSession.initial] !== value,
  );
  const [categoryRequest,setCategoryRequest]=useState(0);
  const [aiPage, setAiPage] = useState<AiPage>('AI 服务');
  if(enhancementRequest&&categoryRequest!==enhancementRequest){
    setCategoryRequest(enhancementRequest);
    setCategory(destination==='管理工具'?'AI 服务':destination==='批注配色'?'外观':destination??'文档增强');
    setAiPage(destination==='管理工具'?'管理工具':'AI 服务');
  }
  const [visitedAiPages, setVisitedAiPages] = useState<AiPage[]>([]);
  if (!open && visitedAiPages.length) {
    setVisitedAiPages([]);
  } else if (open && category === 'AI 服务' && !visitedAiPages.includes(aiPage)) {
    setVisitedAiPages([...visitedAiPages, aiPage]);
  }
  const serviceDraft = useRef<AiSettingsDraftHandle>(null);
  const toolDraft = useRef<AiSettingsDraftHandle>(null);
  const [writingService, setWritingService] = useState(false);
  const [savingDrafts, setSavingDrafts] = useState(false);
  const [closePrompt, setClosePrompt] = useState<{ finish: () => void } | null>(null);
  if (!open && closePrompt) setClosePrompt(null);
  const t = (text: string) => translateAiSettings(settings.locale, text) ?? translate(settings.locale, text);
  const keepPositions = useSettingsPosition(open,settings);
  const update = (patch: Partial<Settings>) => {
    keepPositions(patch);
    onChange({ ...settings, ...patch });
  };
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) return openTaskModal(dialog);
  }, [open]);
  useEffect(() => {
    if (!open || !enhancementRequest || !destination) return;
    const frame = requestAnimationFrame(() => {
      const colors = destination === '批注配色';
      const section = ref.current?.querySelector<HTMLElement>(colors ? '.custom-annotation-colors' : '#settings-page-title');
      if (colors) section?.scrollIntoView({block:'start'});
      section?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [open, enhancementRequest, destination]);
  const [activeLayout, setActiveLayout] = useState<LayoutKey | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerHeld = useRef(false);
  const editingInput = useRef(false);
  const clearTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const settle = useCallback(() => {
    clearTimer();
    if (!pointerHeld.current && !editingInput.current)
      timer.current = setTimeout(() => setActiveLayout(null), 120);
  }, [clearTimer]);
  useEffect(() => {
    const release = () => {
      pointerHeld.current = false;
      settle();
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    const deactivate = () => {
      pointerHeld.current = false;
      editingInput.current = false;
      clearTimer();
      setActiveLayout(null);
    };
    window.addEventListener('blur', deactivate);
    return () => {
      clearTimer();
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', deactivate);
    };
  }, [clearTimer, settle]);
  const begin = (key: LayoutKey) => {
    if (!canPeek) return;
    clearTimer();
    setActiveLayout(key);
  };
  const resetPeek = () => {
    clearTimer();
    pointerHeld.current = false;
    editingInput.current = false;
    setActiveLayout(null);
  };
  const finishClosing = (finish: () => void) => {
    setClosePrompt(null);
    resetPeek();
    finish();
  };
  const requestClose = (finish = onClose, serviceFinished = false) => {
    if ((writingService && !serviceFinished) || savingDrafts || closePrompt) return;
    if (toolDraft.current?.isDirty() || serviceDraft.current?.isDirty()) {
      setClosePrompt({ finish });
    } else {
      finishClosing(finish);
    }
  };
  const saveAndClose = async () => {
    if (!closePrompt || savingDrafts) return;
    setSavingDrafts(true);
    try {
      for (const [page, draft] of [['管理工具', toolDraft.current], ['AI 服务', serviceDraft.current]] as const) {
        if (draft?.isDirty() && !await draft.save()) {
          setCategory('AI 服务');
          setAiPage(page);
          setClosePrompt(null);
          return;
        }
      }
      finishClosing(closePrompt.finish);
    } finally {
      setSavingDrafts(false);
    }
  };
  const selectAiPage = (page: AiPage) => {
    if (aiPage === page) return;
    pageRef.current?.scrollTo({ top: 0 });
    setAiPage(page);
  };
  const showUpdates = () => {
    setCategory('关于');
    requestAnimationFrame(() => {
      if (!ref.current?.open) return;
      const updates = ref.current.querySelector<HTMLElement>('.update-check');
      const check = updates?.querySelector<HTMLButtonElement>('button:enabled:not([aria-disabled="true"])');
      (check ?? updates)?.focus();
    });
  };
  const categories = ['排版','外观','通用','AI 服务','文档增强','关于'] as const;
  const resetLayout = () =>
    update(layoutValues(DEFAULT_SETTINGS));
  return (
    <dialog
      ref={ref}
      className={`settings-window ${category === '外观' ? 'settings-appearance' : ''} ${category === '通用' ? 'settings-general' : ''} ${category === '关于' ? 'settings-about' : ''} ${activeLayout ? 'is-peeking' : ''}`}
      data-settings-page={category}
      aria-labelledby={onReturnTask ? 'settings-page-title' : 'settings-title'}
      onKeyDownCapture={() => {
        ref.current?.setAttribute('data-input-method', 'keyboard');
      }}
      onPointerDownCapture={() => {
        ref.current?.removeAttribute('data-input-method');
      }}
      onCancel={event=>{
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (activeLayout) resetPeek(); else requestClose();
      }}
    >
      <div className="settings-window-body">
        <nav
          className="settings-nav"
          aria-label={t('设置')}
          inert={!!activeLayout}
        >
          <h2 id="settings-title">{t('设置')}</h2>
          {categories.map(label => (
            <button
              key={label}
              title={label === '关于' ? t('关于Malo') : t(label)}
              aria-label={label === '关于' ? t('关于Malo') : t(label)}
              aria-current={category === label ? 'page' : undefined}
              disabled={writingService}
              onClick={() => {
                resetPeek();
                if (category !== label) pageRef.current?.scrollTo({ top: 0 });
                setCategory(label);
              }}
            >
              <SettingsCategoryIcon name={label} />
              {t(label)}
            </button>
          ))}
        </nav>
        <section
          ref={pageRef}
          className="settings-page"
          aria-label={t(category)+' · '+t('设置')}
        >
          <header className="settings-window-head" inert={!!activeLayout}>
            <h3 id="settings-page-title" tabIndex={-1}>{t(category)}</h3>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('关闭设置')}
              disabled={writingService || savingDrafts}
              onClick={() => requestClose()}
            >
              <MaloIcon name="close" size={19} />
            </Button>
          </header>
          {category === '排版' && (
            <>
              <div className="font-settings-grid" inert={!!activeLayout}>
                {open && <ReadingTypeSettings settings={settings} t={t} update={update}/>}
              </div>
              <div className="layout-controls">
                {layoutControls.map((item) => (
                  <div
                    key={item.key}
                    className="layout-control-slot"
                    inert={!!activeLayout && activeLayout !== item.key}
                  >
                    <LayoutControl
                      item={item}
                      value={settings[item.key]}
                      locale={settings.locale}
                      active={activeLayout === item.key}
                      onChange={(value) => update({ [item.key]: value })}
                      onPointerStart={() => {
                        pointerHeld.current = true;
                        begin(item.key);
                      }}
                      onActivity={() => {
                        begin(item.key);
                        settle();
                      }}
                      onInputStart={() => {
                        editingInput.current = true;
                        begin(item.key);
                      }}
                      onInputEnd={() => {
                        editingInput.current = false;
                        settle();
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="layout-foot" inert={!!activeLayout}>
                <Button variant="ghost" className="reset-layout" onClick={resetLayout}>
                  {t('恢复默认排版')}
                </Button>
                <Button
                  variant="ghost"
                  className="restore-layout"
                  disabled={!layoutChanged}
                  onClick={() => update(layoutSession.initial)}
                  title={t('只还原本次打开设置后的排版调整，不改变配色、缩放或正文。')}
                >
                  <MaloIcon name="undo" size={15} />
                  {t('还原本次调整')}
                </Button>
              </div>
            </>
          )}
          {category === '外观' && (
            <>
              <div className="setting-group appearance-themes">
                <div className="theme-choices">
                  {THEMES.map((theme) => {
                    const selected = resolvedTheme === theme;
                    return (
                      <button
                        key={theme}
                        type="button"
                        className={`theme-sample sample-${theme} ${selected ? 'active' : ''}`}
                        aria-pressed={selected}
                        aria-label={t(THEME_NAMES[theme])}
                        title={t(THEME_NAMES[theme])}
                        onClick={() =>
                          update({ theme, followSystemTheme: false })
                        }
                      >
                        <span className="theme-reading-preview" aria-hidden="true">
                          <span/><b/><i/>
                        </span>
                        <span className="theme-sample-label">
                          {t(THEME_NAMES[theme])}
                          <span
                            className="theme-selected-mark"
                            aria-hidden="true"
                          >
                            {selected && <Check />}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <label className="check-setting system-theme-setting">
                  <span>{t('跟随系统')}<small id="system-theme-description">
                    {t('当前外观')} · {t(THEME_NAMES[resolvedTheme])}
                  </small></span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={t('跟随系统')}
                    aria-describedby="system-theme-description"
                    checked={settings.followSystemTheme}
                    aria-checked={settings.followSystemTheme}
                    onChange={(event) =>
                      update({
                        followSystemTheme: event.target.checked,
                        theme: resolvedTheme,
                      })
                    }
                  />
                </label>
              </div>
              <AnnotationColorSettings
                selected={settings.highlightColor} onSelect={highlightColor=>update({highlightColor})}
                colors={settings.annotationColors}
                onChange={(annotationColors, replaced) =>
                  update({
                    annotationColors,
                    ...(replaced && settings.highlightColor === replaced.from
                      ? { highlightColor: replaced.to }
                      : {}),
                  })
                }
                t={t}
              />
            </>
          )}
          {open && visitedAiPages.length > 0 && <div className="general-settings settings-ai-session" hidden={category !== 'AI 服务'}>
            <fieldset className="settings-ai-tabs" aria-label={t('AI 设置')}>
              {aiPages.map(({ id, label }) => <Button key={id} size="sm" variant="ghost" aria-pressed={id === aiPage}
                disabled={writingService} onClick={() => selectAiPage(id)}>{t(label)}</Button>)}
            </fieldset>
            {visitedAiPages.includes('AI 服务') && <div hidden={aiPage !== 'AI 服务'}>
              <AiServiceSettings ref={serviceDraft} t={t} onWriting={setWritingService}
                onReturn={onReturnTask ? () => requestClose(onReturnTask, true) : undefined} />
            </div>}
            {visitedAiPages.includes('管理工具') && <div hidden={aiPage !== '管理工具'}>
              <AiToolSettings ref={toolDraft} t={t} active={category === 'AI 服务' && aiPage === '管理工具'} />
            </div>}
          </div>}
          {category === '文档增强' && enhancement && open && <div className="general-settings">
            <DocumentEnhancementSettings controller={enhancement} enabled={settings.localOcrEnabled}
              onEnabledChange={localOcrEnabled=>update({localOcrEnabled})} taskBusy={taskBusy}
              onReturn={onReturnTask ? () => requestClose(onReturnTask) : undefined}
              returnLabel={returnTaskLabel} onUpdates={showUpdates} t={t}/>
          </div>}
          {category === '通用' && (
            <div className="general-settings">
              <section className="settings-section">
                <h4>{t('阅读操作')}</h4>
                <label className="check-setting">
                  <span>
                    <strong>{t('选择文字后显示悬浮工具栏')}</strong>
                    <small id="selection-toolbar-description">
                      {t('只在完成选区后显示。')}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    aria-label={t('选择文字后显示悬浮工具栏')}
                    aria-describedby="selection-toolbar-description"
                    checked={settings.selectionToolbar}
                    onChange={(event) =>
                      update({ selectionToolbar: event.target.checked })
                    }
                  />
                </label>
                <label className="check-setting">
                  <span>
                    <strong>{t('打开文档时继续上次阅读')}</strong>
                    <small id="resume-reading-description">
                      {t('仍按文档分别记录阅读位置。')}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    aria-label={t('打开文档时继续上次阅读')}
                    aria-describedby="resume-reading-description"
                    checked={settings.resumeReading}
                    onChange={(event) =>
                      update({ resumeReading: event.target.checked })
                    }
                  />
                </label>
                <label className="check-setting">
                  <span><strong>{t('显示格式工具')}</strong></span>
                  <input type="checkbox" aria-label={t('显示格式工具')}
                    checked={settings.formatToolbarVisible}
                    onChange={event => update({formatToolbarVisible:event.target.checked})}/>
                </label>
                <label className="field-label general-field author-setting">
                  <span className="general-field-copy">
                    <strong>{t('作者署名')}</strong>
                    <small id="settings-author-description">
                      {t('用于批注和回复。')}
                    </small>
                  </span>
                  <input
                    aria-label={t('作者署名')}
                    aria-describedby="settings-author-description"
                    placeholder={t('填写你的署名')}
                    value={author}
                    onChange={(event) => onAuthor(event.target.value)}
                  />
                </label>
              </section>
              <section className="settings-section">
                <h4>{t('界面语言')}</h4>
                <label className="field-label general-field">
                  <span className="general-field-copy">
                    <strong>{t('语言')}</strong>
                  </span>
                  <select
                    aria-label={t('界面语言')}
                    value={settings.locale}
                    onChange={(event) =>
                      update({
                        locale: event.target.value as Settings['locale'],
                      })
                    }
                  >
                    <option value="zh-CN">简体中文</option>
                    <option value="zh-TW">繁體中文</option>
                    <option value="en">English</option>
                  </select>
                </label>
              </section>
              <section className="settings-section">
                <h4>{t('打开软件时')}</h4>
                <label className="field-label general-field">
                  <span className="general-field-copy">
                    <strong>{t('启动窗口模式')}</strong>
                  </span>
                  <select
                    aria-label={t('启动窗口模式')}
                    aria-describedby="settings-startup-description"
                    value={settings.startup}
                    disabled={!desktop}
                    onChange={(event) =>
                      update({
                        startup: event.target.value as Settings['startup'],
                      })
                    }
                  >
                    <option value="remember">{t('保持上次窗口形态')}</option>
                    <option value="fullscreen">{t('全屏阅读')}</option>
                    <option value="window">{t('普通窗口')}</option>
                  </select>
                </label>
                <p className="setting-help" id="settings-startup-description">
                  {t(
                    desktop
                      ? '下次启动生效。F11 切换全屏，Esc 退出全屏。'
                      : '窗口模式在 Windows 桌面版中生效。',
                  )}
                </p>
                {desktop && (
                  <Button
                    variant="outline"
                    onClick={() => sendWindow('toggle-fullscreen')}
                  >
                    <Maximize />
                    {t('切换全屏')}
                  </Button>
                )}
              </section>
              {desktop && (
                <WindowsIntegration bridge={updateBridge} active={open} t={t} />
              )}
              <section className="settings-section recover-section">
                <h4>{t('恢复保存副本')}</h4>
                {desktop && (
                  <div className="recover-action">
                    <Button
                      variant="outline"
                      onClick={() => requestClose(() => {
                        onClose();
                        sendWindow('recover-file-copy');
                      })}
                    >
                      <FolderOpen />
                      {t('选择副本')}
                    </Button>
                  </div>
                )}
                <p className="setting-help">
                  {t(
                    desktop
                      ? '选择保存时生成的副本，恢复为新文件。原文件与副本都会保留。'
                      : '恢复保存副本仅在 Windows 桌面版中可用。',
                  )}
                </p>
              </section>
              <SettingsShortcuts t={t}/>
            </div>
          )}
          {category === '关于' && (
            <>
              <div className="about-brand">
                <BrandLogo />
                <div>
                  <strong>
                    {BRAND.name} · {BRAND.chineseName}
                  </strong>
                  <small className="about-version">{maloChannel === 'development' && <>{t('开发版')} · </>}v{appVersion}</small>
                  <p className="setting-help">
                    {t('让文字与公式都适合静心阅读。')}
                  </p>
                  <p className="setting-help about-developer">
                    <span>{t('开发者')}</span>
                    <strong>{BRAND.developer}</strong>
                  </p>
                </div>
              </div>
              <div className="settings-columns about-settings">
                <div>
                  <h4>{t('软件更新')}</h4>
                  <UpdateCheck bridge={updateBridge} active={open} t={t} />
                </div>
                <div>
                  <section className="settings-section license-section">
                    <h4>{t('字体与开源许可')}</h4>
                    <p className="setting-help">
                      Malo · {appLicense}
                      <br />
                      KaTeX / markdown-it · MIT
                      <br />
                      Noto / Smiley Sans · SIL OFL 1.1
                      <br />
                      Smiley Sans · atelierAnchor
                      <br />
                      KaiTi / FangSong · Windows
                    </p>
                  </section>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
      {closePrompt && <DialogFrame
        className="ai-settings-close"
        title={t('保存 AI 设置？')}
        closeLabel={t('关闭')}
        initialFocus="[data-keep-settings]"
        busy={savingDrafts}
        onClose={() => setClosePrompt(null)}
        actions={<>
          <Button data-keep-settings variant="outline" disabled={savingDrafts} onClick={() => setClosePrompt(null)}>
            {t('继续编辑')}
          </Button>
          <Button variant="outline" disabled={savingDrafts} onClick={() => finishClosing(closePrompt.finish)}>
            {t('放弃修改')}
          </Button>
          <Button disabled={savingDrafts} onClick={() => void saveAndClose()}>{t('保存并关闭')}</Button>
        </>}
      >
        <p>{t('本次设置有未保存的修改。')}</p>
      </DialogFrame>}
    </dialog>
  );
}
