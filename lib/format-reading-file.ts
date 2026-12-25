import type { FormatSource } from './format-source';

export const HTML_FILE_ACCEPT = '.html,.htm';
export const FORMAT_READING_FILE_ACCEPT = HTML_FILE_ACCEPT + ',.docx,.epub';

export function formatReadingKind(name: string): FormatSource['kind'] | null {
  const extension = name.toLowerCase().split('.').pop();
  if (!name.includes('.')) return null;
  if (extension === 'html' || extension === 'htm') return 'html';
  if (extension === 'docx' || extension === 'epub') return extension;
  return null;
}

export const isFormatReadingFile = (name: string) => formatReadingKind(name) !== null;


export function formatReadingProblem(error: unknown, size: number) {
  const code=error && typeof error==='object' && 'code' in error ? String(error.code) :
    error instanceof Error ? error.message : '';
  if(!size)return '文件是空的，请选择有内容的副本。';
  if(code==='drm')return '此书受保护，请在获得授权的阅读器中打开。';
  if(code==='fixed-layout')return '此书为固定版式，请使用支持该版式的阅读器。';
  if(/budget|limit|invalid-format-reading-file|invalid-epub-reading-source/.test(code))
    return '文件或内部资源超过读取上限，请分卷或精简后重试。';
  if(/unsafe|overlapping/.test(code))return '原包包含不安全的路径或内容，已停止读取。请核对来源。';
  if(/unsupported/.test(code))return '暂不支持此版式或封装方式，可另存为通用格式后重试。';
  if(/invalid|missing|damaged|truncated|corrupt/.test(code))
    return '原件不完整或格式不符，请核对文件类型或另选完好副本。';
  return '只读资料读入失败，原文件和现有资料保留。';
}
