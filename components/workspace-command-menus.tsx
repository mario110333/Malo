import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { MaloWordmark } from './malo-wordmark';
import { BRAND } from '@/lib/brand';
import type { ReaderDocument } from '@/lib/documents';
import { documentSourceLabel } from '@/lib/document-source';
import { showingOriginal } from '@/lib/document-intake-kind';
import { documentHasDraft } from '@/lib/library-structured';
import { runStructuredLibraryCommand, structuredSessionReady, subscribeStructuredSession } from '@/lib/structured-library-session';
import { LocalTaskRows } from './workspace-tasks';
import { BrandLogo } from './brand-logo';
import { MaloIcon } from './malo-icon';
import { ActionMenu, MenuItem } from './workspace-controls';

// Secondary menu paths from group 9. Numbered controls use the approved 06 artwork.
const paths = {
  scan: 'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 15l3-3 2.2 2 2.8-3 2.5 3m-8.2-6a.8.8 0 1 1-1.6 0 .8.8 0 0 1 1.6 0Z',
  expand: 'M8.5 3.5h-5v5m12-5h5v5m-17 7v5h5m12-5v5h-5',
  shrink: 'M3 8.5h5.5V3m7 0v5.5H21m-18 7h5.5V21m7 0v-5.5H21',
  gear: 'm10 2-.6 2.4-1.7.9-2.4-.7-2.1 3.6L5 10v2l-1.8 1.8 2.1 3.6 2.4-.6 1.7 1 .6 2.4h4l.6-2.4 1.7-1 2.4.6 2.1-3.6L19 12v-2l1.8-1.8-2.1-3.6-2.4.7-1.7-.9L14 2Zm5.2 9.1a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 1 1 6.4 0Z',
  save: 'M4 3h12l5 5v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 21v-8h8v8M8 3v5h7V3',
  saveas: 'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M10 14l.6-3L19 2.6a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L13 13.4ZM17 5l2 2',
  out: 'M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4M12 15V3m-5 5 5-5 5 5',
  hist: 'M3 11a9 9 0 1 1 2.5 7.3M3 5.5V11h5.4M12 7v5l3.3 1.9',
  check: 'M4 10a8.2 8.2 0 0 1 13.9-4.3L21 9m0-5v5h-5M20 14a8.2 8.2 0 0 1-13.9 4.3L3 15m0 5v-5h5',
  raw: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  checkpage: 'M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h4',
  bubble: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 8v6m-3-3h6',
  office: 'M11 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M13 3h8v8M21 3 10 14',
};
export function MenuGlyph({ name }: { name:keyof typeof paths }) {
  return <svg width="17.5" height="17.5" viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

type T = (key: string) => string;

export function ApplicationMenu({ t, onOpen, onNew, onScan, onImport, onFullscreen, onSettings, busy, scanBusy }: {
  t: T; onOpen: () => void; onNew: () => void; onScan: () => void; onImport: () => void;
  onFullscreen?: () => void; onSettings: () => void; busy: boolean; scanBusy: boolean;
}) {
  const [full, setFull] = useState(false);
  return <ActionMenu label={BRAND.name} className="malo-commands" triggerTitle={t('应用菜单')} icon={<BrandLogo />} displayLabel={<MaloWordmark/>}
    onOpen={() => setFull(!!document.querySelector('.malo-titlebar[data-fullscreen]'))}>
    <MenuItem disabled={busy} onClick={onNew}><MaloIcon name="newFile" />{t('新建文档')}</MenuItem>
    <MenuItem disabled={busy} onClick={onOpen} label={t('打开文件')}><MaloIcon name="open" />{t('打开文件')}…</MenuItem>
    <hr />
    <MenuItem disabled={busy || scanBusy} onClick={onScan} label={t('识别图片')}><MenuGlyph name="scan" />{t('识别图片')}…</MenuItem>
    <MenuItem disabled={busy} onClick={onImport} label={t('导入资料包')}><MaloIcon name="returnImport" size={17}/>{t('导入资料包')}…</MenuItem>
    {onFullscreen && <><hr />
      <MenuItem shortcut="F11" onClick={onFullscreen}><MenuGlyph name={full ? 'shrink' : 'expand'}/>{t(full ? '退出全屏' : '进入全屏')}</MenuItem>
    </>}
    <hr />
    <MenuItem onClick={onSettings} label={t('设置')}><MenuGlyph name="gear"/>{t('设置')}…</MenuItem>
    <LocalTaskRows/>
  </ActionMenu>;
}

const noSession = () => () => {};
export function DocumentMenu({ t, doc, docs, side, compact, busy, checking, historyBusy, native, source,
  onSource, onLock, onSave, onExport, onBackup, onCheck, onLocate, onHistory, children, originalTools, onRecognize }: {
  t: T; doc: ReaderDocument; docs: ReaderDocument[]; side: 'left' | 'right' | 'single'; compact: boolean;
  busy: boolean; checking: boolean; historyBusy: boolean; native: boolean; source: boolean;
  onSource?: () => void; onLock: () => void; onSave: (as: boolean) => void;
  onExport: () => void; onBackup: () => void; onCheck: () => void; onLocate: () => void; onHistory: () => void;
  children?: ReactNode; originalTools?: ReactNode; onRecognize?: () => void;
}) {
  // Avoid scanning a large library during keystrokes or scroll updates.
  const [location, setLocation] = useState('');
  const dirty = documentHasDraft(doc);
  const proof = !!doc.structured, original = doc.formatSource, paper = showingOriginal(doc);
  // The menu appears before the lazy workspace can receive its document's commands.
  const preparing = useSyncExternalStore(proof ? subscribeStructuredSession : noSession,
    () => proof && !structuredSessionReady(doc.id));
  const label = t(side === 'single' ? '文档' : side === 'left' ? '左栏文档' : '右栏文档');
  const column = side === 'single' ? '' : t(side === 'left' ? '左栏' : '右栏');
  const canExport = !original || original.kind === 'html';
  const locate = native && doc.filePath && !proof;
  const saveLabel = t(proof ? '保存校订稿' : native ? '保存' : '导出副本');
  return <ActionMenu className="malo-commands malo-document-menu" label={label} icon={null}
    displayLabel={compact && column ?
      <><span className="document-wide-label">{label}</span><span className="document-short-label">{column}</span></> : label}
    onOpen={() => setLocation(doc.filePath ? documentSourceLabel(doc, docs, t) : t('未关联文件'))}>
    <div className="malo-document-identity">
      <strong>{doc.displayName || doc.name}{dirty && <i className="malo-unsaved" aria-label={t('未保存')}/>}</strong>
      <small title={doc.filePath}>{[column, location, paper ? t('原件只读') : proof ? t('校订稿') : original ? t('只读') : ''].filter(Boolean).join(' · ')}</small>
    </div>
    {!original && !paper && !doc.locked && <MenuItem onClick={onLock} disabled={busy}><MaloIcon name="lock" size={17}/>{t('锁定文档')}</MenuItem>}
    {onSource && <MenuItem onClick={onSource} disabled={busy}>
      {source ? <MaloIcon name="prose"/> : <MenuGlyph name="raw"/>}{t(source ? '返回正文' : 'Markdown 源码')}
    </MenuItem>}
    {proof && <>
      {doc.recognition && <MenuItem disabled={preparing || busy} onClick={() => runStructuredLibraryCommand(doc.id,'original')}><MaloIcon name="original"/>{t('查看原件')}</MenuItem>}
      <MenuItem disabled={preparing || busy} onClick={() => runStructuredLibraryCommand(doc.id,'read')}><MaloIcon name="prose"/>{t('阅读校订稿')}</MenuItem>
      <MenuItem disabled={preparing || busy || doc.locked} onClick={() => runStructuredLibraryCommand(doc.id,'edit')}><MaloIcon name="prose"/>{t('编辑校订稿')}</MenuItem>
      <MenuItem disabled={preparing || busy} onClick={() => runStructuredLibraryCommand(doc.id,'proofread')}><MaloIcon name="proof"/>{t('原件与稿校对')}</MenuItem>
      <MenuItem disabled={preparing} onClick={() => runStructuredLibraryCommand(doc.id,'manage-source')}>{t('检查／重新关联来源')}</MenuItem>
      <MenuItem disabled={preparing} onClick={() => runStructuredLibraryCommand(doc.id,'compare-versions')}>{t('完整版本差异')}</MenuItem>
      {doc.recognition && <>
        <MenuItem disabled={preparing} onClick={() => runStructuredLibraryCommand(doc.id,'compare-recognition')}>{t('比较识别结果')}</MenuItem>
        <MenuItem disabled={preparing || busy || doc.locked} onClick={() => runStructuredLibraryCommand(doc.id,'import-recognition')}>{t('导入复杂识别结果…')}</MenuItem>
      </>}
    </>}
    {originalTools}
    {onRecognize && <MenuItem disabled={historyBusy} onClick={onRecognize}><MaloIcon name="recognize"/>{t('识别原件')}</MenuItem>}
    {!canExport && <><hr/><MenuItem label={t('创建便携资料包')} disabled={busy} onClick={onBackup}>
      <MenuGlyph name="out"/>{t('创建便携资料包')}…
    </MenuItem></>}
    {canExport && <><hr />
      {dirty && !paper && !original && <MenuItem disabled={busy} label={saveLabel} shortcut="Ctrl+S" onClick={() => onSave(false)}>
        <MenuGlyph name="save"/>{saveLabel}
      </MenuItem>}
      {native && !proof && !original && <MenuItem disabled={busy} label={t('另存为')} shortcut="Ctrl+Shift+S" onClick={() => onSave(true)}>
        <MenuGlyph name="saveas"/>{t('另存为')}…
      </MenuItem>}
      <MenuItem onClick={onExport} label={t('导出')}><MenuGlyph name="out"/>{t('导出')}…</MenuItem>
    </>}
    {(!original || locate) && <hr/>}
    {!original && !proof && <MenuItem disabled={historyBusy} onClick={onHistory} label={t('文稿历史')}>
      <MenuGlyph name="hist"/>{t('文稿历史')}…
    </MenuItem>}
    {locate && <>
      {!original && <MenuItem disabled={busy || checking} onClick={onCheck}>
        <MenuGlyph name="check"/>{t(checking ? '正在检查文件变更…' : '检查文件变更')}
      </MenuItem>}
      <MenuItem onClick={onLocate}><MaloIcon name="folder" size={17}/>{t('打开所在文件夹')}</MenuItem>
    </>}
    {children}
    <LocalTaskRows documentId={doc.id}/>
    {proof && <small className="malo-menu-note">{t(preparing ? '正在准备校订资料…' : '保存只更新资料库中的校订稿。')}</small>}
    {original && <small className="malo-menu-note">{t(canExport ? '可导出 HTML、PDF 或批注摘录。' : '暂不支持单篇导出。资料包保留原件，包含整个资料库，创建前可核对范围。')}</small>}
  </ActionMenu>;
}
