// Keep worker messages unchanged. Only the app's own prefix is translatable.
// The engine's detail may include the user's expression.
export function searchErrorLabel(error: string, t: (key: string) => string): string {
  for (const prefix of ['正则表达式无效：', '正文索引失败：']) {
    if (error.startsWith(prefix)) return t(prefix) + error.slice(prefix.length);
  }
  const length = /^正则表达式不能超过 (\d+) 个字符$/.exec(error);
  if (length) return t('正则表达式不能超过 {n} 个字符').replace('{n}', length[1]);
  const limit = /^正则搜索限 ([\d,]+) 个字符；请缩小搜索范围$/.exec(error);
  if (limit) return t('正则搜索限 {n} 个字符；请缩小搜索范围').replace('{n}', limit[1]);
  return t(error);
}
