import type { ReaderDocument } from './documents';
import { documentAssetRoot } from './document-association';
import { renderDocument, documentLanguage } from './markdown';
import type { ExportResourceIssue } from './export-resource-issue';
import type { ExportPreparation } from './document-export';
import type { BinaryArtifact } from './binary-output';
import { createEpub3FromText } from './epub-package';
import { textDocumentFormat } from './document-text-kind';

export class EpubExportError extends Error {
  constructor(message: string, readonly issues: ExportResourceIssue[]) { super(message); this.name = 'EpubExportError'; }
}

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
function epubSource(doc: ReaderDocument) {
  const content = doc.draft ?? doc.content;
  if (content.length > MAX_SOURCE_BYTES || new TextEncoder().encode(content).length > MAX_SOURCE_BYTES) throw new Error('export-content-limit');
  return content;
}

function epubDocument(doc: ReaderDocument) {
  const issues: ExportResourceIssue[] = [], content = epubSource(doc);
  const parsed = new DOMParser().parseFromString(renderDocument(content, documentAssetRoot(doc), false, false, issues).html, 'text/html');
  const position = (element: Element) => {
    const line = Number(element.closest('[data-source-line]')?.getAttribute('data-source-line'));
    return Number.isSafeInteger(line) && line > 0 ? line : undefined;
  };
  for (const element of parsed.querySelectorAll('.mermaid-block')) {
    const line = position(element); issues.push({ source: 'malo-epub-diagram:' + (element.querySelector('code')?.textContent ?? ''), locations: line ? [{ line, kind: 'diagram' }] : [] });
  }
  for (const table of parsed.querySelectorAll('table')) if (table.querySelector('[style]')) {
    const line = position(table); issues.push({ source: 'EPUB表格对齐:' + (line ?? table.textContent), locations: line ? [{ line, kind: 'table' }] : [] });
  }
  const links: ExportResourceIssue[] = [];
  for (const element of parsed.querySelectorAll('a[href]')) {
    const href = element.getAttribute('href') ?? '', line = position(element);
    const issue: ExportResourceIssue = { source: 'malo-epub-link:' + href, locations: line ? [{ line, kind: 'link' }] : [] };
    if (!element.classList.contains('footnote-backref') && !element.parentElement?.classList.contains('footnote-ref')) links.push(issue);
    // The current package core accepts package-local references only. Do not
    // drop an external link or turn an image/formula into ordinary prose.
    if (!href.startsWith('#')) issues.push(issue);
  }
  return { content, issues, links };
}

export function epubExportIssues(doc: ReaderDocument): ExportResourceIssue[] {
  return textDocumentFormat(doc) === 'text' ? [] : epubDocument(doc).issues;
}

/** First EPUB slice: literal TXT and the package core's actual Markdown subset. */
export async function generateEpub(doc: ReaderDocument, preparation: ExportPreparation = {}): Promise<BinaryArtifact> {
  preparation.signal?.throwIfAborted();
  const fixed = structuredClone(doc);
  if (fixed.structured || 'formatSource' in fixed && fixed.formatSource) throw new Error('epub-source-unsupported');
  const format = textDocumentFormat(fixed);
  const input = format === 'text' ? { content: epubSource(fixed), issues: [], links: [] } : epubDocument(fixed);
  if (input.issues.length) throw new EpubExportError('本次EPUB含暂不支持的对象、对齐样式或包外链接；请返回修复或选择其他格式，不能静默省略。', input.issues);
  preparation.onProgress?.('正在生成EPUB…');
  let bytes: Blob;
  try {
    bytes = await createEpub3FromText({ title: fixed.name.replace(/\.[^.]+$/, '') || fixed.name, language: documentLanguage(input.content),
      content: input.content, format }, { signal: preparation.signal, maxArchiveBytes: 32 * 1024 * 1024 });
  } catch (error) {
    preparation.signal?.throwIfAborted();
    if (input.links.length && error instanceof Error && /resource is missing|matching chapter anchor|Unsafe|unsafe/i.test(error.message))
      throw new EpubExportError('链接目标未包含在本次EPUB章节中；请返回修复或改用其他格式。', input.links);
    throw error;
  }
  preparation.signal?.throwIfAborted();
  const hash = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer()); preparation.signal?.throwIfAborted();
  return Object.freeze({ bytes, byteLength: bytes.size, byteVersion: [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('') });
}
