/** Non-I/O parsing only. The host rechecks access, file type and all parents on every read. */
export function spaceKey(path: string) {
  return path.replace(/\//g, '\\').toLowerCase();
}

export function spaceName(path: string) {
  return path
    .slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
    .replace(/\.(?:md|markdown)$/i, '');
}

// A disambiguated title may contain a drive (e.g. C: / a / README.md).
// The absolute id is used only for local lookup, never as an AI display label.
export function spaceShareLabel(path: string, label?: string) {
  const value = label?.trim();
  return !value || /[a-z]:\s*[\\/]|^[\\/]|file:\/\//i.test(value)
    ? spaceName(path)
    : value;
}

export function resolveSpaceLink(
  from: string,
  href: string,
): { path: string; fragment: string } | null {
  if (!href || href.length > 32767) return null;
  const split = href.indexOf('#');
  let raw = (split === -1 ? href : href.slice(0, split)).split('?', 1)[0];
  let fragment = '';
  if (/^file:/i.test(raw)) {
    // An authority other than localhost must never become a local drive.
    const local = /^file:\/\/(?:localhost)?\/([a-z]:[\\/].*)$/i.exec(raw);
    if (!local) return null;
    raw = local[1];
  }
  try {
    if (split !== -1) fragment = decodeURIComponent(href.slice(split + 1));
    raw = decodeURIComponent(raw).replace(/\//g, '\\');
  } catch {
    return null;
  }
  if (!raw) return fragment && from ? { path: from, fragment } : null;
  if (!/\.(?:md|markdown)$/i.test(raw) || raw.startsWith('\\')) return null;
  const absolute = /^[a-z]:\\/i.test(raw);
  const source = from.replace(/\//g, '\\');
  if (!absolute && !/^[a-z]:\\/i.test(source)) return null;
  const drive = (absolute ? raw : source).slice(0, 2);
  const parts = absolute ? [] : source.slice(3).split('\\').slice(0, -1);
  for (const segment of (absolute ? raw.slice(3) : raw).split('\\')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    for (let i = 0; i < segment.length; i++) {
      const code = segment.charCodeAt(i);
      if (code < 32 || code === 127) return null;
    }
    if (
      /[<>:*?"|]|[. ]$/.test(segment) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)
    )
      return null;
    parts.push(segment);
  }
  const path = drive + '\\' + parts.join('\\');
  return path.length <= 32767 ? { path, fragment } : null;
}

const reasons: Record<string, string> = {
  'outside-scope': '超出已授权的文件夹范围',
  'not-found': '原文件不存在或已移动',
  'access-denied': '无权读取这份文件',
  'too-large': '文件超出本次只读预览的大小限制',
  'link-network-unavailable': '不会自动读取网络路径',
  'link-reparse-unavailable': '无法安全读取重解析路径',
  'link-cloud-unavailable': '云端文件尚未保存在本地',
  'link-invalid': '无法识别这条本地 Markdown 链接',
  'link-encoding': '无法识别链接中的字符编码',
  'link-source-required': '缺少用于解析相对路径的来源文件',
  'not-opened': '请先打开入口文档',
  'encoding-required': '无法确定文件编码，请单独打开',
  'unsupported-format': '只读预览仅支持 Markdown 文件',
  'read-failed': '暂时无法读取文件，请稍后重试',
  limit: '本轮已达读取上限，仍可主动打开',
  parse: '本次未能解析文档结构',
  'parse-timeout': '文档解析耗时过长，本次已停止',
};

export function spaceError(code: string) {
  return reasons[code] ?? '暂时无法读取这份文件';
}
