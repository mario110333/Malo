import { pathKey } from '@/lib/library-workspace';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import type { Props, Row } from './library-panel-model';

/** The root ID and path captured by the error entry own every action and detail. */
export function LibraryFolderErrorDialog({ p, target, onClose }: {
  p: Pick<Props, 'workspace' | 'local' | 'bridge' | 'busy' | 't'>;
  target: Row;
  onClose: () => void;
}) {
  const { t, local } = p;
  const root = p.workspace.roots.find(root => root.id === target.id && pathKey(root.path) === pathKey(target.path ?? ''));
  const issue = root && local.issues[root.id]?.path && pathKey(local.issues[root.id].path) === pathKey(root.path) ? local.issues[root.id] : undefined;
  const scanning = !!root && Object.keys(local.activity).some(path => pathKey(path) === pathKey(root.path));
  const disabled = !root || !p.bridge || p.busy || scanning;
  const relocate = () => {
    if (disabled) return;
    onClose();
    void local.add(undefined, target.id);
  };
  return <DialogFrame title={t('文件夹状态')} onClose={onClose} closeLabel={t('关闭')} className="library-task-dialog folder-recovery-dialog" actions={<>
    <Button variant="ghost" onClick={onClose}>{t('关闭')}</Button>
    <Button variant={issue?.kind === 'missing' || issue?.kind === 'access' ? 'outline' : 'default'} disabled={disabled} onClick={() => root && void local.refresh(root.path, true)}>{t('刷新')}</Button>
    <Button variant={issue?.kind === 'missing' || issue?.kind === 'access' ? 'default' : 'outline'} disabled={disabled} onClick={relocate}>{t('重新定位…')}</Button>
    {scanning && root && <Button variant="outline" onClick={() => void local.cancel(root.path)}>{t('取消扫描')}</Button>}
  </>}>
    <p className="folder-recovery-path">{target.path}</p>
    {!root ? <p role="alert">{t('此文件夹已移除或位置已变化，请关闭后从当前文件夹重新打开。')}</p> : <>
      {root.error ? <p role="alert">{root.error}</p> : <output>{t('此文件夹已恢复，可以继续阅读。')}</output>}
      {scanning && <output>{t('正在刷新此文件夹，已保留的文档和草稿仍可使用。')}</output>}
      {issue?.kind === 'permission' && <p>{t('请先检查电脑上的访问权限，再刷新。重新定位也可以重新选择此目录。')}</p>}
      {!!issue?.details.length && <><h3>{t('未能读取的位置')}</h3><ul>{issue.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul></>}
      {!p.bridge && <p>{t('请在 Windows 桌面版中刷新或重新定位本地文件夹。')}</p>}
      <p>{t('这些操作不会移动或删除磁盘文件；取消仍保留已有文档、草稿和排除项。')}</p>
    </>}
  </DialogFrame>;
}
