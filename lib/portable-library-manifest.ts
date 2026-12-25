import type { ReaderSnapshot } from './reader-storage';
import type { DraftResource } from './structured-draft-store';
import { libraryResourceIds } from './library-resource-roots';
import { retainedLibrarySources, libraryRecognitionVersions } from './library-structured';

export type PortableLibraryManifest = {
  schema: 1;
  createdAt: number;
  materials: {
    id: string; title: string; format: 'structured' | 'html' | 'docx' | 'epub' | 'markdown' | 'text';
    content: 'included' | 'unloaded-locator-only'; working: boolean; history: number; pendingHistory?: boolean;
    resources: string[]; originals: { sourceId: string; byteVersion: string; byteLength: number; resourceId: string }[];
    annotations: number; bookmarks: number; recognitionVersions: number; recognitionPages: number;
  }[];
  resources: { id: string; role: DraftResource['role']; mediaType: string; byteVersion: string; byteLength: number }[];
  annotations: number;
  bookmarks: number;
  omissions: readonly ['external-file-and-markdown-asset-bytes', 'unloaded-document-bodies', 'machine-local-backups-and-undo', 'credentials-and-models'];
};
/** An inventory of actual archive objects, never a certificate of external coverage. */
export function portableLibraryManifest(snapshot: ReaderSnapshot, resources: readonly DraftResource[], createdAt = Date.now()): PortableLibraryManifest {
  if (!Number.isFinite(createdAt) || createdAt < 0) throw new Error('invalid-portable-manifest');
  return {
    schema: 1, createdAt,
    materials: snapshot.imported.map(doc => ({
      id: doc.id, title: doc.displayName ?? doc.name,
      format: doc.structured ? 'structured' : doc.formatSource ? doc.formatSource.kind : doc.fileKind === 'text' || /\.txt$/i.test(doc.name) ? 'text' : 'markdown',
      content: doc.unloaded ? 'unloaded-locator-only' : 'included',
      working: doc.structured ? !!doc.structured.working : doc.draft !== undefined,
      history: doc.structured?.history?.length ?? doc.plainHistory?.entries.length ?? 0,
      ...(doc.plainHistory?.pending ? { pendingHistory: true } : {}),
      resources: libraryResourceIds([doc]),
      originals: doc.formatSource ? [doc.formatSource.source] : retainedLibrarySources(doc),
      annotations: snapshot.annotations?.filter(annotation => annotation.documentId === doc.id).length ?? 0,
      bookmarks: snapshot.marks?.filter(mark => mark.documentId === doc.id).length ?? 0,
      recognitionVersions: doc.recognition ? libraryRecognitionVersions(doc.recognition).length : 0,
      recognitionPages: doc.recognition ? libraryRecognitionVersions(doc.recognition).reduce((sum, version) => sum + version.candidates.length, doc.recognition.accepted.length) : 0,
    })),
    resources: resources.map(({id,role,mediaType,byteVersion,bytes}) => ({id,role,mediaType,byteVersion,byteLength:bytes.size})),
    annotations: snapshot.annotations?.length ?? 0,
    bookmarks: snapshot.marks?.length ?? 0,
    omissions: ['external-file-and-markdown-asset-bytes','unloaded-document-bodies','machine-local-backups-and-undo','credentials-and-models'],
  };
}
export function validatePortableLibraryManifest(value: unknown, snapshot: ReaderSnapshot, resources: readonly DraftResource[]): asserts value is PortableLibraryManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-portable-manifest');
  const expected = portableLibraryManifest(snapshot, resources, Reflect.get(value, 'createdAt'));
  if (JSON.stringify(value) !== JSON.stringify(expected)) throw new Error('portable-manifest-mismatch');
}
export function portableLibrarySummary(manifest: PortableLibraryManifest, t: (key: string, values?: Record<string,string|number>) => string) {
  return t('资料包：{documents} 篇资料、{resources} 份库内原件或资源、{history} 个历史版本、{annotations} 条批注。', {
    documents: manifest.materials.length, resources: manifest.resources.length,
    history: manifest.materials.reduce((sum, material) => sum + material.history, 0), annotations: manifest.annotations,
  }) + '\n\n' + t('仅携带资料库内实际保存的字节。外部文件与 Markdown 附件、未加载正文、本机备份与撤销、凭据和模型不在包内；路径文本不代表文件已携带。');
}
