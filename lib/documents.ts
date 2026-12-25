import type { DraftRecord } from './structured-draft-store';
import type { LibraryRecognition } from './library-structured';
import type { StructuredWorkspaceState } from './structured-workspace-state';
import type { LibrarySourceLink } from './library-external-sources';
import type { FormatSource } from './format-source';
import type { PendingSave } from './pending-save';
import type { PlainVersionHistory } from './plain-version-history';
import { documentContextDraft, type DocumentAssociation } from './document-association';

export type FileMetadata = {
  fileVersion?: string;
  encoding?:
    | 'utf-8'
    | 'utf-8-bom'
    | 'utf-16le'
    | 'utf-16be'
    | 'utf-16le-no-bom'
    | 'utf-16be-no-bom'
    | 'gb18030';
  lineEnding?: 'crlf' | 'lf' | 'cr' | 'mixed' | 'none';
  fileKind?: 'markdown' | 'text';
};

export type ReaderDocument = FileMetadata & {
  plainHistory?: PlainVersionHistory;
  pendingSave?: PendingSave;
  portableSource?: { schema: 1; documentId: string; filePath?: string; assetRoot?: string; fileVersion?: string };
  formatSource?: FormatSource;
  association?: DocumentAssociation;
  structured?: DraftRecord;
  recognition?: LibraryRecognition;
  structuredView?: StructuredWorkspaceState;
  sourceLinks?: LibrarySourceLink[];
  id: string;
  name: string;
  content: string;
  draft?: string;
  origin: '内置' | '本地导入';
  addedAt: number;
  lastOpened?: number;
  locked?: boolean;
  group?: string;
  tags?: string[];
  documentDate?: string;
  favorite?: boolean;
  folderId?: string;
  displayName?: string;
  libraryHidden?: boolean;
  unloaded?: boolean;
  missing?: boolean;
  importedPath?: string;
  assetRoot?: string;
  filePath?: string;
  sourceKind?: 'local' | 'imported' | 'built-in' | 'untitled';
};

export type OpenDocument = FileMetadata & {
  name: string;
  content: string;
  assetRoot?: string;
  filePath?: string;
};

// Native code supplies a full path. Keep its spelling for display and I/O;
// this key only compares Windows paths, including old assetRoot-based records.
export function documentPathKey(document: OpenDocument): string | undefined {
  const path =
    document.filePath ??
    (document.assetRoot ? `${document.assetRoot}/${document.name}` : undefined);
  if (!path) return undefined;
  const normalized = path.replace(/\\/g, '/');
  if (!/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+)/i.test(normalized)) return undefined;
  return normalized
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/([^/])\/{2,}/g, '$1/');
}

export function acceptLocalDocument(
  documents: ReaderDocument[],
  input: OpenDocument,
  newId: string,
  now: number,
) {
  const pathKey = documentPathKey(input);
  // Never identify a writable file by its contents. A pathless browser import
  // is a snapshot and cannot be claimed as the same native file.
  const previous = pathKey
    ? documents.find(
        (doc) => doc.origin === '本地导入' && documentPathKey(doc) === pathKey,
      )
    : undefined;
  // Reopening a changed source must not rebase an unsaved draft onto a newer
  // disk version: retain the original baseline so save detects the conflict.
  if (previous?.draft !== undefined && (previous.draft !== previous.content || documentContextDraft(previous))) {
    return { document: previous, documents };
  }
  const document: ReaderDocument = {
    ...previous,
    ...input,
    id: previous?.id ?? newId,
    origin: '本地导入',
    addedAt: previous?.addedAt ?? now,
    lastOpened: now,
    sourceKind: pathKey ? 'local' : 'imported',
  };
  return {
    document,
    documents: previous
      ? documents.map((doc) => (doc.id === previous.id ? document : doc))
      : [...documents, document],
  };
}
