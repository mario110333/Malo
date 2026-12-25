import { useEffect, useState } from 'react';

/** Local formula draft preview; malformed source remains available for editing. */
export function StructuredFormulaPreview({ value, display, composing, t }: { value: string; display: boolean; composing: boolean; t: (key: string) => string }) {
  const [result, setResult] = useState<{ value: string; display: boolean; html: string | null }>();
  useEffect(() => {
    if (composing) return;
    let current = true;
    const timer = setTimeout(() => {
      void import('@/lib/structured-formula-renderer').then(({ renderStructuredFormula }) => {
        let html: string | null = null;
        try {
          if (value.length > 8192) throw new Error('formula-preview-budget');
          html = renderStructuredFormula(value, display);
        } catch { /* Preserve raw source instead of correcting or deleting it. */ }
        if (current) setResult({ value, display, html });
      }).catch(() => { if (current) setResult({ value, display, html: null }); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [value, display, composing]);
  return <div className="structured-formula-preview" aria-label={t('公式预览')}>
    {composing ? <output>{t('请完成输入后再采纳。')}</output> : result?.value === value && result.display === display ? result.html === null
      ? <output>{t('公式暂不能预览，源内容已保留。')}</output>
      : <div dangerouslySetInnerHTML={{ __html: result.html }} />
      : <output>{t('正在生成预览…')}</output>}
  </div>;
}
