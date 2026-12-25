type Translate = (key: string) => string;

// Preserve the original inspection record, part names and relationship IDs.
export function quickViewReason(reason: string, t: Translate) {
  const part = /^(快速版式[^：（]+)(?:：([^（]+))?（(.+)）。$/u.exec(reason);
  if (!part) return t(reason);
  const [, key, relationship, source] = part;
  const label = t(key);
  if (label === key) return reason;
  const path = source === '包根目录' || source === '包内对象' ? t(source)
    : source.replace(/；([a-z\d-]+|检查失败)$/i, (_, code: string) => t('；') + t(code));
  return [label, relationship, path].filter(Boolean).join(' · ');
}

export function formulaProblem(reason: string, t: Translate) {
  for (const prefix of ['无效的', '不支持字体变体', '不支持的重音', '不支持的MathML节点', '预览不支持实际DOCX公式节点：']) {
    if (reason.startsWith(prefix)) return t(prefix) + reason.slice(prefix.length);
  }
  return t(reason);
}

// Use the error fields, not the formatted message, to preserve literal formulas.
export function exportProblem(error: Error, t: Translate) {
  if ('reason' in error && typeof error.reason === 'string') {
    if (error.name === 'StructuredDocxError' && 'blockId' in error && typeof error.blockId === 'string') {
      return t('结构稿对象「{id}」无法导出Word：').replace('{id}', () => String(error.blockId)) +
        formulaProblem(error.reason, t);
    }
    if (error.name === 'DocxFormulaError' && 'formula' in error && typeof error.formula === 'string') {
      const prefix = 'line' in error && typeof error.line === 'number' && error.line ? t('第 {n} 行').replace('{n}', String(error.line)) + ' · ' : '';
      return prefix + t('公式无法转换为可编辑Word公式：') + formulaProblem(error.reason, t) + ' · ' + String(error.formula);
    }
  }
  return t(error.message);
}
