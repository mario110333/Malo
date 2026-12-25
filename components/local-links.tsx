import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { LocalLinkController } from '@/hooks/use-local-links';
import { linkKind, localLinkMessage } from '@/lib/local-links';
import { writeClipboard } from '@/lib/structured-clipboard';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import './local-links.css';

const LocalLinkContext = createContext<Pick<LocalLinkController, 'pick' | 'hasNative'> | null>(null);
export function LocalLinkPicker({ documentId, value, onPicked, disabled = false, t }: {
  documentId: string; value: string; onPicked: (href: string) => void; disabled?: boolean; t: (key: string) => string;
}) {
  const controller = useContext(LocalLinkContext);
  const [absolute, setAbsolute] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const generation = useRef(0), latest = useRef({ documentId, value, onPicked, disabled });
  useEffect(() => { latest.current = { documentId, value, onPicked, disabled }; });
  useEffect(() => () => { generation.current++; }, []);
  const pick = async (folder: boolean) => {
    if (!controller || busy) return;
    const request = ++generation.current, expected = { documentId, value };
    setBusy(true); setError('');
    try {
      const result = await controller.pick(documentId, folder, absolute);
      if (generation.current !== request || !result) return;
      if (latest.current.disabled || latest.current.documentId !== expected.documentId || latest.current.value !== expected.value) throw new Error('link-stale');
      latest.current.onPicked(result.href);
    } catch (error) { if (generation.current === request) setError(error instanceof Error ? error.message : 'link-failed'); }
    finally { if (generation.current === request) setBusy(false); }
  };
  return <div className="local-link-picker">
    <div className="local-link-actions"><Button variant="outline" disabled={disabled || busy || !controller?.hasNative} onClick={() => void pick(false)}>{t('选择本机文件…')}</Button><Button variant="outline" disabled={disabled || busy || !controller?.hasNative} onClick={() => void pick(true)}>{t('选择本机文件夹…')}</Button></div>
    <label><input type="checkbox" checked={absolute} disabled={busy || disabled} onChange={event => setAbsolute(event.target.checked)} />{t('使用绝对文件链接')}</label>
    <small>{t(controller?.hasNative ? absolute ? '绝对链接跨机器可能失效；仅插入引用，不复制或上传附件。' : '默认相对来源目录；无来源或跨盘时用绝对链接。仅插入引用。' : '本机选择仅在Windows桌面版可用。')}</small>
    {error && <p role="alert">{t(localLinkMessage(error))}</p>}
  </div>;
}

export function LocalLinksProvider({ controller, t, children }: { controller: LocalLinkController; t: (key: string) => string; children: ReactNode }) {
  return <LocalLinkContext.Provider value={controller}>{children}{controller.state && <LocalLinkDialog key={controller.state.context.documentId + controller.state.context.href} controller={controller} t={t} />}</LocalLinkContext.Provider>;
}
function LocalLinkDialog({ controller, t }: { controller: LocalLinkController; t: (key: string) => string }) {
  const state = controller.state!, { context, info, candidate } = state;
  const [absolute, setAbsolute] = useState(false), [copyError, setCopyError] = useState(false);
  const kind = linkKind(context.href), valid = info?.kind === 'file' || info?.kind === 'folder';
  const copy = () => {
    if (controller.hasNative && info) void controller.follow(context, 'copy', info);
    else void writeClipboard({plain:context.href}).then(() => setCopyError(false), () => setCopyError(true));
  };
  return <DialogFrame title={<>{t('链接操作')}<small className="format-review-identity">{context.name}{context.side !== 'single' && ` · ${t(context.side === 'left' ? '左侧' : '右侧')}`}</small></>} closeLabel={t('关闭')} onClose={controller.cancel} className="local-link-dialog" actions={<Button variant="outline" onClick={controller.cancel}>{t('关闭')}</Button>}>
    <p className="local-link-address">{context.href}</p>
    {state.pending && <output>{t('正在处理链接…')}</output>}
    {state.error && <p role="alert">{t(localLinkMessage(state.error))}</p>}
    <div className="local-link-actions">
      {(kind === 'anchor' || kind === 'web') && <Button disabled={state.pending} onClick={() => void controller.follow(context)}>{t('打开链接')}</Button>}
      {info?.textReadable && <Button disabled={state.pending} onClick={() => void controller.follow(context, 'internal', info)}>{t('在Malo打开')}</Button>}
      {valid && controller.hasNative && <Button variant="outline" disabled={state.pending || info.association === 'none' || info.association === 'self' && !info.textReadable} onClick={() => void controller.follow(context, info.association === 'self' ? 'internal' : 'default', info)}>{t('用默认应用打开')}</Button>}
      {info?.kind === 'file' && controller.hasNative && <Button variant="outline" disabled={state.pending} onClick={() => void controller.follow(context, 'choose', info)}>{t('打开方式…')}</Button>}
      {info?.parentExists && <Button variant="outline" disabled={state.pending} onClick={() => void controller.follow(context, 'reveal', info)}>{t('打开所在文件夹')}</Button>}
      <Button variant="ghost" disabled={state.pending} onClick={copy}>{t(controller.hasNative && info ? '复制路径' : '复制链接地址')}</Button>
      {state.error && !['link-stale', 'link-source-required', 'link-browser', 'link-protocol', 'link-executable-blocked'].includes(state.error) && <Button variant="ghost" disabled={state.pending} onClick={() => void controller.menu(context)}>{t('重试')}</Button>}
    </div>
    {copyError && <p role="alert">{t('无法自动复制，请选择并复制下方地址。')}</p>}
    <details><summary>{t('目标详情')}</summary><label>{t('原始链接')}<input readOnly value={context.href} /></label>{info && <p className="local-link-address">{info.path}</p>}{context.sourcePath && <p className="local-link-address">{t('来源位置')}{t('：')}{context.sourcePath}</p>}</details>
    {controller.hasNative && <section className="local-link-repair"><h3>{t('重新定位或更换目标')}</h3>
      <div className="local-link-actions"><Button variant="outline" disabled={state.pending} onClick={() => void controller.selectTarget(context, false, absolute)}>{t('选择本机文件…')}</Button><Button variant="outline" disabled={state.pending} onClick={() => void controller.selectTarget(context, true, absolute)}>{t('选择本机文件夹…')}</Button></div>
      <label><input type="checkbox" checked={absolute} disabled={state.pending} onChange={event => setAbsolute(event.target.checked)} />{t('使用绝对文件链接')}</label>
      {candidate && <><div className="local-link-change"><strong>{t('当前链接')}</strong><code>{context.href}</code><strong>{t('选定的新链接')}</strong><code>{candidate.href}</code></div><p>{t('本次打开不改正文；只有明确更新才改变这一处链接。')}</p>
        <div className="local-link-actions"><Button disabled={state.pending} onClick={() => void controller.follow(context, 'auto', candidate.info, candidate.href)}>{t('仅本次打开')}</Button><Button variant="outline" disabled={state.pending || context.readOnly} onClick={() => void controller.repair(context, candidate.href)}>{t('更新此处链接')}</Button></div>{context.readOnly && <small>{t('此处只读或锁定，可跟随链接，不能修改。')}</small>}</>}
    </section>}
  </DialogFrame>;
}
