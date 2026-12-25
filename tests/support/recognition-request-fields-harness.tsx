import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RecognitionRequestFields, type RecognitionRequestFieldsChange } from '../../components/recognition-request-fields';
import { recognitionRequestMessages } from '../../lib/recognition-request-i18n';
import { DialogFrame } from '../../components/dialog-frame';
import { Button } from '../../components/ui/button';
import { translate, type Locale } from '../../lib/i18n';
import type { OriginalRecognitionOptions } from '../../lib/original-recognition-backend';
import '../../app/globals.css';
import '../../app/settings-window.css';
import '../../app/tools.css';
import '../../app/editing-upgrade.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/comparison-b4.css';
import '../../app/compact-search.css';
import '../../app/theme-colors.css';
import '../../app/unified-workflow.css';

type Theme = 'light' | 'dark' | 'paper' | 'ink';
const drafts: Record<string, OriginalRecognitionOptions> = {
  A: { preferDigitalText: false, scale: 1.5, maxPixels: 8_000_000, region: { x: 10, y: 20, width: 30, height: 40 } },
  B: { language: 'chi_sim', rotation: 270, scale: 2 },
};
const saved: Record<string, OriginalRecognitionOptions> = { A: { language: 'eng', rotation: 90, scale: 3 }, B: {} };
type FixtureState = { documentId: string; mode: 'new' | 'resume'; options: Record<string, OriginalRecognitionOptions>; changes: RecognitionRequestFieldsChange[]; busy: boolean };
declare global { interface Window { recognitionRequestFixture: {
  read(): FixtureState;
  setDocument(id: 'A' | 'B'): void; setMode(mode: 'new' | 'resume'): void;
  setBusy(value: boolean): void; setLocale(value: Locale): void; setTheme(value: Theme): void;
}; } }
function Harness() {
  const [state, setState] = useState<FixtureState>({ documentId: 'A', mode: 'new', options: structuredClone(drafts), changes: [], busy: false });
  const [locale, setLocale] = useState<Locale>('zh-CN'), [theme, setTheme] = useState<Theme>('light');
  const [open, setOpen] = useState(true);
  const t = (key: string) => {
    const local = recognitionRequestMessages[key];
    return locale === 'zh-CN' || !local ? translate(locale, key) : local[locale === 'en' ? 0 : 1];
  };
  useEffect(() => {
    document.documentElement.className = `theme-${theme}${theme === 'dark' || theme === 'ink' ? ' dark' : ''}`;
    document.documentElement.lang = locale;
  }, [locale, theme]);
  useEffect(() => {
    window.recognitionRequestFixture = {
      read: () => structuredClone(state),
      setDocument: documentId => setState(current => ({ ...current, documentId })),
      setMode: mode => setState(current => ({ ...current, mode })),
      setBusy: busy => setState(current => ({ ...current, busy })),
      setLocale, setTheme,
    };
  }, [state]);
  return <div className="reader-shell">{open && <DialogFrame title={t('识别原件')} className="library-task-dialog" closeLabel={t('取消')} onClose={() => setOpen(false)} initialFocus="#fixture-pages"
    actions={<><Button variant="ghost" onClick={() => setOpen(false)}>{t('取消')}</Button><Button disabled={state.busy}>{t(state.mode === 'resume' ? '继续识别' : '开始识别')}</Button></>}>
    <p>{state.documentId === 'A' ? 'Frozen original A.pdf' : 'Frozen original B.pdf'}</p>
    <label htmlFor="fixture-pages"><strong>{t('识别页码')}</strong><input id="fixture-pages" defaultValue="1,3-5" disabled={state.mode === 'resume'}/></label>
    <RecognitionRequestFields documentId={state.documentId} mode={state.mode} options={state.mode === 'resume' ? saved[state.documentId] : state.options[state.documentId]} disabled={state.busy} t={t}
      onChange={change => setState(current => current.documentId !== change.documentId || current.mode !== 'new' || current.busy ? current : ({ ...current, options: { ...current.options, [change.documentId]: change.options }, changes: [...current.changes, structuredClone(change)] }))}/>
  </DialogFrame>}</div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Harness /></StrictMode>);
