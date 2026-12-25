import type { ExportResourceIssue, ExportResourceLocation } from '@/lib/export-resource-issue';
import { FileText } from 'lucide-react';
import { Button } from './ui/button';

const locationLabels: Record<ExportResourceLocation['kind'], string> = {
  image: '定位图片 · 第{n}行', definition: '定位引用定义 · 第{n}行', formula: '定位公式 · 第{n}行',
  diagram: '定位图表 · 第{n}行', link: '定位链接 · 第{n}行', table: '定位表格 · 第{n}行',
};

export function ExportRepairNotice({ name, side, onResume, onEnd, issues, message, onLocate, onLocateStructured, t }: {
  name: string;
  issues: ExportResourceIssue[];
  message?: string;
  onLocate: (source: string, location: ExportResourceLocation) => void;
  onLocateStructured?: (issue: ExportResourceIssue) => void;
  side?: string;
  onResume: () => void;
  onEnd: () => void;
  t: (key: string, values?: Record<string, string | number>) => string;
}) {
  return <output className="document-resource-notice export-repair-notice" data-reader-tool>
    <FileText aria-hidden="true" />
    <span><strong>{t('导出参数已保留')} · {side ? `${side} · ` : ''}{name}</strong>
      <small>{message ?? t('修复后返回导出，将重新读取稿件和图片。')}</small>
      {issues.some(issue => !issue.locations.length && !issue.structured) && <small>{t('以下资源无法可靠定位；可手动检查后返回导出。')} {issues.filter(issue => !issue.locations.length && !issue.structured).map(issue => issue.source || t('图片地址为空')).join(' · ')}</small>}
      {issues.filter(issue => issue.structured).map(issue => <Button key={issue.structured!.blockId} variant="ghost" onClick={() => onLocateStructured?.(issue)}>{t('定位结构稿对象')} · {issue.structured!.blockId}</Button>)}
      <span className="export-repair-locations">{issues.flatMap(issue => issue.locations.map(location => <Button key={issue.source + ':' + location.kind + ':' + location.line} variant="ghost" onClick={() => onLocate(issue.source, location)}>{t(locationLabels[location.kind], { n: location.line })}</Button>))}</span></span>
    <div><Button variant="ghost" onClick={onEnd}>{t('结束导出')}</Button>
      <Button variant="outline" onClick={onResume}>{t('返回导出')}</Button></div>
  </output>;
}
