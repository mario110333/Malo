import { documentAssetRoot } from './document-association';
import { textDocumentFormat } from './document-text-kind';
import type { ReaderDocument } from './documents';
import { exportResourceContext, type ExportContext } from './export-snapshot';

export const selectionExpired = '选区或原稿已变化，请重新选中文字后导出。';
export type SelectionCapture = string | { value: string; from: number } | null;
export type SelectionScope = {
  selection: true;
  format: ReturnType<typeof textDocumentFormat>;
  from?: number;
  definitions?: number;
  documentId: string;
  value: string;
  source: string;
  description: string;
  sourceLines: number[];
  side: ExportContext['side'];
  path?: string;
  version?: string;
  resources: string;
  verify?: () => boolean;
};

// A rendered slice may differ from the source. Never navigate to the first of
// several identical passages when the user asks to repair a selected resource.
function selectedLines(source: string, value: string, from?: number) {
  const at = from ?? source.indexOf(value);
  if (from === undefined && (at < 0 || source.indexOf(value, at + 1) >= 0)) return [];
  if (!Number.isInteger(at) || at < 0 || !source.startsWith(value, at)) throw new Error(selectionExpired);
  const breaks = /\r\n?|\n/g;
  let first = 1;
  while (breaks.exec(source) && breaks.lastIndex <= at) first++;
  const lines = [first];
  breaks.lastIndex = 0;
  while (breaks.exec(value)) lines.push(++first);
  return lines;
}

export function freezeSelection(doc: ReaderDocument, source: string, side: ExportContext['side'], capture: SelectionCapture): SelectionScope {
  const exact = typeof capture === 'object' ? capture : null;
  const value = exact ? exact.value : typeof capture === 'string' ? capture : null;
  const normalized = exact ? source.replace(/\r\n?/g, '\n') : source;
  if (doc.unloaded || doc.structured || doc.formatSource || !value?.trim()) throw new Error(selectionExpired);
  return {
    selection: true, format: textDocumentFormat(doc), documentId: doc.id, value, source, side, path: doc.filePath, version: doc.fileVersion,
    resources: exportResourceContext(doc), from: exact?.from, sourceLines: selectedLines(normalized, value, exact?.from),
    description: value.slice(0, 60).replace(/\s+/g, ' ') + (value.length > 60 ? '…' : ''),
  };
}

export function selectedDocument(doc: ReaderDocument, source: string, side: ExportContext['side'] | undefined,
  scope: SelectionScope, label: string): ReaderDocument {
  if (doc.id !== scope.documentId || textDocumentFormat(doc) !== scope.format || side !== scope.side || doc.unloaded || doc.formatSource ||
      doc.structured || source !== scope.source || doc.filePath !== scope.path ||
      doc.fileVersion !== scope.version || exportResourceContext(doc) !== scope.resources)
    throw new Error(selectionExpired);
  // No full draft, history, markup, bookmarks or source associations in this copy.
  return {
    id: doc.id, origin: doc.origin, addedAt: doc.addedAt, content: scope.value,
    assetRoot: documentAssetRoot(doc), fileKind: scope.format,
    name: doc.name.replace(/\.[^.]+$/, '') + '-' + label + (scope.format === 'text' ? '.txt' : '.md'),
  };
}
