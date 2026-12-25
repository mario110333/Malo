import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { libraryTitle, libraryFolderPath } from '@/lib/library-metadata';
import { X } from 'lucide-react';
import { descendantIds, pathKey, withinRoot } from '@/lib/library-workspace';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { LibraryFolderErrorDialog } from './library-folder-error-dialog';
import type {
  Props,
  Row,
  LibraryModal,
  LibraryRemoveMode,
} from './library-panel-model';
import type { LibraryPanelOrganization } from './use-library-panel-organization';
import type { LibraryPanelRemoval } from './use-library-panel-removal';

export function LibraryPanelDialogs({
  p,
  modal,
  setModal,
  removeMode,
  targets,
  parent,
  setParent,
  name,
  setName,
  includeContents,
  setIncludeContents,
  sources,
  organization,
  removal,
  removeBusy,
}: {
  p: Pick<
    Props,
    | 'docs'
    | 'workspace'
    | 'pendingNotes'
    | 'setWorkspace'
    | 't'
    | 'busy'
    | 'bridge'
    | 'local'
    | 'onRelink'
    | 'onOpen'
    | 'onBackup'
    | 'onRestore'
    | 'error'
  >;
  modal: LibraryModal;
  setModal: Dispatch<SetStateAction<LibraryModal>>;
  removeMode: LibraryRemoveMode;
  targets: Row[];
  parent: string;
  setParent: Dispatch<SetStateAction<string>>;
  name: string;
  setName: Dispatch<SetStateAction<string>>;
  includeContents: boolean;
  setIncludeContents: Dispatch<SetStateAction<boolean>>;
  sources: Map<string, string>;
  organization: LibraryPanelOrganization;
  removal: LibraryPanelRemoval;
  removeBusy: boolean;
}) {
  const { docs, workspace: w, setWorkspace, t } = p;
  const { move, updateDocuments, createFolder } = organization;
  const { plannedRemoval, removalHasDraft, movedCount, remove } = removal;
  const propertyDoc=modal==='properties'&&targets[0]?.kind==='doc'?docs.find(doc=>doc.id===targets[0]?.id):undefined;
  const title=useMemo(()=>propertyDoc?libraryTitle(propertyDoc,t):'',[propertyDoc,t]);
  const pending=modal==='remove'?p.pendingNotes?.(plannedRemoval.documentIds)??0:0;
  const [tagHistory, setTagHistory] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem('moonreader-tag-history') ?? '[]',
      );
      return Array.isArray(saved)
        ? saved
            .filter((tag): tag is string => typeof tag === 'string')
            .slice(0, 100)
        : [];
    } catch {
      return [];
    }
  });
  const [hiddenTags, setHiddenTags] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem('moonreader-hidden-tags') ?? '[]',
      );
      return Array.isArray(saved)
        ? saved
            .filter((tag): tag is string => typeof tag === 'string')
            .slice(0, 100)
        : [];
    } catch {
      return [];
    }
  });
  const knownTags = [
    ...new Set([...tagHistory, ...docs.flatMap((doc) => doc.tags ?? [])]),
  ].filter((tag) => !hiddenTags.includes(tag));
  const chosenTags = [
    ...new Set(
      name
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  useEffect(() => {
    localStorage.setItem('moonreader-tag-history', JSON.stringify(tagHistory));
    localStorage.setItem('moonreader-hidden-tags', JSON.stringify(hiddenTags));
  }, [tagHistory, hiddenTags]);
  return (
    <>
      {modal === 'folder-error' && targets[0] && <LibraryFolderErrorDialog p={p} target={targets[0]} onClose={() => setModal(null)} />}
      {modal && modal !== 'remove' && modal !== 'restore' && modal !== 'folder-error' && (
        <DialogFrame
          title={t(
            {
              folder: '新建库内文件夹',
              move: '移到库内文件夹',
              properties: '属性',
              backup: '备份与恢复',
              details: '操作详情',
            }[modal],
          )}
          onClose={() => setModal(null)}
          className="library-task-dialog"
          closeLabel={t('关闭')}
          initialFocus={modal === 'folder' ? 'input[required]' : undefined}
          busy={modal === 'backup' && p.busy}
          actions={
            <>
              {(modal === 'folder' || modal === 'move') && (
                <Button variant="outline" onClick={() => setModal(null)}>
                  {t('取消')}
                </Button>
              )}
              {modal === 'folder' && (
                <Button type="submit" form="library-folder-form" disabled={!name.trim()||organization.folderExists}>
                  {t('创建')}
                </Button>
              )}
              {modal === 'move' && (
                <Button
                  onClick={() => {
                    move(targets, parent);
                    setModal(null);
                  }}
                >
                  {t('确定')}
                </Button>
              )}
              {modal === 'properties' && targets[0] && (
                <>
                  {p.bridge &&
                    (targets[0].path || targets[0].kind === 'doc') && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          const r = targets[0];
                          if (r.kind === 'doc') p.onRelink(r.id);
                          else void p.local.add(undefined, r.id);
                          setModal(null);
                        }}
                      >
                        {t(
                          targets[0].kind === 'doc'
                            ? '重新关联文件'
                            : '重新定位…',
                        )}
                      </Button>
                    )}
                  <Button
                    onClick={() => {
                      setTagHistory((old) =>
                        [...new Set([...chosenTags, ...old])].slice(0, 100),
                      );
                      if (targets[0].kind === 'doc')
                        updateDocuments([targets[0].id], {
                          tags: [
                            ...new Set(
                              name
                                .split(/[,，]/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            ),
                          ],
                        });
                      setModal(null);
                    }}
                  >
                    {t('完成')}
                  </Button>
                </>
              )}
              {modal === 'backup' && (
                <>
                  <Button
                    variant="outline"
                    disabled={p.busy}
                    onClick={p.onBackup}
                  >
                    {t('创建备份')}
                  </Button>
                  <Button disabled={p.busy} onClick={p.onRestore}>
                    {t('从备份恢复')}
                  </Button>
                </>
              )}
              {modal === 'details' && (
                <Button variant="outline" onClick={() => setModal(null)}>
                  {t('完成')}
                </Button>
              )}
            </>
          }
        >
          {modal === 'folder' && (
            <form
              id="library-folder-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                createFolder();
              }}
            >
              <label>
                {t('文件夹名称')}
                <input
                  ref={(node) => {
                    if (node) node.focus();
                  }}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={255}
                />
              </label>
              <p>{t('目标文件夹')} · {libraryFolderPath(w.folders,parent)||t('我的资料库')}</p>
              {organization.folderExists&&<p role="alert">{t('同一文件夹已有此名称，请换一个名称。')}</p>}
              <p>{t('库内文件夹只整理资料，不移动磁盘文件。')}</p>
            </form>
          )}
          {modal === 'move' && (
            <>
              <label>
                {t('目标文件夹')}
                <select
                  value={parent}
                  onChange={(e) => setParent(e.target.value)}
                >
                  <option value="">{t('我的资料库')}</option>
                  {w.folders
                    .filter(
                      (f) =>
                        !targets.some(
                          (r) =>
                            r.kind === 'folder' &&
                            descendantIds(w.folders, r.id).has(f.id),
                        ),
                    )
                    .map((f) => {
                      const names = [f.name];
                      let id = f.parent;
                      while (id) {
                        const p = w.folders.find((x) => x.id === id)!;
                        names.unshift(p.name);
                        id = p.parent;
                      }
                      return (
                        <option key={f.id} value={f.id}>
                          {names.join(' / ')}
                        </option>
                      );
                    })}
                </select>
              </label>
              <p>{t('库内文件夹只整理资料，不移动磁盘文件。')}</p>
            </>
          )}
          {modal === 'properties' && targets[0] && (
            <>
              <dl>
                <dt>{t(propertyDoc?'库内显示名':'名称')}</dt>
                <dd>{targets[0].name}</dd>
                {propertyDoc&&<>
                  <dt>{t('文内标题')}</dt><dd>{title}</dd>
                  <dt>{t('原文件名')}</dt><dd>{propertyDoc.name}</dd>
                </>}
                <dt>{t('本地路径')}</dt>
                <dd>
                  {targets[0].path ||
                    t('此文档保存在资料库中，尚未关联电脑上的原文件。')}
                </dd>
                {targets[0].kind === 'doc' && (
                  <>
                    <dt>{t('来源')}</dt>
                    <dd>{sources.get(targets[0].id)}</dd>
                  </>
                )}
              </dl>
              {!targets[0].path && (
                <p className="library-property-hint">
                  {t(
                    '可关联已有文件以检查原文件更新；关联前的内容会保留为草稿。',
                  )}
                </p>
              )}
              {targets[0].kind === 'doc' && (
                <label>
                  {t('标签（逗号分隔）')}
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {targets[0].kind === 'doc' && (
                <div className="library-tag-editor">
                  {!!chosenTags.length && (
                    <div>
                      {chosenTags.map((tag) => (
                        <button
                          type="button"
                          key={tag}
                          title={t('移除标签')}
                          onClick={() =>
                            setName(
                              chosenTags
                                .filter((value) => value !== tag)
                                .join(', '),
                            )
                          }
                        >
                          {tag}
                          <X />
                        </button>
                      ))}
                    </div>
                  )}
                  <small>{t('常用标签')}</small>
                  <div>
                    {knownTags.map((tag) => (
                      <span className="library-tag-choice" key={tag}>
                        <button
                          type="button"
                          aria-pressed={chosenTags.includes(tag)}
                          onClick={() =>
                            setName(
                              [...new Set([...chosenTags, tag])].join(', '),
                            )
                          }
                        >
                          {tag}
                        </button>
                        <button
                          type="button"
                          aria-label={t('从历史中删除 {name}', { name: tag })}
                          onClick={() => {
                            setTagHistory((old) =>
                              old.filter((value) => value !== tag),
                            );
                            setHiddenTags((old) => [...old, tag]);
                          }}
                        >
                          <X />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          {modal === 'backup' && (
            <>
              <p>
                {t(
                  '备份应用中的文档、目录关系和阅读记录；本地文件夹中尚未打开的文件仅保留路径引用，不包含隐藏格式和外部图片。',
                )}
              </p>
            </>
          )}
          {modal === 'details' && (
            <ul>
              {p.local.details.map((detail, i) => (
                <li key={i}>{detail}</li>
              ))}
            </ul>
          )}
        </DialogFrame>
      )}
      {modal === 'remove' && (
        <DialogFrame
          title={t(
            removeMode === 'library'
              ? '清空我的资料库'
              : removeMode === 'folder'
                ? '清空文件夹内容'
                : '确认移除',
          )}
          closeLabel={t('关闭')}
          busy={removeBusy}
          initialFocus="[data-cancel-removal]"
          className="library-remove-dialog"
          onClose={() => setModal(null)}
          actions={
            <>
              <Button
                variant="outline" data-cancel-removal
                disabled={removeBusy}
                onClick={() => setModal(null)}
              >
                {t('取消')}
              </Button>
              {removalHasDraft && (
                <Button
                  variant="ghost"
                  className="library-cleanup-discard"
                  disabled={removeBusy || p.busy || pending>0}
                  onClick={() => void remove(false)}
                >
                  {t('放弃草稿并移除')}
                </Button>
              )}
              <Button
                variant={removalHasDraft ? 'default' : 'destructive'}
                disabled={removeBusy || p.busy || pending>0}
                onClick={() => void remove(removalHasDraft)}
              >
                {removeBusy
                  ? t('正在移除…')
                  : t(removalHasDraft ? '保存后移除' : '确认移除')}
              </Button>
            </>
          }
        >
          <p>{t('此次操作会：')}</p>
          <ul className="library-cleanup-impact">
            {plannedRemoval.documentIds.length > 0 && (
              <li>
                {t('移除 {n} 篇文档', { n: plannedRemoval.documentIds.length })}
              </li>
            )}
            {plannedRemoval.folderIds.length > 0 && (
              <li>
                {t('移除 {n} 个库内文件夹', {
                  n: plannedRemoval.folderIds.length,
                })}
              </li>
            )}
            {plannedRemoval.rootIds.length > 0 && (
              <li>
                {t('断开 {n} 个本地文件夹', {
                  n: plannedRemoval.rootIds.length,
                })}
              </li>
            )}
            {plannedRemoval.excludedPaths.length > 0 && (
              <li>
                {t('隐藏 {n} 个本地项目', {
                  n: plannedRemoval.excludedPaths.length,
                })}
              </li>
            )}
          </ul>
          {movedCount > 0 && (
            <p>{t('另外 {n} 篇文档将移到上级文件夹。', { n: movedCount })}</p>
          )}
          {removeMode === 'selected' && targets.length > 0 && (
            <p className="library-cleanup-targets">
              {targets.map((row) => row.name).join('、')}
            </p>
          )}
          {removeMode === 'folder' && targets[0] && (
            <p className="library-cleanup-targets">{targets[0].name}</p>
          )}
          {removeMode === 'selected' &&
            targets.some((row) => row.kind === 'folder' && row.id) && (
              <label className="library-cleanup-option">
                <input
                  type="checkbox"
                  checked={includeContents}
                  onChange={(event) => setIncludeContents(event.target.checked)}
                />
                {t('同时移除内容；不勾选则移回父目录')}
              </label>
            )}
          <p>{t('仅从资料库或工作区移除，电脑上的文件保持不变。')}</p>
          {plannedRemoval.excludedPaths.length > 0 && (
            <p>{t('隐藏的本地项目可从资料库操作中恢复；刷新不会重新显示。')}</p>
          )}
          {plannedRemoval.rootIds.length>0&&<p>{t('断开后停止跟踪和读取此目录，已单独加入资料库的稿件保留。其他目录和独立文件的授权不变。')}</p>}
          {pending>0&&<p role="alert">{t('请先回到书签与批注，提交或放弃尚未发送的批注与回复。')} ({pending})</p>}
          {removalHasDraft && (
            <p>{t('存在未保存草稿时，请选择保存后移除或放弃草稿后移除。')}</p>
          )}
          {p.error && (
            <p role="alert" className="library-cleanup-error">
              {p.error}
            </p>
          )}
        </DialogFrame>
      )}
      {modal === 'restore' && (
        <DialogFrame
          title={t('恢复隐藏的本地项目')}
          closeLabel={t('关闭')}
          className="library-remove-dialog"
          onClose={() => setModal(null)}
          actions={
            <Button variant="outline" onClick={() => setModal(null)}>
              {t('完成')}
            </Button>
          }
        >
          <p>{t('恢复后会在下次扫描时重新显示，磁盘文件始终保留。')}</p>
          <ul className="library-cleanup-exclusions">
            {(w.excludedPaths ?? []).map((path) => (
              <li key={path}>
                <span title={path}>{path}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setWorkspace((old) => ({
                      ...old,
                      excludedPaths: (old.excludedPaths ?? []).filter(
                        (item) => pathKey(item) !== pathKey(path),
                      ),
                    }));
                    w.roots
                      .filter((root) => withinRoot(path, root.path))
                      .forEach((root) =>
                        window.setTimeout(
                          () => void p.local.refresh(root.path, true),
                          0,
                        ),
                      );
                  }}
                >
                  {t('恢复')}
                </Button>
              </li>
            ))}
          </ul>
        </DialogFrame>
      )}
    </>
  );
}
