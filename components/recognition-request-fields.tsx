import { useId } from 'react';
import type { OriginalRecognitionOptions } from '@/lib/original-recognition-backend';
import type { LocalOcrLanguage } from '@/lib/local-ocr-package';

export type RecognitionRequestFieldsChange = {
  documentId: string;
  options: OriginalRecognitionOptions;
};
export type RecognitionRequestFieldsProps = {
  documentId: string;
  mode: 'new' | 'resume';
  options: OriginalRecognitionOptions;
  disabled?: boolean;
  t: (key: string) => string;
  onChange: (change: RecognitionRequestFieldsChange) => void;
};
const languages: readonly { value: LocalOcrLanguage; label: string }[] = [
  { value: 'eng+chi_sim', label: '英语与简体中文' },
  { value: 'eng', label: '英语' },
  { value: 'chi_sim', label: '简体中文' },
];
const rotations = [
  { value: 0, label: '保持原方向' },
  { value: 90, label: '顺时针90°' },
  { value: 180, label: '旋转180°' },
  { value: 270, label: '逆时针90°' },
] as const;

// Controlled fields only. The parent owns the fixed material/task and chooses
// stored options for resume; this component does not create tasks or normalize
// old options on mount. Unexposed preprocessing/region parameters are retained.
export function RecognitionRequestFields({ documentId, mode, options, disabled = false, t, onChange }: RecognitionRequestFieldsProps) {
  const id = useId();
  const language = options.language ?? 'eng+chi_sim', rotation = options.rotation ?? 0;
  const editable = mode === 'new' && !disabled;
  return (
    <fieldset aria-label={t('识别参数')} disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <label htmlFor={id + '-language'}>
        <strong>{t('OCR语言')}</strong>
        <select id={id + '-language'} value={language} disabled={!editable} aria-describedby={id + '-help'} onChange={event => {
          const next = languages.find(item => item.value === event.currentTarget.value)?.value;
          if (editable && next !== undefined && next !== language) onChange({ documentId, options: { ...options, language: next } });
        }}>
          {languages.map(item => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
        </select>
      </label>
      <label htmlFor={id + '-rotation'}>
        <strong>{t('识别前旋转')}</strong>
        <select id={id + '-rotation'} value={rotation} disabled={!editable} aria-describedby={id + '-help'} onChange={event => {
          const next = rotations.find(item => String(item.value) === event.currentTarget.value)?.value;
          if (editable && next !== undefined && next !== rotation) onChange({ documentId, options: { ...options, rotation: next } });
        }}>
          {rotations.map(item => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
        </select>
      </label>
      <p id={id + '-help'} className="setting-help">
        {t('以下参数用于OCR，原件保持原状。')}{' '}
        {mode === 'resume' ? t('继续任务沿用原语言与旋转；修改参数请使用“新范围识别”。') : disabled ? t('当前操作完成后可修改参数。') : ''}
      </p>
    </fieldset>
  );
}
