import { ChevronRight } from 'lucide-react';
export function ChapterFoldMarker({ headingId, t }: { headingId: string; t: (key: string) => string }) {
  const folded = document.getElementById(headingId)?.querySelector('[data-chapter-fold][aria-expanded="false"]');
  return folded ? <span className="toc-fold-state" aria-label={t('正文已折叠')} title={t('正文已折叠')}><ChevronRight size={12} aria-hidden="true" /></span> : null;
}
