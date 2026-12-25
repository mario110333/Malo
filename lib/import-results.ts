export type ImportStatus = 'pending' | 'added' | 'existing' | 'skipped' | 'failed' | 'unprocessed' | 'unconfirmed';
export type ImportResultItem = {
  key: string;
  name: string;
  kind: 'file' | 'folder';
  path?: string;
  status: ImportStatus;
  reason?: string;
  error?: string;
  warning?: string;
  details?: string[];
  documentId?: string;
  folderId?: string;
};
export type ImportResult = { id: string; order: number; items: ImportResultItem[]; complete: boolean; cancelled: boolean; error?: string };
export type ImportOutcome = Omit<ImportResultItem, 'key' | 'name' | 'kind' | 'path'>;
let importSequence = 0;
export const nextImportOrder = () => ++importSequence;

// Only opening this exact document can stand in for a full import receipt.
export function singleImportSuccess(result: ImportResult | null) {
  if (!result?.complete || result.cancelled || result.error || result.items.length !== 1) return;
  const [item] = result.items;
  if (item.kind === 'file' && item.documentId && !item.error && !item.warning && !item.details?.length &&
      (item.status === 'added' || item.status === 'existing')) return item;
}

export function finishImportResult(result: ImportResult, cancelled: boolean, error?: string): ImportResult {
  return { ...result, complete: true, cancelled, error, items: result.items.map(item => item.status === 'pending'
    ? { ...item, status: 'unprocessed', reason: cancelled ? '已取消，未处理；此前提交的结果保留。' : error ? '前一项未完成，尚未处理此项。' : '尚未处理此项。' }
    : item) };
}
export function importCounts(result: ImportResult, kind: 'file' | 'folder' = 'file') {
  const counts: Record<ImportStatus, number> = { pending: 0, added: 0, existing: 0, skipped: 0, failed: 0, unprocessed: 0, unconfirmed: 0 };
  for (const item of result.items) if (item.kind === kind) counts[item.status]++;
  return counts;
}
export function importSummary(result: ImportResult, t: (key: string, values?: Record<string, string | number>) => string) {
  const files = importCounts(result), folders = importCounts(result, 'folder');
  return t('导入结果：新增 {added}，已有 {existing}，跳过 {skipped}，失败 {failed}', files)
    + (files.unprocessed ? t('，未处理 {n}', { n: files.unprocessed }) : '')
    + (files.unconfirmed ? t('，待核对 {n}', { n: files.unconfirmed }) : '')
    + (result.items.some(item => item.kind === 'folder') ? t('；文件夹新增 {added}，已有 {existing}，跳过 {skipped}，失败 {failed}', folders) : '')
    + (folders.unprocessed ? t('，文件夹未处理 {n}', { n: folders.unprocessed }) : '')
    + (folders.unconfirmed ? t('，文件夹待核对 {n}', { n: folders.unconfirmed }) : '')
    + (result.items.some(item => item.kind === 'folder' && item.warning) ? t('，{n} 个文件夹有扫描提示', { n: result.items.filter(item => item.kind === 'folder' && item.warning).length }) : '')
    + (result.cancelled ? t('（含取消项，已提交结果保留）') : '');
}
export function nativeImportStart(data: unknown): ImportResult | null {
  if (!data || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  if (value.type !== 'file-import-start' || typeof value.batchId !== 'string' || !value.batchId || !Array.isArray(value.items) || value.items.length > 10_000) return null;
  const items: ImportResultItem[] = [];
  for (const entry of value.items) {
    if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string' || typeof entry.name !== 'string' || typeof entry.path !== 'string' || !['file', 'folder'].includes(entry.kind)) return null;
    items.push({ key: entry.key, name: entry.name, path: entry.path, kind: entry.kind, status: 'pending' });
  }
  if (new Set(items.map(item => item.key)).size !== items.length) return null;
  return { id: value.batchId, order: nextImportOrder(), items, complete: false, cancelled: false };
}
export function nativeImportReason(code: string) {
  return code === 'not-found' ? '原位置不存在或已移动，未读取此文件。'
    : code === 'access-denied' ? '没有读取权限，请检查原文件或目录权限。'
    : code === 'encoding-required' || code === 'invalid-encoding' ? '文件编码未能读取，请重新选择合适的编码。'
    : '读取文件或接入目录失败，请检查原位置和权限。';
}
