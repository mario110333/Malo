import type { ReaderDocument } from './documents';
import type { EditorLinkTarget } from './editor-session';
import type { LinkDescriptor } from './markdown-link-target';
export type LinkSide = 'single' | 'left' | 'right';
export type LocalLinkContext = {
  documentId: string; name: string; side: LinkSide; beside?: boolean; object: 'body' | 'source'; href: string;
  signature: string; navigation: number; sourcePath?: string; descriptor: LinkDescriptor; editorTarget?: EditorLinkTarget; view?: HTMLElement;
  readOnly: boolean;
};
export function localLinkSignature(doc: ReaderDocument) {
  return JSON.stringify([doc.draft ?? doc.content, doc.filePath ?? '', doc.fileVersion ?? '', doc.association?.generation ?? '', !!doc.locked]);
}
export function linkKind(href: string) {
  if (href.startsWith('#')) return 'anchor';
  if (/^(https?:|mailto:)/i.test(href)) return 'web';
  if (/^(file:|[a-z]:[/\\])/i.test(href) || !/^[a-z][a-z0-9+.-]*:/i.test(href)) return 'local';
  return 'unsupported';
}
// Browser fallback only identifies an already loaded record. It never opens a
// local URI, probes storage, resolves by name or substitutes the process folder.
export function localLinkMetadataPath(source: string | undefined, href: string): string | null {
  try {
    const fileUri = (path: string) => 'file:///' + path.slice(0, 2) + path.slice(2).replace(/\\/g, '/').split('/').map(part => encodeURIComponent(part)).join('/');
    const input = /^[a-z]:[/\\]/i.test(href) ? 'file:///' + href.replace(/\\/g, '/') : href.replace(/\\/g, '/');
    const url = new URL(input, source && /^[a-z]:[/\\]/i.test(source) ? fileUri(source) : undefined);
    if (url.protocol !== 'file:' || url.host && url.host !== 'localhost') return null;
    const path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/i, '$1').replace(/\//g, '\\');
    return /^[a-z]:\\/i.test(path) ? path : null;
  } catch { return null; }
}
export function localLinkMessage(code: string) {
  const messages: Record<string, string> = {
    'link-source-required': '无法确定所属资料的本机位置。请选择目标作本次打开，或先主动关联来源。',
    'link-protocol': '此链接协议尚未支持，未交给系统执行。',
    'link-invalid': '链接路径格式无效，未打开目标。',
    'link-encoding': '链接编码无效；路径中的百分号需写为%25。',
    'link-network-unavailable': '当前不自动访问网络共享或映射网络盘，请使用明确的本机副本。',
    'link-reparse-unavailable': '此位置包含链接或重解析路径，当前不能可靠核对，请选择实际本机位置。',
    'link-cloud-unavailable': '云占位文件尚未就绪，请先在系统中准备本机副本。',
    'link-executable-blocked': '执行类、脚本和快捷方式不能作为普通资料链接启动；可复制路径或显示位置。',
    'link-no-association': '此文件没有可用的默认应用，请选择打开方式。',
    'link-default-is-malo': '默认应用指向Malo；此目标不能经外部循环打开，请选择其他应用。',
    'link-launch-failed': '系统未能启动关联应用，Malo内容保持不变。',
    'link-chooser-failed': '系统打开方式未能启动，未改用默认应用。',
    'link-parent-unavailable': '原父目录也无法访问，请重新定位目标。',
    'not-found': '链接目标不存在或已移动，请重新定位。',
    'access-denied': '没有权限读取此目标，请检查系统权限。',
    'not-opened': '所属资料尚未关联本机来源，请先主动关联或选择本次目标。',
    'link-stale': '内容或来源已变化，请重新打开此处链接操作。',
    'link-browser': '浏览器预览不能调用本机应用或选择打开方式；可复制链接地址。',
    'link-range': '无法可靠定位这一个链接，请在源码中明确选择后重试。',
    'link-locked': '当前资料只读、锁定或输入尚未完成，不能更新链接。',
    'link-not-readable': '此目标尚未具备Malo内部阅读能力，请使用系统应用。',
  };
  return messages[code] ?? '链接操作未完成，原资料与目标保持不变。';
}
